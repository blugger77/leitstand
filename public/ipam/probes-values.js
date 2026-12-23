import { t, locale } from './i18n.js';

// Werte aus Geräte-Antworten (API: JSON/XML, SNMP: OIDs) – Pfade auswerten, Antwort als Baum zeigen,
// Werte festlegen, Aufträge an eine Probe (Antwort holen, OIDs erkunden, Interfaces holen), Geräteprofile.
// Die Auswertung hier entspricht der im Probe-Agent (Vorschau im Browser = Ergebnis auf der Probe).

const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
const fmtNum = v => (v === null || v === undefined || Number.isNaN(v) ? '–' : Number(v).toLocaleString(locale(), { maximumFractionDigits: Math.abs(v) < 10 ? 2 : Math.abs(v) < 1000 ? 1 : 0 }));
export const valueText = (v, unit) => (v === null || v === undefined ? '–' : `${fmtNum(v)}${unit ? ` ${unit}` : ''}`);

// ---------- Pfade (wie im Agent) ----------
const SEG = /([^.[\]]+)|\[(\*|-?\d+|\?[^\]]+)\]/g;
export function pathEval(doc, path) {
  let cur = [doc];
  let p = String(path ?? '').trim();
  if (p === '' || p === '$' || p === '.') return cur;
  if (p.startsWith('$')) p = p.slice(1).replace(/^\./, '');
  for (const m of p.matchAll(SEG)) {
    const [, key, br] = m;
    const next = [];
    for (const c of cur) {
      if (key !== undefined) {
        if (c && typeof c === 'object' && !Array.isArray(c) && key in c) next.push(c[key]);
        else if (Array.isArray(c)) for (const x of c) if (x && typeof x === 'object' && !Array.isArray(x) && key in x) next.push(x[key]);
      } else if (br === '*') {
        if (Array.isArray(c)) next.push(...c);
        else if (c && typeof c === 'object') next.push(...Object.values(c));
      } else if (br.startsWith('?')) {
        const cond = br.slice(1);
        const neg = cond.includes('!=');
        const [k, ...rest] = cond.split(neg ? '!=' : '=');
        const v = rest.join(neg ? '!=' : '=').trim().replace(/^["']|["']$/g, '');
        const items = Array.isArray(c) ? c : c && typeof c === 'object' ? Object.values(c) : [];
        for (const x of items) if (x && typeof x === 'object' && k.trim() in x && (String(x[k.trim()]).toLowerCase() === v.toLowerCase()) !== neg) next.push(x);
      } else {
        const i = Number(br);
        if (Array.isArray(c) && i >= -c.length && i < c.length) next.push(c[i < 0 ? c.length + i : i]);
      }
    }
    cur = next;
  }
  return cur;
}
export function xmlToObj(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const err = doc.querySelector('parsererror');
  if (err) throw new Error(t('XML nicht lesbar'));
  const conv = el => {
    const kids = [...el.children];
    const out = {};
    for (const a of el.attributes) out[`@${a.localName}`] = a.value;
    const txt = [...el.childNodes].filter(n => n.nodeType === 3 || n.nodeType === 4).map(n => n.nodeValue).join('').trim();
    if (!kids.length && !el.attributes.length) return txt;
    const groups = new Map();
    for (const k of kids) { const tag = k.localName; if (!groups.has(tag)) groups.set(tag, []); groups.get(tag).push(conv(k)); }
    for (const [tag, vs] of groups) out[tag] = vs.length > 1 ? vs : vs[0];
    if (txt) out['#text'] = txt;
    return out;
  };
  return { [doc.documentElement.localName]: conv(doc.documentElement) };
}
export function parseBody(text, fmt = 'auto', ctype = '') {
  let f = fmt || 'auto';
  if (f === 'auto') { const s = String(text).trimStart(); f = /json/i.test(ctype) || s[0] === '{' || s[0] === '[' ? 'json' : /xml/i.test(ctype) || s[0] === '<' ? 'xml' : 'text'; }
  if (f === 'json') return { doc: JSON.parse(text), fmt: 'json' };
  if (f === 'xml') return { doc: xmlToObj(text), fmt: 'xml' };
  return { doc: String(text), fmt: 'text' };
}
const numOf = v => {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return v;
  const m = String(v ?? '').match(/-?\d+(?:[.,]\d+)?(?:[eE][-+]?\d+)?/);
  return m ? Number(m[0].replace(',', '.')) : null;
};
function aggregate(vals, agg) {
  if (agg === 'count') return vals.length;
  if (!agg || agg === 'first') return vals.length ? vals[0] : null;
  const n = vals.map(numOf).filter(x => x !== null);
  if (!n.length) return null;
  return agg === 'sum' ? n.reduce((a, b) => a + b, 0) : agg === 'avg' ? n.reduce((a, b) => a + b, 0) / n.length : agg === 'min' ? Math.min(...n) : agg === 'max' ? Math.max(...n) : n[0];
}
// Vorschau eines Werts gegen eine Antwort (Zähler: nur der Rohwert – die Rate entsteht erst ab der zweiten Abfrage)
export function previewValue(c, fetch) {
  try {
    const raw = fetch(c.src || '');
    if (c.kind === 'text') { const v = aggregate(raw, c.agg === 'count' ? 'count' : 'first'); return { text: v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v).slice(0, 80) : String(v) }; }
    let v = numOf(aggregate(raw, c.agg));
    if (v !== null && c.div) {
      const d = numOf(aggregate(fetch(c.div), c.agg === 'count' ? 'sum' : c.agg));
      const den = d !== null && c.div_mode === 'sum' ? v + d : d;
      v = den ? v / den : null;
    }
    if (v === null) return raw.length ? { error: t('keine Zahl') } : { error: t('nicht gefunden') };
    return { value: v * (Number(c.scale) || 1), counter: c.kind === 'counter' };
  } catch (err) { return { error: err.message }; }
}

export function createValuesKit(env) {
  const { h, icon, input, selectEl, field, api, API, toast } = env;
  let profileCache = null;
  async function loadProfiles(force = false) {
    if (!profileCache || force) profileCache = await api('GET', `${API}/probe-profiles`);
    return profileCache;
  }
  const profilesNow = () => profileCache || [];

  // ---------- Werte festlegen ----------
  const AGG = () => [['first', t('erster Treffer')], ['sum', t('Summe')], ['avg', t('Durchschnitt')], ['min', t('kleinster')], ['max', t('größter')], ['count', t('Anzahl Treffer')]];
  const VKIND = () => [['number', t('Zahl')], ['counter', t('Zähler → pro Sekunde')], ['text', t('Text')]];
  function valuesEditor({ kind, values = [], preview = null }) {
    const rows = [];
    const list = h('div', { class: 'pv-list' });
    const empty = h('div', { class: 'muted small' }, kind === 'api' ? t('Noch kein Wert – in der Antwort auf einen Wert klicken oder „Wert hinzufügen“.') : t('Noch kein eigener Wert – „OIDs erkunden …“ oder „Wert hinzufügen“.'));
    function addRow(c = {}) {
      const r = {
        label: input(c.label || '', { placeholder: t('Bezeichnung') }),
        src: input(c.src || '', { class: 'mono', placeholder: kind === 'api' ? 'data[*].cpu' : '1.3.6.1.2.1.25.3.3.1.2' }),
        mode: selectEl([['get', t('ein Wert (get)')], ['walk', t('Tabelle (walk)')]], c.mode || 'get'),
        kind: selectEl(VKIND(), c.kind || 'number'),
        agg: selectEl(AGG(), c.agg || 'first'),
        scale: input(c.scale === undefined || c.scale === 1 ? '' : String(c.scale), { type: 'number', step: 'any', class: 'dns-num', placeholder: '1' }),
        unit: input(c.unit || '', { class: 'dns-num', placeholder: t('z. B. %') }),
        div: input(c.div || '', { class: 'mono', placeholder: t('optional') }),
        dmode: selectEl([['div', t('Wert ÷ Teiler')], ['sum', t('Wert ÷ (Wert + Teiler)')]], c.div_mode || 'div'),
        warn: input(c.warn ?? '', { type: 'number', step: 'any', class: 'dns-num' }),
        crit: input(c.crit ?? '', { type: 'number', step: 'any', class: 'dns-num' }),
        dir: selectEl([['above', t('ab (≥)')], ['below', t('unter (≤)')]], c.dir || 'above'),
        ok: input(c.ok || '', { placeholder: t('z. B. ok, running') }),
        pv: h('span', { class: 'pv-preview mono small' })
      };
      const del = h('button', { class: 'icon-btn', title: t('Entfernen'), onclick: () => { rows.splice(rows.indexOf(r), 1); r.el.remove(); paintEmpty(); } }, icon('mdi-close', '', 'sm'));
      const more = h('details', { class: 'pv-more', open: !!(c.div || c.warn !== undefined || c.crit !== undefined || c.ok || (c.scale && c.scale !== 1)) },
        h('summary', { class: 'small muted' }, t('Umrechnen und Grenzwerte')),
        h('div', { class: 'pv-grid2' },
          field(t('Faktor'), r.scale, t('z. B. 100 für Anteil → %, 0,001 für m → k')),
          field(t('Einheit'), r.unit),
          field(kind === 'api' ? t('Geteilt durch (Pfad)') : t('Geteilt durch (OID)'), r.div),
          field(t('Teilen'), r.dmode)),
        h('div', { class: 'pv-grid2' },
          field(t('Warnung'), r.warn), field(t('Fehler'), r.crit), field(t('Richtung'), r.dir),
          field(t('Text in Ordnung bei'), r.ok, t('nur für Text: erlaubte Werte, mit Komma'))));
      r.el = h('div', { class: 'pv-row' },
        h('div', { class: `pv-line${kind === 'snmp' ? ' snmp' : ''}` }, r.label, r.src, kind === 'snmp' ? r.mode : null, r.kind, r.agg, r.pv, del),
        more);
      for (const el of [r.src, r.kind, r.agg, r.scale, r.div, r.dmode, r.mode]) { el.addEventListener('input', () => paintPreview(r)); el.addEventListener('change', () => paintPreview(r)); }
      r.get = () => ({ label: r.label.value.trim() || r.src.value.trim(), src: r.src.value.trim(), mode: r.mode.value, kind: r.kind.value, agg: r.agg.value,
        scale: r.scale.value === '' ? 1 : Number(r.scale.value), unit: r.unit.value, div: r.div.value.trim(), div_mode: r.dmode.value,
        warn: r.warn.value === '' ? undefined : Number(r.warn.value), crit: r.crit.value === '' ? undefined : Number(r.crit.value), dir: r.dir.value, ok: r.ok.value });
      rows.push(r);
      list.append(r.el);
      paintPreview(r);
      paintEmpty();
      return r;
    }
    function paintPreview(r) {
      const fetch = preview?.();
      if (!fetch) { put(r.pv); return; }
      const v = previewValue(r.get(), fetch);
      r.pv.className = `pv-preview mono small${v.error ? ' warn-text' : ''}`;
      r.pv.title = v.counter ? t('Zähler: Rohwert – gemessen wird der Zuwachs pro Sekunde') : '';
      put(r.pv, v.error ? v.error : v.text !== undefined ? `= ${v.text || '""'}` : `= ${valueText(v.value, r.unit.value)}${v.counter ? ' ↗' : ''}`);
    }
    const paintEmpty = () => { empty.hidden = rows.length > 0; };
    for (const c of values) addRow(c);
    paintEmpty();
    const el = h('div', { class: 'pv-editor' }, list, empty,
      h('div', {}, h('button', { class: 'btn small-btn', onclick: () => addRow({}).label.focus() }, t('Wert hinzufügen'))));
    return { el, add: addRow, get: () => rows.map(r => r.get()).filter(v => v.src || kind === 'api'), refreshPreview: () => rows.forEach(paintPreview), count: () => rows.length };
  }

  // ---------- Antwort als Baum: Klick auf einen Wert legt ihn an ----------
  function treeView(doc, onPick) {
    const wrap = h('div', { class: 'pv-tree mono small' });
    const keyPath = (base, k) => (base ? `${base}.${k}` : String(k));
    const node = (val, path, label, depth, inArray) => {
      if (val !== null && typeof val === 'object') {
        const isArr = Array.isArray(val);
        const entries = isArr ? val.slice(0, 50).map((v, i) => [i, v]) : Object.entries(val).slice(0, 200);
        const det = h('details', { class: 'pv-node', open: depth < 2 });
        const sum = h('summary', {}, h('span', { class: 'pv-key' }, label), h('span', { class: 'muted' }, isArr ? ` [${val.length}]` : ' {…}'));
        if (isArr && val.length) sum.append(h('button', { class: 'link-btn pv-add', title: t('Anzahl der Einträge als Wert'), onclick: e => { e.preventDefault(); onPick({ src: `${path}[*]`, agg: 'count', label: t('Anzahl {0}', label) }); } }, t('+ Anzahl')));
        det.append(sum, h('div', { class: 'pv-kids' }, entries.map(([k, v]) => node(v, isArr ? `${path}[${k}]` : keyPath(path, k), isArr ? `[${k}]` : k, depth + 1, isArr || inArray)),
          isArr && val.length > 50 ? h('div', { class: 'muted' }, t('… und {0} weitere', val.length - 50)) : null));
        return det;
      }
      const shown = typeof val === 'string' ? `"${val.length > 80 ? `${val.slice(0, 80)}…` : val}"` : String(val);
      const isNum = numOf(val) !== null && typeof val !== 'boolean' && (typeof val === 'number' || /^\s*-?\d+([.,]\d+)?\s*$/.test(String(val)));
      const leafLabel = String(label).replace(/^\[|\]$/g, '');
      const all = inArray ? path.replace(/\[\d+\](?!.*\[\d+\])/, '[*]') : null;
      return h('div', { class: 'pv-leaf' },
        h('button', { class: 'pv-pick', title: t('Als Wert übernehmen'), onclick: () => onPick({ src: path, label: leafLabel, kind: isNum ? 'number' : 'text' }) },
          h('span', { class: 'pv-key' }, label), h('span', { class: 'muted' }, ': '), h('span', { class: isNum ? 'pv-num' : 'pv-str' }, shown)),
        all ? h('button', { class: 'link-btn pv-add', title: t('Diesen Wert aus allen Einträgen der Liste'), onclick: () => onPick({ src: all, label: leafLabel, kind: isNum ? 'number' : 'text', agg: isNum ? 'sum' : 'first' }) }, t('+ aus allen')) : null);
    };
    if (doc === null || typeof doc !== 'object') put(wrap, h('div', {}, String(doc).slice(0, 5000)));
    else put(wrap, node(doc, '', Array.isArray(doc) ? t('Antwort (Liste)') : t('Antwort'), 0, false));
    // Pfad der Wurzel ist leer: Kinder bekommen „key“ bzw. „[0]“
    return wrap;
  }

  // ---------- Auftrag an eine Probe: stellen, auf Antwort warten ----------
  async function runJob(probeId, body, statusEl) {
    const j = await api('POST', `${API}/probes/${probeId}/jobs`, body);
    const t0 = Date.now();
    for (;;) {
      const secs = Math.round((Date.now() - t0) / 1000);
      if (statusEl) put(statusEl, h('span', { class: 'muted small' }, t('Warte auf die Probe … {0} s (holt den Auftrag spätestens nach {1} s ab)', secs, j.wait_s)));
      await new Promise(r => setTimeout(r, 2000));
      const r = await api('GET', `${API}/probe-jobs/${j.id}`);
      if (r.status === 'done') { if (statusEl) put(statusEl); return r.result; }
      if (r.status === 'error') throw new Error(r.error || t('Die Probe konnte den Auftrag nicht ausführen'));
      if (Date.now() - t0 > 11 * 60000) throw new Error(t('Die Probe hat nicht geantwortet'));
    }
  }
  function probePicker(probes, preferIds = []) {
    const usable = probes.filter(p => p.enrolled && !p.disabled);
    const first = usable.find(p => preferIds.includes(p.id) && p.online) || usable.find(p => p.online) || usable[0];
    return selectEl(usable.length ? usable.map(p => [String(p.id), `${p.name}${p.online ? '' : ` (${t('meldet sich nicht')})`}`]) : [['', t('keine eingerichtete Probe')]], first ? String(first.id) : '');
  }

  // Antwort holen / einfügen, als Baum zeigen; onDoc(fetch) meldet die ausgewertete Antwort
  function responsePanel({ probes, preferIds, jobBody, format, onPick, onDoc }) {
    const probeSel = probePicker(probes, preferIds());
    const status = h('div', {});
    const out = h('div', {});
    const paste = h('textarea', { class: 'mono pv-paste', rows: 6, placeholder: t('Antwort hier einfügen (JSON oder XML), z. B. aus dem Browser oder der Doku des Geräts') });
    const show = (text, ctype, meta) => {
      let parsed;
      try { parsed = parseBody(text, format(), ctype); } catch (err) { put(out, h('div', { class: 'kv-error' }, t('Antwort nicht lesbar: {0}', err.message)), h('pre', { class: 'dns-code pv-raw' }, String(text).slice(0, 4000))); onDoc(null); return; }
      const { doc, fmt } = parsed;
      const fetch = fmt === 'text' ? src => (src ? [...String(doc).matchAll(new RegExp(src, 'g'))].map(m => m[1] ?? m[0]) : [doc]) : src => pathEval(doc, src);
      onDoc(fetch);
      put(out,
        h('div', { class: 'muted small' }, [meta, fmt.toUpperCase(), t('Klick auf einen Wert übernimmt ihn unten')].filter(Boolean).join(' · ')),
        fmt === 'text' ? h('pre', { class: 'dns-code pv-raw' }, String(doc).slice(0, 4000)) : treeView(doc, onPick));
    };
    const fetchBtn = h('button', { class: 'btn small-btn' }, t('Antwort von der Probe holen'));
    fetchBtn.addEventListener('click', async () => {
      if (!probeSel.value) { toast(t('Erst eine Probe einrichten'), 'error'); return; }
      fetchBtn.disabled = true;
      try {
        const body = jobBody();
        const r = await runJob(Number(probeSel.value), body, status);
        if (r.status >= 400) toast(t('Das Gerät antwortet mit HTTP {0} – Adresse und Schlüssel prüfen', r.status), 'error');
        show(r.body, r.ctype, `HTTP ${r.status} · ${Math.round(r.ms)} ms${r.truncated ? ` · ${t('gekürzt')}` : ''}`);
      } catch (err) { put(status, h('div', { class: 'kv-error' }, err.message)); } finally { fetchBtn.disabled = false; }
    });
    const pasteBtn = h('button', { class: 'btn small-btn', onclick: () => { if (paste.value.trim()) show(paste.value, '', t('eingefügt')); } }, t('Anzeigen'));
    return h('div', { class: 'pv-response' },
      h('div', { class: 'pv-fetch' }, h('label', { class: 'small muted' }, t('über Probe')), probeSel, fetchBtn),
      status,
      h('details', { class: 'dhcp-howto' }, h('summary', {}, t('Beispiel-Antwort einfügen')), paste, h('div', {}, pasteBtn)),
      out);
  }

  // ---------- SNMP: Interfaces holen, OIDs erkunden ----------
  function snmpTools({ probes, preferIds, jobBody, ifField, onPick }) {
    const probeSel = probePicker(probes, preferIds());
    const status = h('div', {});
    const out = h('div', {});
    const oid = input('1.3.6.1.2.1.1', { class: 'mono', placeholder: '1.3.6.1.4.1.9.9.109' });
    const ifBtn = h('button', { class: 'btn small-btn' }, t('Interfaces von der Probe holen'));
    const walkBtn = h('button', { class: 'btn small-btn' }, t('OIDs erkunden'));
    const go = async (btn, body, fill) => {
      if (!probeSel.value) { toast(t('Erst eine Probe einrichten'), 'error'); return; }
      btn.disabled = true;
      try { fill(await runJob(Number(probeSel.value), { ...jobBody(), ...body }, status)); } catch (err) { put(status, h('div', { class: 'kv-error' }, err.message)); } finally { btn.disabled = false; }
    };
    ifBtn.addEventListener('click', () => go(ifBtn, { kind: 'snmp_ifaces' }, r => {
      const chosen = new Set(ifField.value.split(',').map(s => s.trim()).filter(Boolean));
      const boxes = (r.interfaces || []).map(i => {
        const cb = h('input', { type: 'checkbox', checked: chosen.has(i.name) || chosen.has(String(i.idx)) });
        cb.addEventListener('change', () => {
          const set = new Set(ifField.value.split(',').map(s => s.trim()).filter(Boolean));
          if (cb.checked) set.add(i.name); else { set.delete(i.name); set.delete(String(i.idx)); }
          ifField.value = [...set].join(', ');
        });
        return h('label', { class: 'cfg-row pv-if' }, cb, h('span', { class: 'mono' }, i.name), h('span', { class: `chip tiny${i.oper === 'up' ? '' : ' warn'}` }, i.oper), h('span', { class: 'muted small' }, [i.alias, i.speed ? `${fmtNum(i.speed / 1e6)} Mbit/s` : ''].filter(Boolean).join(' · ')));
      });
      put(out, h('div', { class: 'muted small' }, t('{0} Interfaces – Haken setzen übernimmt sie ins Feld „Interfaces“ (leer = alle verbundenen)', boxes.length)), h('div', { class: 'cfg-list pv-iflist' }, boxes));
    }));
    walkBtn.addEventListener('click', () => go(walkBtn, { kind: 'snmp_walk', oid: oid.value }, r => {
      const rows = r.rows || [];
      put(out,
        h('div', { class: 'muted small' }, rows.length ? t('{0} Einträge unter {1}{2} – „+“ legt einen Wert an, „+ Tabelle“ fasst alle Zeilen der Spalte zusammen', rows.length, r.oid, r.more ? ` (${t('gekürzt')})` : '') : t('Unter dieser OID liefert das Gerät nichts.')),
        rows.length ? h('div', { class: 'ipam-table-wrap pv-walk' }, h('table', { class: 'ipam-table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'OID'), h('th', {}, t('Wert')), h('th', {}))),
          h('tbody', {}, rows.map(([o, v]) => {
            const col = o.replace(/\.\d+$/, '');
            return h('tr', {}, h('td', { class: 'mono small' }, o), h('td', { class: 'mono small' }, v),
              h('td', { class: 'nowrap' },
                h('button', { class: 'link-btn', onclick: () => onPick({ src: o, mode: 'get', label: o.split('.').slice(-2).join('.'), kind: numOf(v) !== null && /^-?\d+(\.\d+)?$/.test(String(v).trim()) ? 'number' : 'text' }) }, '+'), ' ',
                h('button', { class: 'link-btn', title: t('alle Zeilen dieser Spalte (walk)'), onclick: () => onPick({ src: col, mode: 'walk', agg: 'avg', label: col.split('.').slice(-2).join('.') }) }, t('+ Tabelle'))));
          })))) : null);
    }));
    return h('div', { class: 'pv-response' },
      h('div', { class: 'pv-fetch' }, h('label', { class: 'small muted' }, t('über Probe')), probeSel, ifBtn),
      h('div', { class: 'pv-fetch' }, h('label', { class: 'small muted' }, 'OID'), oid, walkBtn),
      helpBox(t('Oft gebraucht: 1.3.6.1.2.1.1 System · 1.3.6.1.2.1.25.3.3.1.2 CPU (HOST-RESOURCES) · 1.3.6.1.4.1.2021 net-snmp (Last, Speicher) · 1.3.6.1.4.1.9 Cisco · 1.3.6.1.4.1.25461 Palo Alto')),
      status, out);
  }
  const helpBox = (...kids) => h('div', { class: 'dns-help' }, icon('mdi-information-outline', '', 'sm'), h('div', {}, ...kids));

  return { loadProfiles, profilesNow, valuesEditor, treeView, responsePanel, snmpTools, runJob, probePicker };
}
