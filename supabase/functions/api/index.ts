// GOATA GPT backend: one Supabase Edge Function. Accounts, ladder, matchmaking, friend challenges,
// ghost battles (pre-recorded clips), GOATA movements + log book, WebRTC signalling relay, rule-based judging and ELO. No paid AI.
// Stateless: clients poll POST /sync; every timeout is applied lazily when someone looks at the match.
// analysis.js / ranks.js are copies of /shared (npm run sync-shared; a test fails if they drift).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { coachNotes, finalScore, sanitizeFrames } from './analysis.js';
import { analyzeMove, MOVES, MOVE_IDS, randomMove } from './moves.js';
import { eloUpdate, rankFor } from './ranks.js';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const BUCKET = 'ghosts';
const REMOVED = 'Removed ghost';
const DONATED = 'donated'; // private bucket: clips people offered as ghosts, waiting for an admin to watch them
const DONATED_MAX = 100, CLIP_BYTES = 6 * 1024 * 1024; // keeps the free storage plan safe
// Players go one at a time: the first counts down and does the movement, then a gap to get in position, then the second.
// recordMs depends on the match's movement (MOVES[move].recordMs); the value here is the walk's.
export const TIMING = { countdownMs: 5000, recordMs: 16000, turnGapMs: 8000, submitGraceMs: 20000, readyTimeoutMs: 45000, ghostAfterMs: 15000 };
const recMs = (m: Match) => MOVES[m.move as keyof typeof MOVES]?.recordMs ?? TIMING.recordMs;
const matchMs = (m: Match) => TIMING.countdownMs + 2 * recMs(m) + TIMING.turnGapMs + TIMING.submitGraceMs;
const isMove = (v: unknown): v is string => typeof v === 'string' && MOVE_IDS.includes(v);
/** Who walks first: side a (whoever queued first, or the friend who sent the challenge). In ghost battles the ghost goes first. */
const walksFirst = (m: Match, who: 'a' | 'b' | 'ghost') => (m.kind === 'ghost' ? who === 'ghost' : who === 'a');
const turnStart = (m: Match, who: 'a' | 'b' | 'ghost') => t(m.go_at) + TIMING.countdownMs + (walksFirst(m, who) ? 0 : recMs(m) + TIMING.turnGapMs);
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

type Player = { id: string; handle: string; elo: number; peak: number; games: number; wins: number; losses: number; draws: number; best_score: number;
  is_admin: boolean; is_guest: boolean; email: string | null; last_seen: string; last_ghost: string | null };
const maskEmail = (e: string) => e.replace(/^(.)(.*)(@.*)$/, (_, a, b, c) => a + '•'.repeat(Math.min(6, b.length)) + c);
const publicUser = (u: Player) => ({ id: u.id, handle: u.handle, elo: u.elo, peak: u.peak, games: u.games, wins: u.wins, losses: u.losses, draws: u.draws,
  bestScore: u.best_score, rank: rankFor(u.elo), ...(u.is_admin && { isAdmin: true }), ...(u.is_guest && { isGuest: true }), ...(u.email && { email: maskEmail(u.email) }) });
const shown = (u: Player) => ({ id: u.id, handle: u.handle, elo: u.elo, peak: u.peak, games: u.games, wins: u.wins, losses: u.losses, draws: u.draws, bestScore: u.best_score, rank: rankFor(u.elo) });
const playerById = async (id: string) => must(await db.from('players').select('*').eq('id', id).maybeSingle()) as Player | null;

/** The signed-in player (account or guest), from the device's session token. Also records activity for "online now". */
async function me(req: Request, required = true): Promise<Player | null> {
  const tok = req.headers.get('x-goata-token') || '';
  const sess = tok ? (must(await db.from('sessions').select('player').eq('token_hash', await sha256(tok)).maybeSingle()) as any) : null;
  const u = sess ? await playerById(sess.player) : null;
  if (!u && required) fail(401, 'Sign in first.');
  if (u && Date.now() - t(u.last_seen) > 30_000) await db.from('players').update({ last_seen: new Date().toISOString() }).eq('id', u.id);
  return u;
}
async function newSession(pid: string) {
  const token = randToken();
  must(await db.from('sessions').insert({ token_hash: await sha256(token), player: pid }));
  return token;
}
/** Per-instance memo for hot, slow-changing reads (settings, stats, ladder): keeps a traffic spike off the database. */
const memo = new Map<string, { at: number; v: Promise<unknown> }>();
function cached<T>(key: string, ms: number, fn: () => Promise<T>): Promise<T> {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ms) return hit.v as Promise<T>;
  const v = fn(); memo.set(key, { at: Date.now(), v });
  v.catch(() => memo.delete(key));
  return v;
}
const setting = (key: string) => cached(`setting:${key}`, 60_000, async () => ((must(await db.from('settings').select('value').eq('key', key).maybeSingle()) as any)?.value as string | undefined));
const emailReady = async () => !!((await setting('resend_api_key')) && (await setting('mail_from')));
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i;
/** Daily cap per network address. Generous on purpose: phones on mobile data and school Wi-Fi share one address. */
async function rateIp(ip: string, kind: string, perDay: number) {
  const ipHash = await sha256(`goata:${kind}:${ip}`);
  const r = await db.from('signups').select('id', { count: 'exact', head: true }).eq('ip_hash', ipHash).gt('created', ago(24 * 3600_000));
  if (r.error) throw r.error;
  if ((r.count ?? 0) >= perDay) fail(429, 'Too many new sessions from this network today. Try again later.');
  await db.from('signups').insert({ ip_hash: ipHash });
}

