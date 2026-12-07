import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  activeTimeCredit, activityIntervalCredit, assertQuizPrerequisites, canAuthenticatePortalPerson, canPerformPortalAction,
  contentSchema, criteriaFor, enrollmentEvaluation, escapeHtml, grade, initialAdminBootstrapEnabled,
  certificateEligible, meetsCompletionCriteria, metrics, quizAnswerFeedback, quizAttemptsUsed, passwordHash, passwordMatches, PortalError,
  attachmentIds, completedLessonIds, emptyLessonProgress, lessonIsComplete, requiredLessonsComplete, resetVideoProgressForSource, safeContent, type Content,
  videoCompletionTimeSatisfied, videoWatchAdvance,
} from "./portal-domain";
import { buildCertificatePdf, certificateVerificationUrl, portalPublicBaseUrl } from "./portal-certificate";
import type { Enrollment } from "@workspace/db";
import { classifyYoutubeOembedStatus, lessonVideoSourceKey, normalizeYoutubeUrl, VideoWatchRange, youtubeVideoId } from "@workspace/portal-video";

test("YouTube availability checks distinguish unavailable, provider-limited, and temporary responses", () => {
  assert.equal(classifyYoutubeOembedStatus(200), "available");
  assert.equal(classifyYoutubeOembedStatus(404), "unavailable");
  assert.equal(classifyYoutubeOembedStatus(401), "provider_limited");
  assert.equal(classifyYoutubeOembedStatus(403), "provider_limited");
  assert.equal(classifyYoutubeOembedStatus(429), "temporary_error");
  assert.equal(classifyYoutubeOembedStatus(503), "temporary_error");
  assert.equal(classifyYoutubeOembedStatus(400), "unknown");
});

test("YouTube links use exact HTTPS hosts and supported video paths, discarding untrusted parameters", () => {
  const id = "aqz-KE-bpKQ";
  for (const url of [
    `https://youtube.com/watch?v=${id}`, `https://www.youtube.com/watch?v=${id}&t=20&list=abc`,
    `https://m.youtube.com/watch?v=${id}`, `https://youtu.be/${id}?si=abc`,
    `https://www.youtube.com/shorts/${id}`, `https://www.youtube.com/embed/${id}?autoplay=1`,
    `https://www.youtube-nocookie.com/embed/${id}`,
  ]) {
    assert.equal(youtubeVideoId(url), id);
    assert.equal(normalizeYoutubeUrl(url), `https://www.youtube-nocookie.com/embed/${id}`);
  }
  for (const url of [
    "javascript:alert(1)", `http://youtube.com/watch?v=${id}`, `//youtube.com/watch?v=${id}`,
    `https://youtube.com.evil.test/watch?v=${id}`, `https://evil.test/?v=${id}`,
    `https://youtube.com@evil.test/watch?v=${id}`, `https://evil@youtube.com/watch?v=${id}`,
    `https://youtube.com:444/watch?v=${id}`, "https://youtube.com/playlist?list=123",
    `https://youtube.com/live/${id}`, "https://youtube.com/@channel", "https://youtu.be/invalid",
    `https://youtube.com/watch?v=${id}&v=${id}`, `https://youtube.com/redirect?q=https://youtu.be/${id}`,
    `https://youtu.be/${id}/more`, `https://youtube.com\\@evil.test/watch?v=${id}`,
  ]) assert.equal(normalizeYoutubeUrl(url), null, url);
});

test("YouTube normalization and single video source apply to drafts without altering legacy attachments", () => {
  const base = { id: "video", title: "", kind: "Vídeo", duration: "", summary: "", notes: [], materials: [{ title: "PDF", body: "", uploadId: "pdf" }] };
  const withLesson = (values: object) => ({ ...content, modules: [{ number: "1", title: "", lessons: [{ ...base, ...values }] }] });
  const saved = contentSchema.parse(withLesson({ youtubeUrl: "https://youtu.be/aqz-KE-bpKQ?t=20" }));
  assert.equal(saved.modules[0].lessons[0].youtubeUrl, "https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ");
  assert.deepEqual(attachmentIds(saved), ["pdf"]);
  assert.equal(contentSchema.safeParse(withLesson({ videoId: "old-upload", youtubeUrl: "https://youtu.be/aqz-KE-bpKQ" })).success, false);
  assert.equal(contentSchema.safeParse(withLesson({ youtubeUrl: "https://evil.test/video" })).success, false);
  assert.equal(contentSchema.safeParse(withLesson({ youtubeUrl: "" })).success, false);
  assert.equal(contentSchema.safeParse(withLesson({ kind: "Leitura", videoId: "old-upload" })).success, false);
  assert.equal(contentSchema.safeParse(withLesson({ kind: "Leitura", youtubeUrl: "https://youtu.be/aqz-KE-bpKQ" })).success, false);
  const legacy = contentSchema.parse(withLesson({ videoId: "old-upload" }));
  assert.deepEqual(attachmentIds(legacy), ["old-upload", "pdf"]);
  assert.equal(legacy.modules[0].lessons[0].youtubeUrl, undefined);
});

