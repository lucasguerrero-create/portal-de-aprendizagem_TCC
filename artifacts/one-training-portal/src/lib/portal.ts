import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { checkYoutubeAvailability as checkYoutubeAvailabilityApi, getPortalInvitationConfig, getPortalSession, getPortalState, loginPortal, logoutPortal, mutatePortal, retryPortalInvitations, verifyPortalCertificate, verifyPortalLogin, type ActionInputAction } from '@workspace/api-client-react';
import type { YoutubeAvailabilityResult, YoutubeAvailabilityStatus } from '@workspace/portal-video';
import type { CertificateVerification, Content, Person, PortalState } from '../portalTypes';
export { enrollmentStatus, enrollmentProgress, type CourseStatus } from './enrollment-progress';

export const sessionKey = ['portal', 'session'] as const;
export const stateKey = ['portal', 'state'] as const;

export function useCertificateVerification(id: string) {
  return useQuery({
    queryKey: ['portal', 'certificate-verification', id],
    queryFn: async () => (await verifyPortalCertificate(id)).data as CertificateVerification,
    enabled: !!id,
    retry: false,
  });
}

export function errorMessage(error: unknown, fallback = 'Não foi possível concluir a ação. Tente novamente.'): string {
  if (!error) return fallback;
  const data = (error as { data?: unknown }).data;
  if (data && typeof data === 'object') {
    const value = (data as Record<string, unknown>).error ?? (data as Record<string, unknown>).message;
    if (typeof value === 'string' && value.trim()) return value;
  }
  const status = (error as { status?: number }).status;
  if (status === 401) return 'Sessão expirada ou credenciais inválidas.';
  if (status === 403) return 'Você não tem permissão para esta ação.';
  if (status && status >= 500) return 'O servidor não respondeu corretamente. Tente novamente em instantes.';
  if (error instanceof Error && error.message && !error.message.startsWith('HTTP')) return error.message.length < 160 ? error.message : fallback;
  return fallback;
}

export function useSession() {
  return useQuery({
    queryKey: sessionKey,
    queryFn: async () => (await getPortalSession()).data as Person | null,
    retry: false,
    staleTime: 60_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

export function usePortalState(userId: string) {
  return useQuery({
    queryKey: [...stateKey, userId],
    queryFn: async () => (await getPortalState()).data as PortalState | null,
    enabled: !!userId,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

export function useInvitationConfig() {
  return useQuery({
    queryKey: ['portal', 'invitation-config'],
    queryFn: async () => (await getPortalInvitationConfig()).data,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

export function useRetryInvitations() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (enrollmentIds: string[]) => {
      const results = [];
      for (let index = 0; index < enrollmentIds.length; index += 1000) {
        results.push(...(await retryPortalInvitations({ enrollmentIds: enrollmentIds.slice(index, index + 1000) })).data.results);
      }
      return results;
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: stateKey });
      await client.invalidateQueries({ queryKey: ['portal', 'invitation-config'] });
    },
  });
}

export function useLogin() {
  return useMutation({
    mutationFn: async (input: { email: string; password: string; role: 'admin' | 'learner' }) => (await loginPortal(input)).data,
  });
}

export function useVerifyLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: { email: string; code: string }) => (await verifyPortalLogin(input)).data as Person,
    onSuccess: (person) => {
      client.clear();
      client.setQueryData(sessionKey, person);
    },
  });
}

export function useLogout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => { await logoutPortal(); },
    onSuccess: () => {
      client.clear();
      client.setQueryData(sessionKey, null);
    },
  });
}

export function useAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: { action: ActionInputAction; data: Record<string, unknown> }) => (await mutatePortal(input)).data as Record<string, unknown> | null,
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: stateKey });
    },
  });
}

