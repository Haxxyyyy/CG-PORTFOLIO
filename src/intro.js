const TAU = Math.PI * 2;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (t) => {
  const v = clamp(t, 0, 1);
  return v * v * (3 - 2 * v);
};
const easeInOutSine = (t) => -(Math.cos(Math.PI * clamp(t, 0, 1)) - 1) / 2;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Precomputed rgba swatch table so the animation loop builds zero strings.
const PALETTE = [
  'rgba(186, 162, 112, ', // 0: muted bronze-gold
  'rgba(72, 134, 122, ',  // 1: muted peacock teal
  'rgba(130, 160, 128, ', // 2: soft sage haze
  'rgba(222, 224, 210, ', // 3: dim mist highlight
];
const STEPS = 20;
const SWATCH = PALETTE.map((base) =>
  Array.from({ length: STEPS + 1 }, (_, step) => `${base}${(step / STEPS).toFixed(3)})`),
);
const swatch = (colorIndex, alpha) =>
  SWATCH[colorIndex][Math.min(STEPS, Math.max(0, Math.round(alpha * STEPS)))];

// Fallback procedural feather drawn once onto an offscreen canvas if the webp fails to load.
function drawFallbackFeather(canvas) {
  const w = 280;
  const h = 340;
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext('2d');
  if (!c) return;
  const rand = mulberry32(77);
  const cx = w * 0.5;
  const cy = h * 0.48;

  c.save();
  c.translate(cx, cy);
  c.rotate(-0.45);
  // Subtle barbs
  for (let i = 0; i < 64; i += 1) {
    const t = i / 63;
    const y = (t - 0.5) * 260;
    const half = Math.sin(t * Math.PI) * 62;
    if (half < 4) continue;
    for (const side of [-1, 1]) {
      const reach = half * (0.78 + rand() * 0.25);
      c.strokeStyle =
        t < 0.35
          ? `rgba(54, 118, 108, ${(0.22 + rand() * 0.25).toFixed(3)})`
          : `rgba(88, 122, 92, ${(0.18 + rand() * 0.22).toFixed(3)})`;
      c.lineWidth = 1.2 + rand() * 0.8;
      c.beginPath();
      c.moveTo(0, y);
      c.quadraticCurveTo(side * reach * 0.55, y + 8, side * reach, y + 20 + t * 14);
      c.stroke();
    }
  }
  // Rachis
  c.strokeStyle = 'rgba(182, 162, 118, 0.72)';
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(0, 140);
  c.quadraticCurveTo(-8, 0, 2, -128);
  c.stroke();
  // Eye
  const eyeY = -72;
  c.fillStyle = 'rgba(164, 134, 78, 0.78)';
  c.beginPath();
  c.ellipse(0, eyeY, 26, 32, 0, 0, TAU);
  c.fill();
  c.fillStyle = 'rgba(42, 134, 122, 0.85)';
  c.beginPath();
  c.ellipse(0, eyeY + 3, 18, 22, 0, 0, TAU);
  c.fill();
  c.fillStyle = 'rgba(26, 48, 86, 0.9)';
  c.beginPath();
  c.ellipse(0, eyeY + 5, 11, 14, 0, 0, TAU);
  c.fill();
  c.restore();
}

