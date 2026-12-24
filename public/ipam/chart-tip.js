// Einheitliche Tooltips für alle Diagramme im Netzplan:
// Überschrift (Zeit), optional eine Zeile darunter, dann Zeilen mit Farbmarke (wie Linie/Balken), Bezeichnung und Wert,
// optional eine Summe und ein Hinweis am Ende.
//
// spec = {
//   title: 'Di., 22.12., 14:05',
//   sub: 'optional',
//   rows: [{ sw: 'l2' | { color: '#…' } | null, shape: 'line' | 'box', label: 'Netz', value: '0,4 ms', note: '(0,3–0,6)', muted, strong }],
//   total: { label: 'zusammen', value: '1,2 ms' },
//   foot: '5 von 5 erfolgreich'
// }
export function tipNodes(h, spec) {
  if (!spec) return [];
  const sw = r => {
    if (!r.sw) return h('span', { class: 'ct-sw none' });
    if (typeof r.sw === 'object') return h('span', { class: `ct-sw ${r.shape || 'box'}`, style: { background: r.sw.color } });
    return h('span', { class: `ct-sw ${r.shape || 'box'} sw probe-sw ${r.sw}` });
  };
  // lange Werte (z. B. Fehlermeldungen) bekommen eine eigene, umbrechende Zeile unter der Bezeichnung –
  // sonst schieben sie die Wert-Spalte aller Zeilen nach rechts und laufen aus dem Tooltip
  const isLong = r => String(r.value ?? '').length > 24 || (String(r.label ?? '').length > 40 && (r.value === undefined || r.value === null || r.value === '–'));
  const row = r => (isLong(r)
    ? h('div', { class: `ct-row long${r.muted ? ' muted' : ''}${r.strong ? ' strong' : ''}` }, sw(r),
      h('span', { class: 'ct-l' }, r.label || ''), r.value !== undefined && r.value !== null && r.value !== '–' ? h('span', { class: 'ct-v' }, r.value, r.note ? h('span', { class: 'ct-n' }, ` ${r.note}`) : null) : null)
    : h('div', { class: `ct-row${r.muted ? ' muted' : ''}${r.strong ? ' strong' : ''}` }, sw(r), h('span', { class: 'ct-l' }, r.label),
      h('span', { class: 'ct-v' }, r.value ?? '–', r.note ? h('span', { class: 'ct-n' }, ` ${r.note}`) : null)));
  return [
    spec.title ? h('div', { class: 'ct-title' }, spec.title) : null,
    spec.sub ? h('div', { class: 'ct-sub' }, spec.sub) : null,
    (spec.rows || []).length ? h('div', { class: 'ct-rows' }, spec.rows.filter(Boolean).map(row)) : null,
    spec.total ? h('div', { class: 'ct-rows ct-total' }, row({ ...spec.total, strong: true })) : null,
    spec.foot ? h('div', { class: 'ct-foot' }, spec.foot) : null
  ].filter(Boolean);
}

// Tooltip füllen (Text oder Aufbau) und neben der Maus halten, ohne aus dem Rahmen zu laufen
// Mit xa/xb (festgehaltene Zeitlinie mit markiertem Abschnitt): Abstand zum Abschnitt statt zur Linie, nie darüber.
export function showTip(h, tip, spec, { x, top, width, xa = null, xb = null }) {
  tip.hidden = false;
  tip.classList.add('chart-tip');
  if (typeof spec === 'string') tip.replaceChildren(h('div', { class: 'ct-title' }, spec));
  else tip.replaceChildren(...tipNodes(h, spec));
  tip.style.top = `${top}px`;
  // Breite an neutraler Stelle messen (am Rand würde der Tooltip sonst zusammengedrückt und zu schmal gemessen)
  tip.style.left = '0px';
  tip.style.maxWidth = '';
  const w = tip.offsetWidth || 220;
  // rechts der Linie etwas mehr Abstand (dort sitzen Mauszeiger und Messpunkt), links genügt weniger
  const gate = xa !== null && xb !== null;
  const GAP_R = gate ? 22 : 26; const GAP_L = gate ? 22 : 16;
  const ra = gate ? xb : x; const la = gate ? xa : x;
  let left = ra + GAP_R + w > width ? la - w - GAP_L : ra + GAP_R;
  // zusätzlich im sichtbaren Fenster halten (Diagramme, die breiter sind als der Bildschirm)
  const pr = tip.offsetParent?.getBoundingClientRect?.();
  if (pr) {
    const maxLeft = window.innerWidth - 8 - w - pr.left;
    if (left > maxLeft) left = Math.min(maxLeft, la - w - GAP_L);
    if (pr.left + left < 8) left = 8 - pr.left;
  }
  tip.style.left = `${Math.max(0, left)}px`;
}
