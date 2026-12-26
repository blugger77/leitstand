// Hersteller-Katalog für die Rack-Doku: Geräte mit Maßen, Daten und Anordnung der Front/Rückseite laut Datenblatt.
// Gezeichnet im Stil der Rack-Doku (kein Nachbau von Fotos oder Logos): Lage, Anzahl und Gruppen der Anschlüsse stimmen.
// Positionen als Anteil der Gehäusefront (x, w: Breite; y, h: Höhe), Ursprung links oben.
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const f1 = v => (Math.round(v * 10) / 10).toString();

export const CATALOG = {
  'ubnt-usw-pro-max-16-poe': {
    vendor: 'Ubiquiti', series: 'UniFi', model: 'Pro Max 16 PoE', sku: 'USW-Pro-Max-16-PoE', kind: 'switch',
    // liegt frei im Rack; Rackmount-Kit (Winkel an den Schienen, 1 HE) optional
    u: 1, width_mm: 325.1, height_mm: 43.7, depth_mm: 160, weight_kg: 2.1, power_w: 210, poe_w: 180, ports: 18, body: 'silver', stand: true, rackmount: 'optional',
    info: '12× GbE PoE+, 4× 2,5 GbE PoE++, 2× 10G SFP+ · 180 W PoE · Layer 3 · lüfterlos · externes Netzteil 54 V/210 W',
    front: [
      // Etherlighting-Leisten über den Portgruppen
      { t: 'light', x: .111, y: .06, w: .2, h: .035 }, { t: 'light', x: .321, y: .06, w: .199, h: .035 },
      { t: 'light', x: .529, y: .06, w: .199, h: .035 }, { t: 'light', x: .738, y: .06, w: .198, h: .035 },
      { t: 'screen', x: .0156, y: .229, w: .071, h: .525 },
      { t: 'label', x: .0156, y: .88, w: .075 },
      { t: 'rj45', x: .111, y: .4, w: .358, h: .3, n: 8, start: 1, poe: '+' },
      { t: 'rj45', x: .474, y: .4, w: .355, h: .3, n: 8, start: 9, poe: '+', poe2: { from: 13, mark: '++' } },
      { t: 'text', x: .74, y: .985, label: '2.5G' },
      { t: 'sfp', x: .841, y: .47, w: .095, h: .23, n: 2, start: 17, led: true },
      { t: 'text', x: .888, y: .985, label: '10G' },
      { t: 'reset', x: .956, y: .88 }
    ],
    rear: [
      { t: 'dc', x: .145, y: .5, label: '54V ⎓ 3.9A' },
      { t: 'screw', x: .03, y: .83 }, { t: 'screw', x: .5, y: .83 }, { t: 'screw', x: .968, y: .83 }
    ]
  },
  'ubnt-unvr-instant': {
    vendor: 'Ubiquiti', series: 'UniFi Protect', model: 'UNVR Instant', sku: 'UNVR-Instant', kind: 'storage', stand: true,
    u: 2, width_mm: 220, height_mm: 47, depth_mm: 220, weight_kg: 1.04, ports: 7, body: 'white',
    info: 'NVR · 1× GbE-Uplink, 6× GbE PoE, HDMI · 1× 3,5"-Schacht · 220 × 220 × 47 mm · zum Aufstellen',
    front: [
      { t: 'rj45', x: .06, y: .34, w: .53, h: .34, n: 7, start: 1, gap: [1] },
      { t: 'hdmi', x: .63, y: .4, w: .085, h: .22 },
      { t: 'led', x: .9, y: .5, color: '#7fa5ca' },
      { t: 'label', x: .06, y: .9, w: .3 }
    ]
  },
  'synology-ds920plus': {
    vendor: 'Synology', series: 'DiskStation', model: 'DS920+', sku: 'DS920+', kind: 'storage', stand: true,
    u: 4, width_mm: 199, height_mm: 166, depth_mm: 223, weight_kg: 2.24, power_w: 100, ports: 2, body: 'black',
    info: 'NAS · 4 Schächte 3,5"/2,5" · 2× 1GbE, 2× USB 3.0, eSATA · 166 × 199 × 223 mm (H × B × T) · zum Aufstellen',
    front: [
      { t: 'bezel', x: .125, y: .06, w: .63, h: .84 },
      { t: 'bays', xs: [.153, .313, .473, .632], w: .144, y: .095, h: .757 },
      { t: 'leds', x: .975, y: .2, dy: .063, items: ['STATUS', 'DISK 1', 'DISK 2', 'DISK 3', 'DISK 4'] },
      { t: 'usb', x: .9, y: .7 },
      { t: 'power', x: .91, y: .905 },
      { t: 'label', x: .82, y: .985, w: .17 }
    ],
    rear: [
      { t: 'fan', x: .08, y: .07, w: .4, h: .5 }, { t: 'fan', x: .52, y: .07, w: .4, h: .5 },
      { t: 'rj45', x: .3, y: .7, w: .24, h: .11, n: 2, start: 1, labels: ['LAN 1', 'LAN 2'] },
      { t: 'usb', x: .62, y: .69 }, { t: 'text', x: .7, y: .87, label: 'eSATA' }, { t: 'bezel', x: .66, y: .7, w: .08, h: .05 },
      { t: 'dc', x: .84, y: .76, label: 'DC IN' }, { t: 'reset', x: .14, y: .76 }, { t: 'screw', x: .05, y: .95 }, { t: 'screw', x: .95, y: .95 }
    ]
  },
  'synology-ds720plus': {
    vendor: 'Synology', series: 'DiskStation', model: 'DS720+', sku: 'DS720+', kind: 'storage', stand: true,
    u: 4, width_mm: 106, height_mm: 166, depth_mm: 223, weight_kg: 1.51, power_w: 65, ports: 2, body: 'black',
    info: 'NAS · 2 Schächte 3,5"/2,5" · 2× 1GbE, 2× USB 3.0, eSATA · 166 × 106 × 223 mm (H × B × T) · zum Aufstellen',
    front: [
      { t: 'bezel', x: .24, y: .06, w: .57, h: .84 },
      { t: 'bays', xs: [.276, .521], w: .225, y: .096, h: .77 },
      { t: 'leds', x: .955, y: .19, dy: .065, items: ['STATUS', 'DISK 1', 'DISK 2'] },
      { t: 'usb', x: .865, y: .74 },
      { t: 'power', x: .865, y: .928 },
      { t: 'label', x: .66, y: .985, w: .3 }
    ],
    rear: [
      { t: 'fan', x: .1, y: .07, w: .8, h: .5 },
      { t: 'rj45', x: .12, y: .7, w: .46, h: .11, n: 2, start: 1, labels: ['LAN 1', 'LAN 2'] },
      { t: 'usb', x: .7, y: .69 }, { t: 'dc', x: .78, y: .87, label: 'DC IN', labelPos: 'above' }, { t: 'reset', x: .14, y: .88 }
    ]
  },
  'generic-minipc-eth6': {
    vendor: 'Allgemein', series: 'Mini-PC', model: 'Mini-PC lüfterlos, 6 × LAN (ETH0–ETH5)', sku: 'Mini-PC 6× ETH', kind: 'server', stand: true,
    u: 2, width_mm: 150, height_mm: 58, depth_mm: 140, weight_kg: 1.2, power_w: 36, ports: 6, body: 'black',
    info: 'Lüfterloser Mini-PC (Firewall/Router) · 6× RJ45 · 12-V-Hohlstecker · Kühlrippen oben',
    front: [
      { t: 'fins', x: .02, y: 0, w: .96, h: .36 },
      { t: 'led', x: .1, y: .58, color: '#c0817a' }, { t: 'led', x: .1, y: .7, color: '#7fc47f' },
      { t: 'rj45', x: .143, y: .55, w: .602, h: .22, n: 6, start: 0, labels: ['ETH5', 'ETH4', 'ETH3', 'ETH2', 'ETH1', 'ETH0'], labelPos: 'above' },
      { t: 'dc', x: .84, y: .68, label: 'DC-12V', labelPos: 'above' },
      { t: 'screw', x: .04, y: .9 }, { t: 'screw', x: .96, y: .9 }
    ]
  },
  'generic-minipc-lan6': {
    vendor: 'Allgemein', series: 'Mini-PC', model: 'Mini-PC lüfterlos, 6 × LAN (LAN1–LAN6)', sku: 'Mini-PC 6× LAN', kind: 'server', stand: true,
    u: 2, width_mm: 148, height_mm: 48, depth_mm: 140, weight_kg: 1.1, power_w: 36, ports: 6, body: 'black',
    info: 'Lüfterloser Mini-PC (Firewall/Router) · 6× RJ45 · Hohlstecker DC',
    front: [
      { t: 'rj45', x: .105, y: .36, w: .662, h: .28, n: 6, start: 1, labels: ['LAN1', 'LAN2', 'LAN3', 'LAN4', 'LAN5', 'LAN6'], labelPos: 'below' },
      { t: 'led', x: .81, y: .57, color: '#c0817a' },
      { t: 'dc', x: .89, y: .55, label: 'DC', labelPos: 'below' }
    ]
  },
  'generic-modem-white': {
    vendor: 'Allgemein', series: 'Modem', model: 'Modem / Router (weiß, zum Aufstellen)', sku: 'Modem weiß', kind: 'router', stand: true,
    u: 1, width_mm: 155, height_mm: 30, depth_mm: 150, weight_kg: .5, power_w: 15, ports: 0, body: 'white',
    info: 'Provider-Modem bzw. -Router · zum Aufstellen · Statusleuchten vorne',
    front: [
      { t: 'led', x: .28, y: .3, color: '#c9d86a' }, { t: 'led', x: .32, y: .3, color: '#c9d86a' }, { t: 'led', x: .36, y: .3, color: '#c9d86a' },
      { t: 'label', x: .28, y: .72, w: .45 }
    ]
  },
  'generic-patch-24-c6a-grey': {
    vendor: 'Allgemein', series: 'Patchfeld', model: 'Patchfeld 24 × RJ45 CAT.6A, 1 HE, hellgrau', sku: 'Patchfeld 24 CAT.6A', kind: 'patch',
    u: 1, width_mm: 445, depth_mm: 120, weight_kg: 1.2, ports: 24, body: 'grey', patch: true,
    info: '24 Keystone-Ports in 3 Gruppen zu 8 · CAT.6A · Belegung je Port eintragbar',
    front: [
      { t: 'rj45', x: .072, y: .36, w: .279, h: .34, n: 8, start: 1, keystone: true },
      { t: 'rj45', x: .362, y: .36, w: .28, h: .34, n: 8, start: 9, keystone: true },
      { t: 'rj45', x: .653, y: .36, w: .275, h: .34, n: 8, start: 17, keystone: true },
      { t: 'text', x: .965, y: .6, label: 'CAT.6A', size: 3 },
      { t: 'label', x: .012, y: .2, w: .055 }
    ]
  },
  'generic-cable-hooks-4': {
    vendor: 'Allgemein', series: 'Kabelführung', model: 'Kabelführung 1 HE mit 4 Bügeln', sku: 'Kabelführung 4 Bügel', kind: 'cable',
    u: 1, width_mm: 445, depth_mm: 60, weight_kg: .6, ports: 0, body: 'grey',
    info: 'Rangierpanel mit 4 Kabelbügeln',
    front: [{ t: 'hook', x: .03, w: .11 }, { t: 'hook', x: .35, w: .04 }, { t: 'hook', x: .64, w: .04 }, { t: 'hook', x: .86, w: .11 }]
  },
  'digitus-pdu-8-schuko-switch': {
    vendor: 'DIGITUS', series: 'Steckdosenleiste', model: '19" Steckdosenleiste 8 × Schutzkontakt, 1 HE, Schalter', sku: 'DIGITUS 8× Schuko Schalter', kind: 'pdu',
    u: 1, width_mm: 445, depth_mm: 45, weight_kg: 1, power_w: 0, ports: 8, body: 'alu',
    info: 'Aluminiumprofil · beleuchteter Netzschalter · 8 Schutzkontaktdosen, schräg (45°), alle schaltbar · 16 A · 2 m Zuleitung',
    front: [
      { t: 'cap', x: 0, w: .045 },
      { t: 'rocker', x: .058, y: .2, w: .09, h: .6 },
      { t: 'led', x: .172, y: .28, color: '#7fc47f' },
      { t: 'fuse', x: .172, y: .68 },
      { t: 'schuko', x: .2, w: .76, y: .5, n: 8, rot: 45 },
      { t: 'cap', x: .965, w: .035 }
    ]
  },
  'digitus-dn-95401': {
    vendor: 'DIGITUS', series: 'Steckdosenleiste', model: '19" Steckdosenleiste 8 × Schutzkontakt, 1 HE (DN-95401)', sku: 'DN-95401', kind: 'pdu',
    u: 1, width_mm: 445, depth_mm: 45, weight_kg: 1, power_w: 0, ports: 8, body: 'alu',
    info: 'Aluminiumprofil · 8 Schutzkontaktdosen 16 A, 4000 W, 250 VAC · Dosen gedreht · ohne Schalter',
    front: [
      { t: 'cap', x: 0, w: .045 },
      { t: 'schuko', x: .07, w: .89, y: .5, n: 8, rot: 35 },
      { t: 'cap', x: .965, w: .035 }
    ]
  },
  'generic-pdu-7-switch': {
    vendor: 'Allgemein', series: 'Steckdosenleiste', model: 'Steckdosenleiste 19" 1 HE, 7 × Schuko, Schalter', sku: 'PDU 7× Schuko', kind: 'pdu',
    u: 1, width_mm: 445, depth_mm: 50, weight_kg: 1, ports: 7, body: 'alu',
    info: 'Aluprofil · beleuchteter Wippschalter · Sicherung · 7 Schuko-Steckdosen',
    front: [
      { t: 'rocker', x: .05, y: .2, w: .065, h: .6 },
      { t: 'led', x: .135, y: .25, color: '#7fc47f' },
      { t: 'fuse', x: .135, y: .62 },
      { t: 'schuko', x: .18, w: .8, y: .5, n: 7 }
    ]
  }
};

