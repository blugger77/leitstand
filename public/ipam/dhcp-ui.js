import { createSideSplit } from './sidesplit.js';
import { t, locale } from './i18n.js';
import { ensureBarFade } from './barfade.js';
import { showTip } from './chart-tip.js';
import { zf, zAbbr, zp, zMidnight, toLocal, fromLocal } from './tz.js';
import { createTimeRange } from './timerange.js';
// Raster auf der Wandzeit der Anzeige (volle Stunden, Mitternacht – mit Sommerzeit)
const gridAt = (a, b, stp) => { const out = []; for (let l = Math.ceil(toLocal(a) / stp) * stp; ; l += stp) { const r = fromLocal(l); if (r > b) break; if (r >= a) out.push(r); } return out; };

// DHCP im Netzplan: Übersicht aller Scopes (Auslastung, Spitzen, Verlauf), Scope-Details mit Grafik,
// Scopes anlegen/bearbeiten, Reservierungen, Abgleich mit DHCP-Servern (Kea …) und Import aus ISC (config.xml).
// Wird erst geladen, wenn DHCP gebraucht wird.

const SECTION_KEY = 'leitstand.ipam.dhcp';
const LEASES = () => [[3600, '1 h'], [14400, '4 h'], [43200, '12 h'], [86400, t('1 Tag')], [604800, t('7 Tage')]];

const parseV4 = s => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(s || '').trim());
  if (!m) return null;
  const p = m.slice(1).map(Number);
  return p.every(x => x <= 255) ? ((p[0] * 256 + p[1]) * 256 + p[2]) * 256 + p[3] : null;
};
const fmtV4 = n => [24, 16, 8, 0].map(s => Math.floor(n / 2 ** s) % 256).join('.');
const poolSize = pools => pools.reduce((n, [f, to]) => { const a = parseV4(f); const b = parseV4(to); return a !== null && b !== null && b >= a ? n + b - a + 1 : n; }, 0);
const inPools = (pools, v) => pools.some(([f, to]) => { const a = parseV4(f); const b = parseV4(to); return a !== null && b !== null && v >= a && v <= b; });
// Lokal vergebene (meist zufällige) MAC: zweites Bit des ersten Bytes
const localMac = mac => { const hex = String(mac || '').replace(/[^0-9a-f]/gi, ''); return hex.length === 12 && (parseInt(hex[1], 16) & 2) !== 0; };
const pctText = p => `${(p ?? 0).toLocaleString(locale(), { maximumFractionDigits: 1 })} %`;
// Dauer lesbar: 4000 s → „1 h 6 min“, 86400 → „1 Tag“
const duration = sec => {
  if (sec % 86400 === 0) return sec === 86400 ? t('1 Tag') : t('{0} Tage', sec / 86400);
  const d = Math.floor(sec / 86400);
  const hh = Math.floor((sec % 86400) / 3600);
  const mm = Math.floor((sec % 3600) / 60);
  const ss = sec % 60;
  return [d ? (d === 1 ? t('1 Tag') : t('{0} Tage', d)) : '', hh ? `${hh} h` : '', mm ? `${mm} min` : '', ss && !d && !hh ? `${ss} s` : ''].filter(Boolean).join(' ');
};
const leaseText = (sec, def = null) => (sec ? duration(sec) : def ? t('Standard des Servers ({0})', duration(def)) : t('Standard des Servers'));

// SVG-Elemente (Grafik, Verlaufslinie)
const S = (tag, attrs = {}, ...kids) => {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) n.setAttribute(k, v);
  kids.flat().forEach(k => { if (k !== null && k !== undefined) n.append(k); });
  return n;
};

// Rückmeldung zu den Kea-Interfaces nach dem Übertragen (neuer Scope → Interface dazu, gelöschter → weg)
function ifaceText(x) {
  if (!x) return '';
  return [
    x.added?.length ? t('Kea hört jetzt auch auf: {0}', x.added.join(', ')) : '',
    x.removed?.length ? t('Kea hört nicht mehr auf: {0}', x.removed.join(', ')) : '',
    x.missing?.length ? t('Kein Interface der Firewall liegt in {0} – dort bitte selbst zuordnen', x.missing.join(', ')) : '',
    x.added?.length && x.keaOff ? t('Kea selbst ist auf der Firewall aus – einschalten unter Dienste › Kea DHCP › Kea DHCPv4') : '',
    x.error ? t('Interfaces nicht angepasst: {0}', t(x.error)) : ''
  ].filter(Boolean).join(' · ');
}

