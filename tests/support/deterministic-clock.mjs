// Use in synchronous tactical-correctness tests only. Server, cancellation,
// and wall-clock tests continue to exercise real time and the legal fallback.
export function withDeterministicClock(operation, tickMs = 0.015) {
  const descriptor = Object.getOwnPropertyDescriptor(performance, 'now');
  let ticks = 0;
  Object.defineProperty(performance, 'now', { configurable: true, value: () => (++ticks) * tickMs });
  try {
    return operation();
  } finally {
    if (descriptor) Object.defineProperty(performance, 'now', descriptor);
    else delete performance.now;
  }
}