/** Per-caller burst limit (in memory, per instance). Normal play is about one request a second. */
const hits = new Map<string, number[]>();
function throttle(key: string, max: number, windowMs = 10_000) {
  const now = Date.now(), list = (hits.get(key) || []).filter(x => now - x < windowMs);
  list.push(now); hits.set(key, list);
  if (hits.size > 20_000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > windowMs) hits.delete(k);
  return list.length <= max;
}
async function sendCode(email: string, code: string) {
  const key = await setting('resend_api_key'), from = await setting('mail_from');
  if (!key || !from) fail(503, 'Email sign-in is not switched on yet. Play as a guest for now.');
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(8000),
    body: JSON.stringify({ from, to: [email], subject: `${code} is your GOATA GPT code`,
      text: `Your GOATA GPT sign-in code is ${code}\n\nIt expires in 10 minutes. If you didn't ask for it, ignore this email.`,
      html: `<div style="font-family:Arial,sans-serif;font-size:16px;color:#111"><p>Your GOATA GPT sign-in code:</p><p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:8px 0">${code}</p><p style="color:#555">It expires in 10 minutes. If you didn't ask for it, ignore this email.</p></div>` }) });
  if (!r.ok) { console.error('resend', r.status, await r.text()); fail(502, 'Could not send the email. Try again in a minute.'); }
}
/** Private site metrics (admin page). No cookies, no third parties; anon is a random id the browser keeps. */
const EVENT_KINDS = new Set(['visit', 'camera', 'play', 'matched', 'video', 'finished', 'rate']); // rate: one step of a GOATA rating (see public/rate.js)
async function logEvent(kind: string, anon: string | null, data: Record<string, unknown>) {
  const { error } = await db.from('events').insert({ kind, anon, data });
  if (error) console.error('event', error);
  if (Math.random() < 0.002) await db.from('events').delete().lt('at', ago(120 * 86400_000)); // keep ~4 months
}
/** Keep the latest ~200 clips (body-point numbers only, never video) to tune the scoring rules against real phones. Runs after the reply. */
function keepClip(move: string, a: any, cam: unknown, frames: unknown) {
  if (!Array.isArray(frames) || !frames.length) return;
  const job = (async () => {
    await db.from('clips').insert({ move, ok: !!a.ok, score: a.ok ? a.score : null, code: a.ok ? null : a.code, cam, frames: sanitizeFrames(frames) });
    if (Math.random() < 0.1) {
      const old = must(await db.from('clips').select('id').order('id', { ascending: false }).range(200, 200)) as any[];
      if (old[0]) await db.from('clips').delete().lte('id', old[0].id);
    }
  })().catch(e => console.error('clip', e));
  (globalThis as any).EdgeRuntime?.waitUntil?.(job);
}
const ghostElo = (final: number) => Math.max(600, Math.min(1600, Math.round(1000 + (final - 60) * 8)));
const isId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v);
const batchHash = async (v: unknown) => (typeof v === 'string' && /^[0-9a-f]{48}$/.test(v) ? await sha256(`goata:batch:${v}`) : fail(400, 'Bad request.'));
/** Is the donated table there? Asked once per server start; the site only offers donating when it is. */
let clipsOk: boolean | null = null;
const clipsReady = async () => (clipsOk ||= !(await db.from('donated').select('id').limit(1)).error);
/** Delete donated clips for good: every copy of the video, and any ghost made from them. The ghost row stays (old matches point to it) but is off, unnamed and has no video.
 *  Marking the rows first, in one step, is what makes this safe against an approval running at the same moment (see POST admin/clips/:id). */
