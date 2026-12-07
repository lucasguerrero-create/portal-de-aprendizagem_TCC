import { createContext, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, Award, Download, FileText, GraduationCap, Image as ImageIcon, Pencil, Plus, Search, Send, Trash2, Upload, Video, X } from 'lucide-react';
import { Link, useLocation } from 'wouter';
import { normalizeYoutubeUrl, youtubeVideoId, YOUTUBE_URL_HELP, type YoutubeAvailabilityResult, type YoutubeAvailabilityStatus } from '@workspace/portal-video';
import { SupportTextEditor } from './components/SupportTextEditor';
import type { Content, Department, Lesson, Person, PortalState, Training } from './portalTypes';
import { trainingCardIconOptions } from './components/TrainingCardIcon';
import { serializeCsv } from './lib/csv';
import { Shell } from './shell';
import { certificateUrl, checkYoutubeAvailability, downloadFileUrl, errorMessage, fileUrl, formatDate, lessonsOf, pct, uploadFile, useAction, useInvitationConfig, useRetryInvitations } from './lib/portal';

const uid = (p: string) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const norm = (s: string) => s.toLocaleLowerCase('pt-BR').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function youtubeAvailabilityMessage(status: YoutubeAvailabilityStatus) {
  return ({
    available: 'Metadados encontrados; a reprodução e a incorporação não são garantidas.',
    unavailable: 'Indisponibilidade confirmada nesta consulta: o YouTube retornou 404.',
    provider_limited: 'O YouTube limitou o acesso (401/403); não é possível confirmar se o vídeo foi removido.',
    temporary_error: 'Falha temporária de rede, limite ou servidor; tente novamente mais tarde.',
    unknown: 'Resposta inconclusiva do YouTube; não confirma disponibilidade.',
  })[status];
}
const UploadBusy = createContext<(busy: boolean) => void>(() => {});

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const elements = () => Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]') ?? []);
    elements()[0]?.focus();
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
      if (e.key === 'Tab') {
        const list = elements(), first = list[0], last = list.at(-1);
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      }
    };
    window.addEventListener('keydown', h);
    return () => { window.removeEventListener('keydown', h); previous?.focus(); };
  }, []);
  return <div className="dialog-backdrop" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}><section ref={dialog} className="material-dialog" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div className="dialog-head"><div><span className="eyebrow">Administração</span><h2 id="modal-title">{title}</h2></div><button type="button" className="icon-button" aria-label="Fechar" onClick={onClose} data-testid="button-close-modal"><X size={19} /></button></div>{children}</section></div>;
}
function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return <div className="form-field"><label htmlFor={id} id={`${id}-label`}>{label}</label>{children}{hint && <small id={`${id}-hint`}>{hint}</small>}</div>;
}
function Alert({ children }: { children: ReactNode }) { return <p className="alert-message" role="alert">{children}</p>; }
function Badge({ on, yes = 'Ativo', no = 'Inativo' }: { on: boolean; yes?: string; no?: string }) { return <span className={`badge ${on ? 'badge-on' : ''}`}>{on ? yes : no}</span>; }
function Empty({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return <div className="empty-state"><GraduationCap size={31} /><h3>{title}</h3><p>{text}</p>{children}</div>;
}

export function AdminDashboard({ state }: { state: PortalState }) {
  const [period, setPeriod] = useState({ from: '', to: '' });
  const [department, setDepartment] = useState('');
  const [training, setTraining] = useState('');
  const peopleById = new Map(state.people.map(p => [p.id, p]));
  const visible = state.enrollments.filter(e => {
    const assigned = new Date(e.assignedAt).toISOString().slice(0, 10);
    return (!period.from || assigned >= period.from) && (!period.to || assigned <= period.to) &&
      (!department || e.departmentId === department) && (!training || e.trainingId === training);
  });
  const completed = visible.filter(e => e.completedAt).length;
  const quizEligible = visible.filter(e => e.content.quiz.length > 0).length;
  const answered = visible.filter(e => e.score !== null);
  const average = answered.length ? Math.round(answered.reduce((sum, e) => sum + (e.score ?? 0), 0) / answered.length) : null;
  const completionRate = visible.length ? Math.round(completed * 100 / visible.length) : 0;
  const quizRate = quizEligible ? Math.round(answered.length * 100 / quizEligible) : 0;
  const approved = visible.filter(e => e.evaluation === 'approved').length;
  const failedRetryable = visible.filter(e => e.evaluation === 'failed-retryable').length;
  const failedExhausted = visible.filter(e => e.evaluation === 'failed-exhausted').length;
  const failed = failedRetryable + failedExhausted;
  const byDepartment = state.departments.map(d => {
    const rows = visible.filter(e => e.departmentId === d.id);
    const done = rows.filter(e => e.completedAt).length;
    const results = rows.filter(e => e.score !== null);
    const quizCount = rows.filter(e => e.content.quiz.length > 0).length;
    return { id: d.id, name: d.name, assigned: rows.length, completed: done, completionRate: rows.length ? Math.round(done * 100 / rows.length) : 0, quizEligible: quizCount, quizAnswered: results.length, quizRate: quizCount ? Math.round(results.length * 100 / quizCount) : 0, average: results.length ? Math.round(results.reduce((s, e) => s + (e.score ?? 0), 0) / results.length) : null };
  }).filter(d => d.assigned > 0);
  const trainingTotals = new Map<string, { title: string; assigned: number; completed: number; activeSeconds: number; scoreTotal: number; scoreCount: number }>();
  const employeeTotals = new Map<string, { name: string; assigned: number; completed: number; activeSeconds: number; scoreTotal: number; scoreCount: number }>();
  visible.forEach(e => {
    const trainingKey = `${e.trainingId}\u0000${e.content.title}`;
    const trainingRow = trainingTotals.get(trainingKey) ?? { title: e.content.title, assigned: 0, completed: 0, activeSeconds: 0, scoreTotal: 0, scoreCount: 0 };
    trainingRow.assigned += 1;
    trainingRow.completed += Number(!!e.completedAt);
    trainingRow.activeSeconds += e.activeSeconds;
    if (e.score !== null) { trainingRow.scoreTotal += e.score; trainingRow.scoreCount += 1; }
    trainingTotals.set(trainingKey, trainingRow);
    const employeeRow = employeeTotals.get(e.personId) ?? { name: peopleById.get(e.personId)?.name ?? 'Colaborador', assigned: 0, completed: 0, activeSeconds: 0, scoreTotal: 0, scoreCount: 0 };
    employeeRow.assigned += 1;
    employeeRow.completed += Number(!!e.completedAt);
    employeeRow.activeSeconds += e.activeSeconds;
    if (e.score !== null) { employeeRow.scoreTotal += e.score; employeeRow.scoreCount += 1; }
    employeeTotals.set(e.personId, employeeRow);
  });
  const byTrainingTime = [...trainingTotals.entries()].sort((a, b) => b[1].activeSeconds - a[1].activeSeconds);
  const byEmployeeTime = [...employeeTotals.entries()].sort((a, b) => b[1].activeSeconds - a[1].activeSeconds);
  const evaluationLabel = (e: PortalState['enrollments'][number]) => ({
    approved: 'Aprovado',
    'lessons-pending': 'Aprovado no quiz · aulas pendentes',
    'failed-retryable': 'Reprovado · novas tentativas disponíveis',
    'failed-exhausted': 'Reprovado · tentativas esgotadas',
    'not-attempted': 'Quiz não respondido',
  }[e.evaluation] ?? 'Quiz não respondido');
  const attemptsUsed = (e: PortalState['enrollments'][number]) => Math.max(e.quizAttempts, e.quizHistory.length);
  const durationLabel = (seconds: number) => {
    const minutes = Math.floor(seconds / 60);
    return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
  };
  const downloadCsv = () => {
    const headers = ['Colaborador', 'Departamento', 'Treinamento', 'Atribuído em', 'Prazo', 'Situação do treinamento', 'Resultado do quiz', 'Nota mais recente (%)', 'Tentativas utilizadas', 'Limite de tentativas', 'Tempo ativo (segundos)'];
    const rows = visible.map(e => [
      peopleById.get(e.personId)?.name ?? '',
      state.departments.find(d => d.id === e.departmentId)?.name ?? 'Sem departamento',
      e.content.title, e.assignedAt, e.dueAt ?? '',
      e.completedAt ? 'Concluído' : e.completedLessons.length ? 'Em andamento' : 'Não iniciado',
      evaluationLabel(e), e.score ?? '', attemptsUsed(e),
      e.content.completionCriteria?.maxAttempts ?? 20, e.activeSeconds,
    ]);
    const blob = new Blob([serializeCsv(headers, rows)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob); const link = document.createElement('a');
    link.href = url; link.download = 'indicadores-one.csv'; link.click(); URL.revokeObjectURL(url);
  };
  const upcoming = visible.filter(e => e.dueAt && !e.completedAt && new Date(e.dueAt).getTime() < Date.now()).length;
  const filteredDepartments = new Set(visible.map(e => e.departmentId).filter(Boolean)).size;
  const filteredPeople = new Set(visible.map(e => e.personId)).size;
  return <Shell user={state.user} active="/admin" title="Painel de treinamentos" description="Indicadores calculados a partir das atribuições, quizzes e conclusões registradas.">
    <div className="filter-bar dashboard-filters">
      <label className="form-field">De<input type="date" value={period.from} onChange={e => setPeriod(p => ({ ...p, from: e.target.value }))} /></label>
      <label className="form-field">Até<input type="date" value={period.to} onChange={e => setPeriod(p => ({ ...p, to: e.target.value }))} /></label>
      <label className="select-inline"><span className="sr-only">Departamento</span><select value={department} onChange={e => setDepartment(e.target.value)}><option value="">Todos os departamentos</option>{state.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
      <label className="select-inline"><span className="sr-only">Treinamento</span><select value={training} onChange={e => setTraining(e.target.value)}><option value="">Todos os treinamentos</option>{state.trainings.map(t => <option key={t.id} value={t.id}>{t.content.title}</option>)}</select></label>
      <button type="button" className="button button-outline" onClick={downloadCsv}>Exportar CSV</button>
    </div>
    <section className="stats" aria-label="Desempenho"><Stat label="Atribuições no filtro" value={visible.length} /><Stat label="Concluídas" value={`${completed} · ${pct(completionRate)}`} /><Stat label="Quizzes respondidos" value={`${answered.length} de ${quizEligible} · ${pct(quizRate)}`} /><Stat label="Nota média" value={pct(average)} /></section>
    <section className="stats" aria-label="Resultados dos quizzes"><Stat label="Aprovados" value={approved} /><Stat label="Reprovados" value={failed} /><Stat label="Reprovados · novas tentativas disponíveis" value={failedRetryable} /><Stat label="Reprovados · tentativas esgotadas" value={failedExhausted} /></section>
    <section className="stats" aria-label="Atividade no filtro"><Stat label="Tempo ativo" value={durationLabel(visible.reduce((sum, e) => sum + e.activeSeconds, 0))} /><Stat label="Prazos vencidos" value={upcoming} /><Stat label="Departamentos no filtro" value={filteredDepartments} /><Stat label="Colaboradores no filtro" value={filteredPeople} /></section>
    <section className="dashboard-report-section" aria-labelledby="by-dept"><div className="section-heading"><div><h2 id="by-dept">Índice por departamento</h2><p>Atribuições contadas pelo departamento do colaborador no momento da atribuição.</p></div></div>
      {byDepartment.length ? <div className="table-wrap"><table className="data-table dashboard-report-table"><thead><tr><th scope="col">Setor</th><th scope="col">Atribuídos</th><th scope="col">Concluídos</th><th scope="col">Conclusão</th><th scope="col">Quiz respondido</th><th scope="col">Taxa de quiz</th><th scope="col">Média</th></tr></thead><tbody>{byDepartment.map(d => <tr key={d.id}><th scope="row">{d.name}</th><td>{d.assigned}</td><td>{d.completed}</td><td>{pct(d.completionRate)}</td><td>{d.quizAnswered} de {d.quizEligible}</td><td>{pct(d.quizRate)}</td><td>{pct(d.average)}</td></tr>)}</tbody></table></div> : <Empty title="Sem dados para os filtros" text="Altere o período ou os filtros. Nenhuma atribuição corresponde à seleção atual." />}
    </section>
    <section className="dashboard-report-section" aria-labelledby="time-by-training"><div className="section-heading"><div><h2 id="time-by-training">Tempo ativo por treinamento</h2><p>Tempo e notas consolidados somente para as atribuições visíveis pelos filtros.</p></div></div>
      {byTrainingTime.length ? <div className="table-wrap"><table className="data-table dashboard-report-table"><thead><tr><th scope="col">Treinamento</th><th scope="col">Atribuições</th><th scope="col">Concluídas</th><th scope="col">Tempo ativo</th><th scope="col">Nota média</th></tr></thead><tbody>{byTrainingTime.map(([id, row]) => <tr key={id}><th scope="row">{row.title}</th><td>{row.assigned}</td><td>{row.completed}</td><td>{durationLabel(row.activeSeconds)}</td><td>{row.scoreCount ? pct(Math.round(row.scoreTotal / row.scoreCount)) : '—'}</td></tr>)}</tbody></table></div> : <Empty title="Nenhum registro" text="Não há atribuições para o período e filtros selecionados." />}
    </section>
    <section className="dashboard-report-section" aria-labelledby="time-by-person"><div className="section-heading"><div><h2 id="time-by-person">Tempo ativo por colaborador</h2><p>Consolidado por colaborador, considerando apenas matrículas que correspondem aos filtros.</p></div></div>
      {byEmployeeTime.length ? <div className="table-wrap"><table className="data-table dashboard-report-table"><thead><tr><th scope="col">Colaborador</th><th scope="col">Atribuições</th><th scope="col">Concluídas</th><th scope="col">Tempo ativo</th><th scope="col">Nota média</th></tr></thead><tbody>{byEmployeeTime.map(([id, row]) => <tr key={id}><th scope="row">{row.name}</th><td>{row.assigned}</td><td>{row.completed}</td><td>{durationLabel(row.activeSeconds)}</td><td>{row.scoreCount ? pct(Math.round(row.scoreTotal / row.scoreCount)) : '—'}</td></tr>)}</tbody></table></div> : <Empty title="Nenhum registro" text="Não há atribuições para o período e filtros selecionados." />}
    </section>
  </Shell>;
}
function Stat({ label, value }: { label: string; value: number | string }) { return <div className="stat"><b>{value}</b><span>{label}</span></div>; }

export function DepartmentsPage({ state }: { state: PortalState }) {
  const [editing, setEditing] = useState<Department | 'new' | null>(null);
  const [search, setSearch] = useState('');
  const filtered = state.departments.filter(d => norm(d.name).includes(norm(search)));
  const counts = (id: string) => state.people.filter((p) => p.departmentId === id && p.role === 'learner').length;
  const enrollmentCounts = (id: string) => state.enrollments.filter((e) => e.departmentId === id).length;
  return <Shell user={state.user} active="/admin/departments" title="Departamentos" description="Organize os colaboradores por departamento para atribuições em grupo.">
    <div className="catalog-toolbar"><div><h2>Setores cadastrados</h2><p>{state.departments.length} setores · {state.departments.filter((d) => d.active).length} ativos</p></div><button type="button" className="button button-primary" onClick={() => setEditing('new')} data-testid="button-new-department"><Plus size={16} /> Novo setor</button></div>
    <SearchBox value={search} onChange={setSearch} label="Buscar departamento" />
    {filtered.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th scope="col">Nome</th><th scope="col">Colaboradores</th><th scope="col">Situação</th><th scope="col"><span className="sr-only">Ações</span></th></tr></thead><tbody>{filtered.map((d) => <tr key={d.id}><th scope="row">{d.name}</th><td>{counts(d.id)}</td><td><Badge on={d.active} /></td><td className="cell-actions"><button type="button" className="button button-outline button-sm" onClick={() => setEditing(d)} data-testid={`button-edit-department-${d.id}`}><Pencil size={14} /> Editar</button></td></tr>)}</tbody></table></div> : <Empty title="Nenhum departamento encontrado" text="Ajuste a busca ou crie um departamento para organizar os colaboradores." />}
    {editing && <DepartmentForm department={editing === 'new' ? null : editing} peopleCount={editing === 'new' ? 0 : counts(editing.id)} enrollmentCount={editing === 'new' ? 0 : enrollmentCounts(editing.id)} onClose={() => setEditing(null)} />}
  </Shell>;
}
function DepartmentForm({ department, peopleCount, enrollmentCount, onClose }: { department: Department | null; peopleCount: number; enrollmentCount: number; onClose: () => void }) {
  const [name, setName] = useState(department?.name ?? '');
  const [active, setActive] = useState(department?.active ?? true);
  const [err, setErr] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const action = useAction();
  const deleteAction = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setErr('Informe o nome do setor.');
    setErr('');
    action.mutate({ action: 'department', data: { ...(department ? { id: department.id } : {}), name: name.trim(), active } }, { onSuccess: onClose });
  };
  return <Modal title={department ? 'Editar setor' : 'Novo setor'} onClose={() => { if (!deleteAction.isPending) onClose(); }}><form className="admin-form" onSubmit={submit} noValidate>
    <Field id="dept-name" label="Nome do setor"><input id="dept-name" value={name} onChange={(e) => setName(e.target.value)} required aria-invalid={!!err} data-testid="input-department-name" /></Field>
    <label className="check-field"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} data-testid="input-department-active" /> Setor ativo (inativos não recebem atribuições em grupo)</label>
    {(err || action.isError) && <Alert>{err || errorMessage(action.error)}</Alert>}
    {department && <section className="department-delete-zone" aria-label="Excluir departamento">
      <div><strong>Excluir departamento</strong><p>Vínculos atuais: {peopleCount} colaborador(es) e {enrollmentCount} matrícula(s) no histórico. Se houver histórico, inative o setor para preservá-lo.</p></div>
      {!confirmingDelete ? <button type="button" className="button button-outline button-sm" onClick={() => { deleteAction.reset(); setConfirmingDelete(true); }} data-testid={`button-delete-department-${department.id}`}><Trash2 size={14} /> Excluir</button> : <>
        <p>Confirma a exclusão permanente de <strong>{department.name}</strong>? Ela só será concluída se não houver registros vinculados.</p>
        {deleteAction.isError && <Alert>{errorMessage(deleteAction.error)}</Alert>}
        <div className="dialog-actions">
          <button type="button" className="button button-outline" onClick={() => setConfirmingDelete(false)} disabled={deleteAction.isPending}>Cancelar</button>
          <button type="button" className="button button-primary" onClick={() => deleteAction.mutate({ action: 'deleteDepartment', data: { id: department.id } }, { onSuccess: onClose })} disabled={deleteAction.isPending} data-testid="button-confirm-delete-department">{deleteAction.isPending ? 'Excluindo...' : 'Confirmar exclusão'}</button>
        </div>
      </>}
    </section>}
    <div className="dialog-actions"><button type="button" className="button button-outline" onClick={onClose}>Cancelar</button><button type="submit" className="button button-primary" disabled={action.isPending} data-testid="button-save-department">{action.isPending ? 'Salvando...' : 'Salvar setor'}</button></div>
  </form></Modal>;
}

export function PeoplePage({ state }: { state: PortalState }) {
  const [editing, setEditing] = useState<Person | 'new' | null>(null);
  const [q, setQ] = useState('');
  const learners = state.people.filter((p) => p.role === 'learner');
  const visible = learners.filter((p) => norm(`${p.name} ${p.email}`).includes(norm(q)));
  const deptName = (id: string | null) => state.departments.find((d) => d.id === id)?.name ?? 'Sem setor';
  return <Shell user={state.user} active="/admin/people" title="Colaboradores" description="Cadastre colaboradores, defina setor, situação e senha de acesso.">
    <div className="catalog-toolbar"><div><h2>Colaboradores</h2><p>{learners.length} cadastrados · {learners.filter((p) => p.active).length} ativos</p></div><div className="toolbar-actions"><SearchBox value={q} onChange={setQ} label="Buscar colaborador" /><button type="button" className="button button-primary" onClick={() => setEditing('new')} data-testid="button-new-person"><Plus size={16} /> Novo colaborador</button></div></div>
    {visible.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th scope="col">Nome</th><th scope="col">E-mail</th><th scope="col">Setor</th><th scope="col">Situação</th><th scope="col">Info</th><th scope="col"><span className="sr-only">Ações</span></th></tr></thead><tbody>{visible.map((p) => <tr key={p.id}><th scope="row">{p.name}</th><td>{p.email}</td><td>{deptName(p.departmentId)}</td><td><Badge on={p.active} /></td><td className="info-person-cell"><Link href={`/admin/people/${p.id}`} className="button button-outline button-sm" aria-label={`Visualizar informações de ${p.name}`} title="Visualizar informações do colaborador" data-testid={`link-info-person-${p.id}`}>Visualizar</Link></td><td className="cell-actions"><button type="button" className="button button-outline button-sm" onClick={() => setEditing(p)} data-testid={`button-edit-person-${p.id}`}><Pencil size={14} /> Editar</button></td></tr>)}</tbody></table></div> : <Empty title={learners.length ? 'Nenhum resultado' : 'Nenhum colaborador'} text={learners.length ? 'Ajuste a busca para encontrar colaboradores.' : 'Cadastre o primeiro colaborador do portal.'} />}
    {editing && <PersonForm person={editing === 'new' ? null : editing} departments={state.departments} onClose={() => setEditing(null)} />}
  </Shell>;
}
function PersonForm({ person, departments, onClose }: { person: Person | null; departments: Department[]; onClose: () => void }) {
  const [f, setF] = useState({ name: person?.name ?? '', email: person?.email ?? '', password: '', departmentId: person?.departmentId ?? '', active: person?.active ?? true });
  const [err, setErr] = useState('');
  const action = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!f.name.trim()) return setErr('Informe o nome.');
    if (!/^\S+@\S+\.\S+$/.test(f.email.trim())) return setErr('Informe um e-mail válido.');
    if (!person && f.password.length < 8) return setErr('A senha inicial deve ter pelo menos 8 caracteres.');
    if (person && f.password && f.password.length < 8) return setErr('A nova senha deve ter pelo menos 8 caracteres.');
    if (!f.departmentId) return setErr('Selecione um setor.');
    setErr('');
    const data: Record<string, unknown> = { name: f.name.trim(), email: f.email.trim(), departmentId: f.departmentId, active: f.active };
    if (person) data.id = person.id;
    if (f.password) data.password = f.password;
    action.mutate({ action: 'person', data }, { onSuccess: onClose });
  };
  return <Modal title={person ? 'Editar colaborador' : 'Novo colaborador'} onClose={onClose}><form className="admin-form" onSubmit={submit} noValidate>
    <Field id="p-name" label="Nome completo"><input id="p-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required data-testid="input-person-name" /></Field>
    <Field id="p-email" label="E-mail corporativo"><input id="p-email" type="email" autoComplete="off" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required data-testid="input-person-email" /></Field>
    <Field id="p-pass" label={person ? 'Nova senha (opcional)' : 'Senha temporária'} hint={person ? 'Deixe em branco para manter a senha atual. Uma senha redefinida exige troca no próximo acesso.' : 'Mínimo de 8 caracteres. O colaborador deverá trocá-la ao entrar pela primeira vez.'}><input id="p-pass" type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} aria-describedby="p-pass-hint" data-testid="input-person-password" /></Field>
    <Field id="p-dept" label="Setor"><select id="p-dept" value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })} data-testid="select-person-department"><option value="">Selecione</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.name}{d.active ? '' : ' (inativo)'}</option>)}</select></Field>
    <label className="check-field"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} data-testid="input-person-active" /> Colaborador ativo (inativos não acessam o portal)</label>
    {(err || action.isError) && <Alert>{err || errorMessage(action.error)}</Alert>}
    <div className="dialog-actions"><button type="button" className="button button-outline" onClick={onClose}>Cancelar</button><button type="submit" className="button button-primary" disabled={action.isPending} data-testid="button-save-person">{action.isPending ? 'Salvando...' : 'Salvar colaborador'}</button></div>
  </form></Modal>;
}