// Gehäusefarben
const BODY = {
  silver: { a: '#9a9ea3', b: '#80848a', edge: '#62676d', text: '#22262a', jack: '#34383d', jackIn: '#0c0e10', frame: '#c4c8cc' },
  black: { a: '#2c3138', b: '#1f2328', edge: '#3b424b', text: '#c9ced5', jack: '#121417', jackIn: '#050607', frame: '#4b525a' },
  white: { a: '#dcdedb', b: '#c6c9c5', edge: '#9ea2a5', text: '#3f454c', jack: '#3a3e43', jackIn: '#0f1113', frame: '#c9ccce' },
  grey: { a: '#c9cac3', b: '#b4b6af', edge: '#8f928c', text: '#33383e', jack: '#2b2e31', jackIn: '#0c0e10', frame: '#a9ada8' },
  midgrey: { a: '#a7abae', b: '#8f9397', edge: '#6c7074', text: '#2b2f34', jack: '#2b2e31', jackIn: '#0c0e10', frame: '#7d8185' },
  anthracite: { a: '#3b3f44', b: '#2c3034', edge: '#1c1f22', text: '#c9ced5', jack: '#121417', jackIn: '#050607', frame: '#4b5056' },
  alu: { a: '#c9cdd1', b: '#9da2a8', edge: '#6f747a', text: '#2b2f34', jack: '#141517', jackIn: '#050607', frame: '#55595e' }
};
const screw = (x, y, r = 1.5) => `<circle cx="${f1(x)}" cy="${f1(y)}" r="${r}" fill="#8a9097" stroke="#2a2d31" stroke-width=".35"/><path d="M${f1(x - r * .6)},${f1(y)} H${f1(x + r * .6)} M${f1(x)},${f1(y - r * .6)} V${f1(y + r * .6)}" stroke="#3a3e44" stroke-width=".45"/>`;

