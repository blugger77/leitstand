import { t } from './i18n.js';
import { zf, zAbbr } from './tz.js';

// VLAN- und ASN-Verwaltung im Netzplan.
// Bekommt die gemeinsamen Bausteine von ipam.js (Tabelle, Dialoge, Aktionen), damit alles gleich aussieht und
// sich gleich bedient (direkt bearbeiten, Mehrfachauswahl, Strg+C/V, Rückgängig).

const VLAN_KEY = 'leitstand.ipam.vlangroup';
const ASN_VIEW_KEY = 'leitstand.ipam.asnview';

// Art einer AS-Nummer (RFC 6996, 5398, 7300)
export function asnType(asn) {
  if (asn === 0 || asn === 23456 || asn === 65535 || asn === 4294967295 || (asn >= 65552 && asn <= 131071)) return { id: 'reserved', label: t('Reserviert') };
  if ((asn >= 64496 && asn <= 64511) || (asn >= 65536 && asn <= 65551)) return { id: 'doc', label: t('Dokumentation') };
  if ((asn >= 64512 && asn <= 65534) || (asn >= 4200000000 && asn <= 4294967294)) return { id: 'private', label: t('Privat') };
  return { id: 'public', label: t('Öffentlich') };
}

const asdot = asn => (asn > 65535 ? `${Math.floor(asn / 65536)}.${asn % 65536}` : null);

