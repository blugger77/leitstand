import { t, locale } from './i18n.js';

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
    // direkte Überwachung (Ping vom Leitstand-Server) – für Geräte, die keine Quelle (UniFi, Proxmox) meldet
    const mon = d?.monitor || null;
    const monOn = h('input', { type: 'checkbox', checked: !!mon });
    const monTarget = input(mon?.target || '', { class: 'mono', placeholder: t('leer = erste Adresse des Geräts') });
    const monEvery = selectEl([['1', t('jede Minute')], ['2', t('alle 2 Minuten')], ['5', t('alle 5 Minuten')], ['10', t('alle 10 Minuten')], ['30', t('alle 30 Minuten')], ['60', t('stündlich')]], String(mon?.every || 2));
    const monAl = h('input', { type: 'checkbox', checked: mon ? mon.alarms !== false : true });
    const monBox = h('div', { class: 'dev-mon', hidden: !mon }, h('div', { class: 'ipam-two' }, field(t('Ziel'), monTarget), field(t('Prüfen'), monEvery)),
      h('label', { class: 'check-row' }, monAl, h('span', {}, t('Alarm, wenn das Gerät nicht antwortet'))));
    monOn.addEventListener('change', () => { monBox.hidden = !monOn.checked; });
    const err = h('div', { class: 'kv-error' });
    const save = async () => {
      const body = { name: name.value.trim(), space_id: Number(space.value), kind: kind.value, owner: owner.value, description: desc.value, macs: macs.value, dynamic_dns: dyn.checked,
        location_id: loc.value ? Number(loc.value) : null, vendor: vendor.value, model: mdl.value, serial: serial.value, lifecycle: life.value,
        monitor: monOn.checked ? { method: 'ping', target: monTarget.value.trim(), every: Number(monEvery.value), alarms: monAl.checked } : null };
      if (preset.address_ids) body.address_ids = preset.address_ids;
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
        field(t('Status'), life, t('Lager und ausgemustert: keine Alarme. Ausmustern markiert auch den Rack-Einbau als ausgemustert.')),
        h('label', { class: 'check-row' }, monOn, h('span', {}, t('Direkt überwachen (Ping)'), h('div', { class: 'muted small' }, t('Für Geräte, die keine Quelle wie UniFi oder Proxmox meldet – z. B. NAS, Drucker, Firewall. Der Leitstand-Server pingt; das Gerät erscheint unter Monitoring › Geräte als Quelle „Direkt“.')))),
        monBox,
        field(t('MAC-Adressen'), macs, t('eine je Zeile – z. B. eine je WLAN. Handys: „Private WLAN-Adresse“ für die eigenen WLANs auf „Fest“ stellen, sonst wechselt die MAC.')),
        h('label', { class: 'check-row' }, dyn, h('span', {}, t('DNS folgt der aktuellen IP'), h('div', { class: 'muted small' }, t('Ohne feste IP: der DNS-Name zeigt immer auf die Adresse, unter der das Gerät zuletzt gesehen wurde.')))),
        err),
      footer: [h('button', { class: 'btn', onclick: () => m.close() }, t('Abbrechen')), h('button', { class: 'btn primary', onclick: save }, t('Speichern'))]
    });
    setTimeout(() => name.focus(), 50);
  }

  async function removeDevice(d) {
    if (!await confirmDialog({ title: t('Gerät löschen'), danger: true, confirmText: t('Löschen'), message: t('Gerät „{0}“ löschen? Die Adressen bleiben mit ihrem Namen bestehen, gehören dann aber zu keinem Gerät mehr. (Rückgängig möglich)', d.name) })) return;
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
    const setLife = (d, lifecycle, msg) => run(() => api('PUT', `${API}/devices/${d.id}`, { lifecycle }), msg);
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
        h('div', { class: 'ipam-dtitle' }, icon('mdi-devices', '', 'sm'), h('span', { class: 'dt-net' }, t('Inventar')), h('span', { class: 'dt-name' }, t('{0} Geräte', devices.length))),
        h('div', { class: 'net-chips' }, canAny ? h('button', { class: 'btn small-btn primary', onclick: () => deviceDialog() }, t('Gerät anlegen …')) : null)),
      helpBox(h('p', {}, t('Das Inventar ist der Stammsatz je Gerät – Infrastruktur (Switch, Server, VM …) wie Endgeräte (Handy, Laptop …). Rack-Einbau und Monitoring verknüpfen sich mit diesem Eintrag; Monitoring funktioniert aber auch ohne.')), h('p', {}, t('Ein Gerät hat einen Namen und eine oder mehrere MACs. Seine Adressen tragen diesen Namen – egal in welchem Netz. Taucht eine MAC des Geräts unter einer neuen IP auf, bekommt die neue Adresse den Namen automatisch, und die alte (dynamische) wird nach der Frist wieder frei. Reservierungen bleiben immer.'))),
      missBox, sugBox, cleanBox,
      h('div', { class: 'ipam-tabbar dns-filterbar' }, search, artSeg, retChip, h('span', { class: 'tb-space' }), h('span', { class: 'muted small' }, t('{0} von {1}', shown.length, all.length))),
      shown.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table dev-table' },
        h('thead', {}, h('tr', {}, ...[t('Gerät'), t('MAC-Adressen'), t('Adressen'), t('Zuletzt gesehen'), t('DNS'), ''].map(x => h('th', {}, x)))),
        h('tbody', {}, shown.map(d => {
          const as = addrsOf(d);
          const last = as.map(seenOf).filter(Boolean).sort().pop() || '';
          const w = ctx.canWriteSpace(d.space_id);
          return h('tr', { class: `row${focusId === d.id ? ' dev-focus' : ''}`, dataset: { dev: d.id } },
            h('td', {}, h('div', { class: 'dev-name' }, icon(KIND_ICON[d.kind] || 'mdi-devices', '', 'sm'), h('span', {}, d.name),
              (d.lifecycle || 'active') !== 'active' ? h('span', { class: `chip tiny${d.lifecycle === 'retired' ? '' : ' warn'}` }, LIFE()[d.lifecycle]) : null,
              d.monitor ? h('span', { class: 'chip tiny', title: t('Direkt überwacht (Ping {0})', d.monitor.target || t('erste Adresse')) }, icon('mdi-pulse', '', 'xs'), ` ${t('Direkt')}`) : null,
              d.mon_src && !d.monitor ? h('span', { class: 'chip tiny', title: t('Vom Monitoring gemeldet: {0}', d.mon_src) }, icon('mdi-pulse', '', 'xs'), ` ${d.mon_src}`) : null,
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
