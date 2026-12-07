import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, Award, BookOpen, Building2, Check, CheckCircle2, ChevronDown, ChevronRight, Clock3,
  Download, ExternalLink, FileText, GraduationCap, HardHat, Play, ShieldCheck, Star, Users, VideoOff,
} from 'lucide-react';
import { Link, useLocation } from 'wouter';
import { lessonHasVideo } from '@workspace/portal-video';
import { YoutubeLessonVideo } from './components/YoutubeLessonVideo';
import { TrainingCardIcon } from './components/TrainingCardIcon';
import { supportTextDisplayHtml } from './lib/support-text';
import type { Content, Enrollment, Lesson, LessonProgress, PortalState } from './portalTypes';
import { Shell } from './shell';
import { PortalLogo } from './components/PortalLogo';
import {
  certificateUrl, downloadFileUrl, enrollmentProgress, enrollmentStatus, errorMessage,
  fileUrl, formatDate, initials, lessonMaterialViewUrl, lessonsOf, pct, sessionKey, stateKey, useAction, useVideoProgress, useCertificateVerification, type CourseStatus,
} from './lib/portal';

type Filter = 'Todos' | 'Em andamento' | 'Não iniciados' | 'Concluídos';
const imageMeta: Record<string, { image: string; alt: string; icon: typeof Building2; required?: boolean }> = {
  onboarding: { image: 'https://images.unsplash.com/photo-1497366754035-f200968a6e72?auto=format&fit=crop&w=960&q=80', alt: 'Escritório corporativo contemporâneo com mesas de trabalho junto às janelas', icon: Building2, required: true },
  'politicas-ti': { image: 'https://images.unsplash.com/photo-1516321318423-f06f85e504b3?auto=format&fit=crop&w=960&q=80', alt: 'Profissional trabalhando com segurança em um computador portátil', icon: ShieldCheck, required: true },
  cipa: { image: 'https://images.unsplash.com/photo-1521737711867-e3b97375f902?auto=format&fit=crop&w=960&q=80', alt: 'Equipe colaborando em uma conversa de trabalho', icon: HardHat },
};
function metaFor(e: Enrollment) {
  const base = imageMeta[e.trainingId] ?? imageMeta[e.content.id];
  if (!e.content.imageId) return base;
  return { ...base, image: fileUrl(e.content.imageId), alt: `Imagem do treinamento ${e.content.title}` };
}

function mine(state: PortalState) {
  return state.enrollments.filter((e) => e.personId === state.user.id);
}
function summarize(list: Enrollment[]) {
  const st = list.map(enrollmentStatus);
  return { total: list.length, ongoing: st.filter((s) => s === 'Em andamento').length, complete: st.filter((s) => s === 'Concluído').length, notStarted: st.filter((s) => s === 'Não iniciado').length };
}
const firstName = (name: string) => name.split(' ')[0] ?? name;
const lessonHasVisibleText = (lesson: Lesson) => !!lesson.summary.trim() || lesson.notes.some(note => !!note.trim());

