import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadCheckpoint } from '../ai/neural.js';
import { createBotServer } from '../server/index.js';

const port = Number(process.env.DOTS_LOCAL_PORT ?? 4004);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('Неверный DOTS_LOCAL_PORT');

const checkpoint = fileURLToPath(new URL('../ai/checkpoints/game-20.json', import.meta.url));
const model = loadCheckpoint(checkpoint);
if (model.size !== 20) throw new Error('Для этой игры нужны веса 20×20');

const host = '127.0.0.1';
const address = `http://${host}:${port}`;
Object.assign(process.env, { DOTS_AI_MODE: 'neural', DOTS_NEURAL_MODEL: checkpoint, MAX_RESPONSE_TIME_MS: '800' });
const html = (await readFile(new URL('../web/index.html', import.meta.url), 'utf8'))
  .replaceAll('http://localhost:4003', address);

const server = createBotServer({ botToken: '', serveDashboard: false, gameLogs: { record() {} } });
const [handleApi] = server.listeners('request');
server.off('request', handleApi);
server.on('request', (request, response) => {
  if (request.method === 'GET' && request.url === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(html);
    return;
  }
  handleApi(request, response);
});

server.listen(port, host, () => console.log(`Модель №${model.cycle} · ${address}`));
