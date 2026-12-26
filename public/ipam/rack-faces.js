// Realistische Vorder- und Rückseiten der Rack-Einbauten (SVG, feine Linien).
// Maße: 1 HE = 24 px, volle Breite ≈ 268 px (19" samt Montagewinkeln) – Ports, Schächte und Schrauben im echten Verhältnis.
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const f1 = v => (Math.round(v * 10) / 10).toString();
const UH = 27;
const EAR = 9; // Montagewinkel links/rechts

// Gehäusefarben (gedämpft, wie echte Geräte): Grundton oben/unten, Kante, Akzent (LED/Markierung)
// wählbare Farben für Patchfeld, Rangierfeld, Blende, Fachboden: [oben, unten, Kante]
export const ITEM_COLORS = { light: ['#dcddd6', '#c8cac3', '#a3a6a0'], grey: ['#a7abae', '#8f9397', '#6c7074'], anthracite: ['#3b3f44', '#2c3034', '#1c1f22'], black: ['#1f2124', '#151719', '#0b0c0d'] };
const LIGHT_COLORS = new Set(['light', 'grey']);
const BODY = {
  switch: ['#2c3138', '#1f2328', '#3b424b', '#7fa5ca'], router: ['#2d3237', '#202428', '#3c4249', '#8fc3c9'], firewall: ['#33302f', '#242120', '#47403e', '#c98f88'],
  server: ['#454b53', '#30353b', '#59616b', '#7fa5ca'], storage: ['#3e444b', '#2a2f35', '#535b65', '#a9b8c8'], ups: ['#26292d', '#191b1e', '#363a40', '#8fbf8f'],
  pdu: ['#2b2a2c', '#1c1b1d', '#3b393c', '#c9ad72'], patch: ['#24272b', '#17191c', '#33373c', '#aab2bb'], blank: ['#2a2d31', '#1e2124', '#363a3f', '#59616b'],
  cable: ['#272a2e', '#1b1d20', '#34383d', '#7e8893'], shelf: ['#3a3f45', '#2a2e33', '#4a5058', '#aab2bb'], kvm: ['#2e3238', '#202328', '#3d434b', '#a9cdee'], other: ['#353a41', '#25292e', '#454b53', '#aab2bb']
};
export const FACE_DEFS = `
  <linearGradient id="rkf-sheen" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".10"/><stop offset=".18" stop-color="#fff" stop-opacity=".03"/><stop offset=".85" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".22"/></linearGradient>
  <linearGradient id="rkf-metal" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9aa1a8"/><stop offset=".5" stop-color="#7b828a"/><stop offset="1" stop-color="#5f656c"/></linearGradient>
  <linearGradient id="rkf-lcd" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1d2a22"/><stop offset="1" stop-color="#121a15"/></linearGradient>
  <pattern id="rkf-hex" width="4.2" height="3.64" patternUnits="userSpaceOnUse"><circle cx="1.05" cy="0.91" r=".72" fill="#000" fill-opacity=".55"/><circle cx="3.15" cy="2.73" r=".72" fill="#000" fill-opacity=".55"/></pattern>
  <pattern id="rkf-perf" width="3" height="3" patternUnits="userSpaceOnUse"><rect x=".7" y=".7" width="1.4" height="1.4" rx=".3" fill="#000" fill-opacity=".5"/></pattern>
  <pattern id="rkf-slots" width="3.2" height="8" patternUnits="userSpaceOnUse"><rect x=".6" y="1" width="1.4" height="6" rx=".7" fill="#000" fill-opacity=".5"/></pattern>
  <pattern id="rkf-brush" width="1.6" height="10" patternUnits="userSpaceOnUse"><rect x=".3" y="0" width=".5" height="10" fill="#000" fill-opacity=".55"/></pattern>`;

// ---------- Bausteine ----------
const screw = (x, y) => `<circle cx="${f1(x)}" cy="${f1(y)}" r="1.55" fill="#8a9097" stroke="#2a2d31" stroke-width=".35"/><path d="M${f1(x - .9)},${f1(y)} H${f1(x + .9)} M${f1(x)},${f1(y - .9)} V${f1(y + .9)}" stroke="#3a3e44" stroke-width=".45"/>`;
// Schraubenpositionen an den Schienenlöchern (Loch 1 und 3 je HE, bei mehreren HE oben und unten)
const earScrews = (x, hgt) => {
  const u = Math.max(1, Math.round(hgt / UH));
  const ys = u === 1 ? [5.7, 19.7] : [5.7, hgt - 4.3];
  return ys.map(y => screw(x, y)).join('');
};
const led = (x, y, c = '#7fc47f', r = .85) => `<circle cx="${f1(x)}" cy="${f1(y)}" r="${r}" fill="${c}"/><circle cx="${f1(x)}" cy="${f1(y)}" r="${r * 2.2}" fill="${c}" fill-opacity=".12"/>`;
const ledOff = (x, y, r = .8) => `<circle cx="${f1(x)}" cy="${f1(y)}" r="${r}" fill="#0c0d0f" stroke="#000" stroke-opacity=".5" stroke-width=".25"/>`;
const plate = (x, y, w, txt, size = 6.6) => {
  const s = String(txt || '');
  if (!s) return ''; // Name ausgeblendet: kein Typenschild
  const max = Math.max(3, Math.floor((w - 4) / (size * 0.56)));
  return `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${f1(size + 3.2)}" rx=".8" fill="#0d0f11" fill-opacity=".55" stroke="#000" stroke-opacity=".35" stroke-width=".3"/>`
    + `<text x="${f1(x + 2)}" y="${f1(y + size + 0.9)}" class="rkf-lbl" style="font-size:${size}px">${esc(s.length > max ? `${s.slice(0, max - 1)}…` : s)}</text>`;
};
// RJ45-Buchse (Öffnung, Rastnase, Kontakte) und Link-LEDs
const rj45 = (x, y, w = 6, h = 5, flip = false, on = true) => {
  const tab = `<rect x="${f1(x + w / 2 - 1.3)}" y="${f1(flip ? y : y + h - 1.1)}" width="2.6" height="1.1" fill="#2c3036"/>`;
  const pins = `<rect x="${f1(x + 1)}" y="${f1(flip ? y + h - 1.4 : y + .6)}" width="${f1(w - 2)}" height=".55" fill="#b89b5e" fill-opacity=".75"/>`;
  return `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${f1(h)}" rx=".35" fill="#08090b" stroke="#000" stroke-width=".3"/>${tab}${pins}`
    + (on ? `<rect x="${f1(x + .4)}" y="${f1(flip ? y + h + .45 : y - 1.05)}" width="1.4" height=".6" fill="#7fc47f" fill-opacity=".9"/><rect x="${f1(x + w - 1.8)}" y="${f1(flip ? y + h + .45 : y - 1.05)}" width="1.4" height=".6" fill="#d3a04a" fill-opacity=".55"/>` : '');
};
const sfp = (x, y, w = 8.4, h = 5.2) => `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${f1(h)}" rx=".3" fill="url(#rkf-metal)" stroke="#2a2d31" stroke-width=".35"/><rect x="${f1(x + .9)}" y="${f1(y + .9)}" width="${f1(w - 1.8)}" height="${f1(h - 1.8)}" fill="#0b0c0e"/>`;
const usb = (x, y) => `<rect x="${f1(x)}" y="${f1(y)}" width="5" height="2.4" rx=".3" fill="#0b0c0e" stroke="#7d848c" stroke-width=".35"/><rect x="${f1(x + .8)}" y="${f1(y + .6)}" width="3.4" height=".7" fill="#5f88b7"/>`;
const button = (x, y, r = 2.4, c = '#7fa5ca') => `<circle cx="${f1(x)}" cy="${f1(y)}" r="${r}" fill="#15181b" stroke="#80868d" stroke-width=".45"/><circle cx="${f1(x)}" cy="${f1(y)}" r="${f1(r * .55)}" fill="none" stroke="${c}" stroke-width=".55"/>`;
// Lüfter (Rückseite): Kreis mit Gitter
const fan = (cx, cy, r) => `<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(r)}" fill="#0b0c0e" stroke="#555b62" stroke-width=".4"/>`
  + [0.35, 0.65, 0.92].map(k => `<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(r * k)}" fill="none" stroke="#3a3f45" stroke-width=".35"/>`).join('')
  + `<path d="M${f1(cx - r)},${f1(cy)} H${f1(cx + r)} M${f1(cx)},${f1(cy - r)} V${f1(cy + r)}" stroke="#3a3f45" stroke-width=".35"/><circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(r * .22)}" fill="#2a2e33"/>`;
