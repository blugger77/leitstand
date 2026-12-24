// Netzwerk-Diagramme im Netzplan: Editor auf festem Raster.
// Grundlage ist ein Baustein mit Varianten (Standort-Kern); darüber liegen die Änderungen des Benutzers:
// verschobene/ausgeblendete Elemente des Bausteins und eigene Elemente (Geräte, Verbindungen, Texte, Rahmen, Infokästen).
// Texte enthalten Platzhalter {name}; Werte kommen von Hand, aus dem Netzplan oder aus dem Namensmuster.
import { t, locale } from './i18n.js';
import { SYMBOLS, SYMBOL_NAMES, SYMBOL_GROUPS, SYMBOL_DEFS } from './diagram-symbols.js';
import { attachZoomPan, ZMIN, ZMAX } from './zoom-pan.js';
// Stilregeln der Zeichnung nur für diese Zeichnung: sonst gelten .mono, .seg … im ganzen Netzplan
const scopeCss = (css, cls) => css.replace(/(^|\})\s*([^{}@]+)\{/g, (m, b, sel) => `${b}${sel.split(',').map(x => `.${cls} ${x.trim()}`).join(',')}{`);

const G = 10; // Rastermaß in Pixeln
const ICON = 5; // Symbolgröße in Rastereinheiten
const MIN_W = 120;
const C0 = 60; // Mittelachse des Bausteins

export const DEFAULT_CONFIG = { module: 'site-core', view: 'l3', isp: 2, fw: 2, core: 2, oob: 1, naming: '{code}-{role}{nr}', layout: {}, hidden: [], over: {}, items: [] };
const ROLE = { fw: 'FW', core: 'CS', oob: 'OOB' };