function SearchBox({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return <label className="search-box"><Search size={15} aria-hidden="true" /><span className="sr-only">{label}</span><input type="search" value={value} placeholder={label} onChange={(e) => onChange(e.target.value)} data-testid="input-search" /></label>;
}

export function TrainingsPage({ state }: { state: PortalState }) {
  const [q, setQ] = useState('');
  const visible = state.trainings.filter((t) => norm(`${t.content.title} ${t.content.category}`).includes(norm(q)));
  const assigned = (id: string) => state.enrollments.filter((e) => e.trainingId === id).length;
  const youtubeLessons = visible.flatMap(training => training.content.modules.flatMap(module => module.lessons.flatMap(lesson => {
    const videoId = lesson.youtubeUrl ? youtubeVideoId(lesson.youtubeUrl) : null;
    return videoId ? [{ training: training.content.title, module: module.title, lesson: lesson.title || 'Aula sem título', videoId }] : [];
  })));
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');
  const [checkResults, setCheckResults] = useState<Record<string, YoutubeAvailabilityResult>>({});
  const runCatalogCheck = async () => {
    setChecking(true);
    setCheckError('');
    setCheckResults({});
    try {
      const videoIds = [...new Set(youtubeLessons.map(lesson => lesson.videoId))];
      const results: YoutubeAvailabilityResult[] = [];
      for (let index = 0; index < videoIds.length; index += 100) {
        results.push(...await checkYoutubeAvailability(videoIds.slice(index, index + 100)));
      }
      setCheckResults(Object.fromEntries(results.map(result => [result.videoId, result])));
    } catch (error) {
      setCheckError(errorMessage(error, 'Não foi possível verificar os vídeos agora.'));
    } finally {
      setChecking(false);
    }
  };
  const reportLessons = youtubeLessons.filter(lesson => checkResults[lesson.videoId] && checkResults[lesson.videoId].status !== 'available');
  const checkedCount = youtubeLessons.filter(lesson => checkResults[lesson.videoId]).length;
  return <Shell user={state.user} active="/admin/trainings" title="Treinamentos" description="Crie, edite, publique e atribua treinamentos aos colaboradores.">
    <div className="catalog-toolbar"><div><h2>Catálogo de treinamentos</h2><p>{state.trainings.length} treinamentos · {state.trainings.filter((t) => t.status === 'published').length} publicados</p></div><div className="toolbar-actions"><SearchBox value={q} onChange={setQ} label="Buscar treinamento" /><button type="button" className="button button-outline" onClick={() => void runCatalogCheck()} disabled={!youtubeLessons.length || checking} data-testid="button-check-youtube-catalog">{checking ? 'Verificando…' : 'Verificar vídeos do YouTube'}</button><Link href="/admin/trainings/new" className="button button-primary" data-testid="button-new-training"><Plus size={16} /> Novo treinamento</Link></div></div>
    {checkError && <Alert>{checkError}</Alert>}
    {checkedCount > 0 && <section className="editor-panel youtube-check-report" aria-label="Resultados de verificação do YouTube">
      <h2>Resultado da verificação</h2>
      <p className="hint-text">{checkedCount} vídeo(s) consultado(s). É uma consulta pontual de metadados: não garante que a incorporação funcione nem que o vídeo continue disponível.</p>
      {reportLessons.length ? <ul>{reportLessons.map((lesson, index) => <li key={`${lesson.training}-${lesson.module}-${lesson.lesson}-${index}`}><strong>{lesson.training}</strong> · {lesson.module} · {lesson.lesson}: {youtubeAvailabilityMessage(checkResults[lesson.videoId].status)}</li>)}</ul> : <p role="status">Nenhum problema foi detectado nesta consulta. A reprodução e a incorporação ainda podem depender das configurações do proprietário e do YouTube.</p>}
    </section>}
    {visible.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th scope="col">Treinamento</th><th scope="col">Categoria</th><th scope="col">Aulas</th><th scope="col">Quiz</th><th scope="col">Atribuições</th><th scope="col">Situação</th><th scope="col">Atualizado</th><th scope="col"><span className="sr-only">Ações</span></th></tr></thead><tbody>{visible.map((t) => <tr key={t.id}><th scope="row">{t.content.title || 'Sem título'}</th><td>{t.content.category}</td><td>{lessonsOf(t.content).length}</td><td>{t.content.quiz.length}</td><td>{assigned(t.id)}</td><td><Badge on={t.status === 'published'} yes="Publicado" no="Rascunho" /></td><td>{formatDate(t.updatedAt)}</td><td className="cell-actions"><Link href={`/admin/trainings/${t.id}`} className="button button-outline button-sm" data-testid={`button-edit-training-${t.id}`}><Pencil size={14} /> Editar</Link></td></tr>)}</tbody></table></div> : <Empty title={state.trainings.length ? 'Nenhum resultado' : 'Nenhum treinamento'} text={state.trainings.length ? 'Ajuste a busca.' : 'Crie o primeiro treinamento do catálogo.'} />}
  </Shell>;
}

const blankLesson = (): Lesson => ({ id: uid('aula'), title: '', kind: 'Vídeo', duration: '10 min', summary: '', notes: [], materials: [] });
const blankContent = (): Content => ({ id: '', title: '', category: '', duration: '', summary: '', objectives: [], completionCriteria: { requireLessons: true, passingScore: 70, maxAttempts: 3 }, modules: [{ number: '01', title: '', lessons: [blankLesson()] }], quiz: [{ prompt: '', options: ['', ''], answer: 0, explanation: '' }] });

export function TrainingEditorPage({ state, trainingId }: { state: PortalState; trainingId?: string }) {
  const training = trainingId ? state.trainings.find((t) => t.id === trainingId) : undefined;
  if (trainingId && !training) return <Shell user={state.user} active="/admin/trainings" title="Treinamento não encontrado"><Link href="/admin/trainings" className="back-link"><ArrowLeft size={16} /> Treinamentos</Link><Empty title="Treinamento inexistente" text="Verifique o endereço ou volte à lista." /></Shell>;
  return <Editor key={trainingId ?? 'new'} state={state} training={training} />;
}

function Editor({ state, training }: { state: PortalState; training?: Training }) {
  const [, navigate] = useLocation();
  const [uploadBusy, setUploadBusy] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteConfirmationTitle, setDeleteConfirmationTitle] = useState('');
  const [content, setContent] = useState<Content>(() => training ? {
    ...structuredClone(training.content),
    completionCriteria: training.content.completionCriteria ?? { requireLessons: false, passingScore: 0, maxAttempts: 20 },
  } : blankContent());
  const [status, setStatus] = useState<'draft' | 'published'>(training?.status ?? 'draft');
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState('');
  const action = useAction();
  const deleteAction = useAction();
  const set = (patch: Partial<Content>) => { setContent((c) => ({ ...c, ...patch })); setSaved(''); };
  const setModule = (mi: number, patch: Partial<Content['modules'][number]>) => set({ modules: content.modules.map((m, i) => (i === mi ? { ...m, ...patch } : m)) });
  const setLesson = (mi: number, li: number, patch: Partial<Lesson>) => setModule(mi, { lessons: content.modules[mi].lessons.map((l, i) => (i === li ? { ...l, ...patch } : l)) });
  const move = <T,>(arr: T[], i: number, d: number) => { const j = i + d; if (j < 0 || j >= arr.length) return arr; const c = [...arr]; [c[i], c[j]] = [c[j], c[i]]; return c; };
  const validate = () => {
    if (!content.title.trim()) return 'Informe o título do treinamento.';
    for (const m of content.modules) for (const l of m.lessons) {
      if (l.kind === 'Vídeo' && l.videoId && l.youtubeUrl) return 'Escolha apenas uma fonte de vídeo por aula.';
      if (l.kind === 'Vídeo' && l.youtubeUrl !== undefined && !normalizeYoutubeUrl(l.youtubeUrl)) return `Link do YouTube inválido na aula "${l.title || 'sem título'}". ${YOUTUBE_URL_HELP}`;
    }
    if (status === 'draft') return '';
    if (!content.category.trim()) return 'Informe a categoria.';
    if (!content.modules.length) return 'Adicione pelo menos um módulo.';
    for (const [mi, m] of content.modules.entries()) {
      if (!m.title.trim()) return `Informe o título do módulo ${mi + 1}.`;
      if (!m.lessons.length) return `O módulo ${mi + 1} precisa de pelo menos uma aula.`;
      for (const [li, l] of m.lessons.entries()) { if (!l.title.trim()) return `Informe o título da aula ${li + 1} do módulo ${mi + 1}.`; if (l.materials.some((x) => !x.title.trim())) return `Há material sem título na aula ${li + 1} do módulo ${mi + 1}.`; }
    }
    if (status === 'published' && !content.quiz.length) return 'Treinamentos publicados precisam de pelo menos uma pergunta no quiz.';
    for (const [qi, q] of content.quiz.entries()) {
      if (!q.prompt.trim()) return `Informe o enunciado da pergunta ${qi + 1}.`;
      if (q.options.length < 2 || q.options.some((o) => !o.trim())) return `A pergunta ${qi + 1} precisa de pelo menos duas opções preenchidas.`;
      if (q.answer === undefined || q.answer < 0 || q.answer >= q.options.length) return `Marque a resposta correta da pergunta ${qi + 1}.`;
    }
    return '';
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    const v = validate();
    setErr(v);
    if (v) return;
    const clean: Content = {
      ...content,
      modules: content.modules.map((m, i) => ({
        ...m,
        number: String(i + 1).padStart(2, '0'),
        lessons: m.lessons.map(lesson => lesson.kind === 'Leitura'
          ? { ...lesson, videoId: undefined, youtubeUrl: undefined }
          : lesson),
      })),
      objectives: content.objectives.map((o) => o.trim()).filter(Boolean),
    };
    const attemptLimitIncreased = !!training &&
      (clean.completionCriteria?.maxAttempts ?? 20) >
      (training.content.completionCriteria?.maxAttempts ?? 20);
    action.mutate({ action: 'training', data: { ...(training ? { id: training.id } : {}), status, content: clean } }, {
      onSuccess: (res) => {
        setSaved(training
          ? attemptLimitIncreased
            ? 'Alterações salvas. O limite maior também foi aplicado às matrículas existentes, inclusive às que já haviam esgotado as tentativas.'
            : 'Alterações salvas. As matrículas existentes mantêm a versão do conteúdo vigente.'
          : 'Treinamento criado.');
        const id = (res?.id as string | undefined) ?? ((res?.training as { id?: string } | undefined)?.id);
        if (!training && id) navigate(`/admin/trainings/${id}`);
        else if (!training) navigate('/admin/trainings');
      },
    });
  };
  const enrollments = training ? state.enrollments.filter((e) => e.trainingId === training.id).length : 0;
  return <Shell user={state.user} active="/admin/trainings" title={training ? 'Editar treinamento' : 'Novo treinamento'} description="Conteúdo, módulos, aulas, materiais e quiz em um só lugar.">
    <Link href="/admin/trainings" className="back-link"><ArrowLeft size={16} /> Treinamentos</Link>
    {training && <p className="prototype-note snapshot-note" data-testid="notice-snapshot"><FileText size={16} /> Aumentos no limite de tentativas também se aplicam às {enrollments} matrículas existentes, inclusive às esgotadas. As demais alterações preservam o conteúdo histórico e valem para novas atribuições.</p>}
    {uploadBusy && <p role="status" className="prototype-note">Aguarde o término do upload antes de continuar a edição ou salvar.</p>}
    <UploadBusy.Provider value={setUploadBusy}><form onSubmit={save} noValidate><fieldset className="editor editor-fields" disabled={uploadBusy || action.isPending || deleteAction.isPending}>
      <section className="editor-panel"><div className="panel-title"><h2>Informações gerais</h2></div>
        <div className="form-grid training-general-grid">
          <Field id="t-title" label="Título"><input id="t-title" value={content.title} onChange={(e) => set({ title: e.target.value })} data-testid="input-training-title" /></Field>
          <Field id="t-cat" label="Categoria"><input id="t-cat" value={content.category} onChange={(e) => set({ category: e.target.value })} data-testid="input-training-category" /></Field>
          <Field id="t-dur" label="Carga horária" hint="Ex.: 2h 30min"><input id="t-dur" value={content.duration} onChange={(e) => set({ duration: e.target.value })} data-testid="input-training-duration" /></Field>
          <Field id="t-status" label="Situação"><select id="t-status" value={status} onChange={(e) => { setStatus(e.target.value as 'draft' | 'published'); setSaved(''); }} data-testid="select-training-status"><option value="draft">Rascunho (invisível aos colaboradores)</option><option value="published">Publicado (pode ser atribuído)</option></select></Field>
        </div>
        <div className="training-cover-editor">
          <div className="training-cover-preview" data-testid="training-cover-preview">
            {content.imageId ? <img src={fileUrl(content.imageId)} alt={`Prévia da imagem de ${content.title || 'treinamento'}`} /> : <div className="training-cover-empty"><ImageIcon size={24} /><span>Nenhuma imagem personalizada</span></div>}
          </div>
          <div className="training-cover-controls">
            <div><strong>Imagem do card</strong><p className="hint-text">Aparece nos cards dos colaboradores. Envie PNG ou JPEG de até 20 MB.</p></div>
            <Uploader kind="image" label={content.imageId ? 'Substituir imagem' : 'Enviar imagem'} onDone={(imageId) => set({ imageId })} />
            {content.imageId && <button type="button" className="button button-outline button-sm" onClick={() => set({ imageId: undefined })} data-testid="button-remove-training-image">Remover imagem</button>}
            <div className="training-icon-picker">
              <strong>Ícone do treinamento</strong>
              <p className="hint-text">Escolha um ícone no estilo da plataforma para aparecer ao lado da categoria nos cards.</p>
              <div className="training-icon-options" role="group" aria-label="Ícone do treinamento">
                <button type="button" className={`training-icon-option ${!content.cardIcon ? 'selected' : ''}`} aria-pressed={!content.cardIcon} aria-label="Usar ícone padrão" title="Ícone padrão" onClick={() => set({ cardIcon: undefined })}>Padrão</button>
                {trainingCardIconOptions.map(({ id, label, Icon }) => <button key={id} type="button" className={`training-icon-option ${content.cardIcon === id ? 'selected' : ''}`} aria-pressed={content.cardIcon === id} aria-label={`Selecionar ícone ${label}`} title={label} onClick={() => set({ cardIcon: id })}><Icon size={17} strokeWidth={1.7} aria-hidden="true" /></button>)}
              </div>
            </div>
          </div>
        </div>
        <Field id="t-sum" label="Resumo" hint="As quebras de linha serão mantidas na tela do colaborador."><textarea id="t-sum" value={content.summary} onChange={(e) => set({ summary: e.target.value })} data-testid="input-training-summary" /></Field>
        <Field id="t-obj" label="Objetivos de aprendizagem" hint="Um objetivo por linha."><textarea id="t-obj" value={content.objectives.join('\n')} onChange={(e) => set({ objectives: e.target.value.split('\n') })} aria-describedby="t-obj-hint" data-testid="input-training-objectives" /></Field>
      </section>

      <section className="editor-panel"><div className="panel-title"><h2>Critérios de conclusão</h2></div>
        <label className="check-field"><input type="checkbox" checked={content.completionCriteria?.requireLessons ?? true} onChange={e => set({ completionCriteria: { ...(content.completionCriteria ?? { passingScore: 70, maxAttempts: 3 }), requireLessons: e.target.checked } })} /> Exigir todas as aulas concluídas</label>
        <div className="form-grid">
          <Field id="t-passing-score" label="Nota mínima (%)"><input id="t-passing-score" type="number" min={0} max={100} step={1} value={content.completionCriteria?.passingScore ?? 70} onChange={e => set({ completionCriteria: { ...(content.completionCriteria ?? { requireLessons: true, maxAttempts: 3 }), passingScore: Number(e.target.value) } })} /></Field>
          <Field id="t-max-attempts" label="Limite de tentativas"><input id="t-max-attempts" type="number" min={1} max={20} step={1} value={content.completionCriteria?.maxAttempts ?? 3} onChange={e => set({ completionCriteria: { ...(content.completionCriteria ?? { requireLessons: true, passingScore: 70 }), maxAttempts: Number(e.target.value) } })} /></Field>
        </div><p className="hint-text">A conclusão e a emissão do certificado são decididas no servidor. Limite permitido: 1 a 20 tentativas.</p>
      </section>

      <section className="editor-panel"><div className="panel-title"><h2>Módulos e aulas</h2><button type="button" className="button button-outline button-sm" onClick={() => set({ modules: [...content.modules, { number: '', title: '', lessons: [blankLesson()] }] })} data-testid="button-add-module"><Plus size={14} /> Módulo</button></div>
        {content.modules.map((m, mi) => <fieldset key={mi} className="module-edit"><legend>Módulo {String(mi + 1).padStart(2, '0')}</legend>
          <div className="row-tools"><Field id={`m-${mi}`} label="Título do módulo"><input id={`m-${mi}`} value={m.title} onChange={(e) => setModule(mi, { title: e.target.value })} data-testid={`input-module-title-${mi}`} /></Field>
            <OrderTools label={`módulo ${mi + 1}`} onUp={() => set({ modules: move(content.modules, mi, -1) })} onDown={() => set({ modules: move(content.modules, mi, 1) })} onRemove={() => set({ modules: content.modules.filter((_, i) => i !== mi) })} /></div>
          {m.lessons.map((l, li) => <LessonEditor key={l.id} lesson={l} label={`Aula ${li + 1}`} onChange={(patch) => setLesson(mi, li, patch)} onUp={() => setModule(mi, { lessons: move(m.lessons, li, -1) })} onDown={() => setModule(mi, { lessons: move(m.lessons, li, 1) })} onRemove={() => setModule(mi, { lessons: m.lessons.filter((_, i) => i !== li) })} />)}
          <button type="button" className="button button-outline button-sm" onClick={() => setModule(mi, { lessons: [...m.lessons, blankLesson()] })} data-testid={`button-add-lesson-${mi}`}><Plus size={14} /> Aula</button>
        </fieldset>)}
      </section>

      <section className="editor-panel"><div className="panel-title"><h2>Quiz de fixação</h2><button type="button" className="button button-outline button-sm" onClick={() => set({ quiz: [...content.quiz, { prompt: '', options: ['', ''], answer: 0, explanation: '' }] })} data-testid="button-add-question"><Plus size={14} /> Pergunta</button></div>
        <p className="hint-text">Marque o gabarito e explique a justificativa. Gabarito e explicação só aparecem ao colaborador depois do envio do quiz.</p>
        {content.quiz.map((q, qi) => { const setQ = (patch: Partial<typeof q>) => set({ quiz: content.quiz.map((x, i) => (i === qi ? { ...x, ...patch } : x)) }); return <fieldset key={qi} className="module-edit"><legend>Pergunta {qi + 1}</legend>
          <div className="row-tools"><Field id={`q-${qi}`} label="Enunciado"><input id={`q-${qi}`} value={q.prompt} onChange={(e) => setQ({ prompt: e.target.value })} data-testid={`input-question-${qi}`} /></Field>
            <OrderTools label={`pergunta ${qi + 1}`} onUp={() => set({ quiz: move(content.quiz, qi, -1) })} onDown={() => set({ quiz: move(content.quiz, qi, 1) })} onRemove={() => set({ quiz: content.quiz.filter((_, i) => i !== qi) })} /></div>
          <div className="option-list" role="radiogroup" aria-label={`Resposta correta da pergunta ${qi + 1}`}>{q.options.map((o, oi) => <div className="option-row" key={oi}><input type="radio" name={`correct-${qi}`} checked={q.answer === oi} onChange={() => setQ({ answer: oi })} aria-label={`Marcar opção ${oi + 1} como correta`} data-testid={`input-correct-${qi}-${oi}`} /><input value={o} aria-label={`Opção ${oi + 1} da pergunta ${qi + 1}`} onChange={(e) => setQ({ options: q.options.map((x, i) => (i === oi ? e.target.value : x)) })} data-testid={`input-option-${qi}-${oi}`} /><button type="button" className="icon-button" aria-label={`Remover opção ${oi + 1}`} disabled={q.options.length <= 2} onClick={() => setQ({ options: q.options.filter((_, i) => i !== oi), answer: q.answer === oi ? 0 : (q.answer ?? 0) > oi ? (q.answer ?? 0) - 1 : q.answer })}><Trash2 size={15} /></button></div>)}</div>
          <button type="button" className="button button-outline button-sm" onClick={() => setQ({ options: [...q.options, ''] })}><Plus size={14} /> Opção</button>
          <Field id={`q-explanation-${qi}`} label="Explicação da resposta correta" hint="A justificativa será exibida depois do envio, tenha o colaborador acertado ou não.">
            <textarea id={`q-explanation-${qi}`} rows={4} maxLength={4000} value={q.explanation ?? ''} onChange={e => setQ({ explanation: e.target.value })} data-testid={`input-question-explanation-${qi}`} />
          </Field>
        </fieldset>; })}
        {!content.quiz.length && <p className="inline-empty">Nenhuma pergunta. Adicione ao menos uma antes de publicar.</p>}
      </section>

      <div className="editor-save">{err && <Alert>{err}</Alert>}{action.isError && <Alert>{errorMessage(action.error)}</Alert>}{saved && <p className="success-message" role="status">{saved}</p>}
        <div className="dialog-actions"><Link href="/admin/trainings" className="button button-outline">Voltar</Link><button type="submit" className="button button-primary" disabled={action.isPending} data-testid="button-save-training">{action.isPending ? 'Salvando...' : 'Salvar treinamento'}</button></div></div>
    </fieldset></form>
    {training && <section className="department-delete-zone training-delete-zone" aria-label="Excluir treinamento permanentemente">
      <div><strong>Excluir treinamento permanentemente</strong><p>Matrículas vinculadas: {enrollments}. A exclusão também removerá progresso, tentativas de quiz, feedbacks e certificados associados. Arquivos enviados serão preservados no armazenamento.</p></div>
      <button type="button" className="button button-danger button-sm" onClick={() => { deleteAction.reset(); setDeleteConfirmationTitle(''); setConfirmingDelete(true); }} disabled={uploadBusy || action.isPending} data-testid={`button-delete-training-${training.id}`}><Trash2 size={14} /> Excluir permanentemente</button>
    </section>}
    </UploadBusy.Provider>
    {confirmingDelete && training && <Modal title="Confirmar exclusão permanente" onClose={() => { if (!deleteAction.isPending) setConfirmingDelete(false); }}>
      <div className="training-delete-confirm">
        <p>Você está prestes a excluir <strong>{training.content.title}</strong> e todos os registros vinculados: matrículas, progresso, tentativas de quiz, feedbacks e certificados. Essa ação é irreversível. Os arquivos enviados serão preservados.</p>
        <p>Para confirmar, digite exatamente o título do treinamento:</p>
        <Field id="training-delete-confirmation" label="Título do treinamento"><input id="training-delete-confirmation" autoComplete="off" value={deleteConfirmationTitle} onChange={(e) => setDeleteConfirmationTitle(e.target.value)} data-testid="input-confirm-delete-training" /></Field>
        {deleteAction.isError && <Alert>{errorMessage(deleteAction.error)}</Alert>}
        <div className="dialog-actions">
          <button type="button" className="button button-outline" onClick={() => setConfirmingDelete(false)} disabled={deleteAction.isPending}>Cancelar</button>
          <button type="button" className="button button-primary button-danger" onClick={() => deleteAction.mutate({ action: 'deleteTraining', data: { id: training.id } }, { onSuccess: () => navigate('/admin/trainings') })} disabled={deleteAction.isPending || action.isPending || uploadBusy || !deleteConfirmationTitle || deleteConfirmationTitle !== training.content.title.trim()} data-testid="button-confirm-delete-training">{deleteAction.isPending ? 'Excluindo...' : 'Excluir permanentemente'}</button>
        </div>
      </div>
    </Modal>}
    {training && <AssignPanel state={state} training={training} />}
  </Shell>;
}

