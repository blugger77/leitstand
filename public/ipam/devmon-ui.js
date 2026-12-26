import { t, locale } from './i18n.js';
import { healthDot, healthChip, healthTiles, monitorSection, closeMonitors, setupDialog, bulkSetupDialog, reasonText, HEALTH_LABEL as HL } from './monitor-setup.js';
import { createColFilter, resetButton } from './colfilter.js';

// Monitoring › Geräte: die eine Liste für den Gesundheitszustand (Health) aller Geräte.
// Quellen: UniFi Network und Proxmox VE (zentral abgefragt) sowie Geräte-Tests der Probes (am Standort gemessen).
// Dazu jedes Infrastruktur-Gerät der CMDB – ohne Quelle als „nicht überwacht“.
// Zusammenhang: Quelle bzw. Probe → Gerät in der CMDB → Standort → Rack-Einbau → Ports.
// Alarme landen in der gemeinsamen Alarmliste (Monitoring › Probes › Alarme).

const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
const KIND_ICON = { switch: 'mdi-switch', ap: 'mdi-access-point', gateway: 'mdi-router-network', network: 'mdi-lan', nvr: 'mdi-cctv', phone: 'mdi-phone-voip', server: 'mdi-server', host: 'mdi-server', vm: 'mdi-monitor-dashboard', lxc: 'mdi-cube-outline', iot: 'mdi-home-automation', vacuum: 'mdi-robot-vacuum', sensor: 'mdi-thermometer', camera: 'mdi-cctv', printer: 'mdi-printer', other: 'mdi-devices' };
const KIND_LABEL = () => ({ switch: t('Switch'), ap: t('Access Point'), gateway: t('Gateway'), network: t('Netzwerkgerät'), nvr: t('Rekorder'), phone: t('Telefon'), server: t('Server'), host: t('Host'), vm: t('VM'), lxc: t('LXC'), iot: t('Smart Home'), vacuum: t('Saugroboter'), sensor: t('Sensor'), camera: t('Kamera'), printer: t('Drucker'), other: t('Sonstiges') });
const FILTER_KEY = 'leitstand.ipam.devmon';
// Standorte, die zu einem Mandanten passen: eigene, dazu globale (außer der Mandant ist autark); global nur globale
const locsFor = (model, tid) => [...(model.locations?.values?.() || [])]
  .filter(l => (l.tenant_id ?? null) === (tid ?? null) || ((l.tenant_id ?? null) === null && tid !== null && tid !== undefined && !model.tenantById?.get?.(tid)?.autark))
  .sort((a, b) => a.name.localeCompare(b.name));


