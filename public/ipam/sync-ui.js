import { t } from './i18n.js';

// Abgleich mit Integrationen (zuerst OPNsense) und Zeitpläne für Ping/DNS.
// Wird erst geladen, wenn die Ansicht „Abgleich“ geöffnet wird.

const SECTION_KEY = 'leitstand.ipam.sync';
const EVERY = () => [[0, t('nur manuell')], [5, t('alle 5 Minuten')], [15, t('alle 15 Minuten')], [30, t('alle 30 Minuten')], [60, t('stündlich')], [360, t('alle 6 Stunden')], [1440, t('täglich')]];
const SCHED_EVERY = () => [[15, t('alle 15 Minuten')], [30, t('alle 30 Minuten')], [60, t('stündlich')], [180, t('alle 3 Stunden')], [360, t('alle 6 Stunden')], [720, t('alle 12 Stunden')], [1440, t('täglich')], [10080, t('wöchentlich')]];
const MODES = () => [['manual', t('nur melden')], ['auto', t('Neues übernehmen')], ['overwrite', t('Neues + überschreiben')]];
const ATTR_NAMES = () => ({ hostname: t('Hostname'), mac: 'MAC', status: t('Status (in Benutzung)'), vlan: t('VLAN (Interface-Netze)') });
const srcName = x => (x === 'manual' ? t('Manuell') : SRC_SHORT[x] || x);
const SRC_SHORT = { leases: 'DHCP', arp: 'ARP', ndp: 'NDP', get interfaces() { return t('Interface'); } };
const FINDING_OVERWRITE = new Set(['status_free', 'mac_diff', 'host_diff', 'net_vlan']);