function OrderTools({ label, onUp, onDown, onRemove }: { label: string; onUp: () => void; onDown: () => void; onRemove: () => void }) {
  return <div className="order-tools"><button type="button" className="icon-button" aria-label={`Mover ${label} para cima`} onClick={onUp}><ArrowUp size={15} /></button><button type="button" className="icon-button" aria-label={`Mover ${label} para baixo`} onClick={onDown}><ArrowDown size={15} /></button><button type="button" className="icon-button" aria-label={`Remover ${label}`} onClick={onRemove}><Trash2 size={15} /></button></div>;
}

function LessonEditor({ lesson, label, onChange, onUp, onDown, onRemove }: { lesson: Lesson; label: string; onChange: (p: Partial<Lesson>) => void; onUp: () => void; onDown: () => void; onRemove: () => void }) {
  const id = lesson.id;
  const [videoSource, setVideoSource] = useState<'file' | 'youtube'>(lesson.youtubeUrl !== undefined ? 'youtube' : 'file');
  const [checkingYoutube, setCheckingYoutube] = useState(false);
  const [youtubeCheckError, setYoutubeCheckError] = useState('');
  const [youtubeResult, setYoutubeResult] = useState<YoutubeAvailabilityResult | null>(null);
  const invalidYoutube = lesson.youtubeUrl !== undefined && !normalizeYoutubeUrl(lesson.youtubeUrl);
  const currentYoutubeId = lesson.youtubeUrl ? youtubeVideoId(lesson.youtubeUrl) : null;
  const runLessonCheck = async () => {
    if (!currentYoutubeId) return;
    setCheckingYoutube(true);
    setYoutubeCheckError('');
    try {
      const [result] = await checkYoutubeAvailability([currentYoutubeId]);
      setYoutubeResult(result);
    } catch (error) {
      setYoutubeCheckError(errorMessage(error, 'Não foi possível verificar este vídeo agora.'));
    } finally {
      setCheckingYoutube(false);
    }
  };
  return <div className="lesson-edit"><div className="lesson-edit-head"><b>{label}</b><OrderTools label={label.toLowerCase()} onUp={onUp} onDown={onDown} onRemove={onRemove} /></div>
    <div className="form-grid">
      <Field id={`${id}-t`} label="Título da aula"><input id={`${id}-t`} value={lesson.title} onChange={(e) => onChange({ title: e.target.value })} /></Field>
      <Field id={`${id}-k`} label="Tipo"><select id={`${id}-k`} data-testid={`select-lesson-kind-${id}`} value={lesson.kind} onChange={(e) => {
        const kind = e.target.value as Lesson['kind'];
        onChange(kind === 'Leitura' ? { kind, videoId: undefined, youtubeUrl: undefined } : { kind });
      }}><option value="Vídeo">Vídeo</option><option value="Leitura">Leitura</option></select></Field>
      <Field id={`${id}-d`} label="Duração"><input id={`${id}-d`} value={lesson.duration} onChange={(e) => onChange({ duration: e.target.value })} /></Field>
    </div>
    <Field id={`${id}-s`} label="Texto de apoio"><SupportTextEditor id={`${id}-s`} labelId={`${id}-s-label`} value={lesson.summary} onChange={(summary) => onChange({ summary })} /></Field>
    <Field id={`${id}-n`} label="Pontos importantes" hint="Um por linha."><textarea id={`${id}-n`} value={lesson.notes.join('\n')} onChange={(e) => onChange({ notes: e.target.value.split('\n') })} /></Field>
    {lesson.kind === 'Vídeo' ? <div className="upload-block" data-testid={`lesson-video-source-${id}`}><span className="field-title"><Video size={15} /> Vídeo da aula</span>
      <Field id={`${id}-source`} label="Fonte do vídeo" hint="Trocar a fonte remove a referência anterior desta edição. Matrículas existentes não são alteradas."><select id={`${id}-source`} value={videoSource} aria-describedby={`${id}-source-hint`} onChange={e => {
        const source = e.target.value as 'file' | 'youtube';
        setVideoSource(source);
        onChange({ videoId: undefined, youtubeUrl: source === 'youtube' ? '' : undefined });
      }}><option value="file">Enviar arquivo MP4/WebM</option><option value="youtube">Link do YouTube</option></select></Field>
      {videoSource === 'youtube' ? <>
        <Field id={`${id}-youtube`} label="Link do YouTube" hint={YOUTUBE_URL_HELP}><input id={`${id}-youtube`} type="url" value={lesson.youtubeUrl ?? ''} placeholder="https://www.youtube.com/watch?v=…" aria-invalid={invalidYoutube || undefined} aria-describedby={`${id}-youtube-hint ${invalidYoutube ? `${id}-youtube-error` : ''}`} onChange={e => onChange({ youtubeUrl: e.target.value, videoId: undefined })} onBlur={() => {
          const normalized = normalizeYoutubeUrl(lesson.youtubeUrl ?? '');
          if (normalized) onChange({ youtubeUrl: normalized, videoId: undefined });
        }} /></Field>
        {invalidYoutube && <p id={`${id}-youtube-error`} className="alert-message" role="alert">Informe um link de vídeo do YouTube válido.</p>}
        <p className="hint-text">O vídeo deve permitir incorporação e não ser uma transmissão ao vivo. Vídeos privados, removidos ou restritos podem não reproduzir.</p>
        <button type="button" className="button button-outline button-sm" onClick={() => void runLessonCheck()} disabled={!currentYoutubeId || checkingYoutube} data-testid={`button-check-youtube-${id}`}>{checkingYoutube ? 'Verificando…' : 'Verificar disponibilidade'}</button>
        {youtubeCheckError && <Alert>{youtubeCheckError}</Alert>}
        {youtubeResult?.videoId === currentYoutubeId && <p className="hint-text" role="status">{youtubeAvailabilityMessage(youtubeResult.status)} Consulta em {new Date(youtubeResult.checkedAt).toLocaleString('pt-BR')}.</p>}
      </> : <>
        {lesson.videoId ? <div className="file-chip"><a href={fileUrl(lesson.videoId)} target="_blank" rel="noreferrer">Vídeo anexado</a></div> : <p className="hint-text">Nenhum vídeo anexado. Colaboradores verão o aviso de aula sem vídeo.</p>}
        <Uploader kind="video" label={lesson.videoId ? 'Substituir vídeo' : 'Enviar vídeo'} onDone={(uploadId) => onChange({ videoId: uploadId, youtubeUrl: undefined })} />
      </>}
      {(lesson.videoId || lesson.youtubeUrl !== undefined) && <button type="button" className="button button-outline button-sm" onClick={() => onChange({ videoId: undefined, youtubeUrl: undefined })}>Remover vídeo</button>}
    </div> : <p className="hint-text" data-testid={`lesson-reading-no-video-${id}`}>Aulas de leitura não podem receber vídeo ou link do YouTube.</p>}
    <div className="upload-block"><span className="field-title"><FileText size={15} /> Materiais complementares</span>
      {lesson.materials.map((m, i) => <div key={i} className="material-edit"><div className="form-grid"><Field id={`${id}-mt-${i}`} label="Título do material"><input id={`${id}-mt-${i}`} value={m.title} onChange={(e) => onChange({ materials: lesson.materials.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)) })} /></Field></div>
        {m.uploadId ? <div className="file-chip"><a href={downloadFileUrl(m.uploadId)}><Download size={13} /> Arquivo anexado</a></div> : <Field id={`${id}-mb-${i}`} label="Texto do material"><textarea id={`${id}-mb-${i}`} value={m.body} onChange={(e) => onChange({ materials: lesson.materials.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)) })} /></Field>}
        <button type="button" className="button button-outline button-sm" onClick={() => onChange({ materials: lesson.materials.filter((_, j) => j !== i) })}><Trash2 size={14} /> Remover material</button></div>)}
      <div className="upload-row"><button type="button" className="button button-outline button-sm" onClick={() => onChange({ materials: [...lesson.materials, { title: '', body: '' }] })}><Plus size={14} /> Material em texto</button>
        <Uploader kind="material" label="Enviar arquivo" onDone={(uploadId, name) => onChange({ materials: [...lesson.materials, { title: name, body: '', uploadId }] })} /></div>
    </div>
  </div>;
}

