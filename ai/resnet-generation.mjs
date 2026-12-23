export function arenaSummary(games) {
  const wins = games.filter(game => game.margin > 0).length;
  const draws = games.filter(game => game.margin === 0).length;
  const losses = games.length - wins - draws;
  return { games: games.length, wins, draws, losses,
    score: games.length ? (wins + draws / 2) / games.length : 0,
    margin: games.reduce((sum, game) => sum + game.margin, 0) };
}

export function shouldConfirm(games) {
  const result = arenaSummary(games);
  return result.games >= 6 && result.score >= 0.55 && result.wins > result.losses;
}

export function shouldPromote(games, sizes) {
  const result = arenaSummary(games);
  return result.games >= 12 && result.score >= 0.60 && result.wins > result.losses &&
    sizes.every(size => {
      const field = arenaSummary(games.filter(game => game.size === size));
      return field.games >= 4 && field.score >= 0.375;
    });
}

export function shouldAdvanceGuide(games, sizes) {
  const result = arenaSummary(games);
  return result.games >= 12 && result.score >= 2 / 3 && result.margin > 0 && sizes.every(size => {
    const field = arenaSummary(games.filter(game => game.size === size));
    return field.games >= 4 && field.score >= (size === 20 ? 0.5 : 0.375);
  });
}
