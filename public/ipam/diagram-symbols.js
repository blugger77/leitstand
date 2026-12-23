// Symbolsatz für Netzwerk-Diagramme – eigene Zeichnungen, einheitlich: Kachel 60 × 60, abgerundet,
// gedämpfte Füllung je Gruppe, weiße Linien (Stärke 3, runde Enden). Rückgabe: SVG-Inhalt (ohne <svg>).
const TILE = { net: '#34506f', sec: '#7b4a46', srv: '#4c5a66', ep: '#5d6670' };
const tile = (fill, inner) => `<rect x="0" y="0" width="60" height="60" rx="9" fill="${fill}"/>`
  + `<rect x="0.75" y="0.75" width="58.5" height="58.5" rx="8.4" fill="none" stroke="#ffffff" stroke-opacity=".14" stroke-width="1"/>`
  + `<g fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${inner}</g>`;
// Pfeil von (x1,y1) nach (x2,y2) mit Spitze
const arrow = (x1, y1, x2, y2, s = 5) => {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const p = (d, r) => `${(x2 - s * Math.cos(a + d)).toFixed(1)},${(y2 - s * Math.sin(a + d)).toFixed(1)}`;
  return `<path d="M${x1},${y1} L${x2},${y2} M${p(0.6)} L${x2},${y2} L${p(-0.6)}"/>`;
};

export const SYMBOLS = {
  // Router / Provider-CPE: vier Pfeile, oben/unten zur Mitte, links/rechts nach außen
  router: {
    group: 'net',
    svg: () => tile(TILE.net, arrow(30, 8, 30, 24) + arrow(30, 52, 30, 36) + arrow(25, 30, 9, 30) + arrow(35, 30, 51, 30))
  },
  // Firewall: Mauer aus versetzten Steinen
  firewall: {
    group: 'sec',
    svg: () => tile(TILE.sec, '<path d="M10,16 H50 V44 H10 Z M10,25.3 H50 M10,34.6 H50 M23,16 V25.3 M37,16 V25.3 M16,25.3 V34.6 M30,25.3 V34.6 M44,25.3 V34.6 M23,34.6 V44 M37,34.6 V44"/>')
  },
  // Switch (Layer 2): vier Pfeile in zwei Richtungen
  switch: {
    group: 'net',
    svg: () => tile(TILE.net, arrow(12, 19, 48, 19) + arrow(48, 27, 12, 27) + arrow(12, 35, 48, 35) + arrow(48, 43, 12, 43))
  },
  // Core-Switch (Layer 3): vier Pfeile aus einem Routing-Kern nach außen
  core: {
    group: 'net',
    svg: () => tile(TILE.net, '<circle cx="30" cy="30" r="6"/>' + arrow(25, 25, 13, 13) + arrow(35, 25, 47, 13) + arrow(25, 35, 13, 47) + arrow(35, 35, 47, 47))
  },
  // Out-of-Band-Konsole: Eingabeaufforderung
  console: {
    group: 'srv',
    svg: () => tile(TILE.srv, '<path d="M12,16 H48 V44 H12 Z"/><path d="M18,25 L24,30 L18,35"/><path d="M28,36 H38"/>')
  },
  // Access Point: Sendewellen über einem Punkt
  ap: {
    group: 'net',
    svg: () => tile(TILE.net, '<path d="M17,28 A16,16 0 0 1 43,28"/><path d="M22,33 A9,9 0 0 1 38,33"/><path d="M14,46 H46"/>') + '<circle cx="30" cy="39" r="3.2" fill="#ffffff"/>'
  },
  // Server: zwei Einschübe
  server: {
    group: 'srv',
    svg: () => tile(TILE.srv, '<rect x="14" y="13" width="32" height="14" rx="2.5"/><rect x="14" y="33" width="32" height="14" rx="2.5"/><path d="M20,20 H30 M20,40 H30"/>')
      + '<circle cx="40" cy="20" r="2" fill="#ffffff"/><circle cx="40" cy="40" r="2" fill="#ffffff"/>'
  }
};

// Namen für die Legende (Übersetzung macht der Aufrufer)
export const SYMBOL_NAMES = { router: 'Router / Provider-CPE', firewall: 'Firewall', switch: 'Switch (L2)', core: 'Core-Switch (L3)', console: 'Out-of-Band-Konsole', ap: 'Access Point', server: 'Server' };