export function initIntro({ reduced, onDone }) {
  const intro = document.getElementById('intro');
  if (!intro) {
    document.documentElement.classList.remove('is-locked');
    document.body.classList.remove('is-locked');
    onDone();
    return;
  }

  const sessionKey = 'cg-intro-seen';
  const unlock = () => {
    document.documentElement.classList.remove('is-locked');
    document.body.classList.remove('is-locked');
  };

  // Reduced motion: show the finished homepage immediately with no intro animation.
  if (reduced) {
    intro.remove();
    unlock();
    onDone();
    return;
  }

  // Show the opening transition at most once per browser session.
  try {
    if (sessionStorage.getItem(sessionKey) === '1') {
      intro.remove();
      unlock();
      onDone();
      return;
    }
  } catch {
    /* storage unavailable: play once */
  }

  const canvas = intro.querySelector('.intro-canvas');
  const ctx = canvas?.getContext('2d') ?? null;
  const track = intro.querySelector('.intro-track i');
  const skip = intro.querySelector('.intro-skip');
  if (!canvas || !ctx) {
    intro.remove();
    unlock();
    onDone();
    return;
  }

  const startAt = performance.now();
  const totalDuration = 3600;
  // Feather image curves from bottom-left to upper-right; rotating clockwise
  // aligns it into a graceful rightward glide with the eyespot leading.
  const BASE_ROT = 0.68;

  let width = 1;
  let height = 1;
  let dpr = 1;
  let small = false;
  let featherSize = 260;

  let hazeGrad = null;
  let revealGrad = null;
  let ambientMotes = [];
  let windBandMotes = [];
  let trail = [];
  let trailCursor = 0;

  // Offscreen canvases for the feather + one-pass sheen highlight.
  const baseFeatherCanvas = document.createElement('canvas');
  const featherCanvas = document.createElement('canvas');
  let featherCtx = featherCanvas.getContext('2d');
  let featherReady = false;
  let featherAspect = 0.82;

  let frame = 0;
  let exiting = false;
  let handedOff = false;
  let failSafeTimer = 0;
  let fallbackTimer = 0;
  let removeTimer = 0;
  let lastEmitAt = -1;
  const cursorRipples = Array.from({ length: 5 }, () => ({ x: 0, y: 0, age: 1, active: false }));
  let cursorRippleIndex = 0;
  let lastCursorRippleAt = -1;

  function bakeFeatherFromImage(img) {
    const maxDim = 380;
    const natW = Math.max(1, img.naturalWidth || 280);
    const natH = Math.max(1, img.naturalHeight || 340);
    featherAspect = natW / natH;
    const bw = featherAspect >= 1 ? maxDim : Math.round(maxDim * featherAspect);
    const bh = featherAspect >= 1 ? Math.round(maxDim / featherAspect) : maxDim;
    baseFeatherCanvas.width = bw;
    baseFeatherCanvas.height = bh;
    featherCanvas.width = bw;
    featherCanvas.height = bh;
    featherCtx = featherCanvas.getContext('2d');

    const bCtx = baseFeatherCanvas.getContext('2d');
    if (!bCtx) return;
    bCtx.clearRect(0, 0, bw, bh);
    // Grade gently into the dark forest-clearing mood so it never feels like a sticker.
    if ('filter' in bCtx) {
      bCtx.filter = 'brightness(0.84) saturate(0.78) contrast(1.06)';
    }
    bCtx.drawImage(img, 0, 0, bw, bh);
    if ('filter' in bCtx) bCtx.filter = 'none';
    // Subtle dark forest-teal veil via source-atop for seamless environmental integration.
    bCtx.globalCompositeOperation = 'source-atop';
    bCtx.fillStyle = 'rgba(10, 28, 22, 0.16)';
    bCtx.fillRect(0, 0, bw, bh);
    bCtx.globalCompositeOperation = 'source-over';
    featherReady = true;
  }

  function bakeFallbackFeather() {
    drawFallbackFeather(baseFeatherCanvas);
    featherAspect = baseFeatherCanvas.width / baseFeatherCanvas.height;
    featherCanvas.width = baseFeatherCanvas.width;
    featherCanvas.height = baseFeatherCanvas.height;
    featherCtx = featherCanvas.getContext('2d');
    featherReady = true;
  }

  const featherImg = new Image();
  featherImg.decoding = 'async';
  featherImg.addEventListener(
    'load',
    () => {
      try {
        bakeFeatherFromImage(featherImg);
      } catch {
        bakeFallbackFeather();
      }
    },
    { once: true },
  );
  featherImg.addEventListener(
    'error',
    () => {
      if (!featherReady) bakeFallbackFeather();
    },
    { once: true },
  );
  featherImg.src = '/assets/peacock-feather.webp';

  function build() {
    small = width < 720;
    featherSize = small
      ? clamp(Math.min(width * 0.52, height * 0.34), 160, 230)
      : clamp(Math.min(width * 0.25, height * 0.42), 230, 330);

    // Precompute faint atmospheric haze centered quietly behind the path.
    hazeGrad = ctx.createRadialGradient(
      width * 0.46,
      height * 0.45,
      Math.min(width, height) * 0.04,
      width * 0.46,
      height * 0.45,
      Math.max(width, height) * 0.62,
    );
    hazeGrad.addColorStop(0, 'rgba(26, 62, 48, 0.24)');
    hazeGrad.addColorStop(0.55, 'rgba(12, 32, 24, 0.12)');
    hazeGrad.addColorStop(1, 'rgba(3, 8, 6, 0)');

    // Precompute Beat-5 reflected dusk water light swelling gently at the pond horizon.
    revealGrad = ctx.createRadialGradient(
      width * 0.46,
      height * 0.88,
      Math.min(width, height) * 0.04,
      width * 0.46,
      height * 0.88,
      Math.max(width, height) * 0.52,
    );
    revealGrad.addColorStop(0, 'rgba(42, 114, 98, 0.26)');
    revealGrad.addColorStop(0.45, 'rgba(24, 68, 56, 0.12)');
    revealGrad.addColorStop(1, 'rgba(3, 8, 6, 0)');

    // Beat 1: dim, slow drifting particles present from the first frame.
    const ambientCount = small ? 20 : 34;
    ambientMotes = Array.from({ length: ambientCount }, (_, index) => {
      const rand = mulberry32(index * 431 + 13);
      const r = rand();
      return {
        x: rand() * width,
        y: rand() * height,
        vx: 4 + rand() * 8,
        vy: -2 + rand() * 4,
        size: 0.9 + rand() * 1.1,
        alpha: 0.08 + rand() * 0.14,
        phase: rand() * TAU,
        color: r < 0.48 ? 2 : r < 0.8 ? 1 : 0,
      };
    });

    // Beat 2: sparse low-contrast particles riding inside the narrow wind band.
    const windCount = small ? 24 : 48;
    windBandMotes = Array.from({ length: windCount }, (_, index) => {
      const rand = mulberry32(index * 613 + 9);
      const r = rand();
      return {
        offset: (rand() - 0.5) * 0.42,
        yOff: (rand() - 0.5) * (small ? 72 : 120),
        amp: 6 + rand() * 16,
        freq: 1.2 + rand() * 1.2,
        phase: rand() * TAU,
        len: 1.4 + (r < 0.3 ? 10 + rand() * 10 : rand() * 3),
        size: 0.8 + rand() * 0.9,
        alpha: 0.08 + rand() * 0.16,
        color: r < 0.42 ? 2 : r < 0.72 ? 1 : r < 0.9 ? 3 : 0,
      };
    });

    // Beat 4: sparse curling wake trail shed softly behind the feather.
    trail = Array.from({ length: small ? 30 : 64 }, () => ({
      active: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      life: 0,
      maxLife: 1,
      size: 1.2,
      color: 2,
      alpha: 0.25,
      ph: 0,
    }));
    trailCursor = 0;
  }

  function layout() {
    width = Math.max(1, intro.clientWidth);
    height = Math.max(1, intro.clientHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    build();
    draw(0, 0);
  }

  function featherPose(p) {
    // Beat 3 window: p = 0.12 .. 0.88 (after 430ms haze beat, exits cleanly before fade completes).
    const rawT = clamp((p - 0.12) / 0.76, 0, 1);
    const t = easeInOutSine(rawT);
    const margin = featherSize * 0.85 + 60;
    const x = lerp(-margin, width + margin, t);
    // Gentle single lift and fall across the upper-middle clearing so the
    // feather frames cleanly above/beside the intro title copy.
    const arc = -Math.sin(t * Math.PI) * height * 0.065;
    const drift = Math.sin(t * TAU) * (small ? 6 : 9);
    const y = height * (small ? 0.44 : 0.42) + arc + drift;
    // Slightly smaller and softer at edges, subtly larger near center.
    const centerBell = Math.sin(t * Math.PI);
    const scale = 0.84 + centerBell * 0.2;
    // Only a few degrees of slow, restrained tilt along the arc — no spinning or wobble.
    const rot = BASE_ROT + Math.cos(t * Math.PI) * -0.095 + Math.sin(t * TAU) * 0.025;
    const alpha = smoothstep(rawT / 0.12) * (1 - smoothstep((rawT - 0.88) / 0.12));
    return { x, y, rot, scale, alpha, rawT, t };
  }

  function emitWake(hx, hy, strength, nowSec) {
    if (!trail.length || strength < 0.12) return;
    if (lastEmitAt >= 0 && nowSec - lastEmitAt < (small ? 0.06 : 0.04)) return;
    lastEmitAt = nowSec;
    const slot = trail[trailCursor];
    trailCursor = (trailCursor + 1) % trail.length;
    slot.active = true;
    slot.x = hx - featherSize * 0.22 + (Math.random() - 0.5) * 26;
    slot.y = hy + (Math.random() - 0.5) * featherSize * 0.22;
    slot.vx = -(18 + Math.random() * 34);
    slot.vy = (Math.random() - 0.55) * 22;
    slot.life = 0;
    slot.maxLife = 0.85 + Math.random() * 0.9;
    slot.size = 1.0 + Math.random() * 1.4;
    const r = Math.random();
    slot.color = r < 0.42 ? 2 : r < 0.72 ? 1 : r < 0.9 ? 0 : 3;
    slot.alpha = 0.18 + Math.random() * 0.18;
    slot.ph = Math.random() * TAU;
  }

  function drawAmbient(p, elapsedSec) {
    // Beat 1: faint haze and dim particles emerge slowly from near-black over ~450ms.
    const emerge = smoothstep(p / 0.14);
    const fadeOut = 1 - smoothstep((p - 0.72) / 0.28);
    const env = emerge * fadeOut;
    if (env <= 0.01) return;

    if (hazeGrad) {
      ctx.globalAlpha = env;
      ctx.fillStyle = hazeGrad;
      ctx.fillRect(0, 0, width, height);
      ctx.globalAlpha = 1;
    }

    for (let i = 0; i < ambientMotes.length; i += 1) {
      const m = ambientMotes[i];
      const x = ((m.x + m.vx * elapsedSec) % (width + 24)) - 12;
      const y = m.y + Math.sin(elapsedSec * 0.55 + m.phase) * 8 + m.vy * elapsedSec * 0.4;
      const twinkle = 0.65 + 0.35 * Math.sin(elapsedSec * 0.9 + m.phase);
      const a = m.alpha * twinkle * env;
      if (a <= 0.01) continue;
      ctx.fillStyle = swatch(m.color, a);
      ctx.fillRect(x, y, m.size, m.size);
    }
  }

  function drawPondLightReveal(p) {
    if (!revealGrad || p < 0.62) return;
    const swell = smoothstep((p - 0.62) / 0.24) * (1 - smoothstep((p - 0.86) / 0.14));
    if (swell <= 0.01) return;
    ctx.globalAlpha = swell;
    ctx.fillStyle = revealGrad;
    ctx.fillRect(0, 0, width, height);
    ctx.globalAlpha = 1;
  }

  function drawWindBand(p, elapsedSec) {
    // Beat 2: soft, narrow wind band entering left and trailing slightly behind the feather.
    const bandEnv = smoothstep((p - 0.08) / 0.16) * (1 - smoothstep((p - 0.72) / 0.26));
    if (bandEnv <= 0.01) return;

    const headX = lerp(-width * 0.15, width * 1.25, easeInOutSine(clamp((p - 0.08) / 0.86, 0, 1)));
    const centerY = height * (small ? 0.44 : 0.42);

    // Two subtle translucent mist ribbons behind the feather.
    ctx.save();
    for (let i = 0; i < 2; i += 1) {
      const ry = centerY + (i === 0 ? -12 : 18);
      const bandWidth = small ? 280 : 520;
      const startX = headX - bandWidth;
      const grad = ctx.createLinearGradient(startX, ry, headX + 80, ry);
      grad.addColorStop(0, 'rgba(110, 152, 134, 0)');
      grad.addColorStop(0.55, swatch(i === 0 ? 1 : 2, 0.095 * bandEnv));
      grad.addColorStop(0.84, swatch(0, 0.06 * bandEnv));
      grad.addColorStop(1, 'rgba(186, 162, 112, 0)');

      ctx.strokeStyle = grad;
      ctx.lineWidth = i === 0 ? (small ? 26 : 44) : small ? 14 : 24;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(startX, ry + 14);
      ctx.bezierCurveTo(
        startX + bandWidth * 0.36,
        ry - 24 + Math.sin(elapsedSec * 0.8 + i) * 8,
        startX + bandWidth * 0.72,
        ry + 18 + Math.cos(elapsedSec * 0.7 + i) * 8,
        headX + 40,
        ry - 8,
      );
      ctx.stroke();
    }
    ctx.restore();

    // Sparse low-contrast wind particles inside the band.
    for (let i = 0; i < windBandMotes.length; i += 1) {
      const m = windBandMotes[i];
      const localX = headX + (m.offset - 0.14) * (small ? 320 : 620);
      if (localX < -40 || localX > width + 40) continue;
      const y = centerY + m.yOff + Math.sin(elapsedSec * m.freq + m.phase) * m.amp;
      const fade = (1 - Math.abs(m.offset) * 1.9) * bandEnv;
      const a = m.alpha * clamp(fade, 0, 1);
      if (a <= 0.01) continue;
      ctx.fillStyle = swatch(m.color, a);
      ctx.fillRect(localX, y, m.len, m.size);
    }
  }

  function drawTrail(dt, elapsedSec, envFade) {
    for (let i = 0; i < trail.length; i += 1) {
      const pt = trail[i];
      if (!pt.active) continue;
      pt.life += dt;
      if (pt.life >= pt.maxLife) {
        pt.active = false;
        continue;
      }
      const k = pt.life / pt.maxLife;
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt + Math.sin(elapsedSec * 1.7 + pt.ph) * 14 * dt;
      const a = pt.alpha * (1 - k) * (1 - k) * envFade;
      if (a <= 0.01) continue;
      ctx.fillStyle = swatch(pt.color, a);
      const s = pt.size * (1 - k * 0.35);
      ctx.fillRect(pt.x, pt.y, s, s);
    }
  }

  function drawHeroFeather(pose) {
    if (!featherReady || !featherCtx || pose.alpha <= 0.01) return;
    const bw = baseFeatherCanvas.width;
    const bh = baseFeatherCanvas.height;

    // Compose feather with ONE soft travelling highlight passing across center (rawT: 0.26..0.74).
    featherCtx.clearRect(0, 0, bw, bh);
    featherCtx.drawImage(baseFeatherCanvas, 0, 0);

    if (pose.rawT > 0.22 && pose.rawT < 0.78) {
      const sheenT = (pose.rawT - 0.22) / 0.56;
      const sheenEnv = Math.sin(sheenT * Math.PI);
      const sx = lerp(-bw * 0.4, bw * 1.4, sheenT);
      const sheenGrad = featherCtx.createLinearGradient(sx - 56, 0, sx + 56, bh * 0.45);
      sheenGrad.addColorStop(0, 'rgba(232, 224, 198, 0)');
      sheenGrad.addColorStop(0.28, `rgba(78, 146, 126, ${(0.12 * sheenEnv).toFixed(3)})`);
      sheenGrad.addColorStop(0.52, `rgba(232, 214, 158, ${(0.24 * sheenEnv).toFixed(3)})`);
      sheenGrad.addColorStop(0.76, `rgba(72, 112, 142, ${(0.1 * sheenEnv).toFixed(3)})`);
      sheenGrad.addColorStop(1, 'rgba(232, 224, 198, 0)');
      featherCtx.globalCompositeOperation = 'source-atop';
      featherCtx.fillStyle = sheenGrad;
      featherCtx.fillRect(0, 0, bw, bh);
      featherCtx.globalCompositeOperation = 'source-over';
    }

    const drawH = featherSize * pose.scale;
    const drawW = drawH * featherAspect;
    ctx.save();
    ctx.globalAlpha = pose.alpha;
    ctx.translate(pose.x, pose.y);
    ctx.rotate(pose.rot);
    ctx.drawImage(featherCanvas, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  }

  function drawCursorRipples(dt) {
    for (const ripple of cursorRipples) {
      if (!ripple.active) continue;
      ripple.age += dt;
      if (ripple.age >= 0.9) {
        ripple.active = false;
        continue;
      }
      const progress = ripple.age / 0.9;
      const radius = 4 + progress * (small ? 32 : 48);
      ctx.beginPath();
      ctx.arc(ripple.x, ripple.y, radius, 0, TAU);
      ctx.strokeStyle = swatch(progress < 0.55 ? 0 : 1, (1 - progress) * 0.2);
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  function onPointerMove(event) {
    const rect = intro.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (lastCursorRippleAt >= 0 && event.timeStamp - lastCursorRippleAt < 110) return;
    lastCursorRippleAt = event.timeStamp;
    const ripple = cursorRipples[cursorRippleIndex];
    cursorRippleIndex = (cursorRippleIndex + 1) % cursorRipples.length;
    ripple.x = x;
    ripple.y = y;
    ripple.age = 0;
    ripple.active = true;
  }

  function draw(p, dt) {
    const elapsedSec = (p * totalDuration) / 1000;
    ctx.clearRect(0, 0, width, height);

    drawAmbient(p, elapsedSec);
    drawPondLightReveal(p);
    drawWindBand(p, elapsedSec);
    drawCursorRipples(dt);

    const pose = featherPose(p);
    if (dt > 0 && p >= 0.14 && p <= 0.84) {
      emitWake(pose.x, pose.y, pose.alpha, elapsedSec);
    }
    const trailFade = 1 - smoothstep((p - 0.78) / 0.22);
    drawTrail(dt, elapsedSec, trailFade);

    drawHeroFeather(pose);
  }

  if (import.meta.env.DEV) {
    window.__intro = {
      canvas,
      draw: (p) => draw(clamp(p, 0, 1), 0.016),
      finish: () => finish(),
      get featherReady() {
        return featherReady;
      },
    };
  }

  function handoff() {
    if (handedOff) return;
    handedOff = true;
    try {
      sessionStorage.setItem(sessionKey, '1');
    } catch {
      /* storage unavailable */
    }
    unlock();
    onDone();
  }

  function cleanupListeners() {
    window.removeEventListener('resize', layout);
    intro.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('keydown', onKeydown);
    skip?.removeEventListener('click', finish);
    if (failSafeTimer) {
      window.clearTimeout(failSafeTimer);
      failSafeTimer = 0;
    }
    if (fallbackTimer) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = 0;
    }
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  }

  function onKeydown(event) {
    if (event.key === 'Escape') finish();
  }

  function finish() {
    if (exiting) return;
    exiting = true;
    cleanupListeners();
    track?.style.setProperty('--p', '1');
    intro.classList.add('is-fading', 'is-leaving');
    handoff();
    removeTimer = window.setTimeout(() => {
      intro.remove();
      removeTimer = 0;
    }, 1200);
  }

  let prevNow = startAt;
  function loop(now) {
    if (exiting) return;
    try {
      const elapsed = now - startAt;
      const dt = Math.min(0.05, Math.max(0.008, (now - prevNow) / 1000));
      prevNow = now;
      const p = clamp(elapsed / totalDuration, 0, 1);

      draw(p, dt);
      track?.style.setProperty('--p', String(p));

      // Beat 5: as the feather reaches the right third, reveal the homepage softly.
      if (p >= 0.68 && !intro.classList.contains('is-fading')) {
        intro.classList.add('is-fading');
        handoff();
      }

      if (p >= 1) finish();
      else frame = requestAnimationFrame(loop);
    } catch {
      finish();
    }
  }

  layout();
  window.addEventListener('resize', layout, { passive: true });
  intro.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('keydown', onKeydown);
  skip?.addEventListener('click', finish);
  // Fail-safe ensures the site is never blocked if animation stalls or fails.
  failSafeTimer = window.setTimeout(finish, 5200);

  // If the feather image hasn't loaded within 450ms (right as Beat 3 begins), draw fallback.
  fallbackTimer = window.setTimeout(() => {
    fallbackTimer = 0;
    if (!featherReady && !exiting) bakeFallbackFeather();
  }, 450);

  frame = requestAnimationFrame(loop);

  return () => {
    cleanupListeners();
    if (removeTimer) window.clearTimeout(removeTimer);
  };
}
