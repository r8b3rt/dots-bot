import { encodePosition } from './position.js';
import { planActiveWindows } from './active-windows.js';

function cropPlanes(planes, width, height, window) {
  const { left, top, right, bottom } = window;
  const cropWidth = right - left;
  const cropHeight = bottom - top;
  const count = planes.length / (width * height);
  if (cropWidth === width && cropHeight === height) return planes;
  const crop = new Float32Array(count * cropWidth * cropHeight);
  for (let plane = 0; plane < count; plane++) {
    for (let y = top; y < bottom; y++) {
      const start = (plane * height + y) * width + left;
      crop.set(planes.subarray(start, start + cropWidth), (plane * cropHeight + y - top) * cropWidth);
    }
  }
  return crop;
}

export async function loadOnnxAdvice(modelPath, threads = 1) {
  const { InferenceSession, Tensor } = await import('onnxruntime-node');
  const session = await InferenceSession.create(modelPath, {
    executionProviders: ['cpu'],
    intraOpNumThreads: threads,
    graphOptimizationLevel: 'all',
  });
  const usesColor = session.inputNames.includes('color');
  const usesSize = session.inputNames.includes('board_size');
  return {
    async evaluate(request, { activeWindows, onWindows, withValue = false } = {}) {
      const { width, height, planes, legalMask } = encodePosition(request);
      const color = usesColor ? new Tensor('int64', BigInt64Array.of(request.you === 'red' ? 0n : 1n), [1]) : null;
      const boardSize = usesSize ? new Tensor('float32', Float32Array.of(width, height), [1, 2]) : null;
      const full = { left: 0, top: 0, right: width, bottom: height };
      const useWindows = activeWindows ?? (width > 20 || height > 20);
      const windows = useWindows ? planActiveWindows(request) : [{ ...full, core: full }];
      const scores = new Float32Array(width * height);
      const logits = withValue ? new Float32Array(scores.length).fill(-Infinity) : null;
      const scored = new Uint8Array(scores.length);
      let totalValue = 0;
      let totalArea = 0;
      onWindows?.({ windows: windows.length, cells: windows.reduce((sum, window) =>
        sum + (window.right - window.left) * (window.bottom - window.top), 0) });
      for (const window of windows) {
        const cropWidth = window.right - window.left;
        const cropHeight = window.bottom - window.top;
        const input = new Tensor('float32', cropPlanes(planes, width, height, window),
          [1, planes.length / (width * height), cropHeight, cropWidth]);
        const feeds = { board: input };
        if (color) feeds.color = color;
        if (boardSize) feeds.board_size = boardSize;
        const { policy, value } = await session.run(feeds, withValue ? ['policy', 'value'] : ['policy']);
        if (value) {
          const area = (window.core.right - window.core.left) * (window.core.bottom - window.core.top);
          totalValue += area * value.data[0];
          totalArea += area;
        }
        if (policy.dims.join(',') !== `1,${cropHeight},${cropWidth}`) {
          throw new Error('Размер выхода ONNX не совпадает с окном');
        }
        let best = -Infinity;
        for (let y = window.core.top; y < window.core.bottom; y++) {
          for (let x = window.core.left; x < window.core.right; x++) {
            const score = policy.data[(y - window.top) * cropWidth + x - window.left];
            if (legalMask[y * width + x] && Number.isFinite(score)) best = Math.max(best, score);
          }
        }
        for (let y = window.core.top; y < window.core.bottom; y++) {
          for (let x = window.core.left; x < window.core.right; x++) {
            const index = y * width + x;
            if (scored[index] || !legalMask[index]) continue;
            const score = policy.data[(y - window.top) * cropWidth + x - window.left];
            if (!Number.isFinite(score)) continue;
            // Policy logits are relative. A common shift must not erase the move ranking.
            scores[index] = 1 + Math.tanh((score - best) / 4);
            if (logits) logits[index] = score - best;
            scored[index] = 1;
          }
        }
      }
      return withValue ? { scores, logits, value: totalValue / totalArea } : (_board, index) => scores[index];
    },
    close: () => session.release(),
  };
}
