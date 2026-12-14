// Netzplan (IPAM) – eigenständiges Oberflächen-Modul.
// Der Gastgeber (Leitstand) übergibt nur eine schmale Schnittstelle "host":
//   { h, api, toast, openModal, confirmDialog, icon, svgIcon, copyText }
// damit Fenster, Bestätigungen und Icons überall gleich aussehen. Rechnen: ../ipcore.js
import {
  FAM, parseAddr, parseCidr, fmt, fmtV4, maskOf, allOnes, lastOf, rangeToCidrs, num, big, cidrText, rangeLabel
} from '../ipcore.js';
import { createRegistryUI } from './registry-ui.js';
import { openHelp } from './help.js';

const API = '/api/ipam';
const NET_STATUS = { free: 'Frei', planned: 'Geplant', reserved: 'Reserviert', assigned: 'Zugewiesen' };
const ADDR_STATUS = { used: 'Belegt', reserved: 'Reserviert', dhcp: 'DHCP' };
const REG_STATUS = { active: 'Aktiv', planned: 'Geplant', reserved: 'Reserviert', deprecated: 'Ausgemustert' };
// Farben der Status (CSS-Klassen st-*) für VLANs/ASNs
const REG_STATUS_CLASS = { active: 'assigned', planned: 'planned', reserved: 'reserved', deprecated: 'free' };
const STORE_KEY = 'leitstand.ipam';
const MAX_LIST = 4096;

let instance = null;

export function openIpam(host, opts = {}) {
  if (instance) {
    if (opts.query) instance.search(opts.query);
    return instance;
  }
  if (!document.getElementById('ipam-css')) {
    document.head.append(Object.assign(document.createElement('link'), {
      id: 'ipam-css', rel: 'stylesheet', href: new URL('./ipam.css', import.meta.url).href
    }));
  }
  instance = createView(host, opts);
  return instance;
}

// ====================================================================
// Datenmodell: Baum aus dem Enthaltensein der Netze
// ====================================================================

const contains = (a, value) => value >= a.n && value <= a.last;

function build(data) {
  const spaces = data.spaces.map(s => ({ ...s, kind: 'space', key: `s${s.id}`, roots: { 4: [], 6: [] }, addrs: [], count: 0 }));
  const spaceById = new Map(spaces.map(s => [s.id, s]));
  const nets = new Map();
  const stacks = new Map();
  for (const r of data.nets) {
    const fam = FAM[r.family];
    const n = parseAddr(r.network).value;
    const node = {
      ...r, kind: 'net', key: `n${r.id}`, fam, n, cf: parseCf(r.custom),
      last: lastOf(fam, n, r.prefix), size: 1n << BigInt(fam.bits - r.prefix),
      children: [], parent: null, space: spaceById.get(r.space_id)
    };
    nets.set(r.id, node);
    // Server liefert sortiert (Bereich, Familie, Adresse, Präfix) – ein Stapel reicht
    const sk = `${r.space_id}-${r.family}`;
    const stack = stacks.get(sk) || [];
    stacks.set(sk, stack);
    while (stack.length && !contains(stack[stack.length - 1], node.n)) stack.pop();
    node.parent = stack[stack.length - 1] || null;
    (node.parent ? node.parent.children : node.space.roots[r.family]).push(node);
    node.depth = node.parent ? node.parent.depth + 1 : 0;
    node.space.count++;
    stack.push(node);
  }
  for (const r of data.addresses) {
    const fam = FAM[r.family];
    const space = spaceById.get(r.space_id);
    if (!space) continue;
    space.addrs.push({ ...r, kind: 'addr', fam, v: parseAddr(r.address).value, space, cf: parseCf(r.custom) });
  }
  const addrs = new Map(spaces.flatMap(s => s.addrs.map(a => [a.id, a])));
  const vlans = new Map((data.vlans || []).map(v => [v.id, { ...v, n: v.vid }]));
  const asns = new Map((data.asns || []).map(a => [a.id, { ...a, n: a.asn }]));
  const adSites = new Map((data.ad_sites || []).map(x => [x.id, { ...x }]));
  const locations = new Map((data.locations || []).map(x => [x.id, { ...x, kind: 'location' }]));
  const locLinks = new Map();
  for (const l of data.loc_links || []) {
    const k = `${l.kind}:${l.ref_id}`;
    if (!locLinks.has(k)) locLinks.set(k, []);
    locLinks.get(k).push(l.location_id);
  }
  const vrfs = new Map((data.vrfs || []).map(x => [x.id, { ...x }]));
  const seen = new Map((data.seen || []).map(x => [`${x.space_id}:${x.family}:${x.address}`, x]));
  CTX = {
    spaces, spaceById, nets, addrs, vlans, vlanGroups: data.vlan_groups || [], asns, asnLinks: data.asn_links || [], adSites,
    locations, locLinks, vrfs, customFields: data.custom_fields || [], seen
  };
  return CTX;
}

const parseCf = t => { try { return JSON.parse(t || '{}') || {}; } catch { return {}; } };

// Zuletzt gebautes Modell – für die Vererbung über Standorte
let CTX = null;

// Engstes Netz, in dem eine Adresse liegt
const netOfAddr = a => chainFor(a.space.roots[a.family], a.v).pop() || null;

// Ebenen eines Eintrags von unten nach oben: (Adresse →) Netze → Bereich
function levels(node) {
  const out = [];
  let n = null;
  if (node?.kind === 'addr') { out.push(node); n = netOfAddr(node); } else if (node?.kind === 'net') n = node;
  for (; n; n = n.parent) out.push(n);
  const sp = node?.kind === 'space' ? node : node?.space;
  if (sp) out.push(sp);
  return out;
}

// Eigene Standort-Angabe einer Ebene (ohne Vererbung)
function ownLocation(n) {
  if (n.kind === 'space') return n.location_id ? { mode: 'single', id: n.location_id } : null;
  if (n.loc_mode === 'none') return { mode: 'none' };
  if (n.loc_mode === 'multi') return { mode: 'multi', ids: CTX?.locLinks.get(`${n.kind === 'addr' ? 'addr' : 'net'}:${n.id}`) || [] };
  return n.location_id ? { mode: 'single', id: n.location_id } : null;
}

// Standort eines Netzes/einer Adresse: eigener, sonst geerbt. mode: single | multi | none | null (nicht zugeordnet)
export function effLocation(node, skipSelf = false) {
  for (const l of levels(node)) {
    if (skipSelf && l === node) continue;
    const o = ownLocation(l);
    if (o) return { ...o, from: l, own: l === node };
  }
  return { mode: null, from: null, own: false };
}

// VLAN-Gruppe / ASN / AD-Site / VRF: eigener Wert, sonst vom übergeordneten Netz bzw. Bereich.
// VLAN-Gruppe, ASN und AD-Site kommen außerdem vom Standort, wenn die Ebene einen hat
// („Transit“ und „mehrere Standorte“ geben nichts vom Standort weiter).
const LOC_KEYS = ['vlan_group_id', 'asn_id', 'ad_site_id'];
export function inherited(node, key) {
  let locDone = false;
  for (const l of levels(node)) {
    if (l[key]) return { id: l[key], from: l, own: l === node };
    if (!LOC_KEYS.includes(key) || locDone) continue;
    const o = ownLocation(l);
    if (!o) continue;
    locDone = true;
    const loc = o.mode === 'single' ? CTX?.locations.get(o.id) : null;
    if (loc?.[key]) return { id: loc[key], from: loc, own: false };
  }
  return { id: null, from: null, own: false };
}

// Eigenes Feld: eigener Wert, bei vererbbaren Feldern sonst vom nächsten übergeordneten Netz
export function cfValue(item, field) {
  const own = item.cf?.[field.key];
  if (own !== undefined && own !== '') return { value: own, own: true, from: item };
  if (!field.inherit) return { value: '', own: false, from: null };
  for (const l of levels(item)) if (l !== item && l.cf?.[field.key]) return { value: l.cf[field.key], own: false, from: l };
  return { value: '', own: false, from: null };
}

// Kette vom Wurzelnetz bis zum Netz, das die Adresse am engsten umschließt
function chainFor(list, value) {
  const chain = [];
  let level = list;
  while (level) {
    const hit = level.find(x => contains(x, value));
    if (!hit) break;
    chain.push(hit);
    level = hit.children;
  }
  return chain;
}

function gapsOf(node) {
  const out = [];
  let cur = node.n;
  for (const c of node.children) {
    if (c.n > cur) out.push(...rangeToCidrs(node.fam, cur, c.n - 1n));
    cur = c.last + 1n;
  }
  if (cur <= node.last && node.children.length) out.push(...rangeToCidrs(node.fam, cur, node.last));
  return out.map(g => ({ ...g, last: lastOf(node.fam, g.network, g.prefix), size: 1n << BigInt(node.fam.bits - g.prefix) }));
}

// Bei IPv4 bis /30 sind Netz- und Broadcast-Adresse nicht nutzbar – außer das Netz erlaubt sie (NAT-Pool u. ä.).
// /31 und /32 nutzen immer alle Adressen (RFC 3021).
const edgesReserved = node => node.fam.v === 4 && node.prefix < 31 && !node.edges_usable;
const hostRange = node => (edgesReserved(node)
  ? { first: node.n + 1n, last: node.last - 1n, count: node.size - 2n }
  : { first: node.n, last: node.last, count: node.size });

const addrsIn = node => node.space.addrs.filter(a => a.family === node.family && contains(node, a.v));

function usage(node) {
  if (node.children.length) {
    const covered = node.children.reduce((acc, c) => acc + c.size, 0n);
    const pct = Number((covered * 1000n) / node.size) / 10;
    const assigned = node.children.filter(c => c.status === 'assigned').length;
    return { pct, text: `${pct.toLocaleString('de-AT')} % aufgeteilt`, detail: `${node.children.length} Unternetze, ${assigned} zugewiesen` };
  }
  const used = BigInt(addrsIn(node).length);
  const hosts = hostRange(node).count;
  const pct = hosts > 0n ? Number((used * 1000n) / hosts) / 10 : 0;
  return { pct, text: `${num(used)} / ${big(hosts)}`, detail: `${num(used)} von ${big(hosts)} Adressen eingetragen` };
}

const hex = (fam, n) => n.toString(16).toUpperCase().padStart(fam.bits / 4, '0');

// ====================================================================
// Oberfläche
// ====================================================================

