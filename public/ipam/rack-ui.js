// Rack-Dokumentation: Racks mit Vorder- und Rückansicht, Einbauten mit detailreicher Front je Geräteart,
// Ziehen auf der HE-Skala, Kennzahlen (HE, Leistung, Gewicht), Export und Druck.
import { t, locale } from './i18n.js';
import { attachZoomPan, ZMIN, ZMAX } from './zoom-pan.js';
// Stilregeln der Zeichnung nur für diese Zeichnung: sonst gelten .mono, .seg … im ganzen Netzplan
const scopeCss = (css, cls) => css.replace(/(^|\})\s*([^{}@]+)\{/g, (m, b, sel) => `${b}${sel.split(',').map(x => `.${cls} ${x.trim()}`).join(',')}{`);

const UH = 24; // Höhe einer HE in Pixeln
const DW = 270; // Breite der 19"-Einbaufläche
const RAIL = 18; // Breite der Profilschienen
const CAP = 24; // Dach/Boden
const SIDE = 16; // Kanal für 0-HE-Geräte
const NUM = 26; // Spalte für HE-Nummern

export const KINDS = {
  server: { label: 'Server', u: 1 }, switch: { label: 'Switch', u: 1 }, router: { label: 'Router', u: 1 }, firewall: { label: 'Firewall', u: 1 },
  patch: { label: 'Patchfeld', u: 1 }, storage: { label: 'Storage', u: 2 }, ups: { label: 'USV', u: 2 }, pdu: { label: 'PDU', u: 1 },
  shelf: { label: 'Fachboden', u: 1 }, cable: { label: 'Kabelführung', u: 1 }, blank: { label: 'Blende', u: 1 }, kvm: { label: 'KVM / Konsole', u: 1 }, other: { label: 'Sonstiges', u: 1 }
};
const STATUS = { active: 'in Betrieb', planned: 'geplant', spare: 'Reserve', retired: 'außer Betrieb' };
const THEME = {
  dark: { bg: '#141920', text: '#d3d9e0', muted: '#8b95a0', frame: '#2a3038', frame2: '#1d2228', rail: '#3a414a', hole: '#11151a', slot: '#1a1f26', slot2: '#1d232a', num: '#6f7883', sel: '#e0b25a', title: '#eef2f6' },
  light: { bg: '#ffffff', text: '#2b333c', muted: '#5b6570', frame: '#c9ced5', frame2: '#e3e6ea', rail: '#b4bac2', hole: '#f3f4f6', slot: '#f6f7f9', slot2: '#eef0f3', num: '#7a838d', sel: '#c98a1c', title: '#1f2730' }
};
// gedämpfte Gerätefarben (Front) – Grundton, Kante, Akzent
const SKIN = {
  server: ['#3a434e', '#4b5563', '#7fa5ca'], switch: ['#2f4560', '#3e5878', '#9ec3e6'], router: ['#34505f', '#456677', '#9fd0d8'], firewall: ['#5b3b39', '#734a47', '#e3a29b'],
  patch: ['#33383f', '#444b54', '#c9ced5'], storage: ['#3d4652', '#4f5a68', '#a9b8c8'], ups: ['#3b3f45', '#4c5158', '#9be29b'], pdu: ['#41393a', '#554a4b', '#e8c46a'],
  shelf: ['#4a5058', '#5b626b', '#aab2bb'], cable: ['#2c3137', '#3a4048', '#7e8893'], blank: ['#2b3036', '#353b42', '#59616b'], kvm: ['#363c44', '#474f59', '#a9cdee'], other: ['#3f4650', '#505864', '#aab2bb']
};
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmtN = (v, d = 0) => Number(v).toLocaleString(locale(), { maximumFractionDigits: d });

