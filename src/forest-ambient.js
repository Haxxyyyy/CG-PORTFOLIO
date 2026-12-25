const TAU = Math.PI * 2;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Precomputed rgba swatches so the per-frame loop never builds strings.
const COLORS = [
  'rgba(217, 177, 101, ', // 0: muted warm gold pollen
  'rgba(116, 158, 96, ',  // 1: sage moss
  'rgba(58, 138, 122, ',  // 2: muted peacock teal
  'rgba(232, 228, 214, ', // 3: soft ivory mote
];
const STEPS = 16;
const SWATCH = COLORS.map((base) =>
  Array.from({ length: STEPS + 1 }, (_, step) => `${base}${(step / STEPS).toFixed(3)})`),
);
const swatch = (colorIndex, alpha) =>
  SWATCH[colorIndex][Math.min(STEPS, Math.max(0, Math.round(alpha * STEPS)))];

// Quiet, restrained fixed atmospheric layer drifting gently behind all seven acts.
export function initForestAmbient({ reduced = false, audio = null } = {}) {
  const canvas = document.getElementById('forest-ambient');
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return null;

  if (reduced) {
    canvas.remove();
    return null;
  }

  let width = 1;
  let height = 1;
  let dpr = 1;
  let motes = [];
  let leaves = [];
  let running = false;
  let frame = 0;

  function build() {
    const small = width < 720;
    const rand = mulberry32(0x9a3779b1);

    motes = Array.from({ length: small ? 18 : 38 }, () => {
      const r = rand();
      return {
        x: rand() * width,
        y: rand() * height,
        vx: 3 + rand() * 6,
        vy: -1.5 + rand() * 4,
        size: 0.9 + rand() * 1.3,
        alpha: 0.06 + rand() * 0.1,
        ph: rand() * TAU,
        sp: 0.3 + rand() * 0.55,
        c: r < 0.44 ? 0 : r < 0.72 ? 1 : r < 0.9 ? 2 : 3,
      };
    });

    leaves = Array.from({ length: small ? 4 : 9 }, () => ({
      x: rand() * width,
      y: rand() * height,
      vx: 6 + rand() * 10,
      vy: 8 + rand() * 12,
      rot: rand() * TAU,
      spin: (rand() - 0.5) * 0.5,
      size: 2.4 + rand() * 2.4,
      alpha: 0.07 + rand() * 0.09,
      ph: rand() * TAU,
      c: rand() < 0.7 ? 1 : 0,
    }));
  }

  function resize() {
    width = Math.max(1, window.innerWidth);
    height = Math.max(1, window.innerHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    build();
    draw(0);
  }

  function draw(seconds) {
    const energy = audio ? Math.min(1, Math.max(0, Number(audio()) || 0)) : 0;
    const scrollOffset = window.scrollY * 0.06;
    ctx.clearRect(0, 0, width, height);

    for (let i = 0; i < motes.length; i += 1) {
      const m = motes[i];
      const x = ((m.x + m.vx * seconds + Math.sin(seconds * m.sp + m.ph) * 14) % (width + 40)) - 20;
      const y =
        (((m.y + m.vy * seconds - scrollOffset * (0.35 + (i % 3) * 0.14)) % (height + 40)) +
          (height + 40)) %
          (height + 40) -
        20;
      const twinkle = 0.6 + 0.4 * Math.sin(seconds * m.sp * 1.8 + m.ph);
      const a = Math.min(0.24, m.alpha * twinkle * (1 + energy * 0.4));
      ctx.fillStyle = swatch(m.c, a);
      ctx.fillRect(x, y, m.size, m.size);
    }

    for (let i = 0; i < leaves.length; i += 1) {
      const l = leaves[i];
      const x =
        ((l.x + l.vx * seconds + Math.sin(seconds * 0.65 + l.ph) * 20) % (width + 60)) - 30;
      const y =
        (((l.y + l.vy * seconds - scrollOffset * 0.28) % (height + 60)) + (height + 60)) %
          (height + 60) -
        30;
      const a = l.alpha * (0.75 + 0.25 * Math.sin(seconds * 0.8 + l.ph));
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(l.rot + seconds * l.spin + Math.sin(seconds * 0.7 + l.ph) * 0.2);
      ctx.fillStyle = swatch(l.c, a);
      ctx.beginPath();
      ctx.ellipse(0, 0, l.size * 1.4, l.size * 0.52, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
  }

  function loop(now) {
    if (!running) return;
    draw(now / 1000);
    frame = requestAnimationFrame(loop);
  }

  function start() {
    if (running) return;
    running = true;
    frame = requestAnimationFrame(loop);
  }

  function stop() {
    running = false;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  }

  resize();
  start();

  let timer = 0;
  window.addEventListener(
    'resize',
    () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(resize, 160);
    },
    { passive: true },
  );

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else start();
  });

  return { start, stop };
}