// Linienarten (Legende zeigt nur die verwendeten); Farbe aus der Farbgebung
export const LINES = {
  primary: { label: 'Primär', c: 'line', width: 1.25, dash: '' },
  backup: { label: 'Backup – nur bei Ausfall des primären Wegs', c: 'line', width: 1.25, dash: '6 4' },
  planned: { label: 'Geplant', c: 'plan', width: 1.25, dash: '2 3' },
  ha: { label: 'HA / Synchronisation', c: 'ha', width: 1, dash: '1.5 3' },
  stack: { label: 'Stack', c: 'stack', width: 2.2, dash: '' },
  mgmt: { label: 'Management (Out-of-Band)', c: 'mgmt', width: 1, dash: '' },
  internet: { label: 'Internet / Provider-Strecke', c: 'inet', width: 1, dash: '7 3 1.5 3' },
  wifi: { label: 'WLAN (Funk-Uplink)', c: 'stack', width: 1, dash: '1 2.5' },
  vpn: { label: 'VPN-Tunnel', c: 'plan', width: 1, dash: '5 2.5' }
};
export const THEMES = {
  dark: { bg: '#141920', text: '#d3d9e0', title: '#eef2f6', meta: '#8b95a0', role: '#7fa5ca', isp: '#cf8b84', host2: '#99a3ad', sub: '#a9b2bb', mono: '#c0c8d0', ph: '#d4a24c',
    frame: '#3a444f', frameL: '#7e8893', legend: '#1a2028', legendS: '#323b45', pill: '#2a1f21', pillS: '#6a4542', pillT: '#d08c85', lnl: '#c7a06d', info: '#1b222b', infoS: '#36414c',
    line: '#a7b0ba', ha: '#c09157', stack: '#6f9bc5', inet: '#c77a72', mgmt: '#7fb0a8', plan: '#a395cf', sel: '#e0b25a' },
  light: { bg: '#ffffff', text: '#2b333c', title: '#1f2730', meta: '#5b6570', role: '#3f6f9c', isp: '#a2544e', host2: '#5b6570', sub: '#4b5560', mono: '#3b444d', ph: '#b07a1e',
    frame: '#b9c0c8', frameL: '#7a838d', legend: '#f6f7f9', legendS: '#c9ced5', pill: '#f7eceb', pillS: '#d6b3ae', pillT: '#a2544e', lnl: '#6b5232', info: '#f4f6f8', infoS: '#c9d0d7',
    line: '#4a5563', ha: '#a3743f', stack: '#3f6f9c', inet: '#b0605a', mgmt: '#5f8f88', plan: '#7a68b8', sel: '#c98a1c' }
};
// Farben für Zonen/Rahmen (gedämpft)
// Blattformate (Breite × Höhe quer, mm)
export const PAGES = { A4: [297, 210], A3: [420, 297], A2: [594, 420] };
export const pageOf = cfg => ({ fmt: ['A4', 'A3', 'A2', 'free'].includes(cfg.page?.fmt) ? cfg.page.fmt : 'A3', orient: ['portrait', 'landscape'].includes(cfg.page?.orient) ? cfg.page.orient : 'auto' });
const ZONE_COLORS = { grey: '#8a949e', blue: '#6f93bf', green: '#7fa889', red: '#c0817a', yellow: '#c9ad72', violet: '#9b8cc4' };

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const pad2 = n => String(n).padStart(2, '0');
// Mittelachse der aktuellen Ansicht (Pläne aus den Geräten haben je Ansicht eine eigene Breite)
const axisOf = c => ((c.view === 'l3' ? c.axis3 : null) ?? c.axis ?? C0);
const range = n => Array.from({ length: n }, (_, i) => i + 1);
const uid = () => `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
// „{fw1.hostname} (P)“ → Teile mit Platzhaltern
const parseParts = str => String(str ?? '').split(/(\{[a-zA-Z0-9_.-]+\})/).filter(Boolean).map(s => (/^\{[a-zA-Z0-9_.-]+\}$/.test(s) ? { k: s.slice(1, -1) } : s));
const keysIn = str => [...String(str ?? '').matchAll(/\{([a-zA-Z0-9_.-]+)\}/g)].map(m => m[1]);

// Felder (Platzhalter) des Bausteins je nach Variante – req = Pflicht für die Standard-Prüfung
export function fieldsOf(cfg) {
  const groups = [{ title: t('Standort'), items: [{ k: 'site.name', label: t('Name'), req: true }, { k: 'site.code', label: t('Kürzel'), req: true }] }];
  if (cfg.module === 'none') {
    const own0 = [...new Set((cfg.items || []).flatMap(it => [it.title, it.name, it.model, it.ip, it.text, it.label, it.body].flatMap(keysIn)))].filter(k => !['site.name', 'site.code'].includes(k));
    if (own0.length) groups.push({ title: t('Eigene Platzhalter'), items: own0.map(k => ({ k, label: `{${k}}`, req: true })) });
    return groups;
  }
  for (const i of range(cfg.isp)) groups.push({ title: t('Provider {0}', i), items: [{ k: `isp${i}.name`, label: t('Name des Providers'), req: true }, { k: `isp${i}.vlan`, label: t('Transit-VLAN (optional)') }, { k: `isp${i}.net`, label: t('Transit-Netz (optional)') }] });
  const dev = (p, n, title) => {
    const items = [{ k: `${p}.model`, label: t('Modell'), req: true }];
    for (const i of range(n)) items.push({ k: `${p}${i}.hostname`, label: n > 1 ? t('Hostname {0}', i) : t('Hostname'), req: true }, { k: `${p}${i}.mgmt_ip`, label: n > 1 ? t('Management-IP {0}', i) : t('Management-IP'), req: true });
    groups.push({ title, items });
  };
  dev('fw', cfg.fw, cfg.fw > 1 ? t('Firewall-Paar (HA)') : t('Firewall'));
  dev('core', cfg.core, cfg.core > 1 ? t('Core-Stack') : t('Core-Switch'));
  if (cfg.oob) dev('oob', cfg.core, t('Out-of-Band'));
  // Platzhalter in eigenen Elementen
  const known = new Set(groups.flatMap(g => g.items.map(i => i.k)));
  const own = [...new Set((cfg.items || []).flatMap(it => [it.title, it.name, it.model, it.ip, it.text, it.label, it.body].flatMap(keysIn)))].filter(k => !known.has(k));
  if (own.length) groups.push({ title: t('Eigene Platzhalter'), items: own.map(k => ({ k, label: `{${k}}`, req: true })) });
  return groups;
}

// Werte auflösen: von Hand > aus dem Netzplan > aus dem Namensmuster
export function resolver(cfg, vals, { location, addrs }) {
  const manual = k => (vals?.[k] ?? '').toString().trim();
  const cache = new Map();
  const byHost = new Map();
  for (const a of addrs || []) {
    if (!a.hostname || a.space?.is_template) continue;
    const n = a.hostname.toLowerCase();
    if (!byHost.has(n)) byHost.set(n, a);
    const s = n.split('.')[0];
    if (!byHost.has(s)) byHost.set(s, a);
  }
  function derived(k) {
    if (k === 'site.name') return location?.name ? { text: location.name, src: 'netzplan' } : null;
    if (k === 'site.code') return location?.code ? { text: location.code, src: 'netzplan' } : null;
    let m = /^(fw|core|oob)(\d)\.hostname$/.exec(k);
    if (m) {
      const code = get('site.code').text;
      if (!code || !cfg.naming) return null;
      return { text: cfg.naming.replace(/\{code\}/g, code).replace(/\{role\}/g, ROLE[m[1]]).replace(/\{nr\}/g, pad2(m[2])).replace(/\{n\}/g, m[2]), src: 'muster' };
    }
    m = /^(.+)\.mgmt_ip$/.exec(k);
    if (m) {
      const host = get(`${m[1]}.hostname`).text;
      const a = host && (byHost.get(host.toLowerCase()) || byHost.get(host.toLowerCase().split('.')[0]));
      return a ? { text: a.address, src: 'netzplan' } : null;
    }
    return null;
  }
  function get(k) {
    if (cache.has(k)) return cache.get(k);
    const v = manual(k);
    const r = v ? { text: v, src: 'manual' } : derived(k) || { text: '', src: '' };
    cache.set(k, r);
    return r;
  }
  return get;
}

// ---------- Elemente des Bausteins ----------
// node: x = Mitte, y = Oberkante Symbol; side = Lage der Beschriftung; lines = Zeilen aus Teilen
function blockElements(cfg, get) {
  if (cfg.module === 'none') return [];
  const l2 = cfg.view === 'l2';
  const has = k => !!get(k).text;
  const xs = (n, d) => (n === 1 ? [C0] : [C0 - d, C0 + d]);
  const sideOf = (i, n) => (n === 1 ? 'split' : i === 1 ? 'left' : 'right');
  const els = [];
  const Y = { inet: 10, isp: 21, fw: 40, core: 57, oob: 74 };
  const fwN = l2 ? cfg.fw : 1, coreN = l2 ? cfg.core : 1;
  const fwX = xs(fwN, 15), coreX = xs(coreN, 15);
  const ispX = xs(cfg.isp, l2 && cfg.fw === 2 && cfg.isp === 2 ? 15 : 22);
  const oobN = cfg.oob ? cfg.core : 0;
  const oobX = xs(oobN || 1, 15);
  const bottom = (oobN ? Y.oob + ICON + 4 : Y.core + ICON + 4) + 1;
  const pw = cfg.isp === 2 ? (ispX[1] - ispX[0]) + 14 : 22;
  els.push({ id: 'fr-prov', type: 'frame', style: 'resp', x: 2, y: 17, w: 116, h: 13.5, label: t('Verantwortung: Provider') });
  els.push({ id: 'fr-site', type: 'frame', style: 'resp', x: 2, y: 34, w: 116, h: bottom - 34, label: `${t('Verantwortung: Standort')} · {site.name}` });
  els.push({ id: 'inet', type: 'pill', x: C0 - pw / 2, y: Y.inet, w: pw, h: 3.5, label: t('Öffentliches Internet') });
  ispX.forEach((x, idx) => {
    const i = idx + 1;
    const transit = has(`isp${i}.vlan`) || has(`isp${i}.net`)
      ? { parts: [t('Transit'), ': ', ...(has(`isp${i}.vlan`) ? ['VLAN ', { k: `isp${i}.vlan` }] : []), has(`isp${i}.vlan`) && has(`isp${i}.net`) ? ' · ' : '', ...(has(`isp${i}.net`) ? [{ k: `isp${i}.net` }] : [])], cls: 'mono' } : null;
    els.push({ id: `isp${i}`, type: 'node', sym: 'cpe', x, y: Y.isp, side: sideOf(i, cfg.isp), focus: `isp${i}.name`, lines: [
      { parts: [cfg.isp > 1 ? t('Provider {0}', i) : t('Provider')], cls: 'role isp' }, { parts: [{ k: `isp${i}.name` }], cls: 'host' }, { parts: [t('Provider-CPE')], cls: 'sub', right: true }, transit].filter(Boolean) });
    els.push({ id: `l-inet-isp${i}`, type: 'link', a: 'inet', b: `isp${i}`, style: 'internet' });
  });
  if (l2) fwX.forEach((x, idx) => {
    const i = idx + 1;
    els.push({ id: `fw${i}`, type: 'node', sym: 'firewall', x, y: Y.fw, side: sideOf(i, fwN), focus: `fw${i}.hostname`, lines: [
      { parts: [t('Firewall'), fwN > 1 ? ` · ${i === 1 ? t('aktiv') : t('Standby')}` : ''], cls: 'role' }, { parts: [{ k: `fw${i}.hostname` }], cls: 'host' },
      { parts: [{ k: 'fw.model' }], cls: 'sub', right: true }, { parts: [{ k: `fw${i}.mgmt_ip` }], cls: 'mono' }] });
  });
  else els.push({ id: 'fw1', type: 'node', sym: 'firewall', x: C0, y: Y.fw, side: 'split', focus: 'fw1.hostname', lines: [
    { parts: [cfg.fw > 1 ? t('Firewall-Cluster') : t('Firewall')], cls: 'role' },
    ...range(cfg.fw).map(i => ({ parts: [{ k: `fw${i}.hostname` }, cfg.fw > 1 ? (i === 1 ? ' (P)' : ' (S)') : ''], cls: i === 1 ? 'host' : 'host2' })),
    { parts: [cfg.fw > 1 ? '2 × ' : '', { k: 'fw.model' }], cls: 'sub', right: true }, ...range(cfg.fw).map(i => ({ parts: [{ k: `fw${i}.mgmt_ip` }], cls: 'mono' }))] });
  if (l2) coreX.forEach((x, idx) => {
    const i = idx + 1;
    els.push({ id: `core${i}`, type: 'node', sym: 'core', x, y: Y.core, side: sideOf(i, coreN), focus: `core${i}.hostname`, lines: [
      { parts: [t('Core-Switch'), coreN > 1 ? ` · ${t('Stack-Mitglied {0}', i)}` : ''], cls: 'role' }, { parts: [{ k: `core${i}.hostname` }], cls: 'host' },
      { parts: [{ k: 'core.model' }], cls: 'sub', right: true }, { parts: [{ k: `core${i}.mgmt_ip` }], cls: 'mono' }] });
  });
  else els.push({ id: 'core1', type: 'node', sym: 'core', x: C0, y: Y.core, side: 'split', focus: 'core1.hostname', lines: [
    { parts: [cfg.core > 1 ? t('Core-Stack') : t('Core-Switch')], cls: 'role' }, ...range(cfg.core).map(i => ({ parts: [{ k: `core${i}.hostname` }], cls: i === 1 ? 'host' : 'host2' })),
    { parts: [cfg.core > 1 ? '2 × ' : '', { k: 'core.model' }], cls: 'sub', right: true }, ...range(cfg.core).map(i => ({ parts: [{ k: `core${i}.mgmt_ip` }], cls: 'mono' }))] });
  if (oobN) oobX.forEach((x, idx) => {
    const i = idx + 1;
    els.push({ id: `oob${i}`, type: 'node', sym: 'console', x, y: Y.oob, side: sideOf(i, oobN), focus: `oob${i}.hostname`, lines: [
      { parts: [t('Out-of-Band')], cls: 'role' }, { parts: [{ k: `oob${i}.hostname` }], cls: 'host' }, { parts: [{ k: 'oob.model' }], cls: 'sub', right: true }, { parts: [{ k: `oob${i}.mgmt_ip` }], cls: 'mono' }] });
  });
  const fwIds = range(fwN).map(i => `fw${i}`), coreIds = range(coreN).map(i => `core${i}`);
  range(cfg.isp).forEach(i => {
    if (fwIds.length === 1) els.push({ id: `l-isp${i}-fw1`, type: 'link', a: `isp${i}`, b: 'fw1', style: i === 1 ? 'primary' : 'backup' });
    else if (cfg.isp === 2) els.push({ id: `l-isp${i}-fw${i}`, type: 'link', a: `isp${i}`, b: `fw${i}`, style: i === 1 ? 'primary' : 'backup' });
    else { els.push({ id: 'l-isp1-fw1', type: 'link', a: 'isp1', b: 'fw1', style: 'primary' }); els.push({ id: 'l-isp1-fw2', type: 'link', a: 'isp1', b: 'fw2', style: 'backup' }); }
  });
  if (fwIds.length === coreIds.length) fwIds.forEach((f, i) => els.push({ id: `l-${f}-${coreIds[i]}`, type: 'link', a: f, b: coreIds[i], style: i === 0 ? 'primary' : 'backup' }));
  else if (fwIds.length === 2) fwIds.forEach((f, i) => els.push({ id: `l-${f}-core1`, type: 'link', a: f, b: 'core1', style: i === 0 ? 'primary' : 'backup' }));
  else coreIds.forEach((c, i) => els.push({ id: `l-fw1-${c}`, type: 'link', a: 'fw1', b: c, style: i === 0 ? 'primary' : 'backup' }));
  if (oobN) range(oobN).forEach(i => els.push({ id: `l-oob${i}`, type: 'link', a: coreIds[Math.min(i, coreIds.length) - 1], b: `oob${i}`, style: 'mgmt' }));
  if (l2 && fwN === 2) { els.push({ id: 'l-ha1', type: 'link', a: 'fw1', b: 'fw2', style: 'ha', label: t('HA1 · Steuerung'), lane: 0 }); els.push({ id: 'l-ha2', type: 'link', a: 'fw1', b: 'fw2', style: 'ha', label: t('HA2 · Daten'), lane: 1 }); }
  if (l2 && coreN === 2) { els.push({ id: 'l-stack', type: 'link', a: 'core1', b: 'core2', style: 'stack', label: t('Stack'), lane: 0 }); els.push({ id: 'l-dad', type: 'link', a: 'core1', b: 'core2', style: 'ha', label: t('Dual-Active-Erkennung'), lane: 1 }); }
  return els.map(e => ({ ...e, gen: true }));
}

// eigenes Element → Zeichen-Element
function userElement(it) {
  if (it.type === 'node') {
    const lines = [];
    if (it.title) lines.push({ parts: parseParts(it.title), cls: 'role' });
    if (it.name) lines.push({ parts: parseParts(it.name), cls: 'host' });
    if (it.model) lines.push({ parts: parseParts(it.model), cls: 'sub', right: true });
    if (it.ip) lines.push({ parts: parseParts(it.ip), cls: 'mono', right: !it.model });
    return { ...it, lines, side: it.side || 'right' };
  }
  return { ...it };
}

// alle Elemente: Baustein (mit Lage, Änderungen, ohne ausgeblendete) + eigene
export function elementsOf(cfg, get) {
  const hidden = new Set(cfg.hidden || []);
  const lay = cfg.layout || {};
  const over = cfg.over || {};
  const gen = blockElements(cfg, get).filter(e => !hidden.has(e.id)).map(e => ({ ...e, ...(over[e.id] || {}), ...(lay[e.id] || {}) }));
  const ids = new Set(gen.map(e => e.id));
  // Pläne aus den Geräten haben je Ansicht eigene Elemente (view); ohne view gilt ein Element in beiden
  const own = (cfg.items || []).filter(it => !it.view || it.view === (cfg.view || 'l3')).map(userElement);
  for (const e of own) ids.add(e.id);
  // Verbindungen nur, wenn beide Enden da sind
  return [...gen, ...own].filter(e => e.type !== 'link' || (ids.has(e.a) && ids.has(e.b)));
}

// ---------- Plan aus den Geräten (OPNsense, UniFi) nach dem Blueprint ----------
// Oben das Internet, darunter die WAN-Gateways (Verantwortung Provider), in der Mitte die Firewall,
// darunter der Baum der Switches nach ihren Uplinks, unten die Access Points; rechts die Netz-Übersicht.
// Die Elemente tragen feste IDs (aus MAC bzw. Name) – so bleibt beim Aktualisieren die Lage erhalten.
const gwsN = list => Math.min(4, list.length);
const keyOf = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '');
const speedTxt = mb => (!mb ? '' : mb >= 1000 ? `${mb / 1000} Gbit/s` : `${mb} Mbit/s`);
// IPv4-Helfer für die Einordnung der Gateways
const v4 = ip => { const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(String(ip || '')); return m ? m.slice(1).reduce((a, x) => a * 256 + Number(x), 0) : null; };
const inNet = (ip, n) => { const a = v4(ip), b = v4(n.network); if (a === null || b === null) return false; const sz = 2 ** (32 - n.prefix); return a >= b && a < b + sz; };
const isPrivate = ip => { const a = v4(ip); if (a === null) return false; const o = [a >>> 24, (a >>> 16) & 255]; return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] < 32) || (o[0] === 192 && o[1] === 168) || (o[0] === 100 && o[1] >= 64 && o[1] < 128) || (o[0] === 169 && o[1] === 254); };
// Netze und Gateways einordnen: WAN-Netze, interne Netze, echte Provider-Gateways, interne Router
export function classify(topo) {
  const nets = (topo.nets || []).map(n => ({ ...n }));
  const gws = (topo.gateways || []).filter(g => g.name);
  // ein Gateway ist intern, wenn seine Adresse in einem Netz liegt, das kein WAN ist (z. B. ein Docker-Host im LAN)
  const internal = g => !g.defaultgw && nets.some(n => n.role !== 'wan' && inNet(g.address, n) && (isPrivate(g.address) || n.role === 'vpn'));
  const providers = gws.filter(g => !internal(g));
  const routers = gws.filter(g => internal(g)).map(g => ({ ...g, net: nets.find(n => n.role !== 'wan' && inNet(g.address, n)) }));
  for (const n of nets) if (n.role !== 'wan' && providers.some(g => inNet(g.address, n))) n.role = 'wan';
  const lan = nets.filter(n => n.role !== 'wan').sort((x, y) => (x.role === 'vpn') - (y.role === 'vpn') || (x.vlan ?? 0) - (y.vlan ?? 0) || (v4(x.network) ?? 0) - (v4(y.network) ?? 0));
  return { providers, routers, lan, wan: nets.filter(n => n.role === 'wan') };
}
// Anzeigename eines Netzes: „lan_vlan5_dmz“ → „dmz“
const netName = n => { const s = String(n.alias || n.iface || '').replace(/^(lan|opt\d*)[_\-\s]+/i, '').replace(/(^|[_\-\s])vlan[_\-\s]?\d{1,4}(?=$|[_\-\s])/i, '').replace(/^[_\-\s]+|[_\-\s]+$/g, ''); return s || String(n.iface || ''); };
const toneOf = n => { const s = `${n.iface || ''} ${n.alias || ''}`.toLowerCase(); return n.role === 'vpn' ? 'violet' : /dmz/.test(s) ? 'red' : /(^|[_\-\s])(sec|security|cam|video|nvr)/.test(s) ? 'red' : /(iot|(^|[_\-\s])ot($|[_\-\s])|ipc|smart|home)/.test(s) ? 'yellow' : /(guest|gast)/.test(s) ? 'green' : /(mgmt|manage|infra|admin)/.test(s) ? 'grey' : 'blue'; };
export const netLine = n => `${n.vlan ? `VLAN ${n.vlan}` : t('untagged')} · ${netName(n)} · ${n.network}/${n.prefix} · GW ${n.gateway}`;

export function buildFromTopology(topo) {
  const SLOT = 16, SLOT3 = 24.5, SEG_W = 22;
  const { providers, routers, lan, wan } = classify(topo);
  const fws = topo.firewalls.length ? topo.firewalls : [];
  const uniGw = topo.devices.filter(d => d.kind === 'gateway');
  const fwNodes = fws.length ? fws.map(f => ({ id: `fw-${keyOf(f.name)}`, sym: 'firewall', title: t('Firewall'), name: f.name, model: f.model, ip: f.ip, macs: f.macs || [] }))
    : uniGw.map(g => ({ id: `fw-${keyOf(g.mac)}`, sym: 'firewall', title: t('Gateway / Firewall'), name: g.name, model: g.model, ip: g.ip, macs: [g.mac] }));
  const devs = topo.devices.filter(d => d.kind !== 'gateway' || fws.length);
  const byMac = new Map(devs.map(d => [d.mac, d]));
  // Eltern nach Uplink; ohne bekanntes Eltern-Gerät hängt ein Gerät an der Firewall
  const kids = new Map();
  const roots = [];
  for (const d of devs) {
    const up = d.uplink?.mac;
    if (up && byMac.has(up) && up !== d.mac) { if (!kids.has(up)) kids.set(up, []); kids.get(up).push(d); } else roots.push(d);
  }
  const order = (a, b) => (a.kind === 'ap') - (b.kind === 'ap') || a.name.localeCompare(b.name);
  const width = d => Math.max(1, (kids.get(d.mac) || []).reduce((n, k) => n + width(k), 0));
  roots.sort(order);
  for (const l of kids.values()) l.sort(order);
  const slots = Math.max(2, roots.reduce((n, r) => n + width(r), 0));
  // L3: Segmente in einer Reihe; ab 7 Netzen zwei Reihen, die zweite um eine halbe Spalte versetzt (Linien laufen durch die Lücken)
  const cols3 = lan.length <= 6 ? Math.max(1, lan.length) : Math.ceil((lan.length + 1) / 2);
  // jede Ansicht so schmal wie ihr Inhalt; der Kopf (Provider) muss in beide passen
  const headW = Math.max(gwsN(providers) * 30 + 30, 70);
  const W2 = Math.max(90, slots * SLOT + 24, headW), W3 = Math.max(90, cols3 * SLOT3 + 24, headW);
  let W = W2, C = Math.round(W2 / 2);
  const items = [];
  const at = (x, y, it) => items.push({ ...it, x: Math.round(x * 2) / 2, y });
  const side = x => (Math.abs(x - C) < 1 ? 'split' : x < C ? 'left' : 'right');
  // dicht gesetzt: Provider-Band nur so hoch wie das Symbol, kurze Wege zwischen den Ebenen
  const yI = 8.5, yG = 15.5, yF = 28, y0 = 41, dy = 13;
  const gws = providers.slice(0, 4);
  let gx = [], pillW = 22;
  const setAxis = () => { gx = gws.length === 1 ? [C] : gws.map((g, i) => C + (i - (gws.length - 1) / 2) * 30); pillW = Math.max(22, (gx.length ? gx[gx.length - 1] - gx[0] : 0) + 16); };
  setAxis();
  const wanOf = g => wan.find(n => inNet(g.address, n));
  // Kopf für beide Ansichten: Internet, Provider, Firewall
  const head = (pre, view) => {
    const P = id => `${pre}${id}`;
    const out = [];
    out.push({ id: P('inet'), type: 'pill', x: C - pillW / 2, y: yI, w: pillW, h: 3.5, label: t('Öffentliches Internet'), view });
    gws.forEach((g, i) => {
      const id = P(`gw-${keyOf(g.name)}`);
      const w = wanOf(g);
      out.push({ id, type: 'node', sym: 'cpe', x: Math.round(gx[i] * 2) / 2, y: yG, view, title: gws.length > 1 ? t('Provider {0}', i + 1) : t('Provider'), name: g.name,
        model: view === 'l3' && w ? `${t('Transit')} ${w.network}/${w.prefix}` : `WAN${g.iface && !/^wan$/i.test(g.iface) ? ` · ${g.iface}` : ''}`, ip: g.address, side: gws.length === 1 ? 'split' : side(gx[i]) });
      out.push({ id: P(`l-inet-gw-${keyOf(g.name)}`), type: 'link', a: P('inet'), b: id, style: 'internet', view });
    });
    const fx = fwNodes.length <= 1 ? [C] : fwNodes.map((f, i) => C + (i - (fwNodes.length - 1) / 2) * 30);
    fwNodes.forEach((f, i) => {
      out.push({ id: P(f.id), type: 'node', sym: f.sym, x: Math.round(fx[i] * 2) / 2, y: yF, view, title: view === 'l3' ? t('Firewall / Router') : f.title, name: f.name, model: f.model, ip: f.ip, side: fwNodes.length === 1 ? 'split' : side(fx[i]) });
      gws.forEach((g, j) => out.push({ id: P(`l-gw${j}-${f.id}`), type: 'link', a: P(`gw-${keyOf(g.name)}`), b: P(f.id), style: j === 0 ? 'primary' : 'backup', view }));
    });
    if (fwNodes.length === 2) out.push({ id: P('l-ha'), type: 'link', a: P(fwNodes[0].id), b: P(fwNodes[1].id), style: 'ha', label: t('HA'), lane: 0, view });
    return out;
  };
  // ---- L1/L2: Baum der Geräte
  items.push(...head('', 'l2'));
  const KIND = { switch: t('Switch'), ap: t('Access Point'), gateway: t('Gateway'), server: t('Controller'), phone: t('Telefon') };
  const SYM = { switch: 'switch', ap: 'ap', gateway: 'router', server: 'server', phone: 'phone' };
  let maxDepth = 0;
  const portLbl = up => { if (!up) return ''; const ports = up.port || up.local ? `${t('Port')} ${up.port ?? '?'} ↔ ${up.local ?? '?'}` : ''; return [ports, speedTxt(up.speed)].filter(Boolean).join(' · '); };
  const place = (d, depth, x0, parentId) => {
    const w = width(d);
    const x = x0 + (w * SLOT) / 2;
    const id = `d-${keyOf(d.mac)}`;
    const children = kids.get(d.mac) || [];
    const isCore = depth === 0 && d.kind === 'switch' && children.some(k => k.kind === 'switch');
    maxDepth = Math.max(maxDepth, depth);
    at(x, y0 + depth * dy, { id, type: 'node', view: 'l2', sym: isCore ? 'core' : SYM[d.kind] || 'switch', title: `${isCore ? t('Core-Switch') : KIND[d.kind] || t('Gerät')}${d.state === 'offline' ? ` · ${t('offline')}` : ''}`,
      name: d.name, model: d.model, ip: d.ip, side: side(x), key: d.mac });
    // Beschriftung von oben nach unten: Port am übergeordneten Gerät ↔ Port an diesem Gerät · Geschwindigkeit
    items.push({ id: `l-${id}`, type: 'link', view: 'l2', a: parentId, b: id, style: d.uplink?.wireless ? 'wifi' : 'primary', label: portLbl(d.uplink) });
    let cx = x0;
    for (const k of children) { place(k, depth + 1, cx, id); cx += width(k) * SLOT; }
  };
  let cx = C - (slots * SLOT) / 2;
  const fwId = fwNodes[0]?.id;
  for (const r of roots) { place(r, 0, cx, fwId || 'inet'); cx += width(r) * SLOT; }
  const lines2 = lan.slice(0, 30).map(netLine);
  const boxW = Math.min(W - 8, Math.max(44, Math.max(0, ...lines2.map(l => l.length)) * 0.5 + 4));
  const yBox = y0 + maxDepth * dy + ICON + 6;
  const bottom = (lines2.length ? yBox + 3.4 + lines2.length * 1.25 : y0 + maxDepth * dy + ICON + 4) + 2.5;
  items.unshift({ id: 'fr-prov', type: 'frame', style: 'resp', view: 'l2', x: 2, y: 13.5, w: W - 4, h: 9.5, label: t('Verantwortung: Provider') },
    { id: 'fr-site', type: 'frame', style: 'resp', view: 'l2', x: 2, y: 25, w: W - 4, h: Math.max(20, bottom - 25), label: `${t('Verantwortung: Standort')} · {site.name}` });
  // Netz-Übersicht (nur interne Netze) als Infokasten
  if (lines2.length) items.push({ id: 'nets', type: 'frame', style: 'info', view: 'l2', x: Math.round((C - boxW / 2) * 2) / 2, y: yBox, w: Math.round(boxW * 2) / 2, h: 3.4 + lines2.length * 1.25, label: t('Netze (IP-Übersicht)'), body: lines2.join('\n') });
  // ---- L3: Firewall routet die Segmente; interne Router hängen unter ihrem Segment
  W = W3; C = Math.round(W3 / 2); setAxis();
  items.push(...head('l3-', 'l3'));
  const yS1 = 38, SEG_H = 6.2, yS2 = yS1 + SEG_H + 3.5;
  const rows = lan.length <= 6 ? 1 : 2;
  const x0 = C - (cols3 * SLOT3) / 2 + SLOT3 / 2;
  const segAt = i => (i < cols3 ? { x: x0 + i * SLOT3, y: yS1 } : { x: x0 + (i - cols3) * SLOT3 + SLOT3 / 2, y: yS2 });
  const trunk = yF + ICON + 2.5;
  const segId = n => `l3-net-${keyOf(`${n.network}-${n.prefix}`)}`;
  lan.forEach((n, i) => {
    const p = segAt(i);
    const id = segId(n);
    items.push({ id, type: 'pill', seg: true, tone: toneOf(n), view: 'l3', x: Math.round((p.x - SEG_W / 2) * 2) / 2, y: p.y, w: SEG_W, h: SEG_H,
      label: `${n.vlan ? `VLAN ${n.vlan}` : t('untagged')} · ${netName(n)}`, body: `${n.network}/${n.prefix}\nGW ${n.gateway} · ${n.iface}` });
    if (fwId) items.push({ id: `l3-l-${id}`, type: 'link', view: 'l3', a: `l3-${fwId}`, b: id, style: n.role === 'vpn' ? 'vpn' : 'primary', trunk: true, ym: trunk });
  });
  // interne Router (Gateways im eigenen Netz) unter dem Segment
  const yR = (rows === 2 ? yS2 : yS1) + SEG_H + 4.5;
  const perNet = new Map();
  for (const r of routers) { const k = r.net ? segId(r.net) : ''; if (!perNet.has(k)) perNet.set(k, []); perNet.get(k).push(r); }
  let maxR = 0;
  for (const [sid, list] of perNet) {
    const segIt = items.find(x => x.id === sid);
    if (!segIt) continue;
    const sx = segIt.x + SEG_W / 2;
    list.forEach((r, j) => {
      const id = `l3-rt-${keyOf(r.name)}`;
      const x = sx + (j - (list.length - 1) / 2) * 13;
      at(x, yR, { id, type: 'node', view: 'l3', sym: 'router', title: t('Router im Netz'), name: r.name, model: t('Gateway für weitere Netze'), ip: r.address, side: 'below' });
      items.push({ id: `l3-l-${id}`, type: 'link', view: 'l3', a: sid, b: id, style: 'primary' });
      maxR = 1;
    });
  }
  const bottom3 = (maxR ? yR + ICON + 5.5 : (rows === 2 ? yS2 : yS1) + SEG_H) + 2;
  items.unshift({ id: 'l3-fr-prov', type: 'frame', style: 'resp', view: 'l3', x: 2, y: 13.5, w: W - 4, h: 9.5, label: t('Verantwortung: Provider') },
    { id: 'l3-fr-site', type: 'frame', style: 'resp', view: 'l3', x: 2, y: 25, w: W - 4, h: Math.max(20, bottom3 - 25), label: `${t('Verantwortung: Standort')} · {site.name}` });
  return { items: items.map(i => ({ ...i, auto: true })), axis: Math.round(W2 / 2), axis3: C };
}
// Aktualisieren: Texte der automatisch erzeugten Elemente erneuern, neue Geräte ergänzen, fehlende markieren – Lage bleibt
export function mergeTopology(cur, fresh) {
  const old = new Map((cur || []).map(i => [i.id, i]));
  const freshIds = new Set(fresh.map(i => i.id));
  const out = [];
  let added = 0, gone = 0, updated = 0;
  for (const f of fresh) {
    const o = old.get(f.id);
    if (!o) { out.push(f); added++; continue; }
    const next = { ...o, gone: false };
    for (const k of ['title', 'name', 'model', 'ip', 'body', 'label', 'style']) if (o.type === f.type && f[k] !== undefined && o.locked?.[k] !== true && o[k] !== f[k]) { next[k] = f[k]; updated++; }
    for (const k of ['view', 'seg', 'tone', 'trunk']) if (f[k] !== undefined) next[k] = f[k];
    if (f.type === 'frame' && f.id === 'nets') next.h = Math.max(o.h, f.h);
    out.push(next);
  }
  for (const o of cur || []) {
    if (freshIds.has(o.id)) continue;
    // Provider und Netze ergeben sich jedes Mal neu aus der Firewall – was dort fehlt, fällt weg
    if (o.auto && (/^(l3-)?gw-/.test(o.id) || /^l3-(net|rt)-/.test(o.id))) continue;
    if (o.auto && o.type === 'node') { out.push({ ...o, gone: true }); if (!o.gone) gone++; } else if (!o.auto || o.type !== 'link') out.push(o);
  }
  return { items: out, added, gone, updated };
}

// ---------- Zeichnen ----------
export function draw(cfg, get, meta = {}) {
  const u = v => +(v * G).toFixed(1);
  const P = THEMES[meta.theme] || THEMES.dark;
  const els = elementsOf(cfg, get);
  const byId = new Map(els.map(e => [e.id, e]));
  const sel = meta.sel || new Set();
  const missing = new Set();
  const usedLines = new Set();
  const usedSyms = new Set();
  const optional = new Set(fieldsOf(cfg).flatMap(g => g.items.filter(i => !i.req).map(i => i.k)));
  const back = [], linksOut = [], front = [], over = [];
  const seg = p => {
    if (typeof p === 'string') return esc(p);
    const r = get(p.k);
    if (r.text) return `<tspan data-ph="${esc(p.k)}">${esc(r.text)}</tspan>`;
    if (!optional.has(p.k)) missing.add(p.k);
    return `<tspan class="ph" data-ph="${esc(p.k)}">‹${esc(p.k)}›</tspan>`;
  };
  const text = (arr, x, y, parts, cls = '', anchor = 'start') => arr.push(`<text x="${u(x)}" y="${u(y)}" class="${cls}" text-anchor="${anchor}">${parts.map(seg).join('')}</text>`);
  const tlen = (parts, size = 10) => parts.reduce((n, p) => n + (typeof p === 'string' ? p.length : (get(p.k).text || `‹${p.k}›`).length), 0) * size * 0.056; // in Rastereinheiten
  const LH = 1.3;
  let maxX = cfg.module === 'none' ? 60 : MIN_W - 2, maxY = 30;
  const grow = (x, y) => { maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); };

  // Rahmen, Zonen, Infokästen (ganz hinten)
  for (const e of els.filter(x => x.type === 'frame')) {
    grow(e.x + e.w, e.y + e.h);
    const col = ZONE_COLORS[e.color] || null;
    if (e.style === 'zone') back.push(`<rect data-id="${e.id}" x="${u(e.x)}" y="${u(e.y)}" width="${u(e.w)}" height="${u(e.h)}" rx="${u(0.6)}" fill="${col || P.frame}" fill-opacity=".09" stroke="${col || P.frame}" stroke-opacity=".7" stroke-width=".9" class="hit"/>`);
    else if (e.style === 'info') back.push(`<rect data-id="${e.id}" x="${u(e.x)}" y="${u(e.y)}" width="${u(e.w)}" height="${u(e.h)}" rx="${u(0.6)}" fill="${P.info}" stroke="${col || P.infoS}" stroke-width=".8" class="hit"/>`);
    else back.push(`<rect data-id="${e.id}" x="${u(e.x)}" y="${u(e.y)}" width="${u(e.w)}" height="${u(e.h)}" rx="${u(0.6)}" fill="transparent" stroke="${col || P.frame}" stroke-width=".8" stroke-dasharray="5 4" class="hit"/>`);
    if (e.label) text(back, e.x + 1, e.y + 1.5, parseParts(e.label), e.style === 'info' ? 'info-t' : 'frame-l');
    if (e.style === 'info' && e.body) String(e.body).split('\n').slice(0, 40).forEach((ln, i) => text(back, e.x + 1, e.y + 3.1 + i * 1.25, parseParts(ln), 'info-b'));
    if (sel.has(e.id)) over.push(`<rect x="${u(e.x) - 3}" y="${u(e.y) - 3}" width="${u(e.w) + 6}" height="${u(e.h) + 6}" rx="4" class="selbox"/><rect data-handle="${e.id}" x="${u(e.x + e.w) - 5}" y="${u(e.y + e.h) - 5}" width="10" height="10" rx="2" class="handle"/>`);
  }
  // Internet-Feld: spannt sich über die angeschlossenen Geräte, solange es nicht von Hand gesetzt ist
  for (const e of els.filter(x => x.type === 'pill' && x.gen && !(cfg.layout || {})[x.id]?.w)) {
    const xs = els.filter(l => l.type === 'link' && (l.a === e.id || l.b === e.id)).map(l => byId.get(l.a === e.id ? l.b : l.a)).filter(n => n?.type === 'node').map(n => n.x);
    if (xs.length) { const a = Math.min(...xs), b = Math.max(...xs); const w = Math.max(22, b - a + 14); e.x = (a + b) / 2 - w / 2; e.w = w; }
  }
  for (const e of els.filter(x => x.type === 'pill' && x.seg)) {
    // Netz-Segment (L3): Kasten mit Farbleiste, Kopfzeile und Adressen
    grow(e.x + e.w, e.y + e.h);
    const col = ZONE_COLORS[e.tone] || ZONE_COLORS.blue;
    front.push(`<g data-id="${e.id}" class="hit${e.gone ? ' gone-n' : ''}"><rect x="${u(e.x)}" y="${u(e.y)}" width="${u(e.w)}" height="${u(e.h)}" rx="${u(0.5)}" class="seg" stroke="${col}" stroke-opacity=".55"/>`
      + `<rect x="${u(e.x)}" y="${u(e.y)}" width="${u(e.w)}" height="${u(0.35)}" fill="${col}" rx="${u(0.2)}"/></g>`);
    text(front, e.x + e.w / 2, e.y + 1.75, parseParts(e.label), 'seg-t', 'middle');
    String(e.body || '').split('\n').slice(0, 3).forEach((ln, i) => text(front, e.x + e.w / 2, e.y + 3.25 + i * 1.2, parseParts(ln), i === 0 ? 'mono' : 'seg-b', 'middle'));
    if (sel.has(e.id)) over.push(`<rect x="${u(e.x) - 3}" y="${u(e.y) - 3}" width="${u(e.w) + 6}" height="${u(e.h) + 6}" rx="4" class="selbox"/><rect data-handle="${e.id}" x="${u(e.x + e.w) - 5}" y="${u(e.y + e.h) - 5}" width="10" height="10" rx="2" class="handle"/>`);
  }
  for (const e of els.filter(x => x.type === 'pill' && !x.seg)) {
    grow(e.x + e.w, e.y + e.h);
    front.push(`<g data-id="${e.id}" class="hit"><rect x="${u(e.x)}" y="${u(e.y)}" width="${u(e.w)}" height="${u(e.h)}" rx="${u(0.9)}" class="pill"/></g>`);
    text(front, e.x + e.w / 2, e.y + e.h / 2 + 0.38, parseParts(e.label), 'pill-t', 'middle');
    if (sel.has(e.id)) over.push(`<rect x="${u(e.x) - 3}" y="${u(e.y) - 3}" width="${u(e.w) + 6}" height="${u(e.h) + 6}" rx="6" class="selbox"/><rect data-handle="${e.id}" x="${u(e.x + e.w) - 5}" y="${u(e.y + e.h) - 5}" width="10" height="10" rx="2" class="handle"/>`);
  }
  // Knoten
  for (const e of els.filter(x => x.type === 'node')) {
    const sym = SYMBOLS[e.sym] ? e.sym : 'server';
    usedSyms.add(sym);
    front.push(`<g data-id="${e.id}" class="dg-node hit${e.gone ? ' gone-n' : ''}" transform="translate(${u(e.x - ICON / 2)},${u(e.y)})"><g transform="scale(${(ICON * G / 64).toFixed(4)})">${SYMBOLS[sym].svg()}</g></g>`);
    const all = e.lines || [];
    const cut = e.side === 'split' ? (() => { const i = all.findIndex((l, j) => j > 0 && l.right); return i < 0 ? Math.ceil(all.length / 2) : i; })() : -1;
    const groups = e.side === 'split' ? [['left', all.slice(0, cut)], ['right', all.slice(cut)]] : [[e.side || 'right', all]];
    let ext = { l: e.x - ICON / 2, r: e.x + ICON / 2, b: e.y + ICON };
    for (const [sd, ls] of groups) {
      if (sd === 'below') {
        let ly = e.y + ICON + 1.4;
        ls.forEach(ln => { text(front, e.x, ly, ln.parts, ln.cls || '', 'middle'); const w = tlen(ln.parts) / 2; ext = { l: Math.min(ext.l, e.x - w), r: Math.max(ext.r, e.x + w), b: Math.max(ext.b, ly + 0.4) }; ly += LH; });
        continue;
      }
      const lx = sd === 'left' ? e.x - ICON / 2 - 1 : e.x + ICON / 2 + 1;
      let ly = e.y + 1;
      ls.forEach(ln => {
        text(front, lx, ly, ln.parts, ln.cls || '', sd === 'left' ? 'end' : 'start');
        const w = tlen(ln.parts);
        if (sd === 'left') ext.l = Math.min(ext.l, lx - w); else ext.r = Math.max(ext.r, lx + w);
        ext.b = Math.max(ext.b, ly + 0.4);
        ly += LH;
      });
    }
    grow(ext.r, ext.b);
    e._ext = ext;
    // Live: Zustand der Probe-Tests, die dieses Gerät prüfen (Punkt oben rechts am Symbol)
    const lv = meta.live?.get(e.id);
    if (lv) front.push(`<circle cx="${u(e.x + ICON / 2) - 1}" cy="${u(e.y) + 1}" r="4.2" class="live ${lv}"><title>${esc(meta.liveText?.get(e.id) || '')}</title></circle>`);
    if (e.gone) front.push(`<text x="${u(e.x)}" y="${u(e.y + ICON) + 9}" class="gone" text-anchor="middle">${esc(t('nicht mehr gefunden'))}</text>`);
    if (sel.has(e.id)) over.push(`<rect x="${u(e.x - ICON / 2) - 4}" y="${u(e.y) - 4}" width="${u(ICON) + 8}" height="${u(ICON) + 8}" rx="8" class="selbox"/>`);
  }
  // Verbindungen
  const anchor = id => byId.get(id);
  const links = els.filter(x => x.type === 'link');
  const vert = links.filter(l => { const A = anchor(l.a), B = anchor(l.b); return A.type === 'pill' || B.type === 'pill' || Math.abs(A.y - B.y) >= 1; });
  const outBy = {}, inBy = {};
  for (const l of vert) {
    let A = anchor(l.a), B = anchor(l.b);
    if (B.y < A.y && B.type !== 'pill') [A, B] = [B, A];
    l._top = A; l._bot = B;
    if (A.type !== 'pill') (outBy[A.id] ||= []).push(l);
    (inBy[B.id] ||= []).push(l);
  }
  // Anschlüsse über die Symbolbreite verteilen – nie breiter als das Symbol; Stammleitungen (trunk) gehen gemeinsam aus der Mitte
  // gleiche Gegenstelle: nebeneinander, Reihenfolge nach ID, damit beide Enden gleich sortiert sind
  const pairKey = l => [l.a, l.b].sort().join('|');
  const spread = (list, key, other) => {
    const own = list.filter(l => !l.trunk);
    for (const l of list) if (l.trunk) l[key] = 0;
    const n = own.length + (list.some(l => l.trunk) ? 1 : 0);
    own.sort((p, q) => p[other].x - q[other].x || pairKey(p).localeCompare(pairKey(q)) || String(p.id).localeCompare(String(q.id)));
    const step = n > 1 ? Math.min(1.2, (ICON - 1.4) / (n - 1)) : 0;
    const slots = list.some(l => l.trunk) ? [...own.filter(l => l[other].x < (list.find(t => t.trunk)?.[other].x ?? 0)), { trunk: 1 }, ...own.filter(l => l[other].x >= (list.find(t => t.trunk)?.[other].x ?? 0))] : own;
    slots.forEach((l, i) => { if (!l.trunk) l[key] = (i - (slots.length - 1) / 2) * step; });
  };
  Object.values(outBy).forEach(list => spread(list, 'dx1', '_bot'));
  Object.values(inBy).forEach(list => spread(list, 'dx2', '_top'));
  // Mehrfachverbindungen zwischen denselben Geräten: Rang je Paar (für versetzte Knicke und Beschriftungen)
  const pairs = {};
  for (const l of vert) (pairs[pairKey(l)] ||= []).push(l);
  for (const list of Object.values(pairs)) { list.sort((p, q) => (p.dx1 || 0) - (q.dx1 || 0)); list.forEach((l, i) => { l._rank = i - (list.length - 1) / 2; l._pn = list.length; l._pi = i; }); const lx = Math.max(...list.map(q => q._bot.x + (q.dx2 || 0))) + 0.7; list.forEach(l => { l._lx = lx; }); }
  const linkPath = (l, d, labelAt) => {
    usedLines.add(l.style);
    linksOut.push(`<path d="${d}" class="ln ln-${l.style}"/>`, `<path d="${d}" data-id="${l.id}" class="ln-hit"/>`);
    if (sel.has(l.id)) over.unshift(`<path d="${d}" class="selln"/>`);
    if (l.label && labelAt) text(linksOut, labelAt[0], labelAt[1], parseParts(l.label), 'lnlabel', labelAt[2] || 'middle');
  };
  for (const l of vert) {
    const A = l._top, B = l._bot;
    // Segment/Feld unten: Anschluss oben in der Mitte; Feld oben: senkrecht über dem Gerät
    const x2 = B.type === 'pill' ? (A.type === 'pill' ? B.x + B.w / 2 : B.x + B.w / 2) : B.x + (l.dx2 || 0), y2 = B.y;
    const x1 = A.type === 'pill' ? (B.type === 'pill' ? A.x + A.w / 2 : x2) : A.x + (l.dx1 || 0), y1 = A.type === 'pill' ? A.y + A.h : A.y + ICON;
    const sgn = x2 >= x1 ? -1 : 1;
    const ym = Math.min(y2 - 1, Math.max(y1 + 1, (l.ym ?? Math.round((y1 + y2) / 2)) + (l._pn > 1 && l.ym === undefined ? sgn * l._rank * 0.9 : 0)));
    const r = 0.7;
    let d;
    if (Math.abs(x1 - x2) < 0.01) d = `M${u(x1)},${u(y1)} V${u(y2)}`;
    else { const s = x2 > x1 ? 1 : -1; d = `M${u(x1)},${u(y1)} V${u(ym - r)} Q${u(x1)},${u(ym)} ${u(x1 + s * r)},${u(ym)} H${u(x2 - s * r)} Q${u(x2)},${u(ym)} ${u(x2)},${u(ym + r)} V${u(y2)}`; }
    // Beschriftung: bei Mehrfachverbindungen untereinander, damit nichts übereinanderliegt
    linkPath(l, d, l._pn > 1 ? [l._lx, (ym + y2) / 2 + 0.3 + (l._pi - (l._pn - 1) / 2) * 1.4, 'start'] : [x2 + 0.6, (ym + y2) / 2 + 0.3, 'start']);
    // Knick verschieben: Griff in der Mitte des waagrechten Stücks
    if (sel.has(l.id) && sel.size === 1 && Math.abs(x1 - x2) >= 0.01) over.push(`<rect data-bend="${l.id}" x="${u((x1 + x2) / 2) - 5}" y="${u(ym) - 5}" width="10" height="10" rx="5" class="handle"/>`);
  }
  // waagrecht (gleiche Ebene): Spuren übereinander
  // je Gerät belegte Spuren: feste Spuren (Baustein) zuerst, weitere Verbindungen bekommen die nächste freie
  const used = {};
  const horiz = links.filter(x => !vert.includes(x));
  const take = (id, n) => (used[id] ||= new Set()).add(n);
  for (const l of horiz) if (l.lane !== undefined) { take(l.a, l.lane); take(l.b, l.lane); }
  for (const l of horiz) {
    let A = anchor(l.a), B = anchor(l.b);
    if (B.x < A.x) [A, B] = [B, A];
    let lane = l.lane;
    if (lane === undefined) { lane = 0; while (used[A.id]?.has(lane) || used[B.id]?.has(lane)) lane++; take(A.id, lane); take(B.id, lane); }
    const y = A.y + 1.6 + lane * 1.9;
    const x1 = A.x + ICON / 2, x2 = B.x - ICON / 2;
    linkPath(l, `M${u(x1)},${u(y)} H${u(x2)}`, [(x1 + x2) / 2, y - 0.4, 'middle']);
  }
  // Texte
  for (const e of els.filter(x => x.type === 'text')) {
    const size = e.size === 'l' ? 'txt-l' : e.size === 's' ? 'txt-s' : 'txt-m';
    const lines = String(e.text || '').split('\n');
    const lhh = e.size === 'l' ? 1.8 : e.size === 's' ? 1.15 : 1.35;
    const anchorT = e.align === 'center' ? 'middle' : e.align === 'right' ? 'end' : 'start';
    let w = 0;
    lines.forEach((ln, i) => { text(front, e.x, e.y + 1 + i * lhh, parseParts(ln), `${size}${e.bold ? ' b' : ''}`, anchorT); w = Math.max(w, tlen(parseParts(ln), e.size === 'l' ? 14 : e.size === 's' ? 8.5 : 10)); });
    const x0 = anchorT === 'middle' ? e.x - w / 2 : anchorT === 'end' ? e.x - w : e.x;
    const h0 = lines.length * lhh + 0.2;
    front.push(`<rect data-id="${e.id}" x="${u(x0) - 3}" y="${u(e.y) - 2}" width="${u(w) + 6}" height="${u(h0) + 4}" fill="transparent" class="hit"/>`);
    grow(x0 + w, e.y + h0);
    if (sel.has(e.id)) over.push(`<rect x="${u(x0) - 4}" y="${u(e.y) - 3}" width="${u(w) + 8}" height="${u(h0) + 6}" rx="3" class="selbox"/>`);
  }

  // Kopf
  const head = [];
  text(head, 3, 4, [meta.name || t('Diagramm')], 'title');
  text(head, 3, 5.6, [t('Standort'), ': ', { k: 'site.name' }, ' (', { k: 'site.code' }, ')'], 'meta');
  text(head, 3, 7, [cfg.view === 'l2' ? t('Ansicht: Geräte (L1/L2)') : t('Ansicht: Logisch (L3)'), meta.stamp ? ` · ${meta.stamp}` : ''], 'meta');

  // Legende unter dem Inhalt
  const W = Math.ceil(maxX + 2);
  const ly = Math.ceil(maxY + 2);
  const lineKeys = Object.keys(LINES).filter(k => usedLines.has(k));
  const syms = Object.keys(SYMBOLS).filter(k => usedSyms.has(k));
  // Symbolspalten nach der verfügbaren Breite (schmale Pläne: weniger Spalten, mehr Zeilen)
  const colW = 24, symX = Math.min(46, Math.max(30, W * 0.42));
  const symCols = Math.max(1, Math.min(3, Math.floor((W - symX - 2) / colW)));
  const rows = Math.max(lineKeys.length, Math.ceil(syms.length / symCols));
  const lh = 2.2 + rows * 1.5 + 0.6;
  const leg = [`<rect x="${u(2)}" y="${u(ly)}" width="${u(W - 4)}" height="${u(lh)}" rx="${u(0.6)}" class="legend"/>`];
  text(leg, 3, ly + 1.4, [t('Legende')], 'frame-l');
  lineKeys.forEach((k, i) => { const y = ly + 2.9 + i * 1.5; leg.push(`<path d="M${u(3.2)},${u(y - 0.3)} H${u(8.2)}" class="ln ln-${k}"/>`); text(leg, 9.2, y, [t(LINES[k].label)], 'leg'); });
  syms.forEach((k, i) => {
    const cx = symX + (i % symCols) * colW, y = ly + 2 + Math.floor(i / symCols) * 1.5;
    leg.push(`<g transform="translate(${u(cx)},${u(y)}) scale(${(1.2 * G / 64).toFixed(4)})">${SYMBOLS[k].svg()}</g>`);
    text(leg, cx + 1.7, y + 0.95, [t(SYMBOL_NAMES[k])], 'leg');
  });
  const H0 = ly + lh + 2;
  // Blattformat: Zeichenfläche auf das Seitenverhältnis von A4/A3/A2 erweitern, Inhalt mittig
  const pg = pageOf(cfg);
  if (pg.orient === 'auto') pg.orient = W >= H0 ? 'landscape' : 'portrait';
  let W1 = W, H = H0, ox = 0, oy = 0;
  if (pg.fmt !== 'free') {
    const r = pg.orient === 'portrait' ? 1 / Math.SQRT2 : Math.SQRT2;
    if (W / H0 < r) { W1 = H0 * r; ox = (W1 - W) / 2; } else { H = W / r; oy = (H - H0) / 2; }
  }
  const css = `
    text{font-family:Inter,"Segoe UI",Arial,sans-serif;font-size:10px;fill:${P.text}}
    .title{font-size:14px;font-weight:700;fill:${P.title}}.meta{font-size:9px;fill:${P.meta}}
    .role{font-size:9.5px;fill:${P.role};font-weight:600}.role.isp{fill:${P.isp}}
    .host{font-weight:700;font-size:10px}.host2{font-weight:600;fill:${P.host2}}.sub{fill:${P.sub};font-size:9.5px}.mono{font-family:"JetBrains Mono",Consolas,monospace;font-size:9px;fill:${P.mono}}
    .ph{fill:${P.ph};font-style:italic;font-weight:600}
    .frame-l{font-size:9px;fill:${P.frameL};letter-spacing:.04em}.frame-l,.lnlabel{paint-order:stroke;stroke:${P.bg};stroke-width:4px;stroke-linejoin:round}
    .info-t{font-size:9.5px;font-weight:700;fill:${P.title}}.info-b{font-size:9px;fill:${P.sub}}
    .legend{fill:${P.legend};stroke:${P.legendS};stroke-width:.7}.leg{font-size:9px;fill:${P.mono}}
    .seg{fill:${P.info};stroke-width:.8}.seg-t{font-weight:700;font-size:9.5px;fill:${P.title}}.seg-b{font-size:8.5px;fill:${P.sub}}
    .pill{fill:${P.pill};stroke:${P.pillS};stroke-width:.8}.pill-t{font-weight:700;fill:${P.pillT};font-size:10.5px}
    .lnlabel{font-size:8.5px;fill:${P.lnl}}
    .txt-s{font-size:8.5px}.txt-m{font-size:10px}.txt-l{font-size:14px}.b{font-weight:700}
    .ln{fill:none;shape-rendering:geometricPrecision}${Object.entries(LINES).map(([k, v]) => `.ln-${k}{stroke:${P[v.c]};stroke-width:${v.width};${v.dash ? `stroke-dasharray:${v.dash};` : ''}stroke-linecap:round}`).join('')}
    .ln-hit{fill:none;stroke:transparent;stroke-width:9}
    .selbox{fill:none;stroke:${P.sel};stroke-width:1.2;stroke-dasharray:4 3}.selln{fill:none;stroke:${P.sel};stroke-width:5;stroke-opacity:.35;stroke-linecap:round}
    .handle{fill:${P.sel};stroke:${P.bg};stroke-width:1.5}
    .gridpt{fill:${P.frame};fill-opacity:.55}
    .guide{stroke:${P.sel};stroke-width:.8;stroke-dasharray:3 3}.band{fill:${P.sel};fill-opacity:.06;stroke:${P.sel};stroke-width:.8;stroke-dasharray:3 2}
    .live{stroke:${P.bg};stroke-width:1.5}.live.ok{fill:#7fb08a}.live.warn{fill:#c4a66c}.live.bad{fill:#c27a72}.live.none{fill:#7e8893}
    .gone-n{opacity:.4}.gone{font-size:8px;fill:${P.ph};font-style:italic}`;
  // Raster beim Bearbeiten
  const grid = meta.grid ? `<pattern id="dg-grid" width="${G}" height="${G}" patternUnits="userSpaceOnUse"><circle cx="0.5" cy="0.5" r="0.6" class="gridpt"/></pattern><rect x="0" y="0" width="${u(W)}" height="${u(H0)}" fill="url(#dg-grid)"/>` : '';
  for (const g of meta.guides || []) over.push(g.x !== undefined ? `<path d="M${u(g.x)},0 V${u(H0)}" class="guide"/>` : `<path d="M0,${u(g.y)} H${u(W)}" class="guide"/>`);
  if (meta.band) { const b = meta.band; over.push(`<rect x="${u(Math.min(b.x1, b.x2))}" y="${u(Math.min(b.y1, b.y2))}" width="${u(Math.abs(b.x2 - b.x1))}" height="${u(Math.abs(b.y2 - b.y1))}" class="band"/>`); }
  // auf dem Bildschirm (dunkel) halb durchsichtig schwarz, damit der Hintergrund durchschimmert; Export und Druck deckend
  const bgFill = meta.glass && meta.theme !== 'light' ? 'rgba(0,0,0,0.55)' : P.bg;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" class="dgsvg" viewBox="${u(-ox)} ${u(-oy)} ${u(W1)} ${u(H)}" width="${u(W1)}" height="${u(H)}"><defs>${SYMBOL_DEFS}</defs><style>${scopeCss(css, 'dgsvg')}</style>`
    + `<rect x="${u(-ox)}" y="${u(-oy)}" width="${u(W1)}" height="${u(H)}" fill="${bgFill}" data-bg="1"/>${grid}${back.join('')}${linksOut.join('')}${front.join('')}${head.join('')}${leg.join('')}${over.join('')}</svg>`;
  // kleinste Schrift (8,5 px) auf dem Papier in pt – Hinweis, wenn das Blatt zu klein ist
  // je Format: Blatt (abzüglich 10 mm Rand) passt die Zeichenfläche ein
  const ptOf = f => { const [a, b] = PAGES[f]; const [pw, ph] = pg.orient === 'portrait' ? [b, a] : [a, b]; return 8.5 * Math.min((pw - 20) / u(W1), (ph - 20) / u(H)) * 2.835; };
  const ptBy = Object.fromEntries(Object.keys(PAGES).map(f => [f, ptOf(f)]));
  return { svg, missing: [...missing], width: u(W1), height: u(H), els, minPt: ptBy[pg.fmt === 'free' ? 'A3' : pg.fmt], ptBy, page: pg };
}