// ---------- Gerätefronten ----------
function face(it, w, hgt, P, ghost, full = true) {
  return faceRaw(it, w, hgt, P, ghost, full).replace(/width="-[\d.]+"/g, 'width="0"');
}
function faceRaw(it, w, hgt, P, ghost, full) {
  const [base, edge, acc] = SKIN[it.kind] || SKIN.other;
  const o = [];
  const r = 2;
  o.push(`<rect x="0" y="0.5" width="${w}" height="${hgt - 1}" rx="${r}" fill="${base}" stroke="${edge}" stroke-width="1"/>`);
  o.push(`<rect x="0" y="0.5" width="${w}" height="${Math.min(6, hgt / 3)}" rx="${r}" fill="#ffffff" fill-opacity=".05"/>`);
  if (ghost) return o.join('');
  const ears = full ? `<rect x="2" y="${hgt / 2 - 3}" width="3" height="6" rx="1" fill="#000" fill-opacity=".35"/><rect x="${w - 5}" y="${hgt / 2 - 3}" width="3" height="6" rx="1" fill="#000" fill-opacity=".35"/>` : '';
  const led = (x, y, c = '#8fd68f') => `<circle cx="${x}" cy="${y}" r="1.3" fill="${c}"/>`;
  const label = (x, maxW) => {
    const txt = String(it.name || '').slice(0, Math.max(4, Math.floor(maxW / 5.4)));
    return `<rect x="${x}" y="${Math.min(hgt / 2 - 6, 3)}" width="${maxW}" height="12" rx="1.5" fill="#000" fill-opacity=".28"/><text x="${x + 4}" y="${Math.min(hgt / 2 - 6, 3) + 9}" class="rk-lbl">${esc(txt)}</text>`;
  };
  const ports = (x, y, n, pw = 5.2, ph = 4.6, gap = 1.2, rows = 1) => {
    let s = '';
    const per = Math.ceil(n / rows);
    for (let rr = 0; rr < rows; rr++) for (let i = 0; i < per && rr * per + i < n; i++) {
      const px = x + i * (pw + gap) + Math.floor(i / 6) * 3;
      s += `<rect x="${px.toFixed(1)}" y="${(y + rr * (ph + 1.6)).toFixed(1)}" width="${pw}" height="${ph}" rx=".6" fill="#0e1217" stroke="#000" stroke-opacity=".4" stroke-width=".5"/>`;
    }
    return s;
  };
  const vents = (x, y, ww, hh) => { let s = ''; for (let vx = x; vx < x + ww - 2; vx += 4) s += `<rect x="${vx}" y="${y}" width="2" height="${hh}" rx="1" fill="#000" fill-opacity=".28"/>`; return s; };
  const k = it.kind;
  if (k === 'blank') {
    o.push(ears);
    if (hgt > UH) o.push(vents(14, 5, w - 28, hgt - 10));
    return o.join('');
  }
  if (k === 'cable') {
    o.push(ears);
    for (let x = 24; x < w - 24; x += 34) o.push(`<rect x="${x}" y="${hgt / 2 - 6}" width="18" height="12" rx="5" fill="none" stroke="${acc}" stroke-opacity=".55" stroke-width="1.4"/>`);
    o.push(`<rect x="12" y="${hgt / 2 - 1}" width="${w - 24}" height="2" fill="#000" fill-opacity=".35"/>`);
    return o.join('');
  }
  if (k === 'shelf') {
    o.push(`<rect x="6" y="${hgt - 6}" width="${w - 12}" height="4" rx="1" fill="${acc}" fill-opacity=".35"/>`, ears);
    o.push(`<text x="${w / 2}" y="${hgt / 2 + 3}" class="rk-sub" text-anchor="middle">${esc(it.name)}</text>`);
    return o.join('');
  }
  o.push(ears);
  const lw = Math.min(92, w * (full ? 0.34 : 0.5));
  o.push(label(full ? 10 : 4, lw));
  const x0 = (full ? 10 : 4) + lw + 6;
  const room = w - x0 - 12;
  if (k === 'switch' || k === 'router' || k === 'firewall') {
    const n = Math.max(4, Math.min(it.ports || (k === 'switch' ? 24 : 8), 52));
    const rows = n > 24 && hgt >= UH ? 2 : 1;
    const per = Math.ceil(n / rows);
    const pw = Math.max(3.2, Math.min(5.2, (room - 40 - Math.floor(per / 6) * 3) / per - 1.2));
    o.push(ports(x0, hgt / 2 - (rows === 2 ? 5.4 : 2.4), n, pw, rows === 2 ? 4 : 4.6, 1.2, rows));
    const sx = w - 40;
    for (let i = 0; i < 4; i++) o.push(`<rect x="${sx + i * 7}" y="${hgt / 2 - 3}" width="5.5" height="6" rx=".6" fill="#0b0e12" stroke="${acc}" stroke-opacity=".45" stroke-width=".5"/>`);
    o.push(led(x0 - 4, hgt / 2 - 4, acc), led(x0 - 4, hgt / 2 + 2));
    if (k === 'firewall') o.push(`<rect x="10" y="${hgt - 4}" width="${lw}" height="2" rx="1" fill="${acc}" fill-opacity=".6"/>`);
  } else if (k === 'patch') {
    const n = Math.max(6, Math.min(it.ports || 24, 48));
    const rows = n > 24 ? 2 : 1;
    const per = Math.ceil(n / rows);
    const pw = Math.max(3.6, Math.min(6, (room - Math.floor(per / 6) * 3) / per - 1.4));
    o.push(ports(x0, hgt / 2 - (rows === 2 ? 5.4 : 2), n, pw, rows === 2 ? 4 : 4.6, 1.4, rows));
  } else if (k === 'server' || k === 'storage') {
    const rows = Math.max(1, Math.min(4, Math.round(hgt / UH) * (k === 'storage' ? 2 : 1)));
    const cols = k === 'storage' ? 6 : 8;
    const bw = (room - 30) / cols - 2;
    const bh = (hgt - 8) / rows - 2;
    for (let rr = 0; rr < rows; rr++) for (let c = 0; c < cols; c++) {
      const bx = x0 + c * (bw + 2), by = 4 + rr * (bh + 2);
      o.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx=".8" fill="#000" fill-opacity=".3" stroke="${edge}" stroke-width=".5"/>`, led(bx + bw - 2.5, by + 2.5, c % 3 ? acc : '#8fd68f'));
    }
    o.push(`<circle cx="${w - 18}" cy="${hgt / 2}" r="3.2" fill="none" stroke="${acc}" stroke-width="1.1"/>`, led(w - 18, hgt / 2, '#8fd68f'));
  } else if (k === 'ups') {
    o.push(`<rect x="${x0}" y="${hgt / 2 - 7}" width="44" height="14" rx="1.5" fill="#0b1a12" stroke="${acc}" stroke-opacity=".5" stroke-width=".6"/><text x="${x0 + 22}" y="${hgt / 2 + 3}" class="rk-lcd" text-anchor="middle">${esc(it.power_w ? `${fmtN(it.power_w)} W` : 'ONLINE')}</text>`);
    o.push(vents(x0 + 56, 5, room - 80, hgt - 10));
    for (let i = 0; i < 3; i++) o.push(`<circle cx="${w - 34 + i * 9}" cy="${hgt / 2}" r="2.4" fill="none" stroke="${acc}" stroke-width="1"/>`);
  } else if (k === 'pdu') {
    const n = Math.max(4, Math.min(it.ports || 8, 16));
    for (let i = 0; i < n; i++) o.push(`<rect x="${x0 + i * ((room - 10) / n)}" y="${hgt / 2 - 4}" width="${(room - 10) / n - 3}" height="8" rx="1.5" fill="#0e1217" stroke="${acc}" stroke-opacity=".35" stroke-width=".6"/>`);
  } else if (k === 'kvm') {
    o.push(`<rect x="${x0}" y="4" width="${room - 20}" height="${hgt - 8}" rx="1.5" fill="#0d1116" stroke="${acc}" stroke-opacity=".35" stroke-width=".6"/>`);
    for (let x = x0 + 6; x < x0 + room - 30; x += 6) o.push(`<rect x="${x}" y="${hgt / 2 - 1.5}" width="4" height="3" rx=".5" fill="${acc}" fill-opacity=".25"/>`);
  } else {
    o.push(vents(x0, 5, room - 20, hgt - 10), led(w - 16, hgt / 2, acc));
  }
  if (hgt >= UH * 2 && it.model) o.push(`<text x="14" y="${hgt - 6}" class="rk-sub">${esc(it.model)}</text>`);
  return o.join('');
}

// ---------- ein Rack zeichnen (eine Seite) ----------
// Rückgabe: Gruppe mit allen Einbauten; Koordinaten: links oben = (0,0)
export const FRAME_W = SIDE + RAIL + DW + RAIL + SIDE;
function drawSide(rack, side, P, sel, drag, { nums = true } = {}) {
  const H = rack.height_u;
  const top = U => (rack.numbering === 'top' ? (U - 1) * UH : (H - U) * UH); // Oberkante der HE U
  const iw = FRAME_W;
  const o = [];
  const x0 = nums ? NUM : 0; // Rahmen beginnt nach der Nummern-Spalte
  // Rahmen
  o.push(`<rect x="${x0}" y="0" width="${iw}" height="${H * UH + CAP * 2}" rx="6" fill="${P.frame}"/>`);
  o.push(`<rect x="${x0 + 3}" y="3" width="${iw - 6}" height="${CAP - 6}" rx="3" fill="${P.frame2}"/><rect x="${x0 + 3}" y="${H * UH + CAP + 3}" width="${iw - 6}" height="${CAP - 6}" rx="3" fill="${P.frame2}"/>`);
  for (let vx = x0 + 30; vx < x0 + iw - 30; vx += 10) o.push(`<rect x="${vx}" y="9" width="5" height="${CAP - 18}" rx="2" fill="#000" fill-opacity=".25"/>`);
  const y0 = CAP;
  const dx = x0 + SIDE + RAIL;
  // Einbaufläche, Schienen mit Lochung, HE-Linien und Nummern
  o.push(`<rect x="${x0 + SIDE}" y="${y0}" width="${RAIL * 2 + DW}" height="${H * UH}" fill="${P.slot}"/>`);
  for (let U = 1; U <= H; U++) {
    const y = y0 + top(U);
    if (U % 2) o.push(`<rect x="${dx}" y="${y}" width="${DW}" height="${UH}" fill="${P.slot2}"/>`);
    o.push(`<rect data-slot="${U}" data-face="${side}" x="${dx}" y="${y}" width="${DW}" height="${UH}" fill="transparent" class="rk-free"/>`);
    for (const [rx, anchor, nx] of [[x0 + SIDE, 'end', x0 - 4], [x0 + SIDE + RAIL + DW, 'start', x0 + iw + 4]]) {
      for (let k = 0; k < 3; k++) o.push(`<rect x="${rx + RAIL / 2 - 2.2}" y="${y + 3.5 + k * 7}" width="4.4" height="4.4" rx=".6" fill="${P.hole}"/>`);
      if (nums) o.push(`<text x="${nx}" y="${y + UH / 2 + 3}" class="rk-num" text-anchor="${anchor}">${U}</text>`);
    }
  }
  o.push(`<rect x="${x0 + SIDE}" y="${y0}" width="${RAIL}" height="${H * UH}" fill="${P.rail}" fill-opacity=".55"/><rect x="${x0 + SIDE + RAIL + DW}" y="${y0}" width="${RAIL}" height="${H * UH}" fill="${P.rail}" fill-opacity=".55"/>`);
  for (const rx of [x0 + SIDE, x0 + SIDE + RAIL + DW]) for (let U = 1; U <= H; U++) for (let k = 0; k < 3; k++) o.push(`<rect x="${rx + RAIL / 2 - 2.2}" y="${y0 + top(U) + 3.5 + k * 7}" width="4.4" height="4.4" rx=".6" fill="${P.hole}"/>`);
  // Einbauten dieser Seite; volle Tiefe der anderen Seite als Schatten
  const items = rack.items || [];
  for (const it of items) {
    if (it.u_pos === null || it.u_pos === undefined) continue;
    const mine = it.face === side;
    if (!mine && it.depth !== 'full') continue;
    const pos = drag && drag.id === it.id ? drag.u : it.u_pos;
    const xf = drag && drag.id === it.id ? drag.x : it.x_frac ?? 0;
    const full = (it.w_frac ?? 1) >= 0.99;
    const ix = dx + 1 + xf * (DW - 2), iwid = (it.w_frac ?? 1) * (DW - 2);
    // Fachboden ohne HE: dünner Boden an der Unterkante der HE
    if (it.u_height === 0) {
      const yb = y0 + top(pos) + UH;
      o.push(`<g data-item="${it.id}" data-face="${side}" class="rk-item${mine ? '' : ' ghost'}" transform="translate(${ix},${yb - 4})"><rect x="0" y="0" width="${iwid}" height="4" rx="1" fill="${SKIN.shelf[1]}"/><rect x="0" y="0" width="${iwid}" height="1.5" fill="#ffffff" fill-opacity=".18"/>`
        + `<rect x="-1" y="-3" width="3" height="7" fill="${SKIN.shelf[0]}"/><rect x="${iwid - 2}" y="-3" width="3" height="7" fill="${SKIN.shelf[0]}"/>`
        + (sel === it.id ? `<rect x="-3" y="-4" width="${iwid + 6}" height="10" rx="3" fill="none" stroke="${P.sel}" stroke-width="2"/>` : '') + '</g>');
      continue;
    }
    const yy = y0 + (rack.numbering === 'top' ? top(pos) : top(pos + it.u_height - 1));
    const hh = it.u_height * UH;
    const planned = it.status === 'planned' || it.status === 'retired';
    o.push(`<g data-item="${it.id}" data-face="${side}" class="rk-item${mine ? '' : ' ghost'}${planned ? ' planned' : ''}" transform="translate(${ix},${yy})">${face(it, iwid, hh, P, !mine, full)}`
      + (mine ? '' : `<rect x="0" y="0.5" width="${iwid}" height="${hh - 1}" fill="url(#rk-hatch)"/><text x="${iwid / 2}" y="${hh / 2 + 3}" class="rk-ghost" text-anchor="middle">${esc(it.name)} · ${esc(side === 'rear' ? t('Vorderseite') : t('Rückseite'))}</text>`)
      + (it.status === 'spare' ? `<rect x="${iwid - 44}" y="2" width="36" height="9" rx="2" fill="#c9ad72" fill-opacity=".85"/><text x="${iwid - 26}" y="9" class="rk-tag" text-anchor="middle">${esc(t('Reserve'))}</text>` : '')
      + (planned ? `<rect x="0" y="0.5" width="${iwid}" height="${hh - 1}" rx="2" fill="none" stroke="${P.sel}" stroke-dasharray="4 3" stroke-width="1"/>` : '')
      + (sel === it.id ? `<rect x="-2" y="-1.5" width="${iwid + 4}" height="${hh + 3}" rx="3" fill="none" stroke="${P.sel}" stroke-width="2"/>` : '')
      + '</g>');
  }
  // 0 HE (seitlich)
  for (const it of items.filter(x => (x.u_pos === null || x.u_pos === undefined) && x.side && x.face === side)) {
    const sx = it.side === 'left' ? x0 + 2 : x0 + iw - SIDE + 2;
    o.push(`<g data-item="${it.id}" class="rk-item" transform="translate(${sx},${y0 + 4})"><rect width="${SIDE - 4}" height="${H * UH - 8}" rx="3" fill="${SKIN.pdu[0]}" stroke="${SKIN.pdu[1]}"/>`
      + Array.from({ length: Math.floor((H * UH - 20) / 16) }, (_, i) => `<rect x="2.5" y="${8 + i * 16}" width="${SIDE - 9}" height="9" rx="1.5" fill="#0e1217"/>`).join('')
      + (sel === it.id ? `<rect x="-2" y="-2" width="${SIDE}" height="${H * UH - 4}" rx="4" fill="none" stroke="${P.sel}" stroke-width="2"/>` : '') + '</g>');
  }
  return { svg: o.join(''), width: nums ? NUM * 2 + iw : iw, height: H * UH + CAP * 2 };
}

export function drawRack(rack, { theme = 'dark', sel = null, drag = null, title = true } = {}) {
  const P = THEME[theme] || THEME.dark;
  const F = drawSide(rack, 'front', P, sel, drag), R = drawSide(rack, 'rear', P, sel, drag);
  const gap = 60, head = title ? 88 : 30;
  const W = F.width + gap + R.width + 40, H = head + F.height + 40;
  const css = `text{font-family:Inter,"Segoe UI",Arial,sans-serif;fill:${P.text}}
    .rk-num{font-family:"JetBrains Mono",Consolas,monospace;font-size:9px;fill:${P.num}}.rk-lbl{font-size:8.5px;font-weight:700;fill:#e9eef3}.rk-sub{font-size:8px;fill:#c3cad2}
    .rk-lcd{font-family:"JetBrains Mono",Consolas,monospace;font-size:7.5px;fill:#9be29b}.rk-tag{font-size:6.5px;font-weight:700;fill:#1b1b1b}
    .rk-ghost{font-size:8px;fill:#c3cad2;font-style:italic}.ghost{opacity:.45}.planned{opacity:.6}
    .rk-head{font-size:15px;font-weight:700;fill:${P.title}}.rk-meta{font-size:10px;fill:${P.muted}}.rk-side{font-size:10.5px;font-weight:600;fill:${P.muted};letter-spacing:.08em}`;
  const hatch = '<pattern id="rk-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2" height="6" fill="#ffffff" fill-opacity=".08"/></pattern>';
  const meta = [rack.room && `${t('Raum')} ${rack.room}`, rack.row_pos && `${t('Position')} ${rack.row_pos}`, `${rack.height_u} ${t('HE')}`, `${rack.width_mm} × ${rack.depth_mm} mm`, rack.vendor && [rack.vendor, rack.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" class="rksvg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><defs>${hatch}</defs><style>${scopeCss(css, 'rksvg')}</style><rect width="${W}" height="${H}" fill="${P.bg}"/>`
    + (title ? `<text x="20" y="28" class="rk-head">${esc(rack.name)}</text><text x="20" y="46" class="rk-meta">${esc(meta)}</text>` : '')
    + `<text x="${20 + F.width / 2}" y="${head - 12}" class="rk-side" text-anchor="middle">${esc(t('VORDERSEITE'))}</text><text x="${20 + F.width + gap + R.width / 2}" y="${head - 12}" class="rk-side" text-anchor="middle">${esc(t('RÜCKSEITE'))}</text>`
    + `<g transform="translate(20,${head})">${F.svg}</g><g transform="translate(${20 + F.width + gap},${head})">${R.svg}</g></svg>`;
  return { svg, width: W, height: H, head, sideW: F.width, gap };
}

// belegte HE je Seite (volle Tiefe zählt auf beiden Seiten)
export function usage(rack) {
  const occ = { front: new Set(), rear: new Set() };
  for (const it of rack.items || []) {
    if (it.u_pos === null || it.u_pos === undefined || it.u_height === 0) continue;
    for (let u = it.u_pos; u < it.u_pos + it.u_height; u++) {
      if (it.face === 'front' || it.depth === 'full') occ.front.add(u);
      if (it.face === 'rear' || it.depth === 'full') occ.rear.add(u);
    }
  }
  const power = (rack.items || []).filter(i => i.status !== 'retired').reduce((n, i) => n + (Number(i.power_w) || 0), 0);
  const weight = (rack.items || []).reduce((n, i) => n + (Number(i.weight_kg) || 0), 0);
  return { front: occ.front.size, rear: occ.rear.size, occ, power, weight };
}
// ist ab HE u Platz? (Breite x..x+w als Anteil; 0 HE = Fachboden, braucht nur eine gültige HE)
const freeAt = (rack, face, height, depth, skipId = null, x = 0, w = 1) => {
  const others = (rack.items || []).filter(it => it.id !== skipId && it.u_pos !== null && it.u_pos !== undefined && it.u_height > 0
    && (it.face === face || it.depth === 'full' || depth === 'full') && !((it.x_frac ?? 0) >= x + w - 0.001 || x >= (it.x_frac ?? 0) + (it.w_frac ?? 1) - 0.001));
  return u => {
    if (u < 1 || u + Math.max(1, height) - 1 > rack.height_u || x + w > 1.001) return false;
    if (height === 0) return true;
    return !others.some(o => u <= o.u_pos + o.u_height - 1 && u + height - 1 >= o.u_pos);
  };
};
// Raumansicht: alle Racks eines Raums in Frontansicht nebeneinander, maßstabsgetreu (mm), Wandracks in Montagehöhe
const K = 0.3; // Pixel je mm
export function drawRoom(list, { theme = 'dark', title = '', sel = null, drag = null } = {}) {
  const P = THEME[theme] || THEME.dark;
  const roomMm = Math.max(2600, ...list.map(r => (r.mount === 'wall' ? (r.mount_mm ?? 1200) : 0) + r.height_u * 44.45 + 120)) + 200;
  const left = 70, gap = 14, floorY = 70 + roomMm * K;
  const order = drag ? drag.order : list.map(r => r.id);
  const byId = new Map(list.map(r => [r.id, r]));
  let x = left;
  const parts = [];
  const pos = [];
  for (const id of order) {
    const r = byId.get(id); if (!r) continue;
    const w = r.width_mm * K, hgt = (r.height_u * 44.45 + 120) * K;
    const yb = floorY - (r.mount === 'wall' ? (r.mount_mm ?? 1200) * K : 0);
    const S = drawSide(r, 'front', P, null, null, { nums: false });
    const sc = hgt / S.height;
    const fw = Math.min(w, S.width * sc), sx = fw / S.width, sy = sc, pad = (w - fw) / 2;
    const dxp = drag && drag.id === r.id ? drag.dx : 0;
    parts.push(`<g data-rack="${r.id}" class="rk-room-rack${drag && drag.id === r.id ? ' dragging' : ''}" transform="translate(${x + dxp},${yb - hgt})">`
      + (r.mount === 'wall' ? `<rect x="-4" y="${hgt * 0.15}" width="4" height="${hgt * 0.7}" fill="${P.rail}"/><rect x="${w}" y="${hgt * 0.15}" width="4" height="${hgt * 0.7}" fill="${P.rail}"/>` : `<rect x="4" y="${hgt}" width="${w - 8}" height="6" rx="1" fill="#000" fill-opacity=".35"/>`)
      + (pad > 1 ? `<rect x="0" y="0" width="${w}" height="${hgt}" rx="3" fill="${P.frame}"/><rect x="3" y="${CAP * sy}" width="${pad - 3}" height="${hgt - CAP * sy * 2}" fill="${P.slot2}"/><rect x="${w - pad}" y="${CAP * sy}" width="${pad - 3}" height="${hgt - CAP * sy * 2}" fill="${P.slot2}"/>` : '')
      + `<g transform="translate(${pad.toFixed(2)},0) scale(${sx.toFixed(4)},${sy.toFixed(4)})">${S.svg}</g>`
      + `<rect x="0" y="0" width="${w}" height="${hgt}" fill="transparent"/>`
      + (sel === r.id ? `<rect x="-4" y="-4" width="${w + 8}" height="${hgt + 8}" rx="6" fill="none" stroke="${P.sel}" stroke-width="2"/>` : '')
      + `<text x="${w / 2}" y="${r.mount === 'wall' ? -10 : hgt + 22}" class="rk-rname" text-anchor="middle">${esc(r.name)}</text>`
      + `<text x="${w / 2}" y="${r.mount === 'wall' ? -24 : hgt + 35}" class="rk-meta" text-anchor="middle">${esc(`${r.height_u} ${t('HE')}${r.mount === 'wall' ? ` · ${t('Wand')}` : ''}`)}</text></g>`);
    pos.push({ id: r.id, x, w });
    x += w + gap;
  }
  const W = Math.max(700, x + 60), H = floorY + 70;
  const scale = [];
  for (let mm = 0; mm <= roomMm; mm += 500) { const y = floorY - mm * K; scale.push(`<path d="M${left - 22},${y} H${left - 14}" stroke="${P.num}" stroke-width="1"/><text x="${left - 26}" y="${y + 3}" class="rk-num" text-anchor="end">${(mm / 1000).toLocaleString(locale(), { minimumFractionDigits: 1 })} m</text>`); }
  const css = `text{font-family:Inter,"Segoe UI",Arial,sans-serif;fill:${P.text}}.rk-num{font-family:"JetBrains Mono",Consolas,monospace;font-size:9px;fill:${P.num}}
    .rk-lbl{font-size:8.5px;font-weight:700;fill:#e9eef3}.rk-sub{font-size:8px;fill:#c3cad2}.rk-lcd{font-size:7.5px;fill:#9be29b}.rk-tag{font-size:6.5px;fill:#1b1b1b}.rk-ghost{font-size:8px;fill:#c3cad2}.ghost{opacity:.45}.planned{opacity:.6}
    .rk-rname{font-size:12px;font-weight:700;fill:${P.title}}.rk-meta{font-size:9.5px;fill:${P.muted}}.rk-head{font-size:15px;font-weight:700;fill:${P.title}}.dragging{opacity:.7}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" class="rksvg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><defs><pattern id="rk-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2" height="6" fill="#ffffff" fill-opacity=".08"/></pattern>`
    + `<linearGradient id="rk-wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${P.slot}"/><stop offset="1" stop-color="${P.slot2}"/></linearGradient></defs><style>${scopeCss(css, 'rksvg')}</style>`
    + `<rect width="${W}" height="${H}" fill="${P.bg}"/><rect x="${left - 10}" y="60" width="${W - left - 30}" height="${floorY - 60}" fill="url(#rk-wall)" rx="4"/>`
    + `<rect x="${left - 10}" y="${floorY}" width="${W - left - 30}" height="10" fill="${P.frame}"/>${scale.join('')}`
    + (title ? `<text x="20" y="32" class="rk-head">${esc(title)}</text>` : '') + parts.join('') + '</svg>';
  return { svg, width: W, height: H, pos };
}

// ---------- Oberfläche ----------
export function createRackUI(ctx) {
  const { h, api, toast, openModal, confirmDialog, icon, API, footer, field, input, selectEl, visibleTenant } = ctx;
  const model = () => ctx.model();
  const KEY = 'leitstand.ipam.rack';
  const THEME_KEY = 'leitstand.ipam.rack.theme';
  let racks = null, cur = null, root = null, sel = null, drag = null, zoom = 'fit', busy = false;
  let view = 'rack'; // rack | room
  let roomDrag = null;
  const roomKey = r => `${r.location_id || 0}|${r.room || ''}`;
  const roomRacks = key => racks.filter(r => roomKey(r) === key).sort((a, b) => (a.order_idx ?? 0) - (b.order_idx ?? 0) || a.name.localeCompare(b.name));
  const roomTitle = key => { const [l, rm] = key.split('|'); return [locName(Number(l)) || t('ohne Standort'), rm || t('ohne Raum')].join(' › '); };
  let theme = (() => { try { return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; } })();
  const els = {};

  async function load() {
    const r = await api('GET', `${API}/racks`);
    racks = r.racks.filter(x => visibleTenant(x.tenant_id ?? null));
    let id = null; try { id = Number(localStorage.getItem(KEY)); } catch { /* egal */ }
    cur = racks.find(x => x.id === (cur?.id ?? id)) || racks[0] || null;
  }
  const remember = () => { try { localStorage.setItem(KEY, String(cur?.id || '')); } catch { /* egal */ } };
  const locName = id => (id ? model().locations.get(id)?.name || '' : '');
  async function reload(keep = true) { const id = cur?.id; await load(); if (keep && id) cur = racks.find(x => x.id === id) || cur; paint(); }
  async function run(fn, ok) { busy = true; try { const r = await fn(); if (ok) toast(ok); await reload(); return r; } catch (e) { toast(e.message || String(e), 'error'); await reload(); return null; } finally { busy = false; } }

  // ---- Zeichnen und Ziehen
  function paintCanvas() {
    if (!els.paper || !cur) return;
    const r = view === 'room' ? drawRoom(roomRacks(roomKey(cur)), { theme, title: roomTitle(roomKey(cur)), sel: cur.id, drag: roomDrag && roomDrag.moved ? roomDrag : null })
      : drawRack(cur, { theme, sel, drag: drag && drag.moved ? drag : null });
    els.paper.innerHTML = r.svg;
    els.size = r;
    fit();
  }
  function fit() {
    const svg = els.paper?.firstElementChild;
    if (!svg || !els.size) return;
    const box = els.canvas;
    const z = zoom === 'fit' ? Math.max(0.2, Math.min((box.clientWidth - 30) / els.size.width, (box.clientHeight - 30) / els.size.height)) : zoom;
    els.z = z;
    svg.style.width = `${Math.round(els.size.width * z)}px`;
    svg.style.height = `${Math.round(els.size.height * z)}px`;
    if (els.zoomLbl) els.zoomLbl.textContent = `${Math.round(z * 100)} %`;
    els.fitBtn?.classList.toggle('on', zoom === 'fit');
  }
  let zp = null;
  const setZoom = z => { zoom = z === 'fit' ? 'fit' : Math.min(ZMAX, Math.max(ZMIN, z)); fit(); };
  const ro = new ResizeObserver(() => { if (zoom === 'fit') fit(); });
  const svgPt = ev => { const svg = els.paper.firstElementChild; const p = svg.createSVGPoint(); p.x = ev.clientX; p.y = ev.clientY; return p.matrixTransform(svg.getScreenCTM().inverse()); };
  const uAt = y => {
    const yy = y - els.size.head - CAP;
    const idx = Math.floor(yy / UH);
    return cur.numbering === 'top' ? idx + 1 : cur.height_u - idx;
  };
  function onDown(ev) {
    if (ev.button !== 0) return;
    if (view === 'room') {
      const rg = ev.target.closest('[data-rack]');
      if (!rg) return;
      ev.preventDefault();
      const p = svgPt(ev);
      const list = roomRacks(roomKey(cur));
      roomDrag = { id: Number(rg.dataset.rack), x0: p.x, dx: 0, moved: false, order: list.map(r => r.id), base: list.map(r => r.id) };
      return;
    }
    const g = ev.target.closest('[data-item]');
    const slot = ev.target.closest('[data-slot]');
    if (g) {
      const it = cur.items.find(x => x.id === Number(g.dataset.item));
      if (!it) return;
      sel = it.id; paintSide(); paintCanvas();
      if (it.u_pos === null || it.u_pos === undefined || !ctx.canWrite(cur?.tenant_id ?? null)) return;
      ev.preventDefault();
      const p = svgPt(ev);
      drag = { id: it.id, start: uAt(p.y), sx: p.x, u0: it.u_pos, u: it.u_pos, x0: it.x_frac ?? 0, x: it.x_frac ?? 0, moved: false, ok: true, face: it.face };
      return;
    }
    if (slot && ctx.canWrite(cur?.tenant_id ?? null)) { addDialog({ face: slot.dataset.face, u: Number(slot.dataset.slot) }); return; }
    if (sel) { sel = null; paintSide(); paintCanvas(); }
  }
  function onMove(ev) {
    if (roomDrag) {
      const p = svgPt(ev);
      roomDrag.dx = p.x - roomDrag.x0;
      if (!roomDrag.moved && Math.abs(roomDrag.dx) < 8) return;
      roomDrag.moved = true;
      // neue Reihenfolge nach der Mitte des gezogenen Racks
      const R = drawRoom(roomRacks(roomKey(cur)), { theme }).pos;
      const me = R.find(q => q.id === roomDrag.id);
      const cx = me.x + me.w / 2 + roomDrag.dx;
      const others = R.filter(q => q.id !== roomDrag.id);
      const idx = others.filter(q => q.x + q.w / 2 < cx).length;
      roomDrag.order = [...others.slice(0, idx).map(q => q.id), roomDrag.id, ...others.slice(idx).map(q => q.id)];
      const now = drawRoom(roomRacks(roomKey(cur)), { theme, drag: { ...roomDrag, dx: 0 } }).pos.find(q => q.id === roomDrag.id);
      roomDrag.dxShow = me.x + roomDrag.dx - now.x;
      els.paper.innerHTML = drawRoom(roomRacks(roomKey(cur)), { theme, title: roomTitle(roomKey(cur)), sel: cur.id, drag: { ...roomDrag, dx: roomDrag.dxShow } }).svg; fit();
      return;
    }
    if (!drag) return;
    const p = svgPt(ev);
    const d = uAt(p.y) - drag.start;
    const it = cur.items.find(x => x.id === drag.id);
    const nu = Math.max(1, Math.min(cur.height_u - Math.max(1, it.u_height) + 1, drag.u0 + d));
    // Teilbreite: auch waagrecht, Raster 1/24
    const w = it.w_frac ?? 1;
    const nx = w < 0.99 ? Math.max(0, Math.min(1 - w, Math.round((drag.x0 + (p.x - drag.sx) / (DW - 2)) * 24) / 24)) : 0;
    if (nu === drag.u && nx === drag.x && drag.moved) return;
    drag.u = nu; drag.x = nx; drag.moved = nu !== drag.u0 || nx !== drag.x0 || drag.moved;
    drag.ok = freeAt(cur, it.face, it.u_height, it.depth, it.id, nx, w)(nu);
    els.canvas.classList.toggle('rk-bad', !drag.ok);
    paintCanvas();
  }
  async function onUp() {
    if (roomDrag) {
      const d = roomDrag; roomDrag = null;
      if (!d.moved) { cur = racks.find(r => r.id === d.id) || cur; view = 'rack'; sel = null; remember(); paint(); return; }
      if (d.order.join() === d.base.join()) { paintCanvas(); return; }
      if (!ctx.canWrite(cur?.tenant_id ?? null)) { paintCanvas(); return; }
      await run(() => api('POST', `${API}/racks-order`, { ids: d.order }));
      return;
    }
    if (!drag) return;
    const d = drag; drag = null; els.canvas.classList.remove('rk-bad');
    if (!d.moved || (d.u === d.u0 && d.x === d.x0)) { paintCanvas(); return; }
    if (!d.ok) { toast(t('Dort ist kein Platz'), 'error'); paintCanvas(); return; }
    await run(() => api('PUT', `${API}/rack-items/${d.id}`, { u_pos: d.u, x_frac: d.x }));
  }

  // ---- Dialoge
  function rackDialog(rk = null) {
    const locs = [...model().locations.values()].filter(x => visibleTenant(x.tenant_id ?? null)).sort((a, b) => a.name.localeCompare(b.name));
    const f = {
      name: input(rk?.name || '', { placeholder: t('z. B. MDF1-R01') }),
      loc: selectEl([['', t('– kein Standort –')], ...locs.map(x => [String(x.id), x.code ? `${x.name} (${x.code})` : x.name])], String(rk?.location_id || (locs.length === 1 ? locs[0].id : ''))),
      room: input(rk?.room || '', { placeholder: t('z. B. Serverraum EG') }), row: input(rk?.row_pos || '', { placeholder: t('z. B. Reihe A, Platz 3') }),
      hu: input(String(rk?.height_u ?? 42), { type: 'number', min: 1, max: 60 }), wmm: selectEl([['600', '600 mm'], ['800', '800 mm'], ['1000', '1000 mm']], String(rk?.width_mm ?? 600)),
      dmm: selectEl([['600', '600 mm'], ['800', '800 mm'], ['1000', '1000 mm'], ['1200', '1200 mm']], String(rk?.depth_mm ?? 1000)),
      num: selectEl([['bottom', t('von unten (HE 1 unten)')], ['top', t('von oben (HE 1 oben)')]], rk?.numbering || 'bottom'),
      kg: input(rk?.max_kg ?? '', { type: 'number', min: 0, placeholder: t('z. B. 800') }), pw: input(rk?.power_w ?? '', { type: 'number', min: 0, placeholder: t('z. B. 5000') }),
      vendor: input(rk?.vendor || ''), model: input(rk?.model || ''), asset: input(rk?.asset || ''), notes: h('textarea', { rows: 3 }, rk?.notes || ''),
      mount: selectEl([['floor', t('Standrack (Boden)')], ['wall', t('Wandrack (hängt an der Wand)')]], rk?.mount || 'floor'),
      mmm: input(rk?.mount_mm ?? '', { type: 'number', min: 0, max: 5000, placeholder: t('z. B. 1200') })
    };
    const m = openModal({ title: rk ? t('Rack bearbeiten') : t('Rack anlegen'), body: h('div', {},
      h('div', { class: 'ipam-two' }, field(t('Name'), f.name), field(t('Standort'), f.loc)),
      h('div', { class: 'ipam-two' }, field(t('Raum'), f.room), field(t('Position'), f.row)),
      h('div', { class: 'ipam-two' }, field(t('Höhe (HE)'), f.hu), field(t('Zählung der HE'), f.num)),
      h('div', { class: 'ipam-two' }, field(t('Montage'), f.mount), field(t('Unterkante über dem Boden (mm)'), f.mmm, t('nur bei Wandrack'))),
      h('div', { class: 'ipam-two' }, field(t('Breite'), f.wmm), field(t('Tiefe'), f.dmm)),
      h('div', { class: 'ipam-two' }, field(t('Max. Last (kg)'), f.kg), field(t('Leistungsbudget (W)'), f.pw)),
      h('div', { class: 'ipam-two' }, field(t('Hersteller'), f.vendor), field(t('Modell'), f.model)),
      field(t('Inventarnummer'), f.asset), field(t('Notiz'), f.notes)) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, rk ? t('Speichern') : t('Anlegen'), async () => {
      const body = { name: f.name.value.trim(), location_id: f.loc.value || null, room: f.room.value, row_pos: f.row.value, height_u: Number(f.hu.value), width_mm: Number(f.wmm.value), depth_mm: Number(f.dmm.value),
        numbering: f.num.value, mount: f.mount.value, mount_mm: f.mmm.value === '' ? null : Number(f.mmm.value), max_kg: f.kg.value === '' ? null : Number(f.kg.value), power_w: f.pw.value === '' ? null : Number(f.pw.value), vendor: f.vendor.value, model: f.model.value, asset: f.asset.value, notes: f.notes.value };
      if (!body.name) return toast(t('Name fehlt'), 'error');
      const r = await run(() => (rk ? api('PUT', `${API}/racks/${rk.id}`, body) : api('POST', `${API}/racks`, body)), rk ? t('Rack gespeichert') : t('Rack angelegt'));
      if (r) { m.close(); cur = racks.find(x => x.id === r.id) || cur; remember(); paint(); }
    })));
    setTimeout(() => f.name.focus(), 50);
  }
  function itemForm(it, defaults = {}) {
    const v = { ...defaults, ...(it || {}) };
    const devs = (model().devices || []).slice().sort((a, b) => a.name.localeCompare(b.name));
    const f = {
      kind: selectEl(Object.entries(KINDS).map(([k, x]) => [k, t(x.label)]), v.kind || 'server'),
      name: input(v.name || '', { placeholder: t('z. B. SW-CORE-01') }),
      u: input(v.u_pos ?? '', { type: 'number', min: 1, max: cur.height_u, placeholder: t('frei = erste freie HE') }),
      hu: input(String(v.u_height ?? 1), { type: 'number', min: 0, max: cur.height_u }),
      face: selectEl([['front', t('Vorderseite')], ['rear', t('Rückseite')]], v.face || 'front'),
      depth: selectEl([['full', t('volle Tiefe (belegt beide Seiten)')], ['half', t('halbe Tiefe (nur diese Seite)')]], v.depth || 'full'),
      side: selectEl([['', t('in HE eingebaut')], ['left', t('0 HE – links seitlich')], ['right', t('0 HE – rechts seitlich')]], v.side || ''),
      status: selectEl(Object.entries(STATUS).map(([k, x]) => [k, t(x)]), v.status || 'active'),
      vendor: input(v.vendor || ''), model: input(v.model || ''), serial: input(v.serial || ''), asset: input(v.asset || ''), ip: input(v.ip || '', { class: 'mono' }),
      ports: input(v.ports ?? '', { type: 'number', min: 0, max: 512 }), pw: input(v.power_w ?? '', { type: 'number', min: 0 }), kg: input(v.weight_kg ?? '', { type: 'number', min: 0, step: '0.1' }),
      dev: selectEl([['', t('– keines –')], ...devs.map(d => [String(d.id), d.name])], String(v.device_id || '')),
      wpct: input(String(Math.round((v.w_frac ?? 1) * 100)), { type: 'number', min: 5, max: 100 }),
      xpct: input(String(Math.round((v.x_frac ?? 0) * 100)), { type: 'number', min: 0, max: 95 }),
      preset: selectEl([['', t('Vorlage …')], ['1|0', t('ganze Breite')], ['0.5|0', t('halb links')], ['0.5|0.5', t('halb rechts')], ['0.333|0', t('Drittel links')], ['0.333|0.333', t('Drittel Mitte')], ['0.333|0.667', t('Drittel rechts')], ['0.25|0', t('Viertel links')], ['0.25|0.75', t('Viertel rechts')]], ''),
      notes: h('textarea', { rows: 3 }, v.notes || '')
    };
    f.kind.addEventListener('change', () => { if (!it && !f.hu.dataset.touched) f.hu.value = String(KINDS[f.kind.value]?.u || 1); });
    f.preset.addEventListener('change', () => { if (!f.preset.value) return; const [w, x] = f.preset.value.split('|').map(Number); f.wpct.value = String(Math.round(w * 100)); f.xpct.value = String(Math.round(x * 100)); f.preset.value = ''; });
    f.hu.addEventListener('input', () => { f.hu.dataset.touched = '1'; });
    const body = h('div', {},
      h('div', { class: 'ipam-two' }, field(t('Art'), f.kind), field(t('Name'), f.name)),
      h('div', { class: 'ipam-three' }, field(t('Unterste HE'), f.u), field(t('Höhe (HE)'), f.hu), field(t('Einbau'), f.side)),
      h('div', { class: 'ipam-two' }, field(t('Seite'), f.face), field(t('Tiefe'), f.depth)),
      h('div', { class: 'ipam-three' }, field(t('Breite (%)'), f.wpct), field(t('Abstand links (%)'), f.xpct), field(t('Schnellwahl'), f.preset)),
      h('p', { class: 'muted small' }, t('Teilbreite: Geräte nebeneinander oder frei auf einem Fachboden. Ein Fachboden darf 0 HE hoch sein – dann ist er nur ein Boden an der Unterkante der HE und belegt keinen Platz.')),
      h('div', { class: 'ipam-two' }, field(t('Hersteller'), f.vendor), field(t('Modell'), f.model)),
      h('div', { class: 'ipam-two' }, field(t('Seriennummer'), f.serial), field(t('Inventarnummer'), f.asset)),
      h('div', { class: 'ipam-two' }, field(t('Management-IP'), f.ip), field(t('Ports'), f.ports)),
      h('div', { class: 'ipam-two' }, field(t('Leistung (W)'), f.pw), field(t('Gewicht (kg)'), f.kg)),
      h('div', { class: 'ipam-two' }, field(t('Status'), f.status), field(t('Gerät im Netzplan'), f.dev)),
      field(t('Notiz'), f.notes));
    const value = () => {
      const hu = f.hu.value === '' ? 1 : Number(f.hu.value);
      if (hu === 0 && f.kind.value !== 'shelf') throw new Error(t('0 HE gibt es nur für Fachböden'));
      const wf = Math.max(0.05, Math.min(1, Number(f.wpct.value || 100) / 100)), xf = Math.max(0, Math.min(1 - wf, Number(f.xpct.value || 0) / 100));
      let u = f.u.value === '' ? null : Number(f.u.value);
      if (!f.side.value && u === null) { const ok = freeAt(cur, f.face.value, hu, f.depth.value, it?.id, xf, wf); for (let k = 1; k <= cur.height_u; k++) if (ok(k)) { u = k; break; } if (u === null) throw new Error(t('Kein freier Platz für {0} HE', hu)); }
      return { x_frac: xf, w_frac: wf, kind: f.kind.value, name: f.name.value.trim() || t(KINDS[f.kind.value].label), u_pos: f.side.value ? null : u, u_height: hu, face: f.face.value, depth: f.depth.value, side: f.side.value, status: f.status.value,
        vendor: f.vendor.value, model: f.model.value, serial: f.serial.value, asset: f.asset.value, ip: f.ip.value, ports: f.ports.value === '' ? null : Number(f.ports.value),
        power_w: f.pw.value === '' ? null : Number(f.pw.value), weight_kg: f.kg.value === '' ? null : Number(f.kg.value), device_id: f.dev.value || null, notes: f.notes.value };
    };
    return { body, value, focus: () => f.name.focus() };
  }
  function addDialog(defaults = {}) {
    const fm = itemForm(null, { u_pos: defaults.u ?? '', face: defaults.face || 'front' });
    const m = openModal({ title: t('Einbau hinzufügen'), body: fm.body });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Einbauen'), async () => {
      let v; try { v = fm.value(); } catch (e) { return toast(e.message, 'error'); }
      const r = await run(() => api('POST', `${API}/racks/${cur.id}/items`, v), t('Eingebaut'));
      if (r) { sel = r.id; m.close(); paint(); }
    })));
    setTimeout(fm.focus, 50);
  }
  function editDialog(it) {
    const fm = itemForm(it);
    const m = openModal({ title: t('Einbau bearbeiten'), body: fm.body });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Speichern'), async () => {
      let v; try { v = fm.value(); } catch (e) { return toast(e.message, 'error'); }
      const r = await run(() => api('PUT', `${API}/rack-items/${it.id}`, v), t('Gespeichert'));
      if (r) { m.close(); paint(); }
    })));
  }
  async function removeItem(it) {
    if (!(await confirmDialog({ message: t('„{0}“ aus dem Rack entfernen?', it.name) }))) return;
    sel = null; await run(() => api('DELETE', `${API}/rack-items/${it.id}`), t('Entfernt'));
  }
  async function removeRack() {
    if (!(await confirmDialog({ message: t('Rack „{0}“ mit allen Einbauten löschen? Das lässt sich nicht rückgängig machen.', cur.name) }))) return;
    const id = cur.id; cur = null; sel = null; await run(() => api('DELETE', `${API}/racks/${id}`), t('Rack gelöscht'));
  }
  async function duplicate(it) {
    const v = { ...it, name: `${it.name} (2)`, u_pos: null };
    delete v.id; delete v.rack_id;
    const ok = freeAt(cur, it.face, it.u_height, it.depth);
    for (let k = 1; k <= cur.height_u; k++) if (ok(k)) { v.u_pos = k; break; }
    if (v.u_pos === null && !it.side) return toast(t('Kein freier Platz für {0} HE', it.u_height), 'error');
    const r = await run(() => api('POST', `${API}/racks/${cur.id}/items`, v), t('Dupliziert'));
    if (r) { sel = r.id; paint(); }
  }

  // ---- Export
  const cleanSvg = th => (view === 'room' ? drawRoom(roomRacks(roomKey(cur)), { theme: th, title: roomTitle(roomKey(cur)) }).svg : drawRack(cur, { theme: th }).svg);
  const fileName = ext => `${(cur.name || 'rack').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'rack'}.${ext}`;
  const download = (blob, name) => { const a = h('a', { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
  function exportPng() {
    const img = new Image();
    img.onload = () => { const s = 3; const c = document.createElement('canvas'); c.width = img.width * s; c.height = img.height * s; const g = c.getContext('2d'); g.scale(s, s); g.drawImage(img, 0, 0); c.toBlob(b => download(b, fileName('png')), 'image/png'); };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cleanSvg(theme))}`;
  }
  function printIt() {
    const f = h('iframe', { style: 'position:fixed;right:0;bottom:0;width:0;height:0;border:0' });
    document.body.append(f);
    const d = f.contentDocument;
    d.open(); d.write(`<!DOCTYPE html><html><head><title>${cur.name.replace(/[<&]/g, '')}</title><style>@page{size:A4 ${view === 'room' ? 'landscape' : 'portrait'};margin:10mm}html,body{margin:0}svg{width:100%;height:auto;max-height:275mm}</style></head><body>${cleanSvg('light')}</body></html>`); d.close();
    setTimeout(() => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 1000); }, 150);
  }

  // ---- Seitenleiste: Rack-Kennzahlen oder ausgewählter Einbau
  const kv = (k, v) => (v === '' || v === null || v === undefined ? null : h('div', { class: 'rk-kv' }, h('span', { class: 'muted' }, k), h('span', {}, v)));
  const bar = (label, val, max, unit) => {
    const pct = max ? Math.min(100, (val / max) * 100) : 0;
    const cls = !max ? '' : pct >= 90 ? ' bad' : pct >= 75 ? ' warn' : '';
    return h('div', { class: 'rk-bar' }, h('div', { class: 'rk-bar-l' }, h('span', {}, label), h('span', { class: 'mono' }, max ? `${fmtN(val, 1)} / ${fmtN(max, 1)} ${unit}` : `${fmtN(val, 1)} ${unit}`)),
      h('div', { class: `rk-bar-t${cls}` }, h('div', { style: { width: `${max ? pct : 0}%` } })));
  };
  function paintSide() {
    if (!els.side || !cur) return;
    if (view === 'room') {
      const list = roomRacks(roomKey(cur));
      const tot = list.reduce((a, r) => { const u = usage(r); return { hu: a.hu + r.height_u, used: a.used + Math.max(u.front, u.rear), pw: a.pw + u.power, n: a.n + r.items.length }; }, { hu: 0, used: 0, pw: 0, n: 0 });
      els.side.replaceChildren(h('div', { class: 'rk-card' },
        h('div', { class: 'section-title' }, t('Raum')),
        h('div', { class: 'rk-name' }, roomTitle(roomKey(cur))),
        kv(t('Racks'), String(list.length)), kv(t('Einbauten'), String(tot.n)),
        h('div', { class: 'rk-bars' }, bar(t('Belegte HE'), tot.used, tot.hu, t('HE')), bar(t('Leistung'), tot.pw, list.reduce((n, r) => n + (Number(r.power_w) || 0), 0) || null, 'W')),
        h('div', { class: 'rk-rlist' }, ...list.map(r => { const u = usage(r); return h('button', { class: 'rk-litem', onclick: () => { cur = r; view = 'rack'; sel = null; remember(); paint(); } },
          h('span', { class: 'rk-lname' }, r.name), h('span', { class: 'rk-lmeta muted small' }, `${r.height_u} ${t('HE')} · ${t('{0} frei', r.height_u - Math.max(u.front, u.rear))}${r.mount === 'wall' ? ` · ${t('Wand')}` : ''}`)); })),
        h('div', { class: 'muted small' }, t('Klick auf ein Rack öffnet es; ziehen ändert die Reihenfolge im Raum. Wandracks hängen in ihrer Montagehöhe.'))));
      return;
    }
    const it = sel ? cur.items.find(x => x.id === sel) : null;
    const us = usage(cur);
    const can = ctx.canWrite(cur?.tenant_id ?? null);
    if (it) {
      const dev = it.device_id ? model().deviceById?.get(it.device_id) : null;
      els.side.replaceChildren(h('div', { class: 'rk-card' },
        h('div', { class: 'section-title' }, t(KINDS[it.kind]?.label || 'Gerät')),
        h('div', { class: 'rk-name' }, it.name),
        kv(t('Lage'), it.u_pos ? (it.u_height > 1 ? t('HE {0}–{1}', it.u_pos, it.u_pos + it.u_height - 1) : t('HE {0}', it.u_pos)) : t('0 HE – {0}', it.side === 'left' ? t('links') : t('rechts'))),
        kv(t('Seite'), `${it.face === 'front' ? t('Vorderseite') : t('Rückseite')} · ${it.depth === 'full' ? t('volle Tiefe') : t('halbe Tiefe')}`),
        kv(t('Status'), t(STATUS[it.status] || it.status)),
        kv(t('Hersteller'), it.vendor), kv(t('Modell'), it.model), kv(t('Seriennummer'), it.serial), kv(t('Inventarnummer'), it.asset),
        kv(t('Management-IP'), it.ip), kv(t('Ports'), it.ports ?? ''), kv(t('Leistung'), it.power_w ? `${fmtN(it.power_w)} W` : ''), kv(t('Gewicht'), it.weight_kg ? `${fmtN(it.weight_kg, 1)} kg` : ''),
        kv(t('Gerät im Netzplan'), dev?.name || ''), it.notes ? h('div', { class: 'rk-notes small' }, it.notes) : null,
        can ? h('div', { class: 'dg-btnrow' },
          h('button', { class: 'btn small-btn', onclick: () => editDialog(it) }, icon('mdi-pencil-outline', '', 'sm'), ` ${t('Bearbeiten')}`),
          h('button', { class: 'btn small-btn', onclick: () => duplicate(it) }, icon('mdi-content-copy', '', 'sm'), ` ${t('Duplizieren')}`),
          h('button', { class: 'btn small-btn danger', onclick: () => removeItem(it) }, icon('mdi-trash-can-outline', '', 'sm'), ` ${t('Entfernen')}`)) : null,
        h('div', { class: 'muted small' }, t('Ziehen verschiebt auf der HE-Skala; Klick auf eine freie HE baut dort ein.'))));
      return;
    }
    const free = { front: cur.height_u - us.front, rear: cur.height_u - us.rear };
    els.side.replaceChildren(h('div', { class: 'rk-card' },
      h('div', { class: 'section-title' }, t('Rack')),
      h('div', { class: 'rk-name' }, cur.name),
      kv(t('Standort'), locName(cur.location_id)), kv(t('Raum'), cur.room), kv(t('Position'), cur.row_pos),
      kv(t('Maße'), `${cur.height_u} ${t('HE')} · ${cur.width_mm} × ${cur.depth_mm} mm`), kv(t('Zählung'), cur.numbering === 'top' ? t('von oben') : t('von unten')),
      kv(t('Hersteller'), [cur.vendor, cur.model].filter(Boolean).join(' ')), kv(t('Inventarnummer'), cur.asset),
      h('div', { class: 'rk-bars' },
        bar(t('Vorderseite belegt'), us.front, cur.height_u, t('HE')), bar(t('Rückseite belegt'), us.rear, cur.height_u, t('HE')),
        bar(t('Leistung'), us.power, cur.power_w, 'W'), bar(t('Gewicht'), us.weight, cur.max_kg, 'kg')),
      h('div', { class: 'muted small' }, t('Frei: {0} HE vorne, {1} HE hinten · {2} Einbauten', free.front, free.rear, cur.items.length)),
      cur.notes ? h('div', { class: 'rk-notes small' }, cur.notes) : null,
      can ? h('div', { class: 'dg-btnrow' },
        h('button', { class: 'btn small-btn', onclick: () => addDialog() }, icon('mdi-plus', '', 'sm'), ` ${t('Einbau hinzufügen')}`),
        h('button', { class: 'btn small-btn', onclick: () => rackDialog(cur) }, icon('mdi-pencil-outline', '', 'sm'), ` ${t('Rack bearbeiten')}`)) : null,
      h('div', { class: 'muted small' }, t('Klick auf eine freie HE baut dort ein; Geräte lassen sich auf der HE-Skala ziehen. Volle Tiefe belegt beide Seiten und erscheint hinten schattiert.'))));
  }

  // ---- Aufbau
  let lastView = '';
  function paint() {
    if (!root) return;
    // anderes Rack oder Raum: wieder ganz einpassen (rein- und rauszoomen)
    const vk = `${view}|${view === 'room' ? roomKey(cur || {}) : cur?.id}`;
    if (vk !== lastView) { lastView = vk; zoom = 'fit'; }
    const can = ctx.canWrite(cur?.tenant_id ?? null);
    if (!cur) {
      root.replaceChildren(h('div', { class: 'ipam-detail full rk-root' }, h('div', { class: 'ipam-dhead' }, h('div', { class: 'ipam-dtitle' }, icon('mdi-server-network', '', 'sm'), h('span', { class: 'dt-net' }, t('Racks')))),
        h('div', { class: 'dg-empty' }, h('p', {}, t('Noch kein Rack. Lege ein Rack mit Höhe, Maßen und Standort an und baue dann Geräte auf der Vorder- und Rückseite ein.')),
          can ? h('button', { class: 'btn', onclick: () => rackDialog() }, t('Rack anlegen …')) : null)));
      return;
    }
    // Liste: Standort › Raum › Racks
    const groups = new Map();
    for (const r of racks) { const k = locName(r.location_id) || t('ohne Standort'); if (!groups.has(k)) groups.set(k, new Map()); const g = groups.get(k); const rk = roomKey(r); if (!g.has(rk)) g.set(rk, []); g.get(rk).push(r); }
    const listEl = h('div', { class: 'rk-list' }, ...[...groups].sort((a, b) => a[0].localeCompare(b[0])).map(([g, rooms]) => h('div', { class: 'rk-lgrp' }, h('div', { class: 'rk-lgrp-t' }, g),
      ...[...rooms].map(([rk, rs]) => h('div', { class: 'rk-lroom' },
        h('button', { class: `rk-lroom-t${view === 'room' && roomKey(cur) === rk ? ' on' : ''}`, title: t('Raumansicht'), onclick: () => { cur = roomRacks(rk)[0]; view = 'room'; sel = null; remember(); paint(); } }, icon('mdi-floor-plan', '', 'sm'), ` ${rk.split('|')[1] || t('ohne Raum')}`),
        ...roomRacks(rk).map(r => { const u = usage(r); return h('button', { class: `rk-litem${view === 'rack' && r.id === cur.id ? ' on' : ''}`, onclick: () => { cur = r; view = 'rack'; sel = null; remember(); paint(); } },
          h('span', { class: 'rk-lname' }, r.name), h('span', { class: 'rk-lmeta muted small' }, `${r.row_pos || `${r.height_u} ${t('HE')}`}${r.mount === 'wall' ? ` · ${t('Wand')}` : ''}`),
          h('span', { class: 'rk-lbar' }, h('span', { style: { width: `${Math.round((Math.max(u.front, u.rear) / r.height_u) * 100)}%` } }))); }))))),
      can ? h('button', { class: 'btn small-btn rk-new', onclick: () => rackDialog() }, icon('mdi-plus', '', 'sm'), ` ${t('Rack anlegen …')}`) : null);
    const btn = (ic, title, on) => h('button', { class: 'icon-btn', title, onclick: on }, icon(ic, '', 'sm'));
    els.paper = h('div', { class: 'dg-paper' });
    els.canvas = h('div', { class: `dg-canvas rk-canvas${view === 'room' ? ' rk-roomview' : ''}` }, els.paper);
    els.canvas.addEventListener('pointerdown', onDown);
    els.canvas.addEventListener('dblclick', ev => { const g = ev.target.closest('[data-item]'); if (g && can) { const it = cur.items.find(x => x.id === Number(g.dataset.item)); if (it) editDialog(it); } });
    els.side = h('div', { class: 'dg-side' });
    els.canvas.tabIndex = 0;
    zp?.detach();
    zp = attachZoomPan(els.canvas, { svg: () => els.paper.firstElementChild, get: () => els.z || 1, set: setZoom });
    els.canvas.addEventListener('keydown', ev => { if (zp.key(ev, () => setZoom('fit'))) ev.preventDefault(); });
    els.zoomLbl = h('button', { class: 'btn small-btn dg-zoom-l', onclick: () => zp.zoomAt(1), title: t('Auf 100 % (Taste 1)') }, '');
    els.fitBtn = h('button', { class: 'icon-btn', onclick: () => setZoom('fit'), title: t('Ganzes Blatt einpassen (Taste 0)') }, icon('mdi-fit-to-page-outline', '', 'sm'));
    root.replaceChildren(h('div', { class: 'ipam-detail full rk-root' },
      h('div', { class: 'ipam-dhead dg-head' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-server-network', '', 'sm'), h('span', { class: 'dt-net' }, t('Racks'))),
        // Brotkrumen: Raum ↔ Rack, Nachbar-Racks im Raum
        (() => {
          const list = roomRacks(roomKey(cur));
          const i = list.findIndex(r => r.id === cur.id);
          const go = r => { cur = r; view = 'rack'; sel = null; remember(); paint(); };
          return h('div', { class: 'rk-crumbs' },
            h('button', { class: `rk-crumb${view === 'room' ? ' on' : ''}`, onclick: () => { view = 'room'; sel = null; paint(); }, title: t('Raumansicht') }, icon('mdi-floor-plan', '', 'sm'), ` ${roomTitle(roomKey(cur))}`),
            view === 'rack' ? h('span', { class: 'muted' }, '›') : null,
            view === 'rack' ? h('span', { class: 'rk-crumb on' }, cur.name) : null,
            view === 'rack' && list.length > 1 ? btn('mdi-chevron-left', t('Rack links daneben'), () => go(list[(i - 1 + list.length) % list.length])) : null,
            view === 'rack' && list.length > 1 ? btn('mdi-chevron-right', t('Rack rechts daneben'), () => go(list[(i + 1) % list.length])) : null);
        })(),
        h('span', { class: 'dg-spacer' }),
        h('div', { class: 'dg-zoom', title: t('Mausrad zoomt an der Mausposition · mittlere Maustaste oder Leertaste + Ziehen verschiebt') }, btn('mdi-minus', t('Verkleinern (−)'), () => zp.zoomAt((els.z || 1) / 1.2)), els.zoomLbl, btn('mdi-plus', t('Vergrößern (+)'), () => zp.zoomAt((els.z || 1) * 1.2)), els.fitBtn),
        h('div', { class: 'seg small' }, ...[['dark', t('Dunkel')], ['light', t('Hell')]].map(([v, l]) => h('button', { class: v === theme ? 'on' : '', onclick: () => { theme = v; try { localStorage.setItem(THEME_KEY, v); } catch { /* egal */ } paint(); } }, l))),
        h('button', { class: 'btn small-btn', onclick: printIt, title: t('Druckt immer hell auf weißem Papier') }, icon('mdi-printer-outline', '', 'sm'), ` ${t('Drucken')}`),
        h('button', { class: 'btn small-btn', onclick: () => download(new Blob([cleanSvg(theme)], { type: 'image/svg+xml' }), fileName('svg')) }, icon('mdi-download', '', 'sm'), ' SVG'),
        h('button', { class: 'btn small-btn', onclick: exportPng }, icon('mdi-download', '', 'sm'), ' PNG'),
        can && view === 'rack' ? btn('mdi-trash-can-outline', t('Rack löschen …'), removeRack) : null),
      h('div', { class: 'rk-body' }, listEl, els.canvas, els.side)));
    ro.disconnect(); ro.observe(els.canvas);
    paintSide();
    paintCanvas();
  }
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);

  return {
    async render(r) {
      const first = root !== r;
      root = r;
      if (racks === null || first) { await load(); paint(); return; }
      if (!drag && !busy) paint();
    },
    isBusy: () => busy || !!drag || !!roomDrag
  };
}