// Kaltgeräte-Eingang C14 / Ausgang C13
const c14 = (x, y, w = 7, h = 5.4) => `<path d="M${f1(x)},${f1(y)} H${f1(x + w)} V${f1(y + h - 1.6)} L${f1(x + w - 1.6)},${f1(y + h)} H${f1(x + 1.6)} L${f1(x)},${f1(y + h - 1.6)} Z" fill="#0b0c0e" stroke="#6b7178" stroke-width=".35"/>`
  + [0.25, 0.5, 0.75].map((k, i) => `<rect x="${f1(x + w * k - .35)}" y="${f1(y + (i === 1 ? 1 : 2.2))}" width=".7" height="1.6" fill="#a4abb2"/>`).join('');
// Netzteil-Modul (Rückseite): Griff, Lüfter, Eingang, LED
const psu = (x, y, w, h) => {
  const r = Math.min(h / 2 - 1, 5.5, (w - 4) / 2);
  const roomInlet = w - (2 * r + 3) > 11;
  return `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${f1(h)}" rx=".6" fill="#1d2024" stroke="#454b52" stroke-width=".4"/>`
    + fan(x + r + 1.5, y + h / 2, r) + (roomInlet ? c14(x + 2 * r + 4, y + h / 2 - 2.7) : '') + led(x + w - 2.4, y + 2.2, '#7fc47f', .6)
    + (w > 20 ? `<rect x="${f1(x + w - 4.2)}" y="${f1(y + h - 4)}" width="2.4" height="2.6" rx=".6" fill="none" stroke="#7d848c" stroke-width=".45"/>` : '');
};

// ---------- Vorderseiten ----------
// gesteckter RJ45-Stecker von vorne: Knickschutz in Kabelfarbe genau in der Portöffnung, Kabel mittig, Lichtkante
const boot = (x, y, w, h, col = '#4f8f78') => {
  const r = Math.min(w, h);
  return `<rect x="${f1(x + .15)}" y="${f1(y + .1)}" width="${f1(w - .3)}" height="${f1(h - .2)}" rx="${f1(r * .12)}" fill="${col}" stroke="#000" stroke-opacity=".45" stroke-width=".25"/>`
    + `<rect x="${f1(x + .15)}" y="${f1(y + .1)}" width="${f1(w - .3)}" height="${f1((h - .2) * .4)}" rx="${f1(r * .12)}" fill="#fff" fill-opacity=".16"/>`
    + `<circle cx="${f1(x + w / 2)}" cy="${f1(y + h * .56)}" r="${f1(r * .26)}" fill="#000" fill-opacity=".32"/><circle cx="${f1(x + w / 2)}" cy="${f1(y + h * .56)}" r="${f1(r * .17)}" fill="${col}" stroke="#fff" stroke-opacity=".18" stroke-width=".2"/>`;
};
// Port-Belegung eines Einbaus (für Tooltip und Stecker)
const pmOf = it => { try { return typeof it?.port_map === 'string' ? JSON.parse(it.port_map || '{}') : it?.port_map || {}; } catch { return {}; } };
// Port gilt als gesteckt, wenn er als belegt markiert, verbunden oder beschriftet ist (Beschriftung = dort ist etwas gepatcht)
const patched = e => !!(e && (e.used || e.peer || String(e.to || '').trim() || (e.undoc && e.live)));
// Farbschema der Stecker: belegt ohne Verbinder blau, verbunden (Kabel zur Gegenstelle) grün,
// Gegenstelle erreichbar (live) grün und leicht blinkend
const PORT_COL = { used: '#4d79a4', label: '#4f8f78', live: '#4f9a6e', down: '#a8706a', undoc: '#b8924f' };
// undoc: Link laut Monitoring, aber nicht dokumentiert · down: dokumentiert, laut Monitoring kein Link
const portState = e => {
  if (!e) return '';
  if (e.undoc) return e.live ? 'undoc' : '';
  // grün nur mit Verbindung (Kabel zu einer Gegenstelle im Rack); belegt oder nur beschriftet ohne Verbinder: blau
  const txt = !!String(e.to || '').trim();
  if (!(e.used || e.peer || txt)) return '';
  if (e.live) return 'live';
  if (e.link && !e.link.up) return 'down';
  return e.peer ? 'label' : 'used';
};
const liveWrap = (st, svg) => (st === 'live' || st === 'undoc' ? `<g class="rk-live">${svg}</g>` : svg);
// Link-Angaben aus dem Monitoring für den Tooltip
const linkText = e => (!e?.link ? '' : e.link.up ? [e.link.speed ? (e.link.speed >= 1000 ? `${e.link.speed / 1000} Gbit/s` : `${e.link.speed} Mbit/s`) : 'Link', e.link.poe_w ? `PoE ${e.link.poe_w} W` : '', e.undoc ? 'nicht dokumentiert' : ''].filter(Boolean).join(' · ') : 'kein Link');
const tipOf = (lbl, e) => esc([lbl, e?.to, patched(e) && !e?.undoc ? '● belegt' : '', linkText(e), e?.note].filter(Boolean).join(' · '));
function portField(x, y, room, hgt, n, pm = {}, start = 1) {
  // Ports in Blöcken zu 6 Spalten; ab 12 Ports zwei Reihen (obere Reihe nach oben, untere nach unten offen)
  const rows = n >= 12 && hgt >= UH ? 2 : 1;
  let cols = Math.ceil(n / rows);
  // passt es nicht, werden die Buchsen kleiner (bis 2,6 px) und notfalls weniger gezeichnet
  const fit = c => (room - (Math.ceil(c / 6) - 1) * 2.6) / c - .8;
  while (cols > 1 && fit(cols) < 2.6) cols--;
  n = Math.min(n, cols * rows);
  const blocks = Math.ceil(cols / 6);
  const pw = Math.max(2.6, Math.min(6.2, fit(cols)));
  const ph = Math.min(5.2, pw * .84);
  const o = [];
  const yTop = rows === 2 ? y - ph - .9 : y - ph / 2;
  for (let c = 0; c < cols; c++) {
    const px = x + c * (pw + .8) + Math.floor(c / 6) * 2.6;
    for (let r = 0; r < rows; r++) {
      const idx = c * rows + r;
      if (idx >= n) continue;
      const nr = start + idx, e = pm[nr];
      const py = yTop + r * (ph + 1.8);
      o.push(`<g data-port="${nr}"><title>${tipOf(`Port ${nr}`, e)}</title>${rj45(px, py, pw, ph, r === 1, e ? patched(e) : (idx * 7) % 5 !== 3)}`
        + (patched(e) ? liveWrap(portState(e), boot(px + pw * .14, py + ph * .16, pw * .72, ph * .7, PORT_COL[portState(e)])) : '') + '</g>');
    }
  }
  return { svg: o.join(''), w: cols * (pw + .8) + (blocks - 1) * 2.6 };
}

