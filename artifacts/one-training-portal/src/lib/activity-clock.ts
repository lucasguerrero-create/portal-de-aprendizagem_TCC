// No event details are retained: only short, visible, active intervals.
export function isPortalActive(visible: boolean, now: number, lastInteraction: number, videoPlaying: boolean) {
  return visible && (videoPlaying || (now >= lastInteraction && now - lastInteraction <= 60_000));
}

export class ActivityClock {
  private previous: number;
  private wasActive = false;
  private milliseconds = 0;
  constructor(now: number) { this.previous = now; }
  sample(now: number, active: boolean) {
    const elapsed = now - this.previous;
    if (active && this.wasActive && elapsed > 0 && elapsed <= 1500) this.milliseconds += elapsed;
    this.previous = now;
    this.wasActive = active;
  }
  takeSeconds() {
    const seconds = Math.min(30, Math.floor(this.milliseconds / 1000));
    this.milliseconds = 0; // Never carry old fractions across route/visibility boundaries.
    return seconds;
  }
}
