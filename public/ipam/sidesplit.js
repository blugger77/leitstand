// Verschiebbare Trennleiste zwischen Seitenleiste und Ansicht (DHCP, DNS, Probes, Abgleich …) – wie im IPAM-Baum:
// ziehen ändert die Breite (je Bereich gemerkt), Doppelklick passt sie an die Einträge an.
import { t } from './i18n.js';

export function createSideSplit({ h, key, def = 300, min = 220 }) {
  const el = h('div', { class: 'ipam-splitter side-split', title: t('Ziehen: Breite ändern · Doppelklick: an den Inhalt anpassen'), role: 'separator', 'aria-orientation': 'vertical' });
  const gridEl = () => el.closest('.ipam-main');
  const setW = w => {
    const g = gridEl();
    if (!g) return 0;
    const v = Math.round(Math.min(Math.max(360, g.clientWidth * 0.6), Math.max(min, w)));
    g.style.setProperty('--mode-side-w', `${v}px`);
    return v;
  };
  const save = w => { try { localStorage.setItem(key, String(Math.round(w))); } catch { /* egal */ } };
  // jeder Bereich hat seine eigene Breite: beim Zeichnen immer die eigene setzen
  const apply = () => { let w = 0; try { w = Number(localStorage.getItem(key) || 0); } catch { /* egal */ } setW(w || def); };
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    const side = el.previousElementSibling;
    const startX = e.clientX;
    const startW = side.getBoundingClientRect().width;
    el.setPointerCapture(e.pointerId);
    el.classList.add('drag');
    const mv = ev => setW(startW + ev.clientX - startX);
    const up = () => { el.removeEventListener('pointermove', mv); el.classList.remove('drag'); save(side.getBoundingClientRect().width); };
    el.addEventListener('pointermove', mv);
    el.addEventListener('pointerup', up, { once: true });
  });
  el.addEventListener('dblclick', () => {
    const side = el.previousElementSibling;
    if (!side) return;
    side.classList.add('measure');
    const need = Math.max(...[...side.querySelectorAll('.ipam-row')].map(r => r.scrollWidth), 0);
    side.classList.remove('measure');
    save(setW(need + 28));
  });
  return { el, apply };
}