export function createSyncUI(ctx) {
  const { h, api, toast, openModal, confirmDialog, icon, svgIcon, API, act, footer, field, input, selectEl, goToNet, when, ago } = ctx;
  const model = () => ctx.model();
  let data = { kinds: [], integrations: [], schedules: [] };
  let section = (() => { try { return localStorage.getItem(SECTION_KEY) || ''; } catch { return ''; } })();
  let filter = '';
  let showIgnored = false;
  const picked = new Set();
  let container = null;
  let findings = [];

  const setSection = s => { section = s; picked.clear(); filter = ''; try { localStorage.setItem(SECTION_KEY, s); } catch { /* egal */ } refresh(); };
  const everyText = (list, v) => list.find(([m]) => m === Number(v))?.[1] || t('alle {0} Minuten', v);
  const spaceName = id => model().spaceById.get(id)?.name || '?';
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

  function integrationDialog(row = null) {
    const kind = data.kinds.find(k => k.id === (row?.kind || 'opnsense')) || data.kinds[0];
    const spaces = model().spaces.filter(sp => !sp.is_template && (ctx.spaceVisible(sp.id) || sp.id === row?.space_id));
    const name = input(row?.name || kind.name, { placeholder: t('z. B. OPNsense Zuhause') });
    const space = selectEl(spaces.map(sp => [String(sp.id), sp.tenant ? `${sp.tenant.name} / ${sp.name}` : sp.name]), String(row?.space_id || spaces[0]?.id || ''));
    const cfg = {};
    const cfgFields = kind.fields.map(f => {
      let el;
      if (f.type === 'checkbox') el = h('input', { type: 'checkbox', checked: !!row?.config?.[f.key] });
      else el = input(f.secret ? '' : row?.config?.[f.key] || '', { type: f.secret ? 'password' : 'text', placeholder: f.secret && row?.has_secret ? t('unverändert (gespeichert)') : f.placeholder || '', autocomplete: 'off' });
      cfg[f.key] = el;
      return f.type === 'checkbox' ? h('label', { class: 'check-row' }, el, h('span', {}, t(f.label))) : field(t(f.label), el);
    });
    const settings = row?.settings || { sources: {}, staleDays: 30, keepDays: 90 };
    const srcRows = Object.entries(kind.sources).map(([key, src]) => {
      const cur = settings.sources?.[key] || { every: key === 'interfaces' ? 1440 : 15, mode: key === 'leases' ? 'auto' : 'manual' };
      const every = selectEl(EVERY().map(([v, l]) => [String(v), l]), String(cur.every));
      const mode = selectEl(MODES(), cur.mode);
      return { key, every, mode, el: h('tr', {}, h('td', {}, h('div', {}, t(src.label)), h('div', { class: 'muted small' }, t(src.help))), h('td', {}, every), h('td', {}, mode)) };
    });
    // Vorrang je Attribut: links gewinnt. Pfeile verschieben eine Quelle (auch vor/hinter „Manuell“)
    const prio = {};
    for (const [attr, def] of Object.entries(kind.priority || {})) prio[attr] = [...(settings.priority?.[attr] || def)];
    const prioBox = h('div', { class: 'prio-list' });
    const paintPrio = () => prioBox.replaceChildren(...Object.entries(prio).map(([attr, list]) => h('div', { class: 'prio-row' },
      h('span', { class: 'prio-attr' }, ATTR_NAMES()[attr] || attr),
      h('span', { class: 'prio-chain' }, list.flatMap((x, i) => [
        i ? h('span', { class: 'prio-gt' }, '›') : null,
        h('span', { class: `prio-chip${x === 'manual' ? ' manual' : ''}` },
          h('button', { class: 'prio-mv', title: t('nach vorne (mehr Vorrang)'), disabled: i === 0, onclick: () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; paintPrio(); } }, '‹'),
          srcName(x),
          h('button', { class: 'prio-mv', title: t('nach hinten (weniger Vorrang)'), disabled: i === list.length - 1, onclick: () => { [list[i + 1], list[i]] = [list[i], list[i + 1]]; paintPrio(); } }, '›'))
      ].filter(Boolean))))));
    paintPrio();
    const stale = input(String(settings.staleDays ?? 30), { type: 'number', min: 1, max: 3650 });
    const keep = input(String(settings.keepDays ?? 90), { type: 'number', min: 1, max: 3650 });
    const testOut = h('div', { class: 'sync-test' });
    const values = () => ({
      kind: kind.id, name: name.value, space_id: Number(space.value),
      config: Object.fromEntries(Object.entries(cfg).map(([k, el]) => [k, el.type === 'checkbox' ? el.checked : el.value])),
      settings: { sources: Object.fromEntries(srcRows.map(r => [r.key, { every: Number(r.every.value), mode: r.mode.value }])), priority: prio, staleDays: Number(stale.value), keepDays: Number(keep.value) }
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
    modal(row ? t('{0} – Einstellungen', row.name) : `${kind.name} anbinden`, h('div', { class: 'sync-form' },
      h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Abgleichen mit Bereich'), space)),
      ...cfgFields,
      h('div', { class: 'test-row' }, testBtn, testOut),
      h('p', { class: 'muted small' }, t('Der API-Benutzer braucht nur Leserechte (DHCP-Leases, Diagnose: ARP/NDP, Interfaces). Das Secret wird verschlüsselt gespeichert und nie an den Browser geschickt.')),
      h('div', { class: 'section-title' }, t('Was wird wie oft abgefragt?')),
      h('table', { class: 'ipam-table sync-sources' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Quelle')), h('th', {}, t('Intervall')), h('th', {}, t('Abweichungen')))),
        h('tbody', {}, srcRows.map(r => r.el))),
      h('p', { class: 'muted small' }, t('„Neues übernehmen“ trägt nur Neues ein (neue Adressen, fehlende MAC/Hostnamen, fehlende Netze). „Neues + überschreiben“ ändert zusätzlich bestehende Werte – aber nur, wenn die Quelle laut Vorrang gewinnt. Lange nicht gesehene Einträge werden immer nur gemeldet.')),
      h('div', { class: 'section-title' }, t('Vorrang je Attribut')),
      prioBox,
      h('p', { class: 'muted small' }, t('Links gewinnt. Liefern mehrere Quellen einen Wert, gilt die vorderste. Steht „Manuell“ vor einer Quelle, überschreibt sie nie, was du selbst eingetragen hast; steht die Quelle davor, darf sie es (bei „überschreiben“). Werte ohne Herkunft gelten als manuell.')),
      h('div', { class: 'ipam-two' },
        field(t('Als „lange nicht gesehen“ nach (Tagen)'), stale),
        field(t('Beobachtungen vergessen nach (Tagen)'), keep))),
    t('Speichern'), m => act(async () => {
      const r = row ? await api('PUT', `${API}/sync/integrations/${row.id}`, values()) : await api('POST', `${API}/sync/integrations`, values());
      if (!row) api('POST', `${API}/sync/integrations/${r.id}/fetch`, {}).then(() => refresh()).catch(err => toast(err.message, 'error'));
      return r;
    }, row ? t('Gespeichert') : t('Integration angelegt – erster Abruf läuft'), r => { m.close(); section = `i:${r.id}`; refresh(); return null; }), { wide: true });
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
    const kind = selectEl([['check', t('Eingetragene Adressen prüfen (Ping + DNS)')], ['scan', t('Netze abtasten (alle Adressen pingen)')]], s?.kind || 'check');
    const target = s?.target || (preset ? { net_ids: preset.net_ids } : { all: true });
    const scope = selectEl([['all', t('alle eingetragenen Adressen')], ['nets', t('nur ausgewählte Netze')]], target.all ? 'all' : 'nets');
    const picker = netPicker(target.net_ids || []);
    const every = selectEl(SCHED_EVERY().map(([v, l]) => [String(v), l]), String(s?.every || 1440));
    const ping = h('input', { type: 'checkbox', checked: s ? s.options.ping : true });
    const dns = h('input', { type: 'checkbox', checked: s ? s.options.dns : true });
    const add = h('input', { type: 'checkbox', checked: !!s?.options.add });
    const enabled = h('input', { type: 'checkbox', checked: s ? s.enabled : true });
    const addRow = h('label', { class: 'check-row' }, add, h('span', {}, t('Gefundene, noch nicht eingetragene Adressen eintragen')));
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
      h('div', { class: 'check-line' }, h('label', { class: 'check-row' }, ping, h('span', {}, t('Ping'))), h('label', { class: 'check-row' }, dns, h('span', {}, t('Reverse-DNS'))), h('label', { class: 'check-row' }, enabled, h('span', {}, t('aktiv')))),
      addRow,
      h('p', { class: 'muted small' }, t('Läuft auf dem Leitstand-Server, auch wenn kein Browser offen ist. Abtasten geht bis /20 je Netz.'))),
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
    const title = `${t(src.label)}: ${st ? (st.ok ? t('{0} Einträge{1}', st.count, st.note ? ` (${st.note})` : '') : t(st.error)) : t('noch nicht abgefragt')} · ${everyText(EVERY(), set.every)} · ${MODES().find(([m]) => m === set.mode)[1]}${st ? t(' · zuletzt {0}', when(st.at)) : ''}`;
    return h('span', { class: `src-chip ${st ? (st.ok ? 'ok' : 'bad') : ''}${set.every ? '' : ' manual'}`, title },
      h('span', { class: `ping-dot ${st ? (st.ok ? 'ok' : 'down') : ''}` }), SRC_SHORT[k] || k, set.mode === 'auto' ? h('span', { class: 'auto-mark', title: t('übernimmt Neues automatisch') }, 'auto') : set.mode === 'overwrite' ? h('span', { class: 'auto-mark ow', title: t('übernimmt Neues und überschreibt laut Vorrang') }, 'auto+') : null);
  }));

  function integrationsView() {
    const kind = id => data.kinds.find(k => k.id === id);
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-connection', '', 'sm'), h('span', { class: 'dt-net' }, t('Integrationen'))),
        h('div', { class: 'net-chips' }, ...data.kinds.map(k => h('button', { class: 'btn small-btn', onclick: () => integrationDialog(null) }, t('{0} anbinden …', k.name))))),
      h('p', { class: 'muted small' }, t('Integrationen liefern, was im Netz wirklich los ist (DHCP-Leases, ARP/NDP, Interface-Netze). Der Netzplan vergleicht das mit deinem Plan. Weitere Systeme können später dazukommen.')),
      data.integrations.length ? h('div', { class: 'sync-cards' }, data.integrations.map(r => h('div', { class: `sync-card${r.enabled ? '' : ' off'}` },
        h('div', { class: 'sync-card-head' },
          h('span', { class: 'sync-card-title' }, r.name),
          h('span', { class: 'chip' }, kind(r.kind)?.name || r.kind),
          r.enabled ? null : h('span', { class: 'chip warn' }, 'pausiert'),
          h('span', { class: 'tb-space' }),
          h('button', { class: 'btn small-btn', onclick: e => fetchNow(r, e.currentTarget) }, t('Jetzt abrufen')),
          h('button', { class: 'btn small-btn', onclick: () => integrationDialog(r) }, t('Einstellungen')),
          h('button', { class: 'btn small-btn', onclick: () => act(() => api('PUT', `${API}/sync/integrations/${r.id}`, { enabled: !r.enabled }), r.enabled ? t('Pausiert') : t('Fortgesetzt'), () => { refresh(); return null; }) }, r.enabled ? t('Pausieren') : t('Fortsetzen')),
          h('button', { class: 'btn small-btn', onclick: () => removeDialog(r) }, t('Entfernen …'))),
        h('div', { class: 'muted small' }, t('{0} · Bereich {1} · {2} Beobachtungen · {3} Einträge von ihr angelegt{4}', r.config.url, spaceName(r.space_id), r.observations, r.created, r.state?.lastRun ? t(' · zuletzt {0}', ago(r.state.lastRun)) : '')),
        sourceLine(r, kind(r.kind)),
        h('button', { class: `btn small-btn${r.open ? ' primary' : ''}`, onclick: () => setSection(`i:${r.id}`) }, r.open ? t('{0} offene Abweichungen ansehen', r.open) : t('Abgleich ansehen')))))
        : h('div', { class: 'ipam-empty muted' }, t('Noch keine Integration – z. B. „OPNsense anbinden …“.')));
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
          h('td', {}, s.kind === 'scan' ? t('Abtasten') : t('Prüfen')),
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

  // Abweichungen einer Integration
  function findingsView(row) {
    const kind = data.kinds.find(k => k.id === row.kind);
    const visible = findings.filter(f => (showIgnored || !f.ignored) && (!filter || f.type === filter));
    for (const k of [...picked]) if (!visible.some(f => f.key === k)) picked.delete(k);
    const counts = new Map();
    for (const f of findings) if (!f.ignored) counts.set(f.type, (counts.get(f.type) || 0) + 1);
    const labelOf = type => t(findings.find(f => f.type === type)?.label || type);
    const apply = keys => act(() => api('POST', `${API}/sync/integrations/${row.id}/apply`, { keys }),
      r => t('{0} übernommen{1}', r.applied, r.errors?.length ? t(' – {0} nicht möglich: {1}', r.errors.length, r.errors[0]) : ''), () => { picked.clear(); refresh(); return null; });
    const ignore = (keys, on = true) => api('POST', `${API}/sync/integrations/${row.id}/ignore`, { keys, ignore: on }).then(() => { picked.clear(); refresh(); }).catch(err => toast(err.message, 'error'));
    const openPlan = f => {
      const net = f.net_id ? model().nets.get(f.net_id) : null;
      if (net) return goToNet(net);
      const a = f.addr_id ? model().addrs.get(f.addr_id) : null;
      if (a) {
        const n = [...model().nets.values()].filter(x => x.space === a.space && x.family === a.family && x.n <= a.v && x.last >= a.v).sort((x, y) => y.prefix - x.prefix)[0];
        if (n) goToNet(n);
      }
    };
    const seenText = f => [f.seen.hostname, f.seen.mac, f.seen.iface, f.seen.vlan ? `VLAN ${f.seen.vlan}` : '', f.seen.fixed ? 'fest' : ''].filter(Boolean).join(' · ');
    const planText = f => (f.plan ? [f.plan.hostname, f.plan.mac, f.plan.status ? ({ used: t('belegt'), dhcp: 'DHCP', reserved: t('reserviert'), free: t('frei') }[f.plan.status] || f.plan.status) : '', f.plan.vlan_id ? `VLAN ${f.plan.vlan_id}` : ''].filter(Boolean).join(' · ') : (f.net ? t('in {0}', f.net) : '–'));
    const allBox = h('input', {
      type: 'checkbox', checked: visible.length > 0 && visible.every(f => picked.has(f.key)),
      onchange: e => { picked.clear(); if (e.target.checked) visible.forEach(f => picked.add(f.key)); render(container); }
    });
    return h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-compare-horizontal', '', 'sm'), h('span', { class: 'dt-net' }, t('Abgleich: {0}', row.name)), h('span', { class: 'dt-name' }, t('Bereich {0}', spaceName(row.space_id)))),
        h('div', { class: 'net-chips' },
          h('button', { class: 'btn small-btn', onclick: e => fetchNow(row, e.currentTarget) }, t('Jetzt abrufen')),
          h('button', {
            class: 'btn small-btn', title: t('Vorhandene Werte, die genau dem entsprechen, was die Firewall meldet, der Quelle zuordnen'),
            onclick: async () => {
              if (!await confirmDialog({
                title: t('Herkunft zuordnen'), danger: false, confirmText: t('Zuordnen'),
                message: t('Alle Hostnamen, MACs, Status und VLANs im Bereich „{0}“, die genau dem entsprechen, was {1} gerade meldet, gelten ab jetzt als von dort übernommen (Marke DHCP/ARP/NDP/IF). Bei „Neues + überschreiben“ folgen sie dann künftigen Änderungen der Quelle – ohne dass du Einträge löschen musst. Abweichende Werte bleiben manuell; die überschreibt die Quelle nur, wenn sie im Vorrang vor „Manuell“ steht. Lässt sich rückgängig machen.', spaceName(row.space_id), row.name)
              })) return;
              act(() => api('POST', `${API}/sync/integrations/${row.id}/adopt`, {}), r => t('{0} Einträge zugeordnet', r.tagged), () => { refresh(); return null; });
            }
          }, t('Herkunft zuordnen …')),
          h('button', { class: 'btn small-btn', onclick: () => integrationDialog(row) }, t('Einstellungen')))),
      sourceLine(row, kind),
      h('div', { class: 'ipam-tabbar' },
        h('div', { class: 'filter-chips' },
          h('button', { class: `chip${filter ? '' : ' on'}`, onclick: () => { filter = ''; render(container); } }, t('Alle ({0})', [...counts.values()].reduce((a, b) => a + b, 0))),
          ...[...counts].map(([type, n]) => h('button', { class: `chip${filter === type ? ' on' : ''}`, onclick: () => { filter = type; render(container); } }, `${labelOf(type)} (${n})`))),
        h('span', { class: 'tb-space' }),
        h('label', { class: 'check-row small' }, h('input', { type: 'checkbox', checked: showIgnored, onchange: e => { showIgnored = e.target.checked; render(container); } }), h('span', {}, t('Ignorierte zeigen')))),
      picked.size ? h('div', { class: 'bulk-bar' },
        h('span', { class: 'bulk-count' }, t('{0} ausgewählt', picked.size)),
        h('span', { class: 'tb-space' }),
        h('button', { class: 'btn small-btn primary', onclick: () => apply([...picked]) }, t('Übernehmen')),
        h('button', { class: 'btn small-btn', onclick: () => ignore([...picked]) }, t('Ignorieren')),
        h('button', { class: 'icon-btn', title: t('Auswahl aufheben'), onclick: () => { picked.clear(); render(container); } }, svgIcon('close'))) : null,
      visible.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table sync-table' },
        h('thead', {}, h('tr', {}, h('th', { class: 'pick' }, allBox), ...[t('Abweichung'), t('Adresse / Netz'), t('Gesehen'), t('Im Plan'), t('Quelle'), ''].map(x => h('th', {}, x)))),
        h('tbody', {}, visible.map(f => h('tr', { class: `row${f.ignored ? ' muted' : ''}${picked.has(f.key) ? ' picked' : ''}` },
          h('td', { class: 'pick' }, h('input', { type: 'checkbox', checked: picked.has(f.key), onchange: e => { if (e.target.checked) picked.add(f.key); else picked.delete(f.key); render(container); } })),
          h('td', {}, h('span', { class: `find-type t-${f.type}` }, t(f.label))),
          h('td', { class: 'mono' }, f.net_id || f.addr_id ? h('button', { class: 'link-btn mono', title: t('Im Plan öffnen'), onclick: () => openPlan(f) }, f.address) : f.address),
          h('td', { class: 'small' }, seenText(f) || '–', h('div', { class: 'muted small' }, f.seen.last_seen ? t('zuletzt {0}', ago(f.seen.last_seen)) : '')),
          h('td', { class: 'small' }, planText(f)),
          h('td', { class: 'small muted' }, f.sources.map(x => SRC_SHORT[x] || x).join(', '),
            f.owner && FINDING_OVERWRITE.has(f.type) ? h('div', { class: `prio-hint ${f.wins ? 'win' : 'lose'}`, title: f.wins ? t('Laut Vorrang darf {0} den Wert von {1} überschreiben', srcName(f.src), srcName(f.owner)) : t('Laut Vorrang hat {0} Vorrang vor {1} – wird nicht automatisch überschrieben', srcName(f.owner), srcName(f.src)) },
              f.wins ? `${srcName(f.src)} › ${srcName(f.owner)}` : `${srcName(f.owner)} › ${srcName(f.src)}`) : null),
          h('td', { class: 'nowrap' },
            f.type === 'no_net' ? h('span', { class: 'muted small', title: t('Erst ein passendes Netz anlegen (z. B. über „Interface-Netz fehlt“)') }, t('kein Netz')) : h('button', { class: 'btn small-btn', onclick: () => apply([f.key]) }, f.type === 'stale' ? t('Als frei markieren') : t('Übernehmen')),
            h('button', { class: 'btn small-btn', onclick: () => ignore([f.key], !f.ignored) }, f.ignored ? t('Wieder zeigen') : t('Ignorieren'))))))))
        : h('div', { class: 'ipam-empty muted' }, findings.length ? t('Nichts in dieser Auswahl.') : t('Keine Abweichungen – Plan und Wirklichkeit stimmen überein.')));
  }

  function render(el) {
    container = el;
    if (!section || (section.startsWith('i:') && !data.integrations.some(i => `i:${i.id}` === section))) section = data.integrations[0] ? `i:${data.integrations[0].id}` : 'integrations';
    const item = (id, label, sub, iconName) => h('div', {
      class: `ipam-row k-space${section === id ? ' sel' : ''}`, style: { '--d': 0 }, onclick: () => setSection(id)
    }, h('span', { class: 'caret none' }), icon(iconName, label, 'sm'), h('span', { class: 'ipam-label' }, label), sub !== null ? h('span', { class: 'ipam-sub' }, String(sub)) : null);
    const side = h('div', { class: 'ipam-side' },
      h('div', { class: 'reg-side-head' }, h('span', { class: 'section-title' }, t('Abgleich'))),
      h('div', { class: 'ipam-tree' },
        ...data.integrations.map(i => item(`i:${i.id}`, i.name, i.open || null, 'mdi-compare-horizontal')),
        item('integrations', t('Integrationen'), data.integrations.length, 'mdi-connection'),
        item('schedules', t('Zeitpläne'), data.schedules.length, 'mdi-timer-outline')),
      h('div', { class: 'muted small reg-hint' }, t('Daten werden vom Leitstand-Server abgefragt, nicht vom Browser.')));
    let main;
    if (section === 'integrations') main = integrationsView();
    else if (section === 'schedules') main = schedulesView();
    else main = findingsView(data.integrations.find(i => `i:${i.id}` === section));
    el.replaceChildren(side, main);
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
    render: el => { container = el; el.replaceChildren(h('div', { class: 'ipam-empty muted' }, t('Lade …'))); refresh(); },
    scheduleDialog: (s, preset) => load().then(() => scheduleDialog(s, preset))
  };
}
