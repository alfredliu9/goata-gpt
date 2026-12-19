// Arena connection over the Supabase `api` function. Exposes the same small event interface the arena
// used with Socket.IO (on / emit / close), implemented by polling POST /sync and turning state changes into events.
import { API } from './config.js';

export async function call(path, token, body, method = body ? 'POST' : 'GET') {
  const r = await fetch(`${API}/${path}`, { method, headers: { 'content-type': 'application/json', ...(token && { 'x-goata-token': token }) }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Request failed (${r.status})`), { status: r.status });
  return j;
}

export function connect(token) {
  const handlers = new Map();
  const fire = (ev, d) => (handlers.get(ev) || []).forEach(fn => { try { fn(d); } catch (e) { console.error(ev, e); } });
  let closed = false, polling = false, timer = null, mode = 'idle'; // idle | queue | challenge | match
  let match = null;          // { id, state, opponentLeft }
  const seen = new Set();    // match ids already fully reported (result/cancel)
  let outbox = [], flushT = null;

  // Poll fast only while the WebRTC handshake needs it: every poll is a billed backend call.
  // Queue entries expire after 12s without a poll and challenges after 15s, so these stay well under that.
  const nextPollMs = () => {
    const st = match?.state;
    if (st === 'connecting' || st === 'new') return 800;
    if (st === 'judging') return 1200;
    if (st === 'live') return 2500;
    return mode === 'challenge' ? 3000 : 2500; // queue
  };
  const schedule = ms => { clearTimeout(timer); if (!closed && mode !== 'idle') timer = setTimeout(poll, ms); };
  async function poll() {
    if (closed || polling) return;
    polling = true;
    try { handle(await call('sync', token, {})); fire('connect:ok'); }
    catch (e) { if (e.status === 401) { fire('connect_error', new Error('unauthorized')); mode = 'idle'; } }
    finally { polling = false; schedule(nextPollMs()); }
  }

  function handle(s) {
    const live = s.match && !seen.has(s.match.id) && !['done', 'cancelled'].includes(s.match.state);
    if (mode === 'queue' && !s.queue && !live) { mode = 'idle'; return fire('queue:cancelled', { reason: 'Search stopped. Try again.' }); }
    if (mode === 'challenge' && !s.challenge && !live) { mode = 'idle'; return fire('challenge:invalid', { reason: 'Challenge expired. Make a new one.' }); }
    if (s.queue && mode === 'queue') fire('queue:waiting', { ghostInMs: s.queue.ghostInMs, ghosts: s.queue.ghosts });
    if (s.challenge && mode === 'challenge') return;
    const m = s.match;
    if (!m || seen.has(m.id)) { if (mode === 'match') { mode = 'idle'; match = null; } return; }
    if (mode !== 'match' && mode !== 'queue' && mode !== 'challenge') return; // idle: ignore an old match
    if (!match || match.id !== m.id) {
      if (['done', 'cancelled'].includes(m.state)) { seen.add(m.id); return; } // finished before we saw it
      match = { id: m.id, state: 'new', opponentLeft: false };
      mode = 'match';
      fire('match:found', { matchId: m.id, initiator: m.initiator, timing: m.timing, move: m.move || 'walk', ghost: m.kind === 'ghost', casual: m.kind === 'friend', opponent: m.opponent });
    }
    (s.signals || []).forEach(msg => fire('rtc', msg));
    if (m.opponentLeft && !match.opponentLeft) { match.opponentLeft = true; fire('opponent:left', { matchId: m.id }); }
    if (m.state !== match.state) {
      const prev = match.state; match.state = m.state;
      if (m.state === 'live' && prev !== 'live') fire('match:go', { matchId: m.id, countdownMs: Math.max(0, m.startsInMs), recordMs: m.timing.recordMs,
        oppStartsInMs: m.oppStartsInMs ?? m.startsInMs, order: m.order ?? 1, turnGapMs: m.timing.turnGapMs ?? 0, move: m.move || 'walk' });
      if (m.state === 'judging') fire('match:judging', { matchId: m.id });
      if (m.state === 'cancelled') { seen.add(m.id); mode = 'idle'; match = null; fire('match:cancelled', { matchId: m.id, reason: m.reason }); }
      if (m.state === 'done') { seen.add(m.id); mode = 'idle'; match = null; fire('match:result', { ...m.result, matchId: m.id }); }
    }
  }

  const start = newMode => { mode = newMode; schedule(0); };
  const post = (path, body) => call(path, token, body);
  const actions = {
    'queue:join': async () => { const r = await post('queue/join', {}); start('queue'); fire('queue:waiting', { ghostInMs: r.ghostInMs }); },
    'queue:leave': async () => { mode = 'idle'; await post('queue/leave', {}); },
    'challenge:create': async () => { const { code } = await post('challenge/create', {}); start('challenge'); fire('challenge:created', { code }); },
    'challenge:cancel': async () => { mode = 'idle'; await post('challenge/cancel', {}); },
    'challenge:join': async ({ code }) => {
      try { mode = 'challenge'; const { match: m } = await post('challenge/join', { code }); handle({ match: m }); schedule(0); }
      catch (e) { mode = 'idle'; fire('challenge:invalid', { reason: e.message }); }
    },
    'match:ready': () => match && post('match/ready', { matchId: match.id }).then(() => schedule(0)),
    'match:leave': () => { const id = match?.id; if (id) seen.add(id); mode = 'idle'; match = null; return id && post('match/leave', { matchId: id }); },
    // The clip is the whole match, so retry it if the connection drops or the server is busy.
    // A retry after a lost response is refused (the first copy already counted), so treat that as sent.
    'match:submit': async (data, ack) => {
      if (!match) return;
      const id = match.id;
      for (let i = 0, retried = false; i < 4; i++, retried = true) {
        try {
          const r = await post('match/submit', { matchId: id, frames: data.frames, cam: data.cam });
          ack?.(!r.ok && retried ? { ok: true, preview: { reason: 'walk sent · awaiting judge' } } : r);
          return schedule(0);
        } catch (e) {
          if (e.status && e.status < 500 && e.status !== 429) break;
          await new Promise(r => setTimeout(r, 1000 * 2 ** i));
        }
      }
      ack?.({ ok: false });
    },
    rtc: msg => { // batch ICE candidates into one request
      if (!match) return;
      outbox.push(JSON.parse(JSON.stringify(msg)));
      clearTimeout(flushT);
      flushT = setTimeout(() => { const msgs = outbox; outbox = []; if (match) post('match/signal', { matchId: match.id, msgs }).catch(() => {}); }, msg.sdp ? 0 : 200);
    },
  };

  const sock = {
    on(ev, fn) { if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(fn); return sock; },
    emit(ev, data, ack) { const a = actions[ev]; if (a) Promise.resolve(a(data, ack)).catch(e => { if (ev.startsWith('challenge')) fire('challenge:invalid', { reason: e.message }); else fire('queue:cancelled', { reason: e.message }); }); },
    close() { closed = true; clearTimeout(timer); if (match && match.state === 'connecting') actions['match:leave'](); else if (mode === 'queue') actions['queue:leave'](); else if (mode === 'challenge') actions['challenge:cancel'](); },
  };
  // "connect" once the token is confirmed
  call('me', token).then(() => fire('connect'), e => fire('connect_error', new Error(e.status === 401 ? 'unauthorized' : 'offline')));
  return sock;
}
