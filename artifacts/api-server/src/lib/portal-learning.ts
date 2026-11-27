import { randomUUID } from "node:crypto";
import { lessonHasVideo, lessonVideoSourceKey } from "@workspace/portal-video";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, enrollments, certificates, departments, feedbacks, people, personActivity, type Person } from "@workspace/db";
import {
  activityIntervalCredit, assertQuizPrerequisites, completedLessonIds, criteriaFor, emptyLessonProgress, videoCompletionTimeSatisfied, videoWatchAdvance,
  grade, lessonHasText, meetsCompletionCriteria, quizAttemptsUsed, passwordHash, passwordMatches, PortalError, resetVideoProgressForSource,
  requiredLessonsComplete, type Content, type LessonProgress, type LessonProgressMap,
} from "./portal-domain";

function progressFor(value: unknown): LessonProgressMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as LessonProgressMap;
}
function lessonFor(content: Content, lessonId: string) {
  return content.modules.flatMap(module => module.lessons).find(lesson => lesson.id === lessonId);
}
async function persistLessonProgress(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], enrollment: typeof enrollments.$inferSelect, content: Content, progress: LessonProgressMap) {
  const completedLessons = completedLessonIds(content, progress);
  await tx.update(enrollments).set({ lessonProgress: progress, completedLessons }).where(eq(enrollments.id, enrollment.id));
  return completedLessons;
}
export async function recordLessonConsumption(person: Person, data: unknown) {
  const input = z.object({
    enrollmentId: z.string().min(1), lessonId: z.string().min(1),
    event: z.enum(["lessonOpened", "textEnd", "videoStarted", "videoProgress", "videoEnded"]),
    durationSeconds: z.number().finite().positive().max(14_400).optional(),
    positionSeconds: z.number().finite().min(0).max(14_400).optional(),
  }).parse(data);
  return db.transaction(async tx => {
    const [e] = await tx.select().from(enrollments).where(and(eq(enrollments.id, input.enrollmentId), eq(enrollments.personId, person.id))).for("update");
    if (!e) throw new PortalError(404, "Matrícula não encontrada.");
    const content = e.content as Content;
    const lesson = lessonFor(content, input.lessonId);
    if (!lesson) throw new PortalError(400, "Aula inválida.");
    if (e.completedAt) return { completedLessons: e.completedLessons as string[], lessonProgress: progressFor(e.lessonProgress), completed: true };
    const progress = progressFor(e.lessonProgress);
    const current = { ...emptyLessonProgress(), ...(progress[lesson.id] ?? {}) };
    if (input.event === "lessonOpened") {
      if (lessonHasText(lesson) || lessonHasVideo(lesson) || lesson.materials.length)
        throw new PortalError(400, "Esta aula ainda possui requisitos de consumo pendentes.");
    } else if (input.event === "textEnd") {
      if (!lessonHasText(lesson)) throw new PortalError(400, "Esta aula não possui texto pendente de leitura.");
      current.textRead = true;
    } else {
      if (!lessonHasVideo(lesson) || !input.durationSeconds) throw new PortalError(400, "Evento de vídeo inválido para esta aula.");
      const sourceKey = lessonVideoSourceKey(lesson);
      if (!sourceKey) throw new PortalError(400, "Fonte de vídeo inválida para esta aula.");
      resetVideoProgressForSource(current, sourceKey);
      if (input.event === "videoStarted") {
        if (!current.videoStartedAt || !current.videoDurationSeconds) {
          current.videoStartedAt = new Date().toISOString();
          current.videoDurationSeconds = input.durationSeconds;
          current.videoWatchedThrough = 0;
          current.videoProgressAt = current.videoStartedAt;
        } else if (current.videoDurationSeconds &&
          Math.abs(input.durationSeconds - current.videoDurationSeconds) > Math.max(2, current.videoDurationSeconds * 0.05)) {
          throw new PortalError(409, "A duração do vídeo mudou. Atualize a página antes de continuar.");
        }
      } else if (input.event === "videoProgress") {
        if (current.videoCompleted) return { completedLessons: e.completedLessons as string[], lessonProgress: progress, completed: true };
        const duration = current.videoDurationSeconds ?? 0;
        if (!current.videoStartedAt || input.positionSeconds == null || input.positionSeconds < 0 ||
          !duration || Math.abs(input.durationSeconds - duration) > Math.max(2, duration * 0.05)) {
          throw new PortalError(409, "Inicie o vídeo antes de salvar o progresso.");
        }
        const advanced = videoWatchAdvance(
          current.videoWatchedThrough ?? 0,
          current.videoProgressAt ?? current.videoStartedAt,
          input.positionSeconds,
          duration,
          new Date(),
        );
        if (advanced === null) throw new PortalError(409, "O avanço não corresponde à reprodução contínua. Retome do último ponto salvo.");
        if (advanced > (current.videoWatchedThrough ?? 0)) {
          current.videoWatchedThrough = advanced;
          current.videoProgressAt = new Date().toISOString();
        }
      } else {
        const startedAt = current.videoStartedAt ? new Date(current.videoStartedAt).getTime() : NaN;
        const duration = current.videoDurationSeconds ?? 0;
        if (!Number.isFinite(startedAt) || duration <= 0 ||
          Math.abs(input.durationSeconds - duration) > Math.max(2, duration * 0.05) ||
          (current.videoWatchedThrough ?? 0) < duration - Math.min(1.5, duration * 0.1) ||
          !videoCompletionTimeSatisfied(current.videoStartedAt, new Date(), duration)) {
          throw new PortalError(409, "Assista ao vídeo até o fim antes de concluir esta aula.");
        }
        current.videoCompleted = true;
      }
    }
    progress[lesson.id] = current;
    const completedLessons = await persistLessonProgress(tx, e, content, progress);
    return { completedLessons, lessonProgress: progress, completed: completedLessons.includes(lesson.id) };
  });
}
export async function recordMaterialDownloaded(person: Person, enrollmentId: string, lessonId: string, materialIndex: number) {
  return db.transaction(async tx => {
    const [e] = await tx.select().from(enrollments).where(and(eq(enrollments.id, enrollmentId), eq(enrollments.personId, person.id))).for("update");
    if (!e) throw new PortalError(404, "Matrícula não encontrada.");
    const content = e.content as Content;
    const lesson = lessonFor(content, lessonId);
    if (!lesson || !Number.isInteger(materialIndex) || materialIndex < 0 || materialIndex >= lesson.materials.length)
      throw new PortalError(404, "Material não encontrado.");
    if (e.completedAt) return { saved: true, completedLessons: e.completedLessons as string[] };
    const progress = progressFor(e.lessonProgress);
    const current = { ...emptyLessonProgress(), ...(progress[lesson.id] ?? {}) };
    current.downloadedMaterials = [...new Set([...current.downloadedMaterials, materialIndex])].sort((a, b) => a - b);
    progress[lesson.id] = current;
    const completedLessons = await persistLessonProgress(tx, e, content, progress);
    return { saved: true, completedLessons };
  });
}
export async function submitQuiz(person: Person, data: unknown) {
  const { enrollmentId, answers } = z.object({ enrollmentId: z.string(), answers: z.unknown() }).parse(data);
  return db.transaction(async tx => {
    const [e] = await tx.select().from(enrollments).where(and(eq(enrollments.id, enrollmentId), eq(enrollments.personId, person.id))).for("update");
    if (!e) throw new PortalError(404, "Matrícula não encontrada.");
    const content = e.content as Content;
    const criteria = criteriaFor(content);
    if (e.completedAt) throw new PortalError(409, "Este treinamento já foi concluído; o resultado registrado não pode ser alterado.");
    const attemptsUsed = quizAttemptsUsed(e);
    if (attemptsUsed >= criteria.maxAttempts) throw new PortalError(409, "Limite de tentativas atingido.");
    const contentCompletedLessons = completedLessonIds(content, progressFor(e.lessonProgress));
    assertQuizPrerequisites(content, contentCompletedLessons);
    const result = grade(content, answers);
    const history = Array.isArray(e.quizHistory) ? e.quizHistory as Array<Record<string, unknown>> : [];
    const quizHistory = [...history, { answers: result.answers, score: result.score, attempt: attemptsUsed + 1, submittedAt: new Date().toISOString() }];
    const passed = result.score >= criteria.passingScore;
    const lessonsComplete = requiredLessonsComplete(content, contentCompletedLessons);
    const eligible = meetsCompletionCriteria(content, result.score, contentCompletedLessons);
    const completedAt = eligible ? new Date() : null;
    await tx.update(enrollments).set({
      ...result, quizAttempts: attemptsUsed + 1, quizHistory, completedAt,
    }).where(eq(enrollments.id, e.id));
    let certificateId: string | null = null;
    if (eligible) {
      const [department] = e.departmentId ? await tx.select().from(departments).where(eq(departments.id, e.departmentId)) : [];
      const [existingCertificate] = await tx.select().from(certificates).where(eq(certificates.enrollmentId, e.id));
      if (!existingCertificate) await tx.insert(certificates).values({
          id: randomUUID(), enrollmentId: e.id, recipient: person.name, training: content.title,
          department: department?.name ?? "Sem departamento", duration: content.duration,
        });
      const [certificate] = await tx.select().from(certificates).where(eq(certificates.enrollmentId, e.id));
      certificateId = certificate?.id ?? null;
    }
    return {
      score: result.score, passed, lessonsComplete, completed: eligible, certificateId,
      attemptsUsed: attemptsUsed + 1, attemptsRemaining: Math.max(0, criteria.maxAttempts - attemptsUsed - 1),
      passingScore: criteria.passingScore, requiresLessons: criteria.requireLessons,
    };
  });
}
export async function changePassword(person: Person, data: unknown) {
  if (!person.mustChangePassword) throw new PortalError(403, "A alteração de senha está disponível somente no primeiro acesso.");
  const input = z.object({ currentPassword: z.string().min(1).max(128), newPassword: z.string().min(8).max(128) }).parse(data);
  if (!passwordMatches(input.currentPassword, person.passwordHash)) throw new PortalError(400, "A senha atual está incorreta.");
  return db.transaction(async tx => {
    const [current] = await tx.select().from(people).where(eq(people.id, person.id)).for("update");
    if (!current?.mustChangePassword || !passwordMatches(input.currentPassword, current.passwordHash))
      throw new PortalError(409, "A senha foi alterada em outra sessão. Entre novamente.");
    await tx.update(people).set({ passwordHash: passwordHash(input.newPassword), mustChangePassword: false })
      .where(eq(people.id, person.id));
    return { saved: true, mustChangePassword: false };
  });
}
export async function recordActivity(person: Person, data: unknown) {
  const input = z.object({
    enrollmentId: z.string().min(1).optional(),
    seconds: z.number().int().min(0).max(30),
    intervalEnd: z.string().datetime(),
  }).parse(data);
  return db.transaction(async tx => {
    // Serialize every tab/course for this person, not just one enrollment.
    await tx.select({ id: people.id }).from(people).where(eq(people.id, person.id)).for("update");
    const [e] = input.enrollmentId ? await tx.select().from(enrollments)
      .where(and(eq(enrollments.id, input.enrollmentId), eq(enrollments.personId, person.id))).for("update") : [];
    if (input.enrollmentId && !e) throw new PortalError(404, "Matrícula não encontrada.");
    const now = new Date();
    const [existing] = await tx.select().from(personActivity).where(eq(personActivity.personId, person.id));
    if (!existing) {
      await tx.insert(personActivity).values({ personId: person.id, creditedThrough: now });
      return { saved: true, countedSeconds: 0 };
    }
    const intervalEnd = new Date(input.intervalEnd);
    const allowed = activityIntervalCredit(existing.creditedThrough, now, input.seconds, intervalEnd);
    if (!allowed) return { saved: true, countedSeconds: 0 };
    await tx.update(personActivity).set({
      creditedThrough: new Date(Math.min(intervalEnd.getTime(), now.getTime())),
      portalSeconds: existing.portalSeconds + (e ? 0 : allowed),
    }).where(eq(personActivity.personId, person.id));
    if (e) await tx.update(enrollments).set({
      activeSeconds: e.activeSeconds + allowed, activityUpdatedAt: now,
    }).where(eq(enrollments.id, e.id));
    return { saved: true, countedSeconds: allowed };
  });
}
export async function submitFeedback(person: Person, data: unknown) {
  const input = z.object({ enrollmentId: z.string(), rating: z.number().int().min(1).max(5), comment: z.string().trim().max(600) }).parse(data);
  return db.transaction(async tx => {
    const [e] = await tx.select().from(enrollments).where(and(eq(enrollments.id, input.enrollmentId), eq(enrollments.personId, person.id))).for("update");
    if (!e || !e.completedAt) throw new PortalError(400, "Conclua o quiz antes de enviar feedback.");
    const [existing] = await tx.select().from(feedbacks).where(eq(feedbacks.enrollmentId, e.id));
    if (existing) await tx.update(feedbacks).set({ rating: input.rating, comment: input.comment, sentAt: new Date() })
      .where(eq(feedbacks.id, existing.id));
    else await tx.insert(feedbacks).values({ id: randomUUID(), ...input });
    const [saved] = await tx.select().from(feedbacks).where(eq(feedbacks.enrollmentId, e.id));
    return saved;
  });
}
