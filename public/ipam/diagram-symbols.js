// Symbolsatz für Netzwerk-Diagramme – eigene Zeichnungen in einheitlichem Stil:
// Kachel 64 × 64 mit sanftem Verlauf, Lichtkante oben, feiner Kontur; Symbol in Weiß mit hellblauen Akzenten.
// Farbgruppe je Gerätegruppe (Netz, Sicherheit, Server, Endgeräte, Provider). Rückgabe: SVG-Inhalt ohne <svg>.
// SYMBOL_DEFS gehört einmal in die <defs> des Diagramms.
const G = {
  net: ['#46688f', '#2b4566'],
  sec: ['#9a5d57', '#673b37'],
  srv: ['#5c6b79', '#3a4652'],
  ep: ['#66717d', '#454e58'],
  wan: ['#557567', '#354c42']
};
export const SYMBOL_DEFS = Object.entries(G).map(([k, [a, b]]) => `<linearGradient id="dgs-${k}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`).join('')
  + '<linearGradient id="dgs-hl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity=".22"/><stop offset=".45" stop-color="#ffffff" stop-opacity="0"/></linearGradient>';

const W = '#ffffff';
const A = '#a9cdee'; // Akzent
const tile = (grp, inner) => '<rect x="1" y="2" width="62" height="62" rx="10" fill="#000" opacity=".18"/>'
  + `<rect x="0" y="0" width="64" height="62" rx="10" fill="url(#dgs-${grp})"/>`
  + '<rect x="0" y="0" width="64" height="62" rx="10" fill="url(#dgs-hl)"/>'
  + '<rect x=".6" y=".6" width="62.8" height="60.8" rx="9.5" fill="none" stroke="#ffffff" stroke-opacity=".18" stroke-width="1.2"/>'
  + `<g fill="none" stroke="${W}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${inner}</g>`;
const arrow = (x1, y1, x2, y2, s = 5, c = W) => {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const p = d => `${(x2 - s * Math.cos(a + d)).toFixed(1)},${(y2 - s * Math.sin(a + d)).toFixed(1)}`;
  return `<path d="M${x1},${y1} L${x2},${y2}" stroke="${c}"/><path d="M${p(0.55)} L${x2},${y2} L${p(-0.55)}" stroke="${c}"/>`;
};
// Port-Leiste unten: kleine Buchsen
const ports = (n, y = 50, x0 = 12, w = 40) => {
  const step = w / n; let s = '';
  for (let i = 0; i < n; i++) s += `<rect x="${(x0 + i * step + 0.8).toFixed(1)}" y="${y}" width="${(step - 1.6).toFixed(1)}" height="4" rx=".8" fill="${W}" fill-opacity=".85" stroke="none"/>`;
  return s;
};
const led = (x, y, c = '#9be29b') => `<circle cx="${x}" cy="${y}" r="1.4" fill="${c}" stroke="none"/>`;