// Netzwerkgerät ab 2 HE: Management-Feld links, Modulschächte (je HE eine Reihe), Lüftungsgitter rechts
function chassis(it, k, x0, x1, hgt, u, acc) {
  const o = [];
  const n = Math.max(2, Math.min(Number(it.ports) || (k === 'switch' ? 48 : k === 'router' ? 8 : 8), 384));
  const mw = Math.min(70, Math.max(44, (x1 - x0) * .22)); // Management-Feld
  // Management: Typenschild, Status-LEDs mit Beschriftung, Konsole, USB, Management-Port
  o.push(plate(x0, 2.3, mw, it.name || ''));
  const st = [['SYS', '#7fc47f'], ['PWR', '#7fc47f'], ['FAN', '#7fc47f'], ['ALM', k === 'firewall' ? acc : '#3a3f45']];
  st.forEach(([l, c], i) => { const x = x0 + 2 + i * (mw - 4) / 4; o.push(led(x + 1.5, 16, c, .7), `<text x="${f1(x + 3)}" y="17.3" class="rkf-tiny">${l}</text>`); });
  const by = hgt - 9;
  o.push(rj45(x0 + 1, by, 6, 5, false, false), `<rect x="${f1(x0 + 1)}" y="${f1(by + 5.6)}" width="6" height=".6" fill="#5f88b7" fill-opacity=".8"/>`, usb(x0 + 9, by + 1.3), rj45(x0 + 16, by, 6, 5, false, true));
  if (k === 'firewall' && hgt >= UH * 2) o.push(`<rect x="${f1(x0)}" y="${f1(22)}" width="${f1(mw)}" height="10" rx=".8" fill="url(#rkf-lcd)" stroke="#000" stroke-width=".4"/><text x="${f1(x0 + mw / 2)}" y="${f1(28.8)}" class="rkf-lcd" text-anchor="middle">${esc((it.ip || 'ONLINE').slice(0, 15))}</text>`);
  // Lüftungsgitter und Netztaste rechts
  const vw = 12;
  o.push(`<rect x="${f1(x1 - vw)}" y="3" width="${vw}" height="${f1(hgt - 12)}" rx=".6" fill="url(#rkf-hex)"/>`, button(x1 - vw / 2, hgt - 5, 2.2, '#7fc47f'));
  // Modulschächte: je HE eine Reihe, ab genug Breite zwei nebeneinander
  const mx0 = x0 + mw + 5, mx1 = x1 - vw - 4;
  const cols = mx1 - mx0 > 150 ? 2 : 1;
  const slots = u * cols;
  const slotW = (mx1 - mx0 - (cols - 1) * 2) / cols, slotH = UH - 3;
  // Switch: Ports gleichmäßig auf alle Module; Router/Firewall: Module zu 8 Ports, der Rest sind Blenden
  const per = k === 'switch' ? Math.max(4, Math.ceil(n / slots)) : 8;
  let left = n;
  for (let r = 0; r < u; r++) for (let c = 0; c < cols; c++) {
    const idx = r * cols + c;
    const x = mx0 + c * (slotW + 2), y = r * UH + 1.5;
    const cnt = Math.min(per, left);
    left -= cnt;
    o.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(slotW)}" height="${f1(slotH)}" rx=".5" fill="#2a2f35" stroke="#4b525a" stroke-width=".4"/>`
      + `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(slotW)}" height="${f1(slotH)}" rx=".5" fill="url(#rkf-sheen)"/>`
      + screw(x + 3, y + slotH / 2) + screw(x + slotW - 3, y + slotH / 2)
      + `<text x="${f1(x + 6)}" y="${f1(y + 3.6)}" class="rkf-tiny">${idx + 1}</text>`);
    if (cnt <= 0) { o.push(`<rect x="${f1(x + 8)}" y="${f1(y + 3)}" width="${f1(slotW - 16)}" height="${f1(slotH - 6)}" fill="url(#rkf-slots)"/>`); continue; }
    // bestücktes Modul: Status-LED, RJ45-Feld, rechts zwei SFP-Uplinks (wenn Platz)
    const withSfp = slotW > 120 && cnt >= 8;
    const px0 = x + 9, px1 = x + slotW - 6 - (withSfp ? 21 : 0);
    o.push(led(x + 7, y + slotH - 3, '#7fc47f', .55));
    const w0 = portField(0, 0, px1 - px0, UH, cnt).w;
    o.push(portField(px0 + Math.max(0, (px1 - px0 - w0) / 2), y + slotH / 2, px1 - px0, UH, cnt, pmOf(it), n - left - cnt + 1).svg);
    if (withSfp) for (let i = 0; i < 2; i++) o.push(sfp(x + slotW - 26 + i * 10, y + slotH / 2 - 2.6, 8.6, 5.2));
  }
  return o.join('');
}

