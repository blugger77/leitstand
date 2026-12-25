import { t } from './i18n.js';

// Zeitraum-Wahl wie bei den Probes – für DNS- und DHCP-Dashboards und ihre Verläufe:
// [◀] [🕓 letzte 24 h ▾] [▶] [−] [↶] [Live]
// Zustand: Zahl = die letzten N Stunden (läuft mit), sonst { key, from, to } (fest). Gemerkt je Schlüssel.
// Beim Ändern ruft sie onChange(); query() liefert die Parameter für den Server (hours bzw. from/to).

const HOUR = 3600000;
const read = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* egal */ } };
const pad = n => String(n).padStart(2, '0');
const localDT = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fmt = (ms, withDate) => new Date(ms).toLocaleString(undefined, withDate ? { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' });
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
// „90m“, „4h“, „3d“, „2w“ → Stunden
const parseRel = v => { const m = /^\s*(\d+(?:[.,]\d+)?)\s*(m|min|h|d|t|w)?\s*$/i.exec(v || ''); if (!m) return null; const n = Number(m[1].replace(',', '.')); const u = (m[2] || 'h').toLowerCase(); return u.startsWith('m') ? n / 60 : u === 'd' || u === 't' ? n * 24 : u === 'w' ? n * 168 : n; };
const hoursText = hh => (hh < 1 ? t('{0} min', Math.round(hh * 60)) : hh < 48 ? t('{0} h', Math.round(hh * 10) / 10) : t('{0} Tage', Math.round(hh / 24 * 10) / 10));

export function createTimeRange({ h, icon, key, maxHours = 192, def = 24, onChange }) {
  const STORE = `leitstand.ipam.range.${key}`;
  let range = (() => { const v = read(STORE); if (typeof v === 'number' && v > 0) return v; if (v && v.from && v.to) return v; return def; })();
  const hist = [];
  const maxH = () => (typeof maxHours === 'function' ? maxHours() : maxHours);
  const span = () => { const now = Date.now(); return typeof range === 'number' ? [now - range * HOUR, now] : [Date.parse(range.from), Math.min(now, Date.parse(range.to))]; };
  const oldest = () => Date.now() - maxH() * HOUR;
  const PRESETS = () => [[1, t('1 Stunde')], [6, t('6 Stunden')], [12, t('12 Stunden')], [24, t('24 Stunden')], [72, t('3 Tage')], [168, t('7 Tage')], [720, t('30 Tage')]].filter(([v]) => v <= maxH() + 0.05);
  const label = () => {
    if (typeof range === 'number') return t('letzte {0}', PRESETS().find(([v]) => v === range)?.[1] || hoursText(range));
    if (range.key !== 'custom') return range.label;
    const [a, b] = span();
    return sameDay(a, b) ? `${fmt(a, true)}–${fmt(b)}` : `${fmt(a, true)} – ${fmt(b, true)}`;
  };
  function set(r, { push = true } = {}) {
    if (push) hist.push(range);
    if (hist.length > 20) hist.shift();
    // fest, aber bis jetzt: wieder mitlaufend
    if (typeof r === 'object' && Date.parse(r.to) >= Date.now() - 60000 && r.key === 'custom') r = Math.max(0.25, (Date.now() - Date.parse(r.from)) / HOUR);
    if (typeof r === 'number') r = Math.min(r, maxH());
    range = r;
    write(STORE, range);
    onChange?.();
  }
  const iso = ms => new Date(ms).toISOString();
  function shift(dir) {
    const [a, b] = span();
    const w = b - a;
    let na = a + dir * w;
    na = Math.max(na, oldest());
    const nb = Math.min(Date.now(), na + w);
    set({ key: 'custom', from: iso(nb - w < oldest() ? na : nb - w), to: iso(nb) });
  }
  function zoomOut() {
    const [a, b] = span();
    const w = b - a;
    if (typeof range === 'number') return set(Math.min(maxH(), range * 2));
    const na = Math.max(oldest(), a - w / 2);
    set({ key: 'custom', from: iso(na), to: iso(Math.min(Date.now(), b + w / 2)) });
  }
  const fixedRanges = () => {
    const d0 = new Date(); d0.setHours(0, 0, 0, 0);
    const today = d0.getTime();
    const wd = (d0.getDay() + 6) % 7;
    const week = today - wd * 24 * HOUR;
    return [
      { key: 'today', label: t('Heute'), from: iso(today), to: iso(today + 24 * HOUR) },
      { key: 'yesterday', label: t('Gestern'), from: iso(today - 24 * HOUR), to: iso(today) },
      { key: 'week', label: t('Diese Woche'), from: iso(week), to: iso(week + 7 * 24 * HOUR) },
      { key: 'lastweek', label: t('Letzte Woche'), from: iso(week - 7 * 24 * HOUR), to: iso(week) }
    ].filter(o => Date.parse(o.to) > oldest());
  };
  function pop(anchor) {
    document.querySelector('.probe-tr-pop')?.remove();
    const el = h('div', { class: 'probe-tr-pop glass', onmousedown: e => e.stopPropagation() });
    let off;
    const close = () => { el.remove(); document.removeEventListener('mousedown', off, true); document.removeEventListener('keydown', off, true); };
    off = ev => { if (ev.type === 'keydown' && ev.key !== 'Escape') return; if (ev.type === 'mousedown' && el.contains(ev.target)) return; close(); };
    const pick = r => { close(); set(r); };
    const rel = h('input', { placeholder: t('z. B. 90m, 4h, 3d, 2w') });
    const msg = h('div', { class: 'muted small' });
    const doRel = () => { const hh = parseRel(rel.value); if (!hh) { msg.textContent = t('Bitte z. B. 90m, 4h, 3d oder 2w eingeben'); msg.classList.add('warn-text'); return; } pick(Math.min(hh, maxH())); };
    rel.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doRel(); } });
    const [a, b] = span();
    const dt = v => h('input', { type: 'datetime-local', value: localDT(v), min: localDT(oldest()), max: localDT(Date.now()) });
    const fromIn = dt(a); const toIn = dt(b);
    const absMsg = h('div', { class: 'muted small' });
    const doAbs = () => {
      const fa = new Date(fromIn.value).getTime(); const fb = new Date(toIn.value).getTime();
      if (!Number.isFinite(fa) || !Number.isFinite(fb) || fb <= fa) { absMsg.textContent = t('„Bis“ muss nach „Von“ liegen'); absMsg.classList.add('warn-text'); return; }
      pick({ key: 'custom', from: iso(fa), to: iso(fb) });
    };
    for (const x of [fromIn, toIn]) x.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doAbs(); } });
    const btn = (on, lbl, run, title = '') => h('button', { class: `probe-tr-p${on ? ' on' : ''}`, title, onclick: run }, lbl);
    el.append(
      h('div', { class: 'probe-tr-sec' }, t('Die letzten …')),
      h('div', { class: 'probe-tr-grid' }, PRESETS().map(([v, l]) => btn(range === v, l, () => pick(v)))),
      h('div', { class: 'probe-tr-sec' }, t('Eigene Dauer')),
      h('div', { class: 'probe-tr-row' }, rel, h('button', { class: 'btn small-btn', onclick: doRel }, t('Anzeigen'))), msg,
      h('div', { class: 'probe-tr-sec' }, t('Fester Zeitraum')),
      h('div', { class: 'probe-tr-grid' }, fixedRanges().map(o => btn(typeof range === 'object' && range.key === o.key, o.label, () => pick(o)))),
      h('div', { class: 'probe-tr-sec' }, t('Von – bis')),
      h('div', { class: 'probe-tr-row dt' }, fromIn, h('span', { class: 'muted' }, '–'), toIn), h('div', { class: 'probe-tr-row end' }, h('button', { class: 'btn small-btn', onclick: doAbs }, t('Anzeigen'))), absMsg,
      h('div', { class: 'muted small probe-tr-foot' }, t('Werte gibt es für die letzten {0}.', hoursText(maxH()))));
    document.body.append(el);
    const r = anchor.getBoundingClientRect(); const c = el.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 8 - c.width))}px`;
    el.style.top = `${r.bottom + 4}px`;
    setTimeout(() => { document.addEventListener('mousedown', off, true); document.addEventListener('keydown', off, true); }, 0);
  }
  function el() {
    const [a] = span();
    const live = typeof range === 'number';
    const atStart = a <= oldest() + 60000;
    const ib = (ic, title, on, dis) => h('button', { class: 'icon-btn probe-tr-btn', title, disabled: !!dis, onclick: e => { e.stopPropagation(); on(); } }, icon(ic, '', 'xs'));
    const main = h('button', { class: `probe-tr-main${live ? '' : ' fixed'}`, title: t('Zeitraum wählen'), onclick: e => { e.stopPropagation(); pop(main); } },
      icon('mdi-clock-outline', '', 'xs'), h('span', {}, label()), icon('mdi-chevron-down', '', 'xs'));
    return h('div', { class: 'probe-tr' },
      ib('mdi-chevron-left', atStart ? t('früher gibt es keine Werte') : t('früher (eine Fensterbreite)'), () => shift(-1), atStart),
      main,
      ib('mdi-chevron-right', live ? t('schon bis jetzt') : t('später (eine Fensterbreite)'), () => shift(1), live),
      ib('mdi-magnify-minus-outline', t('herauszoomen (doppelter Zeitraum)'), zoomOut, atStart && live),
      hist.length ? ib('mdi-undo', t('voriger Zeitraum'), () => set(hist.pop(), { push: false })) : null,
      h('button', { class: `chip probe-tr-live${live ? ' on' : ''}`, title: live ? t('läuft mit der aktuellen Zeit mit') : t('gleich langer Zeitraum bis jetzt'),
        onclick: e => { e.stopPropagation(); if (!live) { const [x, y] = span(); set((y - x) / HOUR); } } }, t('Live')));
  }
  return {
    el, span,
    // für den Server: mitlaufend als Stunden, fest als von/bis
    query: () => (typeof range === 'number' ? `hours=${Math.max(1, Math.round(range * 100) / 100)}` : `from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`),
    hours: () => { const [x, y] = span(); return (y - x) / HOUR; },
    // Bereich aus einem Diagramm übernehmen (z. B. Ziehen mit gedrückter Umschalttaste)
    zoomTo: (from, to) => set({ key: 'custom', from: iso(from), to: iso(to) })
  };
}
