# GOATA GPT

Ranked 1v1 **GOATA-offs**: get matched with a stranger, get the same random GOATA movement (walk, jumping jacks, vertical jumps, squats, single-leg balance, high-knee march, calf raises or reverse lunges), take turns doing it, and the more textbook GOATA takes the ELO. Accounts keep a **log book** of their best score in every movement, with its own ladder. Judged by **GOATA GPT**: fixed, rule-based pose scoring. No paid AI, no API keys.

## Where it runs

- **Website**: Vercel (static files from `public/` + `shared/`, built by `scripts/build.mjs`). Deploys on every push to `main`.
- **Backend**: Supabase project `goata-gpt`. One Edge Function, `supabase/functions/api`, handles accounts, the ladder, matchmaking, friend 1v1s, ghost battles, video-call signalling, judging and ratings. Postgres holds the data, Storage holds ghost videos. Every table is locked (RLS on, no policies), so only the function can touch it.
- **Cost**: Vercel Hobby + Supabase Free = $0 to start. No paid AI.

## Run locally

```powershell
npm run dev      # http://localhost:3000, talks to the live Supabase backend
npm test         # scoring engine tests + check that the server's rules match shared/
npm run smoke    # live end-to-end match test against the deployed backend (makes two guests; they stay out of the ladder)
node scripts/load.mjs 100 2 ids.json   # load test: 100 guests play 2 ranked battles each at real phone timing; writes guest ids to delete afterwards
```

After editing `shared/analysis.js` or `shared/ranks.js`, run `npm run sync-shared` and redeploy the `api` function, or the server will judge with the old rules (`npm test` fails until they match).

## How it works

```
browser                                    Supabase Edge Function (api)
──────────────────────────────             ──────────────────────────────────────────────
webcam → MediaPipe Pose (on device)        POST /sync (polled ~1.5 s): queue pairing, ghost fallback,
  ├ skeleton overlay + framing meter         friend challenges, match state, WebRTC signalling inbox
  ├ 33 world landmarks @20fps  ──────────► analyzeGait() (same file as shared/analysis.js)
  └ WebRTC video ◄──► opponent (P2P)       final = rule score × framing confidence → ELO → Postgres
```

Raw camera video never leaves the device: only landmark numbers go to the server. The opponent's live video goes peer to peer.

**Match types**
- **Ranked**: random opponent. Rated.
- **Movements**: the catalog and every scoring rule live in `shared/moves.js` (the walk's rules are in `shared/analysis.js`). `npm test` checks that good synthetic clips score high, sloppy ones low, and standing still is rejected, for every movement.
- **Ghost battle**: if nobody else queues within 15 s, you battle a pre-recorded clip of one movement. Only your rating moves. Ghost videos are uploaded by the admin on `#/admin` (pick which movement the video shows); each is scored once on upload and gets a rating from its score.
- **Friend 1v1**: "Challenge a friend" gives a 6-character code and link. Unrated, so friends can't farm rating.

**12 rules, weighted by what GOATA raters actually mark** (`shared/analysis.js` → `PILLARS`; researched from TikTok GOATA rating videos, Dec 2026): Ankle Bone High 20, Feet Straight/slightly in 18, Knee Over Pinky Toe 16, Heel Turns Away (no heel flick) 14, Column Shift 10, Feet Close 8, Spine Stacked 8, and four tie-breakers (pelvis, hip drive, arms, stride) at 6 combined. Thresholds are still estimates until checked against rated clips. "Heel hovers" and "feet land under you" can't be seen reliably from a front/back phone view, so they aren't scored.

**UI**: deep-navy "stadium jumbotron" system (blue #4E7AFC from the logo, amber #FFB21E secondary, Doto LED numerals, Unbounded headlines, no gradients). `public/jumbotron.js` renders the home hero: each athlete photo appears as an LED dot-matrix, a scan line resolves it to HD, and the HUD locks on using real MediaPipe landmarks precomputed into `public/athletes/manifest.json`. `public/hud.js` is the body-scan overlay shared with the live arena. `public/fx.js` handles Lenis smooth scroll, reveals, split text and the pixel-block page transition. Pages: home, Arena, Ranked (ELO explainer + calculator), Ladder, Guide.

**Photos** (Wikimedia Commons; credited on the hero board): Usain Bolt by Fernando Frazão / Agência Brasil (CC BY 3.0 BR); Serena Williams by Edwin Martinez (CC BY 2.0); Kobe Bryant by Keith Allison (CC BY-SA 3.0); Roger Federer by Giumilan (public domain); Tom Brady by All-Pro Reels (CC BY-SA 2.0). Photos are resized to WebP only; overlays are drawn on a separate canvas. These athletes are shown as examples GOATA coaches cite, not as endorsers. Before a public launch, get legal sign-off on using their likenesses.


## Admin

Admins see "Manage ghost videos" on their profile. To make an account admin, run in the Supabase SQL editor:

```sql
update players set is_admin = true where lower(handle) = lower('YOUR_HANDLE');
```

Reports land in the `reports` table.

## Known gaps

- **Scores come from body points the player's browser sends.** A determined cheater could send fake points. Fine for a beta; add server-side checks before prizes.
- Rule thresholds are estimates; calibrate against real rated clips.
- No TURN relay yet: some players on school or work Wi-Fi won't see each other's video. Add Cloudflare TURN keys as Supabase function secrets (`CF_TURN_KEY_ID`, `CF_TURN_API_TOKEN`) to fix.
- Accounts are key-based (no password or Google sign-in yet). Clearing browser data loses the account unless the player saved their key.
