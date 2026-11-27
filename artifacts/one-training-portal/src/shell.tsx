import { useEffect, useState, type ReactNode } from 'react';
import { Award, BarChart3, BookOpen, Building2, CalendarDays, CircleHelp, GraduationCap, LogOut, Menu, MessageSquareText, Play, Send, UserRound, Users, X } from 'lucide-react';
import { Link, useLocation } from 'wouter';
import type { Person } from './portalTypes';
import { errorMessage, initials, useLogout } from './lib/portal';
import { PortalLogo } from './components/PortalLogo';

const learnerNav = [
  { label: 'Dashboard', href: '/', icon: BookOpen },
  { label: 'Meus cursos', href: '/courses', icon: Play },
  { label: 'Certificados', href: '/certificates', icon: Award },
  { label: 'Meu perfil', href: '/profile', icon: UserRound },
];
const adminNav = [
  { label: 'Dashboard', href: '/admin', icon: BarChart3 },
  { label: 'Departamentos', href: '/admin/departments', icon: Building2 },
  { label: 'Colaboradores', href: '/admin/people', icon: Users },
  { label: 'Treinamentos', href: '/admin/trainings', icon: GraduationCap },
  { label: 'Convites', href: '/admin/invitations', icon: Send },
  { label: 'Feedbacks', href: '/admin/feedbacks', icon: MessageSquareText },
  { label: 'Certificados', href: '/admin/certificates', icon: Award },
  { label: 'Minha conta', href: '/profile', icon: UserRound },
];

export function Shell({ user, active, title, description, count, children }: { user: Person; active: string; title: string; description?: string; count?: number; children: ReactNode }) {
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => { document.title = `${title} · ONE`; }, [title]);
  const [location, navigate] = useLocation();
  const logout = useLogout();
  const isAdmin = user.role === 'admin';
  const items = isAdmin ? adminNav : learnerNav;
  const home = isAdmin ? '/admin' : '/';
  const doLogout = () => logout.mutate(undefined, { onSuccess: () => navigate('/login') });
  const nav = () => items.map(({ label, href, icon: Icon }) => {
    const selected = active === href || (href !== home && location.startsWith(href));
    return <Link key={href} href={href} aria-current={selected ? 'page' : undefined} data-testid={`link-nav-${label.toLowerCase().replaceAll(' ', '-')}`} className={`nav-link ${selected ? 'is-active' : ''}`} onClick={() => setMenuOpen(false)}><Icon size={19} strokeWidth={1.8} aria-hidden="true" /><span>{label}</span>{href === '/courses' && count !== undefined && <span className="nav-count">{count}</span>}</Link>;
  });
  return <div className="portal">
    <aside className="sidebar">
      <Link href={home} className="brand with-logo" aria-label="ONE Inteligência, ir para o início" data-testid="link-brand-home"><PortalLogo className="portal-logo-image" /></Link>
      <p className="side-label">{isAdmin ? 'Administração' : 'Área do colaborador'}</p>
      <nav className="side-nav" aria-label="Navegação principal">{nav()}</nav>
      <div className="sidebar-foot"><div className="help-row"><CircleHelp size={19} aria-hidden="true" /><span><b>Precisa de ajuda?</b><small>Consulte os canais internos de apoio.</small></span></div>
        <button type="button" className="nav-link logout-link" onClick={doLogout} disabled={logout.isPending} data-testid="button-logout"><LogOut size={18} aria-hidden="true" /><span>{logout.isPending ? 'Saindo...' : 'Sair'}</span></button>
         <p>Dados persistidos no servidor</p></div>
    </aside>
    <main className="main">
      <header className="topbar">
        <div className="topbar-left">
          <button className="menu-trigger" aria-label={menuOpen ? 'Fechar menu de navegação' : 'Abrir menu de navegação'} aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)} type="button" data-testid="button-mobile-menu">{menuOpen ? <X size={20} /> : <Menu size={20} />}</button>
          <PortalLogo className="mobile-brand-logo" /><span className="portal-label">{isAdmin ? 'Administração de treinamentos' : 'Portal do colaborador'}</span>
        </div>
        <div className="user-badge"><span className="avatar" aria-label={user.name} data-testid="text-user-avatar">{initials(user.name)}</span><span className="user-text"><b>{user.name}</b><small>{isAdmin ? 'Administrador' : 'Colaborador'}</small></span></div>
      </header>
      {menuOpen && <nav className="mobile-nav" aria-label="Navegação principal">{nav()}<button type="button" className="nav-link" onClick={doLogout} data-testid="button-logout-mobile"><LogOut size={18} aria-hidden="true" /><span>Sair</span></button></nav>}
      {logout.isError && <p className="alert-message" role="alert">{errorMessage(logout.error)}</p>}
      <div className="content-wrap">
        <div className="page-heading"><div><h1>{title}</h1><p>{description ?? 'Treinamento corporativo para o seu percurso na ONE.'}</p></div><div className="heading-context"><CalendarDays size={16} aria-hidden="true" /> {isAdmin ? 'Gestão de treinamentos' : 'Seu percurso de treinamentos'}</div></div>
        {children}
          <footer className="page-footer"><span>ONE · Portal de treinamentos corporativos</span><span>Acesso ao ambiente de treinamentos.</span></footer>
      </div>
    </main>
  </div>;
}

export function LoadingBlock({ label = 'Carregando dados' }: { label?: string }) {
  return <div className="skeleton-wrap" role="status" aria-live="polite" aria-label={label}><div className="skeleton skeleton-line" /><div className="skeleton-grid"><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /></div><span className="sr-only">{label}...</span></div>;
}

export function ErrorBlock({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div className="empty-state" role="alert" data-testid="state-error"><CircleHelp size={31} /><h3>Não foi possível carregar</h3><p>{message}</p><button className="button button-outline" style={{ marginTop: 15 }} type="button" onClick={onRetry} data-testid="button-retry">Tentar novamente</button></div>;
}