function Uploader({ kind, label, onDone }: { kind: 'video' | 'material' | 'image'; label: string; onDone: (id: string, name: string) => void }) {
  const setBusy = useContext(UploadBusy);
  const [progress, setProgress] = useState<number | null>(null);
  const [err, setErr] = useState('');
  const accept = kind === 'video' ? 'video/mp4,video/webm' : kind === 'image' ? 'image/png,image/jpeg' : '.pdf,application/pdf';
  const handle = async (file: File | undefined) => {
    if (!file) return;
    setErr(''); setProgress(0); setBusy(true);
    try { const id = await uploadFile(file, kind, setProgress); onDone(id, file.name.replace(/\.[^.]+$/, '')); setProgress(null); }
    catch (e) { setErr(errorMessage(e, 'Falha no envio do arquivo.')); setProgress(null); }
    finally { setBusy(false); }
  };
  return <div className="uploader"><label className={`button button-outline button-sm ${progress !== null ? 'is-busy' : ''}`}><Upload size={14} />{progress !== null ? `Enviando ${progress}%` : label}<input type="file" className="sr-only" accept={accept} disabled={progress !== null} onChange={(e) => { void handle(e.target.files?.[0]); e.target.value = ''; }} /></label>
    <small>{kind === 'video' ? 'MP4 ou WebM, até 100 MB.' : kind === 'image' ? 'PNG ou JPEG, até 20 MB.' : 'PDF, até 20 MB. Materiais em texto também serão exibidos como PDF.'}</small>
    {progress !== null && <div className="progress-track" role="progressbar" aria-label="Progresso do envio" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><span style={{ width: `${progress}%` }} /></div>}
    {err && <Alert>{err}</Alert>}</div>;
}