export function createDhcpUI(ctx) {
  ensureBarFade();
  // Maus-x in Layout-Pixeln des Elements (die Ansicht kann per CSS-zoom vergrößert sein)
  const zoomOf = el => { const r = el.getBoundingClientRect(); const w = Number(el.getAttribute?.('width')) || el.clientWidth || r.width; return (r.width / w) || 1; };
  const localX = (e, el) => (e.clientX - el.getBoundingClientRect().left) / zoomOf(el);

  const { h, api, toast, openModal, confirmDialog, icon, svgIcon, API, act, footer, field, input, selectEl, goToNet, when, ago } = ctx;
  const split = createSideSplit({ h, key: 'leitstand.ipam.dhcp.sidew', def: 300 });
  const model = () => ctx.model();
  let data = { scopes: [], servers: [] };
  let section = (() => { try { return localStorage.getItem(SECTION_KEY) || 'dash'; } catch { return 'dash'; } })();
  let filter = 'all';
  let query = '';
  let container = null;
  let diffCache = null;
  const leaseAsked = new Set();

  // Seitenleiste: zugeklappte Standorte/Gruppen (gemerkt) und Suche
  const CLOSED_KEY = 'leitstand.ipam.dhcp.closed';
  const closedGroups = new Set((() => { try { return JSON.parse(localStorage.getItem(CLOSED_KEY) || '[]'); } catch { return []; } })());
  const saveClosed = () => { try { localStorage.setItem(CLOSED_KEY, JSON.stringify([...closedGroups])); } catch { /* egal */ } };
  let scopeQ = '';
  const setSection = s => { section = s; diffCache = null; try { localStorage.setItem(SECTION_KEY, s); } catch { /* egal */ } paint(); };
  const netOf = s => model().nets.get(s.net_id);
  const visible = s => { const n = netOf(s); return !!n && ctx.spaceVisible(n.space.id); };
  const scopes = () => data.scopes.filter(visible);
  const servers = () => data.servers.filter(sv => ctx.spaceVisible(sv.space_id));
  const canWrite = s => { const n = netOf(s); return !!n && ctx.writable(n); };
  const overWarn = s => !s.full_ok && (s.peak24?.pct ?? s.current?.pct ?? 0) >= s.warn_pct;
  const isException = s => s.full_ok || s.warn_pct !== 85;
  const modal = (title, body, okLabel, onOk, opts = {}) => {
    const m = openModal({ title, body, wide: opts.wide });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, okLabel, () => onOk(m), opts.extra || [])));
    return m;
  };

  async function load() {
    data = await api('GET', `${API}/dhcp`);
  }

  // ---------- Bausteine ----------

  function bar(p, s) {
    const lvl = s?.full_ok ? 'full-ok' : p >= (s?.warn_pct ?? 85) ? 'warn' : p >= (s?.warn_pct ?? 85) * 0.8 ? 'near' : 'ok';
    return h('span', { class: `dhcp-bar ${lvl}` }, h('span', { style: { width: `${Math.min(100, p || 0)}%` } }));
  }
  const usageCell = (u, s) => (u
    ? h('td', { class: 'nowrap', title: t('{0} von {1} Adressen im Pool', u.used, u.size) }, bar(u.pct, s), h('span', { class: 'mono small' }, pctText(u.pct)))
    : h('td', { class: 'muted', title: t('Noch keine Leases abgerufen – Abgleich mit DHCP-Leases einrichten') }, '–'));

  // Verlauf der letzten 24 Stunden: eine Säule je Stunde, Skala je Scope (höchster Wert oben, mindestens 10 %)
  function spark(points, s) {
    const w = 96;
    const hgt = 24;
    const now = Date.now();
    const byHour = new Map((points || []).map(p => [Date.parse(p.hour), p.pct]));
    const start = Math.floor(now / 3600000) * 3600000 - 23 * 3600000;
    const vals = Array.from({ length: 24 }, (_, i) => byHour.get(start + i * 3600000));
    if (!vals.some(v => v !== undefined)) return h('span', { class: 'muted small' }, '–');
    const top = Math.max(10, ...vals.filter(v => v !== undefined));
    const bw = w / 24;
    const lvl = v => (s.full_ok ? 'full-ok' : v >= s.warn_pct ? 'warn' : v >= s.warn_pct * 0.8 ? 'near' : 'ok');
    return S('svg', { class: 'dhcp-spark', viewBox: `0 0 ${w} ${hgt}`, width: w, height: hgt },
      S('title', {}, t('Höchster Wert der letzten 24 h: {0}', pctText(Math.max(...vals.filter(v => v !== undefined))))),
      ...vals.map((v, i) => (v === undefined ? null : S('rect', {
        x: (i * bw + 0.5).toFixed(1), width: (bw - 1).toFixed(1),
        y: (hgt - Math.max(1.5, (v / top) * (hgt - 2))).toFixed(1), height: Math.max(1.5, (v / top) * (hgt - 2)).toFixed(1), class: `b ${lvl(v)}`
      }))).filter(Boolean));
  }

  function syncChip(s) {
    if (!s.server_id) return h('span', { class: 'chip tiny muted-chip', title: t('Keinem DHCP-Server zugeordnet – nur im Plan') }, t('nur Plan'));
    const map = { new: [t('nicht übertragen'), 'pend'], changed: [t('Änderungen offen'), 'pend'], drift: [t('weicht ab'), 'drift'], ok: [t('übertragen'), 'ok'] };
    const [label, cls] = map[s.sync] || [s.sync, ''];
    return h('span', { class: `chip tiny sync-${cls}`, title: t('Server: {0}', s.server) }, label);
  }

  const vlanText = s => (s.vlan_id ? `VLAN ${s.vlan_id}` : '');
  const poolText = s => s.pools.map(p => `${p[0]} – ${p[1]}`).join(', ');

  // ---------- Übersicht ----------

  const SORTS = {
    network: (a, b) => cmpNet(a, b), name: (a, b) => (a.name || a.net_name).localeCompare(b.name || b.net_name),
    size: (a, b) => a.size - b.size, free: (a, b) => freeOf(a) - freeOf(b), res: (a, b) => a.reservations - b.reservations,
    now: (a, b) => (a.current?.pct ?? -1) - (b.current?.pct ?? -1), p24: (a, b) => (a.peak24?.pct ?? -1) - (b.peak24?.pct ?? -1),
    p7: (a, b) => (a.peak7d?.pct ?? -1) - (b.peak7d?.pct ?? -1), all: (a, b) => (a.peakAll?.pct ?? -1) - (b.peakAll?.pct ?? -1),
    server: (a, b) => (a.server || '').localeCompare(b.server || '') || a.sync.localeCompare(b.sync)
  };
  const cmpNet = (a, b) => { const x = parseV4(a.network.split('/')[0]); const y = parseV4(b.network.split('/')[0]); return x - y; };
  const freeOf = sc => (sc.current ? sc.size - sc.current.used : sc.size);
  const picked = new Set();
  const groupsOf = list => [...new Set(list.map(x => x.grp).filter(Boolean))].sort((a, b) => a.localeCompare(b));

  // Mehrere Scopes gemeinsam ändern: nur angehakte Felder werden gesetzt
  function bulkDialog(list) {
    if (!list.length) return;
    const all = scopes();
    const row = (label, ctl, help = '') => {
      const on = h('input', { type: 'checkbox' });
      const mark = () => { on.checked = true; };
      ctl.addEventListener('input', mark);
      ctl.addEventListener('change', mark);
      return { on, el: h('div', { class: 'bulk-edit-row' }, h('label', { class: 'check-row' }, on, h('span', {}, label)), h('div', {}, ctl, help ? h('div', { class: 'help' }, help) : null)) };
    };
    // Werte vorbelegen, wenn alle gleich sind
    const same = f => { const v = list.map(f); return v.every(x => JSON.stringify(x) === JSON.stringify(v[0])) ? v[0] : undefined; };
    const leaseSel = selectEl([['', t('Standard des Servers')], ...LEASES().map(([v, l]) => [String(v), l]), ['custom', t('eigener Wert (Sekunden) …')]],
      same(x => x.lease_time) === undefined ? '' : (same(x => x.lease_time) && !LEASES().some(([v]) => v === same(x => x.lease_time)) ? 'custom' : String(same(x => x.lease_time) || '')));
    const leaseNum = input(same(x => x.lease_time) ?? '', { class: 'mono', type: 'number', min: 60, placeholder: t('Sekunden') });
    leaseNum.hidden = leaseSel.value !== 'custom';
    leaseSel.addEventListener('change', () => { leaseNum.hidden = leaseSel.value !== 'custom'; });
    const lease = row(t('Lease-Zeit'), h('div', { class: 'dhcp-inline-grp' }, leaseSel, leaseNum));
    const domainIn = input(same(x => x.domain) ?? '', { placeholder: t('z. B. home.lan') });
    const domain = row(t('Domain'), domainIn);
    const dnsIn = input((same(x => x.dns) || []).join?.(', ') ?? '', { class: 'mono', placeholder: t('z. B. 10.0.8.1, 1.1.1.1') });
    const dns = row(t('DNS-Server'), dnsIn, t('Mehrere mit Komma trennen.'));
    const warnNum = input(same(x => x.warn_pct) ?? 85, { class: 'mono', type: 'number', min: 1, max: 100 });
    const fullOk = h('input', { type: 'checkbox', checked: same(x => x.full_ok) === true });
    const warn = row(t('Warnschwelle (%)'), h('div', { class: 'dhcp-warn-row' }, warnNum, h('label', { class: 'check-row' }, fullOk, h('span', {}, t('voll ist normal')))));
    const spaces = new Set(list.map(x => x.space_id));
    const srvList = servers().filter(x => spaces.size === 1 && spaces.has(x.space_id));
    const srvSel = selectEl([['', t('keiner – nur im Plan')], ...srvList.map(x => [String(x.id), x.name])], String(same(x => x.server_id) ?? ''));
    const srv = row(t('DHCP-Server'), srvSel,
      spaces.size > 1 ? t('Scopes aus verschiedenen Bereichen – nur „keiner“ möglich.') : '');
    const grpIn = input(same(x => x.grp) ?? '', { placeholder: t('z. B. IoT, Kunden, Standort Wien – leer = keine Gruppe'), list: 'dhcp-groups' });
    const grp = row(t('Gruppe'), h('div', {}, grpIn, h('datalist', { id: 'dhcp-groups' }, groupsOf(all).map(g => h('option', { value: g })))));
    const rows = [lease, domain, dns, warn, srv, grp];
    const names = h('div', { class: 'muted small bulk-scope-list' }, list.map(x => `${x.network}${x.name ? ` (${x.name})` : ''}`).join(' · '));
    modal(t('{0} Scopes gemeinsam ändern', list.length), h('div', {},
      h('p', { class: 'muted small' }, t('Nur angehakte Felder werden geändert (Häkchen setzt sich beim Bearbeiten von selbst). Eine Aktion – rückgängig machbar. Bei „sofort übertragen“ geht es danach gleich zur Firewall.')),
      names,
      ...rows.map(r => r.el)), t('Übernehmen'), m => {
      const changes = {};
      if (lease.on.checked) changes.lease_time = leaseSel.value === 'custom' ? Number(leaseNum.value) || null : leaseSel.value ? Number(leaseSel.value) : null;
      if (domain.on.checked) changes.domain = domainIn.value;
      if (dns.on.checked) changes.dns = dnsIn.value;
      if (warn.on.checked) { changes.warn_pct = Number(warnNum.value) || 85; changes.full_ok = fullOk.checked; }
      if (srv.on.checked) changes.server_id = srvSel.value ? Number(srvSel.value) : null;
      if (grp.on.checked) changes.grp = grpIn.value;
      if (!Object.keys(changes).length) return toast(t('Nichts zum Ändern ausgewählt'), 'error');
      act(() => api('POST', `${API}/dhcp/scopes/bulk`, { ids: list.map(x => x.id), changes }), r => t('{0} Scopes geändert', r.updated), () => { m.close(); picked.clear(); refresh(); return null; });
    }, { wide: true });
  }

  let sortKey = 'network';
  let sortDir = 1;

  function overview() {
    const all = scopes();
    const q = query.trim().toLowerCase();
    let list = all.filter(s => !q || [s.network, s.name, s.net_name, vlanText(s), poolText(s), s.server, s.domain, s.gateway].some(x => String(x || '').toLowerCase().includes(q)));
    if (filter === 'warn') list = list.filter(overWarn);
    if (filter === 'exceptions') list = list.filter(isException);
    if (filter === 'pending') list = list.filter(s => s.server_id && s.sync !== 'ok');
    if (filter.startsWith('g:')) list = list.filter(s => s.grp === filter.slice(2));
    list = [...list].sort((a, b) => SORTS[sortKey](a, b) * sortDir || cmpNet(a, b));
    if (filter === 'top') list = list.filter(s => !s.full_ok).sort((a, b) => (b.peak7d?.pct ?? 0) - (a.peak7d?.pct ?? 0)).slice(0, 10);
    const count = f => all.filter(f).length;
    const chip = (id, label, n) => h('button', { class: `chip${filter === id ? ' on' : ''}`, onclick: () => { filter = id; paint(); } }, n === null ? label : `${label} (${n})`);
    const search = input(query, { class: 'dhcp-search', type: 'search', placeholder: t('Scopes suchen: Netz, Name, VLAN, Pool, Domain …') });
    search.addEventListener('input', () => { query = search.value; const pos = search.selectionStart; paint(); const el = container.querySelector('.dhcp-search'); el?.focus(); el?.setSelectionRange(pos, pos); });
    // Kennzahlen
    const totalSize = all.reduce((n, s) => n + s.size, 0);
    const used = all.reduce((n, s) => n + (s.current?.used || 0), 0);
    const kpi = (label, value, sub, onclick, cls = '') => h('button', { class: `dhcp-kpi${cls}`, onclick, disabled: !onclick }, h('span', { class: 'info-key' }, label), h('strong', {}, value), sub ? h('span', { class: 'muted small' }, sub) : null);
    const head = (key, label, cls = '') => h('th', {
      class: `sortable${sortKey === key ? ' on' : ''} ${cls}`, title: t('Sortieren'),
      onclick: () => { if (sortKey === key) sortDir = -sortDir; else { sortKey = key; sortDir = ['network', 'name', 'server'].includes(key) ? 1 : -1; } paint(); }
    }, label, sortKey === key ? h('span', { class: 'sort-arrow' }, sortDir > 0 ? ' ▲' : ' ▼') : null);
    const pctCell = (u, s, withBar = true) => (u
      ? h('td', { class: 'nowrap num', title: `${t('{0} von {1} Adressen im Pool', u.used, u.size)}${u.res ? t(' (davon {0} reserviert)', u.res) : ''}` }, h('span', { class: `mono${withBar ? '' : ` lvl-${!s.full_ok && u.pct >= s.warn_pct ? 'warn' : !s.full_ok && u.pct >= s.warn_pct * 0.8 ? 'near' : 'ok'}`}` }, pctText(u.pct)), withBar ? bar(u.pct, s) : null)
      : h('td', { class: 'muted num' }, '–'));
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-ip-network-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('DHCP-Scopes'))),
        h('div', { class: 'net-chips' },
          h('button', { class: 'btn small-btn', onclick: () => pickNetDialog() }, t('Scope anlegen …')))),
      all.length ? h('div', { class: 'dhcp-kpis' },
        kpi(t('Scopes'), String(all.length), t('{0} Adressen in Pools', totalSize), () => { filter = 'all'; paint(); }),
        kpi(t('Vergeben jetzt'), totalSize ? pctText(Math.round((used / totalSize) * 1000) / 10) : '–', t('{0} von {1}', used, totalSize)),
        kpi(t('Über Schwelle'), String(count(overWarn)), t('Spitze 24 h über der Warnschwelle'), count(overWarn) ? () => { filter = 'warn'; paint(); } : null, count(overWarn) ? ' warn' : ''),
        kpi(t('Nicht übertragen'), String(count(s => s.server_id && s.sync !== 'ok')), t('Änderungen offen oder neu'), count(s => s.server_id && s.sync !== 'ok') ? () => { filter = 'pending'; paint(); } : null, count(s => s.server_id && s.sync !== 'ok') ? ' pend' : '')) : null,
      h('div', { class: 'ipam-tabbar dhcp-filterbar' },
        search,
        h('div', { class: 'filter-chips' },
          chip('all', t('Alle'), all.length),
          chip('top', t('Top 10'), null),
          chip('warn', t('Über Schwelle'), count(overWarn)),
          chip('pending', t('Nicht übertragen'), count(s => s.server_id && s.sync !== 'ok')),
          chip('exceptions', t('Ausnahmen'), count(isException)),
          ...groupsOf(all).map(g => chip(`g:${g}`, t('Gruppe {0}', g), count(x => x.grp === g)))),
        h('span', { class: 'tb-space' }),
        h('span', { class: 'muted small' }, t('{0} von {1}', list.length, all.length))),
      // Mehrfachauswahl: gemeinsam ändern
      picked.size ? h('div', { class: 'bulk-bar' },
        h('span', { class: 'bulk-count' }, t('{0} ausgewählt', picked.size)),
        h('span', { class: 'muted small bulk-hint' }, t('Lease-Zeit, Domain, DNS, Warnschwelle, Server oder Gruppe für alle markierten Scopes setzen.')),
        h('span', { class: 'tb-space' }),
        h('button', { class: 'btn small-btn primary', onclick: () => bulkDialog([...picked].map(id => all.find(x => x.id === id)).filter(Boolean)) }, t('Gemeinsam ändern …')),
        h('button', { class: 'icon-btn', title: t('Auswahl aufheben'), onclick: () => { picked.clear(); paint(); } }, svgIcon('close'))) : null,
      list.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table dhcp-table' },
        h('thead', {}, h('tr', {},
          h('th', { class: 'pick' }, h('input', {
            type: 'checkbox', title: t('Alle angezeigten auswählen'), checked: list.length > 0 && list.every(x => picked.has(x.id)),
            onchange: e => { list.filter(canWrite).forEach(x => (e.target.checked ? picked.add(x.id) : picked.delete(x.id))); paint(); }
          })),
          head('network', t('Netz / Name')), h('th', {}, t('Pool')), head('size', t('Größe'), 'num'), head('free', t('Frei'), 'num'), head('res', t('Res.'), 'num'),
          head('now', t('Jetzt'), 'num'), head('p24', t('Spitze 24 h'), 'num'), head('p7', t('Spitze 7 Tage'), 'num'), head('all', t('Spitze gesamt'), 'num'),
          h('th', {}, t('Letzte 24 h')), head('server', t('Server')))),
        h('tbody', {}, list.map(s => h('tr', { class: `row dhcp-row${overWarn(s) ? ' dhcp-over' : ''}${picked.has(s.id) ? ' picked' : ''}`, title: t('Details öffnen'), onclick: () => setSection(`s:${s.id}`) },
          h('td', { class: 'pick', onclick: e => e.stopPropagation() }, h('input', {
            type: 'checkbox', checked: picked.has(s.id), disabled: !canWrite(s),
            onchange: e => { if (e.target.checked) picked.add(s.id); else picked.delete(s.id); paint(); }
          })),
          h('td', { class: 'dhcp-namecell' },
            h('div', {}, h('span', { class: 'mono net-link' }, s.network), vlanText(s) ? h('span', { class: 'chip tiny' }, vlanText(s)) : null,
              s.grp ? h('span', { class: 'chip tiny grp', title: t('Gruppe') }, s.grp) : null,
              s.full_ok ? h('span', { class: 'chip tiny', title: t('Kleiner Pool, der immer voll ist – keine Warnung') }, t('voll ist normal')) : null),
            s.name || s.net_name ? h('div', { class: 'muted small' }, s.name || s.net_name) : null),
          h('td', { class: 'mono small nowrap' }, s.pools.map(p => h('div', {}, `${p[0]} – ${p[1]}`))),
          h('td', { class: 'mono num' }, String(s.size)),
          h('td', { class: 'mono num' }, String(freeOf(s))),
          h('td', { class: 'mono num' }, String(s.reservations)),
          pctCell(s.current, s), pctCell(s.peak24, s), pctCell(s.peak7d, s, false),
          pctCell(s.peakAll, s, false),
          h('td', {}, spark(s.spark, s)),
          h('td', {}, syncChip(s)))))))
        : h('div', { class: 'ipam-empty muted' }, all.length ? t('Nichts in dieser Auswahl.')
          : t('Noch keine DHCP-Scopes. Rechtsklick auf ein Netz → „DHCP-Scope anlegen …“, „Scope anlegen …“ oben oder links „Aus OPNsense (ISC) übernehmen“.')));
  }

  // ---------- Dashboard ----------
  // Startseite: Plan und Abgleich, Zustand der DHCP-Server (Kea, CPU, Speicher, Platte), Auslastung aller Pools,
  // Leases und Geräte (unbekannte, zufällige MAC, ungenutzte Reservierungen)
  // Zeitraum des Dashboards wie bei den Probes (zurück, vor, eigener Zeitraum) – Werte gibt es 8 Tage
  const dashRange = createTimeRange({ h, icon, key: 'dhcp-dash', maxHours: 192, def: 24, onChange: () => paint() });
  let dashCache = null;
  const pctFmt = v => (v === null || v === undefined ? '–' : `${v.toLocaleString(locale(), { maximumFractionDigits: v < 10 ? 1 : 0 })} %`);
  const bytesText = b => (b >= 2 ** 30 ? `${(b / 2 ** 30).toLocaleString(locale(), { maximumFractionDigits: 1 })} GB` : `${Math.round((b || 0) / 2 ** 20).toLocaleString(locale())} MB`);
  const lastOf = (series, key) => { for (let i = series.length - 1; i >= 0; i--) if (series[i][key] !== null && series[i][key] !== undefined) return series[i][key]; return null; };
  // kleine Verlaufskurve (ohne Achsen) wie im DNS-Dashboard
  function line(series, key, max = 100) {
    const pts = series.map(x => x[key]).filter(v => v !== null && v !== undefined);
    if (pts.length < 2) return h('span', { class: 'dash-spark none', title: t('Verlauf ab dem nächsten Wert (alle 5 Minuten)') });
    const W = 120;
    const H = 26;
    const step = W / (series.length - 1 || 1);
    let d = '';
    series.forEach((x, i) => { const v = x[key]; if (v === null || v === undefined) return; d += `${d ? 'L' : 'M'}${(i * step).toFixed(1)},${(H - (Math.min(max, v) / max) * (H - 2) - 1).toFixed(1)}`; });
    return S('svg', { class: 'dash-spark', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' }, S('path', { d, class: 'ln' }), S('path', { d: `${d}L${W},${H}L0,${H}Z`, class: 'ar' }));
  }

  function serverTile(sv, d) {
    const hl = d?.health;
    const ser = d?.series || [];
    const open = sv.open ?? scopes().filter(x => x.server_id === sv.id && x.sync !== 'ok').length;
    const mem = hl?.mem?.total ? (hl.mem.used / hl.mem.total) * 100 : null;
    const disk = hl?.disk?.total ? ((hl.disk.total - hl.disk.free) / hl.disk.total) * 100 : null;
    const warn = [];
    if (sv.checkError) warn.push(t(sv.checkError));
    if (hl?.error) warn.push(t(hl.error));
    if (hl?.kea && !/running/.test(hl.kea)) warn.push(t('Kea läuft nicht'));
    if (hl?.cpu !== null && hl?.cpu !== undefined && hl.cpu > 80) warn.push(t('CPU hoch'));
    if (mem !== null && mem > 90) warn.push(t('Arbeitsspeicher fast voll'));
    if (disk !== null && disk > 90) warn.push(t('Platte fast voll'));
    const row = (label, value, sub, sp) => h('div', { class: 'dash-m' }, h('span', { class: 'info-key' }, label), h('span', { class: 'dash-mv' }, value, sub ? h('span', { class: 'muted small' }, ` ${sub}`) : null), sp);
    const hasSys = hl && (hl.cpu !== null || hl.mem || hl.disk);
    return h('div', { class: `dash-srv${warn.length ? ' bad' : ''}`, onclick: () => setSection(`srv:${sv.id}`) },
      h('div', { class: 'dash-srv-head' }, icon('mdi-server-network', '', 'sm'), h('strong', {}, sv.name), h('span', { class: 'chip tiny' }, sv.auto ? t('sofort übertragen') : t('mit Vorschau')), h('span', { class: 'tb-space' }),
        h('span', { class: `dash-state ${warn.length ? 'bad' : 'ok'}` }, warn.length ? t('Achtung') : t('läuft'))),
      h('div', { class: 'muted small dash-srv-meta' }, [sv.driver, hl?.kea ? t('Kea: {0}', hl.kea) : '', hl?.uptime ? t('läuft seit {0}', hl.uptime) : '',
        t('{0} Scopes', scopes().filter(x => x.server_id === sv.id).length)].filter(Boolean).join(' · ')),
      h('div', { class: 'small dash-sync' }, open ? h('span', { class: 'warn-text' }, t('{0} offene Abweichungen', open)) : t('Plan und Server gleich'),
        sv.checkedAt ? h('span', { class: 'muted' }, t(' · verglichen {0}', ago(sv.checkedAt))) : null),
      warn.length ? h('div', { class: 'dhcp-msg err small' }, warn.join(' · ')) : null,
      hasSys ? h('div', { class: 'dash-ms dash-ms3' },
        row(t('CPU'), pctFmt(hl.cpu), hl.load ? t('Last {0}', String(hl.load).split(',')[0].trim()) : '', line(ser, 'cpu')),
        row(t('Speicher'), pctFmt(mem), hl.mem ? t('{0} von {1}', bytesText(hl.mem.used), bytesText(hl.mem.total)) : '', line(ser, 'mem')),
        row(t('Platte'), pctFmt(disk), hl.disk ? t('{0} frei', bytesText(hl.disk.free)) : '', line(ser, 'disk')))
        : h('div', { class: 'muted small' }, hl?.missing?.length ? t('Systemwerte: in OPNsense dem API-Benutzer die Rechte „Diagnostics“ (System, Aktivität) geben.') : t('Noch keine Werte – sie kommen alle 5 Minuten.')));
  }

  function dashboardView() {
    const all = scopes();
    const ranges = dashRange.el();
    const wrap = h('div', { class: 'ipam-detail dns-dash' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-view-dashboard-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('DHCP-Dashboard'))),
        h('div', { class: 'net-chips' }, ranges, h('button', { class: 'btn small-btn', onclick: () => pickNetDialog() }, t('Scope anlegen …')))));
    const kpi = (label, value, sub, onclick, cls = '') => h(onclick ? 'button' : 'div', { class: `dhcp-kpi${cls}`, onclick }, h('span', { class: 'info-key' }, label), h('strong', {}, value), sub ? h('span', { class: 'muted small' }, sub) : null);
    const totalSize = all.reduce((n, x) => n + x.size, 0);
    const used = all.reduce((n, x) => n + (x.current?.used || 0), 0);
    const pend = all.filter(x => x.server_id && x.sync !== 'ok').length;
    const warnN = all.filter(overWarn).length;
    const goList = f => { filter = f; setSection('overview'); };
    wrap.append(
      h('div', { class: 'dash-sec' }, t('Plan und Abgleich')),
      h('div', { class: 'dhcp-kpis' },
        kpi(t('Scopes'), String(all.length), t('{0} Adressen in Pools', totalSize), () => goList('all')),
        kpi(t('Vergeben jetzt'), totalSize ? pctText(Math.round((used / totalSize) * 1000) / 10) : '–', t('{0} von {1}', used, totalSize)),
        kpi(t('Über Schwelle'), String(warnN), t('Spitze 24 h über der Warnschwelle'), warnN ? () => goList('warn') : null, warnN ? ' warn' : ''),
        kpi(t('Nicht übertragen'), String(pend), t('Änderungen offen oder neu'), pend ? () => goList('pending') : null, pend ? ' pend' : '')));
    if (!all.length && !servers().length) {
      wrap.append(h('div', { class: 'ipam-empty muted' }, t('Noch keine DHCP-Scopes. Rechtsklick auf ein Netz → „DHCP-Scope anlegen …“, „Scope anlegen …“ oben oder links „Aus OPNsense (ISC) übernehmen“.')));
      return wrap;
    }
    // Am vollsten: höchste Spitze der letzten 24 h
    const top = [...all].filter(x => x.current || x.peak24).sort((a, b) => (b.peak24?.pct ?? b.current?.pct ?? 0) - (a.peak24?.pct ?? a.current?.pct ?? 0)).slice(0, 8);
    const topBox = top.length ? h('div', { class: 'dns-rank dash-top' },
      h('div', { class: 'dns-rank-head' }, icon('mdi-chart-bar', '', 'sm'), h('span', { class: 'dns-rank-title' }, t('Am vollsten')), h('span', { class: 'muted small' }, t('höchste Spitze der letzten 24 h – Klick öffnet den Scope'))),
      h('div', { class: 'dns-rank-list' }, top.map(x => h('div', { class: `dash-top-row${overWarn(x) ? ' over' : ''}`, onclick: () => setSection(`s:${x.id}`) },
        h('span', { class: 'dns-rank-k' }, h('span', { class: 'dns-rank-name mono' }, x.network), h('span', { class: 'dns-rank-ip' }, x.name || x.net_name || '')),
        bar(x.current?.pct ?? 0, x),
        h('span', { class: 'mono small num' }, x.current ? pctText(x.current.pct) : '–'),
        h('span', { class: 'muted small num', title: t('Spitze 24 h') }, x.peak24 ? t('Spitze {0}', pctText(x.peak24.pct)) : ''),
        spark(x.spark, x))))) : null;
    const body = h('div', {}, h('div', { class: 'muted dns-loading' }, t('Lade …')));
    wrap.append(body);
    const spaces = [...new Set([...model().nets.values()].map(n => n.space.id))].filter(id => ctx.spaceVisible(id));
    const url = `${API}/dhcp/dashboard?${dashRange.query()}&spaces=${spaces.join(',')}`;
    // Letzte Antwort sofort zeigen (kein „Lade …“-Flackern beim automatischen Aktualisieren), dann frisch holen
    const fill = d => {
      const byId = new Map(d.servers.map(x => [x.id, x]));
      const hy = d.hygiene;
      const scopeOfIp = ip => { const v = parseV4(ip); return v === null ? null : all.find(x => inPools(x.pools, v)) || null; };
      const kids = [
        servers().length ? h('div', { class: 'dash-sec' }, t('Server')) : null,
        servers().length ? h('div', { class: 'dash-srvs' }, servers().map(sv => serverTile(sv, byId.get(sv.id)))) : null,
        h('div', { class: 'dash-sec' }, t('Auslastung')),
        topBox || h('div', { class: 'muted small' }, t('Noch keine Leases gesehen.')),
        h('div', { class: 'dash-sec' }, t('Leases und Geräte')),
        h('div', { class: 'dhcp-kpis' },
          kpi(t('Aktive Leases'), String(hy.leases), t('in den letzten {0}', d.hours === 24 ? '24 h' : d.hours === 72 ? t('3 Tagen') : t('7 Tagen'))),
          kpi(t('Unbekannte Geräte'), String(hy.unknown), t('MAC an keiner Adresse und keinem Gerät im Plan'), null, hy.unknown ? ' pend' : ''),
          kpi(t('Zufällige MAC'), String(hy.random), t('privat/zufällig (Handys, Tablets)')),
          kpi(t('Ungenutzte Reservierungen'), String(hy.unusedReservations), t('seit 30 Tagen nicht gesehen'), null, hy.unusedReservations ? ' warn' : '')),
        hy.newDevices.length || hy.unusedList.length ? h('div', { class: 'dash-two' },
          hy.newDevices.length ? h('div', { class: 'dns-rank' },
            h('div', { class: 'dns-rank-head' }, icon('mdi-new-box', '', 'sm'), h('span', { class: 'dns-rank-title' }, t('Neu aufgetaucht')), h('span', { class: 'muted small' }, hy.newCount > hy.newDevices.length ? t('{0} von {1}', hy.newDevices.length, hy.newCount) : t('unbekannte Geräte, erstmals im Zeitraum'))),
            h('div', { class: 'dns-rank-list' }, hy.newDevices.map(x => {
              const sc = scopeOfIp(x.address);
              return h('div', { class: 'dash-new-row', title: sc ? t('Zum Netz') : '', onclick: () => { const n = sc && netOf(sc); if (n) goToNet(n); } },
                h('span', { class: 'dns-rank-k' }, h('span', { class: 'dns-rank-name' }, x.hostname || t('ohne Namen')), h('span', { class: 'dns-rank-ip mono' }, x.address)),
                h('span', { class: 'mono small muted' }, x.mac, localMac(x.mac) ? h('span', { class: 'chip tiny', title: t('privat/zufällig (Handys, Tablets)') }, t('zufällig')) : null),
                h('span', { class: 'muted small num' }, ago(x.first_seen)));
            }))) : null,
          hy.unusedList.length ? h('div', { class: 'dns-rank' },
            h('div', { class: 'dns-rank-head' }, icon('mdi-bookmark-off-outline', '', 'sm'), h('span', { class: 'dns-rank-title' }, t('Ungenutzte Reservierungen')), h('span', { class: 'muted small' }, hy.unusedReservations > hy.unusedList.length ? t('{0} von {1}', hy.unusedList.length, hy.unusedReservations) : t('seit 30 Tagen nicht gesehen'))),
            h('div', { class: 'dns-rank-list' }, hy.unusedList.map(x => {
              const sc = scopeOfIp(x.address) || all.find(s2 => { const n = netOf(s2); return n && n.space.id === x.space_id && s2.network && (() => { const [b, m] = s2.network.split('/'); const v = parseV4(x.address); const bv = parseV4(b); return v !== null && bv !== null && Math.floor(v / 2 ** (32 - m)) === Math.floor(bv / 2 ** (32 - m)); })(); });
              return h('div', { class: 'dash-new-row', onclick: () => { const n = sc && netOf(sc); if (n) goToNet(n); } },
                h('span', { class: 'dns-rank-k' }, h('span', { class: 'dns-rank-name' }, x.hostname || t('ohne Namen')), h('span', { class: 'dns-rank-ip mono' }, x.address)),
                h('span', { class: 'muted small' }, sc ? sc.network : ''), h('span', {}));
            }))) : null) : null
      ];
      body.replaceChildren(...kids.filter(Boolean));
    };
    if (dashCache?.url === url) fill(dashCache.d);
    api('GET', url).then(d => {
      const same = dashCache?.url === url && JSON.stringify(dashCache.d) === JSON.stringify(d);
      dashCache = { url, d };
      if (wrap.isConnected && !same) fill(d);
    }).catch(err => { if (wrap.isConnected) body.replaceChildren(h('div', { class: 'kv-error' }, err.message)); });
    return wrap;
  }

  // ---------- Scope-Details ----------

  // Verlauf: Stufen je Stunde (Höchstwert der Stunde), echte Pixelbreite (keine verzerrte Schrift),
  // Y-Achse passt sich an (oder fest 0–100 %), Zoom: Mausrad, Ziehen verschiebt, Umschalt+Ziehen wählt einen Bereich,
  // Doppelklick setzt zurück
  function chart(points, s, hours) {
    const H = 256;
    const pad = { l: 46, r: 14, t: 14, b: 40 };
    const now = Date.now();
    const full = { from: now - hours * 3600000, to: now };
    let view = { ...full };
    let fixed100 = false;
    const HOUR = 3600000;
    const mapPt = p => ({ at: Date.parse(p.hour), pct: p.pct, used: p.used, size: p.size, res: p.res || 0, resPct: p.resPct || 0 });
    let pts = points.map(mapPt);
    // Ab einem Monat: Tageshöchstwerte (Stufen je Tag), sonst je Stunde
    const step = () => (view.to - view.from > 45 * 86400000 ? 86400000 : HOUR);
    const series = () => {
      if (step() === HOUR) return pts;
      const days = new Map();
      for (const p of pts) { const k = zMidnight(p.at); const c = days.get(k); if (!c || p.pct > c.pct) days.set(k, { ...p, at: k }); }
      return [...days.values()].sort((a, b) => a.at - b.at);
    };
    const wrap = h('div', { class: 'dhcp-chart-wrap' });
    const tools = h('div', { class: 'dhcp-chart-tools' });
    const tip = h('div', { class: 'dhcp-tip', hidden: true });
    const svgBox = h('div', { class: 'dhcp-chart-box' });
    wrap.append(tools, svgBox, tip);
    const firstAt = pts.length ? pts[0].at : null;

    // Beschriftung: Uhrzeit; bei Mitternacht bzw. ab mehreren Tagen Wochentag + Datum (zweite Zeile)
    const fmtTick = (at, span, tstep) => {
      const p = zp(at);
      const hm = zf(at, { hour: '2-digit', minute: '2-digit' });
      const day = zf(at, { weekday: 'short', day: '2-digit', month: '2-digit' });
      if (tstep < 86400000) return p.h === 0 && p.mi === 0 ? [hm, day] : [hm, ''];
      if (span <= 120 * 86400000) return [day, ''];
      return [zf(at, { month: 'short', year: '2-digit' }), ''];
    };
    // „Runde“ Abstände für die Zeitachse
    const TICKS = [HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, 86400000, 2 * 86400000, 7 * 86400000, 14 * 86400000, 30 * 86400000, 91 * 86400000];
    // Achsen-Höchstwert, der sich glatt in Viertel teilen lässt
    const niceMax = m => { for (const c of [8, 20, 40, 60, 80, 100]) if (m <= c) return c; return 100; };

    function draw() {
      const W = Math.max(320, svgBox.clientWidth || 800);
      const iw = W - pad.l - pad.r;
      const ih = H - pad.t - pad.b;
      const data = series();
      const vis = data.filter(p => p.at + step() >= view.from && p.at <= view.to);
      const peak = vis.reduce((m, p) => Math.max(m, p.pct), 0);
      const ymax = fixed100 ? 100 : niceMax(Math.max(peak * 1.2, 4));
      const x = at => pad.l + ((at - view.from) / (view.to - view.from)) * iw;
      const y = p => pad.t + ih - (Math.min(ymax, p) / ymax) * ih;
      const clip = v => Math.max(pad.l, Math.min(W - pad.r, v));
      const kids = [];
      // Y-Raster mit Prozent und Anzahl
      const size = vis[vis.length - 1]?.size || s.size;
      for (let k = 0; k <= 4; k++) {
        const p = (ymax / 4) * k;
        kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(p), y2: y(p), class: 'grid' }));
        kids.push(S('text', { x: pad.l - 8, y: y(p) + 4, class: 'lbl', 'text-anchor': 'end' }, `${p}%`));
        if (size) kids.push(S('text', { x: W - pad.r, y: y(p) - 3, class: 'lbl faint', 'text-anchor': 'end' }, k ? String(Math.round((p / 100) * size)) : ''));
      }
      // Zeitachse
      const span = view.to - view.from;
      // so fein, wie Platz ist (Beschriftungen mindestens ~80 px auseinander), dazu feine Striche dazwischen
      const tstep = TICKS.find(c => span / c <= Math.max(3, Math.floor(iw / 80))) || TICKS[TICKS.length - 1];
      const minor = [HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, 86400000].filter(m => m < tstep && tstep % m === 0).find(m => (m / span) * iw >= 12) || 0;
      // bei Tages-Beschriftung: Stunden (06, 12, 18) als Ziffern zwischen den Tagen, wenn Platz ist
      const hourNums = minor && minor < 86400000 && tstep >= 86400000 && (minor / span) * iw >= 22;
      if (minor) for (const at of gridAt(view.from, view.to, minor)) {
        kids.push(S('line', { x1: x(at), x2: x(at), y1: H - pad.b, y2: H - pad.b + 3, class: 'tick' }));
        const hh = zp(at).h;
        if (hourNums && hh) kids.push(S('text', { x: x(at), y: H - pad.b + 14, class: 'lbl hr', 'text-anchor': 'middle' }, String(hh).padStart(2, '0')));
      }
      for (const at of gridAt(view.from, view.to, tstep)) {
        const [l1, l2] = fmtTick(at, span, tstep);
        kids.push(S('line', { x1: x(at), x2: x(at), y1: pad.t, y2: H - pad.b, class: 'grid v' }));
        kids.push(S('line', { x1: x(at), x2: x(at), y1: H - pad.b, y2: H - pad.b + 5, class: 'tick' }));
        kids.push(S('text', { x: x(at), y: H - pad.b + (hourNums ? 28 : 16), class: 'lbl', 'text-anchor': 'middle' }, l1));
        if (l2) kids.push(S('text', { x: x(at), y: H - pad.b + 29, class: 'lbl faint', 'text-anchor': 'middle' }, l2));
        if (hourNums) kids.push(S('text', { x: x(at), y: H - pad.b + 14, class: 'lbl hr', 'text-anchor': 'middle' }, '00'));
      }
      // Warnschwelle (nur wenn sichtbar)
      if (!s.full_ok && s.warn_pct <= ymax) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(s.warn_pct), y2: y(s.warn_pct), class: 'warn-line' }));
      // Balken: je Stunde (bzw. je Tag) einer, Farbe nach Warnschwelle wie beim Jahresverlauf;
      // gestapelt: unten Reservierungen im Pool (immer gesperrt), darüber dynamisch vergeben. Lücken bleiben offen.
      const st = step();
      const lvl = v => (s.full_ok ? 'full-ok' : v >= s.warn_pct ? 'warn' : v >= s.warn_pct * 0.8 ? 'near' : 'ok');
      const bwPx = (st / (view.to - view.from)) * iw;
      const gap = bwPx > 6 ? Math.min(2, bwPx * 0.18) : bwPx > 2.5 ? 0.5 : 0;
      for (const p of vis) {
        const x0 = clip(x(p.at) + gap / 2);
        const x1 = clip(x(p.at + st) - gap / 2);
        if (x1 - x0 < 0.3) continue;
        const yTop = y(p.pct);
        const yRes = y(Math.min(p.resPct, p.pct));
        const base = y(0);
        const hTot = Math.max(1, base - yTop);
        const hRes = Math.max(0, base - yRes);
        kids.push(S('rect', { x: x0.toFixed(1), width: (x1 - x0).toFixed(1), y: (base - hTot).toFixed(1), height: Math.max(0, hTot - hRes).toFixed(1), class: `b ${lvl(p.pct)}`, 'data-at': p.at }));
        if (hRes > 0) kids.push(S('rect', { x: x0.toFixed(1), width: (x1 - x0).toFixed(1), y: (base - hRes).toFixed(1), height: hRes.toFixed(1), class: 'b res' }));
      }
      const sel = S('rect', { class: 'sel', x: 0, y: pad.t, width: 0, height: ih, visibility: 'hidden' });
      const hover = S('line', { class: 'hover', x1: 0, x2: 0, y1: pad.t, y2: H - pad.b, visibility: 'hidden' });
      kids.push(sel, hover);
      const svg = S('svg', { class: 'dhcp-chart', width: W, height: H, viewBox: `0 0 ${W} ${H}` }, ...kids);
      svgBox.replaceChildren(svg, vis.length ? '' : h('div', { class: 'dhcp-chart-empty muted' }, firstAt && firstAt > view.to ? t('Noch keine Werte in diesem Zeitraum') : t('Noch keine Werte in diesem Zeitraum')));
      paintTools();

      // Maus: Hinweis, Zoom, Verschieben, Bereich wählen
      const atOf = e => view.from + ((localX(e, svg) - pad.l) / iw) * (view.to - view.from);
      svg.onmousemove = e => {
        if (drag) return;
        const at = atOf(e);
        const p = vis.find(q => at >= q.at && at < q.at + st);
        if (!p) { tip.hidden = true; hover.setAttribute('visibility', 'hidden'); svg.querySelector('rect.b.on')?.classList.remove('on'); return; }
        svg.querySelector('rect.b.on')?.classList.remove('on');
        svg.querySelector(`rect.b[data-at="${p.at}"]`)?.classList.add('on');
        const from = new Date(p.at);
        // wie gestapelt: Reserviert liegt im Balken oben
        showTip(h, tip, { title: st === HOUR ? `${zf(from, { dateStyle: 'short', timeStyle: 'short' })}–${zf(p.at + st, { hour: '2-digit', minute: '2-digit' })} ${zAbbr(from)}` : zf(from, { dateStyle: 'medium' }),
          rows: [p.res ? { sw: 'dh-res', label: t('davon reserviert'), value: String(p.res) } : null, { sw: 'dh-used', label: t('belegt (max.)'), value: t('{0} von {1}', p.used, p.size) }].filter(Boolean),
          total: { label: t('Auslastung'), value: pctText(p.pct) } }, { x: x(at), top: 34, width: W });
      };
      svg.onmouseleave = () => { tip.hidden = true; hover.setAttribute('visibility', 'hidden'); svg.querySelector('rect.b.on')?.classList.remove('on'); };
      svg.onwheel = e => {
        e.preventDefault();
        const at = Math.max(view.from, Math.min(view.to, atOf(e)));
        const f = e.deltaY > 0 ? 1.35 : 1 / 1.35;
        setView(at - (at - view.from) * f, at + (view.to - at) * f);
      };
      let drag = null;
      svg.onmousedown = e => {
        e.preventDefault();
        drag = { x: localX(e, svg), from: view.from, to: view.to, at: atOf(e), select: e.shiftKey };
        const move = ev => {
          if (drag.select) {
            const lx = localX(ev, svg);
            const a = Math.min(drag.x, lx);
            sel.setAttribute('x', Math.max(pad.l, a)); sel.setAttribute('width', Math.abs(lx - drag.x)); sel.setAttribute('visibility', 'visible');
          } else {
            const dt = ((localX(ev, svg) - drag.x) / iw) * (drag.to - drag.from);
            setView(drag.from - dt, drag.to - dt, false);
          }
        };
        const up = ev => {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          if (drag.select && Math.abs(localX(ev, svg) - drag.x) > 6) { const b = atOf(ev); setView(Math.min(drag.at, b), Math.max(drag.at, b)); }
          drag = null;
          draw();
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      };
      svg.ondblclick = () => setView(full.from, full.to);
    }
    // Grenzen: nicht in die Zukunft, nicht vor ein Jahr, mindestens 3 Stunden
    function setView(from, to, redraw = true) {
      const min = 3 * HOUR;
      if (to - from < min) { const c = (from + to) / 2; from = c - min / 2; to = c + min / 2; }
      const lo = now - 400 * 86400000;
      const hi = now + HOUR;
      if (to > hi) { from -= to - hi; to = hi; }
      if (from < lo) { to += lo - from; from = lo; }
      view = { from, to };
      if (redraw) draw(); else requestAnimationFrame(draw);
    }
    function paintTools() {
      const zoomed = Math.abs(view.from - full.from) > 60000 || Math.abs(view.to - full.to) > 60000;
      wrap.onView?.(zoomed);
      tools.replaceChildren(...[
        h('span', { class: 'dhcp-legend small' }, h('span', { class: 'sw dyn' }), t('dynamisch vergeben'), h('span', { class: 'sw res' }), t('reserviert im Pool')),
        h('span', { class: 'muted small' }, t('Mausrad: zoomen · Ziehen: verschieben · Umschalt+Ziehen: Bereich · Doppelklick: zurück')),
        h('span', { class: 'tb-space' }),
        firstAt && firstAt > view.from + (view.to - view.from) * 0.3
          ? h('button', { class: 'btn small-btn', title: t('Werte gibt es erst seit {0}', zf(firstAt, { dateStyle: 'short', timeStyle: 'short' })), onclick: () => setView(firstAt - HOUR, now + HOUR / 2) }, t('Auf Daten zoomen')) : null,
        zoomed ? h('button', { class: 'btn small-btn', onclick: () => setView(full.from, full.to) }, t('Zoom zurücksetzen')) : null,
        h('label', { class: 'check-row small' }, h('input', { type: 'checkbox', checked: fixed100, onchange: e => { fixed100 = e.target.checked; draw(); } }), h('span', {}, t('Achse 0–100 %')))].filter(Boolean));
    }
    const ro = new ResizeObserver(() => draw());
    ro.observe(svgBox);
    requestAnimationFrame(draw);
    wrap.zoomTo = (from, to) => setView(from, to);
    // Neue Werte übernehmen, Zoom bleibt
    wrap.setPoints = list => { pts = list.map(mapPt); draw(); };
    return wrap;
  }

  // Grafiken je Scope zwischenspeichern; Werte höchstens jede Minute neu holen und in die bestehenden Grafiken übernehmen
  const graphs = new Map();
  function graphsFor(s) {
    let g = graphs.get(s.id);
    // Warnschwelle geändert: Grafiken einmal neu aufbauen (Linie und Farben hängen davon ab)
    if (g && g.warn !== `${s.warn_pct}|${s.full_ok}`) { graphs.delete(s.id); g = null; }
    if (!g) {
      const hourTitle = h('span', { class: 'section-title' }, t('Letzte 15 Tage – höchste Belegung je Stunde'));
      g = { at: 0, sig: '', loading: false, chart: null, days: null, hourTitle, warn: `${s.warn_pct}|${s.full_ok}`,
        chartBox: h('div', { class: 'dhcp-graph-slot hours' }), daysBox: h('div', { class: 'dhcp-graph-slot days' }) };
      graphs.set(s.id, g);
    }
    if (!g.loading && Date.now() - g.at > 60000) {
      g.loading = true;
      api('GET', `${API}/dhcp/scopes/${s.id}/usage?hours=8784`).then(r => {
        const last = r.points[r.points.length - 1];
        const sig = `${r.points.length}|${last?.hour}|${last?.used}|${s.warn_pct}|${s.full_ok}`;
        if (!g.chart) {
          g.chart = chart(r.points, s, 15 * 24);
          g.chart.onView = zoomed => { if (!zoomed) g.hourTitle.textContent = t('Letzte 15 Tage – höchste Belegung je Stunde'); };
          g.days = dailyBars(r.points, s, (from, to, label) => {
            g.chart.zoomTo(from, to);
            g.hourTitle.textContent = t('{0} – höchste Belegung je Stunde', label);
            g.chartBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          });
          g.chartBox.replaceChildren(g.chart);
          g.daysBox.replaceChildren(g.days);
        } else if (sig !== g.sig) {
          g.chart.setPoints(r.points);
          g.days.setPoints(r.points);
        }
        g.sig = sig;
        g.at = Date.now();
      }).catch(err => { if (!g.chart) g.chartBox.replaceChildren(h('div', { class: 'kv-error' }, err.message)); })
        .finally(() => { g.loading = false; });
    }
    return g;
  }

  // Ein Jahr auf einen Blick: ein Balken je Tag (Tageshöchstwert), Farbe nach Warnschwelle, Monatsbeschriftung
  function dailyBars(points, s, onPick) {
    const H = 110;
    const pad = { l: 46, r: 14, t: 8, b: 22 };
    const DAY = 86400000;
    const dayKey = at => zMidnight(at);
    const today = dayKey(Date.now());
    const first = today - 364 * DAY;
    const days = new Map();
    for (const p of points) {
      const k = dayKey(Date.parse(p.hour));
      const c = days.get(k);
      if (!c || p.pct > c.pct) days.set(k, { pct: p.pct, used: p.used, size: p.size, res: p.res || 0, resPct: p.resPct || 0 });
    }
    const box = h('div', { class: 'dhcp-days-box' });
    const tip = h('div', { class: 'dhcp-tip', hidden: true });
    const wrap = h('div', { class: 'dhcp-chart-wrap dhcp-days' }, box, tip);
    let picked = null;
    const lvl = v => (s.full_ok ? 'full-ok' : v >= s.warn_pct ? 'warn' : v >= s.warn_pct * 0.8 ? 'near' : 'ok');
    function draw() {
      const W = Math.max(320, box.clientWidth || 800);
      const iw = W - pad.l - pad.r;
      const ih = H - pad.t - pad.b;
      const bw = iw / 365;
      const vals = [...days.entries()].filter(([k]) => k >= first);
      const top = Math.max(10, ...vals.map(([, v]) => v.pct)) > 50 ? 100 : Math.max(10, Math.ceil(Math.max(10, ...vals.map(([, v]) => v.pct)) / 10) * 10);
      const y = p => pad.t + ih - (Math.min(top, p) / top) * ih;
      const kids = [];
      for (const p of [0, top / 2, top]) {
        kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(p), y2: y(p), class: 'grid' }));
        kids.push(S('text', { x: pad.l - 8, y: y(p) + 4, class: 'lbl', 'text-anchor': 'end' }, `${p}%`));
      }
      // Monatsanfänge
      for (let i = 0; i < 365; i++) {
        const at = first + i * DAY + DAY / 2;
        if (zp(at).d === 1 || i === 0) {
          const xx = pad.l + i * bw;
          kids.push(S('line', { x1: xx, x2: xx, y1: pad.t, y2: H - pad.b, class: 'grid v' }));
          if (i < 360) kids.push(S('text', { x: xx + 3, y: H - 6, class: 'lbl' }, zf(at, { month: 'short' })));
        }
      }
      if (!s.full_ok && s.warn_pct <= top) kids.push(S('line', { x1: pad.l, x2: W - pad.r, y1: y(s.warn_pct), y2: y(s.warn_pct), class: 'warn-line' }));
      for (const [k, v] of vals) {
        const i = Math.round((k - first) / DAY);
        const hh = Math.max(1.5, (Math.min(top, v.pct) / top) * ih);
        const hr = Math.min(hh, (Math.min(top, v.resPct) / top) * ih);
        const bx = (pad.l + i * bw + (bw > 3 ? 0.5 : 0)).toFixed(2);
        const bwid = Math.max(1, bw - (bw > 3 ? 1 : 0)).toFixed(2);
        kids.push(S('rect', { x: bx, width: bwid, y: (pad.t + ih - hh).toFixed(1), height: (hh - hr).toFixed(1), class: `b ${lvl(v.pct)}${picked === k ? ' picked' : ''}` }));
        if (hr > 0) kids.push(S('rect', { x: bx, width: bwid, y: (pad.t + ih - hr).toFixed(1), height: hr.toFixed(1), class: 'b res' }));
      }
      const svg = S('svg', { class: 'dhcp-days-svg days365', width: W, height: H, viewBox: `0 0 ${W} ${H}` }, ...kids);
      const dayAt = e => { const i = Math.floor((localX(e, svg) - pad.l) / bw); return i >= 0 && i < 365 ? first + i * DAY : null; };
      svg.onmousemove = e => {
        const k = dayAt(e);
        const v = k !== null ? days.get(dayKey(k + DAY / 2)) : null;
        if (k === null) { tip.hidden = true; return; }
        showTip(h, tip, { title: zf(k, { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' }),
          rows: v ? [v.res ? { sw: 'dh-res', label: t('davon reserviert'), value: String(v.res) } : null, { sw: 'dh-used', label: t('belegt (max.)'), value: t('{0} von {1}', v.used, v.size) }].filter(Boolean) : [{ label: t('keine Werte'), value: '', muted: true }],
          total: v ? { label: t('Auslastung'), value: pctText(v.pct) } : null }, { x: localX(e, svg), top: 24, width: W });
      };
      svg.onmouseleave = () => { tip.hidden = true; };
      svg.onclick = e => {
        const k = dayAt(e);
        if (k === null) return;
        picked = dayKey(k + DAY / 2);
        onPick(picked, picked + DAY, zf(picked, { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' }));
        draw();
      };
      box.replaceChildren(svg, vals.length ? '' : h('div', { class: 'dhcp-chart-empty muted' }, t('Noch keine Werte in diesem Zeitraum')));
    }
    new ResizeObserver(() => draw()).observe(box);
    requestAnimationFrame(draw);
    wrap.setPoints = list => {
      days.clear();
      for (const p of list) {
        const k = dayKey(Date.parse(p.hour));
        const c = days.get(k);
        if (!c || p.pct > c.pct) days.set(k, { pct: p.pct, used: p.used, size: p.size, res: p.res || 0, resPct: p.resPct || 0 });
      }
      draw();
    };
    return wrap;
  }

  function scopeView(s) {
    const net = netOf(s);
    const res = net ? net.space.addrs.filter(a => a.dhcp_res && a.family === 4 && a.v >= net.n && a.v <= net.last).sort((a, b) => (a.v < b.v ? -1 : 1)) : [];
    // Oben: die letzten 48 Stunden stündlich (zoombar); darunter: ein Jahr, ein Balken je Tag (höchste Belegung).
    // Die Grafiken bleiben je Scope erhalten – kein Neuaufbau und kein Flackern beim Wechseln oder Aktualisieren.
    const { chartBox, daysBox, hourTitle } = graphsFor(s);
    // Werte direkt hier ändern: Klick auf einen Wert öffnet ein kleines Eingabefeld (Enter speichert, Esc bricht ab)
    const sv = servers().find(x => x.id === s.server_id);
    // Live-Ping beim Öffnen (danach im 30-s-Takt)
    setTimeout(() => pingReservations(s), 50);
    // Standard-Lease-Zeit des Servers einmal nachladen (kommt aus dem Vergleich mit dem Server)
    if (sv && sv.defaultLease === null && !leaseAsked.has(sv.id)) {
      leaseAsked.add(sv.id);
      api('GET', `${API}/dhcp/servers/${sv.id}/diff`).then(() => load()).then(() => paint()).catch(() => {});
    }
    const save = body => act(() => api('PUT', `${API}/dhcp/scopes/${s.id}`, body), t('DHCP-Scope gespeichert'), () => { refresh(); return null; });
    const editable = canWrite(s);
    const inline = (el, makeEditor) => {
      if (!editable) return el;
      return h('button', {
        class: 'dhcp-edit', title: t('Klicken zum Ändern'),
        onclick: e => {
          const cell = e.currentTarget.parentElement;
          const { node, value, focus } = makeEditor();
          const done = () => paint();
          const ok = h('button', { class: 'icon-btn', title: t('Speichern (Enter)'), onclick: () => save(value()) }, '✓');
          const no = h('button', { class: 'icon-btn', title: t('Abbrechen (Esc)'), onclick: done }, svgIcon('close'));
          const row = h('div', { class: 'dhcp-inline' }, node, ok, no);
          row.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); save(value()); } if (ev.key === 'Escape') { ev.stopPropagation(); done(); } });
          cell.replaceChildren(row);
          (focus || node).focus?.();
        }
      }, el, h('span', { class: 'dhcp-edit-ico' }, '✎'));
    };
    const textEd = (key, value, ph = '', mono = true) => () => {
      const el = input(value, { class: mono ? 'mono' : '', placeholder: ph });
      return { node: el, value: () => ({ [key]: el.value }) };
    };
    const leaseEd = () => {
      const opts = [['', leaseText(null, sv?.defaultLease)], ...LEASES().map(([v, l]) => [String(v), l]), ['custom', t('eigener Wert (Sekunden) …')]];
      const known = !s.lease_time || LEASES().some(([v]) => v === s.lease_time);
      const sel = selectEl(opts, known ? String(s.lease_time || '') : 'custom');
      const num = input(known ? '' : s.lease_time, { class: 'mono', type: 'number', min: 60, placeholder: t('Sekunden') });
      num.hidden = sel.value !== 'custom';
      sel.addEventListener('change', () => { num.hidden = sel.value !== 'custom'; if (!num.hidden) num.focus(); });
      return { node: h('div', { class: 'dhcp-inline-grp' }, sel, num), focus: sel, value: () => ({ lease_time: sel.value === 'custom' ? Number(num.value) || null : sel.value ? Number(sel.value) : null }) };
    };
    const warnEd = () => {
      const num = input(s.warn_pct, { class: 'mono', type: 'number', min: 1, max: 100 });
      const box = h('input', { type: 'checkbox', checked: s.full_ok });
      return { node: h('div', { class: 'dhcp-inline-grp' }, num, h('span', {}, '%'), h('label', { class: 'check-row small' }, box, h('span', {}, t('voll ist normal')))), focus: num, value: () => ({ warn_pct: Number(num.value) || 85, full_ok: box.checked }) };
    };
    const serverEd = () => {
      const list = servers().filter(x => x.space_id === netOf(s)?.space.id);
      const sel = selectEl([['', t('keiner – nur im Plan')], ...list.map(x => [String(x.id), x.name])], String(s.server_id ?? ''));
      return { node: sel, value: () => ({ server_id: sel.value ? Number(sel.value) : null }) };
    };
    const info = [
      [t('Name'), inline(h('span', {}, s.name || '–'), textEd('name', s.name, t('z. B. LAN, Gäste, IoT'), false))],
      [t('Gruppe'), inline(h('span', {}, s.grp || '–'), () => {
        const el = input(s.grp, { placeholder: t('leer = keine Gruppe'), list: 'dhcp-groups-one' });
        return { node: h('div', {}, el, h('datalist', { id: 'dhcp-groups-one' }, groupsOf(scopes()).map(g => h('option', { value: g })))), focus: el, value: () => ({ grp: el.value }) };
      })],
      [t('Pool'), editable ? h('button', { class: 'dhcp-edit', title: t('Pools bearbeiten …'), onclick: () => scopeDialog(netOf(s), s) }, h('span', {}, s.pools.map(p => h('div', { class: 'mono' }, `${p[0]} – ${p[1]}`))), h('span', { class: 'dhcp-edit-ico' }, '✎')) : s.pools.map(p => h('div', { class: 'mono' }, `${p[0]} – ${p[1]}`))],
      [t('Größe'), h('span', {}, t('{0} Adressen', s.size),
        s.resInPool ? h('div', { class: 'muted small' }, t('{0} davon reserviert – für dynamische Geräte bleiben {1}', s.resInPool, s.size - s.resInPool)) : null)],
      [t('Gateway'), inline(h('span', { class: 'mono' }, s.gateway || '–'), textEd('gateway', s.gateway, t('leer = keine Router-Option')))],
      [t('DNS-Server'), inline(h('span', { class: 'mono' }, s.dns.join(', ') || '–'), textEd('dns', s.dns.join(', '), t('z. B. 10.0.8.1, 1.1.1.1')))],
      [t('Domain'), inline(h('span', {}, s.domain || '–'), textEd('domain', s.domain, t('z. B. home.lan'), false))],
      [t('Lease-Zeit'), inline(h('span', {}, leaseText(s.lease_time, sv?.defaultLease)), leaseEd)],
      [t('Warnschwelle'), inline(h('span', {}, s.full_ok ? t('aus – voll ist normal') : `${s.warn_pct} %`), warnEd)],
      [t('Server'), inline(h('span', {}, s.server || t('keiner – nur im Plan')), serverEd)]
    ];
    const peaks = [[t('Jetzt'), s.current, s.current?.res ? t('davon {0} reserviert', s.current.res) : ''], [t('Spitze 24 h'), s.peak24], [t('Spitze 7 Tage'), s.peak7d], [t('Spitze 30 Tage'), s.peak30d],
      [t('Spitze gesamt'), s.peakAll, s.since ? t('seit {0}', zf(`${s.since}:00:00Z`, { dateStyle: 'short' })) : '']];
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' },
          h('button', { class: 'icon-btn', title: t('Zurück zur Übersicht'), onclick: () => setSection('overview') }, icon('mdi-arrow-left', '', 'sm')),
          h('span', { class: 'dt-net mono' }, s.network), h('span', { class: 'dt-name' }, s.name || s.net_name || '')),
        h('div', { class: 'net-chips' },
          vlanText(s) ? h('span', { class: 'chip' }, vlanText(s)) : null, syncChip(s),
          net ? h('button', { class: 'btn small-btn', onclick: () => goToNet(net) }, t('Zum Netz')) : null,
          s.server_id ? h('button', { class: 'btn small-btn', onclick: () => setSection(`srv:${s.server_id}`) }, t('Zum Server übertragen …')) : null,
          h('button', { class: 'btn small-btn', disabled: !canWrite(s), onclick: () => scopeDialog(net, s) }, t('Bearbeiten')),
          h('button', { class: 'btn small-btn', disabled: !canWrite(s), onclick: () => removeScope(s) }, t('Löschen …')))),
      // oben: Konfiguration (links, wie im Bearbeiten-Dialog, Werte per Klick änderbar) und Auslastung (rechts);
      // die Verläufe darunter weiter über die ganze Breite
      h('div', { class: 'dhcp-top' },
        h('div', { class: 'dhcp-conf' },
          h('div', { class: 'dhcp-conf-head' }, h('span', { class: 'section-title' }, t('Konfiguration')), h('span', { class: 'tb-space' }),
            editable ? h('span', { class: 'muted small' }, t('Klick auf einen Wert ändert ihn')) : null),
          h('div', { class: 'dhcp-conf-grid' }, info.map(([k, v]) => h('div', { class: 'info-item' }, h('span', { class: 'info-key' }, k), h('span', { class: 'info-val' }, v))))),
        h('div', { class: 'dhcp-peaks' }, peaks.map(([label, u, note], i) => h('div', { class: `dhcp-peak${i ? '' : ' now'}` },
          h('span', { class: 'info-key' }, label, note ? h('span', { class: 'muted' }, ` · ${note}`) : null),
          u ? h('span', { class: 'dhcp-peak-val' }, h('strong', {}, pctText(u.pct)), h('span', { class: 'muted small' }, ` ${u.used}/${u.size}`)) : h('span', { class: 'muted' }, '–'),
          u ? bar(u.pct, s) : null)))),
      // unter dem Kopfblock: die letzten 30 Tage stündlich (zoombar), darunter das Jahr je Tag (Klick zeigt den Tag oben)
      h('div', { class: 'ipam-tabbar' }, hourTitle),
      chartBox,
      h('div', { class: 'ipam-tabbar' }, h('span', { class: 'section-title' }, t('Letzte 365 Tage – höchste Belegung je Tag')), h('span', { class: 'tb-space' }),
        h('span', { class: 'muted small' }, t('Klick auf einen Tag zeigt ihn oben stündlich'))),
      daysBox,
      h('div', { class: 'ipam-tabbar' }, h('span', { class: 'section-title' }, t('Reservierungen ({0})', res.length)), h('span', { class: 'tb-space' }),
        res.length && canWrite(s) ? h('span', { class: 'muted small' }, pingInfo(s)) : null,
        res.length && canWrite(s) ? h('label', { class: 'check-row small', title: t('Beim Öffnen eines Scopes und danach alle 30 s die Reservierungen vom Leitstand-Server anpingen. Das Ergebnis steht auch bei den Netzen in der Spalte „Ping“.') },
          h('input', { type: 'checkbox', checked: livePing, onchange: e => setLivePing(e.target.checked) }), h('span', {}, t('Live-Ping (alle 30 s)'))) : null,
        res.length && canWrite(s) ? h('button', { class: 'btn small-btn', disabled: pingState.running, onclick: () => pingReservations(s, true) }, pingState.running && pingState.scope === s.id ? t('Pinge …') : t('Jetzt pingen')) : null),
      res.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table dhcp-res-table' },
        h('thead', {}, h('tr', {}, ...[t('Adresse'), t('Erreichbar'), t('Zuletzt gesehen'), 'MAC', t('Hostname'), t('Beschreibung'), ''].map(x => h('th', {}, x)))),
        h('tbody', {}, res.map(a => h('tr', { class: 'row' },
          h('td', { class: 'mono' }, a.address, inPools(s.pools, Number(a.v)) ? h('span', { class: 'chip tiny warn', title: t('Liegt im dynamischen Pool') }, t('im Pool')) : null),
          pingCell(a, s),
          seenCell(a),
          h('td', { class: 'mono' }, a.mac, localMac(a.mac) ? h('span', { class: 'mac-vendor local', title: t('Lokal vergebene MAC – kann sich ändern (private WLAN-Adresse)') }, t('zufällig/lokal')) : null),
          h('td', {}, a.hostname || '–'),
          h('td', { class: 'small muted' }, a.description || ''),
          h('td', { class: 'nowrap' }, h('button', { class: 'btn small-btn', disabled: !canWrite(s), onclick: () => unreserve([a]) }, t('Entfernen')))))))) : h('div', { class: 'ipam-empty muted' }, t('Keine Reservierungen.')));
  }

  // ---------- Live-Ping der Reservierungen ----------
  // Beim Öffnen eines Scopes und danach alle 30 s (solange er offen und sichtbar ist): Ping vom Leitstand-Server.
  // Das Ergebnis wird bei der Adresse gespeichert – die Spalte „Ping“ bei den Netzen zeigt dasselbe.
  const PING_EVERY = 30000;
  const PING_KEY = 'leitstand.ipam.dhcp.ping';
  const pingState = { scope: null, at: 0, running: false };
  // Einstellung „Live-Ping“ (Standard: ein), je Browser gemerkt
  let livePing = (() => { try { return localStorage.getItem(PING_KEY) !== '0'; } catch { return true; } })();
  const setLivePing = on => { livePing = on; try { localStorage.setItem(PING_KEY, on ? '1' : '0'); } catch { /* egal */ } paint(); if (on) { const sc = scopes().find(x => `s:${x.id}` === section); if (sc) pingReservations(sc, true); } };
  const resOf = s => { const net = netOf(s); return net ? net.space.addrs.filter(a => a.dhcp_res && a.family === 4 && a.v >= net.n && a.v <= net.last) : []; };
  const editing = () => !!(container?.querySelector('.dhcp-inline') || document.querySelector('.overlay .modal'));
  async function pingReservations(s, force = false) {
    if (pingState.running || !canWrite(s)) return;
    if (!force && (!livePing || (pingState.scope === s.id && Date.now() - pingState.at < PING_EVERY))) return;
    const ids = resOf(s).map(a => a.id);
    if (!ids.length) return;
    pingState.running = true;
    pingState.scope = s.id;
    if (container?.isConnected) container.querySelectorAll('.dhcp-res-table .ping-live').forEach(el => el.classList.add('pending'));
    try {
      await api('POST', `${API}/check`, { ids, dns: false });
    } catch { /* ohne Rechte oder Server weg: Anzeige bleibt */ }
    pingState.running = false;
    pingState.at = Date.now();
    if (!editing() && section === `s:${s.id}` && ctx.mode() === 'dhcp') await ctx.reload();
  }
  const pingTimer = setInterval(() => {
    if (!container?.isConnected) return;
    if (document.hidden || ctx.mode() !== 'dhcp' || !section.startsWith('s:') || editing()) return;
    const sc = scopes().find(x => `s:${x.id}` === section);
    if (sc) pingReservations(sc);
  }, 5000);
  pingTimer.unref?.();
  const pingInfo = s => (pingState.running && pingState.scope === s.id ? t('Pinge vom Leitstand-Server …')
    : !livePing ? '' : pingState.scope === s.id && pingState.at ? t('Ping vor {0} s', Math.round((Date.now() - pingState.at) / 1000)) : '');
  function pingCell(a) {
    const pending = pingState.running && !a.ping_at;
    if (!a.ping_at) return h('td', { class: `ping-live muted${pending ? ' pending' : ''}`, title: t('Noch nicht geprüft') }, '–');
    const ok = a.ping_ok === 1;
    const old = Date.now() - Date.parse(a.ping_at) > 5 * 60000;
    return h('td', { class: `ping-live nowrap${old ? ' stale' : ''}`, title: t('{0} – geprüft {1} ({2}) vom Leitstand-Server', ok ? t('Erreichbar') : t('Keine Antwort'), ago(a.ping_at), when(a.ping_at)) },
      h('span', { class: `ping-dot ${ok ? 'ok' : 'down'}` }),
      h('span', { class: 'mono small' }, ok ? (a.ping_ms !== null && a.ping_ms !== undefined ? `${a.ping_ms} ms` : 'online') : 'offline'));
  }
  // Von einer Integration gesehen (DHCP-Lease, ARP …) – unabhängig vom Ping
  function seenCell(a) {
    const x = model().seen?.get(`${a.space.id}:${a.family}:${a.address}`);
    if (!x?.last_seen) return h('td', { class: 'muted small' }, t('nie'));
    const fresh = Date.now() - Date.parse(x.last_seen) < 15 * 60000;
    return h('td', { class: `small nowrap${fresh ? '' : ' muted'}`, title: t('Zuletzt gesehen {0} über {1}', when(x.last_seen), x.integration || '') }, ago(x.last_seen),
      h('span', { class: 'muted' }, ` · ${String(x.sources || '').split(',').map(k => ({ leases: 'DHCP', arp: 'ARP', ndp: 'NDP', clients: 'UniFi' }[k] || k)).join(', ')}`));
  }

  async function removeScope(s) {
    if (!await confirmDialog({
      message: s.remote_id
        ? t('DHCP-Scope {0} aus dem Plan löschen? Auf dem Server bleibt er, bis du ihn dort im Abgleich löschst. Reservierungs-Marken der Adressen entfallen. (Rückgängig möglich)', s.network)
        : t('DHCP-Scope {0} löschen? Reservierungs-Marken der Adressen entfallen. (Rückgängig möglich)', s.network),
      confirmText: t('Löschen')
    })) return;
    act(() => api('DELETE', `${API}/dhcp/scopes/${s.id}`), t('DHCP-Scope gelöscht'), () => { setSection('overview'); return null; });
  }

  // ---------- Scope anlegen/bearbeiten ----------

  function pickNetDialog() {
    const taken = new Set(data.scopes.map(s => s.net_id));
    const nets = [...model().nets.values()].filter(n => n.family === 4 && !n.space.is_template && !taken.has(n.id) && ctx.spaceVisible(n.space.id) && ctx.writable(n))
      .sort((a, b) => (a.space.id - b.space.id) || (a.n < b.n ? -1 : 1) || a.prefix - b.prefix);
    if (!nets.length) return toast(t('Kein IPv4-Netz ohne Scope vorhanden'), 'error');
    const sel = selectEl(nets.map(n => [String(n.id), `${n.network}/${n.prefix}${n.name ? ` · ${n.name}` : ''}${n.vlan_id ? ` · VLAN ${n.vlan_id}` : ''}  (${n.space.name})`]), String(nets[0].id));
    modal(t('DHCP-Scope anlegen'), h('div', {}, field(t('Netz'), sel, t('Tipp: Rechtsklick auf ein Netz im Baum → „DHCP-Scope anlegen …“'))), t('Weiter'), m => { m.close(); scopeDialog(model().nets.get(Number(sel.value))); });
  }

  async function scopeDialog(net, s = null) {
    if (!net) return toast(t('Netz nicht gefunden'), 'error');
    let sug = null;
    try { sug = s ? null : await api('GET', `${API}/dhcp/suggest/${net.id}`); } catch (err) { return toast(err.message, 'error'); }
    const srvList = servers().filter(sv => sv.space_id === net.space.id);
    const name = input(s ? s.name : sug.name, { placeholder: t('z. B. LAN, Gäste, IoT') });
    const grpIn = input(s ? s.grp : '', { placeholder: t('leer = keine Gruppe'), list: 'dhcp-groups-dlg' });
    const gateway = input(s ? s.gateway : sug.gateway, { class: 'mono', placeholder: t('leer = keine Router-Option') });
    const dns = input(s ? s.dns.join(', ') : (sug.gateway || ''), { class: 'mono', placeholder: t('z. B. 10.0.8.1, 1.1.1.1') });
    const domain = input(s ? s.domain : '', { placeholder: t('z. B. home.lan') });
    const lease = input(s?.lease_time ?? '', { class: 'mono', type: 'number', min: 60, placeholder: t('Standard des Servers') });
    const warn = input(s ? s.warn_pct : 85, { class: 'mono', type: 'number', min: 1, max: 100 });
    const fullOk = h('input', { type: 'checkbox', checked: !!s?.full_ok });
    const server = selectEl([['', t('keiner – nur im Plan')], ...srvList.map(sv => [String(sv.id), `${sv.name} · ${sv.driver}`])], String(s ? s.server_id ?? '' : srvList[0]?.id ?? ''));
    const pools = (s ? s.pools : sug.pools).map(p => [...p]);
    if (!pools.length) pools.push([fmtV4(Number(net.n) + 1), fmtV4(Number(net.last) - 1)]);
    const poolBox = h('div', { class: 'dhcp-pools' });
    const check = h('div', { class: 'dhcp-check small' });
    const netFirst = Number(net.n);
    const netLast = Number(net.last);
    const used = net.space.addrs.filter(a => a.family === 4 && a.v >= net.n && a.v <= net.last && a.status !== 'free');
    const validate = () => {
      const msgs = [];
      const gw = parseV4(gateway.value);
      if (gateway.value.trim() && (gw === null || gw <= netFirst || gw >= netLast)) msgs.push(['err', t('Gateway liegt nicht im Netz')]);
      let total = 0;
      const rs = [];
      for (const [f, to] of pools) {
        const a = parseV4(f);
        const b = parseV4(to);
        if (a === null || b === null) { msgs.push(['err', t('Pool {0} – {1}: ungültige Adresse', f || '?', to || '?')]); continue; }
        if (a > b) msgs.push(['err', t('Pool {0} – {1}: Beginn liegt nach dem Ende', f, to)]);
        if (a < netFirst || b > netLast) msgs.push(['err', t('Pool {0} – {1} liegt nicht (ganz) im Netz', f, to)]);
        if (gw !== null && gw >= a && gw <= b) msgs.push(['err', t('Das Gateway liegt im Pool {0} – {1}', f, to)]);
        rs.push([a, b]);
        total += Math.max(0, b - a + 1);
      }
      rs.sort((x, y) => x[0] - y[0]);
      for (let i = 1; i < rs.length; i++) if (rs[i][0] <= rs[i - 1][1]) msgs.push(['err', t('Pools überschneiden sich')]);
      const inside = used.filter(a => rs.some(([x, y]) => Number(a.v) >= x && Number(a.v) <= y) && a.status !== 'dhcp' && !a.dhcp_res);
      if (inside.length) msgs.push(['warn', t('{0} fest eingetragene Adressen liegen im Pool: {1}{2}', inside.length, inside.slice(0, 5).map(a => a.address).join(', '), inside.length > 5 ? ' …' : '')]);
      msgs.unshift(['ok', t('{0} Adressen im Pool', total)]);
      check.replaceChildren(...msgs.map(([k, m]) => h('div', { class: `dhcp-msg ${k}` }, m)));
      return !msgs.some(([k]) => k === 'err');
    };
    const paintPools = () => {
      poolBox.replaceChildren(...pools.map((p, i) => {
        const from = input(p[0], { class: 'mono', placeholder: t('von') });
        const to = input(p[1], { class: 'mono', placeholder: t('bis') });
        from.addEventListener('input', () => { p[0] = from.value.trim(); validate(); });
        to.addEventListener('input', () => { p[1] = to.value.trim(); validate(); });
        return h('div', { class: 'dhcp-pool-row' }, from, h('span', { class: 'muted' }, '–'), to,
          h('button', { class: 'icon-btn', title: t('Pool entfernen'), disabled: pools.length < 2, onclick: () => { pools.splice(i, 1); paintPools(); } }, svgIcon('close')));
      }), h('button', { class: 'btn small-btn', onclick: () => { pools.push(['', '']); paintPools(); } }, t('+ Pool')));
      validate();
    };
    gateway.addEventListener('input', validate);
    paintPools();
    const leaseBtns = h('div', { class: 'dhcp-lease-btns' }, LEASES().map(([v, l]) => h('button', { type: 'button', class: 'chip', onclick: () => { lease.value = v; } }, l)));
    const save = m => {
      if (!validate()) return toast(t('Bitte die markierten Angaben prüfen'), 'error');
      const body = {
        name: name.value, gateway: gateway.value, dns: dns.value, domain: domain.value, lease_time: lease.value === '' ? null : Number(lease.value),
        warn_pct: Number(warn.value) || 85, full_ok: fullOk.checked, server_id: server.value ? Number(server.value) : null, pools: pools.filter(p => p[0] || p[1]), grp: grpIn.value
      };
      act(() => (s ? api('PUT', `${API}/dhcp/scopes/${s.id}`, body) : api('POST', `${API}/dhcp/scopes`, { ...body, net_id: net.id })),
        s ? t('DHCP-Scope gespeichert') : t('DHCP-Scope angelegt'),
        r => { m.close(); if (r && ctx.mode() === 'dhcp') { section = `s:${r.id}`; refresh(); } return null; });
    };
    modal(s ? t('DHCP-Scope {0}/{1}', net.network, net.prefix) : t('DHCP-Scope anlegen: {0}/{1}', net.network, net.prefix), h('div', {},
      field(t('Name'), name),
      field(t('Gruppe'), h('div', {}, grpIn, h('datalist', { id: 'dhcp-groups-dlg' }, groupsOf(scopes()).map(g => h('option', { value: g })))), t('Zum Filtern und um mehrere Scopes gemeinsam zu ändern (z. B. alle IoT-Netze).')),
      field(t('Gateway (Router-Option)'), gateway, t('Vorgeschlagen aus dem Netz – anpassbar.')),
      field(t('Dynamische Pools'), h('div', {}, poolBox, check), t('Vorgeschlagen: größter zusammenhängender freier Block. Mehrere Pools möglich; feste Adressen und Reservierungen gehören außerhalb.')),
      field(t('DNS-Server'), dns, t('Mehrere mit Komma trennen.')),
      field(t('Domain'), domain),
      field(t('Lease-Zeit (Sekunden)'), h('div', {}, lease, leaseBtns)),
      field(t('DHCP-Server'), server, srvList.length ? t('Übertragen wird nur auf Knopfdruck, mit Vorschau.') : t('Noch kein Server: in einer OPNsense-Integration „DHCP mit Kea verwalten“ einschalten.')),
      field(t('Warnschwelle (%)'), h('div', { class: 'dhcp-warn-row' }, warn, h('label', { class: 'check-row' }, fullOk, h('span', {}, t('voll ist normal (kleiner Pool, keine Warnung)')))))), t('Speichern'), save, { wide: true });
  }

  // ---------- Reservierungen ----------

  // Mehrere Adressen auf einmal reservieren; im Pool: so behalten oder auf freie Adresse außerhalb
  async function reserveDialog(addrs) {
    const items = addrs.map(a => ({ a, s: ctx.scopeOfAddr(a) }));
    const noMac = items.filter(x => !x.a.mac);
    const noScope = items.filter(x => x.a.mac && !x.s);
    const ok = items.filter(x => x.a.mac && x.s && !x.a.dhcp_res);
    if (!ok.length) return toast(noMac.length ? t('Ohne MAC-Adresse keine Reservierung möglich') : noScope.length ? t('Das Netz hat keinen DHCP-Scope') : t('Schon reserviert'), 'error');
    const inPool = ok.filter(x => inPools(x.s.pools, Number(x.a.v)));
    const random = ok.filter(x => localMac(x.a.mac));
    const single = ok.length === 1 ? ok[0] : null;
    const keep = h('input', { type: 'radio', name: 'resmode', checked: true });
    const move = h('input', { type: 'radio', name: 'resmode' });
    const pick = h('input', { type: 'radio', name: 'resmode' });
    // Eigene Ziel-Adresse (nur bei einer einzelnen Reservierung)
    const target = input('', { class: 'mono res-target', placeholder: single ? nextFreeOutside(single) : '' });
    const targetMsg = h('div', { class: 'dhcp-msg' });
    const checkTarget = () => {
      if (!single) return true;
      const ip = (target.value || target.placeholder).trim();
      const v = parseV4(ip);
      const net = model().nets.get(single.s.net_id);
      const msgs = [];
      let err = false;
      if (v === null) { msgs.push(t('Keine gültige IPv4-Adresse')); err = true; }
      else if (v <= Number(net.n) || v >= Number(net.last)) { msgs.push(t('Liegt nicht im Netz {0}/{1}', net.network, net.prefix)); err = true; }
      else if (ip === single.s.gateway) { msgs.push(t('Das ist das Gateway')); err = true; }
      else {
        const other = net.space.addrs.find(x => x.family === 4 && Number(x.v) === v && x.id !== single.a.id);
        if (other && other.status !== 'free' && other.mac && other.mac.toLowerCase() !== single.a.mac.toLowerCase()) { msgs.push(t('Schon belegt: {0}', other.hostname || other.mac)); err = true; }
        else if (inPools(single.s.pools, v)) msgs.push(t('Liegt im dynamischen Pool – geht, besser ist eine Adresse außerhalb'));
        else msgs.push(other ? t('Eintrag vorhanden – bekommt MAC und Hostname') : t('Frei'));
      }
      targetMsg.className = `dhcp-msg ${err ? 'err' : 'ok'}`;
      targetMsg.textContent = msgs.join(' ');
      return !err;
    };
    target.addEventListener('input', () => { pick.checked = true; checkTarget(); });
    target.addEventListener('focus', () => { pick.checked = true; checkTarget(); });
    if (single) checkTarget();
    const opt = (radio, title, help, extra = null) => h('label', { class: 'check-row radio' }, radio, h('span', {}, h('b', {}, title), extra, h('br'), h('span', { class: 'muted small' }, help)));
    const body = h('div', {},
      h('p', {}, single
        ? t('{0} ({1}{2}) als DHCP-Reservierung eintragen?', single.a.address, single.a.mac, single.a.hostname ? ` · ${single.a.hostname}` : '')
        : t('{0} Adressen als DHCP-Reservierung eintragen (IP, MAC und Hostname)?', ok.length)),
      inPool.length && !single ? h('p', {}, t('{0} davon im dynamischen Pool ({1}):', inPool.length, inPool.slice(0, 6).map(x => x.a.address).join(', ') + (inPool.length > 6 ? ' …' : ''))) : null,
      single && inPool.length ? h('p', { class: 'muted small' }, t('{0} liegt im dynamischen Pool.', single.a.address)) : null,
      single || inPool.length ? h('div', {},
        opt(keep, single ? t('Diese Adresse: {0}', single.a.address) : t('So behalten'), t('Die Reservierung gilt für die jetzige IP – Kea vergibt sie dann nur an dieses Gerät.')),
        inPool.length ? opt(move, t('Auf freie Adresse außerhalb des Pools'), t('Nimmt jeweils die nächste freie Adresse außerhalb der Pools; das Gerät bekommt sie beim nächsten Lease.')) : null,
        single ? h('div', {}, opt(pick, t('Auf diese Adresse:'), t('Fixe IP selbst wählen (leer = Vorschlag). Das Gerät bekommt sie beim nächsten Lease bzw. nach Trennen/Verbinden.'), target), targetMsg) : null) : null,
      random.length ? h('div', { class: 'dhcp-msg warn' }, t('{0} mit lokal vergebener (meist zufälliger) MAC – Handys/Laptops wechseln diese oft je WLAN; dann greift die Reservierung nicht. Im Gerät für dieses WLAN „feste/Geräte-MAC“ einstellen.', random.map(x => x.a.address).join(', '))) : null,
      noMac.length ? h('div', { class: 'dhcp-msg muted' }, t('{0} ohne MAC werden übersprungen.', noMac.length)) : null,
      noScope.length ? h('div', { class: 'dhcp-msg muted' }, t('{0} in Netzen ohne DHCP-Scope werden übersprungen.', noScope.length)) : null,
      h('div', { class: 'help' }, t('Übertragen zum DHCP-Server: DHCP → Server → Vorschau.')));
    modal(t('DHCP-Reservierung'), body, t('Reservieren'), m => {
      const mode = single && pick.checked ? 'to' : inPool.length && move.checked ? 'move' : 'keep';
      if (mode === 'to' && !checkTarget()) return;
      act(
        () => api('POST', `${API}/dhcp/reserve`, { ids: ok.map(x => x.a.id), mode, ...(mode === 'to' ? { ip: (target.value || target.placeholder).trim() } : {}) }),
        r => (r.moved.length ? t('{0} reserviert, {1} auf neue Adresse: {2}', r.reserved, r.moved.length, r.moved.map(x => `${x.from} → ${x.to}`).join(', ')) : t('{0} reserviert', r.reserved)),
        () => { m.close(); return null; });
    });
  }

  // Vorschlag: nächste freie Adresse außerhalb der Pools (ohne Gateway)
  function nextFreeOutside({ a, s }) {
    const net = model().nets.get(s.net_id);
    if (!net) return '';
    const taken = new Set(net.space.addrs.filter(x => x.family === 4 && x.status !== 'free').map(x => Number(x.v)));
    const gw = parseV4(s.gateway);
    for (let v = Number(net.n) + 1; v < Number(net.last); v++) {
      if (!taken.has(v) && v !== gw && !inPools(s.pools, v)) return fmtV4(v);
    }
    return a.address;
  }

  function unreserve(addrs) {
    act(() => api('POST', `${API}/dhcp/unreserve`, { ids: addrs.map(a => a.id) }), r => t('{0} Reservierungen entfernt', r.removed), () => { refresh(); return null; });
  }

  // ---------- Server: Plan ↔ DHCP-Server ----------

  function serverView(sv) {
    const wrap = h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-server-network', '', 'sm'), h('span', { class: 'dt-net' }, sv.name), h('span', { class: 'dt-name' }, sv.driver)),
        h('div', { class: 'net-chips' }, h('button', { class: 'btn small-btn', onclick: () => { diffCache = null; paint(); } }, t('Neu vergleichen')))),
      h('div', { class: 'muted' }, t('Vergleiche Plan und Server …')));
    const show = d => wrap.replaceChildren(wrap.firstChild, ...serverBody(sv, d));
    if (diffCache?.id === sv.id) show(diffCache.d);
    else api('GET', `${API}/dhcp/servers/${sv.id}/diff`).then(d => { diffCache = { id: sv.id, d }; if (wrap.isConnected) show(d); })
      .catch(err => wrap.replaceChildren(wrap.firstChild, h('div', { class: 'kv-error' }, err.message)));
    return wrap;
  }

  function serverBody(sv, d) {
    const push = new Set(d.ops.filter(o => o.op !== 'delete').map(o => o.key));
    const remote = [...d.remoteOnly, ...d.ops.filter(o => o.op === 'delete')];
    const choice = new Map(); // key -> 'keep' | 'pull' | 'delete'
    const opLabel = o => ({ create: t('anlegen'), update: t('ändern'), delete: t('löschen') }[o.op]);
    const whatLabel = o => (o.what === 'scope' ? t('Scope') : t('Reservierung'));
    const row = (o, ctl) => h('tr', { class: 'row' }, h('td', { class: 'pick' }, ctl), h('td', {}, h('span', { class: `find-type op-${o.op}` }, `${whatLabel(o)} ${opLabel(o)}`)),
      h('td', { class: 'mono' }, o.label), h('td', { class: 'small muted' }, t(o.detail)));
    const pushTable = d.ops.filter(o => o.op !== 'delete');
    const doPush = async keys => {
      if (!keys.length) return toast(t('Nichts ausgewählt'), 'error');
      const list = [...d.ops, ...d.remoteOnly].filter(o => keys.includes(o.key));
      if (!await confirmDialog({
        title: t('Zum DHCP-Server übertragen'), danger: list.some(o => o.op === 'delete'), confirmText: t('Übertragen'),
        message: t('{0} Änderungen auf {1} ausführen und Kea neu laden:\n{2}', list.length, sv.name, list.slice(0, 12).map(o => `• ${whatLabel(o)} ${opLabel(o)}: ${o.label}`).join('\n') + (list.length > 12 ? '\n…' : '') + (list.some(o => o.what === 'scope' && o.op !== 'update') ? `\n\n${t('Neue Scopes schalten ihr Interface in Kea dazu, gelöschte nehmen es heraus, wenn dort kein anderer Scope mehr liegt.')}` : ''))
      })) return;
      try {
        const r = await api('POST', `${API}/dhcp/servers/${sv.id}/push`, { keys });
        toast([r.open ? t('{0} übertragen, {1} noch offen', r.applied, r.open) : t('{0} übertragen', r.applied), ifaceText(r.ifaces)].filter(Boolean).join(' · '), r.ifaces?.error || r.ifaces?.missing?.length || (r.ifaces?.added?.length && r.ifaces.keaOff) ? 'error' : undefined);
      } catch (err) { toast(err.message, 'error'); }
      diffCache = null;
      await load();
      ctx.reload();
    };
    const doPull = keys => act(() => api('POST', `${API}/dhcp/servers/${sv.id}/pull`, { keys }), r => t('Übernommen: {0} Scopes, {1} Reservierungen', r.scopes, r.reservations), () => { diffCache = null; refresh(); return null; });
    const pushBoxes = pushTable.map(o => {
      const b = h('input', { type: 'checkbox', checked: true, onchange: e => { if (e.target.checked) push.add(o.key); else push.delete(o.key); } });
      return row(o, b);
    });
    // Offen = noch nicht entschieden (zählt zum Punkt bei DHCP); „so lassen“ wird gemerkt und zählt nicht mehr
    const remoteRows = [...remote].sort((a, b) => (a.ignored ? 1 : 0) - (b.ignored ? 1 : 0)).map(o => {
      const start = o.ignored ? 'keep' : 'open';
      choice.set(o.key, start);
      const sel = selectEl([['open', t('offen – noch entscheiden')], ['keep', t('so lassen (merken)')], ['pull', t('in den Plan übernehmen')], ['delete', t('auf dem Server löschen')]], start);
      sel.addEventListener('change', () => choice.set(o.key, sel.value));
      return h('tr', { class: `row${o.ignored ? ' muted' : ' dhcp-open-row'}` }, h('td', { class: 'nowrap' }, sel),
        h('td', {}, h('span', { class: 'find-type' }, whatLabel(o)), o.ignored ? h('span', { class: 'chip tiny', title: t('Entschieden: bleibt so, zählt nicht als offen') }, t('so gelassen')) : null),
        h('td', { class: 'mono' }, o.label), h('td', { class: 'small muted' }, t(o.detail)));
    });
    const out = [
      h('div', { class: 'muted small' }, t('Kea {0} · Interfaces: {1} · verglichen {2}', d.enabled ? t('aktiv') : t('aus'), d.interfaces.join(', ') || '–', ago(d.at))),
      sv.auto ? h('div', { class: `dhcp-msg ${sv.autoState && !sv.autoState.ok ? 'err' : 'ok'}` },
        t('Sofort übertragen ist eingeschaltet – Änderungen gehen wenige Sekunden nach dem Speichern zur Firewall.'),
        sv.autoState ? ` ${sv.autoState.ok ? [t('Zuletzt {0}: {1} übertragen.', ago(sv.autoState.at), sv.autoState.applied), ifaceText(sv.autoState.ifaces)].filter(Boolean).join(' ') : t('Zuletzt {0} fehlgeschlagen: {1}', ago(sv.autoState.at), t(sv.autoState.error))}` : '') : null,
      d.enabled ? null : h('div', { class: 'dhcp-msg warn' }, t('Kea ist auf der Firewall noch nicht aktiviert. Übertragen geht trotzdem; einschalten unter Dienste › Kea DHCP › Kea DHCPv4 (Interfaces wählen) – erst nachdem ISC auf diesen Interfaces aus ist.')),
      h('div', { class: 'ipam-tabbar' }, h('span', { class: 'section-title' }, t('Plan → Server ({0})', pushTable.length)), h('span', { class: 'tb-space' }),
        pushTable.length ? h('button', { class: 'btn small-btn primary', onclick: () => doPush([...push]) }, t('Ausgewählte übertragen …')) : null),
      pushTable.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table sync-table' },
        h('thead', {}, h('tr', {}, h('th', { class: 'pick' }, ''), ...[t('Änderung'), t('Netz / Adresse'), t('Details')].map(x => h('th', {}, x)))), h('tbody', {}, pushBoxes)))
        : h('div', { class: 'ipam-empty muted' }, t('Alles übertragen – Plan und Server stimmen überein.')),
      h('div', { class: 'ipam-tabbar' }, h('span', { class: 'section-title' }, t('Nur auf dem Server ({0})', remote.length)),
        remote.some(o => !o.ignored) ? h('span', { class: 'muted small' }, t('{0} offen – je Zeile entscheiden, dann ausführen', remote.filter(o => !o.ignored).length)) : null,
        h('span', { class: 'tb-space' }),
        remote.length ? h('button', {
          class: 'btn small-btn', onclick: async () => {
            const was = new Map(remote.map(o => [o.key, o.ignored ? 'keep' : 'open']));
            const pull = [...choice].filter(([, v]) => v === 'pull').map(([k]) => k);
            const del = [...choice].filter(([, v]) => v === 'delete').map(([k]) => k);
            const keep = [...choice].filter(([k, v]) => v === 'keep' && was.get(k) !== 'keep').map(([k]) => k);
            const reopen = [...choice].filter(([k, v]) => v === 'open' && was.get(k) === 'keep').map(([k]) => k);
            if (!pull.length && !del.length && !keep.length && !reopen.length) return toast(t('Nichts ausgewählt'), 'error');
            if (keep.length || reopen.length) {
              try {
                if (keep.length) await api('POST', `${API}/dhcp/servers/${sv.id}/ignore`, { keys: keep, ignore: true });
                if (reopen.length) await api('POST', `${API}/dhcp/servers/${sv.id}/ignore`, { keys: reopen, ignore: false });
                toast(t('{0} Entscheidungen gespeichert', keep.length + reopen.length));
              } catch (err) { toast(err.message, 'error'); }
            }
            if (pull.length) await doPull(pull);
            if (del.length) await doPush(del);
            diffCache = null;
            await load();
            ctx.reload();
          }
        }, t('Auswahl ausführen …')) : null),
      remote.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table sync-table' },
        h('thead', {}, h('tr', {}, ...[t('Aktion'), t('Art'), t('Netz / Adresse'), t('Details')].map(x => h('th', {}, x)))), h('tbody', {}, remoteRows)))
        : h('div', { class: 'ipam-empty muted' }, t('Nichts, was nur auf dem Server steht.')),
      h('details', { class: 'dhcp-howto' }, h('summary', {}, t('Umstieg von ISC auf Kea – Schritte')),
        h('ol', {},
          h('li', {}, t('Links „Aus OPNsense (ISC) übernehmen“: config.xml laden – Scopes und statische Zuordnungen kommen in den Plan.')),
          h('li', {}, t('Hier VLAN für VLAN übertragen (Kea bekommt Scope und Reservierungen).')),
          h('li', {}, t('In OPNsense für dieses Interface ISC DHCPv4 ausschalten und unter Kea DHCPv4 das Interface aktivieren. Clients behalten ihre Adresse bis zum Lease-Ende; Reservierungen greifen sofort.')),
          h('li', {}, t('Wenn alles läuft: ISC-Plugin entfernen. Leases und Auslastung liest der Abgleich automatisch von Kea.'))))
    ];
    return out.filter(Boolean);
  }

  // ---------- Import aus der OPNsense-Konfiguration (ISC) ----------

  function importView() {
    const spaces = model().spaces.filter(sp => !sp.is_template && ctx.spaceVisible(sp.id) && ctx.canWriteSpace(sp));
    const space = selectEl(spaces.map(sp => [String(sp.id), sp.tenant ? `${sp.tenant.name} / ${sp.name}` : sp.name]), String(spaces[0]?.id || ''));
    const serverSel = h('select', {});
    const paintServers = () => {
      const list = servers().filter(sv => String(sv.space_id) === space.value);
      serverSel.replaceChildren(...[['', t('keiner – erst nur in den Plan')], ...list.map(sv => [String(sv.id), sv.name])].map(([v, l]) => h('option', { value: v }, l)));
      serverSel.value = list[0] ? String(list[0].id) : '';
    };
    paintServers();
    space.addEventListener('change', () => { paintServers(); preview.replaceChildren(); });
    const file = h('input', { type: 'file', accept: '.xml,text/xml' });
    const createNets = h('input', { type: 'checkbox', checked: true });
    const preview = h('div', {});
    let parts = null;
    file.addEventListener('change', async () => {
      preview.replaceChildren();
      const f = file.files[0];
      if (!f) return;
      try {
        parts = extract(await f.text());
        await runPreview();
      } catch (err) { preview.replaceChildren(h('div', { class: 'kv-error' }, err.message)); }
    });
    async function runPreview() {
      const r = await api('POST', `${API}/dhcp/import-isc`, { ...parts, space_id: Number(space.value) });
      const pick = new Set(r.rows.filter(x => !x.problem && x.enabled).map(x => x.iface));
      const rows = r.rows.map(x => h('tr', { class: `row${x.problem ? ' muted' : ''}` },
        h('td', { class: 'pick' }, h('input', { type: 'checkbox', disabled: !!x.problem, checked: pick.has(x.iface), onchange: e => { if (e.target.checked) pick.add(x.iface); else pick.delete(x.iface); } })),
        h('td', {}, x.descr, h('span', { class: 'muted small' }, ` (${x.iface})`), x.enabled ? null : h('span', { class: 'chip tiny' }, t('aus'))),
        h('td', { class: 'mono' }, x.network || '–'),
        h('td', { class: 'mono small' }, x.pools.map(p => `${p[0]} – ${p[1]}`).join(', ') || '–'),
        h('td', { class: 'mono small' }, x.gateway || '–'),
        h('td', { class: 'small' }, [x.dns.join(', '), x.domain, x.lease_time ? leaseText(x.lease_time) : ''].filter(Boolean).join(' · ') || '–'),
        h('td', { class: 'mono' }, String(x.statics.length), x.staticsNoIp ? h('span', { class: 'muted small', title: t('Statische Zuordnungen ohne IP werden übersprungen') }, ` +${x.staticsNoIp}`) : null),
        h('td', { class: 'small' }, x.problem ? h('span', { class: 'muted' }, t(x.problem))
          : !x.net_id ? h('span', {}, t('Netz fehlt – wird angelegt'))
            : x.existing_scope ? h('span', {}, t('Scope vorhanden – wird aktualisiert')) : h('span', {}, t('neu')))));
      preview.replaceChildren(
        h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table sync-table' },
          h('thead', {}, h('tr', {}, h('th', { class: 'pick' }, ''), ...[t('Interface'), t('Netz'), t('Pool'), t('Gateway'), t('DNS · Domain · Lease'), t('Statisch'), t('Im Plan')].map(c => h('th', {}, c)))),
          h('tbody', {}, rows))),
        h('label', { class: 'check-row' }, createNets, h('span', {}, t('Fehlende Netze im Plan anlegen'))),
        h('div', { class: 'modal-foot inline' }, h('span', { class: 'tb-space' }),
          h('button', {
            class: 'btn primary', onclick: () => act(
              () => api('POST', `${API}/dhcp/import-isc`, { ...parts, space_id: Number(space.value), apply: true, pick: [...pick], createNets: createNets.checked, server_id: serverSel.value ? Number(serverSel.value) : null }),
              x => t('Übernommen: {0} Scopes neu, {1} aktualisiert, {2} Reservierungen, {3} Netze angelegt{4}', x.scopes, x.updated, x.reservations, x.nets, x.errors.length ? t(' – {0} nicht möglich: {1}', x.errors.length, x.errors[0]) : ''),
              () => { section = 'overview'; refresh(); return null; })
          }, t('In den Plan übernehmen'))));
    }
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' }, h('div', { class: 'ipam-dtitle' }, icon('mdi-file-import-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Aus OPNsense (ISC DHCPv4) übernehmen')))),
      h('ol', { class: 'probe-info' },
        h('li', {}, t('In OPNsense unter System › Konfiguration › Sicherungen die Konfiguration herunterladen (unverschlüsselt).')),
        h('li', {}, t('Hier auswählen: Der Browser liest nur die DHCP-Teile (<dhcpd>, Interface-Adressen, Domain) und schickt nur diese an den Leitstand. Die Datei wird nicht gespeichert; Passwörter, Zertifikate usw. verlassen den Browser nicht.')),
        h('li', {}, t('Vorschau prüfen und übernehmen: Scopes (Pool, Gateway, DNS, Domain, Lease) und statische Zuordnungen als Reservierungen. Rückgängig möglich.')),
        h('li', {}, t('Dann beim Server Interface für Interface zu Kea übertragen.'))),
      field(t('Bereich'), space), field(t('DHCP-Server für die Scopes'), serverSel), field(t('config.xml'), file),
      preview);
  }

  // Nur die DHCP-relevanten Teile aus der config.xml (im Browser)
  function extract(text) {
    if (/BEGIN config\.xml|Salted__/.test(text.slice(0, 400))) throw new Error(t('Die Sicherung ist verschlüsselt – bitte ohne Verschlüsselung herunterladen.'));
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error(t('Keine gültige XML-Datei'));
    const root = doc.documentElement;
    const child = name => [...root.children].find(c => c.tagName === name);
    const dhcpd = child('dhcpd');
    const ifaces = child('interfaces');
    if (!dhcpd) throw new Error(t('Kein <dhcpd>-Abschnitt gefunden – ist ISC DHCPv4 in dieser Konfiguration eingerichtet?'));
    // Interfaces nur mit Name, Beschreibung und Adresse weitergeben
    const slim = document.implementation.createDocument(null, 'interfaces');
    for (const ifc of ifaces ? [...ifaces.children] : []) {
      const el = slim.createElement(ifc.tagName);
      for (const k of ['descr', 'ipaddr', 'subnet']) {
        const v = [...ifc.children].find(c => c.tagName === k);
        if (v) { const e = slim.createElement(k); e.textContent = v.textContent; el.append(e); }
      }
      slim.documentElement.append(el);
    }
    const ser = new XMLSerializer();
    const domain = [...(child('system')?.children || [])].find(c => c.tagName === 'domain')?.textContent || '';
    return { dhcpd: ser.serializeToString(dhcpd), interfaces: ser.serializeToString(slim.documentElement), domain };
  }

  // ---------- Rahmen ----------

  function paint() {
    if (!container?.isConnected) return;
    const all = scopes();
    if (section.startsWith('s:') && !all.some(s => `s:${s.id}` === section)) section = 'dash';
    if (section.startsWith('srv:') && !servers().some(sv => `srv:${sv.id}` === section)) section = 'dash';
    const item = (id, label, sub, iconName, title = '') => h('div', {
      class: `ipam-row k-space${section === id ? ' sel' : ''}`, style: { '--d': 0 }, title, onclick: () => setSection(id)
    }, h('span', { class: 'caret none' }), icon(iconName, label, 'sm'), h('span', { class: 'ipam-label' }, label), sub !== null && sub !== undefined ? h('span', { class: `ipam-sub${sub ? '' : ' zero'}` }, String(sub)) : null);
    // Offene Abweichungen je Server (vom letzten Vergleich): Punkt mit Anzahl
    const openOf = sv => sv.open ?? all.filter(s => s.server_id === sv.id && s.sync !== 'ok').length;
    const srvItem = sv => {
      const n = openOf(sv);
      return h('div', {
        class: `ipam-row k-space${section === `srv:${sv.id}` ? ' sel' : ''}`, style: { '--d': 0 }, onclick: () => setSection(`srv:${sv.id}`),
        title: `${sv.driver} – ${n ? t('{0} offene Abweichungen', n) : t('keine offenen Abweichungen')}${sv.checkedAt ? t(' · verglichen {0}', ago(sv.checkedAt)) : ''}${sv.checkError ? ` · ${t(sv.checkError)}` : ''}`
      }, h('span', { class: 'caret none' }), icon('mdi-server-network', sv.name, 'sm'), h('span', { class: 'ipam-label' }, sv.name),
        sv.checkError ? h('span', { class: 'mode-badge err', title: t(sv.checkError) }, '!') : n ? h('span', { class: 'mode-badge' }, String(n)) : null);
    };
    const group = label => h('div', { class: 'dhcp-side-group muted small' }, label);
    // Scopes als Baum: Standort (aus dem IPAM, wie das Netz) › Gruppe › Scope – auf- und zuklappbar, ab vielen Scopes
    // mit Suche. So bleibt die Leiste auch bei hunderten Scopes übersichtlich.
    const scopeRow = (sc, d) => h('div', {
      class: `ipam-row k-net dhcp-side-scope${section === `s:${sc.id}` ? ' sel' : ''}${overWarn(sc) ? ' over' : ''}`, style: { '--d': d },
      title: `${sc.network}${sc.name ? ` · ${sc.name}` : ''} – ${sc.current ? t('{0} von {1} Adressen im Pool', sc.current.used, sc.current.size) : t('noch keine Leases')}`,
      onclick: () => setSection(`s:${sc.id}`)
    }, h('span', { class: 'caret none' }), h('span', { class: 'mono ipam-label' }, sc.network), h('span', { class: 'dhcp-side-name' }, sc.name || sc.net_name || ''),
      h('span', { class: 'ipam-sub mono' }, sc.current ? pctText(sc.current.pct) : '–'));
    const locKey = sc => {
      const n = netOf(sc);
      const e = n && ctx.effLocation ? ctx.effLocation(n) : { mode: null };
      if (e.mode === 'single') { const l = model().locations.get(e.id); return l ? l.name : t('ohne Standort'); }
      if (e.mode === 'multi') return t('mehrere Standorte');
      return t('ohne Standort');
    };
    function scopeTree(list) {
      const q = scopeQ.trim().toLowerCase();
      const hits = q ? list.filter(sc => `${sc.network} ${sc.name || ''} ${sc.net_name || ''} ${sc.grp || ''} ${locKey(sc)}`.toLowerCase().includes(q)) : list;
      const out = [];
      if (list.length > 12) {
        const inp = h('input', { class: 'dhcp-side-q', type: 'search', placeholder: t('Scopes suchen …'), value: scopeQ });
        inp.addEventListener('input', () => { scopeQ = inp.value; const pos = inp.selectionStart; paint(); const n = container?.querySelector('.dhcp-side-q'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } });
        out.push(h('div', { class: 'dhcp-side-search' }, inp));
      }
      const byLoc = new Map();
      for (const sc of hits) { const k = locKey(sc); (byLoc.get(k) || byLoc.set(k, []).get(k)).push(sc); }
      const locs = [...byLoc.keys()].sort((x, y) => x.localeCompare(y, locale()));
      const multiLoc = locs.length > 1;
      const node = (key, label, items, d, kids) => {
        const selIn = items.some(sc => `s:${sc.id}` === section);
        const open = !!q || selIn || !closedGroups.has(key);
        const worst = Math.max(0, ...items.map(sc => sc.current?.pct ?? 0));
        return [h('div', { class: `ipam-row k-space dhcp-side-node${worst >= 85 ? ' over' : ''}`, style: { '--d': d }, title: open ? t('zuklappen') : t('aufklappen'),
          onclick: () => { if (closedGroups.has(key)) closedGroups.delete(key); else closedGroups.add(key); saveClosed(); paint(); } },
          h('span', { class: `caret${open ? ' open' : ''}` }), h('span', { class: 'ipam-label' }, label),
          h('span', { class: 'ipam-sub' }, String(items.length))), ...(open ? kids() : [])];
      };
      const grpPart = (items, d, prefix) => {
        const grps = [...new Set(items.map(x => x.grp || ''))];
        const sorted = items.slice().sort((a, b2) => cmpNet(a, b2));
        if (grps.length <= 1 && !grps[0]) return sorted.map(sc => scopeRow(sc, d));
        return grps.sort((x, y) => (x || '\uffff').localeCompare(y || '\uffff')).flatMap(g => node(`${prefix}|g:${g}`, g || t('ohne Gruppe'), sorted.filter(x => (x.grp || '') === g), d, () => sorted.filter(x => (x.grp || '') === g).map(sc => scopeRow(sc, d + 1))));
      };
      if (!multiLoc) out.push(...grpPart(hits, 1, 'all'));
      else for (const l of locs) out.push(...node(`l:${l}`, l, byLoc.get(l), 1, () => grpPart(byLoc.get(l), 2, `l:${l}`)));
      if (q && !hits.length) out.push(h('div', { class: 'muted small reg-hint' }, t('Kein Scope passt.')));
      return out;
    }
    // Gliederung wie bei Probes und DNS: Überblick · Scopes · Server · Verwaltung
    const side = h('div', { class: 'ipam-side side-nav' },
      h('div', { class: 'reg-side-head' }, h('span', { class: 'section-title' }, 'DHCP')),
      h('div', { class: 'ipam-tree' },
        group(t('Überblick')),
        item('dash', t('Dashboard'), null, 'mdi-view-dashboard-outline'),
        group(t('Scopes')),
        item('overview', t('Alle Scopes'), all.length, 'mdi-ip-network-outline'),
        ...scopeTree(all),
        servers().length ? group(t('Server')) : null,
        ...servers().map(srvItem),
        group(t('Verwaltung')),
        item('import', t('Aus OPNsense (ISC) übernehmen'), null, 'mdi-file-import-outline')),
      h('div', { class: 'muted small reg-hint' }, servers().some(sv => sv.auto) ? t('Server mit „sofort übertragen“ bekommen Änderungen automatisch, die anderen nur mit Vorschau.') : servers().length ? t('Übertragen wird nie automatisch – immer mit Vorschau.') : t('DHCP-Server: in der OPNsense-Integration (Abgleich) „DHCP mit Kea verwalten“ einschalten.')));
    let main;
    if (section.startsWith('s:')) main = scopeView(all.find(s => `s:${s.id}` === section));
    else if (section.startsWith('srv:')) main = serverView(servers().find(sv => `srv:${sv.id}` === section));
    else if (section === 'import') main = importView();
    else if (section === 'overview') main = overview();
    else main = dashboardView();
    container.replaceChildren(side, split.el, main);
    split.apply();
  }

  async function refresh() {
    try {
      await load();
      paint();
      autoCompare();
    } catch (err) { toast(err.message, 'error'); }
  }

  // Beim Öffnen einmal still mit den Servern vergleichen, deren Scopes nicht als übertragen gelten –
  // was dort schon genauso eingerichtet ist, gilt danach als übertragen
  const compared = new Set();
  async function autoCompare() {
    const ids = [...new Set(scopes().filter(sc => sc.server_id && sc.sync !== 'ok').map(sc => sc.server_id))].filter(id => !compared.has(id) && servers().some(sv => sv.id === id));
    if (!ids.length) return;
    ids.forEach(id => compared.add(id));
    const before = JSON.stringify(data.scopes.map(sc => sc.sync));
    await Promise.all(ids.map(id => api('GET', `${API}/dhcp/servers/${id}/diff`).catch(() => null)));
    await load().catch(() => {});
    if (JSON.stringify(data.scopes.map(sc => sc.sync)) !== before) paint();
  }

  return {
    // Neu zeichnen ohne „Lade …“, wenn schon etwas da ist (automatisches Aktualisieren)
    render: el => { if (container !== el || !el.childElementCount) el.replaceChildren(h('div', { class: 'ipam-empty muted' }, t('Lade …'))); container = el; refresh(); },
    // Nicht automatisch neu laden, solange ein Vergleich oder Import offen ist (Auswahl ginge verloren)
    isBusy: () => section === 'import' || section.startsWith('srv:'),
    openScope: id => { section = `s:${id}`; },
    scopeDialog: (net, s) => load().then(() => scopeDialog(net, s)),
    reserveDialog: addrs => reserveDialog(addrs),
    unreserve
  };
}
