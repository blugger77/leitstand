// VLAN- und ASN-Verwaltung im Netzplan.
// Bekommt die gemeinsamen Bausteine von ipam.js (Tabelle, Dialoge, Aktionen), damit alles gleich aussieht und
// sich gleich bedient (direkt bearbeiten, Mehrfachauswahl, Strg+C/V, Rückgängig).

const VLAN_KEY = 'leitstand.ipam.vlangroup';
const ASN_VIEW_KEY = 'leitstand.ipam.asnview';

// Art einer AS-Nummer (RFC 6996, 5398, 7300)
export function asnType(asn) {
  if (asn === 0 || asn === 23456 || asn === 65535 || asn === 4294967295 || (asn >= 65552 && asn <= 131071)) return { id: 'reserved', label: 'Reserviert' };
  if ((asn >= 64496 && asn <= 64511) || (asn >= 65536 && asn <= 65551)) return { id: 'doc', label: 'Dokumentation' };
  if ((asn >= 64512 && asn <= 65534) || (asn >= 4200000000 && asn <= 4294967294)) return { id: 'private', label: 'Privat' };
  return { id: 'public', label: 'Öffentlich' };
}

const asdot = asn => (asn > 65535 ? `${Math.floor(asn / 65536)}.${asn % 65536}` : null);

