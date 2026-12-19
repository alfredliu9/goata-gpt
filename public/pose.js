// In-browser pose tracking (MediaPipe Pose Landmarker). Only landmark numbers
// ever leave the device — never the raw video.
import { BodyHUD } from './hud.js';
const VER = '0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';
const r3 = v => Math.round(v * 1000) / 1000;
const LITE = matchMedia('(pointer: coarse)').matches; // phones: skip the GPU-heavy glow on the camera overlay

let landmarkerP, lastTs = 0;
const nextTs = () => (lastTs = Math.max(lastTs + 1, performance.now()));

export function loadPose() {
  return (landmarkerP ??= (async () => {
    const { FilesetResolver, PoseLandmarker } = await import(`https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VER}/vision_bundle.mjs`);
    const files = await FilesetResolver.forVisionTasks(`https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VER}/wasm`);
    const opts = delegate => ({ baseOptions: { modelAssetPath: MODEL, delegate }, runningMode: 'VIDEO', numPoses: 1,
      minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
    try { return await PoseLandmarker.createFromOptions(files, opts('GPU')); }
    catch { return PoseLandmarker.createFromOptions(files, opts('CPU')); }
  })());
}

function toFrame(res, t) {
  const w = res.worldLandmarks?.[0], n = res.landmarks?.[0];
  if (!w || !n) return null;
  const y = (a, b) => r3((n[a].y + n[b].y) / 2);
  // g = hip, ankle and shoulder height in the picture: world landmarks are centred on the hips, so this is the only way to see a jump
  return { t: Math.round(t), w: w.map((p, i) => [r3(p.x), r3(p.y), r3(p.z), r3(n[i].visibility ?? 0)]), g: [y(23, 24), y(27, 28), y(11, 12)] };
}

function grab(video, width = 320) {
  const c = document.createElement('canvas');
  c.width = width; c.height = Math.round((video.videoHeight / video.videoWidth) * width) || 240;
  c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.6);
}

/** Live tracker on a <video>: draws the skeleton continuously, records on demand. */
export class Tracker {
  constructor(video, canvas, { mirror = true, fps = 20 } = {}) {
    Object.assign(this, { video, canvas, mirror, minGap: 1000 / fps, rec: null, visible: 0, running: false, last: null });
    this.hud = new BodyHUD(canvas, { mirror });
  }
  async start() {
    this.lm = await loadPose();
    this.running = true;
    let last = 0;
    const loop = () => {
      if (!this.running) return;
      const now = performance.now();
      if (this.video.readyState >= 2 && now - last >= this.minGap) {
        last = now;
        if (this.canvas.width !== this.video.videoWidth) { this.canvas.width = this.video.videoWidth; this.canvas.height = this.video.videoHeight; }
        const d0 = performance.now();
        const res = this.lm.detectForVideo(this.video, nextTs());
        this.detMs = (this.detMs ?? 30) * 0.9 + (performance.now() - d0) * 0.1; // how long the body model takes on this device
        this.hud.lite = LITE || this.detMs > 45;
        const n = res.landmarks?.[0];
        this.last = n || null;
        this.visible = n ? [11, 12, 23, 24, 25, 26, 27, 28].filter(i => (n[i].visibility ?? 0) > 0.5).length / 8 : 0;
        if (this.rec) {
          const t = now - this.rec.t0, f = toFrame(res, t);
          if (f) this.rec.frames.push(f);
          if (this.rec.keyAt.length && t >= this.rec.keyAt[0]) { this.rec.keyAt.shift(); this.rec.keyframes.push(grab(this.video)); }
          if (t >= this.rec.dur) { const r = this.rec; this.rec = null; r.resolve({ frames: r.frames, keyframes: r.keyframes }); }
        }
      }
      this.hud.draw(this.last, now); // HUD animates every frame, between detections too
      this.raf = requestAnimationFrame(loop);
    };
    loop();
  }
  record(durationMs, keyframes = 4) {
    this.rec?.resolve({ frames: [], keyframes: [] }); // never strand an earlier recording
    return new Promise(resolve => {
      // fallback deadline if rAF stalls (background tab)
      setTimeout(() => { if (this.rec?.resolve === done) { const r = this.rec; this.rec = null; done({ frames: r.frames, keyframes: r.keyframes }); } }, durationMs + 1500);
      const done = resolve;
      this.rec = { t0: performance.now(), dur: durationMs, frames: [], keyframes: [], resolve,
        keyAt: Array.from({ length: keyframes }, (_, i) => ((i + 0.5) * durationMs) / keyframes) };
    });
  }
  stop() { this.running = false; cancelAnimationFrame(this.raf); this.canvas.getContext('2d').clearRect(0, 0, this.canvas.width, this.canvas.height); }
}

/** Offline analysis of an uploaded clip: deterministic frame stepping at `fps`. */
export async function trackFile(file, { fps = 15, maxS = 20, keyframes = 6, onProgress } = {}) {
  const lm = await loadPose();
  const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, src: URL.createObjectURL(file) });
  await new Promise((ok, bad) => { video.onloadeddata = ok; video.onerror = () => bad(new Error('Could not read that video file.')); });
  const dur = Math.min(video.duration || 0, maxS), frames = [], keys = [];
  const keyAt = Array.from({ length: keyframes }, (_, i) => ((i + 0.5) * dur) / keyframes);
  for (let t = 0; t < dur; t += 1 / fps) {
    video.currentTime = t;
    await new Promise(r => (video.onseeked = r));
    const f = toFrame(lm.detectForVideo(video, nextTs()), t * 1000);
    if (f) frames.push(f);
    if (keyAt.length && t >= keyAt[0]) { keyAt.shift(); keys.push(grab(video)); }
    onProgress?.(t / dur);
  }
  URL.revokeObjectURL(video.src);
  return { frames, keyframes: keys };
}