export function createRegistryUI(ctx) {
  const { h, api, toast, openModal, confirmDialog, icon, copyText, API, REG_STATUS, REG_STATUS_CLASS,
    act, gridTable, editCell, statusCell, footer, field, input, selectEl, lazySelect, showMenu, goToNet, goToSpace, customizeColumns, inherited,
    effLocation, refName, refOptions, zoneDot, visibleTenant, viewTenantId, tenantOptions, tenantNameOf, fits, tenantCell } = ctx;
  const model = () => ctx.model();
  const load = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, v); } catch { /* egal */ } };

  // Mandant: nur Einträge der gewählten Mandanten-Ansicht und gemeinsame; Auswahlfeld für Dialoge; Spalte „Mandant“
  const vis = list => list.filter(x => visibleTenant(x.tenant_id));
  function tenantField(cur, onChange) {
    if (!model().tenants.length) return { el: null, value: () => undefined, holder: () => null };
    const s = selectEl(tenantOptions(), String(cur ? cur.tenant_id ?? '' : viewTenantId() ?? ''));
    if (onChange) s.addEventListener('change', onChange);
    return { el: field(t('Mandant'), s, t('leer = global (für alle Mandanten)')), value: () => (s.value ? Number(s.value) : null), holder: () => (s.value ? Number(s.value) : null) };
  }
  const withTenant = (obj, tf) => (tf.el ? { ...obj, tenant_id: tf.value() } : obj);
  const tenantCol = kind => (model().tenants.length ? [{ head: t('Mandant'), col: 'tenant', cell: x => tenantCell(x, kind) }] : []);

  const modal = (title, body, okLabel, onOk, opts = {}) => {
    const m = openModal({ title, body, wide: opts.wide });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, okLabel, () => onOk(m), opts.extra || [])));
    return m;
  };

  // ====================================================================
  // VLANs
  // ====================================================================

  let groupSel = load(VLAN_KEY, 'all');

  // Wo kommt welche VLAN-ID in Netzen vor (ohne Vorlagen)? Jedes Netz gehört über seine (geerbte)
  // VLAN-Gruppe zu genau einem VLAN-Bereich; Netze ohne Gruppe zählen bei jeder Gruppe mit dieser ID.
  function vlanUsage(vlans) {
    const tplSpaces = ctx.templateSpaceIds();
    const used = [];
    for (const n of model().nets.values()) {
      if (n.vlan_id === null || n.vlan_id === undefined || tplSpaces.has(n.space_id) || !ctx.spaceVisible(n.space)) continue;
      used.push({ n, vid: n.vlan_id, g: inherited(n, 'vlan_group_id').id, t: n.space.tenant_id ?? null });
    }
    const registered = new Set(vlans.map(v => `${v.group_id ?? ''}:${v.vid}`));
    // Netze zählen nur bei VLANs ihres Mandanten oder gemeinsamen
    const anywhere = u => vlans.some(v => v.vid === u.vid && fits(u.t, v.tenant_id ?? null));
    const forVlan = v => used.filter(u => u.vid === v.vid && (u.g === v.group_id || u.g === null) && fits(u.t, v.tenant_id ?? null)).map(u => u.n);
    // nicht erfasst: Gruppe des Netzes kennt die ID nicht (ohne Gruppe: nirgends erfasst)
    const unknown = new Map();
    for (const u of used) {
      const missing = u.g === null ? !anywhere(u) : !registered.has(`${u.g}:${u.vid}`);
      if (!missing) continue;
      const key = `${u.g ?? ''}:${u.vid}`;
      if (!unknown.has(key)) unknown.set(key, { vid: u.vid, group_id: u.g, nets: [] });
      unknown.get(key).nets.push(u.n);
    }
    return { forVlan, unknown: [...unknown.values()] };
  }

  function usageCell(nets, registeredName) {
    if (!nets.length) return h('td', { class: 'muted' }, t('nicht verwendet'));
    const names = [...new Set(nets.map(n => n.vlan_name).filter(Boolean))];
    const conflict = registeredName && names.some(nm => nm !== registeredName);
    const cell = h('td', { class: 'vlan-use' },
      h('button', {
        class: `use-count${conflict ? ' warn' : ''}`,
        title: `${nets.length} ${nets.length === 1 ? t('Netz') : t('Netze')}${names.length ? t(' · in Netzen benannt als: {0}', names.join(', ')) : ''}${conflict ? t(' – weicht vom erfassten Namen ab') : ''}`,
        onclick: e => {
          e.stopPropagation();
          showMenu(e.clientX, e.clientY, nets.slice(0, 40).map(n => ({
            label: `${n.network}/${n.prefix}${n.name ? ` · ${n.name}` : ''} (${n.space.name})`, icon: 'mdi-lan', run: () => goToNet(n)
          })));
        }
      }, `${nets.length}×`),
      ...nets.slice(0, 3).map(n => h('button', { class: 'chip net-chip', title: `${n.space.name} · ${n.name || ''}`, onclick: e => { e.stopPropagation(); goToNet(n); } }, `${n.network}/${n.prefix}`)),
      nets.length > 3 ? h('span', { class: 'muted small' }, `+${nets.length - 3}`) : null);
    return cell;
  }

  function groupDialog(group = null) {
    const name = input(group?.name, { placeholder: t('z. B. Standort Madrid, Rechenzentrum, Campus') });
    const desc = h('textarea', { rows: 3 }, group?.description || '');
    const tf = tenantField(group);
    const values = () => withTenant({ name: name.value, description: desc.value }, tf);
    modal(group ? t('VLAN-Gruppe bearbeiten') : t('VLAN-Gruppe anlegen'),
      h('div', {}, field(t('Name'), name), tf.el, field(t('Beschreibung'), desc, t('Eine Gruppe ist ein eigener VLAN-Bereich (z. B. je Standort oder Switch-Domäne) – dieselbe VLAN-ID darf es in mehreren Gruppen geben.'))),
      t('Speichern'), m => act(() => (group ? api('PUT', `${API}/vlan-groups/${group.id}`, values()) : api('POST', `${API}/vlan-groups`, values())),
        group ? t('Gruppe gespeichert') : t('Gruppe angelegt'), r => { m.close(); groupSel = String(r.id); store(VLAN_KEY, groupSel); return null; }));
    setTimeout(() => name.focus(), 50);
  }

  function vlanDialog(preset = {}) {
    const m0 = model();
    const groupOpts = [['', t('Ohne Gruppe')], ...vis(m0.vlanGroups).map(g => [String(g.id), g.name])];
    const group = selectEl(groupOpts, preset.group_id !== undefined ? String(preset.group_id ?? '') : (groupSel !== 'all' && groupSel !== 'none' ? groupSel : ''));
    const range = input(preset.vid ? String(preset.vid) : '', { class: 'mono', placeholder: t('z. B. 100 oder 100-110, 200, 300-305') });
    const name = input(preset.name || '', { placeholder: t('Name, auch mit {vid}, z. B. VLAN{vid}') });
    const desc = input('', { placeholder: 'optional' });
    const status = selectEl(Object.entries(REG_STATUS), 'active');
    const tf = tenantField(null);
    // In einer Gruppe mit Mandant gilt deren Mandant
    const paintTenant = () => { if (!tf.el) return; const g = m0.vlanGroups.find(x => String(x.id) === group.value); tf.el.hidden = !!g?.tenant_id; };
    group.addEventListener('change', paintTenant);
    paintTenant();
    modal(t('VLANs anlegen'),
      h('div', {}, field(t('Gruppe'), group), tf.el, field(t('VLAN-IDs'), range, t('Einzelne IDs oder Bereiche, getrennt mit Komma.')), field(t('Name'), name), field(t('Beschreibung'), desc), field(t('Status'), status)),
      t('Anlegen'), m => act(() => api('POST', `${API}/vlans/range`, withTenant({ group_id: group.value || null, range: range.value, name: name.value, description: desc.value, status: status.value }, tf)),
        r => t('{0} VLANs angelegt{1}', r.created, r.skipped.length ? t(', {0} schon vorhanden', r.skipped.length) : ''), () => { m.close(); return null; }));
    setTimeout(() => (preset.vid ? name : range).focus(), 50);
  }

  function moveVlansDialog(vlans) {
    const m0 = model();
    const group = selectEl([['', t('Ohne Gruppe')], ...m0.vlanGroups.map(g => [String(g.id), g.name])], '');
    modal(t('{0} VLANs verschieben', vlans.length), h('div', {}, field(t('In Gruppe'), group)), t('Verschieben'),
      m => act(() => api('POST', `${API}/vlans/bulk`, { items: vlans.map(v => ({ id: v.id, group_id: group.value || null })) }), t('VLANs verschoben'), () => { m.close(); return null; }));
  }

  // Wo ist eine VLAN-Gruppe / ein ASN direkt zugeordnet (Bereiche und Netze; Unternetze erben)?
  // Standorte: auch Mehrfach-Zuordnungen; VLAN-Gruppe/ASN/AD-Site: auch über Standorte
  function assignedTo(key, id) {
    // Standorte: aus dem gemeinsamen Index (einmal je Datenstand statt je Zeile über alle Netze)
    if (key === 'location_id') { const idx = ctx.netIndex(); return idx.loc.get(id) || idx.empty; }
    const tplSpaces = ctx.templateSpaceIds();
    const real = [...model().nets.values()].filter(n => !tplSpaces.has(n.space_id) && ctx.spaceVisible(n.space));
    const spaces = model().spaces.filter(sp => sp[key] === id && ctx.spaceVisible(sp));
    if (key === 'location_id') {
      const has = (item, kind) => item.location_id === id || (item.loc_mode === 'multi' && (model().locLinks.get(`${kind}:${item.id}`) || []).includes(id));
      const nets = real.filter(n => has(n, 'net'));
      const addrs = [...model().addrs.values()].filter(a => !tplSpaces.has(a.space_id) && ctx.spaceVisible(a.space) && has(a, 'addr'));
      const total = real.filter(n => { const e = effLocation(n); return e.mode === 'single' ? e.id === id : e.mode === 'multi' && e.ids.includes(id); }).length;
      return { spaces, nets, addrs, locations: [], total };
    }
    const nets = real.filter(n => n[key] === id);
    const locations = [...model().locations.values()].filter(l => l[key] === id);
    const total = real.filter(n => inherited(n, key).id === id).length;
    return { spaces, nets, addrs: [], locations, total };
  }
  // Zugeordnete Netze: die ersten n als Chips, der Rest über „+ weitere“ in einer durchsuchbaren Liste
  const netChip = n => h('button', { class: 'chip net-chip', title: `${n.space.name}${n.name ? ` · ${n.name}` : ''}`, onclick: e => { e.stopPropagation(); goToNet(n); } }, `${n.network}/${n.prefix}`);
  const moreBtn = (count, title, nets, addrs = []) => h('button', {
    class: 'chip more-chip', title: t('Alle zugeordneten Netze anzeigen, durchsuchen und filtern'),
    onclick: e => { e.stopPropagation(); netListDialog(title, nets, addrs); }
  }, t('+ {0} weitere', count));
  const assignedChips = ({ spaces, nets, addrs = [], locations = [] }, title = t('Zugeordnete Netze')) => {
    const lim = ctx.chipLimit();
    const shownAddrs = addrs.slice(0, Math.max(0, lim - nets.length));
    const rest = Math.max(0, nets.length - lim) + (addrs.length - shownAddrs.length);
    return [
      ...locations.map(l => h('span', { class: 'chip', title: t('über den Standort') }, t('Standort {0}', l.name))),
      ...spaces.map(sp => h('button', { class: 'chip net-chip', title: t('Bereich öffnen'), onclick: e => { e.stopPropagation(); goToSpace(sp); } }, t('Bereich {0}', sp.name))),
      ...nets.slice(0, lim).map(netChip),
      ...shownAddrs.map(a => h('button', { class: 'chip net-chip', title: t('Adresse (z. B. Anycast)'), onclick: e => { e.stopPropagation(); const n = [...model().nets.values()].filter(x => x.space === a.space && x.family === a.family && x.n <= a.v && x.last >= a.v).sort((x, y) => y.prefix - x.prefix)[0]; if (n) goToNet(n); } }, a.address)),
      rest ? moreBtn(rest, title, nets, addrs) : (nets.length > 1 ? h('button', { class: 'icon-btn tiny-btn', title: t('Als Liste anzeigen'), onclick: e => { e.stopPropagation(); netListDialog(title, nets, addrs); } }, icon('mdi-format-list-bulleted', '', 'sm')) : null)];
  };

  // Netze einer Zone / eines Standorts … als Liste: suchen, nach Bereich/Status filtern, sortieren, hinspringen
  function netListDialog(title, nets, addrs = []) {
    const NS = ctx.NET_STATUS;
    const zoneName = n => model().zones.get(n.zone_id)?.name || '';
    const vlanOf = n => [n.vlan_id ?? '', n.vlan_name || ''].filter(x => x !== '').join(' ');
    const rowsAll = nets.map(n => ({
      n, net: `${n.network}/${n.prefix}`, name: n.name || '', space: n.space?.name || '', loc: ctx.locFull(n), zone: zoneName(n), vlan: vlanOf(n),
      status: NS[n.status] || n.status || '', desc: n.description || ''
    }));
    for (const a of addrs) rowsAll.push({ a, net: a.address, name: a.hostname || a.name || '', space: a.space?.name || '', loc: ctx.locFull(a), zone: '', vlan: '', status: '', desc: a.description || '' });
    rowsAll.forEach(r => { r.hay = [r.net, r.name, r.space, r.loc, r.zone, r.vlan, r.status, r.desc, ...Object.values(r.n?.cf || {})].join(' ').toLowerCase(); });
    const COLS = [['net', t('Netz')], ['name', t('Name')], ['space', t('Bereich')], ['loc', t('Standort')], ['zone', t('Zone')], ['vlan', 'VLAN'], ['status', t('Status')], ['desc', t('Beschreibung')]]
      .filter(([k]) => rowsAll.some(r => r[k]));
    const spaces = [...new Set(rowsAll.map(r => r.space))].sort();
    const q = input('', { type: 'search', placeholder: t('Suchen (Netz, Name, Standort, VLAN, Beschreibung …)'), class: 'grid-filter' });
    const spaceSel = selectEl([['', t('Alle Bereiche')], ...spaces.map(x => [x, x])], '');
    const statSel = selectEl([['', t('Alle Status')], ...Object.keys(NS).map(k => [NS[k], NS[k]])], '');
    const info = h('span', { class: 'muted small' });
    const tbody = h('tbody');
    const head = h('tr');
    let sort = { k: null, dir: 1 };
    let limit = 300;
    const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    const cmpNet = (a, b) => { const x = a.n || a.a; const y = b.n || b.a; return (x.space_id - y.space_id) || (x.family - y.family) || ((x.n ?? x.v) < (y.n ?? y.v) ? -1 : (x.n ?? x.v) > (y.n ?? y.v) ? 1 : (x.prefix || 0) - (y.prefix || 0)); };
    const paint = () => {
      const words = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      let list = rowsAll.filter(r => (!spaceSel.value || r.space === spaceSel.value) && (!statSel.value || r.status === statSel.value) && words.every(w => r.hay.includes(w)));
      list = list.sort((a, b) => (sort.k && sort.k !== 'net' ? coll.compare(a[sort.k], b[sort.k]) * sort.dir || cmpNet(a, b) : cmpNet(a, b) * sort.dir));
      info.textContent = list.length === rowsAll.length ? t('{0} Einträge', rowsAll.length) : t('{0} von {1}', list.length, rowsAll.length);
      head.replaceChildren(...COLS.map(([k, label]) => h('th', {
        class: `sortable${sort.k === k ? ' sorted' : ''}`, onclick: () => { sort = sort.k === k ? { k, dir: -sort.dir } : { k, dir: 1 }; paint(); }
      }, label, sort.k === k ? (sort.dir > 0 ? ' ▲' : ' ▼') : '')));
      tbody.replaceChildren(...list.slice(0, limit).map(r => h('tr', {
        class: 'row clickable', title: t('Im Netzplan öffnen'),
        onclick: () => { modal.close(); if (r.n) goToNet(r.n); else { const n = [...model().nets.values()].filter(x => x.space === r.a.space && x.family === r.a.family && x.n <= r.a.v && x.last >= r.a.v).sort((x, y) => y.prefix - x.prefix)[0]; if (n) goToNet(n); } }
      }, COLS.map(([k]) => h('td', { class: k === 'net' ? 'mono' : k === 'desc' ? 'muted ellip' : '', title: k === 'desc' ? r.desc : '' }, r[k])))),
      list.length ? '' : h('tr', {}, h('td', { colspan: COLS.length, class: 'center muted' }, t('Keine Treffer.'))),
      list.length > limit ? h('tr', {}, h('td', { colspan: COLS.length, class: 'center' },
        h('button', { class: 'btn small-btn', onclick: () => { limit += 300; paint(); } }, t('Weitere {0} anzeigen ({1} übrig)', Math.min(300, list.length - limit), list.length - limit)))) : '');
    };
    let timer = null;
    q.addEventListener('input', () => { clearTimeout(timer); limit = 300; timer = setTimeout(paint, 120); });
    spaceSel.addEventListener('change', () => { limit = 300; paint(); });
    statSel.addEventListener('change', () => { limit = 300; paint(); });
    const modal = openModal({
      title, wide: 'xl',
      body: h('div', { class: 'netlist' },
        h('div', { class: 'grid-filterbar' }, q, spaces.length > 1 ? spaceSel : null, statSel, h('span', { class: 'tb-space' }), info),
        h('div', { class: 'ipam-table-wrap netlist-wrap' }, h('table', { class: 'ipam-table netlist-table' }, h('thead', {}, head), tbody)))
    });
    modal.overlay.querySelector('.modal').classList.add('netlist-modal');
    paint();
    setTimeout(() => q.focus(), 50);
  }
  function assignedRow(group) {
    const a = assignedTo('vlan_group_id', group.id);
    return h('div', { class: 'reg-assigned' },
      h('span', { class: 'muted small' }, a.spaces.length || a.nets.length ? t('Zugeordnet (gilt für {0} {1} inkl. Unternetze):', a.total, a.total === 1 ? t('Netz') : t('Netze')) : t('Noch keinem Bereich oder Netz zugeordnet – im Netz bzw. Bereich unter „VLAN-Gruppe“ auswählen.')),
      ...assignedChips(a, t('Netze der VLAN-Gruppe {0}', group.name)));
  }

  function renderVlans(container) {
    const m0 = model();
    const groups = vis(m0.vlanGroups);
    if (groupSel !== 'all' && groupSel !== 'none' && !groups.some(g => String(g.id) === groupSel)) groupSel = 'all';
    // VLANs gehören über ihre Gruppe zu einem Mandanten; ohne Gruppe = gemeinsam
    const all = vis([...m0.vlans.values()]).filter(v => v.group_id === null || groups.some(g => g.id === v.group_id));
    const usage = vlanUsage(all);
    const inGroup = v => groupSel === 'all' || (groupSel === 'none' ? v.group_id === null : String(v.group_id) === groupSel);
    const list = all.filter(inGroup);
    const groupName = id => groups.find(g => g.id === id)?.name || t('Ohne Gruppe');

    const groupRow = (id, label, count, g = null) => h('div', {
      class: `ipam-row k-space${groupSel === id ? ' sel' : ''}`, style: { '--d': 0 },
      onclick: () => { groupSel = id; store(VLAN_KEY, id); renderVlans(container); },
      oncontextmenu: g ? e => {
        e.preventDefault();
        showMenu(e.clientX, e.clientY, [
          { label: t('Gruppe bearbeiten …'), icon: 'mdi-pencil-outline', run: () => groupDialog(g) },
          { label: t('Gruppe löschen (VLANs bleiben ohne Gruppe)'), icon: 'mdi-folder-remove-outline', run: async () => { if (await confirmDialog({ message: t('Gruppe „{0}“ löschen? Ihre VLANs bleiben ohne Gruppe erhalten.', g.name) })) act(() => api('DELETE', `${API}/vlan-groups/${g.id}`), t('Gruppe gelöscht'), () => { groupSel = 'all'; return null; }); } },
          { label: t('Gruppe samt VLANs löschen'), icon: 'mdi-trash-can-outline', danger: true, run: async () => { if (await confirmDialog({ message: t('Gruppe „{0}“ mit {1} VLANs löschen?', g.name, count) })) act(() => api('DELETE', `${API}/vlan-groups/${g.id}?mode=all`), t('Gruppe gelöscht'), () => { groupSel = 'all'; return null; }); } }
        ]);
      } : null
    }, h('span', { class: 'caret none' }), icon(g ? 'mdi-folder-outline' : id === 'all' ? 'mdi-format-list-bulleted' : 'mdi-folder-hidden', label, 'sm'),
      h('span', { class: 'ipam-label' }, label), h('span', { class: 'ipam-sub' }, String(count)));

    const side = h('div', { class: 'ipam-side' },
      h('div', { class: 'reg-side-head' }, h('span', { class: 'section-title' }, t('VLAN-Gruppen')),
        h('button', { class: 'btn small-btn', onclick: () => groupDialog() }, t('+ Gruppe'))),
      h('div', { class: 'ipam-tree' },
        groupRow('all', t('Alle VLANs'), all.length),
        ...groups.map(g => groupRow(String(g.id), g.name, all.filter(v => v.group_id === g.id).length, g)),
        groupRow('none', t('Ohne Gruppe'), all.filter(v => v.group_id === null).length)),
      h('div', { class: 'muted small reg-hint' }, t('Rechtsklick auf eine Gruppe zum Bearbeiten oder Löschen.')));

    // VLAN-IDs, die in Netzen vorkommen, aber in deren VLAN-Gruppe nicht erfasst sind
    const unknown = usage.unknown.filter(u => groupSel === 'all' || (groupSel === 'none' ? u.group_id === null : String(u.group_id) === groupSel))
      .sort((a, b) => a.vid - b.vid || (a.group_id ?? 0) - (b.group_id ?? 0));
    const extraRows = unknown.map(u => ({
      sortKey: u.vid, cls: 'gap',
      cellFor: id => {
        const netName = u.nets.map(n => n.vlan_name).find(Boolean) || '';
        if (id === 'vid') return h('td', { class: 'mono' }, String(u.vid));
        if (id === 'name') return h('td', { class: 'muted' }, t('nicht erfasst'), netName ? t(' · in Netzen „{0}“', netName) : '');
        if (id === 'group') return h('td', { class: 'muted' }, groupName(u.group_id));
        if (id === 'vstatus') return h('td', {}, h('button', { class: 'btn small-btn', onclick: () => vlanDialog({ vid: u.vid, name: netName, group_id: u.group_id }) }, t('Erfassen')));
        if (id === 'vuse') return usageCell(u.nets, '');
        return h('td', {});
      }
    }));

    const usedCount = list.filter(v => usage.forVlan(v).length).length;
    const title = groupSel === 'all' ? t('Alle VLANs') : groupSel === 'none' ? t('VLANs ohne Gruppe') : groupName(Number(groupSel));
    const group = groups.find(g => String(g.id) === groupSel);
    const tableEl = gridTable({
      kind: 'vlans', list, ownerKey: `vlans-${groupSel}`, extraRows,
      rowClass: v => `net st-${REG_STATUS_CLASS[v.status] || 'free'}`,
      rowMenu: v => [
        { label: t('In andere Gruppe verschieben …'), icon: 'mdi-folder-move-outline', run: () => moveVlansDialog([v]) },
        { label: t('Löschen …'), icon: 'mdi-trash-can-outline', danger: true, run: async () => { if (await confirmDialog({ message: t('VLAN {0}{1} löschen?', v.vid, v.name ? ` (${v.name})` : '') })) act(() => api('POST', `${API}/vlans/bulk-delete`, { ids: [v.id] }), t('VLAN gelöscht')); } }
      ],
      cols: [
        { head: t('VLAN-ID'), col: 'vid', cell: v => editCell(v, 'vid', 'vlans') },
        { head: t('Name'), col: 'name', cell: v => editCell(v, 'name', 'vlans') },
        { head: t('Beschreibung'), col: 'desc', cell: v => editCell(v, 'description', 'vlans') },
        { head: t('Gruppe'), col: 'group', cell: v => h('td', { class: 'muted' }, groupName(v.group_id)) },
        { head: t('Status'), col: 'vstatus', cell: v => statusCell(v, 'vlans') },
        { head: t('Verwendung'), col: 'vuse', cell: v => usageCell(usage.forVlan(v), v.name) },
        // In Gruppen mit Mandant gilt deren Mandant (nicht änderbar), sonst eigener
        ...(model().tenants.length ? [{ head: t('Mandant'), col: 'tenant', cell: v => (v.group_id && groups.find(g => g.id === v.group_id)?.tenant_id
          ? h('td', { class: 'muted', title: t('Mandant der VLAN-Gruppe') }, tenantNameOf(v.tenant_id))
          : tenantCell(v, 'vlans')) }] : [])
      ]
    });

    container.replaceChildren(side, h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-lan-pending', '', 'sm'), h('span', { class: 'dt-net' }, title)),
        h('div', { class: 'net-chips' },
          h('span', { class: 'chip' }, t('{0} VLANs erfasst', list.length)),
          h('span', { class: 'chip' }, t('{0} davon in Netzen verwendet', usedCount)),
          unknown.length ? h('span', { class: 'chip warn' }, t('{0} in Netzen, aber nicht erfasst', unknown.length)) : null)),
      group?.description ? h('p', { class: 'ipam-desc' }, group.description) : null,
      group ? assignedRow(group) : null,
      h('div', { class: 'ipam-tabbar' },
        h('span', { class: 'muted small' }, t('Verwendung = Netze mit dieser VLAN-ID, deren VLAN-Gruppe passt (Netze ohne Gruppe zählen überall). Klick öffnet das Netz.')),
        h('span', { class: 'tb-space' }),
        h('button', { class: 'btn small-btn', onclick: () => vlanDialog() }, t('VLANs anlegen …')),
        h('button', { class: 'icon-btn', title: t('Spalten anpassen'), onclick: () => customizeColumns('vlans') }, icon('mdi-table-cog', 'Spalten', 'sm'))),
      list.length || extraRows.length ? tableEl : h('div', { class: 'ipam-empty muted' }, t('Noch keine VLANs – „VLANs anlegen …“, z. B. 100-110.'))));
  }

  // ====================================================================
  // ASNs
  // ====================================================================

  let asnView = load(ASN_VIEW_KEY, 'plan');
  let asnSel = null;

  const linksOf = () => model().asnLinks;
  const asnById = id => model().asns.get(id);
  const upstreamsOf = a => linksOf().filter(l => l.asn_id === a.id && l.kind === 'transit');
  const downstreamsOf = a => linksOf().filter(l => l.upstream_id === a.id && l.kind === 'transit');
  const peersOf = a => linksOf().filter(l => l.kind === 'peering' && (l.asn_id === a.id || l.upstream_id === a.id));
  const asLabel = a => `AS${a.asn}`;
  // Dieselbe AS-Nummer kann mehrfach vorkommen (z. B. Meraki-Areas) – dann zählt der Name dazu
  const isDup = a => [...model().asns.values()].some(x => x.id !== a.id && x.asn === a.asn);
  const asToken = a => (isDup(a) ? `${a.asn}:${a.name}` : String(a.asn));
  const asFull = a => `AS${a.asn}${a.name ? ` · ${a.name}` : ''}`;
  const STAGES = ['P', 'Q', 'D'];
  const STAGE_NAMES = () => ({ P: t('Produktion'), Q: t('Qualitätssicherung'), D: t('Entwicklung') });
  const stagesOf = a => (a.stages || '').split(',').filter(Boolean);
  const ROUTES = () => ({ '': t('– nicht angegeben –'), full: t('volle Tabelle'), default: t('nur Default-Route'), partial: t('Teil-Tabelle'), customer: t('Kundennetze'), none: t('nichts (nur Verbindung)') });
  const ROUTES_SHORT = () => ({ full: t('Full'), default: t('Default'), partial: t('Teil'), customer: t('Kunden'), none: '–' });
  const PROTOS = () => ({ '': t('– nicht angegeben –'), ebgp: 'eBGP', ibgp: 'iBGP', static: t('statisch'), ospf: 'OSPF', other: t('anderes') });
  // Kurztext einer Verbindung für Plan und Liste, z. B. „eBGP · Default · in: PL-X“
  const linkSummary = l => [PROTOS()[l.proto] && l.proto ? PROTOS()[l.proto] : '', l.routes ? ROUTES_SHORT()[l.routes] : '',
    l.policy_in ? t('in: {0}', l.policy_in) : '', l.policy_out ? t('out: {0}', l.policy_out) : ''].filter(Boolean).join(' · ');

  // Stages als kleine Schalter (Mehrfachauswahl); onChange bekommt die neue Liste
  function stageToggles(current, onChange) {
    const set = new Set(current);
    const wrap = h('span', { class: 'stage-toggles' });
    const paint = () => wrap.replaceChildren(...STAGES.map(st => h('button', {
      class: `stage-btn st-${st}${set.has(st) ? ' on' : ''}`, title: STAGE_NAMES()[st], type: 'button',
      onclick: e => { e.stopPropagation(); if (set.has(st)) set.delete(st); else set.add(st); paint(); onChange(STAGES.filter(x => set.has(x))); }
    }, st)));
    paint();
    return wrap;
  }

  function asnDialog(a = null, preset = {}) {
    const asn = input(a ? String(a.asn) : '', { class: 'mono', placeholder: t('z. B. 65001, AS65001 oder 1.10') });
    const name = input(a?.name, { placeholder: t('z. B. Core, Standort Madrid, Telekom') });
    const desc = h('textarea', { rows: 3 }, a?.description || '');
    const status = selectEl(Object.entries(REG_STATUS), a?.status || 'active');
    let stages = a ? stagesOf(a) : [];
    const tf = tenantField(a);
    const stageEl = stageToggles(stages, v => { stages = v; });
    const typeInfo = h('div', { class: 'help' });
    const paintType = () => {
      const n = Number(String(asn.value).replace(/^as/i, '').trim());
      const dups = Number.isInteger(n) && n > 0 ? [...model().asns.values()].filter(x => x.asn === n && x.id !== a?.id) : [];
      typeInfo.textContent = Number.isInteger(n) && n > 0
        ? `${asnType(n).label}${asdot(n) ? t(' · asdot {0}', asdot(n)) : ''}${dups.length ? t(' · gibt es schon als {0} – mit eigenem Namen unterscheiden', dups.map(x => x.name || '?').join(', ')) : ''}`
        : '';
    };
    asn.addEventListener('input', paintType);
    paintType();
    const others = vis([...model().asns.values()]).filter(x => x.id !== a?.id);
    const up = !a ? selectEl([['', t('– keiner –')], ...others.map(x => [String(x.id), asFull(x)])], preset.upstream_id ? String(preset.upstream_id) : '') : null;
    modal(a ? t('{0} bearbeiten', asLabel(a)) : t('ASN anlegen'),
      h('div', {}, field(t('AS-Nummer'), asn, t('Dieselbe Nummer darf mehrfach vorkommen (z. B. Meraki-Areas) – dann am Namen unterscheiden.')), typeInfo,
        field(t('Name'), name), field(t('Beschreibung'), desc),
        h('div', { class: 'ipam-two' }, field(t('Status'), status), field(t('Stages'), stageEl, t('P = Produktion, Q = Qualitätssicherung, D = Entwicklung'))),
        tf.el,
        up ? field(t('Liegt hinter (Transit-Upstream)'), up, t('Weitere Upstreams und Peerings im Plan per Ziehen verbinden oder in der Liste eintragen.')) : null),
      t('Speichern'), m => act(() => (a
        ? api('PUT', `${API}/asns/${a.id}`, withTenant({ asn: asn.value, name: name.value, description: desc.value, status: status.value, stages }, tf))
        : api('POST', `${API}/asns`, withTenant({ asn: asn.value, name: name.value, description: desc.value, status: status.value, stages, upstream_id: up.value || null }, tf))),
      a ? t('ASN gespeichert') : t('ASN angelegt'), r => { m.close(); asnSel = r.id; return null; }));
    setTimeout(() => (a ? name : asn).focus(), 50);
  }

  // Routing und Filter einer Verbindung
  function policyFields(l = {}) {
    const proto = selectEl(Object.entries(PROTOS()), l.proto || '');
    const routes = selectEl(Object.entries(ROUTES()), l.routes || '');
    const pin = input(l.policy_in || '', { class: 'mono', placeholder: t('z. B. PL-DEFAULT-IN, RM-FROM-ISP') });
    const pout = input(l.policy_out || '', { class: 'mono', placeholder: t('z. B. RM-TO-ISP, nur eigene Präfixe') });
    const note = input(l.note || '', { placeholder: t('optional, z. B. 10G, IXP, Leitung 4711') });
    return {
      els: h('div', {},
        h('div', { class: 'ipam-two' }, field(t('Routing-Protokoll'), proto), field(t('Gelernte Routen'), routes, t('Was das AS dahinter (bzw. die Peers) über diese Verbindung lernt'))),
        h('div', { class: 'ipam-two' }, field(t('Filter eingehend'), pin, t('Prefix-Liste / Route-Map, aus Sicht des AS dahinter')), field(t('Filter ausgehend'), pout)),
        field(t('Notiz'), note)),
      values: () => ({ proto: proto.value, routes: routes.value, policy_in: pin.value, policy_out: pout.value, note: note.value })
    };
  }

  function linkDialog(preset = {}) {
    const all = vis([...model().asns.values()]);
    if (all.length < 2) return toast(t('Es braucht mindestens zwei ASNs'), 'error');
    const opts = all.map(x => [String(x.id), asFull(x)]);
    const kind = selectEl([['transit', t('Transit – liegt hinter (Upstream oben, dahinter unten)')], ['peering', t('Peering – gleichrangig')]], preset.kind || 'transit');
    const down = selectEl(opts, String(preset.asn_id ?? all[0].id));
    const up = selectEl(opts, String(preset.upstream_id ?? all[1].id));
    const pol = policyFields();
    const labels = h('div', { class: 'ipam-two' }, field('AS', down), field(t('liegt hinter / peert mit'), up));
    modal(t('Verbindung anlegen'), h('div', {}, field(t('Art'), kind), labels, pol.els), t('Anlegen'),
      m => act(() => api('POST', `${API}/asn-links`, { asn_id: Number(down.value), upstream_id: Number(up.value), kind: kind.value, ...pol.values() }),
        t('Verbindung angelegt'), () => { m.close(); return null; }), { wide: true });
  }

  function linkEditDialog(l) {
    const a = asnById(l.asn_id);
    const b = asnById(l.upstream_id);
    const kind = selectEl([['transit', t('Transit – {0} liegt hinter {1}', asFull(a), asFull(b))], ['peering', t('Peering – gleichrangig')]], l.kind);
    const pol = policyFields(l);
    const del = h('button', { class: 'btn danger left', onclick: () => { m.close(); removeLink(l); } }, t('Verbindung entfernen'));
    const m = modal(t('Verbindung {0} – {1}', asLabel(a), asLabel(b)), h('div', {}, field(t('Art'), kind), pol.els), t('Speichern'),
      mm => act(() => api('PUT', `${API}/asn-links/${l.id}`, { kind: kind.value, ...pol.values() }), t('Verbindung gespeichert'), () => { mm.close(); return null; }),
      { wide: true, extra: [del] });
  }

  async function removeLink(l) {
    const a = asnById(l.asn_id);
    const b = asnById(l.upstream_id);
    if (await confirmDialog({ message: t('Verbindung {0} {1} {2} entfernen?', asLabel(a), l.kind === 'transit' ? t('hinter') : '↔', asLabel(b)), confirmText: t('Entfernen') })) {
      act(() => api('DELETE', `${API}/asn-links/${l.id}`), t('Verbindung entfernt'));
    }
  }

  // Zwei AS im Plan verbunden (Ziehen oder Klick auf den Punkt, dann aufs Ziel): Art auswählen
  function connectMenu(x, y, from, to) {
    if (from.id === to.id) return;
    const exists = linksOf().find(l => (l.asn_id === from.id && l.upstream_id === to.id) || (l.asn_id === to.id && l.upstream_id === from.id));
    if (exists) { toast(t('Zwischen {0} und {1} gibt es schon eine Verbindung', asLabel(from), asLabel(to)), 'error'); return; }
    const make = (asnId, upId, kind) => act(() => api('POST', `${API}/asn-links`, { asn_id: asnId, upstream_id: upId, kind }), t('Verbindung angelegt'), () => null);
    showMenu(x, y, [
      { label: t('{0} liegt hinter {1} (Transit)', asFull(to), asFull(from)), icon: 'mdi-arrow-down', run: () => make(to.id, from.id, 'transit') },
      { label: t('{0} liegt hinter {1} (Transit)', asFull(from), asFull(to)), icon: 'mdi-arrow-up', run: () => make(from.id, to.id, 'transit') },
      { label: t('Peering {0} ↔ {1}', asLabel(from), asLabel(to)), icon: 'mdi-swap-horizontal', run: () => make(from.id, to.id, 'peering') }
    ]);
  }

  // ---------- grafischer Plan ----------
  // Ebenen nach Transit-Beziehungen (Upstream oben). Peering-Gruppen innerhalb einer Ebene liegen beisammen:
  // zwei nebeneinander, ab drei als Dreieck/Vieleck. Selbst verschobene ASNs behalten ihre Position (plan_x/plan_y).

  const PLAN = { W: 176, H: 66, GX: 44, GY: 96, PAD: 36 };

  // Anordnung einer Peering-Gruppe: Mittelpunkte relativ zur Gruppe, dazu Breite/Höhe
  function groupShape(members, peerAdj) {
    const { W, H, GX, GY } = PLAN;
    const n = members.length;
    if (n === 1) return { pts: new Map([[members[0].id, { x: 0, y: H / 2 }]]), w: W, h: H };
    if (n === 2) return { pts: new Map([[members[0].id, { x: -(W + GX) / 2, y: H / 2 }], [members[1].id, { x: (W + GX) / 2, y: H / 2 }]]), w: 2 * W + GX, h: H };
    // Reihenfolge rund um das Vieleck: Ketten bleiben benachbart (weniger Kreuzungen)
    const byId = new Map(members.map(a => [a.id, a]));
    const deg = a => (peerAdj.get(a.id) || []).filter(id => byId.has(id)).length;
    const order = [];
    const seen = new Set();
    const visit = a => {
      if (seen.has(a.id)) return;
      seen.add(a.id);
      order.push(a);
      for (const id of (peerAdj.get(a.id) || []).filter(x => byId.has(x)).sort((x, y) => byId.get(x).asn - byId.get(y).asn)) visit(byId.get(id));
    };
    [...members].sort((a, b) => deg(a) - deg(b) || a.asn - b.asn).forEach(visit);
    const k = n >= 5 ? 1 + (n - 4) * 0.12 : 1;
    const sin = Math.sin(Math.PI / n);
    const rx = (k * (W + GX)) / (2 * sin);
    const ry = (k * (H + GY * 0.45)) / (2 * sin);
    const raw = order.map((a, i) => {
      const ang = -Math.PI / 2 + (2 * Math.PI * i) / n;
      return [a.id, { x: rx * Math.cos(ang), y: ry * Math.sin(ang) }];
    });
    const minY = Math.min(...raw.map(([, p]) => p.y));
    const maxY = Math.max(...raw.map(([, p]) => p.y));
    const minX = Math.min(...raw.map(([, p]) => p.x));
    const maxX = Math.max(...raw.map(([, p]) => p.x));
    const pts = new Map(raw.map(([id, p]) => [id, { x: p.x - (minX + maxX) / 2, y: p.y - minY + H / 2 }]));
    return { pts, w: maxX - minX + W, h: maxY - minY + H };
  }

  function layout(asns) {
    const { W, H, GX, GY, PAD } = PLAN;
    asns = [...asns].sort((a, b) => a.asn - b.asn || a.name.localeCompare(b.name));
    const ids = new Set(asns.map(a => a.id));
    const transit = linksOf().filter(l => l.kind === 'transit' && ids.has(l.asn_id) && ids.has(l.upstream_id));
    const peering = linksOf().filter(l => l.kind === 'peering' && ids.has(l.asn_id) && ids.has(l.upstream_id));
    const ups = new Map(asns.map(a => [a.id, transit.filter(l => l.asn_id === a.id).map(l => l.upstream_id)]));
    const peerAdj = new Map();
    for (const l of peering) {
      (peerAdj.get(l.asn_id) || peerAdj.set(l.asn_id, []).get(l.asn_id)).push(l.upstream_id);
      (peerAdj.get(l.upstream_id) || peerAdj.set(l.upstream_id, []).get(l.upstream_id)).push(l.asn_id);
    }
    const level = new Map();
    const levelOf = (id, guard = new Set()) => {
      if (level.has(id)) return level.get(id);
      if (guard.has(id)) return 0;
      guard.add(id);
      const parents = ups.get(id) || [];
      const lv = parents.length ? 1 + Math.max(...parents.map(p => levelOf(p, guard))) : 0;
      level.set(id, lv);
      return lv;
    };
    asns.forEach(a => levelOf(a.id));
    // Peering-Gruppen je Ebene (verbundene Komponenten)
    const root = new Map(asns.map(a => [a.id, a.id]));
    const find = x => { while (root.get(x) !== x) x = root.get(x); return x; };
    for (const l of peering) if (level.get(l.asn_id) === level.get(l.upstream_id)) root.set(find(l.asn_id), find(l.upstream_id));
    const rows = [];
    for (const a of asns) {
      const row = (rows[level.get(a.id)] ||= new Map());
      const r = find(a.id);
      (row.get(r) || row.set(r, []).get(r)).push(a);
    }
    // Automatische Lage (Mittelpunkte, Ebene um x = 0 zentriert)
    const auto = new Map();
    let y = 0;
    rows.forEach((row, li) => {
      if (!row) return;
      const groups = [...row.values()].map(members => ({ members, ...groupShape(members, peerAdj) }));
      const bary = g => {
        const xs = g.members.flatMap(a => (ups.get(a.id) || []).map(p => auto.get(p)?.cx)).filter(x => x !== undefined);
        return xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length : Infinity;
      };
      if (li > 0) groups.sort((a, b) => bary(a) - bary(b) || a.members[0].asn - b.members[0].asn);
      const total = groups.reduce((sum, g) => sum + g.w, 0) + Math.max(0, groups.length - 1) * GX * 1.4;
      let x = -total / 2;
      const bandH = Math.max(...groups.map(g => g.h));
      for (const g of groups) {
        const gx = x + g.w / 2;
        const gy = y + (bandH - g.h) / 2;
        for (const [id, p] of g.pts) auto.set(id, { cx: gx + p.x, cy: gy + p.y, li });
        x += g.w + GX * 1.4;
      }
      y += bandH + GY;
    });
    // Eigene Positionen haben Vorrang (gespeichert als linke obere Ecke)
    const world = new Map(asns.map(a => {
      const p = a.plan_x !== null && a.plan_x !== undefined && a.plan_y !== null && a.plan_y !== undefined
        ? { x: a.plan_x, y: a.plan_y, manual: true }
        : { x: auto.get(a.id).cx - W / 2, y: auto.get(a.id).cy - H / 2, manual: false };
      return [a.id, { ...p, li: auto.get(a.id).li }];
    }));
    const all = [...world.values()];
    const ox = PAD - Math.min(...all.map(p => p.x));
    const oy = PAD - Math.min(...all.map(p => p.y));
    const pos = new Map([...world].map(([id, p]) => {
      const q = { ...p, x: p.x + ox, y: p.y + oy };
      q.cx = q.x + W / 2;
      q.cy = q.y + H / 2;
      return [id, q];
    }));
    const width = Math.max(...[...pos.values()].map(p => p.x + W)) + PAD;
    const height = Math.max(...[...pos.values()].map(p => p.y + H)) + PAD;
    return { asns, pos, W, H, width, height, ox, oy, manual: all.some(p => p.manual) };
  }

  // Linie zwischen zwei ASNs, die um alle anderen herumführt: gerade, sonst immer stärker gebogen
  function routeEdge(a, b, boxes, skipStraight) {
    const { W, H } = PLAN;
    const M = 10;
    const others = boxes.filter(r => r !== a && r !== b);
    const inside = p => others.some(r => p.x > r.x - M && p.x < r.x + W + M && p.y > r.y - M && p.y < r.y + H + M);
    // Schnittpunkt der Linie vom Mittelpunkt Richtung „toward“ mit dem Rand des Kastens
    const clip = (box, toward, gap) => {
      const dx = toward.x - box.cx;
      const dy = toward.y - box.cy;
      const len = Math.hypot(dx, dy) || 1;
      const tt = Math.min(dx ? (W / 2) / Math.abs(dx) : Infinity, dy ? (H / 2) / Math.abs(dy) : Infinity);
      return { x: box.cx + dx * tt + (dx / len) * gap, y: box.cy + dy * tt + (dy / len) * gap };
    };
    const dx = b.cx - a.cx;
    const dy = b.cy - a.cy;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const mx = (a.cx + b.cx) / 2;
    const my = (a.cy + b.cy) / 2;
    const offsets = [0, 46, -46, 90, -90, 140, -140, 200, -200, 270, -270, 350, -350].filter(o => !(skipStraight && o === 0));
    let best = null;
    for (const off of offsets) {
      const c = { x: mx + nx * off, y: my + ny * off };
      const p0 = clip(a, off ? c : { x: b.cx, y: b.cy }, 1);
      const p2 = clip(b, off ? c : { x: a.cx, y: a.cy }, 3);
      let clean = true;
      for (let i = 1; i < 48 && clean; i++) {
        const t = i / 48;
        const u = 1 - t;
        if (inside({ x: u * u * p0.x + 2 * u * t * c.x + t * t * p2.x, y: u * u * p0.y + 2 * u * t * c.y + t * t * p2.y })) clean = false;
      }
      const cand = { d: off ? `M${p0.x},${p0.y} Q${c.x},${c.y} ${p2.x},${p2.y}` : `M${p0.x},${p0.y} L${p2.x},${p2.y}`,
        mx: 0.25 * p0.x + 0.5 * c.x + 0.25 * p2.x, my: 0.25 * p0.y + 0.5 * c.y + 0.25 * p2.y };
      if (!off) { cand.mx = (p0.x + p2.x) / 2; cand.my = (p0.y + p2.y) / 2; }
      best ||= cand;
      if (clean) return cand;
    }
    return best;
  }

  let pendingFrom = null; // Klick-Verbinden: erster Punkt gewählt

  function planSvg(list, matches, onSelect, onOpen) {
    const { asns, pos, W, H, width, height, ox, oy } = layout(list);
    const NS = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs = {}, ...kids) => {
      const n = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) n.setAttribute(k, v);
      kids.flat().forEach(k => n.append(k));
      return n;
    };
    const netCount = new Map();
    for (const a of asns) {
      const as = assignedTo('asn_id', a.id);
      const parts = [as.nets.length ? `${as.nets.length} ${as.nets.length === 1 ? t('Netz') : t('Netze')}` : '', as.spaces.length ? (as.spaces.length === 1 ? t('Bereich') : t('{0} Bereiche', as.spaces.length)) : '',
        as.locations.length ? (as.locations.length === 1 ? t('Standort') : t('{0} Standorte', as.locations.length)) : ''];
      netCount.set(a.id, parts.filter(Boolean).join(' + '));
    }
    const selLinks = new Set(asnSel ? linksOf().filter(l => l.asn_id === asnSel || l.upstream_id === asnSel).map(l => l.id) : []);
    const svg = el('svg', { width, height, viewBox: `0 0 ${width} ${height}`, class: 'asn-plan' },
      el('defs', {},
        el('marker', { id: 'asn-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, el('path', { d: 'M0,0 L10,5 L0,10 z', class: 'arrow' })),
        el('marker', { id: 'asn-arrow-hi', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, el('path', { d: 'M0,0 L10,5 L0,10 z', class: 'arrow hi' }))));
    const edgeLayer = el('g', {});
    const labelLayer = el('g', {});
    svg.append(edgeLayer, labelLayer);
    // Verbindungen (mit Routing/Filter als Beschriftung) – führen nie durch andere ASNs
    function drawEdges() {
      edgeLayer.replaceChildren();
      labelLayer.replaceChildren();
      const boxes = [...pos.values()];
      const pairs = new Map();
      // Beschriftungen dürfen sich nicht überdecken: bei Bedarf nach oben/unten ausweichen
      const placed = [];
      const freeSpot = (x, y, w) => {
        for (const dy of [0, 20, -20, 40, -40, 60, -60, 80, -80]) {
          const r = { x1: x - w / 2 - 3, x2: x + w / 2 + 3, y1: y + dy - 11, y2: y + dy + 11 };
          if (!placed.some(q => r.x1 < q.x2 && r.x2 > q.x1 && r.y1 < q.y2 && r.y2 > q.y1)) { placed.push(r); return y + dy; }
        }
        return y;
      };
      for (const l of linksOf()) {
        const a = pos.get(l.upstream_id);
        const b = pos.get(l.asn_id);
        if (!a || !b) continue;
        const pairKey = [l.asn_id, l.upstream_id].sort((x, y) => x - y).join('-');
        const n = pairs.get(pairKey) || 0;
        pairs.set(pairKey, n + 1);
        const hi = selLinks.has(l.id);
        const dim = asnSel && !hi;
        const { d, mx, my } = routeEdge(a, b, boxes, n > 0);
        const tip = t('AS{0} {1} AS{2}{3}', asnById(l.asn_id)?.asn, l.kind === 'transit' ? t('liegt hinter') : t('peert mit'), asnById(l.upstream_id)?.asn,
          [linkSummary(l), l.note].filter(Boolean).map(x => ` · ${x}`).join(''));
        const path = el('path', { d, class: `edge ${l.kind}${hi ? ' hi' : ''}${dim ? ' dim' : ''}`, 'marker-end': l.kind === 'transit' ? (hi ? 'url(#asn-arrow-hi)' : 'url(#asn-arrow)') : null });
        const hit = el('path', { d, class: 'edge-hit' }, el('title', {}, `${tip}\n${t('Klick: Routing/Filter bearbeiten')}`));
        hit.addEventListener('click', e => { e.stopPropagation(); linkEditDialog(l); });
        edgeLayer.append(path, hit);
        const sum = [l.proto ? PROTOS()[l.proto] : '', l.routes ? ROUTES_SHORT()[l.routes] : '', l.policy_in || l.policy_out ? '⛉' : ''].filter(Boolean).join(' · ');
        if (sum) {
          const ly = freeSpot(mx, my, sum.length * 6.8 + 16);
          const g = el('g', { class: `edge-label${dim ? ' dim' : ''}`, transform: `translate(${mx},${ly})` });
          const txt = el('text', { 'text-anchor': 'middle', y: 4 }, sum);
          g.append(el('rect', { x: -(sum.length * 3.4 + 8), y: -9, width: sum.length * 6.8 + 16, height: 18, rx: 9 }), txt, el('title', {}, tip));
          g.addEventListener('click', e => { e.stopPropagation(); linkEditDialog(l); });
          labelLayer.append(g);
        }
      }
    }
    drawEdges();
    // Ziehen zum Verbinden: Linie vom Punkt unter dem AS bis zur Maus
    const ghost = el('path', { class: 'edge ghost', d: '' });
    svg.append(ghost);
    let drag = null;
    const svgPoint = e => { const r = svg.getBoundingClientRect(); return { x: (e.clientX - r.left) * (width / r.width), y: (e.clientY - r.top) * (height / r.height) }; };
    const nodeAt = e => { const g = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('g.node'); return g ? asnById(Number(g.dataset.id)) : null; };
    svg.addEventListener('pointermove', e => {
      if (!drag) return;
      const p = svgPoint(e);
      ghost.setAttribute('d', `M${drag.x},${drag.y} L${p.x},${p.y}`);
    });
    svg.addEventListener('pointerup', e => {
      if (!drag) return;
      const target = nodeAt(e);
      const from = drag.a;
      const moved = drag.moved;
      drag = null;
      ghost.setAttribute('d', '');
      if (target && target.id !== from.id) { pendingFrom = null; connectMenu(e.clientX, e.clientY, from, target); return; }
      if (!moved) { pendingFrom = pendingFrom?.id === from.id ? null : from; rerender(); }
    });
    // Knoten
    for (const a of asns) {
      const p = pos.get(a.id);
      const at = asnType(a.asn);
      const related = !asnSel || a.id === asnSel || linksOf().some(l => (l.asn_id === asnSel && l.upstream_id === a.id) || (l.upstream_id === asnSel && l.asn_id === a.id));
      const match = !matches || matches.has(a.id);
      const g = el('g', { class: `node t-${at.id} s-${a.status}${a.id === asnSel ? ' sel' : ''}${related && match ? '' : ' dim'}${matches && match ? ' match' : ''}${pendingFrom?.id === a.id ? ' pending' : ''}`, transform: `translate(${p.x},${p.y})`, tabindex: 0, 'data-id': a.id },
        el('rect', { width: W, height: H, rx: 10, class: 'box' }),
        el('rect', { width: 4, height: H - 16, x: 8, y: 8, rx: 2, class: 'stripe' }),
        el('text', { x: 20, y: 22, class: 'asn' }, `AS${a.asn}`),
        el('text', { x: 20, y: 40, class: 'name' }, (a.name || at.label).slice(0, 24)));
      const nc = netCount.get(a.id);
      if (nc) g.append(el('text', { x: W - 10, y: 22, class: 'nets', 'text-anchor': 'end' }, nc));
      stagesOf(a).forEach((st, i, arr) => {
        const x = W - 10 - (arr.length - i) * 17 + 3;
        g.append(el('rect', { x, y: H - 21, width: 15, height: 14, rx: 3, class: `stage st-${st}` }), el('text', { x: x + 7.5, y: H - 10.5, class: 'stage-t', 'text-anchor': 'middle' }, st));
      });
      if (isDup(a)) g.append(el('text', { x: W - 10, y: 38, class: 'dup', 'text-anchor': 'end' }, t('mehrfach')));
      // Mandant bzw. „global“ unten links, damit klar ist, wem das AS gehört
      if (model().tenants.length) g.append(el('text', { x: 20, y: H - 8, class: `owner${a.tenant_id ? '' : ' global'}` }, a.tenant_id ? tenantNameOf(a.tenant_id).slice(0, 18) : t('global')));
      g.append(el('title', {}, t('AS{0}{1} · {2} · {3}', a.asn, a.name ? ` · ${a.name}` : '', at.label, REG_STATUS[a.status] || a.status)));
      // Verbindungspunkt: ziehen oder anklicken, dann Ziel anklicken
      const handle = el('circle', { cx: W / 2, cy: H, r: 6, class: 'handle' }, el('title', {}, t('Ziehen oder anklicken, um {0} mit einem anderen AS zu verbinden', asLabel(a))));
      handle.addEventListener('pointerdown', e => {
        e.stopPropagation();
        e.preventDefault();
        drag = { a, x: p.cx, y: p.y + H, moved: false };
        const start = { x: e.clientX, y: e.clientY };
        const mv = ev => { if (Math.abs(ev.clientX - start.x) + Math.abs(ev.clientY - start.y) > 4 && drag) drag.moved = true; };
        window.addEventListener('pointermove', mv);
        window.addEventListener('pointerup', () => window.removeEventListener('pointermove', mv), { once: true });
      });
      g.append(handle);
      // Verschieben: AS ziehen (Raster 8 px); Linien folgen sofort, gespeichert wird beim Loslassen
      const movable = !ctx.canWriteT || ctx.canWriteT(a.tenant_id ?? null);
      let moved = false;
      if (movable) {
        g.classList.add('movable');
        g.addEventListener('pointerdown', e => {
          if (e.button !== 0 || e.target === handle) return;
          const start = svgPoint(e);
          const from = { x: p.x, y: p.y };
          moved = false;
          g.setPointerCapture(e.pointerId);
          const mv = ev => {
            const q = svgPoint(ev);
            if (!moved && Math.abs(q.x - start.x) + Math.abs(q.y - start.y) < 5) return;
            moved = true;
            g.classList.add('dragging');
            p.x = Math.round((from.x + q.x - start.x) / 8) * 8;
            p.y = Math.round((from.y + q.y - start.y) / 8) * 8;
            p.cx = p.x + W / 2;
            p.cy = p.y + H / 2;
            g.setAttribute('transform', `translate(${p.x},${p.y})`);
            drawEdges();
          };
          const up = async () => {
            g.removeEventListener('pointermove', mv);
            g.classList.remove('dragging');
            if (!moved) return;
            await act(() => api('PUT', `${API}/asns/layout`, { positions: [{ id: a.id, x: p.x - ox, y: p.y - oy }] }), null);
          };
          g.addEventListener('pointermove', mv);
          g.addEventListener('pointerup', up, { once: true });
        });
      }
      g.addEventListener('click', e => {
        if (moved) { moved = false; return; }
        if (pendingFrom && pendingFrom.id !== a.id) { const from = pendingFrom; pendingFrom = null; connectMenu(e.clientX, e.clientY, from, a); return; }
        onSelect(a);
      });
      g.addEventListener('dblclick', () => onOpen(a));
      svg.append(g);
    }
    return svg;
  }

  function asnPanel(a) {
    if (!a) {
      return h('div', { class: 'asn-panel muted' },
        h('div', { class: 'section-title' }, t('ASN-Plan')),
        h('p', {}, t('Ein AS anklicken zeigt seine Upstreams, die ASNs dahinter und Peers. Doppelklick bearbeitet es.')),
        h('p', {}, t('Verbinden: am Punkt unter einem AS ziehen und auf einem anderen AS loslassen – oder den Punkt anklicken und danach das Ziel. Klick auf eine Verbindung bearbeitet Routing und Filter.')),
        h('p', {}, t('Anordnen: ein AS am Kasten ziehen. Peering-Gruppen liegen beisammen, ab drei als Dreieck oder Vieleck; Linien führen um andere ASNs herum.')),
        h('div', { class: 'asn-legend' },
          h('div', {}, h('span', { class: 'lg-line transit' }), t('Transit – Pfeil vom Upstream zum AS dahinter')),
          h('div', {}, h('span', { class: 'lg-line peering' }), t('Peering – gleichrangig')),
          h('div', {}, h('span', { class: 'lg-chip' }, 'eBGP · Default · ⛉'), t('Protokoll · gelernte Routen · Filter gesetzt')),
          h('div', {}, h('span', { class: 'lg-box t-public' }), t('öffentliches AS')),
          h('div', {}, h('span', { class: 'lg-box t-private' }), t('privates AS (64512–65534, 4200000000+)')),
          h('div', {}, h('span', { class: 'lg-box t-reserved' }), t('reserviert / Dokumentation')),
          h('div', {}, h('span', { class: 'stage-toggles' }, STAGES.map(st => h('span', { class: `stage-btn on st-${st}` }, st))), t('Stages: Produktion, QS, Entwicklung'))));
    }
    const at = asnType(a.asn);
    const linkRow = (l, otherId, kindText) => {
      const o = asnById(otherId);
      const sum = linkSummary(l);
      return h('div', { class: 'asn-link' },
        h('div', { class: 'asn-link-row' },
          h('button', { class: 'crumb mono', onclick: () => { asnSel = o.id; rerender(); } }, asLabel(o)),
          h('span', { class: 'muted' }, o.name || ''),
          h('span', { class: `chip tiny k-${l.kind}` }, kindText),
          h('span', { class: 'tb-space' }),
          h('button', { class: 'icon-btn', title: t('Routing/Filter bearbeiten'), onclick: () => linkEditDialog(l) }, icon('mdi-pencil-outline', '', 'sm')),
          h('button', { class: 'icon-btn', title: t('Verbindung entfernen'), onclick: () => removeLink(l) }, ctx.svgIcon('close'))),
        sum || l.note ? h('div', { class: 'asn-link-policy muted small' }, [sum, l.note].filter(Boolean).join(' · ')) : null);
    };
    const ups = upstreamsOf(a);
    const downs = downstreamsOf(a);
    const peers = peersOf(a);
    return h('div', { class: 'asn-panel' },
      h('div', { class: 'asn-panel-head' },
        h('span', { class: 'dt-net mono' }, asLabel(a)),
        h('button', { class: 'btn small-btn', onclick: () => asnDialog(a) }, t('Bearbeiten'))),
      h('div', { class: 'net-chips' },
        h('span', { class: `chip t-${at.id}` }, at.label),
        h('span', { class: `chip st-${REG_STATUS_CLASS[a.status] || 'free'}` }, REG_STATUS[a.status] || a.status),
        stageToggles(stagesOf(a), v => act(() => api('PUT', `${API}/asns/${a.id}`, { stages: v }), null)),
        isDup(a) ? h('span', { class: 'chip warn', title: t('Diese AS-Nummer ist mehrfach vergeben') }, t('mehrfach')) : null,
        asdot(a.asn) ? h('span', { class: 'chip' }, `asdot ${asdot(a.asn)}`) : null),
      a.name ? h('div', { class: 'asn-name' }, a.name) : null,
      a.description ? h('p', { class: 'ipam-desc' }, a.description) : null,
      h('div', { class: 'section-title' }, t('Upstreams ({0})', ups.length)),
      ups.length ? ups.map(l => linkRow(l, l.upstream_id, t('Transit'))) : h('div', { class: 'muted small' }, t('Keine – oberste Ebene.')),
      h('div', { class: 'section-title' }, t('Dahinter ({0})', downs.length)),
      downs.length ? downs.map(l => linkRow(l, l.asn_id, t('Transit'))) : h('div', { class: 'muted small' }, t('Keine.')),
      h('div', { class: 'section-title' }, t('Peers ({0})', peers.length)),
      peers.length ? peers.map(l => linkRow(l, l.asn_id === a.id ? l.upstream_id : l.asn_id, t('Peering'))) : h('div', { class: 'muted small' }, t('Keine.')),
      (() => {
        const as = assignedTo('asn_id', a.id);
        const count = as.spaces.length + as.nets.length + as.locations.length;
        return [
          h('div', { class: 'section-title' }, t('Netze ({0})', count)),
          count ? h('div', { class: 'asn-nets' }, ...assignedChips(as, t('Netze von AS{0}', a.asn))) : h('div', { class: 'muted small' }, t('Keine – im Netz oder Bereich unter „ASN“ zuordnen.')),
          count && as.total > as.nets.length ? h('div', { class: 'muted small' }, t('gilt für {0} Netze inkl. Unternetze', as.total)) : null
        ];
      })(),
      h('div', { class: 'asn-panel-actions' },
        h('button', { class: 'btn small-btn', onclick: () => linkDialog({ asn_id: a.id, upstream_id: [...model().asns.values()].find(x => x.id !== a.id)?.id }) }, t('Upstream hinzufügen …')),
        h('button', { class: 'btn small-btn', onclick: () => asnDialog(null, { upstream_id: a.id }) }, t('AS dahinter anlegen …')),
        h('button', { class: 'btn small-btn', onclick: () => linkDialog({ kind: 'peering', asn_id: a.id, upstream_id: [...model().asns.values()].find(x => x.id !== a.id)?.id }) }, t('Peering …')),
        h('button', { class: 'btn small-btn', onclick: async () => { await copyText(`AS${a.asn}`); toast(t('Kopiert')); } }, t('Kopieren'))));
  }

  // Upstreams/Peers in der Liste als Komma-Liste bearbeiten („65001, 65002“; mehrfach vergebene als „65100:Name“)
  function linkListCell(a, which) {
    const ls = which === 'ups' ? upstreamsOf(a) : peersOf(a);
    const others = ls.map(l => asnById(which === 'ups' ? l.upstream_id : (l.asn_id === a.id ? l.upstream_id : l.asn_id))).filter(Boolean);
    const td = h('td', { class: 'ed link-list', title: t('Klicken zum Bearbeiten – AS-Nummern mit Komma, z. B. 3320, 1299') },
      others.length ? others.map(o => h('span', { class: 'chip tiny mono', title: asFull(o) }, asToken(o))) : h('span', { class: 'faint' }, '–'));
    td.addEventListener('click', e => {
      e.stopPropagation();
      if (td.querySelector('input')) return;
      const old = others.map(asToken).join(', ');
      const inp = h('input', { type: 'text', class: 'cell-input mono', value: old, spellcheck: false });
      const hint = h('div', { class: 'link-hint' });
      td.replaceChildren(inp, hint);
      inp.focus();
      // Prüfen während der Eingabe: unbekannt, mehrfach (Name nötig), sich selbst
      const check = () => {
        const bad = [];
        for (const tok of inp.value.split(/[,;\s]+(?=(?:as)?\d)/i).map(x => x.trim()).filter(Boolean)) {
          const m = tok.match(/^(?:as)?([\d.]+)(?:\s*[:/]\s*(.+))?$/i);
          const n = m ? Number(m[1].includes('.') ? Number(m[1].split('.')[0]) * 65536 + Number(m[1].split('.')[1]) : m[1]) : NaN;
          let hits = [...model().asns.values()].filter(x => x.asn === n);
          if (m?.[2]) hits = hits.filter(x => x.name.toLowerCase() === m[2].trim().toLowerCase());
          if (!m) bad.push(t('„{0}“ ist keine AS-Nummer', tok));
          else if (!hits.length) bad.push(t('AS{0} ist nicht angelegt', tok.replace(/^as/i, '')));
          else if (hits.length > 1) bad.push(t('AS{0} gibt es mehrfach – als „{0}:Name“ angeben', n));
          else if (hits[0].id === a.id) bad.push(t('Ein AS kann nicht mit sich selbst verbunden sein'));
        }
        hint.textContent = bad.join(' · ');
        inp.classList.toggle('bad', bad.length > 0);
        return !bad.length;
      };
      inp.addEventListener('input', check);
      let done = false;
      const finish = async save => {
        if (done) return;
        done = true;
        if (!save || inp.value.trim() === old) { rerender(); return; }
        if (!check()) { done = false; toast(hint.textContent, 'error'); inp.focus(); return; }
        await act(() => api('PUT', `${API}/asns/${a.id}/links`, { [which === 'ups' ? 'upstreams' : 'peers']: inp.value }), t('Verbindungen von {0} gespeichert', asLabel(a)));
      };
      inp.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
        if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(false); }
      });
      inp.addEventListener('blur', () => finish(true));
    });
    return td;
  }

  let lastContainer = null;
  let asnQuery = '';
  const stageFilter = new Set();
  const rerender = () => lastContainer && renderAsns(lastContainer);

  function renderAsns(container) {
    lastContainer = container;
    const all = vis([...model().asns.values()]);
    if (asnSel && !all.some(a => a.id === asnSel)) asnSel = null;
    if (pendingFrom && !model().asns.has(pendingFrom.id)) pendingFrom = null;
    const sel = asnSel ? asnById(asnSel) : null;
    // Stage-Filter blendet aus, die Suche hebt hervor (Plan) bzw. filtert (Liste)
    const asns = stageFilter.size ? all.filter(a => stagesOf(a).some(st => stageFilter.has(st))) : all;
    const q = asnQuery.trim().toLowerCase().replace(/^as(?=\d)/, '');
    const matches = q ? new Set(asns.filter(a => `${a.asn} ${a.name} ${a.description} ${asdot(a.asn) || ''}`.toLowerCase().includes(q)).map(a => a.id)) : null;
    const viewSeg = h('div', { class: 'seg' },
      ...[['plan', t('Plan')], ['list', t('Liste')]].map(([id, label]) => h('button', { class: asnView === id ? 'on' : '', onclick: () => { asnView = id; store(ASN_VIEW_KEY, id); rerender(); } }, label)));
    const searchEl = h('input', { type: 'search', class: 'grid-filter asn-search', value: asnQuery, placeholder: t('ASN suchen: Nummer, Name …'), spellcheck: false });
    searchEl.addEventListener('input', () => {
      asnQuery = searchEl.value;
      const pos = searchEl.selectionStart;
      if (asnView === 'plan') { rerender(); const again = lastContainer.querySelector('.asn-search'); again?.focus(); again?.setSelectionRange(pos, pos); }
    });
    searchEl.addEventListener('keydown', e => {
      if (e.key === 'Enter' && matches?.size) { asnSel = [...matches][0]; rerender(); }
      if (e.key === 'Escape' && asnQuery) { e.stopPropagation(); asnQuery = ''; rerender(); }
    });
    const stageChips = h('div', { class: 'filter-chips', title: t('Nur ASNs dieser Stages zeigen') }, STAGES.map(st => h('button', {
      class: `chip stage-chip st-${st}${stageFilter.has(st) ? ' on' : ''}`, title: STAGE_NAMES()[st],
      onclick: () => { if (stageFilter.has(st)) stageFilter.delete(st); else stageFilter.add(st); rerender(); }
    }, st)));
    const head = h('div', { class: 'ipam-tabbar asn-bar' },
      viewSeg,
      asnView === 'plan' ? searchEl : null,
      stageChips,
      h('span', { class: 'muted small' }, t('{0} ASNs · {1} Transit · {2} Peering', asns.length, linksOf().filter(l => l.kind === 'transit').length, linksOf().filter(l => l.kind === 'peering').length)),
      matches && asnView === 'plan' ? h('span', { class: 'muted small' }, matches.size === 1 ? t('1 Treffer') : t('{0} Treffer', matches.size)) : null,
      pendingFrom ? h('span', { class: 'chip warn' }, t('Verbinden: Ziel für {0} anklicken (Esc bricht ab)', asLabel(pendingFrom))) : null,
      h('span', { class: 'tb-space' }),
      asnView === 'plan' && asns.some(a => a.plan_x !== null && a.plan_x !== undefined) ? h('button', {
        class: 'btn small-btn', title: t('Selbst verschobene ASNs wieder automatisch anordnen'),
        onclick: () => act(() => api('PUT', `${API}/asns/layout`, { reset: true, positions: asns.filter(a => a.plan_x !== null && a.plan_x !== undefined).map(a => ({ id: a.id })) }), t('Automatisch angeordnet'))
      }, t('Automatisch anordnen')) : null,
      h('button', { class: 'btn small-btn', onclick: () => asnDialog() }, t('ASN anlegen …')),
      h('button', { class: 'btn small-btn', onclick: () => linkDialog(asnSel ? { asn_id: asnSel } : {}) }, t('Verbindung anlegen …')),
      asnView === 'list' ? h('button', { class: 'icon-btn', title: t('Spalten anpassen'), onclick: () => customizeColumns('asns') }, icon('mdi-table-cog', 'Spalten', 'sm')) : null);
    let body;
    if (!all.length) {
      body = h('div', { class: 'ipam-empty muted' }, t('Noch keine ASNs – „ASN anlegen …“. Danach Upstreams verbinden, der Plan zeichnet sich von selbst.'));
    } else if (asnView === 'plan') {
      const canvas = h('div', {
        class: 'asn-canvas', tabindex: 0,
        onclick: e => { if (e.target === e.currentTarget || e.target.tagName === 'svg') { asnSel = null; pendingFrom = null; rerender(); } },
        onkeydown: e => { if (e.key === 'Escape' && pendingFrom) { e.stopPropagation(); pendingFrom = null; rerender(); } }
      }, planSvg(asns, matches, a => { asnSel = a.id; rerender(); }, a => asnDialog(a)));
      body = h('div', { class: 'asn-layout' }, canvas, asnPanel(sel));
    } else {
      body = h('div', { class: 'asn-layout' },
        gridTable({
          kind: 'asns', list: asns, ownerKey: 'asns',
          rowClass: a => `net st-${REG_STATUS_CLASS[a.status] || 'free'}`,
          rowMenu: a => [
            { label: t('Im Plan zeigen'), icon: 'mdi-graph-outline', run: () => { asnSel = a.id; asnView = 'plan'; store(ASN_VIEW_KEY, 'plan'); rerender(); } },
            { label: t('Bearbeiten …'), icon: 'mdi-pencil-outline', run: () => asnDialog(a) },
            { label: t('Löschen …'), icon: 'mdi-trash-can-outline', danger: true, run: async () => { if (await confirmDialog({ message: t('{0} mit allen Verbindungen löschen?', asLabel(a)) })) act(() => api('POST', `${API}/asns/bulk-delete`, { ids: [a.id] }), t('ASN gelöscht')); } }
          ],
          cols: [
            { head: 'ASN', col: 'asn', cell: a => editCell(a, 'asn', 'asns') },
            { head: t('Name'), col: 'name', cell: a => editCell(a, 'name', 'asns') },
            { head: t('Beschreibung'), col: 'desc', cell: a => editCell(a, 'description', 'asns') },
            { head: t('Typ'), col: 'atype', cell: a => { const at = asnType(a.asn); return h('td', {}, h('span', { class: `chip tiny t-${at.id}` }, at.label), isDup(a) ? h('span', { class: 'chip tiny warn', title: t('Diese AS-Nummer ist mehrfach vergeben') }, t('mehrfach')) : null); } },
            { head: t('Stages'), col: 'stages', cell: a => h('td', {}, stageToggles(stagesOf(a), v => act(() => api('PUT', `${API}/asns/${a.id}`, { stages: v }), null))) },
            { head: t('Status'), col: 'vstatus', cell: a => statusCell(a, 'asns') },
            { head: t('Upstreams'), col: 'ups', cell: a => linkListCell(a, 'ups') },
            { head: t('Peers'), col: 'peers', cell: a => linkListCell(a, 'peers') },
            { head: t('Dahinter'), col: 'behind', cell: a => h('td', { class: 'num muted' }, String(downstreamsOf(a).length)) },
            { head: t('Netze'), col: 'anets', cell: a => h('td', { class: 'chip-cell' }, ...assignedChips(assignedTo('asn_id', a.id), t('Netze von AS{0}', a.asn))) },
            ...tenantCol('asns')
          ]
        }),
        asnPanel(sel));
    }
    container.replaceChildren(h('div', { class: 'ipam-detail full' },
      h('div', { class: 'ipam-dhead' }, h('div', { class: 'ipam-dtitle' }, icon('mdi-graph-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Autonome Systeme')))),
      head, body));
  }

  // ====================================================================
  // AD-Sites
  // ====================================================================

  function siteDialog(site = null) {
    const name = input(site?.name, { placeholder: t('z. B. Madrid-HQ (ohne Leerzeichen)') });
    const desc = input(site?.description || '', { placeholder: 'optional' });
    const loc = input(site?.location || '', { placeholder: t('Ort, Adresse, Gebäude …') });
    const status = selectEl(Object.entries(REG_STATUS), site?.status || 'active');
    const tf = tenantField(site);
    const values = () => withTenant({ name: name.value, description: desc.value, location: loc.value, status: status.value }, tf);
    modal(site ? t('AD-Site bearbeiten') : t('AD-Site anlegen'),
      h('div', {}, field(t('Name'), name, t('Wie im Active Directory: Buchstaben, Ziffern und Bindestrich.')), tf.el, field(t('Beschreibung'), desc), field(t('Standort'), loc), field(t('Status'), status)),
      t('Speichern'), m => act(() => (site ? api('PUT', `${API}/ad-sites/${site.id}`, values()) : api('POST', `${API}/ad-sites`, values())),
        site ? t('AD-Site gespeichert') : t('AD-Site angelegt'), () => { m.close(); return null; }));
    setTimeout(() => name.focus(), 50);
  }

  // Für das AD werden die Netze gebraucht, an denen eine Site „beginnt“ (das AD nimmt selbst das genaueste Subnetz)
  function adSubnets() {
    const tplSpaces = ctx.templateSpaceIds();
    const out = [];
    for (const n of model().nets.values()) {
      if (tplSpaces.has(n.space_id)) continue;
      const eff = inherited(n, 'ad_site_id').id;
      const up = n.parent ? inherited(n.parent, 'ad_site_id').id : null;
      if (eff && eff !== up) out.push({ n, site: model().adSites.get(eff) });
    }
    return out.sort((a, b) => a.n.family - b.n.family || (a.n.n < b.n.n ? -1 : a.n.n > b.n.n ? 1 : a.n.prefix - b.n.prefix));
  }

  function exportDialog() {
    const list = adSubnets();
    if (!list.length) return toast(t('Noch keine Netze mit AD-Site'), 'error');
    const q = t => `'${String(t).replace(/'/g, "''")}'`;
    const script = [
      '# AD-Subnetze aus dem Leitstand-Netzplan',
      '# Vorhandene Subnetze werden aktualisiert, fehlende angelegt (Modul ActiveDirectory).',
      t('Import-Module ActiveDirectory'),
      '$subnets = @(',
      ...list.map(({ n, site }, i) => t('  @{ Name = {0}; Site = {1}; Description = {2}; Location = {3} }{4}', q(`${n.network}/${n.prefix}`), q(site.name), q(n.name || n.description || ''), q(n.location || site.location || ''), i < list.length - 1 ? ',' : '')),
      ')',
      t('foreach ($s in $subnets) {'),
      '  $p = @{ Site = $s.Site }',
      t('  if ($s.Description) { $p.Description = $s.Description }'),
      t('  if ($s.Location) { $p.Location = $s.Location }'),
      t('  if (Get-ADReplicationSubnet -Filter "Name -eq \'$($s.Name)\'") { Set-ADReplicationSubnet -Identity $s.Name @p }'),
      t('  else { New-ADReplicationSubnet -Name $s.Name @p }'),
      '}'
    ].join('\n');
    const missing = [...new Set(list.map(x => x.site.name))];
    const pre = h('pre', { class: 'ps-script' }, script);
    modal(t('AD-Subnetze als PowerShell'), h('div', {},
      h('p', { class: 'muted small' }, t('{0} Subnetze für {1} Sites. Exportiert wird jeweils das Netz, an dem eine Site beginnt – Unternetze mit derselben Site braucht das AD nicht. Die Sites ({2}) müssen im AD schon existieren.', list.length, missing.length, missing.join(', '))),
      pre), t('Kopieren'), async m => { await copyText(script); toast(t('PowerShell kopiert')); m.close(); }, { wide: true });
  }

  function renderSites(container) {
    const sites = vis([...model().adSites.values()]);
    const tplSpaces = ctx.templateSpaceIds();
    const realNets = [...model().nets.values()].filter(n => !tplSpaces.has(n.space_id) && ctx.spaceVisible(n.space));
    const without = realNets.filter(n => !inherited(n, 'ad_site_id').id).length;
    const tableEl = gridTable({
      kind: 'sites', list: sites, ownerKey: 'sites',
      rowClass: x => `net st-${REG_STATUS_CLASS[x.status] || 'free'}`,
      rowMenu: x => [
        { label: t('Bearbeiten …'), icon: 'mdi-pencil-outline', run: () => siteDialog(x) },
        { label: t('Löschen …'), icon: 'mdi-trash-can-outline', danger: true, run: async () => { if (await confirmDialog({ message: t('AD-Site „{0}“ löschen? Zugeordnete Netze verlieren die Site (Rückgängig möglich).', x.name) })) act(() => api('POST', `${API}/ad-sites/bulk-delete`, { ids: [x.id] }), t('AD-Site gelöscht')); } }
      ],
      cols: [
        { head: t('Name'), col: 'name', cell: x => editCell(x, 'name', 'sites') },
        { head: t('Beschreibung'), col: 'desc', cell: x => editCell(x, 'description', 'sites') },
        { head: t('Standort'), col: 'sloc', cell: x => editCell(x, 'location', 'sites') },
        { head: t('Status'), col: 'vstatus', cell: x => statusCell(x, 'sites') },
        { head: t('Netze'), col: 'snets', cell: x => { const a = assignedTo('ad_site_id', x.id); return a.spaces.length || a.nets.length ? h('td', { class: 'chip-cell' }, ...assignedChips(a, t('Netze der AD-Site {0}', x.name))) : h('td', { class: 'muted' }, t('nicht zugeordnet')); } },
        { head: t('Gilt für'), col: 'stotal', cls: 'num', cell: x => { const n = assignedTo('ad_site_id', x.id).total; return h('td', { class: 'num muted' }, n ? `${n} ${n === 1 ? t('Netz') : t('Netze')}` : '–'); } },
        ...tenantCol('sites')
      ]
    });
    container.replaceChildren(h('div', { class: 'ipam-detail full' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-domain', '', 'sm'), h('span', { class: 'dt-net' }, t('AD-Sites'))),
        h('div', { class: 'net-chips' },
          h('span', { class: 'chip' }, t('{0} Sites', sites.length)),
          h('span', { class: 'chip' }, t('{0} AD-Subnetze', adSubnets().length)),
          without ? h('span', { class: 'chip warn', title: t('Netze, die weder selbst noch geerbt eine AD-Site haben') }, t('{0} Netze ohne Site', without)) : null)),
      h('div', { class: 'ipam-tabbar' },
        h('span', { class: 'muted small' }, t('Zuordnen im Netz oder Bereich unter „AD-Site“ – Unternetze erben, solange sie nichts anderes haben.')),
        h('span', { class: 'tb-space' }),
        h('button', { class: 'btn small-btn', onclick: () => siteDialog() }, t('AD-Site anlegen …')),
        h('button', { class: 'btn small-btn', title: t('Subnetze mit Site als PowerShell (New-/Set-ADReplicationSubnet)'), onclick: exportDialog }, t('PowerShell …')),
        h('button', { class: 'icon-btn', title: t('Spalten anpassen'), onclick: () => customizeColumns('sites') }, icon('mdi-table-cog', 'Spalten', 'sm'))),
      sites.length ? tableEl : h('div', { class: 'ipam-empty muted' }, t('Noch keine AD-Sites – „AD-Site anlegen …“.'))));
  }

  // ====================================================================
  // Standorte
  // ====================================================================

  const refSelectCell = (item, key, endpoint) => {
    const s = lazySelect([['', '–'], ...refOptions(key, item.tenant_id ?? null)], String(item[key] ?? ''));
    s.className = `ref-sel${item[key] ? '' : ' inherited'}`;
    s.addEventListener('click', e => e.stopPropagation());
    s.addEventListener('change', () => act(() => api('PUT', `${API}/${endpoint}/${item.id}`, { [key]: s.value || null })));
    return h('td', {}, s);
  };

  // Zeitzonen-Feld: IANA-Eingabe mit Vorschlagsliste, Uhrzeit-Vorschau und „Aus Adresse ermitteln“
  function tzPicker(cur, getAddr) {
    const zones = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return ['UTC', 'Europe/Vienna', 'Europe/Berlin', 'America/New_York']; } })();
    const valid = z => { if (!z) return true; try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; } };
    const list = h('datalist', { id: `tzlist-${Math.random().toString(36).slice(2, 8)}` }, ['UTC', ...zones].map(z => h('option', { value: z })));
    const inp = input(cur || '', { class: 'mono', placeholder: t('leer = Zeitzone des Leitstands'), list: list.id, autocomplete: 'off' });
    const now = h('span', { class: 'muted small' });
    const found = h('div', { class: 'tz-found' });
    const showNow = () => {
      const z = inp.value.trim();
      inp.classList.toggle('invalid', !valid(z));
      now.textContent = !z ? t('Es gilt die Zeitzone des Leitstands.') : valid(z) ? t('Dort ist es jetzt {0}', `${zf(Date.now(), { weekday: 'short', hour: '2-digit', minute: '2-digit' }, z)} ${zAbbr(Date.now(), z)}`) : t('Unbekannte Zeitzone – bitte aus der Liste wählen');
    };
    inp.addEventListener('input', showNow);
    const pick = z => { inp.value = z; inp.dispatchEvent(new Event('input', { bubbles: true })); };
    const btn = h('button', { type: 'button', class: 'btn small-btn', onclick: async () => {
      const a = getAddr().trim();
      if (!a) { found.replaceChildren(h('span', { class: 'warn-text small' }, t('Bitte zuerst eine Adresse eintragen'))); return; }
      btn.disabled = true; found.replaceChildren(h('span', { class: 'muted small' }, t('Suche …')));
      try {
        const r = await api('GET', `${API}/geo/timezone?q=${encodeURIComponent(a)}`);
        const c = r.candidates || [];
        const zs = [...new Set(c.map(x => x.tz))];
        if (!c.length) found.replaceChildren(h('span', { class: 'warn-text small' }, t('Zu dieser Adresse nichts gefunden – genauer schreiben (z. B. mit Ort und Land) oder Zeitzone von Hand wählen.')));
        else if (zs.length === 1) {
          pick(zs[0]);
          found.replaceChildren(h('span', { class: 'small' }, t('Gefunden: {0}', c[0].label), c.length > 1 ? h('span', { class: 'muted' }, ` · ${t('{0} Treffer, alle in {1}', c.length, zs[0])}`) : ''));
        } else {
          found.replaceChildren(h('div', { class: 'muted small' }, t('Mehrere Treffer in verschiedenen Zeitzonen – bitte wählen:')),
            ...c.map(x => h('button', { type: 'button', class: 'tz-cand', onclick: () => { pick(x.tz); found.replaceChildren(h('span', { class: 'small' }, t('Gefunden: {0}', x.label))); } },
              h('span', { class: 'mono' }, x.tz), h('span', { class: 'muted small' }, x.label))));
        }
        if (c.length) found.append(h('div', { class: 'muted small' }, t('Quelle: {0} (© OpenStreetMap-Mitwirkende)', r.source)));
      } catch (e) { found.replaceChildren(h('span', { class: 'warn-text small' }, e.message || String(e))); }
      btn.disabled = false;
    } }, t('Aus Adresse ermitteln'));
    showNow();
    const el = h('div', { class: 'tz-picker' },
      h('div', { class: 'tz-row' }, inp, btn), list, now, found,
      h('div', { class: 'muted small' }, t('Zum Ermitteln wird nur die Adresse an den Adressdienst geschickt (Standard: OpenStreetMap Nominatim); die Zeitzone dazu bestimmt der Leitstand selbst.')));
    return { el, inp, value: () => inp.value.trim(), valid: () => valid(inp.value.trim()) };
  }

  // Kleiner Dialog nur für Adresse und Zeitzone (Klick auf die Zeitzonen-Zelle)
  function tzDialog(loc) {
    const addr = input(loc.address || '', { placeholder: t('Straße, Ort, Land') });
    const tz = tzPicker(loc.timezone, () => addr.value);
    modal(t('Zeitzone für „{0}“', loc.name), h('div', {},
      field(t('Adresse'), addr),
      field(t('Zeitzone'), tz.el, t('Probes an diesem Standort zeigen ihre Verläufe in dieser Ortszeit'))),
    t('Speichern'), m => {
      if (!tz.valid()) { toast(t('Unbekannte Zeitzone – bitte aus der Liste wählen'), 'error'); return; }
      const body = { timezone: tz.value() };
      if (addr.value !== (loc.address || '')) body.address = addr.value;
      return act(() => api('PUT', `${API}/locations/${loc.id}`, body), t('Standort gespeichert'), () => { m.close(); return null; });
    });
    setTimeout(() => addr.value ? tz.inp.focus() : addr.focus(), 50);
  }

  function locationDialog(loc = null) {
    const name = input(loc?.name, { placeholder: t('z. B. Madrid Zentrale') });
    const code = input(loc?.code || '', { class: 'mono', placeholder: t('z. B. MAD') });
    const addr = input(loc?.address || '', { placeholder: t('Straße, Ort') });
    const contact = input(loc?.contact || '', { placeholder: t('Name, Telefon, E-Mail') });
    const desc = h('textarea', { rows: 2 }, loc?.description || '');
    // Zeitzone (IANA) – leer = Zeitzone des Leitstands; auf Wunsch aus der Adresse ermittelt
    const tz = tzPicker(loc?.timezone, () => addr.value);
    const devMatch = input(loc?.dev_match || '', { class: 'mono', placeholder: t('z. B. ^GAS- oder (hofgastein|ATGASHO)') });
    const refs = {};
    const fill = () => {
      for (const [key, s] of Object.entries(refs)) {
        const cur = s.value || String(loc?.[key] ?? '');
        const opts = [['', '–'], ...refOptions(key, tf.holder())];
        s.replaceChildren(...opts.map(([v, l]) => h('option', { value: v }, l)));
        s.value = opts.some(([v]) => v === cur) ? cur : '';
      }
    };
    const tf = tenantField(loc, () => fill());
    const group = refs.vlan_group_id = selectEl([], '');
    const asn = refs.asn_id = selectEl([], '');
    const site = refs.ad_site_id = selectEl([], '');
    fill();
    const status = selectEl(Object.entries(REG_STATUS), loc?.status || 'active');
    const values = () => withTenant({
      name: name.value, code: code.value, address: addr.value, contact: contact.value, description: desc.value, status: status.value,
      vlan_group_id: group.value || null, asn_id: asn.value || null, ad_site_id: site.value || null, timezone: tz.value(), dev_match: devMatch.value.trim()
    }, tf);
    modal(loc ? t('Standort bearbeiten') : t('Standort anlegen'), h('div', {},
      h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Kürzel'), code, t('Erscheint im Baum'))),
      field(t('Adresse'), addr), field(t('Kontakt'), contact),
      field(t('Zeitzone'), tz.el, t('z. B. Europe/Vienna oder America/New_York – Probes an diesem Standort zeigen ihre Verläufe in dieser Ortszeit')),
      field(t('Geräte-Muster (Monitoring)'), devMatch, t('Regulärer Ausdruck auf den Gerätenamen: Geräte aus dem Monitoring ohne eigenen Standort und ohne Rack, deren Name passt, gehören zu diesem Standort.')),
      tf.el, field(t('Beschreibung'), desc),
      h('div', { class: 'section-title' }, t('Gilt für alle Netze dieses Standorts')),
      h('div', { class: 'ipam-two' }, field(t('VLAN-Gruppe'), group), field('ASN', asn)),
      h('div', { class: 'ipam-two' }, field(t('AD-Site'), site), field(t('Status'), status)),
      h('p', { class: 'muted small' }, t('Netze bekommen VLAN-Gruppe, ASN und AD-Site vom Standort, solange sie selbst nichts anderes eingetragen haben.'))),
    t('Speichern'), m => !tz.valid() ? toast(t('Unbekannte Zeitzone – bitte aus der Liste wählen'), 'error') : act(() => (loc ? api('PUT', `${API}/locations/${loc.id}`, values()) : api('POST', `${API}/locations`, values())),
      loc ? t('Standort gespeichert') : t('Standort angelegt'), () => { m.close(); return null; }), { wide: true });
    setTimeout(() => name.focus(), 50);
  }

  function renderLocations(container) {
    const list = vis([...model().locations.values()]);
    const counts = ctx.netIndex().counts;
    const tableEl = gridTable({
      kind: 'locations', list, ownerKey: 'locations',
      rowClass: x => `net st-${REG_STATUS_CLASS[x.status] || 'free'}`,
      rowMenu: x => [
        { label: t('Bearbeiten …'), icon: 'mdi-pencil-outline', run: () => locationDialog(x) },
        { label: t('Zeitzone …'), icon: 'mdi-earth', run: () => tzDialog(x) },
        { label: t('Löschen …'), icon: 'mdi-trash-can-outline', danger: true, run: async () => { if (await confirmDialog({ message: t('Standort „{0}“ löschen? Zugeordnete Netze verlieren den Standort (Rückgängig möglich).', x.name) })) act(() => api('POST', `${API}/locations/bulk-delete`, { ids: [x.id] }), t('Standort gelöscht')); } }
      ],
      cols: [
        { head: t('Name'), col: 'name', cell: x => editCell(x, 'name', 'locations') },
        { head: t('Kürzel'), col: 'code', cell: x => editCell(x, 'code', 'locations') },
        { head: t('Adresse'), col: 'laddr', cell: x => editCell(x, 'address', 'locations') },
        { head: t('Kontakt'), col: 'contact', cell: x => editCell(x, 'contact', 'locations') },
        { head: t('Zeitzone'), col: 'ltz', cell: x => h('td', { class: `tz-cell ${x.timezone ? 'mono small' : 'muted small'}`, title: t('Zeitzone einstellen …'), onclick: e => { e.stopPropagation(); tzDialog(x); } }, x.timezone || t('Leitstand'), h('span', { class: 'tz-edit' }, icon('mdi-pencil-outline', '', 'sm'))) },
        { head: t('VLAN-Gruppe'), col: 'vgrp', cell: x => refSelectCell(x, 'vlan_group_id', 'locations') },
        { head: 'ASN', col: 'asn', cell: x => refSelectCell(x, 'asn_id', 'locations') },
        { head: t('AD-Site'), col: 'site', cell: x => refSelectCell(x, 'ad_site_id', 'locations') },
        { head: t('Status'), col: 'vstatus', cell: x => statusCell(x, 'locations') },
        { head: t('Netze'), col: 'lnets', cell: x => { const a = assignedTo('location_id', x.id); return a.spaces.length || a.nets.length || a.addrs.length ? h('td', { class: 'chip-cell' }, ...assignedChips(a, t('Netze am Standort {0}', x.code ? `${x.name} (${x.code})` : x.name))) : h('td', { class: 'muted' }, t('nicht zugeordnet')); } },
        { head: t('Gilt für'), col: 'ltotal', cls: 'num', cell: x => { const n = assignedTo('location_id', x.id).total; return h('td', { class: 'num muted' }, n ? `${n} ${n === 1 ? t('Netz') : t('Netze')}` : '–'); } },
        ...tenantCol('locations')
      ]
    });
    container.replaceChildren(h('div', { class: 'ipam-detail full' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-map-marker-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Standorte'))),
        h('div', { class: 'net-chips' },
          h('span', { class: 'chip' }, t('{0} Standorte', list.length)),
          counts.multi ? h('span', { class: 'chip', title: t('Linknetze zwischen Standorten, Anycast') }, counts.multi === 1 ? t('1 Netz an mehreren Standorten') : t('{0} Netze an mehreren Standorten', counts.multi)) : null,
          counts.none ? h('span', { class: 'chip transit', title: t('Bewusst ohne Standort (Transit/Provider)') }, t('{0} Transit-Netze', counts.none)) : null,
          counts.unassigned ? h('span', { class: 'chip warn', title: t('Weder selbst noch geerbt einem Standort zugeordnet') }, t('{0} Netze ohne Zuordnung', counts.unassigned)) : null)),
      h('div', { class: 'ipam-tabbar' },
        h('span', { class: 'muted small' }, t('Ein Standort bündelt VLAN-Gruppe, ASN und AD-Site. Netze ordnest du im Netz zu – auch „mehrere Standorte“ (Linknetz, Anycast) oder „kein Standort“ (Transit).')),
        h('span', { class: 'tb-space' }),
        h('button', { class: 'btn small-btn', onclick: () => locationDialog() }, t('Standort anlegen …')),
        h('button', { class: 'icon-btn', title: t('Spalten anpassen'), onclick: () => customizeColumns('locations') }, icon('mdi-table-cog', 'Spalten', 'sm'))),
      list.length ? tableEl : h('div', { class: 'ipam-empty muted' }, t('Noch keine Standorte – „Standort anlegen …“.'))));
  }

  // ====================================================================
  // VRFs
  // ====================================================================

  // Überschneidungen: Netze aus verschiedenen Bereichen, die sich im selben VRF überlappen
  function vrfConflicts() {
    const tplSpaces = ctx.templateSpaceIds();
    const groups = new Map();
    for (const n of model().nets.values()) {
      if (tplSpaces.has(n.space_id)) continue;
      // Ohne VRF (global) zählen nur Überschneidungen innerhalb eines Mandanten – verschiedene Firmen dürfen dieselben Netze haben
      const vrfId = inherited(n, 'vrf_id').id ?? 0;
      const k = `${vrfId}:${n.family}:${vrfId ? '' : n.space.tenant_id ?? ''}`;
      if (!vrfId && !visibleTenant(n.space.tenant_id)) continue;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(n);
    }
    const out = new Map(); // vrfId (0 = global) -> [[a, b], …]
    for (const [k, list] of groups) {
      const vrf = Number(k.split(':')[0]);
      list.sort((a, b) => (a.n < b.n ? -1 : a.n > b.n ? 1 : a.prefix - b.prefix));
      const active = [];
      const pairs = out.get(vrf) || [];
      for (const n of list) {
        for (let i = active.length - 1; i >= 0; i--) if (active[i].last < n.n) active.splice(i, 1);
        for (const a of active) if (a.space_id !== n.space_id && pairs.length < 500) pairs.push([a, n]);
        active.push(n);
      }
      out.set(vrf, pairs);
    }
    return out;
  }

  function vrfDialog(v = null) {
    const name = input(v?.name, { placeholder: t('z. B. KUNDE-A, MGMT') });
    const rd = input(v?.rd || '', { class: 'mono', placeholder: '65000:10' });
    const rti = input(v?.rt_import || '', { class: 'mono', placeholder: '65000:10, 65000:99' });
    const rte = input(v?.rt_export || '', { class: 'mono', placeholder: '65000:10' });
    const desc = input(v?.description || '', { placeholder: 'optional' });
    const status = selectEl(Object.entries(REG_STATUS), v?.status || 'active');
    const tf = tenantField(v);
    const values = () => withTenant({ name: name.value, rd: rd.value, rt_import: rti.value, rt_export: rte.value, description: desc.value, status: status.value }, tf);
    modal(v ? t('VRF bearbeiten') : t('VRF anlegen'), h('div', {}, tf.el,
      h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Route Distinguisher'), rd, t('ASN:Nummer oder IP:Nummer'))),
      h('div', { class: 'ipam-two' }, field(t('RT Import'), rti, t('mehrere mit Komma')), field(t('RT Export'), rte)),
      field(t('Beschreibung'), desc), field(t('Status'), status)),
    t('Speichern'), m => act(() => (v ? api('PUT', `${API}/vrfs/${v.id}`, values()) : api('POST', `${API}/vrfs`, values())), v ? t('VRF gespeichert') : t('VRF angelegt'), () => { m.close(); return null; }), { wide: true });
    setTimeout(() => name.focus(), 50);
  }

  let vrfSel = null; // für die Liste der Überschneidungen: VRF-ID, 0 = global
  function renderVrfs(container) {
    const list = vis([...model().vrfs.values()]);
    const conflicts = vrfConflicts();
    const conflictCell = id => {
      const c = conflicts.get(id) || [];
      return c.length
        ? h('td', {}, h('button', { class: 'use-count warn', onclick: e => { e.stopPropagation(); vrfSel = id; renderVrfs(container); } }, `${c.length}${c.length >= 500 ? '+' : ''}`))
        : h('td', { class: 'muted' }, t('keine'));
    };
    const tableEl = gridTable({
      kind: 'vrfs', list, ownerKey: 'vrfs',
      rowClass: x => `net st-${REG_STATUS_CLASS[x.status] || 'free'}`,
      rowMenu: x => [
        { label: t('Bearbeiten …'), icon: 'mdi-pencil-outline', run: () => vrfDialog(x) },
        { label: t('Löschen …'), icon: 'mdi-trash-can-outline', danger: true, run: async () => { if (await confirmDialog({ message: t('VRF „{0}“ löschen? Zugeordnete Netze und Bereiche verlieren das VRF (Rückgängig möglich).', x.name) })) act(() => api('POST', `${API}/vrfs/bulk-delete`, { ids: [x.id] }), t('VRF gelöscht')); } }
      ],
      cols: [
        { head: t('Name'), col: 'name', cell: x => editCell(x, 'name', 'vrfs') },
        { head: 'RD', col: 'rd', cell: x => editCell(x, 'rd', 'vrfs') },
        { head: t('RT Import'), col: 'rti', cell: x => editCell(x, 'rt_import', 'vrfs') },
        { head: t('RT Export'), col: 'rte', cell: x => editCell(x, 'rt_export', 'vrfs') },
        { head: t('Beschreibung'), col: 'desc', cell: x => editCell(x, 'description', 'vrfs') },
        { head: t('Status'), col: 'vstatus', cell: x => statusCell(x, 'vrfs') },
        { head: t('Netze'), col: 'vnets', cell: x => { const a = assignedTo('vrf_id', x.id); return a.spaces.length || a.nets.length ? h('td', { class: 'chip-cell' }, ...assignedChips(a, t('Netze im VRF {0}', x.name))) : h('td', { class: 'muted' }, t('nicht zugeordnet')); } },
        { head: t('Überschneidungen'), col: 'conf', cell: x => conflictCell(x.id) },
        ...tenantCol('vrfs')
      ]
    });
    const global = conflicts.get(0) || [];
    const shown = vrfSel === null ? null : conflicts.get(vrfSel) || [];
    const netBtn = n => h('button', { class: 'chip net-chip', title: `${n.space.name}${n.name ? ` · ${n.name}` : ''}`, onclick: () => goToNet(n) }, `${n.network}/${n.prefix}`);
    container.replaceChildren(h('div', { class: 'ipam-detail full' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-router-network', '', 'sm'), h('span', { class: 'dt-net' }, t('VRFs'))),
        h('div', { class: 'net-chips' },
          h('span', { class: 'chip' }, t('{0} VRFs', list.length)),
          h('button', {
            class: `chip${global.length ? ' warn' : ''}`, title: t('Netze ohne VRF (globale Routingtabelle), die sich zwischen Bereichen überschneiden'),
            onclick: () => { vrfSel = 0; renderVrfs(container); }
          }, t('Global: {0}', global.length ? t('{0}{1} Überschneidungen', global.length, global.length >= 500 ? '+' : '') : t('keine Überschneidungen'))))),
      h('div', { class: 'ipam-tabbar' },
        h('span', { class: 'muted small' }, t('VRF im Netz oder Bereich zuordnen (wird vererbt). Überschneidung = gleiche Adressen in verschiedenen Bereichen im selben VRF.')),
        h('span', { class: 'tb-space' }),
        h('button', { class: 'btn small-btn', onclick: () => vrfDialog() }, t('VRF anlegen …')),
        h('button', { class: 'icon-btn', title: t('Spalten anpassen'), onclick: () => customizeColumns('vrfs') }, icon('mdi-table-cog', 'Spalten', 'sm'))),
      list.length ? tableEl : h('div', { class: 'ipam-empty muted' }, t('Noch keine VRFs – „VRF anlegen …“.')),
      shown ? h('div', { class: 'vrf-conflicts' },
        h('div', { class: 'reg-side-head' },
          h('span', { class: 'section-title' }, t('Überschneidungen {0}: {1}', vrfSel ? t('in VRF {0}', refName('vrf_id', vrfSel)) : t('ohne VRF (global)'), shown.length)),
          h('button', { class: 'icon-btn', title: t('Schließen'), onclick: () => { vrfSel = null; renderVrfs(container); } }, ctx.svgIcon('close'))),
        shown.length ? shown.slice(0, 200).map(([a, b]) => h('div', { class: 'conflict-row' },
          netBtn(a), h('span', { class: 'muted small' }, a.space.name), h('span', { class: 'muted' }, '↔'), netBtn(b), h('span', { class: 'muted small' }, b.space.name)))
          : h('div', { class: 'muted small' }, t('Keine.')),
        shown.length > 200 ? h('div', { class: 'muted small' }, t('… und {0} weitere', shown.length - 200)) : null) : null));
  }

  // ====================================================================
  // Eigene Felder
  // ====================================================================

  const FIELD_TYPES = { text: t('Text'), number: t('Zahl'), date: t('Datum'), datetime: t('Datum + Uhrzeit'), select: t('Auswahl') };
  const FIELD_TARGETS = { nets: t('Netze'), addresses: t('Adressen'), both: t('Netze und Adressen') };

  function fieldEditDialog(f = null, after) {
    const name = input(f?.name, { placeholder: t('z. B. Verantwortlich, Ticket, Kostenstelle') });
    const target = selectEl(Object.entries(FIELD_TARGETS), f?.target || 'nets');
    const type = selectEl(Object.entries(FIELD_TYPES), f?.type || 'text');
    const options = input(f?.options || '', { placeholder: t('Produktion, Test, Labor') });
    const inherit = h('input', { type: 'checkbox', checked: !!f?.inherit });
    const visible = h('input', { type: 'checkbox', checked: f ? f.visible !== false : true });
    const optField = field(t('Auswahlwerte'), options, t('mit Komma getrennt'));
    const paint = () => { optField.hidden = type.value !== 'select'; };
    type.addEventListener('change', paint);
    paint();
    const tf = tenantField(f);
    const values = () => withTenant({ name: name.value, target: target.value, type: type.value, options: options.value, inherit: inherit.checked, visible: visible.checked }, tf);
    modal(f ? t('Feld „{0}“ bearbeiten', f.name) : t('Eigenes Feld anlegen'), h('div', {},
      field(t('Name'), name), h('div', { class: 'ipam-two' }, field(t('Gilt für'), target), field(t('Typ'), type)), optField, tf.el,
      h('label', { class: 'check-row' }, inherit, h('span', {}, t('Vererben – Unternetze und Adressen übernehmen den Wert, solange sie keinen eigenen haben'))),
      h('label', { class: 'check-row' }, visible, h('span', {}, t('Standardmäßig als Spalte sichtbar – sonst nur einblendbar (Spalten wählen)')))),
    t('Speichern'), m => act(() => (f ? api('PUT', `${API}/fields/${f.id}`, values()) : api('POST', `${API}/fields`, values())),
      f ? t('Feld gespeichert') : t('Feld angelegt'), () => { m.close(); after?.(); return null; }));
    setTimeout(() => name.focus(), 50);
  }

  // Attribut-Verwaltung: eigene Felder mit Verwendung. Ein befülltes Feld lässt sich nur zusammen mit einer
  // Bereinigung aller Werte löschen.
  // Mehrfachauswahl in der Attribut-Liste (bleibt über Neuzeichnen erhalten)
  const fieldPick = new Set();
  function renderFields(container) {
    const list = vis(model().customFields);
    for (const id of [...fieldPick]) if (!list.some(f => f.id === id)) fieldPick.delete(id);
    const repaint = () => renderFields(container);
    const hasTenants = model().tenants.length > 0;
    const used = f => (f.usage?.nets || 0) + (f.usage?.addresses || 0);
    const clearDialog = f => modal(t('Werte von „{0}“ bereinigen', f.name),
      h('div', {}, h('p', {}, t('Entfernt den Wert von „{0}“ bei {1} Netzen und {2} Adressen. Das Feld selbst bleibt bestehen.', f.name, f.usage?.nets || 0, f.usage?.addresses || 0)),
        h('div', { class: 'help' }, t('Rückgängig ist jederzeit möglich (Strg+Z).'))),
      t('Bereinigen'), m => act(() => api('POST', `${API}/fields/${f.id}/clear`), r => t('{0} Werte entfernt', r.cleared), () => { m.close(); return null; }));
    const deleteDialog = f => {
      const n = used(f);
      if (!n) {
        return confirmDialog({ message: t('Feld „{0}“ löschen? Es ist nirgends befüllt.', f.name) })
          .then(ok => ok && act(() => api('DELETE', `${API}/fields/${f.id}`), t('Feld gelöscht')));
      }
      const confirmIn = input('', { placeholder: f.name });
      const m = modal(t('Feld „{0}“ löschen', f.name),
        h('div', {},
          h('p', { class: 'warn-text' }, t('„{0}“ wird noch verwendet: bei {1} Netzen und {2} Adressen ist ein Wert eingetragen.', f.name, f.usage?.nets || 0, f.usage?.addresses || 0)),
          h('p', {}, t('Löschen geht nur zusammen mit einer vollständigen Bereinigung: alle {0} Werte werden entfernt, danach das Feld.', n)),
          field(t('Zur Bestätigung den Feldnamen eingeben'), confirmIn),
          h('div', { class: 'help' }, t('Rückgängig ist jederzeit möglich (Strg+Z).'))),
        t('Bereinigen und löschen'), mm => {
          if (confirmIn.value.trim() !== f.name) return toast(t('Bitte den Feldnamen genau eingeben'), 'error');
          act(() => api('DELETE', `${API}/fields/${f.id}?mode=cleanup`), r => t('Feld gelöscht, {0} Werte bereinigt', r.cleared), () => { mm.close(); return null; });
        });
      m.overlay.querySelector('.modal-foot .btn.primary')?.classList.add('danger');
      setTimeout(() => confirmIn.focus(), 50);
      return m;
    };
    // Sammelaktionen für markierte Felder
    const chosen = list.filter(f => fieldPick.has(f.id));
    const bulkSet = (set, msg) => act(() => api('POST', `${API}/fields/bulk`, { ids: chosen.map(f => f.id), set }), msg);
    const bulkBar = () => {
      if (!chosen.length) return null;
      const nUsed = chosen.filter(f => used(f)).length;
      const pick = (opts, label, apply) => {
        const sel = selectEl([['', label], ...opts], '');
        sel.addEventListener('change', () => { if (sel.value !== '') apply(sel.value); });
        return sel;
      };
      return h('div', { class: 'bulk-bar fields-bulk' },
        h('span', { class: 'bulk-count' }, t('{0} ausgewählt', chosen.length)),
        hasTenants ? pick(tenantOptions().map(([v, l]) => [v === '' ? 'g' : v, l]), t('Mandant …'), v => bulkSet({ tenant_id: v === 'g' ? null : Number(v) }, t('Mandant geändert'))) : null,
        pick(Object.entries(FIELD_TARGETS), t('Gilt für …'), v => bulkSet({ target: v }, t('Gespeichert'))),
        pick([['1', t('sichtbar')], ['0', t('einblendbar')]], t('Spalte …'), v => bulkSet({ visible: v === '1' }, t('Gespeichert'))),
        pick([['1', t('ja')], ['0', t('nein')]], t('Vererbt …'), v => bulkSet({ inherit: v === '1' }, t('Gespeichert'))),
        h('span', { class: 'tb-space' }),
        nUsed ? h('button', { class: 'btn small-btn', onclick: async () => {
          if (!await confirmDialog({ message: t('Alle Werte der {0} markierten Felder entfernen? Die Felder bleiben. (Rückgängig möglich)', chosen.length), confirmText: t('Bereinigen') })) return;
          act(async () => { let n = 0; for (const f of chosen.filter(x => used(x))) n += (await api('POST', `${API}/fields/${f.id}/clear`)).cleared || 0; return { cleared: n }; }, r => t('{0} Werte entfernt', r.cleared));
        } }, t('Bereinigen …')) : null,
        h('button', { class: 'btn small-btn danger', onclick: async () => {
          const ok = await confirmDialog({ message: nUsed
            ? t('{0} Felder löschen? {1} davon sind noch befüllt – ihre Werte werden dabei entfernt. (Rückgängig möglich)', chosen.length, nUsed)
            : t('{0} Felder löschen? (Rückgängig möglich)', chosen.length), confirmText: t('Löschen') });
          if (!ok) return;
          act(() => api('POST', `${API}/fields/bulk-delete`, { ids: chosen.map(f => f.id), cleanup: true }), r => t('{0} Felder gelöscht{1}', r.deleted, r.cleared ? t(', {0} Werte bereinigt', r.cleared) : ''));
        } }, t('Löschen …')),
        h('button', { class: 'icon-btn', title: t('Auswahl aufheben'), onclick: () => { fieldPick.clear(); repaint(); } }, '✕'));
    };
    const allBox = h('input', { type: 'checkbox', checked: list.length > 0 && chosen.length === list.length, title: t('Alle markieren'),
      onchange: e => { if (e.target.checked) list.forEach(f => fieldPick.add(f.id)); else fieldPick.clear(); repaint(); } });
    const rows = list.map(f => {
      const n = used(f);
      return h('tr', { class: `row${fieldPick.has(f.id) ? ' picked' : ''}` },
        h('td', { class: 'pick-cell' }, h('input', { type: 'checkbox', checked: fieldPick.has(f.id), onchange: e => { if (e.target.checked) fieldPick.add(f.id); else fieldPick.delete(f.id); repaint(); } })),
        h('td', {}, h('b', {}, f.name)),
        h('td', { class: 'mono muted' }, f.key),
        h('td', {}, FIELD_TYPES[f.type]),
        h('td', {}, FIELD_TARGETS[f.target]),
        hasTenants ? h('td', {}, f.tenant_id ? tenantNameOf(f.tenant_id) : h('span', { class: 'faint' }, t('global'))) : null,
        h('td', {}, f.inherit ? t('ja') : h('span', { class: 'faint' }, t('nein'))),
        h('td', {}, f.visible !== false ? t('sichtbar') : h('span', { class: 'faint' }, t('einblendbar'))),
        h('td', { class: 'small' }, f.type === 'select' ? f.options : h('span', { class: 'faint' }, '–')),
        h('td', {}, n
          ? h('span', { class: 'use-count' }, [f.usage.nets ? (f.usage.nets === 1 ? t('1 Netz') : t('{0} Netze', f.usage.nets)) : '', f.usage.addresses ? (f.usage.addresses === 1 ? t('1 Adresse') : t('{0} Adressen', f.usage.addresses)) : ''].filter(Boolean).join(' · '))
          : h('span', { class: 'faint' }, t('nicht verwendet'))),
        h('td', { class: 'field-actions' },
          h('button', { class: 'btn small-btn', onclick: () => fieldEditDialog(f) }, t('Bearbeiten')),
          h('button', { class: 'btn small-btn', disabled: !n, title: t('Alle Werte entfernen, Feld behalten'), onclick: () => clearDialog(f) }, t('Bereinigen …')),
          h('button', { class: `btn small-btn${n ? '' : ' danger'}`, title: n ? t('Wird verwendet – Löschen nur mit Bereinigung') : t('Löschen'), onclick: () => deleteDialog(f) },
            n ? t('Löschen (mit Bereinigung) …') : t('Löschen …'))));
    });
    container.replaceChildren(h('div', { class: 'ipam-detail full' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-form-textbox', '', 'sm'), h('span', { class: 'dt-net' }, t('Attribute'))),
        h('div', { class: 'net-chips' }, h('span', { class: 'chip' }, list.length === 1 ? t('1 Feld') : t('{0} Felder', list.length)))),
      h('div', { class: 'ipam-tabbar' },
        h('span', { class: 'muted small' }, t('Eigene Felder für Netze und Adressen. Sie erscheinen als Spalten, in den Dialogen, der Sammelleiste und beim Kopieren/Einfügen. Befüllte Felder lassen sich nur mit Bereinigung löschen.')),
        h('span', { class: 'tb-space' }),
        h('button', { class: 'btn small-btn', onclick: () => fieldEditDialog() }, t('Feld anlegen …'))),
      bulkBar(),
      list.length
        ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table fields-table' },
          h('thead', {}, h('tr', {}, h('th', { class: 'pick-cell' }, allBox), [t('Name'), t('Schlüssel (API)'), t('Typ'), t('Gilt für'), ...(hasTenants ? [t('Mandant')] : []), t('Vererbt'), t('Spalte'), t('Auswahlwerte'), t('Verwendung'), ''].map(x => h('th', {}, x)))),
          h('tbody', {}, rows)))
        : h('div', { class: 'ipam-empty muted' }, t('Noch keine eigenen Felder – „Feld anlegen …“, z. B. Verantwortlich, Ticket oder Kostenstelle.'))));
  }

  // ====================================================================
  // Sicherheitszonen
  // ====================================================================

  const ZONE_COLORS = ['#6f8fb0', '#7aa37a', '#c2ad83', '#b07a6f', '#9a7fb0', '#6fa8a3', '#a3a3a3', '#b0906f'];
  function zoneDialog(z = null) {
    const name = input(z?.name, { placeholder: t('z. B. DMZ, Intern, Management, Gäste') });
    const level = input(z?.level || '', { placeholder: t('z. B. untrusted, trusted, restricted') });
    const desc = h('textarea', { rows: 3 }, z?.description || '');
    let color = z?.color || ZONE_COLORS[model().zones.size % ZONE_COLORS.length];
    const swatches = h('div', { class: 'swatches' });
    const paint = () => swatches.replaceChildren(...ZONE_COLORS.map(c => h('button', { type: 'button', class: `swatch${c === color ? ' on' : ''}`, style: { background: c }, onclick: () => { color = c; paint(); } })),
      h('input', { type: 'color', value: color, class: 'swatch-custom', title: t('Eigene Farbe'), oninput: e => { color = e.target.value; } }));
    paint();
    const tf = tenantField(z);
    modal(z ? t('Zone „{0}“ bearbeiten', z.name) : t('Sicherheitszone anlegen'), h('div', {},
      h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Stufe / Vertrauen'), level)), tf.el,
      field(t('Farbe'), swatches),
      field(t('Beschreibung'), desc, t('Was die Zone ausmacht (Regeln, Firewall-Zone, Verantwortliche …) – wird später erweitert.'))),
    t('Speichern'), m => act(() => (z ? api('PUT', `${API}/zones/${z.id}`, withTenant({ name: name.value, level: level.value, color, description: desc.value }, tf))
      : api('POST', `${API}/zones`, withTenant({ name: name.value, level: level.value, color, description: desc.value }, tf))), z ? t('Zone gespeichert') : t('Zone angelegt'), () => { m.close(); return null; }));
    setTimeout(() => name.focus(), 50);
  }

  function renderZones(container) {
    const list = vis([...model().zones.values()]);
    const idx = ctx.netIndex();
    const netsOf = z => idx.byZone.get(z.id) || [];
    const without = idx.withoutZone;
    const tableEl = gridTable({
      kind: 'zones', list, ownerKey: 'zones',
      rowClass: () => 'net',
      rowMenu: z => [
        { label: t('Bearbeiten …'), icon: 'mdi-pencil-outline', run: () => zoneDialog(z) },
        { label: t('Löschen …'), icon: 'mdi-trash-can-outline', danger: true, run: async () => { if (await confirmDialog({ message: t('Zone „{0}“ löschen? {1} Netze sind dann keiner Zone mehr zugeordnet (Rückgängig möglich).', z.name, netsOf(z).length) })) act(() => api('POST', `${API}/zones/bulk-delete`, { ids: [z.id] }), t('Zone gelöscht')); } }
      ],
      cols: [
        { head: t('Name'), col: 'name', cell: z => { const td = editCell(z, 'name', 'zones'); td.prepend(zoneDot(z)); return td; } },
        { head: t('Farbe'), col: 'zcolor', cell: z => h('td', {}, h('button', { class: 'swatch small on', style: { background: z.color || 'var(--muted)' }, title: t('Farbe ändern'), onclick: e => { e.stopPropagation(); zoneDialog(z); } })) },
        { head: t('Stufe'), col: 'level', cell: z => editCell(z, 'level', 'zones') },
        { head: t('Beschreibung'), col: 'desc', cell: z => editCell(z, 'description', 'zones') },
        {
          head: t('Netze'), col: 'znets', cell: z => {
            const nets = netsOf(z);
            return nets.length ? h('td', { class: 'chip-cell' }, ...assignedChips({ spaces: [], nets }, t('Netze der Zone {0}', z.name))) : h('td', { class: 'faint' }, t('keine Netze'));
          }
        },
        ...tenantCol('zones')
      ]
    });
    container.replaceChildren(h('div', { class: 'ipam-detail full' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-shield-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Sicherheitszonen'))),
        h('div', { class: 'net-chips' }, h('span', { class: 'chip' }, list.length === 1 ? t('1 Zone') : t('{0} Zonen', list.length)), h('span', { class: 'chip' }, t('{0} Netze ohne Zone', without)))),
      h('div', { class: 'ipam-tabbar' },
        h('span', { class: 'muted small' }, t('Ein Netz gehört keiner oder genau einer Zone an (Spalte „Zone“ in der Netz-Tabelle, Netz-Dialog oder Sammelleiste). Zonen werden nicht vererbt.')),
        h('span', { class: 'tb-space' }),
        h('button', { class: 'btn small-btn', onclick: () => zoneDialog() }, t('Zone anlegen …')),
        h('button', { class: 'icon-btn', title: t('Spalten anpassen'), onclick: () => customizeColumns('zones') }, icon('mdi-table-cog', 'Spalten', 'sm'))),
      list.length ? tableEl : h('div', { class: 'ipam-empty muted' }, t('Noch keine Zonen – „Zone anlegen …“, z. B. DMZ, Intern, Management.'))));
  }

  return { renderVlans, renderAsns, renderSites, renderLocations, renderVrfs, renderFields, renderZones };
}