test("a YouTube lesson cannot complete from opening or reading alone, and continues to block quiz", () => {
  const lesson = { id: "yt", title: "YouTube", kind: "Vídeo" as const, duration: "", summary: "Texto", notes: [], materials: [], youtubeUrl: "https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ" };
  const course = { ...content, modules: [{ number: "1", title: "Module", lessons: [lesson] }] };
  const progress = { ...emptyLessonProgress(), textRead: true };
  assert.equal(lessonIsComplete(lesson, progress), false);
  assert.throws(() => assertQuizPrerequisites(course, completedLessonIds(course, { yt: progress })));
  progress.videoStartedAt = new Date().toISOString();
  assert.equal(lessonIsComplete(lesson, progress), false);
  progress.videoCompleted = true;
  assert.deepEqual(completedLessonIds(course, { yt: progress }), ["yt"]);
  assert.doesNotThrow(() => assertQuizPrerequisites(course, ["yt"]));
});

test("YouTube watch range rejects seeking to the end and accepts contiguous accelerated playback", () => {
  const range = new VideoWatchRange(0, 12);
  assert.equal(range.watchedThrough, 12);
  assert.equal(range.ended(60), false);
  assert.equal(range.sample(59, 250, true), false);
  assert.equal(range.watchedThrough, 12);
  for (let i = 13; i <= 60; i++) assert.equal(range.sample(i, 250 + (i - 12) * 250, true), true);
  assert.equal(range.ended(60), true);
  assert.equal(range.ended(Infinity), false);
  const paused = new VideoWatchRange(0);
  paused.sample(0.5, 250, false);
  assert.equal(paused.watchedThrough, 0);
  assert.equal(paused.sample(60, 60000, true), false, "a background timer gap must not credit an arbitrary seek");
});

test("video watch checkpoints allow contiguous accelerated playback, reject jumps and protect the watermark across tabs", () => {
  const t0 = new Date("2026-11-09T12:00:00.000Z");
  assert.equal(videoWatchAdvance(0, t0.toISOString(), 4, 60, new Date(t0.getTime() + 1000)), 4);
  assert.equal(videoWatchAdvance(0, t0.toISOString(), 4.01, 60, new Date(t0.getTime() + 1000)), null);
  assert.equal(videoWatchAdvance(4, new Date(t0.getTime() + 1000).toISOString(), 8, 60, new Date(t0.getTime() + 2000)), 8);
  assert.equal(videoWatchAdvance(8, new Date(t0.getTime() + 2000).toISOString(), 7, 60, new Date(t0.getTime() + 2100)), 8,
    "a stale second tab cannot lower the saved watch range");
  assert.equal(videoWatchAdvance(8, new Date(t0.getTime() + 2000).toISOString(), 17, 60, new Date(t0.getTime() + 12000)), null,
    "a background gap has a bounded allowance");
  assert.equal(videoWatchAdvance(8, t0.toISOString(), 61, 60, new Date(t0.getTime() + 10000)), null);
});