// Fachboden (Kragboden) von vorne: Montagewinkel mit Schrauben auf den Schienen, schmale Vorderkante oben,
// darunter schräge Seitenwangen – dazwischen bleibt der Blick ins Rack frei
function shelfFace(it, w, hgt, full, EAR) {
  const o = [];
  const e = full ? EAR : 0;
  const IC = ITEM_COLORS[it.color];
  const col = IC ? IC[1] : '#1f2124', col2 = IC ? IC[2] : '#2b2e32';
  // Winkel nach oben: Blech unten in der HE (11 mm), Seitenwangen steigen zu den Winkeln auf
  if (Number(it.up) === 1) {
    const lip = 11 / 44.45 * hgt / Math.max(1, it.u_height || 1), yl = hgt - lip;
    if (full) {
      for (const x0 of [0, w - e]) o.push(`<rect x="${f1(x0)}" y=".3" width="${f1(e)}" height="${f1(hgt - .6)}" rx=".6" fill="${col}" stroke="#000" stroke-opacity=".5" stroke-width=".35"/>`);
      const sx = EAR >= 14 ? EAR - 9 : EAR / 2;
      o.push(earScrews(sx, hgt), earScrews(w - sx, hgt));
      o.push(`<path d="M${f1(e)},${f1(yl)} L${f1(e + 14)},${f1(yl)} L${f1(e)},3 Z" fill="${col2}"/><path d="M${f1(w - e)},${f1(yl)} L${f1(w - e - 14)},${f1(yl)} L${f1(w - e)},3 Z" fill="${col2}"/>`);
    }
    o.push(`<rect x="${f1(e)}" y="${f1(yl)}" width="${f1(w - e * 2)}" height="${f1(lip - .2)}" fill="${col}"/><path d="M${f1(e)},${f1(yl + .2)} H${f1(w - e)}" stroke="#fff" stroke-opacity=".14" stroke-width=".5"/>`
      + `<rect x="${f1(e + 18)}" y="${f1(yl + lip / 2 - .8)}" width="${f1(Math.max(0, w - e * 2 - 36))}" height="1.6" fill="url(#rkf-perf)"/>`);
    return o.join('');
  }
  const lip = Math.min(6, hgt * .28);
  if (full) {
    for (const x0 of [0, w - e]) {
      o.push(`<rect x="${f1(x0)}" y=".3" width="${f1(e)}" height="${f1(hgt - .6)}" rx=".6" fill="${col}" stroke="#000" stroke-opacity=".5" stroke-width=".35"/>`);
    }
    const sx = EAR >= 14 ? EAR - 9 : EAR / 2;
    o.push(earScrews(sx, hgt), earScrews(w - sx, hgt));
    // Seitenwangen: vom Winkel schräg nach innen unter den Boden
    o.push(`<path d="M${f1(e)},${f1(lip)} L${f1(e + 14)},${f1(lip)} L${f1(e)},${f1(hgt - 3)} Z" fill="${col2}"/><path d="M${f1(w - e)},${f1(lip)} L${f1(w - e - 14)},${f1(lip)} L${f1(w - e)},${f1(hgt - 3)} Z" fill="${col2}"/>`);
  }
  // Vorderkante mit Lochreihe und Lichtkante oben
  o.push(`<rect x="${f1(e)}" y=".2" width="${f1(w - e * 2)}" height="${f1(lip)}" fill="${col}"/><path d="M${f1(e)},.4 H${f1(w - e)}" stroke="#fff" stroke-opacity=".14" stroke-width=".5"/>`
    + `<rect x="${f1(e + 18)}" y="${f1(lip / 2 - .8)}" width="${f1(Math.max(0, w - e * 2 - 36))}" height="1.6" fill="url(#rkf-perf)"/>`
    + `<rect x="${f1(e)}" y="${f1(lip)}" width="${f1(w - e * 2)}" height="1.4" fill="#000" fill-opacity=".25"/>`);
  if (it.name && !/^fachboden|^shelf/i.test(it.name)) o.push(`<text x="${f1(w - e - 4)}" y="${f1(lip - 1.5)}" class="rkf-sub" text-anchor="end" style="font-size:4px">${esc(it.name)}</text>`);
  return o.join('');
}

