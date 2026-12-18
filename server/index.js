import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';

try { process.loadEnvFile(); } catch { /* no .env — fine */ }

const { createUser, userByToken, publicUser, leaderboard, recentMatches, userById, saveSolo, saveReport, ghostPlayers } = await import('./db.js');
const { attachArena, TIMING } = await import('./arena.js');
const { analyzeGait, coachNotes, finalScore } = await import('../shared/analysis.js');

const root = p => fileURLToPath(new URL(p, import.meta.url));
const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY);
app.use(express.json({ limit: '6mb' }));
app.use(express.static(root('../public')));
app.use('/shared', express.static(root('../shared')));

const bearer = req => (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
const auth = (req, res, next) => {
  const u = userByToken(bearer(req));
  if (!u) return res.status(401).json({ error: 'Sign in first.' });
  req.user = u; next();
};
// Tiny fixed-window limiter (per key).
const hits = new Map();
setInterval(() => { const now = Date.now(); for (const [k, t] of hits) if (t <= now) hits.delete(k); }, 60_000).unref();
const limited = (key, ms) => { const now = Date.now(); if ((hits.get(key) || 0) > now) return true; hits.set(key, now + ms); return false; };

app.get('/api/config', (_req, res) => res.json({ timing: TIMING, ghosts: ghostPlayers() }));
app.get('/healthz', (_req, res) => res.json({ ok: true }));

// WebRTC servers. STUN is free but fails on some networks (school/work Wi-Fi, some mobile carriers); a TURN relay fixes that.
// Either Cloudflare TURN (CF_TURN_KEY_ID + CF_TURN_API_TOKEN, short-lived credentials) or any TURN server (TURN_URLS etc.).
const STUN = [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }];
async function iceServers() {
  const { CF_TURN_KEY_ID: id, CF_TURN_API_TOKEN: token, TURN_URLS, TURN_USERNAME, TURN_CREDENTIAL } = process.env;
  if (id && token) {
    try {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials/generate-ice-servers`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ttl: 3600 }), signal: AbortSignal.timeout(5000) });
      const j = await r.json();
      const list = Array.isArray(j.iceServers) ? j.iceServers : j.iceServers ? [j.iceServers] : [];
      if (r.ok && list.length) return list;
      console.warn(`[ice] Cloudflare TURN returned ${r.status}`);
    } catch (e) { console.warn(`[ice] Cloudflare TURN failed: ${e.message}`); }
  }
  if (TURN_URLS) return [...STUN, { urls: TURN_URLS.split(',').map(u => u.trim()), username: TURN_USERNAME, credential: TURN_CREDENTIAL }];
  return STUN;
}
app.get('/api/ice', auth, async (_req, res) => res.json({ iceServers: await iceServers() }));

app.post('/api/users', (req, res) => {
  const handle = String(req.body?.handle || '').trim();
  if (!/^[A-Za-z0-9_.-]{3,20}$/.test(handle)) return res.status(400).json({ error: 'Handle: 3–20 letters, numbers, _ . -' });
  if (limited(`signup:${req.ip}`, Number(process.env.SIGNUP_COOLDOWN_MS ?? 3000))) return res.status(429).json({ error: 'Slow down.' });
  try { res.status(201).json(createUser(handle)); }
  catch { res.status(409).json({ error: 'That handle is taken.' }); }
});
app.get('/api/me', auth, (req, res) => res.json({ user: publicUser(req.user), matches: recentMatches(req.user.id) }));
app.get('/api/leaderboard', (_req, res) => res.json({ users: leaderboard(100) }));
app.get('/api/users/:id', (req, res) => {
  const u = userById(req.params.id);
  if (!u) return res.status(404).json({ error: 'Not found' });
  res.json({ user: publicUser(u), matches: recentMatches(u.id) });
});

// Report a player (live video is peer-to-peer, so reports are the moderation signal). Stored for review.
app.post('/api/report', auth, (req, res) => {
  const reported = String(req.body?.userId || '');
  if (!userById(reported) || reported === req.user.id) return res.status(400).json({ error: 'Unknown player.' });
  if (!saveReport(req.user.id, reported, req.body?.matchId, req.body?.reason)) return res.status(429).json({ error: 'Too many reports. Try later.' });
  console.warn(`[report] ${req.user.handle} reported ${userById(reported).handle}: ${String(req.body?.reason || '').slice(0, 120)}`);
  res.json({ ok: true });
});

// Solo analysis: pose-metric engine only, no rating change.
app.post('/api/analyze', auth, async (req, res) => {
  if (limited(`solo:${req.user.id}`, Number(process.env.SOLO_COOLDOWN_MS || 20000))) return res.status(429).json({ error: 'One analysis every 20s — walk it off.' });
  const analysis = analyzeGait(req.body?.frames);
  if (!analysis.ok) return res.status(422).json({ error: analysis.reason });
  const ai = null, judgeName = 'metrics', summary = null;
  const final = finalScore(analysis.score, ai?.score, analysis.confidence);
  saveSolo(req.user.id, final);
  res.json({ judge: judgeName, summary, final, formScore: analysis.score, astraScore: ai?.score ?? null,
    confidence: analysis.confidence, tier: analysis.tier, metrics: analysis.metrics, stats: analysis.stats, ...(ai || coachNotes(analysis)) });
});

const server = createServer(app);
const io = new Server(server, { maxHttpBufferSize: 6e6 });
io.use((sock, next) => {
  const u = userByToken(sock.handshake.auth?.token);
  if (!u) return next(new Error('unauthorized'));
  sock.data.user = { id: u.id, handle: u.handle };
  next();
});
attachArena(io);

const PORT = Number(process.env.PORT || 3000);
server.listen(PORT, () => console.log(`GOATA GPT on http://localhost:${PORT}  (judge: rule-based pose scoring, no paid AI)`));
export { server, io };