// Front oder Rückseite eines Katalog-Geräts. w/hgt: ganze Fläche im Rack (bei Montage auf den Schienen inkl. Winkel),
// ear: Breite der Winkel auf den Schienen; opening: Breite der 19"-Öffnung in px (für den Maßstab)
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
export const portMapOf = it => { try { return typeof it.port_map === 'string' ? JSON.parse(it.port_map || '{}') : it.port_map || {}; } catch { return {}; } };
// gesteckter RJ45-Stecker von vorne: Knickschutz in Kabelfarbe genau in der Portöffnung, Kabel mittig, Lichtkante
const boot = (x, y, w, h, col = '#4f8f78') => {
  const r = Math.min(w, h);
  return `<rect x="${f1(x + .15)}" y="${f1(y + .1)}" width="${f1(w - .3)}" height="${f1(h - .2)}" rx="${f1(r * .12)}" fill="${col}" stroke="#000" stroke-opacity=".45" stroke-width=".25"/>`
    + `<rect x="${f1(x + .15)}" y="${f1(y + .1)}" width="${f1(w - .3)}" height="${f1((h - .2) * .4)}" rx="${f1(r * .12)}" fill="#fff" fill-opacity=".16"/>`
    + `<circle cx="${f1(x + w / 2)}" cy="${f1(y + h * .56)}" r="${f1(r * .26)}" fill="#000" fill-opacity=".32"/><circle cx="${f1(x + w / 2)}" cy="${f1(y + h * .56)}" r="${f1(r * .17)}" fill="${col}" stroke="#fff" stroke-opacity=".18" stroke-width=".2"/>`;
};
export function catalogFace(m, it, w, hgt, { view = 'front', ear = 9, onRails = true, opening = 268 } = {}) {
  // Farbe des Einbaus (Patchfeld u. ä.) ersetzt den Gehäusekörper des Katalogs
  const bk = { light: 'grey', grey: 'midgrey', anthracite: 'anthracite', black: 'black' }[it?.color] || (BODY[m.body] ? m.body : 'black');
  const C = BODY[bk];
  const pm = portMapOf(it);
  const o = [];
  const gid = `rkc-${bk}`;
  o.push(`<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.a}"/><stop offset="1" stop-color="${C.b}"/></linearGradient></defs>`);
  // Gehäusebreite im Maßstab der Öffnung (450 mm); schmale Geräte sitzen mittig, Winkel überbrücken bis zur Schiene
  const pxmm = opening / 450;
  // frei stehend: Breite steht schon in w_frac – das Gehäuse füllt die Fläche
  const bw = Number(it.h_mm) > 0 ? w : Math.min(onRails ? w - ear * 2 : w, (m.width_mm || 440) * pxmm);
  const bx = (w - bw) / 2;
  const by = .6, bh = hgt - 1.6;
  if (view === 'front' && onRails) {
    // Montagewinkel: Blech von der Schiene bis zum Gehäuse, je zwei Schrauben in der Schiene, eine ins Gehäuse
    for (const [x0, x1] of [[0, bx + 3], [bx + bw - 3, w]]) {
      o.push(`<rect x="${f1(x0)}" y="${f1(by + 1)}" width="${f1(x1 - x0)}" height="${f1(bh - 2)}" rx=".6" fill="url(#rkf-metal)" stroke="#2a2d31" stroke-width=".35"/>`);
      o.push(`<rect x="${f1(x0)}" y="${f1(by + 1)}" width="${f1(x1 - x0)}" height="${f1(bh - 2)}" rx=".6" fill="url(#rkf-sheen)"/>`);
    }
    const sx = ear >= 14 ? ear - 9 : ear / 2;
    o.push(screw(sx, 5.7), screw(sx, 19.7), screw(w - sx, 5.7), screw(w - sx, 19.7));
    // Langlöcher in beiden Winkeln, gespiegelt (symmetrisch)
    if (bx > ear + 8) for (let x = ear + 4; x < bx - 6; x += 6) for (const xx of [x, w - x - 3]) o.push(`<rect x="${f1(xx)}" y="${f1(hgt / 2 - 3.5)}" width="3" height="7" rx="1.2" fill="#000" fill-opacity=".35"/>`);
  }
  // Schatten, Gehäuse, Glanz
  o.push(`<rect x="${f1(bx + .6)}" y="${f1(by + .8)}" width="${f1(bw)}" height="${f1(bh)}" rx="1" fill="#000" fill-opacity=".35"/>`);
  o.push(`<rect x="${f1(bx)}" y="${f1(by)}" width="${f1(bw)}" height="${f1(bh)}" rx=".9" fill="url(#${gid})" stroke="${C.edge}" stroke-width=".45"/>`, `<rect x="${f1(bx)}" y="${f1(by)}" width="${f1(bw)}" height="${f1(bh)}" rx=".9" fill="url(#rkf-sheen)"/>`);
  o.push(`<path d="M${f1(bx + .5)},${f1(by + bh - .7)} H${f1(bx + bw - .5)}" stroke="#000" stroke-opacity=".25" stroke-width=".6"/>`);
  // von hinten: links und rechts vertauscht
  const X = (fx, fw = 0) => (view === 'rear' ? bx + (1 - fx - fw) * bw : bx + fx * bw);
  const Y = fy => by + fy * bh;
  for (let e of view === 'rear' ? m.rear || [] : m.front || []) {
    if (e.t === 'screen') {
      const x = X(e.x, e.w), y = Y(e.y), ww = e.w * bw, hh = e.h * bh;
      o.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(ww)}" height="${f1(hh)}" rx="1.2" fill="#0b0d10" stroke="#000" stroke-width=".4"/>`
        + `<rect x="${f1(x + .8)}" y="${f1(y + .8)}" width="${f1(ww - 1.6)}" height="${f1(hh - 1.6)}" rx=".8" fill="#111a24"/>`
        + `<circle cx="${f1(x + ww / 2)}" cy="${f1(y + hh / 2)}" r="${f1(Math.min(ww, hh) * .16)}" fill="#cfd6de" fill-opacity=".85"/>`
        + `<path d="M${f1(x + ww / 2)},${f1(y + 1.5)} V${f1(y + hh - 1.5)} M${f1(x + 1.5)},${f1(y + hh / 2)} H${f1(x + ww - 1.5)}" stroke="#2f5d8a" stroke-opacity=".6" stroke-width=".35"/>`
        + [[.22, .22], [.78, .22], [.22, .78], [.78, .78]].map(([a, b]) => `<circle cx="${f1(x + ww * a)}" cy="${f1(y + hh * b)}" r=".9" fill="#5f88b7"/>`).join(''));
    }
    if (e.t === 'label') {
      // Name unter dem Display, auf dessen Breite gekürzt
      const full = it.show_name === 0 ? '' : String(it.name || m.model);
      const max = Math.max(4, Math.floor(((e.w || .1) * bw) / 1.75));
      const name = full.length > max ? `${full.slice(0, max - 1)}…` : full;
      o.push(`<text x="${f1(X(e.x, e.w || 0))}" y="${f1(Y(e.y) + 1.2)}" class="rkc-lbl" style="fill:${C.text}"><title>${esc(full)}</title>${esc(name)}</text>`);
    }
    if (e.t === 'rj45') {
      // Portblock: heller Rahmen, Buchsen mit dunklem Gehäuse, Öffnung mit Rastnase, Kontakte oben, Nummer mit PoE-Kennung darunter
      const x = X(e.x, e.w), y = Y(e.y), ww = e.w * bw, hh = e.h * bh;
      o.push(`<rect x="${f1(x - .7)}" y="${f1(y - .7)}" width="${f1(ww + 1.4)}" height="${f1(hh + 1.4)}" rx=".5" fill="${C.jack}" stroke="${C.frame}" stroke-width=".5"/>`);
      const pw = ww / e.n;
      for (let i = 0; i < e.n; i++) {
        const k = view === 'rear' ? e.n - 1 - i : i;
        const px = x + k * pw + .2 + ((e.gap || []).some(g => k >= g) ? .6 : 0), w0 = pw - .4 - ((e.gap || []).length ? .6 / e.n : 0);
        const ox = px + w0 * .14, oy = y + hh * .16, ow = w0 * .72, oh = hh * .6;
        const nr = e.start + i;
        const key = view === 'rear' ? `r${nr}` : String(nr);
        const mark = e.poe2 && nr >= e.poe2.from ? e.poe2.mark : e.poe || '';
        const pe = pm[key] || null;
        const lbl = e.labels ? e.labels[i] : String(nr);
        const tip = [e.labels ? lbl : `Port ${nr}`, pe?.to, patched(pe) && !pe?.undoc ? '● belegt' : '', linkText(pe), pe?.note].filter(Boolean).join(' · ');
        o.push(`<g data-port="${key}"><title>${esc(tip)}</title>${e.keystone ? `<rect x="${f1(px - .1)}" y="${f1(y - .6)}" width="${f1(w0 + .2)}" height="${f1(hh + 1.2)}" rx=".3" fill="${C.frame}"/>` : ''}<rect x="${f1(px)}" y="${f1(y)}" width="${f1(w0)}" height="${f1(hh)}" rx=".25" fill="${C.jack}" stroke="#000" stroke-opacity=".45" stroke-width=".25"/>`
          + `<path d="M${f1(ox)},${f1(oy)} H${f1(ox + ow)} V${f1(oy + oh)} H${f1(ox + ow * .66)} V${f1(oy + oh + hh * .14)} H${f1(ox + ow * .34)} V${f1(oy + oh)} H${f1(ox)} Z" fill="${C.jackIn}"/>`
          + `<rect x="${f1(ox + ow * .12)}" y="${f1(oy + .35)}" width="${f1(ow * .76)}" height=".45" fill="#b89b5e" fill-opacity=".8"/>`
          + `<path d="M${f1(ox)},${f1(oy)} H${f1(ox + ow)}" stroke="#fff" stroke-opacity=".08" stroke-width=".3"/>`
          + (patched(pe) ? liveWrap(portState(pe), boot(ox, oy, ow, oh + hh * .14, PORT_COL[portState(pe)]) + (portState(pe) === 'live' ? `<circle cx="${f1(px + w0 * .82)}" cy="${f1(y + hh * .09)}" r=".38" fill="#8fd18f"/>` : '')) : '')
          + `<text x="${f1(px + w0 / 2)}" y="${f1(e.labelPos === 'above' ? y - 1.5 : y + hh + 2.9)}" class="rkc-num" style="fill:${C.text}" text-anchor="middle">${esc(lbl)}${mark ? `<tspan class="rkc-poe">ϟ${mark}</tspan>` : ''}</text></g>`);
      }
    }
    if (e.t === 'light') {
      const x = X(e.x, e.w), y = Y(e.y);
      o.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(e.w * bw)}" height="${f1(Math.max(.8, e.h * bh))}" rx=".4" fill="#15181b"/><rect x="${f1(x + .4)}" y="${f1(y + .2)}" width="${f1(e.w * bw - .8)}" height=".35" fill="#6f93bf" fill-opacity=".35"/>`);
    }
    if (e.t === 'text') o.push(`<text x="${f1(X(e.x))}" y="${f1(Y(e.y))}" class="rkc-tiny" style="fill:${C.text}${e.size ? `;font-size:${e.size}px` : ''}" text-anchor="middle">${esc(e.label)}</text>`);
    if (e.t === 'bezel') o.push(`<rect x="${f1(X(e.x, e.w))}" y="${f1(Y(e.y))}" width="${f1(e.w * bw)}" height="${f1(e.h * bh)}" rx="1.4" fill="#000" fill-opacity=".28" stroke="#000" stroke-opacity=".4" stroke-width=".4"/>`);
    if (e.t === 'bays') for (const bx0 of e.xs) {
      // Laufwerkseinschub: Griffplatte mit leichtem Glanz, Schloss unten
      const x = X(bx0, e.w), y = Y(e.y), ww = e.w * bw, hh = e.h * bh;
      o.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(ww)}" height="${f1(hh)}" rx=".8" fill="${C.a}" stroke="#000" stroke-opacity=".55" stroke-width=".35"/><rect x="${f1(x)}" y="${f1(y)}" width="${f1(ww)}" height="${f1(hh)}" rx=".8" fill="url(#rkf-sheen)"/>`
        + `<path d="M${f1(x + .6)},${f1(y + .5)} V${f1(y + hh - .5)}" stroke="#fff" stroke-opacity=".08" stroke-width=".4"/>`
        + `<circle cx="${f1(x + ww / 2)}" cy="${f1(y + hh * .84)}" r="${f1(Math.min(1.1, ww * .09))}" fill="#08090a" stroke="#555b62" stroke-width=".3"/><path d="M${f1(x + ww / 2)},${f1(y + hh * .9)} v1" stroke="#555b62" stroke-width=".3"/>`);
    }
    if (e.t === 'leds') e.items.forEach((l, i) => {
      const x = X(e.x), y = Y(e.y + i * e.dy);
      o.push(`<text x="${f1(x - 1.4)}" y="${f1(y + .6)}" class="rkc-tiny" style="fill:${C.text}" text-anchor="end">${esc(l)}</text><circle cx="${f1(x)}" cy="${f1(y)}" r=".55" fill="#7fc47f"/><circle cx="${f1(x)}" cy="${f1(y)}" r="1.2" fill="#7fc47f" fill-opacity=".18"/>`);
    });
    if (e.t === 'usb') { const x = X(e.x), y = Y(e.y); o.push(`<rect x="${f1(x - 1.1)}" y="${f1(y)}" width="2.2" height="4.4" rx=".3" fill="#0b0c0e" stroke="#7d848c" stroke-width=".3"/><rect x="${f1(x - .4)}" y="${f1(y + .6)}" width=".8" height="3.2" fill="#5f88b7"/>`); }
    if (e.t === 'power') { const x = X(e.x), y = Y(e.y); o.push(`<rect x="${f1(x - 2.2)}" y="${f1(y - 2.2)}" width="4.4" height="4.4" rx=".8" fill="#0b0c0e" stroke="#4d545c" stroke-width=".3"/><circle cx="${f1(x)}" cy="${f1(y)}" r="1.25" fill="none" stroke="#5f9fe0" stroke-width=".45"/><circle cx="${f1(x)}" cy="${f1(y)}" r="2.6" fill="#5f9fe0" fill-opacity=".18"/>`); }
    if (e.t === 'hdmi') { const x = X(e.x, e.w), y = Y(e.y), ww = e.w * bw, hh = e.h * bh; o.push(`<path d="M${f1(x)},${f1(y)} H${f1(x + ww)} V${f1(y + hh * .6)} L${f1(x + ww * .85)},${f1(y + hh)} H${f1(x + ww * .15)} L${f1(x)},${f1(y + hh * .6)} Z" fill="#0b0c0e" stroke="${C.edge}" stroke-width=".3"/>`); }
    if (e.t === 'led') o.push(`<circle cx="${f1(X(e.x))}" cy="${f1(Y(e.y))}" r=".6" fill="${e.color || '#7fc47f'}"/><circle cx="${f1(X(e.x))}" cy="${f1(Y(e.y))}" r="1.3" fill="${e.color || '#7fc47f'}" fill-opacity=".2"/>`);
    if (e.t === 'fins') { const x = X(e.x, e.w), y = Y(e.y), ww = e.w * bw, hh = e.h * bh; for (let fx = x + 1; fx < x + ww - 1; fx += 2.2) o.push(`<rect x="${f1(fx)}" y="${f1(y + .4)}" width="1" height="${f1(hh - .4)}" fill="#000" fill-opacity=".55"/>`); }
    if (e.t === 'rocker') { const x = X(e.x, e.w), y = Y(e.y), ww = e.w * bw, hh = e.h * bh; o.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(ww)}" height="${f1(hh)}" rx=".8" fill="#1a1414" stroke="#80868d" stroke-width=".35"/><rect x="${f1(x + ww * .14)}" y="${f1(y + hh * .14)}" width="${f1(ww * .72)}" height="${f1(hh * .72)}" rx=".5" fill="#b65b52"/><rect x="${f1(x + ww * .14)}" y="${f1(y + hh * .14)}" width="${f1(ww * .72)}" height="${f1(hh * .3)}" rx=".5" fill="#fff" fill-opacity=".18"/>`); }
    if (e.t === 'fuse') o.push(`<circle cx="${f1(X(e.x))}" cy="${f1(Y(e.y))}" r="1.8" fill="#141517" stroke="#80868d" stroke-width=".35"/><circle cx="${f1(X(e.x))}" cy="${f1(Y(e.y))}" r=".7" fill="#2b2e31"/>`);
    if (e.t === 'schuko') {
      // Anzahl der Dosen folgt „Ports“ am Einbau (z. B. 8 statt 7), sonst dem Katalog
      const cnt = Number(it?.ports) >= 1 && Number(it.ports) <= 24 ? Number(it.ports) : e.n;
      e = { ...e, n: cnt };
      const x = X(e.x, e.w), ww = e.w * bw, y = Y(e.y), r = Math.min(bh * .42, ww / e.n * .42);
      o.push(`<rect x="${f1(x)}" y="${f1(by + .8)}" width="${f1(ww)}" height="${f1(bh - 1.6)}" fill="#141517"/>`);
      for (let i = 0; i < e.n; i++) {
        const cx = x + ww / e.n * (i + .5);
        const pe = pm[`p${i + 1}`];
        o.push(`<g data-port="p${i + 1}"><title>${esc([`Dose ${i + 1}`, pe?.to, pe?.note].filter(Boolean).join(' · '))}</title>`);
        // Dose: Kragen, Vertiefung, zwei Buchsen und Schutzkontakte (bei gedrehten Dosen schräg)
        o.push(`<circle cx="${f1(cx)}" cy="${f1(y)}" r="${f1(r)}" fill="#1d1e21" stroke="#3a3c40" stroke-width=".35"/><circle cx="${f1(cx)}" cy="${f1(y)}" r="${f1(r * .7)}" fill="#0a0b0c"/>`
          + `<g transform="rotate(${e.rot || 0} ${f1(cx)} ${f1(y)})"><circle cx="${f1(cx - r * .3)}" cy="${f1(y)}" r=".55" fill="#000" stroke="#2b2e33" stroke-width=".25"/><circle cx="${f1(cx + r * .3)}" cy="${f1(y)}" r=".55" fill="#000" stroke="#2b2e33" stroke-width=".25"/>`
          + `<rect x="${f1(cx - .7)}" y="${f1(y - r * .7)}" width="1.4" height=".8" fill="#9aa1a8"/><rect x="${f1(cx - .7)}" y="${f1(y + r * .7 - .8)}" width="1.4" height=".8" fill="#9aa1a8"/></g>`
          + (patched(pe) ? `<rect x="${f1(cx - r * .2)}" y="${f1(y + r * .5)}" width="${f1(r * .4)}" height="${f1(bh)}" fill="#1b1d20"/><circle cx="${f1(cx)}" cy="${f1(y)}" r="${f1(r * .8)}" fill="#2f3236" stroke="#6fb59a" stroke-width=".8"/><circle cx="${f1(cx)}" cy="${f1(y)}" r="${f1(r * .8)}" fill="url(#rkf-sheen)"/><rect x="${f1(cx - r * .42)}" y="${f1(y - r * .14)}" width="${f1(r * .84)}" height="${f1(r * .28)}" rx="${f1(r * .1)}" fill="#1f2124"/>` : '') + '</g>');
      }
    }
    if (e.t === 'cap') o.push(`<rect x="${f1(X(e.x, e.w))}" y="${f1(by)}" width="${f1(e.w * bw)}" height="${f1(bh)}" rx=".8" fill="#141517"/><rect x="${f1(X(e.x, e.w))}" y="${f1(by)}" width="${f1(e.w * bw)}" height="${f1(bh)}" rx=".8" fill="url(#rkf-sheen)"/>`);
    if (e.t === 'hook') {
      // Kabelbügel: Halter auf dem Blech, Bügel nach vorne (von vorne als U-Form)
      const x = X(e.x, e.w), ww = e.w * bw;
      o.push(`<path d="M${f1(x)},${f1(by + bh * .25)} V${f1(by + bh * .78)} Q${f1(x)},${f1(by + bh * .95)} ${f1(x + 2)},${f1(by + bh * .95)} H${f1(x + ww - 2)} Q${f1(x + ww)},${f1(by + bh * .95)} ${f1(x + ww)},${f1(by + bh * .78)} V${f1(by + bh * .25)}" fill="none" stroke="#1d1f22" stroke-width="1.8" stroke-linecap="round"/>`
        + `<rect x="${f1(x - 1.2)}" y="${f1(by + bh * .12)}" width="2.4" height="${f1(bh * .2)}" rx=".4" fill="#1d1f22"/><rect x="${f1(x + ww - 1.2)}" y="${f1(by + bh * .12)}" width="2.4" height="${f1(bh * .2)}" rx=".4" fill="#1d1f22"/>`);
    }
    if (e.t === 'sfp') {
      const x = X(e.x, e.w), y = Y(e.y), ww = e.w * bw, hh = e.h * bh;
      const cw = ww / e.n;
      for (let i = 0; i < e.n; i++) {
        const cx = x + i * cw + .3, w0 = cw - .6;
        const sk = view === 'rear' ? `r${e.start + i}` : String(e.start + i), se = pm[sk];
        o.push(`<g data-port="${sk}"><title>${esc([`Port ${e.start + i} (SFP)`, se?.to, se?.note].filter(Boolean).join(' · '))}</title><rect x="${f1(cx)}" y="${f1(y)}" width="${f1(w0)}" height="${f1(hh)}" rx=".3" fill="url(#rkf-metal)" stroke="#2a2d31" stroke-width=".35"/><rect x="${f1(cx + .7)}" y="${f1(y + .7)}" width="${f1(w0 - 1.4)}" height="${f1(hh - 1.4)}" fill="#0b0c0e"/>`
          + `<rect x="${f1(cx + w0 * .3)}" y="${f1(y + hh - 1.6)}" width="${f1(w0 * .4)}" height=".6" fill="#6b7178"/>`
          + (e.led ? `<rect x="${f1(cx + w0 / 2 - .7)}" y="${f1(y - 2.6)}" width="1.4" height="1.3" fill="#15181b"/>` : '')
          + (patched(se) ? `<rect x="${f1(cx + .9)}" y="${f1(y + .9)}" width="${f1(w0 - 1.8)}" height="${f1(hh - 1.8)}" rx=".3" fill="#2f6f9f"/><rect x="${f1(cx + w0 * .35)}" y="${f1(y + hh * .35)}" width="${f1(w0 * .3)}" height="${f1(hh * .3)}" rx=".2" fill="#e7c06a" fill-opacity=".9"/>` : '')
          + `<text x="${f1(cx + w0 / 2)}" y="${f1(y + hh + 2.6)}" class="rkc-num" style="fill:${C.text}" text-anchor="middle">${e.start + i}</text></g>`);
      }
    }
    if (e.t === 'bar') {
      const x = X(e.x, e.w), y = Y(e.y), ww = e.w * bw;
      o.push(`<rect x="${f1(x)}" y="${f1(y - .5)}" width="${f1(ww)}" height="1" rx=".4" fill="${C.edge}" fill-opacity=".7"/><text x="${f1(x + ww / 2)}" y="${f1(y + .35)}" class="rkc-tiny" style="fill:${C.a}" text-anchor="middle">${esc(e.label || '')}</text>`);
    }
    if (e.t === 'reset') o.push(`<circle cx="${f1(X(e.x))}" cy="${f1(Y(e.y))}" r=".8" fill="#15181b"/><text x="${f1(X(e.x) + 1.4)}" y="${f1(Y(e.y) + .9)}" class="rkc-tiny" style="fill:${C.text}">RESET</text>`);
    if (e.t === 'dc') {
      const x = X(e.x), y = Y(e.y);
      o.push(`<circle cx="${f1(x)}" cy="${f1(y)}" r="2.6" fill="#0b0c0e" stroke="#555b62" stroke-width=".4"/><circle cx="${f1(x)}" cy="${f1(y)}" r=".8" fill="#9aa1a8"/>`
        + (e.label ? `<text x="${f1(x)}" y="${f1(e.labelPos === 'above' ? y - 3.4 : y + 5.4)}" class="rkc-tiny" style="fill:${C.text}" text-anchor="middle">${esc(e.label)}</text>` : ''));
    }
    if (e.t === 'screw') o.push(screw(X(e.x), Y(e.y), 1.2));
    if (e.t === 'fan') {
      // Lüfter: Gitter mit Ringen und Speichen
      const x = X(e.x, e.w), y = Y(e.y), ww = e.w * bw, hh = e.h * bh, r = Math.min(ww, hh) / 2 - .6, cx = x + ww / 2, cy = y + hh / 2;
      o.push(`<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(r)}" fill="#08090a" stroke="#000" stroke-opacity=".6" stroke-width=".4"/>`
        + [.92, .7, .48].map(k => `<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(r * k)}" fill="none" stroke="${C.edge}" stroke-width=".5"/>`).join('')
        + [0, 45, 90, 135].map(a => `<path d="M${f1(cx - r * .92)},${f1(cy)} H${f1(cx + r * .92)}" stroke="${C.edge}" stroke-width=".45" transform="rotate(${a} ${f1(cx)} ${f1(cy)})"/>`).join('')
        + `<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(r * .2)}" fill="${C.b}"/>`);
    }
  }
  return o.join('').replace(/width="-[\d.]+"/g, 'width="0"');
}
export const CATALOG_CSS = `.rkc-lbl{font-family:Inter,"Segoe UI",Arial,sans-serif;font-size:3px;font-weight:700}.rkc-num{font-family:Inter,"Segoe UI",Arial,sans-serif;font-size:2.4px}
  .rkc-poe{font-size:1.8px}.rkc-tiny{font-family:Inter,"Segoe UI",Arial,sans-serif;font-size:2.1px;font-weight:600}`;

