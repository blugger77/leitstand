// Rack-Dokumentation: Racks mit Vorder- und Rückansicht, Einbauten mit detailreicher Front je Geräteart,
// Ziehen auf der HE-Skala, Kennzahlen (HE, Leistung, Gewicht), Export und Druck.
import { t, locale } from './i18n.js';
import { attachZoomPan, ZMIN, ZMAX } from './zoom-pan.js';
import { deviceFace, sticker, FACE_DEFS, FACE_CSS } from './rack-faces.js';
import { CATALOG, catalogOptions, catalogFace, CATALOG_CSS } from './rack-catalog.js';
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
// flache Teile sitzen nur auf ihrer Seite (Patchfeld, Blende, Kabelführung, Fachboden, PDU)
const SHALLOW = new Set(['patch', 'blank', 'cable', 'shelf', 'pdu']);
const STATUS = { active: 'in Betrieb', planned: 'geplant', spare: 'Reserve', retired: 'außer Betrieb' };
const THEME = {
  dark: { bg: '#141920', text: '#d3d9e0', muted: '#8b95a0', frame: '#2b3036', frame2: '#1b1e22', edge: '#0d0f11', inside: '#0c0e10', inside2: '#16191d', chan: '#121417',
    rail: '#5d646c', rail2: '#3f454c', hole: '#07080a', num: '#6f7883', sel: '#e0b25a', title: '#eef2f6', uline: '#ffffff' },
  light: { bg: '#ffffff', text: '#2b333c', muted: '#5b6570', frame: '#c4c9cf', frame2: '#a9afb6', edge: '#7d848c', inside: '#d9dde1', inside2: '#e6e9ec', chan: '#cfd3d8',
    rail: '#9aa1a8', rail2: '#7b828a', hole: '#3a3f45', num: '#7a838d', sel: '#c98a1c', title: '#1f2730', uline: '#000000' }
};
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmtN = (v, d = 0) => Number(v).toLocaleString(locale(), { maximumFractionDigits: d });
// Verläufe und Muster des Schranks (je Farbgebung)
const rackDefs = P => `${FACE_DEFS}
  <linearGradient id="rk-side" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${P.frame2}"/><stop offset=".5" stop-color="${P.frame}"/><stop offset="1" stop-color="${P.frame2}"/></linearGradient>
  <linearGradient id="rk-rail" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${P.rail2}"/><stop offset=".35" stop-color="${P.rail}"/><stop offset=".7" stop-color="${P.rail}"/><stop offset="1" stop-color="${P.rail2}"/></linearGradient>
  <linearGradient id="rk-depth" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${P.inside}"/><stop offset=".12" stop-color="${P.inside2}"/><stop offset=".88" stop-color="${P.inside2}"/><stop offset="1" stop-color="${P.inside}"/></linearGradient>
  <linearGradient id="rk-cap" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${P.frame}"/><stop offset="1" stop-color="${P.frame2}"/></linearGradient>`;

