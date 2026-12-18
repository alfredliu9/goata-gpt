# GOATA GPT

Ranked 1v1 **GOATA-offs**: get matched with a stranger, both walk away from the camera and back (16 s), and the more textbook GOATA walk takes the ELO. Judged by **GOATA GPT**: fixed, rule-based pose scoring. No paid AI, no API keys.

## Run

```powershell
npm install
copy .env.example .env   # optional: port, DB path, timings
npm start                # http://localhost:3000
npm test                 # engine + full-match simulation tests
```

Camera access needs `localhost` or HTTPS; for real matches between two machines, deploy behind HTTPS (and add a TURN server — STUN-only WebRTC fails on some networks).

## How it works

```
browser                                   server
──────────────────────────────            ───────────────────────────────────────────
webcam → MediaPipe Pose (on device)       Socket.IO matchmaking + WebRTC signalling
  ├ skeleton overlay + framing meter      match:go → synced 4s countdown + 16s walk
  ├ 33 world landmarks @20fps  ─────────► analyzeGait()  (shared/analysis.js, server = source of truth)
                                          final = rule score × framing confidence
                                          ELO (K=40 provisional / 24) → SQLite → match:result
```

Raw video never leaves the device — only landmark numbers.

**12 rules, weighted by what GOATA raters actually mark** (`shared/analysis.js` → `PILLARS`; researched from TikTok GOATA rating videos, Dec 2026): Ankle Bone High 20, Feet Straight/slightly in 18, Knee Over Pinky Toe 16, Heel Turns Away (no heel flick) 14, Column Shift 10, Feet Close 8, Spine Stacked 8, and four tie-breakers (pelvis, hip drive, arms, stride) at 6 combined. Thresholds are still estimates until checked against rated clips. "Heel hovers" and "feet land under you" can't be seen reliably from a front/back phone view, so they aren't scored.

**UI**: deep-navy "stadium jumbotron" system (blue #4E7AFC from the logo, amber #FFB21E secondary, Doto LED numerals, Unbounded headlines, no gradients). `public/jumbotron.js` renders the home hero: each athlete photo appears as an LED dot-matrix, a scan line resolves it to HD, and the HUD locks on using real MediaPipe landmarks precomputed into `public/athletes/manifest.json`. `public/hud.js` is the body-scan overlay shared with the live arena. `public/fx.js` handles Lenis smooth scroll, reveals, split text and the pixel-block page transition. Pages: home, Arena, Ranked (ELO explainer + calculator), Ladder, Guide.

**Photos** (Wikimedia Commons; credited on the hero board): Usain Bolt by Fernando Frazão / Agência Brasil (CC BY 3.0 BR); Serena Williams by Edwin Martinez (CC BY 2.0); Kobe Bryant by Keith Allison (CC BY-SA 3.0); Roger Federer by Giumilan (public domain); Tom Brady by All-Pro Reels (CC BY-SA 2.0). Photos are resized to WebP only; overlays are drawn on a separate canvas. These athletes are shown as examples GOATA coaches cite, not as endorsers. Before a public launch, get legal sign-off on using their likenesses.


## Layout

| Path | What |
|---|---|
| `shared/analysis.js` | Gait engine: sanitising, 10 pillar metrics, scoring bands, coaching fallback |
| `shared/ranks.js` | ELO + 8-rank ladder (Couch Shuffler → GOATA GOAT) |
| `server/arena.js` | Matchmaking, match lifecycle, forfeits, judging, ELO settlement |
| `server/db.js` | SQLite (built-in `node:sqlite`): users, matches, solo reads |
| `public/` | SPA: Arena, Solo Read (record or upload), Ladder, Guide, Profile |

## Playing with few people (cold start)

- **Ghost battles**: every clearly-seen scored walk is kept (numbers only, newest 3 per player). If nobody else queues within `GHOST_AFTER_MS` (15 s), you battle the ghost of the closest-rated real player. Only your rating moves; the ghost's owner is never penalised while offline. Before the first real match there are no ghosts, so you'll just wait.
- **Challenge links**: "Challenge a friend" gives a one-time link (`#/arena?c=CODE`). Friend matches are unrated so friends can't farm rating.

## Launch checklist

1. **Host it** on anything that runs a Docker container with a persistent disk (Render, Fly.io, Railway, a VPS). Mount a volume at `/data` (the SQLite DB lives there). Run exactly **one** instance: matchmaking is in memory.
2. **HTTPS is required**: browsers only allow the camera on HTTPS. Managed hosts give you this automatically.
3. Set `TRUST_PROXY=1` behind the host's proxy.
4. **TURN**: create a Cloudflare TURN key and set `CF_TURN_KEY_ID` + `CF_TURN_API_TOKEN` (1,000 GB/month free). Without it, some players on school/work Wi-Fi can't see each other's video.
5. **Moderation**: live video is peer-to-peer and not recorded. Players can hide an opponent's video and report them; reports are stored in the `reports` table and logged as `[report]`. Check them regularly, and add terms of use + a minimum age before launch.
6. Back up `/data/goata.db` (it holds accounts and ratings).

```powershell
docker build -t goata-gpt .
docker run -p 3000:3000 -v goata-data:/data goata-gpt
```

## Known gaps

- **Scores are computed from body points the player's browser sends.** A determined cheater could send fake points. Fine for a beta; before prizes or serious stakes, add server-side checks (e.g. replay plausibility, random prompted gestures).
- Rule thresholds are estimates; calibrate against real rated clips.
- Accounts are key-based (no passwords/OAuth yet); one in-memory queue with no rating-range matching yet.
