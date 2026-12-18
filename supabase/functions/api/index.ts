// GOATA GPT backend: one Supabase Edge Function. Accounts, ladder, matchmaking, friend challenges,
// ghost battles (pre-recorded walks), WebRTC signalling relay, rule-based judging and ELO. No paid AI.
// Stateless: clients poll POST /sync; every timeout is applied lazily when someone looks at the match.
// analysis.js / ranks.js are copies of /shared (scripts/sync-shared.mjs keeps them identical).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { analyzeGait, coachNotes, finalScore } from './analysis.js';
import { eloUpdate, rankFor } from './ranks.js';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const BUCKET = 'ghosts';
export const TIMING = { countdownMs: 4000, recordMs: 16000, submitGraceMs: 20000, readyTimeoutMs: 45000, ghostAfterMs: 15000 };
const GHOST_MIN_CONFIDENCE = 0.5;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, x-goata-token, apikey, authorization, x-client-info',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });
class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }
const fail = (status: number, msg: string): never => { throw new HttpError(status, msg); };
const must = <T>(r: { data: T; error: unknown }) => { if (r.error) throw r.error; return r.data; };

const enc = new TextEncoder();
async function sha256(s: string) {
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
  return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}
const randToken = (n = 24) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n)))).replace(/[+/=]/g, c => ({ '+': '-', '/': '_', '=': '' }[c]!));
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();
const t = (iso?: string | null) => (iso ? Date.parse(iso) : 0);

type Player = { id: string; handle: string; elo: number; peak: number; games: number; wins: number; losses: number; draws: number; best_score: number; is_admin: boolean; last_ghost: string | null };
const publicUser = (u: Player) => ({ id: u.id, handle: u.handle, elo: u.elo, peak: u.peak, games: u.games, wins: u.wins, losses: u.losses, draws: u.draws,
  bestScore: u.best_score, rank: rankFor(u.elo), ...(u.is_admin && { isAdmin: true }) });
const playerById = async (id: string) => must(await db.from('players').select('*').eq('id', id).maybeSingle()) as Player | null;

async function me(req: Request, required = true): Promise<Player | null> {
  const tok = req.headers.get('x-goata-token') || '';
  const u = tok ? (must(await db.from('players').select('*').eq('token_hash', await sha256(tok)).maybeSingle()) as Player | null) : null;
  if (!u && required) fail(401, 'Sign in first.');
  return u;
}
const ghostUrl = (path: string) => db.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;

