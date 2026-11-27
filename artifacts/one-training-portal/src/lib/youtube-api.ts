export type YoutubePlayer = {
  getDuration(): number;
  getCurrentTime(): number;
  getPlayerState(): number;
  getPlaybackRate(): number;
  getVideoData(): { isLive?: boolean };
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  pauseVideo(): void;
  destroy(): void;
};
type YoutubeOptions = {
  videoId: string;
  host: string;
  playerVars: Record<string, string | number>;
  events: {
    onReady(event: { target: YoutubePlayer }): void;
    onStateChange(event: { data: number; target: YoutubePlayer }): void;
    onError(event: { data: number }): void;
  };
};
type YoutubeApi = { Player: new (element: HTMLElement, options: YoutubeOptions) => YoutubePlayer };
declare global {
  interface Window { YT?: YoutubeApi; onYouTubeIframeAPIReady?: () => void }
}
let loading: Promise<YoutubeApi> | undefined;
export function loadYoutubeApi(): Promise<YoutubeApi> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (loading) return loading;
  loading = new Promise<YoutubeApi>((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    const script = document.createElement('script');
    const timeout = window.setTimeout(() => fail(), 15000);
    const fail = () => {
      window.clearTimeout(timeout);
      script.remove();
      window.onYouTubeIframeAPIReady = previous;
      loading = undefined;
      reject(new Error('Não foi possível carregar o player do YouTube. Confira a conexão e os bloqueadores de conteúdo.'));
    };
    window.onYouTubeIframeAPIReady = () => {
      window.clearTimeout(timeout);
      previous?.();
      if (window.YT?.Player) resolve(window.YT);
      else fail();
    };
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = fail;
    document.head.appendChild(script);
  });
  return loading;
}