async function dropDonated(ids: string[]) {
  if (!ids.length) return;
  const rows = must(await db.from('donated').update({ state: 'removing' }).in('id', ids).select('id,path,ghost')) as { id: string; path: string; ghost: string | null }[];
  if (!rows.length) return;
  const ghosts = rows.filter(r => r.ghost).map(r => r.ghost!);
  if (ghosts.length) must(await db.from('ghosts').update({ active: false, label: REMOVED }).in('id', ghosts));
  for (const bucket of [DONATED, BUCKET]) { const { error } = await db.storage.from(bucket).remove(rows.map(r => r.path)); if (error) throw error; }
  must(await db.from('donated').delete().in('id', rows.map(r => r.id)));
}
const donatedIds = (rows: unknown) => (rows as { id: string }[]).map(r => r.id);
/** Tidy up: note which videos arrived, drop the ones that never did, finish deletions that were cut short, and delete files nobody owns. */
let sweptAt = 0;
async function sweepDonated() {
  sweptAt = Date.now();
  const old = Date.now() - 3 * 3600_000; // upload links last 2 hours
  const sent = must(await db.from('donated').select('id,path,created').eq('state', 'sent').order('created').limit(500)) as any[];
  if (sent.length) {
    const urls = must(await db.storage.from(DONATED).createSignedUrls(sent.map(r => r.path), 60)) as any[];
    const here = (r: any, i: number) => !urls[i]?.error && !!urls[i]?.signedUrl;
    const arrived = donatedIds(sent.filter(here)), lost = donatedIds(sent.filter((r, i) => !here(r, i) && +new Date(r.created) < old));
    if (arrived.length) must(await db.from('donated').update({ state: 'waiting' }).in('id', arrived).eq('state', 'sent'));
    await dropDonated(lost);
  }
  await dropDonated(donatedIds(must(await db.from('donated').select('id').eq('state', 'removing').limit(100))));
  const { data: files, error } = await db.storage.from(DONATED).list('', { limit: 1000 });
  if (error) throw error;
  const stale = (files || []).filter(x => x.created_at && +new Date(x.created_at) < old).map(x => x.name);
  if (stale.length) {
    const owned = new Set((must(await db.from('donated').select('path').neq('state', 'ghost').limit(1000)) as any[]).map(r => r.path));
    const orphans = stale.filter(n => !owned.has(n));
    if (orphans.length) await db.storage.from(DONATED).remove(orphans);
  }
}
const guestHandle = () => `Guest-${[...crypto.getRandomValues(new Uint8Array(4))].map(b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('')}`;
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
  const notes = ok ? coachNotes(sub) : { verdict: left ? 'Forfeit — left the GOATA-off.' : (sub?.reason || 'Nothing submitted.'), strengths: [], fixes: [], cue: '' };
  return { sub, final, notes, ok: !!ok, left };
};
const card = (u: Player, r: ReturnType<typeof scoreRow>, before: number, after: number) => ({
  id: u.id, handle: u.handle, final: r.final, formScore: r.ok ? r.sub.score : null, confidence: r.sub?.confidence ?? 0, tier: r.sub?.tier ?? null,
  metrics: r.sub?.metrics ?? [], ...r.notes, eloBefore: before, eloAfter: after, rank: rankFor(after),
});
async function logBest(u: Player, r: ReturnType<typeof scoreRow>, m: Match) {
  if (u.is_guest || !r.ok || !isMove(m.move)) return;
  const { error } = await db.rpc('goata_log', { p: u.id, mv: m.move, score: r.final, m: m.id });
  if (error) console.error('logbook', error);
}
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
    const ea = voidMatch || ua.is_guest ? ua.elo : eloUpdate(ua.elo, g.elo, out, ua.games, 99)[0];
    if (!voidMatch && !ua.is_guest) await applyStats(ua, ea, out, A.final);
    result = { judge: 'metrics', void: voidMatch, ghost: true, move: m.move,
      summary: voidMatch ? 'Your clip could not be read — no rating change.' : ua.is_guest ? 'Ghost battle as a guest. Make an account to keep your rating.' : 'Ghost battle against a recorded clip. Only your rating changes.',
      winnerId: voidMatch || out === 0.5 ? null : out === 1 ? ua.id : g.id,
      players: [card(ua, A, ua.elo, ea), { id: g.id, handle: `${g.label} (ghost)`, ghost: true, ...g.result, final: g.final, eloBefore: g.elo, eloAfter: g.elo, rank: rankFor(g.elo) }] };
    patch = { a_score: A.final, b_score: g.final, winner: result.winnerId, a_delta: ea - ua.elo, b_delta: 0, rated: !voidMatch && !ua.is_guest };
    await logBest(ua, A, m);
  } else {
    const B = scoreRow(m.b_sub, m.b_left), ub = (await playerById(m.b))!;
    const oneLeft = A.left !== B.left;
    const voidMatch = !A.ok && !B.ok && !oneLeft;
    const diff = A.final - B.final;
    const outA = oneLeft ? (A.left ? 0 : 1) : Math.abs(diff) < 1 ? 0.5 : diff > 0 ? 1 : 0;
    const guest = ua.is_guest || ub.is_guest;
    const rated = !voidMatch && m.kind === 'ranked' && !guest;
    const [ea, eb] = rated ? eloUpdate(ua.elo, ub.elo, outA, ua.games, ub.games) : [ua.elo, ub.elo];
    if (rated) { await applyStats(ua, ea, outA, A.final); await applyStats(ub, eb, 1 - outA, B.final); }
    result = { judge: 'metrics', void: voidMatch, casual: m.kind === 'friend', move: m.move,
      summary: voidMatch ? 'Neither clip could be read — no rating change.' : m.kind === 'friend' ? 'Friend 1v1 — ratings unchanged.' : guest ? 'A guest played, so ratings are unchanged. Make an account to play rated.' : null,
      winnerId: voidMatch || outA === 0.5 ? null : outA === 1 ? ua.id : ub.id,
      players: [card(ua, A, ua.elo, ea), card(ub, B, ub.elo, eb)] };
    patch = { a_score: A.final, b_score: B.final, winner: result.winnerId, a_delta: ea - ua.elo, b_delta: eb - ub.elo, rated };
    await logBest(ua, A, m); await logBest(ub, B, m);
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
  const base: any = { id: m.id, kind: m.kind, move: m.move, state: m.state, initiator: s === 'a', now: Date.now(), timing: { ...TIMING, recordMs: recMs(m) } };
  if (m.kind === 'ghost') {
    const g = must(await db.from('ghosts').select('*').eq('id', m.ghost).single()) as any;
    base.opponent = { id: g.id, handle: g.label, elo: g.elo, rank: rankFor(g.elo), ghost: true, scoreToBeat: g.final, tier: g.result?.tier, videoUrl: ghostUrl(g.video_path), move: g.move };
  } else {
    const ou = (await playerById(m[o]))!;
    base.opponent = { id: ou.id, handle: ou.handle, elo: ou.elo, rank: rankFor(ou.elo), ...(ou.is_guest && { guest: true }) };
    base.opponentLeft = m[`${o}_left`];
  }
  base.order = walksFirst(m, s as 'a' | 'b') ? 1 : 2; // 1 = you walk first
  if (m.go_at) {
    base.startsInMs = turnStart(m, s as 'a' | 'b') - Date.now();                          // your walk starts
    base.oppStartsInMs = turnStart(m, m.kind === 'ghost' ? 'ghost' : o as 'a' | 'b') - Date.now(); // their walk starts
  }
  base.submitted = !!m[`${s}_sub`];
  if (m.state === 'cancelled') base.reason = m.cancel_reason;
  if (m.state === 'done') base.result = { ...m.result, matchId: m.id, you: pid, me: publicUser((await playerById(pid))!) };
  return base;
}

