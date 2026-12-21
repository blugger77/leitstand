// Verlauf für alle Balken (oben kräftig, unten durchscheinend) – einmal im Dokument, per CSS „mask“ benutzt
export function ensureBarFade() {
  if (document.getElementById('ls-bar-fade')) return;
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs, ...kids) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); n.append(...kids); return n; };
  const svg = el('svg', { width: 0, height: 0, style: 'position:absolute;width:0;height:0', 'aria-hidden': 'true' },
    el('defs', {},
      el('linearGradient', { id: 'ls-bar-fade-g', x1: 0, y1: 0, x2: 0, y2: 1 },
        el('stop', { offset: '0', 'stop-color': '#fff', 'stop-opacity': '0.95' }),
        el('stop', { offset: '1', 'stop-color': '#fff', 'stop-opacity': '0.3' })),
      el('mask', { id: 'ls-bar-fade', maskContentUnits: 'objectBoundingBox' },
        el('rect', { x: 0, y: 0, width: 1, height: 1, fill: 'url(#ls-bar-fade-g)' }))));
  document.body.append(svg);
}
