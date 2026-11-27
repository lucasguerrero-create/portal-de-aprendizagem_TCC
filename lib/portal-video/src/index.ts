export const YOUTUBE_URL_HELP = 'Use um link HTTPS de vídeo: youtube.com/watch?v=…, youtu.be/…, youtube.com/shorts/… ou youtube.com/embed/…. Playlists, canais e links /live/ não são aceitos.';
const videoIdPattern = /^[A-Za-z0-9_-]{11}$/;

export type YoutubeAvailabilityStatus =
  | 'available'
  | 'unavailable'
  | 'provider_limited'
  | 'temporary_error'
  | 'unknown';

export type YoutubeAvailabilityResult = {
  videoId: string;
  status: YoutubeAvailabilityStatus;
  checkedAt: string;
};

/** oEmbed only reports metadata access; it cannot guarantee that embedding will work. */
export function classifyYoutubeOembedStatus(status: number): YoutubeAvailabilityStatus {
  if (status === 200) return 'available';
  if (status === 404) return 'unavailable';
  if (status === 401 || status === 403) return 'provider_limited';
  if (status === 429 || status >= 500) return 'temporary_error';
  return 'unknown';
}

/** Only extract an ID from explicitly supported hosts and paths; never embed input URLs. */
export function youtubeVideoId(input: string): string | null {
  try {
    const raw = input.trim();
    if (raw.length > 2048 || /[\\\u0000-\u0020]/.test(raw)) return null;
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    const host = url.hostname;
    let id: string | null = null;
    if (host === 'youtu.be') {
      id = /^\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname)?.[1] ?? null;
    } else if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host)) {
      if (url.pathname === '/watch' && url.searchParams.getAll('v').length === 1) id = url.searchParams.get('v');
      else id = /^\/(?:embed|shorts)\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname)?.[1] ?? null;
    } else if (host === 'www.youtube-nocookie.com' || host === 'youtube-nocookie.com') {
      id = /^\/embed\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname)?.[1] ?? null;
    }
    return id && videoIdPattern.test(id) ? id : null;
  } catch { return null; }
}

export function normalizeYoutubeUrl(input: string): string | null {
  const id = youtubeVideoId(input);
  return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
}

export function lessonHasVideo(lesson: { videoId?: string; youtubeUrl?: string }): boolean {
  return !!(lesson.videoId || lesson.youtubeUrl);
}

/** A stable per-source identity prevents a replacement video inheriting prior watch credit. */
export function lessonVideoSourceKey(lesson: { videoId?: string; youtubeUrl?: string }): string | null {
  if (lesson.videoId) return `file:${lesson.videoId}`;
  const id = lesson.youtubeUrl ? youtubeVideoId(lesson.youtubeUrl) : null;
  return id ? `youtube:${id}` : null;
}

/** Track the contiguous watched range, not the largest timestamp after a seek. */
export class VideoWatchRange {
  watchedThrough: number;
  private lastSample: number;
  constructor(now: number, initialWatchedThrough = 0) {
    this.lastSample = now;
    this.watchedThrough = Number.isFinite(initialWatchedThrough) ? Math.max(0, initialWatchedThrough) : 0;
  }
  sample(position: number, now: number, playing: boolean): boolean {
    const elapsed = Math.max(0, (now - this.lastSample) / 1000);
    this.lastSample = now;
    if (!Number.isFinite(position) || position < 0) return false;
    // Existing video rules allow up to 4x, with a small sampling tolerance.
    if (position > this.watchedThrough + Math.min(elapsed * 4, 2) + 0.75) return false;
    if (playing) this.watchedThrough = Math.max(this.watchedThrough, position);
    return true;
  }
  ended(duration: number): boolean {
    return Number.isFinite(duration) && duration > 0 && this.watchedThrough >= duration - Math.min(1.5, duration * 0.1);
  }
}
