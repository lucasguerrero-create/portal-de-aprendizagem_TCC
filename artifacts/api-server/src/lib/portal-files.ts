import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, uploads } from "@workspace/db";
import { ObjectStorageService } from "./objectStorage";
import { PortalError } from "./portal-domain";

export const storage = new ObjectStorageService();
const types = [
  "video/mp4", "video/webm", "application/pdf", "text/plain", "image/png", "image/jpeg",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
] as const;
export async function requestUpload(data: unknown) {
  const input = z.object({ name: z.string().trim().min(1).max(255), size: z.number().int().positive(), contentType: z.enum(types) }).parse(data);
  const limit = input.contentType.startsWith("video/") ? 100 * 1024 ** 2 : 20 * 1024 ** 2;
  if (input.size > limit) throw new PortalError(400, "Arquivo excede o limite: vídeos 100 MB; materiais 20 MB.");
  const uploadURL = await storage.getObjectEntityUploadURL();
  const uploadId = randomUUID();
  await db.insert(uploads).values({ id: uploadId, objectPath: storage.normalizeObjectEntityPath(uploadURL), ...input });
  return { uploadId, uploadURL };
}
export async function completeUpload(data: unknown) {
  const { uploadId } = z.object({ uploadId: z.string() }).parse(data);
  return db.transaction(async tx => {
    const [upload] = await tx.select().from(uploads).where(eq(uploads.id, uploadId)).for("update");
    if (!upload) throw new PortalError(404, "Upload não encontrado.");
    if (upload.ready) return { uploadId };
    const file = await storage.getObjectEntityFile(upload.objectPath);
    const [metadata] = await file.getMetadata();
    if (Number(metadata.size) !== upload.size || metadata.contentType !== upload.contentType)
      throw new PortalError(400, "Tamanho ou tipo do arquivo não corresponde ao informado.");
    const version = file.bucket.file(file.name, { generation: metadata.generation });
    const [head] = await version.download({ start: 0, end: Math.min(31, upload.size - 1) });
    if (!validSignature(upload.contentType, head)) throw new PortalError(400, "O conteúdo do arquivo não corresponde ao tipo permitido.");
    // Freeze a separate object: the temporary signed PUT URL cannot replace approved content.
    const targetName = file.name.replace(/uploads\/[^/]+$/, `approved/${upload.id}`);
    await version.copy(file.bucket.file(targetName));
    await tx.update(uploads).set({ ready: true, objectPath: `/objects/approved/${upload.id}` }).where(eq(uploads.id, upload.id));
    return { uploadId };
  });
}
function validSignature(type: string, bytes: Buffer) {
  if (type === "video/mp4") return bytes.subarray(4, 8).toString() === "ftyp";
  if (type === "video/webm") return bytes.subarray(0, 4).toString("hex") === "1a45dfa3";
  if (type === "application/pdf") return bytes.subarray(0, 5).toString() === "%PDF-";
  if (type === "image/png") return bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
  if (type === "image/jpeg") return bytes.subarray(0, 3).toString("hex") === "ffd8ff";
  if (type.includes("openxmlformats")) return bytes.subarray(0, 2).toString() === "PK";
  return !bytes.includes(0); // Plain text is always downloaded, never interpreted as HTML.
}