export function createRegistryUI(ctx) {
  const { h, api, toast, openModal, confirmDialog, icon, copyText, API, REG_STATUS, REG_STATUS_CLASS,
    act, gridTable, editCell, statusCell, footer, field, input, selectEl, showMenu, goToNet, goToSpace, customizeColumns, inherited } = ctx;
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
    if (!nets.length) return h('td', { class: 'muted' }, 'nicht verwendet');
    const names = [...new Set(nets.map(n => n.vlan_name).filter(Boolean))];
    const conflict = registeredName && names.some(nm => nm !== registeredName);
    const cell = h('td', { class: 'vlan-use' },
      h('button', {
        class: `use-count${conflict ? ' warn' : ''}`,
        title: `${nets.length} ${nets.length === 1 ? 'Netz' : 'Netze'}${names.length ? ` · in Netzen benannt als: ${names.join(', ')}` : ''}${conflict ? ' – weicht vom erfassten Namen ab' : ''}`,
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
    const name = input(group?.name, { placeholder: 'z. B. Standort Madrid, Rechenzentrum, Campus' });
    const desc = h('textarea', { rows: 3 }, group?.description || '');
    modal(group ? 'VLAN-Gruppe bearbeiten' : 'VLAN-Gruppe anlegen',
      h('div', {}, field('Name', name), field('Beschreibung', desc, 'Eine Gruppe ist ein eigener VLAN-Bereich (z. B. je Standort oder Switch-Domäne) – dieselbe VLAN-ID darf es in mehreren Gruppen geben.')),
      'Speichern', m => act(() => (group ? api('PUT', `${API}/vlan-groups/${group.id}`, { name: name.value, description: desc.value }) : api('POST', `${API}/vlan-groups`, { name: name.value, description: desc.value })),
        group ? 'Gruppe gespeichert' : 'Gruppe angelegt', r => { m.close(); groupSel = String(r.id); store(VLAN_KEY, groupSel); return null; }));
    setTimeout(() => name.focus(), 50);
  }

  function vlanDialog(preset = {}) {
    const m0 = model();
    const groupOpts = [['', 'Ohne Gruppe'], ...m0.vlanGroups.map(g => [String(g.id), g.name])];
    const group = selectEl(groupOpts, preset.group_id !== undefined ? String(preset.group_id ?? '') : (groupSel !== 'all' && groupSel !== 'none' ? groupSel : ''));
    const range = input(preset.vid ? String(preset.vid) : '', { class: 'mono', placeholder: 'z. B. 100 oder 100-110, 200, 300-305' });
    const name = input(preset.name || '', { placeholder: 'Name, auch mit {vid}, z. B. VLAN{vid}' });
    const desc = input('', { placeholder: 'optional' });
    const status = selectEl(Object.entries(REG_STATUS), 'active');
    modal('VLANs anlegen',
      h('div', {}, field('Gruppe', group), field('VLAN-IDs', range, 'Einzelne IDs oder Bereiche, getrennt mit Komma.'), field('Name', name), field('Beschreibung', desc), field('Status', status)),
      'Anlegen', m => act(() => api('POST', `${API}/vlans/range`, { group_id: group.value || null, range: range.value, name: name.value, description: desc.value, status: status.value }),
        r => `${r.created} VLANs angelegt${r.skipped.length ? `, ${r.skipped.length} schon vorhanden` : ''}`, () => { m.close(); return null; }));
    setTimeout(() => (preset.vid ? name : range).focus(), 50);
  }

  function moveVlansDialog(vlans) {
    const m0 = model();
    const group = selectEl([['', 'Ohne Gruppe'], ...m0.vlanGroups.map(g => [String(g.id), g.name])], '');
    modal(`${vlans.length} VLANs verschieben`, h('div', {}, field('In Gruppe', group)), 'Verschieben',
      m => act(() => api('POST', `${API}/vlans/bulk`, { items: vlans.map(v => ({ id: v.id, group_id: group.value || null })) }), 'VLANs verschoben', () => { m.close(); return null; }));
  }

  // Wo ist eine VLAN-Gruppe / ein ASN direkt zugeordnet (Bereiche und Netze; Unternetze erben)?
  function assignedTo(key, id) {
    const tplSpaces = ctx.templateSpaceIds();
    const spaces = model().spaces.filter(sp => sp[key] === id);
    const nets = [...model().nets.values()].filter(n => n[key] === id && !tplSpaces.has(n.space_id));
    const total = [...model().nets.values()].filter(n => !tplSpaces.has(n.space_id) && inherited(n, key).id === id).length;
    return { spaces, nets, total };
  }
  const assignedChips = ({ spaces, nets }) => [
    ...spaces.map(sp => h('button', { class: 'chip net-chip', title: 'Bereich öffnen', onclick: e => { e.stopPropagation(); goToSpace(sp); } }, `Bereich ${sp.name}`)),
    ...nets.slice(0, 30).map(n => h('button', { class: 'chip net-chip', title: `${n.space.name}${n.name ? ` · ${n.name}` : ''}`, onclick: e => { e.stopPropagation(); goToNet(n); } }, `${n.network}/${n.prefix}`)),
    nets.length > 30 ? h('span', { class: 'muted small' }, `+${nets.length - 30}`) : null];

  function assignedRow(group) {
    const a = assignedTo('vlan_group_id', group.id);
    return h('div', { class: 'reg-assigned' },
      h('span', { class: 'muted small' }, a.spaces.length || a.nets.length ? `Zugeordnet (gilt für ${a.total} ${a.total === 1 ? 'Netz' : 'Netze'} inkl. Unternetze):` : 'Noch keinem Bereich oder Netz zugeordnet – im Netz bzw. Bereich unter „VLAN-Gruppe“ auswählen.'),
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
    const groupName = id => groups.find(g => g.id === id)?.name || 'Ohne Gruppe';

    const groupRow = (id, label, count, g = null) => h('div', {
      class: `ipam-row k-space${groupSel === id ? ' sel' : ''}`, style: { '--d': 0 },
      onclick: () => { groupSel = id; store(VLAN_KEY, id); renderVlans(container); },
      oncontextmenu: g ? e => {
        e.preventDefault();
        showMenu(e.clientX, e.clientY, [
          { label: 'Gruppe bearbeiten …', icon: 'mdi-pencil-outline', run: () => groupDialog(g) },
          { label: 'Gruppe löschen (VLANs bleiben ohne Gruppe)', icon: 'mdi-folder-remove-outline', run: async () => { if (await confirmDialog({ message: `Gruppe „${g.name}“ löschen? Ihre VLANs bleiben ohne Gruppe erhalten.` })) act(() => api('DELETE', `${API}/vlan-groups/${g.id}`), 'Gruppe gelöscht', () => { groupSel = 'all'; return null; }); } },
          { label: 'Gruppe samt VLANs löschen', icon: 'mdi-trash-can-outline', danger: true, run: async () => { if (await confirmDialog({ message: `Gruppe „${g.name}“ mit ${count} VLANs löschen?` })) act(() => api('DELETE', `${API}/vlan-groups/${g.id}?mode=all`), 'Gruppe gelöscht', () => { groupSel = 'all'; return null; }); } }
        ]);
      } : null
    }, h('span', { class: 'caret none' }), icon(g ? 'mdi-folder-outline' : id === 'all' ? 'mdi-format-list-bulleted' : 'mdi-folder-hidden', label, 'sm'),
      h('span', { class: 'ipam-label' }, label), h('span', { class: 'ipam-sub' }, String(count)));

    const side = h('div', { class: 'ipam-side' },
      h('div', { class: 'reg-side-head' }, h('span', { class: 'section-title' }, 'VLAN-Gruppen'),
        h('button', { class: 'btn small-btn', onclick: () => groupDialog() }, '+ Gruppe')),
      h('div', { class: 'ipam-tree' },
        groupRow('all', 'Alle VLANs', all.length),
        ...groups.map(g => groupRow(String(g.id), g.name, all.filter(v => v.group_id === g.id).length, g)),
        groupRow('none', 'Ohne Gruppe', all.filter(v => v.group_id === null).length)),
      h('div', { class: 'muted small reg-hint' }, 'Rechtsklick auf eine Gruppe zum Bearbeiten oder Löschen.'));

    // VLAN-IDs, die in Netzen vorkommen, aber in deren VLAN-Gruppe nicht erfasst sind
    const unknown = usage.unknown.filter(u => groupSel === 'all' || (groupSel === 'none' ? u.group_id === null : String(u.group_id) === groupSel))
      .sort((a, b) => a.vid - b.vid || (a.group_id ?? 0) - (b.group_id ?? 0));
    const extraRows = unknown.map(u => ({
      sortKey: u.vid, cls: 'gap',
      cellFor: id => {
        const netName = u.nets.map(n => n.vlan_name).find(Boolean) || '';
        if (id === 'vid') return h('td', { class: 'mono' }, String(u.vid));
        if (id === 'name') return h('td', { class: 'muted' }, 'nicht erfasst', netName ? ` · in Netzen „${netName}“` : '');
        if (id === 'group') return h('td', { class: 'muted' }, groupName(u.group_id));
        if (id === 'vstatus') return h('td', {}, h('button', { class: 'btn small-btn', onclick: () => vlanDialog({ vid: u.vid, name: netName, group_id: u.group_id }) }, 'Erfassen'));
        if (id === 'vuse') return usageCell(u.nets, '');
        return h('td', {});
      }
    }));

    const usedCount = list.filter(v => usage.forVlan(v).length).length;
    const title = groupSel === 'all' ? 'Alle VLANs' : groupSel === 'none' ? 'VLANs ohne Gruppe' : groupName(Number(groupSel));
    const group = groups.find(g => String(g.id) === groupSel);
    const tableEl = gridTable({
      kind: 'vlans', list, ownerKey: `vlans-${groupSel}`, extraRows,
      rowClass: v => `net st-${REG_STATUS_CLASS[v.status] || 'free'}`,
      rowMenu: v => [
        { label: 'In andere Gruppe verschieben …', icon: 'mdi-folder-move-outline', run: () => moveVlansDialog([v]) },
        { label: 'Löschen …', icon: 'mdi-trash-can-outline', danger: true, run: async () => { if (await confirmDialog({ message: `VLAN ${v.vid}${v.name ? ` (${v.name})` : ''} löschen?` })) act(() => api('POST', `${API}/vlans/bulk-delete`, { ids: [v.id] }), 'VLAN gelöscht'); } }
      ],
      cols: [
        { head: 'VLAN-ID', col: 'vid', cell: v => editCell(v, 'vid', 'vlans') },
        { head: 'Name', col: 'name', cell: v => editCell(v, 'name', 'vlans') },
        { head: 'Beschreibung', col: 'desc', cell: v => editCell(v, 'description', 'vlans') },
        { head: 'Gruppe', col: 'group', cell: v => h('td', { class: 'muted' }, groupName(v.group_id)) },
        { head: 'Status', col: 'vstatus', cell: v => statusCell(v, 'vlans') },
        { head: 'Verwendung', col: 'vuse', cell: v => usageCell(usage.forVlan(v), v.name) }
      ]
    });

    container.replaceChildren(side, h('div', { class: 'ipam-detail' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-lan-pending', '', 'sm'), h('span', { class: 'dt-net' }, title)),
        h('div', { class: 'net-chips' },
          h('span', { class: 'chip' }, `${list.length} VLANs erfasst`),
          h('span', { class: 'chip' }, `${usedCount} davon in Netzen verwendet`),
          unknown.length ? h('span', { class: 'chip warn' }, `${unknown.length} in Netzen, aber nicht erfasst`) : null)),
      group?.description ? h('p', { class: 'ipam-desc' }, group.description) : null,
      group ? assignedRow(group) : null,
      h('div', { class: 'ipam-tabbar' },
        h('span', { class: 'muted small' }, 'Verwendung = Netze mit dieser VLAN-ID, deren VLAN-Gruppe passt (Netze ohne Gruppe zählen überall). Klick öffnet das Netz.'),
        h('span', { class: 'tb-space' }),
        h('button', { class: 'btn small-btn', onclick: () => vlanDialog() }, 'VLANs anlegen …'),
        h('button', { class: 'icon-btn', title: 'Spalten anpassen', onclick: () => customizeColumns('vlans') }, icon('mdi-table-cog', 'Spalten', 'sm'))),
      list.length || extraRows.length ? tableEl : h('div', { class: 'ipam-empty muted' }, 'Noch keine VLANs – „VLANs anlegen …“, z. B. 100-110.')));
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
    const asn = input(a ? String(a.asn) : '', { class: 'mono', placeholder: 'z. B. 65001, AS65001 oder 1.10' });
    const name = input(a?.name, { placeholder: 'z. B. Core, Standort Madrid, Telekom' });
    const desc = h('textarea', { rows: 3 }, a?.description || '');
    const status = selectEl(Object.entries(REG_STATUS), a?.status || 'active');
    const typeInfo = h('div', { class: 'help' });
    const paintType = () => {
      const n = Number(String(asn.value).replace(/^as/i, '').trim());
      typeInfo.textContent = Number.isInteger(n) && n > 0 ? `${asnType(n).label}${asdot(n) ? ` · asdot ${asdot(n)}` : ''}` : '';
    };
    asn.addEventListener('input', paintType);
    paintType();
    const others = [...model().asns.values()].filter(x => x.id !== a?.id);
    const up = !a ? selectEl([['', '– keiner –'], ...others.map(x => [String(x.id), `${asLabel(x)}${x.name ? ` · ${x.name}` : ''}`])], preset.upstream_id ? String(preset.upstream_id) : '') : null;
    modal(a ? `${asLabel(a)} bearbeiten` : 'ASN anlegen',
      h('div', {}, field('AS-Nummer', asn), typeInfo, field('Name', name), field('Beschreibung', desc), field('Status', status),
        up ? field('Liegt hinter (Transit-Upstream)', up, 'Weitere Upstreams und Peerings im Plan beim ASN hinzufügen.') : null),
      'Speichern', m => act(() => (a
        ? api('PUT', `${API}/asns/${a.id}`, { asn: asn.value, name: name.value, description: desc.value, status: status.value })
        : api('POST', `${API}/asns`, { asn: asn.value, name: name.value, description: desc.value, status: status.value, upstream_id: up.value || null })),
      a ? 'ASN gespeichert' : 'ASN angelegt', r => { m.close(); asnSel = r.id; return null; }));
    setTimeout(() => (a ? name : asn).focus(), 50);
  }

  function linkDialog(preset = {}) {
    const all = [...model().asns.values()];
    if (all.length < 2) return toast('Es braucht mindestens zwei ASNs', 'error');
    const opts = all.map(x => [String(x.id), `${asLabel(x)}${x.name ? ` · ${x.name}` : ''}`]);
    const kind = selectEl([['transit', 'Transit – liegt hinter (Upstream oben, dahinter unten)'], ['peering', 'Peering – gleichrangig']], preset.kind || 'transit');
    const down = selectEl(opts, String(preset.asn_id ?? all[0].id));
    const up = selectEl(opts, String(preset.upstream_id ?? all[1].id));
    const note = input('', { placeholder: 'optional, z. B. 10G, IXP, eBGP' });
    const labels = h('div', { class: 'ipam-two' }, field('AS', down), field('liegt hinter / peert mit', up));
    modal('Verbindung anlegen', h('div', {}, field('Art', kind), labels, field('Notiz', note)), 'Anlegen',
      m => act(() => api('POST', `${API}/asn-links`, { asn_id: Number(down.value), upstream_id: Number(up.value), kind: kind.value, note: note.value }),
        'Verbindung angelegt', () => { m.close(); return null; }), { wide: true });
  }

  async function removeLink(l) {
    const a = asnById(l.asn_id);
    const b = asnById(l.upstream_id);
    if (await confirmDialog({ message: `Verbindung ${asLabel(a)} ${l.kind === 'transit' ? 'hinter' : '↔'} ${asLabel(b)} entfernen?`, confirmText: 'Entfernen' })) {
      act(() => api('DELETE', `${API}/asn-links/${l.id}`), 'Verbindung entfernt');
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
      const parts = [as.nets.length ? `${as.nets.length} ${as.nets.length === 1 ? 'Netz' : 'Netze'}` : '', as.spaces.length ? (as.spaces.length === 1 ? 'Bereich' : `${as.spaces.length} Bereiche`) : ''];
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
        d = `M${x1},${y1} C${x1},${y1 + 46} ${x2},${y2 - 46} ${x2},${y2}`;
      } else {
        const left = a.cx <= b.cx ? a : b;
        const right = left === a ? b : a;
        const x1 = left.x + W; const y1 = left.y + H / 2; const x2 = right.x; const y2 = right.y + H / 2;
        const lift = left.li === right.li ? -34 : 0;
        d = `M${x1},${y1} C${x1 + 30},${y1 + lift} ${x2 - 30},${y2 + lift} ${x2},${y2}`;
      }
      const path = el('path', { d, class: `edge ${l.kind}${hi ? ' hi' : ''}${dim ? ' dim' : ''}`, 'marker-end': l.kind === 'transit' ? (hi ? 'url(#asn-arrow-hi)' : 'url(#asn-arrow)') : null });
      path.append(el('title', {}, `AS${asnById(l.asn_id)?.asn} ${l.kind === 'transit' ? 'liegt hinter' : 'peert mit'} AS${asnById(l.upstream_id)?.asn}${l.note ? ` · ${l.note}` : ''}`));
      svg.append(path);
    }
    // Knoten
    for (const a of asns) {
      const p = pos.get(a.id);
      const t = asnType(a.asn);
      const related = !asnSel || a.id === asnSel || linksOf().some(l => (l.asn_id === asnSel && l.upstream_id === a.id) || (l.upstream_id === asnSel && l.asn_id === a.id));
      const g = el('g', { class: `node t-${t.id} s-${a.status}${a.id === asnSel ? ' sel' : ''}${related ? '' : ' dim'}`, transform: `translate(${p.x},${p.y})`, tabindex: 0 },
        el('rect', { width: W, height: H, rx: 10, class: 'box' }),
        el('rect', { width: 4, height: H - 16, x: 8, y: 8, rx: 2, class: 'stripe' }),
        el('text', { x: 20, y: 22, class: 'asn' }, `AS${a.asn}`),
        el('text', { x: 20, y: 40, class: 'name' }, (a.name || t.label).slice(0, 24)));
      const nc = netCount.get(a.id);
      if (nc) g.append(el('text', { x: W - 10, y: 22, class: 'nets', 'text-anchor': 'end' }, nc));
      g.append(el('title', {}, `AS${a.asn}${a.name ? ` · ${a.name}` : ''} · ${t.label} · ${REG_STATUS[a.status] || a.status}`));
      g.addEventListener('click', () => onSelect(a));
      g.addEventListener('dblclick', () => onOpen(a));
      svg.append(g);
    }
    return svg;
  }

  function asnPanel(a) {
    if (!a) {
      return h('div', { class: 'asn-panel muted' },
        h('div', { class: 'section-title' }, 'ASN-Plan'),
        h('p', {}, 'Ein AS anklicken zeigt seine Upstreams, die ASNs dahinter und Peers. Doppelklick bearbeitet es.'),
        h('div', { class: 'asn-legend' },
          h('div', {}, h('span', { class: 'lg-line transit' }), 'Transit – Pfeil vom Upstream zum AS dahinter'),
          h('div', {}, h('span', { class: 'lg-line peering' }), 'Peering – gleichrangig'),
          h('div', {}, h('span', { class: 'lg-box t-public' }), 'öffentliches AS'),
          h('div', {}, h('span', { class: 'lg-box t-private' }), 'privates AS (64512–65534, 4200000000+)'),
          h('div', {}, h('span', { class: 'lg-box t-reserved' }), 'reserviert / Dokumentation')));
    }
    const t = asnType(a.asn);
    const linkRow = (l, otherId, kindText) => {
      const o = asnById(otherId);
      return h('div', { class: 'asn-link-row' },
        h('button', { class: 'crumb mono', onclick: () => { asnSel = o.id; rerender(); } }, asLabel(o)),
        h('span', { class: 'muted' }, o.name || ''),
        h('span', { class: `chip tiny k-${l.kind}` }, kindText),
        l.note ? h('span', { class: 'muted small' }, l.note) : null,
        h('span', { class: 'tb-space' }),
        h('button', { class: 'icon-btn', title: 'Verbindung entfernen', onclick: () => removeLink(l) }, ctx.svgIcon('close')));
    };
    const ups = upstreamsOf(a);
    const downs = downstreamsOf(a);
    const peers = peersOf(a);
    return h('div', { class: 'asn-panel' },
      h('div', { class: 'asn-panel-head' },
        h('span', { class: 'dt-net mono' }, asLabel(a)),
        h('button', { class: 'btn small-btn', onclick: () => asnDialog(a) }, 'Bearbeiten')),
      h('div', { class: 'net-chips' },
        h('span', { class: `chip t-${t.id}` }, t.label),
        h('span', { class: `chip st-${REG_STATUS_CLASS[a.status] || 'free'}` }, REG_STATUS[a.status] || a.status),
        asdot(a.asn) ? h('span', { class: 'chip' }, `asdot ${asdot(a.asn)}`) : null),
      a.name ? h('div', { class: 'asn-name' }, a.name) : null,
      a.description ? h('p', { class: 'ipam-desc' }, a.description) : null,
      h('div', { class: 'section-title' }, `Upstreams (${ups.length})`),
      ups.length ? ups.map(l => linkRow(l, l.upstream_id, 'Transit')) : h('div', { class: 'muted small' }, 'Keine – oberste Ebene.'),
      h('div', { class: 'section-title' }, `Dahinter (${downs.length})`),
      downs.length ? downs.map(l => linkRow(l, l.asn_id, 'Transit')) : h('div', { class: 'muted small' }, 'Keine.'),
      h('div', { class: 'section-title' }, `Peers (${peers.length})`),
      peers.length ? peers.map(l => linkRow(l, l.asn_id === a.id ? l.upstream_id : l.asn_id, 'Peering')) : h('div', { class: 'muted small' }, 'Keine.'),
      (() => {
        const as = assignedTo('asn_id', a.id);
        const count = as.spaces.length + as.nets.length;
        return [
          h('div', { class: 'section-title' }, `Netze (${count})`),
          count ? h('div', { class: 'asn-nets' }, ...assignedChips(as)) : h('div', { class: 'muted small' }, 'Keine – im Netz oder Bereich unter „ASN“ zuordnen.'),
          count && as.total > as.nets.length ? h('div', { class: 'muted small' }, `gilt für ${as.total} Netze inkl. Unternetze`) : null
        ];
      })(),
      h('div', { class: 'asn-panel-actions' },
        h('button', { class: 'btn small-btn', onclick: () => linkDialog({ asn_id: a.id, upstream_id: [...model().asns.values()].find(x => x.id !== a.id)?.id }) }, 'Upstream hinzufügen …'),
        h('button', { class: 'btn small-btn', onclick: () => asnDialog(null, { upstream_id: a.id }) }, 'AS dahinter anlegen …'),
        h('button', { class: 'btn small-btn', onclick: () => linkDialog({ kind: 'peering', asn_id: a.id, upstream_id: [...model().asns.values()].find(x => x.id !== a.id)?.id }) }, 'Peering …'),
        h('button', { class: 'btn small-btn', onclick: async () => { await copyText(`AS${a.asn}`); toast('Kopiert'); } }, 'Kopieren')));
  }

  let lastContainer = null;
  const rerender = () => lastContainer && renderAsns(lastContainer);

  function renderAsns(container) {
    lastContainer = container;
    const asns = [...model().asns.values()];
    if (asnSel && !model().asns.has(asnSel)) asnSel = null;
    const sel = asnSel ? asnById(asnSel) : null;
    const viewSeg = h('div', { class: 'seg' },
      ...[['plan', 'Plan'], ['list', 'Liste']].map(([id, label]) => h('button', { class: asnView === id ? 'on' : '', onclick: () => { asnView = id; store(ASN_VIEW_KEY, id); rerender(); } }, label)));
    const head = h('div', { class: 'ipam-tabbar asn-bar' },
      viewSeg,
      h('span', { class: 'muted small' }, `${asns.length} ASNs · ${linksOf().filter(l => l.kind === 'transit').length} Transit · ${linksOf().filter(l => l.kind === 'peering').length} Peering`),
      h('span', { class: 'tb-space' }),
      h('button', { class: 'btn small-btn', onclick: () => asnDialog() }, 'ASN anlegen …'),
      h('button', { class: 'btn small-btn', onclick: () => linkDialog(asnSel ? { asn_id: asnSel } : {}) }, 'Verbindung anlegen …'),
      asnView === 'list' ? h('button', { class: 'icon-btn', title: 'Spalten anpassen', onclick: () => customizeColumns('asns') }, icon('mdi-table-cog', 'Spalten', 'sm')) : null);
    let body;
    if (!asns.length) {
      body = h('div', { class: 'ipam-empty muted' }, 'Noch keine ASNs – „ASN anlegen …“. Danach Upstreams verbinden, der Plan zeichnet sich von selbst.');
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
            { label: 'Im Plan zeigen', icon: 'mdi-graph-outline', run: () => { asnSel = a.id; asnView = 'plan'; store(ASN_VIEW_KEY, 'plan'); rerender(); } },
            { label: 'Bearbeiten …', icon: 'mdi-pencil-outline', run: () => asnDialog(a) },
            { label: 'Löschen …', icon: 'mdi-trash-can-outline', danger: true, run: async () => { if (await confirmDialog({ message: `${asLabel(a)} mit allen Verbindungen löschen?` })) act(() => api('POST', `${API}/asns/bulk-delete`, { ids: [a.id] }), 'ASN gelöscht'); } }
          ],
          cols: [
            { head: 'ASN', col: 'asn', cell: a => editCell(a, 'asn', 'asns') },
            { head: 'Name', col: 'name', cell: a => editCell(a, 'name', 'asns') },
            { head: 'Beschreibung', col: 'desc', cell: a => editCell(a, 'description', 'asns') },
            { head: 'Typ', col: 'atype', cell: a => { const t = asnType(a.asn); return h('td', {}, h('span', { class: `chip tiny t-${t.id}` }, t.label)); } },
            { head: 'Status', col: 'vstatus', cell: a => statusCell(a, 'asns') },
            { head: 'Upstreams', col: 'ups', cell: a => h('td', {}, ...upstreamsOf(a).map(l => h('button', { class: 'chip net-chip', onclick: e => { e.stopPropagation(); asnSel = l.upstream_id; rerender(); } }, asLabel(asnById(l.upstream_id))))) },
            { head: 'Dahinter', col: 'behind', cell: a => h('td', { class: 'num muted' }, String(downstreamsOf(a).length)) },
            { head: 'Netze', col: 'anets', cell: a => h('td', {}, ...assignedChips(assignedTo('asn_id', a.id))) }
          ]
        }),
        asnPanel(sel));
    }
    container.replaceChildren(h('div', { class: 'ipam-detail full' },
      h('div', { class: 'ipam-dhead' }, h('div', { class: 'ipam-dtitle' }, icon('mdi-graph-outline', '', 'sm'), h('span', { class: 'dt-net' }, 'Autonome Systeme'))),
      head, body));
  }

  // ====================================================================
  // AD-Sites
  // ====================================================================

  function siteDialog(site = null) {
    const name = input(site?.name, { placeholder: 'z. B. Madrid-HQ (ohne Leerzeichen)' });
    const desc = input(site?.description || '', { placeholder: 'optional' });
    const loc = input(site?.location || '', { placeholder: 'Ort, Adresse, Gebäude …' });
    const status = selectEl(Object.entries(REG_STATUS), site?.status || 'active');
    const values = () => ({ name: name.value, description: desc.value, location: loc.value, status: status.value });
    modal(site ? 'AD-Site bearbeiten' : 'AD-Site anlegen',
      h('div', {}, field('Name', name, 'Wie im Active Directory: Buchstaben, Ziffern und Bindestrich.'), field('Beschreibung', desc), field('Standort', loc), field('Status', status)),
      'Speichern', m => act(() => (site ? api('PUT', `${API}/ad-sites/${site.id}`, values()) : api('POST', `${API}/ad-sites`, values())),
        site ? 'AD-Site gespeichert' : 'AD-Site angelegt', () => { m.close(); return null; }));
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
    if (!list.length) return toast('Noch keine Netze mit AD-Site', 'error');
    const q = t => `'${String(t).replace(/'/g, "''")}'`;
    const script = [
      '# AD-Subnetze aus dem Leitstand-Netzplan',
      '# Vorhandene Subnetze werden aktualisiert, fehlende angelegt (Modul ActiveDirectory).',
      'Import-Module ActiveDirectory',
      '$subnets = @(',
      ...list.map(({ n, site }, i) => `  @{ Name = ${q(`${n.network}/${n.prefix}`)}; Site = ${q(site.name)}; Description = ${q(n.name || n.description || '')}; Location = ${q(n.location || site.location || '')} }${i < list.length - 1 ? ',' : ''}`),
      ')',
      'foreach ($s in $subnets) {',
      '  $p = @{ Site = $s.Site }',
      '  if ($s.Description) { $p.Description = $s.Description }',
      '  if ($s.Location) { $p.Location = $s.Location }',
      "  if (Get-ADReplicationSubnet -Filter \"Name -eq '$($s.Name)'\") { Set-ADReplicationSubnet -Identity $s.Name @p }",
      '  else { New-ADReplicationSubnet -Name $s.Name @p }',
      '}'
    ].join('\n');
    const missing = [...new Set(list.map(x => x.site.name))];
    const pre = h('pre', { class: 'ps-script' }, script);
    modal('AD-Subnetze als PowerShell', h('div', {},
      h('p', { class: 'muted small' }, `${list.length} Subnetze für ${missing.length} Sites. Exportiert wird jeweils das Netz, an dem eine Site beginnt – Unternetze mit derselben Site braucht das AD nicht. Die Sites (${missing.join(', ')}) müssen im AD schon existieren.`),
      pre), 'Kopieren', async m => { await copyText(script); toast('PowerShell kopiert'); m.close(); }, { wide: true });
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
        { label: 'Bearbeiten …', icon: 'mdi-pencil-outline', run: () => siteDialog(x) },
        { label: 'Löschen …', icon: 'mdi-trash-can-outline', danger: true, run: async () => { if (await confirmDialog({ message: `AD-Site „${x.name}“ löschen? Zugeordnete Netze verlieren die Site (Rückgängig möglich).` })) act(() => api('POST', `${API}/ad-sites/bulk-delete`, { ids: [x.id] }), 'AD-Site gelöscht'); } }
      ],
      cols: [
        { head: 'Name', col: 'name', cell: x => editCell(x, 'name', 'sites') },
        { head: 'Beschreibung', col: 'desc', cell: x => editCell(x, 'description', 'sites') },
        { head: 'Standort', col: 'sloc', cell: x => editCell(x, 'location', 'sites') },
        { head: 'Status', col: 'vstatus', cell: x => statusCell(x, 'sites') },
        { head: 'Netze', col: 'snets', cell: x => { const a = assignedTo('ad_site_id', x.id); return a.spaces.length || a.nets.length ? h('td', {}, ...assignedChips(a)) : h('td', { class: 'muted' }, 'nicht zugeordnet'); } },
        { head: 'Gilt für', col: 'stotal', cls: 'num', cell: x => { const t = assignedTo('ad_site_id', x.id).total; return h('td', { class: 'num muted' }, t ? `${t} ${t === 1 ? 'Netz' : 'Netze'}` : '–'); } }
      ]
    });
    container.replaceChildren(h('div', { class: 'ipam-detail full' },
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-domain', '', 'sm'), h('span', { class: 'dt-net' }, 'AD-Sites')),
        h('div', { class: 'net-chips' },
          h('span', { class: 'chip' }, `${sites.length} Sites`),
          h('span', { class: 'chip' }, `${adSubnets().length} AD-Subnetze`),
          without ? h('span', { class: 'chip warn', title: 'Netze, die weder selbst noch geerbt eine AD-Site haben' }, `${without} Netze ohne Site`) : null)),
      h('div', { class: 'ipam-tabbar' },
        h('span', { class: 'muted small' }, 'Zuordnen im Netz oder Bereich unter „AD-Site“ – Unternetze erben, solange sie nichts anderes haben.'),
        h('span', { class: 'tb-space' }),
        h('button', { class: 'btn small-btn', onclick: () => siteDialog() }, 'AD-Site anlegen …'),
        h('button', { class: 'btn small-btn', title: 'Subnetze mit Site als PowerShell (New-/Set-ADReplicationSubnet)', onclick: exportDialog }, 'PowerShell …'),
        h('button', { class: 'icon-btn', title: 'Spalten anpassen', onclick: () => customizeColumns('sites') }, icon('mdi-table-cog', 'Spalten', 'sm'))),
      sites.length ? tableEl : h('div', { class: 'ipam-empty muted' }, 'Noch keine AD-Sites – „AD-Site anlegen …“.')));
  }

  return { renderVlans, renderAsns, renderSites };
}