function frontFace(it, w, hgt, full, EAR) {
  if (it.kind === 'shelf') return shelfFace(it, w, hgt, full, EAR);
  const k = BODY[it.kind] ? it.kind : 'other';
  const IC = ITEM_COLORS[it.color];
  const [c1, c2, edge, acc] = IC ? [...IC, BODY[k][3]] : BODY[k];
  const gid = `rkg-${k}${IC ? `-${it.color}` : ''}`;
  const o = [`<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>`];
  // Schatten nach unten, Gehäuse, Glanz
  o.push(`<rect x=".6" y="1.2" width="${f1(w - .6)}" height="${f1(hgt - .6)}" rx="1" fill="#000" fill-opacity=".35"/>`);
  o.push(`<rect x="0" y=".3" width="${f1(w)}" height="${f1(hgt - .8)}" rx=".9" fill="url(#${gid})" stroke="${edge}" stroke-width=".45"/>`);
  o.push(`<rect x="0" y=".3" width="${f1(w)}" height="${f1(hgt - .8)}" rx=".9" fill="url(#rkf-sheen)"/>`);
  const e = full ? EAR : 2.5;
  if (full) {
    o.push(`<rect x="0" y=".3" width="${EAR}" height="${f1(hgt - .8)}" fill="#000" fill-opacity=".14"/><rect x="${f1(w - EAR)}" y=".3" width="${EAR}" height="${f1(hgt - .8)}" fill="#000" fill-opacity=".14"/>`);
    o.push(`<path d="M${EAR},.6 V${f1(hgt - .8)} M${f1(w - EAR)},.6 V${f1(hgt - .8)}" stroke="#000" stroke-opacity=".35" stroke-width=".4"/>`);
    const sx = EAR >= 14 ? EAR - 9 : EAR / 2; // Schraube mittig im Schienenloch
    o.push(earScrews(sx, hgt), earScrews(w - sx, hgt));
  }
  const x0 = e + 3, x1 = w - e - 3, mid = hgt / 2;
  const name = it.name || '';
  const u = Math.max(1, Math.round(hgt / UH));
  if (k === 'blank') {
    for (let y = 4; y < hgt - 3; y += 3) o.push(`<path d="M${f1(x0 + 2)},${f1(y)} H${f1(x1 - 2)}" stroke="#000" stroke-opacity=".25" stroke-width=".5"/><path d="M${f1(x0 + 2)},${f1(y + .6)} H${f1(x1 - 2)}" stroke="#fff" stroke-opacity=".04" stroke-width=".5"/>`);
    return o.join('');
  }
  if (k === 'cable') {
    if (u === 1 && /bürste|brush/i.test(`${it.model} ${it.notes}`)) { o.push(`<rect x="${f1(x0 + 4)}" y="${f1(mid - 3.2)}" width="${f1(x1 - x0 - 8)}" height="6.4" rx="1" fill="#0b0c0e"/><rect x="${f1(x0 + 4)}" y="${f1(mid - 3.2)}" width="${f1(x1 - x0 - 8)}" height="6.4" fill="url(#rkf-brush)"/>`); return o.join(''); }
    const n = Math.max(3, Math.round((x1 - x0) / 40));
    o.push(`<rect x="${f1(x0 + 2)}" y="${f1(mid - 2.5)}" width="${f1(x1 - x0 - 4)}" height="5" fill="#0b0c0e" fill-opacity=".7"/>`);
    for (let i = 0; i < n; i++) {
      const cx = x0 + 10 + i * ((x1 - x0 - 20) / (n - 1 || 1));
      o.push(`<path d="M${f1(cx - 6)},${f1(hgt - 3)} V${f1(5)} Q${f1(cx - 6)},${f1(2.5)} ${f1(cx - 3.5)},${f1(2.5)} H${f1(cx + 3.5)} Q${f1(cx + 6)},${f1(2.5)} ${f1(cx + 6)},${f1(5)} V${f1(hgt - 3)}" fill="none" stroke="#8a9097" stroke-width="1.3" stroke-linecap="round"/>`);
    }
    return o.join('');
  }
  if (k === 'shelf') {
    // Fachboden von vorne: Kante mit Lochblech, seitliche Winkel
    o.push(`<rect x="${f1(x0)}" y="${f1(hgt - 7)}" width="${f1(x1 - x0)}" height="5" fill="url(#rkf-perf)"/>`);
    o.push(`<path d="M${f1(x0)},${f1(hgt - 7.5)} H${f1(x1)}" stroke="#fff" stroke-opacity=".12" stroke-width=".5"/>`);
    if (name) o.push(`<text x="${f1(w / 2)}" y="${f1(hgt - 9.5)}" class="rkf-sub" text-anchor="middle">${esc(name)}</text>`);
    return o.join('');
  }
  // Typenschild links
  const pw = Math.min(64, Math.max(26, (x1 - x0) * .24));
  if ((k === 'switch' || k === 'router' || k === 'firewall') && u >= 2) { o.push(chassis(it, k, x0, x1, hgt, u, acc)); return o.join(''); }
  if (k === 'switch' || k === 'router' || k === 'firewall') {
    const n = Math.max(2, Math.min(Number(it.ports) || (k === 'switch' ? 24 : k === 'router' ? 8 : 6), 96));
    o.push(plate(x0, 2.3, pw, name), led(x0 + 2, hgt - 4.5, '#7fc47f'), led(x0 + 6, hgt - 4.5, acc), led(x0 + 10, hgt - 4.5, '#7fc47f', .7));
    // rechts: Uplinks (SFP), Konsole
    // schmale Geräte (Teilbreite): weniger Uplinks, keine Konsole
    const narrow = x1 - x0 < 130;
    const nSfp = narrow ? (x1 - x0 < 80 ? 0 : 1) : k === 'switch' ? (n >= 24 ? 4 : 2) : 2;
    const sfpW = nSfp * 9.4;
    let xr = x1 - sfpW;
    for (let i = 0; i < nSfp; i++) o.push(sfp(xr + i * 9.4, mid - (u > 1 || nSfp > 2 ? 6 : 2.6), 8.4, 5.2), ...(nSfp > 2 && u === 1 ? [] : []));
    if (nSfp > 2) for (let i = 0; i < nSfp; i++) o.push(`<rect x="${f1(xr + i * 9.4 + 1)}" y="${f1(mid + 1.2)}" width="6.4" height=".6" fill="${i % 2 ? '#d3a04a' : '#7fc47f'}" fill-opacity=".7"/>`);
    if (!narrow) {
      xr -= 11;
      o.push(rj45(xr, mid - 2.6, 6, 5, false, false), `<rect x="${f1(xr)}" y="${f1(mid + 3.4)}" width="6" height=".6" fill="#5f88b7" fill-opacity=".8"/>`);
    }
    if (k === 'firewall' && !narrow) { xr -= 30; o.push(`<rect x="${f1(xr)}" y="${f1(mid - 5)}" width="26" height="10" rx=".8" fill="url(#rkf-lcd)" stroke="#000" stroke-width=".4"/><text x="${f1(xr + 13)}" y="${f1(mid + 1.8)}" class="rkf-lcd" text-anchor="middle">${esc((it.ip || 'ONLINE').slice(0, 15))}</text>`); }
    const px = x0 + pw + 6;
    const pf = portField(px, mid, xr - px - 6, hgt, narrow ? Math.min(n, Math.max(2, Math.floor((xr - px - 6) / 7.5) * (hgt >= UH ? 2 : 1))) : n, pmOf(it));
    o.push(pf.svg);
    if (u >= 2) o.push(`<rect x="${f1(px)}" y="${f1(hgt - 5)}" width="${f1(Math.min(pf.w, xr - px - 6))}" height=".5" fill="#fff" fill-opacity=".06"/>`);
    if (k === 'firewall') o.push(`<rect x="${f1(x0)}" y="${f1(hgt - 1.8)}" width="${f1(pw)}" height=".8" fill="${acc}" fill-opacity=".55"/>`);
    return o.join('');
  }
  if (k === 'patch') {
    let pm = {};
    try { pm = typeof it.port_map === 'string' ? JSON.parse(it.port_map || '{}') : it.port_map || {}; } catch { /* leer */ }
    // Patchfeld: Kupfer (RJ45/Keystone) oder Glasfaser (LC duplex, SC, MPO) in Reihen und Gruppen, mit Nummern
    let L = {};
    try { L = typeof it.layout === 'string' ? JSON.parse(it.layout || '{}') : it.layout || {}; } catch { /* leer */ }
    const fiber = L.media === 'fiber';
    const conn = L.conn || (fiber ? 'lc' : 'rj45');
    const n = Math.max(1, Math.min(Number(it.ports) || 24, 144));
    const rows = L.rows ? Math.min(L.rows, Math.max(1, u * 2)) : n > 24 && u === 1 ? 2 : Math.max(1, Math.min(u * 2, Math.ceil(n / 24)));
    const cols = Math.ceil(n / rows);
    const G = L.group === 0 ? 0 : L.group || 6;
    const gaps = G ? Math.ceil(cols / G) - 1 : 0;
    const room = x1 - x0 - 4;
    const wide = conn === 'sc' || conn === 'mpo' ? 1.25 : 1;
    const kw = Math.min(7.4 * wide, (room - gaps * 3) / cols - 1.1);
    const kh = Math.min(rows === 1 ? 7.6 : 6.4, (hgt - 6) / rows - (rows === 1 ? 3.5 : 2.2));
    const y0 = rows === 1 ? mid - kh / 2 + 2 : (hgt - rows * kh - (rows - 1) * 3.2) / 2 + 1.4;
    const used0 = room - (cols * (kw + 1.1) + gaps * 3);
    // Kupplungsfarben nach Norm: SM UPC blau, SM APC grün, OM1/OM2 beige, OM3 aqua, OM4 violett, OM5 limettengrün
    const FIB = { 'sm-upc': '#3f6fa8', 'sm-apc': '#4f8f5a', om1: '#bfae8a', om2: '#bfae8a', om3: '#4aa3a8', om4: '#8b6aa6', om5: '#93b04a' };
    const fc = FIB[L.fiber] || FIB.om3;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const idx = L.order === 'col' ? c * rows + r : r * cols + c;
      if (idx >= n) continue;
      const x = x0 + 2 + used0 / 2 + c * (kw + 1.1) + (G ? Math.floor(c / G) * 3 : 0), y = y0 + r * (kh + 3.2);
      let s = '';
      if (!fiber) {
        s = `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(kw)}" height="${f1(kh)}" rx=".4" fill="${conn === 'keystone' ? '#1b1d21' : '#121417'}" stroke="#3b4046" stroke-width="${conn === 'keystone' ? .45 : .3}"/><rect x="${f1(x + kw * .14)}" y="${f1(y + kh * .2)}" width="${f1(kw * .72)}" height="${f1(kh * .62)}" rx=".2" fill="#050607"/>`
          + `<rect x="${f1(x + kw / 2 - 1)}" y="${f1(y + kh * .2 + kh * .62 - .8)}" width="2" height=".8" fill="#2c3036"/>`;
      } else if (conn === 'lc') {
        // LC duplex: Kupplung in Fasertyp-Farbe mit zwei kleinen Öffnungen
        s = `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(kw)}" height="${f1(kh)}" rx=".5" fill="${fc}" stroke="#000" stroke-opacity=".45" stroke-width=".3"/>`
          + `<rect x="${f1(x + kw * .12)}" y="${f1(y + kh * .28)}" width="${f1(kw * .32)}" height="${f1(kh * .44)}" rx=".2" fill="#0a0b0c"/><rect x="${f1(x + kw * .56)}" y="${f1(y + kh * .28)}" width="${f1(kw * .32)}" height="${f1(kh * .44)}" rx=".2" fill="#0a0b0c"/>`;
      } else if (conn === 'sc') {
        s = `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(kw)}" height="${f1(kh)}" rx=".5" fill="${fc}" stroke="#000" stroke-opacity=".45" stroke-width=".3"/><rect x="${f1(x + kw * .22)}" y="${f1(y + kh * .2)}" width="${f1(kw * .56)}" height="${f1(kh * .6)}" rx=".3" fill="#0a0b0c"/>`;
      } else {
        // MPO/MTP: breite Kupplung mit Schlitz und Führungsnase
        s = `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(kw)}" height="${f1(kh)}" rx=".5" fill="${fc}" stroke="#000" stroke-opacity=".45" stroke-width=".3"/><rect x="${f1(x + kw * .12)}" y="${f1(y + kh * .38)}" width="${f1(kw * .76)}" height="${f1(kh * .26)}" rx=".2" fill="#0a0b0c"/><rect x="${f1(x + kw / 2 - .6)}" y="${f1(y + kh * .16)}" width="1.2" height="${f1(kh * .16)}" fill="#0a0b0c"/>`;
      }
      const on = patched(pm[idx + 1]);
      const st = portState(pm[idx + 1]);
      const fplug = conn === 'lc' ? [[.12, .32], [.56, .32]] : [[.22, .56]];
      o.push(`<g data-port="${idx + 1}"><title>${tipOf(`Port ${idx + 1}`, pm[idx + 1])}</title>` + s + (on ? (fiber
        ? fplug.map(([a, w]) => `<rect x="${f1(x + kw * a)}" y="${f1(y + kh * .22)}" width="${f1(kw * w)}" height="${f1(kh * .56)}" rx=".25" fill="#e9ecef" stroke="#000" stroke-opacity=".35" stroke-width=".2"/><rect x="${f1(x + kw * (a + w * .3))}" y="${f1(y + kh * .38)}" width="${f1(kw * w * .4)}" height="${f1(kh * .24)}" fill="${fc}"/>`).join('')
        + liveWrap(st, `<rect x="${f1(x + kw * .1)}" y="${f1(y + kh * .8)}" width="${f1(kw * .8)}" height="${f1(kh * .14)}" rx=".2" fill="${PORT_COL[st]}"/>`)
        : liveWrap(st, boot(x + kw * .14, y + kh * .2, kw * .72, kh * .62, PORT_COL[st]))) : '')
        + `<text x="${f1(x + kw / 2)}" y="${f1(y - .6)}" class="rkf-num" text-anchor="middle">${idx + 1}</text></g>`);
    }
    if (fiber && (rows === 1 || hgt >= 27 * 1.5)) o.push(`<text x="${f1(x0 + 1)}" y="${f1(hgt - 1.6)}" class="rkf-sub">${esc({ 'sm-upc': 'OS2 UPC', 'sm-apc': 'OS2 APC' }[L.fiber] || (L.fiber || 'om3').toUpperCase())} · ${esc(conn.toUpperCase())}</text>`);
    if (name && (rows === 1 || hgt >= 27 * 1.5)) o.push(`<text x="${f1(x1 - 1)}" y="${f1(hgt - 1.6)}" class="rkf-sub" text-anchor="end">${esc(name)}</text>`);
    return o.join('');
  }
  if (k === 'server' || k === 'storage' || k === 'other') {
    // Front: Laufwerksschächte (2,5" hochkant im Server, 3,5" quer im Storage), Bedienfeld rechts, Typenschild links
    o.push(plate(x0, 2.3, pw, name));
    o.push(`<rect x="${f1(x0)}" y="${f1(12.5)}" width="${f1(pw)}" height="${f1(Math.max(3, hgt - 15.5))}" rx=".6" fill="url(#rkf-hex)"/>`);
    const xc = x1 - 16;
    o.push(button(xc + 9, mid - (u > 1 ? 5 : 0), 2.6, acc), led(xc + 3, mid - 4, '#7fc47f', .7), led(xc + 3, mid + 4, '#5f88b7', .7));
    if (u > 1) o.push(usb(xc + 6.5, mid + 3.5));
    const bx0 = x0 + pw + 5, bx1 = xc - 3;
    if (k === 'storage' || (k === 'server' && u >= 2 && /3[.,]5|lff/i.test(String(it.model || '')))) {
      const rows = Math.max(1, Math.floor((hgt - 3) / 7.4));
      const cols = Math.max(2, Math.min(6, Math.round((bx1 - bx0) / 34)));
      const bw = (bx1 - bx0 - (cols - 1) * 1.2) / cols, bh = (hgt - 3 - (rows - 1) * 1) / rows;
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const x = bx0 + c * (bw + 1.2), y = 1.5 + r * (bh + 1);
        o.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(bw)}" height="${f1(bh)}" rx=".5" fill="#1a1d21" stroke="#4d545c" stroke-width=".35"/>`
          + `<rect x="${f1(x + 2)}" y="${f1(y + 1.2)}" width="${f1(bw * .62)}" height="${f1(bh - 2.4)}" fill="url(#rkf-hex)"/>`
          + `<rect x="${f1(x + bw * .7)}" y="${f1(y + bh / 2 - .8)}" width="${f1(bw * .24)}" height="1.6" rx=".6" fill="#8a9097"/>`
          + led(x + bw - 2, y + 1.8, (r * cols + c) % 5 === 4 ? '#d3a04a' : '#7fc47f', .55));
      }
    } else if (k === 'server') {
      const per = u === 1 ? 10 : 24;
      const bw = Math.min(11, (bx1 - bx0 - (per - 1) * .8) / per);
      const bh = hgt - 4;
      for (let i = 0; i < per; i++) {
        const x = bx0 + i * (bw + .8);
        if (x + bw > bx1) break;
        o.push(`<rect x="${f1(x)}" y="2" width="${f1(bw)}" height="${f1(bh)}" rx=".4" fill="#1a1d21" stroke="#4d545c" stroke-width=".3"/>`
          + `<rect x="${f1(x + 1)}" y="3.2" width="${f1(bw - 2)}" height="${f1(bh * .62)}" fill="url(#rkf-hex)"/>`
          + `<rect x="${f1(x + 1)}" y="${f1(2 + bh * .74)}" width="${f1(bw - 2)}" height="${f1(Math.max(1.4, bh * .1))}" rx=".4" fill="#8a9097" fill-opacity=".8"/>`
          + led(x + bw / 2, 2 + bh - 1.6, i % 7 === 6 ? '#d3a04a' : '#7fc47f', .5));
      }
    } else {
      o.push(`<rect x="${f1(bx0)}" y="3" width="${f1(bx1 - bx0)}" height="${f1(hgt - 6)}" rx=".6" fill="url(#rkf-hex)"/>`);
    }
    return o.join('');
  }
  if (k === 'ups') {
    // USV: Display, Tasten, Lüftungsschlitze über die Breite
    const dw = 34;
    o.push(plate(x0, 2.3, pw, name));
    o.push(`<rect x="${f1(x0 + pw + 6)}" y="${f1(mid - 6)}" width="${dw}" height="12" rx=".9" fill="url(#rkf-lcd)" stroke="#000" stroke-width=".4"/>`
      + `<text x="${f1(x0 + pw + 6 + dw / 2)}" y="${f1(mid - 1)}" class="rkf-lcd" text-anchor="middle">${esc(it.power_w ? `${it.power_w} W` : 'ONLINE')}</text>`
      + `<rect x="${f1(x0 + pw + 9)}" y="${f1(mid + 2)}" width="${f1(dw - 6)}" height="1.6" fill="#7fc47f" fill-opacity=".35"/><rect x="${f1(x0 + pw + 9)}" y="${f1(mid + 2)}" width="${f1((dw - 6) * .72)}" height="1.6" fill="#7fc47f" fill-opacity=".8"/>`);
    const bx = x0 + pw + dw + 10;
    for (let i = 0; i < 4; i++) o.push(`<rect x="${f1(bx + i * 6)}" y="${f1(mid - 2)}" width="4.4" height="4" rx="1.2" fill="#15181b" stroke="#80868d" stroke-width=".4"/>`);
    o.push(led(bx + 2.2, mid - 5, '#7fc47f', .7), led(bx + 8.2, mid - 5, '#3a3f45', .7));
    const vx = bx + 28;
    o.push(`<rect x="${f1(vx)}" y="3" width="${f1(x1 - vx - 12)}" height="${f1(hgt - 6)}" fill="url(#rkf-slots)"/>`, button(x1 - 6, mid, 2.6, '#7fc47f'));
    return o.join('');
  }
  if (k === 'pdu') {
    // PDU waagrecht: Schuko-Steckdosen (EU) mit Schalter
    const n = Math.max(2, Math.min(Number(it.ports) || 8, 12));
    const r = Math.min(7.2, (hgt - 4) / 2);
    const room = x1 - x0 - 22;
    const step = room / n;
    o.push(`<rect x="${f1(x0)}" y="${f1(mid - 4)}" width="10" height="8" rx="1" fill="#2a1f1f" stroke="#80868d" stroke-width=".4"/><rect x="${f1(x0 + 1.5)}" y="${f1(mid - 2.6)}" width="7" height="5.2" rx=".6" fill="#b65b52" fill-opacity=".8"/>`);
    for (let i = 0; i < n; i++) {
      const cx = x0 + 18 + step * (i + .5), pe = pmOf(it)[`p${i + 1}`];
      o.push(`<g data-port="p${i + 1}"><title>${tipOf(`Dose ${i + 1}`, pe)}</title><circle cx="${f1(cx)}" cy="${f1(mid)}" r="${f1(r)}" fill="#141517" stroke="#4a4f56" stroke-width=".45"/><circle cx="${f1(cx)}" cy="${f1(mid)}" r="${f1(r * .72)}" fill="#0a0b0c"/>`
        + `<circle cx="${f1(cx - r * .3)}" cy="${f1(mid)}" r=".75" fill="#000" stroke="#2b2e33" stroke-width=".3"/><circle cx="${f1(cx + r * .3)}" cy="${f1(mid)}" r=".75" fill="#000" stroke="#2b2e33" stroke-width=".3"/>`
        + `<rect x="${f1(cx - .9)}" y="${f1(mid - r * .72)}" width="1.8" height="1" fill="#9aa1a8"/><rect x="${f1(cx - .9)}" y="${f1(mid + r * .72 - 1)}" width="1.8" height="1" fill="#9aa1a8"/>`
        + (patched(pe) ? `<rect x="${f1(cx - r * .2)}" y="${f1(mid + r * .5)}" width="${f1(r * .4)}" height="${f1(hgt - mid - r * .5)}" fill="#1b1d20"/><circle cx="${f1(cx)}" cy="${f1(mid)}" r="${f1(r * .8)}" fill="#2f3236" stroke="#6fb59a" stroke-width=".8"/><rect x="${f1(cx - r * .42)}" y="${f1(mid - r * .14)}" width="${f1(r * .84)}" height="${f1(r * .28)}" rx="${f1(r * .1)}" fill="#1f2124"/>` : '') + '</g>');
    }
    return o.join('');
  }
  if (k === 'kvm') {
    // Konsolenschublade: Griff, LEDs, Typenschild
    o.push(plate(x0 + 18, 2.3, pw, name));
    o.push(`<path d="M${f1(x0 + 2)},${f1(mid - 5)} H${f1(x0 + 12)} V${f1(mid + 5)} H${f1(x0 + 2)}" fill="none" stroke="#8a9097" stroke-width="1.4" stroke-linecap="round"/>`);
    o.push(`<path d="M${f1(x1 - 2)},${f1(mid - 5)} H${f1(x1 - 12)} V${f1(mid + 5)} H${f1(x1 - 2)}" fill="none" stroke="#8a9097" stroke-width="1.4" stroke-linecap="round"/>`);
    for (let i = 0; i < 8; i++) o.push(i < 3 ? led(x0 + pw + 30 + i * 5, mid, acc, .65) : ledOff(x0 + pw + 30 + i * 5, mid, .65));
    return o.join('');
  }
  return o.join('');
}