function createView(host, opts) {
  const { h, api, toast, openModal, confirmDialog, icon, svgIcon, copyText } = host;
  const saved = (() => { try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { return {}; } })();
  const expanded = new Set(saved.expanded || []);
  let firstLoad = !saved.expanded;
  let sel = saved.sel || null;
  let model = null;
  let query = opts.query || '';
  let tab = null;
  let visible = [];
  let menu = null;

  const persist = () => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ expanded: [...expanded], sel, mode })); } catch { /* egal */ }
  };

  // ---------- Grundgerüst ----------

  const searchInput = h('input', {
    type: 'text', class: 'ipam-search', value: query, spellcheck: false, autocomplete: 'off',
    placeholder: 'Suchen: Adresse, Netz, Name, VLAN …'
  });
  const clearBtn = h('button', { class: 'icon-btn ipam-clear', title: 'Suche leeren', onclick: () => search('') }, svgIcon('close'));
  const searchInfo = h('div', { class: 'ipam-search-info' });
  const tree = h('div', { class: 'ipam-tree', tabindex: '0' });
  // Gestrichelte Leitlinien im Baum: zeigen, wo ein Netzbereich beginnt und endet (Einstellung pro Browser)
  const GUIDES_KEY = 'leitstand.ipam.guides';
  let guides = (() => { try { return localStorage.getItem(GUIDES_KEY) !== '0'; } catch { return true; } })();
  const guidesBtn = h('button', {
    class: 'icon-btn ipam-guides', onclick: () => {
      guides = !guides;
      try { localStorage.setItem(GUIDES_KEY, guides ? '1' : '0'); } catch { /* egal */ }
      paintGuides();
    }
  }, icon('mdi-format-list-group', 'Leitlinien', 'sm'));
  const paintGuides = () => {
    tree.classList.toggle('guides', guides);
    guidesBtn.classList.toggle('on', guides);
    guidesBtn.title = guides ? 'Leitlinien im Baum ausblenden' : 'Leitlinien im Baum einblenden (zeigen, wo ein Netzbereich beginnt und endet)';
  };
  paintGuides();
  const toolbar = h('div', { class: 'ipam-toolbar' });
  const detail = h('div', { class: 'ipam-detail' });
  // Ansichten des Netzplans: Netze (Baum) und die Verwaltungen
  const MODES = [['nets', 'Netze'], ['locations', 'Standorte'], ['vlans', 'VLANs'], ['asns', 'ASNs'], ['sites', 'AD-Sites'], ['vrfs', 'VRFs'], ['sync', 'Abgleich']];
  let mode = MODES.some(([id]) => id === saved.mode) ? saved.mode : 'nets';
  const modeSeg = h('div', { class: 'seg ipam-modes' });
  const mainNets = h('div', { class: 'ipam-main' },
    h('div', { class: 'ipam-side' }, h('div', { class: 'ipam-search-wrap' }, h('div', { class: 'search-line' }, h('div', { class: 'search-box' }, searchInput, clearBtn), guidesBtn), searchInfo), tree),
    detail);
  const mainOther = h('div', { class: 'ipam-main other' });
  function paintModes() {
    modeSeg.replaceChildren(...MODES.map(([id, label]) =>
      h('button', { class: id === mode ? 'on' : '', onclick: () => setMode(id) }, label,
        id === 'sync' && syncOpen ? h('span', { class: 'mode-badge', title: 'Offene Abweichungen' }, String(syncOpen)) : null)));
    mainNets.hidden = mode !== 'nets';
    mainOther.hidden = mode === 'nets';
  }
  function setMode(next) {
    mode = next;
    persist();
    render();
  }
  const overlay = h('div', { class: 'ipam-overlay' },
    h('div', { class: 'ipam glass' },
      h('div', { class: 'ipam-head' },
        h('div', { class: 'ipam-title' }, icon('mdi-lan', 'Netzplan', 'sm'), h('span', {}, 'Netzplan')),
        modeSeg,
        toolbar,
        h('button', { class: 'icon-btn', title: 'Schließen (Esc)', onclick: () => close() }, svgIcon('close'))),
      mainNets,
      mainOther));
  document.body.append(overlay);
  requestAnimationFrame(() => overlay.classList.add('show'));

  // ---------- Laden ----------

  async function reload(next) {
    try {
      const data = await api('GET', API);
      model = build(data);
      model.history = data.history || {};
      model.links = new Map((data.links || []).map(l => [l.net_id, l]));
      // Offene Abweichungen für die Marke am „Abgleich“ (nebenbei, blockiert nichts)
      api('GET', `${API}/sync`).then(r => { syncOpen = r.integrations.reduce((n, i) => n + i.open, 0); paintModes(); }).catch(() => {});
    } catch (err) {
      toast(err.message, 'error');
      if (!model) close();
      return;
    }
    if (firstLoad) {
      for (const s of model.spaces) { expanded.add(s.key); expanded.add(`f${s.id}-4`); expanded.add(`f${s.id}-6`); }
      firstLoad = false;
    }
    if (next) sel = next;
    if (!resolve(sel)) sel = model.spaces[0] ? { type: 'space', id: model.spaces[0].id } : null;
    revealSel();
    render();
  }

  // Aktion ausführen, Meldung zeigen, neu laden
  async function act(fn, message, next) {
    try {
      const result = await fn();
      if (message) toast(typeof message === 'function' ? message(result) : message);
      await reload(typeof next === 'function' ? next(result) : next);
      return result;
    } catch (err) {
      toast(err.message, 'error');
      return null;
    }
  }

  // ---------- Auswahl ----------

  function resolve(s) {
    if (!s || !model) return null;
    if (s.type === 'space') return model.spaceById.get(s.id) || null;
    if (s.type === 'fam') {
      const space = model.spaceById.get(s.id);
      return space ? { kind: 'fam', space, v: s.v, key: `f${s.id}-${s.v}`, children: space.roots[s.v] } : null;
    }
    if (s.type === 'net') return model.nets.get(s.id) || null;
    return null;
  }

  const selFor = node => (node.kind === 'net' ? { type: 'net', id: node.id }
    : node.kind === 'fam' ? { type: 'fam', id: node.space.id, v: node.v } : { type: 'space', id: node.id });

  function revealSel() {
    const node = resolve(sel);
    if (!node) return;
    if (node.kind === 'net') {
      expanded.add(node.space.key);
      expanded.add(`f${node.space.id}-${node.family}`);
      for (let p = node.parent; p; p = p.parent) expanded.add(p.key);
    } else if (node.kind === 'fam') expanded.add(node.space.key);
  }

  function select(node, { keepTab = false } = {}) {
    sel = selFor(node);
    if (!keepTab) tab = null;
    revealSel();
    persist();
    render();
    tree.querySelector('.ipam-row.sel')?.scrollIntoView({ block: 'nearest' });
  }

  function toggle(key, open) {
    if (open ?? !expanded.has(key)) expanded.add(key); else expanded.delete(key);
    persist();
    renderTree();
  }

  // ---------- Suche ----------
  // Der Baum bleibt vollständig: Treffer werden aufgeklappt und markiert, Enter springt zum nächsten.

  let hitList = [];
  let hitIndex = -1;

  function computeHits() {
    const q = query.trim().toLowerCase();
    if (!q || !model) return [];
    const hits = [];
    const addr = parseAddr(q);
    const cidr = q.includes('/') ? parseCidr(q) : null;
    for (const space of model.spaces) {
      if (addr) {
        const chain = chainFor(space.roots[addr.fam.v], addr.value);
        if (chain.length) hits.push(chain[chain.length - 1]);
        continue;
      }
      if (cidr && !cidr.error) {
        const chain = chainFor(space.roots[cidr.fam.v], cidr.network);
        const exact = chain.find(n => n.n === cidr.network && n.prefix === cidr.prefix);
        if (exact || chain.length) hits.push(exact || chain[chain.length - 1]);
        continue;
      }
      for (const node of model.nets.values()) {
        if (node.space !== space) continue;
        const loc = ownLocation(node);
        const text = `${node.network}/${node.prefix} ${node.name} ${node.description} ${node.vlan_name} ${node.location} ${node.gateway} ${Object.values(node.cf || {}).join(' ')} ${loc?.mode === 'single' ? model.locations.get(loc.id)?.name || '' : ''}`.toLowerCase();
        if (text.includes(q) || String(node.vlan_id ?? '') === q) hits.push(node);
      }
    }
    return hits;
  }

  function paintSearchInfo() {
    searchInfo.replaceChildren();
    clearBtn.hidden = !query;
    if (!query.trim()) return;
    if (!hitList.length) { searchInfo.append(h('span', { class: 'muted' }, `Nichts gefunden für „${query.trim()}“`)); return; }
    searchInfo.append(
      h('span', {}, hitList.length === 1 ? '1 Treffer' : `${hitIndex >= 0 ? `${hitIndex + 1} von ` : ''}${hitList.length} Treffern`),
      hitList.length > 1 ? h('span', { class: 'muted' }, ' · Enter = nächster, Umschalt+Enter = vorheriger') : null);
  }

  function nextHit(dir = 1) {
    if (!hitList.length) return;
    hitIndex = (hitIndex + dir + hitList.length) % hitList.length;
    select(hitList[hitIndex]);
    paintSearchInfo();
  }

  // Treffer im vollständigen Baum aufklappen; Adressen und Netze springen sofort zum Treffer
  function runSearch() {
    hitList = computeHits();
    hitIndex = -1;
    for (const n of hitList.slice(0, 200)) {
      expanded.add(n.space.key);
      expanded.add(`f${n.space.id}-${n.family}`);
      for (let p = n.parent; p; p = p.parent) expanded.add(p.key);
    }
    const q = query.trim();
    if (hitList.length && (parseAddr(q) || q.includes('/'))) nextHit(1);
    else renderTree();
    paintSearchInfo();
  }

  function search(text) {
    query = text;
    searchInput.value = text;
    runSearch();
  }

  searchInput.addEventListener('input', () => { query = searchInput.value; runSearch(); });
  searchInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); nextHit(e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape' && query) { e.stopPropagation(); search(''); }
    if (e.key === 'ArrowDown') { e.preventDefault(); tree.focus(); }
  });

  // ---------- Baum ----------

  const badge = (node, extra = '') => h('span', {
    class: `pfx st-${node.status}${node.children?.length ? ' container' : ''}${extra}`,
    title: NET_STATUS[node.status]
  }, String(node.prefix));

  function row(node, depth, { label, sub, iconName, open, hit }) {
    const key = node.key;
    const isSel = (() => { const r = resolve(sel); return r && r.key === key; })();
    const hasKids = node.kind === 'space' || node.children.length > 0;
    visible.push(node);
    return h('div', {
      class: `ipam-row${isSel ? ' sel' : ''}${hit ? ' hit' : ''} k-${node.kind}`,
      style: { '--d': depth },
      dataset: { key },
      onclick: () => select(node),
      ondblclick: () => hasKids && toggle(key),
      oncontextmenu: e => { e.preventDefault(); select(node); showMenu(e.clientX, e.clientY, actionsFor(node)); }
    },
      hasKids
        ? h('span', { class: `caret${open ? ' open' : ''}`, onclick: e => { e.stopPropagation(); toggle(key); } })
        : h('span', { class: 'caret none' }),
      node.kind === 'net' ? badge(node) : icon(iconName, label, 'sm'),
      h('span', { class: `ipam-label${node.kind === 'net' && node.status === 'assigned' ? ' strong' : ''}` }, label),
      sub ? h('span', { class: 'ipam-sub' }, sub) : null,
      node.kind === 'net' || node.kind === 'space' ? treeTags(node) : null);
  }

  function renderTree() {
    const hits = new Set(hitList.map(n => n.id));
    visible = [];
    const out = [];
    const walk = (list, depth) => {
      for (const node of list) {
        const open = node.children.length > 0 && expanded.has(node.key);
        out.push(row(node, depth, { label: node.network, sub: node.name, open, hit: hits.has(node.id) }));
        if (open) walk(node.children, depth + 1);
      }
    };
    for (const space of model?.spaces || []) {
      const sOpen = expanded.has(space.key);
      out.push(row(space, 0, { label: space.name, sub: space.count ? `${space.count} Netze` : '', iconName: space.is_template ? 'mdi-file-tree-outline' : 'mdi-earth', open: sOpen }));
      if (!sOpen) continue;
      for (const v of [4, 6]) {
        const roots = space.roots[v];
        const fam = { kind: 'fam', space, v, key: `f${space.id}-${v}`, children: roots };
        const fOpen = expanded.has(fam.key);
        out.push(row(fam, 1, { label: `IPv${v}`, sub: roots.length ? '' : 'leer', iconName: 'mdi-folder-outline', open: fOpen }));
        if (fOpen) walk(roots, 2);
      }
    }
    // Namen bündig in einer Spalte: breiteste sichtbare Adresse und tiefste Ebene bestimmen die Spalte
    const shownNets = visible.filter(n => n.kind === 'net');
    tree.style.setProperty('--lw', String(Math.min(26, Math.max(11, ...shownNets.map(n => n.network.length)))));
    tree.style.setProperty('--maxd', String(Math.max(0, ...shownNets.map(n => n.depth + 2))));
    tree.replaceChildren(...out);
    clearBtn.hidden = !query;
  }

  tree.addEventListener('keydown', e => {
    const node = resolve(sel);
    const idx = visible.findIndex(n => node && n.key === node.key);
    const go = i => { if (visible[i]) select(visible[i], { keepTab: false }); };
    const kids = node?.kind === 'net' ? node.children : node?.kind === 'fam' ? node.children : node ? [1] : [];
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); go(Math.min(visible.length - 1, idx + 1)); break;
      case 'ArrowUp': e.preventDefault(); go(Math.max(0, idx - 1)); break;
      case 'ArrowRight':
        e.preventDefault();
        if (node && kids.length && !expanded.has(node.key)) toggle(node.key, true);
        else go(idx + 1);
        break;
      case 'ArrowLeft': {
        e.preventDefault();
        if (node && expanded.has(node.key)) { toggle(node.key, false); break; }
        const parent = node?.kind === 'net'
          ? (node.parent || visible.find(n => n.key === `f${node.space.id}-${node.family}`))
          : node?.kind === 'fam' ? node.space : null;
        if (parent) select(parent);
        break;
      }
      case 'F2': e.preventDefault(); if (node && node.kind !== 'fam') editNode(node); break;
      case 'Delete': e.preventDefault(); if (node) deleteMenu(node, tree.querySelector('.ipam-row.sel')); break;
      case 'Insert': e.preventDefault(); if (node) netDialog({ node: null, context: node }); break;
      case 'c': case 'C':
        if ((e.ctrlKey || e.metaKey) && node?.kind === 'net') { e.preventDefault(); copyStructureFrom(node); }
        break;
      case 'v': case 'V':
        if ((e.ctrlKey || e.metaKey) && node) { e.preventDefault(); pasteStructure(node); }
        break;
      default:
    }
  });

  // ---------- Aktionen ----------

  function actionsFor(node) {
    const isNet = node?.kind === 'net';
    const gaps = isNet ? gapsOf(node) : [];
    return [
      { label: 'Netz anlegen', icon: 'mdi-plus-network-outline', key: 'Einfg', on: !!node, run: () => netDialog({ context: node }) },
      { label: 'Aufteilen', icon: 'mdi-call-split', on: isNet && node.prefix < node.fam.bits, run: () => splitDialog(node) },
      { label: 'Freie Bereiche anlegen', icon: 'mdi-checkerboard-plus', on: isNet && gaps.length > 0, run: () => gapsDialog(node) },
      { label: 'Zusammenführen', icon: 'mdi-call-merge', on: isNet && (node.children.length > 0 || !!node.parent), run: () => mergeFrom(node) },
      { label: 'Übergeordnetes Netz entfernen', icon: 'mdi-arrow-collapse-left', on: isNet && node.children.length > 0, bar: false, run: () => removeParent(node) },
      { sep: true },
      { label: 'Adressen hinzufügen', icon: 'mdi-plus-box-multiple-outline', on: isNet, run: () => addAddressesDialog(node) },
      { label: 'Nächste freie Adresse', icon: 'mdi-ray-start-arrow', on: isNet, bar: false, run: () => nextFree(node) },
      { label: 'Regelmäßig prüfen (Ping/DNS) …', icon: 'mdi-timer-outline', on: isNet && !isTemplate(node), bar: false, run: () => getSyncUI().then(ui => ui.scheduleDialog(null, { net_ids: [node.id] })) },
      { sep: true },
      { label: 'Bearbeiten', icon: 'mdi-pencil-outline', key: 'F2', on: !!node && node.kind !== 'fam', run: () => editNode(node) },
      { label: 'Löschen …', icon: 'mdi-trash-can-outline', key: 'Entf', on: !!node && node.kind !== 'fam', run: anchor => deleteMenu(node, anchor) },
      { sep: true },
      { label: 'Als Vorlage speichern …', icon: 'mdi-content-save-outline', bar: false, on: isNet && !isTemplate(node), run: () => saveTemplateDialog(node) },
      { label: 'Vorlage anwenden …', icon: 'mdi-file-replace-outline', bar: false, on: isNet && !isTemplate(node), run: () => applyTemplateDialog(node) },
      { sep: true },
      { label: 'Netz kopieren', icon: 'mdi-content-copy', on: isNet, bar: false, run: async () => { await copyText(`${node.network}/${node.prefix}`); toast('Netz kopiert'); } },
      { label: 'Struktur kopieren', icon: 'mdi-file-tree-outline', key: 'Strg+C', bar: false, on: isNet && (node.children.length > 0 || addrsIn(node).length > 0), run: () => copyStructureFrom(node) },
      { label: structClip ? `Struktur von ${structClip.label} einfügen …` : 'Struktur einfügen …', icon: 'mdi-content-paste', key: 'Strg+V', bar: false, on: isNet && !!structClip, run: () => pasteStructure(node) }
    ];
  }

  function renderToolbar() {
    const node = resolve(sel);
    const acts = mode === 'nets' ? actionsFor(node).filter(a => !a.sep && a.bar !== false) : [];
    const btn = (a, cls = '') => {
      const b = h('button', { class: `ipam-tb act${cls}`, disabled: !a.on, title: a.key ? `${a.label} (${a.key})` : a.label, onclick: () => a.run(b) },
        icon(a.icon, a.label, 'sm'), h('span', {}, a.label.replace(' …', '')));
      return b;
    };
    const hist = model?.history || {};
    const dataBtn = h('button', { class: 'ipam-tb', onclick: () => dataMenu(dataBtn) }, icon('mdi-database-outline', 'Daten', 'sm'), h('span', {}, 'Daten'));
    const tplBtn = h('button', { class: 'ipam-tb', onclick: () => templateMenu(tplBtn) }, icon('mdi-file-tree-outline', 'Vorlagen', 'sm'), h('span', {}, 'Vorlagen'));
    toolbar.replaceChildren(...[
      h('button', { class: 'ipam-tb icon-only', disabled: !hist.undo, title: hist.undo ? `Rückgängig: ${hist.undo.label || 'letzte Aktion'} (Strg+Z)` : 'Nichts zum Rückgängigmachen', onclick: () => undo() }, icon('mdi-undo', 'Rückgängig', 'sm')),
      h('button', { class: 'ipam-tb icon-only', disabled: !hist.redo, title: hist.redo ? `Wiederholen: ${hist.redo.label || 'Aktion'} (Strg+Y)` : 'Nichts zum Wiederholen', onclick: () => redo() }, icon('mdi-redo', 'Wiederholen', 'sm')),
      h('span', { class: 'tb-sep' }),
      ...(mode === 'nets' ? [
        h('button', { class: 'ipam-tb', onclick: () => spaceDialog() }, icon('mdi-earth-plus', 'Bereich', 'sm'), h('span', {}, 'Bereich')),
        h('span', { class: 'tb-sep' })] : []),
      ...acts.map(a => btn(a)),
      h('span', { class: 'tb-space' }),
      mode === 'nets' ? tplBtn : null,
      h('button', { class: 'ipam-tb', title: 'Stand sichern und zu gesicherten Ständen zurückkehren', onclick: () => timeMachine() }, icon('mdi-backup-restore', 'Zeitmaschine', 'sm'), h('span', {}, 'Zeitmaschine')),
      h('button', { class: 'ipam-tb', title: 'Anleitung (F1)', onclick: () => showHelp() }, icon('mdi-help-circle-outline', 'Hilfe', 'sm'), h('span', {}, 'Hilfe')),
      dataBtn].filter(Boolean));
    fitToolbar();
  }

  // Wird es eng, zuerst die Beschriftungen der Aktionen, dann alle ausblenden (Tooltips bleiben)
  function fitToolbar() {
    toolbar.classList.remove('compact', 'tight');
    if (toolbar.scrollWidth > toolbar.clientWidth) toolbar.classList.add('compact');
    if (toolbar.scrollWidth > toolbar.clientWidth) toolbar.classList.add('tight');
  }
  new ResizeObserver(() => fitToolbar()).observe(toolbar);

  function goToNet(net) {
    mode = 'nets';
    select(net);
    render();
  }
  function goToSpace(space) {
    mode = 'nets';
    select(space);
    render();
  }

  // ---------- Zuordnungen: Standort, VLAN-Gruppe, ASN, AD-Site, VRF ----------

  const REFS = { vlan_group_id: 'VLAN-Gruppe', asn_id: 'ASN', ad_site_id: 'AD-Site', vrf_id: 'VRF' };
  function refName(key, id, long = false) {
    if (!id) return '';
    if (key === 'vlan_group_id') return model.vlanGroups.find(g => g.id === id)?.name || '?';
    if (key === 'ad_site_id') return model.adSites.get(id)?.name || '?';
    if (key === 'vrf_id') { const v = model.vrfs.get(id); return v ? `${v.name}${long && v.rd ? ` · RD ${v.rd}` : ''}` : '?'; }
    if (key === 'location_id') return model.locations.get(id)?.name || '?';
    const a = model.asns.get(id);
    return a ? `AS${a.asn}${long && a.name ? ` · ${a.name}` : ''}` : '?';
  }
  const refOptions = key => (key === 'vlan_group_id'
    ? model.vlanGroups.map(g => [String(g.id), g.name])
    : key === 'ad_site_id' ? [...model.adSites.values()].map(x => [String(x.id), x.name])
    : key === 'vrf_id' ? [...model.vrfs.values()].map(x => [String(x.id), `${x.name}${x.rd ? ` (${x.rd})` : ''}`])
    : key === 'location_id' ? [...model.locations.values()].map(x => [String(x.id), x.code ? `${x.name} (${x.code})` : x.name])
    : [...model.asns.values()].sort((a, b) => a.asn - b.asn).map(a => [String(a.id), `AS${a.asn}${a.name ? ` · ${a.name}` : ''}`]));
  const fromLabel = from => (from?.kind === 'space' ? `Bereich ${from.name}` : from?.kind === 'location' ? `Standort ${from.name}`
    : from?.kind === 'addr' ? from.address : from ? `${from.network}/${from.prefix}` : '');
  const parentOf = node => (node.kind === 'addr' ? netOfAddr(node) || node.space : node.kind === 'net' ? node.parent || node.space : null);
  // Was ein Netz ohne eigenen Wert bekäme
  const inheritText = (node, key) => {
    const up = parentOf(node) ? inherited(parentOf(node), key) : { id: null };
    return up.id ? `erben: ${refName(key, up.id)}` : 'keine';
  };
  // Anzeige mit Herkunft, z. B. „AS65010 · Madrid (von Standort Madrid)“
  const refText = (node, key) => {
    const r = inherited(node, key);
    return r.id ? `${refName(key, r.id, true)}${r.own ? '' : ` (von ${fromLabel(r.from)})`}` : '–';
  };
  // Eigener Wert, der einen geerbten anderen Wert ersetzt
  const overrideOf = (node, key) => {
    if (node.kind !== 'net' || !node[key]) return null;
    const up = inherited(parentOf(node), key);
    return up.id && up.id !== node[key] ? up : null;
  };

  // --- Standort ---
  const locShort = id => { const l = model.locations.get(id); return l ? (l.code || l.name.slice(0, 6)) : '?'; };
  const locNames = ids => ids.map(id => refName('location_id', id)).join(' + ');
  function locText(eff, long = true) {
    if (eff.mode === 'single') return refName('location_id', eff.id);
    if (eff.mode === 'multi') return long ? `mehrere: ${locNames(eff.ids)}` : eff.ids.map(locShort).join('+');
    if (eff.mode === 'none') return 'kein Standort (Transit)';
    return '';
  }
  const locFull = node => { const e = effLocation(node); return e.mode ? `${locText(e)}${e.own ? '' : ` (von ${fromLabel(e.from)})`}` : '–'; };
  // Wert für Auswahl/Kopieren: '' erben | 'none' | 'multi:1,2' | id
  const locValue = item => (item.loc_mode === 'none' ? 'none' : item.loc_mode === 'multi' ? `multi:${(model.locLinks.get(`${item.kind === 'addr' ? 'addr' : 'net'}:${item.id}`) || []).join(',')}` : item.location_id ? String(item.location_id) : '');
  const locBody = v => (String(v).startsWith('multi:') ? { location_ref: 'multi', location_ids: String(v).slice(6).split(',').filter(Boolean).map(Number) } : { location_ref: v });
  function locOptions(item) {
    const up = parentOf(item) ? effLocation(parentOf(item)) : { mode: null };
    const cur = locValue(item);
    return [
      ['', up.mode ? `erben: ${locText(up, false)}` : 'nicht zugeordnet'],
      ...refOptions('location_id'),
      ['none', 'kein Standort (Transit)'],
      [cur.startsWith('multi:') ? cur : 'multi', cur.startsWith('multi:') ? `mehrere: ${locNames(cur.slice(6).split(',').map(Number))}` : 'mehrere Standorte …']
    ];
  }
  // Mehrere Standorte (Linknetz zwischen Standorten, Anycast)
  function multiLocDialog(title, preset, onSave) {
    const chosen = new Set(preset);
    const list = h('div', { class: 'cfg-list' }, [...model.locations.values()].map(l => h('label', { class: 'cfg-row' },
      h('input', { type: 'checkbox', checked: chosen.has(l.id), onchange: e => { if (e.target.checked) chosen.add(l.id); else chosen.delete(l.id); } }),
      h('span', {}, l.name), l.code ? h('span', { class: 'muted small' }, l.code) : null)));
    const modal = openModal({ title, body: h('div', {}, h('p', { class: 'muted small' }, 'Für Linknetze zwischen Standorten oder Anycast-Adressen, die an mehreren Standorten genutzt werden.'), model.locations.size ? list : h('p', {}, 'Noch keine Standorte angelegt.')) });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, 'Übernehmen', () => {
      if (!chosen.size) return toast('Mindestens einen Standort auswählen', 'error');
      modal.close();
      onSave([...chosen]);
    })));
  }
  // Auswahl-Element (Dialoge, Tabelle); onPick bekommt den Request-Teil
  function locSelect(item, onPick) {
    const s = selectEl(locOptions(item), locValue(item));
    let last = s.value;
    s.addEventListener('change', () => {
      if (s.value === 'multi' || s.value.startsWith('multi:')) {
        const preset = s.value.startsWith('multi:') ? s.value.slice(6).split(',').map(Number) : [];
        multiLocDialog(`Standorte für ${item.address || `${item.network || ''}/${item.prefix || ''}`}`, preset, ids => {
          const v = `multi:${ids.join(',')}`;
          if (![...s.options].some(o => o.value === v)) s.append(h('option', { value: v }, `mehrere: ${locNames(ids)}`));
          s.value = v;
          last = v;
          onPick(locBody(v));
        });
        s.value = last;
        return;
      }
      last = s.value;
      onPick(locBody(s.value));
    });
    return s;
  }
  function locCell(item, kind) {
    const own = item.loc_mode || item.location_id;
    const eff = effLocation(item);
    const s = locSelect(item, body => act(() => api('PUT', `${API}/${GRID[kind].endpoint}/${item.id}`, body)));
    s.className = `ref-sel${own ? '' : ' inherited'}`;
    if (!own && eff.mode) s.options[0].textContent = `${locText(eff, false)} ↑`;
    s.title = own ? `Standort: ${locText(eff)} – gilt auch für alles darunter` : eff.mode ? `geerbt von ${fromLabel(eff.from)}` : 'Standort zuordnen';
    s.addEventListener('click', e => e.stopPropagation());
    return h('td', {}, s);
  }

  // Kleine Marken im Baum: wo ein Wert gesetzt ist (gilt für alles darunter) bzw. überschrieben wird
  const TAG_SHORT = { vlan_group_id: 'VLAN', asn_id: 'ASN', ad_site_id: 'Site', vrf_id: 'VRF' };
  function treeTags(node) {
    const tags = [];
    const own = node.kind === 'net' || node.kind === 'space' ? ownLocation(node) : null;
    if (own) {
      const up = node.kind === 'net' ? effLocation(parentOf(node)) : { mode: null };
      const differs = up.mode && (up.mode !== own.mode || up.id !== own.id);
      tags.push(h('span', {
        class: `tree-tag k-loc${own.mode === 'none' ? ' transit' : ''}${differs ? ' ov' : ''}`,
        title: `Standort: ${locText({ ...own })}${differs ? ` – überschreibt ${locText(up)} von ${fromLabel(up.from)}` : ''}`
      }, own.mode === 'none' ? 'Transit' : locText(own, false)));
    }
    for (const key of Object.keys(REFS).filter(k => node[k])) {
      const ov = overrideOf(node, key);
      tags.push(h('span', {
        class: `tree-tag k-${key}${ov ? ' ov' : ''}`,
        title: `${REFS[key]}: ${refName(key, node[key], true)}${ov ? ` – überschreibt ${refName(key, ov.id)} von ${fromLabel(ov.from)}` : ''} · gilt für alles darunter, solange dort nichts anderes gesetzt ist`
      }, TAG_SHORT[key]));
    }
    return tags.length ? h('span', { class: 'tree-tags' }, tags) : null;
  }

  const refSelect = (node, key) => selectEl([['', node.kind === 'net' ? inheritText(node, key) : 'keine'], ...refOptions(key)], String(node[key] ?? ''));

  // Auswahl direkt in der Tabellenzeile – ohne eigenen Wert wird der geerbte blass angezeigt
  function refCell(n, key) {
    const r = inherited(n, key);
    const s = selectEl([['', r.id && !r.own ? `${refName(key, r.id)} ↑` : inheritText(n, key)], ...refOptions(key)], String(n[key] ?? ''));
    const ov = overrideOf(n, key);
    s.className = `ref-sel${n[key] ? '' : ' inherited'}${ov ? ' override' : ''}`;
    s.title = ov ? `${REFS[key]} hier überschrieben (geerbt wäre ${refName(key, ov.id)} von ${fromLabel(ov.from)})` : n[key] ? `${REFS[key]} direkt zugeordnet – gilt auch für die Unternetze` : r.id ? `geerbt von ${fromLabel(r.from)} – auswählen, um es hier festzulegen` : `${REFS[key]} zuordnen`;
    s.addEventListener('click', e => e.stopPropagation());
    s.addEventListener('change', async () => {
      try {
        applyLocal('nets', [await api('PUT', `${API}/nets/${n.id}`, { [key]: s.value || null })]);
        render();
      } catch (err) { toast(err.message, 'error'); s.value = String(n[key] ?? ''); }
    });
    return h('td', {}, s);
  }

  // --- Eigene Felder ---
  const cfFor = kind => model.customFields.filter(f => f.target === 'both' || f.target === kind);
  const CF_TYPE = { text: 'Text', number: 'Zahl', date: 'Datum', select: 'Auswahl' };
  function cfCell(item, f, kind) {
    const td = editCell(item, `cf:${f.key}`, kind);
    const r = cfValue(item, f);
    if (!r.own && r.value) {
      td.replaceChildren(h('span', { class: 'muted', title: `geerbt von ${fromLabel(r.from)}` }, `${r.value} ↑`));
    }
    return td;
  }
  // Eingabefelder für Dialoge (Netz/Adresse)
  function cfInputs(item, kind) {
    return cfFor(kind).map(f => {
      const own = item?.cf?.[f.key] ?? '';
      const r = item ? cfValue(item, f) : { value: '' };
      const ph = !own && r.value ? `erbt: ${r.value}` : f.type === 'date' ? 'JJJJ-MM-TT' : '';
      const el = f.type === 'select'
        ? selectEl([['', ph || '–'], ...f.options.split(',').map(o => o.trim()).filter(Boolean).map(o => [o, o])], own)
        : input(own, { type: f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text', placeholder: ph });
      return { f, el };
    });
  }
  const cfValues = list => Object.fromEntries(list.map(({ f, el }) => [`cf:${f.key}`, el.value]));

  // Abgleich/Integrationen/Zeitpläne (eigene Datei, erst bei Bedarf geladen)
  let syncOpen = 0;
  let syncUI = null;
  const getSyncUI = () => syncUI || (syncUI = import('./sync-ui.js').then(m => m.createSyncUI({
    h, api, toast, openModal, confirmDialog, icon, svgIcon, API, act, reload, footer, field, input, selectEl, menuAt, showMenu, goToNet,
    model: () => model, fromLabel, when, ago, setOpen: n => { syncOpen = n; paintModes(); }
  })));

  // Verwaltungsansichten (eigene Datei); bekommen die gemeinsamen Bausteine
  let registryUI = null;
  const getRegistryUI = () => registryUI || (registryUI = createRegistryUI({
    h, api, toast, openModal, confirmDialog, icon, svgIcon, copyText,
    API, REG_STATUS, REG_STATUS_CLASS,
    model: () => model, act, reload, gridTable, editCell, statusCell, footer, field, input, selectEl, menuAt, showMenu, goToNet,
    customizeColumns: kind => customizeColumns(kind), inherited, effLocation, goToSpace, refName, refOptions, locText, fromLabel,
    templateSpaceIds: () => new Set(model.spaces.filter(sp => sp.is_template).map(sp => sp.id))
  }));

  // ---------- Struktur kopieren (Baum: Strg+C / Strg+V) ----------

  let structClip = null;

  function copyStructureFrom(node) {
    structClip = { id: node.id, label: `${node.network}/${node.prefix}`, prefix: node.prefix, family: node.family };
    toast(`Struktur von ${structClip.label} kopiert – auf ein gleich großes /${node.prefix}-Netz mit Strg+V einfügen`);
  }

  function pasteStructure(target) {
    if (!structClip) return toast('Zuerst ein Netz im Baum mit Strg+C kopieren', 'error');
    const src = model.nets.get(structClip.id);
    if (!src) { structClip = null; return toast('Das kopierte Netz gibt es nicht mehr', 'error'); }
    if (target.kind !== 'net') return toast('Bitte ein Netz als Ziel wählen', 'error');
    if (src.id === target.id) return toast('Quelle und Ziel sind dasselbe Netz', 'error');
    if (src.family !== target.family || src.prefix !== target.prefix) return toast(`Nur auf gleich große Netze: Quelle /${src.prefix}, Ziel /${target.prefix}`, 'error');
    const descendants = [...model.nets.values()].filter(n => n.space === src.space && n.family === src.family && n.prefix > src.prefix && contains(src, n.n));
    const addrCount = addrsIn(src).length;
    const attrs = h('input', { type: 'checkbox', checked: true });
    const addrs = h('input', { type: 'checkbox', checked: false, disabled: !addrCount });
    const save = () => act(
      () => api('POST', `${API}/nets/${target.id}/copy-structure`, { source_id: src.id, attrs: attrs.checked, addresses: addrs.checked }),
      r => `Struktur übertragen: ${r.created} Netze neu, ${r.updated} aktualisiert${addrs.checked ? `, ${r.addresses} Adressen` : ''}`,
      () => { modal.close(); expanded.add(target.key); return { type: 'net', id: target.id }; });
    const modal = openModal({
      title: 'Struktur einfügen',
      body: h('div', { class: 'paste-dialog' },
        h('p', {}, h('span', { class: 'mono' }, structClip.label), ' → ', h('span', { class: 'mono' }, `${target.network}/${target.prefix}`)),
        h('p', { class: 'muted small' }, `${descendants.length} Unternetze werden um den Abstand der beiden Netze verschoben angelegt. Bereits vorhandene Netze bleiben erhalten.`),
        h('label', { class: 'check' }, attrs, h('span', {}, 'Attribute der Unternetze übernehmen (Name, Status, VLAN, Standort, Gateway, Beschreibung)')),
        h('label', { class: 'check' }, addrs, h('span', {}, `IP-Adressen mit Hostname, Beschreibung und Status übernehmen (${addrCount})`)),
        h('p', { class: 'muted small' }, 'MAC-Adressen werden nicht kopiert, weil sie zu einem bestimmten Gerät gehören.'))
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, 'Einfügen', save)));
  }

  // ---------- Vorlagen ----------

  const VAR_RE = /<([A-Za-z_][\w-]*)>/g;
  const isTemplate = node => !!(node && (node.kind === 'space' ? node.is_template : node.space?.is_template));
  const templateRoots = () => model.spaces.filter(sp => sp.is_template).flatMap(sp => [...sp.roots[4], ...sp.roots[6]]);
  const usesOf = tpl => [...model.links.values()].filter(l => l.tpl_id === tpl.id).length;

  // Variablennamen einer Vorlage (aus Netz-, Unternetz- und Adresstexten)
  function variablesOf(tpl) {
    const names = new Set();
    const scan = v => { for (const m of String(v ?? '').matchAll(VAR_RE)) names.add(m[1]); };
    const nets = [tpl, ...[...model.nets.values()].filter(n => n.space === tpl.space && n.family === tpl.family && n.prefix > tpl.prefix && contains(tpl, n.n))];
    for (const n of nets) ['name', 'description', 'vlan_name', 'location', 'vlan_tpl'].forEach(f => scan(n[f]));
    for (const a of addrsIn(tpl)) ['hostname', 'description'].forEach(f => scan(a[f]));
    return [...names];
  }

  function templateMenu(anchor) {
    const node = resolve(sel);
    const isNet = node?.kind === 'net';
    const tplSpace = model.spaces.find(sp => sp.is_template);
    menuAt(anchor, [
      { label: 'Als Vorlage speichern …', icon: 'mdi-content-save-outline', on: isNet && !isTemplate(node), run: () => saveTemplateDialog(node) },
      { label: 'Vorlage anwenden …', icon: 'mdi-file-replace-outline', on: isNet && !isTemplate(node), run: () => applyTemplateDialog(node) },
      { sep: true },
      { label: tplSpace ? 'Vorlagen-Bereich öffnen' : 'Noch keine Vorlagen', icon: 'mdi-folder-open-outline', on: !!tplSpace, run: () => select(tplSpace) },
      { label: 'Wie funktionieren Vorlagen?', icon: 'mdi-help-circle-outline', run: () => templateHelp() }
    ]);
  }

  // Hilfe (HILFE.md) – öffnet passend zur Ansicht bzw. beim angegebenen Kapitel
  const HELP_FOR_MODE = { nets: 'Überblick', locations: 'Standorte', vlans: 'VLANs', asns: 'ASNs', sites: 'AD-Sites', vrfs: 'VRFs', sync: 'Abgleich mit OPNsense' };
  const showHelp = chapter => openHelp({ h, openModal, toast }, chapter || HELP_FOR_MODE[mode]);
  const templateHelp = () => showHelp('Vorlagen und Variablen');

  function saveTemplateDialog(node) {
    const name = input(node.name ? `Vorlage ${node.name}` : `Vorlage /${node.prefix}`, { placeholder: 'Name der Vorlage' });
    const save = () => act(() => api('POST', `${API}/nets/${node.id}/save-template`, { name: name.value }),
      r => `Vorlage „${r.name}“ erstellt`, r => { modal.close(); return { type: 'net', id: r.id }; });
    const modal = openModal({
      title: `Als Vorlage speichern: ${node.network}/${node.prefix}`,
      body: h('div', {},
        field('Name', name),
        h('p', { class: 'muted small' }, 'Unternetze, Attribute und Adressen (ohne MAC) werden in den Bereich „Vorlagen“ kopiert. Dort kannst du Texte durch Variablen wie <hostname> ersetzen.'))
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, 'Speichern', save)));
    name.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
    setTimeout(() => { name.focus(); name.select(); }, 50);
  }

  function varInputs(names, values) {
    const inputs = Object.fromEntries(names.map(n => [n, input(values[n] ?? '', { placeholder: `Wert für <${n}>` })]));
    const el = names.length
      ? h('div', { class: 'tpl-vars' }, names.map(n => h('label', { class: 'tpl-var' }, h('span', { class: 'mono' }, `<${n}>`), inputs[n])))
      : h('div', { class: 'muted small' }, 'Diese Vorlage enthält keine Variablen.');
    return { el, values: () => Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value.trim()])), inputs };
  }

  function applyTemplateDialog(node) {
    const fitting = templateRoots().filter(t => t.family === node.family && t.prefix === node.prefix);
    if (!fitting.length) return toast(`Keine Vorlage für /${node.prefix}-Netze – zuerst ein Netz „Als Vorlage speichern“`, 'error');
    const link = model.links.get(node.id);
    const tplSel = selectEl(fitting.map(t => [String(t.id), `${t.name || 'Vorlage'} (${t.network}/${t.prefix})`]), String(link?.tpl_id ?? fitting[0].id));
    const varBox = h('div', {});
    let vars = null;
    const paint = () => {
      const tpl = model.nets.get(Number(tplSel.value));
      vars = varInputs(variablesOf(tpl), link?.vars || {});
      const subs = [...model.nets.values()].filter(n => n.space === tpl.space && n.family === tpl.family && n.prefix > tpl.prefix && contains(tpl, n.n)).length;
      varBox.replaceChildren(
        h('div', { class: 'muted small' }, `${subs} Unternetze und ${addrsIn(tpl).length} Adressen werden in ${node.network}/${node.prefix} angelegt bzw. angeglichen.`),
        h('div', { class: 'section-title' }, 'Variablen'), vars.el);
    };
    tplSel.addEventListener('change', paint);
    paint();
    const save = () => act(() => api('POST', `${API}/nets/${node.id}/template`, { tpl_id: Number(tplSel.value), vars: vars.values() }),
      r => `Vorlage angewendet: ${r.nets} Netze, ${r.addresses} Adressen${r.warnings?.length ? ` – Achtung: ${r.warnings[0]}${r.warnings.length > 1 ? ` (+${r.warnings.length - 1} weitere, siehe Protokoll)` : ''}` : ''}`, () => { modal.close(); expanded.add(node.key); return { type: 'net', id: node.id }; });
    const modal = openModal({
      title: `Vorlage anwenden auf ${node.network}/${node.prefix}`, wide: true,
      body: h('div', { class: 'tpl-apply' }, field('Vorlage', tplSel), varBox)
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, 'Anwenden', save)));
  }

  // Feld im Detailbereich: Vorlage eines Zielnetzes mit Variablen, bzw. Hinweis bei Vorlagen selbst
  function templatePanel(node) {
    if (isTemplate(node)) {
      const root = templateRoots().find(t => contains(t, node.n) && t.family === node.family) || node;
      const uses = usesOf(root);
      return h('div', { class: 'tpl-panel is-tpl' },
        icon('mdi-file-tree-outline', '', 'sm'),
        h('div', { class: 'tpl-main' },
          h('div', {}, root === node ? 'Vorlage' : `Teil der Vorlage „${root.name || root.network}“`, ' · ', uses ? `verwendet von ${uses} ${uses === 1 ? 'Netz' : 'Netzen'}` : 'noch nicht verwendet'),
          h('div', { class: 'muted small' }, 'Änderungen hier wirken sofort auf alle verknüpften Netze. Variablen: ', h('span', { class: 'mono' }, '<name>'),
            root === node ? ` – hier verwendet: ${variablesOf(root).map(v => `<${v}>`).join(', ') || 'keine'}` : '')),
        h('button', { class: 'btn small-btn', onclick: () => templateHelp() }, 'Hilfe'));
    }
    const link = model.links.get(node.id);
    if (!link) {
      const gen = node.tpl_link ? model.nets.get(node.tpl_link) : null;
      return gen ? h('div', { class: 'tpl-panel muted small' }, icon('mdi-file-tree-outline', '', 'sm'),
        h('span', {}, `Aus Vorlage über ${gen.network}/${gen.prefix} – von der Vorlage gesteuerte Felder werden beim nächsten Abgleich überschrieben.`)) : null;
    }
    const tpl = model.nets.get(link.tpl_id);
    if (!tpl) return null;
    const vars = varInputs(variablesOf(tpl), link.vars || {});
    const saveVars = () => act(() => api('PUT', `${API}/nets/${node.id}/template`, { vars: vars.values() }),
      r => (r.warnings?.length ? `Variablen übernommen – Achtung: ${r.warnings[0]}${r.warnings.length > 1 ? ` (+${r.warnings.length - 1} weitere, siehe Protokoll)` : ''}` : 'Variablen übernommen'), { type: 'net', id: node.id });
    for (const i of Object.values(vars.inputs)) i.addEventListener('keydown', e => { if (e.key === 'Enter') saveVars(); });
    const unlinkBtn = h('button', {
      class: 'btn small-btn', onclick: () => menuAt(unlinkBtn, [
        { label: 'Lösen – erzeugte Einträge behalten', icon: 'mdi-link-variant-off', run: async () => { if (await confirmDialog({ message: `Verknüpfung mit der Vorlage lösen? Die erzeugten Netze und Adressen bleiben als normale Einträge.`, confirmText: 'Lösen' })) act(() => api('DELETE', `${API}/nets/${node.id}/template`), 'Vorlage gelöst', { type: 'net', id: node.id }); } },
        { label: 'Lösen und erzeugte Einträge entfernen', icon: 'mdi-trash-can-outline', danger: true, run: async () => { if (await confirmDialog({ message: 'Verknüpfung lösen und alle von der Vorlage erzeugten Netze und Adressen entfernen?' })) act(() => api('DELETE', `${API}/nets/${node.id}/template?remove=1`), 'Vorlage gelöst, Einträge entfernt', { type: 'net', id: node.id }); } }
      ])
    }, 'Lösen …');
    return h('div', { class: 'tpl-panel' },
      icon('mdi-file-tree-outline', '', 'sm'),
      h('div', { class: 'tpl-main' },
        h('div', {}, 'Vorlage ', h('button', { class: 'crumb', onclick: () => select(tpl) }, `${tpl.name || 'Vorlage'} (${tpl.network}/${tpl.prefix})`)),
        vars.el),
      h('div', { class: 'tpl-actions' },
        h('button', { class: 'btn small-btn primary', onclick: saveVars }, 'Übernehmen'),
        h('button', { class: 'btn small-btn', title: 'Vorlage wechseln oder neu anwenden', onclick: () => applyTemplateDialog(node) }, 'Wechseln …'),
        unlinkBtn));
  }

  // ---------- Rückgängig / Wiederholen / Zeitmaschine ----------

  const undo = (to = null) => act(() => api('POST', `${API}/undo`, to ? { to } : {}),
    r => (r.undone > 1 ? `${r.undone} Aktionen rückgängig gemacht` : `Rückgängig: ${model.history.undo?.label || 'letzte Aktion'}`));
  const redo = () => act(() => api('POST', `${API}/redo`), () => `Wiederholt: ${model.history.redo?.label || 'Aktion'}`);

  // Nach Änderungen ohne Neuladen (direkt in der Tabelle) die Rückgängig-Knöpfe aktualisieren
  async function refreshHistory() {
    try {
      model.history = await api('GET', `${API}/history`);
      renderToolbar();
    } catch { /* nicht kritisch */ }
  }

  const when = iso => new Date(iso).toLocaleString('de-AT', { dateStyle: 'short', timeStyle: 'short' });

  async function timeMachine() {
    let snaps;
    let hist;
    try {
      [snaps, hist] = await Promise.all([api('GET', `${API}/snapshots`), api('GET', `${API}/history?limit=60`)]);
    } catch (err) { return toast(err.message, 'error'); }
    const name = input('', { placeholder: 'Name, z. B. „Vor Umbau Standort Graz“' });
    const saveNow = async () => {
      try {
        await api('POST', `${API}/snapshots`, { name: name.value });
        toast('Stand gesichert');
        modal.close();
        timeMachine();
      } catch (err) { toast(err.message, 'error'); }
    };
    name.addEventListener('keydown', e => { if (e.key === 'Enter') saveNow(); });
    const counts = c => `${c.nets ?? 0} Netze, ${c.addresses ?? 0} Adressen`;
    const snapRows = snaps.map(sn => h('div', { class: `tm-row${sn.auto ? ' auto' : ''}` },
      icon(sn.auto ? 'mdi-clock-outline' : 'mdi-bookmark-outline', '', 'sm'),
      h('div', { class: 'tm-main' }, h('div', { class: 'tm-title' }, sn.name), h('div', { class: 'muted small' }, `${when(sn.at)} · ${counts(sn.counts)}`)),
      h('button', {
        class: 'btn small-btn', onclick: async () => {
          if (!await confirmDialog({ message: `Zum Stand „${sn.name}“ vom ${when(sn.at)} zurückkehren? Der aktuelle Stand wird vorher automatisch gesichert, und die Rückkehr lässt sich rückgängig machen.`, confirmText: 'Zurückkehren' })) return;
          act(() => api('POST', `${API}/snapshots/${sn.id}/restore`), `Zurück zu „${sn.name}“`, () => { modal.close(); return null; });
        }
      }, 'Zurückkehren'),
      h('button', {
        class: 'icon-btn', title: 'Gesicherten Stand löschen', onclick: async () => {
          if (!await confirmDialog({ message: `Gesicherten Stand „${sn.name}“ löschen?` })) return;
          try { await api('DELETE', `${API}/snapshots/${sn.id}`); modal.close(); timeMachine(); } catch (err) { toast(err.message, 'error'); }
        }
      }, svgIcon('trash'))));
    const histRows = (hist.list || []).map(b => h('div', { class: `tm-row${b.undone ? ' undone' : ''}` },
      icon(b.undone ? 'mdi-undo' : 'mdi-check', '', 'sm'),
      h('div', { class: 'tm-main' }, h('div', { class: 'tm-title' }, b.label || 'Aktion'), h('div', { class: 'muted small' }, `${when(b.at)}${b.undone ? ' · rückgängig gemacht' : ''}`)),
      b.undone ? null : h('button', {
        class: 'btn small-btn', title: 'Diese und alle späteren Aktionen rückgängig machen',
        onclick: () => { modal.close(); undo(b.id); }
      }, 'Bis hierher zurück')));
    const modal = openModal({
      title: 'Zeitmaschine', wide: 'xl',
      body: h('div', { class: 'tm' },
        h('div', { class: 'tm-col' },
          h('div', { class: 'section-title' }, 'Gesicherte Stände'),
          h('div', { class: 'tm-save' }, name, h('button', { class: 'btn primary', onclick: saveNow }, 'Jetzt sichern')),
          h('div', { class: 'help' }, 'Vor der ersten Änderung des Tages wird automatisch gesichert (die letzten 30 bleiben).'),
          h('div', { class: 'tm-list' }, snapRows.length ? snapRows : h('div', { class: 'muted' }, 'Noch keine gesicherten Stände.'))),
        h('div', { class: 'tm-col' },
          h('div', { class: 'section-title' }, 'Letzte Aktionen'),
          h('div', { class: 'help' }, 'Strg+Z macht die letzte Aktion rückgängig, Strg+Y wiederholt sie.'),
          h('div', { class: 'tm-list' }, histRows.length ? histRows : h('div', { class: 'muted' }, 'Noch keine Aktionen.'))))
    });
    setTimeout(() => name.focus(), 50);
  }

  function dataMenu(anchor) {
    const current = resolve(sel);
    const space = current ? (current.kind === 'space' ? current : current.space) : null;
    const dl = (what, sp) => {
      const a = h('a', { href: `${API}/export?what=${what}${sp ? `&space=${sp.id}` : ''}`, download: '' });
      document.body.append(a);
      a.click();
      a.remove();
    };
    menuAt(anchor, [
      { label: 'Import (CSV) …', icon: 'mdi-tray-arrow-down', run: () => importDialog() },
      { sep: true },
      space ? { label: `Export Netze „${space.name}“`, icon: 'mdi-file-delimited-outline', run: () => dl('nets', space) } : null,
      space ? { label: `Export Adressen „${space.name}“`, icon: 'mdi-file-delimited-outline', run: () => dl('addresses', space) } : null,
      { label: 'Export alle Netze', icon: 'mdi-file-delimited-outline', run: () => dl('nets') },
      { label: 'Export alle Adressen', icon: 'mdi-file-delimited-outline', run: () => dl('addresses') },
      { sep: true },
      { label: 'Eigene Felder …', icon: 'mdi-form-textbox', run: () => getRegistryUI().fieldsDialog() },
      { label: 'Integrationen und Zeitpläne …', icon: 'mdi-sync', run: () => setMode('sync') },
      { sep: true },
      { label: 'Protokoll', icon: 'mdi-history', run: () => logDialog() }
    ].filter(Boolean));
  }

  // ---------- Kontextmenü ----------

  function closeMenu() {
    menu?.remove();
    menu = null;
  }

  function showMenu(x, y, items) {
    closeMenu();
    const list = items.filter((a, i, arr) => !(a.sep && (i === 0 || arr[i - 1].sep)));
    menu = h('div', { class: 'ipam-menu glass', onmousedown: e => e.stopPropagation() },
      list.map(a => (a.sep ? h('div', { class: 'menu-sep' }) : h('button', {
        class: `menu-item${a.danger ? ' danger' : ''}`, disabled: a.on === false,
        onclick: () => { closeMenu(); a.run(menuAnchor); }
      }, a.icon ? icon(a.icon, a.label, 'sm') : h('span', { class: 'menu-ico' }), h('span', { class: 'menu-label' }, a.label), a.key ? h('span', { class: 'menu-key' }, a.key) : null))));
    const menuAnchor = { getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y }) };
    overlay.append(menu);
    const r = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(x, window.innerWidth - r.width - 8)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - r.height - 8)}px`;
  }

  const menuAt = (anchor, items) => {
    const r = (anchor || toolbar).getBoundingClientRect();
    showMenu(r.left, r.bottom + 4, items);
  };

  // ---------- Detailbereich ----------

  const copyable = (text, label = text) => h('span', {
    class: 'copyable', title: 'Klicken zum Kopieren',
    onclick: async e => { e.stopPropagation(); await copyText(text); toast(`${label} kopiert`); }
  }, text);

  const statusChip = s => h('span', { class: `chip st-${s}` }, NET_STATUS[s] || s);

  function usageBar(u) {
    return h('div', { class: 'usage', title: u.detail },
      h('div', { class: 'usage-bar' }, h('div', { style: { width: `${Math.min(100, u.pct)}%` } })),
      h('span', { class: 'usage-text' }, u.text));
  }

  function breadcrumb(node) {
    const parts = [];
    const space = node.kind === 'space' ? node : node.space;
    parts.push(h('button', { class: 'crumb', onclick: () => select(space) }, space.name));
    if (node.kind !== 'space') {
      const v = node.kind === 'fam' ? node.v : node.family;
      parts.push(h('button', { class: 'crumb', onclick: () => select({ kind: 'fam', space, v, key: `f${space.id}-${v}`, children: space.roots[v] }) }, `IPv${v}`));
    }
    if (node.kind === 'net') {
      const chain = [];
      for (let p = node.parent; p; p = p.parent) chain.unshift(p);
      for (const p of chain) parts.push(h('button', { class: 'crumb', onclick: () => select(p) }, `${p.network}/${p.prefix}`));
    }
    return h('div', { class: 'ipam-crumbs' }, parts.flatMap((p, i) => (i ? [h('span', { class: 'crumb-sep' }, '›'), p] : [p])));
  }

  // ---------- Tabellen für Netze und Adressen: direkt bearbeiten, Mehrfachauswahl, Kopieren/Einfügen ----------
  // Beide Tabellen funktionieren gleich; was sich unterscheidet, steht in GRID.

  const GRID = {
    nets: {
      endpoint: 'nets',
      statuses: NET_STATUS,
      edit: ['name', 'vlan_id', 'vlan_name', 'location'],
      mono: ['vlan_id'],
      // Sammelleiste: Hauptfelder, weitere unter „Mehr …“
      fields: [['name', 'Name'], ['vlan_id', 'VLAN-ID'], ['vlan_name', 'VLAN-Name']],
      get moreFields() { return [['location', 'Interface/Ort'], ...cfFor('nets').map(f => [`cf:${f.key}`, f.name])]; },
      get copy() {
        return [['name', 'Name'], ['status', 'Status'], ['vlan_id', 'VLAN-ID'], ['vlan_name', 'VLAN-Name'], ['location_ref', 'Standort'], ['location', 'Interface/Ort'],
          ['description', 'Beschreibung'], ['vlan_group_id', 'VLAN-Gruppe'], ['asn_id', 'ASN'], ['ad_site_id', 'AD-Site'], ['vrf_id', 'VRF'],
          ...cfFor('nets').map(f => [`cf:${f.key}`, f.name])];
      },
      copyDefault: ['status', 'vlan_id', 'vlan_name', 'location_ref', 'location', 'vlan_group_id', 'asn_id', 'ad_site_id', 'vrf_id'],
      attrs: ['name', 'description', 'status', 'vlan_id', 'vlan_tpl', 'vlan_name', 'location', 'gateway', 'vlan_group_id', 'asn_id', 'ad_site_id',
        'vrf_id', 'location_id', 'loc_mode', 'custom', 'origin_id', 'edges_usable', 'updated_at'],
      refs: ['vlan_group_id', 'asn_id', 'ad_site_id', 'vrf_id'],
      loc: true,
      label: n => `${n.network}/${n.prefix}`,
      find: id => model.nets.get(id),
      word: [1, 'Netz', 'Netze']
    },
    addresses: {
      endpoint: 'addresses',
      statuses: ADDR_STATUS,
      edit: ['hostname', 'mac', 'description'],
      mono: ['mac'],
      fields: [['hostname', 'Hostname'], ['mac', 'MAC'], ['description', 'Beschreibung']],
      get moreFields() { return cfFor('addresses').map(f => [`cf:${f.key}`, f.name]); },
      get copy() {
        return [['hostname', 'Hostname'], ['status', 'Status'], ['mac', 'MAC'], ['description', 'Beschreibung'], ['location_ref', 'Standort'],
          ...cfFor('addresses').map(f => [`cf:${f.key}`, f.name])];
      },
      copyDefault: ['status', 'description'],
      attrs: ['hostname', 'mac', 'description', 'status', 'location_id', 'loc_mode', 'custom', 'origin_id', 'updated_at'],
      loc: true,
      label: a => a.address,
      find: id => model.addrs.get(id),
      word: [1, 'Adresse', 'Adressen']
    }
  };
  GRID.vlans = {
    endpoint: 'vlans',
    statuses: REG_STATUS,
    edit: ['vid', 'name', 'description'],
    mono: ['vid'],
    fields: [['name', 'Name'], ['description', 'Beschreibung']],
    copy: [['name', 'Name'], ['status', 'Status'], ['description', 'Beschreibung']],
    copyDefault: ['status', 'description'],
    attrs: ['vid', 'name', 'description', 'status', 'group_id', 'updated_at'],
    label: v => `VLAN ${v.vid}`,
    find: id => model.vlans.get(id),
    word: [1, 'VLAN', 'VLANs']
  };
  GRID.asns = {
    endpoint: 'asns',
    statuses: REG_STATUS,
    edit: ['asn', 'name', 'description'],
    mono: ['asn'],
    fields: [['name', 'Name'], ['description', 'Beschreibung']],
    copy: [['name', 'Name'], ['status', 'Status'], ['description', 'Beschreibung']],
    copyDefault: ['status', 'description'],
    attrs: ['asn', 'name', 'description', 'status', 'updated_at'],
    label: a => `AS${a.asn}`,
    find: id => model.asns.get(id),
    word: [1, 'ASN', 'ASNs']
  };
  GRID.sites = {
    endpoint: 'ad-sites',
    statuses: REG_STATUS,
    edit: ['name', 'description', 'location'],
    mono: [],
    fields: [['description', 'Beschreibung'], ['location', 'Standort']],
    copy: [['status', 'Status'], ['description', 'Beschreibung'], ['location', 'Standort']],
    copyDefault: ['status', 'location'],
    attrs: ['name', 'description', 'location', 'status', 'updated_at'],
    label: x => x.name,
    find: id => model.adSites.get(id),
    word: [1, 'AD-Site', 'AD-Sites']
  };
  GRID.locations = {
    endpoint: 'locations',
    statuses: REG_STATUS,
    edit: ['name', 'code', 'address', 'contact'],
    mono: ['code'],
    fields: [['code', 'Kürzel'], ['address', 'Adresse'], ['contact', 'Kontakt']],
    moreFields: [['description', 'Beschreibung']],
    copy: [['status', 'Status'], ['address', 'Adresse'], ['contact', 'Kontakt'], ['vlan_group_id', 'VLAN-Gruppe'], ['asn_id', 'ASN'], ['ad_site_id', 'AD-Site']],
    copyDefault: ['vlan_group_id', 'asn_id', 'ad_site_id'],
    attrs: ['name', 'code', 'address', 'contact', 'description', 'status', 'vlan_group_id', 'asn_id', 'ad_site_id', 'updated_at'],
    refs: ['vlan_group_id', 'asn_id', 'ad_site_id'],
    label: x => x.name,
    find: id => model.locations.get(id),
    word: [1, 'Standort', 'Standorte']
  };
  GRID.vrfs = {
    endpoint: 'vrfs',
    statuses: REG_STATUS,
    edit: ['name', 'rd', 'rt_import', 'rt_export', 'description'],
    mono: ['rd', 'rt_import', 'rt_export'],
    fields: [['rt_import', 'RT Import'], ['rt_export', 'RT Export'], ['description', 'Beschreibung']],
    copy: [['status', 'Status'], ['rt_import', 'RT Import'], ['rt_export', 'RT Export'], ['description', 'Beschreibung']],
    copyDefault: ['rt_import', 'rt_export'],
    attrs: ['name', 'rd', 'rt_import', 'rt_export', 'description', 'status', 'updated_at'],
    label: x => x.name,
    find: id => model.vrfs.get(id),
    word: [1, 'VRF', 'VRFs']
  };
  const plural = (kind, count) => `${count} ${count === 1 ? GRID[kind].word[1] : GRID[kind].word[2]}`;

  // Änderungen übernehmen, ohne alles neu zu laden (Fokus bleibt in der Tabelle)
  function applyLocal(kind, rows) {
    for (const r of rows) {
      const item = GRID[kind].find(r.id);
      if (item) for (const f of GRID[kind].attrs) item[f] = r[f];
      if (item && kind === 'vlans') item.n = item.vid;
      if (item && kind === 'asns') item.n = item.asn;
      if (item && 'custom' in r) item.cf = parseCf(r.custom);
    }
    if (kind === 'nets') renderTree();
    refreshHistory();
  }

  // In Vorlagen steht bei der VLAN-ID ggf. ein Muster; eigene Felder heißen „cf:<key>“; Standort als Auswahlwert
  const fieldValue = (item, field) => {
    if (field === 'vlan_id' && item.vlan_tpl) return item.vlan_tpl;
    if (field.startsWith('cf:')) return item.cf?.[field.slice(3)] ?? '';
    if (field === 'location_ref') return locValue(item);
    return item[field];
  };

  const cellText = (item, field) => {
    const v = fieldValue(item, field);
    return v === null || v === undefined || v === '' ? h('span', { class: 'muted' }, '–') : String(v);
  };

  function editCell(item, field, kind) {
    return h('td', {
      class: `ed${GRID[kind].mono.includes(field) ? ' mono' : ''}`, dataset: { field }, title: 'Klicken zum Bearbeiten',
      onclick: e => { e.stopPropagation(); startEdit(e.currentTarget, item, field, kind); }
    }, cellText(item, field));
  }

  function startEdit(td, item, field, kind) {
    if (td.querySelector('input')) return;
    const cur = fieldValue(item, field);
    const old = cur === null || cur === undefined ? '' : String(cur);
    const inp = h('input', { type: 'text', class: `cell-input${GRID[kind].mono.includes(field) ? ' mono' : ''}`, value: old, spellcheck: false });
    td.classList.add('editing');
    td.append(inp);
    inp.focus();
    inp.select();
    let done = false;
    const finish = async (save, move) => {
      if (done) return;
      done = true;
      const value = inp.value.trim();
      if (save && value !== old) {
        try {
          applyLocal(kind, [await api('PUT', `${API}/${GRID[kind].endpoint}/${item.id}`, { [field]: value })]);
        } catch (err) {
          toast(err.message, 'error');
        }
      }
      const fresh = editCell(item, field, kind);
      td.replaceWith(fresh);
      if (move) moveEdit(fresh, move);
    };
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true, e.shiftKey ? 'up' : 'down'); }
      else if (e.key === 'Tab') { e.preventDefault(); finish(true, e.shiftKey ? 'prev' : 'next'); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    inp.addEventListener('blur', () => finish(true));
  }

  // Wie in einer Tabellenkalkulation: Enter = gleiche Spalte nächste Zeile, Tab = nächstes Feld
  function moveEdit(td, dir) {
    const tr = td.closest('tr');
    const field = td.dataset.field;
    let target = null;
    if (dir === 'down' || dir === 'up') {
      let row = dir === 'down' ? tr.nextElementSibling : tr.previousElementSibling;
      while (row && !row.classList.contains('row')) row = dir === 'down' ? row.nextElementSibling : row.previousElementSibling;
      target = row?.querySelector(`td[data-field="${field}"]`);
    } else {
      const cells = [...td.closest('tbody').querySelectorAll('tr.row td.ed')];
      target = cells[cells.indexOf(td) + (dir === 'next' ? 1 : -1)];
    }
    target?.click();
  }

  // Platzhalter: {n} laufende Nummer, {n+100}, {o3}/{o4} Oktett, {net} Netz bzw. Adresse
  function expandPattern(pattern, item, index) {
    const addr = item.address ?? item.network;
    return pattern.replace(/\{(n|o3|o4|net)([+-]\d+)?\}/g, (_, key, offset) => {
      const add = Number(offset || 0);
      if (key === 'n') return String(index + 1 + add);
      if (key === 'net') return addr;
      if (item.fam.v !== 4) return '';
      const octets = addr.split('.').map(Number);
      return String(octets[key === 'o3' ? 2 : 3] + add);
    });
  }

  // Sammelleiste: zeigt gemeinsame Werte, „unterschiedlich“ bei abweichenden; nur geänderte Felder werden gespeichert
  // Welche Spalte welches Feld bearbeitet (für die Bearbeitungszeile über den Spalten)
  const BULK_COLS = {
    nets: { name: 'name', status: 'status', vid: 'vlan_id', vname: 'vlan_name', locobj: 'location_ref', vgrp: 'vlan_group_id', asn: 'asn_id', site: 'ad_site_id', vrf: 'vrf_id', loc: 'location' },
    addresses: { host: 'hostname', mac: 'mac', desc: 'description', astatus: 'status', aloc: 'location_ref' },
    vlans: { name: 'name', desc: 'description', vstatus: 'status' },
    asns: { name: 'name', desc: 'description', vstatus: 'status' },
    sites: { desc: 'description', sloc: 'location', vstatus: 'status' },
    locations: { code: 'code', laddr: 'address', contact: 'contact', vgrp: 'vlan_group_id', asn: 'asn_id', site: 'ad_site_id', vstatus: 'status' },
    vrfs: { rti: 'rt_import', rte: 'rt_export', desc: 'description', vstatus: 'status' }
  };
  const bulkFieldOf = (kind, colId) => (colId.startsWith('cf-') ? `cf:${colId.slice(3)}` : BULK_COLS[kind]?.[colId]);

  let bulkMore = false; // „Mehr …“ (Felder ausgeblendeter Spalten) aufgeklappt
  // Mehrfach bearbeiten: Eingabefelder stehen in einer eigenen Zeile direkt über den Spalten.
  // Liefert die Aktionsleiste (bar), die Tabellenzeile (row) und die Felder ausgeblendeter Spalten (more).
  function bulkEditor(kind, list, picked, repaint, cols) {
    const cfg = GRID[kind];
    const chosen = list.filter(n => picked.has(n.id));
    const common = field => {
      const vals = new Set(chosen.map(n => { const v = fieldValue(n, field); return v === null || v === undefined ? '' : String(v); }));
      return vals.size === 1 ? { same: true, value: [...vals][0] } : { same: false, value: '' };
    };
    const MIXED = 'Unterschiedliche Werte';
    const KEEP = '__keep';
    const help = 'Platzhalter: {n} laufende Nummer, {n+100}, {o3}/{o4} Oktett, {net} Netz bzw. Adresse. „-“ leert das Feld bei allen.';
    const textInput = field => {
      const c = common(field);
      const el = input(c.value, {
        class: `${cfg.mono.includes(field) ? 'mono' : ''}${c.same ? '' : ' mixed'}`,
        placeholder: c.same ? 'leer' : MIXED,
        title: `${c.same ? (c.value ? `Bei allen „${c.value}“.` : 'Bei allen leer.') : 'Die Werte sind unterschiedlich und bleiben, solange das Feld leer ist. Etwas eintragen überschreibt sie bei allen.'} ${help}`
      });
      el.dataset.initial = c.value;
      el.addEventListener('input', () => el.classList.toggle('dirty', el.value !== el.dataset.initial));
      el.addEventListener('keydown', e => { if (e.key === 'Enter') apply(); });
      return el;
    };
    // Auswahlfelder: „Unterschiedliche Werte“ lässt alles, wie es ist
    const choice = (field, options) => {
      const c = common(field);
      const opts = [...(c.same ? [] : [[KEEP, MIXED]]), ...options];
      if (c.same && c.value && !opts.some(([v]) => v === c.value)) opts.push([c.value, showValue(kind, field, c.value)]);
      const sel = selectEl(opts, c.same ? c.value : KEEP);
      sel.classList.toggle('mixed', !c.same);
      sel.dataset.initial = c.same ? c.value : KEEP;
      sel.addEventListener('change', () => sel.classList.toggle('dirty', sel.value !== sel.dataset.initial));
      return sel;
    };
    // Alle Felder, die sich gemeinsam ändern lassen
    const controls = new Map();
    const labels = new Map();
    controls.set('status', choice('status', Object.entries(cfg.statuses)));
    labels.set('status', 'Status');
    for (const [f, label] of [...cfg.fields, ...(cfg.moreFields || [])]) { controls.set(f, textInput(f)); labels.set(f, label); }
    for (const key of cfg.refs || []) { controls.set(key, choice(key, [['', 'erben / keine'], ...refOptions(key)])); labels.set(key, REFS[key]); }
    if (cfg.loc) {
      const locSel = choice('location_ref', [['', 'erben'], ...refOptions('location_id'), ['none', 'kein Standort (Transit)'], ['multi', 'mehrere Standorte …']]);
      locSel.addEventListener('change', () => {
        if (locSel.value !== 'multi') return;
        locSel.value = locSel.dataset.initial;
        multiLocDialog(`Standorte für ${chosen.length} ${cfg.word[2]}`, [], ids => {
          const v = `multi:${ids.join(',')}`;
          locSel.append(h('option', { value: v }, `mehrere: ${locNames(ids)}`));
          locSel.value = v;
          locSel.classList.add('dirty');
        });
      });
      controls.set('location_ref', locSel);
      labels.set('location_ref', 'Standort');
    }
    function apply() {
      const items = chosen.map(n => ({ id: n.id }));
      let changes = 0;
      for (const [f, el] of controls) {
        if (el.value === el.dataset.initial || el.value === KEEP || el.value === 'multi') continue;
        if (f === 'status' && !el.value) continue;
        changes++;
        chosen.forEach((n, i) => {
          if (f === 'location_ref') Object.assign(items[i], locBody(el.value));
          else if (f in REFS || (cfg.refs || []).includes(f)) items[i][f] = el.value ? Number(el.value) : null;
          else if (el.tagName === 'SELECT') items[i][f] = el.value;
          else items[i][f] = expandPattern(el.value.trim(), n, i);
        });
      }
      if (!changes) return toast('Keine Änderung', 'error');
      act(() => api('POST', `${API}/${cfg.endpoint}/bulk`, { items }), r => `${plural(kind, r.updated)} geändert`);
    }
    // Zeile direkt unter den Spaltenköpfen
    const shown = new Set();
    const row = h('tr', { class: 'bulk-row' },
      h('td', { class: 'pick bulk-mark', title: `${chosen.length} ausgewählt` }, String(chosen.length)),
      cols.map(c => {
        const f = bulkFieldOf(kind, c.col);
        const el = f && controls.get(f);
        if (!el) return h('td', {});
        shown.add(f);
        return h('td', { class: 'bulk-cell', title: labels.get(f) }, el);
      }));
    // Felder ohne sichtbare Spalte
    const hiddenFields = [...controls.keys()].filter(f => !shown.has(f));
    const labelled = f => h('label', { class: 'bulk-field' }, h('span', {}, labels.get(f)), controls.get(f));
    const more = hiddenFields.length ? h('div', { class: 'bulk-more' }, hiddenFields.map(labelled)) : null;
    if (more) more.hidden = !bulkMore;
    const delBtn = ['nets', 'addresses'].includes(kind)
      ? h('button', { class: 'btn small-btn', onclick: () => (kind === 'nets' ? bulkDeleteNets(chosen, delBtn) : bulkDeleteAddresses(chosen)) }, 'Löschen …')
      : h('button', {
        class: 'btn small-btn', onclick: async () => {
          if (!await confirmDialog({ message: `${plural(kind, chosen.length)} löschen? (Rückgängig möglich)` })) return;
          picked.clear();
          act(() => api('POST', `${API}/${cfg.endpoint}/bulk-delete`, { ids: chosen.map(x => x.id) }), r => `${plural(kind, r.deleted)} gelöscht`);
        }
      }, 'Löschen …');
    const checkBtn = kind === 'addresses'
      ? h('button', { class: 'btn small-btn', title: 'Ping und Reverse-DNS vom Leitstand-Server aus', onclick: e => runCheck(null, chosen.map(a => a.id), e.currentTarget) }, 'Prüfen')
      : null;
    const owner = kind === 'nets' ? chosen[0]?.parent : null;
    const mergeBtn = owner && chosen.every(n => n.parent === owner)
      ? h('button', { class: 'btn small-btn', onclick: () => mergeDialog(owner, chosen) }, 'Zusammenführen')
      : null;
    const moreBtn = more
      ? h('button', {
        class: 'btn small-btn', title: 'Felder, deren Spalte ausgeblendet ist', onclick: e => {
          bulkMore = !bulkMore;
          more.hidden = !bulkMore;
          e.currentTarget.textContent = bulkMore ? 'Weniger' : `Mehr (${hiddenFields.length}) …`;
        }
      }, bulkMore ? 'Weniger' : `Mehr (${hiddenFields.length}) …`)
      : null;
    const bar = h('div', { class: 'bulk-bar' },
      h('span', { class: 'bulk-count' }, `${chosen.length} ausgewählt`),
      h('span', { class: 'muted small bulk-hint' }, 'Werte in der markierten Zeile über den Spalten ändern – leer bzw. „Unterschiedliche Werte“ bleibt unverändert.'),
      h('span', { class: 'tb-space' }),
      moreBtn,
      h('button', { class: 'btn small-btn primary', onclick: apply }, 'Übernehmen'),
      mergeBtn,
      checkBtn,
      delBtn,
      h('button', { class: 'icon-btn', title: 'Auswahl aufheben', onclick: () => { picked.clear(); repaint(); } }, svgIcon('close')));
    return { bar, row, more };
  }

  function bulkDeleteNets(nets, anchor) {
    const withKids = nets.some(n => n.children.length || addrsIn(n).length);
    const run = mode => async () => {
      const msg = mode === 'all'
        ? `${nets.length} Netze samt allen Unternetzen und Adressen endgültig löschen?`
        : `${nets.length} Netze entfernen?${withKids ? ' Ihre Unternetze und Adressen bleiben erhalten.' : ''}`;
      if (!await confirmDialog({ message: msg, confirmText: mode === 'all' ? 'Löschen' : 'Entfernen' })) return;
      picked.clear();
      act(() => api('POST', `${API}/nets/bulk-delete`, { ids: nets.map(n => n.id), mode }), r => `${plural('nets', r.deleted)} gelöscht`);
    };
    menuAt(anchor, withKids
      ? [{ label: 'Nur die Netze entfernen (Inhalt bleibt)', icon: 'mdi-arrow-collapse-up', run: run('net') },
        { label: 'Netze samt Unternetzen und Adressen löschen', icon: 'mdi-trash-can-outline', danger: true, run: run('all') }]
      : [{ label: `${nets.length} Netze löschen`, icon: 'mdi-trash-can-outline', danger: true, run: run('net') }]);
  }

  async function bulkDeleteAddresses(addrs) {
    if (!await confirmDialog({ message: `${plural('addresses', addrs.length)} aus dem Netzplan löschen?` })) return;
    picked.clear();
    act(() => api('POST', `${API}/addresses/bulk-delete`, { ids: addrs.map(a => a.id) }), r => `${plural('addresses', r.deleted)} gelöscht`);
  }

  // ---------- Attribute kopieren / einfügen (Strg+C / Strg+V) ----------

  let clip = null;
  let tableCtx = null; // { kind, list, picked, active } der gerade angezeigten Tabelle
  let activeRow = { owner: null, id: null }; // angeklickte Zeile, bleibt über Neuladen erhalten

  const showValue = (kind, f, v) => {
    if (f === 'location_ref') {
      if (!v) return 'erben';
      if (v === 'none') return 'kein Standort (Transit)';
      return String(v).startsWith('multi:') ? `mehrere: ${locNames(String(v).slice(6).split(',').map(Number))}` : refName('location_id', Number(v));
    }
    if (v === '' || v === null || v === undefined) return f in REFS ? 'erben' : 'leer';
    return f === 'status' ? GRID[kind].statuses[v] : f in REFS ? refName(f, Number(v), true) : String(v);
  };

  function copyAttrs(item, kind) {
    const cfg = GRID[kind];
    clip = { kind, from: cfg.label(item), values: Object.fromEntries(cfg.copy.map(([f]) => [f, fieldValue(item, f) ?? ''])) };
    copyText(cfg.copy.map(([f, l]) => `${l}: ${showValue(kind, f, clip.values[f])}`).join('\n')).catch(() => {});
    toast(`Attribute von ${clip.from} kopiert`);
  }

  function pasteDialog(kind, targets) {
    if (!clip) return toast('Zuerst eine Zeile mit Strg+C kopieren', 'error');
    if (clip.kind !== kind) return toast(`Kopiert wurde ${clip.kind === 'nets' ? 'ein Netz' : 'eine Adresse'} – Einfügen nur in dieselbe Art von Zeile`, 'error');
    if (!targets.length) return toast('Zuerst eine Zeile anklicken oder Zeilen anhaken', 'error');
    const cfg = GRID[kind];
    const memKey = `leitstand.ipam.paste.${kind}`;
    let remembered;
    try { remembered = JSON.parse(localStorage.getItem(memKey)); } catch { remembered = null; }
    const chosen = new Set(Array.isArray(remembered) ? remembered : cfg.copyDefault);
    const boxes = cfg.copy.map(([f, label]) => {
      const v = clip.values[f];
      const box = h('input', { type: 'checkbox', checked: chosen.has(f) });
      return { f, box, row: h('label', { class: 'paste-row' }, box, h('span', { class: 'paste-label' }, label),
        h('span', { class: `paste-val${v === '' ? ' muted' : ''}` }, showValue(kind, f, v))) };
    });
    const save = () => {
      const fields = boxes.filter(b => b.box.checked).map(b => b.f);
      if (!fields.length) return toast('Bitte mindestens ein Attribut wählen', 'error');
      try { localStorage.setItem(memKey, JSON.stringify(fields)); } catch { /* egal */ }
      const items = targets.map(n => Object.assign({ id: n.id }, ...fields.map(f => (f === 'location_ref' ? locBody(clip.values[f]) : { [f]: clip.values[f] }))));
      act(() => api('POST', `${API}/${cfg.endpoint}/bulk`, { items }), r => `Attribute in ${plural(kind, r.updated)} eingefügt`, () => { modal.close(); return null; });
    };
    const modal = openModal({
      title: `Attribute einfügen in ${targets.length === 1 ? cfg.label(targets[0]) : plural(kind, targets.length)}`,
      body: h('div', { class: 'paste-dialog' },
        h('p', { class: 'muted small' }, `Kopiert von ${clip.from}. Welche Attribute sollen übernommen werden?`),
        boxes.map(b => b.row),
        h('div', { class: 'paste-quick' },
          h('button', { class: 'btn small-btn', onclick: () => boxes.forEach(b => { b.box.checked = true; }) }, 'Alle'),
          h('button', { class: 'btn small-btn', onclick: () => boxes.forEach(b => { b.box.checked = false; }) }, 'Keine')))
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, 'Einfügen', save)));
    modal.overlay.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    setTimeout(() => modal.overlay.querySelector('.modal-foot .btn.primary')?.focus(), 50);
  }

  // Ziele fürs Einfügen: angehakte Zeilen, sonst die angeklickte Zeile
  function pasteTargets() {
    if (!tableCtx) return [];
    if (tableCtx.picked.size) return tableCtx.list.filter(n => tableCtx.picked.has(n.id));
    const active = tableCtx.list.find(n => n.id === tableCtx.active);
    return active ? [active] : [];
  }

  // Auswahl gilt für die gerade angezeigte Tabelle
  const picked = new Set();
  let pickedFor = null;

  // Gemeinsamer Tabellenaufbau. cols: [{ head, cls, col, cell(item) }]; extraRows: z. B. freie Lücken
  function gridTable({ kind, list, ownerKey, cols: allCols, extraRows = [], rowClass = () => '', rowMenu = () => [] }) {
    const defaults = hiddenDefaults(kind);
    const cols = arrange(`table-${kind}`, allCols.map(c => ({ ...c, id: c.col, hidden: defaults.get(c.col) })));
    const key = `${kind}:${ownerKey}`;
    if (pickedFor !== key) { picked.clear(); pickedFor = key; }
    for (const id of [...picked]) if (!list.some(n => n.id === id)) picked.delete(id);
    const wrap = h('div', { class: 'net-table-block' });
    let lastIndex = null;
    tableCtx = { kind, list, picked, active: activeRow.owner === key ? activeRow.id : null };
    const ctx = tableCtx;
    const fullMenu = item => [
      ...rowMenu(item),
      { sep: true },
      { label: 'Attribute kopieren', icon: 'mdi-content-copy', key: 'Strg+C', run: () => copyAttrs(item, kind) },
      { label: picked.size ? `Attribute in ${picked.size} ausgewählte einfügen …` : 'Attribute einfügen …', icon: 'mdi-content-paste', key: 'Strg+V', on: clip?.kind === kind, run: () => pasteDialog(kind, picked.size ? list.filter(x => picked.has(x.id)) : [item]) }
    ];
    const repaint = () => {
      const allBox = h('input', {
        type: 'checkbox', title: 'Alle auswählen',
        checked: list.length > 0 && picked.size === list.length,
        onchange: e => { picked.clear(); if (e.target.checked) list.forEach(n => picked.add(n.id)); repaint(); }
      });
      allBox.indeterminate = picked.size > 0 && picked.size < list.length;
      const rows = [...list.map(item => ({ item })), ...extraRows]
        .sort((a, b) => { const x = a.sortKey ?? a.item.n ?? a.item.v; const y = b.sortKey ?? b.item.n ?? b.item.v; return x < y ? -1 : x > y ? 1 : 0; });
      const be = picked.size ? bulkEditor(kind, list, picked, repaint, cols) : null;
      wrap.replaceChildren(...[
        be?.bar,
        be?.more,
        h('div', { class: 'ipam-table-wrap' },
          h('table', { class: `ipam-table fixed t-${kind}` },
            h('colgroup', {}, h('col', { class: 'c-pick' }), cols.map(c => h('col', { class: `c-${c.col}` }))),
            h('thead', {}, h('tr', {}, h('th', { class: 'pick' }, allBox), cols.map(c => h('th', {
              class: `${c.cls || ''} movable`, draggable: 'true', title: 'Ziehen zum Verschieben',
              ondragstart: e => { e.dataTransfer.setData('text/x-ipam-col', c.id); e.dataTransfer.effectAllowed = 'move'; },
              ondragover: e => { if (e.dataTransfer.types.includes('text/x-ipam-col')) { e.preventDefault(); e.currentTarget.classList.add('drop'); } },
              ondragleave: e => e.currentTarget.classList.remove('drop'),
              ondrop: e => {
                e.preventDefault();
                const from = e.dataTransfer.getData('text/x-ipam-col');
                moveItem(`table-${kind}`, allCols.map(x => ({ id: x.col, hidden: defaults.get(x.col) })), from, c.id);
              }
            }, c.head)))),
            h('tbody', {}, be?.row, rows.map(r => {
              if (r.cellFor) return h('tr', { class: r.cls || '' }, h('td', { class: 'pick' }), cols.map(c => r.cellFor(c.id)));
              const item = r.item;
              const idx = list.indexOf(item);
              const box = h('input', {
                type: 'checkbox', checked: picked.has(item.id),
                onmousedown: e => { if (e.shiftKey) e.preventDefault(); },
                onclick: e => {
                  e.stopPropagation();
                  const on = e.target.checked;
                  if (e.shiftKey && lastIndex !== null) {
                    const [a, b] = [Math.min(lastIndex, idx), Math.max(lastIndex, idx)];
                    for (let i = a; i <= b; i++) { if (on) picked.add(list[i].id); else picked.delete(list[i].id); }
                  } else if (on) picked.add(item.id); else picked.delete(item.id);
                  lastIndex = idx;
                  repaint();
                }
              });
              const tr = h('tr', {
                class: `row ${rowClass(item)}${picked.has(item.id) ? ' picked' : ''}${ctx.active === item.id ? ' active' : ''}`, dataset: { id: String(item.id) },
                onmousedown: () => {
                  ctx.active = item.id;
                  activeRow = { owner: key, id: item.id };
                  wrap.querySelectorAll('tr.active').forEach(x => x.classList.remove('active'));
                  tr.classList.add('active');
                },
                oncontextmenu: e => { e.preventDefault(); showMenu(e.clientX, e.clientY, fullMenu(item)); }
              },
                h('td', { class: 'pick', onclick: e => { if (e.target === e.currentTarget) box.click(); } }, box),
                cols.map(c => c.cell(item)));
              return tr;
            })))),
        extraRows.overflow ? h('div', { class: 'muted small' }, extraRows.overflow) : null
      ].filter(Boolean));
    };
    repaint();
    return wrap;
  }

  // Status-Auswahl in der Zeile: speichert sofort
  function statusCell(item, kind) {
    const statuses = GRID[kind].statuses;
    const clsOf = st => (kind === 'addresses' ? `as-${st}` : kind === 'nets' ? `st-${st}` : `st-${REG_STATUS_CLASS[st] || 'free'}`);
    const s = h('select', {
      class: `status-sel ${clsOf(item.status)}`,
      onclick: e => e.stopPropagation(),
      onchange: async e => {
        try {
          applyLocal(kind, [await api('PUT', `${API}/${GRID[kind].endpoint}/${item.id}`, { status: e.target.value })]);
          s.className = `status-sel ${clsOf(item.status)}`;
        } catch (err) { toast(err.message, 'error'); s.value = item.status; }
      }
    }, Object.entries(statuses).map(([k, v]) => h('option', { value: k }, v)));
    s.value = item.status;
    return h('td', {}, s);
  }

  // Spaltenköpfe je Tabelle (für „Spalten anpassen“; Reihenfolge = Standard). Dritter Wert true = anfangs ausgeblendet
  const COLUMN_HEADS = {
    nets: [['net', 'Netz'], ['name', 'Name'], ['status', 'Status'], ['vid', 'VLAN-ID'], ['vname', 'VLAN-Name'], ['locobj', 'Standort'],
      ['vgrp', 'VLAN-Gruppe', true], ['asn', 'ASN', true], ['site', 'AD-Site', true], ['vrf', 'VRF', true], ['loc', 'Interface/Ort', true],
      ['size', 'Größe'], ['use', 'Belegung']],
    vlans: [['vid', 'VLAN-ID'], ['name', 'Name'], ['desc', 'Beschreibung'], ['group', 'Gruppe'], ['vstatus', 'Status'], ['vuse', 'Verwendung']],
    asns: [['asn', 'ASN'], ['name', 'Name'], ['desc', 'Beschreibung'], ['atype', 'Typ'], ['vstatus', 'Status'], ['ups', 'Upstreams'], ['behind', 'Dahinter'], ['anets', 'Netze']],
    sites: [['name', 'Name'], ['desc', 'Beschreibung'], ['sloc', 'Standort'], ['vstatus', 'Status'], ['snets', 'Netze'], ['stotal', 'Gilt für']],
    locations: [['name', 'Name'], ['code', 'Kürzel'], ['laddr', 'Adresse'], ['contact', 'Kontakt'], ['vgrp', 'VLAN-Gruppe'], ['asn', 'ASN'], ['site', 'AD-Site'],
      ['vstatus', 'Status'], ['lnets', 'Netze'], ['ltotal', 'Gilt für']],
    vrfs: [['name', 'Name'], ['rd', 'RD'], ['rti', 'RT Import'], ['rte', 'RT Export'], ['desc', 'Beschreibung'], ['vstatus', 'Status'], ['vnets', 'Netze'], ['conf', 'Überschneidungen']],
    addresses: [['addr', 'Adresse'], ['host', 'Hostname'], ['mac', 'MAC'], ['desc', 'Beschreibung'], ['astatus', 'Status'], ['ping', 'Ping'], ['dns', 'DNS (aufgelöst)'],
      ['seen', 'Zuletzt gesehen'], ['aloc', 'Standort', true]]
  };
  const headsOf = kind => [
    ...COLUMN_HEADS[kind].map(([id, head, hidden]) => ({ id, head, hidden: !!hidden })),
    ...(kind === 'nets' || kind === 'addresses' ? cfFor(kind).map(f => ({ id: `cf-${f.key}`, head: f.name })) : [])
  ];
  const COLUMN_TITLES = {
    nets: 'Spalten der Netz-Tabelle', addresses: 'Spalten der Adress-Tabelle', vlans: 'Spalten der VLAN-Tabelle', asns: 'Spalten der ASN-Tabelle',
    sites: 'Spalten der AD-Site-Tabelle', locations: 'Spalten der Standort-Tabelle', vrfs: 'Spalten der VRF-Tabelle'
  };
  const customizeColumns = kind => customizeDialog(`table-${kind}`, COLUMN_TITLES[kind], headsOf(kind));
  // Standardmäßig ausgeblendete Spalten aus der Spaltenliste übernehmen
  const hiddenDefaults = kind => new Map(headsOf(kind).map(c => [c.id, c.hidden]));

  function netTable(list, parent, ownerKey) {
    const gaps = parent ? gapsOf(parent) : [];
    if (!list.length && !gaps.length) return h('div', { class: 'ipam-empty muted' }, parent ? 'Noch keine Unternetze – mit „Aufteilen“ oder „Netz anlegen“ beginnen.' : 'Noch keine Netze – mit „Netz anlegen“ oder „Import“ beginnen.');
    const extraRows = gaps.slice(0, 500).map(g => ({
      sortKey: g.network,
      cls: 'gap',
      cellFor: id => {
        if (id === 'net') return h('td', {}, h('span', { class: 'pfx gap' }, String(g.prefix)), h('span', { class: 'mono' }, fmt(parent.fam, g.network)));
        if (id === 'name') return h('td', { class: 'muted' }, 'nicht angelegt');
        if (id === 'size') return h('td', { class: 'num muted' }, big(g.size));
        if (id === 'use') return h('td', {}, h('button', { class: 'btn small-btn', onclick: () => netDialog({ context: parent, cidr: cidrText(parent.fam, g.network, g.prefix) }) }, 'Anlegen'));
        return h('td', {});
      }
    }));
    if (gaps.length > 500) extraRows.overflow = `${gaps.length - 500} weitere freie Bereiche nicht angezeigt`;
    return gridTable({
      kind: 'nets', list, ownerKey, extraRows,
      rowClass: n => `net st-${n.status}`,
      rowMenu: n => actionsFor(n),
      cols: [
        { head: 'Netz', col: 'net', cell: n => h('td', { class: 'open-net', title: 'Netz öffnen', onclick: () => select(n) }, badge(n), h('span', { class: `mono net-link${n.status === 'assigned' ? ' strong' : ''}` }, n.network)) },
        { head: 'Name', col: 'name', cell: n => editCell(n, 'name', 'nets') },
        { head: 'Status', col: 'status', cell: n => statusCell(n, 'nets') },
        { head: 'VLAN-ID', col: 'vid', cell: n => editCell(n, 'vlan_id', 'nets') },
        { head: 'VLAN-Name', col: 'vname', cell: n => editCell(n, 'vlan_name', 'nets') },
        { head: 'Standort', col: 'locobj', cell: n => locCell(n, 'nets') },
        { head: 'VLAN-Gruppe', col: 'vgrp', cell: n => refCell(n, 'vlan_group_id') },
        { head: 'ASN', col: 'asn', cell: n => refCell(n, 'asn_id') },
        { head: 'AD-Site', col: 'site', cell: n => refCell(n, 'ad_site_id') },
        { head: 'VRF', col: 'vrf', cell: n => refCell(n, 'vrf_id') },
        { head: 'Interface/Ort', col: 'loc', cell: n => editCell(n, 'location', 'nets') },
        ...cfFor('nets').map(f => ({ head: f.name, col: `cf-${f.key}`, cell: n => cfCell(n, f, 'nets') })),
        { head: 'Größe', col: 'size', cls: 'num', cell: n => h('td', { class: 'num muted' }, big(n.size)) },
        { head: 'Belegung', col: 'use', cell: n => h('td', {}, usageBar(usage(n))) }
      ]
    });
  }

  // ---------- Erreichbarkeit / DNS (Prüfung läuft auf dem Server) ----------

  const ago = iso => {
    if (!iso) return '';
    const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (min < 1) return 'gerade eben';
    if (min < 60) return `vor ${min} Min.`;
    if (min < 48 * 60) return `vor ${Math.round(min / 60)} Std.`;
    return `am ${when(iso)}`;
  };

  function pingCell(a) {
    if (!a.ping_at) return h('td', { class: 'muted', title: 'Noch nicht geprüft' }, '–');
    const ok = a.ping_ok === 1;
    return h('td', { title: `${ok ? 'Erreichbar' : 'Keine Antwort'} – geprüft ${ago(a.ping_at)} (${when(a.ping_at)}) vom Leitstand-Server` },
      h('span', { class: `ping-dot ${ok ? 'ok' : 'down'}` }),
      h('span', { class: 'mono small' }, ok ? (a.ping_ms !== null && a.ping_ms !== undefined ? `${a.ping_ms} ms` : 'online') : 'offline'));
  }

  function dnsCell(a) {
    if (!a.dns_at) return h('td', { class: 'muted', title: 'Noch nicht geprüft' }, '–');
    const differs = a.dns_name && a.hostname && !a.dns_name.toLowerCase().startsWith(a.hostname.toLowerCase());
    return h('td', { class: `mono${differs ? ' dns-diff' : ''}`, title: `${a.dns_name ? `Reverse-DNS: ${a.dns_name}` : 'Kein PTR-Eintrag'} – aufgelöst ${ago(a.dns_at)} (${when(a.dns_at)})${differs ? ' · weicht vom Hostnamen ab' : ''}` },
      a.dns_name || h('span', { class: 'muted' }, 'kein Name'));
  }

  // Von einer Integration (z. B. OPNsense) gesehen: Zeitpunkt, Quelle, MAC/Hostname laut Firewall
  function seenCell(a) {
    const s = model.seen.get(`${a.space_id}:${a.family}:${a.address}`);
    const pingSeen = a.ping_ok === 1 ? a.ping_at : null;
    const at = [s?.last_seen, pingSeen].filter(Boolean).sort().pop();
    if (!at) return h('td', { class: 'muted', title: 'Noch von keiner Integration und keinem Ping gesehen' }, '–');
    const src = s && s.last_seen === at ? `${s.integration} (${s.sources.split(',').map(x => ({ leases: 'DHCP', arp: 'ARP', ndp: 'NDP' }[x] || x)).join(', ')})` : 'Ping';
    const old = Date.now() - Date.parse(at) > 30 * 86400000;
    return h('td', {
      class: `small${old ? ' seen-old' : ''}`,
      title: `Zuletzt gesehen ${when(at)} über ${src}${s?.mac ? ` · MAC ${s.mac}` : ''}${s?.hostname ? ` · ${s.hostname}` : ''}${a.origin_id ? ' · von einer Integration angelegt' : ''}`
    }, ago(at), a.origin_id ? h('span', { class: 'chip tiny origin' }, 'auto') : null);
  }

  async function runCheck(node, ids, btn) {
    const count = ids ? ids.length : addrsIn(node).length;
    if (!count) return toast('Keine eingetragenen Adressen zum Prüfen', 'error');
    if (btn) { btn.disabled = true; btn.textContent = 'Prüfe …'; }
    toast(`Prüfe ${count} ${count === 1 ? 'Adresse' : 'Adressen'} vom Leitstand-Server aus …`);
    try {
      const r = await api('POST', `${API}/check`, ids ? { ids } : { net_id: node.id });
      toast(`${r.checked} geprüft: ${r.reachable} erreichbar, ${r.resolved} mit DNS-Namen`);
      await reload();
    } catch (err) {
      toast(err.message, 'error');
      if (btn) { btn.disabled = false; btn.textContent = 'Prüfen'; }
    }
  }

  function scanDialog(node) {
    const hosts = hostRange(node).count;
    if (hosts > 4096n) return toast('Netz zu groß zum Abtasten (höchstens 4096 Adressen, z. B. /20)', 'error');
    const add = h('input', { type: 'checkbox', checked: true });
    const dnsBox = h('input', { type: 'checkbox', checked: true });
    const result = h('div', {});
    const okBtn = h('button', { class: 'btn primary' }, 'Scannen');
    const run = async () => {
      okBtn.disabled = true;
      okBtn.textContent = 'Scanne …';
      result.replaceChildren(h('div', { class: 'muted' }, `${num(hosts)} Adressen werden vom Leitstand-Server aus abgetastet – das kann bis zu ${Math.max(5, Math.ceil(Number(hosts) / 32) * 2)} Sekunden dauern.`));
      try {
        const r = await api('POST', `${API}/nets/${node.id}/scan`, { add: add.checked, dns: dnsBox.checked });
        result.replaceChildren(
          h('div', {}, `${r.checked} abgetastet: ${r.reachable} erreichbar, ${r.resolved} mit DNS-Namen${r.added ? `, ${r.added} neu eingetragen` : ''}.`),
          r.found.length ? h('div', { class: 'scan-list' }, r.found.map(f => h('div', { class: 'scan-row' },
            h('span', { class: `ping-dot ${f.reachable ? 'ok' : 'down'}` }),
            h('span', { class: 'mono' }, f.address),
            h('span', { class: 'mono muted' }, f.dns || ''),
            h('span', { class: 'muted small' }, f.known ? 'bereits eingetragen' : (add.checked ? 'eingetragen' : 'neu'))))) : null);
        okBtn.textContent = 'Fertig';
        okBtn.disabled = false;
        okBtn.onclick = () => modal.close();
        tab = 'addresses';
        await reload({ type: 'net', id: node.id });
      } catch (err) {
        result.replaceChildren(h('div', { class: 'kv-error' }, err.message));
        okBtn.disabled = false;
        okBtn.textContent = 'Scannen';
      }
    };
    okBtn.onclick = run;
    const modal = openModal({
      title: `Netz scannen: ${node.network}/${node.prefix}`,
      body: h('div', { class: 'paste-dialog' },
        h('p', { class: 'muted small' }, 'Der Scan läuft auf dem Server, auf dem Leitstand läuft (Ping und Reverse-DNS aus dessen Netz), nicht in diesem Browser.'),
        h('label', { class: 'check' }, add, h('span', {}, 'Gefundene Adressen eintragen (Hostname aus DNS)')),
        h('label', { class: 'check' }, dnsBox, h('span', {}, 'Reverse-DNS abfragen')),
        result)
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' },
      h('span', { class: 'tb-space' }), h('button', { class: 'btn', onclick: () => modal.close() }, 'Schließen'), okBtn));
  }

  function addressTable(node) {
    const list = addrsIn(node);
    const extraRows = node.fam.v === 4 ? edgeRows(node) : [];
    if (!list.length && !extraRows.length) return h('div', { class: 'ipam-empty muted' }, 'Noch keine Adressen eingetragen.');
    return gridTable({
      kind: 'addresses', list, ownerKey: node.key, extraRows,
      rowClass: () => 'addr',
      rowMenu: a => [
        { label: 'Details bearbeiten …', icon: 'mdi-pencil-outline', run: () => addressDialog(node, a) },
        { label: 'Adresse kopieren', icon: 'mdi-content-copy', run: async () => { await copyText(a.address); toast('Adresse kopiert'); } },
        { label: 'Jetzt prüfen (Ping + DNS)', icon: 'mdi-lan-check', run: () => runCheck(null, [a.id]) },
        { label: 'Löschen …', icon: 'mdi-trash-can-outline', danger: true, run: () => bulkDeleteAddresses([a]) }
      ],
      cols: [
        { head: 'Adresse', col: 'addr', cell: a => h('td', { class: 'open-net', title: 'Details öffnen', onclick: () => addressDialog(node, a) },
          h('span', { class: 'mono net-link' }, a.address), a.address === node.gateway ? h('span', { class: 'chip tiny' }, 'Gateway') : null) },
        { head: 'Hostname', col: 'host', cell: a => editCell(a, 'hostname', 'addresses') },
        { head: 'MAC', col: 'mac', cell: a => editCell(a, 'mac', 'addresses') },
        { head: 'Beschreibung', col: 'desc', cell: a => editCell(a, 'description', 'addresses') },
        { head: 'Status', col: 'astatus', cell: a => statusCell(a, 'addresses') },
        { head: 'Ping', col: 'ping', cell: a => pingCell(a) },
        { head: 'DNS (aufgelöst)', col: 'dns', cell: a => dnsCell(a) },
        { head: 'Zuletzt gesehen', col: 'seen', cell: a => seenCell(a) },
        { head: 'Standort', col: 'aloc', cell: a => locCell(a, 'addresses') },
        ...cfFor('addresses').map(f => ({ head: f.name, col: `cf-${f.key}`, cell: a => cfCell(a, f, 'addresses') }))
      ]
    });
  }

  // Netz- und Broadcast-Adresse eines Netzes nutzbar machen (mit Rückfrage)
  async function enableEdges(node) {
    if (!await confirmDialog({
      message: `Netz- und Broadcast-Adresse von ${node.network}/${node.prefix} als normale Adressen nutzen? (z. B. NAT-Pool – lässt sich im Netz unter „Bearbeiten“ wieder abschalten)`,
      confirmText: 'Nutzbar machen'
    })) return;
    act(() => api('PUT', `${API}/nets/${node.id}`, { edges_usable: 1 }), 'Netz- und Broadcast-Adresse sind jetzt nutzbar', { type: 'net', id: node.id });
  }

  // Belegung nach Status (für Raster und Prozentleiste)
  function addrStats(node) {
    const hr = hostRange(node);
    const counts = { used: 0n, reserved: 0n, dhcp: 0n };
    for (const a of addrsIn(node)) if (a.v >= hr.first && a.v <= hr.last) counts[a.status] = (counts[a.status] || 0n) + 1n;
    const taken = Object.values(counts).reduce((x, y) => x + y, 0n);
    return { total: hr.count, counts, free: hr.count > taken ? hr.count - taken : 0n };
  }
  const pctOf = (part, total) => (total > 0n ? Number((part * 1000n) / total) / 10 : 0);

  // Prozentleiste mit Legende (immer sichtbar, auch wenn das Raster ausgeblendet ist)
  function statsBar(node) {
    const st = addrStats(node);
    const parts = [['used', 'belegt', st.counts.used], ['dhcp', 'DHCP', st.counts.dhcp], ['reserved', 'reserviert', st.counts.reserved], ['free', 'frei', st.free]];
    return h('div', { class: 'addr-stats' },
      h('div', { class: 'stack-bar', title: parts.map(([, l, n]) => `${l}: ${num(n)} (${pctOf(n, st.total).toLocaleString('de-AT')} %)`).join(' · ') },
        parts.filter(([, , n]) => n > 0n).map(([k, , n]) => h('span', { class: `seg a-${k}`, style: { width: `${pctOf(n, st.total)}%` } }))),
      h('div', { class: 'map-legend small' }, parts.map(([k, l, n]) => h('span', { class: 'lg' },
        h('span', { class: `cell a-${k}` }), h('span', {}, l), h('strong', {}, `${pctOf(n, st.total).toLocaleString('de-AT')} %`), h('span', { class: 'muted' }, `(${num(n)})`))),
        edgesReserved(node) ? null : h('span', { class: 'muted' }, node.prefix >= 31 ? 'alle Adressen nutzbar (/31, /32)' : 'inkl. Netz- und Broadcast-Adresse')));
  }

  const MAP_KEY = 'leitstand.ipam.map';
  let showMap = (() => { try { return localStorage.getItem(MAP_KEY) !== '0'; } catch { return true; } })();

  // Belegungsraster für IPv4-Netze bis /22 – Spaltenzahl passt sich der Breite an
  function addressMap(node) {
    if (node.fam.v !== 4 || node.size > 1024n || !showMap) return null;
    const byValue = new Map(addrsIn(node).map(a => [a.v, a]));
    const gw = node.gateway ? parseAddr(node.gateway)?.value : null;
    const hr = hostRange(node);
    const cells = [];
    for (let v = node.n; v <= node.last; v++) {
      const a = byValue.get(v);
      const edge = v < hr.first || v > hr.last;
      const cls = ['cell', a ? `a-${a.status}` : '', edge && !a ? 'edge' : '', v === gw ? 'gw' : ''].filter(Boolean).join(' ');
      const edgeText = v === node.n ? 'Netzadresse' : v === node.last && node.prefix < 31 ? 'Broadcast' : '';
      const title = `${fmtV4(v)}${a?.hostname ? ` · ${a.hostname}` : ''}${a ? ` · ${ADDR_STATUS[a.status]}` : ''}${edgeText ? ` · ${edgeText}` : ''}${v === gw ? ' · Gateway' : ''}${edge && !a ? ' – nicht nutzbar, Klick zum Freischalten' : ''}`;
      cells.push({ v, el: h('span', { class: cls, title, onclick: edge && !a ? () => enableEdges(node) : () => addressDialog(node, a, a ? null : fmtV4(v)) }) });
    }
    const grid = h('div', { class: 'map-grid' });
    const total = cells.length;
    // Spalten: größte Zweierpotenz (8–64), bei der jede Zelle mindestens 16 px breit bleibt
    const layout = width => {
      let cols = 8;
      while (cols * 2 <= Math.min(64, total) && (width - 48) / (cols * 2) >= 19) cols *= 2;
      if (grid.dataset.cols === String(cols)) return;
      grid.dataset.cols = String(cols);
      grid.style.gridTemplateColumns = `44px repeat(${cols}, minmax(14px, 26px))`;
      const out = [];
      for (let i = 0; i < total; i++) {
        if (i % cols === 0) out.push(h('span', { class: 'map-label mono' }, `.${Number(cells[i].v & 255n)}`));
        out.push(cells[i].el);
      }
      grid.replaceChildren(...out);
    };
    const wrap = h('div', { class: 'addr-map' }, grid);
    new ResizeObserver(entries => layout(entries[0].contentRect.width)).observe(wrap);
    layout(1100);
    return wrap;
  }

  // Zeilen für Netz- und Broadcast-Adresse in der Adress-Tabelle (nicht bearbeitbar, aber freischaltbar)
  function edgeRows(node) {
    if (!edgesReserved(node)) return [];
    const have = new Set(addrsIn(node).map(a => a.v));
    return [[node.n, 'Netzadresse'], [node.last, 'Broadcast']].filter(([v]) => !have.has(v)).map(([v, label]) => ({
      sortKey: v, cls: 'gap edge-row',
      cellFor: id => {
        if (id === 'addr') return h('td', { class: 'mono muted' }, fmtV4(v));
        if (id === 'host') return h('td', { class: 'muted', title: 'Bei IPv4 bis /30 normalerweise nicht als Host-Adresse nutzbar' }, `${label} – nicht nutzbar`);
        if (id === 'desc') return h('td', {}, h('button', { class: 'btn small-btn', title: 'Netz- und Broadcast-Adresse als normale Adressen nutzen, z. B. für NAT-Pools', onclick: () => enableEdges(node) }, 'Nutzbar machen …'));
        return h('td', {});
      }
    }));
  }

  function infoGrid(node) {
    const { fam } = node;
    const hr = hostRange(node);
    const items = fam.v === 4
      ? [
        ['mask', 'Netzmaske', `${fmtV4(maskOf(fam, node.prefix))} [/${node.prefix}]`],
        ['wildcard', 'Wildcard', fmtV4(~maskOf(fam, node.prefix) & allOnes(fam))],
        ['first', 'Erste Adresse', fmtV4(hr.first)], ['last', 'Letzte Adresse', fmtV4(hr.last)],
        ['broadcast', 'Broadcast', node.prefix >= 31 ? '–' : fmtV4(node.last)], ['hosts', 'Hosts', num(hr.count)],
        ['hex', 'Hex', hex(fam, node.n)], ['hexmask', 'Hex-Maske', hex(fam, maskOf(fam, node.prefix))]
      ]
      : [
        ['prefix', 'Präfix', `/${node.prefix}`], ['addresses', 'Adressen', big(node.size)],
        ['first', 'Erste Adresse', fmt(fam, node.n)], ['last', 'Letzte Adresse', fmt(fam, node.last)]
      ];
    items.push(['type', 'Adresstyp', rangeLabel(fam, node.n)]);
    items.push(['vgroup', 'VLAN-Gruppe', refText(node, 'vlan_group_id')], ['asn', 'ASN', refText(node, 'asn_id')], ['adsite', 'AD-Site', refText(node, 'ad_site_id')],
      ['standort', 'Standort', locFull(node)], ['vrf', 'VRF', refText(node, 'vrf_id')],
      ...cfFor('nets').map(f => { const r = cfValue(node, f); return [`cf-${f.key}`, f.name, r.value ? `${r.value}${r.own ? '' : ` (von ${fromLabel(r.from)})`}` : '–']; }));
    items.push(['changed', 'Geändert', node.updated_at ? when(node.updated_at) : '–']);
    const all = items.map(([id, label, value]) => ({ id, head: label, value }));
    const shown = arrange(`info-v${fam.v}`, all);
    return h('div', { class: 'ipam-info' },
      shown.map(it => h('div', {
        class: 'info-item movable', draggable: 'true', title: 'Ziehen zum Verschieben',
        ondragstart: e => { e.dataTransfer.setData('text/x-ipam-info', it.id); e.dataTransfer.effectAllowed = 'move'; },
        ondragover: e => { if (e.dataTransfer.types.includes('text/x-ipam-info')) { e.preventDefault(); e.currentTarget.classList.add('drop'); } },
        ondragleave: e => e.currentTarget.classList.remove('drop'),
        ondrop: e => { e.preventDefault(); moveItem(`info-v${fam.v}`, all, e.dataTransfer.getData('text/x-ipam-info'), it.id); }
      }, h('span', { class: 'info-key' }, it.head), h('span', { class: 'info-val mono' }, copyable(it.value, it.head)))),
      h('button', { class: 'icon-btn info-cfg', title: 'Felder anpassen', onclick: () => customizeDialog(`info-v${fam.v}`, 'Info-Felder anpassen', all) }, icon('mdi-cog-outline', 'Anpassen', 'sm')));
  }

  // ---------- Spalten und Felder anpassen (Reihenfolge, ein-/ausblenden) ----------

  const LAYOUT_KEY = 'leitstand.ipam.layout';
  const loadLayout = () => { try { return JSON.parse(localStorage.getItem(LAYOUT_KEY)) || {}; } catch { return {}; } };
  const saveLayout = (name, value) => {
    const all = loadLayout();
    if (value) all[name] = value; else delete all[name];
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(all)); } catch { /* egal */ }
  };

  // Ausgeblendet: was der Benutzer ausgeblendet hat, plus „anfangs ausgeblendete“, die er noch nie eingestellt hat
  const hiddenSet = (cfg, items) => new Set([...(cfg.hidden || []), ...items.filter(i => i.hidden && !(cfg.order || []).includes(i.id)).map(i => i.id)]);

  // items: [{ id, … }] in Standardreihenfolge -> angeordnet und ohne ausgeblendete
  function arrange(name, items) {
    const cfg = loadLayout()[name] || {};
    const byId = new Map(items.map(i => [i.id, i]));
    const order = (cfg.order || []).filter(id => byId.has(id));
    const rest = items.filter(i => !order.includes(i.id));
    const hidden = hiddenSet(cfg, items);
    return [...order.map(id => byId.get(id)), ...rest].filter(i => !hidden.has(i.id));
  }

  // Per Ziehen: Element "from" vor "to" einsortieren
  // items: [{ id, hidden }] in Standardreihenfolge
  function moveItem(name, items, from, to) {
    if (!from || from === to) return;
    const cfg = loadLayout()[name] || {};
    const ids = items.map(i => i.id);
    const order = [...(cfg.order || []).filter(id => ids.includes(id)), ...ids.filter(id => !(cfg.order || []).includes(id))];
    const hidden = [...hiddenSet(cfg, items)];
    order.splice(order.indexOf(from), 1);
    order.splice(order.indexOf(to), 0, from);
    saveLayout(name, { order, hidden });
    render();
  }

  function customizeDialog(name, title, items) {
    const cfg = loadLayout()[name] || {};
    const order = [...(cfg.order || []).filter(id => items.some(i => i.id === id)), ...items.map(i => i.id).filter(id => !(cfg.order || []).includes(id))];
    const hidden = hiddenSet(cfg, items);
    const list = h('div', { class: 'cfg-list' });
    let dragId = null;
    const paint = () => list.replaceChildren(...order.map(id => {
      const it = items.find(i => i.id === id);
      const box = h('input', { type: 'checkbox', checked: !hidden.has(id), onchange: e => { if (e.target.checked) hidden.delete(id); else hidden.add(id); } });
      return h('div', {
        class: 'cfg-row', draggable: 'true',
        ondragstart: () => { dragId = id; },
        ondragover: e => { e.preventDefault(); e.currentTarget.classList.add('drop'); },
        ondragleave: e => e.currentTarget.classList.remove('drop'),
        ondrop: e => {
          e.preventDefault();
          if (!dragId || dragId === id) return;
          order.splice(order.indexOf(dragId), 1);
          order.splice(order.indexOf(id), 0, dragId);
          paint();
        }
      }, h('span', { class: 'cfg-grip', title: 'Ziehen zum Sortieren' }, '⋮⋮'), h('label', { class: 'check' }, box, h('span', {}, it.head)));
    }));
    paint();
    const save = () => {
      if (order.every(id => hidden.has(id))) return toast('Mindestens ein Feld muss sichtbar bleiben', 'error');
      saveLayout(name, { order, hidden: [...hidden] });
      modal.close();
      render();
    };
    const reset = () => { saveLayout(name, null); modal.close(); render(); };
    const modal = openModal({ title, body: h('div', {}, h('p', { class: 'muted small' }, 'Häkchen = sichtbar. Zum Sortieren die Zeilen ziehen – Spaltenköpfe lassen sich auch direkt in der Tabelle ziehen.'), list) });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' },
      footer(modal, 'Übernehmen', save, [h('button', { class: 'btn', onclick: reset }, 'Zurücksetzen')])));
  }

  function renderDetail() {
    tableCtx = null;
    const node = resolve(sel);
    if (!node) { detail.replaceChildren(h('div', { class: 'ipam-empty muted' }, 'Links einen Bereich oder ein Netz auswählen.')); return; }

    if (node.kind === 'space' || node.kind === 'fam') {
      const space = node.kind === 'space' ? node : node.space;
      const list = node.kind === 'space' ? [...space.roots[4], ...space.roots[6]] : space.roots[node.v];
      const v4 = space.roots[4].length;
      const v6 = space.roots[6].length;
      detail.replaceChildren(...[
        breadcrumb(node),
        h('div', { class: 'ipam-dhead' },
          h('div', { class: 'ipam-dtitle' }, icon(node.kind === 'space' ? 'mdi-earth' : 'mdi-folder-outline', '', 'sm'),
            h('span', { class: 'dt-net' }, node.kind === 'space' ? space.name : `IPv${node.v}`),
            node.kind === 'fam' ? h('span', { class: 'dt-name' }, space.name) : null),
          h('div', { class: 'net-chips' },
            h('span', { class: 'chip' }, `${space.count} Netze`),
            h('span', { class: 'chip' }, `${v4} IPv4-, ${v6} IPv6-Wurzelnetze`),
            h('span', { class: 'chip' }, `${space.addrs.length} Adressen`),
            space.vlan_group_id ? h('span', { class: 'chip', title: 'VLAN-Gruppe des Bereichs' }, `VLAN-Gruppe ${refName('vlan_group_id', space.vlan_group_id)}`) : null,
            space.asn_id ? h('span', { class: 'chip', title: refName('asn_id', space.asn_id, true) }, refName('asn_id', space.asn_id)) : null,
            space.ad_site_id ? h('span', { class: 'chip', title: 'AD-Site des Bereichs' }, `Site ${refName('ad_site_id', space.ad_site_id)}`) : null,
            space.location_id ? h('span', { class: 'chip', title: 'Standort des Bereichs' }, refName('location_id', space.location_id)) : null,
            space.vrf_id ? h('span', { class: 'chip', title: 'VRF des Bereichs' }, `VRF ${refName('vrf_id', space.vrf_id)}`) : null,
            node.kind === 'space' ? h('button', { class: 'btn small-btn', onclick: () => spaceDialog(space) }, 'Bearbeiten') : null)),
        node.kind === 'space' && space.description ? h('p', { class: 'ipam-desc' }, space.description) : null,
        h('div', { class: 'section-title' }, node.kind === 'space' ? 'Netze auf oberster Ebene' : `IPv${node.v}-Netze auf oberster Ebene`),
        netTable(list, null, node.key)
      ].filter(Boolean));
      return;
    }

    const showTab = tab || (node.children.length ? 'children' : 'addresses');
    const u = usage(node);
    const addrCount = addrsIn(node).length;
    const tabs = h('div', { class: 'seg ipam-tabs' },
      h('button', { class: showTab === 'children' ? 'on' : '', onclick: () => { tab = 'children'; renderDetail(); } }, `Unternetze (${node.children.length})`),
      h('button', { class: showTab === 'addresses' ? 'on' : '', onclick: () => { tab = 'addresses'; renderDetail(); } }, `Adressen (${addrCount})`));
    const tabTools = showTab === 'children'
      ? [
        h('button', { class: 'btn small-btn', disabled: node.prefix >= node.fam.bits, onclick: () => splitDialog(node) }, 'Aufteilen'),
        h('button', { class: 'btn small-btn', onclick: () => netDialog({ context: node }) }, 'Netz anlegen')
      ]
      : [
        h('button', { class: 'btn small-btn', title: 'Ping und Reverse-DNS für alle eingetragenen Adressen – vom Leitstand-Server aus', onclick: e => runCheck(node, null, e.currentTarget) }, 'Prüfen'),
        h('button', { class: 'btn small-btn', title: 'Alle Adressen des Netzes vom Leitstand-Server aus abtasten', onclick: () => scanDialog(node) }, 'Netz scannen …'),
        h('button', { class: 'btn small-btn', onclick: () => nextFree(node) }, 'Nächste freie Adresse'),
        h('button', { class: 'btn small-btn', onclick: () => addAddressesDialog(node) }, 'Adressen hinzufügen'),
        node.fam.v === 4 && node.size <= 1024n ? h('button', {
          class: `icon-btn map-toggle${showMap ? ' on' : ''}`, title: showMap ? 'Belegungsraster ausblenden' : 'Belegungsraster einblenden',
          onclick: () => { showMap = !showMap; try { localStorage.setItem(MAP_KEY, showMap ? '1' : '0'); } catch { /* egal */ } render(); }
        }, icon('mdi-view-grid-outline', 'Raster', 'sm')) : null
      ].filter(Boolean);

    detail.replaceChildren(...[
      breadcrumb(node),
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' },
          badge(node, ' big'),
          h('span', { class: 'dt-net mono' }, copyable(`${node.network}/${node.prefix}`, 'Netz')),
          node.name ? h('span', { class: 'dt-name' }, node.name) : null),
        h('div', { class: 'net-chips' },
          statusChip(node.status),
          fieldValue(node, 'vlan_id') ? h('span', { class: 'chip' }, `VLAN ${fieldValue(node, 'vlan_id')}${node.vlan_name ? ` · ${node.vlan_name}` : ''}`) : null,
          node.location ? h('span', { class: 'chip' }, node.location) : null,
          node.gateway ? h('span', { class: 'chip' }, `Gateway ${node.gateway}`) : null,
          effLocation(node).mode ? h('span', { class: `chip${effLocation(node).mode === 'none' ? ' transit' : ''}`, title: `Standort: ${locFull(node)}` }, locText(effLocation(node))) : null,
          inherited(node, 'asn_id').id ? h('span', { class: 'chip', title: `ASN: ${refText(node, 'asn_id')}` }, refName('asn_id', inherited(node, 'asn_id').id)) : null,
          inherited(node, 'vrf_id').id ? h('span', { class: 'chip', title: `VRF: ${refText(node, 'vrf_id')}` }, `VRF ${refName('vrf_id', inherited(node, 'vrf_id').id)}`) : null,
          h('button', { class: 'btn small-btn', onclick: () => netDialog({ node }) }, 'Bearbeiten'))),
      node.description ? h('p', { class: 'ipam-desc' }, node.description) : null,
      templatePanel(node),
      infoGrid(node),
      h('div', { class: 'ipam-usage-row' }, h('span', { class: 'muted small' }, u.detail), usageBar(u)),
      h('div', { class: 'ipam-tabbar' }, tabs, h('span', { class: 'tb-space' }), ...tabTools,
        h('button', { class: 'icon-btn', title: 'Spalten anpassen', onclick: () => customizeColumns(showTab === 'children' ? 'nets' : 'addresses') }, icon('mdi-table-cog', 'Spalten', 'sm'))),
      showTab === 'children' ? netTable(node.children, node, node.key) : h('div', { class: 'ipam-addr' }, node.fam.v === 4 ? statsBar(node) : null, addressMap(node), addressTable(node))
    ].filter(Boolean));
  }

  function render() {
    paintModes();
    renderToolbar();
    if (mode === 'nets') {
      renderTree();
      renderDetail();
    } else {
      tableCtx = null;
      if (mode === 'vlans') getRegistryUI().renderVlans(mainOther);
      else if (mode === 'sites') getRegistryUI().renderSites(mainOther);
      else if (mode === 'locations') getRegistryUI().renderLocations(mainOther);
      else if (mode === 'vrfs') getRegistryUI().renderVrfs(mainOther);
      else if (mode === 'sync') getSyncUI().then(ui => { if (mode === 'sync') ui.render(mainOther); });
      else getRegistryUI().renderAsns(mainOther);
    }
  }

  // ====================================================================
  // Dialoge
  // ====================================================================

  function input(value = '', attrs = {}) {
    return h('input', { type: 'text', value: value ?? '', spellcheck: false, ...attrs });
  }
  const field = (label, el, help) => h('div', { class: 'field' }, h('label', {}, label), el, help ? h('div', { class: 'help' }, help) : null);
  function selectEl(options, value) {
    const s = h('select', {}, options.map(([v, l]) => h('option', { value: v }, l)));
    s.value = value;
    return s;
  }
  const statusSeg = (value, labels = NET_STATUS) => {
    let current = value;
    const seg = h('div', { class: 'seg' });
    const paint = () => seg.replaceChildren(...Object.entries(labels).map(([k, l]) =>
      h('button', { type: 'button', class: k === current ? 'on' : '', onclick: () => { current = k; paint(); } }, l)));
    paint();
    return { el: seg, get value() { return current; } };
  };
  const footer = (modal, okLabel, onOk, extra = []) => [
    ...extra,
    h('span', { class: 'tb-space' }),
    h('button', { class: 'btn', onclick: () => modal.close() }, 'Abbrechen'),
    h('button', { class: 'btn primary', onclick: onOk }, okLabel)
  ];

  function prefixOptions(fam, from, to) {
    const out = [];
    for (let p = from; p <= to; p++) out.push([String(p), fam.v === 4 ? `/${p}  ·  ${fmtV4(maskOf(fam, p))}` : `/${p}`]);
    return out;
  }

  // ---------- Bereich ----------

  function spaceDialog(space = null) {
    const name = input(space?.name, { placeholder: 'z. B. Zuhause, Firma, Test' });
    const desc = h('textarea', { rows: 3 }, space?.description || '');
    const group = refSelect(space || { kind: 'space' }, 'vlan_group_id');
    const asn = refSelect(space || { kind: 'space' }, 'asn_id');
    const site = refSelect(space || { kind: 'space' }, 'ad_site_id');
    const loc = refSelect(space || { kind: 'space' }, 'location_id');
    const vrf = refSelect(space || { kind: 'space' }, 'vrf_id');
    const values = () => ({
      name: name.value, description: desc.value, vlan_group_id: group.value || null, asn_id: asn.value || null, ad_site_id: site.value || null,
      location_id: loc.value || null, vrf_id: vrf.value || null
    });
    const save = () => act(
      () => (space ? api('PUT', `${API}/spaces/${space.id}`, values()) : api('POST', `${API}/spaces`, values())),
      space ? 'Bereich gespeichert' : 'Bereich angelegt',
      r => { modal.close(); return { type: 'space', id: r.id }; });
    const modal = openModal({ title: space ? 'Bereich bearbeiten' : 'Bereich anlegen', body: h('div', {}, field('Name', name), field('Beschreibung', desc, 'Ein Bereich ist ein eigenständiger Adressraum (wie „Autonomous Network“ in EasyIP) – Netze dürfen sich zwischen Bereichen überschneiden.'),
      h('div', { class: 'ipam-two' }, field('Standort', loc), field('VRF', vrf)),
      h('div', { class: 'ipam-two' }, field('VLAN-Gruppe', group), field('ASN', asn)),
      field('AD-Site', site),
      h('div', { class: 'help' }, 'Gilt für alle Netze des Bereichs, die selbst (oder über ein übergeordnetes Netz) nichts anderes haben.')) });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, 'Speichern', save)));
    setTimeout(() => name.focus(), 50);
  }

  // ---------- Netz anlegen / bearbeiten ----------

  function netDialog({ node = null, context = null, cidr = '' }) {
    const space = node?.space || (context?.kind === 'space' ? context : context?.space) || model.spaces[0];
    if (!space) return spaceDialog();
    const firstGap = context?.kind === 'net' && !cidr ? gapsOf(context)[0] : null;
    const spaceSel = selectEl(model.spaces.map(s => [String(s.id), s.name]), String(space.id));
    const cidrIn = input(cidr || (firstGap ? cidrText(context.fam, firstGap.network, firstGap.prefix) : ''), { class: 'mono', placeholder: '192.168.10.0/24' });
    const cidrInfo = h('div', { class: 'help' });
    const name = input(node?.name, { placeholder: 'z. B. Home-1' });
    const desc = h('textarea', { rows: 3 }, node?.description || '');
    const status = statusSeg(node?.status || 'free');
    const inTemplate = isTemplate(node || context);
    const vlanId = inTemplate
      ? input(node ? (node.vlan_tpl || node.vlan_id || '') : '', { class: 'mono', placeholder: '1–4094 oder z. B. <vlan>, <basis>+10, {o3}' })
      : input(node?.vlan_id ?? '', { type: 'number', min: 1, max: 4094, placeholder: '1–4094' });
    const vlanName = input(node?.vlan_name, { placeholder: 'z. B. Clients' });
    const location = input(node?.location, { placeholder: 'Standort, Interface, Zone …' });
    const gateway = input(node?.gateway, { class: 'mono', placeholder: node ? (node.fam.v === 4 ? fmtV4(hostRange(node).first) : '') : 'optional' });
    const group = refSelect(node || { kind: 'net', parent: context?.kind === 'net' ? context : null, space }, 'vlan_group_id');
    const asn = refSelect(node || { kind: 'net', parent: context?.kind === 'net' ? context : null, space }, 'asn_id');
    const site = refSelect(node || { kind: 'net', parent: context?.kind === 'net' ? context : null, space }, 'ad_site_id');
    const vrf = refSelect(node || { kind: 'net', parent: context?.kind === 'net' ? context : null, space }, 'vrf_id');
    let locPick = {};
    const locSel = locSelect(node || { kind: 'net', parent: context?.kind === 'net' ? context : null, space, loc_mode: '', location_id: null }, b => { locPick = b; });
    const cfs = cfInputs(node, 'nets');
    const edges = h('input', { type: 'checkbox', checked: !!node?.edges_usable });
    const edgesRow = h('label', { class: 'check-row' }, edges, h('span', {}, 'Netz- und Broadcast-Adresse nutzbar (z. B. NAT-Pool) – bei /31 und /32 sind ohnehin alle Adressen nutzbar'));

    const checkCidr = () => {
      cidrInfo.className = 'help';
      const c = parseCidr(cidrIn.value);
      if (!cidrIn.value.trim()) { cidrInfo.textContent = 'Netz mit Präfix, z. B. 10.20.0.0/16 oder 2001:db8:10::/48'; return; }
      if (c.error) { cidrInfo.textContent = c.error; cidrInfo.classList.add('bad'); return; }
      const sp = model.spaceById.get(Number(spaceSel.value));
      const chain = chainFor(sp.roots[c.fam.v], c.network).filter(n => n.prefix <= c.prefix);
      const exact = chain.find(n => n.prefix === c.prefix && n.n === c.network);
      if (exact) { cidrInfo.textContent = `${cidrText(c.fam, c.network, c.prefix)} ist bereits angelegt`; cidrInfo.classList.add('bad'); return; }
      const parent = chain[chain.length - 1];
      const last = lastOf(c.fam, c.network, c.prefix);
      const inner = [...model.nets.values()].filter(n => n.space === sp && n.family === c.fam.v && n.prefix > c.prefix && n.n >= c.network && n.last <= last).length;
      cidrInfo.textContent = [
        `${cidrText(c.fam, c.network, c.prefix)}${c.adjusted ? ' (auf Netzadresse korrigiert)' : ''}`,
        `${big(c.fam.v === 4 && c.prefix < 31 ? (1n << BigInt(32 - c.prefix)) - 2n : 1n << BigInt(c.fam.bits - c.prefix))} ${c.fam.v === 4 ? 'Hosts' : 'Adressen'}`,
        parent ? `liegt in ${parent.network}/${parent.prefix}${parent.name ? ` (${parent.name})` : ''}` : 'oberste Ebene',
        inner ? `enthält ${inner} vorhandene Netze` : ''
      ].filter(Boolean).join(' · ');
      cidrInfo.classList.add('good');
    };
    cidrIn.addEventListener('input', checkCidr);
    spaceSel.addEventListener('change', checkCidr);
    checkCidr();

    const values = () => ({
      name: name.value, description: desc.value, status: status.value,
      vlan_id: vlanId.value, vlan_name: vlanName.value, location: location.value, gateway: gateway.value,
      vlan_group_id: group.value || null, asn_id: asn.value || null, ad_site_id: site.value || null, vrf_id: vrf.value || null,
      ...locPick, ...cfValues(cfs), edges_usable: edges.checked ? 1 : 0
    });
    const save = () => act(
      () => (node
        ? api('PUT', `${API}/nets/${node.id}`, values())
        : api('POST', `${API}/nets`, { ...values(), space_id: Number(spaceSel.value), cidr: cidrIn.value })),
      node ? 'Netz gespeichert' : 'Netz angelegt',
      r => { modal.close(); return { type: 'net', id: r.id }; });

    const left = h('div', { class: 'form-col' },
      node ? field('Netz', h('div', { class: 'static mono' }, `${node.network}/${node.prefix}`))
        : h('div', {}, model.spaces.length > 1 ? field('Bereich', spaceSel) : null, field('Netz', cidrIn), cidrInfo),
      field('Name', name), field('Beschreibung', desc));
    const right = h('div', { class: 'form-col' },
      field('Status', status.el),
      h('div', { class: 'ipam-two' }, field('VLAN-ID', vlanId), field('VLAN-Name', vlanName)),
      h('div', { class: 'ipam-two' }, field('Standort', locSel), field('VRF', vrf)),
      h('details', { class: 'more-fields', open: !!(node && (node.vlan_group_id || node.asn_id || node.ad_site_id)) },
        h('summary', {}, 'VLAN-Gruppe, ASN, AD-Site (sonst vom Standort)'),
        h('div', { class: 'ipam-two' }, field('VLAN-Gruppe', group), field('ASN', asn)),
        field('AD-Site', site)),
      field('Interface / Ort', location),
      field('Gateway', gateway),
      edgesRow,
      cfs.length ? h('div', { class: 'cf-block' }, h('div', { class: 'section-title' }, 'Eigene Felder'), cfs.map(({ f, el }) => field(f.name, el))) : null);
    const modal = openModal({ title: node ? 'Netz bearbeiten' : 'Netz anlegen', wide: true, body: h('div', { class: 'form-grid' }, left, right) });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, 'Speichern', save)));
    for (const el of [cidrIn, name, vlanId, vlanName, location, gateway]) el.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
    setTimeout(() => (node ? name : cidrIn).focus(), 50);
  }

  function editNode(node) {
    if (node.kind === 'space') spaceDialog(node);
    else if (node.kind === 'net') netDialog({ node });
  }

  // Info-Kasten wie „Subnet information“ in EasyIP
  function subnetInfo(node, extra = []) {
    const { fam } = node;
    const hr = hostRange(node);
    const items = fam.v === 4
      ? [['Netz', node.network], ['Maske', `${fmtV4(maskOf(fam, node.prefix))} [/${node.prefix}]`],
        ['Hex', hex(fam, node.n)], ['Hex-Maske', hex(fam, maskOf(fam, node.prefix))],
        ['Erste Adresse', fmtV4(hr.first)], ['Letzte Adresse', fmtV4(hr.last)],
        ['Broadcast', node.prefix >= 31 ? '–' : fmtV4(node.last)], ['Hosts', num(hr.count)]]
      : [['Netz', `${node.network}/${node.prefix}`], ['Adressen', big(node.size)],
        ['Erste Adresse', fmt(fam, node.n)], ['Letzte Adresse', fmt(fam, node.last)]];
    return h('div', { class: 'subnet-info' }, h('div', { class: 'section-title' }, 'Netzinformation'),
      h('div', { class: 'si-grid' }, [...items, ...extra].map(([k, v]) => h('div', {}, h('b', {}, `${k}: `), h('span', { class: 'mono' }, v)))));
  }

  // ---------- Aufteilen (EasyIP: Add Subnets) ----------

  function splitDialog(node) {
    const { fam } = node;
    const maxP = Math.min(fam.bits, node.prefix + 12);
    const def = Math.min(maxP, fam.v === 4 ? (node.prefix < 24 ? 24 : node.prefix + 1) : (node.prefix < 64 ? 64 : node.prefix + 1));
    let prefix = def;
    let mode = 'all';
    const checked = new Set();
    const modeSel = selectEl([['all', 'Alle Unternetze'], ['selected', 'Ausgewählte Unternetze'], ['enter', 'Unternetze eingeben']], mode);
    const prefixSel = selectEl(prefixOptions(fam, node.prefix + 1, maxP), String(prefix));
    const statusSel = selectEl(Object.entries(NET_STATUS), 'free');
    const list = h('div', { class: 'split-list' });
    const info = h('div', {});
    const existing = new Set([...model.nets.values()].filter(n => n.space === node.space && n.family === node.family).map(n => `${n.n}/${n.prefix}`));

    const area = h('textarea', { class: 'mono enter-area', spellcheck: false, placeholder: 'Ein Netz pro Zeile, z. B.\n192.168.172.0/26\n192.168.172.128/25' });
    const gutter = h('div', { class: 'enter-gutter mono' });
    area.addEventListener('scroll', () => { gutter.scrollTop = area.scrollTop; });

    const candidates = () => {
      const size = 1n << BigInt(fam.bits - prefix);
      const count = 1 << (prefix - node.prefix);
      const out = [];
      for (let i = 0; i < count; i++) out.push(node.n + BigInt(i) * size);
      return out;
    };

    const checkLine = line => {
      const t = line.trim();
      if (!t) return { state: '' };
      const c = parseCidr(t.includes('/') ? t : `${t}/${prefix}`);
      if (c.error || c.fam !== fam) return { state: 'ungültig', bad: true };
      if (c.network < node.n) return { state: 'zu niedrig', bad: true };
      if (c.network > node.last) return { state: 'zu hoch', bad: true };
      if (c.prefix <= node.prefix) return { state: 'zu groß', bad: true };
      if (existing.has(`${c.network}/${c.prefix}`)) return { state: 'vorhanden', bad: true };
      return { state: 'ok', cidr: cidrText(fam, c.network, c.prefix) };
    };

    const paint = () => {
      const nets = candidates();
      if (mode === 'enter') {
        const lines = area.value.split('\n');
        gutter.replaceChildren(...lines.map(l => { const r = checkLine(l); return h('div', { class: r.bad ? 'bad' : r.state === 'ok' ? 'good' : '' }, r.state || ' '); }));
        list.replaceChildren(h('div', { class: 'enter-wrap' }, gutter, area));
      } else {
        list.replaceChildren(
          h('div', { class: 'split-row root' }, h('span', { class: 'caret open' }), badge(node), h('span', { class: 'mono' }, node.network)),
          ...nets.slice(0, 1024).map(n => {
            const key = `${n}/${prefix}`;
            const exists = existing.has(key);
            const cb = mode === 'selected' ? h('input', {
              type: 'checkbox', disabled: exists, checked: checked.has(key),
              onchange: e => { if (e.target.checked) checked.add(key); else checked.delete(key); paintInfo(); paintRows(); }
            }) : null;
            return h('label', { class: `split-row${exists ? ' exists' : ''}${checked.has(key) ? ' on' : ''}` },
              h('span', { class: 'indent' }), cb, h('span', { class: 'pfx st-free' }, String(prefix)),
              h('span', { class: 'mono' }, fmt(fam, n)), exists ? h('span', { class: 'muted small' }, 'vorhanden') : null);
          }),
          nets.length > 1024 ? h('div', { class: 'muted small split-more' }, `… und ${num(BigInt(nets.length - 1024))} weitere`) : '');
      }
      paintInfo();
    };
    const paintRows = () => { if (mode === 'selected') paint(); };
    const paintInfo = () => {
      const nets = candidates();
      const per = fam.v === 4 && prefix < 31 ? (1n << BigInt(32 - prefix)) - 2n : 1n << BigInt(fam.bits - prefix);
      const total = mode === 'all' ? nets.filter(n => !existing.has(`${n}/${prefix}`)).length
        : mode === 'selected' ? checked.size
          : area.value.split('\n').filter(l => checkLine(l).state === 'ok').length;
      info.replaceChildren(subnetInfo(node, [['Neue Unternetze', String(total)], [fam.v === 4 ? 'Hosts je Unternetz' : 'Adressen je Unternetz', big(per)]]));
    };
    modeSel.addEventListener('change', () => { mode = modeSel.value; paint(); if (mode === 'enter') area.focus(); });
    prefixSel.addEventListener('change', () => { prefix = Number(prefixSel.value); checked.clear(); paint(); });
    area.addEventListener('input', paint);

    const save = () => {
      let body;
      if (mode === 'all') body = { prefix, status: statusSel.value };
      else if (mode === 'selected') {
        if (!checked.size) return toast('Bitte Unternetze auswählen', 'error');
        body = { mode: 'list', status: statusSel.value, list: [...checked].map(k => { const [n, p] = k.split('/'); return cidrText(fam, BigInt(n), Number(p)); }) };
      } else {
        const results = area.value.split('\n').map(checkLine).filter(r => r.state);
        if (results.some(r => r.bad)) return toast('Bitte die markierten Zeilen korrigieren', 'error');
        if (!results.length) return toast('Bitte Unternetze eingeben', 'error');
        body = { mode: 'list', status: statusSel.value, list: results.map(r => r.cidr) };
      }
      act(() => api('POST', `${API}/nets/${node.id}/split`, body),
        r => `${r.created} Unternetze angelegt${r.skipped.length ? ` (${r.skipped.length} schon vorhanden)` : ''}`,
        () => { modal.close(); expanded.add(node.key); return { type: 'net', id: node.id }; });
    };

    const modal = openModal({
      title: `Aufteilen: ${node.network}/${node.prefix}`, wide: true,
      body: h('div', { class: 'split-dialog' },
        h('div', { class: 'split-controls' }, field('Art', modeSel), field('Neue Präfixlänge', prefixSel), field('Status', statusSel)),
        list, info)
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, 'Anlegen', save)));
    paint();
  }

  // ---------- Freie Bereiche anlegen (EasyIP: Add Unallocated Subnets) ----------

  function gapsDialog(node) {
    const gaps = gapsOf(node);
    const statusSel = selectEl(Object.entries(NET_STATUS), 'free');
    const list = gaps.map(g => cidrText(node.fam, g.network, g.prefix));
    const save = () => act(() => api('POST', `${API}/nets/${node.id}/split`, { mode: 'list', status: statusSel.value, list: list.slice(0, MAX_LIST) }),
      r => `${r.created} freie Bereiche angelegt`, () => { modal.close(); return { type: 'net', id: node.id }; });
    const modal = openModal({
      title: 'Freie Bereiche anlegen',
      body: h('div', {},
        h('p', { class: 'muted' }, `Legt für alle noch nicht erfassten Lücken in ${node.network}/${node.prefix} passende Netze an (${list.length}).`),
        h('div', { class: 'gap-list mono' }, list.slice(0, 300).map(c => h('div', {}, c)), list.length > 300 ? h('div', { class: 'muted' }, `… ${list.length - 300} weitere`) : null),
        field('Status', statusSel))
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, 'Anlegen', save)));
  }

  // ---------- Zusammenführen ----------

  // Zusammenführen (EasyIP: Merge Child Subnets). preset = Netze, die zusammengefasst werden sollen
  function mergeDialog(node, preset = []) {
    const { fam } = node;
    const kids = node.children;
    // Längste Maske = eins kürzer als die kleinsten Unternetze; ob ein Ziel passt, prüft paint() je Auswahl
    const maxP = Math.max(...kids.map(k => k.prefix)) - 1;
    if (maxP < node.prefix + 1) return toast('Die Unternetze lassen sich nicht weiter zusammenfassen', 'error');
    const clampP = p => Math.min(maxP, Math.max(node.prefix + 1, p));

    // Kleinstes Netz, das alle angegebenen Netze umfasst (ein einzelnes Netz: mit seinem Nachbarn).
    // null, wenn dafür nur das übergeordnete Netz selbst in Frage käme
    const coverPrefix = nets => {
      if (nets.length === 1) return clampP(nets[0].prefix - 1);
      const lo = nets.reduce((m, n) => (n.n < m ? n.n : m), nets[0].n);
      const hi = nets.reduce((m, n) => (n.last > m ? n.last : m), nets[0].last);
      let p = fam.bits;
      while (p > 0 && (lo & maskOf(fam, p)) !== (hi & maskOf(fam, p))) p--;
      return p <= node.prefix ? null : Math.min(maxP, p);
    };
    const first = preset.length ? preset.reduce((m, n) => (n.n < m.n ? n : m), preset[0]) : kids[0];
    let anchor = first;
    const startIn = input(first.network, { class: 'mono' });
    const prefixSel = selectEl(prefixOptions(fam, node.prefix + 1, maxP),
      String((preset.length && coverPrefix(preset)) || clampP(first.prefix - 1)));
    const preserve = h('input', { type: 'checkbox', checked: true });
    const name = input('', { placeholder: 'Name des neuen Netzes' });
    const statusSel = selectEl(Object.entries(NET_STATUS), 'free');
    const result = h('div', { class: 'help' });
    const list = h('div', { class: 'split-list short' });
    let target = null;

    // Klick = Startnetz, Umschalt+Klick = Bereich vom Startnetz bis hierher
    const pick = (k, extend) => {
      if (extend && anchor) {
        const p = coverPrefix([anchor, k]);
        if (p === null) return toast(`${anchor.network} bis ${k.network} ergibt das ganze Netz ${node.network}/${node.prefix} – bitte einen kleineren Bereich wählen`, 'error');
        prefixSel.value = String(p);
      } else { anchor = k; if (Number(prefixSel.value) >= k.prefix) prefixSel.value = String(clampP(k.prefix - 1)); }
      startIn.value = (extend && anchor && anchor.n < k.n ? anchor : k).network;
      paint();
    };

    const paint = () => {
      const a = parseAddr(startIn.value.trim());
      const p = Number(prefixSel.value);
      target = null;
      result.className = 'help';
      if (!a || a.fam !== fam || !contains(node, a.value)) { result.textContent = `Startadresse muss in ${node.network}/${node.prefix} liegen`; result.classList.add('bad'); }
      else {
        const net = a.value & maskOf(fam, p);
        const last = lastOf(fam, net, p);
        const inside = kids.filter(k => k.n >= net && k.last <= last);
        const clash = kids.find(k => k.prefix <= p && contains(k, net));
        target = { cidr: cidrText(fam, net, p), net, last };
        if (clash) {
          result.textContent = clash.prefix === p && clash.n === net
            ? `${target.cidr} gibt es bereits – andere Maske wählen`
            : `${target.cidr} liegt innerhalb von ${clash.network}/${clash.prefix} – kürzere Maske wählen`;
          result.classList.add('bad');
          target = null;
        } else if (!inside.length) {
          result.textContent = `${target.cidr} enthält keine Unternetze`;
          result.classList.add('bad');
          target = null;
        }
        else { result.textContent = `Neues Netz ${target.cidr} fasst ${inside.length} Unternetze zusammen`; result.classList.add('good'); }
      }
      list.replaceChildren(...kids.map(k => h('div', {
        class: `split-row pickable${target && k.n >= target.net && k.last <= target.last ? ' on' : ''}`,
        title: 'Klick: als Startnetz · Umschalt+Klick: Bereich bis hierher',
        onmousedown: e => { if (e.shiftKey) e.preventDefault(); },
        onclick: e => pick(k, e.shiftKey)
      }, badge(k), h('span', { class: 'mono' }, k.network), h('span', { class: 'muted' }, k.name))));
      requestAnimationFrame(() => list.querySelector('.split-row.on')?.scrollIntoView({ block: 'nearest' }));
    };
    startIn.addEventListener('input', paint);
    prefixSel.addEventListener('change', paint);
    const save = () => {
      if (!target) return toast('Bitte Startnetz und Maske prüfen', 'error');
      act(() => api('POST', `${API}/nets/${node.id}/merge`, { cidr: target.cidr, preserve: preserve.checked, name: name.value, status: statusSel.value }),
        'Unternetze zusammengeführt', r => { modal.close(); return { type: 'net', id: r.id }; });
    };
    const modal = openModal({
      title: `Zusammenführen in ${node.network}/${node.prefix}`, wide: true,
      body: h('div', { class: 'form-grid' },
        h('div', { class: 'form-col' },
          h('div', { class: 'ipam-two mask-right' }, field('Startnetz', startIn), field('Maske', prefixSel)), result,
          field('Name', name), field('Status', statusSel),
          h('label', { class: 'check' }, preserve, h('span', {}, 'Unternetze behalten (unter dem neuen Netz einordnen)'))),
        h('div', { class: 'form-col' },
          h('div', { class: 'section-title' }, 'Unternetze'),
          list,
          h('div', { class: 'help' }, 'Klick auf ein Netz setzt das Startnetz, Umschalt+Klick wählt den Bereich bis dorthin.')))
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, 'Zusammenführen', save)));
    paint();
  }

  // Zusammenführen vom gewählten Netz aus: eigene Unternetze oder mit den Nachbarn im übergeordneten Netz
  const mergeFrom = node => (node.children.length ? mergeDialog(node) : mergeDialog(node.parent, [node]));

  // ---------- Adressen hinzufügen (EasyIP: Add Addresses to Subnet) ----------

  function addAddressesDialog(node) {
    const { fam } = node;
    const hr = hostRange(node);
    const have = new Set(addrsIn(node).map(a => a.v));
    const small = hr.count <= BigInt(MAX_LIST);
    let mode = small && hr.count <= 1024n ? 'list' : 'range';
    const radio = (value, label, disabled) => h('label', { class: 'check' },
      h('input', { type: 'radio', name: 'addmode', value, checked: mode === value, disabled, onchange: () => { mode = value; paint(); } }), h('span', {}, label));
    const low = input(fmt(fam, hr.first), { class: 'mono' });
    const high = input(fmt(fam, hr.last), { class: 'mono' });
    const freeEdit = h('input', { type: 'checkbox', onchange: () => paint() });
    const area = h('textarea', { class: 'mono', rows: 8, placeholder: 'Eine Adresse pro Zeile' });
    const checked = new Set();
    const list = h('div', { class: 'split-list short' });
    const statusSel = selectEl(Object.entries(ADDR_STATUS), 'used');

    const paint = () => {
      low.disabled = high.disabled = mode !== 'range';
      freeEdit.disabled = mode !== 'list';
      if (mode !== 'list') { list.replaceChildren(h('div', { class: 'muted small' }, mode === 'all' ? `Trägt alle ${num(hr.count - BigInt(have.size))} noch fehlenden Adressen ein.` : 'Alle Adressen von … bis werden eingetragen.')); return; }
      if (freeEdit.checked) { list.replaceChildren(area); return; }
      const rows = [];
      for (let v = hr.first, i = 0; v <= hr.last && i < 1024; v++, i++) {
        const exists = have.has(v);
        rows.push(h('label', { class: `split-row${exists ? ' exists' : ''}` },
          h('input', { type: 'checkbox', disabled: exists, checked: exists || checked.has(v), onchange: e => { if (e.target.checked) checked.add(v); else checked.delete(v); } }),
          h('span', { class: 'mono' }, fmt(fam, v)), exists ? h('span', { class: 'muted small' }, 'vorhanden') : null));
      }
      list.replaceChildren(...rows);
    };
    const save = () => {
      let body;
      if (mode === 'all') body = { mode: 'all' };
      else if (mode === 'range') body = { mode: 'range', low: low.value, high: high.value };
      else body = { mode: 'list', list: freeEdit.checked ? area.value.split(/[\s,;]+/).filter(Boolean) : [...checked].map(v => fmt(fam, v)) };
      if (body.mode === 'list' && !body.list.length) return toast('Bitte Adressen auswählen', 'error');
      act(() => api('POST', `${API}/nets/${node.id}/addresses`, { ...body, status: statusSel.value }),
        r => `${r.created} Adressen eingetragen${r.skipped ? ` (${r.skipped} schon vorhanden)` : ''}`,
        () => { modal.close(); tab = 'addresses'; return { type: 'net', id: node.id }; });
    };
    const modal = openModal({
      title: `Adressen hinzufügen: ${node.network}/${node.prefix}`,
      body: h('div', { class: 'add-addr' },
        radio('all', 'Alle Adressen, die noch nicht eingetragen sind', !small),
        radio('range', 'Einen Bereich eintragen'),
        h('div', { class: 'ipam-two indent' }, field('Von', low), field('Bis', high)),
        h('div', { class: 'radio-line' }, radio('list', 'Einzelne Adressen', hr.count > 1024n && !small), h('label', { class: 'check' }, freeEdit, h('span', {}, 'Frei eingeben'))),
        list,
        field('Status', statusSel))
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, 'Eintragen', save)));
    paint();
  }

  // ---------- Einzelne Adresse ----------

  function addressDialog(node, addr = null, preset = '') {
    const space = node.space;
    const address = input(addr?.address || preset, { class: 'mono', disabled: !!addr, placeholder: fmt(node.fam, hostRange(node).first) });
    const hostname = input(addr?.hostname, { placeholder: 'z. B. fw01.my.home' });
    const mac = input(addr?.mac, { class: 'mono', placeholder: 'aa:bb:cc:dd:ee:ff' });
    const desc = h('textarea', { rows: 3 }, addr?.description || '');
    const status = statusSeg(addr?.status || 'used', ADDR_STATUS);
    let locPick = {};
    const locSel = locSelect(addr || { kind: 'addr', space, family: node.family, v: node.n, loc_mode: '', location_id: null }, b => { locPick = b; });
    const cfs = cfInputs(addr, 'addresses');
    const values = () => ({ hostname: hostname.value, mac: mac.value, description: desc.value, status: status.value, ...locPick, ...cfValues(cfs) });
    const save = () => act(
      () => (addr ? api('PUT', `${API}/addresses/${addr.id}`, values()) : api('POST', `${API}/addresses`, { ...values(), space_id: space.id, address: address.value })),
      addr ? 'Adresse gespeichert' : 'Adresse eingetragen',
      () => { modal.close(); tab = 'addresses'; return { type: 'net', id: node.id }; });
    const remove = async () => {
      if (!await confirmDialog({ message: `${addr.address}${addr.hostname ? ` (${addr.hostname})` : ''} aus dem Netzplan löschen?` })) return;
      act(() => api('DELETE', `${API}/addresses/${addr.id}`), 'Adresse gelöscht', () => { modal.close(); return { type: 'net', id: node.id }; });
    };
    const modal = openModal({
      title: addr ? `Adresse ${addr.address}` : 'Adresse eintragen',
      body: h('div', {}, field('Adresse', address), field('Hostname', hostname), field('MAC-Adresse', mac), field('Status', status.el), field('Beschreibung', desc),
        field('Standort', locSel, 'Für Anycast-Adressen „mehrere Standorte“ wählen.'),
        ...cfs.map(({ f, el }) => field(f.name, el)),
        addr?.origin_id ? h('p', { class: 'muted small' }, 'Von einer Integration angelegt – sobald du etwas änderst, gehört der Eintrag dir.') : null)
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' },
      footer(modal, 'Speichern', save, addr ? [h('button', { class: 'btn danger', onclick: remove }, 'Löschen')] : [])));
    for (const el of [address, hostname, mac]) el.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
    setTimeout(() => (addr ? hostname : address.value ? hostname : address).focus(), 50);
  }

  function nextFree(node) {
    const hr = hostRange(node);
    const have = new Set(addrsIn(node).map(a => a.v));
    const gw = node.gateway ? parseAddr(node.gateway)?.value : null;
    let found = null;
    for (let v = hr.first, i = 0; v <= hr.last && i < 1 << 20; v++, i++) {
      if (!have.has(v) && v !== gw) { found = v; break; }
    }
    if (found === null) return toast('Keine freie Adresse in diesem Netz', 'error');
    addressDialog(node, null, fmt(node.fam, found));
  }

  // ---------- Löschen ----------

  // EasyIP „Remove Parent Subnet“: das Netz verschwindet, seine Unternetze rücken eine Ebene nach links
  async function removeParent(node) {
    if (!await confirmDialog({ message: `${node.network}/${node.prefix}${node.name ? ` (${node.name})` : ''} entfernen? Die ${node.children.length} Unternetze rücken eine Ebene nach oben.`, confirmText: 'Entfernen' })) return;
    act(() => api('DELETE', `${API}/nets/${node.id}`), 'Netz entfernt', () => (node.parent ? { type: 'net', id: node.parent.id } : { type: 'fam', id: node.space.id, v: node.family }));
  }

  function deleteMenu(node, anchor) {
    if (node.kind === 'space') {
      return menuAt(anchor, [{
        label: `Bereich „${node.name}“ mit allen Netzen löschen`, icon: 'mdi-trash-can-outline', danger: true,
        run: async () => {
          if (await confirmDialog({ message: `Bereich „${node.name}“ mit ${node.count} Netzen und ${node.addrs.length} Adressen endgültig löschen?` })) {
            act(() => api('DELETE', `${API}/spaces/${node.id}`), 'Bereich gelöscht', () => null);
          }
        }
      }]);
    }
    if (node.kind !== 'net') return null;
    const cidr = `${node.network}/${node.prefix}`;
    const addrCount = addrsIn(node).length;
    const items = [];
    if (node.children.length) {
      items.push({
        label: 'Nur dieses Netz entfernen (Unternetze bleiben)', icon: 'mdi-arrow-collapse-up',
        run: async () => {
          if (await confirmDialog({ message: `${cidr} entfernen? Die ${node.children.length} Unternetze rücken eine Ebene nach oben.`, confirmText: 'Entfernen' })) {
            act(() => api('DELETE', `${API}/nets/${node.id}`), 'Netz entfernt', () => (node.parent ? { type: 'net', id: node.parent.id } : { type: 'fam', id: node.space.id, v: node.family }));
          }
        }
      }, {
        label: 'Nur Unternetze löschen', icon: 'mdi-delete-sweep-outline',
        run: async () => {
          if (await confirmDialog({ message: `Alle Unternetze von ${cidr} löschen? Eingetragene Adressen bleiben erhalten.` })) {
            act(() => api('DELETE', `${API}/nets/${node.id}/children`), r => `${r.deleted} Unternetze gelöscht`, { type: 'net', id: node.id });
          }
        }
      });
    }
    items.push({
      label: node.children.length || addrCount ? 'Netz mit allen Unternetzen und Adressen löschen' : 'Netz löschen', icon: 'mdi-trash-can-outline', danger: true,
      run: async () => {
        const what = [node.children.length ? `${node.children.length} Unternetze` : '', addrCount ? `${addrCount} Adressen` : ''].filter(Boolean).join(' und ');
        if (await confirmDialog({ message: `${cidr}${node.name ? ` (${node.name})` : ''}${what ? ` samt ${what}` : ''} endgültig löschen?` })) {
          act(() => api('DELETE', `${API}/nets/${node.id}?mode=all`), 'Netz gelöscht', () => (node.parent ? { type: 'net', id: node.parent.id } : { type: 'fam', id: node.space.id, v: node.family }));
        }
      }
    });
    return menuAt(anchor, items);
  }

  // ---------- Import / Export / Protokoll ----------

  function importDialog() {
    const current = resolve(sel);
    const spaceSel = selectEl(model.spaces.map(s => [String(s.id), s.name]), String((current?.kind === 'space' ? current : current?.space)?.id || model.spaces[0]?.id));
    const area = h('textarea', { class: 'mono', rows: 10, placeholder: 'Netz;Name;Beschreibung;Status;VLAN-ID …' });
    const file = h('input', {
      type: 'file', accept: '.csv,.txt,.tsv', hidden: true,
      onchange: async () => { const f = file.files[0]; if (f) area.value = await f.text(); }
    });
    const result = h('div', {});
    const save = async () => {
      if (!area.value.trim()) return toast('Bitte Daten einfügen oder Datei wählen', 'error');
      const r = await act(() => api('POST', `${API}/import`, { space_id: Number(spaceSel.value), text: area.value }),
        x => `Import: ${x.nets} neu, ${x.updated} aktualisiert${x.addresses ? `, ${x.addresses} Adressen` : ''}`, { type: 'space', id: Number(spaceSel.value) });
      if (r?.errors?.length) result.replaceChildren(h('div', { class: 'kv-error' }, r.errors.map(e => h('div', {}, e))));
      else if (r) modal.close();
    };
    const modal = openModal({
      title: 'Import (CSV)', wide: true,
      body: h('div', {},
        h('div', { class: 'ipam-two' }, field('In Bereich', spaceSel), field('Datei', h('button', { class: 'btn', onclick: () => file.click() }, 'CSV-Datei wählen …'))), file,
        field('Daten', area, 'Erste Zeile mit Spaltennamen. Erkannt werden u. a. Subnet/Netz, Subnet Mask/Maske/Präfix, Name, Comment/Beschreibung, Subnet Type/Status, VLAN ID, VLAN Name, Standort/Interface, Gateway – also auch der CSV-Export aus EasyIP. Adresslisten: IP Address, Hostname, MAC. Vorhandene Netze werden aktualisiert.'),
        result)
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, 'Importieren', save)));
  }

  async function logDialog() {
    let rows;
    try { rows = await api('GET', `${API}/log?limit=300`); } catch (err) { return toast(err.message, 'error'); }
    openModal({
      title: 'Protokoll', wide: true,
      body: rows.length
        ? h('div', { class: 'ipam-table-wrap tall' }, h('table', { class: 'ipam-table' },
          h('thead', {}, h('tr', {}, ['Zeit', 'Aktion', 'Details'].map(t => h('th', {}, t)))),
          h('tbody', {}, rows.map(r => h('tr', {},
            h('td', { class: 'muted nowrap' }, new Date(r.at).toLocaleString('de-AT', { dateStyle: 'short', timeStyle: 'medium' })),
            h('td', {}, r.action), h('td', { class: 'mono' }, r.detail))))))
        : h('div', { class: 'muted' }, 'Noch keine Einträge.')
    });
  }

  // ---------- Tastatur / Schließen ----------

  const onKey = e => {
    if (e.key === 'F1') { e.preventDefault(); if (!document.getElementById('modals')?.children.length) showHelp(); return; }
    if (document.getElementById('modals')?.children.length) return;
    if (e.key === 'Escape') {
      if (menu) { closeMenu(); return; }
      close();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); searchInput.focus(); searchInput.select(); return; }
    const typingText = ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) && e.target.type !== 'checkbox';
    if ((e.ctrlKey || e.metaKey) && !typingText) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); if (model?.history?.undo) undo(); return; }
      if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); if (model?.history?.redo) redo(); return; }
    }
    // Strg+C / Strg+V in der Netz-Tabelle (nicht in Eingabefeldern)
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) && e.target.type !== 'checkbox';
    if ((e.ctrlKey || e.metaKey) && !typing && tableCtx && !e.defaultPrevented && !tree.contains(e.target) && !window.getSelection()?.toString()) {
      const key = e.key.toLowerCase();
      if (key === 'c') {
        const item = tableCtx.list.find(x => x.id === tableCtx.active);
        if (item) { e.preventDefault(); copyAttrs(item, tableCtx.kind); }
      } else if (key === 'v') {
        e.preventDefault();
        pasteDialog(tableCtx.kind, pasteTargets());
      }
    }
  };
  const onDown = e => { if (menu && !menu.contains(e.target)) closeMenu(); };
  document.addEventListener('keydown', onKey);
  document.addEventListener('mousedown', onDown, true);

  function close() {
    closeMenu();
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('mousedown', onDown, true);
    overlay.classList.remove('show');
    setTimeout(() => overlay.remove(), 200);
    instance = null;
  }

  reload().then(() => { if (query) search(query); tree.focus(); });
  return { search, close };
}