// ---------- ICE (TURN optional: set CF_TURN_KEY_ID + CF_TURN_API_TOKEN, or TURN_URLS/TURN_USERNAME/TURN_CREDENTIAL as function secrets) ----------
const STUN = [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }];
async function iceServers() {
  const id = Deno.env.get('CF_TURN_KEY_ID'), token = Deno.env.get('CF_TURN_API_TOKEN'), urls = Deno.env.get('TURN_URLS');
  if (id && token) {
    try {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials/generate-ice-servers`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ ttl: 3600 }), signal: AbortSignal.timeout(5000) });
      const j = await r.json();
      const list = Array.isArray(j.iceServers) ? j.iceServers : j.iceServers ? [j.iceServers] : [];
      if (r.ok && list.length) return list;
    } catch { /* fall through */ }
  }
  if (urls) return [...STUN, { urls: urls.split(',').map(u => u.trim()), username: Deno.env.get('TURN_USERNAME'), credential: Deno.env.get('TURN_CREDENTIAL') }];
  return STUN;
}

// ---------- matches ----------
type Match = Record<string, any>;
const side = (m: Match, pid: string) => (m.a === pid ? 'a' : 'b');
const other = (s: string) => (s === 'a' ? 'b' : 'a');

async function cancel(m: Match, reason: string) {
  must(await db.from('matches').update({ state: 'cancelled', cancel_reason: reason, finished: new Date().toISOString() }).eq('id', m.id).in('state', ['connecting']));
  return { ...m, state: 'cancelled', cancel_reason: reason };
}

/** Lazily advance a match: ready timeout, recording deadline. Returns the fresh row. */
async function tick(m: Match): Promise<Match> {
  if (m.state === 'connecting' && Date.now() > t(m.ready_by)) return cancel(m, 'Opponent took too long to get ready.');
  if (m.state === 'live' && (Date.now() > t(m.deadline) || (m.a_sub && (m.b_sub || m.kind === 'ghost')))) return (await finish(m.id)) || m;
  return m;
}

const scoreRow = (sub: any, left: boolean) => {
  const ok = sub?.ok;
  const final = ok ? finalScore(sub.score, null, sub.confidence) : 0;
  const notes = ok ? coachNotes(sub) : { verdict: left ? 'Forfeit — left the GOATA-off.' : (sub?.reason || 'No walk submitted.'), strengths: [], fixes: [], cue: '' };
  return { sub, final, notes, ok: !!ok, left };
};
const card = (u: Player, r: ReturnType<typeof scoreRow>, before: number, after: number) => ({
  id: u.id, handle: u.handle, final: r.final, formScore: r.ok ? r.sub.score : null, confidence: r.sub?.confidence ?? 0, tier: r.sub?.tier ?? null,
  metrics: r.sub?.metrics ?? [], ...r.notes, eloBefore: before, eloAfter: after, rank: rankFor(after),
});
async function applyStats(u: Player, eloAfter: number, outcome: number, final: number) {
  must(await db.from('players').update({ elo: eloAfter, peak: Math.max(u.peak, eloAfter), games: u.games + 1, wins: u.wins + +(outcome === 1),
    losses: u.losses + +(outcome === 0), draws: u.draws + +(outcome === 0.5), best_score: Math.max(u.best_score, final) }).eq('id', u.id));
}

/** Judge + settle. The conditional update makes exactly one caller the finisher. */
async function finish(id: string): Promise<Match | null> {
  const won = must(await db.from('matches').update({ state: 'judging' }).eq('id', id).eq('state', 'live').select('*')) as Match[];
  if (!won.length) return null;
  const m = won[0];
  const A = scoreRow(m.a_sub, m.a_left), ua = (await playerById(m.a))!;
  let result: any, patch: any;

  if (m.kind === 'ghost') {
    const g = must(await db.from('ghosts').select('*').eq('id', m.ghost).single()) as any;
    const voidMatch = !A.ok && !A.left;
    const out = A.left ? 0 : Math.abs(A.final - g.final) < 1 ? 0.5 : A.final > g.final ? 1 : 0;
    const ea = voidMatch ? ua.elo : eloUpdate(ua.elo, g.elo, out, ua.games, 99)[0];
    if (!voidMatch) await applyStats(ua, ea, out, A.final);
    result = { judge: 'metrics', void: voidMatch, ghost: true,
      summary: voidMatch ? 'Your walk could not be read — no rating change.' : `Ghost battle against a recorded walk. Only your rating changes.`,
      winnerId: voidMatch || out === 0.5 ? null : out === 1 ? ua.id : g.id,
      players: [card(ua, A, ua.elo, ea), { id: g.id, handle: `${g.label} (ghost)`, ghost: true, ...g.result, final: g.final, eloBefore: g.elo, eloAfter: g.elo, rank: rankFor(g.elo) }] };
    patch = { a_score: A.final, b_score: g.final, winner: result.winnerId, a_delta: ea - ua.elo, b_delta: 0 };
  } else {
    const B = scoreRow(m.b_sub, m.b_left), ub = (await playerById(m.b))!;
    const oneLeft = A.left !== B.left;
    const voidMatch = !A.ok && !B.ok && !oneLeft;
    const diff = A.final - B.final;
    const outA = oneLeft ? (A.left ? 0 : 1) : Math.abs(diff) < 1 ? 0.5 : diff > 0 ? 1 : 0;
    const rated = !voidMatch && m.kind === 'ranked';
    const [ea, eb] = rated ? eloUpdate(ua.elo, ub.elo, outA, ua.games, ub.games) : [ua.elo, ub.elo];
    if (rated) { await applyStats(ua, ea, outA, A.final); await applyStats(ub, eb, 1 - outA, B.final); }
    result = { judge: 'metrics', void: voidMatch, casual: m.kind === 'friend',
      summary: voidMatch ? 'Neither walk could be read — no rating change.' : m.kind === 'friend' ? 'Friend 1v1 — ratings unchanged.' : null,
      winnerId: voidMatch || outA === 0.5 ? null : outA === 1 ? ua.id : ub.id,
      players: [card(ua, A, ua.elo, ea), card(ub, B, ub.elo, eb)] };
    patch = { a_score: A.final, b_score: B.final, winner: result.winnerId, a_delta: ea - ua.elo, b_delta: eb - ub.elo };
  }
  const done = must(await db.from('matches').update({ ...patch, result, state: 'done', finished: new Date().toISOString() }).eq('id', id).select('*').single());
  return done as Match;
}

async function currentMatch(pid: string): Promise<Match | null> {
  const rows = must(await db.from('matches').select('*').or(`a.eq.${pid},b.eq.${pid}`).gt('created', ago(10 * 60_000)).order('created', { ascending: false }).limit(1)) as Match[];
  return rows[0] || null;
}
const activeMatch = async (pid: string) => { const m = await currentMatch(pid); return m && ['connecting', 'live', 'judging'].includes(m.state) ? m : null; };

async function pickGhost(u: Player) {
  const gs = must(await db.from('ghosts').select('*').eq('active', true)) as any[];
  if (!gs.length) return null;
  const pool = gs.length > 1 ? gs.filter(g => g.id !== u.last_ghost) : gs;
  pool.sort((x, y) => Math.abs(x.elo - u.elo) - Math.abs(y.elo - u.elo) || Math.random() - 0.5);
  return pool[0];
}

/** Everything a client needs to render its arena state. */
async function view(m: Match, pid: string) {
  const s = side(m, pid), o = other(s);
  const base: any = { id: m.id, kind: m.kind, state: m.state, initiator: s === 'a', now: Date.now(), timing: TIMING };
  if (m.kind === 'ghost') {
    const g = must(await db.from('ghosts').select('*').eq('id', m.ghost).single()) as any;
    base.opponent = { id: g.id, handle: g.label, elo: g.elo, rank: rankFor(g.elo), ghost: true, scoreToBeat: g.final, tier: g.result?.tier, videoUrl: ghostUrl(g.video_path) };
  } else {
    const ou = (await playerById(m[o]))!;
    base.opponent = { id: ou.id, handle: ou.handle, elo: ou.elo, rank: rankFor(ou.elo) };
    base.opponentLeft = m[`${o}_left`];
  }
  if (m.go_at) base.startsInMs = t(m.go_at) + TIMING.countdownMs - Date.now();
  base.submitted = !!m[`${s}_sub`];
  if (m.state === 'cancelled') base.reason = m.cancel_reason;
  if (m.state === 'done') base.result = { ...m.result, matchId: m.id, you: pid, me: publicUser((await playerById(pid))!) };
  return base;
}

// ---------- routes ----------
type Ctx = { req: Request; body: any; parts: string[]; ip: string };
const routes: Record<string, (c: Ctx) => Promise<unknown>> = {
  'GET config': async () => ({ timing: TIMING, ghosts: (must(await db.from('ghosts').select('id').eq('active', true)) as any[]).length }),
  'GET health': async () => ({ ok: true }),
  'GET ice': async ({ req }) => { await me(req); return { iceServers: await iceServers() }; },

  'POST users': async ({ body, ip }) => {
    const handle = String(body?.handle || '').trim();
    if (!/^[A-Za-z0-9_.-]{3,20}$/.test(handle)) fail(400, 'Handle: 3–20 letters, numbers, _ . -');
    const ipHash = await sha256(`goata:${ip}`);
    const recent = must(await db.from('signups').select('created').eq('ip_hash', ipHash).gt('created', ago(24 * 3600_000)).order('created', { ascending: false })) as any[];
    if (recent.length >= 20 || (recent[0] && Date.now() - t(recent[0].created) < 3000)) fail(429, 'Slow down.');
    const token = randToken();
    const r = await db.from('players').insert({ handle, token_hash: await sha256(token) }).select('*').single();
    if (r.error) fail(r.error.code === '23505' ? 409 : 500, r.error.code === '23505' ? 'That handle is taken.' : 'Could not create account.');
    await db.from('signups').insert({ ip_hash: ipHash });
    return { token, user: publicUser(r.data as Player) };
  },
  'GET me': async ({ req }) => { const u = (await me(req))!; return { user: publicUser(u), matches: await recentMatches(u.id) }; },
  'GET leaderboard': async () => ({ users: (must(await db.from('players').select('*').gt('games', 0).order('elo', { ascending: false }).order('wins', { ascending: false }).limit(100)) as Player[]).map(publicUser) }),

  'POST report': async ({ req, body }) => {
    const u = (await me(req))!, reported = String(body?.userId || '');
    if (!/^[0-9a-f-]{36}$/.test(reported) || reported === u.id || !(await playerById(reported))) fail(400, 'Unknown player.');
    const n = (must(await db.from('reports').select('id').eq('reporter', u.id).gt('created', ago(3600_000))) as any[]).length;
    if (n >= 10) fail(429, 'Too many reports. Try later.');
    must(await db.from('reports').insert({ reporter: u.id, reported, match: /^[0-9a-f-]{36}$/.test(body?.matchId || '') ? body.matchId : null, reason: String(body?.reason || '').slice(0, 300) }));
    return { ok: true };
  },

  'POST analyze': async ({ req, body }) => {
    const u = (await me(req))!;
    const last = must(await db.from('solo').select('created').eq('player', u.id).gt('created', ago(20_000)).limit(1)) as any[];
    if (last.length) fail(429, 'One analysis every 20s — walk it off.');
    const a = analyzeGait(body?.frames);
    if (!a.ok) fail(422, a.reason);
    const final = finalScore(a.score, null, a.confidence);
    must(await db.from('solo').insert({ player: u.id, score: final }));
    if (final > u.best_score) must(await db.from('players').update({ best_score: final }).eq('id', u.id));
    return { judge: 'metrics', summary: null, final, formScore: a.score, confidence: a.confidence, tier: a.tier, metrics: a.metrics, stats: a.stats, ...coachNotes(a) };
  },

  // --- arena ---
  'POST queue/join': async ({ req }) => {
    const u = (await me(req))!;
    if (await activeMatch(u.id)) return { ok: true };
    await db.from('challenges').delete().eq('host', u.id);
    must(await db.from('queue').upsert({ player: u.id, since: new Date().toISOString(), last_seen: new Date().toISOString() }));
    return { ok: true, ghostInMs: TIMING.ghostAfterMs };
  },
  'POST queue/leave': async ({ req }) => { const u = (await me(req))!; await db.from('queue').delete().eq('player', u.id); return { ok: true }; },

  'POST challenge/create': async ({ req }) => {
    const u = (await me(req))!;
    if (await activeMatch(u.id)) fail(409, 'Finish your match first.');
    await db.from('queue').delete().eq('player', u.id);
    await db.from('challenges').delete().eq('host', u.id);
    const code = randToken(6).replace(/[-_]/g, 'X').slice(0, 6).toUpperCase();
    must(await db.from('challenges').insert({ code, host: u.id }));
    return { code };
  },
  'POST challenge/cancel': async ({ req }) => { const u = (await me(req))!; await db.from('challenges').delete().eq('host', u.id); return { ok: true }; },
  'POST challenge/join': async ({ req, body }) => {
    const u = (await me(req))!, code = String(body?.code || '').toUpperCase().slice(0, 6);
    const c = must(await db.from('challenges').select('*').eq('code', code).maybeSingle()) as any;
    if (!c || Date.now() - t(c.last_seen) > 15_000) fail(404, 'That challenge link has expired. Ask your friend for a new one.');
    if (c.host === u.id) fail(400, 'Send this link to a friend — you can’t challenge yourself.');
    if (await activeMatch(u.id)) fail(409, 'Finish your match first.');
    const took = must(await db.from('challenges').delete().eq('code', code).select('*')) as any[]; // single use, atomic
    if (!took.length) fail(404, 'That challenge link has expired.');
    await db.from('queue').delete().in('player', [u.id, c.host]);
    const m = must(await db.from('matches').insert({ kind: 'friend', a: c.host, b: u.id, ready_by: ahead(TIMING.readyTimeoutMs) }).select('*').single()) as Match;
    return { match: await view(m, u.id) };
  },

  /** The poll: queue pairing, ghost fallback, challenge keep-alive, match state, signalling inbox. */
  'POST sync': async ({ req }) => {
    const u = (await me(req))!;
    let m = await currentMatch(u.id);
    if (m && ['connecting', 'live'].includes(m.state)) m = await tick(m);
    const out: any = {};
    if (!m || !['connecting', 'live', 'judging'].includes(m.state)) {
      const q = must(await db.from('queue').select('*').eq('player', u.id).maybeSingle()) as any;
      if (q) {
        const mid = must(await db.rpc('goata_join_queue', { p: u.id })) as string | null;
        if (mid) m = must(await db.from('matches').select('*').eq('id', mid).single()) as Match;
        else if (Date.now() - t(q.since) >= TIMING.ghostAfterMs) {
          const g = await pickGhost(u);
          if (g) {
            await db.from('queue').delete().eq('player', u.id);
            m = must(await db.from('matches').insert({ kind: 'ghost', a: u.id, ghost: g.id, b_ready: true, ready_by: ahead(TIMING.readyTimeoutMs) }).select('*').single()) as Match;
            await db.from('players').update({ last_ghost: g.id }).eq('id', u.id);
          } else out.queue = { since: t(q.since), ghosts: false };
        } else out.queue = { since: t(q.since), ghostInMs: TIMING.ghostAfterMs - (Date.now() - t(q.since)) };
      } else {
        const c = (must(await db.from('challenges').update({ last_seen: new Date().toISOString() }).eq('host', u.id).select('code')) as any[])[0];
        if (c) out.challenge = { code: c.code };
      }
    }
    if (m && !out.queue) {
      out.match = await view(m, u.id);
      if (m.kind !== 'ghost' && ['connecting', 'live'].includes(m.state)) {
        const sig = must(await db.from('signals').delete().eq('to_player', u.id).eq('match', m.id).select('id, payload')) as any[];
        out.signals = sig.sort((x, y) => x.id - y.id).flatMap(s => s.payload);
      }
    }
    return out;
  },
  'POST match/signal': async ({ req, body }) => {
    const u = (await me(req))!;
    const m = await activeMatch(u.id);
    if (!m || m.id !== body?.matchId || m.kind === 'ghost') return { ok: false };
    const msgs = Array.isArray(body?.msgs) ? body.msgs.slice(0, 40) : [];
    if (!msgs.length || JSON.stringify(msgs).length > 60_000) return { ok: false };
    must(await db.from('signals').insert({ match: m.id, to_player: m[other(side(m, u.id))], payload: msgs }));
    return { ok: true };
  },
  'POST match/ready': async ({ req, body }) => {
    const u = (await me(req))!;
    const m = await activeMatch(u.id);
    if (!m || m.id !== body?.matchId || m.state !== 'connecting') return { ok: false };
    const s = side(m, u.id);
    must(await db.from('matches').update({ [`${s}_ready`]: true }).eq('id', m.id));
    const goAt = Date.now();
    must(await db.from('matches').update({ state: 'live', go_at: new Date(goAt).toISOString(),
      deadline: new Date(goAt + TIMING.countdownMs + TIMING.recordMs + TIMING.submitGraceMs).toISOString() })
      .eq('id', m.id).eq('state', 'connecting').eq('a_ready', true).eq('b_ready', true));
    return { ok: true };
  },
  'POST match/submit': async ({ req, body }) => {
    const u = (await me(req))!;
    const m = await activeMatch(u.id);
    if (!m || m.id !== body?.matchId || m.state !== 'live') return { ok: false };
    const s = side(m, u.id);
    const a = analyzeGait(body?.frames);
    const sub = a.ok ? a : { ok: false, reason: a.reason };
    const upd = must(await db.from('matches').update({ [`${s}_sub`]: sub }).eq('id', m.id).eq('state', 'live').is(`${s}_sub`, null).select('*')) as Match[];
    if (!upd.length) return { ok: false };
    await tick(upd[0]);
    return { ok: true, preview: a.ok ? { score: a.score, tier: a.tier } : { reason: a.reason } };
  },
  'POST match/leave': async ({ req, body }) => {
    const u = (await me(req))!;
    const m = await activeMatch(u.id);
    if (!m || m.id !== body?.matchId) return { ok: true };
    if (m.state === 'connecting') { await cancel(m, 'Opponent skipped.'); return { ok: true }; }
    const s = side(m, u.id);
    if (m.state === 'live' && !m[`${s}_sub`]) {
      const upd = must(await db.from('matches').update({ [`${s}_left`]: true, [`${s}_sub`]: { ok: false, reason: 'left' } }).eq('id', m.id).eq('state', 'live').select('*')) as Match[];
      if (upd[0]) await tick(upd[0]);
    }
    return { ok: true };
  },

  // --- admin: ghost videos ---
  'GET admin/ghosts': async ({ req }) => {
    await admin(req);
    const gs = must(await db.from('ghosts').select('id,label,elo,final,result,active,created,video_path').eq('active', true).order('created', { ascending: false })) as any[];
    return { ghosts: gs.map(g => ({ id: g.id, label: g.label, elo: g.elo, final: g.final, tier: g.result?.tier, created: g.created, videoUrl: ghostUrl(g.video_path) })) };
  },
  'POST admin/ghosts/upload': async ({ req, body }) => {
    await admin(req);
    const ext = ({ 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' } as Record<string, string>)[body?.type];
    if (!ext) fail(400, 'Use an MP4, WebM or MOV video.');
    const path = `${crypto.randomUUID()}.${ext}`;
    const { data, error } = await db.storage.from(BUCKET).createSignedUploadUrl(path);
    if (error) fail(500, error.message);
    return { path, token: data!.token, signedUrl: data!.signedUrl };
  },
  'POST admin/ghosts': async ({ req, body }) => {
    await admin(req);
    const path = String(body?.path || '');
    if (!/^[0-9a-f-]{36}\.(mp4|webm|mov)$/.test(path)) fail(400, 'Bad video path.');
    const a = analyzeGait(body?.frames);
    if (!a.ok) fail(422, a.reason);
    if (a.confidence < GHOST_MIN_CONFIDENCE) fail(422, 'Too much of your body was out of frame in that video. Film head to feet, 3–4 m back.');
    const final = finalScore(a.score, null, a.confidence);
    const elo = Math.max(600, Math.min(1600, Math.round(1000 + (final - 60) * 8)));
    const label = String(body?.label || '').trim().slice(0, 24) || 'GOATA ghost';
    const g = must(await db.from('ghosts').insert({ label, video_path: path, elo, final,
      result: { formScore: a.score, confidence: a.confidence, tier: a.tier, metrics: a.metrics, ...coachNotes(a) } }).select('*').single()) as any;
    return { ghost: { id: g.id, label, elo, final, tier: a.tier, videoUrl: ghostUrl(path) } };
  },
  'DELETE admin/ghosts/:id': async ({ req, parts }) => {
    await admin(req);
    must(await db.from('ghosts').update({ active: false }).eq('id', parts[2]));
    return { ok: true };
  },
};
async function admin(req: Request) { const u = (await me(req))!; if (!u.is_admin) fail(403, 'Admins only.'); return u; }

async function recentMatches(pid: string) {
  const rows = must(await db.from('matches').select('id,kind,a,b,ghost,a_score,b_score,winner,a_delta,b_delta,created')
    .or(`a.eq.${pid},b.eq.${pid}`).eq('state', 'done').order('created', { ascending: false }).limit(15)) as Match[];
  const ids = [...new Set(rows.flatMap(r => [r.a, r.b]).filter(Boolean))], gids = [...new Set(rows.map(r => r.ghost).filter(Boolean))];
  const ps = ids.length ? (must(await db.from('players').select('id,handle').in('id', ids)) as any[]) : [];
  const gs = gids.length ? (must(await db.from('ghosts').select('id,label').in('id', gids)) as any[]) : [];
  const name = new Map([...ps.map(p => [p.id, p.handle]), ...gs.map(g => [g.id, g.label])]);
  return rows.map(r => ({ ...r, judge: r.kind === 'ghost' ? 'ghost' : r.kind, b: r.b || r.ghost, a_handle: name.get(r.a), b_handle: name.get(r.b || r.ghost) }));
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/(functions\/v1\/)?api\/?/, '').split('/').filter(Boolean);
  const key = `${req.method} ${parts.join('/')}`;
  const handler = routes[key] || (parts.length === 3 && routes[`${req.method} ${parts[0]}/${parts[1]}/:id`]);
  if (!handler) return json({ error: 'Not found' }, 404);
  try {
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
    return json(await handler({ req, body, parts, ip }));
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(key, e);
    return json({ error: 'Server error.' }, 500);
  }
});