export function DashboardPage({ state }: { state: PortalState }) {
  const list = mine(state);
  const counts = summarize(list);
  return <Shell user={state.user} active="/" count={list.length} title={`Olá, ${firstName(state.user.name)}`} description="Acompanhe seus treinamentos corporativos e escolha seu próximo passo.">
    <section className="stats" aria-label="Resumo dos treinamentos">
      <Stat label="Atribuídos" value={counts.total} /><Stat label="Em andamento" value={counts.ongoing} /><Stat label="Concluídos" value={counts.complete} /><Stat label="Não iniciados" value={counts.notStarted} />
    </section>
    <section aria-labelledby="dashboard-courses-heading">
      <div className="section-heading"><div><h2 id="dashboard-courses-heading">Seus treinamentos</h2><p>Treinamentos atribuídos a você pela administração.</p></div><Link href="/courses" className="text-link" data-testid="link-view-courses">Ver meus cursos <ChevronRight size={16} /></Link></div>
      {list.length ? <div className="course-grid">{list.map((e) => <CourseCard key={e.id} enrollment={e} />)}</div> : <NoAssignments />}
    </section>
    <PersistNote />
  </Shell>;
}
function NoAssignments() {
  return <div className="empty-state" data-testid="empty-assignments"><GraduationCap size={31} /><h3>Nenhum treinamento atribuído</h3><p>Quando a administração atribuir um treinamento a você ou ao seu setor, ele aparecerá aqui.</p></div>;
}
function Stat({ label, value }: { label: string; value: number | string }) {
  return <div className="stat" data-testid={`stat-${label.toLowerCase().replaceAll(' ', '-')}`}><b>{value}</b><span>{label}</span></div>;
}
function CourseCard({ enrollment }: { enrollment: Enrollment }) {
  const course = enrollment.content;
  const cardMeta = metaFor(enrollment);
  const Icon = cardMeta?.icon ?? BookOpen;
  const progress = enrollmentProgress(enrollment);
  const status = enrollmentStatus(enrollment);
  const overdue = !!enrollment.dueAt && !enrollment.completedAt && new Date(enrollment.dueAt).getTime() < Date.now();
  const href = `/courses/${enrollment.id}`;
  return <article className="course-card" data-testid={`card-course-${enrollment.id}`}>
    <Link href={href} className="card-image-link" aria-label={`Abrir treinamento ${course.title}`} data-testid={`link-course-image-${enrollment.id}`}>{cardMeta ? <img src={cardMeta.image} alt={cardMeta.alt} loading="lazy" /> : <span className="card-image-fallback"><Icon size={30} strokeWidth={1.5} aria-hidden="true" /><small>{course.category}</small></span>}</Link>
    <div className="card-body">
      <div className="card-kicker"><span>{course.cardIcon ? <TrainingCardIcon name={course.cardIcon} /> : <Icon size={16} aria-hidden="true" />}{course.category}</span>{cardMeta?.required && <small>Obrigatório</small>}</div>
      <h3><Link href={href} data-testid={`link-course-title-${enrollment.id}`}>{course.title}</Link></h3>
      <p className="card-summary">{course.summary}</p>
      <div className="card-meta"><span><Clock3 size={15} />{course.duration}</span><span data-testid={`status-course-${enrollment.id}`}>{status}</span>{enrollment.dueAt && <span className={overdue ? 'overdue-label' : ''}>Prazo: {formatDate(enrollment.dueAt)}{overdue ? ' · Atrasado' : ''}</span>}</div>
      {progress > 0 && <div className="progress-block"><div><span>Progresso</span><b>{progress}%</b></div><div className="progress-track" role="progressbar" aria-label={`Progresso: ${progress}%`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><span style={{ width: `${progress}%` }} /></div></div>}
      <Link href={href} className="button button-primary card-action" data-testid={`button-open-course-${enrollment.id}`}>{status === 'Em andamento' ? 'Continuar treinamento' : status === 'Concluído' ? 'Revisar treinamento' : 'Ver treinamento'}<ChevronRight size={17} /></Link>
    </div>
  </article>;
}
function PersistNote() {
  return <p className="prototype-note" data-testid="notice-persisted"><FileText size={16} /> Seu progresso, respostas do quiz, feedback e certificados são registrados no servidor e ficam disponíveis no próximo acesso.</p>;
}

export function CatalogPage({ state }: { state: PortalState }) {
  const [filter, setFilter] = useState<Filter>('Todos');
  const filters: Filter[] = ['Todos', 'Em andamento', 'Não iniciados', 'Concluídos'];
  const list = mine(state);
  const counts = summarize(list);
  const map: Record<Filter, CourseStatus | null> = { Todos: null, 'Em andamento': 'Em andamento', 'Não iniciados': 'Não iniciado', Concluídos: 'Concluído' };
  const visible = list.filter((e) => !map[filter] || enrollmentStatus(e) === map[filter]);
  return <Shell user={state.user} active="/courses" count={list.length} title="Meus cursos" description="Treinamentos atribuídos para apoiar seu dia a dia na empresa.">
    <section aria-labelledby="catalog-heading">
      <div className="catalog-toolbar"><div><h2 id="catalog-heading">Todos os treinamentos</h2><p>{counts.total} atribuídos · {counts.ongoing} em andamento · {counts.complete} concluídos</p></div><div className="filter-group" role="group" aria-label="Filtrar treinamentos">{filters.map((option) => <button key={option} type="button" className={`filter-button ${filter === option ? 'selected' : ''}`} aria-pressed={filter === option} onClick={() => setFilter(option)} data-testid={`button-filter-${option.toLowerCase().replaceAll(' ', '-')}`}>{option}</button>)}</div></div>
      {!list.length ? <NoAssignments /> : visible.length ? <div className="course-grid">{visible.map((e) => <CourseCard key={e.id} enrollment={e} />)}</div> : <div className="empty-state" data-testid="empty-course-filter"><CheckCircle2 size={31} /><h3>Nenhum treinamento neste filtro</h3><p>Altere o filtro ou escolha um treinamento disponível.</p><button className="text-link button-text" onClick={() => setFilter('Todos')} type="button" data-testid="button-reset-filter">Ver todos os treinamentos</button></div>}
    </section>
  </Shell>;
}

export function CertificatesPage({ state }: { state: PortalState }) {
  const ids = new Set(mine(state).map((e) => e.id));
  const certs = state.certificates.filter((c) => ids.has(c.enrollmentId));
  return <Shell user={state.user} active="/certificates" count={ids.size} title="Certificados" description="Consulte aqui os certificados dos treinamentos concluídos.">
    <section aria-labelledby="certificates-heading"><div className="catalog-toolbar title-only"><div><h2 id="certificates-heading">Certificados de treinamento</h2><p>Emitidos automaticamente após o envio do quiz de cada treinamento.</p></div></div>
      {certs.length ? <div className="certificate-list">{certs.map((c) => <div className="certificate-row" key={c.id} data-testid={`row-certificate-${c.id}`}><div className="certificate-title"><Award size={21} /><div><h3>{c.training}</h3><p>Emitido em {formatDate(c.issuedAt)} · {c.duration} · {c.recipient}</p></div></div><a href={certificateUrl(c.id)} className="button button-outline" download data-testid={`button-download-certificate-${c.id}`}><Download size={16} /> Baixar certificado</a></div>)}</div>
        : <div className="empty-state certificate-empty" data-testid="empty-certificates"><Award size={34} /><h3>Seus certificados aparecerão aqui</h3><p>Conclua o quiz de um treinamento para que o certificado seja emitido.</p><Link href="/courses" className="button button-primary" data-testid="link-courses-from-certificates"><BookOpen size={16} /> Ver meus cursos</Link></div>}
    </section>
  </Shell>;
}

export function CertificateVerificationPage({ certificateId }: { certificateId: string }) {
  const query = useCertificateVerification(certificateId);
  const certificate = query.data;
  return <div className="login-page"><main className="login-card verification-card">
    <div className="brand with-logo"><PortalLogo className="portal-logo-image" /></div>
    {query.isLoading ? <><h1>Verificando certificado</h1><p className="login-sub">Consultando o registro oficial do portal.</p></>
      : query.isError || !certificate?.verified ? <><span className="badge">Não verificado</span><h1>Certificado não localizado</h1><p className="login-sub">Não foi possível confirmar este identificador ou os critérios de conclusão.</p></>
      : <><span className="badge badge-on">Verificado</span>
        <h1>Certificado verificado</h1>
        <p className="login-sub">Este registro corresponde a uma conclusão armazenada no portal.</p>
        <dl className="verification-fields"><div><dt>Participante</dt><dd>{certificate.recipient}</dd></div><div><dt>Treinamento</dt><dd>{certificate.training}</dd></div><div><dt>Emissão</dt><dd>{formatDate(certificate.issuedAt)}</dd></div><div><dt>Identificador</dt><dd>{certificate.certificateId}</dd></div></dl>
        <p className="hint-text">A verificação confirma o registro interno do portal, não uma acreditação acadêmica ou profissional.</p>
      </>}
  </main></div>;
}

export function ProfilePage({ state }: { state: PortalState }) {
  const list = mine(state);
  const counts = summarize(list);
  const dept = state.departments.find((d) => d.id === state.user.departmentId)?.name ?? 'Sem setor';
  return <Shell user={state.user} active="/profile" count={list.length} title="Minha conta" description="Consulte seus dados e seu percurso no portal.">
    <section className="profile-panel" aria-labelledby="profile-heading" data-testid="profile-panel">
      <div className="profile-head"><span className="avatar avatar-large">{initials(state.user.name)}</span><div><h2 id="profile-heading">{state.user.name}</h2><p>{state.user.role === 'admin' ? 'Administrador' : `Colaborador · ${dept}`}</p><small>Dados mantidos pela administração do portal</small></div></div>
      <dl className="profile-fields"><div><dt>E-mail corporativo</dt><dd>{state.user.email}</dd></div><div><dt>Setor</dt><dd>{dept}</dd></div><div><dt>Situação</dt><dd>{state.user.active ? 'Ativo' : 'Inativo'}</dd></div><div><dt>Certificados emitidos</dt><dd>{counts.complete}</dd></div></dl>
      {state.user.role === 'learner' && <div className="profile-journey"><h3><Users size={17} /> Seu percurso</h3><p>{counts.total} treinamentos atribuídos: {counts.ongoing} em andamento, {counts.complete} concluídos e {counts.notStarted} não iniciados.</p></div>}
    </section>
  </Shell>;
}

export function PasswordChangeForm({ user }: { user: PortalState['user'] }) {
  const action = useAction();
  const queryClient = useQueryClient();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (newPassword.length < 8) return setError('A nova senha deve ter pelo menos 8 caracteres.');
    if (newPassword !== confirm) return setError('A confirmação não corresponde à nova senha.');
    setError('');
    action.mutate({ action: 'changePassword', data: { currentPassword, newPassword } }, {
      onSuccess: () => {
        setSaved(true); setCurrentPassword(''); setNewPassword(''); setConfirm('');
        // PortalRoutes owns the redirect once this flag changes. An imperative
        // navigation here races its old forced-password guard and can remount this form.
        queryClient.setQueryData(sessionKey, { ...user, mustChangePassword: false });
      },
    });
  };
  return <section className="profile-panel password-panel" aria-labelledby="password-heading">
    <div className="profile-journey"><h3 id="password-heading">Crie sua senha pessoal</h3>
      <p>Esta é uma senha temporária. Defina uma senha pessoal para acessar o portal.</p>
      <form className="admin-form" onSubmit={submit}>
        <div className="form-field"><label htmlFor="current-password">Senha atual</label><input id="current-password" type="password" autoComplete="current-password" required value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} /></div>
        <div className="form-field"><label htmlFor="new-password">Nova senha</label><input id="new-password" type="password" autoComplete="new-password" required minLength={8} value={newPassword} onChange={e => setNewPassword(e.target.value)} /><small>Mínimo de 8 caracteres.</small></div>
        <div className="form-field"><label htmlFor="confirm-password">Confirme a nova senha</label><input id="confirm-password" type="password" autoComplete="new-password" required value={confirm} onChange={e => setConfirm(e.target.value)} /></div>
        {(error || action.isError) && <p className="alert-message" role="alert">{error || errorMessage(action.error)}</p>}
        {saved && <p className="success-message" role="status">Senha atualizada.</p>}
        <button className="button button-primary" disabled={action.isPending} type="submit">{action.isPending ? 'Salvando...' : 'Atualizar senha'}</button>
      </form>
    </div>
  </section>;
}

