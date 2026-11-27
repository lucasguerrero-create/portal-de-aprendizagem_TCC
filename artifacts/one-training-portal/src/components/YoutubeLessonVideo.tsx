import { useEffect, useRef, useState } from 'react';
import { VideoWatchRange, youtubeVideoId } from '@workspace/portal-video';
import { loadYoutubeApi, type YoutubePlayer } from '../lib/youtube-api';

type Props = {
  url: string;
  title: string;
  resumeAt: number;
  onStarted(duration: number): Promise<unknown>;
  onProgress(position: number, duration: number): Promise<unknown>;
  onEnded(duration: number): Promise<unknown>;
};
export function YoutubeLessonVideo(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const callbacks = useRef(props);
  callbacks.current = props;
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const id = youtubeVideoId(props.url);
    if (!id) { setError('O link desta aula é inválido. Solicite a correção à administração.'); return; }
    let disposed = false;
    let failed = false;
    let playerReady = false;
    let player: YoutubePlayer | undefined;
    let started: Promise<unknown> | undefined;
    let completing = false;
    let wasPlaying = false;
    let restored = props.resumeAt <= 0;
    let lastPersistedThrough = props.resumeAt;
    let progressChain: Promise<unknown> = Promise.resolve();
    const range = new VideoWatchRange(performance.now(), props.resumeAt);
    setError(''); setReady(false); setPlaying(false);
    const fail = (message: string) => {
      if (disposed) return;
      failed = true;
      setError(message); setPlaying(false);
      if (playerReady) player?.pauseVideo();
    };
    const supportedDuration = (target: YoutubePlayer) => {
      const duration = target.getDuration();
      if (target.getVideoData().isLive || !Number.isFinite(duration) || duration <= 0 || duration > 14400) {
        fail('Esta aula precisa de um vídeo gravado de até 4 horas. Transmissões ao vivo não são suportadas. Solicite a correção à administração.');
        return 0;
      }
      return duration;
    };
    const sample = () => {
      if (!player || !playerReady || failed || disposed) return;
      const active = player.getPlayerState() === 1;
      if (active && !restored) {
        player.seekTo(props.resumeAt, true);
        restored = true;
      }
      if (!range.sample(player.getCurrentTime(), performance.now(), wasPlaying && active)) {
        player.seekTo(range.watchedThrough, true);
      }
      wasPlaying = active;
      const duration = player.getDuration();
      if (active && started && duration > 0 && range.watchedThrough - lastPersistedThrough >= 2) {
        lastPersistedThrough = range.watchedThrough;
        const position = range.watchedThrough;
        progressChain = progressChain.catch(() => undefined).then(() => callbacks.current.onProgress(position, duration));
        void progressChain.catch(() => fail('Não foi possível salvar o ponto assistido. Confira a conexão e tente novamente.'));
      }
    };
    const persistFinalRange = (position: number, duration: number) => {
      lastPersistedThrough = Math.max(lastPersistedThrough, position);
      progressChain = progressChain.catch(() => undefined)
        .then(() => started)
        .then(() => callbacks.current.onProgress(position, duration));
      return progressChain;
    };
    const timeout = window.setTimeout(() => fail('O YouTube não respondeu. Confira sua conexão ou solicite à administração um vídeo disponível para incorporação.'), 25000);
    void loadYoutubeApi().then(api => {
      if (disposed || failed || !container.current) return;
      const mount = document.createElement('div');
      container.current.replaceChildren(mount);
      player = new api.Player(mount, {
        host: 'https://www.youtube-nocookie.com',
        videoId: id,
        playerVars: { origin: window.location.origin, playsinline: 1, rel: 0 },
        events: {
          onReady: () => {
            if (disposed || failed) return;
            playerReady = true;
            window.clearTimeout(timeout); setReady(true);
            if (props.resumeAt > 0) {
              player?.seekTo(props.resumeAt, true);
              restored = true;
            }
            const iframe = container.current?.querySelector('iframe');
            if (iframe) { iframe.title = `Vídeo da aula ${callbacks.current.title}`; iframe.referrerPolicy = 'strict-origin-when-cross-origin'; }
          },
          onStateChange: event => {
            if (disposed || failed) return;
            const target = event.target;
            sample();
            setPlaying(event.data === 1);
            if (event.data === 1) {
              setError('');
              const duration = supportedDuration(target);
              if (!duration) return;
              if (!started) {
                started = callbacks.current.onStarted(duration).catch(err => {
                  started = undefined;
                  throw err;
                });
                // Preserve rejection for the ended handler, but avoid an unhandled promise.
                void started.catch(() => fail('Não foi possível registrar a reprodução. Confira a conexão e tente novamente.'));
              }
            }
            if (event.data === 0 && started && !completing) {
              const duration = supportedDuration(target);
              if (!duration || !range.ended(duration)) {
                target.seekTo(range.watchedThrough, true);
                setError('Assista ao vídeo inteiro, sem avançar partes, para concluir a aula.');
                return;
              }
              completing = true;
              void persistFinalRange(duration, duration).then(() => {
                if (!disposed && !failed) return callbacks.current.onEnded(duration);
                return undefined;
              }).catch(() => fail('Não foi possível registrar a conclusão. Confira a conexão e tente novamente.'))
                .finally(() => { completing = false; });
            }
          },
          onError: event => {
            const message = [101, 150].includes(event.data)
              ? 'O proprietário não permite incorporar este vídeo.'
              : event.data === 100 ? 'Este vídeo foi removido, é privado ou está indisponível.'
                : 'Não foi possível reproduzir este vídeo do YouTube.';
            fail(`${message} Avise a administração para substituir o vídeo. A aula não será concluída sem a reprodução.`);
          },
        },
      });
    }).catch(err => fail(err instanceof Error ? err.message : 'Não foi possível carregar o YouTube.'));
    const interval = window.setInterval(sample, 250);
    return () => {
      disposed = true;
      window.clearInterval(interval); window.clearTimeout(timeout);
      player?.destroy();
    };
  }, [props.url, attempt]);
  return <div data-testid="youtube-lesson" data-youtube-playing={playing && !error ? 'true' : 'false'}>
    <div className="youtube-video-frame" ref={container} />
    {!ready && !error && <p role="status">Carregando vídeo do YouTube…</p>}
    {error && <div className="alert-message" role="alert"><p>{error}</p><button type="button" className="button button-outline button-sm" onClick={() => setAttempt(a => a + 1)}>Tentar novamente</button></div>}
  </div>;
}
