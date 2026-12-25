// Netzplan (IPAM) – eigenständiges Oberflächen-Modul.
// Der Gastgeber (Leitstand) übergibt nur eine schmale Schnittstelle "host":
//   { h, api, toast, openModal, confirmDialog, icon, svgIcon, copyText }
// damit Fenster, Bestätigungen und Icons überall gleich aussehen. Rechnen: ../ipcore.js
import {
  FAM, parseAddr, parseCidr, fmt, fmtV4, maskOf, allOnes, lastOf, rangeToCidrs, num, big, cidrText, rangeLabel, setNumberLocale
} from '../ipcore.js';
import { createRegistryUI } from './registry-ui.js';
import { openHelp } from './help.js';
import { setLeitstandTz, setScope, tzMode, setTzMode, zAbbr, zCity, siteTz, browserTz, tzScope, zf, onTzChange, zName } from './tz.js';
import { t, lang, setLang, locale, LANGS } from './i18n.js';
import { tipScale, setTipScale } from '../tooltip.js';
import { fqdnOf as dnsFqdn, cleanHost as dnsCleanHost, aliasList as dnsAliasList, normDomain as dnsNormDomain, normAliases as dnsNormAliases, NO_DNS } from './dnsname.js';

const API = '/api/ipam';
// Einträge aus Verlauf/Protokoll kommen vom Server als „Aktion: Detail“ – beide Teile übersetzen, soweit bekannt
// MAC in beliebiger Schreibweise: aa:bb:cc…, aa-bb-cc…, aabb.cc00.1122 (Cisco) oder ohne Trennzeichen
const macHexOf = v => String(v || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
// Sieht die Eingabe wie (ein Teil) einer MAC aus? Dann die reinen Hex-Stellen, sonst null
function macQuery(q) {
  const s = String(q || '').trim();
  // mit Trennzeichen (auch angefangen, z. B. „aa:bb:c“) ab 4 Hex-Stellen, ohne Trennzeichen ab 6
  if (/^[0-9a-f]{1,4}([:\-.\s][0-9a-f]{1,4})+$/i.test(s) && macHexOf(s).length >= 4 && macHexOf(s).length <= 12) return macHexOf(s);
  if (/^[0-9a-f]{6,12}$/i.test(s)) return macHexOf(s);
  return null;
}

const trLabel = label => {
  if (!label) return label;
  const i = label.indexOf(': ');
  return i > 0 ? `${t(label.slice(0, i))}: ${t(label.slice(i + 2))}` : t(label);
};
// Anzeigenamen der Status – als Getter, damit sie der gewählten Sprache folgen
const NET_STATUS = { get free() { return t('Frei'); }, get planned() { return t('Geplant'); }, get reserved() { return t('Reserviert'); }, get assigned() { return t('Zugewiesen'); } };
const ADDR_STATUS = { get used() { return t('Belegt'); }, dhcp: 'DHCP', get reserved() { return t('Reserviert'); }, get free() { return t('Frei'); } };
const REG_STATUS = { get active() { return t('Aktiv'); }, get planned() { return t('Geplant'); }, get reserved() { return t('Reserviert'); }, get deprecated() { return t('Ausgemustert'); } };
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
  // Erst zeigen, wenn das Stylesheet geladen ist – sonst blitzt beim ersten Öffnen die ungestaltete Ansicht auf
  if (!cssReady) {
    let link = document.getElementById('ipam-css');
    if (!link) {
      link = Object.assign(document.createElement('link'), { id: 'ipam-css', rel: 'stylesheet', href: new URL('./ipam.css', import.meta.url).href });
      document.head.append(link);
    }
    cssReady = new Promise(res => {
      if (link.sheet) return res();
      link.addEventListener('load', () => res(), { once: true });
      link.addEventListener('error', () => res(), { once: true });
      setTimeout(res, 4000);
    });
  }
  if (opening) return opening;
  document.body.classList.add('ipam-opening');
  opening = cssReady.then(() => {
    opening = null;
    document.body.classList.remove('ipam-opening');
    if (instance) { if (opts.query) instance.search(opts.query); return instance; }
    setNumberLocale(locale());
    instance = createView(host, opts);
    return instance;
  });
  return opening;
}
let cssReady = null;
let opening = null;

// ====================================================================
// Datenmodell: Baum aus dem Enthaltensein der Netze
// ====================================================================

const contains = (a, value) => value >= a.n && value <= a.last;

// Private Adressbereiche (RFC 1918, Shared/CGNAT, Link-Local, Loopback; IPv6: ULA, Link-Local)
const PRIVATE_RANGES = {
  4: [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10], ['169.254.0.0', 16], ['127.0.0.0', 8]],
  6: [['fc00::', 7], ['fe80::', 10]]
};
const privRanges = {};
function isPrivateNet(net) {
  const v = net.family;
  if (!privRanges[v]) {
    privRanges[v] = PRIVATE_RANGES[v].map(([a, p]) => { const n = parseAddr(a).value; return { n, last: lastOf(FAM[v], n, p) }; });
  }
  return privRanges[v].some(r => net.n >= r.n && net.last <= r.last);
}
// Getrennte Bäume je Bereich: Wurzelnetz entscheidet (der ganze Ast bleibt zusammen)
let v6Shown = () => true;
const famLabel = fam => (fam.scope && fam.v === 4 && !v6Shown() ? (fam.scope === 'p' ? t('Privat') : t('Öffentlich'))
  : fam.scope === 'p' ? t('IPv{0} · privat', fam.v) : fam.scope === 'o' ? t('IPv{0} · öffentlich', fam.v) : t('IPv{0}', fam.v));
const rootOf = net => { let r = net; while (r.parent) r = r.parent; return r; };
const famScopeOf = net => (net.space?.split_private ? (isPrivateNet(rootOf(net)) ? 'p' : 'o') : '');
const famKeyOf = net => `f${net.space.id}-${net.family}${famScopeOf(net)}`;
function famNode(space, v, scope = '') {
  const sc = space.split_private ? scope : '';
  const roots = space.roots[v];
  const children = sc === 'p' ? roots.filter(isPrivateNet) : sc === 'o' ? roots.filter(r => !isPrivateNet(r)) : roots;
  return { kind: 'fam', space, v, scope: sc, key: `f${space.id}-${v}${sc}`, children };
}

function build(data) {
  const spaces = data.spaces.map(s => ({ ...s, kind: 'space', key: `s${s.id}`, roots: { 4: [], 6: [] }, addrs: [], count: 0 }));
  const spaceById = new Map(spaces.map(s => [s.id, s]));
  // Mandanten gruppieren Bereiche
  const tenants = (data.tenants || []).map(x => ({ ...x, kind: 'tenant', key: `t${x.id}`, spaces: [] }));
  const tenantById = new Map(tenants.map(x => [x.id, x]));
  for (const sp of spaces) { sp.tenant = tenantById.get(sp.tenant_id) || null; sp.tenant?.spaces.push(sp); }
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
  const zones = new Map((data.zones || []).map(x => [x.id, { ...x }]));
  const seen = new Map((data.seen || []).map(x => [`${x.space_id}:${x.family}:${x.address}`, x]));
  CTX = {
    spaces, spaceById, nets, addrs, vlans, vlanGroups: data.vlan_groups || [], asns, asnLinks: data.asn_links || [], adSites,
    locations, locLinks, vrfs, zones, tenants, tenantById, customFields: data.custom_fields || [], seen, integrationNames: data.integrationNames || {},
    devices: data.devices || [], deviceById: new Map((data.devices || []).map(d => [d.id, d]))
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
    return { pct, text: t('{0} % aufgeteilt', pct.toLocaleString(locale())), detail: t('{0} Unternetze, {1} zugewiesen', node.children.length, assigned) };
  }
  const used = BigInt(addrsIn(node).filter(a => a.status !== 'free').length);
  const hosts = hostRange(node).count;
  const pct = hosts > 0n ? Number((used * 1000n) / hosts) / 10 : 0;
  return { pct, text: `${num(used)} / ${big(hosts)}`, detail: t('{0} von {1} Adressen eingetragen', num(used), big(hosts)) };
}

const netCount = n => (n === 1 ? t('1 Netz') : t('{0} Netze', n));

const hex = (fam, n) => n.toString(16).toUpperCase().padStart(fam.bits / 4, '0');

// ====================================================================
// Oberfläche
// ====================================================================

function createView(host, opts) {
  const { h, toast, openModal, confirmDialog, icon, svgIcon, copyText } = host;
  // Ladebalken oben: sichtbar, solange eine Anfrage oder ein nachgeladener Bereich länger als einen Moment braucht
  let pending = 0;
  let loadTimer = null;
  const loadBar = h('div', { class: 'ipam-loadbar' });
  const busyOn = () => { if (pending++ === 0) loadTimer = setTimeout(() => loadBar.classList.add('on'), 150); };
  const busyOff = () => { if (--pending <= 0) { pending = 0; clearTimeout(loadTimer); loadBar.classList.remove('on'); } };
  const track = pr => { busyOn(); return Promise.resolve(pr).finally(busyOff); };
  const api = (...a) => track(host.api(...a));
  const saved = (() => { try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { return {}; } })();
  const expanded = new Set(saved.expanded || []);
  let firstLoad = !saved.expanded;
  let sel = saved.sel || null;
  let model = null;
  // Mandanten-Ansicht: '' = alle, sonst ID – zeigt nur dessen Bereiche und dessen bzw. gemeinsame Einträge
  const TENANT_VIEW_KEY = 'leitstand.ipam.tenant';
  let tenantView = (() => { try { return localStorage.getItem(TENANT_VIEW_KEY) || ''; } catch { return ''; } })();
  // Der Server beschränkt alle Daten auf den gewählten Mandanten (Cookie – gilt auch für Downloads und Links).
  // Wechsel = neu laden, damit alle Bereiche (Probes, Monitoring, DNS, Pläne …) nur noch dessen Inhalte haben.
  const tenantCookie = id => { document.cookie = `ipam_tenant=${id || ''}; path=/; SameSite=Strict${id ? '' : '; max-age=0'}`; };
  tenantCookie(tenantView);
  const setTenantView = id => {
    id = String(id || '');
    if (id === tenantView) return;
    try { localStorage.setItem(TENANT_VIEW_KEY, id); } catch { /* egal */ }
    tenantCookie(id);
    reopen();
  };
  const viewTenantId = () => (tenantView ? Number(tenantView) : null);
  // Gemeinsame Einträge (ohne Mandant) sind immer sichtbar
  const isAutark = tid => !!(tid && model?.tenantById.get(tid)?.autark);
  // Autarke Mandanten sehen keine globalen Einträge
  const visibleTenant = tid => !tenantView || ((tid === null || tid === undefined) ? !isAutark(Number(tenantView)) : tid === Number(tenantView));
  // offene DNS-Abweichungen in Zonen, die zur Mandantenauswahl oben passen
  const dnsOpenShown = () => Object.entries(model?.dnsOpenZones || {}).filter(([z]) => visibleTenant(model.dnsZoneTenant?.[z] ?? null)).reduce((n, [, c]) => n + c, 0);
  const spaceVisible = sp => !!sp && (!tenantView || sp.is_template || sp.tenant_id === Number(tenantView));
  // Mandant, dessen Einträge ein Bereich/Netz/Adresse verwenden darf (undefined = keine Einschränkung, z. B. Vorlagen)
  const holderOf = node => {
    if (!node) return null;
    const sp = node.kind === 'space' ? node : node.space;
    if (sp?.is_template) return undefined;
    return sp ? sp.tenant_id ?? null : null;
  };
  // Rechte des Benutzers (vom Server; ohne Angabe = alles). Der Server prüft ohnehin jede Änderung –
  // die Oberfläche blendet nur aus, was ohnehin abgelehnt würde.
  const acc = () => model?.access || { superuser: true, global: 'rw', tenants: {} };
  const canWriteT = tid => acc().superuser || ((tid === null || tid === undefined) ? acc().global === 'rw' : ['rw', 'admin'].includes(acc().tenants[tid]));
  const canAdminT = tid => acc().superuser || ((tid === null || tid === undefined) ? acc().global === 'rw' : acc().tenants[tid] === 'admin');
  // Mandant, in dessen Rechten ein Knoten liegt (Vorlagen: Mandant der Vorlage)
  const scopeTenantOf = node => {
    if (!node) return null;
    if (node.kind === 'tenant') return node.id;
    const sp = node.kind === 'space' ? node : node.space;
    if (!sp?.is_template) return sp?.tenant_id ?? null;
    let root = node.kind === 'net' ? node : null;
    while (root?.parent) root = root.parent;
    return root?.tenant_id ?? null;
  };
  // Bereich mit eigenem Recht (Überschreibung) vor dem geerbten Mandanten-Recht – wie auf dem Server
  const spaceOverride = sp => (sp && !sp.is_template && !acc().superuser ? acc().spaces?.[sp.id] : null);
  const writable = node => {
    if (node?.kind !== 'tenant') {
      const sp = node?.kind === 'space' ? node : node?.space;
      const o = spaceOverride(sp);
      if (o) return o === 'rw' || o === 'admin';
    }
    return canWriteT(scopeTenantOf(node));
  };
  const viewWritable = () => canWriteT(tenantView ? Number(tenantView) : null);
  const fits = (holder, tid) => holder === undefined || ((tid === null || tid === undefined) ? !isAutark(holder) : tid === holder);
  const tenantNameOf = tid => (tid ? model.tenantById.get(tid)?.name || '?' : '');
  const tenantOptions = () => [['', t('Global (alle Mandanten)')], ...model.tenants.map(x => [String(x.id), x.autark ? t('{0} (autark)', x.name) : x.name])];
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
    placeholder: t('Suchen (Enter): Adresse, Netz, Name, VLAN …')
  });
  const clearBtn = h('button', { class: 'icon-btn ipam-clear', title: t('Suche leeren'), onclick: () => search('') }, svgIcon('close'));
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
    guidesBtn.title = guides ? t('Leitlinien im Baum ausblenden') : t('Leitlinien im Baum einblenden (zeigen, wo ein Netzbereich beginnt und endet)');
  };
  paintGuides();
  const toolbar = h('div', { class: 'ipam-toolbar' });
  const detail = h('div', { class: 'ipam-detail' });
  // Ansichten des Netzplans: Netze (Baum) und die Verwaltungen
  const MODES = [['nets', 'IPAM'], ['devices', t('CMDB')], ['dhcp', 'DHCP'], ['dns', 'DNS'], ['devmon', t('Geräte-Monitoring')], ['probes', t('Probes')], ['diagrams', t('Diagramme')], ['racks', t('Racks')], ['locations', t('Standorte')], ['vlans', t('VLANs')], ['asns', t('ASNs')], ['sites', t('AD-Sites')], ['vrfs', t('VRFs')],
    ['zones', t('Zonen')], ['fields', t('Attribute')], ['sync', t('Abgleich')], ['xfer', t('Import / Export')], ['care', t('Datenpflege')], ['backup', t('Sichern und Verlauf')], ['settings', t('Einstellungen')], ['iam', t('IAM')]];
  // frühere Ansichten: „Verwaltung“ heißt jetzt IAM, „Daten“ ist auf eigene Reiter verteilt
  let mode = saved.mode === 'admin' ? 'iam' : saved.mode === 'data' ? 'xfer' : MODES.some(([id]) => id === saved.mode) ? saved.mode : 'nets';
  // Bereiche oben (Ebene 1), darunter die Ansichten des aktiven Bereichs (Ebene 2); Abgleich rechts abgesetzt
  const AREAS = [
    { id: 'ipam', label: 'IPAM', icon: 'mdi-sitemap-outline', modes: ['nets', 'vlans', 'vrfs', 'asns', 'zones', 'sites'] },
    { id: 'dhcp', label: 'DHCP', icon: 'mdi-swap-horizontal', modes: ['dhcp'] },
    { id: 'dns', label: 'DNS', icon: 'mdi-web', modes: ['dns'] },
    { sep: true },
    { id: 'infra', label: t('Infrastruktur'), icon: 'mdi-office-building-outline', modes: ['locations', 'racks', 'devices'] },
    { id: 'mon', label: t('Monitoring'), icon: 'mdi-pulse', modes: ['devmon', 'probes'] },
    { sep: true },
    { id: 'plans', label: t('Pläne'), icon: 'mdi-vector-polyline', modes: ['diagrams'] }
  ];
  const SUB_LABEL = { nets: t('Netze'), devmon: t('Geräte'), probes: t('Probes (synthetisch)') };
  const modeLabel = id => SUB_LABEL[id] || MODES.find(([m]) => m === id)?.[1] || id;
  // Verwaltung (rechts oben): Daten (Import, Export, Pflege, Einstellungen), IAM (Mandanten, Benutzer, Rechte), Attribute
  const ADMIN_AREA = { id: 'adm', label: t('Verwaltung'), icon: 'mdi-shield-account-outline', modes: ['iam', 'xfer', 'care', 'fields', 'backup', 'settings'] };
  const areaOf = m => AREAS.find(a => a.modes?.includes(m)) || (ADMIN_AREA.modes.includes(m) ? ADMIN_AREA : null);
  // zuletzt benutzte Ansicht je Bereich
  const AREA_KEY = 'leitstand.ipam.area';
  let lastByArea = (() => { try { return JSON.parse(localStorage.getItem(AREA_KEY) || '{}') || {}; } catch { return {}; } })();
  const openArea = a => setMode(a.modes.includes(lastByArea[a.id]) ? lastByArea[a.id] : a.modes[0]);
  const modeSeg = h('div', { class: 'seg ipam-modes ipam-areas' });
  let isNarrow = false;
  const syncBtn = h('button', { class: 'ipam-syncbtn' });
  const adminBtn = h('button', { class: 'ipam-syncbtn ipam-adminbtn' });
  const subBar = h('div', { class: 'ipam-sub' });
  const tenantPick = h('select', {
    class: 'tenant-pick', title: t('Global zeigt alles. Ein Mandant zeigt nur seine Bereiche und Einträge – plus die globalen (mit „global“ markiert).'),
    onchange: e => setTenantView(e.target.value)
  });
  // Kontext oben links: Global oder ein Mandant (farbig), autarke mit Marke
  const scopeBadge = h('span', { class: 'scope-badge' });
  // links oben nur die Info (wo bin ich); gewechselt wird rechts oben, verwaltet in „Verwaltung“
  const scopeName = h('span', { class: 'scope-name' });
  const scopeBox = h('div', { class: 'scope-box info', title: t('Aktueller Mandant – wechseln rechts oben, verwalten unter „Verwaltung“') }, icon('mdi-domain', 'Mandant', 'sm'), scopeName, scopeBadge);
  const tenantSwitch = h('label', { class: 'tenant-switch', title: t('Mandant wechseln – gilt für das ganze Tool') }, icon('mdi-swap-horizontal', '', 'sm'), tenantPick);
  // Angemeldeter Benutzer oben rechts: Name, Rechte, Mandant wechseln, Rolle testen, Abmelden
  const userBtn = h('button', { class: 'ipam-userbtn' });
  const viewBanner = h('div', { class: 'ipam-viewas', hidden: true });
  let meInfo = null;
  const loadMe = () => host.api('GET', '/api/auth/me').then(r => { meInfo = r.me; paintUser(); }).catch(() => {});
  const roleSummary = () => {
    const a = acc();
    if (a.viewAs) return t('Ansicht als {0}', a.viewAs.label);
    if (a.superuser) return t('Superuser');
    const ts = Object.entries(a.tenants || {});
    if (a.global === 'rw') return t('Global: schreiben');
    if (ts.length === 1) return `${model?.tenantById?.get(Number(ts[0][0]))?.name || '?'}: ${{ ro: t('lesen'), rw: t('schreiben'), admin: t('Admin') }[ts[0][1]]}`;
    if (ts.length) return t('{0} Mandanten', ts.length);
    return t('nur lesen');
  };
  function paintUser() {
    const a = acc();
    const name = meInfo?.displayName || a.user || t('angemeldet');
    userBtn.className = `ipam-userbtn${a.viewAs ? ' viewas' : ''}`;
    userBtn.title = t('Angemeldet als {0} – Rechte, Mandant, Abmelden', meInfo?.username || a.user || '');
    userBtn.replaceChildren(icon(a.viewAs ? 'mdi-account-eye-outline' : 'mdi-account-circle-outline', '', 'sm'), h('span', { class: 'ub-t' }, h('span', { class: 'ub-n' }, name), h('span', { class: 'ub-r' }, roleSummary())));
    userBtn.onclick = () => { const r = userBtn.getBoundingClientRect(); showMenu(Math.max(8, r.right - 280), r.bottom + 4, userMenu()); };
    viewBanner.hidden = !a.viewAs;
    if (a.viewAs) viewBanner.replaceChildren(icon('mdi-account-eye-outline', '', 'sm'),
      h('span', {}, t('Ansicht als „{0}“ – du siehst und änderst mit genau diesen Rechten. Deine eigenen Rechte gelten wieder, sobald du die Ansicht beendest.', a.viewAs.label)),
      h('button', { class: 'btn small-btn', onclick: () => endViewAs() }, t('Ansicht beenden')));
  }
  function userMenu() {
    const a = acc();
    const list = model?.viewTenants || model?.tenants || [];
    return [
      { label: t('Meine Rechte …'), icon: 'mdi-shield-key-outline', run: () => myRightsDialog() },
      list.length ? { sep: true } : null,
      ...(list.length ? [['', t('Global (alles)')], ...list.map(x => [String(x.id), x.name])].map(([id, n]) => ({ label: n, icon: tenantView === id ? 'mdi-radiobox-marked' : 'mdi-radiobox-blank', run: () => setTenantView(id) })) : []),
      { sep: true },
      a.viewAs ? { label: t('Ansicht beenden'), icon: 'mdi-account-arrow-left-outline', run: () => endViewAs() } : null,
      !a.viewAs && meInfo?.canViewAs ? { label: t('Ansicht als Benutzer oder Rolle …'), icon: 'mdi-account-eye-outline', run: () => { try { localStorage.setItem('leitstand.ipam.iam.tab', 'users'); } catch { /* egal */ } setMode('iam'); } } : null,
      meInfo?.canManage ? { label: t('Benutzer und Rechte …'), icon: 'mdi-account-key-outline', run: () => setMode('iam') } : null,
      { label: t('Abmelden'), icon: 'mdi-logout', run: async () => { try { await host.api('POST', '/api/auth/logout'); } catch { /* egal */ } location.reload(); } }
    ].filter(Boolean);
  }
  function myRightsDialog() {
    const a = acc();
    const R = { ro: t('Lesen'), rw: t('Lesen + Schreiben'), admin: t('Admin'), none: t('kein Zugriff') };
    const rows = a.superuser ? [[t('Alles'), t('Superuser')]] : [
      [t('Netzplan global'), a.global === 'rw' ? R.rw : a.global ? R.ro : '–'],
      ...Object.entries(a.tenants || {}).map(([id, r]) => [`${t('Mandant')} ${model?.tenantById?.get(Number(id))?.name || id}`, R[r] || r]),
      ...Object.entries(a.spaces || {}).map(([id, r]) => [`${t('Bereich')} ${model?.spaceById?.get(Number(id))?.name || id}`, `${R[r] || r} (${t('überschreibt')})`])];
    openModal({ title: t('Meine Rechte'), body: h('div', {},
      h('p', {}, meInfo ? `${meInfo.displayName} (${meInfo.username}${meInfo.source === 'entra' ? ' · Entra ID' : ''})` : a.user),
      a.viewAs ? h('p', { class: 'warn-text' }, t('Gerade aktiv: Ansicht als „{0}“.', a.viewAs.label)) : null,
      h('table', { class: 'ipam-table' }, h('tbody', {}, rows.map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, h('strong', {}, v)))))),
      h('p', { class: 'muted small' }, t('Vererbung: Netzplan global → Mandant → Bereich. Ein Eintrag bei einem Bereich überschreibt das Geerbte.'))) });
  }
  const reopen = () => { try { sessionStorage.setItem('leitstand.reopen', 'ipam'); } catch { /* egal */ } location.reload(); };
  async function viewAs(spec) {
    try { await host.api('POST', '/api/auth/view-as', spec); reopen(); } catch (err) { toast(err.message, 'error'); }
  }
  async function endViewAs() {
    try { await host.api('DELETE', '/api/auth/view-as'); reopen(); } catch (err) { toast(err.message, 'error'); }
  }
  let accessUI = null;
  const getAccessUI = () => accessUI || (accessUI = track(import('./access-ui.js')).then(m => m.createAccessUI({
    h, api: host.api, toast, openModal, confirmDialog, icon, field, input, selectEl, footer, ago,
    viewAs: spec => viewAs(spec),
    openAdvanced: () => import('../iam/iam-ui.js').then(m => m.openIamAdmin({ h, api: host.api, toast, openModal, confirmDialog, svgIcon, copyText, me: meInfo, scope: 'ipam', logout: () => location.reload(), reload: () => accessUI?.then(u => u.render(document.querySelector('.iam-box'))) }, 'entra'))
  })));

  function paintTenantPick() {
    paintUser();
    const list = model?.viewTenants || model?.tenants || [];
    scopeBox.hidden = !list.length;
    tenantSwitch.hidden = !list.length;
    const cur = tenantView ? list.find(x => String(x.id) === tenantView) : null;
    scopeName.textContent = cur ? cur.name : t('Global');
    scopeBox.classList.toggle('tenant', !!cur);
    scopeBadge.textContent = (cur ? (cur.autark ? t('autark') : t('+ global')) : t('alles')) + (viewWritable() ? '' : ` · ${t('nur Lesen')}`);
    overlay.classList.toggle('readonly', !viewWritable());
    scopeBadge.title = cur ? (cur.autark ? t('Autark: nur eigene Einträge, keine globalen') : t('Eigene Einträge und globale')) : t('Alle Mandanten und alle globalen Einträge');
    // gewählter Mandant nicht (mehr) erlaubt: zurück zu Global
    if (tenantView && !(model?.viewTenants || list).some(x => String(x.id) === tenantView)) { setTenantView(''); return; }
    // Global = alles (auch Einträge ohne Mandant); darunter die Mandanten
    tenantPick.replaceChildren(h('option', { value: '' }, t('Global')),
      h('optgroup', { label: t('Mandanten') }, list.map(x => h('option', { value: String(x.id) }, x.name))));
    tenantPick.title = t('Global zeigt alles. Ein Mandant zeigt nur seine Bereiche und Einträge – plus die globalen (mit „global“ markiert).');
    tenantPick.value = tenantView;
    tenantPick.classList.toggle('on', !!tenantView);
  }
  const nodeVisible = node => (node.kind === 'tenant' ? !tenantView || node.id === Number(tenantView) : spaceVisible(node.kind === 'space' ? node : node.space));
  const firstVisibleSel = () => {
    const sp = model.spaces.find(x => spaceVisible(x) && !x.is_template) || model.spaces.find(spaceVisible);
    return sp ? { type: 'space', id: sp.id } : null;
  };
  // Trennleiste zwischen Baum und Ansicht: ziehen ändert die Breite (gemerkt), Doppelklick passt sie an den Baum an
  const SIDE_KEY = 'leitstand.ipam.sidew';
  const splitter = h('div', { class: 'ipam-splitter', title: t('Ziehen: Breite ändern · Doppelklick: an den Inhalt anpassen'), role: 'separator', 'aria-orientation': 'vertical' });
  const setSideW = w => {
    const max = Math.max(320, (mainNetsEl()?.clientWidth || window.innerWidth) * 0.7);
    const v = Math.round(Math.min(max, Math.max(240, w)));
    overlay.style.setProperty('--side-w', `${v}px`);
    return v;
  };
  const mainNetsEl = () => splitter.parentElement;
  splitter.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    const side = splitter.previousElementSibling;
    const startX = e.clientX;
    const startW = side.getBoundingClientRect().width;
    splitter.setPointerCapture(e.pointerId);
    splitter.classList.add('drag');
    const mv = ev => setSideW(startW + ev.clientX - startX);
    const up = () => {
      splitter.removeEventListener('pointermove', mv);
      splitter.classList.remove('drag');
      try { localStorage.setItem(SIDE_KEY, String(Math.round(side.getBoundingClientRect().width))); } catch { /* egal */ }
      fitToolbar();
    };
    splitter.addEventListener('pointermove', mv);
    splitter.addEventListener('pointerup', up, { once: true });
  });
  // Doppelklick: so breit, dass die sichtbaren Zeilen im Baum ganz lesbar sind
  splitter.addEventListener('dblclick', () => {
    const side = splitter.previousElementSibling;
    tree.classList.add('measure');
    const need = Math.max(...[...tree.querySelectorAll('.ipam-row')].map(r => r.scrollWidth), 0);
    tree.classList.remove('measure');
    const zoomL = Number(loadPref(ZOOM_L_KEY, '100')) / 100;
    const w = setSideW(need * zoomL + (side.getBoundingClientRect().width - tree.clientWidth * zoomL) + 4);
    try { localStorage.setItem(SIDE_KEY, String(w)); } catch { /* egal */ }
  });
  const mainNets = h('div', { class: 'ipam-main' },
    h('div', { class: 'ipam-side' }, h('div', { class: 'ipam-search-wrap' }, h('div', { class: 'search-line' }, h('div', { class: 'search-box' }, searchInput, clearBtn), guidesBtn), searchInfo), tree),
    splitter, detail);
  const mainOther = h('div', { class: 'ipam-main other' });
  // Jeder nachgeladene Bereich (DNS, DHCP, Probes …) zeichnet in einen eigenen Behälter. Beim Wechsel wird nur der
  // Behälter getauscht: Antworten, die für den vorigen Bereich noch unterwegs sind, landen dann ins Leere statt
  // über dem neuen Bereich.
  const modeRoots = {};
  const modeRoot = (m, getUI) => {
    const r = modeRoots[m] || (modeRoots[m] = h('div', { class: 'ipam-mode-root' }));
    if (!r.childElementCount) r.append(h('div', { class: 'ipam-empty muted' }, t('Lade …')));
    if (mainOther.firstChild !== r || mainOther.childElementCount !== 1) mainOther.replaceChildren(r);
    getUI().then(ui => { if (mode === m && mainOther.firstChild === r) ui.render(r); });
  };
  // Inventar: verknüpfte Geräte, die die Quelle seit 7 Tagen nicht mehr meldet (gleiche Regel wie im Inventar)
  const invMissing = () => (model?.devices || []).filter(d => spaceVisible(model.spaceById.get(d.space_id)) && (d.lifecycle || 'active') === 'active' && d.mon_seen && Date.now() - Date.parse(d.mon_seen) > 7 * 864e5).length;
  function paintModes() {
    paintTenantPick();
    const cur = areaOf(mode);
    const narrow = isNarrow;
    const badge = a => a.id === 'dhcp' && model?.dhcpOpen ? h('span', { class: 'mode-badge', title: t('{0} offene Abweichungen zwischen Netzplan und DHCP-Server', model.dhcpOpen) }, String(model.dhcpOpen))
      : a.id === 'dns' && dnsOpenShown() ? h('span', { class: 'mode-badge', title: t('{0} offene Abweichungen zwischen Netzplan und DNS-Server', dnsOpenShown()) }, String(dnsOpenShown()))
      : a.id === 'infra' && invMissing() ? h('span', { class: 'mode-badge', title: t('{0} Geräte in der CMDB werden nicht mehr gemeldet – bitte entscheiden', invMissing()) }, String(invMissing())) : null;
    let n = 0;
    modeSeg.replaceChildren(...AREAS.map(a => {
      if (a.sep) return h('span', { class: 'seg-sep' });
      n += 1;
      const multi = a.modes.length > 1;
      return h('button', {
        class: a === cur ? 'on' : '', title: `${a.label}${multi ? ` – ${a.modes.map(modeLabel).join(', ')}` : ''} (Alt+${n})`,
        onclick: ev => {
          // schmal: Unteransichten als Aufklappmenü am Bereich
          if (narrow && multi) { const r = ev.currentTarget.getBoundingClientRect(); showMenu(r.left, r.bottom + 4, a.modes.map(m => ({ label: modeLabel(m), icon: m === mode ? 'mdi-radiobox-marked' : 'mdi-radiobox-blank', run: () => setMode(m) }))); return; }
          openArea(a);
        }
      }, icon(a.icon, '', 'sm'), h('span', { class: 'area-l' }, a.label), narrow && multi ? h('span', { class: 'area-dd' }, '▾') : null, badge(a));
    }));
    syncBtn.className = `ipam-syncbtn${mode === 'sync' ? ' on' : ''}`;
    syncBtn.title = `${t('Abgleich')} – ${t('betrifft IPAM, DHCP, DNS, Geräte und Standorte')} (Alt+${n + 1})`;
    syncBtn.onclick = () => setMode('sync');
    syncBtn.replaceChildren(...[icon('mdi-sync', '', 'sm'), h('span', { class: 'area-l' }, t('Abgleich')), syncOpen ? h('span', { class: 'mode-badge', title: t('Offene Abweichungen') }, String(syncOpen)) : null].filter(Boolean));
    adminBtn.className = `ipam-syncbtn ipam-adminbtn${cur === ADMIN_AREA ? ' on' : ''}`;
    adminBtn.title = `${t('Verwaltung – IAM (Mandanten, Benutzer, Rechte), Daten und Attribute')} (Alt+${n + 2})`;
    adminBtn.onclick = () => openArea(ADMIN_AREA);
    adminBtn.replaceChildren(icon('mdi-shield-account-outline', '', 'sm'), h('span', { class: 'area-l' }, t('Verwaltung')));
    // Unterleiste: Ansichten des aktiven Bereichs (nur wenn es mehrere gibt und es breit genug ist)
    const showSub = cur && cur.modes.length > 1 && !narrow;
    subBar.hidden = !showSub;
    if (!showSub) subBar.replaceChildren();
    else subBar.replaceChildren(...cur.modes.map(m => h('button', { class: m === mode ? 'on' : '', onclick: () => setMode(m) }, modeLabel(m))),
      h('span', { class: 'tb-space' }), h('button', { class: 'ipam-jump', title: t('Schnellsprung (Strg+K)'), onclick: () => quickJump() }, icon('mdi-magnify', '', 'sm'), h('span', {}, t('Springen …')), h('kbd', {}, t('Strg K'))));
    mainNets.hidden = mode !== 'nets';
    mainOther.hidden = mode === 'nets';
  }
  function setMode(next) {
    mode = next;
    const a = areaOf(next);
    if (a) { lastByArea[a.id] = next; try { localStorage.setItem(AREA_KEY, JSON.stringify(lastByArea)); } catch { /* egal */ } }
    persist();
    render();
  }
  // Schnellsprung (Strg+K): Netze, Geräte, Standorte, VLANs, Racks und Ansichten – Name tippen, Enter
  let racksCache = null;
  async function quickJump() {
    if (document.getElementById('modals')?.children.length) return;
    const q = h('input', { class: 'qj-input', placeholder: t('Netz, Gerät, Standort, VLAN, Rack oder Ansicht …') });
    const list = h('div', { class: 'qj-list' });
    let items = [], act = 0;
    const base = () => {
      const out = [];
      for (const a of AREAS.filter(x => !x.sep)) for (const m of a.modes) out.push({ kind: t('Ansicht'), icon: a.icon, label: `${a.label} › ${modeLabel(m)}`, go: () => setMode(m) });
      out.push({ kind: t('Ansicht'), icon: 'mdi-sync', label: t('Abgleich'), go: () => setMode('sync') });
      for (const m of ADMIN_AREA.modes) out.push({ kind: t('Ansicht'), icon: ADMIN_AREA.icon, label: `${ADMIN_AREA.label} › ${modeLabel(m)}`, go: () => setMode(m) });
      for (const tn of model?.tenants || []) out.push({ kind: t('Mandant'), icon: 'mdi-domain', label: tn.name, go: () => setMode('iam') });
      for (const n of model?.nets?.values() || []) if (nodeVisible(n)) out.push({ kind: t('Netz'), icon: 'mdi-ip-network-outline', label: `${n.network}/${n.prefix}${n.name ? ` · ${n.name}` : ''}`, extra: `${n.description || ''} ${n.vlan_name || ''}`, go: () => goToNet(n) });
      for (const d of model?.devices || []) out.push({ kind: t('Gerät'), icon: 'mdi-devices', label: d.name, extra: `${d.ip || ''} ${d.mac || ''} ${d.model || ''}`, go: () => openDevice(d.id) });
      for (const l of model?.locations?.values() || []) out.push({ kind: t('Standort'), icon: 'mdi-map-marker-outline', label: l.code ? `${l.name} (${l.code})` : l.name, go: () => setMode('locations') });
      for (const v of model?.vlans?.values() || []) out.push({ kind: 'VLAN', icon: 'mdi-lan', label: `${v.vid}${v.name ? ` · ${v.name}` : ''}`, go: () => setMode('vlans') });
      for (const r of racksCache || []) out.push({ kind: t('Rack'), icon: 'mdi-server', label: r.name, extra: `${r.room || ''}`, go: () => { try { localStorage.setItem('leitstand.ipam.rack', String(r.id)); } catch { /* egal */ } setMode('racks'); getRackUI().then(ui => ui.openRack?.(r.id)); } });
      return out;
    };
    let all = base();
    if (!racksCache) api('GET', `${API}/racks`).then(r => { racksCache = r.racks || []; all = base(); paint(); }).catch(() => {});
    const paint = () => {
      const s = q.value.trim().toLowerCase();
      const words = s.split(/\s+/).filter(Boolean);
      items = (words.length ? all.filter(x => { const txt = `${x.label} ${x.extra || ''} ${x.kind}`.toLowerCase(); return words.every(w => txt.includes(w)); }) : all.filter(x => x.kind === t('Ansicht'))).slice(0, 40);
      act = Math.min(act, Math.max(0, items.length - 1));
      list.replaceChildren(...(items.length ? items.map((x, i) => h('button', { class: `qj-item${i === act ? ' on' : ''}`, onclick: () => pick(i), onmousemove: () => { if (act !== i) { act = i; paint(); } } },
        icon(x.icon, '', 'sm'), h('span', { class: 'qj-l' }, x.label), h('span', { class: 'qj-k muted small' }, x.kind))) : [h('div', { class: 'muted small qj-none' }, t('Nichts gefunden'))]));
      list.querySelector('.qj-item.on')?.scrollIntoView({ block: 'nearest' });
    };
    const md = openModal({ title: t('Schnellsprung'), body: h('div', { class: 'qj' }, q, list, h('div', { class: 'muted small' }, t('↑/↓ wählen, Enter springt, Esc schließt. Alt+1 … Alt+{0} wechseln die Bereiche.', AREAS.filter(x => !x.sep).length + 2))) });
    const pick = i => { const x = items[i]; if (!x) return; md.close(); x.go(); };
    q.addEventListener('input', () => { act = 0; paint(); });
    q.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); act = Math.min(items.length - 1, act + 1); paint(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); act = Math.max(0, act - 1); paint(); }
      if (e.key === 'Enter') { e.preventDefault(); pick(act); }
    });
    paint();
    setTimeout(() => q.focus(), 30);
  }
  // Browser-Vollbild; der Netzplan merkt sich die Wahl und öffnet beim nächsten Mal wieder im Vollbild
  const FS_KEY = 'leitstand.ipam.fullscreen';
  const fsPref = () => { try { return localStorage.getItem(FS_KEY) === '1'; } catch { return false; } };
  const fsSave = on => { try { localStorage.setItem(FS_KEY, on ? '1' : '0'); } catch { /* egal */ } };
  let fsByUs = false;
  const fsBtn = h('button', { class: 'icon-btn ipam-fs', onclick: () => toggleFullscreen() });
  const paintFs = () => {
    const on = !!document.fullscreenElement;
    fsBtn.replaceChildren(svgIcon(on ? 'shrink' : 'expand'));
    fsBtn.title = on ? t('Vollbild beenden (oder Esc lange drücken)') : t('Vollbild');
    fsBtn.classList.toggle('on', on);
  };
  function toggleFullscreen() {
    if (document.fullscreenElement) { fsSave(false); fsByUs = false; document.exitFullscreen?.().catch(() => {}); return; }
    fsSave(true);
    document.documentElement.requestFullscreen?.().then(() => { fsByUs = true; }).catch(() => toast(t('Der Browser hat Vollbild nicht erlaubt'), 'error'));
  }
  // Im Vollbild Esc für den Netzplan reservieren (Chrome/Edge: Keyboard Lock) – Esc schließt dann Dialoge und Menüs,
  // langes Drücken von Esc beendet das Vollbild. Andere Browser beenden bei Esc weiterhin das Vollbild.
  const lockEsc = () => {
    if (document.fullscreenElement) navigator.keyboard?.lock?.(['Escape']).catch(() => {});
    else navigator.keyboard?.unlock?.();
  };
  const onFsChange = () => { paintFs(); lockEsc(); };
  document.addEventListener('fullscreenchange', onFsChange);
  paintFs();
  lockEsc();
  if (fsPref() && !document.fullscreenElement) {
    // braucht eine Benutzeraktion – das Öffnen des Netzplans zählt dazu; klappt es nicht, bleibt der Knopf
    document.documentElement.requestFullscreen?.().then(() => { fsByUs = true; }).catch(() => {});
  }
  const overlay = h('div', { class: 'ipam-overlay' },
    h('div', { class: 'ipam glass' },
      // Kopfzeile: oben Kontext (Mandant) und Ansichten, darunter die Aktionen der Ansicht
      h('div', { class: 'ipam-head' },
        h('div', { class: 'ipam-title' }, icon('mdi-lan', 'Netzplan', 'sm'), h('span', {}, t('Netzplan'))),
        scopeBox,
        modeSeg,
        h('span', { class: 'tb-space' }),
        syncBtn,
        tenantSwitch,
        adminBtn,
        userBtn,
        h('div', { class: 'seg lang-seg', title: t('Sprache') }, LANGS.map(([id, label, name]) => h('button', {
          class: lang() === id ? 'on' : '', title: name,
          onclick: () => {
            if (lang() === id) return;
            // Sprache wechseln: Netzplan schließen und in der neuen Sprache wieder öffnen (Auswahl bleibt erhalten)
            setLang(id);
            close();
            setTimeout(() => openIpam(host, {}), 220);
          }
        }, label))),
        fsBtn,
        h('button', { class: 'icon-btn', title: t('Schließen'), onclick: () => close() }, svgIcon('close'))),
      viewBanner,
      subBar,
      h('div', { class: 'ipam-bar' }, toolbar),
      mainNets,
      mainOther));
  // Beim ersten Öffnen: statt leerer Ansicht ein ruhiger Ladehinweis, bis die Daten da sind
  const win = overlay.querySelector('.ipam');
  const loadingText = h('div', { class: 'ipam-loading-text' }, t('Netzplan wird geladen …'));
  const loadingEl = h('div', { class: 'ipam-loading' }, h('div', { class: 'ipam-spinner' }), loadingText);
  win.classList.add('is-loading');
  win.append(loadBar, loadingEl);
  document.body.append(overlay);
  // Bereiche im Hintergrund vorladen, damit der Wechsel zu DHCP, DNS, Probes … nicht erst die Datei holen muss
  const preload = () => { for (const f of ['./dns-ui.js', './dhcp-ui.js', './probes-ui.js', './devices-ui.js', './sync-ui.js']) import(f).catch(() => {}); };
  (window.requestIdleCallback || (fn => setTimeout(fn, 1500)))(() => setTimeout(preload, 1200));
  queueMicrotask(() => applyTheme()); // nach dem Aufbau (Konstanten weiter unten)
  // Einblenden erst, wenn die Daten da sind und die Ansicht gezeichnet ist (höchstens 2 s warten)
  let shown = false;
  const showNow = () => { if (shown) return; shown = true; applyVideo(); requestAnimationFrame(() => requestAnimationFrame(() => overlay.classList.add('show'))); };
  setTimeout(showNow, 120);

  // ---------- Laden ----------

  async function reload(next, { quiet = false } = {}) {
    // erstes Laden dauert ungewöhnlich lange: sichtbar sagen, statt eine leere Ansicht zu zeigen
    let waitTimer = null;
    if (!model) {
      const t0 = Date.now();
      waitTimer = setInterval(() => {
        const s = Math.round((Date.now() - t0) / 1000);
        if (s < 4) return;
        loadingText.replaceChildren(t('Netzplan wird geladen …'), h('div', { class: 'muted small' }, t('Warte auf den Server … {0} s', s)),
          s >= 30 ? h('div', {}, h('button', { class: 'btn small-btn', onclick: () => { close(); setTimeout(() => openIpam(host, {}), 220); } }, t('Neu öffnen'))) : '');
      }, 1000);
    }
    try {
      const data = await api('GET', API);
      clearInterval(waitTimer);
      // automatisches Aktualisieren: hat der Benutzer inzwischen zu bearbeiten oder scrollen begonnen, nichts anfassen
      if (quiet && busyNow()) return false;
      model = build(data);
      setLeitstandTz(data.tz);
      idxVer++;
      model.history = data.history || {};
      model.vendors = data.vendors || {};
      model.access = data.access || null;
      model.links = new Map((data.links || []).map(l => [l.net_id, l]));
      model.dhcp = new Map((data.dhcp || []).map(x => [x.net_id, x]));
      model.dhcpOpen = data.dhcpOpen || 0;
      model.dnsOpenZones = data.dnsOpenZones || {};
      model.dnsZoneTenant = data.dnsZoneTenant || {};
      model.dnsOpen = data.dnsOpen || 0;
      model.dnsZones = data.dnsZones || [];
      model.dnsState = data.dnsState || null;
      model.resolver = data.resolver || null;
      seenVersion = data.version ?? seenVersion;
      // Offene Abweichungen für die Marke am „Abgleich“ (nebenbei, blockiert nichts)
      api('GET', `${API}/sync`).then(r => { syncOpen = r.integrations.filter(i => spaceVisible(model.spaceById.get(i.space_id))).reduce((n, i) => n + i.open, 0); paintModes(); }).catch(() => {});
    } catch (err) {
      clearInterval(waitTimer);
      toast(err.message, 'error');
      if (!model) close();
      return;
    }
    if (win.classList.contains('is-loading')) { win.classList.remove('is-loading'); loadingEl.remove(); }
    if (firstLoad) {
      for (const s of model.spaces) for (const k of [s.key, `f${s.id}-4`, `f${s.id}-6`, `f${s.id}-4p`, `f${s.id}-4o`, `f${s.id}-6p`, `f${s.id}-6o`]) expanded.add(k);
      for (const tn of model.tenants) expanded.add(tn.key);
      firstLoad = false;
    }
    if (next) sel = next;
    if (!resolve(sel) || !nodeVisible(resolve(sel))) sel = firstVisibleSel();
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
    if (s.type === 'tenant') return model.tenantById.get(s.id) || null;
    if (s.type === 'fam') {
      const space = model.spaceById.get(s.id);
      return space ? famNode(space, s.v, s.scope || '') : null;
    }
    if (s.type === 'net') return model.nets.get(s.id) || null;
    return null;
  }

  const selFor = node => (node.kind === 'net' ? { type: 'net', id: node.id }
    : node.kind === 'fam' ? { type: 'fam', id: node.space.id, v: node.v, scope: node.scope || '' } : node.kind === 'tenant' ? { type: 'tenant', id: node.id } : { type: 'space', id: node.id });

  function revealSel() {
    const node = resolve(sel);
    if (!node) return;
    const sp = node.kind === 'space' ? node : node.space;
    if (sp?.tenant) expanded.add(sp.tenant.key);
    if (node.kind === 'net') {
      expanded.add(node.space.key);
      expanded.add(famKeyOf(node));
      for (let p = node.parent; p; p = p.parent) expanded.add(p.key);
    } else if (node.kind === 'fam') expanded.add(node.space.key);
  }

  function select(node, { keepTab = false } = {}) {
    sel = selFor(node);
    if (!keepTab) tab = null;
    const before = expanded.size;
    revealSel();
    persist();
    // Baum unverändert (nichts aufgeklappt): nur die Markierung umsetzen statt den ganzen Baum neu zu bauen
    const rowEl = mode === 'nets' && expanded.size === before && node?.key ? tree.querySelector(`.ipam-row[data-key="${CSS.escape(node.key)}"]`) : null;
    if (rowEl) {
      tree.querySelectorAll('.ipam-row.sel').forEach(r => r.classList.remove('sel'));
      rowEl.classList.add('sel');
      paintModes();
      renderToolbar();
      renderDetail();
    } else render();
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
    addrHits.clear();
    if (!q || !model) return [];
    const hits = [];
    const addr = parseAddr(q);
    const cidr = q.includes('/') ? parseCidr(q) : null;
    for (const space of model.spaces.filter(spaceVisible)) {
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
      // Adressen: Hostname, MAC (jede Schreibweise), Beschreibung, DNS-Name, Hersteller → Treffer ist das Netz darüber
      const qMac = macQuery(q);
      for (const a of space.addrs) {
        const hit = (qMac && macHexOf(a.mac).includes(qMac))
          || `${a.hostname} ${a.description} ${a.dns_name || ''} ${a.mac ? vendorText(a.mac) : ''}`.toLowerCase().includes(q);
        if (!hit) continue;
        const chain = chainFor(space.roots[a.fam.v], a.v);
        const net = chain[chain.length - 1];
        if (net && !hits.includes(net)) { hits.push(net); addrHits.add(net.id); }
      }
    }
    return hits;
  }
  const addrHits = new Set(); // Netze, die nur wegen einer Adresse gefunden wurden

  function paintSearchInfo() {
    searchInfo.replaceChildren();
    clearBtn.hidden = !query;
    if (!query.trim()) return;
    if (!hitList.length) { searchInfo.append(h('span', { class: 'muted' }, t('Nichts gefunden für „{0}“', query.trim()))); return; }
    searchInfo.append(
      h('span', {}, hitList.length === 1 ? t('1 Treffer') : t('{0}{1} Treffern', hitIndex >= 0 ? t('{0} von ', hitIndex + 1) : '', hitList.length)),
      ...(hitList.length > 1 ? [h('span', { class: 'muted' }, t(' · Enter = nächster, Umschalt+Enter = vorheriger'))] : []));
  }

  function nextHit(dir = 1) {
    if (!hitList.length) return;
    hitIndex = (hitIndex + dir + hitList.length) % hitList.length;
    const node = hitList[hitIndex];
    // Treffer über eine Adresse: Adressliste zeigen und auf den Suchbegriff filtern
    if (addrHits.has(node.id)) {
      const v = viewOf('addresses');
      v.q = query.trim();
      v.page = 0;
      select(node);
      tab = 'addresses';
      render();
    } else select(node);
    paintSearchInfo();
  }

  // Treffer im vollständigen Baum aufklappen; Adressen und Netze springen sofort zum Treffer
  function runSearch() {
    hitList = computeHits();
    hitIndex = -1;
    for (const n of hitList.slice(0, 200)) {
      if (n.space.tenant) expanded.add(n.space.tenant.key);
      expanded.add(n.space.key);
      expanded.add(famKeyOf(n));
      for (let p = n.parent; p; p = p.parent) expanded.add(p.key);
    }
    const q = query.trim();
    if (hitList.length && (parseAddr(q) || q.includes('/') || macHexOf(macQuery(q)).length === 12 || hitList.length === 1)) nextHit(1);
    else renderTree();
    paintSearchInfo();
  }

  function search(text) {
    query = text;
    searchInput.value = text;
    runSearch();
  }

  // Gesucht wird mit Enter (bei vielen Netzen wäre jeder Tastendruck zäh); erneut Enter = nächster Treffer
  searchInput.addEventListener('input', () => {
    clearBtn.hidden = !searchInput.value;
    const pending = searchInput.value.trim() !== query.trim();
    searchInfo.replaceChildren(...(pending && searchInput.value.trim() ? [h('span', { class: 'muted' }, t('Enter = suchen'))] : []));
    if (!searchInput.value.trim() && query) search('');
    else if (!pending) paintSearchInfo();
  });
  searchInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (searchInput.value.trim() !== query.trim()) { query = searchInput.value; runSearch(); }
      else nextHit(e.shiftKey ? -1 : 1);
    }
    if (e.key === 'Escape' && (query || searchInput.value)) { e.stopPropagation(); search(''); }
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
    const hasKids = node.kind === 'space' || (node.kind === 'tenant' ? node.spaces.length > 0 : node.children.length > 0);
    visible.push(node);
    return h('div', {
      class: `ipam-row${isSel ? ' sel' : ''}${hit ? ' hit' : ''} k-${node.kind}`,
      style: { '--d': depth },
      dataset: { key },
      onclick: () => select(node),
      ondblclick: () => hasKids && toggle(key),
      oncontextmenu: e => { e.preventDefault(); select(node); showMenu(e.clientX, e.clientY, [...actionsFor(node), ...focusMenuItems(node), ...tagMenuItems()]); }
    },
      hasKids
        ? h('span', { class: `caret${open ? ' open' : ''}`, onclick: e => { e.stopPropagation(); toggle(key); } })
        : h('span', { class: 'caret none' }),
      node.kind === 'net' ? badge(node) : icon(iconName, label, 'sm'),
      h('span', { class: `ipam-label${node.kind === 'net' && node.status === 'assigned' ? ' strong' : ''}` }, label),
      sub ? h('span', { class: 'ipam-sub', title: typeof sub === 'string' ? sub : '' }, sub) : null,
      node.kind === 'net' || node.kind === 'space' ? treeTags(node) : null);
  }

  // Zonen-Marken im Baum einheitlich breit: so breit wie der längste (gekürzte) Zonenname
  let zoneWKey = '';
  function zoneTagWidth() {
    const names = [...(model.zones?.values() || [])].map(z => z.name.slice(0, 8));
    const key = names.join('|');
    if (key === zoneWKey) return;
    zoneWKey = key;
    const c = document.createElement('canvas').getContext('2d');
    c.font = `500 10.5px ${getComputedStyle(tree).fontFamily}`;
    const w = Math.ceil(Math.max(20, ...names.map(n => c.measureText(n).width)));
    tree.style.setProperty('--zone-w', `${w + 14}px`);
  }

  function renderTree() {
    zoneTagWidth();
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
    const spaceRows = (space, d) => {
      const sOpen = expanded.has(space.key);
      out.push(row(space, d, { label: space.name, sub: space.count ? netCount(space.count) : '', iconName: space.is_template ? 'mdi-file-tree-outline' : 'mdi-earth', open: sOpen }));
      if (!sOpen) return;
      const v6 = tagOn(SHOW_V6_KEY);
      for (const v of v6 ? [4, 6] : [4]) {
        // Getrennt: private und öffentliche Netze in eigenen Ästen (leere Äste entfallen)
        const fams = space.split_private && space.roots[v].length ? ['p', 'o'].map(sc => famNode(space, v, sc)).filter(f => f.children.length) : [famNode(space, v)];
        // Ohne IPv6 braucht es keinen Ast „IPv4“: Netze direkt unter dem Bereich (bzw. unter „Privat“/„Öffentlich“)
        if (!v6 && !fams[0].scope) {
          const roots = fams[0].children;
          walk(space.is_template ? roots.filter(r => visibleTenant(r.tenant_id)) : roots, d + 1);
          continue;
        }
        for (const fam of fams) {
          const roots = fam.children;
          const fOpen = expanded.has(fam.key);
          out.push(row(fam, d + 1, { label: famLabel(fam), sub: roots.length ? (fam.scope ? netCount(roots.length) : '') : t('leer'), iconName: fam.scope === 'p' ? 'mdi-home-outline' : fam.scope === 'o' ? 'mdi-web' : 'mdi-folder-outline', open: fOpen }));
          // Vorlagen: nur die des gewählten Mandanten und gemeinsame
          if (fOpen) walk(space.is_template ? roots.filter(r => visibleTenant(r.tenant_id)) : roots, d + 2);
        }
      }
    };
    // Mit Mandanten: Mandant → Bereiche; Bereiche ohne Mandant (und Vorlagen) folgen darunter
    for (const tn of (model?.tenants || []).filter(x => !tenantView || x.id === Number(tenantView))) {
      const open = expanded.has(tn.key);
      out.push(row(tn, 0, { label: tn.name, sub: tn.spaces.length === 1 ? t('1 Bereich') : t('{0} Bereiche', tn.spaces.length), iconName: 'mdi-domain', open }));
      if (open) tn.spaces.forEach(sp => spaceRows(sp, 1));
    }
    for (const space of model?.spaces || []) if (!space.tenant && spaceVisible(space)) spaceRows(space, 0);
    // Namen bündig in einer Spalte: breiteste sichtbare Adresse und tiefste Ebene bestimmen die Spalte
    const shownNets = visible.filter(n => n.kind === 'net');
    tree.style.setProperty('--lw', String(Math.min(26, Math.max(11, ...shownNets.map(n => n.network.length)))));
    tree.style.setProperty('--maxd', String(Math.max(0, ...shownNets.map(n => n.depth + 2 + (n.space.tenant ? 1 : 0)))));
    tree.replaceChildren(...out);
    clearBtn.hidden = !query;
  }

  tree.addEventListener('keydown', e => {
    const node = resolve(sel);
    const idx = visible.findIndex(n => node && n.key === node.key);
    const go = i => { if (visible[i]) select(visible[i], { keepTab: false }); };
    const kids = node?.kind === 'net' ? node.children : node?.kind === 'fam' ? node.children : node?.kind === 'tenant' ? node.spaces : node ? [1] : [];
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
          ? (node.parent || visible.find(n => n.key === famKeyOf(node)) || node.space)
          : node?.kind === 'fam' ? node.space : node?.kind === 'space' ? node.tenant : null;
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
      { label: t('Bereich anlegen …'), icon: 'mdi-earth-plus', on: node?.kind === 'tenant', optional: true, bar: false, run: () => spaceDialog(null, { tenant_id: node.id }) },
      { label: node?.kind === 'space' && node.split_private ? t('Privat/öffentlich zusammen anzeigen') : t('Privat/öffentlich getrennt anzeigen'), icon: 'mdi-call-split', on: node?.kind === 'space' && !node.is_template, optional: true, bar: false, run: () => act(() => api('PUT', `${API}/spaces/${node.id}`, { split_private: !node.split_private }), node.split_private ? t('Netze wieder in einem Baum') : t('Private und öffentliche Netze getrennt')) },
      { label: t('Netz anlegen'), icon: 'mdi-plus-network-outline', key: t('Einfg'), on: !!node && node.kind !== 'tenant', run: () => netDialog({ context: node }) },
      { label: t('Aufteilen'), icon: 'mdi-call-split', on: isNet && node.prefix < node.fam.bits, run: () => splitDialog(node) },
      { label: t('Freie Bereiche anlegen'), icon: 'mdi-checkerboard-plus', on: isNet && gaps.length > 0, run: () => gapsDialog(node) },
      { label: t('Zusammenführen'), icon: 'mdi-call-merge', on: isNet && (node.children.length > 0 || !!node.parent), run: () => mergeFrom(node) },
      { label: t('Übergeordnetes Netz entfernen'), icon: 'mdi-arrow-collapse-left', on: isNet && node.children.length > 0, bar: false, run: () => removeParent(node) },
      { label: t('Unternetze löschen …'), icon: 'mdi-delete-sweep-outline', on: isNet && node.children.length > 0, optional: true, bar: false, run: () => removeChildrenDialog(node) },
      { sep: true },
      { label: t('Adressen hinzufügen'), icon: 'mdi-plus-box-multiple-outline', on: isNet, run: () => addAddressesDialog(node) },
      { label: t('Adressen löschen …'), icon: 'mdi-delete-sweep-outline', on: isNet && addrsIn(node).length > 0, bar: false, run: () => removeAddressesDialog(node) },
      { readonly: true, label: t('Nächste freie Adresse'), icon: 'mdi-ray-start-arrow', on: isNet, bar: false, run: () => nextFree(node) },
      { label: t('Regelmäßig prüfen (Ping/DNS) …'), icon: 'mdi-timer-outline', on: isNet && !isTemplate(node), bar: false, run: () => getSyncUI().then(ui => ui.scheduleDialog(null, { net_ids: [node.id] })) },
      { label: scopeOfNet(node) ? t('DHCP-Scope bearbeiten …') : t('DHCP-Scope anlegen …'), icon: 'mdi-ip-network-outline', on: isNet && node.fam.v === 4 && !isTemplate(node), bar: false, run: () => openScopeDialog(node, scopeOfNet(node)) },
      { sep: true },
      { label: t('Bearbeiten'), icon: 'mdi-pencil-outline', key: 'F2', on: !!node && node.kind !== 'fam', run: () => editNode(node) },
      { label: t('Löschen …'), icon: 'mdi-trash-can-outline', key: t('Entf'), on: !!node && node.kind !== 'fam', run: anchor => deleteMenu(node, anchor) },
      { sep: true },
      { label: t('Als Vorlage speichern …'), icon: 'mdi-content-save-outline', bar: false, on: isNet && !isTemplate(node), run: () => saveTemplateDialog(node) },
      { label: t('Vorlage anwenden …'), icon: 'mdi-file-replace-outline', bar: false, on: isNet && !isTemplate(node), run: () => applyTemplateDialog(node) },
      { sep: true },
      { readonly: true, label: t('Netz kopieren'), icon: 'mdi-content-copy', on: isNet, bar: false, run: async () => { await copyText(`${node.network}/${node.prefix}`); toast(t('Netz kopiert')); } },
      { readonly: true, label: t('Struktur kopieren'), icon: 'mdi-file-tree-outline', key: t('Strg+C'), bar: false, on: isNet && (node.children.length > 0 || addrsIn(node).length > 0), run: () => copyStructureFrom(node) },
      { label: structClip ? t('Struktur von {0} einfügen …', structClip.label) : t('Struktur einfügen …'), icon: 'mdi-content-paste', key: t('Strg+V'), bar: false, on: isNet && !!structClip, run: () => pasteStructure(node) }
    ].map(a => (a.sep || a.readonly || writable(node) ? a : { ...a, on: false, title: t('Keine Schreibrechte') }));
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
    const tplBtn = h('button', { class: 'ipam-tb', onclick: () => templateMenu(tplBtn) }, icon('mdi-file-tree-outline', 'Vorlagen', 'sm'), h('span', {}, t('Vorlagen')));
    toolbar.replaceChildren(...[
      h('button', { class: 'ipam-tb icon-only', disabled: !hist.undo, title: hist.undo ? t('Rückgängig: {0} (Strg+Z)', trLabel(hist.undo.label) || t('letzte Aktion')) : t('Nichts zum Rückgängigmachen'), onclick: () => undo() }, icon('mdi-undo', 'Rückgängig', 'sm')),
      h('button', { class: 'ipam-tb icon-only', disabled: !hist.redo, title: hist.redo ? t('Wiederholen: {0} (Strg+Y)', trLabel(hist.redo.label) || t('Aktion')) : t('Nichts zum Wiederholen'), onclick: () => redo() }, icon('mdi-redo', 'Wiederholen', 'sm')),
      h('span', { class: 'tb-sep' }),
      ...(mode === 'nets' ? [
        h('button', { class: 'ipam-tb', disabled: !writable(resolve(sel)) && !viewWritable(), title: t('Bereich anlegen (eigenständiger Adressraum)'), onclick: () => { const n = resolve(sel); spaceDialog(null, { tenant_id: n?.kind === 'tenant' ? n.id : n?.space?.tenant_id ?? (n?.kind === 'space' ? n.tenant_id : null) }); } }, icon('mdi-earth-plus', 'Bereich', 'sm'), h('span', {}, t('Bereich'))),
        h('span', { class: 'tb-sep' })] : []),
      ...acts.map(a => btn(a)),
      h('span', { class: 'tb-space' }),
      mode === 'nets' ? tplBtn : null,
      tzButton(),
      videoButton(),
      acc().superuser ? h('button', { class: 'ipam-tb', title: t('Stand sichern und zu gesicherten Ständen zurückkehren'), onclick: () => timeMachine() }, icon('mdi-backup-restore', 'Zeitmaschine', 'sm'), h('span', {}, t('Zeitmaschine'))) : null,
      h('button', { class: 'ipam-tb', title: t('Anleitung (F1)'), onclick: () => showHelp() }, icon('mdi-help-circle-outline', 'Hilfe', 'sm'), h('span', {}, t('Hilfe'))),
    ].filter(Boolean));
    fitToolbar();
  }

  // Wird es eng, zuerst die Beschriftungen der Aktionen, dann alle ausblenden (Tooltips bleiben)
  function fitToolbar() {
    toolbar.classList.remove('compact', 'tight');
    overlay.classList.remove('narrow');
    if (toolbar.scrollWidth > toolbar.clientWidth) toolbar.classList.add('compact');
    if (toolbar.scrollWidth > toolbar.clientWidth) toolbar.classList.add('tight');
    // Immer noch zu eng: Ansichten und Knöpfe noch schmaler
    if (toolbar.scrollWidth > toolbar.clientWidth) overlay.classList.add('narrow');
    // schmal: Unterleiste wird zum Aufklappmenü am Bereich
    const nw = overlay.classList.contains('narrow');
    if (nw !== isNarrow) { isNarrow = nw; paintModes(); }
  }
  new ResizeObserver(() => fitToolbar()).observe(overlay); // Fensterbreite, nicht die Leiste selbst (sonst Schleife)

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

  const REFS = { vlan_group_id: t('VLAN-Gruppe'), asn_id: 'ASN', ad_site_id: t('AD-Site'), vrf_id: 'VRF' };
  function refName(key, id, long = false) {
    if (!id) return '';
    if (key === 'vlan_group_id') return model.vlanGroups.find(g => g.id === id)?.name || '?';
    if (key === 'ad_site_id') return model.adSites.get(id)?.name || '?';
    if (key === 'vrf_id') { const v = model.vrfs.get(id); return v ? `${v.name}${long && v.rd ? t(' · RD {0}', v.rd) : ''}` : '?'; }
    if (key === 'location_id') return model.locations.get(id)?.name || '?';
    const a = model.asns.get(id);
    return a ? `AS${a.asn}${long && a.name ? ` · ${a.name}` : ''}` : '?';
  }
  // Auswahl für Zuordnungen; holder = Mandant des Eintrags (nur dessen und gemeinsame), ohne Angabe: die aktuelle Mandanten-Ansicht
  function refOptions(key, ...rest) {
    const ok = x => (rest.length ? fits(rest[0], x.tenant_id ?? null) : visibleTenant(x.tenant_id));
    const tag = x => (x.tenant_id && !tenantView ? ` · ${tenantNameOf(x.tenant_id)}` : '');
    return key === 'vlan_group_id'
      ? model.vlanGroups.filter(ok).map(g => [String(g.id), `${g.name}${tag(g)}`])
      : key === 'ad_site_id' ? [...model.adSites.values()].filter(ok).map(x => [String(x.id), `${x.name}${tag(x)}`])
      : key === 'vrf_id' ? [...model.vrfs.values()].filter(ok).map(x => [String(x.id), `${x.name}${x.rd ? ` (${x.rd})` : ''}${tag(x)}`])
      : key === 'location_id' ? [...model.locations.values()].filter(ok).map(x => [String(x.id), `${x.code ? `${x.name} (${x.code})` : x.name}${tag(x)}`])
      : [...model.asns.values()].filter(ok).sort((a, b) => a.asn - b.asn).map(a => [String(a.id), `AS${a.asn}${a.name ? ` · ${a.name}` : ''}${tag(a)}`]);
  }
  const fromLabel = from => (from?.kind === 'space' ? t('Bereich {0}', from.name) : from?.kind === 'location' ? t('Standort {0}', from.name)
    : from?.kind === 'addr' ? from.address : from ? `${from.network}/${from.prefix}` : '');
  const parentOf = node => (node.kind === 'addr' ? netOfAddr(node) || node.space : node.kind === 'net' ? node.parent || node.space : null);
  // Was ein Netz ohne eigenen Wert bekäme
  const inheritText = (node, key) => {
    const up = parentOf(node) ? inherited(parentOf(node), key) : { id: null };
    return up.id ? t('erben: {0}', refName(key, up.id)) : t('keine');
  };
  // Anzeige mit Herkunft, z. B. „AS65010 · Madrid (von Standort Madrid)“
  const refText = (node, key) => {
    const r = inherited(node, key);
    return r.id ? `${refName(key, r.id, true)}${r.own ? '' : t(' (von {0})', fromLabel(r.from))}` : '–';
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
    if (eff.mode === 'multi') return long ? t('mehrere: {0}', locNames(eff.ids)) : eff.ids.map(locShort).join('+');
    if (eff.mode === 'none') return t('kein Standort (Transit)');
    return '';
  }
  const locFull = node => { const e = effLocation(node); return e.mode ? `${locText(e)}${e.own ? '' : t(' (von {0})', fromLabel(e.from))}` : '–'; };
  // Wert für Auswahl/Kopieren: '' erben | 'none' | 'multi:1,2' | id
  const locValue = item => (item.loc_mode === 'none' ? 'none' : item.loc_mode === 'multi' ? `multi:${(model.locLinks.get(`${item.kind === 'addr' ? 'addr' : 'net'}:${item.id}`) || []).join(',')}` : item.location_id ? String(item.location_id) : '');
  const locBody = v => (String(v).startsWith('multi:') ? { location_ref: 'multi', location_ids: String(v).slice(6).split(',').filter(Boolean).map(Number) } : { location_ref: v });
  function locOptions(item) {
    const up = parentOf(item) ? effLocation(parentOf(item)) : { mode: null };
    const cur = locValue(item);
    return [
      ['', up.mode ? t('erben: {0}', locText(up, false)) : t('nicht zugeordnet')],
      ...refOptions('location_id', holderOf(item)),
      ['none', t('kein Standort (Transit)')],
      [cur.startsWith('multi:') ? cur : 'multi', cur.startsWith('multi:') ? t('mehrere: {0}', locNames(cur.slice(6).split(',').map(Number))) : t('mehrere Standorte …')]
    ];
  }
  // Mehrere Standorte (Linknetz zwischen Standorten, Anycast)
  function multiLocDialog(title, preset, onSave) {
    const chosen = new Set(preset);
    const list = h('div', { class: 'cfg-list' }, [...model.locations.values()].map(l => h('label', { class: 'cfg-row' },
      h('input', { type: 'checkbox', checked: chosen.has(l.id), onchange: e => { if (e.target.checked) chosen.add(l.id); else chosen.delete(l.id); } }),
      h('span', {}, l.name), l.code ? h('span', { class: 'muted small' }, l.code) : null)));
    const modal = openModal({ title, body: h('div', {}, h('p', { class: 'muted small' }, t('Für Linknetze zwischen Standorten oder Anycast-Adressen, die an mehreren Standorten genutzt werden.')), model.locations.size ? list : h('p', {}, t('Noch keine Standorte angelegt.'))) });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Übernehmen'), () => {
      if (!chosen.size) return toast(t('Mindestens einen Standort auswählen'), 'error');
      modal.close();
      onSave([...chosen]);
    })));
  }
  // Auswahl-Element (Dialoge, Tabelle); onPick bekommt den Request-Teil
  function locSelect(item, onPick, { lazy = false, options = locOptions(item) } = {}) {
    const s = lazy ? lazySelect(options, locValue(item)) : searchableSelect(selectEl(options, locValue(item)));
    let last = s.value;
    s.addEventListener('change', () => {
      if (s.value === 'multi' || s.value.startsWith('multi:')) {
        const preset = s.value.startsWith('multi:') ? s.value.slice(6).split(',').map(Number) : [];
        multiLocDialog(t('Standorte für {0}', item.address || `${item.network || ''}/${item.prefix || ''}`), preset, ids => {
          const v = `multi:${ids.join(',')}`;
          if (![...s.options].some(o => o.value === v)) s.append(h('option', { value: v }, t('mehrere: {0}', locNames(ids))));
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
    const options = locOptions(item);
    if (!own && eff.mode) options[0] = [options[0][0], `${locText(eff, false)} ↑`];
    const s = locSelect(item, body => act(() => api('PUT', `${API}/${GRID[kind].endpoint}/${item.id}`, body)), { lazy: true, options });
    s.className = `ref-sel${own ? '' : ' inherited'}`;
    s.title = own ? t('Standort: {0} – gilt auch für alles darunter', locText(eff)) : eff.mode ? t('geerbt von {0}', fromLabel(eff.from)) : t('Standort zuordnen');
    s.addEventListener('click', e => e.stopPropagation());
    return h('td', {}, s);
  }

  // Marken im Baum ein-/ausblenden (Rechtsklick im Baum oder Einstellungen; pro Browser gemerkt, Standard: an)
  const TAG_ZONE_KEY = 'leitstand.ipam.tagzone';
  const TAG_LOC_KEY = 'leitstand.ipam.tagloc';
  const SHOW_V6_KEY = 'leitstand.ipam.showv6'; // IPv6-Äste im Baum (Standard: an)
  v6Shown = () => tagOn(SHOW_V6_KEY);
  const tagOn = key => { try { return localStorage.getItem(key) !== '0'; } catch { return true; } };
  const setTag = (key, on) => { try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* egal */ } renderTree(); };
  // Fokus auf einen Ast: im selben Bereich alles zuklappen außer dem Weg dorthin und dem, was darunter offen ist
  function collapseOthers(node) {
    const space = node.kind === 'space' ? node : node.space;
    if (!space) return;
    const keep = new Set([space.key]);
    if (space.tenant) keep.add(space.tenant.key);
    if (node.kind === 'fam') keep.add(node.key);
    if (node.kind === 'net') { keep.add(famKeyOf(node)); for (let p = node; p; p = p.parent) keep.add(p.key); }
    const inside = n => { for (let p = n; p; p = p.parent) if (p === node) return true; return false; };
    for (const key of [...expanded]) {
      if (keep.has(key)) continue;
      if (key.startsWith('n')) {
        const n = model.nets.get(Number(key.slice(1)));
        if (!n || n.space !== space) continue;            // andere Bereiche bleiben, wie sie sind
        if (node.kind === 'net' && inside(n)) continue;  // offene Unteräste des gewählten Asts bleiben offen
        if (node.kind === 'fam' && famKeyOf(n) === node.key) continue;
        expanded.delete(key);
      } else if (key.startsWith(`f${space.id}-`) && node.kind !== 'space') expanded.delete(key);
    }
    persist();
    renderTree();
    tree.querySelector('.ipam-row.sel')?.scrollIntoView({ block: 'nearest' });
  }
  const focusMenuItems = node => (node && (node.kind === 'net' || node.kind === 'fam') ? [
    { sep: true },
    { readonly: true, bar: false, label: t('Andere Äste zuklappen'), icon: 'mdi-arrow-collapse-vertical', run: () => collapseOthers(node) }
  ] : []);
  const tagMenuItems = () => [
    { sep: true },
    { readonly: true, bar: false, label: tagOn(TAG_ZONE_KEY) ? t('Zonen im Baum ausblenden') : t('Zonen im Baum einblenden'), icon: tagOn(TAG_ZONE_KEY) ? 'mdi-eye-off-outline' : 'mdi-eye-outline', run: () => setTag(TAG_ZONE_KEY, !tagOn(TAG_ZONE_KEY)) },
    { readonly: true, bar: false, label: tagOn(TAG_LOC_KEY) ? t('Standorte im Baum ausblenden') : t('Standorte im Baum einblenden'), icon: tagOn(TAG_LOC_KEY) ? 'mdi-eye-off-outline' : 'mdi-eye-outline', run: () => setTag(TAG_LOC_KEY, !tagOn(TAG_LOC_KEY)) }
  ];

  // Kleine Marken im Baum: wo ein Wert gesetzt ist (gilt für alles darunter) bzw. überschrieben wird
  const TAG_SHORT = { vlan_group_id: 'VLAN', asn_id: 'ASN', ad_site_id: t('Site'), vrf_id: 'VRF' };
  function treeTags(node) {
    const tags = [];
    const own = (node.kind === 'net' || node.kind === 'space') && tagOn(TAG_LOC_KEY) ? ownLocation(node) : null;
    if (own) {
      const up = node.kind === 'net' ? effLocation(parentOf(node)) : { mode: null };
      const differs = up.mode && (up.mode !== own.mode || up.id !== own.id);
      tags.push(h('span', {
        class: `tree-tag k-loc${own.mode === 'none' ? ' transit' : ''}${differs ? ' ov' : ''}`,
        title: t('Standort: {0}{1}', locText({ ...own }), differs ? t(' – überschreibt {0} von {1}', locText(up), fromLabel(up.from)) : '')
      }, own.mode === 'none' ? t('Transit') : locText(own, false)));
    }
    for (const key of Object.keys(REFS).filter(k => node[k])) {
      const ov = overrideOf(node, key);
      tags.push(h('span', {
        class: `tree-tag k-${key}${ov ? ' ov' : ''}`,
        title: t('{0}: {1}{2} · gilt für alles darunter, solange dort nichts anderes gesetzt ist', REFS[key], refName(key, node[key], true), ov ? t(' – überschreibt {0} von {1}', refName(key, ov.id), fromLabel(ov.from)) : '')
      }, TAG_SHORT[key]));
    }
    const z = node.kind === 'net' && tagOn(TAG_ZONE_KEY) ? zoneOf(node.zone_id) : null;
    if (z) tags.push(h('span', { class: 'tree-tag k-zone', style: z.color ? { borderColor: z.color, color: z.color } : {}, title: t('Sicherheitszone {0}', z.name) }, z.name.slice(0, 8)));
    return tags.length ? h('span', { class: 'tree-tags' }, tags) : null;
  }

  const refSelect = (node, key, holder = holderOf(node)) => searchableSelect(selectEl([['', node.kind === 'net' ? inheritText(node, key) : t('keine')], ...refOptions(key, holder)], String(node[key] ?? '')));

  // Auswahl direkt in der Tabellenzeile – ohne eigenen Wert wird der geerbte blass angezeigt
  function refCell(n, key) {
    const r = inherited(n, key);
    const s = lazySelect([['', r.id && !r.own ? `${refName(key, r.id)} ↑` : inheritText(n, key)], ...refOptions(key, holderOf(n))], String(n[key] ?? ''));
    const ov = overrideOf(n, key);
    s.className = `ref-sel${n[key] ? '' : ' inherited'}${ov ? ' override' : ''}`;
    s.title = ov ? t('{0} hier überschrieben (geerbt wäre {1} von {2})', REFS[key], refName(key, ov.id), fromLabel(ov.from)) : n[key] ? t('{0} direkt zugeordnet – gilt auch für die Unternetze', REFS[key]) : r.id ? t('geerbt von {0} – auswählen, um es hier festzulegen', fromLabel(r.from)) : `${REFS[key]} zuordnen`;
    s.addEventListener('click', e => e.stopPropagation());
    s.addEventListener('change', async () => {
      try {
        applyLocal('nets', [await api('PUT', `${API}/nets/${n.id}`, { [key]: s.value || null })]);
        render();
      } catch (err) { toast(err.message, 'error'); s.value = String(n[key] ?? ''); }
    });
    return h('td', {}, s);
  }

  // --- Sicherheitszone (keine oder genau eine, wird nicht vererbt) ---
  const zoneOf = id => (id ? model.zones.get(id) || null : null);
  const zoneOptions = (...rest) => [...model.zones.values()].filter(z => (rest.length ? fits(rest[0], z.tenant_id ?? null) : visibleTenant(z.tenant_id)))
    .map(z => [String(z.id), `${z.level ? `${z.name} (${z.level})` : z.name}${z.tenant_id && !tenantView ? ` · ${tenantNameOf(z.tenant_id)}` : ''}`]);
  const zoneDot = z => h('span', { class: 'zone-dot', style: { background: z?.color || 'var(--muted)' } });
  function zoneSelect(n, holder = holderOf(n)) {
    return searchableSelect(selectEl([['', t('keine Zone')], ...zoneOptions(holder)], String(n?.zone_id ?? '')));
  }
  function zoneCell(n) {
    const z = zoneOf(n.zone_id);
    const s = lazySelect([['', t('keine Zone')], ...zoneOptions(holderOf(n))], String(n?.zone_id ?? ''));
    s.className = `ref-sel zone-sel${z ? '' : ' inherited'}`;
    if (z?.color) s.style.borderLeft = `3px solid ${z.color}`;
    s.title = z ? t('Sicherheitszone {0}{1}', z.name, z.level ? ` · ${z.level}` : '') : t('Keiner Sicherheitszone zugeordnet');
    s.addEventListener('click', e => e.stopPropagation());
    s.addEventListener('change', async () => {
      try {
        applyLocal('nets', [await api('PUT', `${API}/nets/${n.id}`, { zone_id: s.value ? Number(s.value) : null })]);
        render();
      } catch (err) { toast(err.message, 'error'); s.value = String(n.zone_id ?? ''); }
    });
    return h('td', {}, s);
  }

  // --- Mandant eines Verwaltungs-Eintrags (Standort, ASN …): gemeinsam oder ein Mandant ---
  function tenantCell(item, kind) {
    const s = lazySelect([['', t('global')], ...tenantOptions().slice(1)], String(item.tenant_id ?? ''));
    s.className = `ref-sel${item.tenant_id ? '' : ' inherited'}`;
    s.title = item.tenant_id ? t('Nur für Mandant {0}', tenantNameOf(item.tenant_id)) : t('Global – für alle Mandanten');
    s.addEventListener('click', e => e.stopPropagation());
    s.addEventListener('change', () => act(() => api('PUT', `${API}/${GRID[kind].endpoint}/${item.id}`, { tenant_id: s.value ? Number(s.value) : null }), t('Mandant geändert')));
    return h('td', {}, s);
  }

  // --- Eigene Felder ---
  // Eigene Felder: nur gemeinsame und die des Mandanten (holder) bzw. der aktuellen Mandanten-Ansicht
  const cfFor = (kind, ...rest) => model.customFields.filter(f => (f.target === 'both' || f.target === kind)
    && (rest.length ? fits(rest[0], f.tenant_id ?? null) : visibleTenant(f.tenant_id)));
  const CF_TYPE = { text: t('Text'), number: t('Zahl'), date: t('Datum'), datetime: t('Datum + Uhrzeit'), select: t('Auswahl') };
  function cfCell(item, f, kind) {
    const td = editCell(item, `cf:${f.key}`, kind);
    const r = cfValue(item, f);
    if (!r.own && r.value) {
      td.replaceChildren(h('span', { class: 'muted', title: t('geerbt von {0}', fromLabel(r.from)) }, `${r.value} ↑`));
    }
    return td;
  }
  // Eingabefelder für Dialoge (Netz/Adresse)
  function cfInputs(item, kind, holder = holderOf(item)) {
    return cfFor(kind, holder).map(f => {
      const own = item?.cf?.[f.key] ?? '';
      const r = item ? cfValue(item, f) : { value: '' };
      const ph = !own && r.value ? t('erbt: {0}', r.value) : f.type === 'date' ? t('JJJJ-MM-TT') : '';
      const el = f.type === 'select'
        ? selectEl([['', ph || '–'], ...f.options.split(',').map(o => o.trim()).filter(Boolean).map(o => [o, o])], own)
        : f.type === 'datetime'
          ? input(own.replace(' ', 'T'), { type: 'datetime-local', step: 1, placeholder: ph })
          : input(own, { type: f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text', placeholder: ph });
      return { f, el };
    });
  }
  // Datum + Uhrzeit: Browser liefert „JJJJ-MM-TTTHH:MM[:SS]“ → gespeichert mit Leerzeichen
  const cfValues = list => Object.fromEntries(list.map(({ f, el }) => [`cf:${f.key}`, f.type === 'datetime' ? el.value.replace('T', ' ') : el.value]));

  // Abgleich/Integrationen/Zeitpläne (eigene Datei, erst bei Bedarf geladen)
  let syncOpen = 0;
  let syncUI = null;
  // Teilbereiche (Racks, Pläne, Monitoring, Abgleich …) schreiben selbst: danach Rückgängig/Wiederholen auffrischen
  let histTimer = 0;
  const apiJ = (...a) => api(...a).then(r => { if (String(a[0]).toUpperCase() !== 'GET') { clearTimeout(histTimer); histTimer = setTimeout(() => refreshHistory(), 250); } return r; });
  // nach Rückgängig/Wiederholen/Zeitmaschine: Bereiche mit eigenem Datenstand neu laden
  const reloadSubs = () => { rackUI?.then(u => u.reload?.()); diagramUI?.then(u => u.reload?.()); devmonUI?.then(u => u.reload?.()); };
  const getSyncUI = () => syncUI || (syncUI = track(import('./sync-ui.js')).then(m => m.createSyncUI({
    h, api: apiJ, toast, openModal, confirmDialog, icon, svgIcon, API, act, reload, footer, field, input, selectEl, menuAt, showMenu, goToNet,
    model: () => model, fromLabel, when, ago, setOpen: n => { syncOpen = n; paintModes(); },
    spaceVisible: id => spaceVisible(model.spaceById.get(id)),
    // Abweichung → Reservierung (nur bei Adressen mit MAC in Netzen mit Scope)
    canReserve: id => { const a = model.addrs.get(id); return !!(a && a.mac && !a.dhcp_res && scopeOfAddr(a) && writable(a.space)); },
    reserve: id => { const a = model.addrs.get(id); if (a) reserveAddrs([a]); }
  })));

  // DHCP (eigene Datei, erst bei Bedarf geladen)
  let dhcpUI = null;
  const getDhcpUI = () => dhcpUI || (dhcpUI = track(import('./dhcp-ui.js')).then(m => m.createDhcpUI({
    h, api: apiJ, toast, openModal, confirmDialog, icon, svgIcon, API, act, reload, footer, field, input, selectEl, goToNet, when, ago,
    model: () => model, mode: () => mode, writable: n => writable(n), canWriteSpace: sp => writable(sp), scopeOfAddr: a => scopeOfAddr(a),
    spaceVisible: id => spaceVisible(model.spaceById.get(id))
  })).then(ui => { dhcpBusy = ui.isBusy; return ui; }));
  // Geräte (eigene Datei, erst bei Bedarf geladen)
  let devicesUI = null;
  let devFocus = null;
  const getDevicesUI = () => devicesUI || (devicesUI = track(import('./devices-ui.js')).then(m => m.createDevicesUI({
    h, api: apiJ, toast, openModal, confirmDialog, icon, API, footer, field, input, selectEl, when, ago, reload,
    model: () => model, spaceVisible: id => spaceVisible(model.spaceById.get(id)),
    vendorText: mac => vendorText(mac),
    focus: () => { const f = devFocus; devFocus = null; return f; },
    canWriteSpace: id => { const sp = model.spaceById.get(id); return !!sp && writable(sp); },
    hasNet: id => { const a = model.addrs.get(id); return !a || !!netOfAddr(a); },
    orphanDialog: () => orphanDialog(),
    openAddress: id => {
      const a = model.addrs.get(id);
      if (!a) return toast(t('Adresse nicht gefunden'), 'error');
      const net = netOfAddr(a);
      if (!net) return orphanDialog();
      setMode('nets');
      tab = 'addresses';
      goToNet(net);
    }
  })).then(ui => { devicesBusy = ui.isBusy; return ui; }));
  const openDevice = id => { devFocus = id; setMode('devices'); };
  // DNS (eigene Datei, erst bei Bedarf geladen)
  let dnsUI = null;
  const getDnsUI = () => dnsUI || (dnsUI = track(import('./dns-ui.js')).then(m => m.createDnsUI({
    h, api: apiJ, toast, openModal, confirmDialog, icon, svgIcon, API, footer, field, input, selectEl, when, ago, reload,
    model: () => model, spaceVisible: id => spaceVisible(model.spaceById.get(id)), visibleTenant, tenantOptions, viewTenant: () => tenantView || '',
    openAddress: id => {
      const a = model.addrs.get(id);
      if (!a) return toast(t('Adresse nicht gefunden'), 'error');
      const net = netOfAddr(a);
      if (!net) return toast(t('Adresse liegt in keinem Netz'), 'error');
      tab = 'addresses';
      goToNet(net);
      addressDialog(net, a);
    }
  })).then(ui => { dnsBusy = ui.isBusy; return ui; }));
  // Diagramme (eigene Datei, erst bei Bedarf geladen)
  let diagramUI = null, diagramBusy = () => false;
  const getDiagramUI = () => diagramUI || (diagramUI = track(import('./diagram-ui.js')).then(m => m.createDiagramUI({
    h, api: apiJ, toast, openModal, confirmDialog, icon, API, footer, field, input, selectEl, visibleTenant, model: () => model, showMenu
  })).then(ui => { diagramBusy = ui.isBusy; return ui; }));
  // Racks (eigene Datei, erst bei Bedarf geladen)
  let rackUI = null, rackBusy = () => false;
  const getRackUI = () => rackUI || (rackUI = track(import('./rack-ui.js')).then(m => m.createRackUI({
    h, api: apiJ, toast, openModal, confirmDialog, icon, API, footer, field, input, selectEl, visibleTenant, model: () => model, showMenu,
    canWrite: tid => canWriteT(tid ?? null)
  })).then(ui => { rackBusy = ui.isBusy; return ui; }));
  // Probes (eigene Datei, erst bei Bedarf geladen)
  // Geräte-Monitoring (Monitoring › Geräte)
  let devmonUI = null;
  const openAlerts = () => { try { localStorage.setItem('leitstand.ipam.probes', 'alerts'); } catch { /* egal */ } probesUI?.then(u => u.showSection?.('alerts')); setMode('probes'); };
  const openRackById = id => { try { localStorage.setItem('leitstand.ipam.rack', String(id)); } catch { /* egal */ } setMode('racks'); getRackUI().then(ui => ui.openRack?.(id)); };
  const getDevmonUI = () => devmonUI || (devmonUI = track(import('./devmon-ui.js')).then(m => m.createDevmonUI({
    h, api: apiJ, toast, openModal, confirmDialog, icon, API, footer, field, input, selectEl, when, ago, reload,
    model: () => model, openDevice: id => openDevice(id), openRack: openRackById, openAlerts, openSync: () => setMode('sync'),
    probesUI: () => getProbesUI()
  })));
  let probesUI = null;
  const getProbesUI = () => probesUI || (probesUI = track(import('./probes-ui.js')).then(m => m.createProbesUI({
    h, api: apiJ, toast, openModal, confirmDialog, icon, svgIcon, API, footer, field, input, selectEl, when, ago,
    model: () => model, visibleTenant, tenantOptions, tenantNameOf, viewTenant: () => tenantView || '', busy: () => busyNow(),
    openDevmon: () => setMode('devmon')
  })).then(ui => { probesBusy = ui.isBusy; return ui; }));
  const netOfAddr = a => { const chain = chainFor(a.space.roots[a.family], a.v); return chain[chain.length - 1] || null; };
  // DNS-Domain: Adresse → innerstes Netz mit Domain → Bereich ('-' = kein DNS)
  function dnsDomainOf(item, { self = true } = {}) {
    if (self && item.dns_domain) return { domain: item.dns_domain, from: item.kind === 'net' ? 'net' : 'addr', net: item.kind === 'net' ? item : null };
    let n = item.kind === 'net' ? item.parent : netOfAddr(item);
    for (; n && n.kind === 'net'; n = n.parent) if (n.dns_domain) return { domain: n.dns_domain, from: 'net', net: n };
    const sp = item.space;
    if (sp?.dns_domain) return { domain: sp.dns_domain, from: 'space' };
    return { domain: '', from: '' };
  }
  const domainFromText = d => (d.from === 'net' ? t('vom Netz {0}/{1}', d.net.network, d.net.prefix) : d.from === 'space' ? t('vom Bereich') : d.from === 'addr' ? t('an der Adresse') : '');
  // Vollständiger DNS-Name einer Adresse (wie der Server ihn bildet)
  function dnsNameOf(a) {
    const d = dnsDomainOf(a);
    return { ...dnsFqdn(a.hostname, d.domain, model.dnsZones || []), d };
  }
  const resCanWriteNow = () => !model.access || model.access.superuser || model.access.global === 'rw';
  async function pushDnsFor(ids) {
    try {
      const r = await api('POST', `${API}/dns/push-addresses`, { ids });
      toast(r.errors?.length ? t('{0} übertragen, Fehler: {1}', r.applied, r.errors.join('; ')) : t('DNS: {0} Einträge übertragen', r.applied), r.errors?.length ? 'error' : undefined);
    } catch (err) { toast(err.message, 'error'); }
    await reload();
  }
  // Nach dem Umbenennen: was steht im DNS an? Fragen, ob gleich übertragen werden soll. true = Frage gezeigt
  async function askDnsAfterRename(a, oldName) {
    let r;
    try { r = await api('GET', `${API}/dns/preview-addresses?ids=${a.id}`); } catch { return false; }
    const ops = (r.ops || []).filter(o => o.allowed);
    if (!ops.length) return false;
    if (ops.every(o => o.auto)) { toast(t('DNS wird automatisch angepasst ({0} Änderungen)', ops.length)); return false; }
    const OP = { create: t('neu'), delete: t('löschen'), ttl: 'TTL' };
    const rows = ops.map(o => h('div', { class: `dns-ask-row ${o.op}` },
      h('span', { class: `chip tiny ${o.op === 'delete' ? 'warn' : ''}` }, OP[o.op] || o.op),
      h('span', { class: 'mono small' }, `${o.name} ${o.type} ${o.data}`)));
    const body = h('div', {},
      h('p', { class: 'confirm-text' }, oldName
        ? t('{0}: Hostname „{1}“ → „{2}“. Im DNS stehen dafür diese Änderungen an:', a.address, oldName, a.hostname || '–')
        : t('{0}: neuer Hostname „{1}“. Im DNS stehen dafür diese Änderungen an:', a.address, a.hostname || '–')),
      h('div', { class: 'dns-ask-list' }, rows),
      h('p', { class: 'muted small' }, t('„Später“ lässt sie offen – ○ in der Spalte DNS-Name, übertragen mit ↑ oder unter Netzplan › DNS › Abgleich.')));
    if (await confirmDialog({ title: t('DNS anpassen?'), message: body, confirmText: t('Jetzt übertragen'), danger: false, cancelText: t('Später') })) await pushDnsFor([a.id]);
    return true;
  }
  const staleOf = a => String(model.dnsState?.states?.[a.id] || '').split('|')[0] === 'stale';
  // Adresse bekommt keinen DNS-Eintrag (mehr) – steht aber evtl. noch einer auf dem Server: anzeigen und entfernen lassen
  function dnsStaleCell(a, nameEl, why) {
    const stale = staleOf(a);
    return h('td', { class: `mono small dns-name-cell ${stale ? 'stale' : 'free'}`, title: [why, stale ? t('Steht aber noch im DNS (A/AAAA, PTR, weitere Namen vom Leitstand) – ✕ entfernt die Einträge, oder Netzplan › DNS › Abgleich.') : ''].filter(Boolean).join(' · ') },
      h('span', { class: `dns-st-mark ${stale ? 'stale' : 'free'}` }, stale ? '!' : '–'), nameEl,
      stale ? h('span', { class: 'chip tiny warn' }, t('noch im DNS')) : null,
      stale && resCanWriteNow() ? h('button', { class: 'dns-push-one', title: t('Einträge dieser Adresse jetzt vom DNS-Server entfernen'),
        onclick: async e => {
          e.stopPropagation();
          if (!await confirmDialog({ title: t('Aus dem DNS entfernen'), danger: true, confirmText: t('Entfernen'), message: t('Die DNS-Einträge von {0} (A/AAAA, PTR, weitere Namen) vom DNS-Server löschen?', a.address) })) return;
          await pushDnsFor([a.id]);
        } }, '✕') : null);
  }
  function dnsCellName(a) {
    if (!a.hostname) return staleOf(a) ? dnsStaleCell(a, h('span', { class: 'dns-name-txt muted' }, t('ohne Hostname')), t('Kein Hostname – bekommt keinen DNS-Eintrag.')) : h('td', { class: 'muted' }, '–');
    const r = dnsNameOf(a);
    if (r.skip === 'off') return h('td', { class: 'muted small', title: t('DNS ist hier ausgeschaltet ({0})', domainFromText(r.d)) }, t('kein DNS'));
    if (r.skip) return h('td', { class: 'muted small', title: t('Keine Domain – am Bereich oder Netz eine DNS-Domain eintragen') }, t('keine Domain'));
    // Adressen mit Status „Frei“ kommen nicht ins DNS (der Plan führt nur belegte/reservierte)
    if (a.status === 'free') return dnsStaleCell(a, h('span', { class: 'dns-name-txt muted' }, r.fqdn), t('Status „Frei“ – bekommt keinen DNS-Eintrag. Status auf „Belegt“ (oder z. B. „Reserviert“) setzen, dann entstehen A/AAAA und PTR.'));
    const al = dnsAliasList(a.dns_alias);
    // Zustand aus dem letzten Abgleich: steht der Name schon auf dem DNS-Server?
    const ds = model.dnsState;
    const [st, partStr] = (!ds?.servers ? 'plan' : ds.states?.[a.id] || 'unknown').split('|');
    // Steht noch im DNS, wird aber nicht mehr gebraucht (z. B. dynamisches Gerät, jetzt unter einer anderen Adresse)
    if (st === 'stale') return dnsStaleCell(a, h('span', { class: 'dns-name-txt muted' }, r.fqdn), t('Steht noch im DNS, gehört aber nicht mehr in den Plan – z. B. ein Gerät mit „DNS folgt der aktuellen IP“, das jetzt unter einer anderen Adresse gesehen wird. Beim Übertragen wird der Eintrag entfernt.'));
    const PART = { ok: t('steht im DNS'), ttl: t('TTL weicht ab'), pending: t('noch nicht übertragen'), error: t('Fehler'), unknown: t('Zone fehlt auf dem Server'), nozone: t('keine Zone') };
    const partText = partStr ? partStr.split(';').map(x => { const [k, v] = x.split('='); return `${k}: ${PART[v] || v}`; }).join(', ') : '';
    const ST = {
      plan: ['○', t('geplant – noch kein DNS-Server im Leitstand verbunden (Netzplan › DNS › Einrichtung)')],
      ok: ['✓', t('steht so im DNS')],
      ttl: ['✓', t('steht im DNS, nur die TTL weicht ab – Netzplan › DNS › Abgleich')],
      pending: ['○', t('noch nicht übertragen – ↑ in der Zeile, „DNS übertragen“ bei markierten Adressen oder Netzplan › DNS › Abgleich')],
      error: ['!', t('wird nicht übertragen: Fehler – siehe Netzplan › DNS › Prüfung')],
      nozone: ['–', t('keine passende Zone – Netzplan › DNS › Zonen')],
      unknown: ['?', t('noch nicht mit dem DNS-Server verglichen')]
    }[st] || ['?', t('noch nicht mit dem DNS-Server verglichen')];
    // Vorwärtsprüfung (beim „Prüfen“): zeigt der Name auf diese IP?
    let fwd = null;
    if (a.dns_fwd && a.dns_fqdn === r.fqdn) { try { fwd = JSON.parse(a.dns_fwd); } catch { /* egal */ } }
    // Ergebnis ohne Zeitstempel stammt von vor dem Wechsel der Namensauflösung – nicht mehr zeigen
    if (fwd && !a.dns_fwd_at) fwd = null;
    const fwdErr = fwd && !Array.isArray(fwd) ? (fwd.error || 'ERROR') : '';
    if (fwdErr) fwd = null;
    const fwdBad = fwd && !fwd.includes(a.address);
    const FWD_ERR = { ETIMEOUT: t('keine Antwort'), ECONNREFUSED: t('keine Antwort'), EREFUSED: t('Anfrage abgelehnt'), ESERVFAIL: t('Serverfehler (SERVFAIL)') };
    // Namen, die auf diese Adresse zeigen (aus dem letzten Abgleich): weitere Namen, freie Einträge, nur auf dem Server
    const FROM = { alias: t('weiterer Name'), record: t('freier Eintrag'), server: t('nur auf dem Server') };
    const pointing = (ds?.names?.[a.id] || []);
    const planned = al.filter(x => !pointing.some(p => p.name.toLowerCase() === x.toLowerCase() || p.name.toLowerCase().startsWith(`${x.toLowerCase()}.`)));
    const allNames = [...pointing.map(p => `${p.name} (${p.type}, ${FROM[p.from] || p.from}${p.pushed ? '' : `, ${t('noch nicht übertragen')}`})`), ...planned.map(x => `${x} (${t('weiterer Name')})`)];
    // Rückwärtsauflösung (PTR) beim Prüfen: passt sie zum Namen?
    const ptr = String(a.dns_name || '').replace(/\.$/, '').toLowerCase();
    const ptrBad = !!(a.dns_at && ptr && ptr !== r.fqdn.toLowerCase());
    const ptrText = !a.dns_at ? '' : !ptr ? t('PTR beim Prüfen: kein Name') : ptrBad ? t('PTR beim Prüfen: {0} – passt nicht zum Namen', ptr) : t('PTR beim Prüfen: passt');
    // Übersicht im Hinweis: Name als Überschrift, darunter Bezeichnung → Wert
    const fwdVal = fwdErr ? t('nicht möglich: {0} – darf der Leitstand den DNS-Server fragen?', FWD_ERR[fwdErr] || fwdErr)
      : !fwd ? t('noch nicht geprüft („Erreichbarkeit prüfen“)') : !fwd.length ? t('nicht auflösbar') : fwdBad ? t('zeigt auf {0} statt {1}', fwd.join(', '), a.address) : t('passt');
    const ptrVal = !a.dns_at ? t('noch nicht geprüft („Erreichbarkeit prüfen“)') : !ptr ? t('kein Name') : ptrBad ? t('{0} – passt nicht zum Namen', ptr) : t('passt');
    const full = r.fqdn === dnsCleanHost(a.hostname) || a.hostname.trim().endsWith('.');
    const title = [
      r.fqdn,
      `${t('Name')}\t${full ? t('Hostname „{0}“ ist schon ein vollständiger Name', a.hostname) : t('Hostname „{0}“ + Domain {1} ({2})', a.hostname, r.d.domain, domainFromText(r.d))}`,
      r.cleaned && !full ? `${t('Angepasst')}\t${t('{0} (klein, Umlaute umgeschrieben, Leer- und Sonderzeichen → „-“)', dnsCleanHost(a.hostname))}` : '',
      `${t('DNS-Server')}\t${ST[1]}${partText ? ` (${partText})` : ''}`,
      `${t('Vorwärts (A)')}\t${fwdVal}`,
      `${t('Rückwärts (PTR)')}\t${ptrVal}`,
      a.dns_fwd_at || a.dns_at ? `${t('Geprüft')}\t${t('{0} · {1}', ago(a.dns_fwd_at || a.dns_at), resolverText())}` : '',
      allNames.length ? `${t('Zeigen auch hierher')}\t${allNames.join(', ')}` : '',
      ds?.at && !['plan', 'unknown'].includes(st) ? `${t('Verglichen')}\t${ago(ds.at)}` : ''
    ].filter(Boolean).join('\n');
    return h('td', { class: `mono small dns-name-cell ${st}`, title },
      h('span', { class: `dns-st-mark ${st}` }, ST[0]), h('span', { class: 'dns-name-txt' }, r.fqdn), allNames.length ? h('span', { class: `chip tiny${pointing.some(p => p.from === 'server') ? ' dns-srv-names' : ''}`, title: `${t('Zeigen auch hierher')}\n${allNames.join('\n')}` }, `+${allNames.length}`) : null,
      fwd && (fwdBad || !fwd.length) ? h('span', { class: 'chip tiny warn dns-fwd-bad' }, fwd.length ? `→ ${fwd[0]}` : t('nicht auflösbar')) : null,
      fwdErr ? h('span', { class: 'chip tiny warn dns-fwd-bad' }, t('Prüfung ?')) : null,
      ptrBad ? h('span', { class: 'chip tiny warn dns-fwd-bad', title: ptrText }, t('PTR ≠')) : null,
      ['pending', 'ttl'].includes(st) && resCanWriteNow() ? h('button', { class: 'dns-push-one', title: t('Jetzt zum DNS-Server übertragen (A/AAAA, PTR, weitere Namen)'),
        onclick: async e => { e.stopPropagation(); e.currentTarget.disabled = true; await pushDnsFor([a.id]); } }, '↑') : null);
  }
  function dnsDomCell(n) {
    const td = editCell(n, 'dns_domain', 'nets');
    if (!n.dns_domain) {
      const inh = dnsDomainOf(n, { self: false });
      if (inh.domain) td.replaceChildren(h('span', { class: 'muted', title: t('geerbt {0} – klicken zum Ändern', domainFromText(inh)) }, `↑ ${inh.domain}`));
    }
    return td;
  }

  // Scope des Netzes bzw. des innersten Netzes mit Scope, in dem die Adresse liegt
  const scopeOfNet = node => (node?.kind === 'net' ? model.dhcp?.get(node.id) || null : null);
  function scopeOfAddr(a) {
    let best = null;
    for (const sc of model.dhcp?.values() || []) {
      const n = model.nets.get(sc.net_id);
      if (n && n.space === a.space && n.family === a.family && a.v >= n.n && a.v <= n.last && (!best || n.prefix > best.n.prefix)) best = { n, sc };
    }
    return best?.sc || null;
  }
  const poolHas = (sc, v) => sc.pools.some(([f, to]) => { const a = parseAddr(f)?.value; const b = parseAddr(to)?.value; return a !== undefined && b !== undefined && v >= a && v <= b; });
  const reserveAddrs = addrs => getDhcpUI().then(ui => ui.reserveDialog(addrs));
  const unreserveAddrs = addrs => act(() => api('POST', `${API}/dhcp/unreserve`, { ids: addrs.map(a => a.id) }), r => t('{0} Reservierungen entfernt', r.removed));
  const openScopeDialog = (node, sc = null) => getDhcpUI().then(ui => ui.scopeDialog(node, sc));
  const openScope = sc => getDhcpUI().then(ui => { ui.openScope(sc.id); setMode('dhcp'); });

  // DHCP-Block im Netz: Pool, Auslastung, Spitze – nur bei Netzen mit Scope
  function dhcpBlock(node) {
    const sc = scopeOfNet(node);
    if (!sc) return null;
    const cur = sc.current;
    const pk = sc.peak24;
    const lvl = sc.full_ok ? 'full-ok' : (pk?.pct ?? cur?.pct ?? 0) >= sc.warn_pct ? 'warn' : 'ok';
    return h('div', { class: 'dhcp-block' },
      h('span', { class: 'chip a-dhcp' }, 'DHCP'),
      h('span', { class: 'mono small', title: t('Dynamische Pools') }, sc.pools.map(p => `${p[0]} – ${p[1]}`).join(', ')),
      cur ? h('span', { class: `dhcp-bar ${lvl}`, title: t('{0} von {1} Adressen im Pool vergeben', cur.used, cur.size) }, h('span', { style: { width: `${Math.min(100, cur.pct)}%` } })) : null,
      h('span', { class: 'small', title: cur?.res ? t('{0} dynamisch vergeben, {1} reserviert im Pool', cur.dyn, cur.res) : null }, cur ? t('{0}/{1} · {2} %', cur.used, cur.size, cur.pct.toLocaleString(locale())) : t('noch keine Leases'),
        cur?.res ? h('span', { class: 'muted' }, t(' (davon {0} reserviert)', cur.res)) : null,
        pk ? h('span', { class: 'muted' }, t(' · Spitze 24 h {0} %', pk.pct.toLocaleString(locale()))) : null,
        sc.reservations ? h('span', { class: 'muted' }, t(' · {0} Reservierungen', sc.reservations)) : null),
      h('span', { class: 'tb-space' }),
      h('button', { class: 'btn small-btn', onclick: () => openScope(sc) }, t('DHCP-Details')),
      h('button', { class: 'btn small-btn', disabled: !writable(node), onclick: () => openScopeDialog(node, sc) }, t('Scope bearbeiten')));
  }

  // Verwaltungsansichten (eigene Datei); bekommen die gemeinsamen Bausteine
  let registryUI = null;
  const getRegistryUI = () => registryUI || (registryUI = createRegistryUI({
    h, api, toast, openModal, confirmDialog, icon, svgIcon, copyText,
    API, REG_STATUS, REG_STATUS_CLASS,
    model: () => model, searchableSelect, netIndex: () => netIndex(), chipLimit, NET_STATUS, locFull, act, reload, gridTable, editCell, statusCell, footer, field, input, selectEl, lazySelect, menuAt, showMenu, goToNet,
    customizeColumns: kind => customizeColumns(kind), inherited, effLocation, goToSpace, refName, refOptions, locText, fromLabel, zoneDot, setMode: m => setMode(m),
    visibleTenant, viewTenantId, tenantOptions, tenantNameOf, fits, tenantCell: (item, kind) => tenantCell(item, kind), spaceVisible: sp => spaceVisible(sp),
    templateSpaceIds: () => new Set(model.spaces.filter(sp => sp.is_template).map(sp => sp.id)),
    canWriteT: tid => canWriteT(tid)
  }));

  // ---------- Struktur kopieren (Baum: Strg+C / Strg+V) ----------

  let structClip = null;

  function copyStructureFrom(node) {
    structClip = { id: node.id, label: `${node.network}/${node.prefix}`, prefix: node.prefix, family: node.family };
    toast(t('Struktur von {0} kopiert – auf ein gleich großes /{1}-Netz mit Strg+V einfügen', structClip.label, node.prefix));
  }

  function pasteStructure(target) {
    if (!structClip) return toast(t('Zuerst ein Netz im Baum mit Strg+C kopieren'), 'error');
    const src = model.nets.get(structClip.id);
    if (!src) { structClip = null; return toast(t('Das kopierte Netz gibt es nicht mehr'), 'error'); }
    if (target.kind !== 'net') return toast(t('Bitte ein Netz als Ziel wählen'), 'error');
    if (src.id === target.id) return toast(t('Quelle und Ziel sind dasselbe Netz'), 'error');
    if (src.family !== target.family || src.prefix !== target.prefix) return toast(t('Nur auf gleich große Netze: Quelle /{0}, Ziel /{1}', src.prefix, target.prefix), 'error');
    const descendants = [...model.nets.values()].filter(n => n.space === src.space && n.family === src.family && n.prefix > src.prefix && contains(src, n.n));
    const addrCount = addrsIn(src).length;
    const attrs = h('input', { type: 'checkbox', checked: true });
    const addrs = h('input', { type: 'checkbox', checked: false, disabled: !addrCount });
    const save = () => act(
      () => api('POST', `${API}/nets/${target.id}/copy-structure`, { source_id: src.id, attrs: attrs.checked, addresses: addrs.checked }),
      r => t('Struktur übertragen: {0} Netze neu, {1} aktualisiert{2}', r.created, r.updated, addrs.checked ? t(', {0} Adressen', r.addresses) : ''),
      () => { modal.close(); expanded.add(target.key); return { type: 'net', id: target.id }; });
    const modal = openModal({
      title: t('Struktur einfügen'),
      body: h('div', { class: 'paste-dialog' },
        h('p', {}, h('span', { class: 'mono' }, structClip.label), ' → ', h('span', { class: 'mono' }, `${target.network}/${target.prefix}`)),
        h('p', { class: 'muted small' }, t('{0} Unternetze werden um den Abstand der beiden Netze verschoben angelegt. Bereits vorhandene Netze bleiben erhalten.', descendants.length)),
        h('label', { class: 'check' }, attrs, h('span', {}, t('Attribute der Unternetze übernehmen (Name, Status, VLAN, Standort, Gateway, Beschreibung)'))),
        h('label', { class: 'check' }, addrs, h('span', {}, t('IP-Adressen mit Hostname, Beschreibung und Status übernehmen ({0})', addrCount))),
        h('p', { class: 'muted small' }, t('MAC-Adressen werden nicht kopiert, weil sie zu einem bestimmten Gerät gehören.')))
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Einfügen'), save)));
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
      { label: t('Als Vorlage speichern …'), icon: 'mdi-content-save-outline', on: isNet && !isTemplate(node), run: () => saveTemplateDialog(node) },
      { label: t('Vorlage anwenden …'), icon: 'mdi-file-replace-outline', on: isNet && !isTemplate(node), run: () => applyTemplateDialog(node) },
      { sep: true },
      { label: tplSpace ? t('Vorlagen-Bereich öffnen') : t('Noch keine Vorlagen'), icon: 'mdi-folder-open-outline', on: !!tplSpace, run: () => select(tplSpace) },
      { label: t('Wie funktionieren Vorlagen?'), icon: 'mdi-help-circle-outline', run: () => templateHelp() }
    ]);
  }

  // Hilfe (HILFE.md) – öffnet passend zur Ansicht bzw. beim angegebenen Kapitel
  const HELP_FOR_MODE = { nets: t('Überblick'), locations: t('Standorte'), vlans: t('VLANs'), asns: t('ASNs'), sites: t('AD-Sites'), vrfs: t('VRFs'), sync: t('Abgleich mit OPNsense'), dhcp: 'DHCP' };
  const showHelp = chapter => openHelp({ h, openModal, toast }, chapter || HELP_FOR_MODE[mode]);
  const templateHelp = () => showHelp(t('Vorlagen und Variablen'));

  function saveTemplateDialog(node) {
    const name = input(node.name ? t('Vorlage {0}', node.name) : t('Vorlage /{0}', node.prefix), { placeholder: t('Name der Vorlage') });
    const tenantSel = selectEl(tenantOptions(), String(holderOf(node) ?? ''));
    const save = () => act(() => api('POST', `${API}/nets/${node.id}/save-template`, { name: name.value, tenant_id: tenantSel.value || null }),
      r => t('Vorlage „{0}“ erstellt', r.name), r => { modal.close(); return { type: 'net', id: r.id }; });
    const modal = openModal({
      title: t('Als Vorlage speichern: {0}/{1}', node.network, node.prefix),
      body: h('div', {},
        field(t('Name'), name),
        model.tenants.length ? field(t('Mandant'), tenantSel, t('Vorlage nur für diesen Mandanten oder global für alle')) : null,
        h('p', { class: 'muted small' }, t('Unternetze, Attribute und Adressen (ohne MAC) werden in den Bereich „Vorlagen“ kopiert. Dort kannst du Texte durch Variablen wie <hostname> ersetzen.')))
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Speichern'), save)));
    name.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
    setTimeout(() => { name.focus(); name.select(); }, 50);
  }

  function varInputs(names, values) {
    const inputs = Object.fromEntries(names.map(n => [n, input(values[n] ?? '', { placeholder: t('Wert für <{0}>', n) })]));
    const el = names.length
      ? h('div', { class: 'tpl-vars' }, names.map(n => h('label', { class: 'tpl-var' }, h('span', { class: 'mono' }, `<${n}>`), inputs[n])))
      : h('div', { class: 'muted small' }, t('Diese Vorlage enthält keine Variablen.'));
    return { el, values: () => Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value.trim()])), inputs };
  }

  function applyTemplateDialog(node) {
    const fitting = templateRoots().filter(r => r.family === node.family && r.prefix === node.prefix && fits(holderOf(node), r.tenant_id ?? null));
    if (!fitting.length) return toast(t('Keine Vorlage für /{0}-Netze – zuerst ein Netz „Als Vorlage speichern“', node.prefix), 'error');
    const link = model.links.get(node.id);
    const tplSel = selectEl(fitting.map(r => [String(r.id), `${r.name || t('Vorlage')} (${r.network}/${r.prefix})`]), String(link?.tpl_id ?? fitting[0].id));
    const varBox = h('div', {});
    let vars = null;
    const paint = () => {
      const tpl = model.nets.get(Number(tplSel.value));
      vars = varInputs(variablesOf(tpl), link?.vars || {});
      const subs = [...model.nets.values()].filter(n => n.space === tpl.space && n.family === tpl.family && n.prefix > tpl.prefix && contains(tpl, n.n)).length;
      varBox.replaceChildren(
        h('div', { class: 'muted small' }, t('{0} Unternetze und {1} Adressen werden in {2}/{3} angelegt bzw. angeglichen.', subs, addrsIn(tpl).length, node.network, node.prefix)),
        h('div', { class: 'section-title' }, t('Variablen')), vars.el);
    };
    tplSel.addEventListener('change', paint);
    paint();
    const save = () => act(() => api('POST', `${API}/nets/${node.id}/template`, { tpl_id: Number(tplSel.value), vars: vars.values() }),
      r => t('Vorlage angewendet: {0} Netze, {1} Adressen{2}', r.nets, r.addresses, r.warnings?.length ? t(' – Achtung: {0}{1}', r.warnings[0], r.warnings.length > 1 ? t(' (+{0} weitere, siehe Protokoll)', r.warnings.length - 1) : '') : ''), () => { modal.close(); expanded.add(node.key); return { type: 'net', id: node.id }; });
    const modal = openModal({
      title: t('Vorlage anwenden auf {0}/{1}', node.network, node.prefix), wide: true,
      body: h('div', { class: 'tpl-apply' }, field(t('Vorlage'), tplSel), varBox,
        h('div', { class: 'help' }, t('In der Vorlage und in Variablenwerten: {name} = Name dieses Netzes, {parent} = Name des Netzes darüber. Ändert sich ein Name, ziehen die Unternetze nach.')))
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Anwenden'), save)));
  }

  // Feld im Detailbereich: Vorlage eines Zielnetzes mit Variablen, bzw. Hinweis bei Vorlagen selbst
  function templatePanel(node) {
    if (isTemplate(node)) {
      const root = templateRoots().find(r => contains(r, node.n) && r.family === node.family) || node;
      const uses = usesOf(root);
      return h('div', { class: 'tpl-panel is-tpl' },
        icon('mdi-file-tree-outline', '', 'sm'),
        h('div', { class: 'tpl-main' },
          h('div', {}, root === node ? t('Vorlage') : t('Teil der Vorlage „{0}“', root.name || root.network), ' · ', uses ? t('verwendet von {0} {1}', uses, uses === 1 ? t('Netz') : t('Netzen')) : t('noch nicht verwendet')),
          h('div', { class: 'muted small' }, t('Änderungen hier wirken sofort auf alle verknüpften Netze. Variablen: '), h('span', { class: 'mono' }, '<name>'),
            root === node ? t(' – hier verwendet: {0}', variablesOf(root).map(v => `<${v}>`).join(', ') || t('keine')) : '')),
        root === node && model.tenants.length ? (() => {
          const ts = selectEl(tenantOptions(), String(node.tenant_id ?? ''));
          ts.className = 'ref-sel tpl-tenant';
          ts.title = t('Mandant der Vorlage');
          ts.addEventListener('change', () => act(() => api('PUT', `${API}/nets/${node.id}`, { tenant_id: ts.value || null }), t('Vorlage gespeichert')));
          return ts;
        })() : null,
        h('button', { class: 'btn small-btn', onclick: () => templateHelp() }, t('Hilfe')));
    }
    const link = model.links.get(node.id);
    if (!link) {
      const gen = node.tpl_link ? model.nets.get(node.tpl_link) : null;
      return gen ? h('div', { class: 'tpl-panel muted small' }, icon('mdi-file-tree-outline', '', 'sm'),
        h('span', {}, t('Aus Vorlage über {0}/{1} – von der Vorlage gesteuerte Felder werden beim nächsten Abgleich überschrieben.', gen.network, gen.prefix))) : null;
    }
    const tpl = model.nets.get(link.tpl_id);
    if (!tpl) return null;
    const vars = varInputs(variablesOf(tpl), link.vars || {});
    const saveVars = () => act(() => api('PUT', `${API}/nets/${node.id}/template`, { vars: vars.values() }),
      r => (r.warnings?.length ? t('Variablen übernommen – Achtung: {0}{1}', r.warnings[0], r.warnings.length > 1 ? t(' (+{0} weitere, siehe Protokoll)', r.warnings.length - 1) : '') : t('Variablen übernommen')), { type: 'net', id: node.id });
    for (const i of Object.values(vars.inputs)) i.addEventListener('keydown', e => { if (e.key === 'Enter') saveVars(); });
    const unlinkBtn = h('button', {
      class: 'btn small-btn', onclick: () => menuAt(unlinkBtn, [
        { label: t('Lösen – erzeugte Einträge behalten'), icon: 'mdi-link-variant-off', run: async () => { if (await confirmDialog({ message: t('Verknüpfung mit der Vorlage lösen? Die erzeugten Netze und Adressen bleiben als normale Einträge.'), confirmText: t('Lösen') })) act(() => api('DELETE', `${API}/nets/${node.id}/template`), t('Vorlage gelöst'), { type: 'net', id: node.id }); } },
        { label: t('Lösen und erzeugte Einträge entfernen'), icon: 'mdi-trash-can-outline', danger: true, run: async () => { if (await confirmDialog({ message: t('Verknüpfung lösen und alle von der Vorlage erzeugten Netze und Adressen entfernen?') })) act(() => api('DELETE', `${API}/nets/${node.id}/template?remove=1`), t('Vorlage gelöst, Einträge entfernt'), { type: 'net', id: node.id }); } }
      ])
    }, t('Lösen …'));
    return h('div', { class: 'tpl-panel' },
      icon('mdi-file-tree-outline', '', 'sm'),
      h('div', { class: 'tpl-main' },
        h('div', {}, t('Vorlage '), h('button', { class: 'crumb', onclick: () => select(tpl) }, `${tpl.name || t('Vorlage')} (${tpl.network}/${tpl.prefix})`)),
        vars.el),
      h('div', { class: 'tpl-actions' },
        h('button', { class: 'btn small-btn primary', onclick: saveVars }, t('Übernehmen')),
        h('button', { class: 'btn small-btn', title: t('Vorlage wechseln oder neu anwenden'), onclick: () => applyTemplateDialog(node) }, t('Wechseln …')),
        unlinkBtn));
  }

  // ---------- Rückgängig / Wiederholen / Zeitmaschine ----------

  const undo = (to = null) => act(() => api('POST', `${API}/undo`, to ? { to } : {}),
    r => (r.undone > 1 ? t('{0} Aktionen rückgängig gemacht', r.undone) : t('Rückgängig: {0}', trLabel(model.history.undo?.label) || t('letzte Aktion')))).then(r => { reloadSubs(); return r; });
  const redo = () => act(() => api('POST', `${API}/redo`), () => t('Wiederholt: {0}', trLabel(model.history.redo?.label) || t('Aktion'))).then(r => { reloadSubs(); return r; });

  // Nach Änderungen ohne Neuladen (direkt in der Tabelle) die Rückgängig-Knöpfe aktualisieren
  async function refreshHistory() {
    try {
      model.history = await api('GET', `${API}/history`);
      renderToolbar();
    } catch { /* nicht kritisch */ }
  }

  // Zeitpunkt mit Zone (MEZ, UTC …) in der Zone der Anzeige
  const when = iso => `${zf(iso, { dateStyle: 'short', timeStyle: 'short' })} ${zAbbr(iso)}`;

  async function timeMachine() {
    let snaps;
    let hist;
    try {
      [snaps, hist] = await Promise.all([api('GET', `${API}/snapshots`), api('GET', `${API}/history?limit=60`)]);
    } catch (err) { return toast(err.message, 'error'); }
    const name = input('', { placeholder: t('Name, z. B. „Vor Umbau Standort Graz“') });
    const saveNow = async () => {
      try {
        await api('POST', `${API}/snapshots`, { name: name.value });
        toast(t('Stand gesichert'));
        modal.close();
        timeMachine();
      } catch (err) { toast(err.message, 'error'); }
    };
    name.addEventListener('keydown', e => { if (e.key === 'Enter') saveNow(); });
    const counts = c => t('{0} Netze, {1} Adressen', c.nets ?? 0, c.addresses ?? 0);
    const snapRows = snaps.map(sn => h('div', { class: `tm-row${sn.auto ? ' auto' : ''}` },
      icon(sn.auto ? 'mdi-clock-outline' : 'mdi-bookmark-outline', '', 'sm'),
      h('div', { class: 'tm-main' }, h('div', { class: 'tm-title' }, t(sn.name)), h('div', { class: 'muted small' }, `${when(sn.at)} · ${counts(sn.counts)}`)),
      h('button', {
        class: 'btn small-btn', onclick: async () => {
          if (!await confirmDialog({ message: t('Zum Stand „{0}“ vom {1} zurückkehren? Der aktuelle Stand wird vorher automatisch gesichert, und die Rückkehr lässt sich rückgängig machen.', sn.name, when(sn.at)), confirmText: t('Zurückkehren') })) return;
          act(() => api('POST', `${API}/snapshots/${sn.id}/restore`), t('Zurück zu „{0}“', sn.name), () => { modal.close(); return null; }).then(() => reloadSubs());
        }
      }, t('Zurückkehren')),
      h('button', {
        class: 'icon-btn', title: t('Gesicherten Stand löschen'), onclick: async () => {
          if (!await confirmDialog({ message: t('Gesicherten Stand „{0}“ löschen?', sn.name) })) return;
          try { await api('DELETE', `${API}/snapshots/${sn.id}`); modal.close(); timeMachine(); } catch (err) { toast(err.message, 'error'); }
        }
      }, svgIcon('trash'))));
    const histRows = (hist.list || []).map(b => h('div', { class: `tm-row${b.undone ? ' undone' : ''}` },
      icon(b.undone ? 'mdi-undo' : 'mdi-check', '', 'sm'),
      h('div', { class: 'tm-main' }, h('div', { class: 'tm-title' }, trLabel(b.label) || t('Aktion')), h('div', { class: 'muted small' }, `${when(b.at)}${b.undone ? t(' · rückgängig gemacht') : ''}`)),
      b.undone ? null : h('button', {
        class: 'btn small-btn', title: t('Diese und alle späteren Aktionen rückgängig machen'),
        onclick: () => { modal.close(); undo(b.id); }
      }, t('Bis hierher zurück'))));
    const modal = openModal({
      title: t('Zeitmaschine'), wide: 'xl',
      body: h('div', { class: 'tm' },
        h('div', { class: 'tm-col' },
          h('div', { class: 'section-title' }, t('Gesicherte Stände')),
          h('div', { class: 'tm-save' }, name, h('button', { class: 'btn primary', onclick: saveNow }, t('Jetzt sichern'))),
          h('div', { class: 'help' }, t('Vor der ersten Änderung des Tages wird automatisch gesichert (die letzten 30 bleiben).')),
          h('div', { class: 'tm-list' }, snapRows.length ? snapRows : h('div', { class: 'muted' }, t('Noch keine gesicherten Stände.')))),
        h('div', { class: 'tm-col' },
          h('div', { class: 'section-title' }, t('Letzte Aktionen')),
          h('div', { class: 'help' }, t('Strg+Z macht die letzte Aktion rückgängig, Strg+Y wiederholt sie.')),
          h('div', { class: 'tm-list' }, histRows.length ? histRows : h('div', { class: 'muted' }, t('Noch keine Aktionen.')))))
    });
    setTimeout(() => name.focus(), 50);
  }

  // Adressen, die in keinem Netz (mehr) liegen – z. B. nachdem nur das Netz entfernt wurde. Im Baum sind sie nicht zu sehen.
  const orphanAddrs = () => [...model.addrs.values()].filter(a => a.space && !a.space.is_template && spaceVisible(a.space) && !netOfAddr(a));
  function orphanDialog() {
    const list = orphanAddrs().sort((x, y) => (x.space.name.localeCompare(y.space.name) || (x.v < y.v ? -1 : x.v > y.v ? 1 : 0)));
    if (!list.length) return toast(t('Alle Adressen liegen in einem Netz'));
    const chosen = new Set(list.filter(a => writable(a.space)).map(a => a.id));
    // passende /24 (bzw. /64) vorschlagen, damit die Adressen wieder einen Platz haben
    const nets = new Map();
    for (const a of list) {
      const pfx = a.family === 4 ? 24 : 64;
      const net = cidrText(a.fam, a.v & maskOf(a.fam, pfx), pfx);
      const k = `${a.space.id}|${net}`;
      if (!nets.has(k)) nets.set(k, { space: a.space, cidr: net, n: 0 });
      nets.get(k).n++;
    }
    const rows = list.map(a => h('label', { class: 'check-row small' },
      h('input', { type: 'checkbox', checked: chosen.has(a.id), disabled: !writable(a.space), onchange: e => { if (e.target.checked) chosen.add(a.id); else chosen.delete(a.id); } }),
      h('span', { class: 'mono' }, a.address), h('span', {}, a.hostname || '–'), h('span', { class: 'muted' }, a.space.name)));
    const m = openModal({
      title: t('Adressen ohne Netz ({0})', list.length),
      wide: true,
      body: h('div', {},
        h('p', {}, t('Diese Adressen liegen in keinem Netz – meist, weil nur das Netz entfernt wurde. Im Baum tauchen sie nicht auf, zählen aber z. B. bei Geräte-Vorschlägen und im DNS mit.')),
        h('div', { class: 'orphan-list' }, rows),
        h('div', { class: 'section-title' }, t('Wieder ein Netz anlegen')),
        h('div', { class: 'orphan-nets' }, [...nets.values()].map(x => h('button', { class: 'btn small-btn', disabled: !writable(x.space),
          onclick: () => { m.close(); netDialog({ context: x.space, cidr: x.cidr }); } }, t('{0} in {1} ({2} Adressen)', x.cidr, x.space.name, x.n))))),
      footer: [h('button', { class: 'btn', onclick: () => m.close() }, t('Schließen')),
        h('button', { class: 'btn danger', onclick: async () => {
          if (!chosen.size) return toast(t('Bitte Adressen auswählen'), 'error');
          if (!await confirmDialog({ message: t('{0} aus dem Netzplan löschen? (Rückgängig möglich)', plural('addresses', chosen.size)) })) return;
          m.close();
          act(() => api('POST', `${API}/addresses/bulk-delete`, { ids: [...chosen] }), r => t('{0} gelöscht', plural('addresses', r.deleted)));
        } }, t('Markierte löschen'))]
    });
  }

  // ---------- Kontextmenü ----------

  function closeMenu() {
    menu?.remove();
    menu = null;
  }

  function showMenu(x, y, items) {
    closeMenu();
    // Einträge, die nur in bestimmten Fällen passen (optional), ausblenden statt ausgegraut zeigen
    const list = items.filter(a => !(a.optional && a.on === false)).filter((a, i, arr) => !(a.sep && (i === 0 || arr[i - 1].sep || i === arr.length - 1)));
    menu = h('div', { class: 'ipam-menu glass', onmousedown: e => e.stopPropagation() },
      list.map(a => (a.sep ? h('div', { class: 'menu-sep' }) : h('button', {
        class: `menu-item${a.danger ? ' danger' : ''}`, disabled: a.on === false, title: a.title || null,
        onclick: () => { closeMenu(); a.run(menuAnchor); }
      }, a.icon ? icon(a.icon, a.label, 'sm') : h('span', { class: 'menu-ico' }), h('span', { class: 'menu-label' }, a.label), a.key ? h('span', { class: 'menu-key' }, a.key) : null))));
    const menuAnchor = { getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y }) };
    overlay.append(menu);
    const r = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(x, window.innerWidth - r.width - 8)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - r.height - 8)}px`;
  }

  // Zeitzone der Anzeige für den ganzen Netzplan: Ortszeit (Leitstand bzw. Standort der Probe), Browser oder UTC
  let tzLabelEl = null;
  onTzChange(() => { if (tzLabelEl?.isConnected) { tzLabelEl.textContent = zAbbr(); tzLabelEl.parentElement.title = `${t('Zeitzone der Anzeige – alle Zeiten im Netzplan')}: ${zName()}`; } });
  // Hintergrundvideo: an (Deckkraft und Abdunklung laut Einstellungen) oder aus (ganz schwarz, Video pausiert)
  const VIDEO_KEY = 'leitstand.ipam.video';
  let videoOn = (() => { try { return localStorage.getItem(VIDEO_KEY) !== 'off'; } catch { return true; } })();
  const applyVideo = () => {
    overlay.classList.toggle('video-off', !videoOn);
    const v = document.querySelector('#bg-media video');
    if (v) { if (videoOn) v.play().catch(() => {}); else v.pause(); }
  };
  function videoButton() {
    return h('button', { class: `ipam-tb${videoOn ? '' : ' on'}`, title: videoOn ? t('Hintergrundvideo ausschalten (schwarzer Hintergrund)') : t('Hintergrundvideo einschalten (scheint laut Deckkraft-Einstellung durch)'),
      onclick: () => { videoOn = !videoOn; try { localStorage.setItem(VIDEO_KEY, videoOn ? 'on' : 'off'); } catch { /* egal */ } applyVideo(); renderToolbar(); } },
      icon(videoOn ? 'mdi-video-outline' : 'mdi-video-off-outline', 'Video', 'sm'), h('span', {}, videoOn ? t('Video') : t('Video aus')));
  }
  function tzButton() {
    const sc = tzScope();
    const site = siteTz();
    const siteLabel = sc === 'probe' ? t('Ortszeit der Probe · {0}', zCity(site)) : sc === 'multi' ? t('Ortszeit (mehrere Probes – Browser-Zeit)') : t('Ortszeit des Leitstands · {0}', zCity(site));
    const lbl = h('span', {}, zAbbr());
    const b = h('button', { class: 'ipam-tb ipam-tz', title: t('Zeitzone der Anzeige – alle Zeiten im Netzplan') }, icon('mdi-earth', 'Zeitzone', 'sm'), lbl);
    // Kürzel aktuell halten (die Probes stellen beim Zeichnen ihre Zone ein, die Zeitauswahl dort schaltet mit)
    tzLabelEl = lbl;
    b.addEventListener('click', () => menuAt(b, [
      { label: siteLabel, icon: tzMode() === 'site' ? 'mdi-check' : null, run: () => { setTzMode('site'); render(); } },
      { label: t('Browser · {0}', zCity(browserTz)), icon: tzMode() === 'browser' ? 'mdi-check' : null, run: () => { setTzMode('browser'); render(); } },
      { label: 'UTC', icon: tzMode() === 'utc' ? 'mdi-check' : null, run: () => { setTzMode('utc'); render(); } }]));
    return b;
  }
  const menuAt = (anchor, items) => {
    const r = (anchor || toolbar).getBoundingClientRect();
    showMenu(r.left, r.bottom + 4, items);
  };

  // ---------- Detailbereich ----------

  const copyable = (text, label = text) => h('span', {
    class: 'copyable', title: t('Klicken zum Kopieren'),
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
    if (node.kind === 'tenant') parts.push(h('button', { class: 'crumb', onclick: () => select(node) }, node.name));
    const space = node.kind === 'space' ? node : node.space;
    if (space?.tenant) parts.push(h('button', { class: 'crumb', onclick: () => select(space.tenant) }, space.tenant.name));
    if (space) parts.push(h('button', { class: 'crumb', onclick: () => select(space) }, space.name));
    if (node.kind !== 'space' && node.kind !== 'tenant') {
      const v = node.kind === 'fam' ? node.v : node.family;
      const fam = famNode(space, v, node.kind === 'fam' ? node.scope : famScopeOf(node));
      if (fam.scope || v !== 4 || tagOn(SHOW_V6_KEY) || node.kind === 'fam') parts.push(h('button', { class: 'crumb', onclick: () => select(fam) }, famLabel(fam)));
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
      edit: ['name', 'vlan_id', 'vlan_name', 'location', 'dns_domain'],
      mono: ['vlan_id'],
      // Sammelleiste: Hauptfelder, weitere unter „Mehr …“
      fields: [['name', t('Name')], ['vlan_id', t('VLAN-ID')], ['vlan_name', t('VLAN-Name')]],
      get moreFields() { return [['location', t('Interface')], ...cfFor('nets').map(f => [`cf:${f.key}`, f.name])]; },
      get copy() {
        return [['name', t('Name')], ['status', t('Status')], ['vlan_id', t('VLAN-ID')], ['vlan_name', t('VLAN-Name')], ['location_ref', t('Standort')], ['location', t('Interface')],
          ['description', t('Beschreibung')], ['vlan_group_id', t('VLAN-Gruppe')], ['asn_id', 'ASN'], ['ad_site_id', t('AD-Site')], ['vrf_id', 'VRF'], ['zone_id', t('Zone')],
          ...cfFor('nets').map(f => [`cf:${f.key}`, f.name])];
      },
      copyDefault: ['status', 'vlan_id', 'vlan_name', 'location_ref', 'location', 'vlan_group_id', 'asn_id', 'ad_site_id', 'vrf_id'],
      attrs: ['name', 'description', 'status', 'vlan_id', 'vlan_tpl', 'vlan_name', 'location', 'gateway', 'vlan_group_id', 'asn_id', 'ad_site_id',
        'vrf_id', 'location_id', 'loc_mode', 'custom', 'origin_id', 'edges_usable', 'zone_id', 'dns_domain', 'updated_at'],
      refs: ['vlan_group_id', 'asn_id', 'ad_site_id', 'vrf_id'],
      loc: true,
      zone: true,
      label: n => `${n.network}/${n.prefix}`,
      find: id => model.nets.get(id),
      word: [1, t('Netz'), t('Netze')]
    },
    addresses: {
      endpoint: 'addresses',
      statuses: ADDR_STATUS,
      edit: ['hostname', 'mac', 'description', 'dns_alias'],
      mono: ['mac'],
      fields: [['hostname', t('Hostname')], ['mac', 'MAC'], ['description', t('Beschreibung')]],
      get moreFields() { return cfFor('addresses').map(f => [`cf:${f.key}`, f.name]); },
      get copy() {
        return [['hostname', t('Hostname')], ['status', t('Status')], ['mac', 'MAC'], ['description', t('Beschreibung')], ['location_ref', t('Standort')],
          ...cfFor('addresses').map(f => [`cf:${f.key}`, f.name])];
      },
      copyDefault: ['status', 'description'],
      attrs: ['hostname', 'mac', 'description', 'status', 'location_id', 'loc_mode', 'custom', 'origin_id', 'dns_domain', 'dns_alias', 'updated_at'],
      loc: true,
      label: a => a.address,
      find: id => model.addrs.get(id),
      word: [1, t('Adresse'), t('Adressen')]
    }
  };
  GRID.vlans = {
    endpoint: 'vlans',
    statuses: REG_STATUS,
    edit: ['vid', 'name', 'description'],
    mono: ['vid'],
    fields: [['name', t('Name')], ['description', t('Beschreibung')]],
    copy: [['name', t('Name')], ['status', t('Status')], ['description', t('Beschreibung')]],
    copyDefault: ['status', 'description'],
    attrs: ['vid', 'name', 'description', 'status', 'group_id', 'tenant_id', 'updated_at'],
    label: v => `VLAN ${v.vid}`,
    find: id => model.vlans.get(id),
    word: [1, 'VLAN', t('VLANs')]
  };
  GRID.asns = {
    tenant: true,
    endpoint: 'asns',
    statuses: REG_STATUS,
    edit: ['asn', 'name', 'description'],
    mono: ['asn'],
    fields: [['name', t('Name')], ['description', t('Beschreibung')]],
    copy: [['name', t('Name')], ['status', t('Status')], ['description', t('Beschreibung')], ['stages', t('Stages')]],
    copyDefault: ['status', 'description', 'stages'],
    attrs: ['asn', 'name', 'description', 'status', 'stages', 'tenant_id', 'updated_at'],
    label: a => `AS${a.asn}`,
    find: id => model.asns.get(id),
    word: [1, 'ASN', t('ASNs')]
  };
  GRID.sites = {
    tenant: true,
    endpoint: 'ad-sites',
    statuses: REG_STATUS,
    edit: ['name', 'description', 'location'],
    mono: [],
    fields: [['description', t('Beschreibung')], ['location', t('Standort')]],
    copy: [['status', t('Status')], ['description', t('Beschreibung')], ['location', t('Standort')]],
    copyDefault: ['status', 'location'],
    attrs: ['name', 'description', 'location', 'status', 'tenant_id', 'updated_at'],
    label: x => x.name,
    find: id => model.adSites.get(id),
    word: [1, t('AD-Site'), t('AD-Sites')]
  };
  GRID.locations = {
    tenant: true,
    endpoint: 'locations',
    statuses: REG_STATUS,
    edit: ['name', 'code', 'address', 'contact'],
    mono: ['code'],
    fields: [['code', t('Kürzel')], ['address', t('Adresse')], ['contact', t('Kontakt')]],
    moreFields: [['description', t('Beschreibung')]],
    copy: [['status', t('Status')], ['address', t('Adresse')], ['contact', t('Kontakt')], ['vlan_group_id', t('VLAN-Gruppe')], ['asn_id', 'ASN'], ['ad_site_id', t('AD-Site')]],
    copyDefault: ['vlan_group_id', 'asn_id', 'ad_site_id'],
    attrs: ['name', 'code', 'address', 'contact', 'description', 'status', 'vlan_group_id', 'asn_id', 'ad_site_id', 'tenant_id', 'updated_at'],
    refs: ['vlan_group_id', 'asn_id', 'ad_site_id'],
    label: x => x.name,
    find: id => model.locations.get(id),
    word: [1, t('Standort'), t('Standorte')]
  };
  GRID.zones = {
    tenant: true,
    endpoint: 'zones',
    statuses: {},
    edit: ['name', 'level', 'description', 'color'],
    mono: ['color'],
    fields: [['level', t('Stufe')], ['description', t('Beschreibung')]],
    copy: [['level', t('Stufe')], ['color', t('Farbe')], ['description', t('Beschreibung')]],
    copyDefault: ['level', 'color'],
    attrs: ['name', 'level', 'color', 'description', 'tenant_id', 'updated_at'],
    label: x => x.name,
    find: id => model.zones.get(id),
    word: [1, t('Zone'), t('Zonen')]
  };
  GRID.vrfs = {
    tenant: true,
    endpoint: 'vrfs',
    statuses: REG_STATUS,
    edit: ['name', 'rd', 'rt_import', 'rt_export', 'description'],
    mono: ['rd', 'rt_import', 'rt_export'],
    fields: [['rt_import', t('RT Import')], ['rt_export', t('RT Export')], ['description', t('Beschreibung')]],
    copy: [['status', t('Status')], ['rt_import', t('RT Import')], ['rt_export', t('RT Export')], ['description', t('Beschreibung')]],
    copyDefault: ['rt_import', 'rt_export'],
    attrs: ['name', 'rd', 'rt_import', 'rt_export', 'description', 'status', 'tenant_id', 'updated_at'],
    label: x => x.name,
    find: id => model.vrfs.get(id),
    word: [1, 'VRF', t('VRFs')]
  };
  const plural = (kind, count) => `${count} ${count === 1 ? GRID[kind].word[1] : GRID[kind].word[2]}`;

  // Änderungen übernehmen, ohne alles neu zu laden (Fokus bleibt in der Tabelle)
  // Index Netz → Zone / Standort: einmal je Datenstand statt je Tabellenzeile über alle Netze
  let idxVer = 0;
  let idxCache = null;
  function netIndex() {
    const key = `${idxVer}|${tenantView || ''}`;
    if (idxCache?.key === key && idxCache.model === model) return idxCache;
    const tpl = new Set(model.spaces.filter(sp => sp.is_template).map(sp => sp.id));
    const real = [];
    for (const n of model.nets.values()) if (!tpl.has(n.space_id) && spaceVisible(n.space)) real.push(n);
    const byZone = new Map();
    const loc = new Map();
    const L = id => { let x = loc.get(id); if (!x) loc.set(id, x = { spaces: [], nets: [], addrs: [], locations: [], total: 0 }); return x; };
    const counts = { none: 0, multi: 0, unassigned: 0 };
    for (const n of real) {
      if (n.zone_id) { let a = byZone.get(n.zone_id); if (!a) byZone.set(n.zone_id, a = []); a.push(n); }
      if (n.location_id) L(n.location_id).nets.push(n);
      if (n.loc_mode === 'multi') for (const id of model.locLinks.get(`net:${n.id}`) || []) if (id !== n.location_id) L(id).nets.push(n);
      const e = effLocation(n);
      if (e.mode === 'single') L(e.id).total++;
      else if (e.mode === 'multi') { counts.multi++; for (const id of e.ids) L(id).total++; }
      else if (e.mode === 'none') counts.none++;
      else counts.unassigned++;
    }
    for (const a of model.addrs.values()) {
      if (tpl.has(a.space_id) || !spaceVisible(a.space)) continue;
      if (a.location_id) L(a.location_id).addrs.push(a);
      if (a.loc_mode === 'multi') for (const id of model.locLinks.get(`addr:${a.id}`) || []) if (id !== a.location_id) L(id).addrs.push(a);
    }
    for (const sp of model.spaces) if (sp.location_id && spaceVisible(sp)) L(sp.location_id).spaces.push(sp);
    const byNet = (a, b) => (a.space_id - b.space_id) || (a.family - b.family) || (a.n < b.n ? -1 : a.n > b.n ? 1 : a.prefix - b.prefix);
    for (const a of byZone.values()) a.sort(byNet);
    for (const x of loc.values()) x.nets.sort(byNet);
    idxCache = { key, model, real, byZone, loc, counts, withoutZone: real.filter(n => !n.zone_id).length, empty: { spaces: [], nets: [], addrs: [], locations: [], total: 0 } };
    return idxCache;
  }

  function applyLocal(kind, rows) {
    idxVer++;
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

  // Hersteller zur MAC (OUI-Liste des Leitstands): [kurz, lang] oder lokal vergeben (z. B. private WLAN-Adresse)
  const vendorOf = mac => {
    const hex = String(mac || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
    return hex.length === 12 ? model?.vendors?.[hex] || null : null;
  };
  const vendorText = mac => { const v = vendorOf(mac); return v ? (v[2] ? t('zufällig/lokal') : v[0]) : ''; };
  function vendorTag(mac) {
    const v = vendorOf(mac);
    if (!v) return null;
    return h('span', { class: `mac-vendor${v[2] ? ' local' : ''}`, title: v[2] ? t('Lokal vergebene MAC – meist eine private/zufällige WLAN-Adresse (Handy, Laptop)') : v[1] }, v[2] ? t('zufällig/lokal') : v[0]);
  }

  const cellText = (item, field) => {
    const v = fieldValue(item, field);
    return v === null || v === undefined || v === '' ? h('span', { class: 'muted' }, '–') : String(v);
  };

  // Herkunft eines Werts: von einer Integration übernommen (Marke DHCP/ARP/NDP/Interface) – ohne Marke = manuell
  const SRC_TAG = { leases: 'DHCP', arp: 'ARP', ndp: 'NDP', reservations: 'RES', interfaces: 'IF', clients: 'UniFi', fixed: 'UniFi', networks: 'UniFi', ptr: 'DNS', ping: 'Ping' };
  const SRC_NAME = { leases: 'OPNsense DHCP-Lease', arp: 'OPNsense ARP', ndp: 'OPNsense NDP', reservations: 'OPNsense DHCP-Reservierung', interfaces: 'OPNsense Interface', clients: 'UniFi (Client)', fixed: 'UniFi (feste IP)', networks: 'UniFi (Netz)', ptr: 'DNS (Reverse-Lookup)', ping: 'Ping (Netz anpingen / Erreichbarkeit prüfen)' };
  function fieldSrc(item, field) {
    if (!item?.field_src) return null;
    try { return (typeof item.field_src === 'string' ? JSON.parse(item.field_src) : item.field_src)?.[field] || null; } catch { return null; }
  }
  // Woher kommt ein Wert und wann? Zeilen „Bezeichnung\tWert“ für die Hinweise (zweispaltig dargestellt)
  const FIELD_LABEL = () => ({ hostname: t('Hostname'), mac: 'MAC', description: t('Beschreibung'), status: t('Status'), name: t('Name'), vlan_id: t('VLAN-ID'), gateway: t('Gateway') });
  function originRows(item, field) {
    const src = fieldSrc(item, field);
    const empty = item[field] === '' || item[field] === null || item[field] === undefined;
    if (src && !empty && !(field === 'status' && item[field] === 'free')) {
      const integ = src.i ? model.integrationNames?.[src.i] : '';
      return [
        `${t('Quelle')}\t${[integ, SRC_NAME[src.s] || src.s].filter(Boolean).join(' · ')}`,
        src.at ? `${t('Übernommen')}\t${when(src.at)} (${ago(src.at)})` : '',
        `${t('Hinweis')}\t${t('selbst ändern macht den Wert manuell')}`
      ].filter(Boolean);
    }
    if (empty) return item.updated_at ? [`${t('Eintrag geändert')}\t${when(item.updated_at)} (${ago(item.updated_at)})`] : [];
    return [`${t('Quelle')}\t${t('von Hand')}`, item.updated_at ? `${t('Eintrag geändert')}\t${when(item.updated_at)} (${ago(item.updated_at)})` : ''].filter(Boolean);
  }
  const originTitle = (item, field, foot = '') => [FIELD_LABEL()[field] || '', ...originRows(item, field), foot].filter(Boolean).join('\n');
  function srcBadge(item, field) {
    const src = fieldSrc(item, field);
    // Keine Herkunft an leeren Werten bzw. am Status „frei“
    if (!src || item[field] === '' || item[field] === null || item[field] === undefined || (field === 'status' && item[field] === 'free')) return null;
    return h('span', { class: `src-tag s-${src.s}`, title: originTitle(item, field) }, SRC_TAG[src.s] || src.s);
  }

  function editCell(item, field, kind) {
    return h('td', {
      class: `ed${GRID[kind].mono.includes(field) ? ' mono' : ''}`, dataset: { field }, title: originTitle(item, field, t('Klicken zum Bearbeiten')),
      onclick: e => { e.stopPropagation(); startEdit(e.currentTarget, item, field, kind); }
    }, cellText(item, field), field === 'mac' ? vendorTag(item.mac) : null, field === 'hostname' && item.device_id ? deviceTag(item) : null, srcBadge(item, field));
  }
  // Adresse gehört zu einem Gerät: Marke mit Sprung zum Gerät
  function deviceTag(a) {
    const d = model.deviceById.get(a.device_id);
    if (!d) return null;
    return h('span', { class: 'chip tiny dev-chip', title: t('Gehört zum Gerät „{0}“ – der Name kommt vom Gerät. Klick: Gerät öffnen', d.name),
      onclick: e => { e.stopPropagation(); openDevice(d.id); } }, icon('mdi-devices', '', 'xs'), t('Gerät'));
  }
  // Markierte Adressen zu einem Gerät (neu oder bestehend)
  function toDeviceDialog(list, done = () => {}) {
    const spaceIds = [...new Set(list.map(a => a.space_id))];
    if (spaceIds.length > 1) return toast(t('Die Adressen liegen in verschiedenen Bereichen'), 'error');
    const devs = model.devices.filter(d => d.space_id === spaceIds[0]);
    const named = list.find(a => a.hostname)?.hostname || '';
    const sel = selectEl([['', t('Neues Gerät …')], ...devs.map(d => [String(d.id), d.name])], devs.find(d => d.name.toLowerCase() === named.toLowerCase())?.id ? String(devs.find(d => d.name.toLowerCase() === named.toLowerCase()).id) : '');
    const name = input(named, { placeholder: t('z. B. iPhone Benjamin') });
    const nameRow = field(t('Name des neuen Geräts'), name, t('wird der Hostname aller dieser Adressen'));
    const sync = () => { nameRow.hidden = !!sel.value; };
    sel.addEventListener('change', sync);
    sync();
    const err = h('div', { class: 'kv-error' });
    const m = openModal({
      title: t('{0} Adressen zu einem Gerät', list.length),
      body: h('div', {}, field(t('Gerät'), sel), nameRow,
        h('div', { class: 'help' }, t('Die MACs der Adressen kommen zum Gerät; künftig bekommt jede Adresse mit einer dieser MACs automatisch den Namen des Geräts.')), err),
      footer: [h('button', { class: 'btn', onclick: () => m.close() }, t('Abbrechen')), h('button', { class: 'btn primary', onclick: async () => {
        try {
          const r = await api('POST', `${API}/devices/from-addresses`, { address_ids: list.map(a => a.id), ...(sel.value ? { device_id: Number(sel.value) } : { name: name.value.trim() }) });
          m.close();
          done();
          toast(t('Zum Gerät „{0}“', r.name));
          await reload();
        } catch (e) { err.textContent = e.message; }
      } }, t('Übernehmen'))]
    });
  }

  function startEdit(td, item, field, kind) {
    if (td.querySelector('input')) return;
    const cur = fieldValue(item, field);
    const old = cur === null || cur === undefined ? '' : String(cur);
    const inp = h('input', { type: 'text', class: `cell-input${GRID[kind].mono.includes(field) ? ' mono' : ''}`, value: old, spellcheck: false });
    const row = td.closest('tr');
    if (row) { markActive(row, pickedFor, item.id); row.classList.add('editing-row'); }
    td.classList.add('editing');
    td.append(inp);
    inp.focus();
    inp.select();
    let done = false;
    const finish = async (save, move, byEnter = false) => {
      if (done) return;
      done = true;
      const value = inp.value.trim();
      let saved = false;
      if (save && value !== old) {
        try {
          applyLocal(kind, [await api('PUT', `${API}/${GRID[kind].endpoint}/${item.id}`, { [field]: value })]);
          saved = true;
        } catch (err) {
          toast(err.message, 'error');
        }
      }
      const fresh = editCell(item, field, kind);
      td.closest('tr')?.classList.remove('editing-row');
      td.replaceWith(fresh);
      // Hostname mit Enter geändert: gleich nachsehen, was das im DNS ändert, und fragen (statt in die nächste Zeile zu springen)
      if (saved && byEnter && kind === 'addresses' && (field === 'hostname' || field === 'dns_alias') && model.dnsState?.servers) {
        if (await askDnsAfterRename(item, old)) return;
      }
      if (move) moveEdit(fresh, move);
    };
    // Enter/↓ nächste Zeile, ↑ vorherige, Tab/→ (am Textende) nächstes Feld, Umschalt+Tab/← (am Textanfang) vorheriges
    inp.addEventListener('keydown', e => {
      const atStart = inp.selectionStart === 0 && inp.selectionEnd === 0;
      const atEnd = inp.selectionStart === inp.value.length && inp.selectionEnd === inp.value.length;
      if (e.key === 'Enter') { e.preventDefault(); finish(true, e.shiftKey ? 'up' : 'down', true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); finish(true, 'down'); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); finish(true, 'up'); }
      else if (e.key === 'ArrowRight' && atEnd) { e.preventDefault(); finish(true, 'next'); }
      else if (e.key === 'ArrowLeft' && atStart) { e.preventDefault(); finish(true, 'prev'); }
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
    nets: { name: 'name', status: 'status', vid: 'vlan_id', vname: 'vlan_name', locobj: 'location_ref', zone: 'zone_id', vgrp: 'vlan_group_id', asn: 'asn_id', site: 'ad_site_id', vrf: 'vrf_id', loc: 'location', dnsdom: 'dns_domain' },
    zones: { level: 'level', desc: 'description', zcolor: 'color', tenant: 'tenant_id' },
    addresses: { host: 'hostname', mac: 'mac', desc: 'description', astatus: 'status', aloc: 'location_ref', dnsalias: 'dns_alias' },
    vlans: { name: 'name', desc: 'description', vstatus: 'status' },
    asns: { name: 'name', desc: 'description', vstatus: 'status', stages: 'stages', tenant: 'tenant_id' },
    sites: { desc: 'description', sloc: 'location', vstatus: 'status', tenant: 'tenant_id' },
    locations: { code: 'code', laddr: 'address', contact: 'contact', ltz: 'timezone', vgrp: 'vlan_group_id', asn: 'asn_id', site: 'ad_site_id', vstatus: 'status', tenant: 'tenant_id' },
    vrfs: { rti: 'rt_import', rte: 'rt_export', desc: 'description', vstatus: 'status', tenant: 'tenant_id' }
  };
  const bulkFieldOf = (kind, colId) => (colId.startsWith('cf-') ? `cf:${colId.slice(3)}` : BULK_COLS[kind]?.[colId]);

  let bulkMore = false; // „Mehr …“ (Felder ausgeblendeter Spalten) aufgeklappt
  // Mehrfach bearbeiten: Eingabefelder stehen in einer eigenen Zeile direkt über den Spalten.
  // Liefert die Aktionsleiste (bar), die Tabellenzeile (row) und die Felder ausgeblendeter Spalten (more).
  function bulkEditor(kind, list, picked, repaint, cols) {
    const cfg = GRID[kind];
    const chosen = list.filter(n => picked.has(n.id));
    // Mandant der Auswahl: nur bei einheitlichem Mandanten dessen Einträge anbieten, sonst nur gemeinsame
    const holders = new Set(chosen.map(n => (kind === 'nets' || kind === 'addresses' ? holderOf(n) : n.tenant_id ?? null)));
    const holder = holders.size === 1 ? [...holders][0] : null;
    const common = field => {
      const vals = new Set(chosen.map(n => { const v = fieldValue(n, field); return v === null || v === undefined ? '' : String(v); }));
      return vals.size === 1 ? { same: true, value: [...vals][0] } : { same: false, value: '' };
    };
    const MIXED = t('Unterschiedliche Werte');
    const KEEP = '__keep';
    const help = t('Platzhalter: {n} laufende Nummer, {n+100}, {o3}/{o4} Oktett, {net} Netz bzw. Adresse. „-“ leert das Feld bei allen.');
    const textInput = field => {
      const c = common(field);
      const el = input(c.value, {
        class: `${cfg.mono.includes(field) ? 'mono' : ''}${c.same ? '' : ' mixed'}`,
        placeholder: c.same ? t('leer') : MIXED,
        title: `${c.same ? (c.value ? t('Bei allen „{0}“.', c.value) : t('Bei allen leer.')) : t('Die Werte sind unterschiedlich und bleiben, solange das Feld leer ist. Etwas eintragen überschreibt sie bei allen.')} ${help}`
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
      const sel = searchableSelect(selectEl(opts, c.same ? c.value : KEEP));
      sel.classList.toggle('mixed', !c.same);
      sel.dataset.initial = c.same ? c.value : KEEP;
      sel.addEventListener('change', () => sel.classList.toggle('dirty', sel.value !== sel.dataset.initial));
      return sel;
    };
    // Alle Felder, die sich gemeinsam ändern lassen
    const controls = new Map();
    const labels = new Map();
    if (Object.keys(cfg.statuses).length) {
      controls.set('status', choice('status', Object.entries(cfg.statuses)));
      labels.set('status', t('Status'));
    }
    if (cfg.zone) { controls.set('zone_id', choice('zone_id', [['', t('keine Zone')], ...zoneOptions(holder)])); labels.set('zone_id', t('Zone')); }
    if (cfg.tenant) { controls.set('tenant_id', choice('tenant_id', tenantOptions())); labels.set('tenant_id', t('Mandant')); }
    for (const [f, label] of [...cfg.fields, ...(cfg.moreFields || [])]) { controls.set(f, textInput(f)); labels.set(f, label); }
    for (const key of cfg.refs || []) { controls.set(key, choice(key, [['', t('erben / keine')], ...refOptions(key, holder)])); labels.set(key, REFS[key]); }
    if (cfg.loc) {
      const locSel = choice('location_ref', [['', t('erben')], ...refOptions('location_id', holder), ['none', t('kein Standort (Transit)')], ['multi', t('mehrere Standorte …')]]);
      locSel.addEventListener('change', () => {
        if (locSel.value !== 'multi') return;
        locSel.value = locSel.dataset.initial;
        multiLocDialog(t('Standorte für {0} {1}', chosen.length, cfg.word[2]), [], ids => {
          const v = `multi:${ids.join(',')}`;
          locSel.append(h('option', { value: v }, t('mehrere: {0}', locNames(ids))));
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
          else if (f in REFS || (cfg.refs || []).includes(f) || f === 'zone_id' || f === 'tenant_id') items[i][f] = el.value ? Number(el.value) : null;
          else if (el.tagName === 'SELECT') items[i][f] = el.value;
          else items[i][f] = expandPattern(el.value.trim(), n, i);
        });
      }
      if (!changes) return toast(t('Keine Änderung'), 'error');
      act(() => api('POST', `${API}/${cfg.endpoint}/bulk`, { items }), r => t('{0} geändert', plural(kind, r.updated)));
    }
    // Zeile direkt unter den Spaltenköpfen
    const shown = new Set();
    const row = h('tr', { class: 'bulk-row' },
      h('td', { class: 'pick bulk-mark', title: t('{0} ausgewählt', chosen.length) }, String(chosen.length)),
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
      ? h('button', { class: 'btn small-btn', onclick: () => (kind === 'nets' ? bulkDeleteNets(chosen, delBtn) : bulkDeleteAddresses(chosen)) }, t('Löschen …'))
      : h('button', {
        class: 'btn small-btn', onclick: async () => {
          if (!await confirmDialog({ message: t('{0} löschen? (Rückgängig möglich)', plural(kind, chosen.length)) })) return;
          picked.clear();
          act(() => api('POST', `${API}/${cfg.endpoint}/bulk-delete`, { ids: chosen.map(x => x.id) }), r => t('{0} gelöscht', plural(kind, r.deleted)));
        }
      }, t('Löschen …'));
    const checkBtn = kind === 'addresses'
      ? h('button', { class: 'btn small-btn', title: t('Markierte Adressen anpingen und per DNS nachschlagen (vom Leitstand-Server aus) – ändert keine Werte; antwortende, im Plan freie Adressen erscheinen im Abgleich (Ping)'), onclick: () => checkDialog(null, chosen.map(a => a.id)) }, t('Erreichbarkeit prüfen'))
      : null;
    // DNS-Einträge (A/AAAA, PTR, weitere Namen) der markierten Adressen gleich übertragen
    const dnsOpenOf = a => ['pending', 'ttl', 'stale'].includes(String(model.dnsState?.states?.[a.id] || '').split('|')[0]);
    // immer zeigen, sobald DNS eingerichtet ist – ausgegraut, wenn bei den markierten nichts offen ist
    const dnsOpenN = chosen.filter(dnsOpenOf).length;
    const dnsBtn = kind === 'addresses' && resCanWriteNow() && model.dnsState?.servers
      ? h('button', { class: 'btn small-btn', disabled: !dnsOpenN,
        title: dnsOpenN ? t('DNS-Einträge der markierten Adressen jetzt abgleichen: fehlende anlegen, nicht mehr gewollte entfernen (A/AAAA, PTR, weitere Namen)') : t('Bei den markierten Adressen ist im DNS nichts offen'),
        onclick: () => pushDnsFor(chosen.filter(dnsOpenOf).map(a => a.id)) }, dnsOpenN ? t('DNS übertragen ({0})', dnsOpenN) : t('DNS übertragen'))
      : null;
    const devBtn = kind === 'addresses' && chosen.length
      ? h('button', { class: 'btn small-btn', title: t('Markierte Adressen einem Gerät zuordnen (z. B. dasselbe Handy in mehreren Netzen)'), onclick: () => toDeviceDialog(chosen, () => picked.clear()) }, t('Zu Gerät …'))
      : null;
    const unlinkBtn = kind === 'addresses' && chosen.some(a => a.device_id)
      ? h('button', { class: 'btn small-btn', title: t('Markierte Adressen vom Gerät lösen (der Name bleibt)'), onclick: () => act(() => api('POST', `${API}/devices/unlink`, { address_ids: chosen.filter(a => a.device_id).map(a => a.id) }), r => t('{0} Adressen vom Gerät gelöst', r.unlinked)) }, t('Vom Gerät lösen'))
      : null;
    const webBtn = kind === 'addresses' && chosen.length && chosen.every(a => writable(a.space))
      ? h('button', { class: 'btn small-btn', title: t('Web-Link neben der IP für alle markierten Adressen setzen oder entfernen'), onclick: () => webLinkDialog(chosen) }, t('Web-Link …'))
      : null;
    const resBtn = kind === 'addresses' && chosen.some(a => scopeOfAddr(a))
      ? h('button', { class: 'btn small-btn', title: t('Markierte als DHCP-Reservierung eintragen (nur mit MAC, in Netzen mit Scope)'), onclick: () => reserveAddrs(chosen) }, t('Reservieren …'))
      : null;
    const owner = kind === 'nets' ? chosen[0]?.parent : null;
    const mergeBtn = owner && chosen.every(n => n.parent === owner)
      ? h('button', { class: 'btn small-btn', onclick: () => mergeDialog(owner, chosen) }, t('Zusammenführen'))
      : null;
    const moreBtn = more
      ? h('button', {
        class: 'btn small-btn', title: t('Felder, deren Spalte ausgeblendet ist'), onclick: e => {
          bulkMore = !bulkMore;
          more.hidden = !bulkMore;
          e.currentTarget.textContent = bulkMore ? t('Weniger') : t('Mehr ({0}) …', hiddenFields.length);
        }
      }, bulkMore ? t('Weniger') : t('Mehr ({0}) …', hiddenFields.length))
      : null;
    const bar = h('div', { class: 'bulk-bar' },
      h('span', { class: 'bulk-count' }, t('{0} ausgewählt', chosen.length)),
      h('span', { class: 'muted small bulk-hint' }, t('Werte in der markierten Zeile über den Spalten ändern – leer bzw. „Unterschiedliche Werte“ bleibt unverändert.')),
      h('span', { class: 'tb-space' }),
      moreBtn,
      h('button', { class: 'btn small-btn primary', onclick: apply }, t('Übernehmen')),
      mergeBtn,
      checkBtn,
      devBtn,
      unlinkBtn,
      webBtn,
      dnsBtn,
      resBtn,
      delBtn,
      h('button', { class: 'icon-btn', title: t('Auswahl aufheben'), onclick: () => { picked.clear(); repaint(); } }, svgIcon('close')));
    return { bar, row, more };
  }

  // Netze löschen – mit dem, was dazugehört: DHCP-Scopes (im Plan, mit ↶ zurückholbar) und Reverse-Zonen,
  // die kein anderes Netz mehr braucht (sofort auf dem DNS-Server, nicht rückgängig zu machen)
  async function deleteNets(nets, mode, message, next) {
    let rel = [];
    try { rel = await Promise.all(nets.slice(0, 50).map(n => api('GET', `${API}/nets/related?net_id=${n.id}&mode=${mode}`).catch(() => null))); } catch { rel = []; }
    rel = rel.filter(Boolean);
    const scopes = rel.flatMap(r => r.scopes);
    const zones = [...new Map(rel.map(r => r.reverse).filter(z => z?.exists && z.can && !z.others).map(z => [z.zone_id, z])).values()];
    const addrs = mode === 'all' ? nets.reduce((n, x) => n + addrsIn(x).length, 0) : 0;
    // nur das Netz entfernen, ohne übergeordnetes Netz: dessen direkte Adressen hätten danach keinen Platz mehr
    const lost = mode === 'net' ? nets.filter(x => !x.parent).reduce((n, x) => n + addrsIn(x).filter(a => !x.children.some(c => c.fam === a.fam && a.v >= c.first && a.v <= c.last)).length, 0) : 0;
    const scopeChk = h('input', { type: 'checkbox', checked: true });
    const zoneChks = zones.map(z => ({ z, el: h('input', { type: 'checkbox' }) }));
    const body = h('div', {},
      h('p', { class: 'confirm-text' }, message),
      scopes.length || zones.length || addrs ? h('div', { class: 'rel-box' },
        h('div', { class: 'section-title' }, t('Was dazugehört')),
        scopes.length ? h('label', { class: 'check-row' }, scopeChk, h('span', {},
          scopes.length === 1 ? t('DHCP-Scope {0} mitlöschen', `${scopes[0].network.network}/${scopes[0].network.prefix}`) : t('{0} DHCP-Scopes mitlöschen', scopes.length),
          h('span', { class: 'muted small block' }, t('Im Plan sofort, rückgängig mit ↶. Auf dem DHCP-Server beim nächsten Übertragen (bei „sofort übertragen“ gleich).')))) : null,
        ...zoneChks.map(({ z, el }) => h('label', { class: 'check-row' }, el, h('span', {},
          t('Reverse-Zone {0} auf {1} löschen', z.name, z.server),
          h('span', { class: 'muted small block danger-text' }, t('Kein anderes Netz braucht sie mehr. Wird sofort auf dem DNS-Server gelöscht, samt eigener Einträge darin – nicht rückgängig zu machen.'))))),
        addrs ? h('div', { class: 'muted small' }, t('DNS: Die A-/PTR-Einträge der {0} Adressen verschwinden beim nächsten Übertragen (bzw. sofort bei „automatisch“).', addrs)) : null) : null,
      lost ? h('p', { class: 'small danger-text' }, t('Achtung: {0} Adressen liegen direkt in diesem Netz und danach in keinem Netz mehr – im Baum sind sie dann nicht mehr zu sehen (wiederzufinden unter Daten › Adressen ohne Netz). Besser „samt Adressen löschen“.', lost)) : null);
    if (!await confirmDialog({ message: body, confirmText: mode === 'all' ? t('Löschen') : t('Entfernen') })) return;
    picked.clear();
    const withScopes = scopes.length && scopeChk.checked;
    const r = await act(() => (nets.length === 1
      ? api('DELETE', `${API}/nets/${nets[0].id}?${new URLSearchParams({ ...(mode === 'all' ? { mode: 'all' } : {}), ...(withScopes ? { scopes: '1' } : {}) })}`)
      : api('POST', `${API}/nets/bulk-delete`, { ids: nets.map(n => n.id), mode, scopes: !!withScopes })),
    x => [nets.length === 1 ? (mode === 'all' ? t('Netz gelöscht') : t('Netz entfernt')) : t('{0} gelöscht', plural('nets', x.deleted ?? nets.length)), x.scopes ? t('{0} DHCP-Scopes entfernt', x.scopes) : ''].filter(Boolean).join(' · '), next);
    if (!r) return;
    for (const { z, el } of zoneChks) {
      if (!el.checked) continue;
      await act(() => api('DELETE', `${API}/dns/zones/${z.zone_id}`), t('Reverse-Zone {0} gelöscht', z.name));
    }
  }

  function bulkDeleteNets(nets, anchor) {
    const withKids = nets.some(n => n.children.length || addrsIn(n).length);
    const run = mode => () => deleteNets(nets, mode, mode === 'all'
      ? t('{0} Netze samt allen Unternetzen und Adressen endgültig löschen?', nets.length)
      : t('{0} Netze entfernen?{1}', nets.length, withKids ? t(' Ihre Unternetze und Adressen bleiben erhalten.') : ''));
    menuAt(anchor, withKids
      ? [{ label: t('Nur die Netze entfernen (Inhalt bleibt)'), icon: 'mdi-arrow-collapse-up', run: run('net') },
        { label: t('Netze samt Unternetzen und Adressen löschen'), icon: 'mdi-trash-can-outline', danger: true, run: run('all') }]
      : [{ label: t('{0} Netze löschen', nets.length), icon: 'mdi-trash-can-outline', danger: true, run: run('net') }]);
  }

  async function bulkDeleteAddresses(addrs) {
    if (!await confirmDialog({ message: t('{0} aus dem Netzplan löschen?', plural('addresses', addrs.length)) })) return;
    picked.clear();
    act(() => api('POST', `${API}/addresses/bulk-delete`, { ids: addrs.map(a => a.id) }), r => t('{0} gelöscht', plural('addresses', r.deleted)));
  }

  // Bereinigen: Adresse bleibt im Plan, wird aber wieder frei (statt sie zu löschen)
  function clearAddressesDialog(addrs) {
    const res = addrs.filter(a => a.dhcp_res).length;
    const devs = addrs.filter(a => a.device_id).length;
    const full = h('input', { type: 'checkbox', checked: true });
    const label = addrs.length === 1 ? `${addrs[0].address}${addrs[0].hostname ? ` (${addrs[0].hostname})` : ''}` : plural('addresses', addrs.length);
    const m = openModal({
      title: t('{0} bereinigen', label),
      body: h('div', {},
        h('p', {}, t('Die Adresse bleibt im Netzplan, ist danach aber wieder frei – als wäre sie nie benutzt worden.')),
        h('ul', { class: 'small' },
          h('li', {}, t('Status → Frei; Hostname, MAC, weitere Namen und Web-Link werden geleert')),
          h('li', {}, t('Ping- und DNS-Ergebnisse sowie die Herkunft (Integration) werden entfernt')),
          devs ? h('li', {}, addrs.length === 1 ? t('Wird vom Gerät gelöst – das Gerät selbst bleibt') : t('{0} von einem Gerät gelöst – das Gerät selbst bleibt', devs)) : null,
          res ? h('li', {}, res === 1 ? t('Die DHCP-Reservierung wird entfernt – beim nächsten Übertragen auch auf dem DHCP-Server') : t('{0} DHCP-Reservierungen werden entfernt – beim nächsten Übertragen auch auf dem DHCP-Server', res)) : null,
          h('li', {}, t('DNS: A/PTR verschwinden beim nächsten Übertragen (bzw. sofort bei „automatisch“)'))),
        h('label', { class: 'check-row' }, full, h('span', {}, t('Auch Beschreibung, Standort und Attribute leeren'))),
        h('p', { class: 'muted small' }, t('Meldet eine Integration das Gerät weiter an dieser Adresse, kommt es beim nächsten Abruf wieder. Rückgängig: ↶ bzw. Zeitmaschine.'))),
      footer: [h('button', { class: 'btn', onclick: () => m.close() }, t('Abbrechen')), h('button', { class: 'btn primary', onclick: () => {
        m.close();
        picked.clear();
        act(() => api('POST', `${API}/addresses/clear`, { ids: addrs.map(a => a.id), full: full.checked }), r => t('{0} bereinigt', plural('addresses', r.cleared)));
      } }, t('Bereinigen'))]
    });
  }

  // ---------- Attribute kopieren / einfügen (Strg+C / Strg+V) ----------

  let clip = null;
  let tableCtx = null; // { kind, list, picked, active } der gerade angezeigten Tabelle
  let activeRow = { owner: null, id: null }; // angeklickte Zeile, bleibt über Neuladen erhalten

  const showValue = (kind, f, v) => {
    if (f === 'location_ref') {
      if (!v) return t('erben');
      if (v === 'none') return t('kein Standort (Transit)');
      return String(v).startsWith('multi:') ? t('mehrere: {0}', locNames(String(v).slice(6).split(',').map(Number))) : refName('location_id', Number(v));
    }
    if (f === 'zone_id') return v ? zoneOf(Number(v))?.name || '?' : t('keine Zone');
    if (f === 'tenant_id') return v ? tenantNameOf(Number(v)) : t('global');
    if (v === '' || v === null || v === undefined) return f in REFS ? t('erben') : t('leer');
    return f === 'status' ? GRID[kind].statuses[v] : f in REFS ? refName(f, Number(v), true) : String(v);
  };

  function copyAttrs(item, kind) {
    const cfg = GRID[kind];
    clip = { kind, from: cfg.label(item), values: Object.fromEntries(cfg.copy.map(([f]) => [f, fieldValue(item, f) ?? ''])) };
    copyText(cfg.copy.map(([f, l]) => `${l}: ${showValue(kind, f, clip.values[f])}`).join('\n')).catch(() => {});
    toast(t('Attribute von {0} kopiert', clip.from));
  }

  function pasteDialog(kind, targets) {
    if (!clip) return toast(t('Zuerst eine Zeile mit Strg+C kopieren'), 'error');
    if (clip.kind !== kind) return toast(t('Kopiert wurde {0} – Einfügen nur in dieselbe Art von Zeile', clip.kind === 'nets' ? t('ein Netz') : t('eine Adresse')), 'error');
    if (!targets.length) return toast(t('Zuerst eine Zeile anklicken oder Zeilen anhaken'), 'error');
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
      if (!fields.length) return toast(t('Bitte mindestens ein Attribut wählen'), 'error');
      try { localStorage.setItem(memKey, JSON.stringify(fields)); } catch { /* egal */ }
      const items = targets.map(n => Object.assign({ id: n.id }, ...fields.map(f => (f === 'location_ref' ? locBody(clip.values[f]) : { [f]: clip.values[f] }))));
      act(() => api('POST', `${API}/${cfg.endpoint}/bulk`, { items }), r => t('Attribute in {0} eingefügt', plural(kind, r.updated)), () => { modal.close(); return null; });
    };
    const modal = openModal({
      title: t('Attribute einfügen in {0}', targets.length === 1 ? cfg.label(targets[0]) : plural(kind, targets.length)),
      body: h('div', { class: 'paste-dialog' },
        h('p', { class: 'muted small' }, t('Kopiert von {0}. Welche Attribute sollen übernommen werden?', clip.from)),
        boxes.map(b => b.row),
        h('div', { class: 'paste-quick' },
          h('button', { class: 'btn small-btn', onclick: () => boxes.forEach(b => { b.box.checked = true; }) }, t('Alle')),
          h('button', { class: 'btn small-btn', onclick: () => boxes.forEach(b => { b.box.checked = false; }) }, t('Keine'))))
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Einfügen'), save)));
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
  // ---------- Tabellen: Filter, Sortierung, Seiten ----------

  const PAGE_KEY = 'leitstand.ipam.pagesize';
  // Netze je Zeile in den Übersichten (Zonen, Standorte, VRFs …) – der Rest über „weitere“
  const CHIPS_KEY = 'leitstand.ipam.netchips';
  const chipLimit = () => { try { const v = Number(localStorage.getItem(CHIPS_KEY)); return Number.isFinite(v) && v > 0 ? v : 3; } catch { return 3; } };
  const THEME_KEY = 'leitstand.ipam.theme';
  const DENSE_KEY = 'leitstand.ipam.dense';
  const ADDMODE_KEY = 'leitstand.ipam.addmode'; // Vorauswahl in „Adressen hinzufügen“
  const MAPSTYLE_KEY = 'leitstand.ipam.mapstyle'; // Raster: 'band' (Pool als Band, Reservierung als Rahmen) | 'classic' (Schraffur)
  // feine Trennlinien zwischen den Spalten: Spaltenköpfe / Datenzeilen (je an/aus)
  const LINES_HEAD_KEY = 'leitstand.ipam.lineshead';
  const LINES_DATA_KEY = 'leitstand.ipam.linesdata';
  const ZOOM_L_KEY = 'leitstand.ipam.zoom-left';
  // Transparenz (je Browser): Deckkraft und Glas-Unschärfe des Netzplans, Abdunklung/Unschärfe des Hintergrunds, Startseite ausblenden
  const LOOK = {
    alpha: ['leitstand.ipam.alpha', '92'], panelBlur: ['leitstand.ipam.panel-blur', '12'],
    dim: ['leitstand.ipam.bg-dim', '35'], bgBlur: ['leitstand.ipam.bg-blur', '0'], hidePage: ['leitstand.ipam.hide-page', '1']
  };
  const look = k => loadPref(LOOK[k][0], LOOK[k][1]);
  const ZOOM_R_KEY = 'leitstand.ipam.zoom-right';
  // Gedämpfte Farbthemen: [id, Name, Hintergrund, Text, Akzent]
  const THEMES = () => [
    ['', t('Leitstand (Standard)'), '#14181f', '#dde2e8', '#8ea3c0'],
    ['graphite', t('Graphit'), '#18191b', '#e1e2e4', '#a3a8b0'],
    ['midnight', t('Mitternacht'), '#0e1320', '#dbe3f0', '#7f9cc9'],
    ['forest', t('Wald'), '#111815', '#dde6df', '#8fb39a'],
    ['sand', t('Sand'), '#1b1713', '#ebe3d8', '#c4a67e'],
    ['plum', t('Pflaume'), '#18131d', '#e6dfec', '#b39ac4'],
    ['contrast', t('Hoher Kontrast'), '#08090b', '#ffffff', '#9fc3ff']
  ];
  const loadPref = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
  function applyTheme() {
    const theme = loadPref(THEME_KEY, '');
    overlay.className = overlay.className.split(' ').filter(c => !c.startsWith('theme-') && !['dense', 'lines-head', 'lines-data', 'map-band'].includes(c)).join(' ');
    if (loadPref(MAPSTYLE_KEY, 'band') === 'band') overlay.classList.add('map-band');
    if (theme) overlay.classList.add(`theme-${theme}`);
    if (loadPref(DENSE_KEY, '0') === '1') overlay.classList.add('dense');
    if (loadPref(LINES_HEAD_KEY, '1') === '1') overlay.classList.add('lines-head');
    if (loadPref(LINES_DATA_KEY, '1') === '1') overlay.classList.add('lines-data');
    const sideW = Number(loadPref('leitstand.ipam.sidew', '0'));
    if (sideW) overlay.style.setProperty('--side-w', `${sideW}px`);
    // Textgröße links (Baum) und rechts (Ansicht), in Prozent
    overlay.style.setProperty('--zoom-l', String(Number(loadPref(ZOOM_L_KEY, '100')) / 100));
    overlay.style.setProperty('--zoom-r', String(Number(loadPref(ZOOM_R_KEY, '100')) / 100));
    overlay.style.setProperty('--ipam-alpha', String(Number(look('alpha')) / 100));
    overlay.style.setProperty('--ipam-panel-blur', `${Number(look('panelBlur'))}px`);
    overlay.style.setProperty('--ipam-dim', String(Number(look('dim')) / 100));
    overlay.style.setProperty('--ipam-bg-blur', `${Number(look('bgBlur'))}px`);
    document.body.classList.toggle('ipam-hide-page', !!instance && look('hidePage') === '1');
  }
  const PAGE_SIZES = [256, 512, 1024, 2048, 4096, 8192];
  const pageSize = () => { try { return Number(localStorage.getItem(PAGE_KEY)) || 4096; } catch { return 4096; } };
  const views = new Map(); // je Tabellenart: Filter, Sortierung, Seite
  const viewOf = kind => {
    if (!views.has(kind)) views.set(kind, { q: '', status: new Set(), ping: '', dns: '', sort: null, page: 0, colq: {} });
    return views.get(kind);
  };
  const STATUS_ORDER = { free: 0, planned: 1, reserved: 2, assigned: 3, used: 3, dhcp: 4, active: 0, deprecated: 3 };
  const seenAt = a => { const x = model.seen.get(`${a.space_id}:${a.family}:${a.address}`); return [x?.last_seen, a.ping_ok === 1 ? a.ping_at : null].filter(Boolean).sort().pop() || ''; };
  // Sortierwert einer Spalte: Netze/Adressen numerisch, sonst Feldwert bzw. Anzeigename
  function sortValue(kind, col, item) {
    if (col === 'net') return item.n;
    if (col === 'addr') return item.v;
    if (col === 'size') return item.size;
    if (col === 'use' && kind === 'nets') return usage(item).pct;
    if (col === 'ping') return item.ping_ok === 1 ? item.ping_ms ?? 0 : item.ping_ok === 0 ? 1e9 : 2e9;
    if (col === 'seen') return seenAt(item);
    if (['status', 'astatus', 'vstatus'].includes(col)) return STATUS_ORDER[item.status] ?? 9;
    if (col === 'vid') return item.vid ?? item.vlan_id ?? null;
    if (col === 'asn' && kind === 'asns') return item.asn;
    if (col === 'locobj' || col === 'aloc') return locText(effLocation(item)) || '';
    if (col === 'zone') return zoneOf(item.zone_id)?.name || '';
    if (col === 'tenant') return tenantNameOf(item.tenant_id);
    if (col === 'stages') return item.stages || '';
    if (col === 'ups' || col === 'peers' || col === 'behind') {
      const ls = model.asnLinks.filter(l => (col === 'ups' ? l.asn_id === item.id && l.kind === 'transit' : col === 'behind' ? l.upstream_id === item.id && l.kind === 'transit'
        : l.kind === 'peering' && (l.asn_id === item.id || l.upstream_id === item.id)));
      return col === 'behind' ? ls.length : ls.map(l => model.asns.get(l.asn_id === item.id ? l.upstream_id : l.asn_id)?.asn).sort().join(',');
    }
    if (col === 'znets') return netIndex().byZone.get(item.id)?.length || 0;
    if (col === 'lnets' || col === 'ltotal') { const x = netIndex().loc.get(item.id); return col === 'ltotal' ? x?.total || 0 : (x?.nets.length || 0) + (x?.addrs.length || 0); }
    const f = bulkFieldOf(kind, col);
    if (f) {
      if (f in REFS) return refName(f, inherited(item, f).id) || '';
      if (f.startsWith('cf:')) return cfValue(item, cfFor(kind).find(x => `cf:${x.key}` === f) || { key: f.slice(3) }).value || '';
      return fieldValue(item, f) ?? '';
    }
    return item[col] ?? item.name ?? '';
  }
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  function compare(a, b) {
    const empty = v => v === null || v === undefined || v === '';
    if (empty(a) && empty(b)) return 0;
    if (empty(a)) return 1; // Leere immer ans Ende
    if (empty(b)) return -1;
    if (typeof a === 'bigint' || typeof b === 'bigint' || (typeof a === 'number' && typeof b === 'number')) return a < b ? -1 : a > b ? 1 : 0;
    return collator.compare(String(a), String(b));
  }
  // Gemerkte Spaltenbreiten je Tabellenart: beim Wechsel zwischen Netzen bleiben die Spalten so breit wie zuletzt
  // und werden nur breiter, wenn der Inhalt nicht hineinpasst („Spalten anpassen → Zurücksetzen“ vergisst sie)
  const COLW_KEY = 'leitstand.ipam.colw';
  const MAX_AUTO_W = 420; // gemerkte Mindestbreite je Spalte höchstens so breit – längerer Inhalt darf die Spalte trotzdem breiter machen
  function stableWidths(kind, next) {
    let all;
    try { all = JSON.parse(localStorage.getItem(COLW_KEY) || '{}') || {}; } catch { all = {}; }
    if (next === undefined) return Object.fromEntries(Object.entries(all[kind] || {}).map(([k, w]) => [k, Math.min(Number(w) || 0, MAX_AUTO_W)]));
    if (next === null) delete all[kind]; else all[kind] = next;
    try { localStorage.setItem(COLW_KEY, JSON.stringify(all)); } catch { /* egal */ }
    return next;
  }

  // Text einer Zelle für den Spaltenfilter (so, wie er in der Tabelle zu sehen ist)
  function filterText(kind, col, item) {
    if (col === 'net') return `${item.network}/${item.prefix}`;
    if (col === 'addr') return item.address || '';
    if (col === 'mac') return `${item.mac || ''} ${macHexOf(item.mac)} ${vendorText(item.mac)}`.trim();
    if (['status', 'astatus', 'vstatus'].includes(col)) return GRID[kind]?.statuses?.[item.status] || item.status || '';
    if (col === 'ping') return item.ping_ok === 1 ? `online ${item.ping_ms ?? ''} ms` : item.ping_ok === 0 ? 'offline' : '';
    if (col === 'seen') { const v = seenAt(item); return v ? when(v) : ''; }
    if (col === 'asn' && kind === 'asns') return `AS${item.asn}`;
    if (col === 'use' && kind === 'nets') return `${usage(item).pct} %`;
    const v = sortValue(kind, col, item);
    return v === null || v === undefined ? '' : String(v);
  }
  // Spaltenfilter: Text enthält · =Text genau · !Text enthält nicht · - leer · * nicht leer
  function colMatch(value, q) {
    const v = String(value).toLowerCase();
    if (q === '-') return v === '';
    if (q === '*') return v !== '';
    if (q.startsWith('!')) return !v.includes(q.slice(1));
    if (q.startsWith('=')) return v === q.slice(1);
    return v.includes(q);
  }

  // Volltext über die Werte eines Eintrags (inkl. eigener Felder und Standort)
  function matches(item, q) {
    const qMac = macQuery(q);
    if (qMac && item.mac && macHexOf(item.mac).includes(qMac)) return true;
    const parts = [item.network ? `${item.network}/${item.prefix}` : '', item.address || ''];
    for (const v of Object.values(item)) if (typeof v === 'string' || typeof v === 'number') parts.push(v);
    parts.push(...Object.values(item.cf || {}));
    if (item.kind === 'net' || item.kind === 'addr') parts.push(locText(effLocation(item)));
    if (item.asn) parts.push(`AS${item.asn}`);
    if (item.mac) parts.push(vendorText(item.mac));
    return parts.join(' ').toLowerCase().includes(q);
  }

  // Netz- bzw. Adress-Spalte so breit wie die längste Adresse
  const addrWidth = (list, kind) => {
    const len = Math.max(9, ...list.map(x => (kind === 'nets' ? x.network : x.address)?.length || 0));
    return `${Math.ceil(len * 8.4) + (kind === 'nets' ? 58 : 22)}px`;
  };

  // ---------- Spaltengruppen und Spaltenbreiten (je Tabellenart, in diesem Browser gemerkt) ----------
  const GROUPS_KEY = 'leitstand.ipam.colgroups';
  const MANUALW_KEY = 'leitstand.ipam.colmanual';
  const readJson = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch { return {}; } };
  const writeJson = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* egal */ } };
  const colGroups = kind => (readJson(GROUPS_KEY)[kind] || []).filter(g => g && Array.isArray(g.cols));
  function saveColGroups(kind, list) {
    const all = readJson(GROUPS_KEY);
    const clean = list.filter(g => g.cols.length);
    if (clean.length) all[kind] = clean; else delete all[kind];
    writeJson(GROUPS_KEY, all);
  }
  const manualWidths = kind => readJson(MANUALW_KEY)[kind] || {};
  function setManualWidth(kind, col, w) {
    const all = readJson(MANUALW_KEY);
    const m = all[kind] || {};
    if (w === null) {
      delete m[col];
      // „automatisch“ heißt: nach dem jetzigen Inhalt – die bisher gemerkte (nur wachsende) Breite vergessen
      const rem = stableWidths(kind);
      if (col in rem) { delete rem[col]; stableWidths(kind, rem); }
      delete seenWidths[kind]?.[col];
    } else m[col] = Math.round(w);
    if (Object.keys(m).length) all[kind] = m; else delete all[kind];
    writeJson(MANUALW_KEY, all);
  }
  let resizing = false;
  // Rechteste Spalte auf den freien Platz verbreitern (ihre eigentliche Breite bleibt in data-natural)
  // Platz, den die Tabelle ohne waagrechtes Scrollen hat (Rahmen wächst mit der Tabelle mit – daher am Elternelement messen)
  const tableRoom = wrap => (wrap.parentElement?.clientWidth || wrap.clientWidth) - (wrap.offsetWidth - wrap.clientWidth);
  function fillRight(root) {
    const table = root.querySelector('table.ipam-table.manual');
    const wrap = table?.closest('.ipam-table-wrap');
    const last = table?.querySelector('colgroup')?.lastElementChild;
    if (!table || !wrap || !last) return;
    const natural = parseFloat(last.style.width) || 0;
    last.dataset.natural = String(natural);
    const free = tableRoom(wrap) - table.offsetWidth;
    if (free > 1) {
      last.style.width = `${natural + free}px`;
      table.style.width = `${table.offsetWidth + free}px`;
    }
  }
  // zuletzt angezeigte Breiten je Tabelle (damit beim Ziehen nichts springt)
  const seenWidths = {};
  // Griff am rechten Rand des Spaltenkopfs: ziehen = Breite, Doppelklick = wieder automatisch
  function resizeHandle(kind, c) {
    return h('span', {
      class: 'col-rs', title: t('Ziehen: Breite ändern · Doppelklick: automatische Breite'),
      onclick: e => e.stopPropagation(),
      ondblclick: e => { e.stopPropagation(); setManualWidth(kind, c.col, null); render(); },
      onpointerdown: e => {
        if (e.button !== 0) return;
        e.preventDefault(); e.stopPropagation();
        const th = e.currentTarget.closest('th');
        const table = th.closest('table');
        const idx = [...th.parentElement.children].indexOf(th);
        const colEl = table.querySelector('colgroup')?.children[idx];
        const startX = e.clientX;
        // Textgröße der Ansicht (CSS-zoom): Bildschirm-Pixel ↔ Layout-Pixel umrechnen
        const ratio = (th.getBoundingClientRect().width / (th.offsetWidth || 1)) || 1;
        const startW = th.offsetWidth;
        // alle Spalten auf ihre aktuelle Breite festhalten, damit nur die gezogene sich ändert
        const heads = [...th.parentElement.children];
        const cs = [...(table.querySelector('colgroup')?.children || [])];
        // aktuelle Breiten messen, dann auf festes Layout umschalten – so bewegt sich nur der gezogene Rand
        const widths = heads.map(x => x.offsetWidth);
        heads.forEach((x, i) => { if (cs[i]) cs[i].style.width = `${widths[i]}px`; x.style.minWidth = ''; });
        table.style.width = `${widths.reduce((sum, x) => sum + x, 0)}px`;
        table.classList.add('manual');
        // Breiten der übrigen Spalten merken, damit sie nach dem Loslassen genau so bleiben
        const keep = {};
        heads.forEach((x, i) => { const id = x.dataset.col; if (id) keep[id] = widths[i]; });
        { const lc = cs[cs.length - 1]; const id = heads[heads.length - 1]?.dataset.col; if (id && lc?.dataset.natural) keep[id] = Number(lc.dataset.natural) || keep[id]; }
        const baseTable = table.offsetWidth;
        const wrapEl = table.closest('.ipam-table-wrap');
        const lastCol = cs[cs.length - 1];
        const isLast = colEl === lastCol;
        const lastStart = lastCol ? widths[cs.length - 1] : 0;
        const lastNatural = lastCol ? Math.min(lastStart, Number(lastCol.dataset.natural) || lastStart) : 0;
        resizing = true;
        document.body.classList.add('col-resizing');
        let w = startW;
        const move = ev => {
          w = Math.max(36, startW + (ev.clientX - startX) / ratio);
          if (colEl) colEl.style.width = `${w}px`;
          let tw = baseTable + w - startW;
          // rechteste Spalte gleicht aus: wird links etwas schmaler, wird sie breiter – und umgekehrt bis zu ihrer eigentlichen Breite
          if (lastCol && !isLast && wrapEl) {
            const avail = tableRoom(wrapEl);
            let lw = lastStart;
            if (tw < avail) { lw = lastStart + (avail - tw); tw = avail; }
            else if (tw > avail && lastStart > lastNatural) { const cut = Math.min(tw - avail, lastStart - lastNatural); lw = lastStart - cut; tw -= cut; }
            lastCol.style.width = `${lw}px`;
          }
          table.style.width = `${tw}px`;
        };
        const up = () => {
          document.removeEventListener('pointermove', move);
          document.removeEventListener('pointerup', up);
          document.body.classList.remove('col-resizing');
          seenWidths[kind] = { ...(seenWidths[kind] || {}), ...keep };
          setManualWidth(kind, c.col, w);
          setTimeout(() => { resizing = false; render(); });
        };
        document.addEventListener('pointermove', move);
        document.addEventListener('pointerup', up);
      }
    });
  }
  function toggleGroup(kind, id) {
    const list = colGroups(kind);
    const g = list.find(x => x.id === id);
    if (!g) return;
    g.collapsed = !g.collapsed;
    saveColGroups(kind, list);
    render();
  }
  // Kopfzeile über den Spaltenköpfen: Gruppenname mit Auf-/Zuklappen
  function groupHeadRow(kind, vcols) {
    const cells = [h('th', { class: 'pick grp-head-empty' })];
    for (let i = 0; i < vcols.length; i++) {
      const c = vcols[i];
      if (!c.group) { cells.push(h('th', { class: 'grp-head-empty' })); continue; }
      let span = 1;
      while (!c.stub && vcols[i + span]?.group === c.group && !vcols[i + span].stub) span++;
      const g = c.group;
      cells.push(h('th', { class: `grp-head${g.collapsed ? ' closed' : ''}`, colSpan: span },
        h('button', {
          class: 'grp-toggle', title: g.collapsed ? t('Gruppe „{0}“ aufklappen', g.name) : t('Gruppe „{0}“ zuklappen', g.name),
          onclick: e => { e.stopPropagation(); toggleGroup(kind, g.id); }
        }, h('span', { class: 'grp-caret' }, g.collapsed ? '▸' : '▾'), h('span', {}, g.name), g.collapsed ? h('span', { class: 'muted' }, ` (${g.cols.length})`) : null)));
      i += span - 1;
    }
    return h('tr', { class: 'grp-row' }, cells);
  }
  function nameDialog(title, value, onOk) {
    const inp = input(value, { placeholder: t('z. B. Owner') });
    const m = openModal({ title, body: field(t('Name der Gruppe'), inp) });
    const ok = () => { const v = inp.value.trim(); if (!v) return toast(t('Bitte einen Namen eingeben'), 'error'); m.close(); onOk(v); };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') ok(); });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Übernehmen'), ok)));
    setTimeout(() => inp.focus(), 30);
  }
  // Rechtsklick auf einen Spaltenkopf
  function colMenu(kind, c, cols, allCols) {
    const list = colGroups(kind);
    const g = c.stub ? c.group : list.find(x => x.cols.includes(c.col));
    const anyManual = Object.keys(manualWidths(kind)).length > 0;
    const save = next => { saveColGroups(kind, next); render(); };
    const items = [];
    if (c.stub) {
      items.push({ label: t('Gruppe „{0}“ aufklappen', g.name), icon: 'mdi-arrow-expand-horizontal', run: () => toggleGroup(kind, g.id) });
    } else if (g) {
      items.push({ label: t('Gruppe „{0}“ zuklappen', g.name), icon: 'mdi-arrow-collapse-horizontal', run: () => toggleGroup(kind, g.id) });
      items.push({ label: t('Aus Gruppe „{0}“ entfernen', g.name), icon: 'mdi-minus-box-outline', run: () => { g.cols = g.cols.filter(x => x !== c.col); save(list); } });
    } else {
      items.push({
        label: t('Neue Gruppe mit dieser Spalte …'), icon: 'mdi-table-column-plus-after',
        run: () => nameDialog(t('Neue Spaltengruppe'), '', name => save([...list, { id: `g${Date.now().toString(36)}`, name, cols: [c.col], collapsed: false }]))
      });
      for (const x of list) items.push({ label: t('Zu Gruppe „{0}“ hinzufügen', x.name), icon: 'mdi-plus-box-outline', run: () => { x.cols.push(c.col); save(list); } });
    }
    if (g) {
      items.push({ label: t('Gruppe umbenennen …'), icon: 'mdi-pencil-outline', run: () => nameDialog(t('Gruppe umbenennen'), g.name, name => { list.find(x => x.id === g.id).name = name; save(list); }) });
      items.push({ label: t('Gruppe auflösen'), icon: 'mdi-ungroup', run: () => save(list.filter(x => x.id !== g.id)) });
    }
    items.push({ label: t('Gruppen verwalten …'), icon: 'mdi-table-cog', run: () => groupsDialog(kind, allCols) });
    items.push({ sep: true });
    items.push({ label: t('Breite automatisch'), icon: 'mdi-arrow-expand-horizontal', on: !!manualWidths(kind)[c.col], run: () => { setManualWidth(kind, c.col, null); render(); } });
    items.push({ label: t('Alle Breiten automatisch'), icon: 'mdi-table-refresh', on: anyManual, run: () => { const all = readJson(MANUALW_KEY); delete all[kind]; writeJson(MANUALW_KEY, all); render(); } });
    return items;
  }
  // Gruppen einer Tabelle verwalten: Name und Spalten je Gruppe
  function groupsDialog(kind, allCols) {
    let list = colGroups(kind).map(g => ({ ...g, cols: [...g.cols] }));
    const box = h('div', { class: 'grp-dialog' });
    const paint = () => {
      const taken = id => list.find(g => g.cols.includes(id));
      box.replaceChildren(
        list.length ? null : h('p', { class: 'muted' }, t('Noch keine Gruppen. Spalten einer Gruppe stehen nebeneinander und lassen sich mit einem Klick zu einer Sammelspalte zuklappen; Suche und Filter berücksichtigen sie weiterhin.')),
        ...list.map(g => h('div', { class: 'grp-card' },
          h('div', { class: 'grp-card-head' },
            input(g.name, { class: 'grp-name', oninput: e => { g.name = e.target.value; } }),
            h('label', { class: 'check-row small' }, h('input', { type: 'checkbox', checked: !!g.collapsed, onchange: e => { g.collapsed = e.target.checked; } }), h('span', {}, t('zugeklappt'))),
            h('button', { class: 'btn small-btn', onclick: () => { list = list.filter(x => x !== g); paint(); } }, t('Auflösen'))),
          h('div', { class: 'grp-cols' }, allCols.map(c => {
            const other = taken(c.col);
            return h('label', { class: `check-row small${other && other !== g ? ' muted' : ''}`, title: other && other !== g ? t('Bereits in Gruppe „{0}“', other.name) : '' },
              h('input', {
                type: 'checkbox', checked: g.cols.includes(c.col), disabled: !!other && other !== g,
                onchange: e => { if (e.target.checked) g.cols.push(c.col); else g.cols = g.cols.filter(x => x !== c.col); paint(); }
              }), h('span', {}, c.head));
          })))),
        h('button', { class: 'btn small-btn', onclick: () => { list.push({ id: `g${Date.now().toString(36)}`, name: t('Gruppe {0}', list.length + 1), cols: [], collapsed: false }); paint(); } }, t('+ Neue Gruppe')));
    };
    paint();
    const m = openModal({ title: t('Spaltengruppen'), wide: true, body: box });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Speichern'), () => {
      if (list.some(g => !g.name.trim())) return toast(t('Jede Gruppe braucht einen Namen'), 'error');
      saveColGroups(kind, list.map(g => ({ ...g, name: g.name.trim() })));
      m.close();
      render();
    })));
  }

  function gridTable({ kind, list: fullList, ownerKey, cols: allCols, extraRows = [], rowClass = () => '', rowMenu = () => [] }) {
    const defaults = hiddenDefaults(kind);
    const cols = arrange(`table-${kind}`, allCols.map(c => ({ ...c, id: c.col, hidden: defaults.get(c.col) })));
    // Spaltengruppen (zuklappbar wie in Excel) und von Hand gesetzte Breiten – je Tabellenart gemerkt
    const groups = colGroups(kind).filter(g => g.cols.some(id => cols.some(c => c.col === id)));
    const groupOf = new Map();
    for (const g of groups) for (const id of g.cols) if (!groupOf.has(id)) groupOf.set(id, g);
    const manual = manualWidths(kind);
    const stubs = new Map();
    const stubText = (g, item) => g.cols.map(id => cols.find(c => c.col === id)).filter(Boolean)
      .map(c => [c.head, filterText(kind, c.col, item)]).filter(([, v]) => v !== '');
    // Anzeige-Spalten: Gruppenmitglieder zusammenrücken; zugeklappte Gruppe = eine schmale Sammelspalte
    const vcols = [];
    for (const c of cols) {
      const g = groupOf.get(c.col);
      if (!g) { vcols.push(c); continue; }
      if (vcols.some(x => x.group === g)) continue;
      const members = cols.filter(x => groupOf.get(x.col) === g);
      if (g.collapsed) {
        const stub = {
          col: `grp:${g.id}`, id: `grp:${g.id}`, head: g.name, group: g, stub: true,
          cell: item => {
            const vals = stubText(g, item);
            return h('td', { class: 'grp-stub', title: vals.map(([k, v]) => `${k}: ${v}`).join('\n') }, vals.map(([, v]) => v).join(' · '));
          }
        };
        stubs.set(stub.col, g);
        vcols.push(stub);
      } else vcols.push(...members.map(m => ({ ...m, group: g })));
    }
    const sv = (col, item) => (stubs.has(col) ? stubText(stubs.get(col), item).map(([, v]) => v).join(' · ') : sortValue(kind, col, item));
    const ft = (col, item) => (stubs.has(col) ? stubText(stubs.get(col), item).map(([, v]) => v).join(' · ') : filterText(kind, col, item));
    const key = `${kind}:${ownerKey}`;
    if (pickedFor !== key) { picked.clear(); pickedFor = key; viewOf(kind).page = 0; }
    for (const id of [...picked]) if (!fullList.some(n => n.id === id)) picked.delete(id);
    const view = viewOf(kind);
    const wrap = h('div', { class: 'net-table-block' });
    const body = h('div', { class: 'grid-body' });
    // Abgeschnittener Inhalt („…“): voller Text beim Darüberfahren
    body.addEventListener('mouseover', e => {
      const td = e.target.closest?.('td');
      if (!td || td.dataset.tip || td.querySelector('input, select, button')) return;
      td.dataset.tip = '1';
      if (td.scrollWidth > td.clientWidth + 1) td.title = td.title ? `${td.textContent.trim()}\n(${td.title})` : td.textContent.trim();
    });
    let lastIndex = null;
    let list = fullList;
    tableCtx = { kind, list, picked, active: activeRow.owner === key ? activeRow.id : null };
    const ctx = tableCtx;
    // Rechtsklick auf eine markierte Zeile wirkt auf alle markierten
    const fullMenu = item => [
      ...rowMenu(item, picked.has(item.id) && picked.size > 1 ? fullList.filter(x => picked.has(x.id)) : [item]),
      { sep: true },
      { label: t('Attribute kopieren'), icon: 'mdi-content-copy', key: t('Strg+C'), run: () => copyAttrs(item, kind) },
      { label: picked.size ? t('Attribute in {0} ausgewählte einfügen …', picked.size) : t('Attribute einfügen …'), icon: 'mdi-content-paste', key: t('Strg+V'), on: clip?.kind === kind, run: () => pasteDialog(kind, picked.size ? fullList.filter(x => picked.has(x.id)) : [item]) }
    ];

    // Filterleiste (bleibt stehen, damit die Eingabe nicht den Fokus verliert)
    const statuses = GRID[kind].statuses;
    // Tippen bleibt flüssig: kurz warten, und braucht das Neuzeichnen spürbar lange (große Listen), erst mit Enter filtern
    let paintMs = 0;
    const timedRepaint = () => { const t0 = performance.now(); repaint(); paintMs = performance.now() - t0; };
    const SLOW_MS = 60;
    const typed = (el, apply) => {
      let timer = null;
      el.addEventListener('input', () => {
        clearTimeout(timer);
        apply(el.value);
        view.page = 0;
        if (paintMs > SLOW_MS && el.value) { el.classList.add('pending'); el.title = t('Text eintippen und mit Enter suchen'); return; }
        timer = setTimeout(timedRepaint, el.value ? 150 : 0);
      });
      el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); el.classList.remove('pending'); timedRepaint(); } });
      el.addEventListener('change', () => { if (el.classList.contains('pending')) { el.classList.remove('pending'); timedRepaint(); } });
    };
    const qInput = input(view.q, { class: 'grid-filter', placeholder: t('Alle Spalten durchsuchen …'), type: 'search' });
    typed(qInput, v => { view.q = v; });
    const statusChips = h('div', { class: 'filter-chips' });
    const paintChips = () => statusChips.replaceChildren(...Object.entries(statuses).map(([k, label]) => h('button', {
      class: `chip${view.status.has(k) ? ' on' : ''}`,
      onclick: () => { if (view.status.has(k)) view.status.delete(k); else view.status.add(k); view.page = 0; paintChips(); repaint(); }
    }, label)));
    paintChips();
    const extraFilters = kind === 'addresses' ? [
      selectEl([['', t('Ping: alle')], ['up', t('Ping: online')], ['down', t('Ping: offline')], ['none', t('Ping: ungeprüft')]], view.ping),
      selectEl([['', t('PTR: alle')], ['name', t('PTR: mit Name')], ['noname', t('PTR: ohne Name')]], view.dns)
    ] : [];
    if (extraFilters.length) {
      extraFilters[0].addEventListener('change', e => { view.ping = e.target.value; view.page = 0; repaint(); });
      extraFilters[1].addEventListener('change', e => { view.dns = e.target.value; view.page = 0; repaint(); });
    }
    // Aufklappliste mit Häkchen für den Status-Spaltenfilter; bleibt beim Neuzeichnen offen
    let popover = null;
    const closePopover = () => { popover?.remove(); popover = null; document.removeEventListener('pointerdown', outside, true); };
    const outside = e => { if (popover && !popover.contains(e.target) && !e.target.closest?.('.col-filter-multi')) closePopover(); };
    function statusPopover(anchor) {
      if (popover) { closePopover(); return; }
      popover = h('div', { class: 'col-pop' });
      const paint = () => popover.replaceChildren(
        ...Object.entries(statuses).map(([k, label]) => h('label', { class: 'check-row' },
          h('input', { type: 'checkbox', checked: view.status.has(k), onchange: e => { if (e.target.checked) view.status.add(k); else view.status.delete(k); view.page = 0; paintChips(); repaint(); } }),
          h('span', {}, label))),
        h('div', { class: 'col-pop-foot' },
          h('button', { class: 'btn small-btn', onclick: () => { view.status.clear(); view.page = 0; paintChips(); repaint(); paint(); } }, t('Alle')),
          h('button', { class: 'btn small-btn', onclick: closePopover }, t('Fertig'))));
      paint();
      (anchor.closest('.ipam-overlay') || document.body).append(popover);
      const r = anchor.getBoundingClientRect();
      const host = popover.parentElement.getBoundingClientRect();
      Object.assign(popover.style, { left: `${r.left - host.left}px`, top: `${r.bottom - host.top + 4}px`, minWidth: `${Math.max(160, r.width)}px` });
      setTimeout(() => document.addEventListener('pointerdown', outside, true));
    }
    const countInfo = h('span', { class: 'muted small grid-count' });
    const resetBtn = h('button', {
      class: 'btn small-btn', onclick: () => {
        view.q = ''; view.status.clear(); view.ping = ''; view.dns = ''; view.sort = null; view.page = 0; view.colq = {};
        qInput.value = ''; extraFilters.forEach(x => { x.value = ''; }); paintChips(); repaint();
      }
    }, t('Filter zurücksetzen'));
    const filterBar = h('div', { class: 'grid-filterbar' }, qInput, statusChips, ...extraFilters, h('span', { class: 'tb-space' }), countInfo, resetBtn);

    const repaint = () => {
      // Filtern (immer über die ganze Liste) und sortieren
      const q = view.q.trim().toLowerCase();
      view.colq ||= {};
      // MAC-Spalte: Schreibweise egal (aa:bb, aa-bb, aabb.cc00, aabbcc) → auf reine Hex-Stellen vergleichen
      const macCol = v => { const m = /^([!=]?)(.*)$/.exec(v); const hex = macQuery(m[2]); return hex ? m[1] + hex : v; };
      const colFilters = Object.entries(view.colq).map(([col, v]) => [col, String(v).trim().toLowerCase()]).filter(([col, v]) => v && (cols.some(c => c.col === col) || stubs.has(col)))
        .map(([col, v]) => [col, col === 'mac' ? macCol(v) : v]);
      list = fullList.filter(item => (!q || matches(item, q))
        && colFilters.every(([col, v]) => colMatch(ft(col, item), v))
        && (!view.status.size || view.status.has(item.status))
        && (!view.ping || (view.ping === 'up' ? item.ping_ok === 1 : view.ping === 'down' ? item.ping_ok === 0 : item.ping_ok !== 0 && item.ping_ok !== 1))
        && (!view.dns || (view.dns === 'name' ? !!item.dns_name : !item.dns_name)));
      ctx.list = list;
      const filtered = list.length !== fullList.length;
      // Mit Filter behalten die Spalten die Breiten von vorher (ohne Filter gemessen)
      const anyFilter = !!(q || view.status.size || view.ping || view.dns || colFilters.length);
      const lockW = anyFilter && view.widths && vcols.every(c => manual[c.col] || view.widths[c.col]) ? { ...view.widths, ...manual } : null;
      // Gemerkte Breiten nur, wenn sie zusammen in die Ansicht passen – sonst richtet sich die Tabelle nach dem Inhalt
      const remembered = stableWidths(kind);
      // (beim ersten Aufbau hängt die Tabelle noch nicht im Dokument – dann die sichtbare Ansicht messen)
      const avail = ((body.closest('.ipam-detail') || overlay.querySelector('.ipam-main:not([hidden]) .ipam-detail'))?.clientWidth || 0) - 50;
      // Gemerkte Breiten; ist die Summe zu breit, alle anteilig verkleinern (statt sie fallen zu lassen)
      const sumW = vcols.reduce((sum, c) => sum + (manual[c.col] || remembered[c.col] || 0), 40);
      const scale = avail > 0 && sumW > avail ? avail / sumW : 1;
      const keepW = avail > 0 ? Object.fromEntries(Object.entries(remembered).map(([k, w]) => [k, Math.floor(w * scale)])) : null;
      // Von Hand gesetzte Breiten: alle Spalten fest, übriger Platz nur für die automatischen Spalten
      let fixW = null;
      if (!lockW && vcols.some(c => manual[c.col])) {
        // übrige Spalten so breit wie zuletzt angezeigt (sonst gemerkt) – nichts umverteilen, damit nichts springt
        const seen = seenWidths[kind] || {};
        fixW = Object.fromEntries(vcols.map(c => [c.col, manual[c.col] || seen[c.col] || view.widths?.[c.col] || remembered[c.col] || (c.stub ? 150 : 110)]));
      }
      const sorted = view.sort && vcols.some(c => c.col === view.sort.col);
      let rows;
      if (sorted) {
        const dir = view.sort.dir === 'desc' ? -1 : 1;
        rows = list.map(item => ({ item, v: sv(view.sort.col, item) })).sort((a, b) => {
          const c = compare(a.v, b.v);
          return c === 0 ? 0 : (a.v === '' || a.v === null || b.v === '' || b.v === null) ? c : c * dir;
        });
      } else {
        // Lücken/Netz- und Broadcast-Zeilen nur in der normalen Ansicht
        rows = [...list.map(item => ({ item })), ...(filtered ? [] : extraRows)]
          .sort((a, b) => { const x = a.sortKey ?? a.item.n ?? a.item.v; const y = b.sortKey ?? b.item.n ?? b.item.v; return x < y ? -1 : x > y ? 1 : 0; });
      }
      // Seiten
      const size = pageSize();
      const pages = Math.max(1, Math.ceil(rows.length / size));
      view.page = Math.min(view.page, pages - 1);
      const shown = pages > 1 ? rows.slice(view.page * size, (view.page + 1) * size) : rows;
      countInfo.textContent = filtered ? t('{0} von {1}', num(list.length), num(fullList.length)) : t('{0} Einträge', num(fullList.length));
      resetBtn.hidden = !filtered && !view.sort;

      const allBox = h('input', {
        type: 'checkbox', title: filtered ? t('Alle gefilterten auswählen') : t('Alle auswählen'),
        checked: list.length > 0 && list.every(n => picked.has(n.id)),
        onchange: e => { picked.clear(); if (e.target.checked) list.forEach(n => picked.add(n.id)); repaint(); }
      });
      allBox.indeterminate = picked.size > 0 && !list.every(n => picked.has(n.id));
      const be = picked.size ? bulkEditor(kind, fullList, picked, repaint, cols) : null;
      const sortMark = c => (view.sort?.col === c.col ? (view.sort.dir === 'desc' ? ' ▼' : ' ▲') : '');
      const pager = pages > 1 ? h('div', { class: 'pager' },
        h('button', { class: 'btn small-btn', disabled: view.page === 0, onclick: () => { view.page = 0; repaint(); } }, '«'),
        h('button', { class: 'btn small-btn', disabled: view.page === 0, onclick: () => { view.page--; repaint(); } }, '‹'),
        h('span', { class: 'small' }, t('Seite {0} von {1} · {2} je Seite', view.page + 1, pages, num(size))),
        h('button', { class: 'btn small-btn', disabled: view.page >= pages - 1, onclick: () => { view.page++; repaint(); } }, '›'),
        h('button', { class: 'btn small-btn', disabled: view.page >= pages - 1, onclick: () => { view.page = pages - 1; repaint(); } }, '»')) : null;
      // Filterzeile unter den Spaltenköpfen; Fokus und Cursor überleben das Neuzeichnen
      const focused = document.activeElement?.dataset?.colf;
      const caret = focused ? document.activeElement.selectionStart : null;
      const filterRow = h('tr', { class: 'col-filter-row' }, h('th', { class: 'pick' }), vcols.map(c => {
        // Status: Mehrfachauswahl (dieselbe wie die Knöpfe über der Tabelle), z. B. Belegt + Reserviert ohne DHCP
        if (['status', 'astatus', 'vstatus'].includes(c.col)) {
          const sel = Object.entries(statuses).filter(([k]) => view.status.has(k)).map(([, l]) => l);
          const btn = h('button', {
            type: 'button', class: `col-filter col-filter-multi${sel.length ? ' on' : ''}`, title: t('Status wählen (mehrere möglich)'),
            onclick: e => { e.stopPropagation(); statusPopover(btn); }
          }, sel.length ? sel.join(', ') : '…');
          return h('th', {}, btn);
        }
        const inp = h('input', {
          type: 'search', size: 1, class: `col-filter${view.colq[c.col] ? ' on' : ''}`, value: view.colq[c.col] || '', spellcheck: false,
          placeholder: '…', title: t('Spalte filtern: Text enthält · =Text genau · !Text enthält nicht · - leer · * nicht leer'),
          dataset: { colf: c.col }
        });
        typed(inp, v => { view.colq[c.col] = v; });
        inp.addEventListener('keydown', e => { if (e.key === 'Escape' && inp.value) { e.stopPropagation(); inp.value = ''; view.colq[c.col] = ''; timedRepaint(); } });
        return h('th', {}, inp);
      }));
      body.replaceChildren(...[
        be?.bar,
        be?.more,
        pager,
        h('div', { class: 'ipam-table-wrap' },
          h('table', { class: `ipam-table fixed t-${kind}${lockW ? ' locked' : ''}${fixW ? ' manual' : ''}${groups.length ? ' grouped' : ''}`, style: lockW ? { width: `${vcols.reduce((sum, c) => sum + (lockW[c.col] || 80), lockW._pick || 40)}px` } : fixW ? { width: `${vcols.reduce((sum, c) => sum + fixW[c.col], 40)}px` } : {} },
            h('colgroup', {}, h('col', { class: 'c-pick', style: lockW ? { width: `${lockW._pick || 40}px` } : fixW ? { width: '40px' } : {} }), vcols.map(c => h('col', {
              class: `c-${c.col.replace(':', '-')}`,
              style: lockW ? { width: `${lockW[c.col] || 80}px` } : fixW ? { width: `${fixW[c.col]}px` } : manual[c.col] ? { width: `${manual[c.col]}px` } : c.stub ? { width: '150px' } : (c.col === 'net' && kind === 'nets') || (c.col === 'addr' && kind === 'addresses') ? { width: addrWidth(fullList, kind, extraRows) } : {}
            }))),
            h('thead', {}, groups.length ? groupHeadRow(kind, vcols) : null, h('tr', { class: 'head-row' }, h('th', { class: 'pick' }, allBox), vcols.map(c => h('th', {
              dataset: { col: c.col },
              class: `${c.cls || ''} movable sortable${view.sort?.col === c.col ? ' sorted' : ''}${c.stub ? ' grp-stub-head' : ''}${c.group ? ' in-group' : ''}${manual[c.col] ? ' manual-w' : ''}`, draggable: 'true',
              style: !lockW && !fixW && keepW?.[c.col] ? { minWidth: `${keepW[c.col]}px` } : {},
              title: c.stub ? t('Zugeklappte Gruppe „{0}“: {1} – Rechtsklick für Gruppen und Breiten', c.head, c.group.cols.map(id => cols.find(x => x.col === id)?.head).filter(Boolean).join(', '))
                : [c.hint, t('Klick: sortieren (auf-/absteigend) · Ziehen: Spalte verschieben · Rand ziehen: Breite · Rechtsklick: Gruppe, Breite')].filter(Boolean).join(' · '),
              oncontextmenu: e => { e.preventDefault(); showMenu(e.clientX, e.clientY, colMenu(kind, c, cols, allCols)); },
              onclick: () => {
                if (resizing) return;
                const cur = view.sort?.col === c.col ? view.sort.dir : null;
                view.sort = cur === null ? { col: c.col, dir: 'asc' } : cur === 'asc' ? { col: c.col, dir: 'desc' } : null;
                view.page = 0;
                repaint();
              },
              ondragstart: e => { if (resizing || c.stub) { e.preventDefault(); return; } e.dataTransfer.setData('text/x-ipam-col', c.id); e.dataTransfer.effectAllowed = 'move'; },
              ondragover: e => { if (e.dataTransfer.types.includes('text/x-ipam-col')) { e.preventDefault(); e.currentTarget.classList.add('drop'); } },
              ondragleave: e => e.currentTarget.classList.remove('drop'),
              ondrop: e => {
                e.preventDefault();
                const from = e.dataTransfer.getData('text/x-ipam-col');
                if (!c.stub) moveItem(`table-${kind}`, allCols.map(x => ({ id: x.col, hidden: defaults.get(x.col) })), from, c.id);
              }
            }, h('span', { class: 'th-label' }, c.head), h('span', { class: 'sort-mark' }, sortMark(c)), resizeHandle(kind, c)))), filterRow),
            h('tbody', {}, be?.row, shown.map(r => {
              if (r.cellFor) {
                // Zelle mit colspan überdeckt die nächste Spalte; ist diese ausgeblendet, normal weiter
                const cells = []; let skip = 0;
                vcols.forEach((c, i) => {
                  if (skip) { skip--; return; }
                  let td = c.stub ? h('td', {}) : r.cellFor(c.id);
                  if (td === null) td = h('td', {});
                  if (td.colSpan > 1 && vcols[i + 1]?.col !== 'mac') td.colSpan = 1;
                  if (td.colSpan > 1) skip = td.colSpan - 1;
                  cells.push(td);
                });
                return h('tr', { class: r.cls || '' }, h('td', { class: 'pick' }), cells);
              }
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
                onmousedown: () => markActive(tr, key, item.id),
                oncontextmenu: e => { e.preventDefault(); showMenu(e.clientX, e.clientY, fullMenu(item)); }
              },
                h('td', { class: 'pick', onclick: e => { if (e.target === e.currentTarget) box.click(); } }, box),
                vcols.map(c => c.cell(item)));
              return tr;
            })))),
        !shown.length && filtered ? h('div', { class: 'ipam-empty muted' }, t('Nichts in dieser Auswahl.')) : null,
        pager && shown.length > 40 ? pager.cloneNode(true) : null,
        extraRows.overflow && !filtered ? h('div', { class: 'muted small' }, extraRows.overflow) : null,
        rows.length > 40 ? h('div', { class: 'jump-btns' },
          h('button', { class: 'icon-btn', title: t('Ganz nach oben'), onclick: e => e.currentTarget.closest('.ipam-detail')?.scrollTo({ top: 0, behavior: 'smooth' }) }, '↑'),
          h('button', { class: 'icon-btn', title: t('Ganz nach unten'), onclick: e => { const d = e.currentTarget.closest('.ipam-detail'); d?.scrollTo({ top: d.scrollHeight, behavior: 'smooth' }); } }, '↓')) : null
      ].filter(Boolean));
      // Feste Breiten (von Hand gezogen): bleibt rechts Platz, füllt ihn die rechteste Spalte
      if (fixW) { if (body.isConnected) fillRight(body); else requestAnimationFrame(() => fillRight(body)); }
      // Höhe des Tabellenkopfs: die Bearbeitungszeile (mehrere Zeilen) klebt direkt darunter
      const headH = () => { const th = body.querySelector('table.ipam-table > thead'); if (th?.offsetHeight) th.closest('table').style.setProperty('--thead-h', `${th.offsetHeight}px`); };
      if (body.isConnected) headH(); else requestAnimationFrame(headH);
      // Breiten ohne Filter merken (Spaltenköpfe der ersten Zeile, in Reihenfolge der Spalten)
      // (beim ersten Aufbau ist die Tabelle noch nicht im Dokument – dann gleich danach messen)
      const measure = () => {
        const ths = [...body.querySelectorAll('table.ipam-table > thead > tr.head-row > th')];
        if (ths.length !== vcols.length + 1 || !ths[0].offsetWidth) return;
        view.widths = { _pick: ths[0].offsetWidth };
        vcols.forEach((c, i) => { view.widths[c.col] = ths[i + 1].offsetWidth; });
        // nur wachsen lassen (der Inhalt eines anderen Netzes passt dann auch hinein); von Hand gesetzte Breiten nicht
        const rem = stableWidths(kind);
        let grew = false;
        for (const c of vcols) if (!manual[c.col] && !c.stub && Math.min(view.widths[c.col] || 0, MAX_AUTO_W) > (rem[c.col] || 0)) { rem[c.col] = Math.min(view.widths[c.col], MAX_AUTO_W); grew = true; }
        if (grew) stableWidths(kind, rem);
      };
      if (!anyFilter && !fixW && shown.length) { if (body.isConnected) measure(); else requestAnimationFrame(measure); }
      if (focused) {
        const again = body.querySelector(`input[data-colf="${CSS.escape(focused)}"]`);
        again?.focus();
        if (again && caret !== null) again.setSelectionRange(caret, caret);
      }
      // Die zweite Seitenleiste (unten) braucht eigene Klick-Handler
      const pagers = body.querySelectorAll('.pager');
      if (pagers.length > 1) {
        const btns = pagers[1].querySelectorAll('button');
        const acts = [() => { view.page = 0; }, () => { view.page--; }, () => { view.page++; }, () => { view.page = pages - 1; }];
        btns.forEach((b, i) => b.addEventListener('click', () => { acts[i](); repaint(); body.closest('.ipam-detail')?.scrollTo({ top: 0 }); }));
      }
    };
    wrap.append(fullList.length > 5 || view.q || view.status.size || Object.values(view.colq || {}).some(Boolean) ? filterBar : h('span', { hidden: true }), body);
    repaint();
    return wrap;
  }

  // Einstellungen des Netzplans (pro Browser): Theme, Dichte, Seitengröße
  function settingsDialog() {
    const chips = selectEl([1, 2, 3, 5, 8, 12, 20, 30].map(n => [String(n), String(n)]), String(chipLimit()));
    const mapStyleBefore = loadPref(MAPSTYLE_KEY, 'band');
    const mapStyle = selectEl([['band', t('Pool als gelbes Band, Reservierung als oranger Rahmen')], ['classic', t('Pool schraffiert, Reservierung als ockerfarbener Rahmen (bisher)')]], mapStyleBefore);
    mapStyle.addEventListener('change', () => { try { localStorage.setItem(MAPSTYLE_KEY, mapStyle.value); } catch { /* egal */ } applyTheme(); });
    // Schriftgröße der Hinweis-Popups (gilt in diesem Browser überall)
    const tipBefore = tipScale();
    const tipVal = h('span', { class: 'muted small' }, `${tipBefore} %`);
    const tipRange = h('input', { type: 'range', min: 80, max: 180, step: 5, value: tipBefore, oninput: e => { setTipScale(Number(e.target.value)); tipVal.textContent = `${e.target.value} %`; } });
    const tipDemo = h('span', { class: 'link-btn small', title: t('So sehen Hinweise aus · zweite Zeile mit Details') }, t('Vorschau: mit der Maus hierher'));
    // Namensauflösung (gilt für alle, gespeichert im Netzplan)
    const res = model.resolver || { mode: 'system', servers: [] };
    const resMode = selectEl([['system', t('DNS-Server des Leitstand-Containers')], ['leitstand', t('Eigene DNS-Server (ns1/ns2 aus Netzplan › DNS)')], ['custom', t('Diese DNS-Server …')]], res.mode);
    const resIps = input((res.servers || []).join(', '), { class: 'mono', placeholder: '192.168.5.53, 192.168.5.54' });
    const resCanWrite = !model.access || model.access.superuser || model.access.global === 'rw';
    resMode.disabled = !resCanWrite;
    resIps.disabled = !resCanWrite;
    const resShow = () => { resIps.closest('.field')?.toggleAttribute('hidden', resMode.value !== 'custom'); };
    resMode.addEventListener('change', resShow);
    setTimeout(resShow, 0);
    const addMode = selectEl([['all', t('Alle Adressen, die noch nicht eingetragen sind')], ['range', t('Einen Bereich eintragen')], ['list', t('Einzelne Adressen')]], loadPref(ADDMODE_KEY, 'all'));
    const size = selectEl(PAGE_SIZES.map(n => [String(n), t('{0} Zeilen ({1})', num(n), `/${32 - Math.log2(n)}`)]), String(pageSize()));
    const before = loadPref(THEME_KEY, '');
    let theme = before;
    const dense = h('input', { type: 'checkbox', checked: loadPref(DENSE_KEY, '0') === '1' });
    const linesBefore = [loadPref(LINES_HEAD_KEY, '1'), loadPref(LINES_DATA_KEY, '1')];
    const lineBox = (key, i) => h('input', { type: 'checkbox', checked: linesBefore[i] === '1', onchange: e => { try { localStorage.setItem(key, e.target.checked ? '1' : '0'); } catch { /* egal */ } applyTheme(); } });
    const linesHead = lineBox(LINES_HEAD_KEY, 0);
    const tagsBefore = [tagOn(TAG_ZONE_KEY), tagOn(TAG_LOC_KEY)];
    const tagBox = (key, i) => h('input', { type: 'checkbox', checked: tagsBefore[i], onchange: e => setTag(key, e.target.checked) });
    const tagZone = tagBox(TAG_ZONE_KEY, 0);
    const tagLoc = tagBox(TAG_LOC_KEY, 1);
    const v6Before = tagOn(SHOW_V6_KEY);
    const showV6 = h('input', { type: 'checkbox', checked: v6Before, onchange: e => setTag(SHOW_V6_KEY, e.target.checked) });
    const linesData = lineBox(LINES_DATA_KEY, 1);
    const ZOOMS = [80, 90, 100, 110, 120, 130, 140].map(z => [String(z), `${z} %`]);
    const zoomBefore = [loadPref(ZOOM_L_KEY, '100'), loadPref(ZOOM_R_KEY, '100')];
    const lookBefore = Object.fromEntries(Object.keys(LOOK).map(k => [k, look(k)]));
    const setLook = (k, v) => { try { localStorage.setItem(LOOK[k][0], String(v)); } catch { /* egal */ } applyTheme(); };
    const range = (k, min, max, step, unit) => {
      const out = h('output', {}, `${look(k)} ${unit}`);
      const el = h('input', { type: 'range', min, max, step, value: look(k) });
      el.addEventListener('input', () => { out.textContent = `${el.value} ${unit}`; setLook(k, el.value); });
      return h('div', { class: 'ipam-range' }, el, out);
    };
    const hidePage = h('input', { type: 'checkbox', checked: look('hidePage') === '1', onchange: e => setLook('hidePage', e.target.checked ? '1' : '0') });
    const zoomL = selectEl(ZOOMS, zoomBefore[0]);
    const zoomR = selectEl(ZOOMS, zoomBefore[1]);
    // Vorschau sofort
    const previewZoom = () => { try { localStorage.setItem(ZOOM_L_KEY, zoomL.value); localStorage.setItem(ZOOM_R_KEY, zoomR.value); } catch { /* egal */ } applyTheme(); };
    zoomL.addEventListener('change', previewZoom);
    zoomR.addEventListener('change', previewZoom);
    const list = h('div', { class: 'theme-list' });
    const paint = () => list.replaceChildren(...THEMES().map(([id, name, bg, fg, ac]) => h('button', {
      type: 'button', class: `theme-card${id === theme ? ' on' : ''}`, style: { '--tb': bg, '--tt': fg, '--ta': ac },
      onclick: () => { theme = id; try { localStorage.setItem(THEME_KEY, id); } catch { /* egal */ } applyTheme(); paint(); }
    }, h('span', {}, name), h('span', { class: 'tc-bar' }, h('span', { style: { background: ac } }), h('span', { style: { background: fg, opacity: 0.6 } }), h('span', { style: { background: '#7aa37a' } }), h('span', { style: { background: '#c2ad83' } })))));
    paint();
    let saved = false;
    const m = openModal({
      title: t('Einstellungen'), wide: true,
      // Abbrechen/Schließen: Theme-Vorschau zurücknehmen
      onClose: () => {
        if (saved) return;
        try {
          localStorage.setItem(THEME_KEY, before); localStorage.setItem(ZOOM_L_KEY, zoomBefore[0]); localStorage.setItem(ZOOM_R_KEY, zoomBefore[1]);
          localStorage.setItem(LINES_HEAD_KEY, linesBefore[0]); localStorage.setItem(LINES_DATA_KEY, linesBefore[1]);
          localStorage.setItem(MAPSTYLE_KEY, mapStyleBefore);
          localStorage.setItem(TAG_ZONE_KEY, tagsBefore[0] ? '1' : '0'); localStorage.setItem(TAG_LOC_KEY, tagsBefore[1] ? '1' : '0'); localStorage.setItem(SHOW_V6_KEY, v6Before ? '1' : '0'); renderTree();
          for (const [k, v] of Object.entries(lookBefore)) localStorage.setItem(LOOK[k][0], v);
          setTipScale(tipBefore);
        } catch { /* egal */ }
        applyTheme();
      },
      body: h('div', {},
        h('div', { class: 'ipam-set-reset' },
          h('button', {
            class: 'btn small-btn', title: t('Gezogene und gemerkte Spaltenbreiten aller Tabellen vergessen – die Spalten richten sich wieder nach ihrem Inhalt'),
            onclick: () => {
              try { localStorage.removeItem(MANUALW_KEY); localStorage.removeItem(COLW_KEY); } catch { /* egal */ }
              for (const k of Object.keys(seenWidths)) delete seenWidths[k];
              for (const v of views.values()) v.widths = null;
              render();
              toast(t('Spaltenbreiten zurückgesetzt'));
            }
          }, t('Alle Spaltenbreiten zurücksetzen'))),
        field(t('Farbthema'), list, t('Gilt nur für den Netzplan in diesem Browser. Vorschau sofort, Abbrechen stellt das vorherige wieder her.')),
        h('label', { class: 'check-row' }, dense, h('span', {}, t('Kompakte Darstellung (mehr Zeilen auf einmal sichtbar)'))),
        h('div', { class: 'ipam-two' },
          h('label', { class: 'check-row' }, linesHead, h('span', {}, t('Feine Trennlinien zwischen den Spaltenköpfen'))),
          h('label', { class: 'check-row' }, linesData, h('span', {}, t('Feine Trennlinien zwischen den Spalten der Datenzeilen')))),
        h('div', { class: 'ipam-two' },
          h('label', { class: 'check-row' }, tagZone, h('span', {}, t('Zonen im Baum anzeigen'))),
          h('label', { class: 'check-row' }, tagLoc, h('span', {}, t('Standorte im Baum anzeigen')))),
        h('label', { class: 'check-row' }, showV6, h('span', {}, t('IPv6 im Baum anzeigen'), h('span', { class: 'muted small' }, ' – ', t('ausgeblendet bleiben die IPv6-Netze erhalten, nur ihr Ast im Baum entfällt')))),
        h('div', { class: 'section-title ipam-set-title' }, t('Transparenz')),
        h('label', { class: 'check-row' }, hidePage, h('span', {}, t('Startseite ausblenden, solange der Netzplan offen ist (nur das Hintergrund-Video bleibt sichtbar)'))),
        h('div', { class: 'ipam-two' },
          field(t('Deckkraft des Netzplans'), range('alpha', 40, 100, 1, '%'), t('Weniger = das Hintergrund-Video scheint stärker durch.')),
          field(t('Glas-Unschärfe des Netzplans'), range('panelBlur', 0, 30, 1, 'px'), t('Macht das Durchscheinende weich – Text bleibt gut lesbar.'))),
        h('div', { class: 'ipam-two' },
          field(t('Abdunklung des Hintergrunds'), range('dim', 0, 90, 1, '%')),
          field(t('Unschärfe des Hintergrunds'), range('bgBlur', 0, 20, 1, 'px'))),
        h('div', { class: 'ipam-two' }, field(t('Textgröße links (Baum)'), zoomL), field(t('Textgröße rechts (Ansicht)'), zoomR)),
        field(t('Schriftgröße der Hinweis-Popups'), h('div', { class: 'tip-scale-row' }, tipRange, tipVal, tipDemo), t('Gilt für alle Hinweise beim Darüberfahren – im Netzplan und auf der Startseite.')),
        h('div', { class: 'ipam-two' },
          field(t('Seitenweise ab'), size, t('Tabellen mit mehr Einträgen werden auf Seiten verteilt. Filter und Suche wirken immer auf alle Einträge.')),
          field(t('Netze je Zeile in Übersichten'), chips, t('Zonen, Standorte, VRFs, AD-Sites, ASNs: so viele Netze direkt, der Rest über „+ weitere“ in einer durchsuchbaren Liste.'))),
        field(t('Belegungsraster: DHCP-Darstellung'), mapStyle, t('Wie DHCP-Pool und DHCP-Reservierungen im Raster markiert werden. Die Füllung zeigt immer den Status.')),
        field(t('„Adressen hinzufügen“: Vorauswahl'), addMode, t('Was beim Öffnen des Dialogs ausgewählt ist (geht es bei einem sehr großen Netz nicht, das Nächstpassende).')),
        h('div', { class: 'section-title ipam-set-title' }, t('Namensauflösung (für alle)')),
        field(t('Erreichbarkeit prüfen fragt'), resMode, t('Gegen welchen DNS-Server „Erreichbarkeit prüfen“ und „Netz anpingen“ die Namen der Adressen auflösen (A und PTR). Das Ergebnis steht in der Spalte „DNS-Name“. So siehst du, was ein bestimmter Server wirklich liefert – z. B. den alten DNS-Server oder ns1/ns2.')),
        field(t('DNS-Server'), resIps, t('Eine oder mehrere IPs, Komma-getrennt; der erste wird zuerst gefragt.')))
    });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Speichern'), () => {
      saved = true;
      if (resCanWrite && (resMode.value !== res.mode || (resMode.value === 'custom' && resIps.value.trim() !== (res.servers || []).join(', ')))) {
        api('PUT', `${API}/resolver`, { mode: resMode.value, servers: resIps.value })
          .then(r => { model.resolver = r; toast(t('Namensauflösung gespeichert – wirkt beim nächsten Prüfen')); })
          .catch(err => toast(err.message, 'error'));
      }
      try { localStorage.setItem(PAGE_KEY, size.value); localStorage.setItem(CHIPS_KEY, chips.value); localStorage.setItem(ADDMODE_KEY, addMode.value); localStorage.setItem(DENSE_KEY, dense.checked ? '1' : '0'); } catch { /* egal */ }
      applyTheme();
      m.close();
      render();
    })));
  }

  // Aktive Zeile (auch beim Bearbeiten) hervorheben
  function markActive(tr, owner, id) {
    if (tableCtx) tableCtx.active = id;
    activeRow = { owner, id };
    tr.closest('tbody')?.querySelectorAll('tr.active').forEach(x => x.classList.remove('active'));
    tr.classList.add('active');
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
    return h('td', { title: originTitle(item, 'status') }, s, srcBadge(item, 'status'));
  }

  // Spaltenköpfe je Tabelle (für „Spalten anpassen“; Reihenfolge = Standard). Dritter Wert true = anfangs ausgeblendet
  const COLUMN_HEADS = {
    nets: [['net', t('Netz')], ['name', t('Name')], ['status', t('Status')], ['vid', t('VLAN-ID')], ['vname', t('VLAN-Name')], ['locobj', t('Standort')], ['zone', t('Zone')],
      ['vgrp', t('VLAN-Gruppe'), true], ['asn', 'ASN', true], ['site', t('AD-Site'), true], ['vrf', 'VRF', true], ['loc', t('Interface'), true],
      ['dnsdom', t('DNS-Domain'), true], ['size', t('Größe')], ['use', t('Belegung')]],
    vlans: [['vid', t('VLAN-ID')], ['name', t('Name')], ['desc', t('Beschreibung')], ['group', t('Gruppe')], ['vstatus', t('Status')], ['vuse', t('Verwendung')], ['tenant', t('Mandant')]],
    asns: [['asn', 'ASN'], ['name', t('Name')], ['desc', t('Beschreibung')], ['atype', t('Typ')], ['stages', t('Stages')], ['vstatus', t('Status')], ['ups', t('Upstreams')], ['peers', t('Peers')],
      ['behind', t('Dahinter')], ['anets', t('Netze')], ['tenant', t('Mandant')]],
    sites: [['name', t('Name')], ['desc', t('Beschreibung')], ['sloc', t('Standort')], ['vstatus', t('Status')], ['snets', t('Netze')], ['stotal', t('Gilt für')], ['tenant', t('Mandant')]],
    locations: [['name', t('Name')], ['code', t('Kürzel')], ['laddr', t('Adresse')], ['contact', t('Kontakt')], ['ltz', t('Zeitzone')], ['vgrp', t('VLAN-Gruppe')], ['asn', 'ASN'], ['site', t('AD-Site')],
      ['vstatus', t('Status')], ['lnets', t('Netze')], ['ltotal', t('Gilt für')], ['tenant', t('Mandant')]],
    zones: [['name', t('Name')], ['zcolor', t('Farbe')], ['level', t('Stufe')], ['desc', t('Beschreibung')], ['znets', t('Netze')], ['tenant', t('Mandant')]],
    vrfs: [['name', t('Name')], ['rd', 'RD'], ['rti', t('RT Import')], ['rte', t('RT Export')], ['desc', t('Beschreibung')], ['vstatus', t('Status')], ['vnets', t('Netze')], ['conf', t('Überschneidungen')], ['tenant', t('Mandant')]],
    addresses: [['addr', t('Adresse')], ['host', t('Hostname')], ['mac', 'MAC'], ['desc', t('Beschreibung')], ['astatus', t('Status')], ['ping', t('Ping')],
      ['seen', t('Zuletzt gesehen')], ['aloc', t('Standort'), true], ['dnsname', t('DNS-Name')], ['dnsalias', t('Weitere Namen'), true]]
  };
  const headsOf = kind => [
    ...COLUMN_HEADS[kind].filter(([id]) => id !== 'tenant' || model.tenants.length).map(([id, head, hidden]) => ({ id, head, hidden: !!hidden })),
    // eigene Felder: „einblendbar“ = Spalte standardmäßig ausgeblendet
    ...(kind === 'nets' || kind === 'addresses' ? cfFor(kind).map(f => ({ id: `cf-${f.key}`, head: f.name, hidden: f.visible === false })) : [])
  ];
  const COLUMN_TITLES = {
    nets: t('Spalten der Netz-Tabelle'), addresses: t('Spalten der Adress-Tabelle'), vlans: t('Spalten der VLAN-Tabelle'), asns: t('Spalten der ASN-Tabelle'),
    sites: t('Spalten der AD-Site-Tabelle'), locations: t('Spalten der Standort-Tabelle'), vrfs: t('Spalten der VRF-Tabelle'), zones: t('Spalten der Zonen-Tabelle')
  };
  const customizeColumns = kind => customizeDialog(`table-${kind}`, COLUMN_TITLES[kind], headsOf(kind));
  // Standardmäßig ausgeblendete Spalten aus der Spaltenliste übernehmen
  const hiddenDefaults = kind => new Map(headsOf(kind).map(c => [c.id, c.hidden]));

  function netTable(list, parent, ownerKey) {
    const gaps = parent ? gapsOf(parent) : [];
    if (!list.length && !gaps.length) return h('div', { class: 'ipam-empty muted' }, parent ? t('Noch keine Unternetze – mit „Aufteilen“ oder „Netz anlegen“ beginnen.') : t('Noch keine Netze – mit „Netz anlegen“ oder „Import“ beginnen.'));
    const extraRows = gaps.slice(0, 500).map(g => ({
      sortKey: g.network,
      addrText: fmt(parent.fam, g.network),
      cls: 'gap',
      cellFor: id => {
        if (id === 'net') return h('td', {}, h('span', { class: 'pfx gap' }, String(g.prefix)), h('span', { class: 'mono' }, fmt(parent.fam, g.network)));
        if (id === 'name') return h('td', { class: 'muted' }, t('nicht angelegt'));
        if (id === 'size') return h('td', { class: 'num muted' }, big(g.size));
        if (id === 'use') return h('td', {}, h('button', { class: 'btn small-btn', onclick: () => netDialog({ context: parent, cidr: cidrText(parent.fam, g.network, g.prefix) }) }, t('Anlegen')));
        return h('td', {});
      }
    }));
    if (gaps.length > 500) extraRows.overflow = t('{0} weitere freie Bereiche nicht angezeigt', gaps.length - 500);
    return gridTable({
      kind: 'nets', list, ownerKey, extraRows,
      rowClass: n => `net st-${n.status}`,
      rowMenu: n => actionsFor(n),
      cols: [
        { head: t('Netz'), col: 'net', cell: n => h('td', { class: 'open-net', title: t('Netz öffnen'), onclick: () => select(n) }, badge(n), h('span', { class: `mono net-link${n.status === 'assigned' ? ' strong' : ''}` }, n.network)) },
        { head: t('Name'), col: 'name', cell: n => editCell(n, 'name', 'nets') },
        { head: t('Status'), col: 'status', cell: n => statusCell(n, 'nets') },
        { head: t('VLAN-ID'), col: 'vid', cell: n => editCell(n, 'vlan_id', 'nets') },
        { head: t('VLAN-Name'), col: 'vname', cell: n => editCell(n, 'vlan_name', 'nets') },
        { head: t('Standort'), col: 'locobj', cell: n => locCell(n, 'nets') },
        { head: t('Zone'), col: 'zone', cell: n => zoneCell(n) },
        { head: t('VLAN-Gruppe'), col: 'vgrp', cell: n => refCell(n, 'vlan_group_id') },
        { head: 'ASN', col: 'asn', cell: n => refCell(n, 'asn_id') },
        { head: t('AD-Site'), col: 'site', cell: n => refCell(n, 'ad_site_id') },
        { head: 'VRF', col: 'vrf', cell: n => refCell(n, 'vrf_id') },
        { head: t('Interface'), col: 'loc', cell: n => editCell(n, 'location', 'nets') },
        { head: t('DNS-Domain'), col: 'dnsdom', cell: n => dnsDomCell(n) },
        ...cfFor('nets').map(f => ({ head: f.name, col: `cf-${f.key}`, cell: n => cfCell(n, f, 'nets') })),
        { head: t('Größe'), col: 'size', cls: 'num', cell: n => h('td', { class: 'num muted' }, big(n.size)) },
        { head: t('Belegung'), col: 'use', cell: n => h('td', {}, usageBar(usage(n))) }
      ]
    });
  }

  // ---------- Erreichbarkeit / DNS (Prüfung läuft auf dem Server) ----------

  const ago = iso => {
    if (!iso) return '';
    const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (min < 1) return t('gerade eben');
    if (min < 60) return t('vor {0} Min.', min);
    if (min < 48 * 60) return t('vor {0} Std.', Math.round(min / 60));
    return `am ${when(iso)}`;
  };

  function pingCell(a) {
    if (!a.ping_at) return h('td', { class: 'muted', title: t('Noch nicht geprüft') }, '–');
    const ok = a.ping_ok === 1;
    return h('td', { title: [t('Ping'), `${t('Ergebnis')}\t${ok ? t('Erreichbar') : t('Keine Antwort')}${ok && a.ping_ms !== null && a.ping_ms !== undefined ? ` · ${a.ping_ms} ms` : ''}`,
      `${t('Quelle')}\t${t('Leitstand-Server (Erreichbarkeit prüfen, Netz anpingen, Ping, Zeitpläne)')}`, `${t('Stand')}\t${when(a.ping_at)} (${ago(a.ping_at)})`].join('\n') },
      h('span', { class: `ping-dot ${ok ? 'ok' : 'down'}` }),
      h('span', { class: 'mono small' }, ok ? (a.ping_ms !== null && a.ping_ms !== undefined ? `${a.ping_ms} ms` : 'online') : 'offline'));
  }

  // Welche DNS-Server „Prüfen“ und „Scannen“ für die Rückwärtsauflösung fragen
  const resolverText = () => {
    const r = model.resolver;
    if (!r || r.mode === 'system' || !r.effective?.length) return t('gefragt: DNS-Server des Leitstand-Containers');
    return t('gefragt: {0}', r.effective.join(', '));
  };
  // Von einer Integration (z. B. OPNsense) gesehen: Zeitpunkt, Quelle, MAC/Hostname laut Firewall
  function seenCell(a) {
    const s = model.seen.get(`${a.space_id}:${a.family}:${a.address}`);
    const pingSeen = a.ping_ok === 1 ? a.ping_at : null;
    const at = [s?.last_seen, pingSeen].filter(Boolean).sort().pop();
    if (!at) return h('td', { class: 'muted', title: t('Noch von keiner Integration und keinem Ping gesehen') }, '–');
    const src = s && s.last_seen === at ? `${String(s.integration || '').split(',').join(', ')} (${s.sources.split(',').map(x => SRC_TAG[x] || x).join(', ')})` : t('Ping vom Leitstand-Server');
    const old = Date.now() - Date.parse(at) > 30 * 86400000;
    return h('td', {
      class: `small${old ? ' seen-old' : ''}`,
      title: [t('Zuletzt gesehen'), `${t('Stand')}\t${when(at)} (${ago(at)})`, `${t('Quelle')}\t${src}`,
        s?.mac ? `MAC\t${s.mac}` : '', s?.hostname ? `${t('Hostname')}\t${s.hostname}` : '',
        a.origin_id ? `${t('Angelegt')}\t${t('von der Integration {0}', model.integrationNames?.[a.origin_id] || `#${a.origin_id}`)}` : ''].filter(Boolean).join('\n')
    }, ago(at), a.origin_id ? h('span', { class: 'chip tiny origin' }, 'auto') : null);
  }

  // Dauer-Ping aus Sicht des Netzplans (vom Leitstand-Server): Latenz über die Zeit, Paketverlust, Jitter.
  // Jedes Ergebnis landet auch in der Spalte Ping.
  function pingDialog(a) {
    const MAXN = 120;
    const samples = [];
    let running = true;
    let closed = false;
    let every = 1000;
    const head = h('div', { class: 'ping-head' });
    const stats = h('div', { class: 'ping-stats' });
    const chart = h('div', { class: 'ping-chart' });
    const pauseBtn = h('button', { class: 'btn small-btn', onclick: () => { running = !running; pauseBtn.textContent = running ? t('Pause') : t('Fortsetzen'); if (running) loop(); } }, t('Pause'));
    const ivSel = selectEl([['1000', t('jede Sekunde')], ['2000', t('alle 2 Sekunden')], ['5000', t('alle 5 Sekunden')]], '1000');
    ivSel.addEventListener('change', () => { every = Number(ivSel.value); });
    const resetBtn = h('button', { class: 'btn small-btn', onclick: () => { samples.length = 0; draw(); } }, t('Zurücksetzen'));
    const modal = openModal({
      title: t('Ping {0}', a.address), wide: true,
      onClose: () => { closed = true; },
      body: h('div', { class: 'ping-dlg' },
        h('div', { class: 'ping-bar' }, head, h('span', { class: 'tb-space' }), ivSel, pauseBtn, resetBtn),
        stats, chart,
        h('p', { class: 'muted small' }, t('Vom Leitstand-Server aus, ein Paket je Intervall (Zeitlimit 2 s). Jedes Ergebnis steht auch in der Spalte Ping; antwortet die Adresse, zählt das als „zuletzt gesehen“.')))
    });
    const fmtMs = v => (v === null || v === undefined || Number.isNaN(v) ? '–' : `${v < 10 ? v.toFixed(2) : v.toFixed(1)} ms`);
    function draw() {
      const ok = samples.filter(x => x.ok && x.ms !== null);
      const ms = ok.map(x => x.ms);
      const lost = samples.filter(x => !x.ok).length;
      let jit = null;
      if (ms.length > 1) { let sum = 0; for (let i = 1; i < ms.length; i++) sum += Math.abs(ms[i] - ms[i - 1]); jit = sum / (ms.length - 1); }
      const last = samples[samples.length - 1];
      head.replaceChildren(
        h('span', { class: `ping-dot ${!last ? '' : last.ok ? 'ok' : 'down'}` }),
        h('b', {}, a.hostname || a.address), a.hostname ? h('span', { class: 'muted mono small' }, ` ${a.address}`) : null,
        h('span', { class: 'muted small' }, ` · ${!last ? t('startet …') : last.ok ? t('erreichbar') : t('keine Antwort')}`));
      const stat = (k, v, cls = '') => h('div', { class: `ping-stat ${cls}` }, h('div', { class: 'muted small' }, k), h('div', { class: 'mono' }, v));
      stats.replaceChildren(
        stat(t('Gesendet'), String(samples.length)),
        stat(t('Empfangen'), String(samples.length - lost)),
        stat(t('Verlust'), samples.length ? `${((lost / samples.length) * 100).toFixed(1)} %` : '–', lost ? 'bad' : ''),
        stat(t('Letzte'), last ? (last.ok ? fmtMs(last.ms) : t('keine Antwort')) : '–'),
        stat(t('Min'), ms.length ? fmtMs(Math.min(...ms)) : '–'),
        stat(t('Ø'), ms.length ? fmtMs(ms.reduce((x, y) => x + y, 0) / ms.length) : '–'),
        stat(t('Max'), ms.length ? fmtMs(Math.max(...ms)) : '–'),
        stat(t('Jitter'), fmtMs(jit)));
      // Diagramm: Latenz als Linie, verlorene Pakete als rote Markierung
      const W = Math.max(400, (chart.clientWidth || 912) - 12); const H = 220; const L = 52; const R = 12; const T = 12; const B = 26;
      const top = Math.max(1, ...ms) * 1.15;
      const step = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000].find(s => top / s <= 5) || 2000;
      const ymax = Math.ceil(top / step) * step;
      const x = i => L + (W - L - R) * (MAXN === 1 ? 0 : (i + (MAXN - samples.length)) / (MAXN - 1));
      const y = v => T + (H - T - B) * (1 - v / ymax);
      let svg = '';
      for (let v = 0; v <= ymax + 1e-9; v += step) svg += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="pg-grid"/><text x="${L - 6}" y="${y(v) + 4}" class="pg-ylab">${v} ms</text>`;
      for (let s2 = 0; s2 <= MAXN; s2 += 30) {
        const i = MAXN - 1 - s2;
        const xx = L + (W - L - R) * (i / (MAXN - 1));
        if (xx < L - 1) continue;
        svg += `<line x1="${xx}" x2="${xx}" y1="${T}" y2="${H - B}" class="pg-grid v"/><text x="${xx}" y="${H - 8}" class="pg-xlab">${s2 === 0 ? t('jetzt') : `−${Math.round((s2 * every) / 1000)} s`}</text>`;
      }
      let path = '';
      samples.forEach((p, i) => {
        if (p.ok && p.ms !== null) path += `${path && samples[i - 1]?.ok ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.ms).toFixed(1)}`;
        else svg += `<rect x="${(x(i) - 2).toFixed(1)}" y="${T}" width="4" height="${H - T - B}" class="pg-loss"/>`;
      });
      if (path) svg += `<path d="${path}" class="pg-line"/>`;
      samples.forEach((p, i) => { if (p.ok && p.ms !== null) svg += `<circle cx="${x(i).toFixed(1)}" cy="${y(p.ms).toFixed(1)}" r="2" class="pg-dot"/>`; });
      chart.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${svg}</svg>`;
    }
    let busy = false;
    async function loop() {
      if (busy) return;
      busy = true;
      while (running && !closed) {
        const t0 = Date.now();
        let r;
        try { r = await api('GET', `${API}/addresses/${a.id}/ping`); } catch (err) { toast(err.message, 'error'); running = false; pauseBtn.textContent = t('Fortsetzen'); break; }
        if (closed) break;
        samples.push({ ok: r.ok, ms: r.ms, at: r.at });
        if (samples.length > MAXN) samples.shift();
        draw();
        if (r.changed) reload();
        await new Promise(res => setTimeout(res, Math.max(0, every - (Date.now() - t0))));
      }
      busy = false;
    }
    draw();
    loop();
    return modal;
  }

  async function runCheck(node, ids, btn) {
    const count = ids ? ids.length : addrsIn(node).length;
    if (!count) return toast(t('Keine eingetragenen Adressen zum Prüfen'), 'error');
    if (btn) { btn.disabled = true; btn.textContent = t('Prüfe …'); }
    toast(t('Prüfe {0} {1} vom Leitstand-Server aus …', count, count === 1 ? t('Adresse') : t('Adressen')));
    try {
      const r = await api('POST', `${API}/check`, ids ? { ids } : { net_id: node.id });
      toast(t('{0} geprüft: {1} erreichbar, {2} mit DNS-Namen', r.checked, r.reachable, r.resolved));
      await reload();
    } catch (err) {
      toast(err.message, 'error');
      if (btn) { btn.disabled = false; btn.textContent = t('Erreichbarkeit prüfen'); }
    }
  }

  // Erklärung für Prüfen/Scannen – gleiche Bausteine in beiden Dialogen
  const probeInfo = items => h('ul', { class: 'probe-info' }, items.map(x => h('li', {}, x)));
  const probeNotes = () => [
    t('Läuft auf dem Leitstand-Server (Docker-Container), nicht in diesem Browser – Ping und Reverse-DNS aus dessen Netz.'),
    t('„offline“ heißt nur: keine Antwort auf Ping. Viele Geräte (Windows, Handys, manches IoT) antworten grundsätzlich nicht, oder die Firewall blockt ICMP zwischen VLANs. Ob ein Gerät da ist, zeigen DHCP-Leases, ARP und UniFi im Abgleich verlässlicher.'),
    t('Die Spalte „DNS-Name“ zeigt, ob Vorwärts- (A) und Rückwärtsauflösung (PTR) zum Namen passen. Den Hostnamen befüllt die DNS-Integration im Abgleich (mit „Domain abschneiden“).')
  ];

  // Eingetragene Adressen prüfen (Ping + Reverse-DNS) – nur Anzeige, ändert keine Werte
  function checkDialog(node, ids = null) {
    const count = ids ? ids.length : addrsIn(node).length;
    if (!count) return toast(t('Keine eingetragenen Adressen zum Prüfen'), 'error');
    const result = h('div', {});
    const okBtn = h('button', { class: 'btn primary' }, t('Erreichbarkeit prüfen'));
    okBtn.onclick = async () => {
      okBtn.disabled = true;
      okBtn.textContent = t('Prüfe …');
      result.replaceChildren(h('div', { class: 'muted' }, t('Prüfe {0} {1} vom Leitstand-Server aus …', count, count === 1 ? t('Adresse') : t('Adressen'))));
      try {
        const r = await api('POST', `${API}/check`, ids ? { ids } : { net_id: node.id });
        result.replaceChildren(h('div', {}, t('{0} geprüft: {1} erreichbar, {2} mit DNS-Namen', r.checked, r.reachable, r.resolved)));
        okBtn.textContent = t('Fertig');
        okBtn.disabled = false;
        okBtn.onclick = () => modal.close();
        await reload();
      } catch (err) {
        result.replaceChildren(h('div', { class: 'kv-error' }, err.message));
        okBtn.disabled = false;
        okBtn.textContent = t('Erreichbarkeit prüfen');
      }
    };
    const modal = openModal({
      title: ids ? t('{0} {1} prüfen', count, count === 1 ? t('Adresse') : t('Adressen')) : t('Adressen prüfen: {0}/{1}', node.network, node.prefix),
      body: h('div', { class: 'paste-dialog' },
        h('p', {}, t('Prüft nur die eingetragenen Adressen{0} – nicht eingetragene nicht (dafür „Netz anpingen“).', ids ? t(' (die markierten)') : '')),
        probeInfo([
          t('Ping: einmal, mit 1 Sekunde Wartezeit → Spalte „Ping“ (online mit Antwortzeit oder offline).'),
          t('DNS (A und PTR) → Spalte „DNS-Name“.'),
          t('Ändert keine Werte: Hostname, Status und alles andere bleiben, es wird nichts angelegt.'),
          t('Höchstens 4096 Adressen auf einmal. Regelmäßig: Rechtsklick auf ein Netz → „Regelmäßig prüfen (Ping/DNS) …“.'),
          ...probeNotes()
        ]),
        result)
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' },
      h('span', { class: 'tb-space' }), h('button', { class: 'btn', onclick: () => modal.close() }, t('Schließen')), okBtn));
  }

  function scanDialog(node) {
    const hosts = hostRange(node).count;
    if (hosts > 4096n) return toast(t('Netz zu groß zum Abtasten (höchstens 4096 Adressen, z. B. /20)'), 'error');
    const add = h('input', { type: 'checkbox', checked: true });
    const dnsBox = h('input', { type: 'checkbox', checked: true });
    const result = h('div', {});
    const okBtn = h('button', { class: 'btn primary' }, t('Anpingen'));
    const run = async () => {
      okBtn.disabled = true;
      okBtn.textContent = t('Pinge an …');
      result.replaceChildren(h('div', { class: 'muted' }, t('{0} Adressen werden vom Leitstand-Server aus angepingt – das kann bis zu {1} Sekunden dauern.', num(hosts), Math.max(5, Math.ceil(Number(hosts) / 32) * 2))));
      try {
        const r = await api('POST', `${API}/nets/${node.id}/scan`, { add: add.checked, dns: dnsBox.checked });
        result.replaceChildren(
          h('div', {}, t('{0} angepingt: {1} erreichbar, {2} mit DNS-Namen{3}.', r.checked, r.reachable, r.resolved, r.added ? t(', {0} neu eingetragen', r.added) : '')),
          !add.checked && r.found.some(f => f.reachable && !f.known) ? h('div', { class: 'muted small' }, t('Neue erreichbare Adressen stehen als Befund im Abgleich (Quelle „Ping“) – dort in den Plan übernehmen oder so lassen.')) : null,
          r.found.length ? h('div', { class: 'scan-list' }, r.found.map(f => h('div', { class: 'scan-row' },
            h('span', { class: `ping-dot ${f.reachable ? 'ok' : 'down'}` }),
            h('span', { class: 'mono' }, f.address),
            h('span', { class: 'mono muted' }, f.dns || ''),
            h('span', { class: 'muted small' }, f.known ? t('bereits eingetragen') : (add.checked && f.reachable ? t('eingetragen') : t('neu')))))) : null);
        okBtn.textContent = t('Fertig');
        okBtn.disabled = false;
        okBtn.onclick = () => modal.close();
        tab = 'addresses';
        await reload({ type: 'net', id: node.id });
      } catch (err) {
        result.replaceChildren(h('div', { class: 'kv-error' }, err.message));
        okBtn.disabled = false;
        okBtn.textContent = t('Anpingen');
      }
    };
    okBtn.onclick = run;
    const modal = openModal({
      title: t('Netz anpingen: {0}/{1}', node.network, node.prefix),
      body: h('div', { class: 'paste-dialog' },
        h('p', {}, t('Pingt jede Adresse des Netzes an – auch die nicht eingetragenen (ohne Netz- und Broadcast-Adresse).')),
        probeInfo([
          t('Ping und (wenn gewählt) Reverse-DNS für alle {0} Adressen; gefunden ist, was antwortet oder einen DNS-Namen hat.', num(hosts)),
          t('Antwortende Adressen, die nicht im Plan stehen oder dort frei sind, werden zu Befunden im Abgleich (Quelle „Ping“). Mit „Gefundene Adressen eintragen“ werden neue gleich angelegt (Status „Belegt“, Name aus DNS) – rückgängig machbar.'),
          t('Bei schon eingetragenen Adressen werden wie bei „Erreichbarkeit prüfen“ die Spalten „Ping“ und „DNS-Name“ aktualisiert.'),
          t('Höchstens 4096 Adressen (bis /20). Regelmäßig: Abgleich → Zeitpläne („Netze anpingen“).'),
          ...probeNotes()
        ]),
        h('label', { class: 'check' }, add, h('span', {}, t('Gefundene Adressen gleich eintragen (Hostname aus DNS)'))),
        h('label', { class: 'check' }, dnsBox, h('span', {}, t('Reverse-DNS abfragen'))),
        result)
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' },
      h('span', { class: 'tb-space' }), h('button', { class: 'btn', onclick: () => modal.close() }, t('Schließen')), okBtn));
  }

  // DHCP-Marken wie im Raster: POOL (gelb) = liegt im DHCP-Pool, RES (orange) = Reservierung;
  // „RES +“ beim Darüberfahren (nur in Netzen mit Scope)
  function resTag(a) {
    const sc = scopeOfAddr(a);
    const pool = sc && a.v !== undefined && poolHas(sc, a.v)
      ? h('span', { class: 'pool-tag', title: a.dhcp_res ? t('Im DHCP-Pool und reserviert – besser eine Adresse außerhalb des Pools reservieren') : t('Im DHCP-Pool – der DHCP-Server vergibt diese Adresse dynamisch') }, 'POOL') : null;
    if (a.dhcp_res) return [pool, h('span', { class: 'res-tag', title: t('DHCP-Reservierung (MAC {0})', a.mac) }, 'RES')];
    if (!sc || !writable(a.space)) return pool;
    return [pool, h('button', {
      class: 'res-add', disabled: !a.mac, title: a.mac ? t('Als DHCP-Reservierung eintragen (IP, MAC, Hostname)') : t('Ohne MAC-Adresse keine Reservierung möglich'),
      onclick: e => { e.stopPropagation(); reserveAddrs([a]); }
    }, 'RES +')];
  }
  function resMenu(a) {
    const sc = scopeOfAddr(a);
    if (!sc || !writable(a.space)) return [];
    if (a.dhcp_res) return [{ label: t('DHCP-Reservierung entfernen'), icon: 'mdi-pin-off-outline', run: () => unreserveAddrs([a]) }];
    return [{ label: t('Als DHCP-Reservierung …'), icon: 'mdi-pin-outline', on: !!a.mac, title: a.mac ? '' : t('Ohne MAC-Adresse keine Reservierung möglich'), run: () => reserveAddrs([a]) }];
  }

  function addressTable(node) {
    const list = addrsIn(node);
    const extraRows = node.fam.v === 4 ? edgeRows(node) : [];
    if (!list.length && !extraRows.length) return h('div', { class: 'ipam-empty muted' }, t('Noch keine Adressen eingetragen.'));
    // Marken (POOL, RES, Gateway, Web) in der ganzen Liste im gleichen Abstand: Adresse auf die längste Adresse auffüllen
    const addrCh = Math.max(7, ...list.map(x => x.address.length));
    return gridTable({
      kind: 'addresses', list, ownerKey: node.key, extraRows,
      rowClass: () => 'addr',
      rowMenu: (a, sel = [a]) => sel.length > 1 ? [
        { label: t('Adressen kopieren ({0})', sel.length), icon: 'mdi-content-copy', run: async () => { await copyText(sel.map(x => x.address).join('\n')); toast(t('{0} Adressen kopiert', sel.length)); } },
        { label: t('Jetzt prüfen (Ping + DNS) – {0} Adressen', sel.length), icon: 'mdi-lan-check', run: () => runCheck(null, sel.map(x => x.id)) },
        { label: t('Web-Link …'), icon: 'mdi-web', on: sel.every(x => writable(x.space)), run: () => webLinkDialog(sel) },
        { label: t('Bereinigen ({0}) …', sel.length), icon: 'mdi-broom', on: sel.every(x => writable(x.space)), title: t('Adressen bleiben im Plan, werden aber wieder frei (Hostname, MAC, Gerät, Reservierung … leeren)'), run: () => clearAddressesDialog(sel) },
        { label: t('Löschen ({0}) …', sel.length), icon: 'mdi-trash-can-outline', danger: true, run: () => bulkDeleteAddresses(sel) }
      ] : [
        { label: t('Details bearbeiten …'), icon: 'mdi-pencil-outline', run: () => addressDialog(node, a) },
        { label: t('Adresse kopieren'), icon: 'mdi-content-copy', run: async () => { await copyText(a.address); toast(t('Adresse kopiert')); } },
        { label: t('Jetzt prüfen (Ping + DNS)'), icon: 'mdi-lan-check', run: () => runCheck(null, [a.id]) },
        { label: t('Ping …'), icon: 'mdi-pulse', run: () => pingDialog(a) },
        ...resMenu(a),
        { label: t('Bereinigen …'), icon: 'mdi-broom', on: writable(a.space), title: t('Adresse bleibt im Plan, wird aber wieder frei (Hostname, MAC, Gerät, Reservierung … leeren)'), run: () => clearAddressesDialog([a]) },
        { label: t('Löschen …'), icon: 'mdi-trash-can-outline', danger: true, run: () => bulkDeleteAddresses([a]) }
      ],
      cols: [
        { head: t('Adresse'), col: 'addr', cell: a => h('td', { class: 'open-net', title: t('Details öffnen'), onclick: () => addressDialog(node, a) },
          h('span', { class: 'mono net-link addr-txt', style: `min-width:${addrCh}ch` }, a.address), resTag(a), a.address === node.gateway ? h('span', { class: 'chip tiny' }, t('Gateway')) : null, webTag(a)) },
        { head: t('Hostname'), col: 'host', cell: a => editCell(a, 'hostname', 'addresses') },
        { head: 'MAC', col: 'mac', cell: a => editCell(a, 'mac', 'addresses') },
        { head: t('Beschreibung'), col: 'desc', cell: a => editCell(a, 'description', 'addresses') },
        { head: t('Status'), col: 'astatus', cell: a => statusCell(a, 'addresses') },
        { head: t('Ping'), col: 'ping', cell: a => pingCell(a) },
        { head: t('Zuletzt gesehen'), col: 'seen', cell: a => seenCell(a) },
        { head: t('Standort'), col: 'aloc', cell: a => locCell(a, 'addresses') },
        { head: t('DNS-Name'), col: 'dnsname', cell: a => dnsCellName(a), hint: t('Zeichen vor dem Namen: ✓ steht so im DNS · ○ (braun) noch nicht übertragen – Netzplan › DNS › Abgleich · ✓ (gedämpft) steht im DNS, nur die TTL weicht ab · ! Fehler – siehe DNS › Prüfung · – keine passende Zone · ? noch nicht verglichen · → IP: löst beim Prüfen auf eine andere IP auf · Details: Maus auf den Namen') },
        { head: t('Weitere Namen'), col: 'dnsalias', cell: a => editCell(a, 'dns_alias', 'addresses') },
        ...cfFor('addresses').map(f => ({ head: f.name, col: `cf-${f.key}`, cell: a => cfCell(a, f, 'addresses') }))
      ]
    });
  }

  // Netz- und Broadcast-Adresse eines Netzes nutzbar machen (mit Rückfrage)
  async function enableEdges(node) {
    if (!await confirmDialog({
      message: t('Netz- und Broadcast-Adresse von {0}/{1} als normale Adressen nutzen? (z. B. NAT-Pool – lässt sich im Netz unter „Bearbeiten“ wieder abschalten)', node.network, node.prefix),
      confirmText: t('Nutzbar machen')
    })) return;
    act(() => api('PUT', `${API}/nets/${node.id}`, { edges_usable: 1 }), t('Netz- und Broadcast-Adresse sind jetzt nutzbar'), { type: 'net', id: node.id });
  }

  // Belegung nach Status (für Raster und Prozentleiste)
  function addrStats(node) {
    const hr = hostRange(node);
    // Einträge mit Status „Frei“ zählen als frei
    const counts = { used: 0n, reserved: 0n, dhcp: 0n };
    for (const a of addrsIn(node)) if (a.v >= hr.first && a.v <= hr.last && a.status !== 'free') counts[a.status] = (counts[a.status] || 0n) + 1n;
    const taken = Object.values(counts).reduce((x, y) => x + y, 0n);
    return { total: hr.count, counts, free: hr.count > taken ? hr.count - taken : 0n };
  }
  const pctOf = (part, total) => (total > 0n ? Number((part * 1000n) / total) / 10 : 0);

  // Prozentleiste mit Legende (immer sichtbar, auch wenn das Raster ausgeblendet ist)
  function statsBar(node) {
    const st = addrStats(node);
    const parts = [['used', t('belegt'), st.counts.used], ['dhcp', 'DHCP', st.counts.dhcp], ['reserved', t('reserviert'), st.counts.reserved], ['free', t('frei'), st.free]];
    return h('div', { class: 'addr-stats' },
      h('div', { class: 'stack-bar', title: parts.map(([, l, n]) => `${l}: ${num(n)} (${pctOf(n, st.total).toLocaleString(locale())} %)`).join(' · ') },
        parts.filter(([, , n]) => n > 0n).map(([k, , n]) => h('span', { class: `seg a-${k}`, style: { width: `${pctOf(n, st.total)}%` } }))),
      // Legende in zwei Zeilen: Füllung = Status, Rahmen/Muster = Zusatz (beides kombiniert sich)
      h('div', { class: 'map-legend small' },
        h('span', { class: 'lg-title muted' }, t('Füllung (Status):')),
        parts.map(([k, l, n]) => h('span', { class: 'lg' },
          h('span', { class: `cell a-${k}` }), h('span', {}, l), h('strong', {}, `${pctOf(n, st.total).toLocaleString(locale())} %`), h('span', { class: 'muted' }, `(${num(n)})`))),
        edgesReserved(node) ? null : h('span', { class: 'muted' }, node.prefix >= 31 ? t('alle Adressen nutzbar (/31, /32)') : t('inkl. Netz- und Broadcast-Adresse')),
        mapLegend(node).some(Boolean) ? null : dhcpHelpBtn()),
      (() => {
        const marks = mapLegend(node).filter(Boolean);
        return marks.length ? h('div', { class: 'map-legend small' },
          h('span', { class: 'lg-title muted' }, t('Rahmen & Muster (zusätzlich):')), ...marks,
          scopeOfNet(node) || addrsIn(node).some(a => a.dhcp_res) ? h('span', { class: 'muted lg-hint' }, loadPref(MAPSTYLE_KEY, 'band') === 'band'
            ? t('– kombinierbar mit der Füllung, z. B. grün + gelbes Band = belegte Adresse im DHCP-Pool, Band + oranger Rahmen = Reservierung im Pool')
            : t('– kombinierbar mit der Füllung, z. B. grün + schraffiert = belegte Adresse im DHCP-Pool')) : null,
          dhcpHelpBtn()) : null;
      })());
  }
  // Kleine DHCP-Hilfe direkt am Raster (Sprache des Netzplans)
  const dhcpHelpBtn = () => h('button', { class: 'icon-btn dhcp-help-btn', title: t('DHCP-Hilfe: Pool, Reservierung, Konflikte'), onclick: () => dhcpHelpDialog() }, h('span', {}, '?'), h('span', { class: 'dhcp-help-lbl' }, 'DHCP'));
  function dhcpHelpDialog() {
    const de = lang() === 'de';
    const band = loadPref(MAPSTYLE_KEY, 'band') === 'band';
    const b = x => h('strong', {}, x);
    // Beispiel-Kästchen genau wie im Raster (gleiche Klassen)
    const tile = cls => h('span', { class: `cell ${cls}` });
    const tiles = (...cls) => h('span', { class: 'dh-tiles addr-map' }, cls.map(tile));
    const S = (title, ...items) => h('section', { class: 'dh-sec' }, h('h3', {}, title), h('ul', {}, items.map(x => h('li', {}, ...(Array.isArray(x) ? x : [x])))));
    const T = (title, rows) => h('section', { class: 'dh-sec' }, h('h3', {}, title),
      h('div', { class: 'dh-legend' }, rows.map(([cls, text]) => h('div', { class: 'dh-row' }, tiles(...(Array.isArray(cls) ? cls : [cls])), h('div', {}, ...(Array.isArray(text) ? text : [text]))))));
    const poolTxt = band ? (de ? 'gelbes Band' : 'yellow band') : (de ? 'schraffiert' : 'hatched');
    const resTxt = band ? (de ? 'oranger Rahmen' : 'orange outline') : (de ? 'ockerfarbener Rahmen' : 'ochre outline');
    const body = de ? [
      T('Füllung = Status (Dokumentation)', [
        ['a-used', [b('Belegt'), ' – Adresse ist vergeben (z. B. Server, Drucker, Gerät mit fester IP).']],
        ['a-dhcp', [b('DHCP'), ' – per DHCP vergeben (Lease).']],
        ['a-reserved', [b('Reserviert'), ' – freigehalten, noch nicht in Benutzung.']],
        ['', [b('Frei'), ' – nichts eingetragen.']]
      ]),
      T('Rahmen & Muster = Zusatz', [
        ['pool', [b(`DHCP-Pool (${poolTxt})`), ' – Bereich, aus dem der DHCP-Server dynamisch vergibt.']],
        ['res', [b(`DHCP-Reservierung (${resTxt})`), ' – feste Zuordnung MAC → IP im DHCP-Server.']],
        ['gw', [b('Gateway (blauer Rahmen)'), ' – Standard-Gateway des Netzes.']],
        ['edge', [b('Dunkel'), ' – Netz- bzw. Broadcast-Adresse des Netzes, nicht nutzbar.']],
        [['blk-net', 'blk-bc'], [b('Ecken'), ' – Netz- (grün, oben links) bzw. Broadcast-Adresse (rot, unten rechts) eines /28-Blocks; diese fielen beim weiteren Aufteilen weg.']]
      ]),
      T('Beispiele', [
        [['a-used pool'], ['Belegt + Pool: Gerät hat eine Adresse aus dem DHCP-Pool bekommen bzw. ist dort eingetragen.']],
        [['pool'], ['Frei + Pool: noch nicht vergebene Adresse im Pool – der DHCP-Server kann sie jederzeit vergeben. ', b('Nicht statisch verwenden!')]],
        [['a-used res'], ['Belegt + Reservierung außerhalb des Pools: so soll es sein – das Gerät bekommt immer diese IP.']],
        [['a-used pool res'], ['Belegt + Reservierung im Pool: funktioniert, besser die Reservierung aus dem Pool nehmen.']],
        [['a-used'], ['Belegt ohne DHCP-Markierung: typischerweise eine statische IP am Gerät.']]
      ]),
      S('„Belegt“ heißt nicht „online“',
        'Der Status ist Dokumentation. Ob ein Gerät wirklich aktiv ist, zeigen Ping und „Zuletzt gesehen“ (Erreichbarkeit prüfen, Netz anpingen, regelmäßige Prüfung).',
        'Eine belegte Adresse mit Reservierung kann daher inaktiv sein – Gerät aus, ausgetauscht oder Reservierung veraltet.'),
      S('Reservierung ist eine Zusage, kein Schutz',
        'Der DHCP-Server gibt die reservierte IP nur an diese MAC – trotzdem kann jedes Gerät die IP statisch eintragen.',
        'Kommt danach das reservierte Gerät, bekommt es die IP trotzdem: Reservierungen werden in der Regel nicht vorher geprüft. Folge: IP-Konflikt, sporadische Aussetzer bei beiden Geräten.',
        'Kea (OPNsense) prüft standardmäßig nicht per Ping, ob eine Adresse belegt ist; ein Ping-Check ist nur als optionales Modul in neueren Versionen verfügbar und gilt als unzuverlässig (viele Geräte antworten nicht auf Ping).',
        'Erkennen kann den Konflikt oft nur der Client selbst (ARP-Prüfung, DHCPDECLINE) – bei einer Reservierung hilft das wenig, weil es für diese MAC nur diese eine Adresse gibt.'),
      S('Empfehlungen',
        [b('Statische IPs'), ' aus einem eigenen Bereich – nicht im Pool und nicht reserviert.'],
        [b('Reservierungen'), ' bevorzugt außerhalb des Pools anlegen und regelmäßig prüfen (lange nicht gesehen = vermutlich veraltet).'],
        [b('Echter Schutz'), ' nur im Netz: DHCP Snooping mit IP Source Guard / Dynamic ARP Inspection auf dem Switch, oder IP-MAC-Bindung auf der Firewall für kritische Geräte.'])
    ] : [
      T('Fill = status (documentation)', [
        ['a-used', [b('Used'), ' – the address is assigned (e.g. server, printer, device with a static IP).']],
        ['a-dhcp', [b('DHCP'), ' – handed out via DHCP (lease).']],
        ['a-reserved', [b('Reserved'), ' – kept free, not in use yet.']],
        ['', [b('Free'), ' – nothing registered.']]
      ]),
      T('Outline & pattern = additional', [
        ['pool', [b(`DHCP pool (${poolTxt})`), ' – range the DHCP server hands out dynamically.']],
        ['res', [b(`DHCP reservation (${resTxt})`), ' – fixed mapping MAC → IP in the DHCP server.']],
        ['gw', [b('Gateway (blue outline)'), ' – default gateway of the network.']],
        ['edge', [b('Dark'), ' – network or broadcast address of the network, not usable.']],
        [['blk-net', 'blk-bc'], [b('Corners'), ' – network (green, top left) or broadcast address (red, bottom right) of a /28 block; these would be lost when splitting further.']]
      ]),
      T('Examples', [
        [['a-used pool'], ['Used + pool: the device got an address from the DHCP pool or is registered there.']],
        [['pool'], ['Free + pool: not yet assigned address in the pool – the DHCP server may hand it out at any time. ', b('Do not use it statically!')]],
        [['a-used res'], ['Used + reservation outside the pool: as intended – the device always gets this IP.']],
        [['a-used pool res'], ['Used + reservation inside the pool: works, but better move the reservation out of the pool.']],
        [['a-used'], ['Used without DHCP marker: typically a static IP configured on the device.']]
      ]),
      S('“Used” does not mean “online”',
        'The status is documentation. Whether a device is really active is shown by ping and “last seen” (Check reachability, Ping network, scheduled checks).',
        'A used address with a reservation can therefore be inactive – device off, replaced, or the reservation is outdated.'),
      S('A reservation is a promise, not protection',
        'The DHCP server only gives the reserved IP to that MAC – but any device can still configure the IP statically.',
        'If the reserved device shows up afterwards, it still gets the IP: reservations are usually not checked beforehand. Result: IP conflict, intermittent drop-outs on both devices.',
        'Kea (OPNsense) does not ping-check addresses by default; a ping check is only available as an optional module in newer versions and is considered unreliable (many devices do not answer pings).',
        'Often only the client itself can detect the conflict (ARP check, DHCPDECLINE) – with a reservation that helps little, since there is only this one address for that MAC.'),
      S('Recommendations',
        [b('Static IPs'), ' from a separate range – not in the pool and not reserved.'],
        [b('Reservations'), ' preferably outside the pool, and review them regularly (not seen for a long time = probably outdated).'],
        [b('Real protection'), ' only in the network: DHCP snooping with IP Source Guard / Dynamic ARP Inspection on the switch, or IP-MAC binding on the firewall for critical devices.'])
    ];
    const m = openModal({ title: de ? 'DHCP – kurz erklärt' : 'DHCP – in brief', wide: true, body: h('div', { class: `dhcp-help${band ? ' map-band' : ''}` }, body) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, h('span', { class: 'tb-space' }), h('button', { class: 'btn primary', onclick: () => m.close() }, de ? 'Verstanden' : 'Got it')));
  }

  // Legende der Markierungen im Raster – nur, was in diesem Netz auch vorkommt
  function mapLegend(node) {
    const mapOn = node.fam.v === 4 && node.size <= 1024n && showMap;
    const inNet = addrsIn(node);
    const item = (cls, label, title) => h('span', { class: 'lg mk', title: title || '' }, h('span', { class: `cell ${cls}` }), h('span', {}, label));
    return [
      scopeOfNet(node) ? item('pool', t('DHCP-Pool'), t('Bereich, aus dem der DHCP-Server Adressen vergibt')) : null,
      mapOn && node.gateway ? item('gw', t('Gateway'), t('Gateway-Adresse des Netzes')) : null,
      mapOn && inNet.some(a => a.dhcp_res) ? item('res', t('DHCP-Reservierung'), t('Feste Zuweisung im DHCP-Server (MAC → IP)')) : null,
      mapOn && edgesReserved(node) ? item('edge', t('nicht nutzbar'), t('Netz- und Broadcast-Adresse dieses Netzes – Klick zum Freischalten')) : null,
      mapOn && node.size > 16n ? h('span', { class: 'lg mk', title: t('Netz- bzw. Broadcast-Adresse eines /28-Blocks, falls man das Netz weiter aufteilt – Details beim Darüberfahren') },
        h('span', { class: 'lg-blk' }, h('span', { class: 'cell blk-net' })), h('span', {}, t('Netz je /28')),
        h('span', { class: 'lg-blk' }, h('span', { class: 'cell blk-bc' })), h('span', {}, t('Broadcast je /28'))) : null
    ];
  }

  const MAP_KEY = 'leitstand.ipam.map';
  let showMap = (() => { try { return localStorage.getItem(MAP_KEY) !== '0'; } catch { return true; } })();

  // Belegungsraster für IPv4-Netze bis /22 – Spaltenzahl passt sich der Breite an
  function addressMap(node) {
    if (node.fam.v !== 4 || node.size > 1024n || !showMap) return null;
    // Netz ohne Adressen: kein (leeres) Belegungsraster
    const inNet = addrsIn(node);
    if (!inNet.length) return null;
    const byValue = new Map(inNet.map(a => [a.v, a]));
    const gw = node.gateway ? parseAddr(node.gateway)?.value : null;
    const hr = hostRange(node);
    const cells = [];
    const sc = scopeOfNet(node);
    // Logische Teilblöcke innerhalb des Netzes: /28 (Block im Raster) und /26 – nur wenn kleiner als das Netz selbst
    const total0 = Number(node.size);
    const SUBS = [16, 64].filter(n => n < total0).map(n => ({ n: BigInt(n), prefix: 32 - Math.log2(n) }));
    const last8 = v => `.${Number(v & 255n)}`;
    const subInfo = v => SUBS.map(({ n, prefix }) => {
      const start = node.n + ((v - node.n) / n) * n;
      const end = start + n - 1n;
      const role = v === start ? t('Netzadresse') : v === end ? t('Broadcast') : t('Host');
      return { prefix, block: `${fmtV4(start)}/${prefix}`, net: last8(start), bc: last8(end), hosts: `${last8(start + 1n)} – ${last8(end - 1n)}`, role, special: v === start || v === end };
    });
    // Infofenster beim Darüberfahren (größer und gegliedert statt Browser-Tooltip)
    const tipFor = v => {
      const a = byValue.get(v);
      const edge = v < hr.first || v > hr.last;
      const pool = sc && poolHas(sc, v);
      const row = (k, val, cls = '') => (val ? h('div', { class: `mt-row ${cls}` }, h('span', { class: 'mt-k' }, k), h('span', { class: 'mt-v' }, val)) : null);
      const netRole = v === node.n ? t('Netzadresse des Netzes') : v === node.last && node.prefix < 31 ? t('Broadcast-Adresse des Netzes') : t('Host-Adresse');
      return h('div', {},
        h('div', { class: 'mt-head' }, h('span', { class: 'mt-ip mono' }, fmtV4(v)),
          a ? h('span', { class: `chip tiny a-${a.status}` }, ADDR_STATUS[a.status]) : h('span', { class: 'chip tiny' }, edge ? t('nicht nutzbar') : t('nicht eingetragen'))),
        row(t('Hostname'), a?.hostname),
        row('MAC', a?.mac ? `${a.mac}${vendorText(a.mac) ? ` · ${vendorText(a.mac)}` : ''}` : ''),
        row(t('Beschreibung'), a?.description),
        row(t('DNS'), a?.dns_name),
        row(t('Rolle im Netz'), `${netRole} · ${node.network}/${node.prefix}`),
        row(t('Gateway'), v === gw ? t('ja – Gateway des Netzes') : '', 'mk-gw'),
        row(t('DHCP'), [pool ? t('im DHCP-Pool') : '', a?.dhcp_res ? t('feste Reservierung (MAC → IP)') : ''].filter(Boolean).join(' · '), a?.dhcp_res ? 'mk-res' : ''),
        ...subInfo(v).map(b => h('div', { class: `mt-block${b.special ? ' special' : ''}` },
          h('div', { class: 'mt-k' }, t('/{0}-Block {1}', b.prefix, b.block)),
          h('div', { class: 'mt-v' }, t('Netz {0} · Broadcast {1} · Hosts {2}', b.net, b.bc, b.hosts)),
          h('div', { class: 'mt-role' }, t('→ hier: {0}', b.role)))),
        h('div', { class: 'mt-foot muted' }, edge && !a ? t('Klick: Netz- und Broadcast-Adresse freischalten') : a ? t('Klick: bearbeiten') : t('Klick: Adresse eintragen')));
    };
    for (let v = node.n; v <= node.last; v++) {
      const a = byValue.get(v);
      const edge = v < hr.first || v > hr.last;
      const pool = sc && poolHas(sc, v);
      // Netz-/Broadcast-Adresse eines /28-Blocks dezent markieren (die des ganzen Netzes sind ohnehin „edge“)
      const off = Number(v - node.n) % 16;
      const blk = SUBS.length && !edge ? (off === 0 ? 'blk-net' : off === 15 ? 'blk-bc' : '') : '';
      const cls = ['cell', a ? `a-${a.status}` : '', edge && !a ? 'edge' : '', v === gw ? 'gw' : '', pool ? 'pool' : '', a?.dhcp_res ? 'res' : '', blk].filter(Boolean).join(' ');
      const edgeText = v === node.n ? t('Netzadresse') : v === node.last && node.prefix < 31 ? t('Broadcast') : '';
      const title = `${fmtV4(v)}${a?.hostname ? ` · ${a.hostname}` : ''}${a ? ` · ${ADDR_STATUS[a.status]}` : ''}${edgeText ? ` · ${edgeText}` : ''}${v === gw ? t(' · Gateway') : ''}${pool ? t(' · DHCP-Pool') : ''}${a?.dhcp_res ? t(' · DHCP-Reservierung') : ''}${edge && !a ? t(' – nicht nutzbar, Klick zum Freischalten') : ''}`;
      cells.push({ v, el: h('span', { class: cls, 'aria-label': title, dataset: { v: String(v) }, onclick: edge && !a ? () => enableEdges(node) : () => addressDialog(node, a, a ? null : fmtV4(v)) }) });
    }
    // Raster nach logischen Blöcken: je /28 (16 Adressen) ein Block, größere Lücke an /26-Grenzen (64).
    // Kästchen je Zeile: größte Zweierpotenz, bei der die Kästchen noch gut klickbar sind – die Breite wird ganz genutzt.
    const grid = h('div', { class: 'map-grid' });
    const total = cells.length;
    const BLOCK = Math.min(16, total);
    const label = v => (node.prefix < 24 ? `.${Number((v >> 8n) & 255n)}.${Number(v & 255n)}` : `.${Number(v & 255n)}`);
    const layout = width => {
      const labelW = node.prefix < 24 ? 62 : 44;
      const usable = Math.max(200, width - labelW - 8);
      let cols = BLOCK;
      const gapsFor = c => (c / BLOCK - 1) * 6 + Math.max(0, c / 64 - 1) * 8;
      while (cols * 2 <= total && (usable - gapsFor(cols * 2)) / (cols * 2) >= 18) cols *= 2;
      if (grid.dataset.cols === String(cols)) return;
      grid.dataset.cols = String(cols);
      grid.style.setProperty('--label-w', `${labelW}px`);
      const rows = [];
      for (let i = 0; i < total; i += cols) {
        const blocks = [];
        for (let j = i; j < Math.min(i + cols, total); j += BLOCK) {
          const big = j > i && (j - i) % 64 === 0;
          blocks.push(h('div', { class: `map-block${big ? ' big-gap' : ''}`, style: { gridTemplateColumns: `repeat(${BLOCK}, 1fr)` } },
            cells.slice(j, j + BLOCK).map(c => c.el)));
        }
        rows.push(h('div', { class: 'map-row' }, h('span', { class: 'map-label mono' }, label(cells[i].v)), h('div', { class: 'map-blocks' }, blocks)));
      }
      grid.replaceChildren(...rows);
    };
    const wrap = h('div', { class: 'addr-map' }, grid);
    // Infofenster: immer nur eines; verschwindet, sobald die Maus auf kein Kästchen mehr zeigt, beim Klicken
    // oder Mausrad. Wird das Raster neu aufgebaut, während die Maus ruht, bleibt es stehen (siehe renderDetail).
    let tip = null;
    let shownFor = null;
    const onMove = e => { if (!e.target?.closest?.('.addr-map .cell[data-v]')) hideTip(); };
    const hideTip = () => {
      document.querySelectorAll('.map-tip').forEach(x => x.remove());
      tip = null; shownFor = null;
      document.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('wheel', hideTip, true);
      window.removeEventListener('blur', hideTip);
    };
    wrap.addEventListener('mouseover', e => {
      const c = e.target.closest?.('.cell[data-v]');
      if (!c) { hideTip(); return; }
      if (shownFor === c && tip) return;
      hideTip();
      shownFor = c;
      tip = h('div', { class: 'map-tip' }, tipFor(BigInt(c.dataset.v)));
      document.body.append(tip);
      document.addEventListener('pointermove', onMove, true);
      window.addEventListener('wheel', hideTip, true);
      window.addEventListener('blur', hideTip);
      const r = c.getBoundingClientRect();
      const tw = tip.offsetWidth;
      const th = tip.offsetHeight;
      let left = r.right + 10;
      if (left + tw > window.innerWidth - 8) left = r.left - tw - 10;
      let top = r.top - 8;
      if (top + th > window.innerHeight - 8) top = window.innerHeight - th - 8;
      Object.assign(tip.style, { left: `${Math.max(8, left)}px`, top: `${Math.max(8, top)}px` });
    });
    // beim Neuzeichnen gibt es mouseout ohne Bewegung – nur echtes Verlassen zählt
    const left = e => wrap.isConnected && e.relatedTarget?.isConnected !== false && !e.relatedTarget?.closest?.('.cell[data-v]');
    wrap.addEventListener('mouseleave', e => { if (left(e)) hideTip(); });
    wrap.addEventListener('mouseout', e => { if (left(e)) hideTip(); });
    wrap.addEventListener('click', hideTip);
    new ResizeObserver(entries => layout(entries[0].contentRect.width)).observe(wrap);
    layout(1100);
    return wrap;
  }

  // letzte Mausposition (für Infofenster, die ein Neuzeichnen überdauern)
  let ptrX = -1;
  let ptrY = -1;
  document.addEventListener('pointermove', e => { ptrX = e.clientX; ptrY = e.clientY; }, true);

  // Zeilen für Netz- und Broadcast-Adresse in der Adress-Tabelle (nicht bearbeitbar, aber freischaltbar)
  function edgeRows(node) {
    if (!edgesReserved(node)) return [];
    const inNet = addrsIn(node);
    // ohne eingetragene Adressen keine Netz-/Broadcast-Zeilen („Noch keine Adressen“ genügt)
    if (!inNet.length) return [];
    const have = new Set(inNet.map(a => a.v));
    return [[node.n, t('Netzadresse')], [node.last, t('Broadcast')]].filter(([v]) => !have.has(v)).map(([v, label]) => ({
      sortKey: v, cls: 'gap edge-row',
      cellFor: id => {
        if (id === 'addr') return h('td', { class: 'mono muted' }, fmtV4(v));
        // Inhalt läuft über die (leeren) Nachbarzellen, ohne die Spaltenbreite zu beeinflussen
        if (id === 'host') return h('td', { class: 'edge-cell', colspan: 2, title: t('Bei IPv4 bis /30 normalerweise nicht als Host-Adresse nutzbar') },
          h('div', { class: 'edge-inner' },
            h('span', { class: 'muted' }, t('{0} – nicht nutzbar', label)),
            h('button', { class: 'btn small-btn', title: t('Netz- und Broadcast-Adresse als normale Adressen nutzen, z. B. für NAT-Pools'), onclick: () => enableEdges(node) }, t('Nutzbar machen …'))));
        if (id === 'mac') return null;
        return h('td', {});
      }
    }));
  }

  function infoGrid(node) {
    const { fam } = node;
    const hr = hostRange(node);
    const items = fam.v === 4
      ? [
        ['mask', t('Netzmaske'), `${fmtV4(maskOf(fam, node.prefix))} [/${node.prefix}]`],
        ['wildcard', t('Wildcard'), fmtV4(~maskOf(fam, node.prefix) & allOnes(fam))],
        ['first', t('Erste Adresse'), fmtV4(hr.first)], ['last', t('Letzte Adresse'), fmtV4(hr.last)],
        ['broadcast', t('Broadcast'), node.prefix >= 31 ? '–' : fmtV4(node.last)], ['hosts', t('Hosts'), num(hr.count)],
        ['hex', t('Hex'), hex(fam, node.n)], ['hexmask', t('Hex-Maske'), hex(fam, maskOf(fam, node.prefix))]
      ]
      : [
        ['prefix', t('Präfix'), `/${node.prefix}`], ['addresses', t('Adressen'), big(node.size)],
        ['first', t('Erste Adresse'), fmt(fam, node.n)], ['last', t('Letzte Adresse'), fmt(fam, node.last)]
      ];
    items.push(['type', t('Adresstyp'), t(rangeLabel(fam, node.n))]);
    items.push(['vgroup', t('VLAN-Gruppe'), refText(node, 'vlan_group_id')], ['asn', 'ASN', refText(node, 'asn_id')], ['adsite', t('AD-Site'), refText(node, 'ad_site_id')],
      ['standort', t('Standort'), locFull(node)], ['vrf', 'VRF', refText(node, 'vrf_id')], ['zone', t('Sicherheitszone'), zoneOf(node.zone_id)?.name || '–'],
      ...cfFor('nets').map(f => { const r = cfValue(node, f); return [`cf-${f.key}`, f.name, r.value ? `${r.value}${r.own ? '' : t(' (von {0})', fromLabel(r.from))}` : '–']; }));
    items.push(['changed', t('Geändert'), node.updated_at ? when(node.updated_at) : '–']);
    const all = items.map(([id, label, value]) => ({ id, head: label, value }));
    const shown = arrange(`info-v${fam.v}`, all);
    return h('div', { class: 'ipam-info' },
      shown.map(it => h('div', {
        class: 'info-item movable', draggable: 'true', title: t('Ziehen zum Verschieben'),
        ondragstart: e => { e.dataTransfer.setData('text/x-ipam-info', it.id); e.dataTransfer.effectAllowed = 'move'; },
        ondragover: e => { if (e.dataTransfer.types.includes('text/x-ipam-info')) { e.preventDefault(); e.currentTarget.classList.add('drop'); } },
        ondragleave: e => e.currentTarget.classList.remove('drop'),
        ondrop: e => { e.preventDefault(); moveItem(`info-v${fam.v}`, all, e.dataTransfer.getData('text/x-ipam-info'), it.id); }
      }, h('span', { class: 'info-key' }, it.head), h('span', { class: 'info-val mono' }, copyable(it.value, it.head)))),
      h('button', { class: 'icon-btn info-cfg', title: t('Felder anpassen'), onclick: () => customizeDialog(`info-v${fam.v}`, t('Info-Felder anpassen'), all) }, icon('mdi-cog-outline', 'Anpassen', 'sm')));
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
    if (name.startsWith('table-')) stableWidths(name.slice(6), null); // neue Anordnung → Breiten frisch messen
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
      }, h('span', { class: 'cfg-grip', title: t('Ziehen zum Sortieren') }, '⋮⋮'), h('label', { class: 'check' }, box, h('span', {}, it.head)));
    }));
    paint();
    const save = () => {
      if (order.every(id => hidden.has(id))) return toast(t('Mindestens ein Feld muss sichtbar bleiben'), 'error');
      saveLayout(name, { order, hidden: [...hidden] });
      if (name.startsWith('table-')) stableWidths(name.slice(6), null);
      modal.close();
      render();
    };
    const reset = () => {
      saveLayout(name, null);
      if (name.startsWith('table-')) { const kind = name.slice(6); stableWidths(kind, null); const all = readJson(MANUALW_KEY); delete all[kind]; writeJson(MANUALW_KEY, all); delete seenWidths[kind]; views.get(kind) && (views.get(kind).widths = null); }
      modal.close(); render();
    };
    const modal = openModal({ title, body: h('div', {}, h('p', { class: 'muted small' }, t('Häkchen = sichtbar. Zum Sortieren die Zeilen ziehen – Spaltenköpfe lassen sich auch direkt in der Tabelle ziehen.')), list) });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' },
      footer(modal, t('Übernehmen'), save, [h('button', { class: 'btn', onclick: reset }, t('Zurücksetzen')),
        name.startsWith('table-') ? h('button', { class: 'btn', title: t('Spalten zu auf-/zuklappbaren Gruppen zusammenfassen'), onclick: () => { modal.close(); groupsDialog(name.slice(6), items.map(it => ({ col: it.id, head: it.head }))); } }, t('Gruppen …')) : null,
        name.startsWith('table-') && Object.keys(manualWidths(name.slice(6))).length ? h('button', { class: 'btn', title: t('Von Hand gezogene Spaltenbreiten vergessen'), onclick: () => { const all = readJson(MANUALW_KEY); delete all[name.slice(6)]; writeJson(MANUALW_KEY, all); modal.close(); render(); } }, t('Breiten automatisch')) : null].filter(Boolean))));
  }

  function renderDetail() {
    // Infofenster des Rasters: war eins offen und ruht die Maus, nach dem Neuzeichnen für dasselbe Kästchen wieder zeigen
    const hadMapTip = !!document.querySelector('.map-tip');
    document.querySelectorAll('.map-tip').forEach(x => x.remove());
    if (hadMapTip) requestAnimationFrame(() => {
      const c = document.elementFromPoint(ptrX, ptrY)?.closest?.('.addr-map .cell[data-v]');
      if (c) c.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    tableCtx = null;
    const node = resolve(sel);
    if (!node) { detail.replaceChildren(h('div', { class: 'ipam-empty muted' }, t('Links einen Bereich oder ein Netz auswählen.'))); return; }

    if (node.kind === 'tenant') {
      const nets = node.spaces.reduce((n, sp) => n + sp.count, 0);
      const addrs = node.spaces.reduce((n, sp) => n + sp.addrs.length, 0);
      detail.replaceChildren(...[
        breadcrumb(node),
        h('div', { class: 'ipam-dhead' },
          h('div', { class: 'ipam-dtitle' }, icon('mdi-domain', '', 'sm'), h('span', { class: 'dt-net' }, node.name), h('span', { class: 'dt-name' }, t('Mandant'))),
          h('div', { class: 'net-chips' },
            h('span', { class: 'chip' }, node.spaces.length === 1 ? t('1 Bereich') : t('{0} Bereiche', node.spaces.length)),
            h('span', { class: 'chip' }, netCount(nets)),
            h('span', { class: 'chip' }, t('{0} Adressen', addrs)),
            node.autark ? h('span', { class: 'chip warn', title: t('Autark: nur eigene Einträge, keine globalen') }, t('autark')) : null,
            h('button', { class: 'btn small-btn', disabled: !canAdminT(node.id), onclick: () => tenantDialog(node) }, t('Bearbeiten')))),
        node.description ? h('p', { class: 'ipam-desc' }, node.description) : null,
        h('div', { class: 'ipam-tabbar' },
          h('span', { class: 'section-title' }, t('Bereiche')),
          h('span', { class: 'tb-space' }),
          h('button', { class: 'btn small-btn', onclick: () => assignGlobalsDialog(node.id) }, t('Globale Einträge zuordnen …')),
          h('button', { class: 'btn small-btn', onclick: () => spaceDialog(null, { tenant_id: node.id }) }, t('Bereich anlegen …'))),
        node.spaces.length
          ? h('div', { class: 'tenant-spaces' }, node.spaces.map(sp => h('button', { class: 'tenant-space', onclick: () => select(sp) },
            icon('mdi-earth', '', 'sm'), h('span', { class: 'ts-name' }, sp.name),
            h('span', { class: 'muted small' }, netCount(sp.count)), h('span', { class: 'muted small' }, t('{0} Adressen', sp.addrs.length)),
            sp.description ? h('span', { class: 'muted small ts-desc' }, sp.description) : null)))
          : h('div', { class: 'ipam-empty muted' }, t('Noch keine Bereiche – „Bereich anlegen …“ oder einen vorhandenen Bereich bearbeiten und diesem Mandanten zuordnen.'))
      ].filter(Boolean));
      return;
    }

    if (node.kind === 'space' || node.kind === 'fam') {
      const space = node.kind === 'space' ? node : node.space;
      const list = node.kind === 'space' ? [...space.roots[4], ...space.roots[6]] : node.children;
      const v4 = space.roots[4].length;
      const v6 = space.roots[6].length;
      detail.replaceChildren(...[
        breadcrumb(node),
        h('div', { class: 'ipam-dhead' },
          h('div', { class: 'ipam-dtitle' }, icon(node.kind === 'space' ? 'mdi-earth' : 'mdi-folder-outline', '', 'sm'),
            h('span', { class: 'dt-net' }, node.kind === 'space' ? space.name : famLabel(node)),
            node.kind === 'fam' ? h('span', { class: 'dt-name' }, space.name) : null),
          h('div', { class: 'net-chips' },
            space.tenant ? h('button', { class: 'chip', title: t('Mandant'), onclick: () => select(space.tenant) }, space.tenant.name) : null,
            h('span', { class: 'chip' }, netCount(space.count)),
            node.kind === 'fam' && node.scope ? h('span', { class: 'chip' }, t('{0} Wurzelnetze in diesem Ast', node.children.length)) : h('span', { class: 'chip' }, t('{0} IPv4-, {1} IPv6-Wurzelnetze', v4, v6)),
            h('span', { class: 'chip' }, t('{0} Adressen', space.addrs.length)),
            space.vlan_group_id ? h('span', { class: 'chip', title: t('VLAN-Gruppe des Bereichs') }, t('VLAN-Gruppe {0}', refName('vlan_group_id', space.vlan_group_id))) : null,
            space.asn_id ? h('span', { class: 'chip', title: refName('asn_id', space.asn_id, true) }, refName('asn_id', space.asn_id)) : null,
            space.ad_site_id ? h('span', { class: 'chip', title: t('AD-Site des Bereichs') }, t('Site {0}', refName('ad_site_id', space.ad_site_id))) : null,
            space.location_id ? h('span', { class: 'chip', title: t('Standort des Bereichs') }, refName('location_id', space.location_id)) : null,
            space.vrf_id ? h('span', { class: 'chip', title: t('VRF des Bereichs') }, `VRF ${refName('vrf_id', space.vrf_id)}`) : null,
            node.kind === 'space' ? h('button', { class: 'btn small-btn', disabled: !writable(space), onclick: () => spaceDialog(space) }, t('Bearbeiten')) : null)),
        node.kind === 'space' && space.description ? h('p', { class: 'ipam-desc' }, space.description) : null,
        h('div', { class: 'section-title' }, node.kind === 'space' ? t('Netze auf oberster Ebene') : t('IPv{0}-Netze auf oberster Ebene', node.v)),
        netTable(list, null, node.key)
      ].filter(Boolean));
      return;
    }

    const showTab = tab || (node.children.length ? 'children' : 'addresses');
    const u = usage(node);
    const addrCount = addrsIn(node).length;
    const tabs = h('div', { class: 'seg ipam-tabs' },
      h('button', { class: showTab === 'children' ? 'on' : '', onclick: () => { tab = 'children'; renderDetail(); } }, t('Unternetze ({0})', node.children.length)),
      h('button', { class: showTab === 'addresses' ? 'on' : '', onclick: () => { tab = 'addresses'; renderDetail(); } }, t('Adressen ({0})', addrCount)));
    const tabTools = showTab === 'children'
      ? [
        h('button', { class: 'btn small-btn', disabled: node.prefix >= node.fam.bits, onclick: () => splitDialog(node) }, t('Aufteilen')),
        h('button', { class: 'btn small-btn', onclick: () => netDialog({ context: node }) }, t('Netz anlegen'))
      ]
      : [
        h('button', { class: 'btn small-btn', title: t('Eingetragene Adressen anpingen und per Reverse-DNS nachschlagen (vom Leitstand-Server aus) – füllt die Spalten Ping und DNS-Name, ändert keine Werte'), onclick: () => checkDialog(node) }, t('Erreichbarkeit prüfen')),
        h('button', { class: 'btn small-btn', title: t('Jede Adresse des Netzes anpingen – auch nicht eingetragene; Gefundene erscheinen im Abgleich (vom Leitstand-Server aus)'), onclick: () => scanDialog(node) }, t('Netz anpingen …')),
        h('button', { class: 'btn small-btn', onclick: () => nextFree(node) }, t('Nächste freie Adresse')),
        h('button', { class: 'btn small-btn', onclick: () => addAddressesDialog(node) }, t('Adressen hinzufügen')),
        node.fam.v === 4 && node.size <= 1024n && addrsIn(node).length ? h('button', {
          class: `icon-btn map-toggle${showMap ? ' on' : ''}`, title: showMap ? t('Belegungsraster ausblenden') : t('Belegungsraster einblenden'),
          onclick: () => { showMap = !showMap; try { localStorage.setItem(MAP_KEY, showMap ? '1' : '0'); } catch { /* egal */ } render(); }
        }, icon('mdi-view-grid-outline', 'Raster', 'sm')) : null
      ].filter(Boolean);

    detail.replaceChildren(...[
      breadcrumb(node),
      h('div', { class: 'ipam-dhead' },
        h('div', { class: 'ipam-dtitle' },
          badge(node, ' big'),
          h('span', { class: 'dt-net mono' }, copyable(`${node.network}/${node.prefix}`, t('Netz'))),
          node.name ? h('span', { class: 'dt-name' }, node.name) : null),
        h('div', { class: 'net-chips' },
          statusChip(node.status),
          fieldValue(node, 'vlan_id') ? h('span', { class: 'chip' }, `VLAN ${fieldValue(node, 'vlan_id')}${node.vlan_name ? ` · ${node.vlan_name}` : ''}`) : null,
          node.location ? h('span', { class: 'chip' }, node.location) : null,
          node.gateway ? h('span', { class: 'chip' }, t('Gateway {0}', node.gateway)) : null,
          effLocation(node).mode ? h('span', { class: `chip${effLocation(node).mode === 'none' ? ' transit' : ''}`, title: t('Standort: {0}', locFull(node)) }, locText(effLocation(node))) : null,
          inherited(node, 'asn_id').id ? h('span', { class: 'chip', title: t('ASN: {0}', refText(node, 'asn_id')) }, refName('asn_id', inherited(node, 'asn_id').id)) : null,
          inherited(node, 'vrf_id').id ? h('span', { class: 'chip', title: t('VRF: {0}', refText(node, 'vrf_id')) }, `VRF ${refName('vrf_id', inherited(node, 'vrf_id').id)}`) : null,
          h('button', { class: 'btn small-btn', disabled: !writable(node), onclick: () => netDialog({ node }) }, t('Bearbeiten')))),
      node.description ? h('p', { class: 'ipam-desc' }, node.description) : null,
      templatePanel(node),
      infoGrid(node),
      h('div', { class: 'ipam-usage-row' }, h('span', { class: 'muted small' }, u.detail), usageBar(u)),
      dhcpBlock(node),
      h('div', { class: 'ipam-tabbar' }, tabs, h('span', { class: 'tb-space' }), ...tabTools,
        h('button', { class: 'icon-btn', title: t('Spalten anpassen'), onclick: () => customizeColumns(showTab === 'children' ? 'nets' : 'addresses') }, icon('mdi-table-cog', 'Spalten', 'sm'))),
      showTab === 'children' ? netTable(node.children, node, node.key) : h('div', { class: 'ipam-addr' }, node.fam.v === 4 && addrsIn(node).length ? statsBar(node) : null, addressMap(node), addressTable(node))
    ].filter(Boolean));
  }

  function render() {
    // außerhalb der Probes heißt „Ortszeit“ die des Leitstands (die Probes setzen ihre eigene)
    if (mode !== 'probes') setScope('leitstand');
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
      else if (mode === 'zones') getRegistryUI().renderZones(mainOther);
      else if (mode === 'fields') getRegistryUI().renderFields(mainOther);
      else if (mode === 'sync') modeRoot('sync', getSyncUI);
      else if (mode === 'dhcp') modeRoot('dhcp', getDhcpUI);
      else if (mode === 'dns') modeRoot('dns', getDnsUI);
      else if (mode === 'probes') modeRoot('probes', getProbesUI);
      else if (mode === 'devmon') modeRoot('devmon', getDevmonUI);
      else if (mode === 'diagrams') modeRoot('diagrams', getDiagramUI);
      else if (mode === 'racks') modeRoot('racks', getRackUI);
      else if (mode === 'devices') modeRoot('devices', getDevicesUI);
      else if (mode === 'iam') renderAdmin();
      else if (['xfer', 'care', 'backup', 'settings'].includes(mode)) renderData(mode);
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
  // Lange Auswahllisten (Standorte, Zonen, VLAN-Gruppen …): statt der nativen Liste ein Aufklappfeld mit Live-Suche.
  // Das <select> bleibt das eigentliche Feld – gewählt wird über value + change, bestehende Handler greifen weiter.
  const SEARCH_MIN = 10;
  let selPop = null;
  function closeSelPop() { selPop?.close(); }
  function searchableSelect(s, getOptions = () => [...s.options].map(o => [o.value, o.textContent])) {
    const open = (initial = '') => {
      closeSelPop();
      const opts = getOptions();
      const r = s.getBoundingClientRect();
      const q = h('input', { type: 'search', class: 'sel-pop-q', placeholder: t('Suchen …'), value: initial, spellcheck: false, autocomplete: 'off' });
      const list = h('div', { class: 'sel-pop-list', role: 'listbox' });
      const info = h('div', { class: 'sel-pop-info muted small' });
      const pop = h('div', { class: 'sel-pop' }, q, list, info);
      let shown = [];
      let active = 0;
      const pick = v => {
        close();
        // nicht die ganze Liste ins Feld laden – das <select> wäre sonst so breit wie der längste Eintrag
        if (![...s.options].some(o => o.value === v)) s.append(h('option', { value: v }, opts.find(o => o[0] === v)?.[1] || v));
        if (s.value !== v) { s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); }
        s.focus({ preventScroll: true });
      };
      const paintActive = () => {
        [...list.children].forEach((el, i) => el.classList.toggle('active', i === active));
        list.children[active]?.scrollIntoView({ block: 'nearest' });
      };
      const paint = () => {
        const words = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
        const hits = opts.filter(([, l]) => { const x = String(l).toLowerCase(); return words.every(w => x.includes(w)); });
        shown = hits.slice(0, 400);
        const cur = s.value;
        active = Math.max(0, words.length ? 0 : shown.findIndex(o => o[0] === cur));
        list.replaceChildren(...shown.map(([v, l], i) => h('div', {
          class: `sel-pop-item${v === cur ? ' cur' : ''}`, role: 'option',
          onmousedown: e => e.preventDefault(), onclick: () => pick(v), onmousemove: () => { if (active !== i) { active = i; paintActive(); } }
        }, l)));
        info.textContent = hits.length > shown.length ? t('{0} von {1} – Suche eingrenzen', shown.length, hits.length) : !hits.length ? t('Keine Treffer.') : '';
        paintActive();
      };
      q.addEventListener('input', paint);
      q.addEventListener('keydown', e => {
        if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(shown.length - 1, active + 1); paintActive(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); paintActive(); }
        else if (e.key === 'PageDown') { e.preventDefault(); active = Math.min(shown.length - 1, active + 10); paintActive(); }
        else if (e.key === 'PageUp') { e.preventDefault(); active = Math.max(0, active - 10); paintActive(); }
        else if (e.key === 'Enter') { e.preventDefault(); if (shown[active]) pick(shown[active][0]); }
        else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(); s.focus({ preventScroll: true }); }
      });
      const outside = e => { if (!pop.contains(e.target) && e.target !== s) close(); };
      const onScroll = e => { if (!pop.contains(e.target)) close(); };
      function close() {
        pop.remove();
        document.removeEventListener('pointerdown', outside, true);
        window.removeEventListener('scroll', onScroll, true);
        window.removeEventListener('resize', close);
        if (selPop?.pop === pop) selPop = null;
      }
      selPop = { pop, close };
      document.body.append(pop);
      // unter dem Feld, bei zu wenig Platz darüber; mindestens so breit wie das Feld
      const w = Math.max(r.width, 260);
      const left = Math.min(r.left, window.innerWidth - w - 8);
      const below = window.innerHeight - r.bottom;
      Object.assign(pop.style, { left: `${Math.max(8, left)}px`, width: `${w}px` });
      if (below < 300 && r.top > below) pop.style.bottom = `${window.innerHeight - r.top + 4}px`; else pop.style.top = `${r.bottom + 4}px`;
      paint();
      q.focus();
      if (initial) q.setSelectionRange(initial.length, initial.length);
      setTimeout(() => {
        document.addEventListener('pointerdown', outside, true);
        window.addEventListener('scroll', onScroll, true);
        window.addEventListener('resize', close);
      });
    };
    const many = () => getOptions().length >= SEARCH_MIN;
    s.addEventListener('mousedown', e => {
      if (e.button !== 0 || s.disabled || !many()) return;
      e.preventDefault();
      e.stopPropagation();
      if (selPop && document.body.contains(selPop.pop)) { closeSelPop(); return; }
      s.focus({ preventScroll: true });
      open();
    });
    s.addEventListener('keydown', e => {
      if (s.disabled || !many()) return;
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'F4' || (e.altKey && e.key === 'ArrowDown')) { e.preventDefault(); open(); }
      else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); open(e.key); }
    });
    s.dataset.searchable = '1';
    return s;
  }

  // Auswahl in Tabellenzeilen: zunächst nur der aktuelle Eintrag, die übrigen erst beim Anklicken/Fokus.
  // (Hunderte Standorte × viele Zeilen wären sonst zehntausende <option>-Elemente bei jedem Klick.)
  function lazySelect(options, value) {
    const v = String(value ?? '');
    const cur = options.find(o => o[0] === v) || options[0] || ['', ''];
    const s = h('select', {}, h('option', { value: cur[0] }, cur[1]));
    s.value = cur[0];
    let filled = false;
    s.fill = () => {
      if (filled) return;
      filled = true;
      const keep = s.value;
      s.replaceChildren(...options.map(([a, l]) => h('option', { value: a }, l)));
      s.value = keep;
    };
    // lange Listen: Aufklappfeld mit Suche – das Feld selbst behält nur den gewählten Eintrag
    if (options.length >= SEARCH_MIN) searchableSelect(s, () => options);
    else for (const ev of ['mousedown', 'keydown', 'focus', 'touchstart']) s.addEventListener(ev, s.fill, { passive: true });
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
    h('button', { class: 'btn', onclick: () => (modal.requestClose ? modal.requestClose() : modal.close()) }, t('Abbrechen')),
    h('button', { class: 'btn primary', onclick: onOk }, okLabel)
  ];

  function prefixOptions(fam, from, to) {
    const out = [];
    for (let p = from; p <= to; p++) out.push([String(p), fam.v === 4 ? `/${p}  ·  ${fmtV4(maskOf(fam, p))}` : `/${p}`]);
    return out;
  }

  // ---------- Bereich ----------

  // Globale Einträge den Mandanten zuordnen – mit Vorschlag nach Verwendung (focus = Mandant, dessen Einträge zuerst)
  const KIND_NAMES = () => ({ locations: t('Standort'), vlan_groups: t('VLAN-Gruppe'), vlans: 'VLAN', asns: 'ASN', ad_sites: t('AD-Site'), vrfs: 'VRF', zones: t('Sicherheitszone'), custom_fields: t('Feld'), templates: t('Vorlage'),
    racks: t('Rack'), diagrams: t('Plan'), probes: t('Probe'), probe_tests: t('Test'), probe_packages: t('Testpaket'), probe_profiles: t('Messprofil'), probe_device_profiles: t('Geräteprofil'),
    probe_thresholds: t('Grenzwert-Profil'), probe_boards: t('Dashboard'), probe_charts: t('Diagramm'), probe_groups: t('Gruppe'), probe_areas: t('Einsatzbereich'), dns_servers: t('DNS-Server'), dns_zones: t('DNS-Zone') });
  async function assignGlobalsDialog(focus = null) {
    let list;
    try { list = await api('GET', `${API}/tenants/globals`); } catch (err) { return toast(err.message, 'error'); }
    if (!list.length) return toast(t('Es gibt keine globalen Einträge'));
    const usedBy = g => (g.uses === null ? '–' : g.tenants.length ? g.tenants.map(x => (x === null ? t('ohne Mandant') : tenantNameOf(x))).join(', ') : t('nicht verwendet'));
    // Sortierung: Vorschlag für den gewählten Mandanten zuerst, dann mit Vorschlag, dann Rest
    const rank = g => (focus && g.tenants.includes(focus) ? 0 : g.suggest ? 1 : g.tenants.length ? 3 : 2);
    list.sort((a, b) => rank(a) - rank(b) || a.table.localeCompare(b.table) || String(a.label).localeCompare(String(b.label)));
    const rows = list.map(g => {
      const sel = selectEl(tenantOptions(), String(g.suggest ?? ''));
      sel.className = 'ref-sel';
      const mixed = g.tenants.length > 1;
      return {
        g, sel,
        el: h('tr', {},
          h('td', { class: 'muted small' }, KIND_NAMES()[g.table] || g.table),
          h('td', {}, g.label),
          h('td', { class: `small${mixed ? ' warn-text' : ''}`, title: mixed ? t('Von mehreren Mandanten verwendet – bleibt global (oder vorher die Verwendung ändern)') : '' }, usedBy(g)),
          h('td', {}, sel, g.suggest ? h('span', { class: 'chip tiny', title: t('Nur dieser Mandant verwendet den Eintrag') }, t('Vorschlag')) : null))
      };
    });
    const suggested = rows.filter(r => r.g.suggest).length;
    const m = openModal({
      title: t('Globale Einträge zuordnen'), wide: 'xl',
      body: h('div', {},
        h('p', { class: 'muted small' }, t('Globale Einträge sieht jeder Mandant. Hier legst du fest, welche zu einem Mandanten gehören. Vorgeschlagen wird der Mandant, wenn nur er den Eintrag verwendet. Einträge, die mehrere Mandanten verwenden, müssen global bleiben, außer du änderst vorher die Verwendung.')),
        h('div', { class: 'ipam-table-wrap tall' }, h('table', { class: 'ipam-table assign-table' },
          h('thead', {}, h('tr', {}, [t('Art'), t('Eintrag'), t('Verwendet von'), t('Mandant')].map(x => h('th', {}, x)))),
          h('tbody', {}, rows.map(r => r.el)))))
    });
    const apply = items => {
      if (!items.length) return toast(t('Keine Änderung'), 'error');
      act(() => api('POST', `${API}/tenants/assign`, { items }), r => t('{0} Einträge zugeordnet', r.assigned), () => { m.close(); return null; });
    };
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' },
      h('button', { class: 'btn left', disabled: !suggested, onclick: () => apply(rows.filter(r => r.g.suggest).map(r => ({ table: r.g.table, id: r.g.id, tenant_id: r.g.suggest }))) }, t('Alle Vorschläge übernehmen ({0})', suggested)),
      h('button', { class: 'btn', onclick: () => m.close() }, t('Abbrechen')),
      h('button', { class: 'btn primary', onclick: () => apply(rows.filter(r => r.sel.value).map(r => ({ table: r.g.table, id: r.g.id, tenant_id: Number(r.sel.value) }))) }, t('Auswahl übernehmen'))));
  }

  // ---------- Verwaltung: Mandanten (gelten im ganzen Tool), später Benutzer und Rechte ----------
  // Verwaltung › Daten: was früher im Menü „Daten“ stand – Import/Export, Datenpflege, Einstellungen, Protokoll
  function renderData(part) {
    const current = resolve(sel);
    const space = current ? (current.kind === 'space' ? current : current.space) : null;
    const dl = (what, sp) => { const a = h('a', { href: `${API}/export?what=${what}${sp ? `&space=${sp.id}` : ''}`, download: '' }); document.body.append(a); a.click(); a.remove(); };
    const canImport = viewWritable() || Object.values(acc().tenants).some(r => r !== 'ro') || Object.values(acc().spaces || {}).some(r => r === 'rw' || r === 'admin');
    const item = (ic, label, desc, run, on = true) => h('button', { class: 'data-item', disabled: !on, onclick: run }, icon(ic, '', 'sm'), h('span', { class: 'data-item-t' }, h('strong', {}, label), desc ? h('span', { class: 'muted small' }, desc) : null));
    const card = (title, ic, help, ...items) => h('div', { class: 'data-card' }, h('div', { class: 'data-card-h' }, icon(ic, '', 'sm'), h('span', {}, title)), help ? h('p', { class: 'muted small' }, help) : null, h('div', { class: 'data-items' }, ...items.filter(Boolean)));
    // je Reiter eine Seite mit seinen Karten (früher alles auf „Daten“)
    const cards = {
      xfer: () => [card(t('Import'), 'mdi-tray-arrow-down', t('Netze, Adressen, VLANs, Standorte … aus CSV, Excel oder XML. Mit Vorschau, Zuordnung der Spalten und gespeicherten Import-Profilen; läuft als eine Aktion und lässt sich rückgängig machen.'),
          item('mdi-tray-arrow-down', t('Import (CSV/Excel/XML) …'), t('Datei wählen, Spalten zuordnen, prüfen, übernehmen'), () => importDialog(), canImport)),
        card(t('Export'), 'mdi-file-delimited-outline', t('Als CSV – nur, was du sehen darfst (Mandant, Bereiche).'),
          space ? item('mdi-file-delimited-outline', t('Export Netze „{0}“', space.name), t('nur dieser Bereich'), () => dl('nets', space)) : null,
          space ? item('mdi-file-delimited-outline', t('Export Adressen „{0}“', space.name), t('nur dieser Bereich'), () => dl('addresses', space)) : null,
          item('mdi-file-delimited-outline', t('Export alle Netze'), '', () => dl('nets')),
          item('mdi-file-delimited-outline', t('Export alle Adressen'), '', () => dl('addresses')))],
      care: () => [card(t('Datenpflege'), 'mdi-broom', t('Aufräumen und zuordnen.'),
          item('mdi-form-textbox', t('Attribute (eigene Felder) …'), t('zusätzliche Felder für Netze, Adressen, Geräte …'), () => setMode('fields')),
          item('mdi-map-marker-question-outline', t('Adressen ohne Netz ({0}) …', orphanAddrs().length), t('Adressen, zu denen kein Netz passt'), () => orphanDialog()),
          item('mdi-domain-switch', t('Globale Einträge zuordnen …'), t('globale Netze, VLANs … einem Mandanten geben'), () => assignGlobalsDialog(viewTenantId()), model.tenants.length > 0 && (acc().superuser || acc().global === 'rw' || Object.values(acc().tenants).includes('admin'))))],
      backup: () => [card(t('Sichern und Verlauf'), 'mdi-history', t('Jede Änderung ist eine rückgängig machbare Aktion. Die Zeitmaschine sichert den ganzen Stand (auch Racks, Pläne, Monitoring-Einstellungen) und stellt ihn wieder her; das Protokoll zeigt, wer was wann geändert hat.'),
          item('mdi-backup-restore', t('Zeitmaschine …'), t('Stand sichern, zu einem gesicherten Stand zurück'), () => timeMachine(), acc().superuser),
          item('mdi-history', t('Protokoll'), t('alle Änderungen mit Benutzer und Zeit'), () => logDialog(), acc().superuser))],
      settings: () => [card(t('Einstellungen und Anbindungen'), 'mdi-cog-outline', '',
          item('mdi-palette-outline', t('Einstellungen: Farbthema, Dichte, Seitengröße'), '', () => settingsDialog()),
          item('mdi-sync', t('Integrationen und Zeitpläne …'), t('OPNsense, UniFi, Proxmox, DNS, Ping – im Abgleich'), () => setMode('sync')))]
    };
    const HEAD = { xfer: ['mdi-swap-vertical', t('Import / Export'), t('Daten herein und hinaus – CSV, Excel, XML')], care: ['mdi-broom', t('Datenpflege'), t('aufräumen und zuordnen')],
      backup: ['mdi-history', t('Sichern und Verlauf'), t('Zeitmaschine und Protokoll')], settings: ['mdi-cog-outline', t('Einstellungen'), t('Darstellung und Anbindungen')] };
    const [hi, ht, hs] = HEAD[part] || HEAD.xfer;
    mainOther.replaceChildren(h('div', { class: 'ipam-detail full data-page' },
      h('div', { class: 'ipam-dhead' }, h('div', { class: 'ipam-dtitle' }, icon(hi, '', 'sm'), h('span', { class: 'dt-net' }, ht), h('span', { class: 'dt-name' }, hs))),
      h('div', { class: 'data-grid' }, ...(cards[part] || cards.xfer)())));
  }

  function renderAdmin() {
    const list = model?.tenants || [];
    const su = acc().superuser || acc().realSuper;
    const row = tn => {
      const nets = tn.spaces.reduce((n, sp) => n + sp.count, 0), addrs = tn.spaces.reduce((n, sp) => n + sp.addrs.length, 0);
      const del = h('button', { class: 'btn small-btn danger', disabled: !su, title: t('Löschen …') }, icon('mdi-trash-can-outline', '', 'sm'));
      del.onclick = () => deleteMenu(tn, del);
      return h('tr', { class: tenantView === String(tn.id) ? 'on' : '' },
        h('td', {}, h('b', {}, tn.name), tenantView === String(tn.id) ? h('span', { class: 'chip tiny' }, t('aktuell')) : null),
        h('td', { class: 'muted small' }, tn.description || ''),
        h('td', { class: 'num' }, String(tn.spaces.length)), h('td', { class: 'num' }, String(nets)), h('td', { class: 'num' }, String(addrs)),
        h('td', {}, tn.autark ? h('span', { class: 'chip warn', title: t('Autark: nur eigene Einträge, keine globalen') }, t('autark')) : h('span', { class: 'muted small' }, t('+ global'))),
        h('td', { class: 'admin-acts' },
          h('button', { class: 'btn small-btn', disabled: !canAdminT(tn.id), onclick: () => tenantDialog(tn) }, icon('mdi-pencil-outline', '', 'sm'), ` ${t('Bearbeiten')}`),
          h('button', { class: 'btn small-btn', disabled: !canAdminT(tn.id), onclick: () => assignGlobalsDialog(tn.id) }, t('Globale Einträge …')),
          h('button', { class: 'btn small-btn', title: t('Im IPAM-Baum zeigen'), onclick: () => { mode = 'nets'; select(tn); persist(); render(); } }, icon('mdi-sitemap-outline', '', 'sm')),
          h('button', { class: 'btn small-btn', onclick: () => setTenantView(tn.id) }, t('Wechseln')),
          del));
    };
    const iamBox = h('div', { class: 'iam-box' });
    mainOther.replaceChildren(h('div', { class: 'ipam-detail full admin-page' },
      h('div', { class: 'ipam-dhead' }, h('div', { class: 'ipam-dtitle' }, icon('mdi-shield-account-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('IAM')), h('span', { class: 'dt-name' }, t('Mandanten, Benutzer, Gruppen und Rechte')))),
      h('div', { class: 'ipam-tabbar' }, h('span', { class: 'section-title' }, t('Mandanten')), h('span', { class: 'tb-space' }),
        list.length ? h('button', { class: 'btn small-btn', onclick: () => assignGlobalsDialog(viewTenantId()) }, t('Globale Einträge zuordnen …')) : null,
        su ? h('button', { class: 'btn small-btn primary', onclick: () => tenantDialog() }, icon('mdi-domain-plus', '', 'sm'), ` ${t('Mandant anlegen …')}`) : null),
      h('p', { class: 'muted small' }, t('Ein Mandant (z. B. Firma, Privat, Produktion) gilt im ganzen Tool: IPAM, DHCP, DNS, Geräte, Standorte, Racks, Pläne, Monitoring und Abgleich zeigen nur seine Einträge und die globalen. Gewechselt wird rechts oben; die Netzbereiche im IPAM hängen darunter.')),
      list.length ? h('div', { class: 'ipam-table-wrap' }, h('table', { class: 'ipam-table admin-table' },
        h('thead', {}, h('tr', {}, [t('Mandant'), t('Beschreibung'), t('Bereiche'), t('Netze'), t('Adressen'), t('Globale Einträge'), ''].map(x => h('th', {}, x)))),
        h('tbody', {}, list.map(row)))) : h('div', { class: 'ipam-empty muted' }, t('Noch keine Mandanten – ohne Mandanten ist alles global.')),
      iamBox));
    getAccessUI().then(ui => { if (mode === 'iam' && iamBox.isConnected) ui.render(iamBox); });
  }

  function tenantDialog(tenant = null) {
    const name = input(tenant?.name, { placeholder: t('z. B. Firma A, Privat, Produktion') });
    const desc = h('textarea', { rows: 3 }, tenant?.description || '');
    const autark = h('input', { type: 'checkbox', checked: !!tenant?.autark });
    const values = () => ({ name: name.value, description: desc.value, autark: autark.checked });
    const save = () => act(
      () => (tenant ? api('PUT', `${API}/tenants/${tenant.id}`, values()) : api('POST', `${API}/tenants`, values())),
      tenant ? t('Mandant gespeichert') : t('Mandant angelegt'),
      r => { modal.close(); expanded.add(`t${r.id}`); return { type: 'tenant', id: r.id }; });
    const modal = openModal({
      title: tenant ? t('Mandant bearbeiten') : t('Mandant anlegen'),
      body: h('div', {}, field(t('Name'), name), field(t('Beschreibung'), desc, t('Ein Mandant fasst Bereiche zusammen, z. B. je Firma oder Umgebung. Darunter z. B. ein Bereich für private und einer für öffentliche Adressen.')),
        h('label', { class: 'check-row' }, autark, h('span', {}, h('b', {}, t('Autark')), ' – ', t('verwaltet alles selbst: sieht und verwendet keine globalen Einträge (Standorte, VLANs, ASNs …). Vorher globale Einträge, die er verwendet, dem Mandanten zuordnen.'))),
        tenant ? h('button', { class: 'btn small-btn', type: 'button', onclick: () => { modal.close(); assignGlobalsDialog(tenant.id); } }, t('Globale Einträge zuordnen …')) : null)
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Speichern'), save)));
    name.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
    setTimeout(() => name.focus(), 50);
  }

  function spaceDialog(space = null, preset = {}) {
    const name = input(space?.name, { placeholder: t('z. B. Zuhause, Firma, Test') });
    const startTenant = space ? space.tenant_id ?? '' : preset.tenant_id ?? (tenantView || '');
    const tenantSel = selectEl([['', t('– kein Mandant –')], ...model.tenants.map(x => [String(x.id), x.name])], String(startTenant));
    const desc = h('textarea', { rows: 3 }, space?.description || '');
    const split = h('input', { type: 'checkbox', checked: !!space?.split_private });
    const dnsDom = input(space?.dns_domain || '', { class: 'mono', placeholder: t('z. B. my.home') });
    // Auswahlfelder zeigen nur gemeinsame Einträge und die des gewählten Mandanten
    const KEYS = ['vlan_group_id', 'asn_id', 'ad_site_id', 'location_id', 'vrf_id'];
    const refs = Object.fromEntries(KEYS.map(k => [k, searchableSelect(selectEl([], ''))]));
    const fill = () => {
      const holder = tenantSel.value ? Number(tenantSel.value) : null;
      for (const k of KEYS) {
        const cur = refs[k].value || String(space?.[k] ?? '');
        const opts = [['', t('keine')], ...refOptions(k, space?.is_template ? undefined : holder)];
        refs[k].replaceChildren(...opts.map(([v, l]) => h('option', { value: v }, l)));
        refs[k].value = opts.some(([v]) => v === cur) ? cur : '';
      }
    };
    fill();
    tenantSel.addEventListener('change', fill);
    const values = () => ({
      name: name.value, description: desc.value, split_private: split.checked, dns_domain: dnsDom.value.trim(), ...Object.fromEntries(KEYS.map(k => [k, refs[k].value || null])), tenant_id: tenantSel.value || null
    });
    const done = r => { modal.close(); if (r.tenant_id) expanded.add(`t${r.tenant_id}`); return { type: 'space', id: r.id }; };
    const save = async () => {
      if (!space) return act(() => api('POST', `${API}/spaces`, values()), t('Bereich angelegt'), done);
      // Mandant gewechselt: Zuordnungen, die nicht zum neuen Mandanten passen, vorher zeigen
      if (String(space.tenant_id ?? '') !== tenantSel.value) {
        let check;
        try { check = await api('GET', `${API}/spaces/${space.id}/tenant-check?tenant_id=${tenantSel.value}`); } catch (err) { return toast(err.message, 'error'); }
        if (check.total) {
          const target = tenantSel.value ? tenantNameOf(Number(tenantSel.value)) : t('ohne Mandant');
          const ok = await confirmDialog({
            title: t('Zuordnungen passen nicht zu „{0}“', target),
            message: h('div', {},
              h('p', {}, t('{0} Zuordnungen in „{1}“ gehören zu einem anderen Mandanten und werden beim Verschieben entfernt:', check.total, space.name)),
              h('div', { class: 'conflict-list' }, check.conflicts.slice(0, 30).map(c => h('div', {}, h('span', { class: 'mono' }, c.label), ' → ', `${t(c.what)} ${c.name}`)),
                check.total > 30 ? h('div', { class: 'muted small' }, t('… und {0} weitere', check.total - 30)) : null),
              h('p', { class: 'muted small' }, t('Alternativ abbrechen und die Einträge (Standort, Zone …) auf „global“ stellen. Rückgängig ist jederzeit möglich (Strg+Z).'))),
            confirmText: t('Zuordnungen entfernen und verschieben')
          });
          if (!ok) return;
          return act(() => api('PUT', `${API}/spaces/${space.id}`, { ...values(), resolve: 'clear' }), t('Bereich verschoben, {0} Zuordnungen entfernt', check.total), done);
        }
      }
      return act(() => api('PUT', `${API}/spaces/${space.id}`, values()), t('Bereich gespeichert'), done);
    };
    const modal = openModal({ title: space ? t('Bereich bearbeiten') : t('Bereich anlegen'), body: h('div', {}, field(t('Name'), name),
      space?.is_template ? null : field(t('Mandant'), tenantSel),
      field(t('Beschreibung'), desc, t('Ein Bereich ist ein eigenständiger Adressraum (wie „Autonomous Network“ in EasyIP) – Netze dürfen sich zwischen Bereichen überschneiden.')),
      h('label', { class: 'check-row' }, split, h('span', {}, t('Private und öffentliche Netze getrennt anzeigen'), h('span', { class: 'muted small' }, ' – ', t('eigene Äste „privat“ (RFC 1918, CGNAT, Link-Local; IPv6 ULA) und „öffentlich“ im Baum')))),
      h('div', { class: 'ipam-two' }, field(t('Standort'), refs.location_id), field('VRF', refs.vrf_id)),
      h('div', { class: 'ipam-two' }, field(t('VLAN-Gruppe'), refs.vlan_group_id), field('ASN', refs.asn_id)),
      field(t('AD-Site'), refs.ad_site_id),
      h('div', { class: 'help' }, t('Gilt für alle Netze des Bereichs, die selbst (oder über ein übergeordnetes Netz) nichts anderes haben.')),
      space?.is_template ? null : field(t('DNS-Domain'), dnsDom, t('Für DNS-Einträge: Hostname + Domain, z. B. nas → nas.my.home. Netze und Adressen können eine eigene haben; „-“ = keine DNS-Einträge.'))) });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Speichern'), save)));
    setTimeout(() => name.focus(), 50);
  }

  // ---------- Netz anlegen / bearbeiten ----------

  function netDialog({ node = null, context = null, cidr = '' }) {
    // nur Bereiche der gewählten Mandanten-Ansicht, in die man schreiben darf
    const dlgSpaces = model.spaces.filter(sp => sp === node?.space || (spaceVisible(sp) && writable(sp)));
    const space = node?.space || (context?.kind === 'space' ? context : context?.space) || dlgSpaces[0];
    if (!space) return spaceDialog();
    const firstGap = context?.kind === 'net' && !cidr ? gapsOf(context)[0] : null;
    const spaceSel = selectEl((dlgSpaces.includes(space) ? dlgSpaces : [space, ...dlgSpaces]).map(s => [String(s.id), s.tenant ? `${s.tenant.name} / ${s.name}` : s.name]), String(space.id));
    const cidrIn = input(cidr || (firstGap ? cidrText(context.fam, firstGap.network, firstGap.prefix) : ''), { class: 'mono', placeholder: '192.168.10.0/24' });
    const cidrInfo = h('div', { class: 'help' });
    const name = input(node?.name, { placeholder: t('z. B. Home-1') });
    const desc = h('textarea', { rows: 3 }, node?.description || '');
    const status = statusSeg(node?.status || 'free');
    const inTemplate = isTemplate(node || context);
    const vlanId = inTemplate
      ? input(node ? (node.vlan_tpl || node.vlan_id || '') : '', { class: 'mono', placeholder: t('1–4094 oder z. B. <vlan>, <basis>+10, {o3}') })
      : input(node?.vlan_id ?? '', { type: 'number', min: 1, max: 4094, placeholder: '1–4094' });
    const vlanName = input(node?.vlan_name, { placeholder: t('z. B. Clients') });
    const location = input(node?.location, { placeholder: t('Standort, Interface, Zone …') });
    const gateway = input(node?.gateway, { class: 'mono', placeholder: node ? (node.fam.v === 4 ? fmtV4(hostRange(node).first) : '') : 'optional' });
    const group = refSelect(node || { kind: 'net', parent: context?.kind === 'net' ? context : null, space }, 'vlan_group_id');
    const asn = refSelect(node || { kind: 'net', parent: context?.kind === 'net' ? context : null, space }, 'asn_id');
    const site = refSelect(node || { kind: 'net', parent: context?.kind === 'net' ? context : null, space }, 'ad_site_id');
    const vrf = refSelect(node || { kind: 'net', parent: context?.kind === 'net' ? context : null, space }, 'vrf_id');
    let locPick = {};
    const locSel = locSelect(node || { kind: 'net', parent: context?.kind === 'net' ? context : null, space, loc_mode: '', location_id: null }, b => { locPick = b; });
    // eigene Felder: die des Mandanten des gewählten Bereichs (beim Wechsel des Bereichs neu)
    let cfs = cfInputs(node, 'nets', holderOf(node || space));
    const cfBox = h('div', {});
    const paintCfs = () => cfBox.replaceChildren(...(cfs.length ? [h('div', { class: 'cf-block' }, h('div', { class: 'section-title' }, t('Eigene Felder')), cfs.map(({ f, el }) => field(f.name, el)))] : []));
    paintCfs();
    if (!node) spaceSel.addEventListener('change', () => { cfs = cfInputs(null, 'nets', holderOf(model.spaceById.get(Number(spaceSel.value)) || space)); paintCfs(); });
    const zone = zoneSelect(node, holderOf(node || space));
    const edges = h('input', { type: 'checkbox', checked: !!node?.edges_usable });
    const inhDom = node ? dnsDomainOf(node, { self: false }) : context?.kind === 'net' ? dnsDomainOf(context) : { domain: space.dns_domain || '', from: space.dns_domain ? 'space' : '' };
    const dnsDom = input(node?.dns_domain || '', { class: 'mono', placeholder: inhDom.domain ? t('erbt {0}', inhDom.domain) : t('z. B. k8s.my.home') });
    // Anlegen in einem Netz: statt einem Netz gleich mehrere Unternetze (wie „Aufteilen“)
    const parentNet = !node && context?.kind === 'net' && context.prefix < context.fam.bits ? context : null;
    const kindSel = parentNet ? selectEl([['single', t('Ein Netz')], ['all', t('Alle Unternetze einer Größe')], ['selected', t('Ausgewählte Unternetze')], ['enter', t('Unternetze eingeben')]], 'single') : null;
    kindSel?.addEventListener('change', () => {
      if (kindSel.value === 'single') return;
      const v = values();
      modal.close();
      splitDialog(parentNet, { mode: kindSel.value, attrs: { name: v.name, description: v.description, vlan_id: v.vlan_id, vlan_name: v.vlan_name, zone_id: v.zone_id, vrf_id: v.vrf_id, ...locPick }, status: v.status });
    });
    const edgesRow = h('label', { class: 'check-row' }, edges, h('span', {}, t('Netz- und Broadcast-Adresse nutzbar (z. B. NAT-Pool) – bei /31 und /32 sind ohnehin alle Adressen nutzbar')));

    const checkCidr = () => {
      cidrInfo.className = 'help';
      const c = parseCidr(cidrIn.value);
      if (!cidrIn.value.trim()) { cidrInfo.textContent = t('Netz mit Präfix, z. B. 10.20.0.0/16 oder 2001:db8:10::/48'); return; }
      if (c.error) { cidrInfo.textContent = c.error; cidrInfo.classList.add('bad'); return; }
      const sp = model.spaceById.get(Number(spaceSel.value));
      const chain = chainFor(sp.roots[c.fam.v], c.network).filter(n => n.prefix <= c.prefix);
      const exact = chain.find(n => n.prefix === c.prefix && n.n === c.network);
      if (exact) { cidrInfo.textContent = t('{0} ist bereits angelegt', cidrText(c.fam, c.network, c.prefix)); cidrInfo.classList.add('bad'); return; }
      const parent = chain[chain.length - 1];
      const last = lastOf(c.fam, c.network, c.prefix);
      const inner = [...model.nets.values()].filter(n => n.space === sp && n.family === c.fam.v && n.prefix > c.prefix && n.n >= c.network && n.last <= last).length;
      cidrInfo.textContent = [
        `${cidrText(c.fam, c.network, c.prefix)}${c.adjusted ? t(' (auf Netzadresse korrigiert)') : ''}`,
        `${big(c.fam.v === 4 && c.prefix < 31 ? (1n << BigInt(32 - c.prefix)) - 2n : 1n << BigInt(c.fam.bits - c.prefix))} ${c.fam.v === 4 ? t('Hosts') : t('Adressen')}`,
        parent ? t('liegt in {0}/{1}{2}', parent.network, parent.prefix, parent.name ? ` (${parent.name})` : '') : t('oberste Ebene'),
        inner ? t('enthält {0} vorhandene Netze', inner) : ''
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
      ...locPick, ...cfValues(cfs), edges_usable: edges.checked ? 1 : 0, zone_id: zone.value ? Number(zone.value) : null, dns_domain: dnsDom.value.trim()
    });
    // Beim Anlegen: Reverse-Zone und DHCP-Scope gleich mit anlegen (wenn gewünscht)
    const relBox = h('div', { class: 'rel-box', hidden: true });
    const revChk = h('input', { type: 'checkbox', checked: true });
    const dhcpChk = h('input', { type: 'checkbox' });
    let dhcpSrv = null;
    let rel = null;
    let relSeq = 0;
    const loadRel = async () => {
      if (node) return;
      const seq = ++relSeq;
      const c = parseCidr(cidrIn.value);
      if (!cidrIn.value.trim() || c.error) { relBox.hidden = true; rel = null; return; }
      let r = null;
      try { r = await api('GET', `${API}/nets/related?${new URLSearchParams({ cidr: cidrIn.value.trim(), space_id: spaceSel.value })}`); } catch { r = null; }
      if (seq !== relSeq) return;
      rel = r;
      const rows = [];
      const rv = r?.reverse;
      if (rv && !isTemplate(model.spaceById.get(Number(spaceSel.value)))) {
        if (rv.exists) rows.push(h('div', { class: 'muted small' }, '✓ ', t('Reverse-Zone {0} gibt es schon – die PTR-Einträge kommen dorthin.', rv.name)));
        else if (rv.covered_by) rows.push(h('div', { class: 'muted small' }, '✓ ', t('PTR-Einträge kommen in die Zone {0}.', rv.covered_by)));
        else if (rv.can) rows.push(h('label', { class: 'check-row' }, revChk, h('span', {}, t('Reverse-Zone {0} auf {1} anlegen', rv.name, rv.server),
          h('span', { class: 'muted small block' }, t('Damit bekommen die Adressen dieses Netzes PTR-Einträge. Wird sofort auf dem DNS-Server angelegt.')))));
        else if (rv.primary_id === null) { /* kein eigener DNS-Server – nichts anzubieten */ }
        else rows.push(h('div', { class: 'muted small' }, t('Für PTR-Einträge fehlt die Reverse-Zone {0} – anlegen darf sie, wer global schreiben darf.', rv.name)));
      }
      if (r?.dhcpServers?.length && c.fam.v === 4 && c.prefix <= 30) {
        dhcpSrv = selectEl(r.dhcpServers.map(sv => [String(sv.id), sv.name]), String(r.dhcpServers[0].id));
        rows.push(h('label', { class: 'check-row' }, dhcpChk, h('span', {}, t('DHCP-Scope anlegen'),
          h('span', { class: 'muted small block' }, t('Pool: größter freier Block des Netzes (danach unter DHCP anpassbar). Auf den DHCP-Server kommt er beim Übertragen.')))),
        r.dhcpServers.length > 1 ? field(t('DHCP-Server'), dhcpSrv) : null);
      }
      const shown = rows.filter(Boolean);
      relBox.replaceChildren(...(shown.length ? [h('div', { class: 'section-title' }, t('DNS und DHCP')), ...shown] : []));
      relBox.hidden = !shown.length;
    };
    let relTimer = null;
    if (!node) {
      cidrIn.addEventListener('input', () => { clearTimeout(relTimer); relTimer = setTimeout(loadRel, 350); });
      spaceSel.addEventListener('change', loadRel);
      loadRel();
    }
    const save = async () => {
      const wantRev = !node && rel?.reverse && !rel.reverse.exists && !rel.reverse.covered_by && rel.reverse.can && revChk.checked && !relBox.hidden;
      const wantDhcp = !node && rel?.dhcpServers?.length && dhcpChk.checked && !relBox.hidden;
      const net = await act(
        () => (node
          ? api('PUT', `${API}/nets/${node.id}`, values())
          : api('POST', `${API}/nets`, { ...values(), space_id: Number(spaceSel.value), cidr: cidrIn.value })),
        node ? t('Netz gespeichert') : t('Netz angelegt'),
        r => { modal.close(); return { type: 'net', id: r.id }; });
      if (!net || node) return;
      if (wantRev) await act(() => api('POST', `${API}/dns/servers/${rel.reverse.primary_id}/zones`, { name: rel.reverse.name }), t('Reverse-Zone {0} angelegt', rel.reverse.name));
      if (wantDhcp) {
        await act(async () => {
          const sug = await api('GET', `${API}/dhcp/suggest/${net.id}`);
          return api('POST', `${API}/dhcp/scopes`, { net_id: net.id, server_id: Number(dhcpSrv?.value || rel.dhcpServers[0].id), name: sug.name, gateway: sug.gateway, pools: sug.pools });
        }, t('DHCP-Scope angelegt'));
      }
    };

    const left = h('div', { class: 'form-col' },
      node ? field(t('Netz'), h('div', { class: 'static mono' }, `${node.network}/${node.prefix}`))
        : h('div', {}, kindSel ? field(t('Art'), kindSel, t('Mehrere Unternetze von {0}/{1} auf einmal anlegen – wie „Aufteilen“.', parentNet.network, parentNet.prefix)) : null,
          model.spaces.length > 1 ? field(t('Bereich'), spaceSel) : null, field(t('Netz'), cidrIn), cidrInfo),
      field(t('Name'), name), field(t('Beschreibung'), desc), relBox);
    const right = h('div', { class: 'form-col' },
      field(t('Status'), status.el),
      h('div', { class: 'ipam-two' }, field(t('VLAN-ID'), vlanId), field(t('VLAN-Name'), vlanName)),
      h('div', { class: 'ipam-two' }, field(t('Standort'), locSel), field('VRF', vrf)),
      field(t('Sicherheitszone'), zone),
      h('details', { class: 'more-fields', open: !!(node && (node.vlan_group_id || node.asn_id || node.ad_site_id)) },
        h('summary', {}, t('VLAN-Gruppe, ASN, AD-Site (sonst vom Standort)')),
        h('div', { class: 'ipam-two' }, field(t('VLAN-Gruppe'), group), field('ASN', asn)),
        field(t('AD-Site'), site)),
      field(t('Interface / Ort'), location),
      field(t('Gateway'), gateway),
      field(t('DNS-Domain'), dnsDom, inhDom.domain ? t('Leer = {0} ({1}). Eigene Domain gilt für dieses Netz und alle Unternetze; „-“ = keine DNS-Einträge.', inhDom.domain, domainFromText(inhDom)) : t('Leer = keine Domain. Eigene Domain gilt für dieses Netz und alle Unternetze; „-“ = keine DNS-Einträge.')),
      edgesRow,
      cfBox);
    const modal = openModal({ title: node ? t('Netz bearbeiten') : t('Netz anlegen'), wide: true, body: h('div', { class: 'form-grid' }, left, right) });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Speichern'), save)));
    for (const el of [cidrIn, name, vlanId, vlanName, location, gateway]) el.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
    setTimeout(() => (node ? name : cidrIn).focus(), 50);
  }

  function editNode(node) {
    if (node.kind === 'space') spaceDialog(node);
    else if (node.kind === 'tenant') tenantDialog(node);
    else if (node.kind === 'net') netDialog({ node });
  }

  // Info-Kasten wie „Subnet information“ in EasyIP
  function subnetInfo(node, extra = []) {
    const { fam } = node;
    const hr = hostRange(node);
    const items = fam.v === 4
      ? [[t('Netz'), node.network], [t('Maske'), `${fmtV4(maskOf(fam, node.prefix))} [/${node.prefix}]`],
        [t('Hex'), hex(fam, node.n)], [t('Hex-Maske'), hex(fam, maskOf(fam, node.prefix))],
        [t('Erste Adresse'), fmtV4(hr.first)], [t('Letzte Adresse'), fmtV4(hr.last)],
        [t('Broadcast'), node.prefix >= 31 ? '–' : fmtV4(node.last)], [t('Hosts'), num(hr.count)]]
      : [[t('Netz'), `${node.network}/${node.prefix}`], [t('Adressen'), big(node.size)],
        [t('Erste Adresse'), fmt(fam, node.n)], [t('Letzte Adresse'), fmt(fam, node.last)]];
    return h('div', { class: 'subnet-info' }, h('div', { class: 'section-title' }, t('Netzinformation')),
      h('div', { class: 'si-grid' }, [...items, ...extra].map(([k, v]) => h('div', {}, h('b', {}, `${k}: `), h('span', { class: 'mono' }, v)))));
  }

  // ---------- Aufteilen (EasyIP: Add Subnets) ----------

  function splitDialog(node, preset = {}) {
    const { fam } = node;
    const maxP = Math.min(fam.bits, node.prefix + 12);
    const def = Math.min(maxP, fam.v === 4 ? (node.prefix < 24 ? 24 : node.prefix + 1) : (node.prefix < 64 ? 64 : node.prefix + 1));
    let prefix = def;
    let mode = preset.mode || 'all';
    const checked = new Set();
    const modeSel = selectEl([['all', t('Alle Unternetze')], ['selected', t('Ausgewählte Unternetze')], ['enter', t('Unternetze eingeben')]], mode);
    const prefixSel = selectEl(prefixOptions(fam, node.prefix + 1, maxP), String(prefix));
    const statusSel = selectEl(Object.entries(NET_STATUS), preset.status || 'free');
    // Gemeinsame Angaben für alle neuen Unternetze
    const pa = preset.attrs || {};
    const cName = input(pa.name || '', { placeholder: t('z. B. Office-{n}') });
    const cDesc = input(pa.description || '', { placeholder: 'optional' });
    const cVlan = input(pa.vlan_id || '', { type: 'number', min: 1, max: 4094, placeholder: t('z. B. 110') });
    const cStep = input('', { type: 'number', min: 0, max: 1000, placeholder: t('z. B. 10') });
    const cVname = input(pa.vlan_name || '', { placeholder: t('z. B. Clients') });
    const cZone = zoneSelect({ zone_id: pa.zone_id ?? null }, holderOf(node));
    const cVrf = searchableSelect(selectEl([['', inheritText({ kind: 'net', parent: node, space: node.space }, 'vrf_id')], ...refOptions('vrf_id', holderOf(node))], String(pa.vrf_id ?? '')));
    let cLoc = pa.location_ref !== undefined ? { location_ref: pa.location_ref, location_ids: pa.location_ids } : {};
    const cLocSel = locSelect({ kind: 'net', parent: node, space: node.space, loc_mode: '', location_id: null }, b => { cLoc = b; });
    if (pa.location_ref && !String(pa.location_ref).startsWith('multi')) cLocSel.value = String(pa.location_ref);
    const anyCommon = () => !!(cName.value.trim() || cDesc.value.trim() || cVlan.value || cVname.value.trim() || cZone.value || cVrf.value || cLoc.location_ref);
    const commonAttrs = () => (anyCommon() ? {
      name: cName.value.trim(), description: cDesc.value.trim(), vlan_name: cVname.value.trim(),
      ...(cVlan.value ? { vlan_id: cVlan.value, vlan_step: Number(cStep.value) || 0 } : {}),
      zone_id: cZone.value ? Number(cZone.value) : null, vrf_id: cVrf.value ? Number(cVrf.value) : null, ...cLoc
    } : null);
    const common = h('details', { class: 'more-fields split-common', open: anyCommon() },
      h('summary', {}, t('Gemeinsame Angaben für alle neuen Netze (optional)')),
      h('div', { class: 'split-common-grid' },
        field(t('Name'), cName, t('{n} = laufende Nummer (1, 2, 3 …)')), field(t('Beschreibung'), cDesc),
        field(t('VLAN-ID (erstes Netz)'), cVlan), field(t('VLAN-ID erhöhen um'), cStep, t('je weiterem Netz, z. B. 110, 120, 130 …')),
        field(t('VLAN-Name'), cVname), field(t('Standort'), cLocSel), field(t('Sicherheitszone'), cZone), field('VRF', cVrf)));
    const list = h('div', { class: 'split-list' });
    const info = h('div', {});
    const existing = new Set([...model.nets.values()].filter(n => n.space === node.space && n.family === node.family).map(n => `${n.n}/${n.prefix}`));

    const area = h('textarea', { class: 'mono enter-area', spellcheck: false, placeholder: t('Ein Netz pro Zeile, z. B.\n192.168.172.0/26\n192.168.172.128/25') });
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
      const s = line.trim();
      if (!s) return { state: '' };
      const c = parseCidr(s.includes('/') ? s : `${s}/${prefix}`);
      if (c.error || c.fam !== fam) return { state: t('ungültig'), bad: true };
      if (c.network < node.n) return { state: t('zu niedrig'), bad: true };
      if (c.network > node.last) return { state: t('zu hoch'), bad: true };
      if (c.prefix <= node.prefix) return { state: t('zu groß'), bad: true };
      if (existing.has(`${c.network}/${c.prefix}`)) return { state: t('vorhanden'), bad: true };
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
          nets.length > 1024 ? h('div', { class: 'muted small split-more' }, t('… und {0} weitere', num(BigInt(nets.length - 1024)))) : '');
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
      info.replaceChildren(subnetInfo(node, [[t('Neue Unternetze'), String(total)], [fam.v === 4 ? t('Hosts je Unternetz') : t('Adressen je Unternetz'), big(per)]]));
    };
    modeSel.addEventListener('change', () => { mode = modeSel.value; paint(); if (mode === 'enter') area.focus(); });
    prefixSel.addEventListener('change', () => { prefix = Number(prefixSel.value); checked.clear(); paint(); });
    area.addEventListener('input', paint);

    const save = () => {
      let body;
      if (mode === 'all') body = { prefix, status: statusSel.value };
      else if (mode === 'selected') {
        if (!checked.size) return toast(t('Bitte Unternetze auswählen'), 'error');
        body = { mode: 'list', status: statusSel.value, list: [...checked].map(k => { const [n, p] = k.split('/'); return cidrText(fam, BigInt(n), Number(p)); }) };
      } else {
        const results = area.value.split('\n').map(checkLine).filter(r => r.state);
        if (results.some(r => r.bad)) return toast(t('Bitte die markierten Zeilen korrigieren'), 'error');
        if (!results.length) return toast(t('Bitte Unternetze eingeben'), 'error');
        body = { mode: 'list', status: statusSel.value, list: results.map(r => r.cidr) };
      }
      const attrs = commonAttrs();
      if (attrs) body.attrs = attrs;
      act(() => api('POST', `${API}/nets/${node.id}/split`, body),
        r => t('{0} Unternetze angelegt{1}', r.created, r.skipped.length ? t(' ({0} schon vorhanden)', r.skipped.length) : ''),
        () => { modal.close(); expanded.add(node.key); return { type: 'net', id: node.id }; });
    };

    const modal = openModal({
      title: t('Aufteilen: {0}/{1}', node.network, node.prefix), wide: true,
      body: h('div', { class: 'split-dialog' },
        h('div', { class: 'split-controls' }, field(t('Art'), modeSel), field(t('Neue Präfixlänge'), prefixSel), field(t('Status'), statusSel)),
        list, info, common)
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Anlegen'), save)));
    paint();
  }

  // ---------- Freie Bereiche anlegen (EasyIP: Add Unallocated Subnets) ----------

  function gapsDialog(node) {
    const gaps = gapsOf(node);
    const statusSel = selectEl(Object.entries(NET_STATUS), 'free');
    const list = gaps.map(g => cidrText(node.fam, g.network, g.prefix));
    const save = () => act(() => api('POST', `${API}/nets/${node.id}/split`, { mode: 'list', status: statusSel.value, list: list.slice(0, MAX_LIST) }),
      r => t('{0} freie Bereiche angelegt', r.created), () => { modal.close(); return { type: 'net', id: node.id }; });
    const modal = openModal({
      title: t('Freie Bereiche anlegen'),
      body: h('div', {},
        h('p', { class: 'muted' }, t('Legt für alle noch nicht erfassten Lücken in {0}/{1} passende Netze an ({2}).', node.network, node.prefix, list.length)),
        h('div', { class: 'gap-list mono' }, list.slice(0, 300).map(c => h('div', {}, c)), list.length > 300 ? h('div', { class: 'muted' }, t('… {0} weitere', list.length - 300)) : null),
        field(t('Status'), statusSel))
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Anlegen'), save)));
  }

  // ---------- Zusammenführen ----------

  // Zusammenführen (EasyIP: Merge Child Subnets). preset = Netze, die zusammengefasst werden sollen
  function mergeDialog(node, preset = []) {
    const { fam } = node;
    const kids = node.children;
    // Längste Maske = eins kürzer als die kleinsten Unternetze; ob ein Ziel passt, prüft paint() je Auswahl
    const maxP = Math.max(...kids.map(k => k.prefix)) - 1;
    if (maxP < node.prefix + 1) return toast(t('Die Unternetze lassen sich nicht weiter zusammenfassen'), 'error');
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
    const name = input('', { placeholder: t('Name des neuen Netzes') });
    const statusSel = selectEl(Object.entries(NET_STATUS), 'free');
    const result = h('div', { class: 'help' });
    const list = h('div', { class: 'split-list short' });
    let target = null;

    // Klick = Startnetz, Umschalt+Klick = Bereich vom Startnetz bis hierher
    const pick = (k, extend) => {
      if (extend && anchor) {
        const p = coverPrefix([anchor, k]);
        if (p === null) return toast(t('{0} bis {1} ergibt das ganze Netz {2}/{3} – bitte einen kleineren Bereich wählen', anchor.network, k.network, node.network, node.prefix), 'error');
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
      if (!a || a.fam !== fam || !contains(node, a.value)) { result.textContent = t('Startadresse muss in {0}/{1} liegen', node.network, node.prefix); result.classList.add('bad'); }
      else {
        const net = a.value & maskOf(fam, p);
        const last = lastOf(fam, net, p);
        const inside = kids.filter(k => k.n >= net && k.last <= last);
        const clash = kids.find(k => k.prefix <= p && contains(k, net));
        target = { cidr: cidrText(fam, net, p), net, last };
        if (clash) {
          result.textContent = clash.prefix === p && clash.n === net
            ? t('{0} gibt es bereits – andere Maske wählen', target.cidr)
            : t('{0} liegt innerhalb von {1}/{2} – kürzere Maske wählen', target.cidr, clash.network, clash.prefix);
          result.classList.add('bad');
          target = null;
        } else if (!inside.length) {
          result.textContent = t('{0} enthält keine Unternetze', target.cidr);
          result.classList.add('bad');
          target = null;
        }
        else { result.textContent = t('Neues Netz {0} fasst {1} Unternetze zusammen', target.cidr, inside.length); result.classList.add('good'); }
      }
      list.replaceChildren(...kids.map(k => h('div', {
        class: `split-row pickable${target && k.n >= target.net && k.last <= target.last ? ' on' : ''}`,
        title: t('Klick: als Startnetz · Umschalt+Klick: Bereich bis hierher'),
        onmousedown: e => { if (e.shiftKey) e.preventDefault(); },
        onclick: e => pick(k, e.shiftKey)
      }, badge(k), h('span', { class: 'mono' }, k.network), h('span', { class: 'muted' }, k.name))));
      requestAnimationFrame(() => list.querySelector('.split-row.on')?.scrollIntoView({ block: 'nearest' }));
    };
    startIn.addEventListener('input', paint);
    prefixSel.addEventListener('change', paint);
    const save = () => {
      if (!target) return toast(t('Bitte Startnetz und Maske prüfen'), 'error');
      act(() => api('POST', `${API}/nets/${node.id}/merge`, { cidr: target.cidr, preserve: preserve.checked, name: name.value, status: statusSel.value }),
        t('Unternetze zusammengeführt'), r => { modal.close(); return { type: 'net', id: r.id }; });
    };
    const modal = openModal({
      title: t('Zusammenführen in {0}/{1}', node.network, node.prefix), wide: true,
      body: h('div', { class: 'form-grid' },
        h('div', { class: 'form-col' },
          h('div', { class: 'ipam-two mask-right' }, field(t('Startnetz'), startIn), field(t('Maske'), prefixSel)), result,
          field(t('Name'), name), field(t('Status'), statusSel),
          h('label', { class: 'check' }, preserve, h('span', {}, t('Unternetze behalten (unter dem neuen Netz einordnen)')))),
        h('div', { class: 'form-col' },
          h('div', { class: 'section-title' }, t('Unternetze')),
          list,
          h('div', { class: 'help' }, t('Klick auf ein Netz setzt das Startnetz, Umschalt+Klick wählt den Bereich bis dorthin.'))))
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Zusammenführen'), save)));
    paint();
  }

  // Zusammenführen vom gewählten Netz aus: eigene Unternetze oder mit den Nachbarn im übergeordneten Netz
  const mergeFrom = node => (node.children.length ? mergeDialog(node) : mergeDialog(node.parent, [node]));

  // ---------- Adressen hinzufügen (EasyIP: Add Addresses to Subnet) ----------

  // Adressen eines Netzes löschen (das Netz selbst bleibt): alle, nur leere Einträge oder nur „Frei“
  function removeAddressesDialog(node) {
    const all = addrsIn(node);
    const empty = a => !a.hostname && !a.mac && !a.description && !Object.values(a.cf || {}).some(Boolean);
    const groups = [
      ['empty', t('Nur leere Einträge – ohne Hostname, MAC, Beschreibung und eigene Felder'), all.filter(empty)],
      ['free', t('Nur Einträge mit Status „Frei“'), all.filter(a => a.status === 'free')],
      ['all', t('Alle Adressen des Netzes (auch in Unternetzen)'), all]
    ];
    let pick = groups.find(g => g[2].length)?.[0] || 'all';
    const radios = h('div', { class: 'radio-list' }, groups.map(([id, label, list]) => h('label', { class: 'check' },
      h('input', { type: 'radio', name: 'deladdr', value: id, checked: id === pick, disabled: !list.length, onchange: () => { pick = id; } }),
      h('span', {}, label, h('span', { class: 'muted' }, ` (${num(list.length)})`)))));
    const run = async () => {
      const ids = groups.find(g => g[0] === pick)[2].map(a => a.id);
      if (!ids.length) return toast(t('Nichts zu löschen'), 'error');
      if (pick === 'all' && !await confirmDialog({ message: t('Wirklich alle {0} Adressen in {1}/{2} löschen? Das Netz selbst bleibt. Lässt sich rückgängig machen.', num(ids.length), node.network, node.prefix) })) return;
      // in Paketen (Server nimmt bis zu 16 384 auf einmal)
      act(async () => {
        let n = 0;
        for (let i = 0; i < ids.length; i += 16384) n += (await api('POST', `${API}/addresses/bulk-delete`, { ids: ids.slice(i, i + 16384) }))?.deleted ?? 0;
        return n;
      }, n => t('{0} Adressen gelöscht', num(n)), () => { modal.close(); tab = 'addresses'; return { type: 'net', id: node.id }; });
    };
    const modal = openModal({
      title: t('Adressen löschen – {0}/{1}', node.network, node.prefix),
      body: h('div', {}, h('p', { class: 'muted small' }, t('Löscht Adress-Einträge; das Netz und seine Unternetze bleiben. Freie Adressen ohne Eintrag gelten weiterhin als frei.')), radios)
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Löschen'), run)));
  }

  function addAddressesDialog(node) {
    const { fam } = node;
    const hr = hostRange(node);
    const have = new Set(addrsIn(node).map(a => a.v));
    const small = hr.count <= BigInt(MAX_LIST);
    // Vorauswahl aus den Einstellungen (Standard: alle noch nicht eingetragenen); geht sie hier nicht, die nächstpassende
    const allowed = { all: small, range: true, list: hr.count <= 1024n || small };
    const pref = loadPref(ADDMODE_KEY, 'all');
    let mode = allowed[pref] ? pref : small ? 'all' : 'range';
    const radio = (value, label, disabled) => h('label', { class: 'check' },
      h('input', { type: 'radio', name: 'addmode', value, checked: mode === value, disabled, onchange: () => { mode = value; defaultStatus(); paint(); } }), h('span', {}, label));
    const low = input(fmt(fam, hr.first), { class: 'mono' });
    const high = input(fmt(fam, hr.last), { class: 'mono' });
    const freeEdit = h('input', { type: 'checkbox', onchange: () => paint() });
    const area = h('textarea', { class: 'mono', rows: 8, placeholder: t('Eine Adresse pro Zeile') });
    const checked = new Set();
    const list = h('div', { class: 'split-list short' });
    // Viele Adressen auf einmal (alle fehlenden, Bereich) sind Platzhalter → standardmäßig „Frei“; einzelne → „Belegt“
    const statusSel = selectEl(Object.entries(ADDR_STATUS), mode === 'list' ? 'used' : 'free');
    let statusTouched = false;
    statusSel.addEventListener('change', () => { statusTouched = true; });
    const defaultStatus = () => { if (!statusTouched) statusSel.value = mode === 'list' ? 'used' : 'free'; };

    const paint = () => {
      low.disabled = high.disabled = mode !== 'range';
      freeEdit.disabled = mode !== 'list';
      if (mode !== 'list') { list.replaceChildren(h('div', { class: 'muted small' }, mode === 'all' ? t('Trägt alle {0} noch fehlenden Adressen ein.', num(hr.count - BigInt(have.size))) : t('Alle Adressen von … bis werden eingetragen.'))); return; }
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
      if (body.mode === 'list' && !body.list.length) return toast(t('Bitte Adressen auswählen'), 'error');
      act(() => api('POST', `${API}/nets/${node.id}/addresses`, { ...body, status: statusSel.value }),
        r => t('{0} Adressen eingetragen{1}', r.created, r.skipped ? t(' ({0} schon vorhanden)', r.skipped) : ''),
        () => { modal.close(); tab = 'addresses'; return { type: 'net', id: node.id }; });
    };
    const modal = openModal({
      title: t('Adressen hinzufügen: {0}/{1}', node.network, node.prefix),
      body: h('div', { class: 'add-addr' },
        radio('all', t('Alle Adressen, die noch nicht eingetragen sind'), !small),
        radio('range', t('Einen Bereich eintragen')),
        h('div', { class: 'ipam-two indent' }, field(t('Von'), low), field(t('Bis'), high)),
        h('div', { class: 'radio-line' }, radio('list', t('Einzelne Adressen'), hr.count > 1024n && !small), h('label', { class: 'check' }, freeEdit, h('span', {}, t('Frei eingeben')))),
        list,
        field(t('Status'), statusSel))
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Eintragen'), save)));
    paint();
  }

  // ---------- Einzelne Adresse ----------

  // Web-Link neben der IP (http/https, optional Port) – öffnet in einem neuen Fenster
  const webUrl = a => (a?.web_proto ? `${a.web_proto}://${a.family === 6 || String(a.address).includes(':') ? `[${a.address}]` : a.address}${a.web_port ? `:${a.web_port}` : ''}/` : '');
  function webTag(a) {
    const url = webUrl(a);
    if (!url) return null;
    return h('a', { class: `web-tag w-${a.web_proto}`, href: url, target: '_blank', rel: 'noopener noreferrer', title: t('{0} in neuem Fenster öffnen', url), onclick: e => e.stopPropagation() },
      `${a.web_proto}${a.web_port ? `:${a.web_port}` : ''}`);
  }

  // Web-Link für mehrere Adressen auf einmal (gleiche Einstellung wie im Adress-Dialog)
  function webLinkDialog(addrs) {
    const same = (k) => addrs.every(a => (a[k] ?? '') === (addrs[0][k] ?? '')) ? addrs[0][k] ?? '' : '';
    const proto = selectEl([['', t('kein Link (entfernen)')], ['https', 'https'], ['http', 'http']], same('web_proto'));
    const port = input(same('web_port'), { class: 'mono', type: 'number', min: 1, max: 65535, placeholder: t('Standard') });
    const preview = h('div', { class: 'muted small mono' });
    const upd = () => {
      port.disabled = !proto.value;
      preview.textContent = proto.value ? webUrl({ web_proto: proto.value, web_port: Number(port.value) || null, address: addrs[0].address, family: addrs[0].family }) + (addrs.length > 1 ? ` …` : '') : t('Marke wird bei allen markierten Adressen entfernt');
    };
    proto.addEventListener('change', upd);
    port.addEventListener('input', upd);
    upd();
    const modal = openModal({
      title: t('Web-Link für {0} Adressen', addrs.length),
      body: h('div', { class: 'form' },
        field(t('Web-Link neben der IP'), h('div', { class: 'web-row' }, proto, h('span', { class: 'muted' }, t('Port')), port), t('Zeigt neben jeder Adresse eine Marke (z. B. https:8443), die die Adresse in einem neuen Fenster öffnet. Port leer = Standard (80/443).')),
        preview)
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Übernehmen'), async () => {
      const web = { web_proto: proto.value, web_port: proto.value && port.value ? Number(port.value) : null };
      const r = await act(() => api('POST', `${API}/addresses/bulk`, { items: addrs.map(a => ({ id: a.id, ...web })) }),
        () => (web.web_proto ? t('Web-Link bei {0} Adressen gesetzt', addrs.length) : t('Web-Link bei {0} Adressen entfernt', addrs.length)));
      if (r) modal.close();
    })));
  }

  function addressDialog(node, addr = null, preset = '') {
    const space = node.space;
    const address = input(addr?.address || preset, { class: 'mono', disabled: !!addr, placeholder: fmt(node.fam, hostRange(node).first) });
    const hostname = input(addr?.hostname, { placeholder: t('z. B. fw01') });
    // Gehört die Adresse zu einem Gerät, kommt der Name vom Gerät
    const dev = addr?.device_id ? model.deviceById.get(addr.device_id) : null;
    if (dev) hostname.disabled = true;
    const mac = input(addr?.mac, { class: 'mono', placeholder: 'aa:bb:cc:dd:ee:ff' });
    const desc = h('textarea', { rows: 3 }, addr?.description || '');
    const status = statusSeg(addr?.status || 'used', ADDR_STATUS);
    let locPick = {};
    const locSel = locSelect(addr || { kind: 'addr', space, family: node.family, v: node.n, loc_mode: '', location_id: null }, b => { locPick = b; });
    const cfs = cfInputs(addr, 'addresses');
    // DNS: Domain erben oder eigene, weitere Namen (CNAMEs), Vorschau des Namens
    const inhDom = dnsDomainOf(addr || { kind: 'addr', space, family: node.family, v: node.n, dns_domain: '' }, { self: false });
    const dnsDom = input(addr?.dns_domain || '', { class: 'mono', placeholder: inhDom.domain ? t('erbt {0}', inhDom.domain) : t('keine Domain') });
    const dnsAlias = input(addr?.dns_alias || '', { class: 'mono', placeholder: t('z. B. portainer, kestra') });
    const dnsPrev = h('div', { class: 'help mono dns-prev' });
    const paintDns = () => {
      const dom = dnsDom.value.trim() || inhDom.domain;
      const r = dnsFqdn(hostname.value, dom, model.dnsZones || []);
      const al = dnsAliasList(dnsAlias.value);
      const dErr = dnsNormDomain(dnsDom.value).error;
      const aRes = dnsNormAliases(dnsAlias.value);
      const bad = dErr ? t(dErr) : aRes.error ? t(aRes.error, ...aRes.args) : '';
      dnsPrev.className = `help mono dns-prev${bad ? ' bad' : ''}`;
      dnsPrev.textContent = bad || (r.skip === 'off' ? t('kein DNS-Eintrag') : r.skip === 'noname' ? t('ohne Hostname kein DNS-Eintrag') : r.skip ? t('keine Domain – am Bereich oder Netz eintragen') :
        [`→ ${r.fqdn}`, ...al.map(x => `${x.endsWith('.') ? x.slice(0, -1) : x.includes('.') ? x : `${x}.${dom}`} → ${r.fqdn}  (CNAME)`)].join('\n'));
    };
    [hostname, dnsDom, dnsAlias].forEach(el => el.addEventListener('input', paintDns));
    paintDns();
    const dnsBlock = h('details', { class: 'more-fields', open: !!(addr?.dns_domain || addr?.dns_alias) },
      h('summary', {}, t('DNS: Domain und weitere Namen')),
      h('div', { class: 'ipam-two' },
        field(t('DNS-Domain'), dnsDom, inhDom.domain ? t('Leer = {0} ({1}); „-“ = kein DNS-Eintrag', inhDom.domain, domainFromText(inhDom)) : t('„-“ = kein DNS-Eintrag')),
        field(t('Weitere Namen'), dnsAlias, t('Werden zu CNAMEs auf diesen Namen. Ohne Punkt in der Domain dieser Adresse, mit Punkt am Ende vollständig.'))),
      dnsPrev);
    const webProto = selectEl([['', t('kein Link')], ['https', 'https'], ['http', 'http']], addr?.web_proto || '');
    const webPort = input(addr?.web_port ?? '', { class: 'mono', type: 'number', min: 1, max: 65535, placeholder: t('Standard') });
    const webPreview = h('span', { class: 'muted small' });
    const paintWeb = () => {
      webPort.disabled = !webProto.value;
      webPreview.textContent = webProto.value ? webUrl({ web_proto: webProto.value, web_port: Number(webPort.value) || null, address: address.value || addr?.address || '', family: node.family }) : '';
    };
    webProto.addEventListener('change', paintWeb);
    webPort.addEventListener('input', paintWeb);
    address.addEventListener('input', paintWeb);
    paintWeb();
    // DHCP-Reservierung (nur in Netzen mit Scope): braucht eine MAC; Hinweis, wenn die IP im Pool liegt
    const scForDialog = () => { const v = parseAddr(address.value || addr?.address || '')?.value; return v === undefined ? null : scopeOfAddr({ space, family: node.family, v }); };
    const resBox = h('input', { type: 'checkbox', checked: !!addr?.dhcp_res });
    const resHint = h('div', { class: 'help' });
    const resRow = h('label', { class: 'check-row' }, resBox, h('span', {}, t('DHCP-Reservierung (IP fest für diese MAC)')));
    const resField = field(t('DHCP'), h('div', {}, resRow, resHint));
    const paintRes = () => {
      const sc = scForDialog();
      resField.hidden = !sc;
      if (!sc) return;
      const noMac = !mac.value.trim();
      resBox.disabled = noMac && !resBox.checked;
      const v = parseAddr(address.value || addr?.address || '')?.value;
      const hints = [];
      if (noMac) hints.push(t('Für eine Reservierung zuerst die MAC-Adresse eintragen.'));
      if (resBox.checked && v !== undefined && poolHas(sc, v)) hints.push(t('Die Adresse liegt im dynamischen Pool – geht, besser ist eine Adresse außerhalb (Rechtsklick → „Als DHCP-Reservierung …“ bietet das an).'));
      const hex = mac.value.replace(/[^0-9a-f]/gi, '');
      if (resBox.checked && hex.length === 12 && (parseInt(hex[1], 16) & 2)) hints.push(t('Lokal vergebene (meist zufällige) MAC – wechselt oft je WLAN; dann greift die Reservierung nicht.'));
      resHint.textContent = hints.join(' ');
    };
    for (const el of [mac, address]) el.addEventListener('input', paintRes);
    resBox.addEventListener('change', paintRes);
    paintRes();
    const values = () => ({ hostname: hostname.value, mac: mac.value, description: desc.value, status: status.value, dns_domain: dnsDom.value.trim(), dns_alias: dnsAlias.value, web_proto: webProto.value, web_port: webProto.value && webPort.value ? Number(webPort.value) : null, ...locPick, ...cfValues(cfs), ...(scForDialog() ? { dhcp_res: resBox.checked && !!mac.value.trim() } : {}) });
    const save = () => act(
      () => (addr ? api('PUT', `${API}/addresses/${addr.id}`, values()) : api('POST', `${API}/addresses`, { ...values(), space_id: space.id, address: address.value })),
      addr ? t('Adresse gespeichert') : t('Adresse eingetragen'),
      () => { modal.close(); tab = 'addresses'; return { type: 'net', id: node.id }; });
    const remove = async () => {
      if (!await confirmDialog({ message: t('{0}{1} aus dem Netzplan löschen?', addr.address, addr.hostname ? ` (${addr.hostname})` : '') })) return;
      act(() => api('DELETE', `${API}/addresses/${addr.id}`), t('Adresse gelöscht'), () => { modal.close(); return { type: 'net', id: node.id }; });
    };
    const modal = openModal({
      title: addr ? t('Adresse {0}', addr.address) : t('Adresse eintragen'),
      body: h('div', {}, field(t('Adresse'), address), field(t('Hostname'), hostname, dev ? h('span', {}, t('kommt vom Gerät „{0}“', dev.name), ' ', h('button', { class: 'link-btn', onclick: () => { modal.close(); openDevice(dev.id); } }, t('Gerät öffnen'))) : null), dnsBlock, field(t('MAC-Adresse'), mac), resField, field(t('Status'), status.el), field(t('Beschreibung'), desc),
        field(t('Web-Link neben der IP'), h('div', { class: 'web-row' }, webProto, h('span', { class: 'muted' }, t('Port')), webPort, webPreview), t('Zeigt neben der Adresse eine Marke (z. B. https:8443), die die Adresse in einem neuen Fenster öffnet. Port leer = Standard (80/443).')),
        field(t('Standort'), locSel, t('Für Anycast-Adressen „mehrere Standorte“ wählen.')),
        ...cfs.map(({ f, el }) => field(f.name, el)),
        addr?.origin_id ? h('p', { class: 'muted small' }, t('Von einer Integration angelegt – sobald du etwas änderst, gehört der Eintrag dir.')) : null)
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' },
      footer(modal, t('Speichern'), save, addr ? [h('button', { class: 'btn danger', onclick: remove }, t('Löschen'))] : [])));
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
    if (found === null) return toast(t('Keine freie Adresse in diesem Netz'), 'error');
    addressDialog(node, null, fmt(node.fam, found));
  }

  // ---------- Löschen ----------

  // EasyIP „Remove Parent Subnet“: das Netz verschwindet, seine Unternetze rücken eine Ebene nach links
  async function removeParent(node) {
    if (!await confirmDialog({ message: `${node.network}/${node.prefix}${node.name ? ` (${node.name})` : ''} entfernen? Die ${node.children.length} Unternetze rücken eine Ebene nach oben.`, confirmText: t('Entfernen') })) return;
    act(() => api('DELETE', `${API}/nets/${node.id}`), t('Netz entfernt'), () => (node.parent ? { type: 'net', id: node.parent.id } : { type: 'fam', id: node.space.id, v: node.family }));
  }

  // Unternetze löschen: Adressen darin behalten (gehören dann direkt zu diesem Netz) oder mitlöschen
  function removeChildrenDialog(node) {
    const kids = [...model.nets.values()].filter(n => n.space === node.space && n.family === node.family && n.prefix > node.prefix && n.n >= node.n && n.last <= node.last);
    const inKids = addrsIn(node).filter(a => kids.some(k => a.v >= k.n && a.v <= k.last)).length;
    const keep = h('input', { type: 'radio', name: 'kidmode', checked: true });
    const drop = h('input', { type: 'radio', name: 'kidmode' });
    const modal = openModal({
      title: t('Unternetze von {0}/{1} löschen', node.network, node.prefix),
      body: h('div', {},
        h('p', {}, t('{0} Unternetze (alle Ebenen) werden gelöscht. Darin sind {1} Adressen eingetragen.', kids.length, inKids)),
        h('label', { class: 'check-row radio' }, keep, h('span', {}, h('b', {}, t('Adressen ins Netz übernehmen')), h('br'), h('span', { class: 'muted small' }, t('Die Adressen bleiben mit allen Angaben erhalten und gehören danach direkt zu {0}/{1}.', node.network, node.prefix)))),
        h('label', { class: 'check-row radio' }, drop, h('span', {}, h('b', {}, t('Adressen mitlöschen')), h('br'), h('span', { class: 'muted small' }, t('Alle {0} Adressen in den Unternetzen werden gelöscht. Adressen direkt in {1}/{2} bleiben.', inKids, node.network, node.prefix)))),
        h('div', { class: 'help' }, t('Rückgängig ist jederzeit möglich (Strg+Z).')))
    });
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Unternetze löschen'), () => act(
      () => api('DELETE', `${API}/nets/${node.id}/children?mode=${drop.checked ? 'all' : 'keep'}`),
      r => (r.addresses ? t('{0} Unternetze und {1} Adressen gelöscht', r.deleted, r.addresses) : t('{0} Unternetze gelöscht', r.deleted)),
      () => { modal.close(); tab = 'addresses'; return { type: 'net', id: node.id }; }))));
    modal.overlay.querySelector('.modal-foot .btn.primary')?.classList.add('danger');
  }

  function deleteMenu(node, anchor) {
    if (node.kind === 'tenant') {
      return menuAt(anchor, [{
        label: t('Mandant „{0}“ löschen – Bereiche behalten', node.name), icon: 'mdi-domain-off',
        run: async () => {
          if (await confirmDialog({ message: t('Mandant „{0}“ löschen? Seine {1} Bereiche bleiben erhalten (ohne Mandant).', node.name, node.spaces.length), confirmText: t('Löschen') })) {
            act(() => api('DELETE', `${API}/tenants/${node.id}`), t('Mandant gelöscht'), () => null);
          }
        }
      }, {
        label: t('Mandant mit allen Bereichen, Netzen und Adressen löschen'), icon: 'mdi-trash-can-outline', danger: true, on: node.spaces.length > 0,
        run: async () => {
          if (await confirmDialog({ message: t('Mandant „{0}“ mit {1} Bereichen und allem darin endgültig löschen?', node.name, node.spaces.length) })) {
            act(() => api('DELETE', `${API}/tenants/${node.id}?mode=all`), t('Mandant gelöscht'), () => null);
          }
        }
      }]);
    }
    if (node.kind === 'space') {
      return menuAt(anchor, [{
        label: t('Bereich „{0}“ mit allen Netzen löschen', node.name), icon: 'mdi-trash-can-outline', danger: true,
        run: async () => {
          if (await confirmDialog({ message: t('Bereich „{0}“ mit {1} Netzen und {2} Adressen endgültig löschen?', node.name, node.count, node.addrs.length) })) {
            act(() => api('DELETE', `${API}/spaces/${node.id}`), t('Bereich gelöscht'), () => null);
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
        label: t('Nur dieses Netz entfernen (Unternetze bleiben)'), icon: 'mdi-arrow-collapse-up',
        run: () => deleteNets([node], 'net', t('{0} entfernen? Die {1} Unternetze rücken eine Ebene nach oben.', cidr, node.children.length),
          () => (node.parent ? { type: 'net', id: node.parent.id } : { type: 'fam', id: node.space.id, v: node.family }))
      }, {
        label: t('Nur Unternetze löschen …'), icon: 'mdi-delete-sweep-outline',
        run: () => removeChildrenDialog(node)
      });
    }
    items.push({
      label: node.children.length || addrCount ? t('Netz mit allen Unternetzen und Adressen löschen') : t('Netz löschen'), icon: 'mdi-trash-can-outline', danger: true,
      run: () => {
        const what = [node.children.length ? t('{0} Unternetze', node.children.length) : '', addrCount ? t('{0} Adressen', addrCount) : ''].filter(Boolean).join(t(' und '));
        deleteNets([node], 'all', t('{0}{1}{2} endgültig löschen?', cidr, node.name ? ` (${node.name})` : '', what ? t(' samt {0}', what) : ''),
          () => (node.parent ? { type: 'net', id: node.parent.id } : { type: 'fam', id: node.space.id, v: node.family }));
      }
    });
    return menuAt(anchor, items);
  }

  // ---------- Import / Export / Protokoll ----------

  // XML (z. B. Export aus EasyIP) in eine Tabelle umwandeln: wiederkehrende Einträge finden, Attribute und
  // einfache Unterelemente werden Spalten. Läuft im Browser; danach dieselbe Erkennung wie bei CSV.
  function xmlSets(text) {
    const doc = new DOMParser().parseFromString(text.trim(), 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error(t('Keine gültige XML-Datei'));
    // Report-Format (Micetro „Run once“-Report): <columns><fieldDefinition><name> + <rows><row><col> – rein positionsbasiert
    const defs = [...doc.getElementsByTagName('fieldDefinition')];
    if (defs.length) {
      const cols = defs.map((d, i) => d.getElementsByTagName('name')[0]?.textContent.trim() || d.getElementsByTagName('title')[0]?.textContent.trim() || `col${i + 1}`);
      const rows = [...doc.getElementsByTagName('row')].map(r => {
        const o = {};
        [...r.children].filter(c => c.tagName === 'col').forEach((c, i) => { if (i < cols.length) o[cols[i]] = c.textContent; });
        return o;
      });
      const isNet = cols.some(c => /^(name|range|from|to)$/i.test(c)) && !cols.some(c => /^ipaddress$/i.test(c));
      const tag = isNet ? 'Networks' : 'Hosts';
      return [{ tag, count: rows.length, cols, rows, hasIp: true, isNet }];
    }
    const groups = new Map();
    // einfaches Feld = Element ohne Unterelemente und ohne Attribute (sonst ist es selbst ein Eintrag)
    const leafText = el => (el.children.length || el.attributes.length ? null : el.textContent.trim());
    const walk = el => {
      for (const c of el.children) {
        const fields = {};
        for (const a of c.attributes) fields[a.name] = a.value;
        let leaves = 0; // Unterelemente ohne eigene Kinder
        for (const k of c.children) {
          const v = leafText(k);
          if (v !== null) { fields[k.tagName] = v; leaves++; }
        }
        // Eintrag = Element mit mehreren Feldern (Attribute oder einfache Unterelemente)
        if (Object.keys(fields).length >= 2) {
          const g = groups.get(c.tagName) || { tag: c.tagName, rows: [], cols: new Set() };
          Object.keys(fields).forEach(k => g.cols.add(k));
          g.rows.push(fields);
          groups.set(c.tagName, g);
        }
        // verschachtelte Einträge (z. B. Adressen innerhalb eines Netzes) ebenfalls finden
        if (c.children.length > leaves) walk(c);
      }
    };
    walk(doc.documentElement);
    const ipLike = /^\d{1,3}(\.\d{1,3}){3}(\/\d+)?$|:/;
    return [...groups.values()].filter(g => g.rows.length >= 1).map(g => {
      const cols = [...g.cols];
      const hasIp = cols.some(c => g.rows.slice(0, 20).some(r => ipLike.test(String(r[c] || ''))));
      const isNet = cols.some(c => /mask|subnet|prefix|cidr|network/i.test(c));
      return { tag: g.tag, count: g.rows.length, cols, rows: g.rows, hasIp, isNet };
    }).sort((a, b) => (b.hasIp - a.hasIp) || (b.isNet - a.isNet) || b.count - a.count);
  }
  // Excel (.xlsx, z. B. Export aus Micetro) im Browser lesen: ZIP-Verzeichnis auslesen, Einträge entpacken
  // (DecompressionStream), Blätter samt gemeinsamer Texte aus dem XML holen. Ergebnis je Blatt: { name, rows: [[…]] }
  async function readXlsx(buf) {
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    let e = u8.length - 22;
    while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error(t('Keine gültige Excel-Datei (.xlsx)'));
    const dec = new TextDecoder();
    const files = {};
    let p = dv.getUint32(e + 16, true);
    for (let i = 0, n = dv.getUint16(e + 10, true); i < n; i++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const nlen = dv.getUint16(p + 28, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
      files[name] = { method: dv.getUint16(p + 10, true), size: dv.getUint32(p + 20, true), local: dv.getUint32(p + 42, true) };
      p += 46 + nlen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
    }
    const read = async name => {
      const f = files[name.replace(/^\//, '')];
      if (!f) return null;
      const start = f.local + 30 + dv.getUint16(f.local + 26, true) + dv.getUint16(f.local + 28, true);
      const data = u8.subarray(start, start + f.size);
      if (f.method === 0) return dec.decode(data);
      if (typeof DecompressionStream === 'undefined') throw new Error(t('Dieser Browser kann .xlsx nicht entpacken – bitte als CSV exportieren'));
      return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
    };
    const xmlOf = text => new DOMParser().parseFromString(text, 'application/xml');
    const wb = await read('xl/workbook.xml');
    if (!wb) throw new Error(t('Keine gültige Excel-Datei (.xlsx)'));
    const rels = xmlOf(await read('xl/_rels/workbook.xml.rels') || '<r/>');
    const target = {};
    for (const r of rels.getElementsByTagName('Relationship')) target[r.getAttribute('Id')] = r.getAttribute('Target');
    const shared = [];
    const sst = await read('xl/sharedStrings.xml');
    if (sst) for (const si of xmlOf(sst).getElementsByTagName('si')) shared.push([...si.getElementsByTagName('t')].map(x => x.textContent).join(''));
    const colNo = ref => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
    const sheets = [];
    for (const sh of xmlOf(wb).getElementsByTagName('sheet')) {
      const rid = sh.getAttribute('r:id') || sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
      let path = target[rid] || '';
      path = path.startsWith('/') ? path.slice(1) : `xl/${path}`;
      const text = await read(path);
      if (!text) continue;
      const rows = [];
      for (const row of xmlOf(text).getElementsByTagName('row')) {
        const out = [];
        for (const c of row.getElementsByTagName('c')) {
          const type = c.getAttribute('t');
          const v = c.getElementsByTagName('v')[0]?.textContent ?? '';
          let val = type === 's' ? (shared[Number(v)] ?? '') : type === 'inlineStr' ? [...c.getElementsByTagName('t')].map(x => x.textContent).join('') : type === 'b' ? (v === '1' ? 'TRUE' : 'FALSE') : v;
          out[c.getAttribute('r') ? colNo(c.getAttribute('r')) : out.length] = String(val).replace(/[\r\n]+/g, ' ').trim();
        }
        if (out.some(x => x)) rows.push(Array.from(out, x => x ?? ''));
      }
      if (rows.length) sheets.push({ name: sh.getAttribute('name') || `Blatt ${sheets.length + 1}`, rows });
    }
    if (!sheets.length) throw new Error(t('In der Excel-Datei wurden keine Daten gefunden.'));
    return sheets;
  }
  const rowsToCsv = rows => {
    const cell = v => { const x = String(v ?? ''); return /[;"\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
    const w = Math.max(...rows.map(r => r.length));
    return rows.map(r => Array.from({ length: w }, (_, i) => cell(r[i])).join(';')).join('\n');
  };
  const toCsv = set => {
    const cell = v => { const x = String(v ?? ''); return /[;"\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
    return [set.cols.map(cell).join(';'), ...set.rows.map(r => set.cols.map(c => cell(r[c])).join(';'))].join('\n');
  };

  // Import mit Vorschau: Spalten werden über Namen und Inhalt erkannt und lassen sich je Spalte korrigieren.
  // XML: wiederkehrende Einträge werden zu Tabellen; „Alles“ importiert Netze und Adressen in einer Aktion.
  const IMPORT_FIELD_LABELS = () => [['', t('– ignorieren –')], ['net', t('Netz')], ['mask', t('Maske / Präfix')], ['name', t('Name')], ['description', t('Beschreibung')],
    ['status', t('Status')], ['vlan_id', t('VLAN-ID')], ['vlan_name', t('VLAN-Name')], ['loc_name', t('Standort (Name)')], ['loc_code', t('Standort (Kürzel)')],
    ['location', t('Interface')], ['gateway', t('Gateway')],
    ['address', t('IP-Adresse')], ['hostname', t('Hostname')], ['mac', t('MAC-Adresse')]];

  // Eigenes Feld direkt beim Import anlegen: Name aus dem Spaltenkopf, Typ aus den Werten geraten,
  // Auswahlwerte vorgeschlagen; sichtbar oder nur einblendbar, vererbbar (Netze). Das Feld wird sofort angelegt.
  function newFieldDialog(c, kind, done, tenantId = null) {
    const vals = (c.values || []).map(x => x.v).filter(v => v && !/^(none|-|n\/a|null|undefined)$/i.test(v));
    const all = re => vals.length > 0 && vals.every(v => re.test(v));
    const guess = all(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/) ? 'datetime' : all(/^\d{4}-\d{2}-\d{2}$/) ? 'date'
      : all(/^-?\d+([.,]\d+)?$/) ? 'number' : vals.length && new Set(vals).size <= 12 && (c.values || []).length < 300 && vals.length >= 3 ? 'select' : 'text';
    const name = input((c.header || '').trim(), { placeholder: t('z. B. Verantwortlich') });
    const type = selectEl([['text', t('Text')], ['number', t('Zahl')], ['date', t('Datum')], ['datetime', t('Datum + Uhrzeit')], ['select', t('Auswahl')]], guess);
    const options = input([...new Set(vals)].slice(0, 30).join(', '), {});
    const optField = field(t('Auswahlwerte'), options, t('mit Komma getrennt – aus den Werten der Spalte vorgeschlagen'));
    const inherit = h('input', { type: 'checkbox' });
    const visible = h('input', { type: 'checkbox', checked: true });
    const paint = () => { optField.hidden = type.value !== 'select'; };
    type.addEventListener('change', paint);
    paint();
    const box = { close: () => m.close() };
    const m = openModal({
      title: t('Eigenes Feld aus Spalte „{0}“', c.header || ''),
      body: h('div', {},
        h('div', { class: 'ipam-two' }, field(t('Name'), name), field(t('Typ'), type)), optField,
        kind === 'nets' ? h('label', { class: 'check-row' }, inherit, h('span', {}, t('Vererben – Unternetze und Adressen übernehmen den Wert, solange sie keinen eigenen haben'))) : null,
        h('label', { class: 'check-row' }, visible, h('span', {}, t('Standardmäßig als Spalte sichtbar – sonst nur einblendbar (Spalten wählen)'))),
        h('div', { class: 'help' }, t('Das Feld wird sofort angelegt und gilt für {0}. Bearbeiten und Löschen unter „Attribute“.', kind === 'nets' ? t('Netze') : t('Adressen')))),
      footer: footer(box, t('Anlegen'), async () => {
        try {
          const f = await api('POST', `${API}/fields`, { name: name.value, type: type.value, options: options.value, target: kind, inherit: inherit.checked, visible: visible.checked, ...(tenantId ? { tenant_id: tenantId } : {}) });
          m.close();
          await reload();
          done(f.key);
        } catch (err) { toast(err.message, 'error'); }
      })
    });
    setTimeout(() => name.focus(), 50);
  }

  function importDialog() {
    const current = resolve(sel);
    const spaces = model.spaces.filter(sp => !sp.is_template && writable(sp));
    const spaceSel = selectEl(spaces.map(sp => [String(sp.id), sp.tenant ? `${sp.tenant.name} / ${sp.name}` : sp.name]), String((current?.kind === 'space' ? current : current?.space)?.id || spaces[0]?.id));
    const area = h('textarea', { class: 'mono', rows: 6, placeholder: t('Tabelle einfügen (CSV, mit ; , oder Tab) oder Datei wählen …') });
    const xmlBox = h('div', {});
    const previewBox = h('div', { class: 'import-preview' });
    let parts = []; // { label, text, mapping }
    let xml = null; // { sets, choice }
    let timer = null;

    const fromArea = () => { parts = area.value.trim() ? [{ label: '', text: area.value, mapping: null }] : []; schedule(); };
    // große Dateien (z. B. 45.000 Hosts) nur auszugsweise anzeigen – importiert wird der ganze Inhalt
    const BIG = 1_000_000;
    const showText = list => {
      const full = list.map(x => x.text).join('\n\n');
      if (full.length <= BIG) { area.value = full; area.readOnly = list.length > 1; return; }
      area.value = `${full.slice(0, 20000)}\n…\n${t('(Auszug – {0} MB werden vollständig importiert)', (full.length / 1048576).toFixed(1))}`;
      area.readOnly = true;
    };
    area.addEventListener('input', () => { xml = null; xmlBox.replaceChildren(); fromArea(); });

    function setXml(text) {
      let sets;
      try { sets = xmlSets(text); } catch (err) { xmlBox.replaceChildren(h('div', { class: 'kv-error' }, err.message)); return; }
      if (!sets.length) { xmlBox.replaceChildren(h('div', { class: 'kv-error' }, t('In der XML-Datei wurden keine Einträge gefunden.'))); return; }
      const nets = sets.filter(x => x.isNet);
      const addrs = sets.filter(x => !x.isNet && x.hasIp);
      const opts = [];
      if (nets.length && addrs.length) opts.push(['all', t('Alles: Netze (<{0}>, {1}) und Adressen (<{2}>, {3}) – in einer Aktion', nets[0].tag, nets[0].count, addrs[0].tag, addrs[0].count)]);
      sets.forEach((x, k) => opts.push([String(k), t('<{0}> – {1} Einträge, Felder: {2}', x.tag, x.count, x.cols.slice(0, 8).join(', ') + (x.cols.length > 8 ? ' …' : ''))]));
      const pick = selectEl(opts, opts[0][0]);
      const apply = () => {
        const v = pick.value;
        parts = v === 'all'
          ? [{ label: `<${nets[0].tag}>`, text: toCsv(nets[0]), mapping: null }, { label: `<${addrs[0].tag}>`, text: toCsv(addrs[0]), mapping: null }]
          : [{ label: `<${sets[Number(v)].tag}>`, text: toCsv(sets[Number(v)]), mapping: null }];
        showText(parts);
        schedule();
      };
      pick.addEventListener('change', apply);
      xml = { sets };
      xmlBox.replaceChildren(field(t('XML erkannt – welche Einträge importieren?'), pick));
      apply();
    }

    // Excel: ein Blatt oder alle Blätter (z. B. Netze und Adressen aus Micetro) in einer Aktion
    function setSheets(sheets) {
      const opts = [];
      if (sheets.length > 1) opts.push(['all', t('Alle Blätter ({0}) in einer Aktion', sheets.length)]);
      sheets.forEach((x, k) => opts.push([String(k), t('Blatt „{0}“ – {1} Zeilen', x.name, x.rows.length - 1)]));
      const pick = selectEl(opts, opts[0][0]);
      const apply = () => {
        const list = pick.value === 'all' ? sheets : [sheets[Number(pick.value)]];
        parts = list.map(x => ({ label: x.name, text: rowsToCsv(x.rows), mapping: null }));
        showText(parts);
        schedule();
      };
      pick.addEventListener('change', apply);
      xml = { sheets };
      xmlBox.replaceChildren(field(t('Excel-Datei – welche Blätter importieren?'), pick));
      apply();
    }

    const schedule = () => { clearTimeout(timer); timer = setTimeout(runPreview, 350); };
    async function runPreview() {
      if (!parts.length) { previewBox.replaceChildren(); return; }
      let r;
      try { r = await api('POST', `${API}/import/preview`, { space_id: Number(spaceSel.value), parts: parts.map(p => ({ text: p.text, mapping: p.mapping })) }); } catch (err) { previewBox.replaceChildren(h('div', { class: 'kv-error' }, err.message)); return; }
      // gespeichertes Profil passend zu den Spaltenköpfen automatisch anwenden (einmal je Teil)
      let applied = false;
      r.parts.forEach((res, k) => {
        const part = parts[k];
        if (part.mapping || part.profileTried) return;
        part.profileTried = true;
        const best = bestProfile(res);
        if (best) { applyProfile(part, res, best); applied = true; }
      });
      if (applied) return runPreview();
      r.parts.forEach((res, k) => { if (parts[k]) parts[k].lastRows = res.kind === 'addresses' ? (res.addrNew || 0) + (res.addrUpdated || 0) || res.rows : res.rows; });
      previewBox.replaceChildren(...r.parts.map((res, k) => partView(parts[k], res)));
    }

    // ---- Import-Profile (Zuordnung über Spaltennamen gespeichert) ----
    let profiles = [];
    api('GET', `${API}/import/profiles`).then(list => { profiles = list; }).catch(() => {});
    const profHeads = res => res.columns.map(c => c.header).filter(Boolean);
    function bestProfile(res) {
      const heads = new Set(profHeads(res));
      if (!heads.size) return null;
      let best = null;
      for (const p of profiles.filter(x => x.kind === res.kind)) {
        const common = p.headers.filter(x => heads.has(x)).length;
        const score = common / new Set([...p.headers, ...heads]).size; // Jaccard
        if (score >= 0.6 && (!best || score > best.score)) best = { p, score };
      }
      return best?.p || null;
    }
    function applyProfile(part, res, p) {
      const known = new Set(p.headers);
      const cfKeys = new Set(res.customFields.map(f => `cf:${f.key}`));
      const m = { header: true, cols: {}, values: {}, createRefs: !!p.mapping.createRefs };
      for (const c of res.columns) {
        if (c.header && c.header in (p.mapping.cols || {})) {
          const target = p.mapping.cols[c.header];
          m.cols[c.index] = target.startsWith('cf:') && !cfKeys.has(target) ? '' : target; // Feld inzwischen gelöscht
        } else m.cols[c.index] = c.field; // neue Spalte: automatische Erkennung
        if (c.header && p.mapping.values?.[c.header]) m.values[c.index] = { ...p.mapping.values[c.header] };
      }
      part.mapping = m;
      const heads = profHeads(res);
      part.profile = { id: p.id, name: p.name, added: heads.filter(x => !known.has(x)), missing: p.headers.filter(x => !heads.includes(x)) };
    }
    function saveProfile(part, res) {
      const m = part.mapping || { cols: Object.fromEntries(res.columns.map(c => [c.index, c.field])), values: {}, createRefs: false };
      const name = input(part.profile?.name || '', { placeholder: t('z. B. Micetro Networks') });
      const box = { close: () => mm.close() };
      const mm = openModal({
        title: t('Import-Profil speichern'),
        body: h('div', {}, field(t('Name'), name, t('Gleicher Name überschreibt das Profil. Beim nächsten Import mit gleichen Spalten wird es automatisch angewendet.')),
          h('div', { class: 'help' }, t('Gespeichert werden die Zuordnung je Spaltenname, die Werte-Entscheidungen und „Fehlende anlegen“.'))),
        footer: footer(box, t('Speichern'), async () => {
          const cols = {};
          const values = {};
          for (const c of res.columns) {
            if (!c.header) continue;
            cols[c.header] = String(m.cols?.[c.index] ?? '');
            if (m.values?.[c.index] && Object.keys(m.values[c.index]).length) values[c.header] = m.values[c.index];
          }
          try {
            const p = await api('POST', `${API}/import/profiles`, { name: name.value, kind: res.kind, headers: profHeads(res), mapping: { cols, values, createRefs: !!m.createRefs } });
            profiles = [...profiles.filter(x => x.id !== p.id), p];
            part.profile = { id: p.id, name: p.name, added: [], missing: [] };
            mm.close();
            toast(t('Profil „{0}“ gespeichert', p.name));
            runPreview();
          } catch (err) { toast(err.message, 'error'); }
        })
      });
      setTimeout(() => name.focus(), 50);
    }
    function profileControls(part, res) {
      const list = profiles.filter(x => x.kind === res.kind);
      const sel = selectEl([['', t('– kein Profil –')], ...list.map(p => [String(p.id), t('Profil: {0}', p.name)])], String(part.profile?.id || ''));
      sel.addEventListener('change', () => {
        const p = list.find(x => String(x.id) === sel.value);
        if (p) applyProfile(part, res, p); else { part.profile = null; part.mapping = null; part.profileTried = true; }
        schedule();
      });
      return h('div', { class: 'import-profile' },
        list.length ? sel : null,
        h('button', { class: 'btn small-btn', onclick: () => saveProfile(part, res) }, part.profile ? t('Profil aktualisieren …') : t('Als Profil speichern …')));
    }
    function partView(part, res) {
      const byText = { name: t('über den Namen'), content: t('über den Inhalt'), manual: t('von dir') };
      const summary = res.kind === 'addresses'
        ? t('Adressen: {0} neu, {1} aktualisiert', res.addrNew, res.addrUpdated)
        : t('Netze: {0} neu, {1} aktualisiert', res.nets, res.updated);
      // aktuelle Entscheidungen als Ausgangspunkt (Spalten, Werte, fehlende Zonen/VRFs anlegen)
      const cur = () => {
        const m = part.mapping ? JSON.parse(JSON.stringify(part.mapping)) : { header: res.columns.some(c => c.header), cols: {}, values: {}, createRefs: false };
        if (!part.mapping) res.columns.forEach(c => { m.cols[c.index] = c.field; });
        return m;
      };
      const commit = m => { part.mapping = m; schedule(); };
      const MULTI = ['name', 'description', 'new'];
      const setField = (idx, f) => {
        const m = cur();
        // ein Ziel je Spalte; Netz, Maske, Adresse usw. nur einmal – Name/Beschreibung/neue Felder mehrfach
        if (f && !MULTI.includes(f)) for (const k of Object.keys(m.cols)) if (m.cols[k] === f) m.cols[k] = '';
        m.cols[idx] = f;
        commit(m);
      };
      const targets = [...IMPORT_FIELD_LABELS(), ['zone', t('Sicherheitszone (Name)')], ['vrf', t('VRF (Name)')],
        ...res.customFields.map(f => [`cf:${f.key}`, t('Eigenes Feld: {0}', f.name)]), ['new', t('+ neues eigenes Feld aus dieser Spalte …')]]
        .filter(([v]) => res.kind === 'addresses' ? !['net', 'mask', 'vlan_id', 'vlan_name', 'location', 'loc_name', 'loc_code', 'gateway', 'zone', 'vrf'].includes(v) : !['address', 'hostname', 'mac'].includes(v));
      // Auswahl gegliedert: eingebaute Felder / eigene Felder / neu anlegen
      const builtIn = targets.filter(([v]) => v && !v.startsWith('cf:') && v !== 'new');
      const own = targets.filter(([v]) => v.startsWith('cf:')).map(([v, l]) => [v, l.replace(t('Eigenes Feld: {0}', ''), '')]);
      const targetSelect = value => {
        const opt = ([v, l]) => h('option', { value: v }, l);
        const s = h('select', {},
          opt(['', t('– ignorieren –')]),
          h('optgroup', { label: t('Eingebaute Felder') }, builtIn.map(opt)),
          own.length ? h('optgroup', { label: t('Eigene Felder (Attribute)') }, own.map(opt)) : null,
          h('optgroup', { label: t('Neu anlegen') }, opt(['new', t('+ neues eigenes Feld aus dieser Spalte …')])));
        s.value = value || '';
        return s;
      };
      const kindOf = f => !f ? 'ignored' : f.startsWith('cf:') ? 'own' : 'builtin';
      const STATUS_LABEL = { assigned: t('zugewiesen'), reserved: t('reserviert'), planned: t('geplant'), free: t('frei'), used: t('belegt'), dhcp: 'DHCP' };
      const m0 = cur();
      const emptyCols = res.columns.filter(c => c.values && c.values.every(x => x.v === ''));
      const showEmpty = part.showEmpty;
      // Werte einer Spalte: je Wert entscheiden – beim Status zuordnen, sonst übernehmen / ersetzen durch … / leer / Zeile auslassen
      const valuesRow = c => {
        const isStatus = (m0.cols[c.index] ?? c.field) === 'status';
        const chosen = m0.values?.[c.index] || {};
        const setVal = (v, action) => {
          const m = cur(); m.values = m.values || {};
          const x = { ...(m.values[c.index] || {}) };
          if (action === '' || action === undefined) delete x[v]; else x[v] = action;
          m.values[c.index] = x;
          commit(m);
        };
        part.valFilter = part.valFilter || {};
        const f = part.valFilter[c.index] || { q: '', bad: c.values.some(x => x.bad) };
        part.valFilter[c.index] = f;
        const list = c.values.filter(x => (!f.bad || x.bad || chosen[x.v] !== undefined) && (!f.q || x.v.toLowerCase().includes(f.q.toLowerCase())));
        const search = input(f.q, { placeholder: t('Wert suchen …'), class: 'import-val-search' });
        search.addEventListener('change', () => { f.q = search.value; runPreview(); });
        const badBox = h('input', { type: 'checkbox', checked: f.bad, onchange: e => { f.bad = e.target.checked; runPreview(); } });
        const item = x => {
          const label = x.v === '' ? t('(leer)') : x.v;
          if (isStatus) {
            const sel = selectEl([['', t('Standard')], ...res.statuses.map(st => [st, STATUS_LABEL[st] || st]), ['__skip', t('Zeile auslassen')]], chosen[x.v] ?? x.s ?? '');
            sel.addEventListener('change', () => setVal(x.v, sel.value));
            return h('div', { class: 'import-value' }, h('span', { class: 'mono' }, label), h('span', { class: 'muted small' }, `× ${x.n}`), h('span', { class: 'muted' }, '→'), sel);
          }
          const cur0 = chosen[x.v] || '';
          const mode = cur0.startsWith('=') ? 'replace' : cur0;
          const sel = selectEl([['', t('übernehmen')], ['replace', t('ersetzen durch …')], ['__empty', t('leer lassen')], ['__skip', t('Zeile auslassen')]], mode);
          const repl = input(cur0.startsWith('=') ? cur0.slice(1) : '', { class: 'mono import-repl', placeholder: t('neuer Wert') });
          repl.hidden = mode !== 'replace';
          sel.addEventListener('change', () => {
            if (sel.value === 'replace') { repl.hidden = false; repl.focus(); return; }
            setVal(x.v, sel.value);
          });
          repl.addEventListener('change', () => setVal(x.v, `=${repl.value}`));
          return h('div', { class: `import-value${x.bad ? ' bad' : ''}`, title: x.bad || '' },
            h('span', { class: 'mono' }, label), h('span', { class: 'muted small' }, `× ${x.n}`), x.bad ? h('span', { class: 'chip tiny warn' }, x.bad) : null,
            h('span', { class: 'muted' }, '→'), sel, repl);
        };
        return h('tr', { class: 'import-values' }, h('td', { colspan: 4 },
          h('div', { class: 'import-values-tools' }, c.values.length > 12 ? search : null,
            c.values.some(x => x.bad) ? h('label', { class: 'check-row small' }, badBox, h('span', {}, t('nur auffällige ({0})', c.values.filter(x => x.bad).length))) : null,
            h('span', { class: 'muted small' }, t('{0} von {1} Werten', list.length, c.values.length)),
            c.values.filter(x => x.bad).length > 1 && !isStatus ? h('button', {
              class: 'btn small-btn', onclick: () => { const m = cur(); m.values = m.values || {}; const x = { ...(m.values[c.index] || {}) }; c.values.filter(v => v.bad).forEach(v => { x[v.v] = '__empty'; }); m.values[c.index] = x; commit(m); }
            }, t('alle auffälligen leer lassen')) : null),
          h('div', { class: 'import-values-list' }, list.slice(0, 300).map(item))));
      };
      const rowsOut = [];
      const visibleCols = res.columns.filter(c => showEmpty || !emptyCols.includes(c));
      const counts = { builtin: 0, own: 0, ignored: 0 };
      visibleCols.forEach(c => { counts[kindOf(m0.cols[c.index] ?? c.field)]++; });
      if (part.kindFilter && !counts[part.kindFilter]) part.kindFilter = null;
      const filterChip = (key, label, n) => h('button', {
        class: `chip import-sum-chip ${key}${part.kindFilter === key ? ' active' : ''}`, disabled: !n,
        title: t('Tabelle auf diese Spalten filtern'),
        onclick: () => { part.kindFilter = part.kindFilter === key ? null : key; runPreview(); }
      }, label);
      const sumBar = h('div', { class: 'import-summary' },
        h('span', {}, t('{0} Spalten übernommen', counts.builtin + counts.own)),
        filterChip('builtin', t('{0} eingebaute Felder', counts.builtin), counts.builtin),
        filterChip('own', t('{0} eigene Felder', counts.own), counts.own),
        filterChip('ignored', t('{0} ignoriert', counts.ignored), counts.ignored),
        part.kindFilter ? h('button', { class: 'btn small-btn', onclick: () => { part.kindFilter = null; runPreview(); } }, t('alle Spalten zeigen')) : null);
      for (const c of visibleCols) {
        const kind = kindOf(m0.cols[c.index] ?? c.field);
        if (part.kindFilter && kind !== part.kindFilter) continue;
        const sel = targetSelect(m0.cols[c.index] ?? c.field);
        sel.addEventListener('change', () => {
          if (sel.value === 'new') { sel.value = m0.cols[c.index] ?? c.field ?? ''; return newFieldDialog(c, res.kind, key => setField(c.index, `cf:${key}`), res.fieldTenant); }
          setField(c.index, sel.value);
        });
        part.openVals = part.openVals || new Set(c.values?.some(x => x.bad) ? [c.index] : []);
        if (!part.autoOpened?.has(c.index) && c.values?.some(x => x.bad)) { part.openVals.add(c.index); part.autoOpened = part.autoOpened || new Set(); part.autoOpened.add(c.index); }
        const open = part.openVals.has(c.index);
        const nonEmpty = (c.values || []).filter(x => x.v !== '').length;
        const valBtn = c.values && nonEmpty ? h('button', {
          class: `btn small-btn${(m0.values?.[c.index] && Object.keys(m0.values[c.index]).length) || c.values.some(x => x.bad) ? ' warn' : ''}`,
          title: t('Vorkommende Werte: auswählen bzw. zuordnen'),
          onclick: () => { if (open) part.openVals.delete(c.index); else part.openVals.add(c.index); runPreview(); }
        }, t('Werte ({0})', c.values.length)) : null;
        rowsOut.push(h('tr', { class: `import-row ${kind}${kind === 'ignored' ? ' muted' : ''}` },
          h('td', {}, c.header || t('Spalte {0}', c.index + 1)),
          h('td', { class: 'mono small' }, c.sample.join(' · ') || '–'),
          h('td', {}, h('div', { class: 'import-target' }, sel, valBtn || h('span', { class: 'import-val-slot' }))),
          h('td', { class: 'small muted' },
            part.profile?.added?.includes(c.header) ? h('span', { class: 'chip tiny warn', title: t('Diese Spalte kennt das Profil noch nicht – zuordnen und Profil neu speichern') }, t('neu')) : null,
            part.profile && !part.profile.added?.includes(c.header) && part.mapping ? t('aus Profil') : (m0.cols[c.index] ?? c.field) ? byText[c.by] || byText.manual : '')));
        if (open && c.values) rowsOut.push(valuesRow(c));
      }
      const missing = [...res.missing.zone.map(z => t('Zone „{0}“', z)), ...res.missing.vrf.map(v => t('VRF „{0}“', v)), ...(res.missing.location || []).map(l => t('Standort „{0}“', l))];
      const createRefs = h('input', { type: 'checkbox', checked: !!m0.createRefs, onchange: e => { const m = cur(); m.createRefs = e.target.checked; commit(m); } });
      return h('div', { class: 'import-part' },
        h('div', { class: 'import-head' },
          h('strong', {}, part.label ? `${part.label} → ` : '', res.kind === 'addresses' ? t('Adressliste') : t('Netzliste')),
          h('span', { class: 'muted small' }, t('{0} Zeilen', res.rows)),
          h('span', { class: `chip tiny${res.errors.length ? ' warn' : ''}` }, summary),
          res.skipped ? h('span', { class: 'chip tiny' }, t('{0} ausgelassen', res.skipped)) : null,
          res.rootSkipped ? h('span', { class: 'chip tiny', title: t('0.0.0.0/0 und ::/0 sind Wurzel-Container des Fremdsystems – der Netzplan braucht sie nicht') }, t('{0} Wurzel-Container übersprungen', res.rootSkipped)) : null,
                    res.mergedRows ? h('span', { class: 'chip tiny', title: t('Mehrere Zeilen mit derselben IP (z. B. je DNS-Name) – Hostnamen werden gesammelt') }, t('{0} Zeilen zusammengeführt', res.mergedRows)) : null,
                    res.freeSkipped ? h('span', { class: 'chip tiny', title: t('Freie Adressen ohne Hostname, MAC oder Beschreibung werden nicht angelegt') }, t('{0} leere freie Adressen übersprungen', res.freeSkipped)) : null,
          res.rangesSkipped ? h('span', { class: 'chip tiny warn', title: t('Bereiche von–bis, die kein CIDR-Netz sind') }, t('{0} Bereiche ohne CIDR übersprungen', res.rangesSkipped)) : null,
          res.newFields.length ? h('span', { class: 'chip tiny' }, t('neue Felder: {0}', res.newFields.join(', '))) : null,
          h('span', { class: 'tb-space' }),
          profileControls(part, res),
          emptyCols.length ? h('button', { class: 'btn small-btn', onclick: () => { part.showEmpty = !part.showEmpty; runPreview(); } }, showEmpty ? t('Leere Spalten ausblenden') : t('{0} leere Spalten zeigen', emptyCols.length)) : null,
          part.mapping ? h('button', { class: 'btn small-btn', onclick: () => { part.mapping = null; part.profile = null; part.profileTried = true; schedule(); } }, t('Erkennung zurücksetzen')) : null),
        part.profile?.missing?.length ? h('div', { class: 'dhcp-msg warn' }, t('Im Profil „{0}“, aber nicht in der Datei: {1}', part.profile.name, part.profile.missing.join(', '))) : null,
        sumBar,
        h('table', { class: 'ipam-table import-map' },
          h('colgroup', {}, h('col', { class: 'c-col' }), h('col', { class: 'c-ex' }), h('col', { class: 'c-to' }), h('col', { class: 'c-by' })),
          h('thead', {}, h('tr', {}, ...[t('Spalte'), t('Beispiele'), t('wird zu'), t('erkannt')].map(x => h('th', {}, x)))),
          h('tbody', {}, rowsOut)),
        missing.length ? (() => {
          // kompakt: Anzahl je Art; die Namen nur bei Bedarf aufklappen
          const groups = [[t('Zonen'), res.missing.zone], [t('VRFs'), res.missing.vrf], [t('Standorte'), res.missing.location || []]].filter(g => g[1].length);
          const det = h('details', { class: 'import-missing-list', open: !!part.showMissing, ontoggle: e => { part.showMissing = e.target.open; } },
            h('summary', {}, t('Liste anzeigen')),
            ...groups.map(([label, list]) => h('div', { class: 'import-missing-group' },
              h('div', { class: 'muted small' }, `${label} (${list.length})`),
              h('div', { class: 'import-missing-names' }, ...list.map(n => h('span', { class: 'chip tiny' }, n))))));
          return h('div', { class: 'import-missing' },
            h('label', { class: 'check-row' }, createRefs,
              h('span', {}, t('Fehlende anlegen: {0}', groups.map(([label, list]) => `${list.length} ${label}`).join(', ')),
                h('span', { class: 'muted small' }, ' – ', t('ohne Haken werden die Netze trotzdem übernommen, nur ohne diese Zuordnung')))),
            det);
        })() : null,
        res.errors.length ? h('div', { class: 'kv-error' }, h('div', {}, t('Diese Zeilen werden nicht übernommen:')), res.errors.slice(0, 8).map(e => h('div', {}, e)), res.errors.length > 8 ? h('div', {}, '…') : null) : null,
        res.warnings?.length ? h('div', { class: 'dhcp-msg warn' }, h('div', {}, t('{0} Hinweise (Zeilen werden übernommen):', res.warningCount || res.warnings.length)), res.warnings.slice(0, 8).map(e => h('div', {}, e)), res.warnings.length > 8 ? h('div', {}, '…') : null) : null);
    }

    const file = h('input', {
      type: 'file', accept: '.csv,.txt,.tsv,.xml,.xlsx,.xls', hidden: true,
      onchange: async () => {
        const f = file.files[0];
        if (!f) return;
        xmlBox.replaceChildren();
        area.readOnly = false;
        if (/\.xlsx$/i.test(f.name)) {
          rawBox.open = false;
          try { setSheets(await readXlsx(await f.arrayBuffer())); } catch (err) { xmlBox.replaceChildren(h('div', { class: 'kv-error' }, err.message)); }
          file.value = '';
          return;
        }
        if (/\.xls$/i.test(f.name)) {
          xmlBox.replaceChildren(h('div', { class: 'kv-error' }, t('Altes Excel-Format (.xls) – bitte als .xlsx oder CSV speichern bzw. exportieren.')));
          file.value = '';
          return;
        }
        const text = await f.text();
        rawBox.open = false;
        if (/^\s*(<\?xml|<[A-Za-z])/.test(text)) setXml(text);
        else { xml = null; parts = [{ label: f.name, text, mapping: null }]; showText(parts); schedule(); }
        file.value = '';
      }
    });
    spaceSel.addEventListener('change', schedule);
    let busy = false;
    const save = async () => {
      if (!parts.length) return toast(t('Bitte Daten einfügen oder Datei wählen'), 'error');
      if (busy) return;
      busy = true;
      // Rückmeldung während des Imports: Knöpfe sperren, Fortschrittshinweis mit laufender Zeit
      const box = modal.overlay.querySelector('.modal');
      const rows = parts.reduce((n, p) => n + (p.lastRows || 0), 0);
      const started = Date.now();
      const elapsed = h('span', { class: 'muted' });
      const note = h('div', { class: 'import-busy' },
        h('span', { class: 'spinner' }),
        h('div', {},
          h('strong', {}, rows ? t('Importiere {0} Zeilen …', num(rows)) : t('Importiere …')),
          h('div', { class: 'muted small' }, t('Große Dateien brauchen etwas – bitte das Fenster offen lassen.'), ' ', elapsed)));
      const tick = setInterval(() => { elapsed.textContent = t('{0} s', Math.round((Date.now() - started) / 1000)); }, 500);
      box.append(note);
      box.classList.add('is-busy');
      const btns = [...box.querySelectorAll('.modal-foot button')];
      btns.forEach(b => { b.disabled = true; });
      const done = () => { clearInterval(tick); note.remove(); box.classList.remove('is-busy'); btns.forEach(b => { b.disabled = false; }); busy = false; };
      let r;
      try {
        r = await act(() => api('POST', `${API}/import`, { space_id: Number(spaceSel.value), parts: parts.map(p => ({ text: p.text, mapping: p.mapping })) }),
        x => t('Import: {0} neu, {1} aktualisiert{2}', x.nets, x.updated, x.addresses ? t(', {0} Adressen', x.addresses) : ''), { type: 'space', id: Number(spaceSel.value) });
      } finally { done(); }
      if (r?.errors?.length) previewBox.append(h('div', { class: 'kv-error' }, t('Beim Import:'), r.errors.map(e => h('div', {}, e))));
      else if (r) modal.close();
    };
    // Rohdaten: zum Einfügen offen; kommen sie aus einer Datei, eingeklappt (die Vorschau darunter ist das Wichtige)
    const rawBox = h('details', { class: 'import-raw', open: true },
      h('summary', {}, t('Daten (Rohtext)')),
      area,
      h('div', { class: 'help' }, t('Spalten werden über ihren Namen und ihren Inhalt erkannt (CIDR, Maske, MAC, IP auf Netzgrenze, Hostname …) – unten prüfen und bei Bedarf je Spalte korrigieren. Vorhandene Netze und Adressen werden aktualisiert; der Import ist eine Aktion und lässt sich rückgängig machen.')));
    const modal = openModal({
      title: t('Import (CSV/Excel/XML)'), wide: 'xl',
      body: h('div', { class: 'import-body' },
        h('div', { class: 'import-top' },
          field(t('In Bereich (Mandant / Bereich)'), spaceSel),
          field(t('Datei'), h('button', { class: 'btn', onclick: () => file.click() }, t('CSV-, Excel- oder XML-Datei wählen …'))),
          xmlBox), file,
        rawBox,
        previewBox)
    });
    modal.overlay.querySelector('.modal').classList.add('import-modal');
    modal.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(modal, t('Importieren'), save)));
  }

  async function logDialog() {
    let rows;
    try { rows = await api('GET', `${API}/log?limit=300`); } catch (err) { return toast(err.message, 'error'); }
    openModal({
      title: t('Protokoll'), wide: true,
      body: rows.length
        ? h('div', { class: 'ipam-table-wrap tall' }, h('table', { class: 'ipam-table' },
          h('thead', {}, h('tr', {}, [t('Zeit'), t('Aktion'), t('Details')].map(x => h('th', {}, x)))),
          h('tbody', {}, rows.map(r => h('tr', {},
            h('td', { class: 'muted nowrap' }, `${zf(r.at, { dateStyle: 'short', timeStyle: 'medium' })} ${zAbbr(r.at)}`),
            h('td', {}, t(r.action)), h('td', { class: 'mono' }, t(r.detail)))))))
        : h('div', { class: 'muted' }, t('Noch keine Einträge.'))
    });
  }

  // ---------- Tastatur / Schließen ----------

  const onKey = e => {
    if (e.key === 'F1') { e.preventDefault(); if (!document.getElementById('modals')?.children.length) showHelp(); return; }
    if (document.getElementById('modals')?.children.length) return;
    if (e.key === 'Escape') {
      if (menu) { closeMenu(); return; }
      if (selPop) { closeSelPop(); return; }
      // Esc schließt nur Dialoge, Menüs und Auswahllisten – nie den Netzplan selbst (dafür das X oben rechts)
      return;
    }
    // Strg+K: Schnellsprung; Alt+1 … Alt+n: Bereiche, letzte Taste = Abgleich
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); quickJump(); return; }
    if (e.altKey && !e.ctrlKey && !e.metaKey && /^Digit[1-9]$/.test(e.code)) {
      const list = AREAS.filter(x => !x.sep), i = Number(e.code.slice(5)) - 1;
      if (i < list.length) { e.preventDefault(); openArea(list[i]); return; }
      if (i === list.length) { e.preventDefault(); setMode('sync'); return; }
      if (i === list.length + 1) { e.preventDefault(); openArea(ADMIN_AREA); return; }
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
    document.querySelectorAll('.map-tip, .sel-pop').forEach(x => x.remove());
    closeMenu();
    // Vollbild, das der Netzplan selbst eingeschaltet hat, beim Schließen beenden (die Wahl bleibt gemerkt)
    document.removeEventListener('fullscreenchange', onFsChange);
    navigator.keyboard?.unlock?.();
    if (fsByUs && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('mousedown', onDown, true);
    overlay.classList.remove('show');
    setTimeout(() => overlay.remove(), 200);
    document.querySelector('#bg-media video')?.play().catch(() => {}); // Startseite: Video läuft wieder
    instance = null;
    document.body.classList.remove('ipam-hide-page'); // Startseite wieder zeigen
    setNumberLocale('de-AT'); // übriger Leitstand ist deutsch
  }

  // Automatisch aktualisieren: Änderungszähler alle 3 s abfragen (nur sichtbar und wenn nicht gerade bearbeitet wird)
  let seenVersion = null;
  let refreshing = false;
  // zuletzt benutzt (Klick, Taste, Scrollen): solange jemand gerade arbeitet oder scrollt, nicht neu zeichnen
  let lastUse = 0;
  const used = () => { lastUse = Date.now(); };
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchmove', 'input']) overlay.addEventListener(ev, used, { capture: true, passive: true });
  overlay.addEventListener('scroll', used, { capture: true, passive: true });
  const busyNow = () => {
    if (Date.now() - lastUse < 6000) return true;
    if (document.querySelector('.overlay .modal') || menu) return true;
    const el = document.activeElement;
    if (el && overlay.contains(el) && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable)) return true;
    if (overlay.querySelector('td.editing, .bulk-bar')) return true;
    if (mode === 'dhcp' && dhcpUI && dhcpBusy()) return true;
    if (mode === 'dns' && dnsUI && dnsBusy()) return true;
    if (mode === 'probes' && probesUI && probesBusy()) return true;
    if (mode === 'diagrams' && diagramUI && diagramBusy()) return true;
    if (mode === 'racks' && rackUI && rackBusy()) return true;
    if (mode === 'devices' && devicesUI && devicesBusy()) return true;
    if (mode === 'sync' && overlay.querySelector('.ipam-main.other .bulk-bar')) return true;
    return false;
  };
  let dhcpBusy = () => false;
  let dnsBusy = () => false;
  let probesBusy = () => false;
  let devicesBusy = () => false;
  // Scrollstand über ein Neuzeichnen hinweg behalten. Ansichten, die ihren Inhalt nachladen (DNS, DHCP …),
  // sind zuerst kürzer – daher so lange nachstellen, bis der Inhalt wieder hoch genug ist (höchstens 3 s).
  const SCROLLERS = '.ipam-detail, .ipam-tree, .ipam-table-wrap, .dns-srv-body';
  const scrollKey = el => {
    const parts = [];
    for (let n = el; n && n !== overlay; n = n.parentElement) parts.push(`${n.className}#${n.parentElement ? [...n.parentElement.children].indexOf(n) : 0}`);
    return parts.join('<');
  };
  function scrollState() {
    return [...overlay.querySelectorAll(SCROLLERS)].filter(el => el.scrollTop > 0).map(el => ({ key: scrollKey(el), top: el.scrollTop, left: el.scrollLeft }));
  }
  function restoreScroll(list) {
    if (!list.length) return;
    const until = Date.now() + 3000;
    let userMoved = false;
    const stop = () => { userMoved = true; };
    overlay.addEventListener('wheel', stop, { once: true, passive: true });
    overlay.addEventListener('touchstart', stop, { once: true, passive: true });
    overlay.addEventListener('pointerdown', stop, { once: true });
    overlay.addEventListener('keydown', stop, { once: true });
    const step = () => {
      if (userMoved) return;
      const els = [...overlay.querySelectorAll(SCROLLERS)];
      // bis zum Ende der Frist weiter nachstellen: nachgeladene Ansichten zeichnen sich erst später neu
      for (const s of list) {
        const el = els.find(x => scrollKey(x) === s.key);
        if (!el) continue;
        if (Math.abs(el.scrollTop - s.top) > 1) el.scrollTop = s.top;
        if (s.left && Math.abs(el.scrollLeft - s.left) > 1) el.scrollLeft = s.left;
      }
      if (Date.now() < until) requestAnimationFrame(step);
      else { overlay.removeEventListener('wheel', stop); overlay.removeEventListener('touchstart', stop); overlay.removeEventListener('pointerdown', stop); overlay.removeEventListener('keydown', stop); }
    };
    requestAnimationFrame(step);
  }
  const poll = setInterval(async () => {
    if (!overlay.isConnected) return clearInterval(poll);
    if (document.hidden || refreshing || seenVersion === null) return;
    let v;
    try { v = (await api('GET', `${API}/version`)).v; } catch { return; }
    if (v === seenVersion || busyNow()) return;
    refreshing = true;
    // Scrollstand behalten
    const scrolls = scrollState();
    let applied = false;
    try { applied = (await reload(null, { quiet: true })) !== false; } finally { refreshing = false; }
    if (!applied) return; // beim nächsten Durchlauf erneut versuchen
    seenVersion = v > seenVersion ? v : seenVersion;
    restoreScroll(scrolls);
  }, 3000);

  reload().then(() => { if (query) search(query); tree.focus(); }).finally(showNow);
  loadMe();
  return { search, close };
}
