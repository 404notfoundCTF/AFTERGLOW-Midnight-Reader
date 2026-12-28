import crypto from 'node:crypto';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function hashSeed(input: string): number {
  const h = crypto.createHash('sha256').update(input).digest();
  return h.readUInt32BE(0);
}

/**
 * Generates a unique black-gold archive SVG cover seeded by (title, author, archiveNo)
 * so books without embedded cover images still have distinct visual identities.
 */
export function generateVirtualCoverSvg(opts: {
  title: string;
  author: string;
  archiveNo: string;
  format: string;
}): string {
  const seed = hashSeed(`${opts.archiveNo}|${opts.title}|${opts.author}`);
  const motif = seed % 5;
  const cx = 120 + ((seed >> 4) % 80); // 120..199
  const cy = 190 + ((seed >> 11) % 60); // 190..249
  const r1 = 36 + ((seed >> 17) % 28);
  const r2 = r1 + 14 + ((seed >> 21) % 16);
  const angle = (seed >> 25) % 180;
  const displayTitle = opts.title.slice(0, 18);
  const titleLine1 = displayTitle.slice(0, 9);
  const titleLine2 = displayTitle.slice(9, 18);

  let artwork = '';
  if (motif === 0) {
    artwork = `
      <circle cx="${cx}" cy="${cy}" r="${r2}" fill="none" stroke="#C69A63" stroke-opacity="0.32" stroke-width="1"/>
      <circle cx="${cx}" cy="${cy}" r="${r1}" fill="none" stroke="#E0BC88" stroke-opacity="0.72" stroke-width="1.2"/>
      <path d="M ${cx - r2 - 18} ${cy} L ${cx + r2 + 18} ${cy} M ${cx} ${cy - r2 - 18} L ${cx} ${cy + r2 + 18}" stroke="#C69A63" stroke-opacity="0.24" stroke-width="0.8"/>
      <circle cx="${cx + Math.round(Math.cos(angle) * r1)}" cy="${cy + Math.round(Math.sin(angle) * r1)}" r="3.5" fill="#E0BC88"/>
    `;
  } else if (motif === 1) {
    artwork = `
      <rect x="${160 - r2}" y="${215 - r2}" width="${r2 * 2}" height="${r2 * 2}" fill="none" stroke="#C69A63" stroke-opacity="0.35" stroke-width="1" transform="rotate(${angle} 160 215)"/>
      <rect x="${160 - r1}" y="${215 - r1}" width="${r1 * 2}" height="${r1 * 2}" fill="none" stroke="#E0BC88" stroke-opacity="0.7" stroke-width="1.2" transform="rotate(${angle + 45} 160 215)"/>
      <circle cx="160" cy="215" r="4" fill="#C69A63"/>
    `;
  } else if (motif === 2) {
    artwork = `
      <path d="M 70 250 Q 160 ${150 + (seed % 50)} 250 250" fill="none" stroke="#E0BC88" stroke-opacity="0.68" stroke-width="1.2"/>
      <path d="M 70 264 Q 160 ${168 + (seed % 45)} 250 264" fill="none" stroke="#C69A63" stroke-opacity="0.35" stroke-width="0.9"/>
      <path d="M 70 278 Q 160 ${186 + (seed % 40)} 250 278" fill="none" stroke="#C69A63" stroke-opacity="0.2" stroke-width="0.8"/>
      <circle cx="${120 + (seed % 80)}" cy="186" r="10" fill="none" stroke="#E0BC88" stroke-width="1.2"/>
    `;
  } else if (motif === 3) {
    artwork = `
      <line x1="72" y1="168" x2="248" y2="262" stroke="#C69A63" stroke-opacity="0.28" stroke-width="1"/>
      <line x1="248" y1="168" x2="72" y2="262" stroke="#C69A63" stroke-opacity="0.28" stroke-width="1"/>
      <polygon points="160,${215 - r1} ${160 + r1},215 160,${215 + r1} ${160 - r1},215" fill="none" stroke="#E0BC88" stroke-opacity="0.78" stroke-width="1.2"/>
      <circle cx="160" cy="215" r="${Math.round(r1 * 0.42)}" fill="none" stroke="#C69A63" stroke-opacity="0.55" stroke-width="1"/>
    `;
  } else {
    const bars = Array.from({ length: 7 }, (_, i) => {
      const h = 24 + (((seed >> (i * 3)) & 0x7) * 9);
      const x = 94 + i * 21;
      return `<line x1="${x}" y1="${255 - h}" x2="${x}" y2="255" stroke="#C69A63" stroke-opacity="${0.28 + (i % 3) * 0.22}" stroke-width="1.4"/>`;
    }).join('');
    artwork = `${bars}<line x1="82" y1="255" x2="238" y2="255" stroke="#E0BC88" stroke-opacity="0.5" stroke-width="1"/>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="460" viewBox="0 0 320 460">
  <defs>
    <pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse">
      <path d="M 20 0 L 0 0 0 20" fill="none" stroke="#C69A63" stroke-opacity="0.06" stroke-width="0.7"/>
    </pattern>
  </defs>
  <rect width="320" height="460" fill="#111011"/>
  <rect width="320" height="460" fill="url(#grid)"/>
  <rect x="14" y="14" width="292" height="432" fill="none" stroke="#C69A63" stroke-opacity="0.38" stroke-width="1"/>
  <rect x="20" y="20" width="280" height="420" fill="none" stroke="#C69A63" stroke-opacity="0.14" stroke-width="0.7"/>

  <text x="34" y="48" font-family="JetBrains Mono, monospace" font-size="11" letter-spacing="2" fill="#C69A63">${esc(opts.archiveNo)}</text>
  <text x="286" y="48" text-anchor="end" font-family="JetBrains Mono, monospace" font-size="10" letter-spacing="1.5" fill="#8E8880">${esc(opts.format.toUpperCase())}</text>
  <line x1="34" y1="60" x2="286" y2="60" stroke="#C69A63" stroke-opacity="0.22" stroke-width="0.8"/>

  ${artwork}

  <line x1="34" y1="312" x2="286" y2="312" stroke="#C69A63" stroke-opacity="0.22" stroke-width="0.8"/>
  <text x="160" y="348" text-anchor="middle" font-family="Inter, PingFang SC, Noto Sans SC, sans-serif" font-size="20" font-weight="600" fill="#E6E0D6">${esc(titleLine1)}</text>
  ${titleLine2 ? `<text x="160" y="376" text-anchor="middle" font-family="Inter, PingFang SC, Noto Sans SC, sans-serif" font-size="19" font-weight="600" fill="#E6E0D6">${esc(titleLine2)}</text>` : ''}
  <text x="160" y="406" text-anchor="middle" font-family="Inter, PingFang SC, Noto Sans SC, sans-serif" font-size="12" fill="#8E8880">${esc(opts.author.slice(0, 22))}</text>
  <text x="160" y="430" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="9" letter-spacing="2.4" fill="#C69A63" fill-opacity="0.65">AFTERGLOW</text>
</svg>`;
}
