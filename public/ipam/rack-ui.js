// Rack-Dokumentation: Racks mit Vorder- und Rückansicht, Einbauten mit detailreicher Front je Geräteart,
// Ziehen auf der HE-Skala, Kennzahlen (HE, Leistung, Gewicht), Export und Druck.
import { t, locale } from './i18n.js';
import { attachZoomPan, ZMIN, ZMAX } from './zoom-pan.js';
import { deviceFace, sticker, FACE_DEFS, FACE_CSS } from './rack-faces.js';
import { CATALOG, RACK_CATALOG, catalogFace, CATALOG_CSS, portMapOf } from './rack-catalog.js';
// Stilregeln der Zeichnung nur für diese Zeichnung: sonst gelten .mono, .seg … im ganzen Netzplan
const scopeCss = (css, cls) => css.replace(/(^|\})\s*([^{}@]+)\{/g, (m, b, sel) => `${b}${sel.split(',').map(x => `.${cls} ${x.trim()}`).join(',')}{`);

const UH = 27; // Höhe einer HE in Pixeln (44,45 mm – gleicher Maßstab wie waagrecht: 450 mm ≈ 270 px)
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
// Verläufe des Schranks je Farbe (eigene IDs, damit dunkle und helle Schränke in einer Raumansicht nebeneinander passen)
const cabDefs = (P, x) => `<linearGradient id="rk-side${x}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${P.frame2}"/><stop offset=".5" stop-color="${P.frame}"/><stop offset="1" stop-color="${P.frame2}"/></linearGradient>
  <linearGradient id="rk-rail${x}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${P.rail2}"/><stop offset=".35" stop-color="${P.rail}"/><stop offset=".7" stop-color="${P.rail}"/><stop offset="1" stop-color="${P.rail2}"/></linearGradient>
  <linearGradient id="rk-depth${x}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${P.inside}"/><stop offset=".12" stop-color="${P.inside2}"/><stop offset=".88" stop-color="${P.inside2}"/><stop offset="1" stop-color="${P.inside}"/></linearGradient>
  <linearGradient id="rk-cap${x}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${P.frame}"/><stop offset="1" stop-color="${P.frame2}"/></linearGradient>`;
const rackDefs = P => `${FACE_DEFS}${cabDefs(P, '')}`;

