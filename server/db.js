import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { START_ELO, rankFor } from '../shared/ranks.js';

export const db = new DatabaseSync(process.env.DB_PATH || 'goata.db');
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, handle TEXT UNIQUE NOT NULL COLLATE NOCASE,
  elo INTEGER NOT NULL DEFAULT ${START_ELO}, peak INTEGER NOT NULL DEFAULT ${START_ELO},
  games INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0,
  draws INTEGER NOT NULL DEFAULT 0, best_score REAL NOT NULL DEFAULT 0, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY, a TEXT NOT NULL, b TEXT NOT NULL, a_score REAL, b_score REAL, winner TEXT,
  a_delta INTEGER, b_delta INTEGER, judge TEXT, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS matches_a ON matches(a, created);
CREATE INDEX IF NOT EXISTS matches_b ON matches(b, created);
CREATE TABLE IF NOT EXISTS solo (id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, score REAL, created INTEGER NOT NULL);
-- Ghosts: a player's scored walk (numbers only, never video) that others can battle when nobody is online.
CREATE TABLE IF NOT EXISTS ghosts (id TEXT PRIMARY KEY, user TEXT NOT NULL, elo INTEGER NOT NULL, final REAL NOT NULL,
  result TEXT NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ghosts_user ON ghosts(user, created);
CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY AUTOINCREMENT, reporter TEXT NOT NULL, reported TEXT NOT NULL,
  match TEXT, reason TEXT, created INTEGER NOT NULL);
`);

const hash = t => createHash('sha256').update(t).digest('hex');
const q = {
  byToken: db.prepare('SELECT * FROM users WHERE token_hash = ?'),
  byId: db.prepare('SELECT * FROM users WHERE id = ?'),
  insert: db.prepare('INSERT INTO users (id, token_hash, handle, created) VALUES (?, ?, ?, ?)'),
  top: db.prepare('SELECT * FROM users WHERE games > 0 ORDER BY elo DESC, wins DESC LIMIT ?'),
  recent: db.prepare(`SELECT m.*, ua.handle AS a_handle, ub.handle AS b_handle FROM matches m
    JOIN users ua ON ua.id = m.a JOIN users ub ON ub.id = m.b WHERE m.a = ? OR m.b = ? ORDER BY m.created DESC LIMIT 15`),
  setStats: db.prepare(`UPDATE users SET elo = ?, peak = MAX(peak, ?), games = games + 1, wins = wins + ?, losses = losses + ?,
    draws = draws + ?, best_score = MAX(best_score, ?) WHERE id = ?`),
  insMatch: db.prepare('INSERT INTO matches VALUES (?,?,?,?,?,?,?,?,?,?)'),
  insSolo: db.prepare('INSERT INTO solo (user, score, created) VALUES (?, ?, ?)'),
  bestSolo: db.prepare('UPDATE users SET best_score = MAX(best_score, ?) WHERE id = ?'),
  insGhost: db.prepare('INSERT INTO ghosts VALUES (?,?,?,?,?,?)'),
  trimGhosts: db.prepare('DELETE FROM ghosts WHERE user = ? AND id NOT IN (SELECT id FROM ghosts WHERE user = ? ORDER BY created DESC LIMIT ?)'),
  // closest-rated other player who has a ghost; their newest walk. Skips the player themself and the last ghost they faced.
  pickGhost: db.prepare(`SELECT g.*, u.handle, u.elo AS owner_elo FROM ghosts g JOIN users u ON u.id = g.user
    WHERE g.user != ? AND g.user != ? AND g.created = (SELECT MAX(created) FROM ghosts WHERE user = g.user)
    ORDER BY ABS(u.elo - ?) ASC, RANDOM() LIMIT 1`),
  ghostCount: db.prepare('SELECT COUNT(DISTINCT user) AS n FROM ghosts'),
  insReport: db.prepare('INSERT INTO reports (reporter, reported, match, reason, created) VALUES (?,?,?,?,?)'),
  recentReport: db.prepare('SELECT COUNT(*) AS n FROM reports WHERE reporter = ? AND created > ?'),
};

export const publicUser = u => u && ({
  id: u.id, handle: u.handle, elo: u.elo, peak: u.peak, games: u.games, wins: u.wins, losses: u.losses,
  draws: u.draws, bestScore: u.best_score, rank: rankFor(u.elo),
});

export function createUser(handle) {
  const token = randomBytes(24).toString('base64url'), id = randomUUID();
  q.insert.run(id, hash(token), handle, Date.now());
  return { token, user: publicUser(q.byId.get(id)) };
}
export const userByToken = t => (typeof t === 'string' && t ? q.byToken.get(hash(t)) : undefined);
export const userById = id => q.byId.get(id);
export const leaderboard = (n = 100) => q.top.all(n).map(publicUser);
export const recentMatches = id => q.recent.all(id, id);
export function saveSolo(userId, score) { q.insSolo.run(userId, score, Date.now()); q.bestSolo.run(score, userId); }

/** Atomically persist a finished match and both players' new ratings. */
export function saveMatch({ id, a, b, judge }) {
  db.exec('BEGIN');
  try {
    for (const p of [a, b]) q.setStats.run(p.eloAfter, p.eloAfter, +(p.outcome === 1), +(p.outcome === 0), +(p.outcome === 0.5), p.final ?? 0, p.id);
    q.insMatch.run(id, a.id, b.id, a.final, b.final, a.outcome === 1 ? a.id : b.outcome === 1 ? b.id : null,
      a.eloAfter - a.eloBefore, b.eloAfter - b.eloBefore, judge, Date.now());
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/** Keep a player's newest few scored walks as ghost opponents. */
export function saveGhost(userId, elo, final, result, keep = 3) {
  q.insGhost.run(randomUUID(), userId, elo, final, JSON.stringify(result), Date.now());
  q.trimGhosts.run(userId, userId, keep);
}
export function pickGhost(userId, avoidUserId, elo) {
  const g = q.pickGhost.get(userId, avoidUserId || '', elo);
  return g && { ...g, result: JSON.parse(g.result) };
}
export const ghostPlayers = () => q.ghostCount.get().n;

/** A battle against a ghost: only the live player's rating moves; the ghost's owner is untouched. */
export function saveGhostMatch({ id, player, ghostUser, ghostFinal }) {
  db.exec('BEGIN');
  try {
    const p = player;
    q.setStats.run(p.eloAfter, p.eloAfter, +(p.outcome === 1), +(p.outcome === 0), +(p.outcome === 0.5), p.final ?? 0, p.id);
    q.insMatch.run(id, p.id, ghostUser, p.final, ghostFinal, p.outcome === 1 ? p.id : p.outcome === 0 ? ghostUser : null,
      p.eloAfter - p.eloBefore, 0, 'ghost', Date.now());
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export function saveReport(reporter, reported, match, reason) {
  if (q.recentReport.get(reporter, Date.now() - 3600_000).n >= 10) return false; // max 10 reports an hour
  q.insReport.run(reporter, reported, match || null, String(reason || '').slice(0, 300), Date.now());
  return true;
}
