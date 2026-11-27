import { useEffect, useRef } from 'react';
import { useLocation } from 'wouter';
import { mutatePortal } from '@workspace/api-client-react';
import type { PortalState } from '../portalTypes';
import { ActivityClock, isPortalActive } from '../lib/activity-clock';

export function PortalActivity({ state }: { state: PortalState }) {
  const [location] = useLocation();
  const lastInteraction = useRef(-Infinity);
  const enrollmentId = location.startsWith('/courses/')
    ? state.enrollments.find(e => `/courses/${e.id}` === location && e.personId === state.user.id)?.id
    : undefined;
  const learner = state.user.role === 'learner';
  useEffect(() => {
    if (!learner) return;
    let inFlight = false;
    let stopped = false;
    const clock = new ActivityClock(Date.now());
    // Initializes the server watermark without crediting an unobserved interval.
    const send = (seconds: number) => {
      if (inFlight || stopped) return;
      inFlight = true;
      void mutatePortal({ action: 'activity', data: { seconds, intervalEnd: new Date().toISOString(), ...(enrollmentId ? { enrollmentId } : {}) } })
        .catch(() => { /* Failed estimates are discarded, never replayed as later activity. */ })
        .finally(() => { inFlight = false; });
    };
    send(0);
    const mark = (event: Event) => {
      if (event.isTrusted && document.visibilityState === 'visible') lastInteraction.current = Date.now();
    };
    const flush = () => {
      const seconds = clock.takeSeconds();
      if (seconds) send(seconds);
    };
    const visibleChange = () => {
      flush();
      clock.sample(Date.now(), false);
      lastInteraction.current = -Infinity;
    };
    let ticks = 0;
    const interval = window.setInterval(() => {
      const visible = document.visibilityState === 'visible';
      const playing = !!enrollmentId && (Array.from(document.querySelectorAll('video')).some(v =>
        !v.paused && !v.ended && v.readyState >= 3 && v.getClientRects().length > 0) ||
        Array.from(document.querySelectorAll('[data-youtube-playing="true"]')).some(v => v.getClientRects().length > 0));
      const active = isPortalActive(visible, Date.now(), lastInteraction.current, playing);
      if (!active) flush();
      clock.sample(Date.now(), active);
      if (++ticks % 10 === 0) flush();
    }, 1000);
    const events = ['pointerdown', 'keydown', 'scroll', 'wheel', 'touchstart'] as const;
    events.forEach(event => window.addEventListener(event, mark, { passive: true, capture: true }));
    document.addEventListener('visibilitychange', visibleChange);
    window.addEventListener('pagehide', visibleChange);
    return () => {
      flush();
      stopped = true;
      window.clearInterval(interval);
      events.forEach(event => window.removeEventListener(event, mark, true));
      document.removeEventListener('visibilitychange', visibleChange);
      window.removeEventListener('pagehide', visibleChange);
    };
  }, [state.user.id, learner, enrollmentId, location]);
  return null;
}