// ---------- Rückseiten (Gerät mit voller Tiefe von der anderen Seite) ----------
function rearFace(it, w, hgt, full, EAR) {
  const k = BODY[it.kind] ? it.kind : 'other';
  const IC = ITEM_COLORS[it.color];
  const [c1, c2, edge] = IC || BODY[k];
  const gid = `rkr-${k}${IC ? `-${it.color}` : ''}`;
  // Fachboden von hinten: nur die Blechkante (oben, bei Winkeln nach oben unten in der HE), kein Kasten
  if (k === 'shelf') {
    const lip = 11 / 44.45 * hgt / Math.max(1, it.u_height || 1), yl = Number(it.up) === 1 ? hgt - lip : 0;
    return `<rect x="0" y="${f1(yl)}" width="${f1(w)}" height="${f1(lip)}" fill="${c2}" stroke="#000" stroke-opacity=".5" stroke-width=".35"/><rect x="0" y="${f1(yl)}" width="${f1(w)}" height="${f1(lip * .35)}" fill="#fff" fill-opacity=".06"/>`;
  }
  const o = [`<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>`];
  const e = full ? EAR : 2.5;
  // Rückseite sitzt etwas zurück: ohne Montagewinkel, mit dunklem Rand
  o.push(`<rect x="${f1(e)}" y=".6" width="${f1(w - e * 2)}" height="${f1(hgt - 1.4)}" rx=".7" fill="url(#${gid})" stroke="${edge}" stroke-width=".4"/>`, `<rect x="${f1(e)}" y=".6" width="${f1(w - e * 2)}" height="${f1(hgt - 1.4)}" rx=".7" fill="url(#rkf-sheen)"/>`);
  const x0 = e + 3, x1 = w - e - 3, mid = hgt / 2;
  const u = Math.max(1, Math.round(hgt / UH));
  if (k === 'patch') {
    // Rückseite Patchfeld: Kabel gebündelt nach rechts und links
    o.push(`<rect x="${f1(x0)}" y="${f1(mid - 3)}" width="${f1(x1 - x0)}" height="6" fill="#0b0c0e" fill-opacity=".8"/>`);
    for (let i = 0; i < 6; i++) o.push(`<path d="M${f1(x0 + 6 + i * ((x1 - x0 - 12) / 5))},${f1(mid)} C${f1(x0 + 6 + i * ((x1 - x0 - 12) / 5))},${f1(hgt + 4)} ${f1(i < 3 ? x0 : x1)},${f1(hgt + 4)} ${f1(i < 3 ? x0 - 2 : x1 + 2)},${f1(hgt)}" fill="none" stroke="#5f88b7" stroke-opacity=".55" stroke-width="1.1"/>`);
    return o.join('');
  }
  if (k === 'blank' || k === 'cable' || k === 'shelf') return o.join('');
  const ph = Math.min(hgt - 3, 18);
  const room = x1 - x0;
  const nPsu = k === 'ups' ? 0 : ((k === 'switch' || k === 'router' || k === 'firewall') && u === 1) || room < 90 ? 1 : 2;
  const psuW = Math.min(46, room * (nPsu === 1 ? .34 : .22));
  let xr = x1;
  for (let i = 0; i < nPsu; i++) { xr -= psuW; o.push(psu(xr, mid - ph / 2, psuW - 1.5, ph)); xr -= 1.5; }
  if (k === 'ups') {
    // Steckdosenleiste C13 und Batterieanschluss
    const n = 8;
    for (let i = 0; i < n; i++) o.push(c14(x0 + 40 + i * 10, mid - 2.7));
    o.push(fan(x1 - 10, mid, Math.min(8, hgt / 2 - 2)), `<rect x="${f1(x0 + 2)}" y="${f1(mid - 5)}" width="24" height="10" rx="1" fill="#2a1f1f" stroke="#80868d" stroke-width=".4"/>`);
    return o.join('');
  }
  if (k === 'server' || k === 'storage' || k === 'other' || k === 'kvm') {
    // E/A: Netzwerk, USB, VGA, PCIe-Slotblenden
    let x = x0 + 2;
    o.push(rj45(x, mid - 5, 6, 5, false, true), rj45(x + 7.2, mid - 5, 6, 5, false, true), rj45(x, mid + 1.5, 6, 5, true, false), usb(x + 7.6, mid + 2.5));
    x += 18;
    o.push(`<path d="M${f1(x)},${f1(mid - 2.4)} H${f1(x + 11)} L${f1(x + 10)},${f1(mid + 2.4)} H${f1(x + 1)} Z" fill="#0b0c0e" stroke="#5f88b7" stroke-opacity=".7" stroke-width=".45"/>`);
    x += 16;
    const slots = Math.max(0, Math.min(8, Math.floor((xr - x - 4) / 9)));
    for (let i = 0; i < slots; i++) o.push(`<rect x="${f1(x + i * 9)}" y="${f1(u > 1 ? 2.5 : 3)}" width="7" height="${f1(hgt - (u > 1 ? 5 : 6))}" rx=".4" fill="#262a2f" stroke="#4d545c" stroke-width=".35"/><rect x="${f1(x + i * 9 + 2.5)}" y="${f1(4.5)}" width="2" height="${f1(hgt - 9)}" fill="url(#rkf-perf)"/>`);
    return o.join('');
  }
  // Switch/Router/Firewall: Lüfter und Management
  const fr = Math.min(7.5, hgt / 2 - 2.5);
  const nf = Math.max(1, Math.min(5, Math.floor((xr - x0 - 14) / (fr * 2 + 3))));
  for (let i = 0; i < nf; i++) o.push(fan(x0 + 12 + fr + i * (fr * 2 + 3), mid, fr));
  o.push(rj45(x0 + 2, mid - 2.5, 6, 5, false, true));
  return o.join('');
}

