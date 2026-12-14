import { t, locale } from './i18n.js';

// DHCP im Netzplan: Übersicht aller Scopes (Auslastung, Spitzen, Verlauf), Scope-Details mit Grafik,
// Scopes anlegen/bearbeiten, Reservierungen, Abgleich mit DHCP-Servern (Kea …) und Import aus ISC (config.xml).
// Wird erst geladen, wenn DHCP gebraucht wird.

const SECTION_KEY = 'leitstand.ipam.dhcp';
const RANGES = () => [[24, t('Tag')], [168, t('Woche')], [720, t('Monat')], [8760, t('Jahr')]];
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
const leaseText = s => {
  if (!s) return t('Standard des Servers');
  if (s % 86400 === 0) return s === 86400 ? t('1 Tag') : t('{0} Tage', s / 86400);
  if (s % 3600 === 0) return `${s / 3600} h`;
  return s % 60 === 0 ? `${s / 60} min` : `${s} s`;
};

// SVG-Elemente (Grafik, Verlaufslinie)
const S = (tag, attrs = {}, ...kids) => {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) n.setAttribute(k, v);
  kids.flat().forEach(k => { if (k !== null && k !== undefined) n.append(k); });
  return n;
};

export function createDhcpUI(ctx) {
  const { h, api, toast, openModal, confirmDialog, icon, svgIcon, API, act, footer, field, input, selectEl, goToNet, when, ago } = ctx;
  const model = () => ctx.model();
  let data = { scopes: [], servers: [] };
  let section = (() => { try { return localStorage.getItem(SECTION_KEY) || 'overview'; } catch { return 'overview'; } })();
  let filter = 'all';
  let query = '';
  let range = 168;
  let container = null;
  let diffCache = null;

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

  function spark(points, s) {
    if (!points?.length) return h('span', { class: 'muted small' }, '–');
    const w = 96;
    const hgt = 22;
    const n = points.length;
    const x = i => (n === 1 ? w / 2 : (i / (n - 1)) * w);
    const y = p => hgt - 1 - (Math.min(100, p) / 100) * (hgt - 2);
    const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.pct).toFixed(1)}`).join(' ');
    const svg = S('svg', { class: 'dhcp-spark', viewBox: `0 0 ${w} ${hgt}`, width: w, height: hgt },
      s && !s.full_ok ? S('line', { x1: 0, x2: w, y1: y(s.warn_pct), y2: y(s.warn_pct), class: 'warn-line' }) : null,
      S('path', { d, class: 'line' }));
    return svg;
  }

  function syncChip(s) {
    if (!s.server_id) return h('span', { class: 'chip tiny muted-chip', title: t('Keinem DHCP-Server zugeordnet – nur im Plan') }, t('nur Plan'));
    const map = { new: [t('nicht übertragen'), 'pend'], changed: [t('Änderungen offen'), 'pend'], ok: [t('übertragen'), 'ok'] };
    const [label, cls] = map[s.sync] || [s.sync, ''];
    return h('span', { class: `chip tiny sync-${cls}`, title: t('Server: {0}', s.server) }, label);
  }

  const vlanText = s => (s.vlan_id ? `VLAN ${s.vlan_id}` : '');
  const poolText = s => s.pools.map(p => `${p[0]} – ${p[1]}`).join(', ');

  // ---------- Übersicht ----------

  function overview() {
    const all = scopes();
    const q = query.trim().toLowerCase();
    let list = all.filter(s => !q || [s.network, s.name, s.net_name, vlanText(s), poolText(s), s.server].some(x => String(x || '').toLowerCase().includes(q)));
    if (filter === 'warn') list = list.filter(overWarn);
    if (filter === 'exceptions') list = list.filter(isException);
    if (filter === 'top') list = list.filter(s => !s.full_ok).sort((a, b) => (b.peak7d?.pct ?? 0) - (a.peak7d?.pct ?? 0)).slice(0, 10);
    const count = f => all.filter(f).length;
    const chip = (id, label, n) => h('button', { class: `chip${filter === id ? ' on' : ''}`, onclick: () => { filter = id; paint(); } }, n === null ? label : `${label} (${n})`);
    const search = input(query, { class: 'dhcp-search', placeholder: t('Netz, Name, VLAN, Pool …') });
    search.addEventListener('input', () => { query = search.value; const pos = search.selectionStart; paint(); const el = container.querySelector('.dhcp-search'); el?.focus(); el?.setSelectionRange(pos, pos); });
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-ip-network-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('DHCP-Scopes'))),
        h('div', { class: 'net-chips' },
          h('button', { class: 'btn small-btn', onclick: () => pickNetDialog() }, t('Scope anlegen …')))),
      h('p', { class: 'muted small' }, t('Der Netzplan ist führend: Scopes und Reservierungen hier pflegen und gezielt zum DHCP-Server übertragen. Auslastung aus den DHCP-Leases des Abgleichs (alle paar Minuten), Spitzen aus den stündlichen Höchstwerten (ein Jahr lang).')),
      h('div', { class: 'ipam-tabbar' },
        h('div', { class: 'filter-chips' },
          chip('all', t('Alle'), all.length),
          chip('top', t('Top 10'), null),
          chip('warn', t('Über Schwelle'), count(overWarn)),
          chip('exceptions', t('Ausnahmen'), count(isException))),
        h('span', { class: 'tb-space' }), search),
      list.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table dhcp-table' },
        h('thead', {}, h('tr', {}, ...[t('Netz'), t('Name'), t('Pool'), t('Größe'), t('Res.'), t('Jetzt'), t('Spitze 24 h'), t('Spitze 7 Tage'), t('Verlauf 24 h'), t('Server')].map(x => h('th', {}, x)))),
        h('tbody', {}, list.map(s => h('tr', { class: `row${overWarn(s) ? ' dhcp-over' : ''}` },
          h('td', { class: 'open-net', onclick: () => setSection(`s:${s.id}`) }, h('span', { class: 'mono net-link' }, s.network)),
          h('td', {}, s.name || s.net_name || h('span', { class: 'muted' }, '–'), vlanText(s) ? h('span', { class: 'chip tiny' }, vlanText(s)) : null,
            s.full_ok ? h('span', { class: 'chip tiny', title: t('Kleiner Pool, der immer voll ist – keine Warnung') }, t('voll ist normal')) : null),
          h('td', { class: 'mono small' }, poolText(s)),
          h('td', { class: 'mono' }, String(s.size)),
          h('td', { class: 'mono' }, String(s.reservations)),
          usageCell(s.current, s), usageCell(s.peak24, s), usageCell(s.peak7d, s),
          h('td', {}, spark(s.spark, s)),
          h('td', {}, syncChip(s)))))))
        : h('div', { class: 'ipam-empty muted' }, all.length ? t('Nichts in dieser Auswahl.')
          : t('Noch keine DHCP-Scopes. Rechtsklick auf ein Netz → „DHCP-Scope anlegen …“, „Scope anlegen …“ oben oder links „Aus OPNsense (ISC) übernehmen“.')));
  }

  // ---------- Scope-Details ----------

  function chart(points, s, hours) {
    const W = 860;
    const H = 220;
    const pad = { l: 40, r: 12, t: 12, b: 26 };
    const iw = W - pad.l - pad.r;
    const ih = H - pad.t - pad.b;
    const end = Date.now();
    const start = end - hours * 3600000;
    // Ab einem Monat: Tageshöchstwerte, damit die Linie lesbar bleibt
    let pts = points.map(p => ({ at: Date.parse(p.hour), pct: p.pct, used: p.used, size: p.size }));
    if (hours > 720) {
      const days = new Map();
      for (const p of pts) { const k = new Date(p.at).toISOString().slice(0, 10); const c = days.get(k); if (!c || p.pct > c.pct) days.set(k, { ...p, at: Date.parse(`${k}T12:00:00Z`) }); }
      pts = [...days.values()].sort((a, b) => a.at - b.at);
    }
    const x = at => pad.l + ((at - start) / (end - start)) * iw;
    const y = p => pad.t + ih - (Math.min(100, p) / 100) * ih;
    const grid = [0, 25, 50, 75, 100].map(p => [
      S('line', { x1: pad.l, x2: W - pad.r, y1: y(p), y2: y(p), class: 'grid' }),
      S('text', { x: pad.l - 6, y: y(p) + 4, class: 'lbl', 'text-anchor': 'end' }, `${p}%`)]).flat();
    const ticks = [];
    const step = hours <= 24 ? 6 * 3600000 : hours <= 168 ? 86400000 : hours <= 720 ? 7 * 86400000 : 30 * 86400000;
    for (let at = Math.ceil(start / step) * step; at <= end; at += step) {
      const d = new Date(at);
      const label = hours <= 24 ? d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : hours <= 720 ? d.toLocaleDateString(locale(), { day: '2-digit', month: '2-digit' }) : d.toLocaleDateString(locale(), { month: 'short', year: '2-digit' });
      ticks.push(S('text', { x: x(at), y: H - 8, class: 'lbl', 'text-anchor': 'middle' }, label));
    }
    // Lücken (z. B. Abruf aus) nicht verbinden
    const gap = hours > 720 ? 2 * 86400000 : 2 * 3600000;
    const segs = [];
    let cur = [];
    for (const p of pts) { if (cur.length && p.at - cur[cur.length - 1].at > gap) { segs.push(cur); cur = []; } cur.push(p); }
    if (cur.length) segs.push(cur);
    const paths = segs.flatMap(seg => {
      const line = seg.map((p, i) => `${i ? 'L' : 'M'}${x(p.at).toFixed(1)},${y(p.pct).toFixed(1)}`).join(' ');
      const area = `${line} L${x(seg[seg.length - 1].at).toFixed(1)},${y(0)} L${x(seg[0].at).toFixed(1)},${y(0)} Z`;
      return [S('path', { d: area, class: 'area' }), S('path', { d: line, class: 'line' }), ...(seg.length === 1 ? [S('circle', { cx: x(seg[0].at), cy: y(seg[0].pct), r: 2.5, class: 'dot' })] : [])];
    });
    const tip = h('div', { class: 'dhcp-tip', hidden: true });
    const svg = S('svg', { class: 'dhcp-chart', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' },
      ...grid, ...ticks,
      s.full_ok ? null : S('line', { x1: pad.l, x2: W - pad.r, y1: y(s.warn_pct), y2: y(s.warn_pct), class: 'warn-line' }),
      ...paths);
    svg.addEventListener('mousemove', e => {
      if (!pts.length) return;
      const r = svg.getBoundingClientRect();
      const at = start + ((e.clientX - r.left) / r.width * W - pad.l) / iw * (end - start);
      const p = pts.reduce((a, b) => (Math.abs(b.at - at) < Math.abs(a.at - at) ? b : a));
      tip.hidden = false;
      tip.style.left = `${((x(p.at) / W) * 100).toFixed(2)}%`;
      tip.textContent = `${new Date(p.at).toLocaleString(locale(), hours > 720 ? { dateStyle: 'medium' } : { dateStyle: 'short', timeStyle: 'short' })} · ${t('max. {0} von {1}', p.used, p.size)} · ${pctText(p.pct)}`;
    });
    svg.addEventListener('mouseleave', () => { tip.hidden = true; });
    return h('div', { class: 'dhcp-chart-wrap' }, svg, tip, pts.length ? null : h('div', { class: 'dhcp-chart-empty muted' }, t('Noch keine Werte in diesem Zeitraum')));
  }

  function scopeView(s) {
    const net = netOf(s);
    const res = net ? net.space.addrs.filter(a => a.dhcp_res && a.family === 4 && a.v >= net.n && a.v <= net.last).sort((a, b) => (a.v < b.v ? -1 : 1)) : [];
    const chartBox = h('div', { class: 'muted small' }, t('Lade …'));
    api('GET', `${API}/dhcp/scopes/${s.id}/usage?hours=${range}`).then(r => chartBox.replaceChildren(chart(r.points, s, range))).catch(err => chartBox.replaceChildren(h('div', { class: 'kv-error' }, err.message)));
    const info = [
      [t('Pool'), s.pools.map(p => h('div', { class: 'mono' }, `${p[0]} – ${p[1]}`))],
      [t('Größe'), t('{0} Adressen', s.size)],
      [t('Gateway'), s.gateway || '–'],
      [t('DNS-Server'), s.dns.join(', ') || '–'],
      [t('Domain'), s.domain || '–'],
      [t('Lease-Zeit'), leaseText(s.lease_time)],
      [t('Warnschwelle'), s.full_ok ? t('aus – voll ist normal') : `${s.warn_pct} %`],
      [t('Server'), s.server || t('keiner – nur im Plan')]
    ];
    const peaks = [[t('Jetzt'), s.current], [t('Spitze 24 h'), s.peak24], [t('Spitze 7 Tage'), s.peak7d], [t('Spitze 30 Tage'), s.peak30d]];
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
      h('div', { class: 'dhcp-peaks' }, peaks.map(([label, u]) => h('div', { class: 'dhcp-peak' },
        h('span', { class: 'info-key' }, label),
        u ? h('span', { class: 'dhcp-peak-val' }, h('strong', {}, pctText(u.pct)), h('span', { class: 'muted small' }, ` ${u.used}/${u.size}`)) : h('span', { class: 'muted' }, '–'),
        u ? bar(u.pct, s) : null))),
      h('div', { class: 'ipam-tabbar' },
        h('span', { class: 'section-title' }, t('Höchste Belegung je Stunde')),
        h('span', { class: 'tb-space' }),
        h('div', { class: 'seg' }, RANGES().map(([v, l]) => h('button', { class: range === v ? 'on' : '', onclick: () => { range = v; paint(); } }, l)))),
      chartBox,
      h('div', { class: 'ipam-info dhcp-info' }, info.map(([k, v]) => h('div', { class: 'info-item' }, h('span', { class: 'info-key' }, k), h('span', { class: 'info-val' }, v)))),
      h('div', { class: 'ipam-tabbar' }, h('span', { class: 'section-title' }, t('Reservierungen ({0})', res.length)), h('span', { class: 'tb-space' }),
        h('span', { class: 'muted small' }, t('Reservieren: in der Adressliste des Netzes per Rechtsklick, „RES +“ oder im Adress-Dialog'))),
      res.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table' },
        h('thead', {}, h('tr', {}, ...[t('Adresse'), 'MAC', t('Hostname'), t('Beschreibung'), ''].map(x => h('th', {}, x)))),
        h('tbody', {}, res.map(a => h('tr', { class: 'row' },
          h('td', { class: 'mono' }, a.address, inPools(s.pools, Number(a.v)) ? h('span', { class: 'chip tiny warn', title: t('Liegt im dynamischen Pool') }, t('im Pool')) : null),
          h('td', { class: 'mono' }, a.mac, localMac(a.mac) ? h('span', { class: 'mac-vendor local', title: t('Lokal vergebene MAC – kann sich ändern (private WLAN-Adresse)') }, t('zufällig/lokal')) : null),
          h('td', {}, a.hostname || '–'),
          h('td', { class: 'small muted' }, a.description || ''),
          h('td', { class: 'nowrap' }, h('button', { class: 'btn small-btn', disabled: !canWrite(s), onclick: () => unreserve([a]) }, t('Entfernen')))))))) : h('div', { class: 'ipam-empty muted' }, t('Keine Reservierungen.')));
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
        warn_pct: Number(warn.value) || 85, full_ok: fullOk.checked, server_id: server.value ? Number(server.value) : null, pools: pools.filter(p => p[0] || p[1])
      };
      act(() => (s ? api('PUT', `${API}/dhcp/scopes/${s.id}`, body) : api('POST', `${API}/dhcp/scopes`, { ...body, net_id: net.id })),
        s ? t('DHCP-Scope gespeichert') : t('DHCP-Scope angelegt'),
        r => { m.close(); if (r && ctx.mode() === 'dhcp') { section = `s:${r.id}`; refresh(); } return null; });
    };
    modal(s ? t('DHCP-Scope {0}/{1}', net.network, net.prefix) : t('DHCP-Scope anlegen: {0}/{1}', net.network, net.prefix), h('div', {},
      field(t('Name'), name),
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
        message: t('{0} Änderungen auf {1} ausführen und Kea neu laden:\n{2}', list.length, sv.name, list.slice(0, 12).map(o => `• ${whatLabel(o)} ${opLabel(o)}: ${o.label}`).join('\n') + (list.length > 12 ? '\n…' : ''))
      })) return;
      try {
        const r = await api('POST', `${API}/dhcp/servers/${sv.id}/push`, { keys });
        toast(r.open ? t('{0} übertragen, {1} noch offen', r.applied, r.open) : t('{0} übertragen', r.applied));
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
    const remoteRows = remote.map(o => {
      choice.set(o.key, 'keep');
      const sel = selectEl([['keep', t('so lassen')], ['pull', t('in den Plan übernehmen')], ['delete', t('auf dem Server löschen')]], 'keep');
      sel.addEventListener('change', () => choice.set(o.key, sel.value));
      return h('tr', { class: 'row' }, h('td', { class: 'nowrap' }, sel), h('td', {}, h('span', { class: 'find-type' }, whatLabel(o))), h('td', { class: 'mono' }, o.label), h('td', { class: 'small muted' }, t(o.detail)));
    });
    const out = [
      h('div', { class: 'muted small' }, t('Kea {0} · Interfaces: {1} · verglichen {2}', d.enabled ? t('aktiv') : t('aus'), d.interfaces.join(', ') || '–', ago(d.at))),
      sv.auto ? h('div', { class: `dhcp-msg ${sv.autoState && !sv.autoState.ok ? 'err' : 'ok'}` },
        t('Sofort übertragen ist eingeschaltet – Änderungen gehen wenige Sekunden nach dem Speichern zur Firewall.'),
        sv.autoState ? ` ${sv.autoState.ok ? t('Zuletzt {0}: {1} übertragen.', ago(sv.autoState.at), sv.autoState.applied) : t('Zuletzt {0} fehlgeschlagen: {1}', ago(sv.autoState.at), t(sv.autoState.error))}` : '') : null,
      d.enabled ? null : h('div', { class: 'dhcp-msg warn' }, t('Kea ist auf der Firewall noch nicht aktiviert. Übertragen geht trotzdem; einschalten unter Dienste › Kea DHCP › Kea DHCPv4 (Interfaces wählen) – erst nachdem ISC auf diesen Interfaces aus ist.')),
      h('div', { class: 'ipam-tabbar' }, h('span', { class: 'section-title' }, t('Plan → Server ({0})', pushTable.length)), h('span', { class: 'tb-space' }),
        pushTable.length ? h('button', { class: 'btn small-btn primary', onclick: () => doPush([...push]) }, t('Ausgewählte übertragen …')) : null),
      pushTable.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table sync-table' },
        h('thead', {}, h('tr', {}, h('th', { class: 'pick' }, ''), ...[t('Änderung'), t('Netz / Adresse'), t('Details')].map(x => h('th', {}, x)))), h('tbody', {}, pushBoxes)))
        : h('div', { class: 'ipam-empty muted' }, t('Alles übertragen – Plan und Server stimmen überein.')),
      h('div', { class: 'ipam-tabbar' }, h('span', { class: 'section-title' }, t('Nur auf dem Server ({0})', remote.length)), h('span', { class: 'tb-space' }),
        remote.length ? h('button', {
          class: 'btn small-btn', onclick: async () => {
            const pull = [...choice].filter(([, v]) => v === 'pull').map(([k]) => k);
            const del = [...choice].filter(([, v]) => v === 'delete').map(([k]) => k);
            if (!pull.length && !del.length) return toast(t('Nichts ausgewählt'), 'error');
            if (pull.length) await doPull(pull);
            if (del.length) await doPush(del);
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
    if (section.startsWith('s:') && !all.some(s => `s:${s.id}` === section)) section = 'overview';
    if (section.startsWith('srv:') && !servers().some(sv => `srv:${sv.id}` === section)) section = 'overview';
    const item = (id, label, sub, iconName, title = '') => h('div', {
      class: `ipam-row k-space${section === id || (id === 'overview' && section.startsWith('s:')) ? ' sel' : ''}`, style: { '--d': 0 }, title, onclick: () => setSection(id)
    }, h('span', { class: 'caret none' }), icon(iconName, label, 'sm'), h('span', { class: 'ipam-label' }, label), sub !== null && sub !== undefined ? h('span', { class: 'ipam-sub' }, String(sub)) : null);
    const pending = id => all.filter(s => s.server_id === id && s.sync !== 'ok').length || null;
    const side = h('div', { class: 'ipam-side' },
      h('div', { class: 'reg-side-head' }, h('span', { class: 'section-title' }, 'DHCP')),
      h('div', { class: 'ipam-tree' },
        item('overview', t('Scopes'), all.length, 'mdi-ip-network-outline'),
        ...servers().map(sv => item(`srv:${sv.id}`, sv.name, pending(sv.id), 'mdi-server-network', t('{0} – offene Scopes: {1}', sv.driver, pending(sv.id) || 0))),
        item('import', t('Aus OPNsense (ISC) übernehmen'), null, 'mdi-file-import-outline')),
      h('div', { class: 'muted small reg-hint' }, servers().some(sv => sv.auto) ? t('Server mit „sofort übertragen“ bekommen Änderungen automatisch, die anderen nur mit Vorschau.') : servers().length ? t('Übertragen wird nie automatisch – immer mit Vorschau.') : t('DHCP-Server: in der OPNsense-Integration (Abgleich) „DHCP mit Kea verwalten“ einschalten.')));
    let main;
    if (section.startsWith('s:')) main = scopeView(all.find(s => `s:${s.id}` === section));
    else if (section.startsWith('srv:')) main = serverView(servers().find(sv => `srv:${sv.id}` === section));
    else if (section === 'import') main = importView();
    else main = overview();
    container.replaceChildren(side, main);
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