export const SYMBOLS = {
  router: { group: 'net', svg: () => tile('net',
    `<circle cx="32" cy="27" r="17" stroke="${A}" stroke-width="1.6"/>`
    + arrow(32, 11, 32, 22) + arrow(32, 43, 32, 32) + arrow(27, 27, 14, 27) + arrow(37, 27, 50, 27) + ports(4, 50, 18, 28)) },
  firewall: { group: 'sec', svg: () => tile('sec',
    '<path d="M12,12 H52 V44 H12 Z"/><path d="M12,22.7 H52 M12,33.3 H52 M22,12 V22.7 M34,12 V22.7 M46,12 V22.7 M16,22.7 V33.3 M28,22.7 V33.3 M40,22.7 V33.3 M22,33.3 V44 M34,33.3 V44 M46,33.3 V44" stroke-width="1.8"/>'
    + ports(4, 50, 18, 28)) },
  switch: { group: 'net', svg: () => tile('net',
    arrow(14, 14, 48, 14, 4.5) + arrow(50, 22, 16, 22, 4.5, A) + arrow(14, 30, 48, 30, 4.5) + arrow(50, 38, 16, 38, 4.5, A) + ports(8, 48)) },
  core: { group: 'net', svg: () => tile('net',
    `<circle cx="32" cy="27" r="7.5" stroke="${A}"/>` + arrow(26, 21, 14, 9, 4.5) + arrow(38, 21, 50, 9, 4.5) + arrow(26, 33, 14, 45, 4.5) + arrow(38, 33, 50, 45, 4.5)
    + `<text x="32" y="30" font-size="8" font-weight="700" fill="${W}" stroke="none" text-anchor="middle" font-family="Arial,sans-serif">L3</text>` + ports(8, 51)) },
  lb: { group: 'net', svg: () => tile('net',
    `<circle cx="15" cy="28" r="4" fill="${W}" stroke="none"/>` + '<path d="M19,28 H27"/>' + arrow(27, 28, 47, 13, 4.5, A) + arrow(27, 28, 48, 28, 4.5) + arrow(27, 28, 47, 43, 4.5, A) + ports(4, 51, 18, 28)) },
  wlc: { group: 'net', svg: () => tile('net',
    '<rect x="12" y="29" width="40" height="14" rx="2.5"/>' + `<path d="M21,21 A15,15 0 0 1 43,21" stroke="${A}"/><path d="M25.5,25.5 A8.5,8.5 0 0 1 38.5,25.5" stroke="${A}"/>` + led(18, 36) + led(23, 36, A) + '<path d="M30,36 H46" stroke-width="1.8"/>' + ports(6, 50)) },
  ap: { group: 'net', svg: () => tile('net',
    `<path d="M15,25 A19,19 0 0 1 49,25" stroke="${A}"/><path d="M21,30.5 A11.5,11.5 0 0 1 43,30.5" stroke="${A}"/>` + '<ellipse cx="32" cy="43" rx="16" ry="5.5"/>' + `<circle cx="32" cy="35" r="2.6" fill="${W}" stroke="none"/>` + led(32, 43)) },
  server: { group: 'srv', svg: () => tile('srv',
    '<rect x="12" y="9" width="40" height="13" rx="2"/><rect x="12" y="25" width="40" height="13" rx="2"/><rect x="12" y="41" width="40" height="13" rx="2"/>'
    + '<path d="M17,15.5 H33 M17,31.5 H33 M17,47.5 H33" stroke-width="1.8"/>' + led(43, 15.5) + led(43, 31.5) + led(43, 47.5, '#e8c46a') + led(47.5, 15.5, A) + led(47.5, 31.5, A) + led(47.5, 47.5, A)) },
  storage: { group: 'srv', svg: () => tile('srv',
    '<ellipse cx="32" cy="14" rx="17" ry="5"/><path d="M15,14 V45 A17,5 0 0 0 49,45 V14"/>' + `<path d="M15,24.5 A17,5 0 0 0 49,24.5 M15,35 A17,5 0 0 0 49,35" stroke="${A}" stroke-width="1.8"/>` + led(42, 31) + led(42, 41.5)) },
  vmhost: { group: 'srv', svg: () => tile('srv',
    '<rect x="11" y="10" width="42" height="34" rx="3"/>' + `<rect x="15.5" y="14.5" width="15" height="11" rx="1.5" stroke="${A}" stroke-width="1.8"/><rect x="33.5" y="14.5" width="15" height="11" rx="1.5" stroke="${A}" stroke-width="1.8"/><rect x="15.5" y="28.5" width="15" height="11" rx="1.5" stroke="${A}" stroke-width="1.8"/><rect x="33.5" y="28.5" width="15" height="11" rx="1.5" stroke="${A}" stroke-width="1.8"/>` + ports(4, 50, 18, 28)) },
  console: { group: 'srv', svg: () => tile('srv',
    '<rect x="11" y="10" width="42" height="29" rx="3"/><path d="M18,19 L24,24.5 L18,30"/>' + `<path d="M28,31 H38" stroke="${A}"/>` + ports(8, 46, 12, 40) + ports(8, 52, 12, 40)) },
  phone: { group: 'ep', svg: () => tile('ep',
    '<path d="M13,14 c0,-2 2,-3 4,-3 h4 c2,0 3,1 3,3 v34 c0,2 -1,3 -3,3 h-4 c-2,0 -4,-1 -4,-3 z"/>' + '<rect x="28" y="11" width="23" height="40" rx="3"/>' + `<rect x="31.5" y="14.5" width="16" height="9" rx="1" stroke="${A}" stroke-width="1.8"/>`
    + [0, 1, 2].flatMap(r => [0, 1, 2].map(c => `<circle cx="${34.5 + c * 5}" cy="${29.5 + r * 6}" r="1.4" fill="${W}" stroke="none"/>`)).join('')) },
  vc: { group: 'ep', svg: () => tile('ep',
    '<rect x="9" y="13" width="46" height="28" rx="3"/><path d="M26,49 H38 M32,41 V49"/>' + `<circle cx="32" cy="8.5" r="2.2" stroke="${A}" stroke-width="1.6"/>` + `<circle cx="24" cy="24" r="4" stroke="${A}" stroke-width="1.8"/><path d="M17,35 c1,-4 4,-5 7,-5 c3,0 6,1 7,5" stroke="${A}" stroke-width="1.8"/><path d="M37,21 H49 M37,27 H46 M37,33 H49" stroke-width="1.6"/>`) },
  ata: { group: 'ep', svg: () => tile('ep',
    '<rect x="10" y="20" width="44" height="18" rx="3"/>' + led(16, 26) + led(21, 26, A) + `<rect x="34" y="25" width="6.5" height="6.5" rx="1" stroke="${A}" stroke-width="1.6"/><rect x="43" y="25" width="6.5" height="6.5" rx="1" stroke="${A}" stroke-width="1.6"/>`
    + '<path d="M16,48 c4,-6 10,-6 14,0" stroke-width="2"/><path d="M13.5,49 H18.5 M27.5,49 H32.5" stroke-width="3"/>') },
  pc: { group: 'ep', svg: () => tile('ep',
    '<rect x="10" y="10" width="44" height="31" rx="3"/>' + `<rect x="14" y="14" width="36" height="23" rx="1.5" stroke="${A}" stroke-width="1.6"/>` + '<path d="M25,49 H39 M32,41 V49"/>') },
  printer: { group: 'ep', svg: () => tile('ep',
    '<rect x="18" y="9" width="28" height="12" rx="1.5"/><rect x="10" y="21" width="44" height="20" rx="3"/><rect x="18" y="35" width="28" height="15" rx="1.5"/>' + `<path d="M22,41 H42 M22,45.5 H36" stroke="${A}" stroke-width="1.6"/>` + led(47, 27)) },
  camera: { group: 'ep', svg: () => tile('ep',
    '<path d="M9,19 L44,13 L48,30 L13,36 Z"/>' + `<circle cx="41.5" cy="25" r="3.3" stroke="${A}" stroke-width="1.8"/>` + '<path d="M26,35 L28,45 H17 M17,40 V50"/>') },
  cloud: { group: 'wan', svg: () => tile('wan',
    '<path d="M19,41 h27 a9,9 0 0 0 0,-18 a12,12 0 0 0 -23,-3 a10,10 0 0 0 -4,21 z"/>' + `<path d="M24,33 H42" stroke="${A}" stroke-width="1.8"/>`) },
  internet: { group: 'wan', svg: () => tile('wan',
    '<circle cx="32" cy="29" r="18"/>' + `<ellipse cx="32" cy="29" rx="8" ry="18" stroke="${A}" stroke-width="1.8"/><path d="M14,29 H50 M17,20 H47 M17,38 H47" stroke="${A}" stroke-width="1.6"/>`) },
  cpe: { group: 'wan', svg: () => tile('wan',
    '<rect x="10" y="24" width="44" height="16" rx="3"/>' + `<path d="M20,24 V12 M44,24 V12" stroke="${A}"/>` + led(17, 32) + led(22, 32) + led(27, 32, A) + ports(4, 46, 30, 20)) }
};

// Namen und Gruppen für Palette und Legende (Übersetzung macht der Aufrufer)
export const SYMBOL_NAMES = {
  router: 'Router', firewall: 'Firewall', switch: 'Switch (L2)', core: 'Core-Switch (L3)', lb: 'Loadbalancer', wlc: 'WLAN-Controller', ap: 'Access Point',
  server: 'Server', storage: 'Storage', vmhost: 'Virtualisierungs-Host', console: 'Out-of-Band-Konsole',
  phone: 'IP-Telefon', vc: 'Videokonferenz', ata: 'Analog-Adapter (ATA)', pc: 'Arbeitsplatz', printer: 'Drucker', camera: 'Kamera',
  cloud: 'Cloud', internet: 'Internet', cpe: 'Provider-CPE'
};
export const SYMBOL_GROUPS = [
  ['Netz', ['router', 'core', 'switch', 'firewall', 'lb', 'wlc', 'ap']],
  ['Server', ['server', 'storage', 'vmhost', 'console']],
  ['Endgeräte', ['phone', 'vc', 'ata', 'pc', 'printer', 'camera']],
  ['Provider', ['cpe', 'internet', 'cloud']]
];
