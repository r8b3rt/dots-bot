function scoreForOwn(board) {
  let score = 0;
  for (const cell of board) {
    if (cell === 4) score++;
    if (cell === 3) score--;
  }
  return score;
}

/**
 * Проверяет две или более угрозы соперника против каждого легального ответа.
 * simulate(board, index, color) возвращает доску после пересчёта захватов.
 * null означает, что доказательство не завершено в пределах бюджета.
 * При заданном пороге проверяется достижимость порога. Результат равен
 * порогу или нулю, если найден ответ, который его опровергает.
 */
export function proveForkGain(board, attacker, closures, simulate, deadline, threshold = Infinity) {
  if (closures.length < 2) return 0;
  const direction = attacker === 1 ? 1 : -1;
  const before = scoreForOwn(board);
  let damage = Infinity;
  // Blocking the strongest closure often refutes a large material gain.
  // Keep the original reply order for callers asking for the exact gain.
  const first = Number.isFinite(threshold) ? closures[0] : -1;
  for (let offset = -1; offset < board.length; offset++) {
    const response = offset < 0 ? first : offset;
    if (response < 0 || (offset >= 0 && response === first)) continue;
    if (board[response] !== 0) continue;
    if (performance.now() >= deadline) return null;
    const defended = simulate(board, response, 3 - attacker);
    let worst = -Infinity;
    for (const closure of closures) {
      if (defended[closure] !== 0) continue;
      if (performance.now() >= deadline) return null;
      const after = simulate(defended, closure, attacker);
      worst = Math.max(worst, direction * (scoreForOwn(after) - before));
      if (worst >= threshold) {
        worst = threshold;
        break;
      }
    }
    if (worst <= 0 || (first >= 0 && worst < threshold)) return 0;
    damage = Math.min(damage, worst);
  }
  return Number.isFinite(damage) ? damage : 0;
}

export function unavoidableForkLoss(board, closures, simulate, deadline) {
  return proveForkGain(board, 2, closures, simulate, deadline);
}
