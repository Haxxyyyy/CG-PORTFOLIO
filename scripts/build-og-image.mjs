import sharp from 'sharp';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const featherPath = path.join(root, 'public', 'assets', 'peacock-feather.webp');
const handsPath = path.join(root, 'public', 'assets', 'flute-hands.webp');
const outPath = path.join(root, 'public', 'og-image.jpg');

const W = 1200;
const H = 630;

// Softly darkened background still on the right half blended into deep dusk forest.
const bgStill = await sharp(handsPath)
  .resize(W, H, { fit: 'cover', position: 'center' })
  .modulate({ brightness: 0.34, saturation: 0.55 })
  .toBuffer();

// Subtle graded peacock feather accent on the right.
const feather = await sharp(featherPath)
  .resize({ height: 420, fit: 'inside' })
  .modulate({ brightness: 0.85, saturation: 0.8 })
  .rotate(24, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .resize({ width: 520, height: 550, fit: 'inside' })
  .png()
  .toBuffer();

const overlaySvg = Buffer.from(`<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="scrim" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#050e0a" stop-opacity="0.98"/>
      <stop offset="56%" stop-color="#07130e" stop-opacity="0.9"/>
      <stop offset="100%" stop-color="#091a14" stop-opacity="0.48"/>
    </linearGradient>
    <radialGradient id="pond" cx="62%" cy="94%" r="48%">
      <stop offset="0%" stop-color="#266e5e" stop-opacity="0.34"/>
      <stop offset="60%" stop-color="#113429" stop-opacity="0.12"/>
      <stop offset="100%" stop-color="#07110d" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="rule" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#d9b165" stop-opacity="0.85"/>
      <stop offset="100%" stop-color="#d9b165" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#scrim)"/>
  <rect width="${W}" height="${H}" fill="url(#pond)"/>
  <rect x="34" y="34" width="${W - 68}" height="${H - 68}" fill="none" stroke="rgba(217,177,101,0.22)" stroke-width="1"/>

  <text x="84" y="138" fill="#d9b165" font-family="Consolas, 'Courier New', monospace" font-size="16" letter-spacing="5">BANSURI · NORTH INDIAN CLASSICAL &amp; LIVE</text>
  <text x="84" y="252" fill="#f2eee1" font-family="Georgia, 'Times New Roman', serif" font-size="88" font-weight="400">Chinmay Goud</text>
  <text x="84" y="330" fill="#ecd39a" font-family="Georgia, 'Times New Roman', serif" font-style="italic" font-size="44" font-weight="400">Breath, made luminous.</text>

  <rect x="84" y="376" width="380" height="1.5" fill="url(#rule)"/>

  <text x="84" y="432" fill="#c9c4b2" font-family="Segoe UI, Arial, sans-serif" font-size="24">Classical raga, weddings, celebrations, clubs &amp; orchestras.</text>
  <text x="84" y="472" fill="#a9bc8e" font-family="Segoe UI, Arial, sans-serif" font-size="21">Listen to samples &amp; check availability for live performances.</text>

  <text x="84" y="556" fill="#a9bc8e" font-family="Consolas, 'Courier New', monospace" font-size="14" letter-spacing="4">CG-PORTFOLIO-DUSKY.VERCEL.APP</text>
</svg>`);

await sharp(bgStill)
  .composite([
    { input: overlaySvg, top: 0, left: 0 },
    { input: feather, top: 36, left: 670, blend: 'over' },
  ])
  .jpeg({ quality: 88, mozjpeg: true })
  .toFile(outPath);

console.log('Generated', outPath);