// ---------- ein Rack zeichnen (eine Seite) ----------
// Koordinaten: links oben = (0,0); HE-Raster und Maße bleiben gleich (Ziehen, Klicken, Raumansicht)
export const FRAME_W = SIDE + RAIL + DW + RAIL + SIDE;
function drawSide(rack, side, P, sel, drag, { nums = true } = {}) {
  const H = rack.height_u;
  const top = U => (rack.numbering === 'top' ? (U - 1) * UH : (H - U) * UH); // Oberkante der HE U
  const iw = FRAME_W;
  const o = [];
  const x0 = nums ? NUM : 0; // Rahmen beginnt nach der Nummern-Spalte
  const y0 = CAP, hIn = H * UH, hAll = hIn + CAP * 2;
  const dx = x0 + SIDE + RAIL;
  const railL = x0 + SIDE, railR = x0 + SIDE + RAIL + DW;
  // Schrank: Seitenwände, Dach mit Lochblech, Sockel mit Füßen
  o.push(`<rect x="${x0}" y="0" width="${iw}" height="${hAll}" rx="3" fill="url(#rk-side)" stroke="${P.edge}" stroke-width=".8"/>`);
  o.push(`<rect x="${x0 + 2}" y="2" width="${iw - 4}" height="${CAP - 4}" rx="2" fill="url(#rk-cap)" stroke="${P.edge}" stroke-opacity=".6" stroke-width=".5"/>`
    + `<rect x="${x0 + 22}" y="7" width="${iw - 44}" height="${CAP - 14}" rx="1" fill="url(#rkf-perf)"/>`);
  o.push(`<rect x="${x0 + 2}" y="${hIn + CAP + 2}" width="${iw - 4}" height="${CAP - 4}" rx="2" fill="url(#rk-cap)" stroke="${P.edge}" stroke-opacity=".6" stroke-width=".5"/>`
    + `<rect x="${x0 + 22}" y="${hIn + CAP + 7}" width="${iw - 44}" height="${CAP - 14}" rx="1" fill="url(#rkf-slots)"/>`);
  if (rack.mount !== 'wall') for (const fx of [x0 + 10, x0 + iw - 28]) o.push(`<rect x="${fx}" y="${hAll - 1}" width="18" height="4" rx="1" fill="${P.edge}"/>`);
  // seitliche Kanäle (0 HE) mit Kabeldurchführungen
  for (const cx of [x0, x0 + iw - SIDE]) {
    o.push(`<rect x="${cx + 2}" y="${y0}" width="${SIDE - 4}" height="${hIn}" fill="${P.chan}"/>`);
    for (let y = y0 + 10; y < y0 + hIn - 14; y += UH * 3) o.push(`<rect x="${cx + SIDE / 2 - 2.2}" y="${y}" width="4.4" height="12" rx="2.2" fill="#000" fill-opacity=".45"/>`);
  }
  // Innenraum mit Tiefe, feine HE-Linien
  o.push(`<rect x="${railL}" y="${y0}" width="${RAIL * 2 + DW}" height="${hIn}" fill="url(#rk-depth)"/>`);
  for (let U = 1; U < H; U++) o.push(`<path d="M${dx},${y0 + U * UH} H${dx + DW}" stroke="${P.uline}" stroke-opacity=".045" stroke-width=".5"/>`);
  for (let U = 1; U <= H; U++) o.push(`<rect data-slot="${U}" data-face="${side}" x="${dx}" y="${y0 + top(U)}" width="${DW}" height="${UH}" fill="transparent" class="rk-free"/>`);
  // Profilschienen: Blech mit Kante, Vierkantlöcher (3 je HE), HE-Teilung, Nummern
  for (const rx of [railL, railR]) {
    o.push(`<rect x="${rx}" y="${y0}" width="${RAIL}" height="${hIn}" fill="url(#rk-rail)"/><path d="M${rx + .4},${y0} V${y0 + hIn} M${rx + RAIL - .4},${y0} V${y0 + hIn}" stroke="#000" stroke-opacity=".35" stroke-width=".5"/>`);
    for (let U = 1; U <= H; U++) {
      const y = y0 + top(U);
      for (let k = 0; k < 3; k++) {
        const hy = y + 3.5 + k * 7;
        o.push(`<rect x="${rx + RAIL / 2 - 2.2}" y="${hy}" width="4.4" height="4.4" fill="${P.hole}"/><path d="M${rx + RAIL / 2 - 2.2},${hy + 4.4} H${rx + RAIL / 2 + 2.2}" stroke="#fff" stroke-opacity=".18" stroke-width=".4"/>`);
      }
      if (U < H || rack.numbering === 'top') o.push(`<path d="M${rx + 1.2},${y + UH} H${rx + 4}" stroke="#000" stroke-opacity=".55" stroke-width=".5"/><path d="M${rx + RAIL - 4},${y + UH} H${rx + RAIL - 1.2}" stroke="#000" stroke-opacity=".55" stroke-width=".5"/>`);
    }
  }
  if (nums) for (let U = 1; U <= H; U++) {
    const y = y0 + top(U) + UH / 2 + 2.6;
    o.push(`<text x="${x0 - 5}" y="${y}" class="rk-num" text-anchor="end">${U}</text><text x="${x0 + iw + 5}" y="${y}" class="rk-num" text-anchor="start">${U}</text>`);
  }
  // Einbauten dieser Seite; volle Tiefe der anderen Seite mit ihrer Rückseite
  const items = rack.items || [];
  for (const it of items) {
    if (it.u_pos === null || it.u_pos === undefined) continue;
    const mine = it.face === side;
    if (!mine && it.depth !== 'full') continue;
    const pos = drag && drag.id === it.id ? drag.u : it.u_pos;
    const xf = drag && drag.id === it.id ? drag.x : it.x_frac ?? 0;
    const wf = it.w_frac ?? 1;
    const full = wf >= 0.99;
    // von hinten gesehen ist links und rechts vertauscht
    const xv = mine ? xf : 1 - xf - wf;
    // volle Breite von vorne: Montagewinkel liegen auf den Profilschienen und sind in deren Löcher geschraubt
    const cat = CATALOG[it.model_key];
    const onRails = full && mine && it.u_height > 0;
    const EARW = RAIL - 2;
    const ix = onRails ? dx - EARW : dx + 1 + xv * (DW - 2), iwid = onRails ? DW + EARW * 2 : wf * (DW - 2);
    if (it.u_height === 0) {
      // Fachboden ohne HE: Blechboden mit Lochkante und Winkeln an der Unterkante der HE
      const yb = y0 + top(pos) + UH;
      o.push(`<g data-item="${it.id}" data-face="${side}" class="rk-item${mine ? '' : ' ghost'}" transform="translate(${ix},${yb - 3.6})">`
        + `<rect x="0" y="0" width="${iwid}" height="3.6" rx=".5" fill="url(#rkf-metal)" stroke="#2a2d31" stroke-width=".35"/><rect x="2" y=".9" width="${Math.max(0, iwid - 4)}" height="1.8" fill="url(#rkf-perf)"/>`
        + `<path d="M.5,0 L-1.5,-5 H1.5 Z M${iwid - .5},0 L${iwid + 1.5},-5 H${iwid - 1.5} Z" fill="${P.rail2}"/>`
        + (sel === it.id ? `<rect x="-3" y="-6" width="${iwid + 6}" height="11" rx="3" fill="none" stroke="${P.sel}" stroke-width="1.6"/>` : '') + '</g>');
      continue;
    }
    const yy = y0 + (rack.numbering === 'top' ? top(pos) : top(pos + it.u_height - 1));
    const hh = it.u_height * UH;
    const planned = it.status === 'planned' || it.status === 'retired';
    o.push(`<g data-item="${it.id}" data-face="${side}" class="rk-item${mine ? '' : ' rear'}${planned ? ' planned' : ''}" transform="translate(${ix},${yy})">${cat ? catalogFace(cat, it, iwid, hh, { view: mine ? 'front' : 'rear', ear: onRails ? EARW : 9, onRails, opening: DW - 2 }) : deviceFace(it, iwid, hh, { view: mine ? 'front' : 'rear', full, ear: onRails ? EARW : 9 })}`
      + (mine || it.show_name === 0 ? '' : sticker(cat ? Math.max(3.5, (iwid - Math.min(iwid, (cat.width_mm || 440) * (DW - 2) / 450)) / 2 + 3) : full ? 11 : 3.5, 1.4, it.name))
      + (it.status === 'spare' ? `<rect x="${iwid - 36}" y="1.6" width="24" height="6.4" rx="1.2" fill="#c9ad72" fill-opacity=".9"/><text x="${iwid - 24}" y="6.3" class="rk-tag" text-anchor="middle">${esc(t('Reserve'))}</text>` : '')
      + (planned ? `<rect x="0" y="0.5" width="${iwid}" height="${hh - 1}" rx="1" fill="none" stroke="${P.sel}" stroke-dasharray="3 2" stroke-width=".8"/>` : '')
      + (sel === it.id ? `<rect x="-2" y="-1.5" width="${iwid + 4}" height="${hh + 3}" rx="2" fill="none" stroke="${P.sel}" stroke-width="1.6"/>` : '')
      + '</g>');
  }
  // 0 HE (seitlich): senkrechte PDU mit Anzeige und Kaltgeräte-Buchsen
  for (const it of items.filter(x => (x.u_pos === null || x.u_pos === undefined) && x.side && x.face === side)) {
    const sx = it.side === 'left' ? x0 + 2 : x0 + iw - SIDE + 2;
    const bw = SIDE - 4, bh = hIn - 8;
    const n = Math.floor((bh - 30) / 11);
    o.push(`<g data-item="${it.id}" class="rk-item" transform="translate(${sx},${y0 + 4})"><rect width="${bw}" height="${bh}" rx="1.5" fill="#1f1e20" stroke="#3b393c" stroke-width=".5"/><rect width="${bw}" height="${bh}" rx="1.5" fill="url(#rkf-sheen)"/>`
      + `<rect x="1.6" y="4" width="${bw - 3.2}" height="9" rx=".6" fill="url(#rkf-lcd)"/><text x="${bw / 2}" y="10.2" class="rk-pdu" text-anchor="middle">${esc(it.power_w ? `${Math.round(it.power_w / 230 * 10) / 10}A` : '0.0A')}</text>`
      + Array.from({ length: Math.max(0, n) }, (_, i) => `<path d="M2.5,${22 + i * 11} h${bw - 5} v5.2 l-1.4,1.4 h-${bw - 7.8} l-1.4,-1.4 z" fill="#0b0c0e" stroke="#5a5f66" stroke-width=".35"/>`).join('')
      + (sel === it.id ? `<rect x="-2" y="-2" width="${bw + 4}" height="${bh + 4}" rx="3" fill="none" stroke="${P.sel}" stroke-width="1.6"/>` : '') + '</g>');
  }
  return { svg: o.join(''), width: nums ? NUM * 2 + iw : iw, height: hAll };
}
const RACK_CSS = P => `text{font-family:Inter,"Segoe UI",Arial,sans-serif;fill:${P.text}}
    .rk-num{font-family:"JetBrains Mono",Consolas,monospace;font-size:7.5px;fill:${P.num}}
    .rk-tag{font-size:4.6px;font-weight:700;fill:#1b1b1b}.rk-pdu{font-family:"JetBrains Mono",Consolas,monospace;font-size:4.4px;fill:#9fd09f}
    .rear{opacity:.78}.ghost{opacity:.5}.planned{opacity:.6}${FACE_CSS}${CATALOG_CSS}
    .rk-head{font-size:15px;font-weight:700;fill:${P.title}}.rk-meta{font-size:10px;fill:${P.muted}}.rk-side{font-size:10.5px;font-weight:600;fill:${P.muted};letter-spacing:.08em}
    .rk-rname{font-size:12px;font-weight:700;fill:${P.title}}`;

