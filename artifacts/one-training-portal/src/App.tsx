import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider, useMutation, useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, LockKeyhole } from 'lucide-react';
import { Redirect, Route, Switch, useLocation, Router as WouterRouter } from 'wouter';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Toaster } from '@/components/ui/toaster';
import { ErrorBoundary } from '@/components/error-boundary';
import NotFound from '@/pages/not-found';
import './App.css';
import type { Person, PortalState } from './portalTypes';
import { errorMessage, sessionKey, stateKey, useLogin, usePortalState, useSession, useVerifyLogin } from './lib/portal';
import { ErrorBlock, LoadingBlock } from './shell';
import { PortalLogo } from './components/PortalLogo';
import { PortalActivity } from './components/PortalActivity';
import { completePortalPasswordReset, requestPortalPasswordReset, verifyPortalPasswordReset } from '@workspace/api-client-react';
import { CatalogPage, CertificateVerificationPage, CertificatesPage, CoursePage, DashboardPage, PasswordChangeForm, ProfilePage } from './learner';
import { PersonDetailPage } from './person-detail';
import { AdminCertificatesPage, AdminDashboard, DepartmentsPage, FeedbacksPage, InvitationsPage, PeoplePage, TrainingEditorPage, TrainingsPage } from './admin';

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } });

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <PortalRoutes />
          <Toaster />
        </WouterRouter>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function PortalRoutes() {
  const [location] = useLocation();
  const session = useSession();
  const legacyRecoveryLink = location === '/login' && new URLSearchParams(window.location.search).get('recovery') === '1';
  if (location === '/recover-password' || legacyRecoveryLink) return <LoginPage recovery />;
  if (location.startsWith('/verify/')) return <ErrorBoundary resetKey={location}><Switch>
    <Route path="/verify/:id">{params => <CertificateVerificationPage certificateId={params.id} />}</Route>
    <Route component={NotFound} />
  </Switch></ErrorBoundary>;
  if (session.isLoading) return <div className="login-page"><LoadingBlock label="Verificando sessão" /></div>;
  if (session.isError && (session.error as { status?: number }).status !== 401) return <div className="login-page"><ErrorBlock message={errorMessage(session.error)} onRetry={() => void session.refetch()} /></div>;
  const user = session.data ?? null;
  if (location === '/login') return user ? <Redirect to={user.role === 'admin' ? '/admin' : '/'} /> : <LoginPage />;
  if (!user) return <Redirect to="/login" />;
  if (user.mustChangePassword && location !== '/change-password') return <Redirect to="/change-password" />;
  if (!user.mustChangePassword && location === '/change-password') return <Redirect to={user.role === 'admin' ? '/admin' : '/'} />;
  if (location === '/change-password') return <ForcePasswordPage user={user} />;
  const isAdminRoute = location === '/admin' || location.startsWith('/admin/');
  if (user.role === 'admin' && !isAdminRoute && location !== '/profile') return <Redirect to="/admin" />;
  if (user.role !== 'admin' && isAdminRoute) return <Redirect to="/" />;
  return <ErrorBoundary resetKey={location}><StateGate user={user}>{(state) => <Switch>
    <Route path="/">{() => <DashboardPage state={state} />}</Route>
    <Route path="/courses">{() => <CatalogPage state={state} />}</Route>
    <Route path="/courses/:id">{(p) => <CoursePage state={state} enrollmentId={p.id} />}</Route>
    <Route path="/certificates">{() => <CertificatesPage state={state} />}</Route>
    <Route path="/profile">{() => <ProfilePage state={state} />}</Route>
    <Route path="/admin">{() => <AdminDashboard state={state} />}</Route>
    <Route path="/admin/departments">{() => <DepartmentsPage state={state} />}</Route>
    <Route path="/admin/people">{() => <PeoplePage state={state} />}</Route>
    <Route path="/admin/people/:id">{(p) => <PersonDetailPage state={state} personId={p.id} />}</Route>
    <Route path="/admin/trainings">{() => <TrainingsPage state={state} />}</Route>
    <Route path="/admin/trainings/new">{() => <TrainingEditorPage state={state} />}</Route>
    <Route path="/admin/trainings/:id">{(p) => <TrainingEditorPage state={state} trainingId={p.id} />}</Route>
    <Route path="/admin/invitations">{() => <InvitationsPage state={state} />}</Route>
    <Route path="/admin/feedbacks">{() => <FeedbacksPage state={state} />}</Route>
    <Route path="/admin/certificates">{() => <AdminCertificatesPage state={state} />}</Route>
    <Route component={NotFound} />
  </Switch>}</StateGate></ErrorBoundary>;
}

