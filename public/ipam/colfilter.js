import { t } from './i18n.js';

// Spaltensuche wie bei IPAM › Adressen: eine Filterzeile unter den Spaltenköpfen, je Spalte ein Feld.
//   Text enthält · =Text genau · !Text enthält nicht · - leer · * nicht leer · >80 / <10 bei Zahlen
// Spalten mit wenigen festen Werten (Zustand, an/aus …) bekommen eine Auswahl statt eines Textfelds.
// Lange Listen: Textfelder filtern erst mit Enter (bzw. beim Verlassen des Felds), sonst kurz nach dem Tippen.
// Eingaben bleiben je Tabelle (key) erhalten, solange die Seite offen ist – beim Neuzeichnen behalten Felder Fokus und Cursor.

const states = new Map();
export const HEAVY = 400; // ab so vielen Einträgen: Enter statt Live-Filter

export function colMatch(value, q) {
  // Zahlen: >80, <10, >=5, <=0
  const num = /^([<>]=?)\s*(-?\d+(?:[.,]\d+)?)$/.exec(q);
  if (num) {
    const n = Number(String(value ?? '').replace(',', '.').match(/-?\d+(?:\.\d+)?/)?.[0]);
    const lim = Number(num[2].replace(',', '.'));
    if (!Number.isFinite(n)) return false;
    return num[1] === '>' ? n > lim : num[1] === '<' ? n < lim : num[1] === '>=' ? n >= lim : n <= lim;
  }
  const v = String(value ?? '').toLowerCase();
  if (q === '-') return v === '';
  if (q === '*') return v !== '';
  if (q.startsWith('!')) return !v.includes(q.slice(1));
  if (q.startsWith('=')) return v === q.slice(1);
  return v.includes(q);
}
const TIP = () => t('Spalte filtern: Text enthält · =Text genau · !Text enthält nicht · - leer · * nicht leer · >80 bzw. <10 bei Zahlen');

// cols: in Spaltenreihenfolge – null (kein Filter, z. B. Auswahl- oder Aktionsspalte) oder
//   { key, get: item => Text, options?: [[Wert, Beschriftung]], match?: (item, Wert) => bool, span?: n }
// Freitext (q) durchsucht alle Spalten mit get und zusätzlich opts.hay(item).
export function createColFilter(h, key, { onChange, hay = null } = {}) {
  const st = states.get(key) || states.set(key, { q: '', c: {} }).get(key);
  let cols = [];
  let rowTag = '';
  let size = 0;
  const heavy = () => size >= HEAVY;
  const text = (c, item) => { try { return String(c.get(item) ?? ''); } catch { return ''; } };
  const api = {
    get state() { return st; },
    // Spalten für diese Tabelle setzen (bei jedem Zeichnen)
    setCols(list) { cols = list; return api; },
    active: () => !!(st.q.trim() || Object.values(st.c).some(v => String(v || '').trim())),
    clear() { st.q = ''; st.c = {}; },
    // filtern; size merkt sich die Länge der ungefilterten Liste (für Enter statt Live)
    filter(list) {
      size = list.length;
      const q = st.q.trim().toLowerCase();
      const act = cols.filter(Boolean).map(c => [c, String(st.c[c.key] ?? '').trim().toLowerCase()]).filter(([, v]) => v);
      if (!q && !act.length) return list;
      return list.filter(item => (!q || [...cols.filter(c => c?.get).map(c => text(c, item)), hay ? hay(item) : ''].join(' ').toLowerCase().includes(q))
        && act.every(([c, v]) => (c.options ? (c.match ? c.match(item, v) : text(c, item).toLowerCase() === v) : colMatch(text(c, item), v))));
    },
    // Freitext-Feld für die Werkzeugleiste
    search(placeholder = t('Alle Spalten durchsuchen …')) {
      return field('q', st.q, placeholder, v => { st.q = v; }, 'dhcp-search colf-q');
    },
    // Filterzeile (<tr>) – lead: Anzahl leerer Zellen davor, die nicht in cols stehen (z. B. eine Auswahlspalte)
    // tag: mehrere Filterzeilen derselben Suche (z. B. je Block eine) – unterscheidet die Felder für Fokus und Cursor
    row({ lead = 0, cls = '', tag = '' } = {}) {
      rowTag = tag ? `:${tag}` : '';
      const cells = [];
      for (let i = 0; i < lead; i++) cells.push(h('th', { class: 'pick' }));
      for (const c of cols) {
        if (!c) { cells.push(h('th', {})); continue; }
        const v = st.c[c.key] ?? '';
        if (c.options) {
          const sel = h('select', { class: `col-filter${v ? ' on' : ''}`, dataset: { colf: `${key}:${c.key}${rowTag}` }, title: t('Spalte filtern') },
            h('option', { value: '' }, '…'), c.options.map(([ov, ol]) => h('option', { value: ov, selected: String(ov) === String(v) }, ol)));
          sel.addEventListener('change', () => { st.c[c.key] = sel.value; onChange?.(); });
          cells.push(h('th', c.span ? { colspan: c.span } : {}, sel));
          continue;
        }
        cells.push(h('th', c.span ? { colspan: c.span } : {}, field(c.key, v, '…', nv => { st.c[c.key] = nv; }, 'col-filter')));
      }
      rowTag = '';
      return h('tr', { class: `col-filter-row ${cls}` }, cells);
    },
    // Hinweis neben der Zählung, wenn Enter nötig ist
    hint: () => (heavy() ? t('Enter zum Filtern') : '')
  };
  // Textfeld: live (kurz verzögert) oder – bei langen Listen – mit Enter; Escape leert; Fokus/Cursor überleben das Neuzeichnen
  function field(k, v, placeholder, set, cls) {
    const id = `${key}:${k}${k === 'q' ? '' : rowTag}`;
    const had = document.activeElement?.dataset?.colf === id ? document.activeElement : null;
    const caret = had ? had.selectionStart : null;
    const inp = h('input', { type: 'search', size: 1, class: `${cls}${String(v).trim() ? ' on' : ''}`, value: v, spellcheck: false, placeholder: heavy() && k !== 'q' ? '… ↵' : placeholder,
      title: k === 'q' ? (heavy() ? t('Text eintippen und mit Enter suchen') : '') : `${TIP()}${heavy() ? ` · ${t('Enter zum Filtern')}` : ''}`, dataset: { colf: id } });
    let timer = null;
    const apply = () => { clearTimeout(timer); if (inp.value === (k === 'q' ? st.q : st.c[k] ?? '')) return; set(inp.value); onChange?.(); };
    inp.addEventListener('input', () => { clearTimeout(timer); if (!inp.value) { apply(); return; } if (!heavy()) timer = setTimeout(apply, 180); });
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); apply(); }
      if (e.key === 'Escape' && inp.value) { e.stopPropagation(); inp.value = ''; apply(); }
    });
    inp.addEventListener('change', apply);
    inp.addEventListener('click', e => e.stopPropagation());
    if (had) requestAnimationFrame(() => { inp.focus(); try { inp.setSelectionRange(caret, caret); } catch { /* egal */ } });
    return inp;
  }
  return api;
}