function AssignPanel({ state, training }: { state: PortalState; training: Training }) {
  const [people, setPeople] = useState<string[]>([]);
  const [depts, setDepts] = useState<string[]>([]);
  const [msg, setMsg] = useState('');
  const [dueAt, setDueAt] = useState('');
  const action = useAction();
  const learners = state.people.filter((p) => p.role === 'learner' && p.active);
  const departments = state.departments.filter((d) => d.active);
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const published = training.status === 'published';
  const submit = () => {
    setMsg('');
    action.mutate({ action: 'assign', data: { trainingId: training.id, personIds: people, departmentIds: depts, dueAt: dueAt || null } }, { onSuccess: (result) => {
      setPeople([]); setDepts([]);
      const outcomes = Array.isArray(result?.notifications) ? result.notifications as { status: string }[] : [];
      const sent = outcomes.filter(item => item.status === 'sent').length;
      const pending = outcomes.filter(item => item.status === 'email_not_configured').length;
      const failed = outcomes.filter(item => item.status === 'failed').length;
      const created = Number(result?.created ?? 0);
      setMsg(created
        ? `Atribuição registrada (${created} nova). ${sent} envio(s) confirmado(s), ${pending} pendente(s) e ${failed} com falha.`
        : 'Atribuição registrada. As matrículas já existentes foram mantidas e não receberam novo e-mail.');
    } });
  };
  return <section className="editor-panel assign-panel" aria-labelledby="assign-h"><div className="panel-title"><h2 id="assign-h"><Send size={16} /> Atribuir treinamento</h2></div>
    {!published ? <p className="hint-text">Publique e salve o treinamento para poder atribuí-lo.</p> : <>
      <p className="hint-text">Cada atribuição recebe uma cópia do conteúdo atual. Setores incluem os colaboradores ativos no momento da atribuição.</p>
      <Field id="assign-deadline" label="Prazo (opcional)"><input id="assign-deadline" type="date" value={dueAt} onChange={e => setDueAt(e.target.value)} /></Field>
      <div className="assign-grid">
        <fieldset><legend>Setores ativos</legend>{departments.length ? departments.map((d) => <label key={d.id} className="check-field"><input type="checkbox" checked={depts.includes(d.id)} onChange={() => setDepts(toggle(depts, d.id))} data-testid={`check-assign-dept-${d.id}`} /> {d.name}</label>) : <p className="hint-text">Nenhum setor ativo.</p>}</fieldset>
        <fieldset><legend>Colaboradores ativos</legend>{learners.length ? learners.map((p) => <label key={p.id} className="check-field"><input type="checkbox" checked={people.includes(p.id)} onChange={() => setPeople(toggle(people, p.id))} data-testid={`check-assign-person-${p.id}`} /> {p.name}</label>) : <p className="hint-text">Nenhum colaborador ativo.</p>}</fieldset>
      </div>
      {action.isError && <Alert>{errorMessage(action.error)}</Alert>}{msg && <p className="success-message" role="status">{msg}</p>}
      <div className="dialog-actions"><button type="button" className="button button-primary" disabled={action.isPending || (!people.length && !depts.length)} onClick={submit} data-testid="button-assign">{action.isPending ? 'Atribuindo...' : `Atribuir (${depts.length} setores, ${people.length} pessoas)`}</button></div>
    </>}
  </section>;
}

