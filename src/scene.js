const TAU = Math.PI * 2;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (t) => {
  const v = clamp(t, 0, 1);
  return v * v * (3 - 2 * v);
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const cubic = (a, b, c, d, t) => {
  const u = 1 - t;
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
};

const cubicTangent = (a, b, c, d, t) => {
  const u = 1 - t;
  return 3 * u * u * (b - a) + 6 * u * t * (c - b) + 3 * t * t * (d - c);
};

// Alpha is baked into cached swatches so the per-frame loop never builds strings.
const PALETTE = [
  'rgba(43, 33, 22, ',   // 0: bark mid
  'rgba(63, 98, 52, ',   // 1: moss
  'rgba(116, 148, 82, ', // 2: moss light / sage leaf
  'rgba(217, 177, 101, ',// 3: gold highlight
  'rgba(242, 238, 225, ',// 4: ivory / bloom / dew
  'rgba(18, 36, 25, ',   // 5: deep forest green
  'rgba(122, 86, 40, ',  // 6: flute mid wood
  'rgba(217, 169, 95, ', // 7: flute light wood
  'rgba(7, 12, 9, ',     // 8: bore / shadow
  'rgba(28, 22, 16, ',   // 9: deep ancient bark
  'rgba(34, 122, 106, ', // 10: pond peacock-teal shimmer
  'rgba(64, 78, 68, ',   // 11: mossy wet shore stone
];
const STEPS = 18;
const SWATCH = PALETTE.map((base) =>
  Array.from({ length: STEPS + 1 }, (_, step) => `${base}${(step / STEPS).toFixed(3)})`),
);

const GLYPH_CHARS = ['\u266A', '\u266B', '\u266C', '\u2669'];

// Scroll-progress windows for the dossier's five flute states (§4.2). Reverse
// scrolling replays the same interpolation backwards, so there is no reset.
const PHASES = {
  assembled: 0.16,
  loosening: 0.36,
  drifting: 0.64,
  integrated: 0.92,
};
const phaseWindow = (progress, from, to) =>
  smoothstep(to <= from ? (progress >= to ? 1 : 0) : (progress - from) / (to - from));

function makeGlyph(char, rand) {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '104px "Cormorant Garamond", Georgia, serif';
  ctx.fillText(char, size / 2, size / 2 + 6);

  const data = ctx.getImageData(0, 0, size, size).data;
  const points = [];
  for (let y = 0; y < size; y += 2) {
    for (let x = 0; x < size; x += 2) {
      if (data[(y * size + x) * 4 + 3] > 120) {
        points.push([(x - size / 2) / size, (y - size / 2) / size]);
      }
    }
  }
  const target = 54;
  if (points.length <= target) return points;
  const thinned = [];
  const stride = points.length / target;
  for (let index = 0; index < target; index += 1) {
    const jitter = Math.floor(rand() * Math.max(1, stride));
    thinned.push(points[Math.min(points.length - 1, Math.floor(index * stride) + jitter)]);
  }
  return thinned;
}

// Organic irregular shoreline radius factor for the pond.
const pondShoreR = (angle) =>
  1 +
  0.075 * Math.sin(angle * 2 + 0.6) +
  0.05 * Math.cos(angle * 3 - 0.9) +
  0.03 * Math.sin(angle * 5 + 1.4);

export function createScene(canvas, { reduced = false, mode = 'hero', audio = null } = {}) {
  const ctx = canvas?.getContext('2d');
  const host = canvas?.parentElement;
  if (!ctx || !host) return null;

  const isOutro = mode === 'outro';
  const withFlute = !isOutro;

  const state = {
    w: 1,
    h: 1,
    dpr: 1,
    progress: 0,
    time: 0,
    audio: 0,
    running: false,
    visible: true,
    frame: 0,
  };

  let backField = []; // distant misty tree & canopy depth
  let field = [];     // hero tree trunk, roots, mossy branches, hanging vines
  let fluteField = [];
  let grass = [];
  let motes = [];
  let drifters = [];
  let bursts = [];
  let emitters = [];
  let glyphs = [];
  let pondShimmer = [];
  let pondLeaves = [];
  let pondStones = [];
  let ripples = [];
  let reeds = [];
  let flowers = [];
  let ferns = [];
  let silhouettes = [];
  const pondGeo = { cx: 0, cy: 0, rx: 0, ry: 0 };
  let small = false;
  let fluteIndex = 0;
  let glyphTimer = 0;
  let fluteNormal = { x: 0, y: -1 };

  const halton = (index, base) => {
    let fraction = 1;
    let result = 0;
    let n = index;
    while (n > 0) {
      fraction /= base;
      result += fraction * (n % base);
      n = Math.floor(n / base);
    }
    return result;
  };

  function buildGlyphs() {
    if (glyphs.length) return;
    const rand = mulberry32(7);
    glyphs = GLYPH_CHARS.map((char) => makeGlyph(char, rand)).filter((points) => points.length > 6);
  }

  function gauss(rand) {
    return (rand() + rand() + rand() - 1.5) / 1.5;
  }

  function push(particle) {
    field.push(particle);
  }

  function pushBack(particle) {
    backField.push(particle);
  }

  function pushFlute(particle, along) {
    particle.fi = fluteIndex;
    particle.ft = along;
    fluteIndex += 1;
    fluteField.push(particle);
  }

  function scatter(rand, angle, spread, minDistance, maxDistance) {
    const a = angle + (rand() - 0.5) * spread;
    const distance = minDistance + Math.pow(rand(), 1.35) * (maxDistance - minDistance);
    return [Math.cos(a) * distance, Math.sin(a) * distance];
  }

  function buildMorphTargets(rand) {
    if (!fluteField.length || !glyphs.length) return;
    const { w, h } = state;
    const minDim = Math.min(w, h);
    const spots = small
      ? [
          [0.4, 0.12, 0.42],
          [0.74, 0.28, 0.36],
          [0.9, 0.08, 0.26],
          [0.18, 0.32, 0.3],
        ]
      : [
          [0.5, 0.17, 0.32],
          [0.66, 0.08, 0.22],
          [0.83, 0.26, 0.36],
          [0.6, 0.45, 0.22],
          [0.94, 0.12, 0.17],
          [0.33, 0.32, 0.24],
          [0.78, 0.5, 0.26],
        ];

    const targets = [];
    for (const [nx, ny, ns] of spots) {
      const glyph = glyphs[Math.floor(rand() * glyphs.length)];
      const scale = minDim * ns;
      const tilt = (rand() - 0.5) * 0.7;
      const cos = Math.cos(tilt);
      const sin = Math.sin(tilt);
      const copies = Math.max(1, Math.round(320 / glyph.length));
      for (const [gx, gy] of glyph) {
        for (let copy = 0; copy < copies; copy += 1) {
          targets.push([
            nx * w + (gx * cos - gy * sin) * scale + (rand() - 0.5) * 4,
            ny * h + (gx * sin + gy * cos) * scale + (rand() - 0.5) * 4,
          ]);
        }
      }
    }
    for (let index = targets.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(rand() * (index + 1));
      [targets[index], targets[swap]] = [targets[swap], targets[index]];
    }

    let cursor = 0;
    for (const p of fluteField) {
      let tx;
      let ty;
      if (cursor < targets.length) {
        [tx, ty] = targets[cursor];
        cursor += 1;
      } else {
        tx = 24 + halton(p.fi + 1, 2) * (w - 48);
        ty = 24 + halton(p.fi + 1, 3) * (h * 0.8);
      }
      const dx = tx - p.x;
      const dy = ty - p.y;
      const distance = Math.max(1, Math.hypot(dx, dy));
      const bend = (rand() - 0.5) * Math.min(170, distance * 0.32);
      const px = -dy / distance;
      const py = dx / distance;
      p.tx = tx;
      p.ty = ty;
      p.c1x = p.x + dx * 0.3 + px * bend;
      p.c1y = p.y + dy * 0.3 + py * bend;
      p.c2x = p.x + dx * 0.72 + px * bend * 0.45;
      p.c2y = p.y + dy * 0.72 + py * bend * 0.45;
      p.md = 0.32 + (1 - p.ft) * 0.14 + rand() * 0.06;
      p.mv = 0.2 + rand() * 0.08;
      p.lo = (small ? 6 : 10) + rand() * (small ? 14 : 26);
      p.lp = rand() * TAU;
      p.tb = 0.5 + rand() * 1.5;
      p.ts = 0.45 + rand() * 1.2;
    }
  }

  function buildBursts(rand) {
    if (!withFlute || !emitters.length || !glyphs.length) return;
    const count = small ? 9 : 14;
    bursts = [];
    for (let index = 0; index < count; index += 1) {
      const origin = emitters[Math.floor(rand() * emitters.length)];
      const angle = -Math.PI / 2 + (rand() - 0.5) * 2.4;
      const distance = (90 + Math.pow(rand(), 1.2) * state.w * (small ? 0.4 : 0.5)) * (0.6 + rand() * 0.6);
      const micro = rand() < 0.28;
      const roll = rand();
      bursts.push({
        glyph: glyphs[Math.floor(rand() * glyphs.length)],
        ox: origin.x + (rand() - 0.5) * 24,
        oy: origin.y + (rand() - 0.5) * 16,
        dx: Math.cos(angle) * distance,
        dy: Math.sin(angle) * distance - rand() * 90,
        lift: 50 + rand() * 160,
        delay: 0.3 + rand() * 0.16,
        dur: 0.26 + rand() * 0.12,
        scale: micro ? 16 + rand() * 12 : small ? 24 + rand() * 18 : 38 + rand() * 32,
        rot: (rand() - 0.5) * 0.9,
        spin: (rand() - 0.5) * 0.9,
        ph: rand() * TAU,
        c: roll < 0.62 ? 3 : roll < 0.86 ? 4 : 2,
        dot: 1.8 + rand() * 1.1,
      });
    }
  }

  function layout() {
    const rect = host.getBoundingClientRect();
    state.w = Math.max(1, rect.width);
    state.h = Math.max(1, rect.height);
    state.dpr = Math.min(window.devicePixelRatio || 1, 1.7);
    canvas.width = Math.round(state.w * state.dpr);
    canvas.height = Math.round(state.h * state.dpr);
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);

    const w = state.w;
    const h = state.h;
    small = w < 720;
    const diag = Math.hypot(w, h);
    const rand = mulberry32(0x51ed270b);

    backField = [];
    field = [];
    fluteField = [];
    fluteIndex = 0;
    grass = [];
    motes = [];
    drifters = [];
    emitters = [];
    pondShimmer = [];
    pondLeaves = [];
    pondStones = [];
    ripples = [];
    reeds = [];
    flowers = [];
    ferns = [];
    silhouettes = [];

    const density = isOutro ? 0.72 : 1.16;

    // Helper: organic particle limb / trunk segment along a cubic bezier
    const buildLimb = (
      points,
      count,
      baseThick,
      tipThick,
      mossClusters,
      twigs,
      { target = push, alphaMul = 1, mossOnTop = true } = {},
    ) => {
      for (let index = 0; index < count; index += 1) {
        const t = Math.pow(rand(), 0.9);
        const bx = cubic(points[0][0], points[1][0], points[2][0], points[3][0], t);
        const by = cubic(points[0][1], points[1][1], points[2][1], points[3][1], t);
        const tx = cubicTangent(points[0][0], points[1][0], points[2][0], points[3][0], t);
        const ty = cubicTangent(points[0][1], points[1][1], points[2][1], points[3][1], t);
        const len = Math.hypot(tx, ty) || 1;
        const nx = -ty / len;
        const ny = tx / len;
        const thickness = lerp(baseThick, tipThick, t) * (0.86 + rand() * 0.28);
        const off = gauss(rand) * thickness;
        const roll = rand();
        let color;
        if (off > thickness * 0.35) color = 9; // shadowed underside / crevice
        else if (roll < 0.34) color = 9;
        else if (roll < 0.6) color = 0;
        else if (roll < 0.82) color = 1;
        else if (roll < 0.94) color = 2;
        else color = 3;
        const [sx, sy] = scatter(rand, -Math.PI / 2, 1.5, 36, diag * 0.48);

        target({
          x: bx + nx * off,
          y: by + ny * off,
          sx,
          sy,
          d: 0.06 + t * 0.3 + rand() * 0.12,
          a: (0.34 + rand() * 0.54) * alphaMul,
          c: color,
          s: 0.85 + rand() * 2.0,
          ph: rand() * TAU,
          sp: 0.32 + rand() * 0.85,
          wob: 0.35 + rand() * 0.85,
        });
      }

      // Secondary twigs topped with lush leaf canopies
      for (let index = 0; index < twigs; index += 1) {
        const t = 0.14 + (index / Math.max(1, twigs)) * 0.82 + rand() * 0.05;
        const tx0 = cubic(points[0][0], points[1][0], points[2][0], points[3][0], t);
        const ty0 = cubic(points[0][1], points[1][1], points[2][1], points[3][1], t);
        const dir = index % 2 === 0 ? -1 : 1;
        const length = (small ? 44 : 74) + rand() * (small ? 48 : 98);
        const cx = tx0 + dir * length * 0.52;
        const cy = ty0 - length * 0.56;
        const ex = tx0 + dir * length;
        const ey = ty0 - length * 0.94;

        for (let step = 0; step < 96; step += 1) {
          const u = rand();
          const px = quadratic(tx0, cx, ex, u);
          const py = quadratic(ty0, cy, ey, u);
          const off = gauss(rand) * lerp(3.8, 1.1, u);
          const [sx, sy] = scatter(rand, -Math.PI / 2, 1.4, 28, diag * 0.42);
          target({
            x: px + off,
            y: py + off * 0.6,
            sx,
            sy,
            d: 0.08 + rand() * 0.32,
            a: (0.3 + rand() * 0.46) * alphaMul,
            c: rand() < 0.6 ? 9 : 0,
            s: 0.65 + rand() * 1.2,
            ph: rand() * TAU,
            sp: 0.4 + rand() * 0.7,
            wob: 0.4 + rand() * 0.8,
          });
        }

        const leaves = small ? 34 : 58;
        for (let step = 0; step < leaves; step += 1) {
          const [sx, sy] = scatter(rand, -Math.PI / 2, 1.4, 28, diag * 0.38);
          const roll = rand();
          target({
            x: ex + gauss(rand) * (small ? 24 : 34),
            y: ey + gauss(rand) * (small ? 20 : 28),
            sx,
            sy,
            d: 0.07 + rand() * 0.3,
            a: (0.28 + rand() * 0.48) * alphaMul,
            c: roll < 0.52 ? 1 : roll < 0.82 ? 2 : roll < 0.94 ? 5 : 4,
            s: 1.0 + rand() * 2.1,
            ph: rand() * TAU,
            sp: 0.35 + rand() * 0.65,
            wob: 0.6 + rand() * 1.2,
          });
        }
      }

      // Moss cushions along the upper bark
      if (mossOnTop && mossClusters > 0) {
        for (let index = 0; index < mossClusters; index += 1) {
          const t = 0.04 + rand() * 0.94;
          const bx = cubic(points[0][0], points[1][0], points[2][0], points[3][0], t);
          const by =
            cubic(points[0][1], points[1][1], points[2][1], points[3][1], t) -
            lerp(baseThick, tipThick, t) * 0.48;
          for (let step = 0; step < 36; step += 1) {
            const [sx, sy] = scatter(rand, -Math.PI / 2, 1.2, 26, diag * 0.4);
            target({
              x: bx + gauss(rand) * (small ? 24 : 42),
              y: by + gauss(rand) * 14,
              sx,
              sy,
              d: 0.05 + rand() * 0.3,
              a: (0.26 + rand() * 0.5) * alphaMul,
              c: rand() < 0.52 ? 1 : rand() < 0.86 ? 2 : 3,
              s: 0.85 + rand() * 1.8,
              ph: rand() * TAU,
              sp: 0.45 + rand() * 0.85,
              wob: 0.45 + rand() * 1.0,
            });
          }
        }
      }
    };

    // Helper: lush hanging vine dropping down from a branch point
    const buildVine = (bx, by, length, { target = push, alphaMul = 1, leanAmt = 36, dense = true } = {}) => {
      const lean = (rand() - 0.5) * leanAmt;
      const phase = rand() * TAU;
      const steps = Math.max(12, Math.round(length / (dense ? 5.5 : 8)));

      for (let step = 0; step <= steps; step += 1) {
        const u = step / steps;
        const curve = Math.sin(u * Math.PI * 1.15 + phase) * 5 * u;
        const x = bx + lean * u * u + curve;
        const y = by + length * u;
        const [sx, sy] = scatter(rand, -Math.PI / 2, 1.8, 22, diag * 0.34);

        // Vine stem
        target({
          x,
          y,
          sx,
          sy,
          d: 0.04 + rand() * 0.32,
          a: (0.34 + rand() * 0.4) * alphaMul,
          c: rand() < 0.4 ? 0 : rand() < 0.8 ? 1 : 5,
          s: 0.8 + rand() * 1.0,
          ph: phase + u * 2.4,
          sp: 0.42 + rand() * 0.55,
          wob: 0.35 + u * 3.4,
        });

        // Alternating teardrop leaf pairs
        if (dense && step > 0 && step % 2 === 0) {
          const leafSpan = (small ? 5 : 8) * (1 - u * 0.3);
          const side = (step / 2) % 2 === 0 ? -1 : 1;
          for (let j = 0; j < 2; j += 1) {
            const dir = j === 0 ? side : -side;
            const lx = x + dir * (leafSpan * (0.45 + rand() * 0.65));
            const ly = y + 2 + rand() * 5;
            const leafColor = rand() < 0.54 ? 1 : rand() < 0.84 ? 2 : 10;
            const [lsx, lsy] = scatter(rand, -Math.PI / 2, 1.5, 22, diag * 0.34);
            // Leaf body (2 overlapping dots for a soft organic silhouette)
            for (let k = 0; k < 2; k += 1) {
              target({
                x: lx + dir * k * 2.2,
                y: ly + k * 1.8,
                sx: lsx,
                sy: lsy,
                d: 0.04 + rand() * 0.32,
                a: (0.3 + rand() * 0.4) * alphaMul * (1 - u * 0.16),
                c: leafColor,
                s: (1.2 + rand() * 1.4) * (1 - k * 0.25),
                ph: phase + u * 2.8,
                sp: 0.44 + rand() * 0.58,
                wob: 0.5 + u * 3.8,
              });
            }
          }
        }

        // Occasional tiny luminous dewdrop near the tip
        if (step === steps && rand() < 0.55) {
          target({
            x,
            y: y + 2,
            sx,
            sy,
            d: 0.04 + rand() * 0.32,
            a: 0.58 * alphaMul,
            c: rand() < 0.55 ? 3 : 4,
            s: 1.4 + rand() * 0.8,
            ph: phase + 3.1,
            sp: 0.5,
            wob: 0.6 + u * 4.0,
          });
        }
      }
    };

    /* ---- 1. Distant misty background trees for rich forest depth ---- */
    const farRightTrunk = [
      [0.95 * w, 1.04 * h],
      [0.91 * w, 0.72 * h],
      [0.94 * w, 0.36 * h],
      [0.92 * w, -0.04 * h],
    ];
    buildLimb(
      farRightTrunk,
      Math.round((small ? 360 : 720) * density),
      small ? 24 : 42,
      small ? 14 : 24,
      0,
      0,
      { target: pushBack, alphaMul: 0.46, mossOnTop: false },
    );

    const midTreeTrunk = [
      [0.77 * w, 1.02 * h],
      [0.75 * w, 0.68 * h],
      [0.79 * w, 0.34 * h],
      [0.77 * w, -0.03 * h],
    ];
    buildLimb(
      midTreeTrunk,
      Math.round((small ? 200 : 420) * density),
      small ? 14 : 24,
      small ? 8 : 14,
      0,
      0,
      { target: pushBack, alphaMul: 0.28, mossOnTop: false },
    );

    if (!small) {
      // Soft far-left mid-ground tree behind the hero trunk
      const farLeftMid = [
        [0.18 * w, 1.02 * h],
        [0.17 * w, 0.66 * h],
        [0.15 * w, 0.34 * h],
        [0.17 * w, -0.04 * h],
      ];
      buildLimb(farLeftMid, Math.round(320 * density), 18, 10, 0, 0, {
        target: pushBack,
        alphaMul: 0.24,
        mossOnTop: false,
      });
    }

    // Distant canopy arch framing the upper sky
    const backArch = [
      [-0.08 * w, 0.08 * h],
      [0.34 * w, 0.02 * h],
      [0.68 * w, 0.14 * h],
      [1.08 * w, 0.05 * h],
    ];
    buildLimb(
      backArch,
      Math.round((small ? 360 : 760) * density),
      small ? 22 : 34,
      small ? 16 : 26,
      0,
      0,
      { target: pushBack, alphaMul: 0.34, mossOnTop: false },
    );

    /* ---- 2. Ancient Hero Tree rising from lower-left into the canopy ---- */
    const heroTrunk = isOutro
      ? [
          [-0.02 * w, 1.06 * h],
          [0.015 * w, 0.72 * h],
          [0.02 * w, 0.38 * h],
          [-0.01 * w, -0.02 * h],
        ]
      : [
          [0.015 * w, 1.06 * h],
          [0.048 * w, 0.76 * h],
          [0.025 * w, 0.42 * h],
          [-0.01 * w, -0.04 * h],
        ];
    buildLimb(
      heroTrunk,
      Math.round((small ? 1050 : 2100) * density),
      small ? 38 : 66,
      small ? 22 : 36,
      Math.round((small ? 6 : 12) * density),
      0,
      { alphaMul: 0.96 },
    );

    // Gnarled spreading roots anchoring the hero tree toward the pond shore
    const root1 = [
      [0.02 * w, 0.92 * h],
      [0.10 * w, 0.94 * h],
      [0.18 * w, 0.955 * h],
      [0.26 * w, 0.99 * h],
    ];
    const root2 = [
      [0.01 * w, 0.87 * h],
      [0.07 * w, 0.91 * h],
      [0.12 * w, 0.95 * h],
      [0.18 * w, 1.0 * h],
    ];
    buildLimb(root1, Math.round((small ? 260 : 520) * density), small ? 18 : 26, 5, 4, 0);
    buildLimb(root2, Math.round((small ? 180 : 340) * density), small ? 14 : 20, 4, 2, 0);

    /* ---- 3. Primary & Secondary Arching Mossy Boughs ---- */
    const spine = isOutro
      ? [
          [-0.04 * w, 0.14 * h],
          [0.28 * w, 0.22 * h],
          [0.66 * w, 0.11 * h],
          [1.08 * w, 0.18 * h],
        ]
      : [
          [-0.02 * w, 0.12 * h],
          [0.32 * w, 0.175 * h],
          [0.68 * w, 0.08 * h],
          [1.08 * w, 0.15 * h],
        ];
    const rightBranch = isOutro
      ? [
          [0.98 * w, 0.28 * h],
          [0.78 * w, 0.34 * h],
          [0.62 * w, 0.31 * h],
          [0.48 * w, 0.37 * h],
        ]
      : [
          [1.04 * w, 0.27 * h],
          [0.82 * w, 0.34 * h],
          [0.66 * w, 0.29 * h],
          [0.52 * w, 0.36 * h],
        ];
    const lowSpine = isOutro
      ? [
          [-0.1 * w, 1.04 * h],
          [0.12 * w, 0.98 * h],
          [0.38 * w, 0.97 * h],
          [0.64 * w, 1.03 * h],
        ]
      : [
          [-0.08 * w, 1.04 * h],
          [0.14 * w, 0.9 * h],
          [0.31 * w, 0.885 * h],
          [0.44 * w, 0.945 * h],
        ];

    buildLimb(
      spine,
      Math.round((small ? 1850 : 3500) * density),
      small ? 26 : 38,
      11,
      Math.round((small ? 14 : 26) * density),
      Math.round((small ? 5 : 8) * density),
    );
    buildLimb(
      rightBranch,
      Math.round((small ? 720 : 1400) * density),
      small ? 18 : 26,
      5,
      Math.round((small ? 6 : 12) * density),
      Math.round((small ? 2 : 4) * density),
    );
    buildLimb(
      lowSpine,
      Math.round((small ? 500 : 880) * density),
      small ? 16 : 22,
      6,
      Math.round((small ? 5 : 9) * density),
      Math.max(1, Math.round((small ? 1 : 2) * density)),
    );

    // Bark grass tufts along the main arching branch
    const tufts = small ? 10 : 20;
    for (let index = 0; index < tufts; index += 1) {
      const t = 0.08 + rand() * 0.86;
      const bx = cubic(spine[0][0], spine[1][0], spine[2][0], spine[3][0], t);
      const by = cubic(spine[0][1], spine[1][1], spine[2][1], spine[3][1], t) - (small ? 12 : 18);
      const blades = 2 + Math.floor(rand() * 3);
      for (let blade = 0; blade < blades; blade += 1) {
        const height = (small ? 14 : 24) + rand() * (small ? 20 : 38);
        const lean = (rand() - 0.5) * 28;
        const phase = rand() * TAU;
        const color = rand() < 0.52 ? 2 : rand() < 0.82 ? 1 : 4;
        for (let step = 0; step < 6; step += 1) {
          const u = step / 6;
          const [sx, sy] = scatter(rand, -Math.PI / 2, 1.3, 24, diag * 0.34);
          push({
            x: bx + lean * u * u + (rand() - 0.5) * 2,
            y: by - height * u,
            sx,
            sy,
            d: 0.06 + rand() * 0.3,
            a: 0.28 + rand() * 0.42,
            c: color,
            s: 0.75 + rand() * 1.1,
            ph: phase + u,
            sp: 0.6 + rand() * 0.7,
            wob: 0.6 + u * 3.2,
          });
        }
      }
    }

    /* ---- 4. Sparse, restrained hanging vines framing the edges ---- */
    const spineVineSpots = small
      ? [0.06, 0.14, 0.76, 0.85, 0.93]
      : [0.04, 0.09, 0.15, 0.22, 0.64, 0.72, 0.8, 0.86, 0.91, 0.96];
    for (let index = 0; index < spineVineSpots.length; index += 1) {
      if (isOutro && index % 2 === 1) continue;
      const t = clamp(spineVineSpots[index] + (rand() - 0.5) * 0.025, 0.03, 0.97);
      const bx = cubic(spine[0][0], spine[1][0], spine[2][0], spine[3][0], t);
      const by = cubic(spine[0][1], spine[1][1], spine[2][1], spine[3][1], t) + 8;

      // Bias length to edges so the center clearing stays open and calm.
      const nearText = !isOutro && t > 0.14 && t < 0.66;
      const length = nearText
        ? (small ? 30 : 48) + rand() * (small ? 32 : 58)
        : (small ? 96 : 155) + rand() * (small ? 115 : 220);
      buildVine(bx, by, length, {
        alphaMul: nearText ? 0.52 : 0.82,
        leanAmt: small ? 24 : 38,
        dense: true,
      });
    }

    // Sparse cascading vines on the right framing branch
    const rightVineSpots = small ? [0.22, 0.72] : [0.16, 0.42, 0.68, 0.88];
    for (let index = 0; index < rightVineSpots.length; index += 1) {
      if (isOutro && index % 2 === 1) continue;
      const t = clamp(rightVineSpots[index] + (rand() - 0.5) * 0.03, 0.05, 0.95);
      const bx = cubic(rightBranch[0][0], rightBranch[1][0], rightBranch[2][0], rightBranch[3][0], t);
      const by =
        cubic(rightBranch[0][1], rightBranch[1][1], rightBranch[2][1], rightBranch[3][1], t) + 6;
      const length = (small ? 68 : 108) + rand() * (small ? 85 : 160);
      buildVine(bx, by, length, { alphaMul: 0.76, leanAmt: 28, dense: true });
    }

    /* ---- 5. Bansuri: bore, embouchure, bindings, seven finger holes ---- */
    if (withFlute) {
      const x0 = small ? 0.04 * w : 0.43 * w;
      const y0 = small ? 0.75 * h : 0.695 * h;
      const x1 = small ? 0.96 * w : 0.97 * w;
      const y1 = small ? 0.67 * h : 0.575 * h;
      const length = Math.hypot(x1 - x0, y1 - y0);
      const angle = Math.atan2(y1 - y0, x1 - x0);
      const nx = -Math.sin(angle);
      const ny = Math.cos(angle);
      fluteNormal = { x: nx, y: ny };
      const radius = clamp(length * 0.025, 9, 19);

      const pointAt = (t, off = 0) => ({
        x: x0 + (x1 - x0) * t + nx * off,
        y: y0 + (y1 - y0) * t + ny * off,
      });

      const radiusAt = (t) => {
        const head = t < 0.06 ? lerp(0.78, 1, t / 0.06) : 1;
        const foot = t > 0.94 ? lerp(1, 0.86, (t - 0.94) / 0.06) : 1;
        const swell = 1 - Math.abs(t - 0.5) * 0.18;
        return radius * swell * head * foot;
      };

      const grain = (t) => 0.72 + 0.28 * Math.sin(t * 34 + Math.sin(t * 9) * 2);

      const tubeCount = small ? 1050 : 2100;
      for (let index = 0; index < tubeCount; index += 1) {
        const t = rand();
        const r = radiusAt(t);
        const off = gauss(rand) * r * 0.9;
        const offN = off / r;
        const roll = rand();
        let color;
        if (offN < -0.55) color = roll < 0.5 ? 7 : 3;
        else if (offN > 0.68) color = 0;
        else if (roll < 0.34) color = 6;
        else if (roll < 0.62) color = 7;
        else if (roll < 0.86) color = 0;
        else color = 3;
        const p = pointAt(t, off);
        pushFlute(
          {
            x: p.x,
            y: p.y,
            a: (0.36 + rand() * 0.5) * grain(t),
            c: color,
            s: 0.75 + rand() * 1.5,
            ph: rand() * TAU,
            sp: 0.5 + rand() * 1,
            wob: 0.7 + rand() * 1.3,
          },
          t,
        );
      }

      for (let index = 0; index < (small ? 150 : 260); index += 1) {
        const t = rand();
        const side = rand() < 0.5 ? -1 : 1;
        const p = pointAt(t, radiusAt(t) * side * 0.96);
        pushFlute(
          {
            x: p.x,
            y: p.y,
            a: 0.44 + rand() * 0.46,
            c: rand() < 0.62 ? 7 : rand() < 0.8 ? 3 : 4,
            s: 0.8 + rand() * 1.3,
            ph: rand() * TAU,
            sp: 0.6 + rand() * 0.9,
            wob: 0.6 + rand() * 1,
          },
          t,
        );
      }

      // Bamboo nodes
      for (const t of [0.3, 0.55, 0.8]) {
        const ring = pointAt(t, 0);
        for (let index = 0; index < 26; index += 1) {
          const off = lerp(-radiusAt(t) * 1.02, radiusAt(t) * 1.02, index / 25);
          pushFlute(
            {
              x: ring.x + nx * off,
              y: ring.y + ny * off,
              a: 0.42 + rand() * 0.3,
              c: index % 2 === 0 ? 0 : 6,
              s: 1 + rand() * 0.8,
              ph: rand() * TAU,
              sp: 0.9,
              wob: 0.3,
            },
            t,
          );
        }
      }

      // Seven finger holes
      const holeT = [0.36, 0.43, 0.5, 0.57, 0.64, 0.71, 0.78];
      for (const t of holeT) {
        const center = pointAt(t, -radiusAt(t) * 0.3);
        for (let index = 0; index < 12; index += 1) {
          const a = rand() * TAU;
          const rr = Math.sqrt(rand()) * radius * 0.3;
          pushFlute(
            {
              x: center.x + Math.cos(a) * rr,
              y: center.y + Math.sin(a) * rr * 0.8,
              a: 0.74 + rand() * 0.26,
              c: 8,
              s: 1.1 + rand() * 0.9,
              ph: rand() * TAU,
              sp: 0.9,
              wob: 0.3,
            },
            t,
          );
        }
        for (let index = 0; index < 22; index += 1) {
          const a = (index / 22) * TAU;
          pushFlute(
            {
              x: center.x + Math.cos(a) * radius * 0.62,
              y: center.y + Math.sin(a) * radius * 0.44,
              a: 0.52 + rand() * 0.4,
              c: index % 4 === 0 ? 7 : 3,
              s: 1 + rand() * 0.9,
              ph: rand() * TAU,
              sp: 1,
              wob: 0.4,
            },
            t,
          );
        }
        emitters.push({ x: center.x, y: center.y });
      }

      // Embouchure
      const mouth = pointAt(0.14, -radius * 0.16);
      for (let index = 0; index < 16; index += 1) {
        const a = rand() * TAU;
        const rr = Math.sqrt(rand()) * radius * 0.34;
        pushFlute(
          {
            x: mouth.x + Math.cos(a) * rr,
            y: mouth.y + Math.sin(a) * rr * 0.7,
            a: 0.82,
            c: 8,
            s: 1.1 + rand() * 0.8,
            ph: rand() * TAU,
            sp: 0.9,
            wob: 0.3,
          },
          0.14,
        );
      }
      for (let index = 0; index < 26; index += 1) {
        const a = (index / 26) * TAU;
        pushFlute(
          {
            x: mouth.x + Math.cos(a) * radius * 1.02,
            y: mouth.y + Math.sin(a) * radius * 0.56,
            a: 0.56 + rand() * 0.35,
            c: index % 3 === 0 ? 3 : 7,
            s: 1 + rand() * 0.9,
            ph: rand() * TAU,
            sp: 1,
            wob: 0.35,
          },
          0.14,
        );
      }
      emitters.push({ x: mouth.x, y: mouth.y });

      // Thread bindings
      const bindings = [0.032, 0.05, 0.068, 0.932, 0.95, 0.968];
      for (let ring = 0; ring < bindings.length; ring += 1) {
        const t = bindings[ring];
        const band = pointAt(t, 0);
        const thread = ring % 2 === 0 ? 0 : 3;
        for (let index = 0; index < 30; index += 1) {
          const off = lerp(-radiusAt(t) * 1.04, radiusAt(t) * 1.04, index / 29);
          pushFlute(
            {
              x: band.x + nx * off,
              y: band.y + ny * off,
              a: 0.62 + rand() * 0.3,
              c: index % 2 === 0 ? thread : 7,
              s: 1.2,
              ph: rand() * TAU,
              sp: 1.1,
              wob: 0.3,
            },
            t,
          );
        }
      }

      // End caps
      for (const [t, open] of [
        [0.0, false],
        [1.0, true],
      ]) {
        const cap = pointAt(t, 0);
        for (let index = 0; index < 24; index += 1) {
          const off = lerp(-radiusAt(t), radiusAt(t), index / 23);
          pushFlute(
            {
              x: cap.x + nx * off,
              y: cap.y + ny * off,
              a: 0.56 + rand() * 0.3,
              c: index % 2 === 0 ? 6 : 0,
              s: 1.1,
              ph: rand() * TAU,
              sp: 0.9,
              wob: 0.3,
            },
            t,
          );
        }
        if (open) {
          for (let index = 0; index < 14; index += 1) {
            const a = rand() * TAU;
            const rr = Math.sqrt(rand()) * radius * 0.5;
            pushFlute(
              {
                x: cap.x + Math.cos(a) * rr,
                y: cap.y + Math.sin(a) * rr,
                a: 0.85,
                c: 8,
                s: 1.1 + rand() * 0.8,
                ph: rand() * TAU,
                sp: 1,
                wob: 0.2,
              },
              1,
            );
          }
        }
      }

      if (!glyphs.length) buildGlyphs();
      buildMorphTargets(rand);
      buildBursts(rand);
    }

    /* ---- 6. Organic Reflective Pond in the lower-middle foreground ---- */
    pondGeo.cx = w * (isOutro ? 0.54 : 0.44);
    pondGeo.cy = h * (isOutro ? 0.81 : 0.895);
    pondGeo.rx = Math.min(w * (isOutro ? 0.24 : 0.31), small ? 190 : isOutro ? 380 : 460);
    pondGeo.ry = pondGeo.rx * (small ? 0.25 : 0.2);

    // Mossy stones & pebbles lining the irregular shoreline
    const stoneCount = small ? 90 : 185;
    for (let index = 0; index < stoneCount; index += 1) {
      const angle = rand() * TAU;
      const shore = pondShoreR(angle);
      const ring = shore * (0.98 + gauss(rand) * 0.08);
      const sx0 = pondGeo.cx + Math.cos(angle) * pondGeo.rx * ring;
      const sy0 = pondGeo.cy + Math.sin(angle) * pondGeo.ry * ring;
      const roll = rand();
      push({
        x: sx0,
        y: sy0,
        sx: (rand() - 0.5) * 14,
        sy: 8 + rand() * 24,
        d: 0.1 + rand() * 0.3,
        a: 0.26 + rand() * 0.34,
        c: roll < 0.44 ? 11 : roll < 0.72 ? 5 : roll < 0.9 ? 1 : 0,
        s: 1.0 + rand() * 2.2,
        ph: rand() * TAU,
        sp: 0.55 + rand() * 0.75,
        wob: 0.25 + rand() * 0.4,
      });
    }

    // Distinct smooth shore boulder clusters at left & right pond edges
    const boulderClusters = small ? 4 : 7;
    for (let b = 0; b < boulderClusters; b += 1) {
      const side = b % 2 === 0 ? 1 : -1;
      const angle = (side > 0 ? 0.15 : Math.PI - 0.15) + (rand() - 0.5) * 0.85;
      const shore = pondShoreR(angle);
      const bx = pondGeo.cx + Math.cos(angle) * pondGeo.rx * shore * (0.98 + rand() * 0.08);
      const by = pondGeo.cy + Math.sin(angle) * pondGeo.ry * shore * (0.98 + rand() * 0.08);
      pondStones.push({
        x: bx,
        y: by,
        rx: (small ? 8 : 13) + rand() * (small ? 9 : 16),
        ry: (small ? 4.5 : 7) + rand() * (small ? 4 : 7),
        rot: (rand() - 0.5) * 0.35,
      });
    }

    // Slender pond reeds flanking the waterline
    const reedClusters = small ? 3 : 5;
    for (let c = 0; c < reedClusters; c += 1) {
      const angle = c % 2 === 0 ? Math.PI + (rand() - 0.35) * 0.65 : (rand() - 0.5) * 0.65;
      const shore = pondShoreR(angle);
      const cx = pondGeo.cx + Math.cos(angle) * pondGeo.rx * shore * 1.02;
      const cy = pondGeo.cy + Math.sin(angle) * pondGeo.ry * shore * 1.02;
      const stalks = 4 + Math.floor(rand() * 4);
      for (let s = 0; s < stalks; s += 1) {
        const sx = cx + (rand() - 0.5) * 26;
        const height = (small ? 26 : 42) + rand() * (small ? 22 : 40);
        const lean = (rand() - 0.5) * 18;
        const phase = rand() * TAU;
        for (let step = 0; step < 9; step += 1) {
          const u = step / 9;
          reeds.push({
            x: sx + lean * u * u,
            y: cy - height * u,
            sway: 0.6 + u * 2.4,
            a: 0.34 + rand() * 0.32,
            c: step > 7 ? 6 : u > 0.5 ? 2 : 1,
            s: step > 7 ? 2.1 : 1.0 + rand() * 0.9,
            ph: phase + u,
          });
        }
      }
    }

    // Subtle dark dusk trunk silhouettes drawn softly behind the particles
    silhouettes = [
      { x: w * (isOutro ? 0.01 : 0.025), topW: small ? 28 : 48, botW: small ? 64 : 108, alpha: 0.56, lean: w * 0.012 },
      { x: w * 0.94, topW: small ? 22 : 36, botW: small ? 48 : 80, alpha: 0.36, lean: -w * 0.018 },
      { x: w * 0.77, topW: small ? 12 : 20, botW: small ? 26 : 44, alpha: 0.24, lean: w * 0.008 },
    ];
    if (!small) {
      silhouettes.push({ x: w * 0.17, topW: 16, botW: 34, alpha: 0.2, lean: -w * 0.006 });
    }

    // Water surface: fine, quiet low-contrast reflection ribbons instead of busy dashes
    const shimmerCount = Math.round((small ? 48 : 96) * (isOutro ? 1.18 : 1.55));
    for (let index = 0; index < shimmerCount; index += 1) {
      const angle = rand() * TAU;
      const shore = pondShoreR(angle);
      const ring = Math.sqrt(rand()) * 0.88 * shore;
      const roll = rand();
      pondShimmer.push({
        x: pondGeo.cx + Math.cos(angle) * pondGeo.rx * ring,
        y: pondGeo.cy + Math.sin(angle) * pondGeo.ry * ring * 0.9,
        len: 10 + rand() * (small ? 18 : 38),
        ph: rand() * TAU,
        a: 0.07 + rand() * 0.14,
        c: roll < 0.48 ? 10 : roll < 0.78 ? 2 : roll < 0.92 ? 4 : 3,
        s: 0.7 + rand() * 0.45,
      });
    }

    // Slow, nearly imperceptible concentric ripples
    for (let index = 0; index < (isOutro ? 3 : 4); index += 1) {
      ripples.push({
        x: pondGeo.cx + (rand() - 0.5) * pondGeo.rx * 0.85,
        y: pondGeo.cy + (rand() - 0.5) * pondGeo.ry * 0.65,
        ph: rand() * 14,
        dur: 9.5 + rand() * 4.5,
        max: 0.26 + rand() * 0.36,
      });
    }

    // Floating lily/fallen leaves bunched softly near the sheltered banks
    for (let bunch = 0; bunch < 4; bunch += 1) {
      const bx = pondGeo.cx + (rand() - 0.5) * pondGeo.rx * 1.1;
      const by = pondGeo.cy + (rand() - 0.5) * pondGeo.ry * 0.65;
      for (let index = 0; index < (small ? 7 : 13); index += 1) {
        pondLeaves.push({
          x: bx + gauss(rand) * 14,
          y: by + gauss(rand) * 5,
          ph: rand() * TAU,
          a: 0.24 + rand() * 0.32,
          c: rand() < 0.55 ? 1 : rand() < 0.88 ? 2 : 3,
          s: 1.4 + rand() * 1.6,
        });
      }
    }

    /* ---- 7. Subdued dusk grass bank framing the pond shore ---- */
    const bladeCount = isOutro ? (small ? 64 : 130) : small ? 150 : 340;
    for (let index = 0; index < bladeCount; index += 1) {
      const back = rand() < 0.5;
      const x = (index / bladeCount) * w + (rand() - 0.5) * 24;
      // Keep a calm low viewing window right in front of the still pond
      const distPond = Math.abs(x - pondGeo.cx) / Math.max(1, pondGeo.rx);
      const nearPond = distPond < 0.94;
      if (nearPond && rand() < 0.32) continue;
      const base = nearPond
        ? h * (0.976 + rand() * 0.028)
        : h * (0.945 + rand() * 0.055);
      const height =
        h *
        (0.028 + rand() * (isOutro ? 0.052 : 0.088)) *
        (small ? 0.82 : 1) *
        (back ? 0.58 : 1) *
        (nearPond ? 0.54 : 1);
      const lean = (rand() - 0.5) * 44;
      const phase = rand() * TAU;
      const steps = back ? 7 : 12;
      // Deeper dusk forest tones so the pond stays the calm focal anchor
      const color = back ? 5 : rand() < 0.32 ? 5 : rand() < 0.82 ? 1 : 2;
      for (let step = 0; step < steps; step += 1) {
        const u = step / steps;
        const [sx, sy] = scatter(rand, -Math.PI / 2, 1, 28, diag * 0.3);
        grass.push({
          x: x + lean * u * u,
          y: base - height * u,
          sx,
          sy,
          d: 0.22 + rand() * 0.24,
          a: back ? 0.26 + rand() * 0.28 : 0.38 + rand() * 0.32,
          c: color,
          s: 1 + rand() * 1.5,
          ph: phase + u,
          sp: 0.45 + rand() * 0.55,
          wob: 0.55 + u * 2.2,
        });
      }
    }

    /* ---- 8. Wildflowers & Ferns ---- */
    const flowerCount = isOutro ? (small ? 26 : 48) : small ? 48 : 92;
    for (let index = 0; index < flowerCount; index += 1) {
      const fx = rand() * w;
      const distPond = Math.abs(fx - pondGeo.cx) / Math.max(1, pondGeo.rx);
      if (distPond < 0.78 && rand() < 0.8) continue;
      const base = h * (0.948 + rand() * 0.048);
      const stem = h * (0.02 + rand() * 0.042);
      const lean = (rand() - 0.5) * 14;
      const phase = rand() * TAU;
      const bloom = rand();
      const petal = bloom < 0.6 ? 4 : bloom < 0.85 ? 3 : 2;
      for (let step = 0; step < 6; step += 1) {
        const u = step / 6;
        flowers.push({
          x: fx + lean * u * u,
          y: base - stem * u,
          sway: 0.4 + u * 1.6,
          a: 0.24 + rand() * 0.2,
          c: 5,
          s: 0.7 + rand() * 0.7,
          ph: phase + u,
        });
      }
      for (let petalIndex = 0; petalIndex < 6; petalIndex += 1) {
        const angle = (petalIndex / 6) * TAU + phase;
        flowers.push({
          x: fx + lean + Math.cos(angle) * 2.5,
          y: base - stem + Math.sin(angle) * 2.5,
          sway: 1.9,
          a: 0.42 + rand() * 0.3,
          c: petal,
          s: 0.9 + rand() * 0.8,
          ph: phase,
        });
      }
    }

    const fernCount = isOutro ? (small ? 3 : 5) : small ? 5 : 9;
    for (let index = 0; index < fernCount; index += 1) {
      const onRight = index >= fernCount * 0.65;
      const fx = onRight ? w * (0.8 + rand() * 0.16) : w * (0.04 + rand() * 0.18);
      const fy = h * (0.9 + rand() * 0.06);
      const length = h * (0.1 + rand() * 0.14);
      const dir = onRight ? -1 : rand() < 0.3 ? -1 : 1;
      const lean = dir * (0.45 + rand() * 0.75);
      const phase = rand() * TAU;
      const fronds = 26;
      for (let step = 0; step < fronds; step += 1) {
        const u = step / fronds;
        const px = fx + lean * length * u * u;
        const py = fy - length * u;
        const leaflets = u < 0.35 ? 2 : u < 0.7 ? 3 : 4;
        for (let leaf = 0; leaf < leaflets; leaf += 1) {
          const side = leaf % 2 === 0 ? -1 : 1;
          const spread = (1 - u * 0.5) * (small ? 3.2 : 5.5);
          ferns.push({
            x: px + side * spread * (0.4 + leaf * 0.3),
            y: py - leaf * 0.8,
            sway: 0.6 + u * 1.5,
            a: 0.28 + rand() * 0.3,
            c: rand() < 0.55 ? 1 : 2,
            s: 0.9 + rand() * 1.1,
            ph: phase + u * 2,
          });
        }
      }
    }

    // Bank shadow under the pond & grass
    const bank = ctx.createLinearGradient(0, h * 0.82, 0, h);
    bank.addColorStop(0, 'rgba(6, 14, 10, 0)');
    bank.addColorStop(0.55, 'rgba(5, 14, 10, 0.74)');
    bank.addColorStop(1, '#040a07');
    state.bank = bank;
    state.radius = withFlute ? clamp(Math.hypot(w, h) * 0.012, 8, 15) : 12;

    // Pond water gradient: lush deep emerald-teal center reflecting sky light
    const pondGrad = ctx.createRadialGradient(0, -pondGeo.rx * 0.1, 0, 0, 0, pondGeo.rx * 1.08);
    pondGrad.addColorStop(0, 'rgba(42, 118, 102, 0.88)');
    pondGrad.addColorStop(0.38, 'rgba(22, 68, 56, 0.92)');
    pondGrad.addColorStop(0.76, 'rgba(12, 36, 28, 0.88)');
    pondGrad.addColorStop(1, 'rgba(6, 18, 13, 0)');
    state.pondGrad = pondGrad;

    // Precomputed soft inverted canopy & moonlight reflection sheen (zero per-frame alloc)
    const pondSheen = ctx.createRadialGradient(
      pondGeo.rx * 0.08,
      -pondGeo.rx * 0.22,
      pondGeo.rx * 0.04,
      pondGeo.rx * 0.04,
      -pondGeo.rx * 0.04,
      pondGeo.rx * 0.72,
    );
    pondSheen.addColorStop(0, 'rgba(217, 194, 134, 0.16)');
    pondSheen.addColorStop(0.45, 'rgba(62, 168, 138, 0.12)');
    pondSheen.addColorStop(1, 'rgba(12, 36, 28, 0)');
    state.pondSheen = pondSheen;

    // Soft atmospheric canopy mist & low dusk horizon glow behind the trees
    const duskSky = ctx.createLinearGradient(0, 0, 0, h);
    duskSky.addColorStop(0, 'rgba(5, 13, 10, 0.5)');
    duskSky.addColorStop(0.54, 'rgba(13, 33, 25, 0.08)');
    duskSky.addColorStop(0.78, 'rgba(26, 68, 58, 0.16)');
    duskSky.addColorStop(0.9, 'rgba(64, 54, 34, 0.08)');
    duskSky.addColorStop(1, 'rgba(4, 10, 7, 0.45)');
    state.duskSky = duskSky;

    const mist = ctx.createRadialGradient(
      w * 0.48,
      h * 0.46,
      Math.min(w, h) * 0.06,
      w * 0.48,
      h * 0.46,
      Math.max(w, h) * 0.62,
    );
    mist.addColorStop(0, 'rgba(30, 76, 58, 0.14)');
    mist.addColorStop(0.52, 'rgba(16, 44, 34, 0.06)');
    mist.addColorStop(1, 'rgba(7, 17, 13, 0)');
    state.mist = mist;

    /* ---- Ambient spores & firefly motes ---- */
    const moteCount = Math.round((small ? 42 : 88) * 1.28);
    for (let index = 0; index < moteCount; index += 1) {
      const roll = rand();
      motes.push({
        x: rand() * w,
        y: rand() * h * 0.92,
        s: 0.6 + rand() * 1.4,
        a: 0.12 + rand() * 0.34,
        ph: rand() * TAU,
        sp: 0.15 + rand() * 0.42,
        drift: 4 + rand() * 14,
        c: roll < 0.62 ? 3 : roll < 0.85 ? 10 : 4,
      });
    }

    if (isOutro) {
      if (!glyphs.length) buildGlyphs();
      for (let index = 0; index < (small ? 7 : 12); index += 1) {
        const glyph = glyphs[Math.floor(rand() * glyphs.length)];
        if (!glyph) continue;
        const colorRoll = rand();
        drifters.push({
          glyph,
          x: 0.08 * w + rand() * 0.84 * w,
          y: h * (0.25 + rand() * 0.68),
          rise: 5 + rand() * 9,
          sway: 8 + rand() * 18,
          scale: (small ? 16 : 22) + rand() * (small ? 10 : 16),
          alpha: 0.14 + rand() * 0.2,
          dot: 1 + rand() * 0.8,
          ph: rand() * TAU,
          rot: (rand() - 0.5) * 0.4,
          c: colorRoll < 0.6 ? 3 : colorRoll < 0.86 ? 4 : 2,
        });
      }
    }

    if (reduced) draw(0);
  }

  function quadratic(a, b, c, t) {
    const u = 1 - t;
    return u * u * a + 2 * u * t * b + t * t * c;
  }

  function drawMotes(time, alpha) {
    if (alpha <= 0.01) return;
    const energy = state.audio;
    ctx.save();
    ctx.globalAlpha = alpha;
    for (const mote of motes) {
      const x =
        ((mote.x +
          time * mote.drift +
          Math.sin(time * 0.3 + mote.ph) * 14 +
          Math.sin(time * 1.3 + mote.ph * 2) * 26 * energy) %
          (state.w + 40)) -
        20;
      const y = mote.y + Math.cos(time * mote.sp + mote.ph) * (12 + energy * 7);
      const a = mote.a * (0.55 + 0.45 * Math.sin(time * mote.sp * 2 + mote.ph));
      ctx.fillStyle = SWATCH[mote.c][Math.min(STEPS, Math.round(a * STEPS))];
      const s = mote.s * (1 + energy * 0.35);
      ctx.fillRect(x, y, s, s);
    }
    ctx.restore();
  }

  function drawParticleList(list, time, progress, windMul = 1) {
    const { w, h } = state;
    const swirl = progress * 0.02;

    for (let index = 0; index < list.length; index += 1) {
      const p = list[index];
      let local = 0;
      if (progress > p.d) local = smoothstep(clamp((progress - p.d) / 0.42, 0, 1));

      const wob =
        Math.sin(time * p.sp + p.ph) *
        p.wob *
        windMul *
        (1 + local * 2.4) *
        (1 + state.audio * 0.42);
      const x = p.x + p.sx * local + wob + Math.sin(p.y * swirl + time * 0.4) * local * 10;
      const y = p.y + p.sy * local + Math.cos(time * p.sp * 0.9 + p.ph) * p.wob * 0.55;
      if (x < -40 || x > w + 40 || y < -40 || y > h + 40) continue;

      const shimmer = 0.8 + 0.2 * Math.sin(time * p.sp * 1.8 + p.ph * 2);
      const alpha = clamp(p.a * shimmer * (1 - local), 0, 1);
      if (alpha < 0.02) continue;

      const step = Math.min(STEPS, Math.max(0, Math.round(alpha * STEPS)));
      ctx.fillStyle = SWATCH[p.c][step];
      const s = p.s * (1 - local * 0.45);
      ctx.fillRect(x, y, s, s);
    }
  }

  function drawFluteField(time, progress) {
    if (!fluteField.length) return;
    const loosen = phaseWindow(progress, PHASES.assembled, PHASES.loosening);
    const blend = 1 - phaseWindow(progress, 0.72, PHASES.integrated);
    if (blend <= 0.01) return;

    for (let index = 0; index < fluteField.length; index += 1) {
      const p = fluteField[index];

      const peel = clamp((loosen - (1 - p.ft) * 0.3) / 0.7, 0, 1);
      const lift = p.lo * smoothstep(peel);
      const driftX = Math.sin(time * 0.5 + p.lp) * lift * 0.5;
      const driftY = Math.cos(time * 0.42 + p.lp * 1.6) * lift * 0.36 - lift * 0.18;

      const local = progress > p.md ? smoothstep(clamp((progress - p.md) / p.mv, 0, 1)) : 0;
      const billow = Math.sin(Math.PI * local) * p.tb;
      const turbulenceX = Math.sin(time * p.ts + p.lp + local * 5.2) * 14 * billow;
      const turbulenceY = Math.cos(time * p.ts * 0.8 + p.lp * 1.3 + local * 4.1) * 11 * billow;

      const attached = 1 - local;
      const idleX = Math.sin(time * p.sp + p.ph) * p.wob * attached;
      const idleY = Math.cos(time * p.sp * 0.85 + p.ph) * p.wob * 0.7 * attached;
      const baseX = local > 0 ? cubic(p.x, p.c1x, p.c2x, p.tx, local) : p.x;
      const baseY = local > 0 ? cubic(p.y, p.c1y, p.c2y, p.ty, local) : p.y;
      const x = baseX + (fluteNormal.x * lift + driftX + idleX) * attached + turbulenceX;
      const y = baseY + (fluteNormal.y * lift + driftY + idleY) * attached + turbulenceY;

      const shimmer = 0.82 + 0.18 * Math.sin(time * p.sp * 1.7 + p.ph * 2);
      const alpha = clamp(p.a * shimmer * blend * (1 - local * 0.25), 0, 1);
      if (alpha < 0.02) continue;

      const step = Math.min(STEPS, Math.max(0, Math.round(alpha * STEPS)));
      ctx.fillStyle = SWATCH[p.c][step];
      const size = p.s * (1 + billow * 0.3 - local * 0.15);
      ctx.fillRect(x, y, size, size);
    }
  }

  function drawGlow(time, progress, alpha) {
    if (!withFlute || alpha <= 0.01) return;
    const energy = state.audio;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let index = 0; index < emitters.length; index += 1) {
      const hole = emitters[index];
      const pulse = 0.5 + Math.sin(time * 1.3 + index * 0.9) * 0.5;
      const r = state.radius * (2.6 + pulse * 2.2) * (1 + energy * 0.35);
      const glow = ctx.createRadialGradient(hole.x, hole.y, 0, hole.x, hole.y, r);
      glow.addColorStop(
        0,
        `rgba(240, 213, 158, ${0.1 * alpha * (0.35 + pulse * 0.65) * (1 + energy * 0.8)})`,
      );
      glow.addColorStop(1, 'rgba(240, 213, 158, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(hole.x, hole.y, r, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawBursts(time, progress) {
    if (!bursts.length) return;
    ctx.save();
    for (const b of bursts) {
      const local = clamp((progress - b.delay) / b.dur, 0, 1);
      if (local <= 0.001) continue;
      const eased = 1 - Math.pow(1 - local, 3);
      const pop = 1 + Math.sin(Math.min(1, local * 1.15) * Math.PI) * 0.22;
      const x = b.ox + b.dx * eased + Math.sin(time * 0.6 + b.ph) * 7 * eased;
      const y =
        b.oy +
        b.dy * eased -
        Math.sin(eased * Math.PI) * b.lift +
        Math.cos(time * 0.5 + b.ph) * 6 * eased;
      const alpha =
        smoothstep(clamp(local / 0.14, 0, 1)) *
        (1 - smoothstep(clamp((local - 0.72) / 0.28, 0, 1))) *
        0.95;
      const step = Math.min(STEPS, Math.max(0, Math.round(alpha * STEPS)));
      ctx.fillStyle = SWATCH[b.c][step];
      const rot = b.rot + b.spin * eased * 2 + Math.sin(time * 0.4 + b.ph) * 0.07;
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      const scale = b.scale * pop * (0.6 + 0.4 * eased);
      for (const [gx, gy] of b.glyph) {
        ctx.fillRect(
          x + (gx * cos - gy * sin) * scale,
          y + (gx * sin + gy * cos) * scale,
          b.dot,
          b.dot,
        );
      }
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function drawDrifters(time) {
    if (!drifters.length) return;
    const { w, h } = state;
    const range = h * 0.72;
    for (const d of drifters) {
      let y = (d.y - 30 - time * d.rise) % range;
      y = ((y % range) + range) % range + 30;
      const x =
        d.x +
        Math.sin(time * 0.3 + d.ph) * (d.sway + state.audio * 10) +
        Math.sin(time * 0.13 + d.ph * 2) * 12;
      const alpha = d.alpha * (0.65 + 0.35 * Math.sin(time * 0.4 + d.ph * 2));
      if (alpha < 0.02 || x < -40 || x > w + 40) continue;
      const step = Math.min(STEPS, Math.max(0, Math.round(alpha * STEPS)));
      ctx.fillStyle = SWATCH[d.c][step];
      const cos = Math.cos(d.rot + Math.sin(time * 0.2 + d.ph) * 0.12);
      const sin = Math.sin(d.rot + Math.sin(time * 0.2 + d.ph) * 0.12);
      for (const [gx, gy] of d.glyph) {
        ctx.fillRect(
          x + (gx * cos - gy * sin) * d.scale,
          y + (gx * sin + gy * cos) * d.scale,
          d.dot,
          d.dot,
        );
      }
    }
  }

  function drawBank() {
    const { w, h } = state;
    ctx.fillStyle = state.bank;
    ctx.fillRect(0, h * 0.82, w, h * 0.18);
  }

  function drawPond(time) {
    const { cx, cy, rx, ry } = pondGeo;
    if (!rx) return;
    const ratio = ry / rx;

    // Organic irregular water body
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, ratio);
    ctx.fillStyle = state.pondGrad;
    ctx.beginPath();
    const segs = 44;
    for (let i = 0; i <= segs; i += 1) {
      const a = (i / segs) * TAU;
      const r = rx * pondShoreR(a);
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();

    // Subtle luminous shoreline lip
    ctx.strokeStyle = 'rgba(116, 174, 146, 0.18)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Soft inverted canopy & moonlight reflection sheen inside the water
    if (state.pondSheen) {
      ctx.fillStyle = state.pondSheen;
      ctx.fill();
    }

    // Subtle inverted dark tree reflections clipped cleanly inside the still pond
    if (silhouettes.length) {
      ctx.clip();
      ctx.fillStyle = 'rgba(6, 15, 11, 0.22)';
      const sway = Math.sin(time * 0.22) * 3;
      for (let i = 0; i < silhouettes.length; i += 1) {
        const s = silhouettes[i];
        const rxLocal = s.x - cx + sway * (i % 2 === 0 ? 1 : -0.7);
        if (Math.abs(rxLocal) > rx * 1.15) continue;
        ctx.fillRect(rxLocal - s.topW * 0.55, -rx * 0.95, s.topW * 1.1, rx * 1.9);
      }
    }
    ctx.restore();

    // Smooth dark mossy shore boulders
    ctx.save();
    for (const s of pondStones) {
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(s.rot);
      ctx.fillStyle = 'rgba(20, 30, 24, 0.82)';
      ctx.beginPath();
      ctx.ellipse(0, 0, s.rx, s.ry, 0, 0, TAU);
      ctx.fill();
      ctx.fillStyle = 'rgba(98, 128, 86, 0.24)';
      ctx.beginPath();
      ctx.ellipse(-s.rx * 0.14, -s.ry * 0.35, s.rx * 0.65, s.ry * 0.42, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();

    // Quiet dusk shimmer ribbons reflecting canopy light & moonlight
    const boost = isOutro ? 1.25 : 1;
    const energy = state.audio;
    for (const s of pondShimmer) {
      const drift =
        Math.sin(time * 0.14 + s.ph) * (3 + energy * 7) + Math.sin(time * 0.07 + s.ph * 2) * 3;
      const alpha = s.a * boost * (0.65 + 0.35 * Math.sin(time * 0.35 + s.ph));
      ctx.fillStyle = SWATCH[s.c][Math.min(STEPS, Math.max(0, Math.round(alpha * STEPS)))];
      ctx.fillRect(s.x + drift, s.y, s.len, s.s);
    }

    // Concentric ripples expanding very slowly
    ctx.save();
    ctx.lineWidth = 0.9;
    for (const r of ripples) {
      const t = ((time + r.ph) % r.dur) / r.dur;
      const rad = Math.max(1, r.max * rx * (0.16 + 0.84 * t));
      const alpha = (1 - t) * 0.34 * boost * (1 + energy * 0.4);
      const step = Math.min(STEPS, Math.max(0, Math.round(alpha * STEPS)));
      const halo = Math.min(STEPS, Math.max(0, Math.round(alpha * 0.3 * STEPS)));
      ctx.strokeStyle = SWATCH[10][halo];
      ctx.beginPath();
      ctx.ellipse(r.x, r.y, rad * 1.15, rad * 1.15 * ratio, 0, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = SWATCH[4][Math.min(step, Math.round(step * 0.55))];
      ctx.beginPath();
      ctx.ellipse(r.x, r.y, rad, rad * ratio, 0, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();

    // Floating leaves on the water surface
    for (const leaf of pondLeaves) {
      const x = leaf.x + Math.sin(time * 0.18 + leaf.ph) * 9 + Math.cos(time * 0.07 + leaf.ph) * 5;
      const y = leaf.y + Math.cos(time * 0.22 + leaf.ph) * 1.6;
      ctx.fillStyle = SWATCH[leaf.c][Math.min(STEPS, Math.max(0, Math.round(leaf.a * STEPS)))];
      ctx.fillRect(x, y, leaf.s * 2.1, leaf.s * 1.05);
    }

    // Reeds flanking the pond banks
    for (const r of reeds) {
      const sway = Math.sin(time * 0.42 + r.ph) * r.sway * (1 + energy * 0.45);
      ctx.fillStyle = SWATCH[r.c][Math.min(STEPS, Math.max(0, Math.round(r.a * STEPS)))];
      ctx.fillRect(r.x + sway, r.y, r.s, r.s * 1.4);
    }
  }

  function drawUnderstory(time) {
    const energy = state.audio;
    for (const f of flowers) {
      const sway = Math.sin(time * 0.46 + f.ph) * f.sway * (1 + energy * 0.45);
      const alpha = f.a * (0.85 + 0.15 * Math.sin(time * 0.8 + f.ph));
      ctx.fillStyle = SWATCH[f.c][Math.min(STEPS, Math.max(0, Math.round(alpha * STEPS)))];
      ctx.fillRect(f.x + sway, f.y, f.s, f.s);
    }
    for (const frond of ferns) {
      const sway = Math.sin(time * 0.36 + frond.ph) * frond.sway * (1 + energy * 0.45);
      const alpha = frond.a * (0.82 + 0.18 * Math.sin(time * 0.6 + frond.ph));
      ctx.fillStyle = SWATCH[frond.c][Math.min(STEPS, Math.max(0, Math.round(alpha * STEPS)))];
      ctx.fillRect(frond.x + sway, frond.y, frond.s * 1.5, frond.s);
    }
  }

  function drawGrass(time, progress) {
    const energy = state.audio;
    for (let index = 0; index < grass.length; index += 1) {
      const p = grass[index];
      let local = 0;
      if (progress > p.d) local = smoothstep(clamp((progress - p.d) / 0.4, 0, 1));
      const sway = Math.sin(time * 0.48 + p.ph) * p.wob * (1 + local * 2) * (1 + energy * 0.42);
      const alpha = clamp(p.a * (0.8 + 0.2 * Math.sin(time * p.sp + p.ph)) * (1 - local), 0, 1);
      if (alpha < 0.02) continue;
      const step = Math.min(STEPS, Math.max(0, Math.round(alpha * STEPS)));
      ctx.fillStyle = SWATCH[p.c][step];
      ctx.fillRect(
        p.x + p.sx * local + sway,
        p.y + p.sy * local,
        p.s * (1 - local * 0.4),
        p.s,
      );
    }
  }

  function drawSilhouettes(alpha) {
    if (!silhouettes.length || alpha <= 0.01) return;
    const { h } = state;
    ctx.save();
    ctx.globalAlpha = alpha;
    for (let i = 0; i < silhouettes.length; i += 1) {
      const s = silhouettes[i];
      ctx.fillStyle = SWATCH[5][Math.min(STEPS, Math.round(s.alpha * STEPS))];
      ctx.beginPath();
      ctx.moveTo(s.x - s.botW * 0.5, h);
      ctx.quadraticCurveTo(
        s.x - s.topW * 0.72 + s.lean,
        h * 0.48,
        s.x - s.topW * 0.5,
        0,
      );
      ctx.lineTo(s.x + s.topW * 0.5, 0);
      ctx.quadraticCurveTo(
        s.x + s.topW * 0.48 + s.lean,
        h * 0.5,
        s.x + s.botW * 0.5,
        h,
      );
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  function draw(time) {
    const { w, h, progress } = state;
    state.audio = audio ? clamp(Number(audio()) || 0, 0, 1) : 0;
    ctx.clearRect(0, 0, w, h);

    const zoom = 1 + progress * 0.05;
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(zoom, zoom);
    ctx.translate(-w / 2, -h / 2);

    // Subtle dusk sky wash & forest depth mist
    if (state.duskSky) {
      ctx.fillStyle = state.duskSky;
      ctx.fillRect(0, 0, w, h);
    }
    if (state.mist) {
      ctx.fillStyle = state.mist;
      ctx.fillRect(0, 0, w, h);
    }

    drawSilhouettes(isOutro ? 0.9 : clamp(1 - progress * 0.95, 0, 1));
    drawParticleList(backField, time, progress, 0.55);
    drawMotes(time, isOutro ? 1 : 1 - progress * 0.65);
    drawGlow(time, progress, clamp(1 - progress / 0.38, 0, 1));
    drawParticleList(field, time, progress, 1);
    drawFluteField(time, progress);
    drawBank();
    drawPond(time);
    drawUnderstory(time);
    drawDrifters(time);
    drawBursts(time, progress);
    drawGrass(time, progress);

    ctx.restore();
  }

  function loop(now) {
    if (!state.running) return;
    const seconds = now / 1000;
    state.time = seconds;
    draw(seconds);
    state.frame = requestAnimationFrame(loop);
  }

  function start() {
    if (reduced || state.running) return;
    state.running = true;
    state.frame = requestAnimationFrame(loop);
  }

  function stop() {
    state.running = false;
    if (state.frame) cancelAnimationFrame(state.frame);
    state.frame = 0;
  }

  layout();
  start();

  glyphTimer = window.setTimeout(() => {
    if (glyphs.length) return;
    buildGlyphs();
    layout();
  }, 260);
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => {
      window.clearTimeout(glyphTimer);
      glyphs = [];
      buildGlyphs();
      layout();
      if (reduced) draw(0);
    });
  }

  let resizeTimer = 0;
  window.addEventListener(
    'resize',
    () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        layout();
        if (reduced) draw(0);
      }, 140);
    },
    { passive: true },
  );

  if ('IntersectionObserver' in window) {
    new IntersectionObserver(
      (entries) => {
        state.visible = entries[0].isIntersecting;
        if (state.visible && !document.hidden) start();
        else stop();
      },
      { threshold: 0.01 },
    ).observe(host);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else if (state.visible) start();
  });

  return {
    setProgress(value) {
      state.progress = clamp(value, 0, 1);
    },
    render() {
      draw(state.time);
    },
    start,
    stop,
  };
}
