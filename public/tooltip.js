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

function render(text) {
  const el = document.createElement('div');
  el.className = 'ls-tip';
  const lines = String(text).split(/\n| · /).map(s => s.trim()).filter(Boolean);
  lines.forEach((line, i) => {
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
  document.body.append(tip);
  place(tip, target, x, y);
}

export function installTooltips() {
  if (window.__lsTips) return;
  window.__lsTips = true;
  applyTipScale();
  document.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch') return;
    const el = e.target?.closest?.('[title], [data-tip]');
    if (!el || el instanceof SVGTitleElement) { if (cur && !cur.contains(e.target)) hide(); return; }
    // neuer oder geänderter title → in data-tip übernehmen (der Browser zeigt dann keinen eigenen Tooltip)
    const title = el.getAttribute('title');
    if (title !== null) {
      if (title) el.dataset.tip = title; else delete el.dataset.tip;
      el.removeAttribute('title');
      if (el === cur && tip) { show(el, e.clientX, e.clientY); return; }
    }
    if (el === cur) return;
    hide();
    if (!el.dataset.tip || el.closest('.addr-map')) return; // das Raster hat sein eigenes Infofenster
    cur = el;
    const { clientX, clientY } = e;
    timer = setTimeout(() => show(el, clientX, clientY), DELAY);
  }, true);
  document.addEventListener('pointerout', e => { if (cur && !cur.contains(e.relatedTarget)) hide(); }, true);
  for (const ev of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(ev, hide, true);
  window.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
  // Element verschwindet unter der Maus (neu gezeichnet) → Popup weg
  setInterval(() => { if (cur && !cur.isConnected) hide(); }, 500);
}