export function InvitationsPage({ state }: { state: PortalState }) {
  const [query, setQuery] = useState('');
  const [training, setTraining] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'sent' | 'failed'>('all');
  const [retryMessage, setRetryMessage] = useState('');
  const config = useInvitationConfig();
  const retry = useRetryInvitations();
  const peopleById = new Map(state.people.map(person => [person.id, person]));
  const list = state.enrollments.filter(enrollment => {
    const recipient = peopleById.get(enrollment.personId)?.name ?? '';
    const status = enrollment.invitationStatus;
    const matchesStatus = statusFilter === 'all' ||
      (statusFilter === 'sent' && status === 'sent') ||
      (statusFilter === 'failed' && status === 'failed') ||
      (statusFilter === 'pending' && status !== 'sent' && status !== 'failed');
    return matchesStatus && (!training || enrollment.trainingId === training) &&
      norm(`${recipient} ${enrollment.content.title}`).includes(norm(query));
  });
  const statusView = (status: string) => {
    if (status === 'sent') return { label: 'Enviado · confirmado pelo provedor', className: 'badge badge-on' };
    if (status === 'failed') return { label: 'Falha de envio', className: 'badge' };
    if (status === 'sending') return { label: 'Envio em andamento', className: 'badge' };
    return { label: 'Pendente · configuração necessária', className: 'badge' };
  };
  // The API's database lease prevents duplicate sends and allows a stuck "sending" row to recover.
  const retryable = list.filter(enrollment => enrollment.invitationStatus !== 'sent');
  const retryItems = (ids: string[]) => {
    setRetryMessage('');
    retry.mutate(ids, { onSuccess: results => {
      const sent = results.filter(item => item.status === 'sent').length;
      const pending = results.filter(item => item.status === 'email_not_configured').length;
      const failed = results.filter(item => item.status === 'failed').length;
      const sending = results.filter(item => item.status === 'sending').length;
      setRetryMessage(results.length
        ? `Tentativa finalizada: ${sent} confirmado(s), ${pending} pendente(s), ${failed} com falha e ${sending} já em andamento.`
        : 'Não há matrículas elegíveis para nova tentativa.');
    } });
  };
  return <Shell user={state.user} active="/admin/invitations" title="Convites e atribuições" description="Acompanhe quem recebeu cada treinamento, o prazo e a situação do convite.">
    <section className="editor-panel" aria-label="Configuração de envio de e-mail">
      <h2>Configuração de envio de e-mail</h2>
      {config.isLoading ? <p className="hint-text" role="status">Verificando a configuração segura do envio…</p>
        : config.isError ? <Alert>{errorMessage(config.error, 'Não foi possível verificar a configuração de e-mail.')}</Alert>
        : <p className={config.data?.configured ? 'success-message' : 'hint-text'} role="status">{config.data?.message}</p>}
      <p className="hint-text">A situação só muda para enviado após o Resend confirmar a aceitação da mensagem. Falhas e pendências podem ser tentadas novamente aqui.</p>
    </section>
    <div className="catalog-toolbar invitation-list-toolbar">
      <div><h2>Convites registrados</h2><p>{list.length} de {state.enrollments.length} atribuições</p></div>
      <div className="toolbar-actions">
        <SearchBox value={query} onChange={setQuery} label="Buscar destinatário ou treinamento" />
        <label className="select-inline"><span className="sr-only">Filtrar por treinamento</span><select value={training} onChange={event => setTraining(event.target.value)}><option value="">Todos os treinamentos</option>{state.trainings.map(item => <option key={item.id} value={item.id}>{item.content.title}</option>)}</select></label>
        <label className="select-inline"><span className="sr-only">Filtrar por situação do envio</span><select value={statusFilter} onChange={event => setStatusFilter(event.target.value as typeof statusFilter)}><option value="all">Todas as situações</option><option value="pending">Pendentes</option><option value="sent">Enviados</option><option value="failed">Com falha</option></select></label>
        <button type="button" className="button button-primary" onClick={() => retryItems(retryable.map(item => item.id))} disabled={!retryable.length || retry.isPending} data-testid="button-retry-invitations">{retry.isPending ? 'Tentando novamente…' : `Tentar novamente (${retryable.length})`}</button>
      </div>
    </div>
    {retry.isError && <Alert>{errorMessage(retry.error, 'Não foi possível tentar novamente agora.')}</Alert>}
    {retryMessage && <p className="success-message" role="status" data-testid="status-retry-invitations">{retryMessage}</p>}
    {list.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th scope="col">Destinatário</th><th scope="col">Treinamento</th><th scope="col">Atribuído em</th><th scope="col">Prazo</th><th scope="col">Situação do envio</th><th scope="col"><span className="sr-only">Ações</span></th></tr></thead><tbody>{list.map(enrollment => {
      const recipient = peopleById.get(enrollment.personId);
      const status = statusView(enrollment.invitationStatus);
      const canRetry = enrollment.invitationStatus !== 'sent';
      return <tr key={enrollment.id} data-testid={`row-invitation-${enrollment.id}`}><th scope="row">{recipient?.name ?? 'Colaborador'}</th><td>{enrollment.content.title}</td><td>{formatDate(enrollment.assignedAt)}</td><td>{formatDate(enrollment.dueAt)}</td><td><span className={status.className}>{status.label}</span></td><td className="cell-actions">{canRetry && <button type="button" className="button button-outline button-sm" onClick={() => retryItems([enrollment.id])} disabled={retry.isPending} aria-label={`Tentar novamente o envio para ${recipient?.name ?? 'colaborador'}`} data-testid={`button-retry-invitation-${enrollment.id}`}>Reenviar</button>}</td></tr>;
    })}</tbody></table></div> : <Empty title="Nenhuma atribuição encontrada" text={state.enrollments.length ? 'Altere os filtros para encontrar convites.' : 'As atribuições registradas aparecerão nesta tela.'} />}
  </Shell>;
}

