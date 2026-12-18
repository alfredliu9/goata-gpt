// Rank ladder + ELO. Shared so the client can render ranks without an extra request.
export const START_ELO = 1000;
export const RANKS = [
  { min: -Infinity, name: 'Couch Shuffler', color: '#3A4670' },
  { min: 850, name: 'Heel Slammer', color: '#4A5C94' },
  { min: 1000, name: 'Walker', color: '#6C7CA6' },
  { min: 1150, name: 'Strider', color: '#2B4BB0' },
  { min: 1300, name: 'Tripod Adept', color: '#4E7AFC' },
  { min: 1450, name: 'Primal Mover', color: '#8FB0FF' },
  { min: 1600, name: 'Durable', color: '#E9EEFF' },
  { min: 1800, name: 'GOATA GOAT', color: '#FFB21E' },
];
export function rankFor(elo) {
  let r = RANKS[0];
  for (const x of RANKS) if (elo >= x.min) r = x;
  const next = RANKS[RANKS.indexOf(r) + 1];
  return { name: r.name, color: r.color, min: Number.isFinite(r.min) ? r.min : 0, next: next ? { name: next.name, at: next.min } : null };
}
/** sa: 1 win, 0.5 draw, 0 loss for player A. Provisional players (<10 games) move faster. */
export function eloUpdate(ra, rb, sa, gamesA = 99, gamesB = 99) {
  const ea = 1 / (1 + 10 ** ((rb - ra) / 400));
  const k = g => (g < 10 ? 40 : 24);
  return [Math.round(ra + k(gamesA) * (sa - ea)), Math.round(rb + k(gamesB) * ((1 - sa) - (1 - ea)))];
}
