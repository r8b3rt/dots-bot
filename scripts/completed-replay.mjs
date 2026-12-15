import { existsSync } from 'node:fs';

// The generator publishes this marker only after closing the complete replay.
export function watchCompletedReplay(child, replay) {
  let reaped = false;
  let completedAt;
  if (!replay) return () => false;
  const timer = setInterval(() => {
    if (!existsSync(`${replay}.done`)) return;
    completedAt ??= Date.now();
    if (Date.now() - completedAt >= 5000 && child.kill()) reaped = true;
  }, 1000);
  return () => {
    clearInterval(timer);
    return reaped;
  };
}