export async function checkYoutubeAvailability(videoIds: string[]): Promise<YoutubeAvailabilityResult[]> {
  const response = await checkYoutubeAvailabilityApi({ videoIds });
  const data = response.data;
  const rawResults = data && typeof data === 'object' ? (data as Record<string, unknown>).results : null;
  if (!Array.isArray(rawResults)) throw new Error('O servidor retornou um resultado de verificação inválido.');
  const statuses = new Set<YoutubeAvailabilityStatus>(['available', 'unavailable', 'provider_limited', 'temporary_error', 'unknown']);
  const results = rawResults.filter((item): item is YoutubeAvailabilityResult => {
    if (!item || typeof item !== 'object') return false;
    const result = item as Record<string, unknown>;
    return typeof result.videoId === 'string' && typeof result.checkedAt === 'string' &&
      typeof result.status === 'string' && statuses.has(result.status as YoutubeAvailabilityStatus);
  });
  if (results.length !== rawResults.length || results.length !== videoIds.length) {
    throw new Error('O servidor não retornou todos os resultados da verificação.');
  }
  return results;
}

/** Video watch checkpoints are frequent and must not refetch the entire portal state each time. */
export function useVideoProgress() {
  return useMutation({
    mutationFn: async (data: Record<string, unknown>) =>
      (await mutatePortal({ action: 'consumption', data })).data as Record<string, unknown> | null,
  });
}

export const fileUrl = (id: string) => `/api/portal/files/${encodeURIComponent(id)}`;
export const downloadFileUrl = (id: string) => `${fileUrl(id)}?download=1`;
export const lessonMaterialViewUrl = (enrollmentId: string, lessonId: string, materialIndex: number) =>
  `/api/portal/enrollments/${encodeURIComponent(enrollmentId)}/lessons/${encodeURIComponent(lessonId)}/materials/${materialIndex}/view`;
export const certificateUrl = (id: string) => `/api/portal/certificates/${encodeURIComponent(id)}/download`;

export const VIDEO_TYPES = ['video/mp4', 'video/webm'];
export const IMAGE_TYPES = ['image/png', 'image/jpeg'];
export const MATERIAL_TYPES = ['application/pdf'];
const MB = 1024 * 1024;

export async function uploadFile(file: File, kind: 'video' | 'material' | 'image', onProgress: (pct: number) => void): Promise<string> {
  const types = kind === 'video' ? VIDEO_TYPES : kind === 'image' ? IMAGE_TYPES : MATERIAL_TYPES;
  const limit = kind === 'video' ? 100 * MB : 20 * MB;
  if (!types.includes(file.type)) throw new Error(kind === 'video' ? 'Formato inválido. Envie um vídeo MP4 ou WebM.' : kind === 'image' ? 'Formato inválido. Use uma imagem PNG ou JPEG.' : 'Formato inválido. Envie um arquivo PDF.');
  if (file.size > limit) throw new Error(`Arquivo acima do limite de ${kind === 'video' ? '100' : '20'} MB.`);
  const start = (await mutatePortal({ action: 'upload', data: { name: file.name, size: file.size, contentType: file.type } })).data as { uploadId?: string; uploadURL?: string } | null;
  if (!start?.uploadId || !start.uploadURL) throw new Error('O servidor não forneceu um endereço de envio.');
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', start.uploadURL as string);
    xhr.setRequestHeader('Content-Type', file.type);
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(Math.round(event.loaded / event.total * 100)); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Falha no envio do arquivo (código ${xhr.status}).`)));
    xhr.onerror = () => reject(new Error('Falha de rede durante o envio do arquivo.'));
    xhr.send(file);
  });
  await mutatePortal({ action: 'uploadComplete', data: { uploadId: start.uploadId } });
  onProgress(100);
  return start.uploadId;
}

export function lessonsOf(content: Content) {
  return content.modules.flatMap((module) => module.lessons);
}
export function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toLocaleUpperCase('pt-BR')).join('') || '?';
}
export function formatDate(value: string | null | undefined) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}
export function pct(value: number | null | undefined) {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return `${Math.round(value * 10) / 10}%`.replace('.', ',');
}