function StateGate({ user, children }: { user: Person; children: (state: PortalState) => ReactNode }) {
  const client = useQueryClient();
  const state = usePortalState(user.id);
  useEffect(() => {
    if (state.isError && (state.error as { status?: number }).status === 401) {
      client.setQueryData(sessionKey, null);
      client.removeQueries({ queryKey: stateKey });
    }
  }, [state.isError, state.error, client]);
  if (state.isLoading) return <div className="content-wrap"><LoadingBlock /></div>;
  if (state.isError || !state.data) return <div className="content-wrap"><ErrorBlock message={state.isError ? errorMessage(state.error) : 'O servidor não retornou dados do portal.'} onRetry={() => void state.refetch()} /></div>;
  return <><PortalActivity state={state.data} />{children({ ...state.data, user: state.data.user ?? user })}</>;
}

function LoginPage({ recovery = false }: { recovery?: boolean }) {
  const recoveryLink = recovery;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [loginCode, setLoginCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [role, setRole] = useState<'learner' | 'admin'>('learner');
  const [step, setStep] = useState<'login' | 'login-verify' | 'request' | 'verify' | 'reset'>(() => recoveryLink ? 'verify' : 'login');
  const [err, setErr] = useState('');
  const [notice, setNotice] = useState(() => recoveryLink ? 'Informe seu e-mail corporativo e o código recebido para continuar.' : '');
  const login = useLogin();
  const verifyLogin = useVerifyLogin();
  const requestReset = useMutation({ mutationFn: (input: { email: string }) => requestPortalPasswordReset(input) });
  const verifyReset = useMutation({ mutationFn: (input: { email: string; code: string }) => verifyPortalPasswordReset(input) });
  const completeReset = useMutation({ mutationFn: (input: { email: string; code: string; newPassword: string }) => completePortalPasswordReset(input) });
  const client = useQueryClient();
  const [, navigate] = useLocation();
  useEffect(() => {
    if (recovery) {
      setStep('verify');
      setErr('');
      setNotice('Informe seu e-mail corporativo e o código recebido para continuar.');
    }
  }, [recovery]);
  const normalizedEmail = email.trim().toLowerCase();
  const startReset = () => { setStep('request'); setErr(''); setNotice(''); };
  const backToLogin = () => {
    if (recoveryLink) window.history.replaceState(window.history.state, '', window.location.pathname);
    setStep('login'); setErr(''); setNotice(''); setPassword(''); setResetCode(''); setLoginCode(''); setNewPassword(''); setConfirmPassword('');
    navigate('/login');
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!normalizedEmail || !password) return setErr('Informe e-mail e senha.');
    setErr('');
    login.mutate({ email: normalizedEmail, password, role }, {
      onSuccess: () => {
        setStep('login-verify');
        setLoginCode('');
        setErr('');
        setNotice('Enviamos um código de verificação para o e-mail da sua conta. Ele expira em 10 minutos.');
      },
      onError: (error) => setErr(errorMessage(error, 'E-mail, senha ou perfil incorretos.')),
    });
  };
  const submitLoginCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{8}$/.test(loginCode)) return setErr('Informe o código de oito dígitos.');
    setErr('');
    try {
      const person = await verifyLogin.mutateAsync({ email: normalizedEmail, code: loginCode });
      navigate(person.mustChangePassword ? '/change-password' : person.role === 'admin' ? '/admin' : '/');
    } catch (error) {
      setErr(errorMessage(error, 'O código é inválido ou expirou.'));
    }
  };
  const resendLoginCode = () => {
    setErr('');
    setNotice('');
    login.mutate({ email: normalizedEmail, password, role }, {
      onSuccess: () => setNotice('Enviamos um novo código. O código anterior deixou de valer.'),
      onError: (error) => setErr(errorMessage(error)),
    });
  };
  const submitResetRequest = async (e: FormEvent) => {
    e.preventDefault();
    if (!normalizedEmail) return setErr('Informe seu e-mail corporativo.');
    setErr(''); setNotice('');
    try {
      await requestReset.mutateAsync({ email: normalizedEmail });
      setNotice('Se houver uma conta ativa para este e-mail, enviaremos um código.');
      setStep('verify');
    } catch (error) { setErr(errorMessage(error)); }
  };
  const submitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!normalizedEmail) return setErr('Informe seu e-mail corporativo.');
    if (!/^\d{8}$/.test(resetCode)) return setErr('Informe o código de oito dígitos.');
    setErr(''); setNotice('');
    try {
      await verifyReset.mutateAsync({ email: normalizedEmail, code: resetCode });
      setStep('reset');
    } catch (error) { setErr(errorMessage(error)); }
  };
  const submitNewPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) return setErr('A nova senha deve ter pelo menos 8 caracteres.');
    if (newPassword.length > 128) return setErr('A nova senha deve ter no máximo 128 caracteres.');
    if (newPassword !== confirmPassword) return setErr('A confirmação não corresponde à nova senha.');
    setErr('');
    try {
      await completeReset.mutateAsync({ email: normalizedEmail, code: resetCode, newPassword });
      client.setQueryData(sessionKey, null);
      client.removeQueries({ queryKey: stateKey });
      setPassword(''); setResetCode(''); setNewPassword(''); setConfirmPassword('');
      if (recoveryLink) window.history.replaceState(window.history.state, '', window.location.pathname);
      setStep('login');
      setNotice('Senha redefinida. Entre com sua nova senha.');
      navigate('/login');
    } catch (error) { setErr(errorMessage(error)); }
  };
  return <div className="login-page"><main className="login-card" aria-labelledby="login-title">
    <div className="brand with-logo"><PortalLogo className="portal-logo-image" /></div>
    <h1 id="login-title">{step === 'login' ? 'Entrar no portal' : step === 'login-verify' ? 'Verificar seu acesso' : step === 'request' ? 'Recuperar senha' : step === 'verify' ? 'Verificar código' : 'Criar nova senha'}</h1>
    <p className="login-sub">{step === 'login' ? 'Informe seu e-mail e senha e selecione o perfil cadastrado para sua conta.' : step === 'login-verify' ? 'Digite o código de oito dígitos que enviamos para o e-mail cadastrado. O código expira em 10 minutos.' : step === 'request' ? 'Informe seu e-mail corporativo para receber um código de recuperação.' : step === 'verify' ? 'Informe seu e-mail corporativo e o código de oito dígitos recebido.' : 'Escolha uma nova senha para sua conta.'}</p>
    {step === 'login' && <form onSubmit={submit} noValidate className="admin-form">
      <fieldset className="role-choice"><legend>Perfil de acesso</legend>
        <label className={role === 'learner' ? 'selected' : ''}><input type="radio" name="portal-role" value="learner" checked={role === 'learner'} onChange={() => setRole('learner')} /><span><b>Colaborador</b></span></label>
        <label className={role === 'admin' ? 'selected' : ''}><input type="radio" name="portal-role" value="admin" checked={role === 'admin'} onChange={() => setRole('admin')} /><span><b>Administrador</b></span></label>
      </fieldset>
      <div className="form-field"><label htmlFor="login-email">E-mail corporativo</label><input id="login-email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} data-testid="input-login-email" /></div>
      <div className="form-field"><label htmlFor="login-pass">Senha</label><div className="password-input-wrap"><input id="login-pass" type={showPassword ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} data-testid="input-login-password" /><button type="button" className="password-visibility-toggle" onClick={() => setShowPassword((shown) => !shown)} aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'} aria-pressed={showPassword} data-testid="button-toggle-login-password">{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></div></div>
      {err && <p className="alert-message" role="alert" data-testid="status-login-error">{err}</p>}
      {notice && <p className="success-message" role="status" data-testid="status-login-notice">{notice}</p>}
      <button type="submit" className="button button-primary full-button" disabled={login.isPending} data-testid="button-login"><LockKeyhole size={15} />{login.isPending ? 'Entrando...' : 'Entrar'}</button>
      <button type="button" className="text-link button-text reset-link" onClick={startReset} data-testid="link-forgot-password">Esqueceu a senha?</button>
    </form>}
    {step === 'login-verify' && <form onSubmit={submitLoginCode} noValidate className="admin-form">
      {notice && <p className="success-message" role="status" data-testid="status-login-verification-notice">{notice}</p>}
      <div className="form-field"><label htmlFor="login-code">Código de verificação</label><input id="login-code" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{8}" minLength={8} maxLength={8} value={loginCode} onChange={(e) => setLoginCode(e.target.value.replace(/\D/g, '').slice(0, 8))} required data-testid="input-login-verification-code" /></div>
      {err && <p className="alert-message" role="alert" data-testid="status-login-error">{err}</p>}
      <button type="submit" className="button button-primary full-button" disabled={verifyLogin.isPending} data-testid="button-verify-login">{verifyLogin.isPending ? 'Validando...' : 'Validar e entrar'}</button>
      <button type="button" className="text-link button-text reset-link" onClick={resendLoginCode} disabled={login.isPending} data-testid="button-resend-login-code">{login.isPending ? 'Enviando...' : 'Reenviar código'}</button>
      <button type="button" className="text-link button-text reset-link" onClick={backToLogin}>Voltar ao login</button>
    </form>}
    {step === 'request' && <form onSubmit={submitResetRequest} noValidate className="admin-form">
      <div className="form-field"><label htmlFor="reset-email">E-mail corporativo</label><input id="reset-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required data-testid="input-reset-email" /></div>
      {err && <p className="alert-message" role="alert">{err}</p>}
      <button type="submit" className="button button-primary full-button" disabled={requestReset.isPending} data-testid="button-request-reset">{requestReset.isPending ? 'Enviando...' : 'Enviar código'}</button>
      <button type="button" className="text-link button-text reset-link" onClick={backToLogin}>Voltar ao login</button>
    </form>}
    {step === 'verify' && <form onSubmit={submitCode} noValidate className="admin-form">
      {notice && <p className="success-message" role="status" data-testid="status-reset-request">{notice}</p>}
      <div className="form-field"><label htmlFor="reset-verify-email">E-mail corporativo</label><input id="reset-verify-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required data-testid="input-reset-verify-email" /></div>
      <div className="form-field"><label htmlFor="reset-code">Código de recuperação</label><input id="reset-code" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{8}" minLength={8} maxLength={8} value={resetCode} onChange={(e) => setResetCode(e.target.value.replace(/\D/g, '').slice(0, 8))} required data-testid="input-reset-code" /></div>
      {err && <p className="alert-message" role="alert">{err}</p>}
      <button type="submit" className="button button-primary full-button" disabled={verifyReset.isPending} data-testid="button-verify-reset">{verifyReset.isPending ? 'Verificando...' : 'Validar código'}</button>
      <button type="button" className="text-link button-text reset-link" onClick={backToLogin}>Voltar ao login</button>
    </form>}
    {step === 'reset' && <form onSubmit={submitNewPassword} noValidate className="admin-form">
      <div className="form-field"><label htmlFor="reset-new-password">Nova senha</label><input id="reset-new-password" type="password" autoComplete="new-password" minLength={8} maxLength={128} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required data-testid="input-reset-new-password" /><small>Mínimo de 8 caracteres.</small></div>
      <div className="form-field"><label htmlFor="reset-confirm-password">Confirme a nova senha</label><input id="reset-confirm-password" type="password" autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required data-testid="input-reset-confirm-password" /></div>
      {err && <p className="alert-message" role="alert">{err}</p>}
      <button type="submit" className="button button-primary full-button" disabled={completeReset.isPending} data-testid="button-complete-reset">{completeReset.isPending ? 'Salvando...' : 'Redefinir senha'}</button>
      <button type="button" className="text-link button-text reset-link" onClick={backToLogin}>Voltar ao login</button>
    </form>}
  </main></div>;
}

function ForcePasswordPage({ user }: { user: Person }) {
  return <div className="login-page"><main className="login-card">
    <div className="brand with-logo"><PortalLogo className="portal-logo-image" /></div>
    <h1>Crie sua senha pessoal</h1><p className="login-sub">Por segurança, troque a senha temporária antes de continuar.</p>
    <PasswordChangeForm user={user} />
  </main></div>;
}

export default App;