// ---------- routes ----------
type Ctx = { req: Request; body: any; parts: string[]; ip: string };
const routes: Record<string, (c: Ctx) => Promise<unknown>> = {
  'GET config': async () => ({ timing: TIMING, email: await emailReady(), moves: MOVE_IDS, clips: await clipsReady(),
    ghosts: await cached('ghostCount', 30_000, async () => (must(await db.from('ghosts').select('id').eq('active', true)) as any[]).length) }),
  'GET health': async () => ({ ok: true }),
  'GET ice': async ({ req }) => { await me(req); return { iceServers: await iceServers() }; },

  'GET stats': async () => publicStats(),
  /** Home-page ticker: live counts + top of the ladder in one cached call. */
  'GET ticker': async () => cached('ticker', 15_000, async () => ({ stats: await publicStats(), users: (await ladder()).slice(0, 12) })),
  'POST ping': async ({ req }) => { await me(req); return { ok: true }; },

  // --- accounts: guests, email codes, sign-out ---
  'POST guest': async ({ ip }) => {
    await rateIp(ip, 'guest', 300);
    for (let i = 0; i < 5; i++) {
      const r = await db.from('players').insert({ handle: guestHandle(), is_guest: true }).select('*').single();
      if (!r.error) return { token: await newSession(r.data.id), user: publicUser(r.data as Player) };
      if (r.error.code !== '23505') break;
    }
    fail(500, 'Could not start a guest session.');
  },
  'POST auth/email/start': async ({ body, ip }) => {
    const email = String(body?.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) fail(400, 'Enter a valid email address.');
    if (!(await emailReady())) fail(503, 'Email sign-in is not switched on yet. Play as a guest for now.');
    const recent = must(await db.from('login_codes').select('created').ilike('email', email).gt('created', ago(3600_000)).order('created', { ascending: false })) as any[];
    if (recent.length >= 5 || (recent[0] && Date.now() - t(recent[0].created) < 45_000)) fail(429, 'We just sent a code. Check your inbox (and spam), or wait a minute.');
    await rateIp(ip, 'email', 100);
    const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
    await sendCode(email, code);
    must(await db.from('login_codes').insert({ email, code_hash: await sha256(`${email}:${code}`), expires: ahead(10 * 60_000) }));
    return { ok: true };
  },
  /** Check the code. Existing email → sign in. New email → attach to the current keyed account, or create one (needs a handle). */
  'POST auth/email/verify': async ({ req, body }) => {
    const email = String(body?.email || '').trim().toLowerCase(), code = String(body?.code || '').replace(/\D/g, '');
    const row = (must(await db.from('login_codes').select('*').ilike('email', email).eq('used', false).gt('expires', new Date().toISOString())
      .order('created', { ascending: false }).limit(1)) as any[])[0];
    if (!row || row.attempts >= 5) fail(400, 'That code expired. Ask for a new one.');
    if (row.code_hash !== await sha256(`${email}:${code}`)) {
      await db.from('login_codes').update({ attempts: row.attempts + 1 }).eq('id', row.id);
      fail(400, 'Wrong code. Check the latest email.');
    }
    const finishLogin = async (p: Player) => { await db.from('login_codes').update({ used: true }).eq('id', row.id); return { token: await newSession(p.id), user: publicUser(p) }; };
    const existing = must(await db.from('players').select('*').ilike('email', email).maybeSingle()) as Player | null;
    if (existing) return finishLogin(existing);
    const cur = await me(req, false);
    if (cur && !cur.is_guest && !cur.email) { // old key-only account: link the email to it
      const p = must(await db.from('players').update({ email }).eq('id', cur.id).select('*').single()) as Player;
      return finishLogin(p);
    }
    const handle = String(body?.handle || '').trim();
    if (!handle) return { needsHandle: true };
    if (!/^[A-Za-z0-9_.-]{3,20}$/.test(handle)) fail(400, 'Handle: 3–20 letters, numbers, _ . -');
    if (/^guest-/i.test(handle)) fail(400, 'Pick a handle that doesn’t start with “Guest”.');
    // a guest who signs up keeps their history; ratings start at 1000 either way
    const r = cur?.is_guest
      ? await db.from('players').update({ handle, email, is_guest: false }).eq('id', cur.id).select('*').single()
      : await db.from('players').insert({ handle, email }).select('*').single();
    if (r.error) fail(r.error.code === '23505' ? 409 : 500, r.error.code === '23505' ? 'That handle is taken.' : 'Could not create account.');
    await logEvent('signup', null, { fromGuest: cur?.is_guest ? '1' : '0' });
    return finishLogin(r.data as Player);
  },
  'POST auth/logout': async ({ req }) => {
    const tok = req.headers.get('x-goata-token') || '';
    if (tok) await db.from('sessions').delete().eq('token_hash', await sha256(tok));
    return { ok: true };
  },
  'GET me': async ({ req }) => { const u = (await me(req))!; return { user: publicUser(u), matches: await recentMatches(u.id), logbook: u.is_guest ? null : await logbook(u.id), ratings: u.is_guest ? [] : await ratingsOf(u.id) }; },
  'GET leaderboard': async () => ({ users: await ladder(), ...(await boards().catch(e => (console.error('boards', e), { logbook: [], moves: {} }))), ratings: await ratingBoard().catch(e => (console.error('ratings', e), [])) }),
  /** Anyone's public log book (accounts only). */
  'GET player/:id': async ({ parts }) => {
    const id = parts[1].toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) fail(404, 'No such player.');
    const u = await playerById(id);
    if (!u || u.is_guest) fail(404, 'No such player.');
    return { user: shown(u!), logbook: await logbook(id), ratings: (await ratingsOf(id)).slice(0, 1) };
  },

  /** Site metrics from the browser (sent with sendBeacon, so the body may arrive as text/plain). */
  'POST event': async ({ body }) => {
    const kind = String(body?.kind || ''), anon = String(body?.anon || '');
    if (!EVENT_KINDS.has(kind) || !/^[a-z0-9]{8,40}$/.test(anon) || !throttle(`e:${anon}`, 30, 60_000)) return { ok: false };
    const data = body?.data && typeof body.data === 'object' && !Array.isArray(body.data) ? body.data : {};
    const clean = Object.fromEntries(Object.entries(data).slice(0, 8).map(([k, v]) => [k.slice(0, 20), String(v).slice(0, 80)]));
    await logEvent(kind, anon, clean);
    return { ok: true };
  },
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
    const a = analyzeMove(isMove(body?.move) ? body.move : 'walk', body?.frames);
    if (!a.ok) fail(422, a.reason);
    const final = finalScore(a.score, null, a.confidence);
    must(await db.from('solo').insert({ player: u.id, score: final }));
    if (final > u.best_score) must(await db.from('players').update({ best_score: final }).eq('id', u.id));
    return { judge: 'metrics', summary: null, final, formScore: a.score, confidence: a.confidence, tier: a.tier, metrics: a.metrics, stats: a.stats, ...coachNotes(a) };
  },

  /** Save a finished GOATA rating to an account. Scored again here from the body points, so a made-up number can't be sent. */
  'POST rate/save': async ({ req, body }) => {
    const u = (await me(req))!;
    if (u.is_guest) fail(403, 'Make an account to save your rating.');
    if (!isId(body?.run)) fail(400, 'Bad request.');
    if (!throttle(`rate:${u.id}`, 6)) fail(429, 'Too many saves at once. Try again in a minute.');
    const moves: Record<string, { final: number; tier: string }> = {};
    for (const id of MOVE_IDS) {
      const m = body?.moves?.[id];
      if (m?.skip === true) { moves[id] = { final: 0, tier: 'Skipped' }; continue; }
      const a = analyzeMove(id, m?.frames);
      if (!a.ok) fail(422, `GOATA GPT couldn\u2019t read your ${MOVES[id as keyof typeof MOVES].short.toLowerCase()}. Redo it, then save again.`);
      moves[id] = { final: finalScore(a.score, null, a.confidence), tier: a.tier };
    }
    const total = Math.round((MOVE_IDS.reduce((s: number, id: string) => s + moves[id].final, 0) / MOVE_IDS.length) * 10) / 10;
    const had = await db.from('ratings').select('id', { count: 'exact', head: true }).eq('player', u.id).neq('run', body.run);
    if ((had.count ?? 0) >= 200) fail(429, 'That\u2019s the most ratings one account can hold.');
    must(await db.from('ratings').upsert({ player: u.id, run: body.run, total, moves, updated: new Date().toISOString() }, { onConflict: 'player,run' }));
    memo.delete('ratings');
    const place = (await ratingBoard()).findIndex(r => r.id === u.id) + 1;
    return { total, place: place || null };
  },

  // --- donated clips: opt-in videos from a finished GOATA rating. No account needed; the random batch key lets the sender delete them. ---
  'POST rate/clips': async ({ body, ip }) => {
    if (body?.consent !== true) fail(400, 'Tick the box first.');
    if (!isMove(body?.move)) fail(400, 'Unknown movement.');
    const ext = ({ 'video/mp4': 'mp4', 'video/webm': 'webm' } as Record<string, string>)[body?.type];
    if (!ext) fail(400, 'This video type can\u2019t be used.');
    if (!(Number(body?.size) > 0 && Number(body.size) <= CLIP_BYTES)) fail(400, 'That clip is too big.');
    const batch = await batchHash(body?.batch);
    const a = analyzeMove(body.move, body?.frames);
    if (!a.ok || a.confidence < GHOST_MIN_CONFIDENCE) fail(422, 'GOATA GPT couldn\u2019t see enough of you in that clip.');
    if ((a.stats.durationS ?? 0) > MOVES[body.move as keyof typeof MOVES].recordMs / 1000 + 4) fail(422, 'That clip is too long.'); // it plays during one turn
    await rateIp(ip, 'clip', 60);
    if (Date.now() - sweptAt > 10 * 60_000) await sweepDonated();
    await dropDonated(donatedIds(must(await db.from('donated').select('id').eq('batch', batch).eq('move', body.move)))); // sent again: the new one replaces it
    const n = await db.from('donated').select('id', { count: 'exact', head: true }).neq('state', 'ghost');
    if (n.error) throw n.error;
    if ((n.count ?? 0) >= DONATED_MAX) fail(503, 'We have all the clips we can hold right now. Thank you anyway.');
    const final = finalScore(a.score, null, a.confidence), path = `${crypto.randomUUID()}.${ext}`;
    must(await db.from('donated').insert({ batch, move: body.move, path, final, label: String(body?.label || '').trim().slice(0, 24) || 'Anonymous',
      result: { formScore: a.score, confidence: a.confidence, tier: a.tier, metrics: a.metrics, ...coachNotes(a) } }));
    const { data, error } = await db.storage.from(DONATED).createSignedUploadUrl(path);
    if (error) throw error;
    return { signedUrl: data!.signedUrl };
  },
  'POST rate/withdraw': async ({ body }) => {
    await dropDonated(donatedIds(must(await db.from('donated').select('id').eq('batch', await batchHash(body?.batch)))));
    return { ok: true };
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
    const m = must(await db.from('matches').insert({ kind: 'friend', a: c.host, b: u.id, move: randomMove(), ready_by: ahead(TIMING.readyTimeoutMs) }).select('*').single()) as Match;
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
        const mid = must(await db.rpc('goata_join_queue', { p: u.id, mv: randomMove() })) as string | null;
        if (mid) m = must(await db.from('matches').select('*').eq('id', mid).single()) as Match;
        else if (Date.now() - t(q.since) >= TIMING.ghostAfterMs) {
          const g = await pickGhost(u);
          // Take ourselves out of the queue first; if a real opponent claimed us a moment ago, the delete finds nothing.
          const left = g ? (must(await db.from('queue').delete().eq('player', u.id).select('player')) as any[]) : [];
          if (g && !left.length) m = await currentMatch(u.id);
          else if (g) {
            m = must(await db.from('matches').insert({ kind: 'ghost', a: u.id, ghost: g.id, move: isMove(g.move) ? g.move : 'walk', b_ready: true, ready_by: ahead(TIMING.readyTimeoutMs) }).select('*').single()) as Match;
            await db.from('players').update({ last_ghost: g.id }).eq('id', u.id);
          } else out.queue = { since: t(q.since), ghosts: false };
        } else out.queue = { since: t(q.since), ghostInMs: TIMING.ghostAfterMs - (Date.now() - t(q.since)) };
      } else {
        const c = (must(await db.from('challenges').update({ last_seen: new Date().toISOString() }).eq('host', u.id).select('code')) as any[])[0];
        if (c) out.challenge = { code: c.code };
        else { // not queued and no challenge: we may have been paired a moment after the first look
          const again = await currentMatch(u.id);
          if (again && again.id !== m?.id) m = again;
        }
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
      deadline: new Date(goAt + matchMs(m)).toISOString() })
      .eq('id', m.id).eq('state', 'connecting').eq('a_ready', true).eq('b_ready', true));
    return { ok: true };
  },
  'POST match/submit': async ({ req, body }) => {
    const u = (await me(req))!;
    const m = await activeMatch(u.id);
    if (!m || m.id !== body?.matchId || m.state !== 'live') return { ok: false };
    const s = side(m, u.id);
    const a = analyzeMove(m.move || 'walk', body?.frames);
    // cam: the phone's camera health for this clip (frames tried, empty, model errors, GPU/CPU, speed), so failed reads can be explained
    const cam = body?.cam && typeof body.cam === 'object' && !Array.isArray(body.cam)
      ? Object.fromEntries(Object.entries(body.cam).slice(0, 12).map(([k, v]) => [k.slice(0, 12), typeof v === 'number' && Number.isFinite(v) ? v : String(v).slice(0, 80)])) : null;
    const sub = a.ok ? { ...a, cam } : { ok: false, code: a.code, reason: a.reason, diag: { ...a.diag, cam } };
    const upd = must(await db.from('matches').update({ [`${s}_sub`]: sub }).eq('id', m.id).eq('state', 'live').is(`${s}_sub`, null).select('*')) as Match[];
    if (!upd.length) return { ok: false };
    keepClip(m.move || 'walk', a, cam, body?.frames);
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

  // --- admin ---
  'GET admin/stats': async ({ req }) => { await admin(req); return must(await db.rpc('goata_stats', { detail: true })); },
  'GET admin/metrics': async ({ req }) => {
    await admin(req);
    const days = Number(new URL(req.url).searchParams.get('days')) || 7;
    const [m, rating] = await Promise.all([db.rpc('goata_metrics', { days }), db.rpc('goata_rate_metrics', { days })]);
    if (rating.error) console.error('rate metrics', rating.error);
    return { ...(must(m) as object), rating: rating.data ?? {} };
  },
  'GET admin/ghosts': async ({ req }) => {
    await admin(req);
    const gs = must(await db.from('ghosts').select('id,label,elo,final,result,active,created,video_path,move').eq('active', true).order('created', { ascending: false })) as any[];
    return { ghosts: gs.map(g => ({ id: g.id, label: g.label, move: g.move, elo: g.elo, final: g.final, tier: g.result?.tier, created: g.created, videoUrl: ghostUrl(g.video_path) })) };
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
    if (!isMove(body?.move)) fail(400, 'Pick which movement this video shows.');
    const a = analyzeMove(body.move, body?.frames);
    if (!a.ok) fail(422, a.reason);
    const maxS = MOVES[body.move as keyof typeof MOVES].recordMs / 1000 + 4; // players watch the ghost for one turn
    if ((a.stats.durationS ?? 0) > maxS) fail(422, `Trim the video to about ${maxS - 4} seconds of the movement. It plays during one turn.`);
    if (a.confidence < GHOST_MIN_CONFIDENCE) fail(422, 'Too much of your body was out of frame in that video. Film head to feet, 3–4 m back.');
    const final = finalScore(a.score, null, a.confidence);
    const elo = ghostElo(final);
    const label = String(body?.label || '').trim().slice(0, 24) || 'GOATA ghost';
    const g = must(await db.from('ghosts').insert({ label, video_path: path, elo, final, move: body.move,
      result: { formScore: a.score, confidence: a.confidence, tier: a.tier, metrics: a.metrics, ...coachNotes(a) } }).select('*').single()) as any;
    return { ghost: { id: g.id, label, move: body.move, elo, final, tier: a.tier, videoUrl: ghostUrl(path) } };
  },
  'GET admin/clips': async ({ req }) => {
    await admin(req);
    await sweepDonated();
    const rows = must(await db.from('donated').select('id,move,path,final,label,result').eq('state', 'waiting').order('created', { ascending: true }).limit(60)) as any[];
    if (!rows.length) return { clips: [] };
    const urls = must(await db.storage.from(DONATED).createSignedUrls(rows.map(r => r.path), 3600)) as any[];
    return { clips: rows.map((r, i) => ({ id: r.id, move: r.move, final: r.final, label: r.label, tier: r.result?.tier, videoUrl: urls[i]?.signedUrl })).filter(r => r.videoUrl) };
  },
  'POST admin/clips/:id': async ({ req, parts }) => {
    await admin(req);
    if (!isId(parts[2])) fail(404, 'That clip is gone.');
    const c = must(await db.from('donated').select('*').eq('id', parts[2]).eq('state', 'waiting').maybeSingle()) as any;
    if (!c) fail(404, 'That clip is gone.');
    const { error } = await db.storage.from(DONATED).copy(c.path, c.path, { destinationBucket: BUCKET });
    if (error && !/exist/i.test(error.message)) throw error; // already copied by an earlier try: carry on
    const g = must(await db.from('ghosts').insert({ label: c.label, video_path: c.path, elo: ghostElo(c.final), final: c.final, move: c.move, result: c.result, active: false }).select('id').single()) as any;
    // only one approval can win, and none can win once the sender has asked for removal
    const mine = must(await db.from('donated').update({ state: 'ghost', ghost: g.id }).eq('id', c.id).eq('state', 'waiting').select('id')) as any[];
    if (!mine.length) {
      await db.from('ghosts').delete().eq('id', g.id);
      const now = must(await db.from('donated').select('state').eq('id', c.id).maybeSingle()) as any;
      if (now?.state !== 'ghost') await db.storage.from(BUCKET).remove([c.path]); // withdrawn: leave no copy behind
      fail(409, 'That clip was just changed. Reload the page.');
    }
    must(await db.from('ghosts').update({ active: true }).eq('id', g.id).neq('label', REMOVED)); // withdrawn since: stays off
    await db.storage.from(DONATED).remove([c.path]);
    return { ok: true };
  },
  'DELETE admin/clips/:id': async ({ req, parts }) => {
    await admin(req);
    if (!isId(parts[2])) fail(404, 'That clip is gone.');
    await dropDonated(donatedIds(must(await db.from('donated').select('id').eq('id', parts[2]).neq('state', 'ghost'))));
    return { ok: true };
  },
  'DELETE admin/ghosts/:id': async ({ req, parts }) => {
    await admin(req);
    must(await db.from('ghosts').update({ active: false }).eq('id', parts[2]));
    return { ok: true };
  },
};
async function admin(req: Request) { const u = (await me(req))!; if (!u.is_admin) fail(403, 'Admins only.'); return u; }

