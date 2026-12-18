// Real-time GOATA-off arena: random matchmaking, WebRTC signalling relay, synced recording window,
// server-side rule-based judging (shared/analysis.js), and ELO settlement. No paid AI calls.
// Cold start: if nobody else is queued, a player is matched against the "ghost" of a real player's past walk.
// Friends: challenge links create a private, unrated match.
import { randomUUID, randomBytes } from 'node:crypto';
import { analyzeGait, coachNotes, finalScore } from '../shared/analysis.js';
import { eloUpdate, rankFor } from '../shared/ranks.js';
import { userById, saveMatch, saveGhostMatch, saveGhost, pickGhost, publicUser } from './db.js';

export const TIMING = {
  countdownMs: 4000,
  recordMs: Number(process.env.RECORD_MS || 16000),
  submitGraceMs: 20000,   // after the recording window closes
  readyTimeoutMs: 45000,  // to load camera + pose model after being matched
  ghostAfterMs: Number(process.env.GHOST_AFTER_MS ?? 15000), // wait this long for a human before offering a ghost
};
const GHOST_MIN_CONFIDENCE = 0.6; // only clearly-seen walks become ghosts

export function attachArena(io, log = console) {
  let waiting = null;                 // the single socket waiting for an opponent
  let ghostTimer = null;
  const bySocket = new Map();         // socket.id -> match
  const challenges = new Map();       // code -> host socket
  const lastGhost = new Map();        // user id -> ghost owner they last faced

  const other = (m, sid) => m.players.find(p => p.sid !== sid);
  const me = (m, sid) => m.players.find(p => p.sid === sid);
  const clearTimers = m => m.timers.forEach(clearTimeout);
  const end = m => { clearTimers(m); m.players.forEach(p => bySocket.get(p.sid) === m && bySocket.delete(p.sid)); };
  const emit = (m, p, ev, data = {}) => p && p.sock.connected && !p.left && p.sock.emit(ev, { ...data, matchId: m.id });
  const player = s => ({ sid: s.id, sock: s, id: s.data.user.id, handle: s.data.user.handle, ready: false, submitted: false });
  const dropChallenge = sock => { for (const [c, s] of challenges) if (s.id === sock.id) challenges.delete(c); };
  const unqueue = sock => { if (waiting?.id === sock.id) { waiting = null; clearTimeout(ghostTimer); } };

  function startMatch(s1, s2, { casual = false } = {}) {
    [s1, s2].forEach(s => { unqueue(s); dropChallenge(s); });
    const m = { id: randomUUID(), state: 'connecting', timers: [], casual, players: [s1, s2].map(player) };
    m.players.forEach(p => bySocket.set(p.sid, m));
    m.players.forEach((p, i) => {
      const o = m.players[1 - i], ou = userById(o.id);
      p.sock.emit('match:found', { matchId: m.id, initiator: i === 0, timing: TIMING, casual,
        opponent: { id: o.id, handle: o.handle, elo: ou.elo, rank: rankFor(ou.elo) } });
    });
    m.timers.push(setTimeout(() => m.state === 'connecting' && cancel(m, 'Opponent took too long to get ready.'), TIMING.readyTimeoutMs));
    log.info?.(`[arena] match ${m.id} ${m.players.map(p => p.handle).join(' vs ')}${casual ? ' (challenge)' : ''}`);
  }

  function startGhostMatch(sock, g) {
    unqueue(sock); dropChallenge(sock);
    const m = { id: randomUUID(), state: 'connecting', timers: [], ghost: g, players: [player(sock)] };
    bySocket.set(sock.id, m);
    lastGhost.set(sock.data.user.id, g.user);
    sock.emit('match:found', { matchId: m.id, initiator: false, timing: TIMING, ghost: true,
      opponent: { handle: g.handle, elo: g.owner_elo, rank: rankFor(g.owner_elo), ghost: true, scoreToBeat: g.final, tier: g.result.tier } });
    m.timers.push(setTimeout(() => m.state === 'connecting' && cancel(m, 'Took too long to get ready.'), TIMING.readyTimeoutMs));
    log.info?.(`[arena] ghost match ${m.id} ${sock.data.user.handle} vs ghost of ${g.handle}`);
  }

  function cancel(m, reason) {
    if (m.state === 'done') return;
    m.state = 'done';
    m.players.forEach(p => emit(m, p, 'match:cancelled', { reason }));
    end(m);
  }

  function goLive(m) {
    m.state = 'live';
    m.players.forEach(p => emit(m, p, 'match:go', { countdownMs: TIMING.countdownMs, recordMs: TIMING.recordMs }));
    m.timers.push(setTimeout(() => finish(m), TIMING.countdownMs + TIMING.recordMs + TIMING.submitGraceMs));
  }

  const scoreRow = p => {
    const a = p.analysis;
    const final = a?.ok ? finalScore(a.score, null, a.confidence) : 0;
    const notes = a?.ok ? coachNotes(a) : { verdict: p.left ? 'Forfeit — left the GOATA-off.' : (a?.reason || 'No walk submitted.'), strengths: [], fixes: [], cue: '' };
    return { p, final, a, notes };
  };
  const card = (r, before, after) => ({
    id: r.p.id, handle: r.p.handle, final: r.final, formScore: r.a?.ok ? r.a.score : null,
    confidence: r.a?.confidence ?? 0, tier: r.a?.tier ?? null, metrics: r.a?.metrics ?? [], ...r.notes,
    eloBefore: before, eloAfter: after, rank: rankFor(after),
  });
  function keepGhost(r, elo) {
    if (!r.a?.ok || r.a.confidence < GHOST_MIN_CONFIDENCE || r.p.left) return;
    try { saveGhost(r.p.id, elo, r.final, { final: r.final, formScore: r.a.score, confidence: r.a.confidence, tier: r.a.tier, metrics: r.a.metrics, ...coachNotes(r.a) }); }
    catch (e) { log.error?.(`[arena] saveGhost failed: ${e.message}`); }
  }

  async function finish(m) {
    if (m.state !== 'live') return;
    m.state = 'judging';
    clearTimers(m);
    m.players.forEach(p => emit(m, p, 'match:judging'));
    if (m.ghost) return finishGhost(m);

    const rows = m.players.map(scoreRow);
    const [A, B] = rows;
    const oneLeft = A.p.left !== B.p.left;
    const voidMatch = !A.a?.ok && !B.a?.ok && !oneLeft;
    const diff = A.final - B.final;
    const outA = oneLeft ? (A.p.left ? 0 : 1) : Math.abs(diff) < 1 ? 0.5 : diff > 0 ? 1 : 0;

    const ua = userById(A.p.id), ub = userById(B.p.id);
    const rated = !voidMatch && !m.casual;
    const [ea, eb] = rated ? eloUpdate(ua.elo, ub.elo, outA, ua.games, ub.games) : [ua.elo, ub.elo];
    const record = [
      { id: ua.id, final: A.final, eloBefore: ua.elo, eloAfter: ea, outcome: outA },
      { id: ub.id, final: B.final, eloBefore: ub.elo, eloAfter: eb, outcome: 1 - outA },
    ];
    if (rated) {
      try { saveMatch({ id: m.id, a: record[0], b: record[1], judge: 'metrics' }); }
      catch (e) { log.error?.(`[arena] saveMatch failed: ${e.message}`); }
    }
    keepGhost(A, ea); keepGhost(B, eb);

    const result = {
      matchId: m.id, judge: 'metrics', void: voidMatch, casual: !!m.casual,
      summary: voidMatch ? 'Neither walk could be read — no rating change.' : m.casual ? 'Friendly challenge — ratings unchanged.' : null,
      winnerId: voidMatch || outA === 0.5 ? null : outA === 1 ? A.p.id : B.p.id,
      players: rows.map((r, i) => card(r, record[i].eloBefore, record[i].eloAfter)),
    };
    m.state = 'done';
    m.players.forEach(p => emit(m, p, 'match:result', { ...result, you: p.id, me: publicUser(userById(p.id)) }));
    end(m);
  }

  function finishGhost(m) {
    const r = scoreRow(m.players[0]), g = m.ghost;
    const u = userById(r.p.id), owner = userById(g.user);
    const voidMatch = !r.a?.ok && !r.p.left;
    const diff = r.final - g.final;
    const out = r.p.left ? 0 : Math.abs(diff) < 1 ? 0.5 : diff > 0 ? 1 : 0;
    const [ea] = voidMatch ? [u.elo] : eloUpdate(u.elo, owner?.elo ?? g.owner_elo, out, u.games, 99);
    if (!voidMatch) {
      try { saveGhostMatch({ id: m.id, player: { id: u.id, final: r.final, eloBefore: u.elo, eloAfter: ea, outcome: out }, ghostUser: g.user, ghostFinal: g.final }); }
      catch (e) { log.error?.(`[arena] saveGhostMatch failed: ${e.message}`); }
    }
    keepGhost(r, ea);
    const ghostElo = owner?.elo ?? g.owner_elo;
    const result = {
      matchId: m.id, judge: 'metrics', void: voidMatch, ghost: true,
      summary: voidMatch ? 'Your walk could not be read — no rating change.' : `Ghost battle: ${g.handle}'s recorded walk. Only your rating changes.`,
      winnerId: voidMatch || out === 0.5 ? null : out === 1 ? u.id : g.user,
      players: [card(r, u.elo, ea),
        { id: g.user, handle: `${g.handle} (ghost)`, ghost: true, ...g.result, final: g.final, eloBefore: ghostElo, eloAfter: ghostElo, rank: rankFor(ghostElo) }],
    };
    m.state = 'done';
    emit(m, m.players[0], 'match:result', { ...result, you: u.id, me: publicUser(userById(u.id)) });
    end(m);
  }

  function leave(sock, reason) {
    unqueue(sock); dropChallenge(sock);
    const m = bySocket.get(sock.id);
    if (!m) return;
    if (m.state === 'connecting') return cancel(m, reason);
    const p = me(m, sock.id), o = other(m, sock.id);
    if (m.state === 'live' && !p.submitted) {
      p.left = true; p.submitted = true;
      bySocket.delete(sock.id);
      emit(m, o, 'opponent:left');
      if (m.ghost || o?.submitted) finish(m); // quitting a ghost battle counts as a loss
    }
  }

  function tryGhost(sock) {
    if (waiting?.id !== sock.id || !sock.connected) return;
    const u = userById(sock.data.user.id);
    const g = pickGhost(u.id, lastGhost.get(u.id), u.elo) || pickGhost(u.id, null, u.elo);
    if (g) startGhostMatch(sock, g);
    else sock.emit('queue:waiting', { online: io.engine.clientsCount, ghosts: false });
  }

  io.on('connection', sock => {
    const on = sock.on.bind(sock);
    sock.on = (ev, fn) => on(ev, (...a) => { try { const r = fn(...a); r?.catch?.(e => log.error?.(`[arena] ${ev}: ${e.message}`)); } catch (e) { log.error?.(`[arena] ${ev}: ${e.message}`); } });
    sock.on('queue:join', () => {
      if (bySocket.has(sock.id)) return;
      dropChallenge(sock);
      if (waiting && waiting.id !== sock.id && waiting.connected && waiting.data.user.id !== sock.data.user.id) {
        startMatch(waiting, sock);
      } else {
        if (waiting && waiting.id !== sock.id) waiting.emit('queue:cancelled', { reason: 'You queued from another tab.' });
        clearTimeout(ghostTimer);
        waiting = sock;
        sock.emit('queue:waiting', { online: io.engine.clientsCount, ghostInMs: TIMING.ghostAfterMs });
        ghostTimer = setTimeout(() => tryGhost(sock), TIMING.ghostAfterMs);
      }
    });
    sock.on('queue:leave', () => unqueue(sock));

    // Friend challenges: host gets a code to share; whoever opens the link joins an unrated match.
    sock.on('challenge:create', () => {
      if (bySocket.has(sock.id)) return;
      unqueue(sock); dropChallenge(sock);
      const code = randomBytes(5).toString('base64url').replace(/[-_]/g, 'x').slice(0, 6).toUpperCase();
      challenges.set(code, sock);
      sock.emit('challenge:created', { code });
    });
    sock.on('challenge:join', d => {
      const code = String(d?.code || '').toUpperCase(), host = challenges.get(code);
      if (!host || !host.connected || bySocket.has(host.id)) { challenges.delete(code); return sock.emit('challenge:invalid', { reason: 'That challenge link has expired.' }); }
      if (host.data.user.id === sock.data.user.id) return sock.emit('challenge:invalid', { reason: 'Send this link to a friend — you can’t challenge yourself.' });
      challenges.delete(code);
      startMatch(host, sock, { casual: true });
    });
    sock.on('challenge:cancel', () => dropChallenge(sock));

    sock.on('rtc', msg => { // relay SDP / ICE to the opponent only
      const m = bySocket.get(sock.id);
      const o = m && other(m, sock.id);
      if (o && !o.left && o.sock.connected && msg && typeof msg === 'object' && JSON.stringify(msg).length < 20000) o.sock.emit('rtc', msg);
    });

    sock.on('match:ready', () => {
      const m = bySocket.get(sock.id);
      if (!m || m.state !== 'connecting') return;
      me(m, sock.id).ready = true;
      if (m.players.every(p => p.ready)) { clearTimers(m); m.timers = []; goLive(m); }
    });

    sock.on('match:submit', (payload, rawAck) => {
      const ack = typeof rawAck === 'function' ? rawAck : () => {};
      const m = bySocket.get(sock.id), p = m && me(m, sock.id);
      if (!p || m.state !== 'live' || p.submitted) return ack({ ok: false });
      p.submitted = true;
      p.analysis = analyzeGait(payload?.frames);
      ack({ ok: true, preview: p.analysis.ok ? { score: p.analysis.score, tier: p.analysis.tier } : { reason: p.analysis.reason } });
      if (m.players.every(x => x.submitted)) finish(m);
    });

    sock.on('match:leave', () => leave(sock, 'Opponent skipped.'));
    sock.on('disconnect', () => leave(sock, 'Opponent disconnected.'));
  });
}
