import { t } from './i18n.js';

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
    act, gridTable, editCell, statusCell, footer, field, input, selectEl, showMenu, goToNet, goToSpace, customizeColumns, inherited,
    effLocation, refName, refOptions } = ctx;
  const model = () => ctx.model();
  const load = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, v); } catch { /* egal */ } };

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
      if (n.vlan_id === null || n.vlan_id === undefined || tplSpaces.has(n.space_id)) continue;
      used.push({ n, vid: n.vlan_id, g: inherited(n, 'vlan_group_id').id });
    }
    const registered = new Set(vlans.map(v => `${v.group_id ?? ''}:${v.vid}`));
    const anywhere = new Set(vlans.map(v => v.vid));
    const forVlan = v => used.filter(u => u.vid === v.vid && (u.g === v.group_id || u.g === null)).map(u => u.n);
    // nicht erfasst: Gruppe des Netzes kennt die ID nicht (ohne Gruppe: nirgends erfasst)
    const unknown = new Map();
    for (const u of used) {
      const missing = u.g === null ? !anywhere.has(u.vid) : !registered.has(`${u.g}:${u.vid}`);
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
    modal(group ? t('VLAN-Gruppe bearbeiten') : t('VLAN-Gruppe anlegen'),
      h('div', {}, field(t('Name'), name), field(t('Beschreibung'), desc, t('Eine Gruppe ist ein eigener VLAN-Bereich (z. B. je Standort oder Switch-Domäne) – dieselbe VLAN-ID darf es in mehreren Gruppen geben.'))),
      t('Speichern'), m => act(() => (group ? api('PUT', `${API}/vlan-groups/${group.id}`, { name: name.value, description: desc.value }) : api('POST', `${API}/vlan-groups`, { name: name.value, description: desc.value })),
        group ? t('Gruppe gespeichert') : t('Gruppe angelegt'), r => { m.close(); groupSel = String(r.id); store(VLAN_KEY, groupSel); return null; }));
    setTimeout(() => name.focus(), 50);
  }

  function vlanDialog(preset = {}) {
    const m0 = model();
    const groupOpts = [['', t('Ohne Gruppe')], ...m0.vlanGroups.map(g => [String(g.id), g.name])];
    const group = selectEl(groupOpts, preset.group_id !== undefined ? String(preset.group_id ?? '') : (groupSel !== 'all' && groupSel !== 'none' ? groupSel : ''));
    const range = input(preset.vid ? String(preset.vid) : '', { class: 'mono', placeholder: t('z. B. 100 oder 100-110, 200, 300-305') });
    const name = input(preset.name || '', { placeholder: t('Name, auch mit {vid}, z. B. VLAN{vid}') });
    const desc = input('', { placeholder: 'optional' });
    const status = selectEl(Object.entries(REG_STATUS), 'active');
    modal(t('VLANs anlegen'),
      h('div', {}, field(t('Gruppe'), group), field(t('VLAN-IDs'), range, t('Einzelne IDs oder Bereiche, getrennt mit Komma.')), field(t('Name'), name), field(t('Beschreibung'), desc), field(t('Status'), status)),
      t('Anlegen'), m => act(() => api('POST', `${API}/vlans/range`, { group_id: group.value || null, range: range.value, name: name.value, description: desc.value, status: status.value }),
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
    const tplSpaces = ctx.templateSpaceIds();
    const real = [...model().nets.values()].filter(n => !tplSpaces.has(n.space_id));
    const spaces = model().spaces.filter(sp => sp[key] === id);
    if (key === 'location_id') {
      const has = (item, kind) => item.location_id === id || (item.loc_mode === 'multi' && (model().locLinks.get(`${kind}:${item.id}`) || []).includes(id));
      const nets = real.filter(n => has(n, 'net'));
      const addrs = [...model().addrs.values()].filter(a => !tplSpaces.has(a.space_id) && has(a, 'addr'));
      const total = real.filter(n => { const e = effLocation(n); return e.mode === 'single' ? e.id === id : e.mode === 'multi' && e.ids.includes(id); }).length;
      return { spaces, nets, addrs, locations: [], total };
    }
    const nets = real.filter(n => n[key] === id);
    const locations = [...model().locations.values()].filter(l => l[key] === id);
    const total = real.filter(n => inherited(n, key).id === id).length;
    return { spaces, nets, addrs: [], locations, total };
  }
  const assignedChips = ({ spaces, nets, addrs = [], locations = [] }) => [
    ...locations.map(l => h('span', { class: 'chip', title: t('über den Standort') }, t('Standort {0}', l.name))),
    ...addrs.slice(0, 10).map(a => h('button', { class: 'chip net-chip', title: t('Adresse (z. B. Anycast)'), onclick: e => { e.stopPropagation(); const n = [...model().nets.values()].filter(x => x.space === a.space && x.family === a.family && x.n <= a.v && x.last >= a.v).sort((x, y) => y.prefix - x.prefix)[0]; if (n) goToNet(n); } }, a.address)),
    ...spaces.map(sp => h('button', { class: 'chip net-chip', title: t('Bereich öffnen'), onclick: e => { e.stopPropagation(); goToSpace(sp); } }, t('Bereich {0}', sp.name))),
    ...nets.slice(0, 30).map(n => h('button', { class: 'chip net-chip', title: `${n.space.name}${n.name ? ` · ${n.name}` : ''}`, onclick: e => { e.stopPropagation(); goToNet(n); } }, `${n.network}/${n.prefix}`)),
    nets.length > 30 ? h('span', { class: 'muted small' }, `+${nets.length - 30}`) : null];

  function assignedRow(group) {
    const a = assignedTo('vlan_group_id', group.id);
    return h('div', { class: 'reg-assigned' },
      h('span', { class: 'muted small' }, a.spaces.length || a.nets.length ? t('Zugeordnet (gilt für {0} {1} inkl. Unternetze):', a.total, a.total === 1 ? t('Netz') : t('Netze')) : t('Noch keinem Bereich oder Netz zugeordnet – im Netz bzw. Bereich unter „VLAN-Gruppe“ auswählen.')),
      ...assignedChips(a));
  }

  function renderVlans(container) {
    const m0 = model();
    const groups = m0.vlanGroups;
    if (groupSel !== 'all' && groupSel !== 'none' && !groups.some(g => String(g.id) === groupSel)) groupSel = 'all';
    const all = [...m0.vlans.values()];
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
        { head: t('Verwendung'), col: 'vuse', cell: v => usageCell(usage.forVlan(v), v.name) }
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

  function asnDialog(a = null, preset = {}) {
    const asn = input(a ? String(a.asn) : '', { class: 'mono', placeholder: t('z. B. 65001, AS65001 oder 1.10') });
    const name = input(a?.name, { placeholder: t('z. B. Core, Standort Madrid, Telekom') });
    const desc = h('textarea', { rows: 3 }, a?.description || '');
    const status = selectEl(Object.entries(REG_STATUS), a?.status || 'active');
    const typeInfo = h('div', { class: 'help' });
    const paintType = () => {
      const n = Number(String(asn.value).replace(/^as/i, '').trim());
      typeInfo.textContent = Number.isInteger(n) && n > 0 ? `${asnType(n).label}${asdot(n) ? t(' · asdot {0}', asdot(n)) : ''}` : '';
    };
    asn.addEventListener('input', paintType);
    paintType();
    const others = [...model().asns.values()].filter(x => x.id !== a?.id);
    const up = !a ? selectEl([['', t('– keiner –')], ...others.map(x => [String(x.id), `${asLabel(x)}${x.name ? ` · ${x.name}` : ''}`])], preset.upstream_id ? String(preset.upstream_id) : '') : null;
    modal(a ? t('{0} bearbeiten', asLabel(a)) : t('ASN anlegen'),
      h('div', {}, field(t('AS-Nummer'), asn), typeInfo, field(t('Name'), name), field(t('Beschreibung'), desc), field(t('Status'), status),
        up ? field(t('Liegt hinter (Transit-Upstream)'), up, t('Weitere Upstreams und Peerings im Plan beim ASN hinzufügen.')) : null),
      t('Speichern'), m => act(() => (a
        ? api('PUT', `${API}/asns/${a.id}`, { asn: asn.value, name: name.value, description: desc.value, status: status.value })
        : api('POST', `${API}/asns`, { asn: asn.value, name: name.value, description: desc.value, status: status.value, upstream_id: up.value || null })),
      a ? t('ASN gespeichert') : t('ASN angelegt'), r => { m.close(); asnSel = r.id; return null; }));
    setTimeout(() => (a ? name : asn).focus(), 50);
  }

  function linkDialog(preset = {}) {
    const all = [...model().asns.values()];
    if (all.length < 2) return toast(t('Es braucht mindestens zwei ASNs'), 'error');
    const opts = all.map(x => [String(x.id), `${asLabel(x)}${x.name ? ` · ${x.name}` : ''}`]);
    const kind = selectEl([['transit', t('Transit – liegt hinter (Upstream oben, dahinter unten)')], ['peering', t('Peering – gleichrangig')]], preset.kind || 'transit');
    const down = selectEl(opts, String(preset.asn_id ?? all[0].id));
    const up = selectEl(opts, String(preset.upstream_id ?? all[1].id));
    const note = input('', { placeholder: t('optional, z. B. 10G, IXP, eBGP') });
    const labels = h('div', { class: 'ipam-two' }, field('AS', down), field(t('liegt hinter / peert mit'), up));
    modal(t('Verbindung anlegen'), h('div', {}, field(t('Art'), kind), labels, field(t('Notiz'), note)), t('Anlegen'),
      m => act(() => api('POST', `${API}/asn-links`, { asn_id: Number(down.value), upstream_id: Number(up.value), kind: kind.value, note: note.value }),
        t('Verbindung angelegt'), () => { m.close(); return null; }), { wide: true });
  }

  async function removeLink(l) {
    const a = asnById(l.asn_id);
    const b = asnById(l.upstream_id);
    if (await confirmDialog({ message: t('Verbindung {0} {1} {2} entfernen?', asLabel(a), l.kind === 'transit' ? 'hinter' : '↔', asLabel(b)), confirmText: t('Entfernen') })) {
      act(() => api('DELETE', `${API}/asn-links/${l.id}`), t('Verbindung entfernt'));
    }
  }

  // ---------- grafischer Plan: Ebenen nach Transit-Beziehungen ----------

  function layout() {
    const asns = [...model().asns.values()].sort((a, b) => a.asn - b.asn);
    const transit = linksOf().filter(l => l.kind === 'transit');
    const ups = new Map(asns.map(a => [a.id, transit.filter(l => l.asn_id === a.id).map(l => l.upstream_id)]));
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
    const rows = [];
    for (const a of asns) (rows[level.get(a.id)] ||= []).push(a);
    const W = 176; const H = 54; const GX = 34; const GY = 96; const PAD = 30;
    const pos = new Map();
    rows.forEach((row, li) => {
      // Reihenfolge: Mittelwert der Upstream-Positionen (weniger Kreuzungen)
      if (li > 0) {
        const bary = a => { const ps = (ups.get(a.id) || []).map(p => pos.get(p)?.cx).filter(x => x !== undefined); return ps.length ? ps.reduce((s, x) => s + x, 0) / ps.length : Infinity; };
        row.sort((a, b) => bary(a) - bary(b) || a.asn - b.asn);
      }
      row.forEach((a, i) => pos.set(a.id, { i, li }));
      // vorläufige x-Position für die nächste Ebene
      row.forEach((a, i) => { pos.get(a.id).cx = i * (W + GX); });
    });
    const maxCount = Math.max(1, ...rows.map(r => r?.length || 0));
    const width = PAD * 2 + maxCount * W + (maxCount - 1) * GX;
    rows.forEach(row => {
      const rowW = row.length * W + (row.length - 1) * GX;
      const x0 = (width - rowW) / 2;
      row.forEach((a, i) => {
        const p = pos.get(a.id);
        p.x = x0 + i * (W + GX);
        p.y = PAD + p.li * (H + GY);
        p.cx = p.x + W / 2;
      });
    });
    return { asns, pos, W, H, width, height: PAD * 2 + rows.length * H + Math.max(0, rows.length - 1) * GY };
  }

  function planSvg(onSelect, onOpen) {
    const { asns, pos, W, H, width, height } = layout();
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
    // Verbindungen
    for (const l of linksOf()) {
      const a = pos.get(l.upstream_id);
      const b = pos.get(l.asn_id);
      if (!a || !b) continue;
      const hi = selLinks.has(l.id);
      const dim = asnSel && !hi;
      let d;
      if (l.kind === 'transit') {
        const x1 = a.cx; const y1 = a.y + H; const x2 = b.cx; const y2 = b.y - 2;
        d = t('M{0},{1} C{2},{3} {4},{5} {6},{7}', x1, y1, x1, y1 + 46, x2, y2 - 46, x2, y2);
      } else {
        const left = a.cx <= b.cx ? a : b;
        const right = left === a ? b : a;
        const x1 = left.x + W; const y1 = left.y + H / 2; const x2 = right.x; const y2 = right.y + H / 2;
        const lift = left.li === right.li ? -34 : 0;
        d = t('M{0},{1} C{2},{3} {4},{5} {6},{7}', x1, y1, x1 + 30, y1 + lift, x2 - 30, y2 + lift, x2, y2);
      }
      const path = el('path', { d, class: `edge ${l.kind}${hi ? ' hi' : ''}${dim ? ' dim' : ''}`, 'marker-end': l.kind === 'transit' ? (hi ? 'url(#asn-arrow-hi)' : 'url(#asn-arrow)') : null });
      path.append(el('title', {}, t('AS{0} {1} AS{2}{3}', asnById(l.asn_id)?.asn, l.kind === 'transit' ? t('liegt hinter') : t('peert mit'), asnById(l.upstream_id)?.asn, l.note ? ` · ${l.note}` : '')));
      svg.append(path);
    }
    // Knoten
    for (const a of asns) {
      const p = pos.get(a.id);
      const at = asnType(a.asn);
      const related = !asnSel || a.id === asnSel || linksOf().some(l => (l.asn_id === asnSel && l.upstream_id === a.id) || (l.upstream_id === asnSel && l.asn_id === a.id));
      const g = el('g', { class: `node t-${at.id} s-${a.status}${a.id === asnSel ? ' sel' : ''}${related ? '' : ' dim'}`, transform: `translate(${p.x},${p.y})`, tabindex: 0 },
        el('rect', { width: W, height: H, rx: 10, class: 'box' }),
        el('rect', { width: 4, height: H - 16, x: 8, y: 8, rx: 2, class: 'stripe' }),
        el('text', { x: 20, y: 22, class: 'asn' }, `AS${a.asn}`),
        el('text', { x: 20, y: 40, class: 'name' }, (a.name || at.label).slice(0, 24)));
      const nc = netCount.get(a.id);
      if (nc) g.append(el('text', { x: W - 10, y: 22, class: 'nets', 'text-anchor': 'end' }, nc));
      g.append(el('title', {}, t('AS{0}{1} · {2} · {3}', a.asn, a.name ? ` · ${a.name}` : '', at.label, REG_STATUS[a.status] || a.status)));
      g.addEventListener('click', () => onSelect(a));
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
        h('div', { class: 'asn-legend' },
          h('div', {}, h('span', { class: 'lg-line transit' }), t('Transit – Pfeil vom Upstream zum AS dahinter')),
          h('div', {}, h('span', { class: 'lg-line peering' }), t('Peering – gleichrangig')),
          h('div', {}, h('span', { class: 'lg-box t-public' }), t('öffentliches AS')),
          h('div', {}, h('span', { class: 'lg-box t-private' }), t('privates AS (64512–65534, 4200000000+)')),
          h('div', {}, h('span', { class: 'lg-box t-reserved' }), t('reserviert / Dokumentation'))));
    }
    const at = asnType(a.asn);
    const linkRow = (l, otherId, kindText) => {
      const o = asnById(otherId);
      return h('div', { class: 'asn-link-row' },
        h('button', { class: 'crumb mono', onclick: () => { asnSel = o.id; rerender(); } }, asLabel(o)),
        h('span', { class: 'muted' }, o.name || ''),
        h('span', { class: `chip tiny k-${l.kind}` }, kindText),
        l.note ? h('span', { class: 'muted small' }, l.note) : null,
        h('span', { class: 'tb-space' }),
        h('button', { class: 'icon-btn', title: t('Verbindung entfernen'), onclick: () => removeLink(l) }, ctx.svgIcon('close')));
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
          count ? h('div', { class: 'asn-nets' }, ...assignedChips(as)) : h('div', { class: 'muted small' }, t('Keine – im Netz oder Bereich unter „ASN“ zuordnen.')),
          count && as.total > as.nets.length ? h('div', { class: 'muted small' }, t('gilt für {0} Netze inkl. Unternetze', as.total)) : null
        ];
      })(),
      h('div', { class: 'asn-panel-actions' },
        h('button', { class: 'btn small-btn', onclick: () => linkDialog({ asn_id: a.id, upstream_id: [...model().asns.values()].find(x => x.id !== a.id)?.id }) }, t('Upstream hinzufügen …')),
        h('button', { class: 'btn small-btn', onclick: () => asnDialog(null, { upstream_id: a.id }) }, t('AS dahinter anlegen …')),
        h('button', { class: 'btn small-btn', onclick: () => linkDialog({ kind: 'peering', asn_id: a.id, upstream_id: [...model().asns.values()].find(x => x.id !== a.id)?.id }) }, t('Peering …')),
        h('button', { class: 'btn small-btn', onclick: async () => { await copyText(`AS${a.asn}`); toast(t('Kopiert')); } }, t('Kopieren'))));
  }

  let lastContainer = null;
  const rerender = () => lastContainer && renderAsns(lastContainer);

  function renderAsns(container) {
    lastContainer = container;
    const asns = [...model().asns.values()];
    if (asnSel && !model().asns.has(asnSel)) asnSel = null;
    const sel = asnSel ? asnById(asnSel) : null;
    const viewSeg = h('div', { class: 'seg' },
      ...[['plan', t('Plan')], ['list', t('Liste')]].map(([id, label]) => h('button', { class: asnView === id ? 'on' : '', onclick: () => { asnView = id; store(ASN_VIEW_KEY, id); rerender(); } }, label)));
    const head = h('div', { class: 'ipam-tabbar asn-bar' },
      viewSeg,
      h('span', { class: 'muted small' }, t('{0} ASNs · {1} Transit · {2} Peering', asns.length, linksOf().filter(l => l.kind === 'transit').length, linksOf().filter(l => l.kind === 'peering').length)),
      h('span', { class: 'tb-space' }),
      h('button', { class: 'btn small-btn', onclick: () => asnDialog() }, t('ASN anlegen …')),
      h('button', { class: 'btn small-btn', onclick: () => linkDialog(asnSel ? { asn_id: asnSel } : {}) }, t('Verbindung anlegen …')),
      asnView === 'list' ? h('button', { class: 'icon-btn', title: t('Spalten anpassen'), onclick: () => customizeColumns('asns') }, icon('mdi-table-cog', 'Spalten', 'sm')) : null);
    let body;
    if (!asns.length) {
      body = h('div', { class: 'ipam-empty muted' }, t('Noch keine ASNs – „ASN anlegen …“. Danach Upstreams verbinden, der Plan zeichnet sich von selbst.'));
    } else if (asnView === 'plan') {
      const canvas = h('div', { class: 'asn-canvas', onclick: e => { if (e.target === e.currentTarget || e.target.tagName === 'svg') { asnSel = null; rerender(); } } },
        planSvg(a => { asnSel = a.id; rerender(); }, a => asnDialog(a)));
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
            { head: t('Typ'), col: 'atype', cell: a => { const at = asnType(a.asn); return h('td', {}, h('span', { class: `chip tiny t-${at.id}` }, at.label)); } },
            { head: t('Status'), col: 'vstatus', cell: a => statusCell(a, 'asns') },
            { head: t('Upstreams'), col: 'ups', cell: a => h('td', {}, ...upstreamsOf(a).map(l => h('button', { class: 'chip net-chip', onclick: e => { e.stopPropagation(); asnSel = l.upstream_id; rerender(); } }, asLabel(asnById(l.upstream_id))))) },
            { head: t('Dahinter'), col: 'behind', cell: a => h('td', { class: 'num muted' }, String(downstreamsOf(a).length)) },
            { head: t('Netze'), col: 'anets', cell: a => h('td', {}, ...assignedChips(assignedTo('asn_id', a.id))) }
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
    const values = () => ({ name: name.value, description: desc.value, location: loc.value, status: status.value });
    modal(site ? t('AD-Site bearbeiten') : t('AD-Site anlegen'),
      h('div', {}, field(t('Name'), name, t('Wie im Active Directory: Buchstaben, Ziffern und Bindestrich.')), field(t('Beschreibung'), desc), field(t('Standort'), loc), field(t('Status'), status)),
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
    const sites = [...model().adSites.values()];
    const tplSpaces = ctx.templateSpaceIds();
    const realNets = [...model().nets.values()].filter(n => !tplSpaces.has(n.space_id));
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
        { head: t('Netze'), col: 'snets', cell: x => { const a = assignedTo('ad_site_id', x.id); return a.spaces.length || a.nets.length ? h('td', {}, ...assignedChips(a)) : h('td', { class: 'muted' }, t('nicht zugeordnet')); } },
        { head: t('Gilt für'), col: 'stotal', cls: 'num', cell: x => { const n = assignedTo('ad_site_id', x.id).total; return h('td', { class: 'num muted' }, n ? `${n} ${n === 1 ? t('Netz') : t('Netze')}` : '–'); } }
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
    const s = selectEl([['', '–'], ...refOptions(key)], String(item[key] ?? ''));
    s.className = `ref-sel${item[key] ? '' : ' inherited'}`;
    s.addEventListener('click', e => e.stopPropagation());
    s.addEventListener('change', () => act(() => api('PUT', `${API}/${endpoint}/${item.id}`, { [key]: s.value || null })));
    return h('td', {}, s);
  };

  function locationDialog(loc = null) {
    const name = input(loc?.name, { placeholder: t('z. B. Madrid Zentrale') });
    const code = input(loc?.code || '', { class: 'mono', placeholder: t('z. B. MAD') });
    const addr = input(loc?.address || '', { placeholder: t('Straße, Ort') });
    const contact = input(loc?.contact || '', { placeholder: t('Name, Telefon, E-Mail') });
    const desc = h('textarea', { rows: 2 }, loc?.description || '');
    const sel = key => selectEl([['', '–'], ...refOptions(key)], String(loc?.[key] ?? ''));
    const group = sel('vlan_group_id');
    const asn = sel('asn_id');
    const site = sel('ad_site_id');
    const status = selectEl(Object.entries(REG_STATUS), loc?.status || 'active');
    const values = () => ({
      name: name.value, code: code.value, address: addr.value, contact: contact.value, description: desc.value, status: status.value,
      vlan_group_id: group.value || null, asn_id: asn.value || null, ad_site_id: site.value || null
    });
    modal(loc ? t('Standort bearbeiten') : t('Standort anlegen'), h('div', {},
      h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Kürzel'), code, t('Erscheint im Baum'))),
      field(t('Adresse'), addr), field(t('Kontakt'), contact), field(t('Beschreibung'), desc),
      h('div', { class: 'section-title' }, t('Gilt für alle Netze dieses Standorts')),
      h('div', { class: 'ipam-two' }, field(t('VLAN-Gruppe'), group), field('ASN', asn)),
      h('div', { class: 'ipam-two' }, field(t('AD-Site'), site), field(t('Status'), status)),
      h('p', { class: 'muted small' }, t('Netze bekommen VLAN-Gruppe, ASN und AD-Site vom Standort, solange sie selbst nichts anderes eingetragen haben.'))),
    t('Speichern'), m => act(() => (loc ? api('PUT', `${API}/locations/${loc.id}`, values()) : api('POST', `${API}/locations`, values())),
      loc ? t('Standort gespeichert') : t('Standort angelegt'), () => { m.close(); return null; }), { wide: true });
    setTimeout(() => name.focus(), 50);
  }

  function renderLocations(container) {
    const list = [...model().locations.values()];
    const tplSpaces = ctx.templateSpaceIds();
    const real = [...model().nets.values()].filter(n => !tplSpaces.has(n.space_id));
    const counts = { none: 0, multi: 0, unassigned: 0 };
    for (const n of real) { const e = effLocation(n); if (e.mode === 'none') counts.none++; else if (e.mode === 'multi') counts.multi++; else if (!e.mode) counts.unassigned++; }
    const tableEl = gridTable({
      kind: 'locations', list, ownerKey: 'locations',
      rowClass: x => `net st-${REG_STATUS_CLASS[x.status] || 'free'}`,
      rowMenu: x => [
        { label: t('Bearbeiten …'), icon: 'mdi-pencil-outline', run: () => locationDialog(x) },
        { label: t('Löschen …'), icon: 'mdi-trash-can-outline', danger: true, run: async () => { if (await confirmDialog({ message: t('Standort „{0}“ löschen? Zugeordnete Netze verlieren den Standort (Rückgängig möglich).', x.name) })) act(() => api('POST', `${API}/locations/bulk-delete`, { ids: [x.id] }), t('Standort gelöscht')); } }
      ],
      cols: [
        { head: t('Name'), col: 'name', cell: x => editCell(x, 'name', 'locations') },
        { head: t('Kürzel'), col: 'code', cell: x => editCell(x, 'code', 'locations') },
        { head: t('Adresse'), col: 'laddr', cell: x => editCell(x, 'address', 'locations') },
        { head: t('Kontakt'), col: 'contact', cell: x => editCell(x, 'contact', 'locations') },
        { head: t('VLAN-Gruppe'), col: 'vgrp', cell: x => refSelectCell(x, 'vlan_group_id', 'locations') },
        { head: 'ASN', col: 'asn', cell: x => refSelectCell(x, 'asn_id', 'locations') },
        { head: t('AD-Site'), col: 'site', cell: x => refSelectCell(x, 'ad_site_id', 'locations') },
        { head: t('Status'), col: 'vstatus', cell: x => statusCell(x, 'locations') },
        { head: t('Netze'), col: 'lnets', cell: x => { const a = assignedTo('location_id', x.id); return a.spaces.length || a.nets.length || a.addrs.length ? h('td', {}, ...assignedChips(a)) : h('td', { class: 'muted' }, t('nicht zugeordnet')); } },
        { head: t('Gilt für'), col: 'ltotal', cls: 'num', cell: x => { const n = assignedTo('location_id', x.id).total; return h('td', { class: 'num muted' }, n ? `${n} ${n === 1 ? t('Netz') : t('Netze')}` : '–'); } }
      ]
    });
    container.replaceChildren(h('div', { class: 'ipam-detail full' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-map-marker-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Standorte'))),
        h('div', { class: 'net-chips' },
          h('span', { class: 'chip' }, t('{0} Standorte', list.length)),
          counts.multi ? h('span', { class: 'chip', title: t('Linknetze zwischen Standorten, Anycast') }, t('{0} Netze an mehreren Standorten', counts.multi)) : null,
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
      const k = `${inherited(n, 'vrf_id').id ?? 0}:${n.family}`;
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
    const values = () => ({ name: name.value, rd: rd.value, rt_import: rti.value, rt_export: rte.value, description: desc.value, status: status.value });
    modal(v ? t('VRF bearbeiten') : t('VRF anlegen'), h('div', {},
      h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Route Distinguisher'), rd, t('ASN:Nummer oder IP:Nummer'))),
      h('div', { class: 'ipam-two' }, field(t('RT Import'), rti, t('mehrere mit Komma')), field(t('RT Export'), rte)),
      field(t('Beschreibung'), desc), field(t('Status'), status)),
    t('Speichern'), m => act(() => (v ? api('PUT', `${API}/vrfs/${v.id}`, values()) : api('POST', `${API}/vrfs`, values())), v ? t('VRF gespeichert') : t('VRF angelegt'), () => { m.close(); return null; }), { wide: true });
    setTimeout(() => name.focus(), 50);
  }

  let vrfSel = null; // für die Liste der Überschneidungen: VRF-ID, 0 = global
  function renderVrfs(container) {
    const list = [...model().vrfs.values()];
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
        { head: t('Netze'), col: 'vnets', cell: x => { const a = assignedTo('vrf_id', x.id); return a.spaces.length || a.nets.length ? h('td', {}, ...assignedChips(a)) : h('td', { class: 'muted' }, t('nicht zugeordnet')); } },
        { head: t('Überschneidungen'), col: 'conf', cell: x => conflictCell(x.id) }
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

  const FIELD_TYPES = { text: t('Text'), number: t('Zahl'), date: t('Datum'), select: t('Auswahl') };
  const FIELD_TARGETS = { nets: t('Netze'), addresses: t('Adressen'), both: t('Netze und Adressen') };

  function fieldEditDialog(f = null, after) {
    const name = input(f?.name, { placeholder: t('z. B. Verantwortlich, Ticket, Kostenstelle') });
    const target = selectEl(Object.entries(FIELD_TARGETS), f?.target || 'nets');
    const type = selectEl(Object.entries(FIELD_TYPES), f?.type || 'text');
    const options = input(f?.options || '', { placeholder: t('Produktion, Test, Labor') });
    const inherit = h('input', { type: 'checkbox', checked: !!f?.inherit });
    const optField = field(t('Auswahlwerte'), options, t('mit Komma getrennt'));
    const paint = () => { optField.hidden = type.value !== 'select'; };
    type.addEventListener('change', paint);
    paint();
    const values = () => ({ name: name.value, target: target.value, type: type.value, options: options.value, inherit: inherit.checked });
    modal(f ? t('Feld „{0}“ bearbeiten', f.name) : t('Eigenes Feld anlegen'), h('div', {},
      field(t('Name'), name), h('div', { class: 'ipam-two' }, field(t('Gilt für'), target), field(t('Typ'), type)), optField,
      h('label', { class: 'check-row' }, inherit, h('span', {}, t('Vererben – Unternetze und Adressen übernehmen den Wert, solange sie keinen eigenen haben')))),
    t('Speichern'), m => act(() => (f ? api('PUT', `${API}/fields/${f.id}`, values()) : api('POST', `${API}/fields`, values())),
      f ? t('Feld gespeichert') : t('Feld angelegt'), () => { m.close(); after?.(); return null; }));
    setTimeout(() => name.focus(), 50);
  }

  function fieldsDialog() {
    const body = h('div', {});
    const paint = () => {
      const list = model().customFields;
      body.replaceChildren(
        h('p', { class: 'muted small' }, t('Eigene Felder erscheinen als Spalten (ein-/ausblendbar), in den Dialogen, der Sammelleiste und beim Kopieren/Einfügen.')),
        list.length ? h('div', { class: 'cfg-list' }, list.map(f => h('div', { class: 'cfg-row' },
          h('span', { class: 'cfg-name' }, f.name),
          h('span', { class: 'muted small' }, `${FIELD_TYPES[f.type]} · ${FIELD_TARGETS[f.target]}${f.inherit ? t(' · vererbt') : ''}`),
          h('span', { class: 'tb-space' }),
          h('button', { class: 'btn small-btn', onclick: () => fieldEditDialog(f, () => setTimeout(paint, 300)) }, t('Bearbeiten')),
          h('button', {
            class: 'icon-btn', title: t('Löschen'), onclick: async () => {
              if (!await confirmDialog({ message: t('Feld „{0}“ samt allen eingetragenen Werten löschen? (Rückgängig möglich)', f.name) })) return;
              await act(() => api('DELETE', `${API}/fields/${f.id}`), t('Feld gelöscht'));
              paint();
            }
          }, ctx.svgIcon('close')))))
          : h('div', { class: 'muted' }, t('Noch keine eigenen Felder.')));
    };
    paint();
    const m = openModal({ title: t('Eigene Felder'), body });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' },
      h('button', { class: 'btn', onclick: () => m.close() }, t('Schließen')),
      h('button', { class: 'btn primary', onclick: () => fieldEditDialog(null, () => setTimeout(paint, 300)) }, t('Feld anlegen …'))));
  }

  return { renderVlans, renderAsns, renderSites, renderLocations, renderVrfs, fieldsDialog };
}
