import { Router, type IRouter, type RequestHandler } from "express";
import cookieParser from "cookie-parser";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, people, enrollments, certificates, uploads, auditLogs } from "@workspace/db";
import {
  LoginPortalBody, VerifyPortalLoginBody, LoginPortalResponse, MutatePortalBody, GetPortalConfigResponse, GetPortalStateResponse, GetPortalSessionResponse,
  MutatePortalResponse, CheckYoutubeAvailabilityResponse, RequestPortalPasswordResetBody,
  RequestPortalPasswordResetResponse, VerifyPortalPasswordResetBody, VerifyPortalPasswordResetResponse,
  CompletePortalPasswordResetBody, CompletePortalPasswordResetResponse,
  GetPortalInvitationConfigResponse, RetryPortalInvitationsBody, RetryPortalInvitationsResponse,
} from "@workspace/api-zod";
import { loadIdentity, requirePerson, requireAdmin, revokeSession, startSession } from "../lib/portal-auth";
import { attachmentIds, canPerformPortalAction, certificateEligible, PortalError, publicPerson, type Content } from "../lib/portal-domain";
import { saveDepartment, deleteDepartment, savePerson, saveTraining, deleteTraining, assignTraining, checkYoutubeAvailability } from "../lib/portal-admin";
import { recordLessonConsumption, recordMaterialDownloaded, submitQuiz, submitFeedback, changePassword, recordActivity } from "../lib/portal-learning";
import { portalState } from "../lib/portal-state";
import { requestUpload, completeUpload, storage } from "../lib/portal-files";
import { buildCertificatePdf, certificateVerificationUrl, portalPublicBaseUrl } from "../lib/portal-certificate";
import { buildLessonMaterialPdf, materialPdfFilename } from "../lib/portal-material";
import { completePasswordReset, requestPasswordReset, verifyPasswordResetCode } from "../lib/portal-password-reset";
import { beginPortalLogin, verifyLoginCode } from "../lib/portal-login-verification";
import { getTrainingNotificationConfiguration, sendTrainingNotifications } from "../lib/portal-notifications";
import { registerAfterPortalResponse } from "../lib/portal-maintenance";
import { randomUUID } from "node:crypto";
import diagnosticsRouter from "./portal-diagnostics";