function useFilters() {
  const [q, setQ] = useState('');
  const [training, setTraining] = useState('');
  const [dept, setDept] = useState('');
  return { q, setQ, training, setTraining, dept, setDept };
}
function FilterBar({ state, f }: { state: PortalState; f: ReturnType<typeof useFilters> }) {
  return <div className="filter-bar"><SearchBox value={f.q} onChange={f.setQ} label="Buscar por colaborador" />
    <label className="select-inline"><span className="sr-only">Filtrar por treinamento</span><select value={f.training} onChange={(e) => f.setTraining(e.target.value)} data-testid="select-filter-training"><option value="">Todos os treinamentos</option>{state.trainings.map((t) => <option key={t.id} value={t.id}>{t.content.title}</option>)}</select></label>
    <label className="select-inline"><span className="sr-only">Filtrar por setor</span><select value={f.dept} onChange={(e) => f.setDept(e.target.value)} data-testid="select-filter-department"><option value="">Todos os setores</option>{state.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label></div>;
}
function applyFilters<T extends { recipient: string; training: string; trainingId: string; departmentId: string | null }>(list: T[], f: ReturnType<typeof useFilters>) {
  return list.filter((x) => (!f.training || x.trainingId === f.training) && (!f.dept || x.departmentId === f.dept) && norm(`${x.recipient} ${x.training}`).includes(norm(f.q)));
}

export function FeedbacksPage({ state }: { state: PortalState }) {
  const f = useFilters();
  const list = useMemo(() => applyFilters(state.feedbacks, f), [state.feedbacks, f]);
  const avg = list.length ? (list.reduce((s, x) => s + x.rating, 0) / list.length).toFixed(1).replace('.', ',') : '—';
  return <Shell user={state.user} active="/admin/feedbacks" title="Feedbacks" description="Avaliações enviadas pelos colaboradores após a conclusão.">
    <div className="catalog-toolbar"><div><h2>Feedbacks recebidos</h2><p>{list.length} de {state.feedbacks.length} · nota média {avg}</p></div><FilterBar state={state} f={f} /></div>
    {list.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th scope="col">Colaborador</th><th scope="col">Treinamento</th><th scope="col">Setor</th><th scope="col">Nota</th><th scope="col">Comentário</th><th scope="col">Enviado</th></tr></thead><tbody>{list.map((x) => <tr key={x.id}><th scope="row">{x.recipient}</th><td>{x.training}</td><td>{x.department}</td><td><span aria-label={`${x.rating} de 5`}>{x.rating} / 5</span></td><td className="cell-wrap">{x.comment || <span className="muted">Sem comentário</span>}</td><td>{formatDate(x.sentAt)}</td></tr>)}</tbody></table></div> : <Empty title="Nenhum feedback" text={state.feedbacks.length ? 'Nenhum feedback corresponde aos filtros.' : 'Os feedbacks aparecerão após os colaboradores concluírem e avaliarem treinamentos.'} />}
  </Shell>;
}

export function AdminCertificatesPage({ state }: { state: PortalState }) {
  const f = useFilters();
  const list = useMemo(() => applyFilters(state.certificates, f), [state.certificates, f]);
  return <Shell user={state.user} active="/admin/certificates" title="Certificados" description="Certificados emitidos automaticamente na conclusão dos treinamentos.">
    <div className="catalog-toolbar"><div><h2>Certificados emitidos</h2><p>{list.length} de {state.certificates.length}</p></div><FilterBar state={state} f={f} /></div>
    {list.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th scope="col">Colaborador</th><th scope="col">Treinamento</th><th scope="col">Setor</th><th scope="col">Carga</th><th scope="col">Emissão</th><th scope="col"><span className="sr-only">Ações</span></th></tr></thead><tbody>{list.map((c) => <tr key={c.id}><th scope="row">{c.recipient}</th><td>{c.training}</td><td>{c.department}</td><td>{c.duration}</td><td>{formatDate(c.issuedAt)}</td><td className="cell-actions"><a href={certificateUrl(c.id)} download className="button button-outline button-sm" data-testid={`button-download-cert-${c.id}`}><Award size={14} /> Baixar</a></td></tr>)}</tbody></table></div> : <Empty title="Nenhum certificado" text={state.certificates.length ? 'Nenhum certificado corresponde aos filtros.' : 'Certificados são emitidos quando colaboradores atendem aos critérios do treinamento.'} />}
  </Shell>;
}