// ---------- ein Rack zeichnen (eine Seite) ----------
// Koordinaten: links oben = (0,0); HE-Raster und Maße bleiben gleich (Ziehen, Klicken, Raumansicht)
export const FRAME_W = SIDE + RAIL + DW + RAIL + SIDE;
const CABINET = {
  light: { frame: '#d6d7d0', frame2: '#bfc1ba', edge: '#8f928c', inside: '#c9cbc5', inside2: '#dcddd8', chan: '#c3c5bf', rail: '#9ea4aa', rail2: '#6c7278', hole: '#3a3f45', uline: '#000000' },
  // hellgrauer Schrank, Innenraum (Rückwand, Kanäle) dunkel
  'light-dark': { frame: '#d6d7d0', frame2: '#bfc1ba', edge: '#8f928c', inside: '#0c0e10', inside2: '#16191d', chan: '#121417', rail: '#9ea4aa', rail2: '#6c7278', hole: '#3a3f45', uline: '#ffffff' },
  // etwas dunkleres Grau und Anthrazit (RAL 7016)
  grey: { frame: '#a9adb0', frame2: '#93979b', edge: '#6c7074', inside: '#878b8f', inside2: '#9a9ea2', chan: '#83878b', rail: '#8c9298', rail2: '#5f656b', hole: '#2a2e33', uline: '#000000' },
  anthracite: { frame: '#3d4146', frame2: '#2c3034', edge: '#1a1c1f', inside: '#0c0e10', inside2: '#16191d', chan: '#121417', rail: '#7d848b', rail2: '#50565c', hole: '#07080a', uline: '#ffffff' }
};
// Freiraum über/unter den Profilschienen in px (Kabeleinführung u. ä.)
export const spaceOf = r => ({ top: (Number(r.space_top_mm) || 0) * UH / MMU, bot: (Number(r.space_bot_mm) || 0) * UH / MMU });
// Dach/Boden: Lochblech, Lüftungsschlitze, geschlossen, zwei Lüfter oder Bürstenleiste
function vent(kind, x, y, w, hh) {
  if (kind === 'none') return '';
  if (kind === 'slots') return `<rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="1" fill="url(#rkf-slots)"/>`;
  if (kind === 'brush') return entryAt('brush', x + w / 2, y - 2, w * .6, hh + 4);
  if (kind === 'fan') {
    const r = hh / 2 + 1.5, cy = y + hh / 2;
    return [x + w * .3, x + w * .7].map(cx => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#0b0c0e" stroke="#000" stroke-opacity=".5" stroke-width=".5"/><circle cx="${cx}" cy="${cy}" r="${r - 1.2}" fill="none" stroke="#3a3e44" stroke-width=".5"/><circle cx="${cx}" cy="${cy}" r="${r * .35}" fill="#2a2d31"/>`
      + `<path d="M${cx - r + 1},${cy} H${cx + r - 1} M${cx},${cy - r + 1} V${cy + r - 1}" stroke="#3a3e44" stroke-width=".45"/>`).join('');
  }
  return `<rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="1" fill="url(#rkf-perf)"/>`;
}
const VENTS = () => [['perf', t('Lochblech')], ['slots', t('Lüftungsschlitze')], ['none', t('geschlossen')], ['fan', t('Lüfter')], ['brush', t('Bürstenleiste (Kabeldurchführung)')]];
// Kabeleinführung: Bürstenleiste oder offener Ausbruch, mittig im Freiraum
function entryAt(kind, cx, y, w, hh) {
  if (kind === 'none' || hh < 3) return '';
  const eh = Math.min(hh - 2, 11), ey = y + (hh - eh) / 2, ex = cx - w / 2;
  if (kind === 'open') return `<rect x="${ex}" y="${ey}" width="${w}" height="${eh}" rx="${Math.min(3, eh / 2)}" fill="#050506" stroke="#000" stroke-opacity=".5" stroke-width=".5"/>`;
  const n = Math.floor(w / 1.4);
  return `<rect x="${ex - 2}" y="${ey - 1.5}" width="${w + 4}" height="${eh + 3}" rx="1.5" fill="#2b2d31" stroke="#17181a" stroke-width=".4"/><rect x="${ex}" y="${ey}" width="${w}" height="${eh}" fill="#0b0c0d"/>`
    + `<path d="${Array.from({ length: n }, (_, i) => `M${(ex + .7 + i * 1.4).toFixed(1)},${ey} V${(ey + eh / 2 - .3).toFixed(1)} M${(ex + .7 + i * 1.4).toFixed(1)},${(ey + eh).toFixed(1)} V${(ey + eh / 2 + .3).toFixed(1)}`).join(' ')}" stroke="#3d4046" stroke-width=".45"/>`;
}
function drawSide(rack, side, P0, sel, drag, { nums = true } = {}) {
  const P = CABINET[rack.color] ? { ...P0, ...CABINET[rack.color] } : P0;
  const sx = CABINET[rack.color] ? `-${rack.color}` : '';
  const H = rack.height_u;
  const top = U => (rack.numbering === 'top' ? (U - 1) * UH : (H - U) * UH); // Oberkante der HE U
  const iw = FRAME_W;
  const o = [sx ? `<defs>${cabDefs(P, sx)}</defs>` : ''];
  const x0 = nums ? NUM : 0; // Rahmen beginnt nach der Nummern-Spalte
  const SP = spaceOf(rack);
  const y0 = CAP + SP.top, hIn = H * UH, hAll = hIn + CAP * 2 + SP.top + SP.bot;
  const yBot = y0 + hIn + SP.bot; // Oberkante des Bodens
  const dx = x0 + SIDE + RAIL;
  const railL = x0 + SIDE, railR = x0 + SIDE + RAIL + DW;
  // Schrank: Seitenwände, Dach mit Lochblech, Sockel mit Füßen
  o.push(`<rect x="${x0}" y="0" width="${iw}" height="${hAll}" rx="3" fill="url(#rk-side${sx})" stroke="${P.edge}" stroke-width=".8"/>`);
  o.push(`<rect x="${x0 + 2}" y="2" width="${iw - 4}" height="${CAP - 4}" rx="2" fill="url(#rk-cap${sx})" stroke="${P.edge}" stroke-opacity=".6" stroke-width=".5"/>`
    + vent(rack.roof || 'perf', x0 + 22, 7, iw - 44, CAP - 14));
  o.push(`<rect x="${x0 + 2}" y="${yBot + 2}" width="${iw - 4}" height="${CAP - 4}" rx="2" fill="url(#rk-cap${sx})" stroke="${P.edge}" stroke-opacity=".6" stroke-width=".5"/>`
    + vent(rack.floor || 'slots', x0 + 22, yBot + 7, iw - 44, CAP - 14));
  // Freiraum über/unter den Schienen: Innenraum ohne Schienen, mit Kabeleinführung
  const spare = (y, hh, kind) => hh > 0 ? `<rect x="${x0 + 2}" y="${y}" width="${iw - 4}" height="${hh}" fill="${P.chan}"/><rect x="${railL}" y="${y}" width="${RAIL * 2 + DW}" height="${hh}" fill="url(#rk-depth${sx})"/>`
    + `<path d="M${railL},${y} H${railR + RAIL} M${railL},${y + hh} H${railR + RAIL}" stroke="#000" stroke-opacity=".25" stroke-width=".5"/>` + entryAt(kind, x0 + iw / 2, y, DW * 0.72, hh) : '';
  o.push(spare(CAP, SP.top, rack.entry_top || 'none'), spare(y0 + hIn, SP.bot, rack.entry_bot || 'none'));
  if (rack.mount !== 'wall') for (const fx of [x0 + 10, x0 + iw - 28]) o.push(`<rect x="${fx}" y="${hAll - 1}" width="18" height="4" rx="1" fill="${P.edge}"/>`);
  // seitliche Kanäle (0 HE) mit Kabeldurchführungen
  for (const cx of [x0, x0 + iw - SIDE]) {
    o.push(`<rect x="${cx + 2}" y="${y0}" width="${SIDE - 4}" height="${hIn}" fill="${P.chan}"/>`);
    for (let y = y0 + 10; y < y0 + hIn - 14; y += UH * 3) o.push(`<rect x="${cx + SIDE / 2 - 2.2}" y="${y}" width="4.4" height="12" rx="2.2" fill="#000" fill-opacity=".45"/>`);
  }
  // Innenraum mit Tiefe, feine HE-Linien
  o.push(`<rect x="${railL}" y="${y0}" width="${RAIL * 2 + DW}" height="${hIn}" fill="url(#rk-depth${sx})"/>`);
  for (let U = 1; U < H; U++) o.push(`<path d="M${dx},${y0 + U * UH} H${dx + DW}" stroke="${P.uline}" stroke-opacity=".045" stroke-width=".5"/>`);
  for (let U = 1; U <= H; U++) o.push(`<rect data-slot="${U}" data-face="${side}" x="${dx}" y="${y0 + top(U)}" width="${DW}" height="${UH}" fill="transparent" class="rk-free"/>`);
  // Profilschienen: Blech mit Kante, Vierkantlöcher (3 je HE), HE-Teilung, Nummern
  for (const rx of [railL, railR]) {
    o.push(`<rect x="${rx}" y="${y0}" width="${RAIL}" height="${hIn}" fill="url(#rk-rail${sx})"/><path d="M${rx + .4},${y0} V${y0 + hIn} M${rx + RAIL - .4},${y0} V${y0 + hIn}" stroke="#000" stroke-opacity=".35" stroke-width=".5"/>`);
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
  const far = it => it.face !== side && it.depth !== 'full';
  const items = (rack.items || []).slice().sort((a, b) => far(b) - far(a));
  for (const it of items) {
    if (it.u_pos === null || it.u_pos === undefined) continue;
    const mine = it.face === side;
    const pos = drag && drag.group ? (drag.group.includes(it.id) ? it.u_pos + drag.du : it.u_pos) : drag && drag.id === it.id ? drag.u : it.u_pos;
    const liftNow = drag && drag.id === it.id && drag.lift !== undefined ? drag.lift : Number(it.lift_mm) || 0;
    const xf = drag && drag.id === it.id ? drag.x : it.x_frac ?? 0;
    const wf = it.w_frac ?? 1;
    const full = wf >= 0.99;
    // von hinten gesehen ist links und rechts vertauscht
    const xv = mine ? xf : 1 - xf - wf;
    // volle Breite von vorne: Montagewinkel liegen auf den Profilschienen und sind in deren Löcher geschraubt
    const cat = CATALOG[it.model_key];
    const onRails = full && mine && it.u_height > 0 && !isFree(it);
    const EARW = RAIL - 2;
    const ix = onRails ? dx - EARW : dx + 1 + xv * (DW - 2), iwid = onRails ? DW + EARW * 2 : wf * (DW - 2);
    if (it.u_height === 0) {
      // Fachboden ohne HE: Blechboden mit Lochkante und Winkeln an der Unterkante der HE
      const yb = y0 + top(pos) + UH;
      o.push(`<g data-item="${it.id}" data-face="${side}" class="rk-item${mine ? '' : ' ghost'}${far(it) ? ' far' : ''}" transform="translate(${ix},${yb - 3.6})">`
        + `<rect x="0" y="0" width="${iwid}" height="3.6" rx=".5" fill="url(#rkf-metal)" stroke="#2a2d31" stroke-width=".35"/><rect x="2" y=".9" width="${Math.max(0, iwid - 4)}" height="1.8" fill="url(#rkf-perf)"/>`
        + `<path d="M.5,0 L-1.5,-5 H1.5 Z M${iwid - .5},0 L${iwid + 1.5},-5 H${iwid - 1.5} Z" fill="${P.rail2}"/>`
        + (isSel(sel, it.id) ? `<rect x="-3" y="-6" width="${iwid + 6}" height="11" rx="3" fill="none" stroke="${P.sel}" stroke-width="1.6"/>` : '') + '</g>');
      continue;
    }
    // frei stehend: steht auf der Unterkante seiner HE (Fachboden) plus Abstand (gestapelt), Höhe in mm
    const free = isFree(it);
    const hh = free ? Number(it.h_mm) * UH / MMU : it.u_height * UH;
    const yy = free ? y0 + top(pos) + UH - liftNow * UH / MMU - hh : y0 + (rack.numbering === 'top' ? top(pos) : top(pos + it.u_height - 1));
    const planned = it.status === 'planned' || it.status === 'retired';
    o.push(`<g data-item="${it.id}" data-face="${side}" class="rk-item${mine ? '' : ' rear'}${far(it) ? ' far' : ''}${planned ? ' planned' : ''}" transform="translate(${ix},${yy})">${cat ? catalogFace(cat, it, iwid, hh, { view: mine ? 'front' : 'rear', ear: onRails ? EARW : 9, onRails, opening: DW - 2 }) : deviceFace(it, iwid, hh, { view: mine ? 'front' : 'rear', full, ear: onRails ? EARW : 9 })}`
      + (mine || it.show_name === 0 ? '' : sticker(cat ? Math.max(3.5, (iwid - Math.min(iwid, (cat.width_mm || 440) * (DW - 2) / 450)) / 2 + 3) : full ? 11 : 3.5, 1.4, it.name))
      + (it.status === 'spare' ? `<rect x="${iwid - 36}" y="1.6" width="24" height="6.4" rx="1.2" fill="#c9ad72" fill-opacity=".9"/><text x="${iwid - 24}" y="6.3" class="rk-tag" text-anchor="middle">${esc(t('Reserve'))}</text>` : '')
      + (planned ? `<rect x="0" y="0.5" width="${iwid}" height="${hh - 1}" rx="1" fill="none" stroke="${P.sel}" stroke-dasharray="3 2" stroke-width=".8"/>` : '')
      + (isSel(sel, it.id) ? `<rect x="-2" y="-1.5" width="${iwid + 4}" height="${hh + 3}" rx="2" fill="none" stroke="${P.sel}" stroke-width="1.6"/>` : '')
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
      + (isSel(sel, it.id) ? `<rect x="-2" y="-2" width="${bw + 4}" height="${bh + 4}" rx="3" fill="none" stroke="${P.sel}" stroke-width="1.6"/>` : '') + '</g>');
  }
  return { svg: o.join(''), width: nums ? NUM * 2 + iw : iw, height: hAll };
}
const RACK_CSS = P => `.rk-item.far{opacity:.5}text{font-family:Inter,"Segoe UI",Arial,sans-serif;fill:${P.text}}
    .rk-num{font-family:"JetBrains Mono",Consolas,monospace;font-size:7.5px;fill:${P.num}}
    .rk-tag{font-size:4.6px;font-weight:700;fill:#1b1b1b}.rk-pdu{font-family:"JetBrains Mono",Consolas,monospace;font-size:4.4px;fill:#9fd09f}
    .rear{opacity:.78}.ghost{opacity:.5}.planned{opacity:.6}${FACE_CSS}${CATALOG_CSS}
    .rk-head{font-size:15px;font-weight:700;fill:${P.title}}.rk-meta{font-size:10px;fill:${P.muted}}.rk-side{font-size:10.5px;font-weight:600;fill:${P.muted};letter-spacing:.08em}
    .rk-rname{font-size:12px;font-weight:700;fill:${P.title}}`;

export function drawRack(rack, { theme = 'dark', sel = null, drag = null, title = true, rear = true, plain = false } = {}) {
  const P = THEME[theme] || THEME.dark;
  const F = drawSide(rack, 'front', P, sel, drag), R = rear ? drawSide(rack, 'rear', P, sel, drag) : { svg: '', width: 0 };
  const gap = rear ? 60 : 0, head = title ? 88 : 30;
  const W = F.width + gap + R.width + 40, H = head + F.height + 40;
  const css = RACK_CSS(P);
  const meta = [rack.room && `${t('Raum')} ${rack.room}`, rack.row_pos && `${t('Position')} ${rack.row_pos}`, `${rack.height_u} ${t('HE')}`, `${rack.width_mm} × ${rack.depth_mm} mm`, rack.vendor && [rack.vendor, rack.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" class="rksvg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><defs>${rackDefs(P)}</defs><style>${scopeCss(css, 'rksvg')}</style>${plain ? '' : `<rect width="${W}" height="${H}" fill="${P.bg}"/>`}`
    + (title ? `<text x="20" y="28" class="rk-head">${esc(rack.name)}</text><text x="20" y="46" class="rk-meta">${esc(meta)}</text>` : '')
    + `<text x="${20 + F.width / 2}" y="${head - 12}" class="rk-side" text-anchor="middle">${esc(t('VORDERSEITE'))}</text>${rear ? `<text x="${20 + F.width + gap + R.width / 2}" y="${head - 12}" class="rk-side" text-anchor="middle">${esc(t('RÜCKSEITE'))}</text>` : ''}`
    + `<g transform="translate(20,${head})">${F.svg}</g>${rear ? `<g transform="translate(${20 + F.width + gap},${head})">${R.svg}</g>` : ''}</svg>`;
  return { svg, width: W, height: H, head, sideW: F.width, gap };
}

// belegte HE je Seite (volle Tiefe zählt auf beiden Seiten)
export function usage(rack) {
  const occ = { front: new Set(), rear: new Set() };
  for (const it of rack.items || []) {
    if (it.u_pos === null || it.u_pos === undefined || it.u_height === 0) continue;
    const u0 = isFree(it) && rack.numbering === 'top' ? it.u_pos - it.u_height + 1 : it.u_pos;
    for (let u = u0; u < u0 + it.u_height; u++) {
      if (it.face === 'front' || it.depth === 'full') occ.front.add(u);
      if (it.face === 'rear' || it.depth === 'full') occ.rear.add(u);
    }
  }
  const power = (rack.items || []).filter(i => i.status !== 'retired').reduce((n, i) => n + (Number(i.power_w) || 0), 0);
  const weight = (rack.items || []).reduce((n, i) => n + (Number(i.weight_kg) || 0), 0);
  return { front: occ.front.size, rear: occ.rear.size, occ, power, weight };
}
// Lage in mm ab Unterkante (wie der Server): HE-Geräte ganze HE, frei stehende ab der Unterkante ihrer HE plus Abstand
export const MMU = 44.45;
export const isFree = it => Number(it.h_mm) > 0 && it.u_pos !== null && it.u_pos !== undefined;
export const PLATE_MM = 11;
export const layoutOf = it => { const v = it?.layout; if (v && typeof v === 'object') return v; try { return JSON.parse(v || '{}') || {}; } catch { return {}; } };
export const isUpShelf = it => it.kind === 'shelf' && Number(it.up) === 1 && it.u_height > 0;
const rangeMM = (rack, it) => {
  const H = rack.height_u;
  if (isFree(it)) { const b = (rack.numbering === 'top' ? H - it.u_pos : it.u_pos - 1) * MMU + (Number(it.lift_mm) || 0); return [b, b + Number(it.h_mm)]; }
  const uh = Math.max(1, it.u_height);
  const b = (rack.numbering === 'top' ? H - (it.u_pos + uh - 1) : it.u_pos - 1) * MMU;
  // Fachboden mit Winkeln nach oben: belegt ist nur das Bodenblech, Geräte stehen in derselben HE
  if (isUpShelf(it)) return [b, b + PLATE_MM];
  // Winkel nach unten: das Blech liegt oben in der HE, darunter darf ein Gerät bis ans Blech reichen
  if (it.kind === 'shelf' && it.u_height > 0) return [b + uh * MMU - PLATE_MM, b + uh * MMU];
  return [b, b + uh * MMU];
};
// lichte Weite zwischen den Profilschienen (19")
export const OPEN_MM = 450;
// Auswahl: eine ID oder eine Menge (Mehrfachauswahl)
const isSel = (s, id) => (s instanceof Set ? s.has(id) : s === id);
// frei stehend: Unterkante über dem Rack-Boden (mm) ↔ HE + Abstand (HE-Kanten sind keine Pflicht)
export const bottomOf = (rack, it) => (rack.numbering === 'top' ? rack.height_u - it.u_pos : it.u_pos - 1) * MMU + (Number(it.lift_mm) || 0);
export const posFromBottom = (rack, bmm) => {
  const H = rack.height_u;
  const idx = Math.min(H - 1, Math.max(0, Math.floor(bmm / MMU + 1e-6)));
  return { u_pos: rack.numbering === 'top' ? H - idx : idx + 1, lift_mm: Math.round((bmm - idx * MMU) * 10) / 10 };
};
// ist ab HE u Platz? (Breite x..x+w als Anteil; 0 HE = Fachboden; free = { h_mm, lift_mm } für frei stehende Geräte)
const freeAt = (rack, face, height, depth, skipId = null, x = 0, w = 1, free = null) => {
  const others = (rack.items || []).filter(it => it.id !== skipId && it.u_pos !== null && it.u_pos !== undefined && (it.u_height > 0 || isFree(it))
    && (it.face === face || it.depth === 'full' || depth === 'full') && !((it.x_frac ?? 0) >= x + w - 0.001 || x >= (it.x_frac ?? 0) + (it.w_frac ?? 1) - 0.001));
  return u => {
    const me = free && Number(free.h_mm) > 0 ? { u_pos: u, h_mm: free.h_mm, lift_mm: free.lift_mm || 0 } : { u_pos: u, u_height: Math.max(1, height) };
    const [b, tp] = rangeMM(rack, me);
    if (u < 1 || u > rack.height_u || b < -0.5 || tp > rack.height_u * MMU + 0.5 || x + w > 1.001) return false;
    if (height === 0 && !me.h_mm) return true;
    return !others.some(o => { const [ob, ot] = rangeMM(rack, o); return b < ot - 0.5 && ob < tp - 0.5; });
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
    const w = r.width_mm * K, hgt = (r.height_u * 44.45 + 120 + (Number(r.space_top_mm) || 0) + (Number(r.space_bot_mm) || 0)) * K;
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
  // Mehrfachauswahl (Strg/⌘/Umschalt + Klick); sel bleibt das zuletzt angeklickte Gerät
  let multi = new Set();
  const picked = () => (cur ? cur.items.filter(x => multi.has(x.id)) : []);
  const clearMulti = () => { multi = new Set(); };
  let view = 'rack'; // rack | room
  let roomDrag = null;
  const roomKey = r => `${r.location_id || 0}|${r.room || ''}`;
  const roomRacks = key => racks.filter(r => roomKey(r) === key).sort((a, b) => (a.order_idx ?? 0) - (b.order_idx ?? 0) || a.name.localeCompare(b.name));
  const roomTitle = key => { const [l, rm] = key.split('|'); return [locName(Number(l)) || t('ohne Standort'), rm || t('ohne Raum')].join(' › '); };
  // Rückseite zeigen (gilt für alle Racks, wird gemerkt)
  const REAR_KEY = 'leitstand.ipam.rack.rear';
  let showRear = (() => { try { return localStorage.getItem(REAR_KEY) !== '0'; } catch { return true; } })();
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
      : drawRack(cur, { theme, rear: showRear, plain: theme === 'dark', sel: picked().length > 1 ? multi : sel, drag: drag && drag.moved ? drag : null });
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
    const yy = y - els.size.head - CAP - spaceOf(cur).top;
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
    const portEl = ev.target.closest('[data-port]');
    if (g) {
      const it = cur.items.find(x => x.id === Number(g.dataset.item));
      if (!it) return;
      if (ev.ctrlKey || ev.metaKey || ev.shiftKey) {
        // zur Auswahl hinzufügen oder wieder herausnehmen
        if (!multi.size && sel && sel !== it.id) multi.add(sel);
        if (multi.has(it.id)) multi.delete(it.id); else multi.add(it.id);
        sel = multi.has(it.id) ? it.id : [...multi].pop() ?? null;
        paintSide(); paintCanvas(); return;
      }
      const group = multi.has(it.id) && picked().length > 1;
      if (!group) clearMulti();
      sel = it.id; paintSide(); paintCanvas();
      if (it.u_pos === null || it.u_pos === undefined || !ctx.canWrite(cur?.tenant_id ?? null)) return;
      ev.preventDefault();
      const p = svgPt(ev);
      if (group) { drag = { id: it.id, group: picked().filter(x => x.u_pos !== null && x.u_pos !== undefined).map(x => x.id), start: uAt(p.y), du: 0, moved: false, ok: true }; return; }
      drag = { id: it.id, start: uAt(p.y), sx: p.x, sy: p.y, u0: it.u_pos, u: it.u_pos, x0: it.x_frac ?? 0, x: it.x_frac ?? 0, moved: false, ok: true, face: it.face, port: portEl ? Number(portEl.dataset.port) : null,
        ...(isFree(it) ? { b0: bottomOf(cur, it), lift0: Number(it.lift_mm) || 0, lift: Number(it.lift_mm) || 0 } : {}) };
      return;
    }
    if (slot && ctx.canWrite(cur?.tenant_id ?? null)) { addDialog({ face: slot.dataset.face, u: Number(slot.dataset.slot) }); return; }
    if (sel || multi.size) { sel = null; clearMulti(); paintSide(); paintCanvas(); }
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
    if (drag.group) {
      // ganze Auswahl gemeinsam in HE-Schritten; an den Rack-Enden anhalten
      const g = cur.items.filter(x => drag.group.includes(x.id));
      let du = uAt(p.y) - drag.start;
      const lo = Math.max(...g.map(x => 1 - x.u_pos)), hi = Math.min(...g.map(x => cur.height_u - (x.u_pos + Math.max(1, x.u_height) - 1)));
      du = Math.max(lo, Math.min(hi, du));
      if (du === drag.du) return;
      drag.du = du; drag.moved = true;
      drag.ok = groupFits(g, du);
      els.canvas.classList.toggle('rk-bad', !drag.ok);
      paintCanvas();
      return;
    }
    const it = cur.items.find(x => x.id === drag.id);
    const w = it.w_frac ?? 1;
    if (isFree(it)) {
      // millimetergenau; nahe an Fachboden-, Geräte- oder HE-Kanten einrasten (Alt: ohne Einrasten)
      const hmm = Number(it.h_mm);
      let nb = Math.max(0, Math.min(cur.height_u * MMU - hmm, drag.b0 - (p.y - drag.sy) * MMU / UH));
      if (!ev.altKey) {
        const xs = [];
        for (let k = 0; k <= cur.height_u; k++) xs.push(k * MMU);
        for (const o of cur.items || []) if (o.id !== it.id && o.u_pos !== null && o.u_pos !== undefined && (o.face === it.face || o.depth === 'full' || it.depth === 'full')) xs.push(rangeMM(cur, o)[1]);
        const near = xs.reduce((a, c) => (Math.abs(c - nb) < Math.abs(a - nb) ? c : a), Infinity);
        nb = Math.abs(near - nb) < 3 ? near : Math.round(nb * 2) / 2;
      }
      const nx = w < 0.99 ? Math.max(0, Math.min(1 - w, Math.round((drag.x0 + (p.x - drag.sx) / (DW - 2)) * 90) / 90)) : 0;
      const np = posFromBottom(cur, nb);
      if (np.u_pos === drag.u && np.lift_mm === drag.lift && nx === drag.x && drag.moved) return;
      drag.u = np.u_pos; drag.lift = np.lift_mm; drag.x = nx;
      drag.moved = drag.moved || np.u_pos !== drag.u0 || np.lift_mm !== drag.lift0 || nx !== drag.x0;
      drag.ok = freeAt(cur, it.face, it.u_height, it.depth, it.id, nx, w, { h_mm: hmm, lift_mm: np.lift_mm })(np.u_pos);
      els.canvas.classList.toggle('rk-bad', !drag.ok);
      paintCanvas();
      return;
    }
    const d = uAt(p.y) - drag.start;
    const nu = Math.max(1, Math.min(cur.height_u - Math.max(1, it.u_height) + 1, drag.u0 + d));
    // Teilbreite: auch waagrecht, Raster 1/24
    const nx = w < 0.99 ? Math.max(0, Math.min(1 - w, Math.round((drag.x0 + (p.x - drag.sx) / (DW - 2)) * 24) / 24)) : 0;
    if (nu === drag.u && nx === drag.x && drag.moved) return;
    drag.u = nu; drag.x = nx; drag.moved = nu !== drag.u0 || nx !== drag.x0 || drag.moved;
    drag.ok = freeAt(cur, it.face, it.u_height, it.depth, it.id, nx, w, null)(nu);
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
    if (d.group) {
      if (!d.moved || !d.du) { paintCanvas(); return; }
      if (!d.ok) { toast(t('Dort ist kein Platz'), 'error'); paintCanvas(); return; }
      await shiftGroup(d.group, d.du);
      return;
    }
    if (!d.moved && d.port !== null) { const it = cur.items.find(x => x.id === d.id); if (it) portDialog(it, d.port); return; }
    if (!d.moved || (d.u === d.u0 && d.x === d.x0 && d.lift === d.lift0)) { paintCanvas(); return; }
    if (!d.ok) { toast(t('Dort ist kein Platz'), 'error'); paintCanvas(); return; }
    await run(() => api('PUT', `${API}/rack-items/${d.id}`, { u_pos: d.u, x_frac: d.x, ...(d.lift !== undefined ? { lift_mm: d.lift } : {}) }));
  }

  // ---- Dialoge
  function rackDialog(rk = null) {
    const locs = [...model().locations.values()].filter(x => visibleTenant(x.tenant_id ?? null)).sort((a, b) => a.name.localeCompare(b.name));
    const f = {
      name: input(rk?.name || '', { placeholder: t('z. B. MDF1-R01') }),
      loc: selectEl([['', t('– kein Standort –')], ...locs.map(x => [String(x.id), x.code ? `${x.name} (${x.code})` : x.name])], String(rk?.location_id || (locs.length === 1 ? locs[0].id : ''))),
      room: input(rk?.room || '', { placeholder: t('z. B. Serverraum EG') }), row: input(rk?.row_pos || '', { placeholder: t('z. B. Reihe A, Platz 3') }),
      hu: input(String(rk?.height_u ?? 42), { type: 'number', min: 1, max: 60 }),
      wmm: input(String(rk?.width_mm ?? 600), { type: 'number', min: 300, max: 1200, step: 1 }),
      dmm: input(String(rk?.depth_mm ?? 1000), { type: 'number', min: 200, max: 1600, step: 1 }),
      edge: selectEl([['top', t('oben')], ['bottom', t('unten')]], 'top'),
      cat: h('input', { type: 'hidden', value: rk?.model_key || '' }),
      stop: input(String(rk?.space_top_mm ?? 0), { type: 'number', min: 0, max: 1000 }), sbot: input(String(rk?.space_bot_mm ?? 0), { type: 'number', min: 0, max: 1000 }),
      roof: selectEl(VENTS(), rk?.roof || 'perf'), floor: selectEl(VENTS(), rk?.floor || 'slots'),
      etop: selectEl([['none', t('keine')], ['brush', t('Bürstenleiste')], ['open', t('offener Ausbruch')]], rk?.entry_top || 'none'),
      ebot: selectEl([['none', t('keine')], ['brush', t('Bürstenleiste')], ['open', t('offener Ausbruch')]], rk?.entry_bot || 'none'),
      num: selectEl([['bottom', t('von unten (HE 1 unten)')], ['top', t('von oben (HE 1 oben)')]], rk?.numbering || 'bottom'),
      kg: input(rk?.max_kg ?? '', { type: 'number', min: 0, placeholder: t('z. B. 800') }), pw: input(rk?.power_w ?? '', { type: 'number', min: 0, placeholder: t('z. B. 5000') }),
      vendor: input(rk?.vendor || ''), model: input(rk?.model || ''), asset: input(rk?.asset || ''), notes: h('textarea', { rows: 3 }, rk?.notes || ''),
      mount: selectEl([['floor', t('Standrack (Boden)')], ['wall', t('Wandrack (hängt an der Wand)')]], rk?.mount || 'floor'),
      mmm: input(rk?.mount_mm ?? '', { type: 'number', min: 0, max: 5000, placeholder: t('z. B. 1200') }),
      color: selectEl([['dark', t('schwarz (RAL 9005)')], ['anthracite', t('anthrazit (RAL 7016)')], ['grey', t('grau (etwas dunkler)')], ['light', t('hellgrau (RAL 7035)')], ['light-dark', t('hellgrau (RAL 7035), Innenraum dunkel')]], rk?.color || 'dark')
    };
    // Höhe geändert: an welcher Kante kommen HE dazu bzw. fallen weg? Die Geräte bleiben, wo sie sind.
    const edgeHint = h('div', { class: 'muted small' });
    const edgeBox = h('div', { class: 'rk-edge' }, field(t('HE hinzufügen bzw. wegnehmen'), f.edge), edgeHint);
    const syncEdge = () => {
      const d = Number(f.hu.value) - (rk?.height_u ?? Number(f.hu.value));
      edgeBox.style.display = rk && d ? '' : 'none';
      if (!rk || !d) return;
      const n = Math.abs(d), where = f.edge.value === 'top' ? t('oben') : t('unten');
      const origin = rk.numbering === 'top' ? 'top' : 'bottom';
      edgeHint.textContent = (d > 0 ? t('{0} HE kommen {1} dazu.', n, where) : t('{0} HE fallen {1} weg – dort darf nichts eingebaut sein.', n, where))
        + ' ' + (f.edge.value === origin ? t('Die HE-Nummern der Geräte verschieben sich um {0}; die Geräte bleiben an ihrem Platz.', n) : t('Die Geräte behalten ihre HE-Nummern.'));
    };
    f.hu.addEventListener('input', syncEdge); f.edge.addEventListener('change', syncEdge);
    // Rack aus dem Katalog: füllt Höhe, Maße, Montage, Farbe und Hersteller aus
    const pick = h('button', { type: 'button', class: 'rk-pickcard' });
    const paintRackPick = () => {
      const m0 = RACK_CATALOG[f.cat.value];
      pick.replaceChildren(icon('mdi-server-network', '', 'sm'),
        h('span', {}, m0 ? h('b', {}, `${m0.vendor} ${m0.model}`) : t('Aus Rack-Katalog wählen …'), m0 ? h('span', { class: 'muted small' }, ` · ${m0.sku} · ${m0.width_mm} × ${m0.height_mm} × ${m0.depth_mm} mm (${t('B × H × T')})`) : ''),
        m0 ? h('span', { class: 'rk-pick-x', title: t('Katalog-Verknüpfung lösen'), onclick: e => { e.stopPropagation(); f.cat.value = ''; paintRackPick(); } }, '×') : '');
    };
    pick.addEventListener('click', () => rackCatalogPicker(k => {
      const m0 = RACK_CATALOG[k];
      f.cat.value = k; f.hu.value = String(m0.u); f.wmm.value = String(m0.width_mm); f.dmm.value = String(m0.depth_mm);
      f.mount.value = m0.mount; f.color.value = m0.color; f.vendor.value = m0.vendor; f.model.value = `${m0.series} ${m0.sku}`.trim();
      if (m0.max_kg) f.kg.value = String(m0.max_kg);
      paintRackPick(); syncEdge();
    }));
    paintRackPick();
    const m = openModal({ title: rk ? t('Rack bearbeiten') : t('Rack anlegen'), body: h('div', {},
      field(t('Schrank-Modell'), pick, t('optional – Hersteller-Rack aus dem Katalog; die Felder bleiben änderbar')),
      h('div', { class: 'ipam-two' }, field(t('Name'), f.name), field(t('Standort'), f.loc)),
      h('div', { class: 'ipam-two' }, field(t('Raum'), f.room), field(t('Position'), f.row)),
      h('div', { class: 'ipam-two' }, field(t('Höhe (HE)'), f.hu), field(t('Zählung der HE'), f.num)), edgeBox,
      h('div', { class: 'ipam-two' }, field(t('Montage'), f.mount), field(t('Unterkante über dem Boden (mm)'), f.mmm, t('nur bei Wandrack'))),
      field(t('Farbe des Schranks'), f.color),
      h('div', { class: 'ipam-two' }, field(t('Dach'), f.roof), field(t('Boden'), f.floor)),
      h('div', { class: 'ipam-two' }, field(t('Breite (mm)'), f.wmm), field(t('Tiefe (mm)'), f.dmm)),
      h('div', { class: 'ipam-two' }, field(t('Freiraum unter den Schienen (mm)'), f.sbot, t('z. B. Platz für die Kabeleinführung')), field(t('Kabeleinführung unten'), f.ebot)),
      h('div', { class: 'ipam-two' }, field(t('Freiraum über den Schienen (mm)'), f.stop), field(t('Kabeleinführung oben'), f.etop)),
      h('div', { class: 'ipam-two' }, field(t('Max. Last (kg)'), f.kg), field(t('Leistungsbudget (W)'), f.pw)),
      h('div', { class: 'ipam-two' }, field(t('Hersteller'), f.vendor), field(t('Modell'), f.model)),
      field(t('Inventarnummer'), f.asset), field(t('Notiz'), f.notes)) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, rk ? t('Speichern') : t('Anlegen'), async () => {
      const body = { name: f.name.value.trim(), location_id: f.loc.value || null, room: f.room.value, row_pos: f.row.value, height_u: Number(f.hu.value), width_mm: Number(f.wmm.value), depth_mm: Number(f.dmm.value),
        numbering: f.num.value, color: f.color.value, model_key: f.cat.value, space_top_mm: Number(f.stop.value) || 0, space_bot_mm: Number(f.sbot.value) || 0, entry_top: f.etop.value, entry_bot: f.ebot.value, roof: f.roof.value, floor: f.floor.value, ...(rk && Number(f.hu.value) !== rk.height_u ? { resize_edge: f.edge.value } : {}), mount: f.mount.value, mount_mm: f.mmm.value === '' ? null : Number(f.mmm.value), max_kg: f.kg.value === '' ? null : Number(f.kg.value), power_w: f.pw.value === '' ? null : Number(f.pw.value), vendor: f.vendor.value, model: f.model.value, asset: f.asset.value, notes: f.notes.value };
      if (!body.name) return toast(t('Name fehlt'), 'error');
      const r = await run(() => (rk ? api('PUT', `${API}/racks/${rk.id}`, body) : api('POST', `${API}/racks`, body)), rk ? t('Rack gespeichert') : t('Rack angelegt'));
      if (r) { m.close(); cur = racks.find(x => x.id === r.id) || cur; remember(); paint(); }
    })));
    syncEdge();
    setTimeout(() => f.name.focus(), 50);
  }
  function rackCatalogPicker(onPick) {
    let vendor = '', q = '';
    const all = Object.entries(RACK_CATALOG);
    const vendors = [...new Set(all.map(([, m]) => m.vendor))].sort((a, b) => a.localeCompare(b));
    const chips = h('div', { class: 'rk-cat-chips' });
    const mountSel = selectEl([['', t('Stand- und Wandracks')], ['floor', t('Standrack (Boden)')], ['wall', t('Wandrack (hängt an der Wand)')]], '');
    const qi = input('', { placeholder: t('Suchen: Modell, Artikelnummer, Maße …') });
    const list = h('div', { class: 'rk-rcat-list' });
    const paintL = () => {
      chips.replaceChildren(...[['', t('Alle')], ...vendors.map(v => [v, v])].map(([v, l]) => h('button', { type: 'button', class: `rk-cat-chip${vendor === v ? ' on' : ''}`, onclick: () => { vendor = v; paintL(); } }, l, h('span', { class: 'muted' }, ` ${all.filter(([, m]) => !v || m.vendor === v).length}`))));
      const needle = q.toLowerCase();
      const rows = all.filter(([, m]) => (!vendor || m.vendor === vendor) && (!mountSel.value || m.mount === mountSel.value) && (!needle || `${m.vendor} ${m.series} ${m.model} ${m.sku} ${m.info} ${m.width_mm}x${m.depth_mm}`.toLowerCase().includes(needle)))
        .sort((a, b) => `${a[1].vendor} ${a[1].u} ${a[1].model}`.localeCompare(`${b[1].vendor} ${b[1].u} ${b[1].model}`, undefined, { numeric: true }));
      list.replaceChildren(...(rows.length ? rows.map(([k, m]) => h('button', { type: 'button', class: 'rk-rcat-row', onclick: () => { md.close(); onPick(k); } },
        h('span', { class: `rk-rcat-sw ${m.color}` }, h('span', {}, String(m.u))),
        h('span', { class: 'rk-rcat-txt' }, h('b', {}, `${m.vendor} ${m.model}`), h('span', { class: 'muted small' }, `${m.sku} · ${m.u} ${t('HE')} · ${m.width_mm} × ${m.height_mm} × ${m.depth_mm} mm (${t('B × H × T')}) · ${m.mount === 'wall' ? t('Wand') : t('Boden')}`), h('span', { class: 'muted small' }, t(m.info)))))
        : [h('div', { class: 'muted' }, t('Nichts gefunden'))]));
    };
    qi.addEventListener('input', () => { q = qi.value; paintL(); });
    mountSel.addEventListener('change', paintL);
    const md = openModal({ title: t('Rack aus dem Katalog wählen'), wide: 'xl', body: h('div', { class: 'rk-cat' }, chips, h('div', { class: 'ipam-two' }, qi, mountSel), list,
      h('div', { class: 'muted small' }, t('Fehlt dein Schrank? Schick mir den Link zum Datenblatt, dann kommt er in den Katalog.'))) });
    paintL();
    setTimeout(() => qi.focus(), 50);
  }
  function itemForm(it, defaults = {}) {
    const v = { ...defaults, ...(it || {}) };
    const devs = (model().devices || []).slice().sort((a, b) => a.name.localeCompare(b.name));
    const f = {
      cat: h('input', { type: 'hidden', value: v.model_key || '' }),
      kind: selectEl(Object.entries(KINDS).map(([k, x]) => [k, t(x.label)]), v.kind || 'server'),
      name: input(v.name || '', { placeholder: t('z. B. SW-CORE-01') }),
      showName: h('input', { type: 'checkbox', checked: v.show_name !== 0 }),
      up: h('input', { type: 'checkbox', checked: Number(v.up) === 1 }),
      icolor: selectEl([['', t('Standard')], ['light', t('hellgrau (RAL 7035)')], ['grey', t('grau (etwas dunkler)')], ['anthracite', t('anthrazit (RAL 7016)')], ['black', t('schwarz (RAL 9005)')]], v.color || ''),
      rmk: h('input', { type: 'checkbox', checked: !!CATALOG[v.model_key]?.rackmount && !(Number(v.h_mm) > 0) && !!it }),
      hue: input(Number(v.h_mm) > 0 ? String(Math.round(Number(v.h_mm) / MMU * 100) / 100) : '', { type: 'number', min: 0.1, max: 45, step: '0.1', placeholder: t('z. B. 1,3') }),
      pmedia: selectEl([['cu', t('Kupfer')], ['fiber', t('Glasfaser')]], layoutOf(v).media || 'cu'),
      pconn: selectEl([], ''),
      pfiber: selectEl([['sm-upc', t('Singlemode OS2 · UPC (blau)')], ['sm-apc', t('Singlemode OS2 · APC (grün)')], ['om1', t('Multimode OM1 (beige)')], ['om2', t('Multimode OM2 (beige)')], ['om3', t('Multimode OM3 (aqua)')], ['om4', t('Multimode OM4 (violett)')], ['om5', t('Multimode OM5 (limettengrün)')]], layoutOf(v).fiber || 'om3'),
      prows: selectEl([['0', t('automatisch')], ['1', '1'], ['2', '2'], ['3', '3'], ['4', '4']], String(layoutOf(v).rows || 0)),
      pgroup: selectEl([['6', t('je 6')], ['4', t('je 4')], ['8', t('je 8')], ['12', t('je 12')], ['0', t('ohne Lücken')]], String(layoutOf(v).group ?? 6)),
      porder: selectEl([['row', t('zeilenweise (1–24 oben, 25–48 unten)')], ['col', t('spaltenweise (1 oben, 2 unten …)')]], layoutOf(v).order || 'row'),
      u: input(v.u_pos ?? '', { type: 'number', min: 1, max: cur.height_u, placeholder: t('frei = erste freie HE') }),
      hu: input(String(v.u_height ?? 1), { type: 'number', min: 0, max: cur.height_u }),
      face: selectEl([['front', t('Vorderseite')], ['rear', t('Rückseite')]], v.face || 'front'),
      depth: selectEl([['full', t('volle Tiefe (belegt beide Seiten)')], ['half', t('halbe Tiefe (nur diese Seite)')]], v.depth || (SHALLOW.has(v.kind || 'server') ? 'half' : 'full')),
      side: selectEl([['', t('in HE eingebaut')], ['left', t('0 HE – links seitlich')], ['right', t('0 HE – rechts seitlich')]], v.side || ''),
      status: selectEl(Object.entries(STATUS).map(([k, x]) => [k, t(x)]), v.status || 'active'),
      vendor: input(v.vendor || ''), model: input(v.model || ''), serial: input(v.serial || ''), asset: input(v.asset || ''), ip: input(v.ip || '', { class: 'mono' }),
      ports: input(v.ports ?? '', { type: 'number', min: 0, max: 512 }), pw: input(v.power_w ?? '', { type: 'number', min: 0 }), kg: input(v.weight_kg ?? '', { type: 'number', min: 0, step: '0.1' }),
      dev: selectEl([['', t('– keines –')], ...devs.map(d => [String(d.id), d.name])], String(v.device_id || '')),
      // Breite und Lage in mm (lichte Weite zwischen den Schienen = 450 mm)
      wpct: input(String(Math.round((v.w_frac ?? 1) * OPEN_MM * 2) / 2), { type: 'number', min: 10, max: OPEN_MM, step: '0.5' }),
      xpct: input(String(Math.round((v.x_frac ?? 0) * OPEN_MM * 2) / 2), { type: 'number', min: 0, max: OPEN_MM - 10, step: '0.5' }),
      preset: selectEl([['', t('Vorlage …')], ['1|0', t('ganze Breite')], ['0.5|0', t('halb links')], ['0.5|0.5', t('halb rechts')], ['0.333|0', t('Drittel links')], ['0.333|0.333', t('Drittel Mitte')], ['0.333|0.667', t('Drittel rechts')], ['0.25|0', t('Viertel links')], ['0.25|0.75', t('Viertel rechts')]], ''),
      notes: h('textarea', { rows: 3 }, v.notes || ''),
      free: h('input', { type: 'checkbox', checked: Number(v.h_mm) > 0 }),
      hmm: input(Number(v.h_mm) > 0 ? String(v.h_mm) : '', { type: 'number', min: 5, max: 2000, step: '0.1', placeholder: t('z. B. 166') }),
      bottom: input(isFree(v) ? String(Math.round(bottomOf(cur, v) * 10) / 10) : '', { type: 'number', min: 0, max: Math.round(cur.height_u * MMU), step: '0.5', placeholder: t('frei = erste freie Stelle') }),
      on: selectEl([['', t('Unterkante der HE (Fachboden)')], ...(cur.items || []).filter(o => o.id !== it?.id && o.u_pos !== null && o.u_pos !== undefined && (o.kind !== 'shelf' || isUpShelf(o))).map(o => [String(o.id), o.name])], '')
    };
    // Grundlage „steht auf“: eingetragener Abstand passt zu einem Gerät darunter → vorauswählen
    if (isFree(v)) { const base = (cur.items || []).find(o => o.id !== it?.id && isFree(o) && o.u_pos === v.u_pos && Math.abs((Number(o.lift_mm) || 0) + Number(o.h_mm) - (Number(v.lift_mm) || 0)) < 0.6); if (base) f.on.value = String(base.id); }
    // Belegung der Ports (Patchfeld): Ziel (Raum/Dose), belegt, Notiz
    const pm0 = portMapOf(v);
    const pmRows = h('div', { class: 'rk-pm' });
    const paintPm = () => {
      const n = Math.min(96, Number(f.ports.value) || 0);
      const prev = readPm();
      pmRows.replaceChildren(...Array.from({ length: n }, (_, i) => {
        const nr = i + 1, e = prev[nr] || pm0[nr] || {};
        return h('div', { class: 'rk-pm-row', 'data-nr': String(nr) }, h('span', { class: 'mono muted' }, String(nr)),
          input(e.to || '', { placeholder: t('z. B. Büro OG – Dose 3'), 'data-f': 'to' }),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!e.used, 'data-f': 'used' }), h('span', {}, t('belegt'))),
          input(e.note || '', { placeholder: t('Notiz'), 'data-f': 'note' }));
      }));
    };
    function readPm() {
      const out = {};
      for (const r of pmRows.querySelectorAll('.rk-pm-row')) {
        const q = k => r.querySelector(`[data-f="${k}"]`);
        const e = { to: q('to').value.trim(), used: q('used').checked, note: q('note').value.trim() };
        if (e.to || e.used || e.note) out[r.dataset.nr] = e;
      }
      return Object.keys(out).length || pmRows.childElementCount ? out : pm0;
    }
    const pmBox = h('details', { class: 'rk-pmbox' }, h('summary', {}, t('Belegung der Ports (Ziel, belegt, Notiz)')), pmRows);
    pmBox.addEventListener('toggle', () => { if (pmBox.open && !pmRows.childElementCount) paintPm(); });
    f.ports.addEventListener('change', () => { if (pmBox.open) paintPm(); });
    // Höhe in mm oder in HE mit Kommastelle (1,3 HE …) – beide Felder rechnen um
    f.hue.addEventListener('input', () => { const x = Number(f.hue.value); if (x > 0) f.hmm.value = String(Math.round(x * MMU * 10) / 10); });
    f.hmm.addEventListener('input', () => { const x = Number(f.hmm.value); f.hue.value = x > 0 ? String(Math.round(x / MMU * 100) / 100) : ''; });
    // Patchfeld: Kupfer (RJ45, Keystone) oder Glasfaser (LC, SC, MPO; SM/MM)
    const paintConn = keep => {
      const opts = f.pmedia.value === 'fiber' ? [['lc', t('LC duplex')], ['sc', t('SC')], ['mpo', t('MPO/MTP')]] : [['rj45', t('RJ45')], ['keystone', t('Keystone-Module')]];
      const want = keep || f.pconn.value;
      f.pconn.replaceChildren(...opts.map(([k, l]) => h('option', { value: k }, l)));
      f.pconn.value = opts.some(([k]) => k === want) ? want : opts[0][0];
      fiberField.style.display = f.pmedia.value === 'fiber' ? '' : 'none';
    };
    const fiberField = field(t('Fasertyp'), f.pfiber, t('Farbe der Kupplungen nach Norm'));
    const patchBox = h('div', { class: 'rk-patchbox' }, h('div', { class: 'section-title' }, t('Patchfeld')),
      h('div', { class: 'ipam-three' }, field(t('Medium'), f.pmedia), field(t('Stecker'), f.pconn), fiberField),
      h('div', { class: 'ipam-three' }, field(t('Reihen'), f.prows), field(t('Gruppen'), f.pgroup), field(t('Nummerierung'), f.porder)));
    f.pmedia.addEventListener('change', () => paintConn());
    const syncPatch = () => { patchBox.style.display = f.kind.value === 'patch' && !f.cat.value ? '' : 'none'; };
    f.kind.addEventListener('change', syncPatch); setTimeout(() => { paintConn(layoutOf(v).conn); syncPatch(); });
    const readLayout = () => (f.kind.value === 'patch' ? { media: f.pmedia.value, conn: f.pconn.value, ...(f.pmedia.value === 'fiber' ? { fiber: f.pfiber.value } : {}), rows: Number(f.prows.value) || undefined, group: Number(f.pgroup.value), order: f.porder.value } : {});
    const freeBox = h('div', {}, h('div', { class: 'ipam-three' }, field(t('Höhe des Geräts (mm)'), f.hmm), field(t('oder in HE'), f.hue, t('auch 1,1 · 1,3 …')), field(t('Steht auf'), f.on, t('für gestapelte Geräte'))),
      field(t('Unterkante über dem Rack-Boden (mm)'), f.bottom, t('beliebige Höhe – auch zwischen zwei HE; „Steht auf“ setzt sie auf die Oberkante des Geräts darunter')));
    const uField = field(t('Unterste HE'), f.u);
    const COLORABLE = new Set(['patch', 'cable', 'blank', 'shelf']);
    const colorField = field(t('Farbe'), f.icolor, t('für Patchfeld, Rangierfeld, Blende und Fachboden'));
    const syncColor = () => { colorField.style.display = COLORABLE.has(f.kind.value) ? '' : 'none'; };
    // Rackmount optional (z. B. Pro Max 16 PoE): ohne Kit liegt das Gerät frei, mit Kit sitzt es mit Winkeln an den Schienen
    const rmkBox = h('label', { class: 'check' }, f.rmk, h('span', {}, t('Mit Rackmount-Kit eingebaut (Winkel an den Schienen, belegt die HE)')));
    const syncRmk = () => { rmkBox.style.display = CATALOG[f.cat.value]?.rackmount ? '' : 'none'; };
    f.rmk.addEventListener('change', () => {
      const m = CATALOG[f.cat.value];
      if (!m) return;
      f.free.checked = !f.rmk.checked;
      if (f.rmk.checked) { f.wpct.value = String(OPEN_MM); f.xpct.value = '0'; f.hu.value = String(m.u); }
      else { f.hmm.value = String(m.height_mm); f.hue.value = String(Math.round(m.height_mm / MMU * 100) / 100); f.wpct.value = String(Math.min(OPEN_MM, m.width_mm)); }
      f.free.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const upBox = h('label', { class: 'check' }, f.up, h('span', {}, t('Winkel nach oben – das Blech liegt unten in der HE, Geräte stehen in derselben HE darauf')));
    const syncUp = () => { upBox.style.display = f.kind.value === 'shelf' && Number(f.hu.value) > 0 ? '' : 'none'; };
    f.kind.addEventListener('change', syncUp); f.hu.addEventListener('input', syncUp); setTimeout(syncUp);
    const syncFree = () => { freeBox.style.display = f.free.checked ? '' : 'none'; f.hu.disabled = f.free.checked; uField.style.display = f.free.checked ? 'none' : ''; };
    f.on.addEventListener('change', () => { const base = cur.items.find(o => o.id === Number(f.on.value)); if (base) f.bottom.value = String(Math.round(rangeMM(cur, base)[1] * 10) / 10); });
    f.bottom.addEventListener('input', () => { f.on.value = ''; });
    f.free.addEventListener('change', () => {
      const m = CATALOG[f.cat.value];
      if (f.free.checked && m?.height_mm && !f.hmm.value) f.hmm.value = String(m.height_mm);
      if (f.free.checked && m?.width_mm) { f.wpct.value = String(Math.min(OPEN_MM, m.width_mm)); }
      syncFree();
    });
    f.kind.addEventListener('change', () => { if (!it && !f.hu.dataset.touched) f.hu.value = String(KINDS[f.kind.value]?.u || 1); if (!it) f.depth.value = SHALLOW.has(f.kind.value) ? 'half' : 'full'; });
    f.cat.addEventListener('change', () => {
      const m = CATALOG[f.cat.value];
      if (!m) return;
      f.kind.value = m.kind; f.hu.value = String(m.u); f.hu.dataset.touched = '1';
      f.ports.value = String(m.ports ?? ''); f.pw.value = String(m.power_w ?? ''); f.kg.value = String(m.weight_kg ?? '');
      f.vendor.value = m.vendor; f.model.value = m.sku || m.model;
      f.depth.value = (m.depth_mm || 0) < (cur.depth_mm || 1000) * .6 ? 'half' : 'full';
      f.wpct.value = String(OPEN_MM); f.xpct.value = '0';
      // zum Aufstellen gedacht: frei stehend in echter Größe
      f.free.checked = !!m.stand; f.rmk.checked = false;
      if (m.stand) { f.hmm.value = String(m.height_mm); f.wpct.value = String(Math.min(OPEN_MM, m.width_mm)); }
      syncFree();
      if (!f.name.value.trim() || Object.values(CATALOG).some(x => x.model === f.name.value.trim())) f.name.value = m.model;
      paintPick();
      paintPrev();
    });
    f.preset.addEventListener('change', () => { if (!f.preset.value) return; const [w, x] = f.preset.value.split('|').map(Number); f.wpct.value = String(Math.round(w * OPEN_MM * 2) / 2); f.xpct.value = String(Math.round(x * OPEN_MM * 2) / 2); f.preset.value = ''; });
    f.hu.addEventListener('input', () => { f.hu.dataset.touched = '1'; });
    // Gerätekarte (statt Liste – skaliert für beliebig viele Katalog-Geräte)
    const pick = h('div', { class: 'rk-pickcard' });
    const choose = () => catalogPicker(k => { f.cat.value = k; f.cat.dispatchEvent(new Event('change')); });
    function paintPick() {
      const m = CATALOG[f.cat.value];
      pick.replaceChildren(
        h('div', { class: 'rk-pickcard-t' }, m ? h('div', {}, h('div', { class: 'rk-cat-name' }, m.model), h('div', { class: 'muted small' }, `${m.vendor === 'Allgemein' ? t('Allgemein') : m.vendor} · ${m.sku}`))
          : h('div', {}, h('div', { class: 'rk-cat-name' }, t('Standardgerät')), h('div', { class: 'muted small' }, t('Eigene Angaben, Front nach Geräteart')))),
        h('div', { class: 'rk-pickcard-b' },
          h('button', { type: 'button', class: 'btn small-btn', onclick: choose }, icon('mdi-view-grid-outline', '', 'sm'), ` ${m ? t('Ändern …') : t('Aus Katalog wählen …')}`),
          m ? h('button', { type: 'button', class: 'btn small-btn', onclick: () => { f.cat.value = ''; paintPick(); paintPrev(); } }, icon('mdi-close', '', 'sm'), ` ${t('Standardgerät')}`) : null));
    }
    // Vorschau und Datenblatt (rechts), folgen jeder Eingabe
    const prevBox = h('div', { class: 'rk-prev' });
    const specBox = h('div', { class: 'rk-spec' });
    function paintPrev() {
      syncPatch(); syncRmk(); syncColor();
      const m = CATALOG[f.cat.value];
      const wf = Math.max(0.02, Math.min(1, Number(f.wpct.value || OPEN_MM) / OPEN_MM));
      const freeOn = f.free.checked, hmm = Number(f.hmm.value) || 0;
      const dev = { color: COLORABLE.has(f.kind.value) ? f.icolor.value : '', layout: readLayout(), up: f.kind.value === 'shelf' && f.up.checked ? 1 : 0, u_height: Number(f.hu.value) || 1, name: f.name.value.trim(), show_name: f.showName.checked ? 1 : 0, kind: f.kind.value, ports: Number(f.ports.value) || 0, h_mm: freeOn ? hmm : null, model: f.model.value, ip: f.ip.value, power_w: Number(f.pw.value) || 0, status: f.status.value };
      const full = !freeOn && wf >= .99;
      const W = full ? DW + (RAIL - 2) * 2 : wf * (DW - 2);
      const H = freeOn && hmm > 0 ? hmm * UH / MMU : Math.max(1, Number(f.hu.value) || 1) * UH;
      const face = m ? catalogFace(m, dev, W, H, { onRails: full, ear: RAIL - 2, opening: DW - 2 }) : deviceFace(dev, W, H, { view: 'front', full, ear: RAIL - 2 });
      const sc = Math.min(1.6, 420 / W, 240 / H);
      prevBox.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" class="rksvg" viewBox="-3 -3 ${W + 6} ${H + 6}" width="${Math.round((W + 6) * sc)}" height="${Math.round((H + 6) * sc)}"><defs>${FACE_DEFS}</defs><style>${scopeCss(`${FACE_CSS}${CATALOG_CSS}`, 'rksvg')}</style>${face}</svg>`;
      // Datenblatt: Katalog-Werte oder die eigenen Angaben
      const rows = m ? [
        [t('Hersteller'), m.vendor === 'Allgemein' ? t('Allgemein') : m.vendor], [t('Modell'), `${m.model} (${m.sku})`],
        [t('Maße'), m.stand ? `${m.width_mm} × ${m.height_mm} × ${m.depth_mm} mm (${t('B × H × T')})` : `${m.u} ${t('HE')} · ${m.width_mm} mm ${t('breit')} · ${m.depth_mm} mm ${t('tief')}`],
        [t('Gewicht'), m.weight_kg ? `${fmtN(m.weight_kg, 2)} kg` : ''], [t('Leistung'), m.power_w ? `${m.power_w} W` : ''], [t('PoE'), m.poe_w ? `${m.poe_w} W` : ''],
        [t('Ports'), m.ports ? String(m.ports) : ''], [t('Bauform'), m.rackmount ? t('frei liegend · Rackmount-Kit optional') : m.stand ? t('zum Aufstellen') : t('19" Einbau')]
      ] : [
        [t('Art'), t(KINDS[f.kind.value]?.label || '')], [t('Höhe'), freeOn && hmm ? `${hmm} mm` : `${f.hu.value || 1} ${t('HE')}`], [t('Breite'), `${Math.round(wf * 100)} %`],
        [t('Ports'), f.ports.value], [t('Leistung'), f.pw.value ? `${f.pw.value} W` : ''], [t('Gewicht'), f.kg.value ? `${f.kg.value} kg` : '']
      ];
      specBox.replaceChildren(h('div', { class: 'section-title' }, t('Datenblatt')), ...rows.filter(r => r[1]).map(([k, x]) => h('div', { class: 'rk-kv' }, h('span', { class: 'muted' }, k), h('span', {}, x))),
        m?.info ? h('ul', { class: 'rk-spec-list' }, ...t(m.info).split(' · ').map(x => h('li', {}, x))) : null);
    }
    const formCol = h('div', { class: 'rk-form' },
      field(t('Gerät'), pick, t('Übernimmt Höhe, Tiefe, Ports, Leistung, Gewicht, Hersteller, Modell und die originale Anordnung der Front')),
      h('div', { class: 'ipam-two' }, field(t('Art'), f.kind), field(t('Name'), f.name)),
      h('label', { class: 'check' }, f.showName, h('span', {}, t('Name auf dem Gerät zeigen (Typenschild vorne, Etikett hinten)'))),
      colorField, upBox, rmkBox,
      h('div', { class: 'ipam-three' }, uField, field(t('Höhe (HE)'), f.hu), field(t('Einbau'), f.side)),
      h('div', { class: 'ipam-two' }, field(t('Seite'), f.face), field(t('Tiefe'), f.depth)),
      h('div', { class: 'ipam-three' }, field(t('Breite (mm)'), f.wpct), field(t('Abstand von links (mm)'), f.xpct), field(t('Schnellwahl'), f.preset)),
      h('p', { class: 'muted small' }, t('Teilbreite: Geräte nebeneinander oder frei auf einem Fachboden. Ein Fachboden darf 0 HE hoch sein – dann ist er nur ein Boden an der Unterkante der HE und belegt keinen Platz.')),
      h('label', { class: 'check' }, f.free, h('span', {}, t('Frei stehend (auf Fachboden oder auf einem anderen Gerät, Höhe in mm)'))),
      freeBox,
      h('div', { class: 'ipam-two' }, field(t('Hersteller'), f.vendor), field(t('Modell'), f.model)),
      h('div', { class: 'ipam-two' }, field(t('Seriennummer'), f.serial), field(t('Inventarnummer'), f.asset)),
      h('div', { class: 'ipam-two' }, field(t('Management-IP'), f.ip), field(t('Ports'), f.ports)),
      patchBox,
      h('div', { class: 'ipam-two' }, field(t('Leistung (W)'), f.pw), field(t('Gewicht (kg)'), f.kg)),
      h('div', { class: 'ipam-two' }, field(t('Status'), f.status), field(t('Gerät im Netzplan'), f.dev)),
      pmBox,
      field(t('Notiz'), f.notes));
    const body = h('div', { class: 'rk-itemdlg' }, formCol, h('div', { class: 'rk-itemside' }, h('div', { class: 'section-title' }, t('Vorschau')), prevBox, specBox));
    formCol.addEventListener('input', () => paintPrev());
    formCol.addEventListener('change', () => paintPrev());
    syncFree();
    paintPick();
    paintPrev();
    const value = () => {
      const hu = f.hu.value === '' ? 1 : Number(f.hu.value);
      if (hu === 0 && f.kind.value !== 'shelf') throw new Error(t('0 HE gibt es nur für Fachböden'));
      const wf = Math.max(0.02, Math.min(1, Number(f.wpct.value || OPEN_MM) / OPEN_MM)), xf = Math.max(0, Math.min(1 - wf, Number(f.xpct.value || 0) / OPEN_MM));
      let u = f.u.value === '' ? null : Number(f.u.value);
      // frei stehend: steht auf der HE-Unterkante oder auf einem anderen Gerät (dann gleiche HE, Abstand = dessen Oberkante)
      const freeOn = f.free.checked;
      const hmm = freeOn ? Number(f.hmm.value) : null;
      if (freeOn && !(hmm > 0)) throw new Error(t('Höhe des Geräts in mm fehlt'));
      let lift = 0;
      if (freeOn) {
        // Unterkante: von „Steht auf“, sonst die eingetragene Höhe über dem Boden, sonst erste freie Stelle
        const base = f.on.value ? cur.items.find(o => o.id === Number(f.on.value)) : null;
        const bmm = base ? rangeMM(cur, base)[1] : f.bottom.value !== '' ? Number(f.bottom.value) : null;
        if (bmm !== null) { const pp = posFromBottom(cur, bmm); u = pp.u_pos; lift = pp.lift_mm; } else u = null;
      }
      const fr = freeOn ? { h_mm: hmm, lift_mm: lift } : null;
      if (!f.side.value && u === null) { const ok = freeAt(cur, f.face.value, hu, f.depth.value, it?.id, xf, wf, fr); for (let k = 1; k <= cur.height_u; k++) if (ok(k)) { u = k; break; } if (u === null) throw new Error(t('Kein freier Platz für {0} HE', hu)); }
      return { h_mm: hmm, lift_mm: lift, port_map: pmRows.childElementCount ? readPm() : pm0, x_frac: xf, w_frac: wf, show_name: f.showName.checked ? 1 : 0, up: f.kind.value === 'shelf' && f.up.checked ? 1 : 0, layout: readLayout(), color: COLORABLE.has(f.kind.value) ? f.icolor.value : '', model_key: f.cat.value, kind: f.kind.value, name: f.name.value.trim() || t(KINDS[f.kind.value].label), u_pos: f.side.value ? null : u, u_height: hu, face: f.face.value, depth: f.depth.value, side: f.side.value, status: f.status.value,
        vendor: f.vendor.value, model: f.model.value, serial: f.serial.value, asset: f.asset.value, ip: f.ip.value, ports: f.ports.value === '' ? null : Number(f.ports.value),
        power_w: f.pw.value === '' ? null : Number(f.pw.value), weight_kg: f.kg.value === '' ? null : Number(f.kg.value), device_id: f.dev.value || null, notes: f.notes.value };
    };
    return { body, value, focus: () => f.name.focus() };
  }
  function addDialog(defaults = {}) {
    const fm = itemForm(null, { u_pos: defaults.u ?? '', face: defaults.face || 'front' });
    const m = openModal({ title: t('Einbau hinzufügen'), body: fm.body, wide: 'xl' });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Einbauen'), async () => {
      let v; try { v = fm.value(); } catch (e) { return toast(e.message, 'error'); }
      const r = await run(() => api('POST', `${API}/racks/${cur.id}/items`, v), t('Eingebaut'));
      if (r) { sel = r.id; m.close(); paint(); }
    })));
    setTimeout(fm.focus, 50);
  }
  function editDialog(it) {
    const fm = itemForm(it);
    const m = openModal({ title: t('Einbau bearbeiten'), body: fm.body, wide: 'xl' });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Speichern'), async () => {
      let v; try { v = fm.value(); } catch (e) { return toast(e.message, 'error'); }
      const r = await run(() => api('PUT', `${API}/rack-items/${it.id}`, v), t('Gespeichert'));
      if (r) { m.close(); paint(); }
    })));
  }
  // ---- Katalog-Browser: Hersteller, Art und Suche filtern; Karten mit Vorschau der Front
  const CAT_KEY = 'leitstand.ipam.rack.catalog';
  function catalogPreview(m) {
    const wmm = m.width_mm || 440, hmm = m.height_mm || m.u * MMU;
    const sc = Math.min(220 / wmm, 70 / hmm);
    const w = wmm * sc, hh = hmm * sc;
    const dev = { name: '', show_name: 0, h_mm: m.stand ? m.height_mm : null, kind: m.kind, ports: m.ports };
    // Zeichnung im Maßstab der Rack-Doku, dann auf die Karte skaliert
    const W = wmm * (DW - 2) / 450, H = hmm * UH / MMU;
    const face = catalogFace(m, dev, W, H, { onRails: false, opening: DW - 2 });
    const css = `${FACE_CSS}${CATALOG_CSS}`;
    return `<svg xmlns="http://www.w3.org/2000/svg" class="rksvg" viewBox="-2 -2 ${W + 4} ${H + 4}" width="${Math.round(w)}" height="${Math.round(hh)}"><defs>${FACE_DEFS}</defs><style>${scopeCss(css, 'rksvg')}</style>${face}</svg>`;
  }
  function catalogPicker(onPick, { title = t('Gerät aus dem Katalog wählen') } = {}) {
    let st = { vendor: '', kind: '', q: '' };
    try { st = { ...st, ...JSON.parse(localStorage.getItem(CAT_KEY) || '{}'), q: '' }; } catch { /* egal */ }
    const all = Object.entries(CATALOG);
    const vendors = [...new Set(all.map(([, m]) => m.vendor))].sort((a, b) => (a === 'Allgemein') - (b === 'Allgemein') || a.localeCompare(b));
    const kinds = [...new Set(all.map(([, m]) => m.kind))];
    const chips = h('div', { class: 'rk-cat-chips' });
    const kindSel = selectEl([['', t('alle Arten')], ...kinds.map(k => [k, t(KINDS[k]?.label || k)])], st.kind);
    const q = input('', { placeholder: t('Suchen: Modell, Artikelnummer, Merkmal …') });
    const grid = h('div', { class: 'rk-cat-grid' });
    const save = () => { try { localStorage.setItem(CAT_KEY, JSON.stringify({ vendor: st.vendor, kind: st.kind })); } catch { /* egal */ } };
    const paintList = () => {
      chips.replaceChildren(...[['', t('Alle')], ...vendors.map(v => [v, v === 'Allgemein' ? t('Allgemein') : v])].map(([v, l]) => h('button', { type: 'button', class: `rk-cat-chip${st.vendor === v ? ' on' : ''}`, onclick: () => { st.vendor = v; save(); paintList(); } }, l, h('span', { class: 'muted' }, ` ${all.filter(([, m]) => !v || m.vendor === v).length}`))));
      const needle = st.q.toLowerCase();
      const list = all.filter(([, m]) => (!st.vendor || m.vendor === st.vendor) && (!st.kind || m.kind === st.kind) && (!needle || `${m.vendor} ${m.series} ${m.model} ${m.sku} ${m.info}`.toLowerCase().includes(needle)))
        .sort((a, b) => `${a[1].vendor} ${a[1].model}`.localeCompare(`${b[1].vendor} ${b[1].model}`));
      grid.replaceChildren(...(list.length ? list.map(([k, m]) => {
        const prev = h('div', { class: 'rk-cat-prev' });
        prev.innerHTML = catalogPreview(m);
        const dims = [m.stand ? `${m.width_mm} × ${m.height_mm} × ${m.depth_mm} mm (${t("B × H × T")})` : `${m.u} ${t('HE')} · ${t('Tiefe')} ${m.depth_mm} mm`, m.weight_kg ? `${fmtN(m.weight_kg, 2)} kg` : '', m.power_w ? `${m.power_w} W` : ''].filter(Boolean).join(' · ');
        return h('button', { type: 'button', class: 'rk-cat-card', onclick: () => { m0.close(); onPick(k); } },
          prev, h('div', { class: 'rk-cat-name' }, m.model), h('div', { class: 'muted small' }, `${m.vendor === 'Allgemein' ? t('Allgemein') : m.vendor} · ${m.sku}`),
          h('div', { class: 'small' }, dims), h('div', { class: 'muted small rk-cat-info' }, t(m.info || '')),
          h('span', { class: 'rk-cat-tag' }, m.rackmount ? t('Rackmount optional') : m.stand ? t('zum Aufstellen') : t('19" Einbau')));
      }) : [h('div', { class: 'muted' }, t('Kein Gerät passt zum Filter'))]));
    };
    kindSel.addEventListener('change', () => { st.kind = kindSel.value; save(); paintList(); });
    q.addEventListener('input', () => { st.q = q.value.trim(); paintList(); });
    const m0 = openModal({ title, wide: 'xl', body: h('div', { class: 'rk-cat' }, chips, h('div', { class: 'ipam-two' }, field(t('Suche'), q), field(t('Art'), kindSel)), grid) });
    paintList();
    setTimeout(() => q.focus(), 50);
  }
  // Katalog-Gerät an einer HE einbauen (zum Aufstellen: frei stehend in echter Größe, mittig)
  // waagrechte Lage für ein Standgerät: mittig, sonst bündig neben den Geräten auf derselben Höhe, sonst links/rechts
  // Abstand über der HE-Unterkante: auf einem Fachboden mit Winkeln nach oben das Bodenblech
  const liftAt = (face, u) => (cur.items.some(o => isUpShelf(o) && o.u_pos === u && (o.face === face || o.depth === 'full')) ? PLATE_MM : 0);
  function freeX(face, u, depth, wf, hmm) {
    const lf = liftAt(face, u);
    const ok = x => freeAt(cur, face, Math.max(1, Math.ceil((hmm + lf) / MMU)), depth, null, x, wf, { h_mm: hmm, lift_mm: lf })(u);
    const xs = [(1 - wf) / 2];
    const [mb, mt] = rangeMM(cur, { u_pos: u, h_mm: hmm, lift_mm: lf });
    const level = o => { const [ob, ot] = rangeMM(cur, o); return mb < ot - 0.5 && ob < mt - 0.5; };
    for (const o of cur.items) if (o.u_pos !== null && o.u_pos !== undefined && (o.w_frac ?? 1) < 0.99 && level(o)) { const ox = o.x_frac ?? 0, ow = o.w_frac ?? 1; xs.push(ox + ow + 5 / OPEN_MM, ox - wf - 5 / OPEN_MM, ox + ow, ox - wf); }
    xs.push(0, 1 - wf);
    for (const x of xs) { const xx = Math.round(Math.max(0, Math.min(1 - wf, x)) * 10000) / 10000; if (ok(xx)) return xx; }
    for (let i = 0; i <= 90; i++) { const xx = Math.round((1 - wf) * i / 90 * 10000) / 10000; if (ok(xx)) return xx; }
    return null;
  }
  function placeFromCatalog(k, face, u) {
    const m = CATALOG[k];
    const wf = m.stand ? Math.min(1, m.width_mm / OPEN_MM) : 1;
    const depth = (m.depth_mm || 0) < (cur.depth_mm || 1000) * .6 ? 'half' : 'full';
    let x = 0;
    if (m.stand) {
      x = freeX(face, u, depth, wf, m.height_mm);
      if (x === null) return toast(t('Neben den vorhandenen Geräten ist auf dieser Höhe kein Platz'), 'error');
    }
    const v = { kind: m.kind, name: m.model, model_key: k, face, u_pos: u, u_height: m.u, ports: m.ports, power_w: m.power_w, weight_kg: m.weight_kg, vendor: m.vendor, model: m.sku || m.model,
      depth, ...(m.stand ? { h_mm: m.height_mm, lift_mm: liftAt(face, u), w_frac: wf, x_frac: x } : {}) };
    return run(() => api('POST', `${API}/racks/${cur.id}/items`, v), t('Eingebaut'));
  }
  // Belegung eines Ports (Klick auf den Port)
  function portDialog(it, nr) {
    const pm = portMapOf(it);
    const e = pm[nr] || {};
    const to = input(e.to || '', { placeholder: t('z. B. Büro OG – Dose 3') });
    const used = h('input', { type: 'checkbox', checked: !!e.used });
    const note = input(e.note || '', { placeholder: t('Notiz') });
    const can = ctx.canWrite(cur?.tenant_id ?? null);
    const m = openModal({ title: t('{0} · Port {1}', it.name, nr), body: h('div', {}, field(t('Ziel (Raum, Dose, Gerät)'), to), h('label', { class: 'check' }, used, h('span', {}, t('belegt (Kabel gesteckt)'))), field(t('Notiz'), note)) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Speichern'), async () => {
      if (!can) return m.close();
      const next = { ...pm };
      const v = { to: to.value.trim(), used: used.checked, note: note.value.trim() };
      if (v.to || v.used || v.note) next[nr] = v; else delete next[nr];
      const r = await run(() => api('PUT', `${API}/rack-items/${it.id}`, { port_map: next }));
      if (r) m.close();
    })));
    setTimeout(() => to.focus(), 50);
  }
  // Rack klonen: leer, mit allem oder mit ausgewählten Einbauten
  function cloneDialog(rk = cur) {
    const locs = [...model().locations.values()].filter(x => visibleTenant(x.tenant_id ?? null)).sort((a, b) => a.name.localeCompare(b.name));
    const name = input(`${rk.name} (${t('Kopie')})`);
    const loc = selectEl([['', t('– ohne Standort –')], ...locs.map(l => [String(l.id), l.name])], String(rk.location_id || ''));
    const room = input(rk.room || '');
    const mode = selectEl([['none', t('leer (nur das Rack)')], ['all', t('mit allen Einbauten')], ['some', t('mit ausgewählten Einbauten')]], 'all');
    const list = h('div', { class: 'rk-clone-list' }, ...(rk.items || []).slice().sort((a, b) => (b.u_pos ?? 0) - (a.u_pos ?? 0)).map(x => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true, 'data-id': String(x.id) }), h('span', {}, `${x.name} · ${x.u_pos ? t('HE {0}', x.u_pos) : t('0 HE')}`))));
    const sync = () => { list.style.display = mode.value === 'some' ? '' : 'none'; };
    mode.addEventListener('change', sync);
    const m = openModal({ title: t('Rack „{0}“ klonen', rk.name), body: h('div', {}, field(t('Name'), name), h('div', { class: 'ipam-two' }, field(t('Standort'), loc), field(t('Raum'), room)), field(t('Inhalt'), mode), list,
      h('p', { class: 'muted small' }, t('Seriennummern, Inventarnummern und Verknüpfungen zum Netzplan werden nicht mitkopiert.'))) });
    sync();
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Klonen'), async () => {
      const items = mode.value === 'all' ? 'all' : mode.value === 'none' ? [] : [...list.querySelectorAll('input:checked')].map(x => Number(x.dataset.id));
      const r = await run(() => api('POST', `${API}/racks/${rk.id}/clone`, { name: name.value.trim(), location_id: loc.value || null, room: room.value.trim(), items }), t('Rack geklont'));
      if (r) { m.close(); cur = racks.find(x => x.id === r.id) || cur; view = 'rack'; remember(); paint(); }
    })));
  }
  // Einbau in ein anderes Rack verschieben (erste freie Lage, gleiche Seite)
  function moveDialog(it) {
    const others = racks.filter(r => r.id !== cur.id).sort((a, b) => a.name.localeCompare(b.name));
    if (!others.length) return toast(t('Es gibt kein anderes Rack'), 'error');
    const target = selectEl(others.map(r => [String(r.id), `${r.name}${r.room ? ` · ${r.room}` : ''}`]), String(others[0].id));
    const u = input('', { type: 'number', min: 1, placeholder: t('frei = erste freie HE') });
    const m = openModal({ title: t('„{0}“ in anderes Rack verschieben', it.name), body: h('div', {}, field(t('Ziel-Rack'), target), field(t('Unterste HE'), u)) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Verschieben'), async () => {
      const rk = racks.find(r => r.id === Number(target.value));
      let pos = u.value === '' ? null : Number(u.value);
      if (pos === null && !it.side) { const ok = freeAt(rk, it.face, it.u_height, it.depth, null, it.x_frac ?? 0, it.w_frac ?? 1, isFree(it) ? { h_mm: it.h_mm, lift_mm: 0 } : null); for (let k = 1; k <= rk.height_u; k++) if (ok(k)) { pos = k; break; } }
      if (pos === null && !it.side) return toast(t('Im Ziel-Rack ist kein Platz für {0} HE', it.u_height), 'error');
      const r = await run(() => api('PUT', `${API}/rack-items/${it.id}`, { rack_id: rk.id, u_pos: it.side ? null : pos, lift_mm: 0 }), t('Verschoben'));
      if (r) { m.close(); sel = null; paint(); }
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
    const ok = freeAt(cur, it.face, it.u_height, it.depth, null, it.x_frac ?? 0, it.w_frac ?? 1, isFree(it) ? it : null);
    for (let k = 1; k <= cur.height_u; k++) if (ok(k)) { v.u_pos = k; break; }
    if (v.u_pos === null && !it.side) return toast(t('Kein freier Platz für {0} HE', it.u_height), 'error');
    const r = await run(() => api('POST', `${API}/racks/${cur.id}/items`, v), t('Dupliziert'));
    if (r) { sel = r.id; paint(); }
  }

  // ---- Rechtsklick: Gerät, freie HE, Rack (Raumansicht) oder leere Fläche
  // passt die Auswahl um du HE verschoben? (gegen alle anderen Einbauten, die Auswahl selbst bewegt sich mit)
  function groupFits(g, du) {
    const ids = new Set(g.map(x => x.id));
    const rest = cur.items.filter(x => !ids.has(x.id) && x.u_pos !== null && x.u_pos !== undefined && !(x.u_height === 0 && !isFree(x)));
    for (const a of g) {
      if (a.u_pos === null || a.u_pos === undefined || (a.u_height === 0 && !isFree(a))) continue;
      const m = { ...a, u_pos: a.u_pos + du };
      const [fb, ft] = rangeMM(cur, m);
      if (fb < -0.5 || ft > cur.height_u * MMU + 0.5) return false;
      for (const o of rest) {
        if (!(o.face === a.face || o.depth === 'full' || a.depth === 'full')) continue;
        const ox1 = o.x_frac ?? 0, ox2 = ox1 + (o.w_frac ?? 1), fx1 = a.x_frac ?? 0, fx2 = fx1 + (a.w_frac ?? 1);
        if (fx1 >= ox2 - 0.001 || ox1 >= fx2 - 0.001) continue;
        const [ob, ot] = rangeMM(cur, o);
        if (fb < ot - 0.5 && ob < ft - 0.5) return false;
      }
    }
    return true;
  }
  const shiftGroup = (ids, du) => run(() => api('POST', `${API}/racks/${cur.id}/shift`, { ids, du }));
  // physisch nach oben = +1 HE bei Zählung von unten, −1 bei Zählung von oben
  const upDU = n => (cur.numbering === 'top' ? -n : n);
  const targets = () => { const g = picked(); return g.length > 1 ? g : sel ? cur.items.filter(x => x.id === sel) : []; };
  function nudge(n) {
    const g = targets().filter(x => x.u_pos !== null && x.u_pos !== undefined);
    if (!g.length) return;
    const du = upDU(n);
    if (!groupFits(g, du)) return toast(t('Dort ist kein Platz'), 'error');
    shiftGroup(g.map(x => x.id), du);
  }
  function shiftDialog() {
    const g = targets().filter(x => x.u_pos !== null && x.u_pos !== undefined);
    if (!g.length) return;
    const n = input('1', { type: 'number', min: 1, max: cur.height_u });
    const dir = selectEl([['up', t('nach oben')], ['down', t('nach unten')]], 'up');
    const m = openModal({ title: g.length > 1 ? t('{0} Einbauten verschieben', g.length) : t('„{0}“ verschieben', g[0].name), body: h('div', {}, h('div', { class: 'ipam-two' }, field(t('Um wie viele HE'), n), field(t('Richtung'), dir))) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Verschieben'), async () => {
      const k = Math.round(Number(n.value));
      if (!(k >= 1)) return toast(t('Bitte eine Zahl ab 1 eingeben'), 'error');
      const du = upDU(dir.value === 'up' ? k : -k);
      if (!groupFits(g, du)) return toast(t('Dort ist kein Platz'), 'error');
      m.close(); await shiftGroup(g.map(x => x.id), du);
    })));
    setTimeout(() => n.select(), 50);
  }
  // alles ab diesem Gerät nach oben bzw. unten auswählen (Vorder- und Rückseite)
  function selectFrom(it, up) {
    const [b, tp] = rangeMM(cur, it);
    const list = cur.items.filter(o => o.u_pos !== null && o.u_pos !== undefined && (up ? rangeMM(cur, o)[0] >= b - 0.5 : rangeMM(cur, o)[1] <= tp + 0.5));
    multi = new Set(list.map(o => o.id)); sel = it.id; paintCanvas(); paintSide();
  }
  // ein Gerät punktgenau schieben: ↑/↓ 1 mm (Umschalt 10 mm), ←/→ 5 mm (Umschalt 1 mm); Teilbreite ohne „frei stehend“: ←/→ in 1/24
  function nudgeFree(it, key, fine) {
    const free = isFree(it), w = it.w_frac ?? 1;
    let x = it.x_frac ?? 0, b = free ? bottomOf(cur, it) : null;
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const step = free ? (fine ? 1 : 5) / OPEN_MM : 1 / 24;
      x = Math.round(Math.max(0, Math.min(1 - w, x + (key === 'ArrowRight' ? step : -step))) * 10000) / 10000;
    } else b = Math.max(0, Math.min(cur.height_u * MMU - Number(it.h_mm), b + (key === 'ArrowUp' ? 1 : -1) * (fine ? 10 : 1)));
    const pp = free ? posFromBottom(cur, b) : { u_pos: it.u_pos };
    if (!freeAt(cur, it.face, it.u_height, it.depth, it.id, x, w, free ? { h_mm: Number(it.h_mm), lift_mm: pp.lift_mm } : null)(pp.u_pos)) return toast(t('Dort ist kein Platz'), 'error');
    // gleich zeichnen, dann speichern
    Object.assign(it, { x_frac: x, ...(free ? pp : {}) }); paintCanvas();
    clearTimeout(nudgeFree.tm);
    nudgeFree.tm = setTimeout(() => putItem(it, { x_frac: it.x_frac, ...(free ? { u_pos: it.u_pos, lift_mm: it.lift_mm } : {}) }), 350);
  }
  // alles, was (auch mehrstufig) auf einem Gerät steht: frei stehend, Unterkante = Oberkante darunter, gleiche Seite, überlappende Breite
  function stackOn(base) {
    const out = [], todo = [base];
    while (todo.length) {
      const b = todo.pop(); const top = rangeMM(cur, b)[1];
      const bx1 = b.x_frac ?? 0, bx2 = bx1 + (b.w_frac ?? 1);
      for (const o of cur.items) {
        if (o === base || out.includes(o) || !isFree(o) || Math.abs(rangeMM(cur, o)[0] - top) > 0.6) continue;
        if (!(o.face === b.face || o.depth === 'full' || b.depth === 'full')) continue;
        if ((o.x_frac ?? 0) >= bx2 - 0.001 || bx1 >= (o.x_frac ?? 0) + (o.w_frac ?? 1) - 0.001) continue;
        out.push(o); todo.push(o);
      }
    }
    return out;
  }
  // Rackmount-Kit an- oder abbauen: mit Kit volle Breite an den Schienen, ohne Kit frei liegend in echter Größe.
  // Was darauf gestapelt ist, wandert um die Höhendifferenz mit.
  async function toggleRackmount(it) {
    const m = CATALOG[it.model_key];
    const stack = stackOn(it);
    const oldTop = rangeMM(cur, it)[1];
    let patch, newTop;
    const others = cur.items;
    cur.items = others.filter(o => o !== it && !stack.includes(o));
    try {
      if (isFree(it)) {
        if (!freeAt(cur, it.face, m.u, it.depth, it.id, 0, 1, null)(it.u_pos)) return toast(t('Für die Montagewinkel ist dort kein Platz'), 'error');
        patch = { h_mm: null, lift_mm: 0, w_frac: 1, x_frac: 0, u_height: m.u };
      } else {
        const wf = Math.min(1, m.width_mm / OPEN_MM);
        const x = freeX(it.face, it.u_pos, it.depth, wf, m.height_mm);
        if (x === null) return toast(t('Dort ist kein Platz'), 'error');
        patch = { h_mm: m.height_mm, lift_mm: liftAt(it.face, it.u_pos), w_frac: wf, x_frac: x };
      }
      newTop = rangeMM(cur, { ...it, ...patch })[1];
    } finally { cur.items = others; }
    const d = newTop - oldTop;
    // nach oben: zuerst die oberen Geräte anheben; nach unten: zuerst das Gerät selbst
    const order = stack.slice().sort((a, b) => (d > 0 ? rangeMM(cur, b)[0] - rangeMM(cur, a)[0] : rangeMM(cur, a)[0] - rangeMM(cur, b)[0]));
    await run(async () => {
      const moveStack = async () => { for (const o of order) await api('PUT', `${API}/rack-items/${o.id}`, posFromBottom(cur, bottomOf(cur, o) + d)); };
      if (d > 0) { await moveStack(); await api('PUT', `${API}/rack-items/${it.id}`, patch); }
      else { await api('PUT', `${API}/rack-items/${it.id}`, patch); await moveStack(); }
    }, isFree(it) ? t('Rackmount-Kit angebaut') : t('Rackmount-Kit abgebaut'));
  }
  // Winkel umschalten; Geräte, die auf dem Fachboden stehen, gehen mit auf die neue Blechhöhe
  async function toggleShelfUp(sh) {
    const up = isUpShelf(sh) ? 0 : 1;
    const [, oldTop] = rangeMM(cur, sh);
    const newTop = rangeMM(cur, { ...sh, up })[1];
    const sx1 = sh.x_frac ?? 0, sx2 = sx1 + (sh.w_frac ?? 1);
    const on = cur.items.filter(o => isFree(o) && Math.abs(rangeMM(cur, o)[0] - oldTop) < 0.6 && (o.face === sh.face || sh.depth === 'full' || o.depth === 'full')
      && !((o.x_frac ?? 0) >= sx2 - 0.001 || sx1 >= (o.x_frac ?? 0) + (o.w_frac ?? 1) - 0.001));
    // beim Hochklappen zuerst die Geräte absenken geht nicht (Blech im Weg) – also erst den Fachboden, dann die Geräte; beim Runterklappen umgekehrt
    await run(async () => {
      const moveOn = async () => { for (const o of on) await api('PUT', `${API}/rack-items/${o.id}`, posFromBottom(cur, bottomOf(cur, o) - oldTop + newTop)); };
      if (up) { await api('PUT', `${API}/rack-items/${sh.id}`, { up }); await moveOn(); }
      else { await moveOn(); await api('PUT', `${API}/rack-items/${sh.id}`, { up }); }
    });
  }
  async function removeSelected() {
    const g = targets();
    if (!g.length) return;
    if (g.length === 1) return removeItem(g[0]);
    if (!(await confirmDialog({ message: t('{0} Einbauten aus dem Rack entfernen?', g.length) + `\n${g.map(x => x.name).join(', ')}` }))) return;
    sel = null; clearMulti();
    await run(async () => { for (const x of g) await api('DELETE', `${API}/rack-items/${x.id}`); }, t('Entfernt'));
  }
  function onKey(ev) {
    if (view !== 'rack' || !cur || ev.target.closest('input,textarea,select')) return false;
    const can = ctx.canWrite(cur?.tenant_id ?? null);
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && can && targets().length) { removeSelected(); return true; }
    const one = targets().length === 1 ? targets()[0] : null;
    if (one && can && isFree(one) && ev.key.startsWith('Arrow')) { nudgeFree(one, ev.key, ev.shiftKey); return true; }
    if (one && can && (one.w_frac ?? 1) < 0.99 && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) { nudgeFree(one, ev.key, ev.shiftKey); return true; }
    if ((ev.key === 'ArrowUp' || ev.key === 'ArrowDown') && can && targets().length) { nudge(ev.key === 'ArrowUp' ? 1 : -1); return true; }
    if (ev.key === 'Escape' && (sel || multi.size)) { sel = null; clearMulti(); paintCanvas(); paintSide(); return true; }
    if ((ev.key === 'a' || ev.key === 'A') && (ev.ctrlKey || ev.metaKey)) { multi = new Set(cur.items.filter(o => o.u_pos !== null && o.u_pos !== undefined).map(o => o.id)); paintCanvas(); paintSide(); return true; }
    return false;
  }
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
        { label: t('Rack klonen …'), icon: 'mdi-content-copy', on: can, run: () => cloneDialog(r) },
        { sep: true },
        { label: t('Rack löschen …'), icon: 'mdi-trash-can-outline', danger: true, on: can, run: () => { cur = r; removeRack(); } }]);
    }
    const g = ev.target.closest('[data-item]');
    const it = g ? cur.items.find(q => q.id === Number(g.dataset.item)) : null;
    if (it && multi.has(it.id) && picked().length > 1) {
      const g = picked();
      return ctx.showMenu(x, y, [
        { label: t('{0} ausgewählt', g.length), icon: 'mdi-select-group', on: false },
        { sep: true },
        { label: t('Auswahl eine HE höher'), icon: 'mdi-arrow-up', key: '↑', on: can, run: () => nudge(1) },
        { label: t('Auswahl eine HE tiefer'), icon: 'mdi-arrow-down', key: '↓', on: can, run: () => nudge(-1) },
        { label: t('Auswahl verschieben …'), icon: 'mdi-arrow-up-down', on: can, run: () => shiftDialog() },
        { label: t('Auswahl aufheben'), icon: 'mdi-selection-off', key: 'Esc', run: () => { clearMulti(); paintCanvas(); paintSide(); } },
        { sep: true },
        { label: t('Auswahl entfernen …'), icon: 'mdi-trash-can-outline', key: t('Entf'), danger: true, on: can, run: () => removeSelected() }]);
    }
    if (it) {
      clearMulti(); sel = it.id; paintCanvas(); paintSide();
      const other = it.face === 'front' ? 'rear' : 'front';
      const st = s => ({ label: t(STATUS[s]), icon: it.status === s ? 'mdi-radiobox-marked' : 'mdi-radiobox-blank', on: can && it.status !== s, run: () => putItem(it, { status: s }) });
      return ctx.showMenu(x, y, [
        { label: t('Bearbeiten …'), icon: 'mdi-pencil-outline', key: t('Doppelklick'), on: can, run: () => editDialog(it) },
        { label: t('Duplizieren'), icon: 'mdi-content-copy', on: can, run: () => duplicate(it) },
        { label: t('In anderes Rack verschieben …'), icon: 'mdi-arrow-right-bold-box-outline', on: can, run: () => moveDialog(it) },
        ...(CATALOG[it.model_key]?.rackmount ? [{ label: isFree(it) ? t('Rackmount-Kit anbauen') : t('Rackmount-Kit abbauen (frei liegend)'), icon: 'mdi-wrench-outline', on: can && !it.side, run: () => toggleRackmount(it) }] : []),
        ...(it.kind === 'shelf' && it.u_height > 0 ? [{ label: isUpShelf(it) ? t('Winkel nach unten') : t('Winkel nach oben (Geräte in derselben HE)'), icon: isUpShelf(it) ? 'mdi-arrow-collapse-down' : 'mdi-arrow-collapse-up', on: can, run: () => toggleShelfUp(it) }] : []),
        { label: it.show_name === 0 ? t('Name einblenden') : t('Name ausblenden'), icon: it.show_name === 0 ? 'mdi-label-outline' : 'mdi-label-off-outline', on: can, run: () => putItem(it, { show_name: it.show_name === 0 ? 1 : 0 }) },
        { sep: true },
        { label: other === 'rear' ? t('Auf die Rückseite') : t('Auf die Vorderseite'), icon: 'mdi-swap-horizontal', on: can && !it.side, run: () => putItem(it, { face: other }) },
        { label: it.depth === 'full' ? t('Halbe Tiefe (nur diese Seite)') : t('Volle Tiefe (beide Seiten)'), icon: 'mdi-arrow-collapse-horizontal', on: can && !it.side, run: () => putItem(it, { depth: it.depth === 'full' ? 'half' : 'full' }) },
        { label: t('Eine HE höher'), icon: 'mdi-arrow-up', key: '↑', on: can && !it.side, run: () => nudge(1) },
        { label: t('Eine HE tiefer'), icon: 'mdi-arrow-down', key: '↓', on: can && !it.side, run: () => nudge(-1) },
        { label: t('Verschieben um …'), icon: 'mdi-arrow-up-down', on: can && !it.side, run: () => shiftDialog() },
        { label: t('Ab hier alles darüber auswählen'), icon: 'mdi-arrow-collapse-up', on: !it.side, run: () => selectFrom(it, true) },
        { label: t('Ab hier alles darunter auswählen'), icon: 'mdi-arrow-collapse-down', on: !it.side, run: () => selectFrom(it, false) },
        { sep: true },
        st('active'), st('planned'), st('spare'), st('retired'),
        { sep: true },
        { label: t('Entfernen …'), icon: 'mdi-trash-can-outline', key: t('Entf'), danger: true, on: can, run: () => removeItem(it) }]);
    }
    const slot = ev.target.closest('[data-slot]');
    if (slot) {
      const u = Number(slot.dataset.slot), face = slot.dataset.face;
      const quick = (kind, extra = {}) => run(() => api('POST', `${API}/racks/${cur.id}/items`, { kind, name: t(KINDS[kind].label), face, u_pos: u, u_height: KINDS[kind].u, ...extra }));
      const fits = hgt => freeAt(cur, face, hgt, SHALLOW.has('blank') ? 'half' : 'full')(u);
      return ctx.showMenu(x, y, [
        { label: t('Hier einbauen …'), icon: 'mdi-plus', on: can, run: () => addDialog({ face, u }) },
        { label: t('Aus Katalog einbauen …'), icon: 'mdi-package-variant-closed', on: can, run: () => catalogPicker(k => placeFromCatalog(k, face, u), { title: t('Aus Katalog einbauen · HE {0}', u) }) },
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
      { label: t('Rack klonen …'), icon: 'mdi-content-copy', on: can, run: () => cloneDialog(cur) },
      { sep: true },
      { label: view === 'room' ? t('Raumansicht') : t('Zur Raumansicht'), icon: 'mdi-floor-plan', on: view !== 'room', run: () => { view = 'room'; sel = null; paint(); } }]);
  }

  // ---- Export
  const cleanSvg = th => (view === 'room' ? drawRoom(roomRacks(roomKey(cur)), { theme: th, title: roomTitle(roomKey(cur)) }).svg : drawRack(cur, { theme: th, rear: showRear }).svg);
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
    const pg = picked();
    if (pg.length > 1) {
      els.side.replaceChildren(h('div', { class: 'rk-card' },
        h('div', { class: 'section-title' }, t('Auswahl')),
        h('div', { class: 'rk-name' }, t('{0} Einbauten', pg.length)),
        h('div', { class: 'rk-rlist' }, ...pg.slice().sort((a, b) => b.u_pos - a.u_pos).map(x => h('div', { class: 'rk-litem' }, h('span', { class: 'rk-lname' }, x.name), h('span', { class: 'rk-lmeta muted small' }, x.u_pos ? t('HE {0}', x.u_pos) : '')))),
        can ? h('div', { class: 'dg-btnrow' },
          h('button', { class: 'btn small-btn', onclick: () => nudge(1) }, icon('mdi-arrow-up', '', 'sm'), ` ${t('Eine HE höher')}`),
          h('button', { class: 'btn small-btn', onclick: () => nudge(-1) }, icon('mdi-arrow-down', '', 'sm'), ` ${t('Eine HE tiefer')}`),
          h('button', { class: 'btn small-btn', onclick: () => shiftDialog() }, icon('mdi-arrow-up-down', '', 'sm'), ` ${t('Verschieben um …')}`),
          h('button', { class: 'btn small-btn danger', onclick: () => removeSelected() }, icon('mdi-trash-can-outline', '', 'sm'), ` ${t('Entfernen')}`)) : null,
        h('button', { class: 'btn small-btn', onclick: () => { clearMulti(); paintCanvas(); paintSide(); } }, icon('mdi-selection-off', '', 'sm'), ` ${t('Auswahl aufheben')}`),
        h('div', { class: 'muted small' }, t('Strg/⌘ oder Umschalt + Klick nimmt Geräte dazu oder heraus; Ziehen verschiebt die ganze Auswahl. Pfeil ↑/↓ verschiebt um eine HE, Entf entfernt (mit Rückfrage), Esc hebt die Auswahl auf.'))));
      return;
    }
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
          h('button', { class: 'btn small-btn', onclick: () => moveDialog(it) }, icon('mdi-arrow-right-bold-box-outline', '', 'sm'), ` ${t('In anderes Rack …')}`),
          h('button', { class: 'btn small-btn danger', onclick: () => removeItem(it) }, icon('mdi-trash-can-outline', '', 'sm'), ` ${t('Entfernen')}`)) : null,
        // Belegung der Ports (Patchfeld): Liste der eingetragenen Ziele, Klick öffnet den Port
        (() => {
          const pm = portMapOf(it);
          const keys = Object.keys(pm).map(Number).sort((a, b) => a - b);
          if (!keys.length) return null;
          return h('div', { class: 'rk-pmlist' }, h('div', { class: 'section-title' }, t('Belegung · {0} von {1} Ports belegt', keys.filter(k => pm[k].used).length, it.ports || keys.length)),
            ...keys.map(k => h('button', { class: `rk-pmitem${pm[k].used ? ' used' : ''}`, onclick: () => portDialog(it, k) }, h('span', { class: 'mono' }, String(k)), h('span', {}, pm[k].to || '–'), pm[k].note ? h('span', { class: 'muted small' }, pm[k].note) : '')));
        })(),
        h('div', { class: 'muted small' }, t('Ziehen verschiebt auf der HE-Skala; Klick auf eine freie HE baut dort ein. Strg/⌘ + Klick wählt mehrere Geräte; Pfeil ↑/↓ verschiebt, Entf entfernt.'))));
      return;
    }
    const free = { front: cur.height_u - us.front, rear: cur.height_u - us.rear };
    els.side.replaceChildren(h('div', { class: 'rk-card' },
      h('div', { class: 'section-title' }, t('Rack')),
      h('div', { class: 'rk-name' }, cur.name),
      kv(t('Standort'), locName(cur.location_id)), kv(t('Raum'), cur.room), kv(t('Position'), cur.row_pos),
      kv(t('Maße'), `${cur.height_u} ${t('HE')} · ${cur.width_mm} × ${cur.depth_mm} mm`), kv(t('Zählung'), cur.numbering === 'top' ? t('von oben') : t('von unten')),
      kv(t('Hersteller'), [cur.vendor, cur.model].filter(Boolean).join(' ')), RACK_CATALOG[cur.model_key] ? kv(t('Katalog'), `${RACK_CATALOG[cur.model_key].sku} · ${t(RACK_CATALOG[cur.model_key].info)}`) : null, kv(t('Inventarnummer'), cur.asset),
      h('div', { class: 'rk-bars' },
        bar(t('Vorderseite belegt'), us.front, cur.height_u, t('HE')), bar(t('Rückseite belegt'), us.rear, cur.height_u, t('HE')),
        bar(t('Leistung'), us.power, cur.power_w, 'W'), bar(t('Gewicht'), us.weight, cur.max_kg, 'kg')),
      h('div', { class: 'muted small' }, t('Frei: {0} HE vorne, {1} HE hinten · {2} Einbauten', free.front, free.rear, cur.items.length)),
      cur.notes ? h('div', { class: 'rk-notes small' }, cur.notes) : null,
      can ? h('div', { class: 'dg-btnrow' },
        h('button', { class: 'btn small-btn', onclick: () => addDialog() }, icon('mdi-plus', '', 'sm'), ` ${t('Einbau hinzufügen')}`),
        h('button', { class: 'btn small-btn', onclick: () => catalogPicker(k => { const m = CATALOG[k]; const wf = m.stand ? Math.min(1, m.width_mm / OPEN_MM) : 1; const ok = m.stand ? i => freeX('front', i, (m.depth_mm || 0) < (cur.depth_mm || 1000) * .6 ? 'half' : 'full', wf, m.height_mm) !== null : freeAt(cur, 'front', m.u, 'half', null, 0, 1, null); let u = null; for (let i = 1; i <= cur.height_u; i++) if (ok(i)) { u = i; break; } if (u === null) return toast(t('Kein freier Platz für {0} HE', m.u), 'error'); placeFromCatalog(k, 'front', u); }) }, icon('mdi-package-variant-closed', '', 'sm'), ` ${t('Aus Katalog …')}`),
        h('button', { class: 'btn small-btn', onclick: () => rackDialog(cur) }, icon('mdi-pencil-outline', '', 'sm'), ` ${t('Rack bearbeiten')}`),
        h('button', { class: 'btn small-btn', onclick: () => cloneDialog(cur) }, icon('mdi-content-copy', '', 'sm'), ` ${t('Rack klonen …')}`)) : null,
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
    els.canvas.addEventListener('keydown', ev => { if (onKey(ev) || zp.key(ev, () => setZoom('fit'))) ev.preventDefault(); });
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
        view === 'rack' ? h('div', { class: 'seg small', title: t('Rückseite anzeigen (gilt für alle Racks)') }, ...[[true, t('Vorne + hinten')], [false, t('Nur vorne')]].map(([v, l]) => h('button', { class: v === showRear ? 'on' : '', onclick: () => { showRear = v; try { localStorage.setItem(REAR_KEY, v ? '1' : '0'); } catch { /* egal */ } zoom = 'fit'; paint(); } }, l))) : null,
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
