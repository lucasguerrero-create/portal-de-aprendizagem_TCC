import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Clock, GraduationCap, RefreshCw } from 'lucide-react';
import { Link } from 'wouter';
import type { Enrollment, PortalState } from './portalTypes';
import { Shell } from './shell';
import { enrollmentProgress, enrollmentStatus, formatDate, pct, stateKey } from './lib/portal';

export function durationLabel(seconds: number) {
  if (!seconds || seconds < 60) return seconds > 0 ? 'Menos de 1 min' : 'Sem tempo registrado';
  const minutes = Math.floor(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

function BackLink() {
  return <Link href="/admin/people" className="back-link" data-testid="link-back-people"><ArrowLeft size={16} aria-hidden="true" /> Voltar para colaboradores</Link>;
}

export function PersonDetailPage({ state, personId }: { state: PortalState; personId: string }) {
  const client = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const person = state.people.find(p => p.id === personId && p.role === 'learner');
  if (!person) return <Shell user={state.user} active="/admin/people" title="Colaborador não encontrado">
    <BackLink />
    <div className="empty-state"><GraduationCap size={31} /><h3>Colaborador inexistente</h3><p>O endereço não corresponde a nenhum colaborador cadastrado. Ele pode ter sido removido ou o link está incorreto.</p></div>
  </Shell>;
  const deptName = (id: string | null) => state.departments.find(d => d.id === id)?.name ?? 'Sem setor';
  const rows = state.enrollments.filter(e => e.personId === person.id).sort((a, b) => b.assignedAt.localeCompare(a.assignedAt));
  const statusOf = (e: Enrollment) => enrollmentStatus(e);
  const completed = rows.filter(e => statusOf(e) === 'Concluído').length;
  const ongoing = rows.filter(e => statusOf(e) === 'Em andamento').length;
  const notStarted = rows.length - completed - ongoing;
  const started = completed + ongoing;
  const totalSeconds = state.activityTotals.find(t => t.personId === person.id)?.activeSeconds ?? 0;
  const refresh = async () => { setRefreshing(true); try { await client.invalidateQueries({ queryKey: stateKey }); } finally { setRefreshing(false); } };

  return <Shell user={state.user} active="/admin/people" title={person.name} description="Progresso individual, incluindo conteúdos atribuídos no passado com o título e setor registrados na atribuição.">
    <BackLink />
    <section className="person-head" aria-label="Dados do colaborador">
      <dl className="person-facts">
        <div><dt>E-mail</dt><dd data-testid="text-person-email">{person.email}</dd></div>
        <div><dt>Setor atual</dt><dd data-testid="text-person-department">{deptName(person.departmentId)}</dd></div>
        <div><dt>Situação</dt><dd><span className={`badge ${person.active ? 'badge-on' : ''}`} data-testid="status-person-active">{person.active ? 'Ativo' : 'Inativo'}</span></dd></div>
        <div><dt>Tempo ativo total</dt><dd data-testid="text-person-total-time">{durationLabel(totalSeconds)}</dd></div>
      </dl>
      <button type="button" className="button button-outline button-sm" onClick={refresh} disabled={refreshing} data-testid="button-refresh-person"><RefreshCw size={14} aria-hidden="true" /> {refreshing ? 'Atualizando...' : 'Atualizar dados'}</button>
    </section>

    <section className="stats" aria-label="Resumo de atribuições">
      <div className="stat"><b data-testid="text-count-assigned">{rows.length}</b><span>Atribuídos</span></div>
      <div className="stat"><b data-testid="text-count-started">{started}</b><span>Iniciados (em andamento + concluídos)</span></div>
      <div className="stat"><b data-testid="text-count-ongoing">{ongoing}</b><span>Em andamento (sem concluídos)</span></div>
      <div className="stat"><b data-testid="text-count-completed">{completed}</b><span>Concluídos</span></div>
    </section>
    <p className="person-note" data-testid="text-count-not-started"><b>{notStarted}</b> {notStarted === 1 ? 'treinamento ainda não iniciado' : 'treinamentos ainda não iniciados'}. Iniciados incluem atividade registrada no treinamento, aulas concluídas, tentativas de quiz e conclusões. Em andamento são os iniciados ainda não concluídos.</p>

    <section className="dashboard-report-section" aria-labelledby="person-enrollments">
      <div className="section-heading"><div><h2 id="person-enrollments">Treinamentos atribuídos</h2><p>Título e setor exibidos como registrados no momento da atribuição, mesmo que o treinamento tenha sido alterado depois.</p></div></div>
      {rows.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th scope="col">Treinamento</th><th scope="col">Setor na atribuição</th><th scope="col">Atribuído em</th><th scope="col">Situação</th><th scope="col">Progresso</th><th scope="col">Nota</th><th scope="col">Tempo ativo</th></tr></thead>
        <tbody>{rows.map(e => { const p = enrollmentProgress(e); return <tr key={e.id} data-testid={`row-enrollment-${e.id}`}>
          <th scope="row">{e.content.title || 'Sem título'}</th>
          <td>{deptName(e.departmentId)}</td>
          <td>{formatDate(e.assignedAt)}</td>
          <td><span className={`badge ${statusOf(e) === 'Concluído' ? 'badge-on' : ''}`}>{statusOf(e)}</span></td>
          <td><div className="row-progress"><div className="progress-track" role="progressbar" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100} aria-label={`Progresso de ${e.content.title}`}><span style={{ width: `${p}%` }} /></div><span>{pct(p)}</span></div></td>
          <td>{pct(e.score)}</td>
          <td>{e.activeSeconds > 0 ? durationLabel(e.activeSeconds) : <span className="muted">Sem tempo registrado</span>}</td>
        </tr>; })}</tbody></table></div>
        : <div className="empty-state"><GraduationCap size={31} /><h3>Nenhum treinamento atribuído</h3><p>Este colaborador ainda não recebeu atribuições. Atribua treinamentos pela edição de um treinamento publicado.</p></div>}
    </section>

    <aside className="prototype-note person-method" aria-label="Como o tempo é estimado"><Clock size={14} aria-hidden="true" /><span>
      <b>Como o tempo é estimado.</b> O tempo ativo é contado apenas enquanto a página do portal está visível e houve interação recente ou um vídeo está em reprodução. Não há rastreamento detalhado de cliques. Quando possível, o tempo é alocado ao treinamento aberto; o total inclui esse tempo mais o tempo em outras páginas do portal, por isso pode ser maior que a soma da tabela. Dados atualizados automaticamente a cada 30 segundos e ao retornar à janela.
    </span></aside>
  </Shell>;
}