const router: IRouter = Router();
router.use("/portal", cookieParser(), loadIdentity);
router.use("/portal/diagnostics", diagnosticsRouter);
const attempts = new Map<string, { count: number; until: number }>();
router.get("/portal/config", (_req, res) => {
  res.json(GetPortalConfigResponse.parse({ data: {
    certificateVerificationBaseUrl: portalPublicBaseUrl(),
  } }));
});
router.post("/portal/password-reset/request", async (req, res): Promise<void> => {
  const input = RequestPortalPasswordResetBody.parse(req.body);
  const result = await requestPasswordReset(input.email.trim().toLowerCase(), req.ip || "unknown");
  res.json(RequestPortalPasswordResetResponse.parse({ data: result }));
});
router.post("/portal/password-reset/verify", async (req, res): Promise<void> => {
  const input = VerifyPortalPasswordResetBody.parse(req.body);
  const result = await verifyPasswordResetCode(input.email.trim().toLowerCase(), input.code);
  res.json(VerifyPortalPasswordResetResponse.parse({ data: result }));
});
router.post("/portal/password-reset/complete", async (req, res): Promise<void> => {
  const input = CompletePortalPasswordResetBody.parse(req.body);
  const result = await completePasswordReset(input.email.trim().toLowerCase(), input.code, input.newPassword);
  res.json(CompletePortalPasswordResetResponse.parse({ data: result }));
});
router.get("/portal/invitations/config", async (req, res): Promise<void> => {
  const person = requirePerson(req);
  if (person.mustChangePassword) throw new PortalError(403, "Altere sua senha temporária antes de continuar.");
  requireAdmin(req);
  res.json(GetPortalInvitationConfigResponse.parse({ data: await getTrainingNotificationConfiguration() }));
});
router.post("/portal/invitations/retry", async (req, res): Promise<void> => {
  const person = requirePerson(req);
  if (person.mustChangePassword) throw new PortalError(403, "Altere sua senha temporária antes de continuar.");
  requireAdmin(req);
  const input = RetryPortalInvitationsBody.parse(req.body);
  if (new Set(input.enrollmentIds).size !== input.enrollmentIds.length)
    throw new PortalError(400, "Não repita matrículas na mesma tentativa.");
  const results = await sendTrainingNotifications(input.enrollmentIds);
  await db.insert(auditLogs).values({ id: randomUUID(), adminId: person.id, action: "retryInvitations", targetId: null });
  res.json(RetryPortalInvitationsResponse.parse({ data: { results } }));
});
router.get("/portal/session", (req, res) => {
  res.json(GetPortalSessionResponse.parse({ data: req.person ? publicPerson(req.person) : null }));
});
router.post("/portal/session", async (req, res): Promise<void> => {
  const input = LoginPortalBody.parse(req.body);
  if (input.password.length > 128 || input.email.length > 254) throw new PortalError(400, "Credenciais inválidas.");
  const key = `${req.ip}:${input.email.trim().toLowerCase()}`;
  const now = Date.now();
  for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
  const attempt = attempts.get(key) ?? { count: 0, until: now + 15 * 60_000 };
  if (++attempt.count > 15) throw new PortalError(429, "Muitas tentativas. Tente novamente em 15 minutos.");
  attempts.set(key, attempt);
  const email = input.email.trim().toLowerCase();
  await beginPortalLogin(email, input.password, input.role);
  attempts.delete(key);
  res.json(LoginPortalResponse.parse({ data: { verificationRequired: true } }));
});
router.post("/portal/session/verify", async (req, res): Promise<void> => {
  const input = VerifyPortalLoginBody.parse(req.body);
  const person = await verifyLoginCode(input.email.trim().toLowerCase(), input.code);
  await startSession(req, res, person);
  res.json({ data: publicPerson(person) });
});
router.delete("/portal/session", async (req, res): Promise<void> => {
  await revokeSession(req, res);
  res.json({ data: { saved: true } });
});
router.get("/portal/state", async (req, res): Promise<void> => {
  const person = requirePerson(req);
  if (person.mustChangePassword) throw new PortalError(403, "Altere sua senha temporária antes de continuar.");
  res.json(GetPortalStateResponse.parse({ data: await portalState(person) }));
});
router.post("/portal/youtube-availability", async (req, res): Promise<void> => {
  const person = requirePerson(req);
  if (person.mustChangePassword) throw new PortalError(403, "Altere sua senha temporária antes de continuar.");
  requireAdmin(req);
  res.json(CheckYoutubeAvailabilityResponse.parse({ data: { results: await checkYoutubeAvailability(req.body) } }));
});
router.post("/portal/actions", async (req, res): Promise<void> => {
  const person = requirePerson(req);
  const { action, data } = MutatePortalBody.parse(req.body);
  if (!canPerformPortalAction(person.role, person.mustChangePassword, action)) {
    if (person.mustChangePassword) throw new PortalError(403, "Altere sua senha temporária antes de continuar.");
    if (["department", "deleteDepartment", "person", "training", "deleteTraining", "assign", "upload", "uploadComplete"].includes(action)) requireAdmin(req);
    throw new PortalError(403, person.role === "admin" ? "Operação exclusiva do colaborador." : "Você não tem permissão para esta operação.");
  }
  let result: unknown;
  const adminAction = ["department", "deleteDepartment", "person", "training", "deleteTraining", "assign", "upload", "uploadComplete"].includes(action);
  if (adminAction) requireAdmin(req);
  switch (action) {
    case "department": result = await saveDepartment(data); break;
    case "deleteDepartment": result = await deleteDepartment(data); break;
    case "person": result = await savePerson(data); break;
    case "training": result = await saveTraining(data); break;
    case "deleteTraining": result = await deleteTraining(data); break;
    case "assign": result = await assignTraining(data); break;
    case "consumption": result = await recordLessonConsumption(person, data); break;
    case "quiz": result = await submitQuiz(person, data); break;
    case "feedback": result = await submitFeedback(person, data); break;
    case "changePassword": result = await changePassword(person, data); break;
    case "activity": result = await recordActivity(person, data); break;
    case "upload": result = await requestUpload(data); break;
    case "uploadComplete": result = await completeUpload(data); break;
  }
  if (adminAction) {
    const input = data && typeof data === "object" ? data as Record<string, unknown> : {};
    const output = result && typeof result === "object" ? result as Record<string, unknown> : {};
    const target = action === "assign" ? input.trainingId
      : action === "uploadComplete" ? input.uploadId
      : output.id ?? input.id ?? output.uploadId;
    const targetId = typeof target === "string" ? target : null;
    await db.insert(auditLogs).values({ id: randomUUID(), adminId: person.id, action, targetId: targetId ?? null });
  }
  res.json(MutatePortalResponse.parse({ data: result }));
});
router.get("/portal/files/:id", async (req, res): Promise<void> => {
  const person = requirePerson(req);
  if (person.mustChangePassword) throw new PortalError(403, "Altere sua senha temporária antes de continuar.");
  const id = String(req.params.id);
  const [upload] = await db.select().from(uploads).where(and(eq(uploads.id, id), eq(uploads.ready, true)));
  if (!upload) throw new PortalError(404, "Arquivo não encontrado.");
  if (person.role !== "admin") {
    const assigned = await db.select().from(enrollments).where(eq(enrollments.personId, person.id));
    if (!assigned.some(e => attachmentIds(e.content as Content).includes(id))) throw new PortalError(403, "Sem acesso a este arquivo.");
    if (assigned.some(e => (e.content as Content).modules.some(m => m.lessons.some(l => l.materials.some(material => material.uploadId === id)))))
      throw new PortalError(403, "Baixe este material pela aula correspondente para registrar sua conclusão.");
  }
  const file = await storage.getObjectEntityFile(upload.objectPath);
  res.setHeader("Content-Type", upload.contentType);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Accept-Ranges", "bytes");
  if (upload.contentType.startsWith("image/") && !req.query.download)
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(upload.name).replace(/'/g, "%27")}`);
  else if (!upload.contentType.startsWith("video/") || req.query.download)
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(upload.name).replace(/'/g, "%27")}`);
  let start = 0, end = upload.size - 1;
  const range = req.get("range");
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2])) { res.setHeader("Content-Range", `bytes */${upload.size}`); res.sendStatus(416); return; }
    start = match[1] ? Number(match[1]) : Math.max(0, upload.size - Number(match[2]));
    end = match[1] && match[2] ? Math.min(Number(match[2]), end) : end;
    if (start > end || start >= upload.size) { res.setHeader("Content-Range", `bytes */${upload.size}`); res.sendStatus(416); return; }
    res.status(206).setHeader("Content-Range", `bytes ${start}-${end}/${upload.size}`);
  }
  res.setHeader("Content-Length", end - start + 1);
  file.createReadStream({ start, end }).on("error", err => { req.log.error({ err }, "File stream failed"); res.destroy(); }).pipe(res);
});
const viewLessonMaterial: RequestHandler = async (req, res): Promise<void> => {
  const person = requirePerson(req);
  if (person.mustChangePassword) throw new PortalError(403, "Altere sua senha temporária antes de continuar.");
  const enrollmentId = Array.isArray(req.params.enrollmentId) ? req.params.enrollmentId[0] : req.params.enrollmentId;
  const lessonId = Array.isArray(req.params.lessonId) ? req.params.lessonId[0] : req.params.lessonId;
  const rawIndex = Array.isArray(req.params.materialIndex) ? req.params.materialIndex[0] : req.params.materialIndex;
  if (!/^\d+$/.test(rawIndex)) throw new PortalError(404, "Material não encontrado.");
  const materialIndex = Number(rawIndex);
  const [enrollment] = await db.select().from(enrollments).where(and(
    eq(enrollments.id, enrollmentId), eq(enrollments.personId, person.id),
  ));
  if (!enrollment) throw new PortalError(404, "Matrícula não encontrada.");
  const content = enrollment.content as Content;
  const lesson = content.modules.flatMap(module => module.lessons).find(item => item.id === lessonId);
  const material = lesson?.materials[materialIndex];
  if (!lesson || !material) throw new PortalError(404, "Material não encontrado.");
  registerAfterPortalResponse(res, async () => {
    if (res.statusCode < 400) {
      await recordMaterialDownloaded(person, enrollmentId, lessonId, materialIndex)
        .catch(err => req.log.error({ err, enrollmentId, lessonId, materialIndex }, "Could not persist material access"));
    }
  });
  const sendPdf = (filename: string, pdf: Buffer) => {
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(filename).replace(/'/g, "%27")}`);
    res.setHeader("Content-Length", pdf.length);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(pdf);
  };
  if (material.uploadId) {
    const [upload] = await db.select().from(uploads).where(and(eq(uploads.id, material.uploadId), eq(uploads.ready, true)));
    if (!upload) throw new PortalError(404, "Material não encontrado.");
    const file = await storage.getObjectEntityFile(upload.objectPath);
    if (upload.contentType === "application/pdf") {
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(materialPdfFilename(upload.name)).replace(/'/g, "%27")}`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("Content-Length", upload.size);
      file.createReadStream().on("error", err => {
        req.log.error({ err, uploadId: upload.id }, "Material PDF stream failed");
        res.destroy();
      }).pipe(res);
      return;
    }
    if (upload.contentType === "text/plain") {
      const [source] = await file.download();
      sendPdf(materialPdfFilename(material.title), await buildLessonMaterialPdf(material.title, source.toString("utf8")));
      return;
    }
    res.setHeader("Content-Type", upload.contentType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(upload.name).replace(/'/g, "%27")}`);
    res.setHeader("Content-Length", upload.size);
    file.createReadStream().on("error", err => {
      req.log.error({ err, uploadId: upload.id }, "Material stream failed");
      res.destroy();
    }).pipe(res);
    return;
  }
  sendPdf(materialPdfFilename(material.title), await buildLessonMaterialPdf(material.title, material.body));
};
const lessonMaterialRoute = "/portal/enrollments/:enrollmentId/lessons/:lessonId/materials/:materialIndex";
router.get(`${lessonMaterialRoute}/view`, viewLessonMaterial);
// Keep the old route for existing links, but render the material inline as well.
router.get(`${lessonMaterialRoute}/download`, viewLessonMaterial);
router.get("/portal/certificates/verify/:id", async (req, res): Promise<void> => {
  const [row] = await db.select({ certificate: certificates, enrollment: enrollments }).from(certificates)
    .innerJoin(enrollments, eq(enrollments.id, certificates.enrollmentId))
    .where(eq(certificates.id, String(req.params.id)));
  const enrollment = row?.enrollment;
  if (!row || !enrollment || !certificateEligible(enrollment)) {
    res.status(404).json({ error: "Certificado não encontrado ou não elegível para verificação." });
    return;
  }
  res.json({ data: {
    verified: true,
    certificateId: row.certificate.id,
    recipient: row.certificate.recipient,
    training: row.certificate.training,
    issuedAt: row.certificate.issuedAt,
  } });
});
router.get("/portal/certificates/:id/download", async (req, res): Promise<void> => {
  const person = requirePerson(req);
  if (person.mustChangePassword) throw new PortalError(403, "Altere sua senha temporária antes de continuar.");
  const [row] = await db.select({ certificate: certificates, enrollment: enrollments, personId: enrollments.personId }).from(certificates)
    .innerJoin(enrollments, eq(enrollments.id, certificates.enrollmentId)).where(eq(certificates.id, String(req.params.id)));
  if (!row || (person.role !== "admin" && row.personId !== person.id)) throw new PortalError(404, "Certificado não encontrado.");
  const enrollment = row.enrollment;
  if (!certificateEligible(enrollment)) throw new PortalError(404, "Certificado não encontrado.");
  const c = row.certificate;
  const pdf = await buildCertificatePdf({
    id: c.id, recipient: c.recipient, training: c.training, duration: c.duration,
    issuedAt: c.issuedAt, verificationUrl: certificateVerificationUrl(c.id),
  });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="certificado-${c.id}.pdf"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.send(pdf);
});
router.use((error: unknown, req: import("express").Request, res: import("express").Response, next: import("express").NextFunction) => {
  if (res.headersSent) { next(error); return; }
  if (error instanceof PortalError) { res.status(error.status).json({ error: error.message }); return; }
  if (error instanceof z.ZodError) { res.status(400).json({ error: `Dados inválidos: ${error.issues.map(i => i.message).join("; ")}` }); return; }
  // Drizzle wraps database constraint errors in cause.
  const err = error as { code?: string; cause?: { code?: string } };
  if ((err.cause?.code ?? err.code) === "23505") { res.status(409).json({ error: "Este e-mail já está cadastrado." }); return; }
  req.log.error({ err: error }, "Portal request failed");
  res.status(500).json({ error: "Não foi possível concluir a operação. Tente novamente." });
});
export default router;
