import { createSideSplit } from './sidesplit.js';
import { t } from './i18n.js';

// Abgleich mit Integrationen (OPNsense, UniFi, DNS, Ping) und Zeitpläne für Ping/DNS.
// Befunde je Integration, nach Aufgabe: Entdecken, Anreichern, Prüfen (Schiefstand der Zielsysteme).
// Aktionen je Befund: in den Plan, ins Zielsystem schreiben (UniFi), so lassen.
// Wird erst geladen, wenn die Ansicht „Abgleich“ geöffnet wird.

const SECTION_KEY = 'leitstand.ipam.sync';
const EVERY = () => [[0, t('nur manuell')], [0.5, t('alle 30 Sekunden')], [1, t('jede Minute')], [2, t('alle 2 Minuten')], [5, t('alle 5 Minuten')], [15, t('alle 15 Minuten')], [30, t('alle 30 Minuten')], [60, t('stündlich')], [360, t('alle 6 Stunden')], [1440, t('täglich')]];
const SCHED_EVERY = () => [[15, t('alle 15 Minuten')], [30, t('alle 30 Minuten')], [60, t('stündlich')], [180, t('alle 3 Stunden')], [360, t('alle 6 Stunden')], [720, t('alle 12 Stunden')], [1440, t('täglich')], [10080, t('wöchentlich')]];
const MODES = () => [['off', t('Aus')], ['observe', t('Beobachten')], ['auto', t('Automatisch')]];
const KIND_ICONS = { opnsense: 'mdi-wall-fire', unifi: 'mdi-access-point-network', dns: 'mdi-dns-outline', ping: 'mdi-radar' };
const GROUPS = () => [['discover', t('Entdecken')], ['enrich', t('Anreichern')], ['check', t('Prüfen')]];