export function drawRack(rack, { theme = 'dark', sel = null, drag = null, title = true } = {}) {
  const P = THEME[theme] || THEME.dark;
  const F = drawSide(rack, 'front', P, sel, drag), R = drawSide(rack, 'rear', P, sel, drag);
  const gap = 60, head = title ? 88 : 30;
  const W = F.width + gap + R.width + 40, H = head + F.height + 40;
  const css = RACK_CSS(P);
  const meta = [rack.room && `${t('Raum')} ${rack.room}`, rack.row_pos && `${t('Position')} ${rack.row_pos}`, `${rack.height_u} ${t('HE')}`, `${rack.width_mm} × ${rack.depth_mm} mm`, rack.vendor && [rack.vendor, rack.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" class="rksvg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><defs>${rackDefs(P)}</defs><style>${scopeCss(css, 'rksvg')}</style><rect width="${W}" height="${H}" fill="${P.bg}"/>`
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
      + (pad > 1 ? `<rect x="0" y="0" width="${w}" height="${hgt}" rx="3" fill="${P.frame}"/><rect x="3" y="${CAP * sy}" width="${pad - 3}" height="${hgt - CAP * sy * 2}" fill="${P.chan}"/><rect x="${w - pad}" y="${CAP * sy}" width="${pad - 3}" height="${hgt - CAP * sy * 2}" fill="${P.chan}"/>` : '')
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
  const css = `${RACK_CSS(P)}.rk-num{font-size:9px}.rk-meta{font-size:9.5px}.dragging{opacity:.7}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" class="rksvg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><defs>${rackDefs(P)}`
    + `<linearGradient id="rk-wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${P.inside2}"/><stop offset="1" stop-color="${P.inside}"/></linearGradient></defs><style>${scopeCss(css, 'rksvg')}</style>`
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
      cat: selectEl([['', t('– Standardgerät –')], ...catalogOptions()], v.model_key || ''),
      kind: selectEl(Object.entries(KINDS).map(([k, x]) => [k, t(x.label)]), v.kind || 'server'),
      name: input(v.name || '', { placeholder: t('z. B. SW-CORE-01') }),
      showName: h('input', { type: 'checkbox', checked: v.show_name !== 0 }),
      u: input(v.u_pos ?? '', { type: 'number', min: 1, max: cur.height_u, placeholder: t('frei = erste freie HE') }),
      hu: input(String(v.u_height ?? 1), { type: 'number', min: 0, max: cur.height_u }),
      face: selectEl([['front', t('Vorderseite')], ['rear', t('Rückseite')]], v.face || 'front'),
      depth: selectEl([['full', t('volle Tiefe (belegt beide Seiten)')], ['half', t('halbe Tiefe (nur diese Seite)')]], v.depth || (SHALLOW.has(v.kind || 'server') ? 'half' : 'full')),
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
    f.kind.addEventListener('change', () => { if (!it && !f.hu.dataset.touched) f.hu.value = String(KINDS[f.kind.value]?.u || 1); if (!it) f.depth.value = SHALLOW.has(f.kind.value) ? 'half' : 'full'; });
    f.cat.addEventListener('change', () => {
      const m = CATALOG[f.cat.value];
      if (!m) return;
      f.kind.value = m.kind; f.hu.value = String(m.u); f.hu.dataset.touched = '1';
      f.ports.value = String(m.ports ?? ''); f.pw.value = String(m.power_w ?? ''); f.kg.value = String(m.weight_kg ?? '');
      f.vendor.value = m.vendor; f.model.value = m.sku || m.model;
      f.depth.value = (m.depth_mm || 0) < (cur.depth_mm || 1000) * .6 ? 'half' : 'full';
      f.wpct.value = '100'; f.xpct.value = '0';
      if (!f.name.value.trim()) f.name.value = m.model;
      catInfo.textContent = m.info ? t(m.info) : '';
    });
    f.preset.addEventListener('change', () => { if (!f.preset.value) return; const [w, x] = f.preset.value.split('|').map(Number); f.wpct.value = String(Math.round(w * 100)); f.xpct.value = String(Math.round(x * 100)); f.preset.value = ''; });
    f.hu.addEventListener('input', () => { f.hu.dataset.touched = '1'; });
    const catInfo = h('div', { class: 'muted small' }, CATALOG[v.model_key] ? t(CATALOG[v.model_key].info) : '');
    const body = h('div', {},
      field(t('Gerät aus dem Hersteller-Katalog'), f.cat, t('Übernimmt Höhe, Tiefe, Ports, Leistung, Gewicht und die originale Anordnung der Front')),
      catInfo,
      h('div', { class: 'ipam-two' }, field(t('Art'), f.kind), field(t('Name'), f.name)),
      h('label', { class: 'check' }, f.showName, h('span', {}, t('Name auf dem Gerät zeigen (Typenschild vorne, Etikett hinten)'))),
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
      return { x_frac: xf, w_frac: wf, show_name: f.showName.checked ? 1 : 0, model_key: f.cat.value, kind: f.kind.value, name: f.name.value.trim() || t(KINDS[f.kind.value].label), u_pos: f.side.value ? null : u, u_height: hu, face: f.face.value, depth: f.depth.value, side: f.side.value, status: f.status.value,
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

  // ---- Rechtsklick: Gerät, freie HE, Rack (Raumansicht) oder leere Fläche
  const putItem = (it, patch, ok) => run(() => api('PUT', `${API}/rack-items/${it.id}`, patch), ok);
  function contextMenu(ev, can) {
    if (!ctx.showMenu) return;
    const x = ev.clientX, y = ev.clientY;
    const rg = ev.target.closest('[data-rack]');
    if (view === 'room' && rg) {
      const r = racks.find(q => q.id === Number(rg.dataset.rack));
      if (!r) return;
      const open = () => { cur = r; view = 'rack'; sel = null; remember(); paint(); };
      return ctx.showMenu(x, y, [
        { label: t('Rack öffnen'), icon: 'mdi-magnify-plus-outline', run: open },
        { label: t('Rack bearbeiten …'), icon: 'mdi-pencil-outline', on: can, run: () => { cur = r; rackDialog(r); } },
        { sep: true },
        { label: t('Rack löschen …'), icon: 'mdi-trash-can-outline', danger: true, on: can, run: () => { cur = r; removeRack(); } }]);
    }
    const g = ev.target.closest('[data-item]');
    const it = g ? cur.items.find(q => q.id === Number(g.dataset.item)) : null;
    if (it) {
      sel = it.id; paintCanvas(); paintSide();
      const other = it.face === 'front' ? 'rear' : 'front';
      const st = s => ({ label: t(STATUS[s]), icon: it.status === s ? 'mdi-radiobox-marked' : 'mdi-radiobox-blank', on: can && it.status !== s, run: () => putItem(it, { status: s }) });
      return ctx.showMenu(x, y, [
        { label: t('Bearbeiten …'), icon: 'mdi-pencil-outline', key: t('Doppelklick'), on: can, run: () => editDialog(it) },
        { label: t('Duplizieren'), icon: 'mdi-content-copy', on: can, run: () => duplicate(it) },
        { label: it.show_name === 0 ? t('Name einblenden') : t('Name ausblenden'), icon: it.show_name === 0 ? 'mdi-label-outline' : 'mdi-label-off-outline', on: can, run: () => putItem(it, { show_name: it.show_name === 0 ? 1 : 0 }) },
        { sep: true },
        { label: other === 'rear' ? t('Auf die Rückseite') : t('Auf die Vorderseite'), icon: 'mdi-swap-horizontal', on: can && !it.side, run: () => putItem(it, { face: other }) },
        { label: it.depth === 'full' ? t('Halbe Tiefe (nur diese Seite)') : t('Volle Tiefe (beide Seiten)'), icon: 'mdi-arrow-collapse-horizontal', on: can && !it.side, run: () => putItem(it, { depth: it.depth === 'full' ? 'half' : 'full' }) },
        { label: t('Eine HE höher'), icon: 'mdi-arrow-up', on: can && !it.side && it.u_pos + Math.max(1, it.u_height) <= cur.height_u, run: () => putItem(it, { u_pos: it.u_pos + 1 }) },
        { label: t('Eine HE tiefer'), icon: 'mdi-arrow-down', on: can && !it.side && it.u_pos > 1, run: () => putItem(it, { u_pos: it.u_pos - 1 }) },
        { sep: true },
        st('active'), st('planned'), st('spare'), st('retired'),
        { sep: true },
        { label: t('Entfernen …'), icon: 'mdi-trash-can-outline', danger: true, on: can, run: () => removeItem(it) }]);
    }
    const slot = ev.target.closest('[data-slot]');
    if (slot) {
      const u = Number(slot.dataset.slot), face = slot.dataset.face;
      const quick = (kind, extra = {}) => run(() => api('POST', `${API}/racks/${cur.id}/items`, { kind, name: t(KINDS[kind].label), face, u_pos: u, u_height: KINDS[kind].u, ...extra }));
      const fits = hgt => freeAt(cur, face, hgt, SHALLOW.has('blank') ? 'half' : 'full')(u);
      return ctx.showMenu(x, y, [
        { label: t('Hier einbauen …'), icon: 'mdi-plus', on: can, run: () => addDialog({ face, u }) },
        ...catalogOptions().map(([k, l]) => ({ label: t('{0} hier einbauen', CATALOG[k].model), title: l, icon: 'mdi-package-variant-closed', on: can && freeAt(cur, face, CATALOG[k].u, 'half')(u), run: () => {
          const m = CATALOG[k];
          return run(() => api('POST', `${API}/racks/${cur.id}/items`, { kind: m.kind, name: m.model, model_key: k, face, u_pos: u, u_height: m.u, ports: m.ports, power_w: m.power_w, weight_kg: m.weight_kg, vendor: m.vendor, model: m.sku || m.model, depth: (m.depth_mm || 0) < (cur.depth_mm || 1000) * .6 ? 'half' : 'full' }));
        } })),
        { sep: true },
        { label: t('Blende einsetzen'), icon: 'mdi-minus-box-outline', on: can && fits(1), run: () => quick('blank') },
        { label: t('Kabelführung einsetzen'), icon: 'mdi-cable-data', on: can && fits(1), run: () => quick('cable') },
        { label: t('Fachboden hier (0 HE)'), icon: 'mdi-tray', on: can, run: () => quick('shelf', { u_height: 0 }) },
        { sep: true },
        { label: t('Rack bearbeiten …'), icon: 'mdi-pencil-outline', on: can, run: () => rackDialog(cur) }]);
    }
    ctx.showMenu(x, y, [
      { label: t('Einbau hinzufügen …'), icon: 'mdi-plus', on: can, run: () => addDialog({}) },
      { label: t('Rack bearbeiten …'), icon: 'mdi-pencil-outline', on: can, run: () => rackDialog(cur) },
      { sep: true },
      { label: view === 'room' ? t('Raumansicht') : t('Zur Raumansicht'), icon: 'mdi-floor-plan', on: view !== 'room', run: () => { view = 'room'; sel = null; paint(); } }]);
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
        kv(t('Hersteller'), it.vendor), kv(t('Modell'), it.model), CATALOG[it.model_key] ? kv(t('Katalog'), t(CATALOG[it.model_key].info)) : null, kv(t('Seriennummer'), it.serial), kv(t('Inventarnummer'), it.asset),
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
      h('div', { class: 'muted small' }, t('Klick auf eine freie HE baut dort ein; Geräte lassen sich auf der HE-Skala ziehen. Volle Tiefe belegt beide Seiten und zeigt auf der anderen Seite die Geräterückseite.'))));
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
    els.canvas.addEventListener('contextmenu', ev => { ev.preventDefault(); contextMenu(ev, can); });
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