// Aufkleber mit dem Namen (Rückseite), wie ein Asset-Etikett
export const sticker = (x, y, txt) => {
  const s = String(txt || '').slice(0, 28);
  const w = Math.max(14, s.length * 3.15 + 4.5);
  return `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="6" rx=".6" fill="#dfe3e7" fill-opacity=".92" stroke="#000" stroke-opacity=".3" stroke-width=".25"/><text x="${f1(x + 2)}" y="${f1(y + 4.4)}" class="rkf-stk">${esc(s)}</text>`;
};
// Gerät zeichnen: view = front (eigene Seite) | rear (volle Tiefe, von der anderen Seite gesehen)
// ear: Breite der Montagewinkel (Standard 9; im Rack so breit wie die Schiene, damit sie darauf liegen)
export function deviceFace(it, w, hgt, { view = 'front', full = true, ear = EAR } = {}) {
  const dev = it.show_name === 0 ? { ...it, name: '' } : it;
  let s = view === 'rear' ? rearFace(dev, w, hgt, full, 1) : frontFace(dev, w, hgt, full, ear);
  // helle Farben: dunkle Schrift
  if (LIGHT_COLORS.has(it.color)) s = `<g class="rkf-lt">${s}</g>`;
  return s.replace(/width="-[\d.]+"/g, 'width="0"').replace(/height="-[\d.]+"/g, 'height="0"');
}
export const FACE_CSS = `.rkf-lt .rkf-num,.rkf-lt .rkf-sub,.rkf-lt .rkf-lbl,.rkf-lt .rkf-tiny{fill:#33383e}.rkf-lbl{font-family:Inter,"Segoe UI",Arial,sans-serif;font-weight:600;fill:#e6eaee}.rkf-sub{font-size:6.6px;fill:#b9c0c8}
  .rkf-num{font-family:"JetBrains Mono",Consolas,monospace;font-size:3.2px;fill:#8b939c}.rkf-tiny{font-family:Inter,"Segoe UI",Arial,sans-serif;font-size:3.3px;fill:#9aa2ab}.rkf-stk{font-family:Inter,"Segoe UI",Arial,sans-serif;font-size:4.6px;font-weight:600;fill:#1c2025}.rkf-lcd{font-family:"JetBrains Mono",Consolas,monospace;font-size:5.6px;fill:#9fd09f}`;