export function createSyncUI(ctx) {
  const { h, api, toast, openModal, confirmDialog, icon, svgIcon, API, act, footer, field, input, selectEl, goToNet, when, ago } = ctx;
  const split = createSideSplit({ h, key: 'leitstand.ipam.sync.sidew', def: 300 });
  const model = () => ctx.model();
  let data = { kinds: [], integrations: [], schedules: [] };
  let section = (() => { try { return localStorage.getItem(SECTION_KEY) || ''; } catch { return ''; } })();
  let filter = '';
  let group = '';
  let showIgnored = false;
  const picked = new Set();
  let container = null;
  let findings = [];

  const setSection = s => { section = s; picked.clear(); filter = ''; group = ''; try { localStorage.setItem(SECTION_KEY, s); } catch { /* egal */ } refresh(); };
  const everyText = (list, v) => list.find(([m]) => m === Number(v))?.[1] || t('alle {0} Minuten', v);
  const spaceName = id => model().spaceById.get(id)?.name || '?';
  // Kürzel einer Quelle („DHCP“, „UniFi“ …) und Name eines Werte-Besitzers („OPNsense · DHCP“, „von Hand“)
  const shortOf = (kindId, src) => data.kinds.find(k => k.id === kindId)?.sources?.[src]?.short || src;
  const nameOf = (kindId, src) => { const d = data.kinds.find(k => k.id === kindId)?.sources?.[src]; return d ? t(d.name || d.short || src) : src; };
  const ownerName = key => {
    if (!key || key === 'manual') return t('von Hand');
    const [id, src] = String(key).split(':');
    const r = data.integrations.find(i => String(i.id) === id);
    return r ? `${r.name} · ${nameOf(r.kind, src)}` : src || key;
  };
  const modal = (title, body, okLabel, onOk, opts = {}) => {
    const m = openModal({ title, body, wide: opts.wide });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, okLabel, () => onOk(m), opts.extra || [])));
    return m;
  };

  async function load() {
    data = await api('GET', `${API}/sync`);
    // Mandanten-Ansicht: nur Integrationen, die in Bereiche dieses Mandanten schreiben
    data.integrations = data.integrations.filter(i => ctx.spaceVisible(i.space_id));
    ctx.setOpen(data.integrations.reduce((n, i) => n + i.open, 0));
  }

  // ---------- Integration einrichten ----------

  function integrationDialog(row = null, kindId = 'opnsense') {
    const kind = data.kinds.find(k => k.id === (row?.kind || kindId)) || data.kinds[0];
    const spaces = model().spaces.filter(sp => !sp.is_template && (ctx.spaceVisible(sp.id) || sp.id === row?.space_id));
    const name = input(row?.name || kind.name, { placeholder: t('z. B. OPNsense Zuhause') });
    const space = selectEl(spaces.map(sp => [String(sp.id), sp.tenant ? `${sp.tenant.name} / ${sp.name}` : sp.name]), String(row?.space_id || spaces[0]?.id || ''));
    const cfg = {};
    const cfgFields = kind.fields.map(f => {
      let el;
      if (f.type === 'checkbox') el = h('input', { type: 'checkbox', checked: !!row?.config?.[f.key] });
      else el = input(f.secret ? '' : row?.config?.[f.key] || '', { type: f.secret ? 'password' : 'text', placeholder: f.secret && row?.saved?.[f.key] ? t('unverändert (gespeichert)') : f.placeholder || '', autocomplete: 'off' });
      cfg[f.key] = el;
      return f.type === 'checkbox' ? h('label', { class: 'check-row' }, el, h('span', {}, t(f.label))) : field(t(f.label), el);
    });
    const settings = row?.settings || { sources: {}, staleDays: 30, keepDays: 90 };
    const srcRows = Object.entries(kind.sources).filter(([, src]) => !src.passive).map(([key, src]) => {
      const cur = settings.sources?.[key] || src.defaults || { every: 15, mode: 'observe' };
      // PTR fragt jede Adresse einzeln – kürzer als 15 Minuten nicht anbieten
      const every = selectEl(EVERY().filter(([v]) => !src.targets || !v || v >= 15).map(([v, l]) => [String(v), l]), String(src.targets && cur.every > 0 && cur.every < 15 ? 15 : cur.every));
      const mode = selectEl(MODES(), cur.mode);
      const sync = () => { every.disabled = mode.value === 'off'; };
      mode.addEventListener('change', sync);
      sync();
      return { key, every, mode, el: h('tr', {}, h('td', {}, h('div', {}, t(src.label)), h('div', { class: 'muted small' }, t(src.help))), h('td', {}, mode), h('td', {}, every)) };
    });
    const stale = input(String(settings.staleDays ?? 30), { type: 'number', min: 1, max: 3650 });
    const autoFree = h('input', { type: 'checkbox', checked: !!settings.autoFree });
    const privateOnly = h('input', { type: 'checkbox', checked: !!settings.privateOnly });
    const exclude = input((settings.excludeIfaces || []).join(', '), { placeholder: t('z. B. WAN, 100, Gast') });
    const usageSources = Object.values(kind.sources).some(x => x.usage);
    const keep = input(String(settings.keepDays ?? 90), { type: 'number', min: 1, max: 3650 });
    const testOut = h('div', { class: 'sync-test' });
    const values = () => ({
      kind: kind.id, name: name.value, space_id: Number(space.value),
      config: Object.fromEntries(Object.entries(cfg).map(([k, el]) => [k, el.type === 'checkbox' ? el.checked : el.value])),
      settings: { sources: Object.fromEntries(srcRows.map(r => [r.key, { every: Number(r.every.value), mode: r.mode.value }])), staleDays: Number(stale.value), keepDays: Number(keep.value), autoFree: autoFree.checked,
        privateOnly: privateOnly.checked, excludeIfaces: exclude.value }
    });
    const test = async btn => {
      btn.disabled = true;
      testOut.replaceChildren(h('span', { class: 'muted small' }, t('Teste vom Leitstand-Server aus …')));
      try {
        const r = await api('POST', `${API}/sync/test`, { ...values(), id: row?.id });
        testOut.replaceChildren(...Object.entries(r).map(([k, v]) => h('div', { class: `test-line ${v.ok ? 'ok' : 'bad'}` },
          h('span', { class: `ping-dot ${v.ok ? 'ok' : 'down'}` }), h('strong', {}, t(kind.sources[k]?.label || k)), ' ',
          v.ok ? t('{0} Einträge{1}', v.count, v.note ? ` · ${v.note}` : '') : t(v.error))));
      } catch (err) {
        testOut.replaceChildren(h('div', { class: 'test-line bad' }, err.message));
      } finally { btn.disabled = false; }
    };
    const testBtn = h('button', { class: 'btn small-btn', onclick: e => test(e.currentTarget) }, t('Verbindung testen'));
    modal(row ? t('{0} – Einstellungen', row.name) : t('{0} anbinden', kind.name), h('div', { class: 'sync-form' },
      h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Abgleichen mit Bereich'), space)),
      ...cfgFields,
      h('div', { class: 'test-row' }, testBtn, testOut),
      h('p', { class: 'muted small' }, [t(kind.hint || ''), t('Zugangsdaten werden verschlüsselt gespeichert und nie an den Browser geschickt.')].filter(Boolean).join(' ')),
      srcRows.length ? h('div', { class: 'section-title' }, t('Was wird wie abgefragt?')) : null,
      srcRows.length ? h('table', { class: 'ipam-table sync-sources' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Quelle')), h('th', {}, t('Betriebsart')), h('th', {}, t('Intervall')))),
        h('tbody', {}, srcRows.map(r => r.el))) : null,
      srcRows.length ? h('p', { class: 'muted small' }, t('Aus: wird nicht abgefragt. Beobachten: meldet Befunde, ändert nichts. Automatisch: übernimmt zusätzlich Sicheres – neue Adressen und Netze, fehlende MAC/Hostnamen, umgezogene Leases; bestehende Werte nur, wenn sie aus einer älteren Beobachtung stammen. Von Hand eingetragene Werte bleiben immer; ins Zielsystem geschrieben wird nur auf Klick.')) : null,
      h('div', { class: 'section-title' }, t('Filter')),
      h('label', { class: 'check-row' }, privateOnly, h('span', {}, t('Nur private Adressen übernehmen (RFC 1918, CGNAT, ULA …) – öffentliche IPs, z. B. aus einem WAN-Netz, werden ignoriert'))),
      field(t('Diese Netze/Interfaces ignorieren'), exclude, t('Namen kommagetrennt, wie in der Spalte „Gesehen“ hinter der MAC (UniFi: Netzname, OPNsense: Interface). Schon gesammelte Beobachtungen daraus werden beim nächsten Abruf vergessen.')),
      usageSources ? h('label', { class: 'check-row' }, autoFree, h('span', {}, t('Lange nicht gesehene Adressen automatisch auf „Frei“ setzen – nur wenn ihr Status aus dem Abgleich stammt (von Hand gesetzte bleiben); Name, MAC und Notizen bleiben erhalten'))) : null,
      h('div', { class: 'ipam-two' },
        field(t('Als „lange nicht gesehen“ nach (Tagen)'), stale),
        field(t('Beobachtungen vergessen nach (Tagen)'), keep))),
    t('Speichern'), m => act(async () => {
      const r = row ? await api('PUT', `${API}/sync/integrations/${row.id}`, values()) : await api('POST', `${API}/sync/integrations`, values());
      if (!row) api('POST', `${API}/sync/integrations/${r.id}/fetch`, {}).then(() => refresh()).catch(err => toast(err.message, 'error'));
      return r;
    }, row ? t('Gespeichert') : t('Integration angelegt – erster Abruf läuft'), r => { m.close(); section = `i:${r.id}`; refresh(); return null; }), { wide: true });
    // Gleicher Name wie der Provider, solange nichts anderes eingetragen ist
    if (!row) name.placeholder = kind.name;
  }

  function removeDialog(row) {
    const m = openModal({
      title: t('{0} entfernen', row.name),
      body: h('div', {},
        h('p', {}, t('Was soll mit den Einträgen passieren, die diese Integration in den Netzplan übernommen hat?')),
        h('p', { class: 'muted small' }, t('{0} Einträge (Adressen/Netze) wurden von ihr angelegt und seither nicht von dir geändert. Einträge, die du bearbeitet hast, gehören dir und bleiben in jedem Fall. Beides lässt sich rückgängig machen.', row.created)))
    });
    const run = mode => act(() => api('DELETE', `${API}/sync/integrations/${row.id}?mode=${mode}`),
      r => (mode === 'cleanup' ? t('Entfernt – {0} Adressen und {1} Netze aufgeräumt', r.addresses, r.nets) : t('Entfernt – Daten bleiben im Plan')),
      () => { m.close(); section = 'integrations'; refresh(); return null; });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' },
      h('button', { class: 'btn', onclick: () => m.close() }, t('Abbrechen')),
      h('button', { class: 'btn', onclick: () => run('keep') }, t('Entfernen, Daten behalten')),
      h('button', { class: 'btn danger', onclick: () => run('cleanup') }, t('Entfernen und aufräumen'))));
  }

  async function fetchNow(row, btn) {
    if (btn) { btn.disabled = true; btn.textContent = t('Rufe ab …'); }
    try {
      const r = await api('POST', `${API}/sync/integrations/${row.id}/fetch`, {});
      const auto = r.state?.lastAuto;
      toast(auto && Date.now() - Date.parse(auto.at) < 10000 && auto.applied ? t('Abgerufen – {0} automatisch übernommen', auto.applied) : t('Abgerufen'));
      await ctx.reload();
      await refresh();
    } catch (err) {
      toast(err.message, 'error');
      if (btn) { btn.disabled = false; btn.textContent = t('Jetzt abrufen'); }
    }
  }

  // ---------- Zeitpläne ----------

  function netPicker(preset) {
    const chosen = new Set(preset);
    const tpl = new Set(model().spaces.filter(sp => sp.is_template).map(sp => sp.id));
    const nets = [...model().nets.values()].filter(n => !tpl.has(n.space_id))
      .sort((a, b) => a.space_id - b.space_id || a.family - b.family || (a.n < b.n ? -1 : a.n > b.n ? 1 : a.prefix - b.prefix));
    const search = input('', { placeholder: t('Netz oder Name filtern …') });
    const list = h('div', { class: 'cfg-list net-pick' });
    const count = h('span', { class: 'muted small' });
    const paint = () => {
      const q = search.value.trim().toLowerCase();
      const shown = nets.filter(n => chosen.has(n.id) || !q || `${n.network}/${n.prefix} ${n.name}`.toLowerCase().includes(q)).slice(0, 300);
      list.replaceChildren(...shown.map(n => h('label', { class: 'cfg-row', style: { paddingLeft: `${8 + n.depth * 14}px` } },
        h('input', { type: 'checkbox', checked: chosen.has(n.id), onchange: e => { if (e.target.checked) chosen.add(n.id); else chosen.delete(n.id); count.textContent = t('{0} ausgewählt', chosen.size); } }),
        h('span', { class: 'mono' }, `${n.network}/${n.prefix}`), h('span', { class: 'muted small' }, `${n.name || ''} · ${n.space.name}`))));
      count.textContent = t('{0} ausgewählt', chosen.size);
    };
    search.addEventListener('input', paint);
    paint();
    return { el: h('div', {}, h('div', { class: 'test-row' }, search, count), list), ids: () => [...chosen] };
  }

  function scheduleDialog(s = null, preset = null) {
    const name = input(s?.name || '', { placeholder: t('z. B. Nachtprüfung Server-Netze') });
    const kind = selectEl([['check', t('Erreichbarkeit prüfen (eingetragene Adressen, Ping + DNS)')], ['scan', t('Netze anpingen (alle Adressen)')]], s?.kind || 'check');
    const target = s?.target || (preset ? { net_ids: preset.net_ids } : { all: true });
    const scope = selectEl([['all', t('alle eingetragenen Adressen')], ['nets', t('nur ausgewählte Netze')]], target.all ? 'all' : 'nets');
    const picker = netPicker(target.net_ids || []);
    const every = selectEl(SCHED_EVERY().map(([v, l]) => [String(v), l]), String(s?.every || 1440));
    const ping = h('input', { type: 'checkbox', checked: s ? s.options.ping : true });
    const dns = h('input', { type: 'checkbox', checked: s ? s.options.dns : true });
    const add = h('input', { type: 'checkbox', checked: !!s?.options.add });
    const enabled = h('input', { type: 'checkbox', checked: s ? s.enabled : true });
    const addRow = h('label', { class: 'check-row' }, add, h('span', {}, t('Gefundene, noch nicht eingetragene Adressen gleich eintragen')));
    const pickWrap = h('div', {}, picker.el);
    const paint = () => {
      if (kind.value === 'scan') scope.value = 'nets';
      scope.disabled = kind.value === 'scan';
      pickWrap.hidden = scope.value === 'all';
      addRow.hidden = kind.value !== 'scan';
    };
    kind.addEventListener('change', paint);
    scope.addEventListener('change', paint);
    paint();
    const values = () => ({
      name: name.value, kind: kind.value, every: Number(every.value), enabled: enabled.checked,
      target: scope.value === 'all' ? { all: true } : { net_ids: picker.ids() },
      options: { ping: ping.checked, dns: dns.checked, add: add.checked }
    });
    modal(s ? t('Zeitplan bearbeiten') : t('Zeitplan anlegen'), h('div', {},
      h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Wie oft'), every)),
      field(t('Was'), kind),
      field(t('Welche Adressen'), scope), pickWrap,
      h('div', { class: 'check-line' }, h('label', { class: 'check-row' }, ping, h('span', {}, t('Ping'))), h('label', { class: 'check-row' }, dns, h('span', {}, t('DNS (A und PTR)'))), h('label', { class: 'check-row' }, enabled, h('span', {}, t('aktiv')))),
      addRow,
      h('p', { class: 'muted small' }, t('Läuft auf dem Leitstand-Server, auch wenn kein Browser offen ist. Anpingen geht bis /20 je Netz. Antwortende Adressen, die nicht im Plan stehen, erscheinen im Abgleich (Quelle „Ping“).'))),
    t('Speichern'), m => act(() => (s ? api('PUT', `${API}/sync/schedules/${s.id}`, values()) : api('POST', `${API}/sync/schedules`, values())),
      s ? t('Zeitplan gespeichert') : t('Zeitplan angelegt'), () => { m.close(); if (container) { section = 'schedules'; refresh(); } return null; }), { wide: true });
  }

  async function runSchedule(s, btn) {
    btn.disabled = true;
    btn.textContent = t('Läuft …');
    try {
      const r = await api('POST', `${API}/sync/schedules/${s.id}/run`, {});
      toast(r.ok ? t('{0} geprüft: {1} erreichbar, {2} mit DNS-Namen{3}', r.checked, r.reachable, r.resolved, r.added ? t(', {0} eingetragen', r.added) : '') : r.error, r.ok ? undefined : 'error');
      await ctx.reload();
      await refresh();
    } catch (err) { toast(err.message, 'error'); }
  }

  // ---------- Ansichten ----------

  const sourceLine = (row, kind) => h('div', { class: 'src-line' }, Object.entries(kind?.sources || {}).map(([k, src]) => {
    const st = row.state?.sources?.[k];
    const set = row.settings.sources[k];
    const off = set.mode === 'off';
    const title = `${t(src.label)}: ${off ? t('aus') : st ? (st.ok ? t('{0} Einträge{1}', st.count, st.note ? ` (${st.note})` : '') : t(st.error)) : t('noch nicht abgefragt')}${off || src.passive ? '' : ` · ${everyText(EVERY(), set.every)}`} · ${MODES().find(([m]) => m === set.mode)?.[1] || ''}${st && !off ? t(' · zuletzt {0}', when(st.at)) : ''}`;
    return h('span', { class: `src-chip ${off ? 'off' : st ? (st.ok ? 'ok' : 'bad') : ''}${set.every || src.passive ? '' : ' manual'}`, title },
      h('span', { class: `ping-dot ${off ? '' : st ? (st.ok ? 'ok' : 'down') : ''}` }), src.short && Object.values(kind.sources).filter(x => x.short === src.short).length > 1 ? t(src.label) : src.short || k,
      set.mode === 'auto' ? h('span', { class: 'auto-mark', title: t('übernimmt Sicheres automatisch') }, 'auto') : null);
  }));

  function integrationsView() {
    const kind = id => data.kinds.find(k => k.id === id);
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-connection', '', 'sm'), h('span', { class: 'dt-net' }, t('Integrationen'))),
        h('div', { class: 'net-chips' }, ...data.kinds.filter(k => !k.hidden).map(k => h('button', { class: 'btn small-btn', title: t(k.description || ''), onclick: () => integrationDialog(null, k.id) }, icon(KIND_ICONS[k.id] || 'mdi-connection', '', 'sm'), t('{0} anbinden …', k.name))))),
      h('p', { class: 'muted small' }, t('Der Netzplan ist führend. Integrationen zeigen, was im Netz wirklich los ist – OPNsense (DHCP-Leases und -Reservierungen, ARP/NDP, Interface-Netze), UniFi (Clients, feste IPs, Netze), DNS (Reverse-Lookup) und Ping (Netz anpingen, Erreichbarkeit prüfen) – und prüfen, ob die Zielsysteme zum Plan passen. Liefern mehrere Quellen einen Wert, gilt die neueste Beobachtung.')),
      data.integrations.length ? h('div', { class: 'sync-cards' }, data.integrations.map(r => h('div', { class: `sync-card${r.enabled ? '' : ' off'}` },
        h('div', { class: 'sync-card-head' },
          h('span', { class: 'sync-card-title' }, r.name),
          h('span', { class: 'chip' }, kind(r.kind)?.name || r.kind),
          r.enabled ? null : h('span', { class: 'chip warn' }, 'pausiert'),
          h('span', { class: 'tb-space' }),
          kind(r.kind)?.hidden ? null : h('button', { class: 'btn small-btn', onclick: e => fetchNow(r, e.currentTarget) }, t('Jetzt abrufen')),
          h('button', { class: 'btn small-btn', onclick: () => integrationDialog(r) }, t('Einstellungen')),
          kind(r.kind)?.hidden ? null : h('button', { class: 'btn small-btn', onclick: () => act(() => api('PUT', `${API}/sync/integrations/${r.id}`, { enabled: !r.enabled }), r.enabled ? t('Pausiert') : t('Fortgesetzt'), () => { refresh(); return null; }) }, r.enabled ? t('Pausieren') : t('Fortsetzen')),
          h('button', { class: 'btn small-btn', onclick: () => removeDialog(r) }, t('Entfernen …'))),
        h('div', { class: 'muted small' }, t('{0} · Bereich {1} · {2} Beobachtungen · {3} Einträge von ihr angelegt{4}', r.config.url || [r.config.server1, r.config.server2].filter(Boolean).join(', ') || t(kind(r.kind)?.description || ''), spaceName(r.space_id), r.observations, r.created, r.state?.lastRun ? t(' · zuletzt {0}', ago(r.state.lastRun)) : '')),
        sourceLine(r, kind(r.kind)),
        h('button', { class: `btn small-btn${r.open ? ' primary' : ''}`, onclick: () => setSection(`i:${r.id}`) }, r.open ? t('{0} offene Abweichungen ansehen', r.open) : t('Abgleich ansehen')))))
        : h('div', { class: 'ipam-empty muted' }, t('Noch keine Integration – z. B. „OPNsense anbinden …“ oder „UniFi anbinden …“.')));
  }

  function schedulesView() {
    const target = s => (s.target.all ? t('alle eingetragenen Adressen') : s.target.net_ids.map(id => model().nets.get(id)).filter(Boolean).map(n => `${n.network}/${n.prefix}`).join(', ') || '–');
    const result = r => (!r ? '–' : r.ok ? t('{0} geprüft, {1} erreichbar{2}', r.checked, r.reachable, r.added ? t(', {0} eingetragen', r.added) : '') : t('Fehler: {0}', r.error));
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-timer-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Zeitpläne'))),
        h('button', { class: 'btn small-btn', onclick: () => scheduleDialog() }, t('Zeitplan anlegen …'))),
      h('p', { class: 'muted small' }, t('Regelmäßige Ping- und DNS-Prüfungen vom Leitstand-Server aus. Ergebnisse landen in den Spalten Ping, DNS und „Zuletzt gesehen“. Tipp: Rechtsklick auf ein Netz → „Regelmäßig prüfen …“.')),
      data.schedules.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table' },
        h('thead', {}, h('tr', {}, [t('Name'), t('Was'), t('Adressen'), t('Wie oft'), t('Zuletzt'), t('Ergebnis'), ''].map(x => h('th', {}, x)))),
        h('tbody', {}, data.schedules.map(s => h('tr', { class: s.enabled ? '' : 'muted' },
          h('td', {}, s.name, s.enabled ? null : h('span', { class: 'chip tiny warn' }, t('aus'))),
          h('td', {}, s.kind === 'scan' ? t('Netze anpingen') : t('Erreichbarkeit prüfen')),
          h('td', { class: 'small' }, target(s)),
          h('td', {}, everyText(SCHED_EVERY(), s.every)),
          h('td', { title: s.last_run ? when(s.last_run) : '' }, s.last_run ? ago(s.last_run) : t('noch nie')),
          h('td', { class: `small${s.last_result && !s.last_result.ok ? ' seen-old' : ''}` }, result(s.last_result)),
          h('td', { class: 'nowrap' },
            h('button', { class: 'btn small-btn', onclick: e => runSchedule(s, e.currentTarget) }, t('Jetzt')),
            h('button', { class: 'btn small-btn', onclick: () => scheduleDialog(s) }, t('Bearbeiten')),
            h('button', { class: 'icon-btn', title: t('Löschen'), onclick: async () => { if (await confirmDialog({ message: t('Zeitplan „{0}“ löschen?', s.name) })) act(() => api('DELETE', `${API}/sync/schedules/${s.id}`), t('Zeitplan gelöscht'), () => { refresh(); return null; }); } }, svgIcon('close'))))))))
        : h('div', { class: 'ipam-empty muted' }, t('Noch keine Zeitpläne.')));
  }

  // Befunde einer Integration – nach Aufgabe gruppiert; je Befund: in den Plan, ins Zielsystem, so lassen
  function findingsView(row) {
    const kind = data.kinds.find(k => k.id === row.kind);
    const writes = !!(kind?.writes?.length && row.config?.write);
    const inGroup = f => !group || f.group === group;
    const visible = findings.filter(f => (showIgnored || !f.ignored) && inGroup(f) && (!filter || f.type === filter));
    for (const k of [...picked]) if (!visible.some(f => f.key === k)) picked.delete(k);
    const open = findings.filter(f => !f.ignored);
    const counts = new Map();
    for (const f of open.filter(inGroup)) counts.set(f.type, (counts.get(f.type) || 0) + 1);
    const gCount = g => open.filter(f => f.group === g).length;
    const labelOf = type => t(findings.find(f => f.type === type)?.label || type);
    const done = () => { picked.clear(); refresh(); return null; };
    const toPlan = keys => act(() => api('POST', `${API}/sync/integrations/${row.id}/apply`, { keys }),
      r => t('{0} in den Plan übernommen{1}', r.applied, r.errors?.length ? t(' – {0} nicht möglich: {1}', r.errors.length, r.errors[0]) : ''), done);
    const toSystem = keys => act(() => api('POST', `${API}/sync/integrations/${row.id}/push`, { keys }),
      r => t('{0} in {1} geschrieben{2}', r.pushed, kind?.name || row.name, r.errors?.length ? t(' – {0} nicht möglich: {1}', r.errors.length, r.errors[0]) : ''), done);
    const leave = (keys, on = true) => api('POST', `${API}/sync/integrations/${row.id}/ignore`, { keys, ignore: on }).then(done).catch(err => toast(err.message, 'error'));
    const openPlan = f => {
      const net = f.net_id ? model().nets.get(f.net_id) : null;
      if (net) return goToNet(net);
      const a = f.addr_id ? model().addrs.get(f.addr_id) : null;
      if (a) {
        const n = [...model().nets.values()].filter(x => x.space === a.space && x.family === a.family && x.n <= a.v && x.last >= a.v).sort((x, y) => y.prefix - x.prefix)[0];
        if (n) goToNet(n);
      }
    };
    const seenText = f => {
      if (f.type === 'mac_moved' || f.type === 'res_unused') return [t('jetzt auf {0}', f.seen.moved_to), f.seen.mac, f.seen.still ? t('alter Lease noch aktiv') : ''].filter(Boolean).join(' · ');
      if (f.type === 'res_plan_only') return t('keine Reservierung');
      if (f.type === 'uni_fixed') return f.seen.fixed_ip ? t('feste IP {0}', f.seen.fixed_ip) : t('keine feste IP');
      if (f.type === 'uni_name') return f.push?.now ? t('Name „{0}“', f.push.now) : t('kein Name');
      return [f.seen.hostname, f.seen.mac, f.seen.iface, f.seen.vlan ? `VLAN ${f.seen.vlan}` : '', f.type === 'net_gw' ? t('Gateway {0}', f.seen.gateway) : '',
        f.seen.fixed ? t('fest') : ''].filter(Boolean).join(' · ');
    };
    const planText = f => (f.plan ? [f.plan.hostname, f.plan.mac, f.plan.status ? ({ used: t('belegt'), dhcp: 'DHCP', reserved: t('reserviert'), free: t('frei') }[f.plan.status] || f.plan.status) : '',
      f.plan.vlan_id ? `VLAN ${f.plan.vlan_id}` : '', f.type === 'net_gw' ? (f.plan.gateway ? t('Gateway {0}', f.plan.gateway) : t('kein Gateway')) : '', f.plan.cidr || ''].filter(Boolean).join(' · ')
      : (f.net ? t('in {0}', f.net) : t('nicht im Plan')));
    // Wem gehört der Wert im Plan? Von Hand → nie automatisch; aus einer Beobachtung → die neuere gewinnt
    const ownerHint = f => (f.owner && f.wins !== undefined && f.wins !== null
      ? h('div', { class: `owner-hint ${f.wins ? 'win' : 'lose'}`, title: f.wins ? t('Der Wert im Plan stammt aus einer älteren Beobachtung ({0}) – bei „Automatisch“ wird er ersetzt', ownerName(f.owner)) : t('Der Wert im Plan wurde von Hand eingetragen – wird nur auf Klick ersetzt') },
        f.wins ? t('älter: {0}', ownerName(f.owner)) : t('von Hand')) : null);
    // Hinweise zu den Knöpfen: genau, was beim Klick passiert (zweispaltig: „Bezeichnung\tText“)
    const ST_TXT = st => ({ used: t('belegt'), dhcp: 'DHCP', reserved: t('reserviert'), free: t('frei') }[st] || st || '');
    const tipOf = (title, what, after) => [title, `${t('Was passiert')}\t${what}`, after ? `${t('Danach')}\t${after}` : '', `${t('Rückgängig')}\t${t('über ↶ bzw. die Zeitmaschine')}`].filter(Boolean).join('\n');
    const planHelp = f => {
      const sv = f.seen || {};
      const pl = f.plan || {};
      const what = {
        new_address: t('Legt {0} im Netz {1} an – Status „{2}“{3}{4}. Die Herkunft wird vermerkt.', f.address, f.net || '', ST_TXT(sv.status), sv.mac ? t(', MAC {0}', sv.mac) : '', sv.hostname ? t(', Hostname „{0}“', sv.hostname) : ''),
        status_free: t('Setzt den Status von {0} von „{1}“ auf „{2}“. Hostname, MAC und Notizen bleiben.', f.address, ST_TXT(pl.status), ST_TXT(sv.status)),
        mac_fill: t('Trägt bei {0} die MAC {1} ein.', f.address, sv.mac),
        host_fill: t('Trägt bei {0} den Hostnamen „{1}“ ein – der DNS-Name entsteht daraus beim nächsten Übertragen.', f.address, sv.hostname),
        mac_diff: t('Ersetzt bei {0} die MAC {1} durch {2}.', f.address, pl.mac, sv.mac),
        host_diff: t('Ersetzt bei {0} den Hostnamen „{1}“ durch „{2}“ – der DNS-Name (A/PTR) ändert sich beim nächsten Übertragen mit.', f.address, pl.hostname, sv.hostname),
        stale: t('Setzt {0} auf „frei“. Hostname, MAC und Notizen bleiben erhalten; DNS-Einträge werden beim nächsten Übertragen entfernt.', f.address),
        mac_moved: f.remove ? t('Löscht den überholten Eintrag {0} – er wurde von der Integration angelegt und nie bearbeitet. Das Gerät steht jetzt unter {1}.', f.address, sv.moved_to)
          : t('Gibt den überholten Eintrag {0} frei: Status „frei“, MAC und Hostname werden entfernt (Notizen bleiben). Das Gerät steht jetzt unter {1}.', f.address, sv.moved_to),
        net_missing: t('Legt das Netz {0} im Bereich an{1}{2}{3}.', f.address, sv.iface ? t(' mit dem Namen „{0}“', sv.iface) : '', sv.vlan ? t(', VLAN {0}', sv.vlan) : '', sv.gateway ? t(', Gateway {0}', sv.gateway) : ''),
        net_vlan: t('Setzt die VLAN-ID des Netzes {0} auf {1}.', f.address, sv.vlan),
        net_gw: t('Setzt das Gateway des Netzes {0} auf {1}.', f.address, sv.gateway),
        res_sys_only: t('Trägt {0} im Plan als DHCP-Reservierung ein: MAC {1}{2}, Status „belegt“. Fehlt die Adresse, wird sie angelegt.', f.address, sv.mac, sv.hostname ? t(', Hostname „{0}“ (nur wenn im Plan leer)', sv.hostname) : ''),
        uni_fixed_extra: t('Trägt {0} im Plan als DHCP-Reservierung ein: MAC {1}{2}, Status „belegt“. Fehlt die Adresse, wird sie angelegt.', f.address, sv.mac, sv.hostname ? t(', Hostname „{0}“ (nur wenn im Plan leer)', sv.hostname) : ''),
        res_mac_diff: t('Ersetzt bei der Reservierung {0} im Plan die MAC {1} durch {2} (wie im Zielsystem).', f.address, pl.mac, sv.mac)
      }[f.type] || t('Übernimmt den gemeldeten Wert in den Plan.');
      return tipOf(planLabel(f), what, t('Der Befund verschwindet; die Integration ändert nichts im Zielsystem.'));
    };
    const pushHelp = f => {
      const x = f.push;
      const what = x.kind === 'name' ? t('Setzt in {0} beim Client {1} den Namen (Alias) auf „{2}“. Ist der Client dort noch nicht bekannt, wird er über die MAC angelegt.', kind.name, x.mac, x.name)
        : x.fixed_ip ? t('Setzt in {0} für den Client {1} die feste IP {2}{3}. Ist der Client dort noch nicht bekannt, wird er über die MAC angelegt.', kind.name, x.mac, x.fixed_ip, x.name ? t(' (neuer Client mit Namen „{0}“)', x.name) : '')
          : t('Entfernt in {0} die feste IP des Clients {1} – er bekommt wieder eine dynamische Adresse.', kind.name, x.mac);
      return [t('In {0} schreiben', kind.name), `${t('Was passiert')}\t${what}`, `${t('Danach')}\t${t('{0} wird neu abgefragt, der Befund verschwindet. Im Plan ändert sich nichts.', kind.name)}`, `${t('Rückgängig')}\t${t('nur in {0} selbst – der Netzplan kann das nicht zurücknehmen', kind.name)}`].join('\n');
    };
    const leaveHelp = (on, n = 1) => (on
      ? [t('So lassen'), `${t('Was passiert')}\t${n > 1 ? t('Blendet {0} Befunde aus.', n) : t('Blendet den Befund aus.')} ${t('Im Plan und im Zielsystem ändert sich nichts.')}`, `${t('Danach')}\t${t('Kommt dieselbe Abweichung wieder, bleibt sie ausgeblendet. Wieder sichtbar über „„So lassen“ zeigen“ › „Wieder zeigen“.')}`].join('\n')
      : [t('Wieder zeigen'), `${t('Was passiert')}\t${t('Zeigt den Befund wieder an – er kann dann übernommen werden.')}`].join('\n'));
    const planLabel = f => ({ stale: t('Als frei markieren'), mac_moved: t('Bereinigen'), res_sys_only: t('Reservierung in den Plan'), uni_fixed_extra: t('Reservierung in den Plan'), res_mac_diff: t('MAC in den Plan') }[f.type] || t('In den Plan'));
    const pickedList = visible.filter(f => picked.has(f.key));
    const allBox = h('input', {
      type: 'checkbox', checked: visible.length > 0 && visible.every(f => picked.has(f.key)),
      onchange: e => { picked.clear(); if (e.target.checked) visible.forEach(f => picked.add(f.key)); render(container); }
    });
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon(KIND_ICONS[row.kind] || 'mdi-compare-horizontal', '', 'sm'), h('span', { class: 'dt-net' }, t('Abgleich: {0}', row.name)), h('span', { class: 'dt-name' }, t('Bereich {0}', spaceName(row.space_id)))),
        h('div', { class: 'net-chips' },
          kind?.hidden ? null : h('button', { class: 'btn small-btn', onclick: e => fetchNow(row, e.currentTarget) }, t('Jetzt abrufen')),
          kind?.hidden ? null : h('button', {
            class: 'btn small-btn', title: t('Vorhandene Werte, die genau dem entsprechen, was die Quellen melden, der Quelle zuordnen'),
            onclick: async () => {
              if (!await confirmDialog({
                title: t('Herkunft zuordnen'), danger: false, confirmText: t('Zuordnen'),
                message: t('Alle Hostnamen, MACs, Status und VLANs im Bereich „{0}“, die genau dem entsprechen, was {1} gerade meldet, gelten ab jetzt als von dort übernommen. Bei „Automatisch“ folgen sie dann künftigen Änderungen der Quelle. Abweichende Werte bleiben „von Hand“. Lässt sich rückgängig machen.', spaceName(row.space_id), row.name)
              })) return;
              act(() => api('POST', `${API}/sync/integrations/${row.id}/adopt`, {}), r => t('{0} Einträge zugeordnet', r.tagged), () => { refresh(); return null; });
            }
          }, t('Herkunft zuordnen …')),
          h('button', { class: 'btn small-btn', onclick: () => integrationDialog(row) }, t('Einstellungen')))),
      sourceLine(row, kind),
      h('div', { class: 'ipam-tabbar' },
        h('div', { class: 'seg' },
          h('button', { class: group ? '' : 'on', onclick: () => { group = ''; filter = ''; render(container); } }, t('Alle ({0})', open.length)),
          ...GROUPS().map(([g, label]) => h('button', { class: group === g ? 'on' : '', disabled: !gCount(g), onclick: () => { group = g; filter = ''; render(container); } }, `${label} (${gCount(g)})`))),
        h('span', { class: 'tb-space' }),
        h('label', { class: 'check-row small' }, h('input', { type: 'checkbox', checked: showIgnored, onchange: e => { showIgnored = e.target.checked; render(container); } }), h('span', {}, t('„So lassen“ zeigen')))),
      counts.size > 1 ? h('div', { class: 'filter-chips' },
        h('button', { class: `chip${filter ? '' : ' on'}`, onclick: () => { filter = ''; render(container); } }, t('Alle')),
        ...[...counts].map(([type, n]) => h('button', { class: `chip${filter === type ? ' on' : ''}`, onclick: () => { filter = type; render(container); } }, `${labelOf(type)} (${n})`))) : null,
      picked.size ? h('div', { class: 'bulk-bar' },
        h('span', { class: 'bulk-count' }, t('{0} ausgewählt', picked.size)),
        h('span', { class: 'tb-space' }),
        pickedList.some(f => f.canPlan) ? h('button', { class: 'btn small-btn primary', title: tipOf(t('In den Plan'), t('Übernimmt bei {0} ausgewählten Befunden den gemeldeten Wert in den Plan – je Befund wie beim Knopf in seiner Zeile beschrieben.', pickedList.filter(f => f.canPlan).length), t('Die Befunde verschwinden; im Zielsystem ändert sich nichts.')), onclick: () => toPlan(pickedList.filter(f => f.canPlan).map(f => f.key)) }, t('In den Plan')) : null,
        writes && pickedList.some(f => f.push) ? h('button', { class: 'btn small-btn primary', title: [t('In {0} schreiben', kind.name), `${t('Was passiert')}\t${t('Schreibt bei {0} ausgewählten Befunden den Wert aus dem Plan nach {1} (Name bzw. feste IP) – je Befund wie beim Knopf in seiner Zeile beschrieben.', pickedList.filter(f => f.push).length, kind.name)}`, `${t('Rückgängig')}\t${t('nur in {0} selbst – der Netzplan kann das nicht zurücknehmen', kind.name)}`].join('\n'), onclick: () => toSystem(pickedList.filter(f => f.push).map(f => f.key)) }, t('In {0} schreiben', kind.name)) : null,
        h('button', { class: 'btn small-btn', title: leaveHelp(true, picked.size), onclick: () => leave([...picked]) }, t('So lassen')),
        h('button', { class: 'icon-btn', title: t('Auswahl aufheben'), onclick: () => { picked.clear(); render(container); } }, svgIcon('close'))) : null,
      visible.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table sync-table' },
        h('thead', {}, h('tr', {}, h('th', { class: 'pick' }, allBox), ...[t('Befund'), t('Adresse / Netz'), t('Gesehen'), t('Im Plan'), t('Quelle'), ''].map(x => h('th', {}, x)))),
        h('tbody', {}, visible.map(f => h('tr', { class: `row${f.ignored ? ' muted' : ''}${picked.has(f.key) ? ' picked' : ''}` },
          h('td', { class: 'pick' }, h('input', { type: 'checkbox', checked: picked.has(f.key), onchange: e => { if (e.target.checked) picked.add(f.key); else picked.delete(f.key); render(container); } })),
          h('td', {}, h('span', { class: `find-type t-${f.type}` }, t(f.label))),
          h('td', { class: 'mono' }, f.net_id || f.addr_id ? h('button', { class: 'link-btn mono', title: t('Im Plan öffnen'), onclick: () => openPlan(f) }, f.address) : f.address),
          h('td', { class: 'small' }, seenText(f) || '–', h('div', { class: 'muted small' }, f.seen.last_seen ? t('zuletzt {0}', ago(f.seen.last_seen)) : '')),
          h('td', { class: 'small' }, planText(f)),
          h('td', { class: 'small muted' }, [...new Set(f.sources.map(x => shortOf(row.kind, x)))].join(', '), ownerHint(f)),
          h('td', { class: 'sync-acts' },
            f.canPlan ? h('button', { class: 'btn small-btn', title: planHelp(f), onclick: () => toPlan([f.key]) }, planLabel(f)) : null,
            f.push && writes ? h('button', { class: 'btn small-btn', title: pushHelp(f), onclick: () => toSystem([f.key]) }, t('In {0} schreiben', kind.name)) : null,
            f.push && !writes ? h('button', { class: 'link-btn small', title: [t('Schreiben nicht erlaubt'), `${t('Freischalten')}\t${t('Einstellungen der Integration › „{0}“ anhaken', t('Namen und feste IPs aus dem Netzplan in UniFi schreiben dürfen (nur auf Klick im Abgleich; braucht Schreibrechte)'))}`, `${t('Konto')}\t${t('Das UniFi-Konto der Integration braucht Schreibrechte (Site-Admin bzw. „Full Management“), ein reines Ansichtskonto reicht nicht.')}`, `${t('Klick')}\t${t('öffnet die Einstellungen')}`].join('\n'), onclick: () => integrationDialog(row) }, t('Schreiben nicht erlaubt')) : null,
            f.type === 'no_net' ? h('span', { class: 'muted small', title: t('Erst ein passendes Netz anlegen (z. B. über „Netz fehlt im Plan“)') }, t('kein Netz')) : null,
            h('button', { class: 'btn small-btn', title: leaveHelp(!f.ignored), onclick: () => leave([f.key], !f.ignored) }, f.ignored ? t('Wieder zeigen') : t('So lassen')),
            f.addr_id && !/^(res_|uni_)/.test(f.type) && ctx.canReserve(f.addr_id) ? h('button', { class: 'btn small-btn', title: [t('Reservieren'), `${t('Was passiert')}\t${t('Öffnet den Dialog zum Reservieren von {0}. Nach dem Bestätigen steht die Adresse im Plan als DHCP-Reservierung (feste Zuordnung MAC → IP, MAC und Hostname aus dem Plan). Verwaltet der Netzplan Kea, wird sie auch auf die Firewall übertragen.', f.address)}`, `${t('Hinweis')}\t${t('Ohne MAC im Plan nicht möglich.')}`, `${t('Rückgängig')}\t${t('über ↶ bzw. die Zeitmaschine')}`].join('\n'), onclick: () => ctx.reserve(f.addr_id) }, t('Reservieren')) : null))))))
        : h('div', { class: 'ipam-empty muted' }, findings.length ? t('Nichts in dieser Auswahl.') : t('Keine Befunde – Plan und Wirklichkeit stimmen überein.')));
  }

  function render(el) {
    container = el;
    if (!section || (section.startsWith('i:') && !data.integrations.some(i => `i:${i.id}` === section))) section = data.integrations[0] ? `i:${data.integrations[0].id}` : 'integrations';
    const item = (id, label, sub, iconName) => h('div', {
      class: `ipam-row k-space${section === id ? ' sel' : ''}`, style: { '--d': 0 }, onclick: () => setSection(id)
    }, h('span', { class: 'caret none' }), icon(iconName, label, 'sm'), h('span', { class: 'ipam-label' }, label),
      sub !== null ? h('span', { class: sub === 0 ? 'ipam-sub zero' : badge ? 'mode-badge' : 'ipam-sub' }, String(sub)) : null);
    let badge = false;
    const group = label => h('div', { class: 'dhcp-side-group muted small' }, label);
    // Gliederung: Einrichtung (Integrationen, Zeitpläne) oben, darunter die Abweichungen je Integration (offene als Marke)
    const findItems = data.integrations.map(i => { badge = !!i.open; const el = item(`i:${i.id}`, i.name, i.open || null, 'mdi-compare-horizontal'); badge = false; return el; });
    const side = h('div', { class: 'ipam-side side-nav' },
      h('div', { class: 'reg-side-head' }, h('span', { class: 'section-title' }, t('Abgleich'))),
      h('div', { class: 'ipam-tree' },
        group(t('Einrichtung')),
        item('integrations', t('Integrationen'), data.integrations.length, 'mdi-connection'),
        item('schedules', t('Zeitpläne'), data.schedules.length, 'mdi-timer-outline'),
        group(t('Abweichungen')),
        ...findItems,
        data.integrations.length ? null : h('div', { class: 'muted small reg-hint' }, t('noch keine Integration'))),
      h('div', { class: 'muted small reg-hint' }, t('Daten werden vom Leitstand-Server abgefragt, nicht vom Browser.')));
    let main;
    if (section === 'integrations') main = integrationsView();
    else if (section === 'schedules') main = schedulesView();
    else main = findingsView(data.integrations.find(i => `i:${i.id}` === section));
    el.replaceChildren(side, split.el, main);
    split.apply();
  }

  async function refresh() {
    try {
      await load();
      const cur = data.integrations.find(i => `i:${i.id}` === section) || (!section || section.startsWith('i:') ? data.integrations[0] : null);
      findings = cur ? await api('GET', `${API}/sync/integrations/${cur.id}/findings`) : [];
      if (container?.isConnected) render(container);
    } catch (err) { toast(err.message, 'error'); }
  }

  return {
    render: el => { if (container !== el || !el.childElementCount) el.replaceChildren(h('div', { class: 'ipam-empty muted' }, t('Lade …'))); container = el; refresh(); },
    scheduleDialog: (s, preset) => load().then(() => scheduleDialog(s, preset))
  };
}
