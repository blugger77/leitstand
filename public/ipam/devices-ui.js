import { t, locale } from './i18n.js';
import { healthDot, monitorSection, bulkSetupDialog } from './monitor-setup.js';

// Geräte: ein Gerät (z. B. „iPhone Benjamin“) mit eindeutigem Namen und einer oder mehreren MACs.
// Seine Adressen tragen den Namen des Geräts; wandert es auf eine neue IP, wird die alte nach der Frist wieder frei.

const KINDS = () => [
  ['', t('–')], ['phone', t('Handy')], ['tablet', t('Tablet')], ['laptop', t('Laptop')], ['pc', t('PC')], ['server', t('Server')], ['vm', t('VM / Container')],
  ['tv', t('TV / Medien')], ['printer', t('Drucker')], ['iot', t('Smart Home / IoT')], ['network', t('Netzwerkgerät')], ['camera', t('Kamera')], ['other', t('Sonstiges')]
];
const KIND_ICON = { phone: 'mdi-cellphone', tablet: 'mdi-tablet', laptop: 'mdi-laptop', pc: 'mdi-desktop-tower-monitor', server: 'mdi-server', vm: 'mdi-cube-outline', tv: 'mdi-television', printer: 'mdi-printer', iot: 'mdi-home-automation', network: 'mdi-router-network', camera: 'mdi-cctv', other: 'mdi-devices' };
// Art: Infrastruktur (Rack, Monitoring, fester Standort) oder Endgerät (Name/DNS folgt der IP)
const INFRA = new Set(['network', 'server', 'vm', 'camera', 'printer']);
const ENDS = new Set(['phone', 'tablet', 'laptop', 'pc', 'tv', 'iot']);
const LIFE = () => ({ active: t('in Betrieb'), stock: t('Lager'), retired: t('ausgemustert') });
const MISSING_DAYS = 7;
const VIEW_KEY = 'leitstand.ipam.inventory';
// Quelle meldet ein verknüpftes Gerät nicht mehr (Frist) – Entscheidung nötig
export const isMissing = d => (d.lifecycle || 'active') === 'active' && !!d.mon_seen && Date.now() - Date.parse(d.mon_seen) > MISSING_DAYS * 864e5;
const FRISTEN = () => [[1, t('1 Stunde')], [6, t('6 Stunden')], [12, t('12 Stunden')], [24, t('24 Stunden')], [48, t('2 Tage')], [168, t('7 Tage')], [720, t('30 Tage')]];
const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
const hexOf = v => String(v || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
// Standorte, die zu einem Mandanten passen: eigene, dazu globale (außer der Mandant ist autark); global nur globale
const locsFor = (model, tid) => [...(model.locations?.values?.() || [])]
  .filter(l => (l.tenant_id ?? null) === (tid ?? null) || ((l.tenant_id ?? null) === null && tid !== null && tid !== undefined && !model.tenantById?.get?.(tid)?.autark))
  .sort((a, b) => a.name.localeCompare(b.name));


export function createDevicesUI(ctx) {
  const { h, api, toast, openModal, confirmDialog, icon, API, field, input, selectEl, ago } = ctx;
  const model = () => ctx.model();
  let container = null;
  let q = '';
  const view = (() => { try { return { art: 'all', retired: false, ...JSON.parse(localStorage.getItem(VIEW_KEY) || '{}') }; } catch { return { art: 'all', retired: false }; } })();
  const saveView = () => { try { localStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch { /* egal */ } };
  let busy = false;
  // Health je Gerät (aus Monitoring: Quellen und Geräte-Tests) – nachgeladen, Liste nur bei Änderung neu zeichnen
  let health = {};
  // Mehrfachauswahl: Überwachung für mehrere Geräte auf einmal einrichten
  const picked = new Set();
  let healthJson = '';
  const loadHealth = async () => {
    let hl; try { hl = await api('GET', `${API}/devmon/health`); } catch { return; }
    const j = JSON.stringify(hl);
    if (j === healthJson) return;
    health = hl; healthJson = j;
    paint();
  };
  // Geräte-Tests eines Geräts (für Rückfragen beim Ausmustern und Löschen)
  const testsOf = async id => { try { return (await api('GET', `${API}/probe-device-tests/${id}`)).linked; } catch { return []; } };
  // Ausmustern: was passiert mit den Geräte-Tests? behalten (ohne Alarme), pausieren oder löschen
  async function askTestsAction(d) {
    const tests = await testsOf(d.id);
    if (!tests.length) return 'keep';
    return new Promise(resolve => {
      let done = false;
      const pick = v => { if (done) return; done = true; resolve(v); m.close(); };
      const m = openModal({ title: t('Gerät ausmustern: {0}', d.name), onClose: () => { if (!done) { done = true; resolve(null); } }, body: h('div', {},
        h('p', {}, t('Mit dem Gerät sind {0} Tests der Probes verknüpft. Was soll mit ihnen passieren?', tests.length)),
        h('ul', { class: 'small' }, tests.map(x => h('li', {}, x.name))),
        h('p', { class: 'muted small' }, t('Behalten: die Messung läuft weiter, erzeugt aber keine Alarme. Pausieren: die Tests bleiben, messen aber nicht mehr. Löschen: die Tests werden entfernt (Rückgängig möglich).'))),
        footer: [h('button', { class: 'btn', onclick: () => pick(null) }, t('Abbrechen')), h('button', { class: 'btn danger', onclick: () => pick('delete') }, t('Tests löschen')),
          h('button', { class: 'btn', onclick: () => pick('pause') }, t('Tests pausieren')), h('button', { class: 'btn primary', onclick: () => pick('keep') }, t('Tests behalten'))] });
    });
  }

  const run = async (fn, okMsg) => {
    try {
      const r = await fn();
      if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg);
      await ctx.reload();
      paint();
      return r;
    } catch (err) { toast(err.message, 'error'); return null; }
  };
  const helpBox = (...kids) => h('div', { class: 'dns-help' }, icon('mdi-information-outline', '', 'sm'), h('div', {}, ...kids));
  const seenOf = a => model().seen.get(`${a.space_id}:${a.family}:${a.address}`)?.last_seen || (a.ping_ok === 1 ? a.ping_at : '') || '';
  const addrsOf = d => [...model().addrs.values()].filter(a => a.device_id === d.id).sort((x, y) => (seenOf(y) > seenOf(x) ? 1 : -1));
  const spaces = () => model().spaces.filter(sp => !sp.is_template && ctx.spaceVisible(sp.id));

  // ---------- Dialog ----------

  function deviceDialog(d = null, preset = {}) {
    // nur Bereiche, in denen man schreiben darf (beim Bearbeiten bleibt der eigene)
    const sps = spaces().filter(sp => ctx.canWriteSpace(sp.id) || sp.id === d?.space_id);
    const name = input(d?.name ?? preset.name ?? '', { placeholder: t('z. B. iPhone Benjamin') });
    const space = selectEl(sps.map(sp => [String(sp.id), sp.name]), String(d?.space_id ?? preset.space_id ?? sps[0]?.id ?? ''));
    const kind = selectEl(KINDS(), d?.kind ?? preset.kind ?? '');
    const owner = input(d?.owner ?? '', { placeholder: t('z. B. Benjamin') });
    const desc = input(d?.description ?? '');
    const macs = h('textarea', { rows: 3, class: 'mono', placeholder: 'aa:bb:cc:dd:ee:ff' }, (d?.macs ?? preset.macs ?? []).join('\n'));
    const dyn = h('input', { type: 'checkbox', checked: d ? d.dynamic_dns : true });
    // Standort, Hersteller, Modell, Seriennummer: gleicher Stammsatz für Rack-Doku und Monitoring
    // Standorte passend zum Mandanten des gewählten Bereichs; wechselt der Bereich, wechselt die Auswahl mit
    const tenantOfSpace = id => model().spaces.find(sp => sp.id === Number(id))?.tenant_id ?? null;
    const loc = selectEl([], '');
    const fillLoc = keep => {
      const list = locsFor(model(), tenantOfSpace(space.value));
      loc.replaceChildren(...[['', t('– aus Rack bzw. Quelle –')], ...list.map(l => [String(l.id), l.code ? `${l.name} (${l.code})` : l.name])].map(([v, l]) => h('option', { value: v }, l)));
      loc.value = list.some(l => String(l.id) === String(keep)) ? String(keep) : '';
    };
    fillLoc(d?.location_id ?? preset.location_id ?? '');
    space.addEventListener('change', () => fillLoc(loc.value));
    const vendor = input(d?.vendor ?? '', { placeholder: t('z. B. Ubiquiti') });
    const mdl = input(d?.model ?? '', { placeholder: t('z. B. Pro Max 16 PoE') });
    const serial = input(d?.serial ?? '');
    const life = selectEl(Object.entries(LIFE()), d?.lifecycle || 'active');
    const err = h('div', { class: 'kv-error' });
    const save = async () => {
      const body = { name: name.value.trim(), space_id: Number(space.value), kind: kind.value, owner: owner.value, description: desc.value, macs: macs.value, dynamic_dns: dyn.checked,
        location_id: loc.value ? Number(loc.value) : null, vendor: vendor.value, model: mdl.value, serial: serial.value, lifecycle: life.value };
      if (preset.address_ids) body.address_ids = preset.address_ids;
      if (d && body.lifecycle === 'retired' && (d.lifecycle || 'active') !== 'retired') {
        const act = await askTestsAction(d);
        if (!act) return;
        body.tests_action = act;
      }
      try {
        if (d) await api('PUT', `${API}/devices/${d.id}`, body);
        else await api('POST', `${API}/devices`, body);
        m.close();
        toast(d ? t('Gerät gespeichert') : t('Gerät „{0}“ angelegt', body.name));
        await ctx.reload();
        paint();
      } catch (e) { put(err, e.message); }
    };
    const m = openModal({
      title: d ? t('Gerät bearbeiten') : t('Gerät anlegen'),
      body: h('div', { class: 'dns-form' },
        h('div', { class: 'ipam-two' }, field(t('Name'), name, t('wird der Hostname (und DNS-Name) aller Adressen des Geräts – eindeutig im Bereich')), sps.length > 1 ? field(t('Bereich'), space) : h('div', {})),
        h('div', { class: 'ipam-two' }, field(t('Art'), kind), field(t('Besitzer'), owner)),
        field(t('Beschreibung'), desc),
        h('div', { class: 'ipam-two' }, field(t('Standort'), loc, t('leer: vom Rack, in dem das Gerät eingebaut ist, sonst von der Monitoring-Quelle')), field(t('Seriennummer'), serial)),
        h('div', { class: 'ipam-two' }, field(t('Hersteller'), vendor), field(t('Modell'), mdl)),
        field(t('Status'), life, t('Lager und ausgemustert: keine Alarme – auch die Geräte-Tests der Probes melden dann nichts. Ausmustern markiert auch den Rack-Einbau als ausgemustert.')),
        field(t('MAC-Adressen'), macs, t('eine je Zeile – z. B. eine je WLAN. Handys: „Private WLAN-Adresse“ für die eigenen WLANs auf „Fest“ stellen, sonst wechselt die MAC.')),
        h('label', { class: 'check-row' }, dyn, h('span', {}, t('DNS folgt der aktuellen IP'), h('div', { class: 'muted small' }, t('Ohne feste IP: der DNS-Name zeigt immer auf die Adresse, unter der das Gerät zuletzt gesehen wurde.')))),
        // Überwachung: Geräte-Tests der Probes (erst nach dem Anlegen)
        d ? h('div', { class: 'dev-mon-box' }, h('div', { class: 'section-title' }, t('Überwachung')),
          h('p', { class: 'muted small' }, t('Tests der Probes, die zu diesem Gerät gehören. Sie laufen auf der Probe am Standort und bestimmen zusammen mit UniFi bzw. Proxmox den Gesundheitszustand.')),
          monitorSection(ctx, d.id, loadHealth)) : null,
        err),
      footer: [h('button', { class: 'btn', onclick: () => m.close() }, t('Abbrechen')), h('button', { class: 'btn primary', onclick: save }, t('Speichern'))]
    });
    setTimeout(() => name.focus(), 50);
  }

  // Mehrere Geräte gemeinsam bearbeiten – wie bei den Tests: unterschiedliche Werte rot („mehrere Werte“),
  // jede Änderung lässt sich je Feld zurücksetzen; gespeichert wird in einem Rückgängig-Schritt
  function bulkEditDialog(list) {
    const MULTI = '\u0000multi';
    const tids = [...new Set(list.map(d => model().spaces.find(sp => sp.id === d.space_id)?.tenant_id ?? null))];
    // nur Standorte, die zu allen gewählten Geräten passen
    const locIds = tids.map(tid => new Set(locsFor(model(), tid).map(l => l.id)));
    const locs = locsFor(model(), tids[0]).filter(l => locIds.every(set => set.has(l.id)));
    const F = [
      { k: 'location_id', label: t('Standort'), type: 'enum', opts: [['', t('– aus Rack bzw. Quelle –')], ...locs.map(l => [String(l.id), l.code ? `${l.name} (${l.code})` : l.name])], get: d => (d.location_id ? String(d.location_id) : ''), out: v => (v ? Number(v) : null) },
      { k: 'kind', label: t('Art'), type: 'enum', opts: KINDS(), get: d => d.kind || '' },
      { k: 'lifecycle', label: t('Status'), type: 'enum', opts: Object.entries(LIFE()), get: d => d.lifecycle || 'active' },
      { k: 'owner', label: t('Besitzer'), type: 'text', get: d => d.owner || '' },
      { k: 'description', label: t('Beschreibung'), type: 'text', get: d => d.description || '' },
      { k: 'vendor', label: t('Hersteller'), type: 'text', get: d => d.vendor || '' },
      { k: 'model', label: t('Modell'), type: 'text', get: d => d.model || '' },
      { k: 'dynamic_dns', label: t('DNS folgt der aktuellen IP'), type: 'enum', opts: [['1', t('ja')], ['0', t('nein')]], get: d => (d.dynamic_dns ? '1' : '0'), out: v => v === '1' }
    ];
    const edits = new Map();
    const txt = (f, v) => (f.type === 'enum' ? (f.opts.find(([o]) => o === v)?.[1] ?? v) || '–' : v || '–');
    const countEl = h('span', { class: 'small' });
    const saveBtn = h('button', { class: 'btn primary', onclick: () => save() }, t('Übernehmen …'));
    const paintCount = () => { countEl.textContent = edits.size ? t('{0} Felder geändert – gilt für alle {1} Geräte', edits.size, list.length) : t('Noch nichts geändert'); saveBtn.disabled = !edits.size; };
    const row = f => {
      const vals = list.map(f.get);
      const first = vals[0];
      const multi = vals.some(v => v !== first);
      // aktueller Wert nicht in der Auswahl (z. B. Standort eines anderen Mandanten): als eigener Eintrag zeigen
      const opts = f.type === 'enum' && !multi && !f.opts.some(([o]) => o === first) ? [...f.opts, [first, model().locations?.get?.(Number(first))?.name || first]] : f.opts;
      const ctl = f.type === 'enum' ? selectEl([...(multi ? [[MULTI, t('mehrere Werte')]] : []), ...opts], multi ? MULTI : first)
        : input(multi ? '' : first, { placeholder: multi ? t('mehrere Werte') : '' });
      const revert = h('button', { class: 'btn small-btn probe-bulk-revert', title: multi ? t('zurücksetzen – jedes Gerät behält seinen eigenen Wert') : t('zurücksetzen auf den bisherigen Wert'), onclick: () => { edits.delete(f.k); paintRow(); paintCount(); } }, icon('mdi-undo-variant', '', 'xs'), ` ${t('Zurücksetzen')}`);
      const info = h('div', { class: 'probe-bulk-info small' });
      const tr = h('div', { class: 'probe-bulk-row' }, h('label', { class: 'probe-bulk-label' }, f.label), h('div', {}, h('div', { class: 'probe-bulk-line' }, ctl, revert), info));
      ctl.addEventListener(f.type === 'enum' ? 'change' : 'input', () => {
        if (ctl.value === MULTI || (!multi && ctl.value === first && f.type === 'enum')) edits.delete(f.k); else edits.set(f.k, ctl.value);
        paintRow(); paintCount();
      });
      const paintRow = () => {
        const ed = edits.has(f.k);
        tr.classList.toggle('multi', multi && !ed);
        tr.classList.toggle('edited', ed);
        revert.hidden = !ed;
        if (!ed) ctl.value = multi ? (f.type === 'enum' ? MULTI : '') : first;
        const groups = new Map();
        list.forEach((d, i) => (groups.get(vals[i]) || groups.set(vals[i], []).get(vals[i])).push(d.name));
        put(info, multi ? [h('span', { class: ed ? 'muted' : 'probe-bulk-multi' }, ed ? t('vorher mehrere Werte: ') : t('mehrere Werte: ')),
          ...[...groups.entries()].map(([v, names], i) => h('span', { class: 'probe-bulk-val', title: names.join(', ') }, i ? ' · ' : '', txt(f, v), h('span', { class: 'muted' }, ` (${names.length})`)))]
          : ed ? h('span', { class: 'muted' }, t('vorher: {0}', txt(f, first))) : null);
      };
      paintRow();
      return tr;
    };
    const nMulti = F.filter(f => list.some(d => f.get(d) !== f.get(list[0]))).length;
    const err = h('div', { class: 'kv-error' });
    const m = openModal({
      title: t('{0} Geräte gemeinsam bearbeiten', list.length),
      wide: true,
      body: h('div', { class: 'dns-form probe-bulk' },
        h('div', { class: 'muted small' }, nMulti ? t('{0} Felder haben unterschiedliche Werte (rot) – unverändert lassen, dann behält jedes Gerät seinen Wert.', nMulti) : t('Alle Felder sind gleich.')),
        h('div', { class: 'probe-bulk-names small' }, list.map(d => h('span', { class: 'chip tiny' }, d.name))),
        ...F.map(row),
        tids.length > 1 ? h('div', { class: 'muted small' }, t('Die Geräte gehören zu verschiedenen Mandanten – angeboten werden nur Standorte, die zu allen passen.')) : null,
        h('div', { class: 'muted small probe-bulk-foot' }, t('Nicht gemeinsam bearbeitbar: Name, Bereich, MAC-Adressen und Seriennummer. Beim Ausmustern laufen die Geräte-Tests weiter (einzeln lassen sie sich pausieren oder löschen).')),
        err),
      footer: [countEl, h('span', { class: 'tb-space' }), h('button', { class: 'btn', onclick: () => m.close() }, t('Abbrechen')), saveBtn]
    });
    paintCount();
    async function save() {
      const ch = [...edits.entries()];
      const byK = Object.fromEntries(F.map(f => [f.k, f]));
      const ok = await confirmDialog({ title: t('Geräte gemeinsam ändern'), confirmText: t('Übernehmen'), danger: false, message: t('{0} Felder bei {1} Geräten ändern: {2}? (Rückgängig möglich)', ch.length, list.length, ch.map(([k, v]) => `${byK[k].label} → ${txt(byK[k], v)}`).join(', ')) });
      if (!ok) return;
      try {
        await api('POST', `${API}/devices/bulk`, { ids: list.map(d => d.id), changes: Object.fromEntries(ch.map(([k, v]) => [k, byK[k].out ? byK[k].out(v) : v])) });
        m.close();
        toast(t('{0} Geräte geändert', list.length));
        picked.clear();
        await ctx.reload();
        paint();
      } catch (e) { put(err, e.message); }
    }
  }

  async function removeDevice(d) {
    const n = (await testsOf(d.id)).length;
    const msg = t('Gerät „{0}“ löschen? Die Adressen bleiben mit ihrem Namen bestehen, gehören dann aber zu keinem Gerät mehr. (Rückgängig möglich)', d.name);
    if (!await confirmDialog({ title: t('Gerät löschen'), danger: true, confirmText: t('Löschen'), message: n ? `${msg} ${t('{0} Tests der Probes laufen ohne Gerät als Dienst-Tests weiter.', n)}` : msg })) return;
    await run(() => api('DELETE', `${API}/devices/${d.id}`), t('Gerät „{0}“ gelöscht', d.name));
  }

  // ---------- Ansicht ----------

  function paint() {
    if (!container?.isConnected) return;
    const m = model();
    const focusId = ctx.focus?.();
    const all = m.devices.filter(d => ctx.spaceVisible(d.space_id));
    const artOk = d => view.art === 'all' || (view.art === 'infra' ? INFRA.has(d.kind) : ENDS.has(d.kind));
    const devices = all.filter(d => artOk(d) && (view.retired || (d.lifecycle || 'active') !== 'retired'));
    const needle = q.trim().toLowerCase();
    const shown = devices.filter(d => !needle || [d.name, d.owner, d.description, d.model, d.serial, ...d.macs, ...addrsOf(d).map(a => a.address)].join(' ').toLowerCase().includes(needle));
    const missing = all.filter(isMissing);
    const setLife = async (d, lifecycle, msg) => {
      const body = { lifecycle };
      if (lifecycle === 'retired') { const act = await askTestsAction(d); if (!act) return; body.tests_action = act; }
      run(() => api('PUT', `${API}/devices/${d.id}`, body), msg);
    };
    const missBox = missing.length ? h('details', { class: 'dhcp-howto dev-sugs dev-missing', open: true },
      h('summary', {}, t('Nicht mehr gemeldet ({0}) – bitte entscheiden', missing.length)),
      h('p', { class: 'muted small' }, t('Diese Geräte sind mit einer Monitoring-Quelle verknüpft, werden aber seit mehr als {0} Tagen nicht mehr gemeldet (z. B. aus UniFi entfernt). Nichts wird automatisch gelöscht.', MISSING_DAYS)),
      ...missing.map(d => {
        const w = ctx.canWriteSpace(d.space_id);
        return h('div', { class: 'dev-sug' }, icon('mdi-help-rhombus-outline', '', 'sm'),
          h('span', {}, h('strong', {}, d.name), h('span', { class: 'muted small' }, ` · ${t('zuletzt {0} von {1}', ago(d.mon_seen), d.mon_src || '–')}`)), h('span', { class: 'tb-space' }),
          w ? h('button', { class: 'btn small-btn', onclick: () => setLife(d, 'retired', t('„{0}“ ausgemustert', d.name)) }, t('Ausmustern')) : null,
          w ? h('button', { class: 'btn small-btn', onclick: () => setLife(d, 'stock', t('„{0}“ ins Lager', d.name)) }, t('Ins Lager')) : null,
          w ? h('button', { class: 'btn small-btn', onclick: () => run(() => api('POST', `${API}/devices/${d.id}/keep`), t('Wird behalten')) }, t('Behalten')) : null,
          w ? h('button', { class: 'btn small-btn danger', onclick: () => removeDevice(d) }, t('Löschen …')) : null);
      })) : null;
    const artSeg = h('div', { class: 'seg' }, [['infra', t('Infrastruktur')], ['ends', t('Endgeräte')], ['all', t('Alle')]].map(([v, l]) => h('button', { class: view.art === v ? 'on' : '', onclick: () => { view.art = v; saveView(); paint(); } }, l)));
    const retChip = h('button', { class: `chip${view.retired ? ' on' : ''}`, onclick: () => { view.retired = !view.retired; saveView(); paint(); } }, t('ausgemusterte zeigen'));
    const search = input(q, { type: 'search', class: 'dns-search', placeholder: t('Name, MAC, IP, Besitzer …') });
    let deb = null;
    search.addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(() => { q = search.value; paint(); search.focus(); }, 250); });
    const sugBox = h('div', {});
    const cleanBox = h('div', {});
    const canAny = spaces().some(sp => ctx.canWriteSpace(sp.id));
    const wrap = h('div', { class: 'ipam-detail full dev-view' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-devices', '', 'sm'), h('span', { class: 'dt-net' }, t('CMDB')), h('span', { class: 'dt-name' }, t('{0} Geräte', devices.length))),
        h('div', { class: 'net-chips' }, canAny ? h('button', { class: 'btn small-btn primary', onclick: () => deviceDialog() }, t('Gerät anlegen …')) : null)),
      helpBox(h('p', {}, t('Die CMDB (Configuration Management Database) ist der Stammsatz je Gerät – Infrastruktur (Switch, Server, VM …) wie Endgeräte (Handy, Laptop …). Rack-Einbau und Monitoring verknüpfen sich mit diesem Eintrag; Monitoring funktioniert aber auch ohne.')), h('p', {}, t('Ein Gerät hat einen Namen und eine oder mehrere MACs. Seine Adressen tragen diesen Namen – egal in welchem Netz. Taucht eine MAC des Geräts unter einer neuen IP auf, bekommt die neue Adresse den Namen automatisch, und die alte (dynamische) wird nach der Frist wieder frei. Reservierungen bleiben immer.'))),
      missBox, sugBox, cleanBox,
      h('div', { class: 'ipam-tabbar dns-filterbar' }, search, artSeg, retChip, h('span', { class: 'tb-space' }), h('span', { class: 'muted small' }, t('{0} von {1}', shown.length, all.length))),
      picked.size ? h('div', { class: 'bulk-bar' },
        h('span', { class: 'bulk-count' }, t('{0} ausgewählt', picked.size)),
        h('span', { class: 'muted small bulk-hint' }, t('Gemeinsam bearbeiten (z. B. Standort, Art, Status) oder die Überwachung für alle markierten Geräte mit einem Geräteprofil einrichten.')),
        h('span', { class: 'tb-space' }),
        h('button', { class: 'btn small-btn', onclick: () => bulkEditDialog([...picked].map(id => devices.find(x => x.id === id)).filter(Boolean)) }, icon('mdi-pencil-outline', '', 'sm'), ` ${t('Bearbeiten …')}`),
        h('button', { class: 'btn small-btn primary', onclick: () => bulkSetupDialog(ctx, [...picked].map(id => devices.find(x => x.id === id)).filter(Boolean), () => { picked.clear(); loadHealth(); paint(); }) }, t('Überwachung einrichten …')),
        h('button', { class: 'icon-btn', title: t('Auswahl aufheben'), onclick: () => { picked.clear(); paint(); } }, icon('mdi-close', '', 'sm'))) : null,
      shown.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table dev-table' },
        h('thead', {}, h('tr', {}, h('th', { class: 'pick' }, h('input', { type: 'checkbox', title: t('Alle angezeigten auswählen'), checked: shown.length > 0 && shown.filter(d => ctx.canWriteSpace(d.space_id)).every(d => picked.has(d.id)),
          onchange: e => { shown.filter(d => ctx.canWriteSpace(d.space_id)).forEach(d => (e.target.checked ? picked.add(d.id) : picked.delete(d.id))); paint(); } })),
          ...[t('Gerät'), t('MAC-Adressen'), t('Adressen'), t('Zuletzt gesehen'), t('DNS'), ''].map(x => h('th', {}, x)))),
        h('tbody', {}, shown.map(d => {
          const as = addrsOf(d);
          const last = as.map(seenOf).filter(Boolean).sort().pop() || '';
          const w = ctx.canWriteSpace(d.space_id);
          return h('tr', { class: `row${focusId === d.id ? ' dev-focus' : ''}${picked.has(d.id) ? ' picked' : ''}`, dataset: { dev: d.id } },
            h('td', { class: 'pick', onclick: e => e.stopPropagation() }, h('input', { type: 'checkbox', checked: picked.has(d.id), disabled: !w, onchange: e => { if (e.target.checked) picked.add(d.id); else picked.delete(d.id); paint(); } })),
            h('td', {}, h('div', { class: 'dev-name' }, health[d.id] || INFRA.has(d.kind) ? healthDot(h, health[d.id] || null, ago) : null, icon(KIND_ICON[d.kind] || 'mdi-devices', '', 'sm'), h('span', {}, d.name),
              (d.lifecycle || 'active') !== 'active' ? h('span', { class: `chip tiny${d.lifecycle === 'retired' ? '' : ' warn'}` }, LIFE()[d.lifecycle]) : null,
              d.mon_src ? h('span', { class: 'chip tiny', title: t('Vom Monitoring gemeldet: {0}', d.mon_src) }, icon('mdi-pulse', '', 'xs'), ` ${d.mon_src}`) : null,
              isMissing(d) ? h('span', { class: 'chip tiny warn' }, t('nicht mehr gemeldet')) : null),
              h('div', { class: 'muted small' }, [KINDS().find(k => k[0] === d.kind)?.[1], [d.vendor, d.model].filter(Boolean).join(' '), d.location_id ? m.locations?.get?.(d.location_id)?.name : '', d.owner, m.spaces.length > 1 ? m.spaceById.get(d.space_id)?.name : ''].filter(x => x && x !== '–').join(' · '))),
            h('td', { class: 'mono small' }, d.macs.length ? d.macs.map(mac => h('div', {}, mac, ' ', h('span', { class: 'muted' }, ctx.vendorText(mac)))) : h('span', { class: 'muted' }, t('keine'))),
            h('td', {}, as.length ? as.map(a => h('div', { class: 'dev-addr' },
              h('button', { class: 'link-btn mono', onclick: () => ctx.openAddress(a.id), title: t('Im IPAM zeigen') }, a.address),
              a.dhcp_res ? h('span', { class: 'chip tiny', title: t('DHCP-Reservierung – feste IP, wird nie bereinigt') }, t('fest')) : h('span', { class: 'chip tiny muted', title: t('Dynamisch – wird nach der Frist frei, wenn das Gerät woanders gesehen wird') }, t('dynamisch')),
              seenOf(a) ? h('span', { class: 'muted small' }, ago(seenOf(a))) : null)) : h('span', { class: 'muted small' }, t('noch keine'))),
            h('td', { class: 'small nowrap' }, last ? ago(last) : '–'),
            h('td', { class: 'small' }, d.dynamic_dns ? t('folgt der IP') : t('nur feste Adressen')),
            h('td', { class: 'nowrap' }, w ? h('button', { class: 'link-btn small', onclick: () => deviceDialog(d) }, t('Bearbeiten')) : null,
              w ? h('button', { class: 'link-btn small danger-text', onclick: () => removeDevice(d) }, t('Löschen')) : null));
        }))))
        : h('div', { class: 'ipam-empty muted' }, devices.length ? t('Nichts gefunden.') : t('Noch keine Geräte – unten aus den Vorschlägen anlegen, im IPAM Adressen markieren und „Zu Gerät …“ wählen, oder „Gerät anlegen …“.')));
    put(container, wrap);
    if (focusId) setTimeout(() => wrap.querySelector(`tr[data-dev="${focusId}"]`)?.scrollIntoView({ block: 'center' }), 50);
    loadHealth();
    cachedDraw('sugs', `${API}/devices/suggestions`, sugBox, drawSuggestions);
    cachedDraw('clean', `${API}/devices/cleanup`, cleanBox, drawCleanup);
  }

  // Nachgeladene Kästen: sofort mit dem letzten Stand zeichnen, nur neu zeichnen, wenn sich etwas geändert hat
  // (sonst springt beim automatischen Aktualisieren alles darunter auf und ab)
  const lastData = {};
  async function cachedDraw(key, url, box, draw) {
    const prev = lastData[key];
    if (prev) draw(box, prev.data);
    let data;
    try { data = await api('GET', url); } catch { return; }
    const json = JSON.stringify(data);
    lastData[key] = { json, data };
    if (prev && prev.json === json) return;
    if (!box.isConnected) return;
    put(box);
    draw(box, data);
  }

  // Adressen als Links: Klick zeigt sie im IPAM (Netz, Reiter Adressen)
  const ipLinks = addrs => addrs.flatMap((a, i) => [i ? ', ' : '',
    h('button', { class: 'link-btn mono', title: t('Im IPAM zeigen'), onclick: () => ctx.openAddress(a.id) }, a.address), a.hostname ? ` (${a.hostname})` : '']);
  // Vorschläge: gleiche Namen/MAC an mehreren Adressen → zusammenfassen; MAC gehört schon zu einem Gerät → zuordnen
  function drawSuggestions(box, list) {
    // nur Bereiche des gewählten Mandanten
    list = list.filter(sg => ctx.spaceVisible(sg.space_id ?? model().deviceById.get(sg.device_id)?.space_id));
    if (!list.length) return;
    const rows = list.slice(0, 30).map(sg => {
      const w = ctx.canWriteSpace(sg.space_id ?? model().deviceById.get(sg.device_id)?.space_id);
      if (sg.kind === 'link') {
        return h('div', { class: 'dev-sug' }, icon('mdi-link-variant', '', 'sm'),
          h('span', {}, ...ipLinks(sg.addresses), ': ', t('MAC gehört zum Gerät „{0}“', sg.device)),
          w ? h('button', { class: 'btn small-btn', onclick: () => run(() => api('POST', `${API}/devices/from-addresses`, { device_id: sg.device_id, address_ids: sg.addresses.map(a => a.id) }), t('Zugeordnet')) }, t('Zuordnen')) : null);
      }
      // Adressen ohne Netz (z. B. Netz entfernt): markieren und zum Aufräumen anbieten
      const orphans = sg.addresses.filter(a => ctx.hasNet && !ctx.hasNet(a.id));
      return h('div', { class: 'dev-sug' }, icon('mdi-merge', '', 'sm'),
        h('span', {}, sg.by === 'name' ? t('{0} Adressen heißen „{1}“:', sg.addresses.length, sg.name) : t('{0} Adressen mit derselben MAC:', sg.addresses.length), ' ', ...ipLinks(sg.addresses),
          orphans.length ? h('span', { class: 'chip tiny warn', title: t('Liegt in keinem Netz mehr – vermutlich ist das Netz entfernt worden') }, t('{0} ohne Netz', orphans.map(a => a.address).join(', '))) : null),
        orphans.length ? h('button', { class: 'btn small-btn', onclick: () => ctx.orphanDialog() }, t('Adressen ohne Netz …')) : null,
        w ? h('button', { class: 'btn small-btn', onclick: () => deviceDialog(null, { name: sg.name, space_id: sg.space_id, address_ids: sg.addresses.map(a => a.id) }) }, t('Zu einem Gerät …')) : null);
    });
    put(box, h('details', { class: 'dhcp-howto dev-sugs', open: true }, h('summary', {}, t('Vorschläge ({0})', list.length)), ...rows,
      list.length > 30 ? h('div', { class: 'muted small' }, t('… und {0} weitere', list.length - 30)) : null));
  }

  // Bereinigung je Bereich (jeder Mandant hat seine eigene Frist): Frist und was als Nächstes frei wird
  function drawCleanup(box, plans) {
    const m = model();
    // Bereiche des gewählten Mandanten, in denen es Geräte gibt oder etwas fällig ist
    plans = plans.filter(p => ctx.spaceVisible(p.space_id) && (p.items.length || m.devices.some(d => d.space_id === p.space_id)));
    if (!plans.length) return;
    const many = plans.length > 1;
    put(box, h('div', { class: 'dev-cleans' }, plans.map(p => {
      const w = ctx.canWriteSpace(p.space_id);
      const en = h('input', { type: 'checkbox', checked: p.cfg.enabled, disabled: !w });
      const hrs = selectEl(FRISTEN().map(([v, l]) => [String(v), l]), String(p.cfg.hours));
      hrs.disabled = !w;
      const save = () => run(() => api('PUT', `${API}/devices/cleanup/${p.space_id}`, { enabled: en.checked, hours: Number(hrs.value) }), t('Gespeichert'));
      en.addEventListener('change', save);
      hrs.addEventListener('change', save);
      return h('div', { class: 'dev-clean' },
        many ? h('span', { class: 'chip tiny' }, m.spaceById.get(p.space_id)?.name || `#${p.space_id}`) : null,
        h('label', { class: 'check-row' }, en, h('span', {}, t('Alte Adressen automatisch freigeben'))),
        h('span', { class: 'muted small' }, t('wenn das Gerät seit')), hrs, h('span', { class: 'muted small' }, t('nicht mehr dort, aber woanders gesehen wurde')),
        h('span', { class: 'tb-space' }),
        p.items.length ? h('span', { class: 'chip tiny warn', title: p.items.map(x => `${x.address} (${x.hostname || '–'}) → ${x.now}`).join('\n') }, t('{0} jetzt fällig', p.items.length)) : h('span', { class: 'muted small' }, t('nichts fällig')),
        w && p.items.length ? h('button', { class: 'btn small-btn', onclick: () => run(() => api('POST', `${API}/devices/cleanup/${p.space_id}`), r => t('{0} alte Adressen freigegeben', r.freed)) }, t('Jetzt bereinigen')) : null);
    })));
  }

  return {
    render: el => { container = el; paint(); },
    isBusy: () => busy || !!container?.querySelector('.dev-view input:focus'),
    deviceDialog
  };
}