test("video source changes reset only video credit, while new enrollment progress is empty", () => {
  const youtube = { id: "yt", youtubeUrl: "https://youtu.be/aqz-KE-bpKQ" };
  const file = { videoId: "file-1" };
  assert.equal(lessonVideoSourceKey(youtube), "youtube:aqz-KE-bpKQ");
  assert.equal(lessonVideoSourceKey(file), "file:file-1");
  const progress = { ...emptyLessonProgress(), textRead: true, videoStartedAt: "2026-11-09T12:00:00.000Z",
    videoDurationSeconds: 60, videoWatchedThrough: 40, videoProgressAt: "2026-11-09T12:00:10.000Z",
    videoSourceKey: "youtube:aqz-KE-bpKQ", videoCompleted: true, downloadedMaterials: [0] };
  assert.equal(resetVideoProgressForSource(progress, "youtube:aqz-KE-bpKQ"), false);
  assert.equal(resetVideoProgressForSource(progress, "file:file-1"), true);
  assert.equal(progress.videoWatchedThrough, 0);
  assert.equal(progress.videoStartedAt, null);
  assert.equal(progress.videoCompleted, false);
  assert.equal(progress.textRead, true);
  assert.deepEqual(progress.downloadedMaterials, [0]);
  const legacy = { ...emptyLessonProgress(), videoWatchedThrough: 38, videoCompleted: true };
  assert.equal(resetVideoProgressForSource(legacy, "youtube:aqz-KE-bpKQ"), false);
  assert.equal(legacy.videoWatchedThrough, 38);
  assert.equal(legacy.videoCompleted, true);
  assert.equal(emptyLessonProgress().videoWatchedThrough, 0);
  assert.equal(emptyLessonProgress().videoSourceKey, null);
});

test("person interval watermark rejects replay, overlap, stale/future and excessive credit", () => {
  const base = new Date("2026-01-01T00:00:00Z");
  const end = new Date(base.getTime() + 30_000);
  assert.equal(activityIntervalCredit(base, end, 30, end), 30);
  assert.equal(activityIntervalCredit(end, end, 30, end), 0);
  assert.equal(activityIntervalCredit(new Date(end.getTime() - 5_000), end, 30, end), 5);
  assert.equal(activityIntervalCredit(base, end, 31, end), 0);
  assert.equal(activityIntervalCredit(base, end, 1.5, end), 0);
  assert.equal(activityIntervalCredit(base, end, 0, end), 0);
  assert.equal(activityIntervalCredit(base, end, 30, new Date(end.getTime() + 10_000)), 0);
  assert.equal(activityIntervalCredit(base, new Date(end.getTime() + 61_000), 30, end), 0);
});

const content: Content = { id: "test", title: "Test", category: "test", duration: "1 min", summary: "", objectives: [], completionCriteria: { requireLessons: false, passingScore: 0, maxAttempts: 3 }, modules: [],
  quiz: [{ prompt: "Question", options: ["Yes", "No"], answer: 0, explanation: "A primeira resposta é correta por este motivo." }, { prompt: "Another", options: ["Yes", "No"], answer: 1, explanation: "A segunda resposta é correta por este motivo." }] };
const row = (values: Partial<Enrollment> = {}) => ({ id: "e", personId: "p", trainingId: "t", departmentId: null, content, completedLessons: [],
  answers: null, score: null, assignedAt: new Date(), completedAt: null, ...values } as Enrollment);
