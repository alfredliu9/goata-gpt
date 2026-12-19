// Re-encode a ghost walk small before upload. Players only see it in a small arena tile, and every ghost
// battle downloads it, so a 25 MB phone clip becomes ~1–2 MB (640px long side, ~0.7 Mbps, no audio).
// Plays the clip once in real time (≤20s). The copy is always silent, so it's kept even if it isn't smaller.
// Falls back to the original file only if the browser can't record (ghost playback is muted either way).
const TYPES = ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

export async function shrinkVideo(file, { longSide = 640, kbps = 700, maxS = 20, onProgress } = {}) {
  const type = globalThis.MediaRecorder && TYPES.find(t => MediaRecorder.isTypeSupported(t));
  if (!type || !HTMLCanvasElement.prototype.captureStream) return file;
  const url = URL.createObjectURL(file);
  try {
    const v = Object.assign(document.createElement('video'), { muted: true, playsInline: true, src: url });
    await new Promise((ok, bad) => { v.onloadeddata = ok; v.onerror = () => bad(new Error('Could not read that video file.')); });
    const k = Math.min(1, longSide / Math.max(v.videoWidth, v.videoHeight));
    const cv = document.createElement('canvas');
    cv.width = Math.round((v.videoWidth * k) / 2) * 2; cv.height = Math.round((v.videoHeight * k) / 2) * 2;
    const ctx = cv.getContext('2d');
    const rec = new MediaRecorder(cv.captureStream(30), { mimeType: type, videoBitsPerSecond: kbps * 1000 });
    const chunks = [];
    rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    const stopped = new Promise(r => (rec.onstop = r));
    const end = Math.min(v.duration || maxS, maxS);
    ctx.drawImage(v, 0, 0, cv.width, cv.height);
    rec.start(250);
    await v.play();
    await new Promise(done => {
      const draw = () => {
        ctx.drawImage(v, 0, 0, cv.width, cv.height);
        onProgress?.(Math.min(1, v.currentTime / end));
        if (v.ended || v.currentTime >= end) return done();
        v.requestVideoFrameCallback ? v.requestVideoFrameCallback(draw) : requestAnimationFrame(draw);
      };
      draw();
      v.onended = done;
    });
    v.pause(); rec.stop(); await stopped;
    const mime = type.split(';')[0];
    const out = new Blob(chunks, { type: mime });
    if (!out.size) return file;
    return new File([out], `ghost.${mime === 'video/mp4' ? 'mp4' : 'webm'}`, { type: mime });
  } catch { return file; } finally { URL.revokeObjectURL(url); }
}