// ---------- Oberfläche ----------
export function createDiagramUI(ctx) {
  const { h, api, toast, openModal, confirmDialog, icon, API, footer, field, input, selectEl, visibleTenant } = ctx;
  const model = () => ctx.model();
  const KEY = 'leitstand.ipam.diagram';
  let list = null, cur = null, root = null, saving = false, saveTimer = null, status = '';
  let zoom = 'fit';
  // Seitenleiste links (wie die Explorer-Bäume), ein- und ausblendbar
  const SIDE_KEY = 'leitstand.ipam.diagram.side';
  let sideOn = (() => { try { return localStorage.getItem(SIDE_KEY) !== 'off'; } catch { return true; } })();
  const THEME_KEY = 'leitstand.ipam.diagram.theme';
  let theme = (() => { try { return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; } })();
  const els = {};
  // Bearbeiten
  let sel = new Set();
  let tool = 'select'; // select | link
  let linkFrom = null;
  let showGrid = true;
  let hist = [], fut = [];
  let drag = null;
  let lastRender = null;
  let guides = [];
  let band = null;
  let liveOn = false, live = null, liveText = null, liveTimer = null;
  const CLIP = 'leitstand.ipam.diagram.clip';

  const locOf = d => (d?.location_id ? model().locations.get(d.location_id) : null);
  const cfgOf = d => ({ ...DEFAULT_CONFIG, ...(d?.config || {}) });
  const getter = d => resolver(cfgOf(d), d.vals, { location: locOf(d), addrs: [...model().addrs.values()] });
  const stamp = () => new Date().toLocaleDateString(locale(), { dateStyle: 'medium' });
  const setTheme = v => { theme = v; try { localStorage.setItem(THEME_KEY, v); } catch { /* egal */ } paint(); };

  async function load() {
    const r = await api('GET', `${API}/diagrams`);
    list = r.diagrams.filter(d => visibleTenant(d.tenant_id ?? null));
    let id = null; try { id = Number(localStorage.getItem(KEY)); } catch { /* egal */ }
    cur = list.find(d => d.id === id) || list[0] || null;
  }
  const remember = () => { try { localStorage.setItem(KEY, String(cur?.id || '')); } catch { /* egal */ } };

  function queueSave() {
    status = t('Ungespeichert …'); paintStatus();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 700);
  }
  async function saveNow() {
    clearTimeout(saveTimer); saveTimer = null;
    if (!cur) return;
    saving = true; status = t('Speichert …'); paintStatus();
    try {
      const r = await api('PUT', `${API}/diagrams/${cur.id}`, { name: cur.name, location_id: cur.location_id, config: cur.config, vals: cur.vals });
      Object.assign(cur, { updated_at: r.updated_at, tenant_id: r.tenant_id });
      status = t('Gespeichert');
    } catch (e) { status = t('Nicht gespeichert'); toast(e.message || String(e), 'error'); }
    saving = false; paintStatus();
  }
  const paintStatus = () => { if (els.status) els.status.textContent = status; };

  // Änderung am Aufbau: Zustand vorher merken (Rückgängig), speichern, neu zeichnen
  const snap = () => JSON.stringify({ config: cur.config, vals: cur.vals });
  function change(fn, { side = true } = {}) {
    hist.push(snap()); if (hist.length > 150) hist.shift(); fut = [];
    cur.config = { ...cfgOf(cur) };
    const before = new Set((cur.config.items || []).map(i => i.id));
    fn(cur.config);
    if (cur.config.synced_at && cur.config.items) cur.config.items = cur.config.items.map(i => (before.has(i.id) || i.view ? i : { ...i, view: cur.config.view || 'l3' }));
    queueSave(); paintCanvas(); if (side) paintSide(); paintTools();
  }
  function undo() { if (!hist.length) return; fut.push(snap()); const s = JSON.parse(hist.pop()); cur.config = s.config; cur.vals = s.vals; queueSave(); paintCanvas(); sel = new Set([...sel].filter(id => elById(id))); paintSide(); paintCanvas(); paintTools(); }
  function redo() { if (!fut.length) return; hist.push(snap()); const s = JSON.parse(fut.pop()); cur.config = s.config; cur.vals = s.vals; queueSave(); paintSide(); paintCanvas(); paintTools(); }
  const setCfg = patch => change(c => Object.assign(c, patch));
  const setVal = (k, v) => { cur.vals = { ...(cur.vals || {}) }; if (v) cur.vals[k] = v; else delete cur.vals[k]; queueSave(); paintCanvas(); paintCheck(); };
  const elById = id => lastRender?.els.find(e => e.id === id) || null;
  const isOwn = id => (cfgOf(cur).items || []).some(it => it.id === id);

  // ---- Zeichenfläche
  function paintCanvas() {
    if (!els.paper || !cur) return;
    const r = draw(cfgOf(cur), getter(cur), { name: cur.name, stamp: stamp(), theme, glass: true, sel, grid: showGrid, guides, band, live: liveOn ? live : null, liveText });
    lastRender = r;
    fillPt();
    els.paper.innerHTML = r.svg;
    els.size = r;
    els.missing = r.missing;
    fit();
    paintCheck();
  }
  function fit() {
    const svg = els.paper?.firstElementChild;
    if (!svg || !els.size) return;
    const box = els.paper.parentElement;
    const cw = box.clientWidth - 36, ch = box.clientHeight - 36;
    const z = zoom === 'fit' ? Math.max(0.2, Math.min(cw / els.size.width, ch / els.size.height)) : zoom;
    els.z = z;
    svg.style.width = `${Math.round(els.size.width * z)}px`;
    svg.style.height = `${Math.round(els.size.height * z)}px`;
    if (els.zoomLbl) els.zoomLbl.textContent = `${Math.round(z * 100)} %`;
    els.fitBtn?.classList.toggle('on', zoom === 'fit');
  }
  const ro = new ResizeObserver(() => { if (zoom === 'fit') fit(); });
  // Bildschirm → Rastereinheiten
  const toGrid = ev => {
    const svg = els.paper.firstElementChild;
    const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM().inverse());
    return { x: p.x / G, y: p.y / G };
  };
  const snapU = v => Math.round(v * 2) / 2;
  // Lage eines Elements ändern (Baustein: in layout, eigene: direkt)
  function moveEl(c, id, dx, dy, base) {
    const b = base[id];
    if (!b) return;
    const next = { x: snapU(b.x + dx), y: snapU(b.y + dy) };
    const it = (c.items || []).find(x => x.id === id);
    if (it) Object.assign(it, next);
    else c.layout = { ...(c.layout || {}), [id]: { ...(c.layout?.[id] || {}), ...next } };
  }
  function resizeEl(c, id, w, hgt) {
    const next = { w: Math.max(4, snapU(w)), h: Math.max(2, snapU(hgt)) };
    const it = (c.items || []).find(x => x.id === id);
    if (it) Object.assign(it, next);
    else c.layout = { ...(c.layout || {}), [id]: { ...(c.layout?.[id] || {}), ...next } };
  }
  function onDown(ev) {
    if (ev.button !== 0) return;
    const hEl = ev.target.closest('[data-handle]');
    const idEl = ev.target.closest('[data-id]');
    const phEl = ev.target.closest('[data-ph]');
    els.canvas.focus({ preventScroll: true });
    const bEl = ev.target.closest('[data-bend]');
    if (bEl) { ev.preventDefault(); drag = { kind: 'bend', id: bEl.dataset.bend, pushed: false, moved: false }; return; }
    if (hEl) {
      const e = elById(hEl.dataset.handle);
      if (!e) return;
      ev.preventDefault();
      drag = { kind: 'resize', id: e.id, start: toGrid(ev), w: e.w, h: e.h, pushed: false };
      return;
    }
    if (!idEl) {
      if (tool === 'link') { linkFrom = null; paintTools(); return; }
      // Rahmenauswahl: Bereich aufziehen
      const p0 = toGrid(ev);
      drag = { kind: 'band', start: p0, add: ev.shiftKey, prev: new Set(sel), moved: false };
      if (!ev.shiftKey && sel.size) { sel = new Set(); paintSide(); paintCanvas(); }
      return;
    }
    const id = idEl.dataset.id;
    const e = elById(id);
    if (!e) return;
    if (tool === 'link') {
      if (e.type !== 'node' && e.type !== 'pill') return;
      if (!linkFrom) { linkFrom = id; sel = new Set([id]); paintCanvas(); paintTools(); return; }
      if (linkFrom !== id) {
        const a = linkFrom;
        const nid = uid();
        change(c => { c.items = [...(c.items || []), { id: nid, type: 'link', a, b: id, style: 'primary', label: '' }]; });
        toast(t('Verbindung angelegt – Linienart rechts wählen'));
        sel = new Set([nid]); linkFrom = null; paintSide(); paintCanvas(); paintTools();
      }
      return;
    }
    if (ev.shiftKey) { if (sel.has(id)) sel.delete(id); else sel.add(id); }
    else if (!sel.has(id)) sel = new Set([id]);
    if (phEl && !ev.shiftKey && e.type === 'node' && sel.size === 1) setTimeout(() => focusField(phEl.dataset.ph), 0);
    paintSide(); paintCanvas();
    // Ziehen: alle ausgewählten verschiebbaren Elemente
    const movable = [...sel].map(elById).filter(x => x && x.type !== 'link');
    if (!movable.length) return;
    ev.preventDefault();
    const lead = movable.find(x => x.id === id) || movable[0];
    drag = { kind: 'move', start: toGrid(ev), plan: planMove(movable.map(x => x.id), ev.altKey), pushed: false, moved: false, lead: { id: lead.id, x: lead.x, y: lead.y, type: lead.type } };
  }
  // Was beim Verschieben mitgeht: gespiegelte Gegenstücke (Alt = nur das eine), Inhalt verschobener Rahmen;
  // Rahmen, in denen ein verschobenes Gerät stand, wachsen mit
  function planMove(ids, solo = false) {
    const all = lastRender?.els || [];
    const inRect = (x, y, f) => x >= f.x && x <= f.x + f.w && y >= f.y && y <= f.y + f.h;
    const center = e => (e.type === 'node' ? [e.x, e.y + ICON / 2] : e.type === 'text' ? [e.x, e.y] : [e.x + (e.w || 0) / 2, e.y + (e.h || 0) / 2]);
    const base = {};
    const add = e => { if (e && e.type !== 'link' && !base[e.id]) base[e.id] = { x: e.x, y: e.y }; };
    ids.map(elById).forEach(add);
    // Inhalt verschobener Rahmen
    for (const f of ids.map(elById).filter(e => e?.type === 'frame')) {
      for (const e of all) {
        if (e.id === f.id || e.type === 'link' || e.type === 'pill' && e.gen) continue;
        if (e.type === 'frame' ? e.x >= f.x && e.y >= f.y && e.x + e.w <= f.x + f.w && e.y + e.h <= f.y + f.h : inRect(...center(e), f)) add(e);
      }
    }
    // gespiegelte Gegenstücke
    const mirror = {};
    if (!solo) for (const id of Object.keys(base)) {
      const n = elById(id);
      const AX = axisOf(cfgOf(cur));
      if (n?.type !== 'node' || Math.abs(n.x - AX) < 0.01) continue;
      const m = all.find(o => o.type === 'node' && !base[o.id] && !mirror[o.id] && Math.abs(o.y - n.y) < 0.01 && Math.abs(o.x - (2 * AX - n.x)) < 0.01);
      if (m) mirror[m.id] = { x: m.x, y: m.y };
    }
    // Rahmen, die ein bewegtes Gerät enthalten (und selbst nicht bewegt werden)
    const moved = [...Object.keys(base), ...Object.keys(mirror)].map(elById).filter(e => e?.type === 'node');
    const grow = all.filter(f => f.type === 'frame' && !base[f.id]).map(f => ({ f: { x: f.x, y: f.y, w: f.w, h: f.h }, id: f.id, nodes: moved.filter(n => inRect(n.x, n.y + ICON / 2, f)).map(n => n.id) })).filter(g => g.nodes.length);
    return { base, mirror, grow, ext: Object.fromEntries(moved.map(n => [n.id, n._ext || { l: n.x - ICON / 2, r: n.x + ICON / 2, b: n.y + ICON }])) };
  }
  function applyMove(c, plan, dx, dy) {
    for (const id of Object.keys(plan.base)) moveEl(c, id, dx, dy, plan.base);
    for (const id of Object.keys(plan.mirror)) moveEl(c, id, -dx, dy, plan.mirror);
    const pad = 1.5;
    for (const g of plan.grow) {
      let { x, y, w, h: hh } = g.f;
      let x2 = x + w, y2 = y + hh;
      for (const id of g.nodes) {
        const b0 = plan.base[id] || plan.mirror[id];
        const ddx = plan.mirror[id] ? -dx : dx;
        const nx = snapU(b0.x + ddx), ny = snapU(b0.y + dy);
        const e0 = plan.ext[id];
        const sx = nx - b0.x, sy = ny - b0.y;
        x = Math.min(x, e0.l + sx - pad); x2 = Math.max(x2, e0.r + sx + pad);
        y = Math.min(y, b0.y + sy - pad - 1); y2 = Math.max(y2, e0.b + sy + pad);
      }
      if (x !== g.f.x || y !== g.f.y || x2 !== g.f.x + g.f.w || y2 !== g.f.y + g.f.h) {
        const next = { x: snapU(x), y: snapU(y), w: snapU(x2 - x), h: snapU(y2 - y) };
        const it = (c.items || []).find(i => i.id === g.id);
        if (it) Object.assign(it, next); else c.layout = { ...(c.layout || {}), [g.id]: { ...(c.layout?.[g.id] || {}), ...next } };
      }
    }
  }
  let raf = 0;
  // Hilfslinien: rastet die führende Lage auf die Mitte/Höhe eines anderen Geräts (bis 0,8 Einheiten) und zeigt die Linie
  function snapGuides(dx, dy) {
    guides = [];
    const L = drag.lead;
    if (!L || L.type !== 'node') return [dx, dy];
    const nx = L.x + dx, ny = L.y + dy;
    const others = (lastRender?.els || []).filter(e => e.type === 'node' && !drag.plan.base[e.id] && !drag.plan.mirror[e.id]);
    let bx = null, by = null;
    for (const o of others) {
      if (Math.abs(o.x - nx) < 0.8 && (bx === null || Math.abs(o.x - nx) < Math.abs(bx - nx))) bx = o.x;
      if (Math.abs(o.y - ny) < 0.8 && (by === null || Math.abs(o.y - ny) < Math.abs(by - ny))) by = o.y;
    }
    const AX = axisOf(cfgOf(cur));
    if (bx === null && Math.abs(nx - AX) < 0.8) bx = AX;
    if (bx !== null) { dx = bx - L.x; guides.push({ x: bx }); }
    if (by !== null) { dy = by - L.y; guides.push({ y: by + ICON / 2 }); }
    return [dx, dy];
  }
  function onMove(ev) {
    if (!drag) return;
    const p = toGrid(ev);
    if (drag.kind === 'band') {
      if (!drag.moved && Math.abs(p.x - drag.start.x) < 0.4 && Math.abs(p.y - drag.start.y) < 0.4) return;
      drag.moved = true;
      band = { x1: drag.start.x, y1: drag.start.y, x2: p.x, y2: p.y };
      const x1 = Math.min(band.x1, band.x2), x2 = Math.max(band.x1, band.x2), y1 = Math.min(band.y1, band.y2), y2 = Math.max(band.y1, band.y2);
      const inside = e => (e.type === 'node' ? e.x >= x1 && e.x <= x2 && e.y + ICON / 2 >= y1 && e.y + ICON / 2 <= y2
        : e.type === 'link' ? false : e.x >= x1 && e.y >= y1 && e.x + (e.w || 0) <= x2 && e.y + (e.h || 0) <= y2);
      sel = new Set([...(drag.add ? drag.prev : []), ...(lastRender?.els || []).filter(inside).map(e => e.id)]);
      cancelAnimationFrame(raf); raf = requestAnimationFrame(paintCanvas);
      return;
    }
    if (drag.kind === 'bend') {
      if (!drag.pushed) { hist.push(snap()); fut = []; drag.pushed = true; }
      drag.moved = true;
      const ym = snapU(p.y);
      cur.config = { ...cfgOf(cur), items: (cfgOf(cur).items || []).map(x => (x.id === drag.id ? { ...x, ym } : x)) };
      if (!isOwn(drag.id)) cur.config.over = { ...(cur.config.over || {}), [drag.id]: { ...(cur.config.over?.[drag.id] || {}), ym } };
      cancelAnimationFrame(raf); raf = requestAnimationFrame(paintCanvas);
      return;
    }
    let dx = p.x - drag.start.x, dy = p.y - drag.start.y;
    if (!drag.moved && Math.abs(dx) < 0.3 && Math.abs(dy) < 0.3) return;
    drag.moved = true;
    if (!drag.pushed) { hist.push(snap()); if (hist.length > 150) hist.shift(); fut = []; drag.pushed = true; }
    cur.config = { ...cfgOf(cur), layout: { ...(cfgOf(cur).layout || {}) }, items: (cfgOf(cur).items || []).map(x => ({ ...x })) };
    if (drag.kind === 'move') { [dx, dy] = ev.altKey ? (guides = [], [dx, dy]) : snapGuides(dx, dy); applyMove(cur.config, drag.plan, dx, dy); }
    else resizeEl(cur.config, drag.id, drag.w + dx, drag.h + dy);
    cancelAnimationFrame(raf); raf = requestAnimationFrame(paintCanvas);
  }
  function onUp() {
    if (!drag) return;
    const { moved, kind } = drag;
    drag = null;
    guides = []; band = null;
    if (kind === 'band') { paintSide(); paintCanvas(); return; }
    if (moved) { queueSave(); paintSide(); paintTools(); paintCanvas(); }
  }
  function onKey(ev) {
    if (!cur || ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (document.querySelector('.overlay .modal')) return;
    const k = ev.key;
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && k.toLowerCase() === 'z') { ev.preventDefault(); if (ev.shiftKey) redo(); else undo(); return; }
    if (mod && k.toLowerCase() === 'y') { ev.preventDefault(); redo(); return; }
    if (mod && k.toLowerCase() === 'd') { ev.preventDefault(); duplicate(); return; }
    if (mod && k.toLowerCase() === 'c') { if (sel.size) { ev.preventDefault(); copySel(); } return; }
    if (mod && k.toLowerCase() === 'x') { if (sel.size) { ev.preventDefault(); copySel(); removeSel(); } return; }
    if (mod && k.toLowerCase() === 'v') { ev.preventDefault(); pasteClip(); return; }
    if (mod && k.toLowerCase() === 'a') { ev.preventDefault(); sel = new Set((lastRender?.els || []).map(e => e.id)); paintSide(); paintCanvas(); return; }
    if (mod) return;
    if (zp?.key(ev, () => setZoom('fit'))) { ev.preventDefault(); return; }
    if (k === 'Escape') { linkFrom = null; tool = 'select'; sel = new Set(); paintSide(); paintCanvas(); paintTools(); return; }
    if (k === 'Delete' || k === 'Backspace') { if (sel.size) { ev.preventDefault(); removeSel(); } return; }
    if (k === 'v' || k === 'V') { tool = 'select'; linkFrom = null; paintTools(); return; }
    if (k === 'c' || k === 'C') { tool = 'link'; linkFrom = null; paintTools(); return; }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (arrows[k] && sel.size) {
      ev.preventDefault();
      const [dx, dy] = arrows[k].map(v => v * (ev.shiftKey ? 5 : ev.altKey ? 0.5 : 1));
      const plan = planMove([...sel].filter(id => elById(id)?.type !== 'link'), ev.altKey && ev.shiftKey);
      change(c => { c.items = (c.items || []).map(x => ({ ...x })); applyMove(c, plan, dx, dy); }, { side: false });
    }
  }
  function removeSel() {
    const ids = [...sel];
    change(c => {
      const own = new Set((c.items || []).map(x => x.id));
      const gone = new Set(ids);
      c.items = (c.items || []).filter(x => !gone.has(x.id) && !(x.type === 'link' && (gone.has(x.a) || gone.has(x.b))));
      c.hidden = [...new Set([...(c.hidden || []), ...ids.filter(id => !own.has(id))])];
    });
    sel = new Set(); paintSide(); paintCanvas();
  }
  function duplicate() {
    const own = [...sel].filter(isOwn);
    if (!own.length) return toast(t('Nur eigene Elemente lassen sich duplizieren'), 'error');
    const map = {};
    change(c => {
      const items = c.items || [];
      const copies = items.filter(x => own.includes(x.id) && x.type !== 'link').map(x => { const id = uid(); map[x.id] = id; return { ...x, id, x: x.x + 2, y: x.y + 2 }; });
      const lk = items.filter(x => x.type === 'link' && map[x.a] && map[x.b]).map(x => ({ ...x, id: uid(), a: map[x.a], b: map[x.b] }));
      c.items = [...items, ...copies, ...lk];
    });
    sel = new Set(Object.values(map)); paintSide(); paintCanvas();
  }
  // Kopieren: eigene Elemente unverändert; Geräte des Bausteins werden zu eigenen Geräten mit den aufgelösten Texten
  function copySel() {
    const get = getter(cur);
    const txt = parts => (parts || []).map(p => (typeof p === 'string' ? p : get(p.k).text || `{${p.k}}`)).join('');
    const list = [...sel].map(elById).filter(Boolean).map(e => {
      if (isOwn(e.id)) return { ...cfgOf(cur).items.find(x => x.id === e.id) };
      if (e.type === 'node') { const L = e.lines || []; return { id: e.id, type: 'node', sym: e.sym, x: e.x, y: e.y, side: e.side, title: txt(L[0]?.parts), name: txt(L[1]?.parts), model: txt(L[2]?.parts), ip: txt(L[3]?.parts) }; }
      if (e.type === 'frame') return { id: e.id, type: 'frame', style: e.style, x: e.x, y: e.y, w: e.w, h: e.h, label: e.label, body: e.body, color: e.color };
      if (e.type === 'link') return { id: e.id, type: 'link', a: e.a, b: e.b, style: e.style, label: e.label };
      return null;
    }).filter(Boolean);
    try { localStorage.setItem(CLIP, JSON.stringify(list)); } catch { /* egal */ }
    toast(list.length === 1 ? t('1 Element kopiert') : t('{0} Elemente kopiert', list.length));
  }
  function pasteClip() {
    let list = [];
    try { list = JSON.parse(localStorage.getItem(CLIP) || '[]'); } catch { /* egal */ }
    if (!list.length) return;
    const map = {};
    const copies = list.filter(x => x.type !== 'link').map(x => { const id = uid(); map[x.id] = id; return { ...x, id, x: x.x + 3, y: x.y + 3, auto: false, locked: undefined }; });
    const lk = list.filter(x => x.type === 'link' && map[x.a] && map[x.b]).map(x => ({ ...x, id: uid(), a: map[x.a], b: map[x.b], auto: false }));
    change(c => { c.items = [...(c.items || []), ...copies, ...lk]; });
    sel = new Set(copies.map(x => x.id)); paintSide(); paintCanvas();
  }
  // ---- Rechtsklick: Element bearbeiten, verbinden, duplizieren, löschen – oder an dieser Stelle etwas einfügen
  function contextMenu(ev) {
    if (!ctx.showMenu || !cur) return;
    const x = ev.clientX, y = ev.clientY;
    const idEl = ev.target.closest('[data-id]');
    const e = idEl ? elById(idEl.dataset.id) : null;
    const editSide = () => { if (!sideOn) { sideOn = true; try { localStorage.setItem(SIDE_KEY, 'on'); } catch { /* egal */ } paint(); } setTimeout(() => els.side?.querySelector('.dg-props input, .dg-props textarea, .dg-props select')?.focus(), 30); };
    // Einfügen an der Mausposition (auch in Rahmen und Zonen, die fast die ganze Fläche bedecken)
    let at = null;
    try { const p = toGrid(ev); at = { x: snapU(p.x), y: snapU(p.y) }; } catch { /* außerhalb */ }
    let clip = [];
    try { clip = JSON.parse(localStorage.getItem(CLIP) || '[]'); } catch { /* egal */ }
    const insert = [
      { label: t('Gerät hier einfügen'), icon: 'mdi-plus-box-outline', run: () => addItem({ type: 'node', sym: 'switch', title: t(SYMBOL_NAMES.switch), name: '', model: '', ip: '', side: 'right', ...(at || {}) }) },
      { label: t('Text hier einfügen'), icon: 'mdi-format-text', run: () => addItem({ type: 'text', text: t('Text'), size: 'm', ...(at || {}) }) },
      { label: t('Infokasten hier einfügen'), icon: 'mdi-card-text-outline', run: () => addItem({ type: 'frame', style: 'info', w: 20, h: 9, label: t('Hinweis'), body: t('Text …'), ...(at || {}) }) },
      { label: t('Einfügen'), icon: 'mdi-content-paste', key: 'Strg+V', on: clip.length > 0, run: pasteClip }];
    if (e) {
      if (!sel.has(e.id)) { sel = new Set([e.id]); paintSide(); paintCanvas(); }
      const many = sel.size > 1;
      const area = e.type === 'frame' && e.style !== 'info';
      return ctx.showMenu(x, y, [
        { label: t('Bearbeiten …'), icon: 'mdi-pencil-outline', run: editSide },
        e.type === 'node' ? { label: t('Verbinden von hier'), icon: 'mdi-vector-line', key: 'C', run: () => { tool = 'link'; linkFrom = e.id; paintTools(); paintCanvas(); } } : null,
        { sep: true },
        { label: t('Kopieren'), icon: 'mdi-content-copy', key: 'Strg+C', run: copySel },
        { label: t('Duplizieren'), icon: 'mdi-content-duplicate', key: 'Strg+D', on: [...sel].some(isOwn), run: duplicate },
        many ? { sep: true } : null,
        many ? { label: t('Mittig untereinander ausrichten'), icon: 'mdi-align-horizontal-center', run: () => align('hcenter') } : null,
        many ? { label: t('Oben bündig ausrichten'), icon: 'mdi-align-vertical-top', run: () => align('vtop') } : null,
        ...(area ? [{ sep: true }, ...insert] : []),
        { sep: true },
        { label: many ? t('{0} Elemente löschen', sel.size) : t('Löschen'), icon: 'mdi-trash-can-outline', key: 'Entf', danger: true, run: removeSel }].filter(Boolean));
    }
    ctx.showMenu(x, y, [...insert,
      { sep: true },
      { label: t('Alles auswählen'), icon: 'mdi-select-all', key: 'Strg+A', run: () => { sel = new Set((lastRender?.els || []).map(q => q.id)); paintSide(); paintCanvas(); } },
      { label: t('Ganzes Blatt einpassen'), icon: 'mdi-fit-to-page-outline', key: '0', run: () => setZoom('fit') }]);
  }
  // neues Element in der Mitte des sichtbaren Bereichs
  function viewCenter() {
    const box = els.canvas.getBoundingClientRect();
    try { const p = toGrid({ clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }); return { x: snapU(p.x), y: snapU(p.y) }; } catch { return { x: 60, y: 40 }; }
  }
  function addItem(it) {
    const c0 = viewCenter();
    const item = { id: uid(), ...it, x: it.x ?? c0.x, y: it.y ?? c0.y };
    change(c => { c.items = [...(c.items || []), item]; });
    sel = new Set([item.id]); tool = 'select'; paintSide(); paintCanvas(); paintTools();
  }
  const addNode = sym => addItem({ type: 'node', sym, title: t(SYMBOL_NAMES[sym]), name: '', model: '', ip: '', side: 'right' });
  // Ausrichten und Verteilen (Symmetrie)
  function align(mode) {
    const items = [...sel].map(elById).filter(x => x && x.type !== 'link');
    if (items.length < 2 && mode !== 'mirror') return;
    const cx = e => (e.type === 'node' ? e.x : e.x + (e.w || 0) / 2);
    const xs = items.map(cx), ys = items.map(e => e.y);
    const base = Object.fromEntries(items.map(e => [e.id, { x: e.x, y: e.y }]));
    change(c => {
      c.items = (c.items || []).map(x => ({ ...x }));
      if (mode === 'hcenter') { const m = (Math.min(...xs) + Math.max(...xs)) / 2; items.forEach(e => moveEl(c, e.id, m - cx(e), 0, base)); }
      if (mode === 'vtop') { const m = Math.min(...ys); items.forEach(e => moveEl(c, e.id, 0, m - e.y, base)); }
      if (mode === 'hdist' || mode === 'vdist') {
        const key = mode === 'hdist' ? cx : e => e.y;
        const sorted = [...items].sort((a, b) => key(a) - key(b));
        const a = key(sorted[0]), b = key(sorted[sorted.length - 1]);
        sorted.forEach((e, i) => { const target = a + ((b - a) * i) / (sorted.length - 1); moveEl(c, e.id, mode === 'hdist' ? target - key(e) : 0, mode === 'vdist' ? target - key(e) : 0, base); });
      }
      if (mode === 'mirror') { // spiegeln um die Mittelachse des Bausteins
        const AX = axisOf(c);
        items.forEach(e => moveEl(c, e.id, (2 * AX - cx(e)) - cx(e), 0, base));
      }
    });
  }
  function focusField(k) {
    const inp = els.side?.querySelector(`[data-k="${CSS.escape(k)}"]`);
    if (!inp) return;
    inp.scrollIntoView({ block: 'center', behavior: 'smooth' });
    inp.focus();
    inp.classList.add('dg-flash'); setTimeout(() => inp.classList.remove('dg-flash'), 900);
  }

  // ---- Live: Zustand der Probe-Tests, deren Ziel ein Gerät im Plan ist (IP oder Hostname)
  async function loadLive() {
    try {
      const [pr, dash] = await Promise.all([api('GET', `${API}/probes`), api('GET', `${API}/probes/dashboard`)]);
      const get = getter(cur);
      const RANK = { ok: 1, warn: 2, bad: 3 };
      const prob = new Map((dash.problems || []).filter(x => x.test_id && !x.muted).map(x => [`${x.probe_id}:${x.test_id}`, x]));
      const probByTest = new Map();
      for (const x of prob.values()) { const c = probByTest.get(x.test_id); if (!c || RANK[x.level] > RANK[c.level]) probByTest.set(x.test_id, x); }
      const hostOf = tt => String(tt.params?.host || tt.params?.target || tt.params?.url || '').replace(/^\w+:\/\//, '').replace(/[:/].*$/, '').toLowerCase();
      live = new Map(); liveText = new Map();
      for (const e of lastRender?.els || []) {
        if (e.type !== 'node') continue;
        const vals = (e.lines || []).map(l => (l.parts || []).map(p => (typeof p === 'string' ? p : get(p.k).text)).join('').trim().toLowerCase()).filter(Boolean);
        const isIp = v => /^[\d.]+$|:/.test(v);
        // IP-Adressen nur genau; Hostnamen auch ohne Domain (host = host.example.lan)
        const tests = (pr.tests || []).filter(tt => { const hst = hostOf(tt); return hst && vals.some(v => v === hst || (!isIp(v) && !isIp(hst) && v.split('.')[0] === hst.split('.')[0])); });
        if (!tests.length) continue;
        let lv = 'ok'; const why = [];
        for (const tt of tests) { const pb = probByTest.get(tt.id); if (pb && RANK[pb.level] > RANK[lv]) lv = pb.level; why.push(`${tt.name}: ${pb ? `${pb.level === 'bad' ? t('Fehler') : t('Warnung')}${pb.error ? ` – ${pb.error}` : ''}` : 'OK'}`); }
        live.set(e.id, lv); liveText.set(e.id, why.join('\n'));
      }
      paintCanvas();
    } catch (e) { toast(e.message || String(e), 'error'); }
  }
  function setLive(on) {
    liveOn = on; clearInterval(liveTimer);
    if (on) { loadLive(); liveTimer = setInterval(() => { if (els.canvas?.isConnected && liveOn) loadLive(); else clearInterval(liveTimer); }, 60000); } else paintCanvas();
    paintTools();
  }
  // ---- Aus den Geräten (OPNsense, UniFi)
  async function fetchTopology() {
    const topo = await api('GET', `${API}/diagrams/topology`);
    if (topo.errors?.length) toast(topo.errors.map(e => `${e.name}: ${e.error}`).join(' · '), 'error');
    if (!topo.sources?.length) throw new Error(t('Keine OPNsense- oder UniFi-Integration erreichbar – im Abgleich einrichten'));
    return topo;
  }
  async function refreshFromDevices() {
    try {
      status = t('Lese Geräte …'); paintStatus();
      const topo = await fetchTopology();
      const { items, axis, axis3 } = buildFromTopology(topo);
      let res;
      change(c => { res = mergeTopology(c.items, items); c.items = res.items; c.axis = c.axis ?? axis; c.axis3 = c.axis3 ?? axis3; c.synced_at = new Date().toISOString(); c.sources = topo.sources.map(x => `${x.name} (${x.kind})`); });
      toast(t('Aus den Geräten aktualisiert: {0} neu, {1} geändert, {2} nicht mehr gefunden', res.added, res.updated, res.gone));
    } catch (e) { toast(e.message || String(e), 'error'); status = ''; paintStatus(); }
  }
  // Komplett neu: eigene Elemente, Verschiebungen und geänderte Texte verwerfen (rückgängig machbar)
  async function rebuildFromDevices() {
    const own = (cfgOf(cur).items || []).filter(it => !it.auto).length;
    if (!await confirmDialog({ message: own ? t('Plan komplett neu aus den Geräten aufbauen? {0} selbst gezeichnete Elemente und alle Verschiebungen fallen weg. Rückgängig geht mit Strg+Z.', own) : t('Plan komplett neu aus den Geräten aufbauen? Alle Verschiebungen und geänderten Texte fallen weg. Rückgängig geht mit Strg+Z.') })) return;
    try {
      status = t('Lese Geräte …'); paintStatus();
      const topo = await fetchTopology();
      const { items, axis, axis3 } = buildFromTopology(topo);
      sel = new Set();
      change(c => { c.items = items; c.axis = axis; c.axis3 = axis3; c.synced_at = new Date().toISOString(); c.sources = topo.sources.map(x => `${x.name} (${x.kind})`); });
      toast(t('Neu aus den Geräten aufgebaut'));
    } catch (e) { toast(e.message || String(e), 'error'); status = ''; paintStatus(); }
  }
  // ---- Werkzeugleiste über der Zeichenfläche
  function symPicker(onPick, curSym = null) {
    return h('div', { class: 'dg-sympick' }, ...SYMBOL_GROUPS.map(([g, keys]) => h('div', { class: 'dg-symgrp' }, h('div', { class: 'dg-symgrp-t' }, t(g)),
      h('div', { class: 'dg-symrow' }, ...keys.map(k => {
        const b = h('button', { type: 'button', class: `dg-symbtn${k === curSym ? ' on' : ''}`, title: t(SYMBOL_NAMES[k]), onclick: () => onPick(k) });
        b.innerHTML = `<svg viewBox="0 0 64 64" width="30" height="30"><defs>${SYMBOL_DEFS}</defs>${SYMBOLS[k].svg()}</svg>`;
        return b;
      })))));
  }
  let pop = null;
  function openPop(anchor, content) {
    closePop();
    pop = h('div', { class: 'dg-pop' }, content);
    document.body.append(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.left))}px`;
    pop.style.top = `${r.bottom + 6}px`;
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  }
  const outside = e => { if (pop && !pop.contains(e.target)) closePop(); };
  function closePop() { if (pop) { pop.remove(); pop = null; document.removeEventListener('pointerdown', outside, true); } }
  function paintTools() {
    if (!els.tools || !cur) return;
    els.canvas?.classList.toggle('linking', tool === 'link');
    const c = cfgOf(cur);
    const tb = (ic, label, on, opts = {}) => h('button', { type: 'button', class: `dg-tb${opts.on ? ' on' : ''}`, title: opts.title || label, disabled: !!opts.disabled, onclick: on }, ...[icon(ic, '', 'sm'), opts.short ? null : h('span', {}, label)].filter(Boolean));
    const devBtn = tb('mdi-plus-box-outline', t('Gerät'), ev => openPop(ev.currentTarget, symPicker(k => { closePop(); addNode(k); })));
    els.tools.replaceChildren(...[
      h('div', { class: 'dg-tbg' },
        tb('mdi-cursor-default-outline', t('Auswählen'), () => { tool = 'select'; linkFrom = null; paintTools(); }, { on: tool === 'select', title: t('Auswählen und verschieben (V)') }),
        tb('mdi-vector-line', t('Verbinden'), () => { tool = 'link'; linkFrom = null; paintTools(); }, { on: tool === 'link', title: t('Verbindung ziehen: erst ein Gerät, dann das zweite anklicken (C)') })),
      h('div', { class: 'dg-tbg' },
        devBtn,
        tb('mdi-format-text', t('Text'), () => addItem({ type: 'text', text: t('Text'), size: 'm' })),
        tb('mdi-shape-rectangle-plus', t('Rahmen'), () => { const p = viewCenter(); addItem({ type: 'frame', style: 'zone', color: 'blue', x: p.x - 15, y: p.y - 8, w: 30, h: 16, label: t('Zone') }); }),
        tb('mdi-card-text-outline', t('Infokasten'), () => { const p = viewCenter(); addItem({ type: 'frame', style: 'info', x: p.x - 10, y: p.y - 5, w: 20, h: 9, label: t('Hinweis'), body: t('Text …') }); })),
      h('div', { class: 'dg-tbg' },
        tb('mdi-undo', t('Rückgängig'), undo, { short: true, disabled: !hist.length, title: t('Rückgängig (Strg+Z)') }),
        tb('mdi-redo', t('Wiederholen'), redo, { short: true, disabled: !fut.length, title: t('Wiederholen (Strg+Y)') }),
        tb('mdi-grid', t('Raster'), () => { showGrid = !showGrid; paintCanvas(); paintTools(); }, { short: true, on: showGrid, title: t('Raster anzeigen') }),
        tb('mdi-pulse', t('Live'), () => setLive(!liveOn), { on: liveOn, title: t('Zustand der Probe-Tests an den Geräten zeigen (Ziel = IP oder Hostname des Geräts)') })),
      tool === 'link' ? h('span', { class: 'dg-hint' }, linkFrom ? t('Jetzt das zweite Gerät anklicken – Esc bricht ab') : t('Erstes Gerät anklicken')) : null,
      h('span', { class: 'dg-spacer' }),
      (c.hidden || []).length ? tb('mdi-eye-outline', t('{0} ausgeblendet', c.hidden.length), () => change(cc => { cc.hidden = []; }), { title: t('Ausgeblendete Elemente des Bausteins wieder zeigen') }) : null,
      Object.keys(c.layout || {}).length ? tb('mdi-restore', t('Anordnung zurücksetzen'), async () => { if (await confirmDialog({ message: t('Alle verschobenen Elemente des Bausteins wieder an ihre Standardlage setzen? Eigene Elemente bleiben, wo sie sind.') })) change(cc => { cc.layout = {}; }); }) : null].filter(Boolean));
  }

  // ---- Seitenleiste
  const seg = (opts, val, on) => h('div', { class: 'seg small dg-seg' }, ...opts.map(([v, l]) => h('button', { type: 'button', class: v === val ? 'on' : '', onclick: () => on(v) }, l)));
  // Eigenschaften der Auswahl
  function selPanel() {
    if (!sel.size) return h('div', { class: 'dg-sec dg-selhint muted small' }, t('Element anklicken zum Bearbeiten · Umschalt+Klick wählt mehrere · ziehen verschiebt auf dem Raster (das gespiegelte Gegenstück geht mit, Alt = nur dieses) · Pfeiltasten verschieben · Entf löscht · Strg+D dupliziert'));
    const items = [...sel].map(elById).filter(Boolean);
    if (items.length > 1) {
      return h('div', { class: 'dg-sec dg-props' }, h('div', { class: 'section-title' }, t('{0} Elemente ausgewählt', items.length)),
        h('div', { class: 'dg-btnrow' },
          h('button', { class: 'btn small-btn', onclick: () => align('hcenter'), title: t('Waagrecht mittig übereinander') }, icon('mdi-format-align-center', '', 'sm'), ` ${t('Mittig')}`),
          h('button', { class: 'btn small-btn', onclick: () => align('vtop'), title: t('Auf gleiche Höhe') }, icon('mdi-format-align-top', '', 'sm'), ` ${t('Gleiche Höhe')}`)),
        h('div', { class: 'dg-btnrow' },
          h('button', { class: 'btn small-btn', onclick: () => align('hdist'), disabled: items.length < 3 }, icon('mdi-distribute-horizontal-center', '', 'sm'), ` ${t('Waagrecht verteilen')}`),
          h('button', { class: 'btn small-btn', onclick: () => align('vdist'), disabled: items.length < 3 }, icon('mdi-distribute-vertical-center', '', 'sm'), ` ${t('Senkrecht verteilen')}`)),
        h('div', { class: 'dg-btnrow' },
          h('button', { class: 'btn small-btn', onclick: () => align('mirror'), title: t('An der Mittelachse spiegeln') }, icon('mdi-flip-horizontal', '', 'sm'), ` ${t('Spiegeln')}`),
          h('button', { class: 'btn small-btn danger', onclick: removeSel }, icon('mdi-trash-can-outline', '', 'sm'), ` ${t('Entfernen')}`)));
    }
    const e = items[0];
    const own = isOwn(e.id);
    const it = own ? cfgOf(cur).items.find(x => x.id === e.id) : null;
    const setIt = patch => change(c => { c.items = (c.items || []).map(x => (x.id === e.id ? { ...x, ...patch, ...(x.auto ? { locked: { ...(x.locked || {}), ...Object.fromEntries(Object.keys(patch).filter(k => ['title', 'name', 'model', 'ip', 'body', 'label', 'style'].includes(k)).map(k => [k, true])) } } : {}) } : x)); });
    const setOver = patch => change(c => { c.over = { ...(c.over || {}), [e.id]: { ...(c.over?.[e.id] || {}), ...patch } }; });
    const set = own ? setIt : setOver;
    const txt = (label, key, ph = '', multi = false) => {
      const el = multi ? h('textarea', { rows: 4, placeholder: ph }, (own ? it[key] : e[key]) ?? '') : input((own ? it[key] : e[key]) ?? '', { placeholder: ph });
      el.addEventListener('change', () => set({ [key]: el.value }));
      return field(label, el);
    };
    const kindName = { node: t('Gerät'), link: t('Verbindung'), text: t('Text'), frame: e.style === 'info' ? t('Infokasten') : e.style === 'zone' ? t('Zone / Rahmen') : t('Bereich'), pill: t('Internet') }[e.type];
    const kids = [h('div', { class: 'section-title' }, own ? kindName : `${kindName} · ${t('aus dem Baustein')}`)];
    if (e.type === 'node') {
      kids.push(field(t('Symbol'), symPicker(k => set({ sym: k }), e.sym)));
      if (own) kids.push(txt(t('Rolle'), 'title', t('z. B. Access Switch')), txt(t('Name'), 'name', '{site.code}-SW01'), txt(t('Modell'), 'model'), txt(t('Adresse'), 'ip', '10.0.0.1'));
      else kids.push(h('div', { class: 'muted small' }, t('Texte kommen aus den Werten unten.')));
      kids.push(field(t('Beschriftung'), seg([['left', t('links')], ['split', t('beidseitig')], ['right', t('rechts')], ['below', t('unten')]], e.side, v => set({ side: v }))));
    }
    if (e.type === 'link') {
      kids.push(field(t('Linienart'), (() => { const s = selectEl(Object.entries(LINES).map(([k, v]) => [k, t(v.label)]), e.style); s.addEventListener('change', () => set({ style: s.value })); return s; })()));
      kids.push(txt(t('Beschriftung'), 'label', t('z. B. Twe1/0/1 · 10 Gbit/s')));
    }
    if (e.type === 'text') {
      kids.push(txt(t('Text'), 'text', '', true));
      kids.push(field(t('Größe'), seg([['s', t('klein')], ['m', t('normal')], ['l', t('groß')]], e.size || 'm', v => set({ size: v }))));
      kids.push(field(t('Ausrichtung'), seg([['left', t('links')], ['center', t('mittig')], ['right', t('rechts')]], e.align || 'left', v => set({ align: v }))));
      kids.push(h('label', { class: 'check-line' }, (() => { const c = h('input', { type: 'checkbox' }); c.checked = !!e.bold; c.addEventListener('change', () => set({ bold: c.checked })); return c; })(), ` ${t('fett')}`));
    }
    if (e.type === 'frame' || e.type === 'pill') {
      kids.push(txt(t('Titel'), 'label'));
      if (e.type === 'frame') {
        kids.push(field(t('Art'), seg([['resp', t('Bereich')], ['zone', t('Zone')], ['info', t('Infokasten')]], e.style || 'resp', v => set({ style: v }))));
        if (e.style === 'info') kids.push(txt(t('Inhalt'), 'body', t('eine Zeile je Angabe, Platzhalter wie {site.code} erlaubt'), true));
        kids.push(field(t('Farbe'), h('div', { class: 'dg-colors' }, ...[['', t('ohne')], ...Object.keys(ZONE_COLORS).map(k => [k, k])].map(([k, l]) => h('button', { type: 'button', class: `dg-color${(e.color || '') === k ? ' on' : ''}`, title: l, style: { background: ZONE_COLORS[k] || 'transparent' }, onclick: () => set({ color: k }) })))));
      }
      kids.push(h('div', { class: 'muted small' }, t('Größe: am Griff rechts unten ziehen')));
    }
    if (e.type !== 'link') kids.push(h('div', { class: 'muted small mono' }, `x ${e.x} · y ${e.y}${e.w ? ` · ${e.w} × ${e.h}` : ''}`));
    const btns = [];
    if (own && e.type !== 'link') btns.push(h('button', { class: 'btn small-btn', onclick: duplicate }, icon('mdi-content-copy', '', 'sm'), ` ${t('Duplizieren')}`));
    if (!own && cfgOf(cur).layout?.[e.id]) btns.push(h('button', { class: 'btn small-btn', onclick: () => change(c => { const l = { ...(c.layout || {}) }; delete l[e.id]; c.layout = l; }) }, icon('mdi-restore', '', 'sm'), ` ${t('Standardlage')}`));
    if (!own && cfgOf(cur).over?.[e.id]) btns.push(h('button', { class: 'btn small-btn', onclick: () => change(c => { const o = { ...(c.over || {}) }; delete o[e.id]; c.over = o; }) }, icon('mdi-format-clear', '', 'sm'), ` ${t('Änderungen zurück')}`));
    btns.push(h('button', { class: 'btn small-btn danger', onclick: removeSel }, icon(own ? 'mdi-trash-can-outline' : 'mdi-eye-off-outline', '', 'sm'), ` ${own ? t('Entfernen') : t('Ausblenden')}`));
    kids.push(h('div', { class: 'dg-btnrow' }, ...btns));
    return h('div', { class: 'dg-sec dg-props' }, ...kids);
  }
  // Schriftgröße im Druck je Format (nach jedem Zeichnen aktuell)
  function fillPt() {
    if (!els.pt || !lastRender?.ptBy) return;
    const pt = lastRender.minPt;
    els.pt.className = `muted small${pt < 6 ? ' dg-warn' : ''}`;
    els.pt.replaceChildren(h('div', {}, t('Kleinste Schrift im Druck: {0}', Object.entries(lastRender.ptBy).map(([f, v]) => `${f} ${v.toLocaleString(locale(), { maximumFractionDigits: 1 })} pt`).join(' · '))),
      pt < 6 ? h('div', {}, t('Unter 6 pt wird es schwer lesbar – größeres Blatt wählen')) : '');
  }
  function paintSide() {
    if (!els.side) return;
    if (els.side.contains(document.activeElement) && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) { paintCheck(); return; }
    const scroll = els.side.scrollTop;
    const cfg = cfgOf(cur);
    const get = getter(cur);
    const locs = [...model().locations.values()].filter(x => visibleTenant(x.tenant_id ?? null)).sort((a, b) => a.name.localeCompare(b.name));
    const locSel = selectEl([['', t('– kein Standort –')], ...locs.map(x => [String(x.id), x.code ? `${x.name} (${x.code})` : x.name])], String(cur.location_id || ''));
    locSel.addEventListener('change', () => { cur.location_id = locSel.value ? Number(locSel.value) : null; queueSave(); paintSide(); paintCanvas(); });
    const naming = input(cfg.naming, { class: 'mono', placeholder: '{code}-{role}{nr}' });
    naming.addEventListener('change', () => setCfg({ naming: naming.value }));
    const variant = (label, key, opts) => h('div', { class: 'dg-var' }, h('div', { class: 'dg-var-l' }, label), seg(opts, cfg[key], v => setCfg({ [key]: v })));
    const SRC = { netzplan: t('aus Netzplan'), muster: t('aus Namensmuster') };
    const valueRows = fieldsOf(cfg).map(g => h('div', { class: 'dg-group' }, h('div', { class: 'dg-group-t' }, g.title),
      ...g.items.map(it => {
        const r = get(it.k);
        const manual = (cur.vals?.[it.k] ?? '') !== '';
        const auto = !manual && r.text ? r : null;
        const inp = input(cur.vals?.[it.k] ?? '', { 'data-k': it.k, class: /ip|net|vlan/.test(it.k) ? 'mono' : '', placeholder: auto ? auto.text : (it.req ? t('fehlt') : '') });
        inp.classList.toggle('dg-miss', it.req && !r.text);
        inp.addEventListener('input', () => { setVal(it.k, inp.value.trim()); refreshHints(); });
        return h('label', { class: 'dg-field' }, h('span', { class: 'dg-field-l' }, it.label, h('span', { class: 'dg-src muted', 'data-src': it.k }, auto ? SRC[auto.src] || '' : '')), inp);
      })));
    els.side.replaceChildren(
      selPanel(),
      h('div', { class: 'dg-sec' }, h('div', { class: 'section-title' }, t('Ansicht')),
        seg([['l3', t('Logisch (L3)')], ['l2', t('Geräte (L1/L2)')]], cfg.view, v => {
          setCfg({ view: v });
          // Plan aus den Geräten, der mit einer älteren Version erstellt wurde: Elemente dieser Ansicht gleich nachlesen
          if (cfg.synced_at && !(cfgOf(cur).items || []).some(it => it.view === v)) refreshFromDevices();
        })),
      // Blatt: Seitenverhältnis der Zeichenfläche und Druckformat
      (() => {
        const pg = pageOf(cfg);
        els.pt = h('div', { class: 'muted small' });
        fillPt();
        return h('div', { class: 'dg-sec' }, h('div', { class: 'section-title' }, t('Blatt')),
          seg([['A4', 'A4'], ['A3', 'A3'], ['A2', 'A2'], ['free', t('frei')]], pg.fmt, v => setCfg({ page: { ...pg, fmt: v } })),
          pg.fmt !== 'free' ? seg([['auto', t('Automatisch')], ['landscape', t('Quer')], ['portrait', t('Hoch')]], pg.orient, v => setCfg({ page: { ...pg, orient: v } })) : null,
          els.pt);
      })(),
      cfg.module === 'none'
        ? h('div', { class: 'dg-sec' }, h('div', { class: 'section-title' }, t('Aus den Geräten')),
          h('div', { class: 'muted small' }, cfg.synced_at ? t('Zuletzt gelesen {0} · {1}', new Date(cfg.synced_at).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' }), (cfg.sources || []).join(', ')) : t('Frei gezeichnet – noch nicht aus Geräten gelesen')),
          h('button', { class: 'btn small-btn', onclick: refreshFromDevices, title: t('Geräte aus OPNsense und UniFi neu lesen: Namen, Modelle, Adressen, Uplinks – deine Lage und von Hand geänderte Texte bleiben') }, icon('mdi-refresh', '', 'sm'), ` ${t('Aus den Geräten aktualisieren')}`),
          cfg.synced_at ? h('button', { class: 'btn small-btn', onclick: rebuildFromDevices, title: t('Beide Ansichten komplett neu zeichnen – eigene Elemente und Verschiebungen fallen weg') }, icon('mdi-restore', '', 'sm'), ` ${t('Neu aus den Geräten aufbauen …')}`) : null,
          h('div', { class: 'muted small' }, t('Aktualisieren behält deine Anordnung und alles, was du selbst gezeichnet hast. Neu aufbauen verwirft beides.')))
        : h('div', { class: 'dg-sec' }, h('div', { class: 'section-title' }, t('Baustein: Standort-Kern')),
          variant(t('Provider'), 'isp', [[1, t('einer')], [2, t('zwei')]]),
          variant(t('Firewall'), 'fw', [[1, t('einzeln')], [2, t('HA-Paar')]]),
          variant(t('Core'), 'core', [[1, t('einzeln')], [2, t('Stack')]]),
          variant(t('Out-of-Band'), 'oob', [[0, t('aus')], [1, t('an')]])),
      h('div', { class: 'dg-sec' }, h('div', { class: 'section-title' }, t('Werte')),
        field(t('Standort'), locSel, t('Name, Kürzel und Management-IPs kommen aus dem Netzplan')),
        cfg.module === 'none' ? null : field(t('Namensmuster'), naming, t('{code} = Standort-Kürzel, {role} = FW/CS/OOB, {nr} = 01, 02 …')),
        h('div', { class: 'dg-check' }),
        ...valueRows));
    els.check = els.side.querySelector('.dg-check');
    els.side.scrollTop = scroll;
    paintCheck();
  }
  function refreshHints() {
    const get = getter(cur);
    const SRC = { netzplan: t('aus Netzplan'), muster: t('aus Namensmuster') };
    const req = new Set(fieldsOf(cfgOf(cur)).flatMap(g => g.items.filter(i => i.req).map(i => i.k)));
    els.side.querySelectorAll('input[data-k]').forEach(inp => {
      const k = inp.dataset.k;
      const r = get(k);
      const manual = (cur.vals?.[k] ?? '') !== '';
      if (inp !== document.activeElement || !manual) inp.placeholder = !manual && r.text ? r.text : (req.has(k) ? t('fehlt') : '');
      inp.classList.toggle('dg-miss', req.has(k) && !r.text);
      const s = els.side.querySelector(`[data-src="${CSS.escape(k)}"]`);
      if (s) s.textContent = !manual && r.text ? SRC[r.src] || '' : '';
    });
  }
  function paintCheck() {
    if (!els.check) return;
    const miss = els.missing || [];
    const labels = Object.fromEntries(fieldsOf(cfgOf(cur)).flatMap(g => g.items.map(i => [i.k, `${g.title} · ${i.label}`])));
    els.check.replaceChildren(miss.length
      ? h('div', { class: 'dg-warn' }, h('div', { class: 'dg-warn-t' }, icon('mdi-alert-outline', '', 'sm'), miss.length === 1 ? t('1 Platzhalter ist noch leer') : t('{0} Platzhalter sind noch leer', miss.length)),
        h('div', { class: 'dg-miss-list' }, ...miss.map(k => h('button', { type: 'button', class: 'chip', onclick: () => focusField(k) }, labels[k] || k))))
      : h('div', { class: 'dg-ok' }, icon('mdi-check-circle-outline', '', 'sm'), ' ', t('Alle Pflicht-Platzhalter sind befüllt')));
  }

  // ---- Anlegen, Umbenennen, Löschen, Export
  function newDialog() {
    const locs = [...model().locations.values()].filter(x => visibleTenant(x.tenant_id ?? null)).sort((a, b) => a.name.localeCompare(b.name));
    const name = input('', { placeholder: t('z. B. Standort-Kern {0}', locs[0]?.code || 'ABC') });
    const loc = selectEl([['', t('– kein Standort –')], ...locs.map(x => [String(x.id), x.code ? `${x.name} (${x.code})` : x.name])], locs.length === 1 ? String(locs[0].id) : '');
    const kind = selectEl([['block', t('Baustein „Standort-Kern“ (Varianten umschaltbar)')], ['devices', t('Aus den Geräten zeichnen (OPNsense, UniFi)')], ['empty', t('Leer – frei zeichnen')]], 'devices');
    const m = openModal({ title: t('Diagramm anlegen'), body: h('div', {}, field(t('Name'), name), field(t('Standort'), loc, t('Daten des Standorts füllen die Platzhalter')),
      field(t('Inhalt'), kind, t('„Aus den Geräten“ liest Firewall, Gateways, Netze und den Baum der Switches und Access Points samt Uplinks und zeichnet ihn nach dem Blueprint')) ) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Anlegen'), async () => {
      const l = loc.value ? model().locations.get(Number(loc.value)) : null;
      try {
        let config = DEFAULT_CONFIG;
        if (kind.value === 'empty') config = { ...DEFAULT_CONFIG, module: 'none', view: 'l2', items: [] };
        if (kind.value === 'devices') {
          const topo = await fetchTopology();
          const b = buildFromTopology(topo);
          config = { ...DEFAULT_CONFIG, module: 'none', view: 'l2', items: b.items, axis: b.axis, axis3: b.axis3, synced_at: new Date().toISOString(), sources: topo.sources.map(x => `${x.name} (${x.kind})`) };
        }
        const defName = kind.value === 'devices' ? t('Netzplan {0}', l?.code || l?.name || '') : l ? t('Standort-Kern {0}', l.code || l.name) : t('Neues Diagramm');
        const d = await api('POST', `${API}/diagrams`, { name: name.value.trim() || defName.trim(), location_id: loc.value || null, config, vals: {} });
        list.push(d); cur = d; remember(); hist = []; fut = []; sel = new Set(); m.close(); paint();
      } catch (e) { toast(e.message || String(e), 'error'); }
    })));
    setTimeout(() => name.focus(), 50);
  }
  function renameDialog() {
    const name = input(cur.name);
    const m = openModal({ title: t('Diagramm umbenennen'), body: h('div', {}, field(t('Name'), name)) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Speichern'), async () => {
      if (!name.value.trim()) return toast(t('Name fehlt'), 'error');
      cur.name = name.value.trim(); m.close(); await saveNow(); paint();
    })));
    setTimeout(() => name.select(), 50);
  }
  async function remove() {
    if (!await confirmDialog({ message: t('Diagramm „{0}“ löschen? Das lässt sich nicht rückgängig machen.', cur.name) })) return;
    try { await api('DELETE', `${API}/diagrams/${cur.id}`); list = list.filter(d => d !== cur); cur = list[0] || null; remember(); paint(); toast(t('Diagramm gelöscht')); } catch (e) { toast(e.message || String(e), 'error'); }
  }
  const cleanSvg = th => draw(cfgOf(cur), getter(cur), { name: cur.name, stamp: stamp(), theme: th }).svg;
  const fileName = ext => `${(cur.name || 'diagramm').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'diagramm'}.${ext}`;
  const download = (blob, name) => { const a = h('a', { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
  const exportSvg = () => download(new Blob([cleanSvg(theme)], { type: 'image/svg+xml' }), fileName('svg'));
  function exportPng() {
    const img = new Image();
    img.onload = () => {
      const s = 4; // hochauflösend
      const c = document.createElement('canvas'); c.width = img.width * s; c.height = img.height * s;
      const g = c.getContext('2d'); g.scale(s, s); g.drawImage(img, 0, 0);
      c.toBlob(b => download(b, fileName('png')), 'image/png');
    };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cleanSvg(theme))}`;
  }
  function printIt() {
    const R = draw(cfgOf(cur), getter(cur), { name: cur.name, stamp: stamp(), theme: 'light' });
    const svg = R.svg;
    const f = h('iframe', { style: 'position:fixed;right:0;bottom:0;width:0;height:0;border:0' });
    document.body.append(f);
    const d = f.contentDocument;
    const pg = R.page;
    const fm = pg.fmt === 'free' ? 'A3' : pg.fmt;
    const [pw, ph] = pg.orient === 'portrait' ? [PAGES[fm][1], PAGES[fm][0]] : PAGES[fm];
    d.open(); d.write(`<!DOCTYPE html><html><head><title>${cur.name.replace(/[<&]/g, '')}</title><style>@page{size:${fm} ${pg.orient};margin:10mm}html,body{margin:0}svg{display:block;width:${pw - 20}mm;height:${ph - 20}mm}</style></head><body>${svg}</body></html>`); d.close();
    setTimeout(() => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 1000); }, 150);
  }
  // Zoom nur anpassen, nicht neu zeichnen
  const setZoom = z => { zoom = z; fit(); };
  let zp = null;
  const zoomStep = f => zp?.zoomAt((els.z || 1) * f);

  // ---- Aufbau
  function paint() {
    if (!root) return;
    closePop();
    if (!cur) {
      Object.keys(els).forEach(k => delete els[k]);
      root.replaceChildren(h('div', { class: 'ipam-detail full dg-root' }, h('div', { class: 'ipam-dhead' }, h('div', { class: 'ipam-dtitle' }, icon('mdi-sitemap-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Diagramme')))),
        h('div', { class: 'dg-empty' }, h('p', {}, t('Noch kein Diagramm. Ein Diagramm setzt sich aus Bausteinen zusammen; Namen und Adressen kommen aus dem Netzplan oder werden von Hand ergänzt.')),
          h('button', { class: 'btn', onclick: newDialog }, t('Diagramm anlegen …')))));
      return;
    }
    const pick = selectEl(list.map(d => [String(d.id), d.name]), String(cur.id));
    pick.addEventListener('change', async () => { if (saveTimer) await saveNow(); cur = list.find(d => d.id === Number(pick.value)); remember(); status = ''; hist = []; fut = []; sel = new Set(); paint(); });
    els.status = h('span', { class: 'muted small dg-status' }, status);
    els.zoomLbl = h('button', { class: 'btn small-btn dg-zoom-l', onclick: () => zp?.zoomAt(1), title: t('Auf 100 % (Taste 1)') }, '');
    els.fitBtn = h('button', { class: 'icon-btn', onclick: () => setZoom('fit'), title: t('Ganzes Blatt einpassen (Taste 0)') }, icon('mdi-fit-to-page-outline', '', 'sm'));
    els.paper = h('div', { class: 'dg-paper' });
    els.canvas = h('div', { class: `dg-canvas${tool === 'link' ? ' linking' : ''}`, tabindex: '0' }, els.paper);
    els.canvas.addEventListener('pointerdown', onDown);
    els.canvas.addEventListener('contextmenu', ev => { ev.preventDefault(); contextMenu(ev); });
    zp?.detach();
    zp = attachZoomPan(els.canvas, { svg: () => els.paper.firstElementChild, get: () => els.z || 1, set: z => setZoom(Math.min(ZMAX, Math.max(ZMIN, z))) });
    els.tools = h('div', { class: 'dg-tools' });
    els.side = h('div', { class: 'dg-side' });
    const btn = (ic, title, on) => h('button', { class: 'icon-btn', title, onclick: on }, icon(ic, '', 'sm'));
    root.replaceChildren(h('div', { class: 'ipam-detail full dg-root' },
      h('div', { class: 'ipam-dhead dg-head' },
        h('button', { class: `icon-btn${sideOn ? ' on' : ''}`, title: sideOn ? t('Seitenleiste ausblenden') : t('Seitenleiste einblenden'), onclick: () => { sideOn = !sideOn; try { localStorage.setItem(SIDE_KEY, sideOn ? 'on' : 'off'); } catch { /* egal */ } paint(); } }, icon(sideOn ? 'mdi-dock-left' : 'mdi-page-layout-sidebar-left', '', 'sm')),
        h('div', { class: 'ipam-dtitle' }, icon('mdi-sitemap-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Diagramme'))),
        pick,
        btn('mdi-plus', t('Diagramm anlegen …'), newDialog),
        btn('mdi-pencil-outline', t('Umbenennen …'), renameDialog),
        btn('mdi-trash-can-outline', t('Löschen …'), remove),
        els.status,
        h('span', { class: 'dg-spacer' }),
        h('div', { class: 'dg-zoom', title: t('Mausrad zoomt an der Mausposition · mittlere Maustaste oder Leertaste + Ziehen verschiebt') }, btn('mdi-minus', t('Verkleinern (−)'), () => zoomStep(1 / 1.2)), els.zoomLbl, btn('mdi-plus', t('Vergrößern (+)'), () => zoomStep(1.2)), els.fitBtn),
        h('div', { class: 'seg small', title: t('Farbgebung des Diagramms – gilt auch für den Export') }, ...[['dark', t('Dunkel')], ['light', t('Hell')]].map(([v, l]) => h('button', { class: v === theme ? 'on' : '', onclick: () => setTheme(v) }, l))),
        h('button', { class: 'btn small-btn', onclick: printIt, title: t('Druckt immer hell auf weißem Papier') }, icon('mdi-printer-outline', '', 'sm'), ` ${t('Drucken')}`),
        h('button', { class: 'btn small-btn', onclick: exportSvg }, icon('mdi-download', '', 'sm'), ' SVG'),
        h('button', { class: 'btn small-btn', onclick: exportPng }, icon('mdi-download', '', 'sm'), ' PNG')),
      h('div', { class: `dg-body${sideOn ? '' : ' side-off'}` }, els.side, h('div', { class: 'dg-main' }, els.tools, els.canvas))));
    ro.disconnect(); ro.observe(els.canvas);
    paintTools();
    paintSide();
    paintCanvas();
  }
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  document.addEventListener('keydown', ev => { if (root?.isConnected && els.canvas?.isConnected && (document.activeElement === els.canvas || document.activeElement === document.body)) onKey(ev); });

  return {
    async render(r) {
      const first = root !== r;
      root = r;
      if (list === null) { await load(); paint(); return; }
      if (first) { paint(); return; }
      if (drag) return;
      paintCanvas(); if (els.side && !els.side.contains(document.activeElement)) paintSide(); else if (els.side) refreshHints();
    },
    isBusy: () => saving || !!saveTimer || !!drag || !!(els.side && els.side.contains(document.activeElement)) || !!pop,
    // nach Rückgängig/Zeitmaschine: Pläne neu laden
    async reload() { if (list === null || !root) return; await load(); paint(); }
  };
}