async function recentMatches(pid: string) {
  const rows = must(await db.from('matches').select('id,kind,move,a,b,ghost,a_score,b_score,winner,a_delta,b_delta,created')
    .or(`a.eq.${pid},b.eq.${pid}`).eq('state', 'done').order('created', { ascending: false }).limit(15)) as Match[];
  const ids = [...new Set(rows.flatMap(r => [r.a, r.b]).filter(Boolean))], gids = [...new Set(rows.map(r => r.ghost).filter(Boolean))];
  const ps = ids.length ? (must(await db.from('players').select('id,handle').in('id', ids)) as any[]) : [];
  const gs = gids.length ? (must(await db.from('ghosts').select('id,label').in('id', gids)) as any[]) : [];
  const name = new Map([...ps.map(p => [p.id, p.handle]), ...gs.map(g => [g.id, g.label])]);
  return rows.map(r => ({ ...r, judge: r.kind === 'ghost' ? 'ghost' : r.kind, b: r.b || r.ghost, a_handle: name.get(r.a), b_handle: name.get(r.b || r.ghost) }));
}

/** { move: { best, at, match } } for one account. */
async function logbook(pid: string) {
  const rows = must(await db.from('logbook').select('move,best,at,match').eq('player', pid)) as any[];
  return Object.fromEntries(rows.filter(r => isMove(r.move)).map(r => [r.move, { best: Math.round(r.best * 10) / 10, at: r.at, match: r.match }]));
}
/** An account's saved ratings, best first. */
async function ratingsOf(pid: string) {
  const r = await db.from('ratings').select('total,moves,created').eq('player', pid).order('total', { ascending: false }).limit(20);
  if (r.error) { console.error('ratings', r.error); return []; }
  return r.data as { total: number; moves: Record<string, { final: number; tier: string }>; created: string }[];
}
const ratingBoard = () => cached('ratings', 15_000, async () => must(await db.rpc('goata_ratings')) as { id: string; handle: string; total: number; at: string }[]);
const boards = () => cached('boards', 15_000, async () => must(await db.rpc('goata_boards')) as { logbook: any[]; moves: Record<string, any[]> });
const publicStats = () => cached('stats', 10_000, async () => must(await db.rpc('goata_stats', { detail: false })));
const ladder = () => cached('ladder', 15_000, async () => (must(await db.from('players').select('*').eq('is_guest', false).gt('games', 0)
  .order('elo', { ascending: false }).order('wins', { ascending: false }).limit(100)) as Player[]).map(shown));

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/(functions\/v1\/)?api\/?/, '').split('/').filter(Boolean);
  const key = `${req.method} ${parts.join('/')}`;
  const handler = routes[key] || (parts.length === 3 && routes[`${req.method} ${parts[0]}/${parts[1]}/:id`]) || (parts.length === 2 && routes[`${req.method} ${parts[0]}/:id`]);
  if (!handler) return json({ error: 'Not found' }, 404);
  try {
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
    const tok = req.headers.get('x-goata-token');
    if (tok ? !throttle(`t:${tok}`, 40) : !throttle(`i:${ip}`, 150)) return json({ error: 'Too many requests. Slow down a little.' }, 429);
    return json(await handler({ req, body, parts, ip }));
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(key, e);
    return json({ error: 'Server error.' }, 500);
  }
});
