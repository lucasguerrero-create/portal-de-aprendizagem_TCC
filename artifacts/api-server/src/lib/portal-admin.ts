import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, departments, people, trainings, enrollments, feedbacks, certificates, sessions, uploads } from "@workspace/db";
import { classifyYoutubeOembedStatus, type YoutubeAvailabilityResult } from "@workspace/portal-video";
import { attachmentIds, contentSchema, criteriaFor, departmentInput, passwordHash, personInput, PortalError, withoutLegacyMarker, type Content } from "./portal-domain";
import { sendTrainingNotifications } from "./portal-notifications";
import { logger } from "./logger";

const youtubeVideoIdsSchema = z.object({
  videoIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{11}$/)).min(1).max(100),
}).strict();

export async function checkYoutubeAvailability(data: unknown): Promise<YoutubeAvailabilityResult[]> {
  const { videoIds } = youtubeVideoIdsSchema.parse(data);
  const results = new Array<YoutubeAvailabilityResult>(videoIds.length);
  let nextIndex = 0;
  const checkOne = async (videoId: string): Promise<YoutubeAvailabilityResult> => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    let status: YoutubeAvailabilityResult["status"] = "temporary_error";
    try {
      const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
      const response = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl)}`, {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      status = classifyYoutubeOembedStatus(response.status);
      await response.body?.cancel();
    } catch {
      status = "temporary_error";
    } finally {
      clearTimeout(timeout);
    }
    return { videoId, status, checkedAt: new Date().toISOString() };
  };
  // Keep requests bounded to avoid turning one admin click into a burst to YouTube.
  const worker = async () => {
    while (nextIndex < videoIds.length) {
      const index = nextIndex++;
      results[index] = await checkOne(videoIds[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(5, videoIds.length) }, worker));
  return results;
}

export async function saveDepartment(data: unknown) {
  const input = departmentInput.parse(data);
  return db.transaction(async tx => {
    const id = input.id ?? randomUUID();
    if (input.id) {
      const [existing] = await tx.select().from(departments).where(eq(departments.id, id)).for("update");
      if (!existing) throw new PortalError(404, "Departamento não encontrado.");
      await tx.update(departments).set(input).where(eq(departments.id, id));
    } else await tx.insert(departments).values({ ...input, id });
    const [saved] = await tx.select().from(departments).where(eq(departments.id, id));
    return saved;
  });
}
export async function deleteDepartment(data: unknown) {
  const input = z.object({ id: z.string().min(1) }).parse(data);
  return db.transaction(async tx => {
    const [department] = await tx.select().from(departments).where(eq(departments.id, input.id)).for("update");
    if (!department) throw new PortalError(404, "Departamento não encontrado.");

    const [person] = await tx.select({ id: people.id }).from(people).where(eq(people.departmentId, input.id)).limit(1);
    const [enrollment] = await tx.select({ id: enrollments.id }).from(enrollments).where(eq(enrollments.departmentId, input.id)).limit(1);
    if (person || enrollment) {
      throw new PortalError(409, "Este departamento possui colaboradores ou matrículas vinculadas. Reatribua os colaboradores; para preservar o histórico das matrículas, inative o departamento em vez de excluí-lo.");
    }

    await tx.delete(departments).where(eq(departments.id, input.id));
    return { id: input.id, deleted: true };
  });
}
export async function savePerson(data: unknown) {
  const { password, ...input } = personInput.parse(data);
  const [department] = await db.select().from(departments).where(eq(departments.id, input.departmentId));
  if (!department) throw new PortalError(400, "Departamento não encontrado.");
  const [existing] = input.id ? await db.select().from(people).where(eq(people.id, input.id)) : [];
  if (input.id && (!existing || existing.role !== "learner")) throw new PortalError(404, "Colaborador não encontrado.");
  if (!department.active && existing?.departmentId !== department.id) throw new PortalError(400, "Escolha um departamento ativo.");
  if (!existing && !password) throw new PortalError(400, "Informe uma senha de ao menos 8 caracteres.");
  const values = { ...input, ...(password ? { passwordHash: passwordHash(password), mustChangePassword: true } : {}) };
  const savedId = existing?.id ?? randomUUID();
  return db.transaction(async tx => {
    if (existing) {
      await tx.update(people).set(values).where(eq(people.id, existing.id));
      if (password || !input.active) await tx.delete(sessions).where(eq(sessions.personId, existing.id));
    } else {
      await tx.insert(people).values({ ...input, id: savedId, passwordHash: passwordHash(password!), role: "learner", mustChangePassword: true });
    }
    return { saved: true, id: savedId };
  });
}
export async function saveTraining(data: unknown) {
  const input = z.object({ id: z.string().optional(), status: z.enum(["draft", "published"]), content: contentSchema }).parse(data);
  const id = input.id ?? randomUUID();
  const content = { ...input.content, id };
  if (input.status === "published" && (!content.summary.trim() || !content.category.trim() || !content.duration.trim() ||
      !content.modules.length || content.modules.some(m => !m.title.trim() || !m.lessons.length || m.lessons.some(l => !l.title.trim() || l.materials.some(a => !a.title.trim()))) ||
      !content.quiz.length || content.quiz.some(q => !q.prompt.trim() || q.options.some(o => !o.trim())))) {
    throw new PortalError(400, "Para publicar, preencha resumo, categoria, duração, módulos com aulas e ao menos uma questão.");
  }
  const ids = attachmentIds(content);
  if (ids.length) {
    const files = await db.select().from(uploads).where(inArray(uploads.id, ids));
    if (ids.some(id => !files.some(f => f.id === id && f.ready))) throw new PortalError(400, "Há anexos cujo envio não foi concluído.");
    if (content.imageId && !files.find(f => f.id === content.imageId)?.contentType.startsWith("image/"))
      throw new PortalError(400, "A imagem do card deve ser um arquivo PNG ou JPEG válido.");
    for (const module of content.modules) for (const lesson of module.lessons) {
      if (lesson.videoId && !files.find(f => f.id === lesson.videoId)?.contentType.startsWith("video/"))
        throw new PortalError(400, "O vídeo deve ser um arquivo MP4 ou WebM.");
    }
  }
  return db.transaction(async tx => {
    if (input.id) {
      const [existing] = await tx.select().from(trainings).where(eq(trainings.id, id)).for("update");
      if (!existing) throw new PortalError(404, "Treinamento não encontrado.");
      await tx.update(trainings).set({ status: input.status, content, updatedAt: new Date() }).where(eq(trainings.id, id));
      const previousAttemptLimit = criteriaFor(existing.content as Content).maxAttempts;
      const nextAttemptLimit = content.completionCriteria.maxAttempts;
      if (nextAttemptLimit > previousAttemptLimit) {
        const linkedEnrollments = await tx.select({ id: enrollments.id, content: enrollments.content })
          .from(enrollments).where(eq(enrollments.trainingId, id)).for("update");
        for (const enrollment of linkedEnrollments) {
          const enrollmentContent = enrollment.content as Content;
          const enrollmentCriteria = criteriaFor(enrollmentContent);
          if (nextAttemptLimit <= enrollmentCriteria.maxAttempts) continue;
          await tx.update(enrollments).set({
            content: {
              ...enrollmentContent,
              completionCriteria: { ...enrollmentCriteria, maxAttempts: nextAttemptLimit },
            },
          }).where(eq(enrollments.id, enrollment.id));
        }
      }
    } else await tx.insert(trainings).values({ id, status: input.status, content });
    const [saved] = await tx.select().from(trainings).where(eq(trainings.id, id));
    return withoutLegacyMarker(saved);
  });
}
export async function deleteTraining(data: unknown) {
  const input = z.object({ id: z.string().min(1) }).parse(data);
  return db.transaction(async tx => {
    const [training] = await tx.select().from(trainings).where(eq(trainings.id, input.id)).for("update");
    if (!training) throw new PortalError(404, "Treinamento não encontrado.");

    const linkedEnrollments = await tx.select({ id: enrollments.id }).from(enrollments)
      .where(eq(enrollments.trainingId, input.id)).for("update");
    const enrollmentIds = linkedEnrollments.map(enrollment => enrollment.id);
    if (enrollmentIds.length) {
      await tx.delete(feedbacks).where(inArray(feedbacks.enrollmentId, enrollmentIds));
      await tx.delete(certificates).where(inArray(certificates.enrollmentId, enrollmentIds));
      await tx.delete(enrollments).where(inArray(enrollments.id, enrollmentIds));
    }

    await tx.delete(trainings).where(eq(trainings.id, input.id));
    return { id: input.id, deleted: true, deletedEnrollmentCount: enrollmentIds.length };
  });
}
export async function assignTraining(data: unknown) {
  const input = z.object({
    trainingId: z.string(), personIds: z.array(z.string()).max(1000), departmentIds: z.array(z.string()).max(1000),
    dueAt: z.string().date().nullable().optional(),
  }).parse(data);
  const assignment = await db.transaction(async tx => {
    // A training-row lock serializes assignments, edits/deletion and duplicate checks.
    const [training] = await tx.select().from(trainings).where(eq(trainings.id, input.trainingId)).for("update");
    if (!training || training.status !== "published") throw new PortalError(400, "Somente treinamentos publicados podem ser atribuídos.");
    const sectors = input.departmentIds.length ? await tx.select().from(departments).where(and(inArray(departments.id, input.departmentIds), eq(departments.active, true))) : [];
    if (new Set(input.departmentIds).size !== sectors.length) throw new PortalError(400, "Departamento inexistente ou inativo.");
    const all = await tx.select().from(people).where(and(eq(people.active, true), eq(people.role, "learner")));
    if (input.personIds.some(id => !all.some(p => p.id === id))) throw new PortalError(400, "Colaborador inexistente ou inativo.");
    const selected = all.filter(p => input.personIds.includes(p.id) || (p.departmentId && input.departmentIds.includes(p.departmentId)));
    if (!selected.length) throw new PortalError(400, "Selecione ao menos um colaborador ativo ou um departamento com integrantes ativos.");
    const existingRows = await tx.select({ personId: enrollments.personId }).from(enrollments)
      .where(eq(enrollments.trainingId, training.id)).for("update");
    const missing = selected.filter(p => !existingRows.some(e => e.personId === p.id));
    const created = missing.map(p => ({
      id: randomUUID(), personId: p.id, departmentId: p.departmentId, trainingId: training.id, content: training.content,
      dueAt: input.dueAt ? new Date(`${input.dueAt}T23:59:59.999Z`) : null,
    }));
    if (created.length) await tx.insert(enrollments).values(created);
    return { createdIds: created.map(row => row.id), existing: selected.length - created.length };
  });
  let notifications: Awaited<ReturnType<typeof sendTrainingNotifications>> = [];
  if (assignment.createdIds.length) {
    try {
      notifications = await sendTrainingNotifications(assignment.createdIds);
    } catch {
      // Enrollment rows are committed before mail is attempted and must stay assigned.
      logger.warn({ phase: "training_notification_assignment" }, "Training assignment saved but notification status could not be updated");
      notifications = assignment.createdIds.map(enrollmentId => ({
        enrollmentId, status: "email_not_configured" as const,
        message: "A matrícula foi salva; o envio ficou pendente para uma nova tentativa.",
      }));
    }
  }
  return {
    created: assignment.createdIds.length,
    existing: assignment.existing,
    notifications,
  };
}
