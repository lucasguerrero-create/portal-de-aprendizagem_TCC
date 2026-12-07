import { z } from "zod";
import sanitizeHtml from "sanitize-html";
import { lessonHasVideo, lessonVideoSourceKey, normalizeYoutubeUrl, YOUTUBE_URL_HELP } from "@workspace/portal-video";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { Enrollment, Person } from "@workspace/db";

const label = z.string().trim().min(1).max(300);
const draftLabel = z.string().max(300);
const material = z.object({ title: draftLabel, body: z.string().max(30000).default(""), uploadId: z.string().optional() });
const supportMarkupTag = /<\s*\/?\s*(?:table|thead|tbody|tfoot|tr|th|td|caption|colgroup|col|p|br|div|span|strong|b|em|i|u|s|ul|ol|li|h[1-6]|blockquote)\b/i;
const safeSupportStyles = {
  "*": {
    color: [/^(?:#[\da-f]{3,8}|rgba?\([\d\s.,%]+\)|[a-z]{1,20})$/i],
    "background-color": [/^(?:#[\da-f]{3,8}|rgba?\([\d\s.,%]+\)|[a-z]{1,20})$/i],
    "text-align": [/^(?:left|center|right|justify)$/i],
    "vertical-align": [/^(?:top|middle|bottom|baseline)$/i],
    "font-weight": [/^(?:normal|bold|[1-9]00)$/i],
    "font-style": [/^(?:normal|italic|oblique)$/i],
    "text-decoration": [/^(?:none|underline|line-through)$/i],
    "font-size": [/^\d+(?:\.\d+)?(?:px|pt|em|rem|%)$/i],
    "font-family": [/^[a-z\d ,"'-]{1,100}$/i],
    "line-height": [/^(?:normal|\d+(?:\.\d+)?(?:px|pt|em|rem|%)?)$/i],
    "border": [/^(?:(?:0|\d+(?:\.\d+)?)(?:px|pt|em)?\s+)?(?:none|solid|dashed|dotted|double)(?:\s+(?:#[\da-f]{3,8}|[a-z]{1,20}))?$/i],
    "border-top": [/^(?:(?:0|\d+(?:\.\d+)?)(?:px|pt|em)?\s+)?(?:none|solid|dashed|dotted|double)(?:\s+(?:#[\da-f]{3,8}|[a-z]{1,20}))?$/i],
    "border-right": [/^(?:(?:0|\d+(?:\.\d+)?)(?:px|pt|em)?\s+)?(?:none|solid|dashed|dotted|double)(?:\s+(?:#[\da-f]{3,8}|[a-z]{1,20}))?$/i],
    "border-bottom": [/^(?:(?:0|\d+(?:\.\d+)?)(?:px|pt|em)?\s+)?(?:none|solid|dashed|dotted|double)(?:\s+(?:#[\da-f]{3,8}|[a-z]{1,20}))?$/i],
    "border-left": [/^(?:(?:0|\d+(?:\.\d+)?)(?:px|pt|em)?\s+)?(?:none|solid|dashed|dotted|double)(?:\s+(?:#[\da-f]{3,8}|[a-z]{1,20}))?$/i],
    "border-collapse": [/^(?:collapse|separate)$/i],
    padding: [/^(?:\d+(?:\.\d+)?(?:px|pt|em|rem|%)?\s*){1,4}$/i],
    width: [/^(?:\d+(?:\.\d+)?(?:px|pt|em|rem|%)?|auto)$/i],
    height: [/^(?:\d+(?:\.\d+)?(?:px|pt|em|rem|%)?|auto)$/i],
  },
};
const supportHtmlOptions: sanitizeHtml.IOptions = {
  allowedTags: [
    "address", "b", "blockquote", "br", "caption", "col", "colgroup", "div", "em",
    "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "li", "ol", "p", "s",
    "span", "strong", "sub", "sup", "table", "tbody", "td", "tfoot", "th",
    "thead", "tr", "u", "ul",
  ],
  allowedAttributes: {
    "*": ["style"],
    table: ["border", "cellpadding", "cellspacing", "width"],
    col: ["span", "width"],
    colgroup: ["span", "width"],
    td: ["colspan", "rowspan", "align", "valign", "width", "height"],
    th: ["colspan", "rowspan", "scope", "align", "valign", "width", "height"],
  },
  allowedStyles: safeSupportStyles,
};
export function sanitizeLessonSupportText(value: string) {
  return supportMarkupTag.test(value) ? sanitizeHtml(value, supportHtmlOptions) : value;
}
const lessonSummary = z.string().max(30000).transform(sanitizeLessonSupportText);
const lesson = z.object({
  id: label, title: draftLabel, kind: z.enum(["Vídeo", "Leitura"]), duration: z.string().max(100),
  summary: lessonSummary, notes: z.array(z.string().max(3000)).max(100), materials: z.array(material).max(30),
  videoId: z.string().optional(),
  youtubeUrl: z.string().max(2048).transform((value, ctx) => {
    const normalized = normalizeYoutubeUrl(value);
    if (!normalized) { ctx.addIssue({ code: "custom", message: YOUTUBE_URL_HELP }); return z.NEVER; }
    return normalized;
  }).optional(),
}).refine(l => !(l.videoId && l.youtubeUrl), "Escolha apenas uma fonte de vídeo: arquivo ou YouTube.")
  .refine(l => l.kind !== "Leitura" || (!l.videoId && !l.youtubeUrl), "Aulas de leitura não podem ter vídeo anexado ou link do YouTube.");
export const contentSchema = z.object({
  id: z.string().optional(), title: label, category: z.string().max(300), duration: z.string().max(100),
  summary: z.string().max(30000), imageId: z.string().uuid().optional(), cardIcon: z.enum(["shield", "building", "hardhat", "users", "training", "send", "feedback", "award", "person", "metrics", "technology", "health", "documents", "environment", "service", "privacy", "ethics", "quality", "goals", "innovation", "maintenance", "partnership"]).optional(), objectives: z.array(z.string().max(3000)).max(100),
  completionCriteria: z.object({
    requireLessons: z.boolean().default(true),
    passingScore: z.number().int().min(0).max(100).default(70),
    maxAttempts: z.number().int().min(1).max(20).default(3),
  }).default({ requireLessons: true, passingScore: 70, maxAttempts: 3 }),
  modules: z.array(z.object({ number: label, title: draftLabel, lessons: z.array(lesson).max(100) })).max(100),
  quiz: z.array(z.object({
    prompt: draftLabel, options: z.array(draftLabel).min(2).max(10),
    answer: z.number().int().nonnegative(), explanation: z.string().max(4000).optional(),
  })
    .refine(q => q.answer < q.options.length, "Gabarito inválido.")).max(100),
}).superRefine((c, ctx) => {
  const ids = c.modules.flatMap(m => m.lessons.map(l => l.id));
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "IDs de aulas devem ser únicos." });
  if (new Set(c.modules.map(m => m.number)).size !== c.modules.length) ctx.addIssue({ code: "custom", message: "Números dos módulos devem ser únicos." });
});
export type Content = z.infer<typeof contentSchema>;
export type QuizAnswerFeedback = {
  selectedAnswer: number;
  correctAnswer: number;
  isCorrect: boolean;
  explanation: string;
};
export const departmentInput = z.object({ id: z.string().optional(), name: label, active: z.boolean() });
export const personInput = z.object({
  id: z.string().optional(), name: label, email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(128).optional(), departmentId: z.string().min(1), active: z.boolean(),
});
export function passwordHash(password: string) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}
export function passwordMatches(password: string, hash: string) {
  const [salt, value] = hash.split(":");
  const actual = scryptSync(password, salt, 64);
  const expected = Buffer.from(value, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
export function publicPerson(p: Person) {
  const { passwordHash: _, isDemo: _legacy, ...safe } = p;
  return safe;
}
export function safeContent(content: unknown) {
  const c = structuredClone(content) as Content;
  return {
    ...c,
    modules: c.modules.map(module => ({
      ...module,
      lessons: module.lessons.map(lesson => ({ ...lesson, summary: sanitizeLessonSupportText(lesson.summary) })),
    })),
    quiz: c.quiz.map(({ answer: _, explanation: __, ...q }) => q),
  };
}
export function quizAnswerFeedback(content: Content, answers: unknown): QuizAnswerFeedback[] | null {
  const parsed = z.array(z.number().int().nonnegative()).safeParse(answers);
  if (!parsed.success || parsed.data.length !== content.quiz.length ||
    parsed.data.some((answer, index) => answer >= content.quiz[index].options.length) ||
    content.quiz.some(question => !Number.isInteger(question.answer) ||
      question.answer < 0 || question.answer >= question.options.length)) return null;
  return content.quiz.map((question, index) => ({
    selectedAnswer: parsed.data[index],
    correctAnswer: question.answer,
    isCorrect: parsed.data[index] === question.answer,
    explanation: question.explanation?.trim() ?? "",
  }));
}
export function grade(content: Content, answers: unknown) {
  const a = z.array(z.number().int().nonnegative()).parse(answers);
  if (!content.quiz.length || a.length !== content.quiz.length || a.some((v, i) => v >= content.quiz[i].options.length))
    throw new PortalError(400, "Responda todas as perguntas com alternativas válidas.");
  // Floor so a stored integer score never exceeds the real percentage: with integer minimums,
  // floor(x) >= minimum exactly when x >= minimum (e.g. 2/3 = 66.67% must not become 67%).
  const correct = a.filter((v, i) => v === content.quiz[i].answer).length;
  return { answers: a, score: Math.floor(100 * correct / a.length) };
}
export function requiredLessonsComplete(content: Content, completedLessons: string[]) {
  const lessons = content.modules.flatMap(module => module.lessons);
  return lessons.length > 0 && lessons.every(lesson => completedLessons.includes(lesson.id));
}
export type LessonProgress = {
  textRead: boolean;
  videoStartedAt: string | null;
  videoDurationSeconds: number | null;
  videoWatchedThrough?: number;
  videoProgressAt?: string | null;
  videoSourceKey?: string | null;
  videoCompleted: boolean;
  downloadedMaterials: number[];
};
export type LessonProgressMap = Record<string, LessonProgress>;
export function emptyLessonProgress(): LessonProgress {
  return {
    textRead: false, videoStartedAt: null, videoDurationSeconds: null,
    videoWatchedThrough: 0, videoProgressAt: null, videoSourceKey: null,
    videoCompleted: false, downloadedMaterials: [],
  };
}
export function resetVideoProgressForSource(progress: LessonProgress, sourceKey: string) {
  // Older immutable enrollment snapshots had no source key; keep their verified progress.
  if (!progress.videoSourceKey) {
    progress.videoSourceKey = sourceKey;
    return false;
  }
  if (progress.videoSourceKey === sourceKey) return false;
  progress.videoStartedAt = null;
  progress.videoDurationSeconds = null;
  progress.videoWatchedThrough = 0;
  progress.videoProgressAt = null;
  progress.videoSourceKey = sourceKey;
  progress.videoCompleted = false;
  return true;
}
export function videoWatchAdvance(
  watchedThrough: number,
  progressAt: string | null,
  positionSeconds: number,
  durationSeconds: number,
  now: Date,
) {
  if (!Number.isFinite(positionSeconds) || positionSeconds < 0 ||
    !Number.isFinite(durationSeconds) || durationSeconds <= 0 ||
    positionSeconds > durationSeconds + 0.25 ||
    !Number.isFinite(watchedThrough) || watchedThrough < 0 || watchedThrough > durationSeconds + 0.25)
    return null;
  const current = Math.min(watchedThrough, durationSeconds);
  if (positionSeconds <= current) return current;
  const lastUpdate = progressAt ? Date.parse(progressAt) : NaN;
  if (!Number.isFinite(lastUpdate)) return null;
  const elapsedSeconds = Math.min(2, Math.max(0, (now.getTime() - lastUpdate) / 1000));
  // Keep the per-sample allowance small; background-tab gaps cannot authorize a large seek.
  const maximumAdvance = Math.min(elapsedSeconds * 4, 8);
  if (positionSeconds > current + maximumAdvance) return null;
  return Math.min(durationSeconds, positionSeconds);
}
export function lessonHasText(lesson: Content["modules"][number]["lessons"][number]) {
  return !!lesson.summary.trim() || lesson.notes.some(note => !!note.trim());
}
export function lessonIsComplete(lesson: Content["modules"][number]["lessons"][number], progress: LessonProgress | undefined) {
  if (!progress) return false;
  const state = progress;
  return (!lessonHasText(lesson) || state.textRead) &&
    (!lessonHasVideo(lesson) || state.videoCompleted) &&
    lesson.materials.every((_, index) => state.downloadedMaterials.includes(index));
}
export function completedLessonIds(content: Content, progress: LessonProgressMap | undefined) {
  const state = progress ?? {};
  return content.modules.flatMap(module => module.lessons)
    .filter(lesson => lessonIsComplete(lesson, state[lesson.id]))
    .map(lesson => lesson.id);
}
export function metrics(rows: Enrollment[]) {
  const eligible = rows.filter(e => (e.content as Content).quiz.length > 0);
  const answered = eligible.filter(e => e.score !== null);
  const completed = rows.filter(e => e.completedAt !== null).length;
  return {
    assigned: rows.length, completed, completionRate: rows.length ? Math.round(100 * completed / rows.length) : 0,
    quizEligible: eligible.length, quizAnswered: answered.length,
    quizRate: eligible.length ? Math.round(100 * answered.length / eligible.length) : 0,
    average: answered.length ? Math.round(answered.reduce((s, e) => s + e.score!, 0) / answered.length) : null,
  };
}
export function criteriaFor(content: Content) {
  return content.completionCriteria ?? { requireLessons: false, passingScore: 0, maxAttempts: 20 };
}
export function meetsCompletionCriteria(content: Content, score: number | null, completedLessons: string[]) {
  const criteria = criteriaFor(content);
  return score !== null && score >= criteria.passingScore &&
    (!criteria.requireLessons || requiredLessonsComplete(content, completedLessons));
}
/** A certificate is valid only for a concluded enrollment whose stored result meets its snapshot criteria. */
export function certificateEligible(enrollment: Pick<Enrollment, "content" | "score" | "completedLessons" | "completedAt">) {
  return !!enrollment.completedAt &&
    meetsCompletionCriteria(enrollment.content as Content, enrollment.score, enrollment.completedLessons as string[]);
}
export function quizAttemptsUsed(enrollment: Pick<Enrollment, "quizAttempts" | "quizHistory">) {
  const historyCount = Array.isArray(enrollment.quizHistory) ? enrollment.quizHistory.length : 0;
  return Math.max(enrollment.quizAttempts ?? 0, historyCount);
}
export function assertQuizPrerequisites(content: Content, completedLessons: string[]) {
  if (!requiredLessonsComplete(content, completedLessons))
    throw new PortalError(409, "Conclua todas as aulas obrigatórias antes de responder ao quiz. Nenhuma tentativa foi consumida.");
}
export type EnrollmentEvaluation = "not-attempted" | "approved" | "lessons-pending" | "failed-retryable" | "failed-exhausted";
export function enrollmentEvaluation(enrollment: Pick<Enrollment, "content" | "score" | "completedLessons" | "quizAttempts" | "quizHistory">): EnrollmentEvaluation {
  if (enrollment.score === null) return "not-attempted";
  const criteria = criteriaFor(enrollment.content as Content);
  if (enrollment.score >= criteria.passingScore) {
    return criteria.requireLessons && !requiredLessonsComplete(enrollment.content as Content, enrollment.completedLessons as string[])
      ? "lessons-pending"
      : "approved";
  }
  return quizAttemptsUsed(enrollment) >= criteria.maxAttempts ? "failed-exhausted" : "failed-retryable";
}
export function activeTimeCredit(lastActivityAt: Date | null, now: Date, requestedSeconds: number) {
  if (!lastActivityAt) return Math.min(requestedSeconds, 60);
  const elapsedMs = now.getTime() - lastActivityAt.getTime();
  if (elapsedMs < 29_500) return 0;
  const elapsed = Math.round(elapsedMs / 1000);
  return Math.max(0, Math.min(requestedSeconds, elapsed, 60));
}
export function activityIntervalCredit(creditedThrough: Date, now: Date, seconds: number, intervalEnd: Date) {
  const end = intervalEnd.getTime();
  if (!Number.isFinite(end) || end > now.getTime() + 2_000 || end < now.getTime() - 60_000) return 0;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 30) return 0;
  const start = Math.max(end - seconds * 1000, creditedThrough.getTime());
  return Math.max(0, Math.floor((Math.min(end, now.getTime()) - start) / 1000));
}

export function videoCompletionTimeSatisfied(startedAt: string | null, now: Date, durationSeconds: number) {
  const started = startedAt ? Date.parse(startedAt) : NaN;
  if (!Number.isFinite(started) || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return false;
  // Permit playback up to 4x speed with a 10% timing margin.
  return now.getTime() - started >= durationSeconds * 225;
}
export function initialAdminBootstrapEnabled(
  bootstrapFlag = process.env["PORTAL_INITIAL_ADMIN_BOOTSTRAP"],
) {
  return bootstrapFlag === "true";
}
export function canAuthenticatePortalPerson(
  person: Pick<Person, "role" | "active"> | undefined,
  requestedRole: Person["role"],
) {
  return !!person && person.active && person.role === requestedRole;
}
export function withoutLegacyMarker<T extends { isDemo: boolean }>({ isDemo: _, ...row }: T) { return row; }
const adminActions = new Set(["department", "deleteDepartment", "person", "training", "deleteTraining", "assign", "upload", "uploadComplete"]);
const learnerActions = new Set(["consumption", "quiz", "feedback", "activity"]);
export function canPerformPortalAction(role: Person["role"], mustChangePassword: boolean, action: string) {
  if (action === "changePassword") return mustChangePassword && (role === "admin" || role === "learner");
  if (mustChangePassword) return false;
  if (adminActions.has(action)) return role === "admin";
  return learnerActions.has(action) && role === "learner";
}
export class PortalError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export function attachmentIds(content: Content) {
  return [content.imageId, ...content.modules.flatMap(m => m.lessons.flatMap(l => [l.videoId, ...l.materials.map(a => a.uploadId)]))].filter((id): id is string => !!id);
}
export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