export function createDevmonUI(ctx) {
  const { h, api, toast, openModal, confirmDialog, icon, API, field, input, selectEl, ago } = ctx;
  let container = null;
  let data = null;
  let timer = null;
  const open = new Set();
  const f = (() => { try { return { state: 'all', src: '', loc: '', group: true, tags: {}, ...JSON.parse(localStorage.getItem(FILTER_KEY) || '{}') }; } catch { return { state: 'all', src: '', loc: '', group: true, tags: {} }; } })();
  let paintListRef = null;
  const cf = createColFilter(h, 'devmon', { onChange: () => paintListRef?.() });
  const saveF = () => { try { localStorage.setItem(FILTER_KEY, JSON.stringify({ state: f.state, src: f.src, loc: f.loc, group: f.group, sort: f.sort, dir: f.dir, tags: f.tags })); } catch { /* egal */ } };
  const keyOf = d => `${d.integration_id}|${d.ext_key}`;
  const helpBox = (...kids) => h('div', { class: 'dns-help' }, icon('mdi-information-outline', '', 'sm'), h('div', {}, ...kids));
  const nf = (v, d = 0) => Number(v).toLocaleString(locale(), { maximumFractionDigits: d });
  const dur = s => { if (s === null || s === undefined) return '–'; const d = Math.floor(s / 86400); const hh = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60); return d ? t('{0} T {1} h', d, hh) : hh ? t('{0} h {1} min', hh, m) : t('{0} min', m); };
  const speed = m => (!m ? '–' : m >= 1000 ? `${nf(m / 1000, 1)} Gbit/s` : `${m} Mbit/s`);
  const run = async (fn, okMsg) => {
    try { const r = await fn(); if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg); await load(); return r; } catch (err) { toast(err.message, 'error'); return null; }
  };

  async function load() {
    try { data = await api('GET', `${API}/devmon`); } catch (err) { if (container) put(container, h('div', { class: 'kv-error' }, err.message)); return; }
    paint();
  }
  // Firmware kurz: „20261026-151238/2.1.1-g07e9ad2“ (Shelly) → „2.1.1“; die volle Angabe steht im Tooltip
  const fwShort = v => { const s0 = String(v || ''); const last = s0.includes('/') ? s0.split('/').pop() : s0; return last.replace(/-g[0-9a-f]{6,}$/i, '') || s0; };
  const fwCell = (d, full = false) => h('span', { class: 'dm-fw', title: d.firmware }, h('span', { class: 'dm-fw-t' }, full ? d.firmware : fwShort(d.firmware)),
    d.update ? h('span', { class: 'chip tiny warn dm-upd', title: t('Update auf {0}', d.update) }, icon('mdi-arrow-up', '', 'xs'), full ? ` ${t('Update auf {0}', d.update)}` : '') : null);
  // Merkmale zum Filtern: je Merkmal „egal“, „nur“ oder „ohne“ (Klick schaltet weiter)
  const TAGS = () => [
    ['watched', t('überwacht'), d => d.match !== 'ignored' && hsOf(d) !== 'unmonitored'],
    ['cmdb', t('in der CMDB'), d => !!d.device || d.source_kind === 'cmdb'],
    ['muted', t('stumm'), d => !!d.muted],
    ['sleep', t('ruht zwischendurch'), d => !!d.sleep_h],
    ['ignored', t('ignoriert'), d => d.match === 'ignored'],
    ['stale', t('nicht mehr gemeldet'), d => !!d.stale],
    ['update', t('Update verfügbar'), d => !!d.update]
  ];
  const tagOk = d => TAGS().every(([k, , fn]) => !f.tags?.[k] || (f.tags[k] === 'only' ? fn(d) : !fn(d)));
  const hsOf = d => (d.match === 'ignored' ? 'ignored' : d.health?.state || 'unmonitored');
  const dot = d => healthDot(h, d.health, ago);
  const healthReason = d => reasonText(d.health?.reason, ago);
  // Mehrfachauswahl: mehrere Geräte übernehmen bzw. Überwachung einrichten (Schlüssel wie keyOf)
  const picked = new Set();
  const CMDB_KIND = { switch: 'network', ap: 'network', gateway: 'network', network: 'network', nvr: 'camera', host: 'server', server: 'server', vm: 'vm', lxc: 'vm', iot: 'iot', vacuum: 'iot', sensor: 'iot', camera: 'camera', printer: 'printer' };
  const isProblem = d => ['crit', 'warn', 'unknown'].includes(hsOf(d));
  const locName = id => ctx.model().locations?.get?.(id)?.name || '';
  const LOC_FROM = () => ({ device: t('in der CMDB eingetragen'), rack: t('vom Rack'), rule: t('Regel der Quelle'), pattern: t('Muster am Standort'), source: t('Standard der Quelle') });

  // ---------- Quellen ----------
  function sourcesDialog() {
    // je Quelle nur die Standorte ihres Mandanten (plus globale, wenn nicht autark)
    const locOpts = tid => [['', t('– kein Standard –')], ...locsFor(ctx.model(), tid).map(l => [String(l.id), l.code ? `${l.name} (${l.code})` : l.name])];
    const rows = data.sources.map(s => {
      const en = h('input', { type: 'checkbox', checked: s.settings.enabled, disabled: !s.can_write });
      const every = selectEl([[1, t('jede Minute')], [2, t('alle 2 Minuten')], [5, t('alle 5 Minuten')], [10, t('alle 10 Minuten')], [30, t('alle 30 Minuten')], [60, t('stündlich')]].map(([v, l]) => [String(v), l]), String(s.settings.every_min));
      const loc = selectEl(locOpts(s.tenant_id ?? null), String(s.settings.location_id ?? ''));
      const al = h('input', { type: 'checkbox', checked: s.settings.alarms });
      const pal = h('input', { type: 'checkbox', checked: s.settings.port_alarms });
      const gal = h('input', { type: 'checkbox', checked: s.settings.guest_alarms });
      for (const el of [every, loc, al, pal, gal]) el.disabled = !s.can_write;
      // Standort-Regeln: Muster auf Name/Modell/IP/Tags → Kürzel bzw. Name des Standorts aus dem Treffer, oder fester Standort
      const rules = (s.settings.loc_rules || []).map(r => ({ ...r }));
      const rulesBox = h('div', { class: 'devmon-rules' });
      const FIELDS = [['name', t('Name')], ['model', t('Modell')], ['ip', 'IP'], ['tags', t('Tags (Proxmox)')], ['kind', t('Art')], ...(s.kind === 'homeassistant' ? [['area', t('Bereich (HA)')]] : [])];
      // Home Assistant: Zuordnungen je Geräteart
      const ha = s.kind === 'homeassistant' ? JSON.parse(JSON.stringify(s.settings.ha || { on: [], patterns: {}, own: [] })) : null;
      const haBox = ha ? h('div', { class: 'devmon-ha' }) : null;
      if (ha) paintHa(s, ha, haBox);
      const preview = (r) => {
        let re; try { re = new RegExp(r.pattern, 'i'); } catch { return t('ungültiges Muster'); }
        const devs = data.items.filter(d => d.integration_id === s.integration_id);
        const hits = devs.map(d => { const v = r.field === 'tags' ? String(d.extra?.tags || '') : String(d[r.field] ?? ''); const m = re.exec(v); return m ? `${d.name} → ${r.to === 'fixed' ? (ctx.model().locations?.get?.(r.location_id)?.name || '?') : String(m[1] ?? m[0])}` : null; }).filter(Boolean);
        return hits.length ? t('passt auf {0}: {1}', hits.length, hits.slice(0, 4).join(', ') + (hits.length > 4 ? ' …' : '')) : t('passt auf kein gemeldetes Gerät');
      };
      const paintRules = () => put(rulesBox, ...rules.map((r, i) => {
        const fs = selectEl(FIELDS, r.field || 'name');
        const pat = input(r.pattern || '', { class: 'mono', placeholder: t('z. B. ^([A-Z]{3,6})- oder ^AP') });
        const to = selectEl([['code', t('Kürzel aus Treffer')], ['fixed', t('fester Standort')]], r.to || 'code');
        const fixed = selectEl(locOpts(s.tenant_id ?? null).filter(([v]) => v), String(r.location_id ?? ''));
        fixed.hidden = to.value !== 'fixed';
        const pv = h('div', { class: 'muted small devmon-rule-pv' }, r.pattern ? preview(r) : '');
        const sync = () => { Object.assign(r, { field: fs.value, pattern: pat.value.trim(), to: to.value, location_id: to.value === 'fixed' ? Number(fixed.value) || null : null }); fixed.hidden = to.value !== 'fixed'; pv.textContent = r.pattern ? preview(r) : ''; };
        for (const el of [fs, to, fixed]) el.addEventListener('change', sync);
        pat.addEventListener('input', sync);
        for (const el of [fs, pat, to, fixed]) el.disabled = !s.can_write;
        return h('div', { class: 'devmon-rule' }, h('div', { class: 'devmon-rule-r' }, h('span', { class: 'muted small' }, `${i + 1}.`), fs, pat, to, fixed,
          s.can_write ? h('button', { class: 'btn small-btn', title: t('Regel entfernen'), onclick: () => { rules.splice(i, 1); paintRules(); } }, icon('mdi-close', '', 'xs')) : null), pv);
      }), s.can_write ? h('button', { class: 'btn small-btn', onclick: () => { rules.push({ field: 'name', pattern: '', to: 'code' }); paintRules(); } }, icon('mdi-plus', '', 'xs'), ` ${t('Regel')}`) : null);
      paintRules();
      const r = s.run;
      const status = !r ? h('span', { class: 'muted small' }, t('noch nicht abgefragt'))
        : r.ok ? h('span', { class: 'small' }, h('span', { class: 'ping-dot ok' }), ` ${t('{0} Geräte · {1}', r.count, ago(r.last_at))}`)
          : h('span', { class: 'small warn-text', title: r.error }, h('span', { class: 'ping-dot down' }), ` ${t(r.error)}${r.fails > 1 ? ` (${r.fails}×)` : ''}`);
      return { s, en, every, loc, al, pal, gal, rules, ha, el: h('div', { class: 'devmon-src' },
        h('div', { class: 'devmon-src-h' }, h('label', { class: 'check-line' }, en, h('strong', {}, ` ${s.name}`)), h('span', { class: 'chip tiny' }, SRC_LABEL[s.kind] || s.kind),
          s.integration_enabled ? null : h('span', { class: 'chip tiny warn' }, t('Integration ist aus')), h('span', { class: 'tb-space' }), status,
          s.can_write ? h('button', { class: 'btn small-btn', onclick: async e => { e.currentTarget.disabled = true; await run(() => api('POST', `${API}/devmon/sources/${s.integration_id}/poll`), x => (x.ok ? t('{0} Geräte abgefragt', x.count) : t(x.error || 'Fehler'))); m.close(); sourcesDialog(); } }, icon('mdi-refresh', '', 'sm'), ` ${t('Jetzt abfragen')}`) : null),
        h('div', { class: 'ipam-two' }, field(t('Abfragen'), every), field(t('Standard-Standort'), loc, t('für Geräte ohne eigenen Standort und ohne Rack'))),
        h('div', { class: 'devmon-src-opts' },
          h('label', { class: 'check-line' }, al, ` ${t('Alarme: Gerät offline, Quelle nicht erreichbar')}`),
          h('label', { class: 'check-line' }, pal, ` ${t('Alarme: dokumentierter Port ohne Link (Rack-Doku)')}`),
          s.kind === 'proxmox' ? h('label', { class: 'check-line' }, gal, ` ${t('Alarme auch für nicht übernommene VMs/LXC')}`) : null),
        ha ? h('details', { class: 'devmon-rules-d', open: true }, h('summary', {}, t('Zuordnungen je Geräteart')),
          h('p', { class: 'muted small' }, t('Home Assistant kennt viele Geräte (auch Dienste, Wetter …). Überwacht werden nur Geräte, die zu einer eingeschalteten Zuordnung passen. Die Zuordnung legt fest, welche Entität in welche Dimension zählt. Erreichbarkeit kommt immer aus HA: sind alle Entitäten eines Geräts „nicht verfügbar“, ist es offline. Eigene Zuordnungen gehen vor.')),
          haBox) : null,
        h('details', { class: 'devmon-rules-d', open: rules.length > 0 }, h('summary', {}, t('Standort-Regeln ({0})', rules.length)),
          h('p', { class: 'muted small' }, t('Für Geräte ohne Standort in der CMDB und ohne Rack. Reihenfolge: erste passende Regel gewinnt, dann das Muster am Standort (Standorte › Bearbeiten), dann der Standard-Standort. „Kürzel aus Treffer“ nimmt die erste Klammer (oder den ganzen Treffer) und sucht den Standort mit diesem Kürzel bzw. Namen – z. B. Name „GAS-SW-01“ mit ^([A-Z]+)- → Kürzel GAS.')),
          rulesBox)) };
    });
    const m = openModal({ title: t('Quellen des Geräte-Monitorings'), wide: true, body: h('div', {},
      helpBox(h('p', {}, t('Eine Quelle ist eine Integration aus dem Abgleich (UniFi Network, Proxmox VE oder Home Assistant). Adresse und Zugangsdaten stehen dort – verschlüsselt, sie verlassen nie den Server. Hier legst du fest, ob und wie oft sie für das Monitoring abgefragt wird, welcher Standort gilt und welche Alarme entstehen.')),
        h('p', {}, h('button', { class: 'linklike', onclick: () => { m.close(); ctx.openSync(); } }, t('Neue Integration im Abgleich anbinden …')))),
      rows.length ? h('div', { class: 'devmon-srcs' }, rows.map(r => r.el)) : h('div', { class: 'ipam-empty muted' }, t('Noch keine UniFi-, Proxmox- oder Home-Assistant-Integration angebunden.'))) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, ctx.footer(m, t('Speichern'), async () => {
      for (const r of rows.filter(x => x.s.can_write)) {
        try {
          await api('PUT', `${API}/devmon/sources/${r.s.integration_id}`, { enabled: r.en.checked, every_min: Number(r.every.value), location_id: r.loc.value ? Number(r.loc.value) : null, alarms: r.al.checked, port_alarms: r.pal.checked, guest_alarms: r.gal.checked,
            loc_rules: r.rules.filter(x => x.pattern), ...(r.ha ? { ha: r.ha } : {}) });
        } catch (err) { toast(`${r.s.name}: ${err.message}`, 'error'); return; }
      }
      m.close();
      toast(t('Quellen gespeichert'));
      for (const r of rows) if (r.en.checked && !r.s.settings.enabled) api('POST', `${API}/devmon/sources/${r.s.integration_id}/poll`).then(load).catch(() => {});
      load();
    })));
  }

  // ---------- Home Assistant: Zuordnungen je Geräteart ----------
  const SRC_LABEL = { unifi: 'UniFi Network', proxmox: 'Proxmox VE', homeassistant: 'Home Assistant' };
  const HA_FIELDS = () => [['vendor', t('Hersteller')], ['model', t('Modell')], ['integration', t('Integration (HA)')], ['name', t('Name')], ['area', t('Bereich (HA)')]];
  const DIM_OPTS = () => [['reach', t('Erreichbarkeit')], ['res', t('Ressourcen')], ['ports', t('Schnittstellen')], ['func', t('Funktion')], ['care', t('Pflege')]];
  const HA_KIND_OPTS = () => [['iot', t('Smart Home')], ['vacuum', t('Saugroboter')], ['sensor', t('Sensor')], ['camera', t('Kamera')], ['printer', t('Drucker')], ['other', t('Sonstiges')]];
  const ruleText = r => `${t(r.label)}: ${[r.domain, r.dc, r.id && `/${r.id}/`].filter(Boolean).join(' · ') || t('alle Entitäten')}${r.type === 'num' ? `${r.warn !== null ? ` · ${r.dir === 'below' ? '≤' : '≥'} ${r.warn}` : ''}${r.crit !== null ? ` / ${r.crit}` : ''}` : r.type === 'update' ? ` · ${t('Update')}` : ''} → ${DIM_OPTS().find(x => x[0] === r.dim)?.[1] || r.dim}`;
  function paintHa(s, ha, box) {
    const ro = !s.can_write;
    const counted = name => data.items.filter(d => d.integration_id === s.integration_id && d.map === name).length;
    const builtin = data.ha_builtin || [];
    const row = (m, own, i) => {
      const isOn = own || ha.on.includes(m.key);
      const pat = own ? m.match : ha.patterns[m.key] || m.match;
      const on = h('input', { type: 'checkbox', checked: isOn, disabled: ro || own, onchange: e => { ha.on = e.target.checked ? [...new Set([...ha.on, m.key])] : ha.on.filter(k => k !== m.key); } });
      const fs = selectEl(HA_FIELDS(), pat.field || 'vendor');
      const pt = input(pat.pattern || '', { class: 'mono', placeholder: t('Muster, z. B. ^shelly') });
      const sync = () => { const v = { field: fs.value, pattern: pt.value.trim() }; if (own) m.match = v; else if (v.field === m.match.field && v.pattern === m.match.pattern) delete ha.patterns[m.key]; else ha.patterns[m.key] = v; };
      fs.addEventListener('change', sync); pt.addEventListener('input', sync);
      fs.disabled = pt.disabled = ro;
      const n = counted(t(m.name)) || counted(m.name);
      return h('div', { class: 'devmon-ha-row' },
        h('div', { class: 'devmon-ha-h' }, own ? icon('mdi-account-edit-outline', '', 'xs') : on, h('strong', {}, own ? m.name : t(m.name)), own ? h('span', { class: 'chip tiny' }, t('eigene')) : null,
          h('span', { class: 'muted small' }, n ? t('{0} Geräte', n) : ''), h('span', { class: 'tb-space' }),
          ro ? null : h('button', { class: 'link-btn small', onclick: () => haMapDialog(own ? m : { ...JSON.parse(JSON.stringify(m)), key: null, name: t('{0} (Kopie)', t(m.name)) }, own ? i : null, ha, () => paintHa(s, ha, box)) }, own ? t('Bearbeiten …') : t('Kopieren …')),
          own && !ro ? h('button', { class: 'link-btn small', onclick: async () => { if (!(await confirmDialog({ title: t('Zuordnung entfernen'), message: t('Zuordnung „{0}“ entfernen? Gilt nach dem Speichern.', m.name), confirmText: t('Entfernen'), danger: true }))) return; ha.own.splice(i, 1); paintHa(s, ha, box); } }, t('Entfernen')) : null),
        h('div', { class: 'devmon-rule-r' }, h('span', { class: 'muted small' }, t('passt, wenn')), fs, pt),
        h('div', { class: 'muted small devmon-ha-rules' }, m.rules.map(r => h('div', {}, ruleText(r)))));
    };
    put(box, ...(ha.own || []).map((m, i) => row(m, true, i)), ...builtin.map(m => row(m, false)),
      ro ? null : h('button', { class: 'btn small-btn', onclick: () => haMapDialog({ name: '', match: { field: 'vendor', pattern: '' }, kind: 'iot', rules: [] }, null, ha, () => paintHa(s, ha, box)) }, icon('mdi-plus', '', 'xs'), ` ${t('Eigene Zuordnung …')}`));
  }
  function haMapDialog(m, idx, ha, done) {
    const name = input(m.name || '');
    const kind = selectEl(HA_KIND_OPTS(), m.kind || 'iot');
    const fs = selectEl(HA_FIELDS(), m.match?.field || 'vendor');
    const pt = input(m.match?.pattern || '', { class: 'mono', placeholder: t('Muster, z. B. ^shelly') });
    const rules = (m.rules || []).map(r => ({ ...r, label: t(r.label) }));
    const box = h('div', { class: 'devmon-ha-redit' });
    const paint = () => put(box, ...rules.map((r, i) => {
      const f = (k, ph, cls = '') => { const el = input(r[k] ?? '', { placeholder: ph, class: cls }); el.addEventListener('input', () => { r[k] = el.value; }); return el; };
      const nf2 = k => { const el = input(r[k] ?? '', { type: 'number', step: 'any', placeholder: k === 'warn' ? t('Warnung') : t('Fehler') }); el.addEventListener('input', () => { r[k] = el.value === '' ? null : Number(el.value); }); return el; };
      const sel = (k, opts) => { const el = selectEl(opts, r[k]); el.addEventListener('change', () => { r[k] = el.value; paint(); }); return el; };
      const chk2 = (k, label) => h('label', { class: 'check-line small' }, h('input', { type: 'checkbox', checked: !!(k === 'col' ? r.col === 'temp' : r[k]), onchange: e => { r[k] = k === 'col' ? (e.target.checked ? 'temp' : '') : e.target.checked; } }), ` ${label}`);
      return h('div', { class: 'devmon-ha-rule' },
        h('div', { class: 'devmon-ha-rl' }, h('span', { class: 'muted small' }, `${i + 1}.`), f('label', t('Bezeichnung')), sel('type', [['num', t('Zahl mit Grenzen')], ['state', t('Zustand')], ['update', t('Update-Entität')]]), sel('dim', DIM_OPTS()),
          h('button', { class: 'btn small-btn', title: t('Regel entfernen'), onclick: () => { rules.splice(i, 1); paint(); } }, icon('mdi-close', '', 'xs'))),
        h('div', { class: 'devmon-ha-rl' }, h('span', { class: 'muted small' }, t('Entität')), f('domain', t('Domäne, z. B. sensor')), f('dc', t('Geräteklasse, z. B. battery')), f('id', t('Entitäts-ID (Muster)'), 'mono'), f('unit', t('Einheit'))),
        r.type === 'num' ? h('div', { class: 'devmon-ha-rl' }, h('span', { class: 'muted small' }, t('Grenzen')), sel('dir', [['above', t('ab (≥)')], ['below', t('bis (≤)')]]), nf2('warn'), nf2('crit'), chk2('each', t('jede Entität einzeln')), chk2('col', t('als Temperatur zeigen'))) : null,
        r.type === 'state' ? h('div', { class: 'devmon-ha-rl' }, h('span', { class: 'muted small' }, t('Zustände')), f('warn_states', t('Warnung bei, z. B. on,error')), f('crit_states', t('Fehler bei')), f('ok_states', t('nur OK bei (sonst Warnung)')), chk2('each', t('jede Entität einzeln'))) : null);
    }), h('button', { class: 'btn small-btn', onclick: () => { rules.push({ label: '', domain: 'sensor', dc: '', id: '', unit: '', type: 'num', dim: 'res', warn: null, crit: null, dir: 'above', warn_states: '', crit_states: '', ok_states: '', each: false, col: '' }); paint(); } }, icon('mdi-plus', '', 'xs'), ` ${t('Regel')}`));
    paint();
    const err = h('div', { class: 'kv-error' });
    const mm = openModal({ title: idx === null ? t('Zuordnung anlegen') : t('Zuordnung bearbeiten'), wide: true, body: h('div', { class: 'dns-form' },
      h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Art'), kind)),
      field(t('Passt, wenn'), h('div', { class: 'devmon-rule-r' }, fs, pt), t('regulärer Ausdruck, Groß/Klein egal – z. B. Hersteller ^shelly oder Integration ^dreame')),
      h('div', { class: 'small strong' }, t('Regeln')),
      h('p', { class: 'muted small' }, t('Jede Regel wählt Entitäten des Geräts (Domäne, Geräteklasse, Muster auf die Entitäts-ID, Einheit – leer = egal) und sagt, wie ihr Wert zählt. Ohne „jede Entität einzeln“ zählt die schlechteste.')),
      box, err) });
    mm.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, ctx.footer(mm, t('Übernehmen'), async () => {
      const v = { name: name.value.trim(), kind: kind.value, match: { field: fs.value, pattern: pt.value.trim() }, rules: rules.filter(r => r.label) };
      if (!v.name) { put(err, t('Name der Zuordnung fehlt')); return; }
      if (!v.match.pattern) { put(err, t('Muster der Zuordnung „{0}“ fehlt', v.name)); return; }
      try { new RegExp(v.match.pattern, 'i'); } catch { put(err, t('Ungültiges Muster: {0}', v.match.pattern)); return; }
      ha.own = ha.own || [];
      if (idx === null) ha.own.push(v); else ha.own[idx] = v;
      mm.close(); done();
      toast(t('Gilt nach dem Speichern der Quellen'));
    })));
  }

  // ---------- Zuordnen / Übernehmen ----------
  function adoptDialog(d) {
    const name = input(d.name || '');
    const src = data.sources.find(s => s.integration_id === d.integration_id);
    const locs = locsFor(ctx.model(), src?.tenant_id ?? null);
    const loc = selectEl([['', t('– aus Rack bzw. Quelle –')], ...locs.map(l => [String(l.id), l.name])], String(src?.settings.location_id ?? ''));
    const m = openModal({ title: t('In die CMDB übernehmen'), body: h('div', { class: 'dns-form' },
      h('p', {}, t('Legt das Gerät in der CMDB an (im Bereich der Integration) – mit Name, MAC, Hersteller, Modell und Seriennummer – und verknüpft es fest. Adressen mit dieser MAC gehören dann zum Gerät. Rückgängig möglich.')),
      field(t('Name'), name), field(t('Standort'), loc)) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, ctx.footer(m, t('Übernehmen'), async () => {
      await run(() => api('POST', `${API}/devmon/adopt`, { integration_id: d.integration_id, ext_key: d.ext_key, name: name.value.trim(), location_id: loc.value ? Number(loc.value) : null }), t('Gerät übernommen'));
      m.close(); ctx.reload?.();
    })));
  }
  function linkDialog(d) {
    const devs = [...(ctx.model().devices || [])].filter(x => x.space_id === data.sources.find(s => s.integration_id === d.integration_id)?.space_id).sort((a, b) => a.name.localeCompare(b.name));
    const sel = selectEl([['', t('– automatisch (MAC, IP, Name) –')], ...devs.map(x => [String(x.id), x.name])], d.match === 'link' ? String(d.device_id) : '');
    const m = openModal({ title: t('Mit CMDB verknüpfen: {0}', d.name), body: h('div', { class: 'dns-form' },
      h('p', {}, t('Ohne feste Verknüpfung sucht das Monitoring das Gerät in der CMDB selbst: zuerst über die MAC, dann über die IP, dann über den Namen – immer im Bereich der Integration. Monitoring funktioniert auch ohne CMDB; die Verknüpfung bringt Rack-Port-Status, Standort und Port-Alarme dazu.')),
      field(t('Gerät in der CMDB'), sel)) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, ctx.footer(m, t('Speichern'), async () => {
      await run(() => api('PUT', `${API}/devmon/link`, { integration_id: d.integration_id, ext_key: d.ext_key, device_id: sel.value ? Number(sel.value) : null }), t('Zuordnung gespeichert'));
      m.close();
    })));
  }
  // Erklärung beim Darüberfahren (gleiche Karte wie die Alarm-Übersicht der Probes)
  function explain(btn, title, lines) {
    let card = null; let timer = null;
    const shut = () => { clearTimeout(timer); card?.remove(); card = null; };
    btn.addEventListener('mouseenter', () => {
      clearTimeout(timer);
      if (card) return;
      timer = setTimeout(() => {
        document.querySelectorAll('.devmon-explain').forEach(x => x.remove());
        card = h('div', { class: 'probe-pop probe-hovercard devmon-explain glass' }, h('div', { class: 'strong' }, title), ...lines.map(l => h('p', { class: 'small' }, l)));
        document.body.append(card);
        const r = btn.getBoundingClientRect(); const c = card.getBoundingClientRect();
        card.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 8 - c.width))}px`;
        card.style.top = `${r.bottom + c.height + 12 > window.innerHeight ? Math.max(8, r.top - c.height - 6) : r.bottom + 6}px`;
      }, 350);
    });
    btn.addEventListener('mouseleave', shut);
    btn.addEventListener('click', shut);
    return btn;
  }
  const HELP = () => ({
    adopt: [t('In die CMDB übernehmen'), [t('Legt für dieses Gerät einen neuen CMDB-Eintrag an – mit Name, MAC, Hersteller, Modell und Standort aus der Quelle – und verknüpft ihn gleich.'),
      t('Für Geräte, die es in der CMDB noch nicht gibt.')]],
    link: [t('Mit CMDB verknüpfen'), [t('Hängt das gemeldete Gerät an einen CMDB-Eintrag, den es schon gibt (z. B. von Hand angelegt oder aus dem IPAM) – es entsteht kein neuer Eintrag.'),
      t('Ohne feste Verknüpfung sucht das Monitoring selbst über MAC, IP und Name; hier legst du es fest oder korrigierst eine falsche Zuordnung.')]],
    mute: [t('Stummschalten'), [t('Für eine Zeit (z. B. Wartung): Das Gerät wird weiter abgefragt und Alarme werden aufgezeichnet, zählen aber nicht als offen und melden nichts.'),
      t('Läuft von selbst ab oder wird von Hand aufgehoben.')]],
    ignore: [t('Ignorieren'), [t('Dauerhaft ausblenden: Das Gerät bleibt ausgegraut in der Liste, erzeugt keine Alarme und wird nicht mit der CMDB verknüpft.'),
      t('Für Geräte, die dich nicht interessieren (z. B. Gäste-Handys, Testgeräte). „Wieder überwachen“ macht es rückgängig.')]],
    forget: [t('Jetzt entfernen'), [t('Nur für Geräte, die die Quelle nicht mehr meldet (z. B. in Home Assistant gelöscht): nimmt sie sofort aus der Liste, offene Alarme enden.'),
      t('Ohne das verschwinden sie nach 30 Tagen von selbst. Meldet die Quelle ein Gerät wieder, erscheint es wieder.')]],
    sleep: [t('Ruht zwischendurch'), [t('Für Geräte, die sich nur zeitweise melden (z. B. Rauchmelder, Sensoren mit Akku): offline ist bis zu einer wählbaren Zeit normal – das Gerät gilt als OK („ruht“) und alarmiert nicht.'),
      t('Erst wenn es länger kein Lebenszeichen gibt, wird es kritisch. Akku und andere Werte werden weiter geprüft – anders als beim Stummschalten oder Ignorieren.')]],
    th: [t('Grenzwerte für dieses Gerät'), [t('Lockert oder verschärft die Grenzwerte der Zuordnung nur für dieses eine Gerät – z. B. ein schwächeres WLAN-Signal beim Gerät im Keller erlauben.'),
      t('Alle anderen Geräte der Zuordnung behalten ihre Werte.')]],
    unignore: [t('Wieder überwachen'), [t('Hebt „Ignorieren“ auf: Das Gerät erzeugt wieder Alarme und wird wieder mit der CMDB verknüpft.')]]
  });

  async function ignore(d, on = true) {
    if (on && !(await confirmDialog({ title: t('Ignorieren'), message: t('„{0}“ ignorieren? Es wird weiter angezeigt (ausgegraut), erzeugt aber keine Alarme und wird nicht mit der CMDB verknüpft. Rückgängig möglich.', d.name) }))) return;
    run(() => api('PUT', `${API}/devmon/link`, { integration_id: d.integration_id, ext_key: d.ext_key, ignored: on }), on ? t('Wird ignoriert') : t('Wird wieder überwacht'));
  }
  function muteDialog(d) {
    const many = Array.isArray(d) ? d : null;
    const until = selectEl([['1', t('1 Stunde')], ['8', t('8 Stunden')], ['24', t('1 Tag')], ['168', t('7 Tage')], ['0', t('bis ich es aufhebe')]], '24');
    const note = input('', { placeholder: t('z. B. Wartung, Gerät wird getauscht') });
    const m = openModal({ title: many ? t('{0} Geräte stummschalten', many.length) : t('Stummschalten: {0}', d.name), body: h('div', { class: 'dns-form' }, field(t('Dauer'), until), field(t('Notiz (optional)'), note),
      h('p', { class: 'muted small' }, t('Stumm heißt: Alarme werden weiter aufgezeichnet, zählen aber nicht als offen.'))) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, ctx.footer(m, t('Stummschalten'), async () => {
      const hrs = Number(until.value);
      const when = { until: hrs ? new Date(Date.now() + hrs * 3600e3).toISOString() : null, until_ok: !hrs, note: note.value.trim() };
      if (many) await run(() => api('POST', `${API}/devmon/bulk`, { action: 'mute', items: many.map(itemRef), ...when }), t('{0} Geräte stummgeschaltet', many.length));
      else await run(() => api('POST', `${API}/devmon/mutes`, { integration_id: d.integration_id, ext_key: d.ext_key, ...when }), t('Stummgeschaltet'));
      if (many) picked.clear();
      m.close();
    })));
  }
  const itemRef = d => ({ integration_id: d.integration_id, ext_key: d.ext_key });
  // Gerät meldet sich nur zeitweise (Akku, Schlafmodus): offline bis zu N Stunden ist normal – kein Alarm, nicht kritisch
  // Eigene Grenzwerte für dieses Gerät (Zahlen-Regeln der Home-Assistant-Zuordnung, z. B. WLAN-Signal hier schwächer erlauben)
  function thDialog(d) {
    const nums = d.ha_nums || [];
    const nf = v => (v === null || v === undefined ? '' : String(v));
    const rows = nums.map(n => {
      const on = h('input', { type: 'checkbox', checked: !!n.own });
      const w = input(nf(n.own ? n.own.warn : n.warn), { inputmode: 'decimal' });
      const c = input(nf(n.own ? n.own.crit : n.crit), { inputmode: 'decimal' });
      const sync = () => { w.disabled = c.disabled = !on.checked; if (!on.checked) { w.value = nf(n.warn); c.value = nf(n.crit); } };
      on.addEventListener('change', sync); sync();
      const dirTxt = n.dir === 'below' ? t('schlecht bei kleiner/gleich') : t('schlecht bei größer/gleich');
      return { n, on, w, c, el: h('div', { class: 'dm-th-row' },
        h('div', {}, h('div', { class: 'strong' }, n.label), h('div', { class: 'muted small' }, t('jetzt {0}{1} · {2} · Zuordnung: Warnung {3}, Fehler {4}', String(n.value), n.unit ? ` ${n.unit}` : '', dirTxt, nf(n.warn) || '–', nf(n.crit) || '–'))),
        h('label', { class: 'check-row small' }, on, h('span', {}, t('eigene Werte'))),
        h('label', { class: 'small muted' }, t('Warnung'), w), h('label', { class: 'small muted' }, t('Fehler'), c)) };
    });
    const m = openModal({ title: t('Grenzwerte für {0}', d.name), wide: true, body: h('div', { class: 'dns-form dm-th' },
      h('p', { class: 'muted small' }, t('Gilt nur für dieses Gerät. Ohne eigene Werte gelten die der Zuordnung „{0}“ (Einstellungen der Quelle). Ein leeres Feld schaltet die Stufe für dieses Gerät ab.', d.extra?.map || d.map || '')),
      ...rows.map(r => r.el)) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, ctx.footer(m, t('Speichern'), async () => {
      const th = {};
      for (const r of rows) if (r.on.checked) th[r.n.label] = { warn: r.w.value.trim() === '' ? null : Number(r.w.value.replace(',', '.')), crit: r.c.value.trim() === '' ? null : Number(r.c.value.replace(',', '.')) };
      await run(() => api('POST', `${API}/devmon/bulk`, { action: 'th', th, items: [itemRef(d)] }), t('Grenzwerte gespeichert – gelten ab der nächsten Abfrage'));
      m.close();
    })));
  }
  function sleepDialog(list) {
    const cur = list.length === 1 ? String(list[0].sleep_h || 0) : (list.every(d => (d.sleep_h || 0) === (list[0].sleep_h || 0)) ? String(list[0].sleep_h || 0) : '');
    const hrs = selectEl([...(cur === '' ? [['', t('mehrere Werte')]] : []), ['0', t('aus – offline ist ein Fehler')], ['6', t('bis 6 Stunden')], ['12', t('bis 12 Stunden')], ['24', t('bis 1 Tag')], ['48', t('bis 2 Tage')], ['168', t('bis 7 Tage')]], cur);
    const m = openModal({ title: list.length === 1 ? t('Ruht zwischendurch: {0}', list[0].name) : t('{0} Geräte: ruhen zwischendurch', list.length), body: h('div', { class: 'dns-form' },
      field(t('Offline ist normal'), hrs, t('So lange nach dem letzten Lebenszeichen gilt das Gerät als „ruht“ (OK) – erst danach ist es kritisch und alarmiert.')),
      h('p', { class: 'muted small' }, t('Für Geräte, die sich nur zeitweise melden: Rauchmelder, Fenster- und Wassersensoren mit Akku, Geräte im Schlafmodus. Andere Werte (z. B. Akku) werden weiter geprüft.'))) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, ctx.footer(m, t('Speichern'), async () => {
      if (hrs.value === '') return m.close();
      await run(() => api('POST', `${API}/devmon/bulk`, { action: 'sleep', hours: Number(hrs.value), items: list.map(itemRef) }), Number(hrs.value) ? t('Gespeichert – offline bis {0} h ist normal', hrs.value) : t('Gespeichert – offline ist wieder ein Fehler'));
      picked.clear();
      m.close();
    })));
  }
  async function bulkAct(list, action) {
    const TXT = {
      ignore: [t('Ignorieren'), t('{0} Geräte ignorieren? Sie bleiben ausgegraut in der Liste, erzeugen keine Alarme und werden nicht mit der CMDB verknüpft. Rückgängig möglich.', list.length), t('{0} Geräte werden ignoriert', list.length)],
      unignore: [t('Wieder überwachen'), t('{0} Geräte wieder überwachen?', list.length), t('{0} Geräte werden wieder überwacht', list.length)],
      forget: [t('Jetzt entfernen'), t('{0} Geräte entfernen, die die Quelle nicht mehr meldet? Ihre offenen Alarme enden. Meldet die Quelle eines wieder, erscheint es von selbst wieder.', list.length), t('{0} Geräte entfernt', list.length)]
    }[action];
    if (!(await confirmDialog({ title: TXT[0], message: TXT[1], danger: action === 'forget' }))) return;
    await run(() => api('POST', `${API}/devmon/bulk`, { action, items: list.map(itemRef) }), TXT[2]);
    picked.clear();
    paint();
  }
  async function unmute(d) {
    if (!(await confirmDialog({ title: t('Stummschaltung aufheben'), message: t('Stummschaltung für „{0}“ aufheben?', d.name) }))) return;
    run(() => api('DELETE', `${API}/devmon/mutes/${d.muted.id}`), t('Stummschaltung aufgehoben'));
  }

  // Mehrere gemeldete Geräte in die CMDB übernehmen (Name, MAC, Hersteller, Modell, Standort aus den Regeln)
  async function bulkAdopt(list) {
    if (!(await confirmDialog({ title: t('In die CMDB übernehmen'), message: t('{0} Geräte in die CMDB übernehmen – mit Name, MAC, Hersteller, Modell und Standort? (Rückgängig möglich)', list.length), confirmText: t('Übernehmen') }))) return;
    try {
      const r = await api('POST', `${API}/devmon/adopt-bulk`, { items: list.map(d => ({ integration_id: d.integration_id, ext_key: d.ext_key, name: d.name })) });
      const bad = r.results.filter(x => x.error);
      toast(bad.length ? t('{0} übernommen, {1} nicht: {2}', r.results.filter(x => x.adopted).length, bad.length, bad.slice(0, 3).map(x => `${x.name} (${x.error})`).join(', ')) : t('{0} Geräte übernommen', r.results.filter(x => x.adopted).length), bad.length ? 'error' : undefined);
      picked.clear(); ctx.reload?.(); load();
    } catch (err) { toast(err.message, 'error'); }
  }
  // Überwachung für mehrere Geräte: nicht übernommene zuerst in die CMDB, Adresse aus der CMDB oder – falls keine – die gemeldete IP
  function bulkSetup(list) {
    const devs = list.map(d => ({ id: d.device?.id || null, key: d.source_kind === 'cmdb' ? null : keyOf(d), ip: d.ip || '', name: d.name, vendor: d.vendor || '', model: d.model || '', kind: d.device?.kind || CMDB_KIND[d.kind] || 'other' }));
    const notIn = list.filter(d => !d.device && d.source_kind !== 'cmdb').length;
    bulkSetupDialog(ctx, devs, () => { picked.clear(); ctx.reload?.(); load(); }, {
      note: notIn ? t('{0} Geräte sind noch nicht in der CMDB und werden dabei übernommen (Name, MAC, Hersteller, Modell, Standort).', notIn) : '',
      submit: async body => {
        // gemeldete Geräte: Übernahme + Einrichtung; reine CMDB-Einträge (ohne Quelle): normale Mehrfach-Einrichtung
        const fromSrc = list.filter(d => d.source_kind !== 'cmdb');
        const own = list.filter(d => d.source_kind === 'cmdb');
        const { hosts, host_from: hf, ...rest } = body;
        const r1 = fromSrc.length ? await api('POST', `${API}/devmon/setup-bulk`, { items: fromSrc.map(d => ({ integration_id: d.integration_id, ext_key: d.ext_key, name: d.name })), ...rest }) : { results: [] };
        const r2 = own.length ? await api('POST', `${API}/probe-device-setup-bulk`, { device_ids: own.map(d => d.device.id), hosts, host_from: hf, ...rest }) : { results: [] };
        return { results: [...r1.results, ...r2.results] };
      }
    });
  }
  // „Überwachung einrichten“ direkt aus der Liste
  async function openSetup(d) {
    try { const info = await api('GET', `${API}/probe-device-tests/${d.device.id}`); setupDialog(ctx, info, load); } catch (err) { toast(err.message, 'error'); }
  }

  // ---------- Detail ----------
  // Proxmox-Host: Speicher, ZFS-Pools, Platten – kompakt nebeneinander
  function pveBlock(d) {
    const x = d.extra || {};
    if (!x.storages?.length && !x.zfs?.length && !x.smart?.length) return null;
    const bar = v => h('div', { class: `dm-meter ${v >= 95 ? 'crit' : v >= 85 ? 'warn' : 'ok'}` }, h('div', { class: 'dm-meter-bar' }, h('span', { style: { width: `${Math.max(2, Math.min(100, v || 0))}%` } })), h('span', { class: 'dm-meter-v' }, v === null ? '–' : `${nf(v)} %`));
    const col = (title, rows) => (rows.length ? h('div', { class: 'pve-col' }, h('div', { class: 'small strong' }, title), ...rows) : null);
    return h('div', { class: 'pve-block' },
      col(t('Speicher'), (x.storages || []).map(st => h('div', { class: 'pve-row' }, h('span', { class: 'small' }, st.name, h('span', { class: 'muted' }, ` · ${st.type}${st.shared ? ` · ${t('geteilt')}` : ''}`)), bar(st.pct)))),
      col(t('ZFS-Pools'), (x.zfs || []).map(z => h('div', { class: 'pve-row' }, h('span', { class: 'small' }, z.name), h('span', { class: `chip tiny ${z.health === 'ONLINE' ? '' : z.health === 'DEGRADED' ? 'warn' : 'bad'}` }, z.health || '?')))),
      col(t('Platten'), (x.smart || []).map(z => h('div', { class: 'pve-row' }, h('span', { class: 'small mono' }, z.dev, h('span', { class: 'muted' }, z.model ? ` · ${z.model}` : '')),
        h('span', { class: 'small' }, h('span', { class: `chip tiny ${z.health === 'FAILED' ? 'bad' : ''}` }, z.health || '?'), z.wearout !== null && z.wearout !== undefined ? h('span', { class: 'muted' }, ` ${t('Lebensdauer {0} %', z.wearout)}`) : null)))));
  }
  function detail(d) {
    const src = data.sources.find(s => s.integration_id === d.integration_id);
    const can = !!src?.can_write;
    const cmdbOnly = d.source_kind === 'cmdb';
    const lifeTxt = { stock: t('Lager'), retired: t('ausgemustert') }[d.lifecycle] || '';
    const kv = (k, v) => (v === null || v === undefined || v === '' ? null : h('div', { class: 'dm-kv' }, h('div', { class: 'dm-k' }, k), h('div', { class: 'dm-v' }, v)));
    // Rack-Doku je Port (erster Einbau des Geräts)
    const rk = d.racks?.[0] || null;
    const doc = k => rk?.port_map?.[String(k)] || null;
    const lldp = k => (d.lldp || []).find(l => l.local === k);
    const ports = (d.ports || []).length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table devmon-ports' },
      h('thead', {}, h('tr', {}, h('th', {}, t('Port')), h('th', {}, t('Name')), h('th', {}, t('Link')), h('th', {}, t('Geschwindigkeit')), h('th', { class: 'num' }, t('PoE')), h('th', { class: 'num' }, t('Fehler')), h('th', {}, t('Doku (Rack)')), h('th', {}, t('LLDP-Nachbar')))),
      h('tbody', {}, d.ports.map(p => {
        const e = doc(p.idx);
        const documented = !!(e && (e.used || e.peer || String(e.to || '').trim()));
        const ln = lldp(p.idx);
        const warn = documented && !p.up;
        const undoc = p.up && !documented && rk;
        return h('tr', { class: warn ? 'warn-row' : '' },
          h('td', { class: 'mono' }, String(p.idx)), h('td', { class: 'small' }, p.name || ''),
          h('td', {}, h('span', { class: `ping-dot ${p.up ? 'ok' : 'unk'}` }), ` ${p.up ? t('verbunden') : t('kein Link')}`, p.uplink ? h('span', { class: 'chip tiny' }, t('Uplink')) : null),
          h('td', { class: 'small' }, p.up ? `${speed(p.speed)}${p.duplex === false ? ` · ${t('Halbduplex')}` : ''}` : '–'),
          h('td', { class: 'num small' }, p.poe ? (p.poe_w ? `${nf(p.poe_w, 1)} W` : t('an')) : '–'),
          h('td', { class: `num small${p.err ? ' warn-text' : ''}` }, p.err ? nf(p.err) : '–'),
          h('td', { class: 'small' }, e ? (String(e.to || '').trim() || (e.peer ? t('verbunden') : t('belegt'))) : undoc ? h('span', { class: 'warn-text', title: t('Link, aber in der Rack-Doku nicht als belegt eingetragen') }, t('nicht dokumentiert')) : '–'),
          h('td', { class: 'small' }, ln ? `${ln.name || ln.mac}${ln.port ? ` · ${ln.port}` : ''}` : ''));
      })))) : null;
    const parent = d.parent ? data.items.find(x => x.integration_id === d.integration_id && x.ext_key === d.parent) : null;
    return h('div', { class: 'devmon-detail' },
      healthTiles(h, icon, d.health, ago),
      d.health?.depends ? h('div', { class: 'small muted' }, t('Abhängig von {0}: solange der Uplink offline ist, gilt der Zustand als unbekannt.', d.health.depends)) : null,
      h('div', { class: 'devmon-kv' },
        kv(t('Quelle'), cmdbOnly ? (d.probes?.length ? t('Geräte-Tests der Probes') : t('keine – nur in der CMDB')) : `${d.source} · ${d.ext_key}`),
        cmdbOnly ? null : kv(t('Stand der Abfrage'), d.run_ok_at ? h('span', { title: new Date(d.run_ok_at).toLocaleString(locale()) }, ago(d.run_ok_at)) : t('noch keine erfolgreiche Abfrage')),
        kv(t('Beim Controller gemeldet'), d.last_seen ? h('span', { title: new Date(d.last_seen).toLocaleString(locale()) }, ago(d.last_seen)) : ''), kv(t('Hersteller / Modell'), [d.vendor, d.model].filter(Boolean).join(' · ')), kv(t('Seriennummer'), d.serial),
        kv(t('IP'), d.ip ? h('span', {}, h('span', { class: 'mono' }, d.ip), d.ip_from === 'test' ? h('span', { class: 'muted small' }, ` · ${t('aus den Geräte-Tests, in der CMDB nicht zugeordnet')}`) : null) : ''), kv(t('MAC'), d.mac ? h('span', { class: 'mono' }, d.mac) : ''),
        kv(t('Firmware'), d.firmware ? fwCell(d, true) : ''),
        kv(t('Läuft seit'), d.online ? dur(d.uptime) : ''), kv(t('Zustand seit'), d.changed_at ? ago(d.changed_at) : ''), cmdbOnly ? null : kv(t('Zuletzt in der Abfrage'), ago(d.seen_at)),
        kv(t('Hängt an'), parent ? `${parent.name}${d.parent_port ? ` · Port ${d.parent_port}` : ''}` : ''),
        kv(t('Standort'), d.location ? `${d.location} (${LOC_FROM()[d.loc_from] || ''})` : t('ohne Standort')),
        kv(t('Status'), lifeTxt ? `${lifeTxt} – ${t('keine Alarme')}` : ''),
        kv(t('CMDB'), d.device ? h('button', { class: 'linklike', onclick: () => ctx.openDevice(d.device.id) }, d.device.name) : d.match === 'ignored' ? t('ignoriert') : t('nicht in der CMDB')),
        kv(t('Rack'), rk ? h('button', { class: 'linklike', onclick: () => ctx.openRack(rk.rack_id) }, `${rk.rack} · ${rk.item}`) : d.device ? t('nicht im Rack – im Rack-Einbau das Gerät wählen') : ''),
        // Home Assistant: Zuordnung, Bereich, Entitäten
        kv(t('Zuordnung (HA)'), d.extra?.map ? t(d.extra.map) : ''), kv(t('Bereich (HA)'), d.extra?.area || ''), kv(t('Integration (HA)'), d.extra?.integration || ''),
        kv(t('Entitäten'), d.extra?.entities ? (d.extra.unavailable ? t('{0}, davon {1} nicht verfügbar', d.extra.entities, d.extra.unavailable) : String(d.extra.entities)) : ''),
        // Proxmox-Host: Backup, Updates
        kv(t('Letztes Backup'), d.extra?.backup ? h('span', { class: d.extra.backup.status === 'OK' ? '' : 'warn-text', title: d.extra.backup.status }, `${d.extra.backup.status === 'OK' ? t('erfolgreich') : t('fehlgeschlagen')} · ${ago(d.extra.backup.at)}`) : ''),
        kv(t('Paket-Updates'), d.extra?.updates === undefined || d.extra?.updates === null ? '' : d.extra.updates ? t('{0} verfügbar', d.extra.updates) : t('aktuell'))),
      pveBlock(d),
      h('div', { class: 'devmon-btns' },
        can && !d.device && d.match !== 'ignored' ? explain(h('button', { class: 'btn small-btn primary', onclick: () => adoptDialog(d) }, icon('mdi-plus', '', 'sm'), ` ${t('In die CMDB übernehmen …')}`), ...HELP().adopt) : null,
        can && d.match !== 'ignored' ? explain(h('button', { class: 'btn small-btn', onclick: () => linkDialog(d) }, icon('mdi-link-variant', '', 'sm'), ` ${t('Mit CMDB verknüpfen …')}`), ...HELP().link) : null,
        can ? (d.muted ? h('button', { class: 'btn small-btn', onclick: () => unmute(d) }, icon('mdi-bell-outline', '', 'sm'), ` ${t('Stummschaltung aufheben')}`) : explain(h('button', { class: 'btn small-btn', onclick: () => muteDialog(d) }, icon('mdi-bell-off-outline', '', 'sm'), ` ${t('Stummschalten …')}`), ...HELP().mute)) : null,
        can ? explain(h('button', { class: 'btn small-btn', onclick: () => ignore(d, d.match !== 'ignored') }, icon(d.match === 'ignored' ? 'mdi-eye-outline' : 'mdi-eye-off-outline', '', 'sm'), ` ${d.match === 'ignored' ? t('Wieder überwachen') : t('Ignorieren …')}`), ...(d.match === 'ignored' ? HELP().unignore : HELP().ignore)) : null,
        can && d.source_kind !== 'cmdb' && d.match !== 'ignored' ? explain(h('button', { class: 'btn small-btn', onclick: () => sleepDialog([d]) }, icon('mdi-sleep', '', 'sm'), ` ${d.sleep_h ? t('Ruht bis {0} h …', d.sleep_h) : t('Ruht zwischendurch …')}`), ...HELP().sleep) : null,
        can && d.ha_nums?.length && d.match !== 'ignored' ? explain(h('button', { class: 'btn small-btn', onclick: () => thDialog(d) }, icon('mdi-tune-variant', '', 'sm'), ` ${d.ha_nums.some(n => n.own) ? t('Eigene Grenzwerte …') : t('Grenzwerte …')}`), ...HELP().th) : null,
        can && d.stale ? explain(h('button', { class: 'btn small-btn', onclick: () => bulkAct([d], 'forget') }, icon('mdi-delete-outline', '', 'sm'), ` ${t('Jetzt entfernen')}`), ...HELP().forget) : null),
      d.device ? h('div', { class: 'devmon-mon' }, h('div', { class: 'small strong' }, t('Geräte-Tests (Probes)')), monitorSection(ctx, d.device.id, load)) : null,
      ports,
      d.lldp?.length && !ports ? h('div', { class: 'small muted' }, t('LLDP: {0}', d.lldp.map(l => l.name || l.mac).join(', '))) : null);
  }

  // ---------- Ansicht ----------
  function paint() {
    if (!container || !data) return;
    // frühere Auswahl (nicht überwacht, nicht in der CMDB, Updates, nicht mehr gemeldet) als Merkmal
    const OLD = { unmonitored: ['watched', 'hide'], unassigned: ['cmdb', 'hide'], update: ['update', 'only'], stale: ['stale', 'only'] };
    if (OLD[f.state]) { f.tags = { ...(f.tags || {}), [OLD[f.state][0]]: OLD[f.state][1] }; f.state = 'all'; saveF(); }
    const items = data.items;
    const srcs = data.sources;
    const anyOn = srcs.some(s => s.settings.enabled);
    const rows = items.filter(d => (!f.src || String(d.integration_id) === f.src) && (!f.loc || (f.loc === 'none' ? !d.location_id : String(d.location_id ?? '') === f.loc))
      // bei Zustand-Auswahl zählen stummgeschaltete nicht mit – außer man fragt ausdrücklich nach „nur stumm“
      && (f.state === 'all' || ((f.tags?.muted === 'only' || !d.muted) && (f.state === 'problem' ? isProblem(d) : hsOf(d) === f.state))) && tagOk(d));
    const kpi = (label, value, sub, onclick, cls = '') => h(onclick ? 'button' : 'div', { class: `dhcp-kpi${cls ? ` ${cls}` : ''}`, onclick }, h('span', { class: 'info-key' }, label), h('strong', {}, value), sub ? h('span', { class: 'muted small' }, sub) : null);
    const live = items.filter(d => d.match !== 'ignored');
    // Kritisch/Warnung/Unbekannt ohne die bewusst stummgeschalteten – die zählt die Box „Stumm“
    const byH = st => live.filter(d => hsOf(d) === st && !d.muted);
    const mutedL = live.filter(d => d.muted);
    const setState = s => { if (OLD[s]) { const [k, v] = OLD[s]; f.tags = { ...(f.tags || {}), [k]: f.tags?.[k] === v ? '' : v }; } else f.state = f.state === s ? 'all' : s; saveF(); paint(); };
    const alertsOpen = live.reduce((n, d) => n + d.alerts.filter(a => !a.ack_at && !a.muted).length, 0);
    const head = h('div', { class: 'ipam-dhead' },
      h('div', { class: 'ipam-dtitle' }, icon('mdi-devices', '', 'sm'), h('span', { class: 'dt-net' }, t('Geräte')), h('span', { class: 'dt-name' }, t('Gesundheitszustand aus Quellen und Probe-Messungen'))),
      h('div', { class: 'net-chips' },
        h('button', { class: 'btn small-btn', onclick: () => ctx.openAlerts() }, icon('mdi-bell-alert-outline', '', 'sm'), ` ${t('Alarme')}`, alertsOpen ? h('span', { class: 'mode-badge' }, String(alertsOpen)) : null),
        h('button', { class: 'btn small-btn', onclick: sourcesDialog }, icon('mdi-database-cog-outline', '', 'sm'), ` ${t('Quellen …')}`)));
    if (!anyOn && !items.length) {
      put(container, h('div', { class: 'ipam-detail full devmon-page' }, head,
        helpBox(h('p', {}, h('strong', {}, t('So kommt das Geräte-Monitoring in Gang:'))),
          h('ol', {}, h('li', {}, t('Im Abgleich › Integrationen UniFi Network bzw. Proxmox VE anbinden (Adresse, Konto bzw. API-Token nur mit Leserechten).')),
            h('li', {}, t('Hier unter „Quellen …“ die Integration einschalten und einen Standard-Standort wählen.')),
            h('li', {}, t('Optional: gemeldete Geräte in die CMDB übernehmen oder mit der CMDB verknüpfen und im Rack-Einbau wählen – dann zeigt das Rack den echten Port-Status. Monitoring funktioniert auch ohne.'))),
          h('p', {}, t('Geräte ohne Controller (z. B. Firewall, Server): in der CMDB anlegen und dort „Überwachung einrichten …“ wählen – die Probe am Standort misst sie.'))),
        h('div', { class: 'dg-btnrow' }, h('button', { class: 'btn primary', onclick: sourcesDialog }, t('Quellen einrichten …')), h('button', { class: 'btn', onclick: () => ctx.openSync() }, t('Zum Abgleich')))));
      return;
    }
    const qSlot = h('span', { class: 'colf-slot' });
    const srcSel = selectEl([['', t('alle Quellen')], ...srcs.filter(s => s.settings.enabled).map(s => [String(s.integration_id), s.name])], f.src);
    srcSel.addEventListener('change', () => { f.src = srcSel.value; saveF(); paint(); });
    const locIds = [...new Set(items.map(d => d.location_id ?? ''))];
    // „ohne Standort“: Geräte, denen weder CMDB, Rack, Regel noch Quelle einen Standort geben
    const noLoc = items.filter(d => !d.location_id && d.match !== 'ignored').length;
    const locSel = selectEl([['', t('alle Standorte')], ...(noLoc || f.loc === 'none' ? [['none', t('ohne Standort ({0})', noLoc)]] : []), ...locIds.filter(Boolean).map(id => [String(id), locName(id) || `#${id}`]).sort((a, b) => a[1].localeCompare(b[1]))], f.loc);
    locSel.addEventListener('change', () => { f.loc = locSel.value; saveF(); paint(); });
    const errs = srcs.filter(s => s.settings.enabled && s.run && !s.run.ok);
    const listBox = h('div', {});
    paintListRef = paintList;
    function paintList() {
      // Suche wie bei IPAM › Adressen: Freitext oben, darunter je Spalte ein Feld (Zahlen auch mit > und <)
      cf.setCols([
        { key: 'name', get: d => [d.name, KIND_LABEL()[d.kind], d.model, d.source].filter(Boolean).join(' ') },
        { key: 'state', get: d => hsOf(d), options: ['crit', 'warn', 'unknown', 'unmonitored', 'maint', 'ok', 'ignored'].filter(s => rows.some(d => hsOf(d) === s)).map(s => [s, HL()[s] || s]) },
        f.group ? undefined : { key: 'loc', get: d => d.location || '' },
        { key: 'ip', get: d => [d.ip, d.mac].filter(Boolean).join(' ') },
        { key: 'fw', get: d => [d.firmware, d.update ? t('Update auf {0}', d.update) : ''].filter(Boolean).join(' ') },
        { key: 'up', get: d => (d.online ? dur(d.uptime) : '') },
        { key: 'cpu', get: d => d.cpu ?? '' }, { key: 'mem', get: d => d.mem ?? '' }, { key: 'temp', get: d => d.temp ?? '' },
        { key: 'ports', get: d => (d.ports?.length ? `${d.ports.filter(p => p.up).length}/${d.ports.length}` : d.clients ? String(d.clients) : '') },
        { key: 'cmdb', get: d => (d.device ? d.device.name : d.match === 'ignored' ? t('ignoriert') : '') },
        null
      ].filter(c => c !== undefined));
      put(qSlot, cf.search(t('Alle Spalten durchsuchen …')), resetButton(h, cf, paintList));
      const list = cf.filter(rows);
      // Sortierung (gemerkt): Klick auf einen Spaltenkopf, nochmal = umgekehrt
      const RANKH = { crit: 5, warn: 4, unknown: 3, unmonitored: 2, maint: 1, ok: 0, ignored: -1 };
      const SORTS = {
        name: d => d.name.toLowerCase(), state: d => -RANKH[hsOf(d)], kind: d => KIND_LABEL()[d.kind] || d.kind, ip: d => (d.ip || '~').split('.').map(x => x.padStart(3, '0')).join('.'),
        up: d => (d.online ? -(d.uptime || 0) : 1), cpu: d => -(d.cpu ?? -1), mem: d => -(d.mem ?? -1), temp: d => -(d.temp ?? -1), seen: d => d.run_ok_at || '~'
      };
      const key = SORTS[f.sort] || SORTS.name;
      const cmp = (a, b) => { const va = key(a), vb = key(b); return (va < vb ? -1 : va > vb ? 1 : a.name.localeCompare(b.name)) * (f.dir || 1); };
      const th = (k, label, cls = '') => h('th', { class: `${cls}${k ? ' sortable' : ''}${k && f.sort === k ? ' on' : ''}`, onclick: k ? () => { if (f.sort === k) f.dir = -(f.dir || 1); else { f.sort = k; f.dir = 1; } saveF(); paintList(); } : null },
        label, k && f.sort === k ? h('span', { class: 'sort-mark' }, f.dir > 0 ? ' ▴' : ' ▾') : null);
      const pickable = d => d.match !== 'ignored' && (d.source_kind === 'cmdb' ? !!d.can_write && !!d.device : !!srcs.find(s => s.integration_id === d.integration_id)?.can_write);
      const pickAll = list.filter(pickable);
      const thead = h('thead', {}, h('tr', {}, h('th', { class: 'pick dm-c-pick' }, h('input', { type: 'checkbox', title: t('Alle angezeigten auswählen'), checked: pickAll.length > 0 && pickAll.every(d => picked.has(keyOf(d))),
          onchange: e => { pickAll.forEach(d => (e.target.checked ? picked.add(keyOf(d)) : picked.delete(keyOf(d)))); paintList(); } })), th('name', t('Gerät'), 'dm-c-name'), th('state', t('Zustand'), 'dm-c-state'), f.group ? null : th(null, t('Standort'), 'dm-c-loc'),
        th('ip', t('IP'), 'dm-c-ip'), th(null, t('Firmware'), 'dm-c-fw'), th('up', t('Läuft seit'), 'num dm-c-up'), th('cpu', t('CPU'), 'dm-c-meter'), th('mem', t('RAM'), 'dm-c-meter'),
        th('temp', t('Temp.'), 'num dm-c-temp'), th(null, t('Ports / Clients'), 'dm-c-ports'), th(null, t('CMDB'), 'dm-c-cmdb'), th('seen', t('Stand'), 'num dm-c-seen')), cf.row({ lead: 1 }));
      const cols = thead.rows[0].cells.length;
      // ruhige Balken: gedämpft, ab Warnung gelb, ab Fehler rot
      const meter = (v, w, c) => {
        if (v === null || v === undefined) return h('span', { class: 'muted' }, '–');
        const lv = v >= c ? 'crit' : v >= w ? 'warn' : 'ok';
        return h('div', { class: `dm-meter ${lv}` }, h('div', { class: 'dm-meter-bar' }, h('span', { style: { width: `${Math.max(2, Math.min(100, v))}%` } })), h('span', { class: 'dm-meter-v' }, `${nf(v)} %`));
      };
      const portsCell = d => {
        const ps = d.ports || [];
        if (ps.length) {
          const up = ps.filter(p => p.up).length;
          const poe = ps.reduce((a, p) => a + (Number(p.poe_w) || 0), 0);
          const warnP = (d.alerts || []).some(a => a.kind === 'port');
          return h('div', { class: `dm-ports${warnP ? ' warn' : ''}`, title: t('{0} von {1} Ports verbunden', up, ps.length) + (poe ? ` · ${t('PoE gesamt {0} W', nf(poe, 1))}` : '') },
            h('div', { class: 'dm-pgrid' }, ps.map(p => h('i', { class: p.up ? 'on' : '' }))), h('span', { class: 'dm-ptxt' }, `${up}/${ps.length}`, poe ? h('span', { class: 'muted' }, ` · ${nf(poe, 0)} W`) : null));
        }
        return d.clients ? h('span', { class: 'dm-clients' }, icon('mdi-account-multiple-outline', '', 'xs'), ` ${d.clients}`) : h('span', { class: 'muted' }, '–');
      };
      const row = d => {
        const k = keyOf(d);
        const isOpen = open.has(k);
        const st = hsOf(d);
        const can = d.source_kind === 'cmdb' ? !!d.can_write : !!srcs.find(s => s.integration_id === d.integration_id)?.can_write;
        // Hinweise klein beim Zustand – keine eigene, meist leere Spalte
        const hints = [
          ...d.alerts.filter(a => a.kind === 'port').slice(0, 2).map(a => h('span', { class: 'chip tiny warn', title: t(a.message) }, t('Port {0}', a.port))),
          d.muted ? h('span', { class: 'chip tiny', title: d.muted.note || '' }, icon('mdi-bell-off-outline', '', 'xs'), ` ${t('stumm')}`) : null,
          d.stale ? h('span', { class: 'chip tiny' }, t('nicht mehr gemeldet')) : null,
          d.sleep_h && !d.stale ? h('span', { class: 'chip tiny', title: t('offline bis {0} h ist normal', d.sleep_h) }, icon('mdi-sleep', '', 'xs'), ` ${t('ruht zwischendurch')}`) : null,
          d.probes?.length ? h('span', { class: 'chip tiny', title: t('{0} Messungen von Probes', d.probes.length) }, icon('mdi-radar', '', 'xs'), ` ${t('Probe')}`) : null].filter(Boolean);
        const old = d.run_ok_at && d.fresh_ms && Date.now() - Date.parse(d.run_ok_at) > d.fresh_ms;
        return [h('tr', { class: `row dm-row hl-row-${st}${isOpen ? ' open picked' : ''}${picked.has(k) ? ' dm-sel' : ''}`, onclick: () => { if (isOpen) open.delete(k); else { open.add(k); if (d.device) closeMonitors(d.device.id); } paintList(); } },
          h('td', { class: 'pick dm-c-pick', onclick: e => e.stopPropagation() }, pickable(d) ? h('input', { type: 'checkbox', checked: picked.has(k), onchange: e => { if (e.target.checked) picked.add(k); else picked.delete(k); paintList(); } }) : null),
          h('td', { class: 'dm-c-name' }, h('div', { class: 'dm-name' }, h('span', { class: 'probe-caret' }, isOpen ? '▾' : '▸'), h('span', { class: 'dm-kicon', title: KIND_LABEL()[d.kind] || d.kind }, icon(KIND_ICON[d.kind] || 'mdi-lan', '', 'sm')),
            h('div', { class: 'dm-name-t' }, h('div', { class: 'dm-name-n' }, d.name), h('div', { class: 'muted small' }, [KIND_LABEL()[d.kind], d.model].filter(Boolean).join(' · '))))),
          h('td', { class: 'dm-c-state' }, h('div', { class: 'dm-state' }, healthChip(h, d.health, ago), hints), d.health?.reason ? h('div', { class: 'dm-reason small muted' }, healthReason(d)) : null),
          f.group ? null : h('td', { class: 'small dm-c-loc', title: LOC_FROM()[d.loc_from] || '' }, d.location || h('span', { class: 'muted' }, '–')),
          h('td', { class: 'mono small dm-c-ip', title: d.ip_from === 'test' ? t('Adresse aus den Geräte-Tests – dem Gerät in der CMDB noch nicht zugeordnet') : '' }, d.ip ? h('span', { class: d.ip_from === 'test' ? 'muted' : '' }, d.ip, d.ip_from === 'test' ? h('span', { class: 'small' }, ` (${t('Test')})`) : null) : h('span', { class: 'muted' }, '–')),
          h('td', { class: 'small dm-c-fw' }, d.firmware ? fwCell(d) : h('span', { class: 'muted' }, '–')),
          h('td', { class: 'num small nowrap dm-c-up' }, d.online ? dur(d.uptime) : h('span', { class: 'muted' }, '–')),
          h('td', { class: 'dm-c-meter' }, meter(d.cpu, 80, 95)),
          h('td', { class: 'dm-c-meter' }, meter(d.mem, 85, 95)),
          h('td', { class: `num small dm-c-temp${d.temp >= 85 ? ' bad-text' : d.temp >= 75 ? ' warn-text' : ''}` }, d.temp === null || d.temp === undefined ? h('span', { class: 'muted' }, '–') : `${nf(d.temp)} °C`),
          h('td', { class: 'small dm-c-ports' }, portsCell(d)),
          h('td', { class: 'small dm-c-cmdb', onclick: e => e.stopPropagation() },
            d.device ? h('button', { class: 'linklike dm-cmdb', title: d.match === 'cmdb' ? t('Gerät in der CMDB') : t('verknüpft über {0}', { link: t('feste Verknüpfung'), mac: 'MAC', ip: 'IP', name: t('Name') }[d.match] || d.match), onclick: () => ctx.openDevice(d.device.id) }, icon('mdi-database-outline', '', 'xs'), ` ${d.device.name}`)
              : d.match === 'ignored' ? h('span', { class: 'muted' }, t('ignoriert'))
                : can ? explain(h('button', { class: 'link-btn small dm-add', onclick: () => adoptDialog(d) }, icon('mdi-plus', '', 'xs'), ` ${t('CMDB')}`), ...HELP().adopt) : h('span', { class: 'muted' }, '–'),
            d.source_kind === 'cmdb' && st === 'unmonitored' && can ? h('div', {}, h('button', { class: 'link-btn small dm-add', title: t('Überwachung einrichten …'), onclick: () => openSetup(d) }, icon('mdi-radar', '', 'xs'), ` ${t('Überwachen …')}`)) : null),
          h('td', { class: `num small nowrap dm-c-seen${old ? ' warn-text' : ' muted'}`, title: d.run_ok_at ? t('Stand der Abfrage: {0}', new Date(d.run_ok_at).toLocaleString(locale())) : '' }, d.run_ok_at ? ago(d.run_ok_at) : d.probes?.length ? t('Probe') : '–')),
        isOpen ? h('tr', { class: 'devmon-drow probe-detail-row' }, h('td', { colspan: cols }, detail(d),
          h('div', { class: 'probe-detail-foot' }, h('button', { class: 'link-btn small', onclick: e => { e.stopPropagation(); open.delete(k); paintList(); } }, t('▴ {0} schließen', d.name))))) : null];
      };
      // nach Standort gruppiert – Kopf mit Zustand je Standort
      let body;
      const summary = ds => {
        const n = s => ds.filter(d => hsOf(d) === s).length;
        return h('span', { class: 'dm-grp-sum' }, ['crit', 'warn', 'unknown', 'unmonitored', 'ok'].filter(s => n(s)).map(s => h('span', { class: 'dm-grp-n', title: HL()[s] }, healthDot(h, { state: s }, ago), String(n(s)))));
      };
      if (f.group) {
        const groups = new Map();
        for (const d of list) { const g = d.location_id ?? 0; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(d); }
        body = [...groups].sort((a, b) => (locName(a[0]) || '~').localeCompare(locName(b[0]) || '~')).flatMap(([g, ds]) => [
          h('tr', { class: 'devmon-grp' }, h('td', { colspan: cols }, h('div', { class: 'devmon-grp-h' }, icon('mdi-map-marker-outline', '', 'sm'), h('strong', {}, g ? locName(g) || `#${g}` : t('ohne Standort')),
            h('span', { class: 'muted small' }, t('{0} Geräte', ds.length)), h('span', { class: 'tb-space' }), summary(ds)))),
          ...ds.sort(cmp).flatMap(row)]);
      } else body = list.sort(cmp).flatMap(row);
      const sel = items.filter(d => picked.has(keyOf(d)));
      const notIn = sel.filter(d => !d.device && d.source_kind !== 'cmdb');
      const bar = sel.length ? h('div', { class: 'bulk-bar' },
        h('span', { class: 'bulk-count' }, t('{0} ausgewählt', sel.length)),
        h('span', { class: 'muted small bulk-hint' }, notIn.length ? t('{0} davon noch nicht in der CMDB', notIn.length) : ''),
        h('span', { class: 'tb-space' }),
        notIn.length ? explain(h('button', { class: 'btn small-btn', onclick: () => bulkAdopt(notIn) }, icon('mdi-plus', '', 'sm'), ` ${t('In die CMDB übernehmen ({0}) …', notIn.length)}`), ...HELP().adopt) : null,
        (() => { const src = sel.filter(d => d.source_kind !== 'cmdb'); const live2 = src.filter(d => d.match !== 'ignored'); const ign = src.filter(d => d.match === 'ignored'); const stale = src.filter(d => d.stale);
          return [live2.length ? explain(h('button', { class: 'btn small-btn', onclick: () => muteDialog(live2) }, icon('mdi-bell-off-outline', '', 'sm'), ` ${t('Stummschalten ({0}) …', live2.length)}`), ...HELP().mute) : null,
            live2.length ? explain(h('button', { class: 'btn small-btn', onclick: () => sleepDialog(live2) }, icon('mdi-sleep', '', 'sm'), ` ${t('Ruht zwischendurch ({0}) …', live2.length)}`), ...HELP().sleep) : null,
            live2.length ? explain(h('button', { class: 'btn small-btn', onclick: () => bulkAct(live2, 'ignore') }, icon('mdi-eye-off-outline', '', 'sm'), ` ${t('Ignorieren ({0}) …', live2.length)}`), ...HELP().ignore) : null,
            ign.length ? explain(h('button', { class: 'btn small-btn', onclick: () => bulkAct(ign, 'unignore') }, icon('mdi-eye-outline', '', 'sm'), ` ${t('Wieder überwachen ({0})', ign.length)}`), ...HELP().unignore) : null,
            stale.length ? explain(h('button', { class: 'btn small-btn', onclick: () => bulkAct(stale, 'forget') }, icon('mdi-delete-outline', '', 'sm'), ` ${t('Jetzt entfernen ({0})', stale.length)}`), ...HELP().forget) : null]; })(),
        explain(h('button', { class: 'btn small-btn primary', onclick: () => bulkSetup(sel) }, icon('mdi-radar', '', 'sm'), ` ${t('Überwachung einrichten …')}`), t('Überwachung einrichten'), [t('Legt für alle markierten Geräte Geräte-Tests der Probes aus einem Geräteprofil an (z. B. Ping für Shellys). Geräte, die noch nicht in der CMDB sind, werden dabei übernommen.')]),
        h('button', { class: 'icon-btn', title: t('Auswahl aufheben'), onclick: () => { picked.clear(); paintList(); } }, icon('mdi-close', '', 'sm'))) : null;
      put(listBox, bar, h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table devmon-table dm-fixed' }, thead, h('tbody', {}, list.length ? body.filter(Boolean)
        : h('tr', {}, h('td', { colspan: cols, class: 'ipam-empty muted' }, items.length ? t('Kein Gerät passt zum Filter.') : t('Die Quellen haben noch keine Geräte gemeldet.')))))));
    }
    put(container, h('div', { class: 'ipam-detail full devmon-page' }, head,
      errs.map(s => h('div', { class: 'kv-error' }, t('{0}: {1}', s.name, t(s.run.error)))),
      // angebundene Integrationen, deren Geräte-Monitoring noch aus ist – sonst sieht man ihre Geräte nirgends
      srcs.filter(s => !s.settings.enabled && s.integration_enabled).map(s => h('div', { class: 'dhcp-msg' }, t('„{0}“ ist angebunden, liefert hier aber noch keine Geräte – das Geräte-Monitoring dieser Quelle ist aus.', s.name), ' ',
        s.can_write ? h('button', { class: 'btn small-btn', onclick: async e => { e.currentTarget.disabled = true; await run(async () => { await api('PUT', `${API}/devmon/sources/${s.integration_id}`, { enabled: true }); await api('POST', `${API}/devmon/sources/${s.integration_id}/poll`).catch(() => {}); }, t('Eingeschaltet')); } }, t('Einschalten')) : null)),
      h('div', { class: 'dhcp-kpis' },
        kpi(t('Geräte'), String(live.length), t('{0} Quellen', srcs.filter(s => s.settings.enabled).length), () => setState('all')),
        kpi(t('Kritisch'), String(byH('crit').length), byH('crit').length ? byH('crit').slice(0, 3).map(d => d.name).join(', ') : t('nichts kritisch'), () => setState('crit'), byH('crit').length ? 'warn' : ''),
        kpi(t('Warnung'), String(byH('warn').length), byH('warn').length ? byH('warn').slice(0, 3).map(d => d.name).join(', ') : t('keine Warnungen'), () => setState('warn'), byH('warn').length ? 'pend' : ''),
        kpi(t('Unbekannt'), String(byH('unknown').length), t('veraltet oder kein Messpunkt'), () => setState('unknown')),
        kpi(t('Stumm'), String(mutedL.length), mutedL.length ? t('davon {0} mit Problem', mutedL.filter(isProblem).length) : t('nichts stummgeschaltet'), () => { f.state = 'all'; f.tags = { ...(f.tags || {}), muted: f.tags?.muted === 'only' ? '' : 'only' }; saveF(); paint(); }),
        kpi(t('Nicht überwacht'), String(byH('unmonitored').length), t('in der CMDB, ohne Quelle'), () => setState('unmonitored')),
        kpi(t('Updates'), String(live.filter(d => d.update).length), t('Firmware verfügbar'), () => setState('update'), live.some(d => d.update) ? 'pend' : ''),
        kpi(t('Nicht in der CMDB'), String(live.filter(d => !d.device).length), t('gemeldet, aber nicht verknüpft'), () => setState('unassigned'))),
      h('div', { class: 'alert-filter' }, qSlot, srcSel, locSel,
        h('div', { class: 'seg' }, [['all', t('alle')], ['problem', t('Probleme')], ['crit', t('kritisch')], ['warn', t('Warnung')], ['unknown', t('unbekannt')], ['ok', t('OK')]].map(([v, l]) => h('button', { class: f.state === v ? 'on' : '', onclick: () => { f.state = v; saveF(); paint(); } }, l))),
        h('button', { class: `chip${f.group ? ' on' : ''}`, onclick: () => { f.group = !f.group; saveF(); paintList(); } }, t('nach Standort'))),
      h('div', { class: 'dm-tags' }, h('span', { class: 'muted small' }, t('Merkmale:')),
        TAGS().map(([k, l, fn]) => {
          const v = f.tags?.[k] || '';
          const n = items.filter(fn).length;
          if (!n && !v) return null;
          return h('button', { class: `chip dm-tag${v ? ` ${v}` : ''}`, title: t('Klick: egal → nur → ohne'), onclick: () => { f.tags = { ...(f.tags || {}), [k]: v === '' ? 'only' : v === 'only' ? 'hide' : '' }; saveF(); paint(); } },
            v === 'only' ? icon('mdi-check', '', 'xs') : v === 'hide' ? icon('mdi-minus-circle-outline', '', 'xs') : null, ` ${v === 'only' ? t('nur {0}', l) : v === 'hide' ? t('ohne {0}', l) : l} `, h('span', { class: 'muted' }, String(n)));
        }),
        Object.values(f.tags || {}).some(Boolean) ? h('button', { class: 'link-btn small', onclick: () => { f.tags = {}; saveF(); paint(); } }, t('Merkmale zurücksetzen')) : null),
      listBox));
    paintList();
  }

  function startTimer() {
    clearInterval(timer);
    timer = setInterval(() => { if (container?.isConnected) load(); else clearInterval(timer); }, 30000);
  }
  return {
    render: el => { if (container !== el || !el.childElementCount) el.replaceChildren(h('div', { class: 'ipam-empty muted' }, t('Lade …'))); container = el; load(); startTimer(); },
    reload: load
  };
}