export function CoursePage({ state, enrollmentId }: { state: PortalState; enrollmentId: string }) {
  const enrollment = mine(state).find((e) => e.id === enrollmentId);
  if (!enrollment) return <Shell user={state.user} active="/courses" title="Treinamento não encontrado" description="Este treinamento não está atribuído a você."><Link href="/courses" className="back-link"><ArrowLeft size={16} /> Meus cursos</Link><div className="empty-state" data-testid="empty-course"><BookOpen size={31} /><h3>Treinamento indisponível</h3><p>O endereço pode estar incorreto ou a atribuição foi removida.</p></div></Shell>;
  return <CourseView key={enrollment.id} state={state} enrollment={enrollment} />;
}

function CourseView({ state, enrollment }: { state: PortalState; enrollment: Enrollment }) {
  const course = enrollment.content;
  const lessons = useMemo(() => lessonsOf(course), [course]);
  const queryClient = useQueryClient();
  const consumptionAction = useAction();
  const videoProgressAction = useVideoProgress();
  const quizAction = useAction();
  const feedbackAction = useAction();
  const submitted = enrollment.answers !== null;
  const completed = !!enrollment.completedAt;
  const criteria = enrollment.content.completionCriteria ?? { requireLessons: false, passingScore: 0, maxAttempts: 20 };
  const attemptsRemaining = Math.max(0, criteria.maxAttempts - enrollment.quizAttempts);
  const hasLessons = lessons.length > 0;
  const done = enrollment.completedLessons;
  const lessonsComplete = hasLessons && lessons.every(lesson => done.includes(lesson.id));
  const lessonProgress = enrollment.lessonProgress ?? {};
  const firstIncompleteIndex = lessons.findIndex(lesson => !done.includes(lesson.id));
  const feedback = state.feedbacks.find((f) => f.enrollmentId === enrollment.id);
  const certificate = state.certificates.find((c) => c.enrollmentId === enrollment.id);
  const [activeLessonId, setActiveLessonId] = useState('');
  const [videoError, setVideoError] = useState(false);
  const [expandedModule, setExpandedModule] = useState(course.modules[0]?.number ?? '');
  const [tab, setTab] = useState<1 | 2 | 3>(1);
  const [answers, setAnswers] = useState<(number | null)[]>(() => course.quiz.map((_, i) => enrollment.answers?.[i] ?? null));
  const [quizAttempted, setQuizAttempted] = useState(false);
  const [retryStarted, setRetryStarted] = useState(false);
  const answersMatchLastAttempt = enrollment.answers !== null &&
    answers.length === enrollment.answers.length &&
    answers.every((answer, index) => answer === enrollment.answers?.[index]);
  const quizFeedbackVisible = answersMatchLastAttempt &&
    Array.isArray(enrollment.quizFeedback) &&
    enrollment.quizFeedback.length === course.quiz.length;
  const quizAnswersChanged = enrollment.answers !== null && !retryStarted && !answersMatchLastAttempt;
  const [rating, setRating] = useState(feedback?.rating ?? 0);
  const [comment, setComment] = useState(feedback?.comment ?? '');
  const textEndRef = useRef<HTMLSpanElement>(null);
  const videoDurationRef = useRef(0);
  const maxVideoTimeRef = useRef(0);
  const videoStartPromise = useRef<Promise<unknown> | null>(null);
  const videoProgressQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const lastVideoProgressSentRef = useRef(0);
  useEffect(() => { if (feedback) { setRating(feedback.rating); setComment(feedback.comment); } }, [feedback?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const activeLesson = lessons.find((l) => l.id === activeLessonId);
  const activeProgress = activeLesson ? lessonProgress[activeLesson.id] : undefined;
  const richSupportHtml = activeLesson ? supportTextDisplayHtml(activeLesson.summary) : null;
  const progress = enrollmentProgress(enrollment);
  const selectLesson = (lesson: Lesson) => {
    const index = lessons.findIndex(item => item.id === lesson.id);
    if (index > firstIncompleteIndex && !done.includes(lesson.id)) return;
    setVideoError(false);
    videoDurationRef.current = 0;
    const savedWatchedThrough = lessonProgress[lesson.id]?.videoWatchedThrough ?? 0;
    maxVideoTimeRef.current = savedWatchedThrough;
    lastVideoProgressSentRef.current = savedWatchedThrough;
    videoStartPromise.current = null;
    videoProgressQueueRef.current = Promise.resolve();
    setActiveLessonId(lesson.id);
    if (!done.includes(lesson.id) && !lessonHasVisibleText(lesson) && !lessonHasVideo(lesson) && lesson.materials.length === 0) {
      consumptionAction.mutate({ action: 'consumption', data: { enrollmentId: enrollment.id, lessonId: lesson.id, event: 'lessonOpened' } });
    }
    setExpandedModule(course.modules.find((m) => m.lessons.some((i) => i.id === lesson.id))?.number ?? '');
    setTab(1);
  };
  useEffect(() => {
    const target = textEndRef.current;
    if (!target || !activeLesson || !lessonHasVisibleText(activeLesson) || activeProgress?.textRead || done.includes(activeLesson.id)) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        consumptionAction.mutate({ action: 'consumption', data: { enrollmentId: enrollment.id, lessonId: activeLesson.id, event: 'textEnd' } });
        observer.disconnect();
      }
    }, { threshold: 0.9 });
    observer.observe(target);
    return () => observer.disconnect();
  }, [activeLesson?.id, activeProgress?.textRead, done, enrollment.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const startOrContinue = () => { const next = lessons.find((l) => !done.includes(l.id)) ?? lessons[0]; if (next) selectLesson(next); };
  const answeredCount = answers.filter((a) => a !== null).length;
  const submitQuiz = () => {
    setQuizAttempted(true);
    if (answeredCount !== course.quiz.length) return;
    quizAction.mutate({ action: 'quiz', data: { enrollmentId: enrollment.id, answers } }, {
      onSuccess: () => {
        setRetryStarted(false);
        setTab(2);
      },
    });
  };
  const startNewQuizAttempt = () => {
    setAnswers(course.quiz.map(() => null));
    setQuizAttempted(false);
    setRetryStarted(true);
    quizAction.reset();
  };
  const beginVideo = (video: HTMLVideoElement) => {
    const durationSeconds = video.duration;
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || !activeLesson?.videoId) return;
    videoDurationRef.current = durationSeconds;
    if (!videoStartPromise.current) {
      videoStartPromise.current = consumptionAction.mutateAsync({
        action: 'consumption',
        data: { enrollmentId: enrollment.id, lessonId: activeLesson.id, event: 'videoStarted', durationSeconds },
      }).catch(() => undefined);
    }
  };
  const saveVideoProgress = (positionSeconds: number, durationSeconds: number, force = false) => {
    if (!activeLesson || !Number.isFinite(positionSeconds) || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return Promise.resolve();
    if (!force && positionSeconds - lastVideoProgressSentRef.current < 2) return videoProgressQueueRef.current;
    lastVideoProgressSentRef.current = positionSeconds;
    const request = videoProgressQueueRef.current.catch(() => undefined).then(async () => {
      await videoStartPromise.current;
      const result = await videoProgressAction.mutateAsync({
        enrollmentId: enrollment.id, lessonId: activeLesson.id, event: 'videoProgress',
        durationSeconds, positionSeconds,
      });
      const savedProgress = result?.lessonProgress && typeof result.lessonProgress === 'object'
        ? (result.lessonProgress as Record<string, LessonProgress>)[activeLesson.id]
        : undefined;
      if (savedProgress) maxVideoTimeRef.current = Math.max(maxVideoTimeRef.current, savedProgress.videoWatchedThrough ?? 0);
    });
    videoProgressQueueRef.current = request;
    return request;
  };
  const completeVideo = async () => {
    if (!activeLesson?.videoId || !videoDurationRef.current ||
      maxVideoTimeRef.current < videoDurationRef.current - 1.5) return;
    await saveVideoProgress(videoDurationRef.current, videoDurationRef.current, true);
    await videoStartPromise.current;
    consumptionAction.mutate({
      action: 'consumption',
      data: { enrollmentId: enrollment.id, lessonId: activeLesson.id, event: 'videoEnded', durationSeconds: videoDurationRef.current },
    });
  };
  const refreshAfterDownload = () => {
    window.setTimeout(() => void queryClient.invalidateQueries({ queryKey: stateKey }), 600);
  };
  const sendFeedback = () => feedbackAction.mutate({ action: 'feedback', data: { enrollmentId: enrollment.id, rating, comment: comment.trim() } });
  const n = course.quiz.length;
  return <Shell user={state.user} active="/courses" count={mine(state).length} title={course.title} description="Treinamento corporativo para o seu percurso na ONE.">
    <Link href="/courses" className="back-link" data-testid="link-back-to-courses"><ArrowLeft size={16} /> Meus cursos</Link>
    <section className="course-intro">
      <div className="course-intro-top"><span>{course.category.toLocaleUpperCase('pt-BR')}</span><span className="course-type"><ShieldCheck size={14} /> Treinamento corporativo</span></div>
      <h2>{course.title}</h2><p>{course.summary}</p>
      <div className="intro-facts"><span><Clock3 size={16} />{course.duration}</span><span><Play size={16} />{course.modules.length} módulos</span><span><FileText size={16} />{lessons.length} aulas</span><span data-testid="text-completed-lessons">{done.length} de {lessons.length} aulas concluídas</span></div>
    </section>
    <nav className="step-tabs" aria-label="Etapas do treinamento">
      {([{ id: 1, label: 'Conteúdo e Vídeos' }, { id: 2, label: 'Quiz de Fixação' }, { id: 3, label: 'Conclusão e Feedback' }] as const).map((item) => {
        const disabled = (item.id === 2 && !lessonsComplete) || (item.id === 3 && !completed);
        return <button type="button" key={item.id} className={`step-tab ${tab === item.id ? 'current' : ''} ${disabled ? 'disabled' : ''}`} aria-current={tab === item.id ? 'step' : undefined} aria-disabled={disabled} onClick={() => { if (!disabled) setTab(item.id); }} data-testid={`tab-course-${item.id}`}><span className="step-number">{item.id === 3 && completed ? <Check size={14} /> : item.id}</span><span>{item.label}</span></button>;
      })}
      {!lessonsComplete && !completed && <p>Conclua todas as aulas para liberar o Quiz de Fixação. A conclusão é registrada automaticamente.</p>}
      {lessonsComplete && !completed && <p>Todo o conteúdo foi concluído. O Quiz de Fixação está liberado.</p>}
    </nav>
    {tab === 1 && (activeLesson ? <div className="lesson-layout">
      <div className="lesson-main">
        <div className="lesson-title-row"><div><span className="eyebrow">Aula em andamento</span><h2>{activeLesson.title}</h2></div><span className="duration"><Clock3 size={15} />{activeLesson.duration}</span></div>
        {activeLesson.videoId ? <><video key={activeLesson.videoId} className="video-real" controls preload="metadata" src={fileUrl(activeLesson.videoId)}
            onLoadedMetadata={e => {
              const video = e.currentTarget;
              videoDurationRef.current = video.duration;
              const watchedThrough = activeProgress?.videoCompleted ? video.duration : activeProgress?.videoWatchedThrough ?? 0;
              maxVideoTimeRef.current = watchedThrough;
              lastVideoProgressSentRef.current = watchedThrough;
              if (watchedThrough > 0 && !activeProgress?.videoCompleted) video.currentTime = Math.min(watchedThrough, video.duration);
            }}
            onPlay={e => beginVideo(e.currentTarget)}
            onTimeUpdate={e => {
              const video = e.currentTarget;
              maxVideoTimeRef.current = Math.max(maxVideoTimeRef.current, video.currentTime);
              if (!activeProgress?.videoCompleted) void saveVideoProgress(video.currentTime, video.duration);
            }}
            onPause={e => {
              const video = e.currentTarget;
              if (!activeProgress?.videoCompleted && video.currentTime > 0) void saveVideoProgress(video.currentTime, video.duration, true);
            }}
            onSeeking={e => {
              const video = e.currentTarget;
              if (!activeProgress?.videoCompleted && video.currentTime > maxVideoTimeRef.current + 1) video.currentTime = maxVideoTimeRef.current;
            }}
            onEnded={e => {
              const video = e.currentTarget;
              if (Number.isFinite(video.duration)) {
                videoDurationRef.current = video.duration;
                maxVideoTimeRef.current = Math.max(maxVideoTimeRef.current, video.duration);
              }
              void completeVideo();
            }}
            onError={() => setVideoError(true)} aria-label={`Vídeo da aula ${activeLesson.title}`} data-testid="video-lesson">Seu navegador não reproduz este vídeo.</video>{videoError && <p className="alert-message" role="alert">Não foi possível reproduzir este vídeo. Confira a conexão ou a compatibilidade do formato com seu navegador. <a className="text-link" href={downloadFileUrl(activeLesson.videoId)}>Baixar vídeo para abrir em outro player</a></p>}</>
          : activeLesson.youtubeUrl ? <YoutubeLessonVideo key={activeLesson.id} url={activeLesson.youtubeUrl} title={activeLesson.title}
            resumeAt={activeProgress?.videoCompleted ? 0 : activeProgress?.videoWatchedThrough ?? 0}
            onStarted={durationSeconds => consumptionAction.mutateAsync({ action: 'consumption', data: { enrollmentId: enrollment.id, lessonId: activeLesson.id, event: 'videoStarted', durationSeconds } })}
            onProgress={(positionSeconds, durationSeconds) => videoProgressAction.mutateAsync({ enrollmentId: enrollment.id, lessonId: activeLesson.id, event: 'videoProgress', positionSeconds, durationSeconds })}
            onEnded={durationSeconds => consumptionAction.mutateAsync({ action: 'consumption', data: { enrollmentId: enrollment.id, lessonId: activeLesson.id, event: 'videoEnded', durationSeconds } })} />
          : activeLesson.kind === 'Vídeo' && <div className="video-player" role="note" aria-label="Aula sem vídeo anexado" data-testid="status-no-video"><div className="player-copy"><span className="player-icon"><VideoOff size={22} /></span><b>Esta aula não possui vídeo anexado</b><small>Estude pelo texto de apoio e materiais complementares.</small></div></div>}
        <section className="support-panel">
          <span className="eyebrow">Texto de apoio</span><h3>Resumo da aula</h3>{richSupportHtml === null ? <p className="lesson-summary">{activeLesson.summary}</p> : <div className="lesson-summary lesson-summary-rich" dangerouslySetInnerHTML={{ __html: richSupportHtml }} />}
          {activeLesson.notes.length > 0 && <><h4>Pontos importantes</h4><ul className="check-list">{activeLesson.notes.map((note) => <li key={note}><CheckCircle2 size={16} />{note}</li>)}</ul></>}
          {activeLesson.materials.length > 0 && <div className="materials"><h4>Materiais complementares</h4><p>Os materiais em PDF abrem em uma nova aba para consulta.</p><div className="material-actions">{activeLesson.materials.map((item, i) => <a key={i} className="material-button" href={lessonMaterialViewUrl(enrollment.id, activeLesson.id, i)} target="_blank" rel="noreferrer" onClick={refreshAfterDownload} aria-label={`Abrir material ${item.title} em PDF`} data-testid={`link-material-${i}`}><FileText size={16} />{item.title}<span className="material-open-label">Abrir PDF</span><ExternalLink size={14} /></a>)}</div></div>}
          {lessonHasVisibleText(activeLesson) && <span className="text-end-marker" ref={textEndRef} data-testid="status-text-end">Fim do texto de apoio</span>}
          {consumptionAction.isError && <p className="alert-message" role="alert">{errorMessage(consumptionAction.error)}</p>}
        </section>
      </div>
      <aside className="module-panel"><ProgressPanel progress={progress} done={done.length} total={lessons.length} submitted={completed} onContinue={startOrContinue} /><section className="side-module-list"><h3>Conteúdo do curso</h3><ModuleList course={course} activeLessonId={activeLesson.id} completed={done} firstIncompleteIndex={firstIncompleteIndex} expanded={expandedModule} onExpand={setExpandedModule} onSelect={selectLesson} /></section></aside>
    </div> : <div className="overview-layout">
      <div className="overview-main">
        <section className="overview-panel"><div className="overview-title"><div><span className="eyebrow">Sobre o treinamento</span><h3>O que você vai aprender</h3></div><BookOpen size={20} /></div><p>{course.summary}</p>{course.objectives.length > 0 && <ul className="objectives">{course.objectives.map((o) => <li key={o}><Check size={15} />{o}</li>)}</ul>}</section>
        <section className="module-list"><div className="module-list-heading"><div><span className="eyebrow">Trilha de aprendizagem</span><h3>Conteúdo do curso</h3></div><span>{course.modules.length} módulos · {course.duration} no total</span></div>{lessons.length ? <ModuleList course={course} activeLessonId={activeLessonId} completed={done} firstIncompleteIndex={firstIncompleteIndex} expanded={expandedModule} onExpand={setExpandedModule} onSelect={selectLesson} /> : <p className="inline-empty">Este treinamento ainda não possui aulas.</p>}</section>
      </div>
      <aside className="course-aside"><ProgressPanel progress={progress} done={done.length} total={lessons.length} submitted={completed} onContinue={startOrContinue} /><div className="next-step"><span><ChevronRight size={16} /></span><div><b>Seu próximo passo</b><p>{n ? `Conclua todas as aulas para liberar as ${n} ${n === 1 ? 'pergunta' : 'perguntas'} do quiz.` : 'Explore as aulas do treinamento.'}</p></div></div></aside>
    </div>)}
    {tab === 2 && lessonsComplete && <section className="quiz-panel"><span className="eyebrow">Etapa 2 · verificação de aprendizagem</span><h2>Quiz de Fixação</h2>
      {n === 0 ? <p className="quiz-intro">Este treinamento não possui perguntas de quiz.</p> : <>
        <p className="quiz-intro">Responda {n === 1 ? 'à pergunta' : `às ${n} perguntas`} sobre {course.category.toLocaleLowerCase('pt-BR')}. A nota mínima é {criteria.passingScore}%. Tentativas disponíveis: {attemptsRemaining}.</p>
        {course.quiz.map((q, qi) => {
          const feedback = quizFeedbackVisible ? enrollment.quizFeedback?.[qi] : undefined;
          return <fieldset className="quiz-question" key={qi}>
            <legend><b>{String(qi + 1).padStart(2, '0')}</b>{q.prompt}</legend>
            <div className="quiz-options">{q.options.map((option, oi) => {
              const correct = feedback?.correctAnswer === oi;
              const selected = answers[qi] === oi;
              const resultClass = feedback ? correct ? 'quiz-answer-correct' : 'quiz-answer-incorrect' : '';
              const resultLabel = feedback
                ? correct ? (selected ? 'Sua resposta · Correta' : 'Resposta correta')
                  : (selected ? 'Sua resposta · Incorreta' : 'Incorreta')
                : '';
              return <label key={oi} className={`quiz-option ${selected ? 'chosen' : ''} ${resultClass}`}>
                <input
                  type="radio"
                  name={`question-${enrollment.id}-${qi}`}
                  aria-label={`Pergunta ${qi + 1}: ${option}${feedback ? correct ? ', resposta correta' : ', resposta incorreta' : ''}`}
                  checked={selected}
                  disabled={completed || attemptsRemaining === 0 || quizAction.isPending || (submitted && !retryStarted)}
                  onChange={() => setAnswers((cur) => cur.map((a, i) => (i === qi ? oi : a)))}
                  data-testid={`input-quiz-${qi}-${oi}`}
                />
                <span className="quiz-option-text">{option}</span>
                {feedback && <span className="quiz-option-result">{resultLabel}</span>}
              </label>;
            })}</div>
            {feedback && <div className={`quiz-explanation ${feedback.isCorrect ? 'quiz-explanation-correct' : 'quiz-explanation-incorrect'}`} role="note" data-testid={`quiz-explanation-${qi}`}>
              <p className="quiz-question-result" role="status">{feedback.isCorrect ? 'Você acertou esta questão.' : 'Sua resposta não está correta.'}</p>
              <p><strong>Explicação: </strong>{feedback.explanation || 'A explicação ainda não foi cadastrada pela administração.'}</p>
            </div>}
          </fieldset>;
        })}
        {quizAttempted && answeredCount < n && <p className="alert-message" role="alert" data-testid="status-quiz-incomplete">Responda às {n} perguntas antes de enviar. Você respondeu {answeredCount} de {n}.</p>}
        {retryStarted && <p className="success-message" role="status" data-testid="status-quiz-retry-started">Nova tentativa iniciada. Todas as respostas estão em branco; o resultado anterior continua no histórico.</p>}
        {quizAction.isError && <p className="alert-message" role="alert">{errorMessage(quizAction.error)}</p>}
        {submitted && <p className={completed ? 'success-message' : 'alert-message'} role="status" data-testid="status-quiz-submitted">Última pontuação: {pct(enrollment.score)}. {completed ? 'Treinamento concluído e certificado disponível.' : enrollment.quizAttempts >= criteria.maxAttempts ? 'Limite de tentativas atingido.' : `Para concluir, atinja ${criteria.passingScore}%.`}</p>}
        {quizAnswersChanged && <p className="alert-message" role="status">Você alterou respostas desde a última tentativa. Envie novamente para receber a correção atualizada.</p>}
        {enrollment.quizHistory.length > 0 && <div className="attempt-history"><b>Histórico de tentativas</b>{enrollment.quizHistory.map((entry) => <p key={entry.attempt}>Tentativa {entry.attempt}: {pct(entry.score)} · {formatDate(entry.submittedAt)}</p>)}</div>}
        <div className="quiz-submit-row"><span>{lessonsComplete ? 'A nota mínima também é necessária para concluir.' : 'Conclua todas as aulas antes de enviar o quiz.'}</span><button className="button button-primary" disabled={quizAction.isPending || completed || attemptsRemaining === 0 || !lessonsComplete} onClick={submitted && !retryStarted ? startNewQuizAttempt : submitQuiz} type="button" data-testid="button-submit-quiz">{quizAction.isPending ? 'Enviando...' : submitted && !retryStarted ? 'Iniciar nova tentativa' : 'Enviar respostas'}<ChevronRight size={16} /></button></div>
      </>}
    </section>}
    {tab === 3 && completed && <section className="completion-wrap">
      <div className="feedback-panel"><span className="eyebrow">Sua experiência</span><h2>Feedback e avaliação</h2><p>{feedback ? `Feedback enviado em ${formatDate(feedback.sentAt)}. Obrigado pela contribuição.` : 'Seu feedback é enviado à administração de treinamentos somente ao clicar em enviar.'}</p>
        <fieldset className="rating-field" disabled={!!feedback}><legend>Como você avalia este treinamento?</legend><div className="star-line" role="radiogroup" aria-label="Avaliação de 1 a 5 estrelas">{[1, 2, 3, 4, 5].map((v) => <label key={v} title={`${v} ${v === 1 ? 'estrela' : 'estrelas'}`}><input type="radio" name={`rating-${enrollment.id}`} aria-label={`${v} ${v === 1 ? 'estrela' : 'estrelas'}`} checked={rating === v} onChange={() => setRating(v)} data-testid={`input-rating-${v}`} /><Star size={23} className={rating >= v ? 'star-filled' : ''} /></label>)}<span>{rating ? `${rating} de 5` : 'Selecione uma nota'}</span></div></fieldset>
        <label htmlFor="course-feedback" className="field-label">Comentário (opcional)</label><textarea id="course-feedback" maxLength={600} value={comment} disabled={!!feedback} onChange={(e) => setComment(e.target.value)} placeholder="O que foi útil? O que poderia ficar mais claro?" data-testid="input-course-feedback" />
        <div className="feedback-bottom"><span>{comment.length}/600 caracteres</span>{!feedback && <button className="button button-outline" disabled={!rating || feedbackAction.isPending} onClick={sendFeedback} type="button" data-testid="button-save-feedback">{feedbackAction.isPending ? 'Enviando...' : 'Enviar feedback'}</button>}</div>
        {!feedback && !rating && <p className="hint-text">Selecione uma nota de 1 a 5 para enviar.</p>}
        {feedbackAction.isError && <p className="alert-message" role="alert">{errorMessage(feedbackAction.error)}</p>}
        {feedback && <p role="status" className="saved-message" data-testid="status-feedback-saved">Feedback registrado para a administração.</p>}
      </div>
      <div className="completion-panel"><span className="completion-check"><CheckCircle2 size={25} /></span><div><span className="eyebrow">Treinamento concluído</span><h2>Parabéns pela conclusão!</h2><p>Você concluiu <strong>{course.title}</strong> em {formatDate(enrollment.completedAt)}. Pontuação registrada: {pct(enrollment.score)}.</p></div>{certificate ? <a className="button button-primary" href={certificateUrl(certificate.id)} download data-testid="button-download-certificate"><Download size={16} /> Baixar certificado</a> : <span className="hint-text">Certificado em emissão. Atualize em instantes.</span>}<small>HTML imprimível · {state.user.name} · {course.duration}</small></div>
    </section>}
  </Shell>;
}

function ModuleList({ course, activeLessonId, completed, firstIncompleteIndex, expanded, onExpand, onSelect }: { course: Content; activeLessonId: string; completed: string[]; firstIncompleteIndex: number; expanded: string; onExpand: (id: string) => void; onSelect: (lesson: Lesson) => void }) {
  return <div className="modules">{course.modules.map((module) => {
    const open = expanded === module.number;
    return <section key={module.number} className="module">
      <button type="button" className="module-toggle" aria-expanded={open} onClick={() => onExpand(open ? '' : module.number)} data-testid={`button-module-${module.number}`}><span><b>Módulo {module.number}</b><strong>{module.title}</strong><small>{module.lessons.length} aulas</small></span><ChevronDown size={17} className={open ? 'rotate' : ''} /></button>
      {open && <div className="lesson-list">{module.lessons.map((lesson) => {
        const index = course.modules.flatMap(item => item.lessons).findIndex(item => item.id === lesson.id);
        const locked = index > firstIncompleteIndex && !completed.includes(lesson.id);
        return <button key={lesson.id} type="button" disabled={locked} aria-disabled={locked} className={`lesson-item ${activeLessonId === lesson.id ? 'active' : ''} ${locked ? 'locked' : ''}`} onClick={() => onSelect(lesson)} data-testid={`button-select-lesson-${lesson.id}`}><span className="lesson-status">{completed.includes(lesson.id) ? <CheckCircle2 size={16} /> : lesson.kind === 'Vídeo' ? <Play size={14} /> : <FileText size={14} />}</span><span className="lesson-item-copy"><b>{lesson.title}</b><small>{lesson.kind} · {lesson.duration}{lesson.kind === 'Vídeo' && !lessonHasVideo(lesson) ? ' · sem vídeo anexado' : ''}{locked ? ' · conclua a aula anterior' : ''}</small></span><ChevronRight size={15} /></button>;
      })}</div>}
    </section>;
  })}</div>;
}
function ProgressPanel({ progress, done, total, submitted, onContinue }: { progress: number; done: number; total: number; submitted: boolean; onContinue: () => void }) {
  return <section className="progress-panel"><div className="panel-head"><span className="eyebrow">Seu percurso</span><h3>{submitted ? 'Treinamento concluído' : 'Progresso do treinamento'}</h3></div><div className="panel-content"><div className="progress-value"><span>{submitted ? 'Conclusão pelo quiz' : 'Conteúdo concluído'}</span><b>{progress}<small>%</small></b></div><div className="progress-track large" role="progressbar" aria-label={`Progresso: ${progress}%`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><span style={{ width: `${progress}%` }} /></div><p>{done} de {total} aulas concluídas automaticamente{submitted && ' · contagem independente do quiz'}</p><button className="button button-primary full-button" type="button" onClick={onContinue} disabled={!total} data-testid="button-continue-course"><Play size={15} fill="currentColor" />{submitted ? 'Revisar conteúdo' : done ? 'Continuar treinamento' : 'Iniciar treinamento'}</button><small>{submitted ? 'Quiz enviado · certificado disponível na conclusão' : 'Próxima aula disponível'}</small></div></section>;
}