// Rack-Katalog: Schränke von Herstellern (Maße B × H × T außen, Ausbauhöhe in HE). Auswahl füllt den Rack-Dialog aus.
export const RACK_CATALOG = {
  'digitus-soholine-16u-600x450': {
    vendor: 'DIGITUS', series: 'SoHoline', model: 'Wandschrank 16 HE, 600 × 450, Glastür', sku: 'SoHoline 16 HE', u: 16,
    width_mm: 600, height_mm: 816, depth_mm: 450, mount: 'wall', color: 'light',
    info: '19"-Wandschrank · RAL 7035 lichtgrau · Glastür'
  },
  'digitus-dn-19-12u-i-od': {
    vendor: 'DIGITUS', series: 'Wandgehäuse', model: 'Wandgehäuse 12 HE, 600 × 450, IP55', sku: 'DN-19 12U-I-OD', u: 12,
    width_mm: 600, height_mm: 713, depth_mm: 450, mount: 'wall', color: 'light',
    info: 'Stahlblech · lichtgrau · Schutzart IP55'
  },
  'rittal-ax-it-7643350': {
    vendor: 'Rittal', series: 'AX IT', model: 'Wandgehäuse AX IT 12 HE, 600 × 600 × 350', sku: 'AX 7643.350', u: 12,
    width_mm: 600, height_mm: 600, depth_mm: 350, mount: 'wall', color: 'light',
    info: '19"-Profilschienen tiefenvariabel · Einbautiefe 278 mm · Flanschplatte mit Bürstenleiste · bis IP 66'
  },
  'rittal-ax-it-7645350': {
    vendor: 'Rittal', series: 'AX IT', model: 'Wandgehäuse AX IT 15 HE, 600 × 760 × 350', sku: 'AX 7645.350', u: 15,
    width_mm: 600, height_mm: 760, depth_mm: 350, mount: 'wall', color: 'light',
    info: '19"-Profilschienen tiefenvariabel · Flanschplatte mit Bürstenleiste'
  },
  'rittal-vx-it-5309136': {
    vendor: 'Rittal', series: 'VX IT', model: 'VX IT 42 HE, 800 × 2000 × 1000, Sichttür', sku: 'VX 5309.136', u: 42,
    width_mm: 800, height_mm: 2000, depth_mm: 1000, mount: 'floor', color: 'dark',
    info: '19"-Ebene vorne und hinten · Sichttür vorne · IP 55'
  },
  'rittal-vx-it-5330123': {
    vendor: 'Rittal', series: 'VX IT', model: 'VX IT 42 HE, 600 × 2000 × 800', sku: 'VX 5330.123', u: 42,
    width_mm: 600, height_mm: 2000, depth_mm: 800, mount: 'floor', color: 'dark',
    info: 'Aluminium-Sichttür vorne · Stahlblechtür hinten, geteilt · 180°-Scharniere'
  },
  'rittal-tx-cablenet-7888102': {
    vendor: 'Rittal', series: 'TX CableNet', model: 'TX CableNet 42 HE, 800 × 2000 × 1000, belüftete Tür', sku: '7888.102', u: 42,
    width_mm: 800, height_mm: 2000, depth_mm: 1000, mount: 'floor', color: 'light',
    info: 'Netzwerkrack · RAL 7035 · ohne Seitenwände'
  },
  'rittal-ts-it-5509120': {
    vendor: 'Rittal', series: 'TS IT', model: 'TS IT 42 HE, 800 × 2000 × 1000', sku: 'DK 5509.120', u: 42,
    width_mm: 800, height_mm: 2000, depth_mm: 1000, mount: 'floor', color: 'light',
    info: 'Netzwerk-/Serverschrank'
  }
};