// Knopf „Filter zurücksetzen“ – nur sichtbar, wenn etwas gefiltert ist
export function resetButton(h, cf, after) {
  return cf.active() ? h('button', { class: 'btn small-btn', onclick: () => { cf.clear(); after?.(); } }, t('Filter zurücksetzen')) : null;
}

// Filter einer Tabelle vergessen (z. B. beim Wechsel zu einer anderen Probe)
export function resetColFilter(key) { states.delete(key); }

// Fertige Tabelle mit sortierbaren Spaltenköpfen und Filterzeile (für einfache Listen: Profile, Bereiche …).
// columns: { key, label, cls, w (Breite, z. B. '30%' oder '90px'), get (Text für Suche und Sortierung), sort (Wert zum Sortieren),
//            options ([[Wert, Text]] → Auswahl statt Textfeld), match, filter: false (keine Suche in der Spalte), sortable: false }
// label darf eine Funktion sein (bekommt die gefilterte Liste, z. B. für „alle wählen“); row(item, { plain, list }) – plain: weder sortiert noch gefiltert
// row(item) baut die <tr>. Gleiche w-Angaben in mehreren Tabellen einer Seite → die Spalten stehen genau untereinander.
// Rückgabe: { el, paint } – el bleibt stehen, paint() zeichnet neu (z. B. nach dem Laden).
export function columnTable(h, key, { columns, items, row, empty = () => t('Kein Eintrag passt zum Filter.'), cls = '', search = false, count = null }) {
  const holder = h('div', {});
  const tools = h('div', { class: 'colf-tools' });
  const cf = createColFilter(h, key, { onChange: () => paint() }).setCols(columns.map(c => (c.filter === false ? null : { key: c.key, get: c.get || (() => ''), options: c.options, match: c.match })));
  const st = cf.state;
  const paint = () => {
    const all = typeof items === 'function' ? items() : items;
    if (st.sort && !columns.some(c => c.key === st.sort)) st.sort = null;
    const col = columns.find(c => c.key === st.sort);
    const val = col ? (col.sort || col.get) : null;
    let list = cf.filter(all);
    if (val) {
      const dir = st.dir || 1;
      list = list.map(x => ({ x, v: val(x) })).sort((a, b) => {
        const p = a.v ?? ''; const q = b.v ?? '';
        const c = typeof p === 'number' && typeof q === 'number' ? p - q : String(p).localeCompare(String(q), undefined, { numeric: true, sensitivity: 'base' });
        return c * dir;
      }).map(o => o.x);
    }
    const head = h('tr', {}, columns.map(c => {
      const sortable = c.sortable !== false && !!(c.sort || c.get);
      return h('th', {
        class: `${c.cls || ''}${sortable ? ' sortable' : ''}${st.sort === c.key ? ' on' : ''}`, title: sortable ? t('Sortieren') : '',
        onclick: sortable ? () => { if (st.sort === c.key) { if (st.dir === -1) { st.sort = null; st.dir = 1; } else st.dir = -1; } else { st.sort = c.key; st.dir = 1; } paint(); } : null
      }, (typeof c.label === 'function' ? c.label(list) : c.label) ?? '', st.sort === c.key ? h('span', { class: 'sort-mark' }, st.dir > 0 ? ' ▴' : ' ▾') : null);
    }));
    holder.replaceChildren(h('div', { class: 'ipam-table-wrap colf-wrap' }, h('table', { class: `ipam-table colf-table ${cls}` },
      h('colgroup', {}, columns.map(c => h('col', { style: c.w ? { width: c.w } : {} }))),
      h('thead', {}, head, cf.row()),
      h('tbody', {}, list.length ? list.map(x => row(x, { plain: !val && !cf.active(), list })) : h('tr', {}, h('td', { colspan: columns.length, class: 'ipam-empty muted' }, all.length ? empty() : t('Noch kein Eintrag.')))))));
    if (search) tools.replaceChildren(cf.search(), h('span', { class: 'tb-space' }), count ? h('span', { class: 'muted small' }, cf.active() ? t('{0} von {1}', list.length, all.length) : count(all.length)) : null, resetButton(h, cf, paint));
  };
  paint();
  return { el: search ? h('div', {}, tools, holder) : holder, tools, paint, filter: cf };
}
