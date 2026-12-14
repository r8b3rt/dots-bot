import { chooseMove } from '../bot/index.js';

const sameMove = (a, b) => a.x === b.x && a.y === b.y;

export function reviewMoves(position, id, learnerColor, colorName, played, teacher, budget, captureReply, replyPlies = 4) {
  const request = (game, moveTimeoutMs) => ({
    ...game.snapshot(), gameId: id, moveNo: game.order.length + 1, you: colorName[game.turn], moveTimeoutMs,
  });
  const deep = chooseMove(request(position, budget));
  const probes = [];
  for (const move of [played, teacher, deep, captureReply]) {
    if (!move || probes.some(probe => sameMove(probe.move, move))) continue;
    const game = position.clone();
    const candidate = game.play(move.x, move.y);
    if (!candidate.ok) throw new Error('Недопустимый ход при разборе позиции');
    const line = [];
    for (let ply = 0; ply < replyPlies && !game.full; ply++) {
      let { x, y } = chooseMove(request(game, Math.max(10, Math.floor(budget / 8))));
      if (ply === 0 && captureReply && game.isFree(captureReply.x, captureReply.y)) {
        const scoreAfter = move => {
          const branch = game.clone();
          branch.play(move.x, move.y);
          return branch.scoreOf(3 - learnerColor) - branch.scoreOf(learnerColor);
        };
        if (scoreAfter(captureReply) >= scoreAfter({ x, y })) ({ x, y } = captureReply);
      }
      const result = game.play(x, y);
      if (!result.ok) throw new Error('Недопустимый ответ при разборе позиции');
      line.push({ x, y, lost: result.killed.filter(point => point.color === learnerColor).map(({ x, y }) => [x, y]) });
    }
    probes.push({ move, line, margin: game.scoreOf(learnerColor) - game.scoreOf(3 - learnerColor) });
  }
  return { played, teacher, deep, probes };
}
