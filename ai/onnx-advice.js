import { encodePosition } from './position.js';

export async function loadOnnxAdvice(modelPath, threads = 1) {
  const { InferenceSession, Tensor } = await import('onnxruntime-node');
  const session = await InferenceSession.create(modelPath, {
    executionProviders: ['cpu'],
    intraOpNumThreads: threads,
    graphOptimizationLevel: 'all',
  });
  return {
    async evaluate(request) {
      const { width, height, planes } = encodePosition(request);
      const input = new Tensor('float32', planes, [1, 5, height, width]);
      const { policy } = await session.run({ board: input }, ['policy']);
      if (policy.dims.join(',') !== `1,${height},${width}`) {
        throw new Error('Размер выхода ONNX не совпадает с полем');
      }
      return (_board, index) => {
        const score = policy.data[index];
        return Number.isFinite(score) ? Math.tanh(score) : 0;
      };
    },
    close: () => session.release(),
  };
}
