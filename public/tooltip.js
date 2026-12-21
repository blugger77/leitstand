// Einheitliche Hinweis-Popups im ganzen Leitstand (Startseite und Netzplan).
//
// Statt der Browser-Tooltips zeigt jedes Element mit title-Attribut das gleiche Infofenster wie das
// Belegungsraster im Netzplan. Der Text bleibt im Element (als data-tip), damit der Browser keinen zweiten
// Tooltip öffnet. Zeilen: „\n“ oder „ · “ trennt; die erste Zeile wird hervorgehoben, wenn es mehrere gibt.
// Größe: Einstellung „Schriftgröße der Hinweise“ (localStorage, gilt in diesem Browser für alle Popups).

export const TIP_SCALE_KEY = 'leitstand.tipscale';
const DELAY = 380;
const GAP = 10;

let tip = null;
let cur = null;
let timer = null;
// letzte Mausposition: Ein offenes Popup bleibt stehen, solange die Maus ruht – auch wenn die Seite
// darunter neu gezeichnet wird (z. B. automatische Aktualisierung)
let lastX = -1;
let lastY = -1;

export function tipScale() {
  try { return Math.min(200, Math.max(80, Number(localStorage.getItem(TIP_SCALE_KEY)) || 100)); } catch { return 100; }
}
export function applyTipScale(pct = tipScale()) {
  document.documentElement.style.setProperty('--tip-scale', String(pct / 100));
}
export function setTipScale(pct) {
  try { localStorage.setItem(TIP_SCALE_KEY, String(pct)); } catch { /* egal */ }
  applyTipScale(pct);
}

function hide() {
  clearTimeout(timer);
  timer = null;
  cur = null;
  if (tip) { tip.remove(); tip = null; }
}

// Zeilen mit Tabulator („Bezeichnung\tWert“) werden als zweispaltige Übersicht dargestellt;
// dann trennt nur „\n“ die Zeilen (Werte dürfen „ · “ enthalten)
function render(text) {
  const el = document.createElement('div');
  el.className = 'ls-tip';
  const raw = String(text);
  const table = raw.includes('\t');
  const lines = raw.split(table ? /\n/ : /\n| · /).map(s => s.trim()).filter(Boolean);
  let grid = null;
  lines.forEach((line, i) => {
    if (table && line.includes('\t')) {
      if (!grid) { grid = document.createElement('div'); grid.className = 'ls-tip-grid'; el.append(grid); }
      const [k, ...v] = line.split('\t');
      const kd = document.createElement('div');
      kd.className = 'ls-tip-k';
      kd.textContent = k;
      const vd = document.createElement('div');
      vd.className = 'ls-tip-v';
      vd.textContent = v.join(' ');
      grid.append(kd, vd);
      return;
    }
    grid = null;
    const d = document.createElement('div');
    d.className = i === 0 && lines.length > 1 ? 'ls-tip-head' : 'ls-tip-line';
    d.textContent = line;
    el.append(d);
  });
  return el;
}

function place(el, target, x, y) {
  const r = target.getBoundingClientRect();
  const w = el.offsetWidth;
  const hgt = el.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // unter dem Element, linksbündig zur Maus; kein Platz → darüber
  let left = Math.min(Math.max(8, (x ?? r.left) - 12), vw - w - 8);
  let top = r.bottom + GAP;
  if (top + hgt > vh - 8) top = r.top - hgt - GAP;
  if (top < 8) top = Math.min(vh - hgt - 8, (y ?? r.top) + 18);
  el.style.left = `${Math.max(8, left)}px`;
  el.style.top = `${Math.max(8, top)}px`;
}

function show(target, x, y) {
  if (!target.isConnected || !target.dataset.tip) return;
  if (tip) tip.remove();
  tip = render(target.dataset.tip);
  tip.dataset.text = target.dataset.tip;
  document.body.append(tip);
  place(tip, target, x, y);
}

// title → data-tip (der Browser zeigt dann keinen eigenen Tooltip)
function adopt(el) {
  const title = el.getAttribute('title');
  if (title === null) return;
  if (title) el.dataset.tip = title; else delete el.dataset.tip;
  el.removeAttribute('title');
}

// Element unter der Maus wurde ersetzt: an das neue Element an derselben Stelle hängen, Popup stehen lassen
// (Text nur austauschen, wenn er sich geändert hat); gibt es dort keins mehr, Popup schließen
function rebind() {
  const el = document.elementFromPoint(lastX, lastY)?.closest?.('[title], [data-tip]');
  if (el && !(el instanceof SVGTitleElement)) adopt(el);
  if (!el || !el.dataset.tip || el.closest('.addr-map')) { hide(); return; }
  cur = el;
  if (tip && tip.dataset.text !== el.dataset.tip) {
    const next = render(el.dataset.tip);
    next.dataset.text = el.dataset.tip;
    next.style.left = tip.style.left;
    next.style.top = tip.style.top;
    tip.replaceWith(next);
    tip = next;
  }
}

export function installTooltips() {
  if (window.__lsTips) return;
  window.__lsTips = true;
  applyTipScale();
  document.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch') return;
    // Seite wurde unter der ruhenden Maus neu gezeichnet: Popup stehen lassen und an das neue Element hängen
    if (tip && cur && !cur.isConnected && e.clientX === lastX && e.clientY === lastY) { rebind(); return; }
    const el = e.target?.closest?.('[title], [data-tip]');
    if (!el || el instanceof SVGTitleElement) { if (cur && !cur.contains(e.target)) hide(); return; }
    // neuer oder geänderter title → in data-tip übernehmen
    if (el.getAttribute('title') !== null) {
      adopt(el);
      if (el === cur && tip) { show(el, e.clientX, e.clientY); return; }
    }
    if (el === cur) return;
    hide();
    if (!el.dataset.tip || el.closest('.addr-map')) return; // das Raster hat sein eigenes Infofenster
    cur = el;
    const { clientX, clientY } = e;
    timer = setTimeout(() => show(el, clientX, clientY), DELAY);
  }, true);
  document.addEventListener('pointermove', e => { lastX = e.clientX; lastY = e.clientY; }, true);
  // Verlassen zählt nur, wenn die Maus sich bewegt hat (beim Neuzeichnen gibt es pointerout ohne Bewegung)
  document.addEventListener('pointerout', e => {
    if (!cur || cur.contains(e.relatedTarget)) return;
    if (!cur.isConnected || (e.relatedTarget && e.clientX === lastX && e.clientY === lastY && !e.relatedTarget.isConnected)) return;
    hide();
  }, true);
  // Schließen nur durch eigenes Tun: Klicken, Tasten, Mausrad (Scrollen der Seite durch die Aktualisierung zählt nicht)
  for (const ev of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(ev, hide, true);
  window.addEventListener('blur', hide);
  setInterval(() => { if (cur && !cur.isConnected) { if (tip) rebind(); else hide(); } }, 300);
}
