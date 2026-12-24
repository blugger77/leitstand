// Einfacher Zoom für Zeichenflächen (Diagramme, Racks):
// Mausrad/Pinch zoomt an der Mausposition, Umschalt+Rad scrollt, mittlere Maustaste oder Leertaste+Ziehen verschiebt.
// get(): aktueller Zoom (Zahl, auch im Einpassen-Modus), set(z): Zoom setzen und Zeichnung anpassen (ohne neu zu zeichnen).
export const ZMIN = 0.2, ZMAX = 5;
const clamp = z => Math.min(ZMAX, Math.max(ZMIN, z));

export function attachZoomPan(canvas, { svg, get, set }) {
  // Zoom so ändern, dass der Punkt (cx, cy) am Bildschirm an derselben Stelle der Zeichnung bleibt
  const zoomAt = (z, cx, cy) => {
    const el = svg();
    if (!el) return;
    const rb = el.getBoundingClientRect();
    const box = canvas.getBoundingClientRect();
    if (cx === undefined) { cx = box.left + box.width / 2; cy = box.top + box.height / 2; }
    const fx = rb.width ? (cx - rb.left) / rb.width : 0.5, fy = rb.height ? (cy - rb.top) / rb.height : 0.5;
    set(clamp(z));
    const ra = el.getBoundingClientRect();
    canvas.scrollLeft += ra.left + fx * ra.width - cx;
    canvas.scrollTop += ra.top + fy * ra.height - cy;
  };
  canvas.addEventListener('wheel', ev => {
    if (ev.shiftKey && !ev.ctrlKey) return; // Umschalt + Rad: normal scrollen
    ev.preventDefault();
    const d = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY;
    zoomAt(get() * Math.exp(-d * (ev.ctrlKey ? 0.01 : 0.0015)), ev.clientX, ev.clientY);
  }, { passive: false });
  // Verschieben: mittlere Maustaste oder Leertaste gedrückt halten
  let space = false, pan = null;
  const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable;
  const kd = ev => { if (ev.code === 'Space' && !typing() && canvas.isConnected && canvas.matches(':hover')) { space = true; canvas.classList.add('zp-grab'); ev.preventDefault(); } };
  const ku = ev => { if (ev.code === 'Space') { space = false; canvas.classList.remove('zp-grab'); } };
  document.addEventListener('keydown', kd, true);
  document.addEventListener('keyup', ku, true);
  canvas.addEventListener('pointerdown', ev => {
    if (!(ev.button === 1 || (ev.button === 0 && space))) return;
    ev.preventDefault(); ev.stopPropagation();
    pan = { x: ev.clientX, y: ev.clientY, l: canvas.scrollLeft, t: canvas.scrollTop };
    canvas.classList.add('zp-panning');
    canvas.setPointerCapture?.(ev.pointerId);
  }, true);
  canvas.addEventListener('pointermove', ev => {
    if (!pan) return;
    ev.stopPropagation();
    canvas.scrollLeft = pan.l - (ev.clientX - pan.x);
    canvas.scrollTop = pan.t - (ev.clientY - pan.y);
  }, true);
  const end = ev => { if (!pan) return; ev.stopPropagation(); pan = null; canvas.classList.remove('zp-panning'); };
  canvas.addEventListener('pointerup', end, true);
  canvas.addEventListener('pointercancel', end, true);
  canvas.addEventListener('auxclick', ev => { if (ev.button === 1) ev.preventDefault(); });
  // Tastatur: + / − zoomen, 0 einpassen (fit), 1 = 100 %
  const key = (ev, fit) => {
    if (typing() || ev.ctrlKey || ev.metaKey || ev.altKey) return false;
    if (ev.key === '+' || ev.key === '=') { zoomAt(get() * 1.2); return true; }
    if (ev.key === '-' || ev.key === '_') { zoomAt(get() / 1.2); return true; }
    if (ev.key === '0') { fit(); return true; }
    if (ev.key === '1') { zoomAt(1); return true; }
    return false;
  };
  const detach = () => { document.removeEventListener('keydown', kd, true); document.removeEventListener('keyup', ku, true); };
  return { zoomAt, key, detach };
}