test("empty metrics distinguish zero from no quiz average", () => {
  assert.deepEqual(metrics([]), { assigned: 0, completed: 0, completionRate: 0, quizEligible: 0, quizAnswered: 0, quizRate: 0, average: null });
});
test("metrics use enrollments, quiz denominator and latest score including zero", () => {
  const result = metrics([row({ score: 0, answers: [1, 0], completedAt: new Date() }), row({ score: 100, completedAt: new Date() }),
    row(), row({ content: { ...content, quiz: [] } })]);
  assert.deepEqual(result, { assigned: 4, completed: 2, completionRate: 50, quizEligible: 3, quizAnswered: 2, quizRate: 67, average: 50 });
});
test("quiz rejects missing, extra, fractional and out-of-bounds answers", () => {
  for (const invalid of [[], [0], [0, 1, 1], [0, 9], [0, -1], [0, 0.5], ["0", 1], null]) assert.throws(() => grade(content, invalid));
});
test("zero score still produces a valid completion result", () => {
  assert.deepEqual(grade(content, [1, 0]), { answers: [1, 0], score: 0 });
});
test("learner content removes answer keys without mutating persisted source", () => {
  assert.equal("answer" in safeContent(content).quiz[0], false);
  assert.equal("explanation" in safeContent(content).quiz[0], false);
  assert.equal(content.quiz[0].answer, 0);
  assert.equal(content.quiz[0].explanation, "A primeira resposta é correta por este motivo.");
});
test("lesson support text keeps pasted tables and safe formatting while removing unsafe HTML", () => {
  const summary = '<table style="border-collapse:collapse"><tbody><tr><th colspan="2" style="background-color:#dce6f1" onclick="alert(1)">Cabeçalho</th></tr><tr><td>Conteúdo</td><td><img src=x onerror="alert(2)"><script>alert(3)</script><b>Seguro</b></td></tr></tbody></table>';
  const input = {
    ...content,
    modules: [{ number: "01", title: "Módulo", lessons: [{ id: "tabela", title: "Aula", kind: "Leitura" as const, duration: "", summary, notes: [], materials: [] }] }],
  };
  const saved = contentSchema.parse(input);
  const savedSummary = saved.modules[0].lessons[0].summary;
  assert.match(savedSummary, /<table/i);
  assert.match(savedSummary, /colspan="2"/i);
  assert.match(savedSummary, /background-color:\s*#dce6f1/i);
  assert.match(savedSummary, /<b>Seguro<\/b>/i);
  assert.doesNotMatch(savedSummary, /onclick|onerror|<script|<img|javascript:/i);

  const legacy = { ...content, modules: [{ number: "01", title: "Módulo", lessons: [{ id: "legacy", title: "Aula", kind: "Leitura" as const, duration: "", summary: "Linha um\nLinha dois", notes: [], materials: [] }] }] };
  assert.equal(contentSchema.parse(legacy).modules[0].lessons[0].summary, "Linha um\nLinha dois");
});
test("quiz answer feedback reveals the correct option and explanation only after a complete attempt", () => {
  assert.equal(quizAnswerFeedback(content, null), null);
  assert.deepEqual(quizAnswerFeedback(content, [1, 1]), [
    { selectedAnswer: 1, correctAnswer: 0, isCorrect: false, explanation: "A primeira resposta é correta por este motivo." },
    { selectedAnswer: 1, correctAnswer: 1, isCorrect: true, explanation: "A segunda resposta é correta por este motivo." },
  ]);
  assert.equal(quizAnswerFeedback(content, [1]), null);
  assert.equal(quizAnswerFeedback(content, [9, 1]), null);
});
test("password hashing is salted and rejects incorrect passwords", () => {
  const hash = passwordHash("Example123!");
  assert.notEqual(hash, passwordHash("Example123!"));
  assert.equal(passwordMatches("Example123!", hash), true);
  assert.equal(passwordMatches("wrong", hash), false);
});
test("editable certificate content is escaped", () => {
  assert.equal(escapeHtml(`<script>"&'</script>`), "&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;");
});
test("content rejects invalid answer keys and duplicate lesson IDs", () => {
  assert.equal(contentSchema.safeParse({ ...content, quiz: [{ ...content.quiz[0], answer: 2 }] }).success, false);
  const lesson = { id: "same", title: "Title", kind: "Leitura", duration: "", summary: "", notes: [], materials: [] };
  assert.equal(contentSchema.safeParse({ ...content, modules: [{ number: "1", title: "A", lessons: [lesson, lesson] }] }).success, false);
});
test("training card images are accepted and included in learner file access", () => {
  const imageId = "a13fcd98-9d1a-4c72-9509-1f38fc804a36";
  const lesson = { id: "lesson", title: "", kind: "Vídeo" as const, duration: "", summary: "", notes: [], materials: [{ title: "", body: "", uploadId: "material-id" }], videoId: "video-id" };
  const saved = contentSchema.parse({ ...content, imageId, modules: [{ number: "01", title: "", lessons: [lesson] }] });
  assert.equal(saved.imageId, imageId);
  assert.deepEqual(attachmentIds(saved), [imageId, "video-id", "material-id"]);
  assert.equal(contentSchema.safeParse({ ...content, imageId: "invalid-id" }).success, false);
});
test("training card line-icon choices are saved and arbitrary values are rejected", () => {
  assert.equal(contentSchema.parse({ ...content, cardIcon: "shield" }).cardIcon, "shield");
  for (const cardIcon of ["technology", "health", "documents", "environment", "service", "privacy", "ethics", "quality", "goals", "innovation", "maintenance", "partnership"]) {
    assert.equal(contentSchema.parse({ ...content, cardIcon }).cardIcon, cardIcon);
  }
  assert.equal(contentSchema.parse(content).cardIcon, undefined, "legacy trainings keep their default category icon");
  assert.equal(contentSchema.safeParse({ ...content, cardIcon: "unlisted" }).success, false);
});
test("new content receives server-controlled completion rules while legacy snapshots retain compatibility", () => {
  const parsed = contentSchema.parse({ ...content, completionCriteria: undefined });
  assert.deepEqual(parsed.completionCriteria, { requireLessons: true, passingScore: 70, maxAttempts: 3 });
  assert.deepEqual(criteriaFor({ ...content, completionCriteria: undefined } as unknown as Content), { requireLessons: false, passingScore: 0, maxAttempts: 20 });
});
test("required lessons block quiz eligibility until all lesson IDs are recorded", () => {
  const lesson = { id: "required", title: "Required", kind: "Leitura" as const, duration: "", summary: "", notes: [], materials: [] };
  const required: Content = { ...content, completionCriteria: { requireLessons: true, passingScore: 70, maxAttempts: 2 }, modules: [{ number: "1", title: "Module", lessons: [lesson] }] };
  assert.equal(requiredLessonsComplete(required, []), false);
  assert.equal(meetsCompletionCriteria(required, 100, []), false);
  assert.equal(requiredLessonsComplete(required, ["required"]), true);
  assert.equal(meetsCompletionCriteria(required, 70, ["required"]), true);
});
test("lesson completion requires consumed text, full video, and every material download", () => {
  const lesson = { id: "mixed", title: "Mixed", kind: "Vídeo" as const, duration: "", summary: "Read this", notes: ["Point"], materials: [{ title: "Text", body: "Body" }, { title: "File", body: "", uploadId: "upload" }], videoId: "video" };
  const mixed: Content = { ...content, modules: [{ number: "1", title: "Module", lessons: [lesson] }] };
  const initial = emptyLessonProgress();
  assert.equal(lessonIsComplete(lesson, initial), false);
  initial.textRead = true;
  initial.videoStartedAt = new Date().toISOString();
  initial.videoDurationSeconds = 60;
  initial.videoCompleted = true;
  initial.downloadedMaterials = [0];
  assert.equal(lessonIsComplete(lesson, initial), false);
  initial.downloadedMaterials.push(1);
  assert.equal(lessonIsComplete(lesson, initial), true);
  assert.deepEqual(completedLessonIds(mixed, { mixed: initial }), ["mixed"]);
  assert.deepEqual(completedLessonIds(mixed, {}), []);
  const noRequirements = { ...lesson, id: "empty", summary: "", notes: [], materials: [], videoId: undefined };
  assert.equal(lessonIsComplete(noRequirements, undefined), false);
  assert.equal(lessonIsComplete(noRequirements, emptyLessonProgress()), true);
});
test("video completion accepts 4x playback while rejecting premature completion", () => {
  const startedAt = "2026-10-30T13:00:00.000Z";
  const duration = 1_162.628133;
  const fastPlaybackEnd = new Date(Date.parse(startedAt) + Math.ceil(duration * 225));
  assert.equal(videoCompletionTimeSatisfied(startedAt, fastPlaybackEnd, duration), true);
  assert.equal(videoCompletionTimeSatisfied(startedAt, new Date(fastPlaybackEnd.getTime() - 1), duration), false);
  assert.equal(videoCompletionTimeSatisfied(startedAt, new Date(Date.parse(startedAt) + duration * 100), duration), false);
  assert.equal(videoCompletionTimeSatisfied(null, fastPlaybackEnd, duration), false);
});
test("quiz prerequisite is mandatory even when legacy course settings make lessons optional", () => {
  const lesson = { id: "mandatory", title: "Mandatory", kind: "Leitura" as const, duration: "", summary: "Text", notes: [], materials: [] };
  const legacy: Content = { ...content, completionCriteria: { requireLessons: false, passingScore: 0, maxAttempts: 20 }, modules: [{ number: "1", title: "Module", lessons: [lesson] }] };
  assert.throws(() => assertQuizPrerequisites(legacy, []), error => error instanceof PortalError && error.status === 409);
  assert.doesNotThrow(() => assertQuizPrerequisites(legacy, ["mandatory"]));
});
test("direct quiz prerequisite guard rejects before grading and leaves retry eligibility intact", () => {
  const lesson = { id: "required", title: "Required", kind: "Leitura" as const, duration: "", summary: "", notes: [], materials: [] };
  const required: Content = { ...content, completionCriteria: { requireLessons: true, passingScore: 70, maxAttempts: 1 }, modules: [{ number: "1", title: "Module", lessons: [lesson] }] };
  assert.throws(() => assertQuizPrerequisites(required, []), error =>
    error instanceof PortalError && error.status === 409 && error.message.includes("Nenhuma tentativa foi consumida"));
  assert.doesNotThrow(() => assertQuizPrerequisites(required, ["required"]));
});
test("quiz evaluation separates approval, retryable failure and exhausted attempts", () => {
  const limited: Content = { ...content, completionCriteria: { requireLessons: false, passingScore: 70, maxAttempts: 2 } };
  assert.equal(enrollmentEvaluation(row({ content: limited, score: 80, quizAttempts: 1 })), "approved");
  assert.equal(enrollmentEvaluation(row({ content: limited, score: 40, quizAttempts: 1 })), "failed-retryable");
  assert.equal(enrollmentEvaluation(row({ content: limited, score: 40, quizAttempts: 2 })), "failed-exhausted");
});
test("activity credit tolerates jitter, handles irregular intervals and blocks duplicate heartbeats", () => {
  let lastActivityAt: Date | null = null;
  let now = new Date("2026-10-27T12:00:00.000Z");
  let total = 0;
  for (let i = 0; i < 10; i++) {
    now = new Date(now.getTime() + 29_999);
    const credited = activeTimeCredit(lastActivityAt, now, 30);
    assert.equal(credited, 30);
    total += credited;
    lastActivityAt = now;
  }
  assert.equal(total, 300);
  assert.equal(activeTimeCredit(lastActivityAt, new Date(now.getTime() + 120), 30), 0);
  assert.equal(activeTimeCredit(lastActivityAt, new Date(now.getTime() + 31_250), 60), 31);
  assert.equal(activeTimeCredit(lastActivityAt, new Date(now.getTime() + 45_500), 60), 46);
  assert.equal(activeTimeCredit(lastActivityAt, new Date(now.getTime() + 90_000), 60), 60);
  assert.equal(activeTimeCredit(null, now, 30), 30);
});
test("initial administrator bootstrap requires explicit authorization", () => {
  assert.equal(initialAdminBootstrapEnabled("false"), false);
  assert.equal(initialAdminBootstrapEnabled(""), false);
  assert.equal(initialAdminBootstrapEnabled("true"), true);
});
test("normal login checks active identity and requested role, independent of legacy markers", () => {
  const learner = { role: "learner", active: true };
  assert.equal(canAuthenticatePortalPerson(learner, "learner"), true);
  assert.equal(canAuthenticatePortalPerson(learner, "admin"), false);
  assert.equal(canAuthenticatePortalPerson({ ...learner, active: false }, "learner"), false);
  assert.equal(canAuthenticatePortalPerson(undefined, "admin"), false);
});
test("password change is limited to the mandatory first-access flow", () => {
  for (const role of ["admin", "learner"] as const) {
    assert.equal(canPerformPortalAction(role, false, "changePassword"), false);
    assert.equal(canPerformPortalAction(role, true, "changePassword"), true);
    assert.equal(canPerformPortalAction(role, true, "training"), false);
  }
  assert.equal(canPerformPortalAction("learner", false, "training"), false);
  assert.equal(canPerformPortalAction("learner", false, "department"), false);
  assert.equal(canPerformPortalAction("admin", false, "deleteDepartment"), true);
  assert.equal(canPerformPortalAction("learner", false, "deleteDepartment"), false);
  assert.equal(canPerformPortalAction("admin", true, "deleteDepartment"), false);
  assert.equal(canPerformPortalAction("admin", false, "deleteTraining"), true);
  assert.equal(canPerformPortalAction("learner", false, "deleteTraining"), false);
  assert.equal(canPerformPortalAction("admin", true, "deleteTraining"), false);
  assert.equal(canPerformPortalAction("admin", false, "lesson"), false);
  assert.equal(canPerformPortalAction("learner", false, "lesson"), false);
  assert.equal(canPerformPortalAction("learner", false, "consumption"), true);
  assert.equal(canPerformPortalAction("admin", false, "quiz"), false);
});
test("certificate PDF overlays recipient data on the supplied template and keeps public verification", async () => {
  const publicBaseUrl = portalPublicBaseUrl("https://portal.example/");
  const verificationUrl = certificateVerificationUrl("test-certificate-unique-id", publicBaseUrl);
  assert.equal(verificationUrl, "https://portal.example/verify/test-certificate-unique-id");
  const pdf = await buildCertificatePdf({
    id: "test-certificate-unique-id",
    recipient: "Pessoa Teste",
    training: "Treinamento de teste",
    duration: "1 hora",
    issuedAt: new Date("2026-10-27T12:00:00.000Z"),
    verificationUrl,
  });
  assert.equal(pdf.subarray(0, 5).toString("ascii"), "%PDF-");
  assert.ok(pdf.length > 800);
  assert.ok(pdf.subarray(-20).toString("latin1").includes("%%EOF"));
  const pdfText = pdf.toString("latin1");
  assert.ok(pdfText.includes("/URI"), "PDF link annotation should be clickable");
  assert.ok(pdfText.includes(verificationUrl), "PDF should contain the complete verification URL");
  const rendered = await PDFDocument.load(pdf);
  assert.equal(rendered.getPageCount(), 1);
  assert.ok(Math.abs(rendered.getPage(0).getWidth() - 842.25) < 0.1, "the landscape template dimensions should be preserved");
  assert.throws(() => portalPublicBaseUrl("http://portal.example"));
});

test("quiz score never rounds up past the real percentage", () => {
  const three: Content = { ...content, quiz: [0, 1, 2].map(i => ({ prompt: `Q${i}`, options: ["A", "B"], answer: 0 })) };
  assert.equal(grade(three, [0, 0, 1]).score, 66, "2 of 3 is 66.67%, stored as 66");
  assert.equal(grade(three, [0, 0, 0]).score, 100);
  assert.equal(grade(three, [1, 1, 1]).score, 0);
  const criteria = { requireLessons: false, passingScore: 67, maxAttempts: 3 };
  assert.equal(meetsCompletionCriteria({ ...three, completionCriteria: criteria }, grade(three, [0, 0, 1]).score, []), false);
  const ten: Content = { ...content, completionCriteria: { requireLessons: false, passingScore: 70, maxAttempts: 3 },
    quiz: Array.from({ length: 10 }, (_, i) => ({ prompt: `Q${i}`, options: ["A", "B"], answer: 0 })) };
  const answers = (correct: number) => Array.from({ length: 10 }, (_, i) => (i < correct ? 0 : 1));
  assert.equal(meetsCompletionCriteria(ten, grade(ten, answers(0)).score, []), false);
  assert.equal(meetsCompletionCriteria(ten, grade(ten, answers(6)).score, []), false);
  assert.equal(meetsCompletionCriteria(ten, grade(ten, answers(7)).score, []), true, "exactly at the minimum passes");
  assert.equal(meetsCompletionCriteria(ten, grade(ten, answers(9)).score, []), true);
});
test("certificates require a concluded enrollment that meets its snapshot criteria", () => {
  const strict: Content = { ...content, completionCriteria: { requireLessons: false, passingScore: 70, maxAttempts: 3 } };
  assert.equal(certificateEligible(row({ content: strict, score: 100, completedAt: new Date() })), true);
  assert.equal(certificateEligible(row({ content: strict, score: 100, completedAt: null })), false);
  assert.equal(certificateEligible(row({ content: strict, score: 0, completedAt: new Date() })), false);
  assert.equal(certificateEligible(row({ content: strict, score: null, completedAt: new Date() })), false);
});
test("attempt limit counts the larger of the counter and the recorded history", () => {
  assert.equal(quizAttemptsUsed({ quizAttempts: 1, quizHistory: [{}, {}] } as Enrollment), 2);
  assert.equal(quizAttemptsUsed({ quizAttempts: 3, quizHistory: [] } as Enrollment), 3);
});
