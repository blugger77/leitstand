// Netzwerk-Diagramme im Netzplan: Bausteine mit Varianten, Platzhalter für Namen/Adressen,
// Werte aus dem Netzplan oder von Hand, Zeichnung auf festem Raster (SVG), Legende, Export.
import { t, locale } from './i18n.js';
import { SYMBOLS, SYMBOL_NAMES } from './diagram-symbols.js';

const G = 10; // Rastermaß in Pixeln; alle Lagen sind ganze bzw. halbe Rastereinheiten
const W = 120; // Blattbreite in Rastereinheiten
const C = W / 2; // Mittelachse
const ICON = 6; // Symbolgröße in Rastereinheiten

export const DEFAULT_CONFIG = { module: 'site-core', view: 'l3', isp: 2, fw: 2, core: 2, oob: 1, naming: '{code}-{role}{nr}' };
const ROLE = { fw: 'FW', core: 'CS', oob: 'OOB' };

// Linienarten (Legende zeigt nur die verwendeten); Farbe kommt aus der Farbgebung (dunkel/hell)
const LINES = {
  primary: { label: 'Primär', c: 'line', width: 1.25, dash: '' },
  backup: { label: 'Backup – nur bei Ausfall des primären Wegs', c: 'line', width: 1.25, dash: '6 4' },
  ha: { label: 'HA / Synchronisation', c: 'ha', width: 1, dash: '1.5 3' },
  stack: { label: 'Stack', c: 'stack', width: 2.2, dash: '' },
  internet: { label: 'Internet / Provider-Strecke', c: 'inet', width: 1, dash: '7 3 1.5 3' },
  mgmt: { label: 'Management (Out-of-Band)', c: 'mgmt', width: 1, dash: '' }
};
// Farbgebung: dunkel für den Leitstand, hell (invertiert) für Druck und Weitergabe – gedämpfte Töne
export const THEMES = {
  dark: { bg: '#141920', text: '#d3d9e0', title: '#eef2f6', meta: '#8b95a0', role: '#7fa5ca', isp: '#cf8b84', host2: '#99a3ad', sub: '#a9b2bb', mono: '#c0c8d0', ph: '#d4a24c',
    frame: '#3a444f', frameL: '#7e8893', legend: '#1a2028', legendS: '#323b45', pill: '#2a1f21', pillS: '#6a4542', pillT: '#d08c85', lnl: '#c7a06d',
    line: '#a7b0ba', ha: '#c09157', stack: '#6f9bc5', inet: '#c77a72', mgmt: '#7fb0a8' },
  light: { bg: '#ffffff', text: '#2b333c', title: '#1f2730', meta: '#5b6570', role: '#3f6f9c', isp: '#a2544e', host2: '#5b6570', sub: '#4b5560', mono: '#3b444d', ph: '#b07a1e',
    frame: '#b9c0c8', frameL: '#7a838d', legend: '#f6f7f9', legendS: '#c9ced5', pill: '#f7eceb', pillS: '#d6b3ae', pillT: '#a2544e', lnl: '#6b5232',
    line: '#4a5563', ha: '#a3743f', stack: '#3f6f9c', inet: '#b0605a', mgmt: '#5f8f88' }
};

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const pad2 = n => String(n).padStart(2, '0');
const range = n => Array.from({ length: n }, (_, i) => i + 1);

// Felder (Platzhalter) des Bausteins je nach Variante – req = Pflicht für die Standard-Prüfung
export function fieldsOf(cfg) {
  const groups = [{ title: t('Standort'), items: [{ k: 'site.name', label: t('Name'), req: true }, { k: 'site.code', label: t('Kürzel'), req: true }] }];
  for (const i of range(cfg.isp)) groups.push({ title: t('Provider {0}', i), items: [{ k: `isp${i}.name`, label: t('Name des Providers'), req: true }, { k: `isp${i}.vlan`, label: t('Transit-VLAN (optional)') }, { k: `isp${i}.net`, label: t('Transit-Netz (optional)') }] });
  const dev = (p, n, title) => {
    const items = [{ k: `${p}.model`, label: t('Modell'), req: true }];
    for (const i of range(n)) items.push({ k: `${p}${i}.hostname`, label: n > 1 ? t('Hostname {0}', i) : t('Hostname'), req: true }, { k: `${p}${i}.mgmt_ip`, label: n > 1 ? t('Management-IP {0}', i) : t('Management-IP'), req: true });
    groups.push({ title, items });
  };
  dev('fw', cfg.fw, cfg.fw > 1 ? t('Firewall-Paar (HA)') : t('Firewall'));
  dev('core', cfg.core, cfg.core > 1 ? t('Core-Stack') : t('Core-Switch'));
  if (cfg.oob) dev('oob', cfg.core, t('Out-of-Band'));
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
    m = /^(fw|core|oob)(\d)\.mgmt_ip$/.exec(k);
    if (m) {
      const host = get(`${m[1]}${m[2]}.hostname`).text;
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

// ---------- Zeichnen ----------
// Zeilen bestehen aus Teilen: Text oder { k: Platzhalter }; fehlende Platzhalter werden markiert.
export function draw(cfg, get, meta = {}) {
  const u = v => +(v * G).toFixed(1);
  const out = [];
  const missing = new Set();
  const usedLines = new Set();
  const usedSyms = new Set();
  const optional = new Set(fieldsOf(cfg).flatMap(g => g.items.filter(i => !i.req).map(i => i.k)));
  const l2 = cfg.view === 'l2';

  const seg = p => {
    if (typeof p === 'string') return esc(p);
    const r = get(p.k);
    if (r.text) return `<tspan data-ph="${p.k}">${esc(r.text)}</tspan>`;
    if (!optional.has(p.k)) missing.add(p.k);
    return `<tspan class="ph" data-ph="${p.k}">‹${esc(p.k)}›</tspan>`;
  };
  const has = k => !!get(k).text;
  const text = (x, y, parts, cls = '', anchor = 'start') => out.push(`<text x="${u(x)}" y="${u(y)}" class="${cls}" text-anchor="${anchor}">${parts.map(seg).join('')}</text>`);

  // Knoten: Symbol + Beschriftung (seitlich, bei Paaren gespiegelt nach außen)
  const nodes = {};
  const node = (id, sym, x, y, side, lines, focus) => {
    usedSyms.add(sym);
    nodes[id] = { x, y };
    out.push(`<g class="dg-node" data-focus="${focus || ''}" transform="translate(${u(x - ICON / 2)},${u(y)})"><g transform="scale(${(ICON * G / 60).toFixed(3)})">${SYMBOLS[sym].svg()}</g></g>`);
    const all = lines.filter(Boolean);
    // Paar: Beschriftung gespiegelt nach außen; Einzelgerät auf der Achse: links Rolle/Name, rechts der Rest
    const cut = side === 'split' ? all.findIndex((l, i) => i > 0 && l.right) : -1;
    const parts = side === 'split' ? [['left', all.slice(0, cut < 0 ? Math.ceil(all.length / 2) : cut)], ['right', all.slice(cut < 0 ? Math.ceil(all.length / 2) : cut)]] : [[side, all]];
    for (const [sd, ls] of parts) {
      const lx = sd === 'left' ? x - ICON / 2 - 1.2 : x + ICON / 2 + 1.2;
      const anchor = sd === 'left' ? 'end' : 'start';
      let ly = y + 1.2;
      ls.forEach((ln, i) => { const first = i === 0 && sd !== 'right' || (i === 0 && side !== 'split'); text(lx, ly, ln.parts, ln.cls || (first ? 'role' : ''), anchor); ly += i === 0 && first ? 1.7 : 1.55; });
    }
  };
  const sideOf = (i, n) => (n === 1 ? 'split' : i === 1 ? 'left' : 'right');
  const xs = (n, d) => (n === 1 ? [C] : [C - d, C + d]);

  // Verbindungen: rechtwinklig mit runden Ecken, Anschlusspunkte je Seite verteilt
  const links = [];
  const link = (a, b, style) => links.push({ a, b, style });
  const paintLinks = () => {
    const outBy = {}, inBy = {};
    for (const l of links) { (outBy[l.a] ||= []).push(l); (inBy[l.b] ||= []).push(l); }
    const spread = (list, key, other) => {
      list.sort((p, q) => nodes[p[other]].x - nodes[q[other]].x);
      list.forEach((l, i) => { l[key] = (i - (list.length - 1) / 2) * 1.5; });
    };
    Object.values(outBy).forEach(list => spread(list, 'dx1', 'b'));
    Object.values(inBy).forEach(list => spread(list, 'dx2', 'a'));
    for (const l of links) {
      const A = nodes[l.a], B = nodes[l.b];
      const x1 = A.x + l.dx1, y1 = A.y + ICON, x2 = B.x + l.dx2, y2 = B.y;
      const ym = Math.round((y1 + y2) / 2);
      const r = 0.8;
      let d;
      if (Math.abs(x1 - x2) < 0.01) d = `M${u(x1)},${u(y1)} V${u(y2)}`;
      else {
        const s = x2 > x1 ? 1 : -1;
        d = `M${u(x1)},${u(y1)} V${u(ym - r)} Q${u(x1)},${u(ym)} ${u(x1 + s * r)},${u(ym)} H${u(x2 - s * r)} Q${u(x2)},${u(ym)} ${u(x2)},${u(ym + r)} V${u(y2)}`;
      }
      usedLines.add(l.style);
      out.unshift(`<path d="${d}" class="ln ln-${l.style}"/>`);
    }
  };
  // waagrechte Verbindung zwischen zwei Knoten derselben Ebene (HA, Stack)
  const hlink = (a, b, dy, style, label) => {
    const A = nodes[a], B = nodes[b];
    const x1 = A.x + ICON / 2, x2 = B.x - ICON / 2, y = A.y + dy;
    usedLines.add(style);
    out.unshift(`<path d="M${u(x1)},${u(y)} H${u(x2)}" class="ln ln-${style}"/>`);
    if (label) text((x1 + x2) / 2, y - 0.45, [label], 'lnlabel', 'middle');
  };

  // Ebenen (obere Kante der Symbole, in Rastereinheiten)
  const Y = { inet: 9, isp: 20, fw: 40, core: 58, oob: 76 };
  const fwN = l2 ? cfg.fw : 1, coreN = l2 ? cfg.core : 1;
  const fwX = xs(fwN, 16), coreX = xs(coreN, 16);
  const ispX = xs(cfg.isp, l2 && cfg.fw === 2 && cfg.isp === 2 ? 16 : 24);
  const oobN = cfg.oob ? cfg.core : 0;
  const oobX = xs(oobN || 1, 16);
  const bottom = (oobN ? Y.oob + ICON + 5 : Y.core + ICON + 5) + 1;

  // Kopf: Titel des Plans
  text(3, 4.3, [meta.name || t('Diagramm')], 'title');
  text(3, 6.0, [t('Standort'), ': ', { k: 'site.name' }, ' (', { k: 'site.code' }, ')'], 'meta');
  text(3, 7.5, [l2 ? t('Ansicht: Geräte (L1/L2)') : t('Ansicht: Logisch (L3)'), meta.stamp ? ` · ${meta.stamp}` : ''], 'meta');

  // Verantwortungsbereiche
  out.push(`<rect x="${u(2)}" y="${u(16.5)}" width="${u(W - 4)}" height="${u(14.5)}" rx="${u(0.8)}" class="frame"/>`);
  text(3.2, 18.3, [t('Verantwortung: Provider')], 'frame-l');
  out.push(`<rect x="${u(2)}" y="${u(34)}" width="${u(W - 4)}" height="${u(bottom - 34)}" rx="${u(0.8)}" class="frame"/>`);
  text(3.2, 35.8, [t('Verantwortung: Standort'), ' · ', { k: 'site.name' }], 'frame-l');

  // Internet
  const pw = cfg.isp === 2 ? (ispX[1] - ispX[0]) + 16 : 24;
  out.push(`<rect x="${u(C - pw / 2)}" y="${u(Y.inet)}" width="${u(pw)}" height="${u(4)}" rx="${u(1)}" class="pill"/>`);
  text(C, Y.inet + 2.55, [t('Öffentliches Internet')], 'pill-t', 'middle');
  usedLines.add('internet');
  for (const x of ispX) out.unshift(`<path d="M${u(x)},${u(Y.inet + 4)} V${u(Y.isp)}" class="ln ln-internet"/>`);

  // Provider
  ispX.forEach((x, idx) => {
    const i = idx + 1;
    const transit = has(`isp${i}.vlan`) || has(`isp${i}.net`)
      ? { parts: [t('Transit'), ': ', ...(has(`isp${i}.vlan`) ? ['VLAN ', { k: `isp${i}.vlan` }] : []), has(`isp${i}.vlan`) && has(`isp${i}.net`) ? ' · ' : '', ...(has(`isp${i}.net`) ? [{ k: `isp${i}.net` }] : [])], cls: 'mono' } : null;
    node(`isp${i}`, 'router', x, Y.isp, sideOf(i, cfg.isp), [
      { parts: [cfg.isp > 1 ? t('Provider {0}', i) : t('Provider')], cls: 'role isp' },
      { parts: [{ k: `isp${i}.name` }], cls: 'host' },
      { parts: [t('Provider-CPE')], cls: 'sub', right: true },
      transit
    ], `isp${i}.name`);
  });

  // Firewall
  if (l2) fwX.forEach((x, idx) => {
    const i = idx + 1;
    node(`fw${i}`, 'firewall', x, Y.fw, sideOf(i, fwN), [
      { parts: [t('Firewall'), fwN > 1 ? ` · ${i === 1 ? t('aktiv') : t('Standby')}` : ''] },
      { parts: [{ k: `fw${i}.hostname` }], cls: 'host' },
      { parts: [{ k: 'fw.model' }], cls: 'sub', right: true },
      { parts: [{ k: `fw${i}.mgmt_ip` }], cls: 'mono' }
    ], `fw${i}.hostname`);
  });
  else node('fw1', 'firewall', C, Y.fw, 'split', [
    { parts: [cfg.fw > 1 ? t('Firewall-Cluster') : t('Firewall')] },
    ...range(cfg.fw).map(i => ({ parts: [{ k: `fw${i}.hostname` }, cfg.fw > 1 ? (i === 1 ? ' (P)' : ' (S)') : ''], cls: i === 1 ? 'host' : 'host2' })),
    { parts: [cfg.fw > 1 ? '2 × ' : '', { k: 'fw.model' }], cls: 'sub', right: true },
    ...range(cfg.fw).map(i => ({ parts: [{ k: `fw${i}.mgmt_ip` }], cls: 'mono' }))
  ], 'fw1.hostname');

  // Core
  if (l2) coreX.forEach((x, idx) => {
    const i = idx + 1;
    node(`core${i}`, 'core', x, Y.core, sideOf(i, coreN), [
      { parts: [t('Core-Switch'), coreN > 1 ? ` · ${t('Stack-Mitglied {0}', i)}` : ''] },
      { parts: [{ k: `core${i}.hostname` }], cls: 'host' },
      { parts: [{ k: 'core.model' }], cls: 'sub', right: true },
      { parts: [{ k: `core${i}.mgmt_ip` }], cls: 'mono' }
    ], `core${i}.hostname`);
  });
  else node('core1', 'core', C, Y.core, 'split', [
    { parts: [cfg.core > 1 ? t('Core-Stack') : t('Core-Switch')] },
    ...range(cfg.core).map(i => ({ parts: [{ k: `core${i}.hostname` }], cls: i === 1 ? 'host' : 'host2' })),
    { parts: [cfg.core > 1 ? '2 × ' : '', { k: 'core.model' }], cls: 'sub', right: true },
    ...range(cfg.core).map(i => ({ parts: [{ k: `core${i}.mgmt_ip` }], cls: 'mono' }))
  ], 'core1.hostname');

  // Out-of-Band
  if (oobN) oobX.forEach((x, idx) => {
    const i = idx + 1;
    node(`oob${i}`, 'console', x, Y.oob, sideOf(i, oobN), [
      { parts: [t('Out-of-Band')] },
      { parts: [{ k: `oob${i}.hostname` }], cls: 'host' },
      { parts: [{ k: 'oob.model' }], cls: 'sub', right: true },
      { parts: [{ k: `oob${i}.mgmt_ip` }], cls: 'mono' }
    ], `oob${i}.hostname`);
  });

  // Verbindungen nach Variante
  const fwIds = range(fwN).map(i => `fw${i}`), coreIds = range(coreN).map(i => `core${i}`);
  range(cfg.isp).forEach(i => {
    if (fwIds.length === 1) link(`isp${i}`, 'fw1', i === 1 ? 'primary' : 'backup');
    else if (cfg.isp === 2) link(`isp${i}`, `fw${i}`, i === 1 ? 'primary' : 'backup');
    else { link('isp1', 'fw1', 'primary'); link('isp1', 'fw2', 'backup'); }
  });
  if (fwIds.length === coreIds.length) fwIds.forEach((f, i) => link(f, coreIds[i], i === 0 ? 'primary' : 'backup'));
  else if (fwIds.length === 2) fwIds.forEach((f, i) => link(f, 'core1', i === 0 ? 'primary' : 'backup'));
  else coreIds.forEach((c, i) => link('fw1', c, i === 0 ? 'primary' : 'backup'));
  if (oobN) range(oobN).forEach(i => link(coreIds[Math.min(i, coreIds.length) - 1], `oob${i}`, 'mgmt'));
  paintLinks();
  if (l2 && fwN === 2) { hlink('fw1', 'fw2', 2.2, 'ha', t('HA1 · Steuerung')); hlink('fw1', 'fw2', 4.2, 'ha', t('HA2 · Daten')); }
  if (l2 && coreN === 2) { hlink('core1', 'core2', 2.2, 'stack', t('Stack')); hlink('core1', 'core2', 4.4, 'ha', t('Dual-Active-Erkennung')); }

  // Legende: Linien links, Symbole rechts – nur was im Plan vorkommt
  const ly = bottom + 2;
  const lines = Object.keys(LINES).filter(k => usedLines.has(k));
  const syms = Object.keys(SYMBOLS).filter(k => usedSyms.has(k));
  const rows = Math.max(lines.length, syms.length);
  const lh = 2 + rows * 1.8 + 0.8;
  out.push(`<rect x="${u(2)}" y="${u(ly)}" width="${u(W - 4)}" height="${u(lh)}" rx="${u(0.8)}" class="legend"/>`);
  text(3.2, ly + 1.6, [t('Legende')], 'frame-l');
  lines.forEach((k, i) => {
    const y = ly + 3.2 + i * 1.8;
    out.push(`<path d="M${u(3.5)},${u(y - 0.35)} H${u(9.5)}" class="ln ln-${k}"/>`);
    text(10.8, y, [t(LINES[k].label)], 'leg');
  });
  syms.forEach((k, i) => {
    const y = ly + 2.2 + i * 1.8;
    out.push(`<g transform="translate(${u(60)},${u(y)}) scale(${(1.4 * G / 60).toFixed(3)})">${SYMBOLS[k].svg()}</g>`);
    text(62.2, y + 1.05, [t(SYMBOL_NAMES[k])], 'leg');
  });

  const H = ly + lh + 2;
  const P = THEMES[meta.theme] || THEMES.dark;
  const css = `
    text{font-family:Inter,"Segoe UI",Arial,sans-serif;font-size:12px;fill:${P.text}}
    .title{font-size:17px;font-weight:700;fill:${P.title}}.meta{font-size:11.5px;fill:${P.meta}}
    .role{font-size:12.5px;fill:${P.role};font-weight:600}.role.isp{fill:${P.isp}}
    .host{font-weight:700}.host2{font-weight:600;fill:${P.host2}}.sub{fill:${P.sub}}.mono{font-family:"JetBrains Mono",Consolas,monospace;font-size:11.5px;fill:${P.mono}}
    .ph{fill:${P.ph};font-style:italic;font-weight:600}
    .frame{fill:none;stroke:${P.frame};stroke-width:.8;stroke-dasharray:5 4}.frame-l{font-size:12px;fill:${P.frameL};letter-spacing:.04em}.frame-l,.lnlabel{paint-order:stroke;stroke:${P.bg};stroke-width:5px;stroke-linejoin:round}
    .legend{fill:${P.legend};stroke:${P.legendS};stroke-width:.7}.leg{font-size:11.5px;fill:${P.mono}}
    .pill{fill:${P.pill};stroke:${P.pillS};stroke-width:.8}.pill-t{font-weight:700;fill:${P.pillT};font-size:13px}
    .lnlabel{font-size:10.5px;fill:${P.lnl}}
    .ln{fill:none;shape-rendering:geometricPrecision}${Object.entries(LINES).map(([k, v]) => `.ln-${k}{stroke:${P[v.c]};stroke-width:${v.width};${v.dash ? `stroke-dasharray:${v.dash};` : ''}stroke-linecap:round}`).join('')}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${u(W)} ${u(H)}" width="${u(W)}" height="${u(H)}"><style>${css}</style>`
    + `<rect x="0" y="0" width="${u(W)}" height="${u(H)}" fill="${P.bg}"/>${out.join('')}</svg>`;
  return { svg, missing: [...missing], width: u(W), height: u(H) };
}

// ---------- Oberfläche ----------
export function createDiagramUI(ctx) {
  const { h, api, toast, openModal, confirmDialog, icon, API, footer, field, input, selectEl, visibleTenant } = ctx;
  const model = () => ctx.model();
  const KEY = 'leitstand.ipam.diagram';
  let list = null, cur = null, root = null, saving = false, saveTimer = null, status = '';
  let zoom = 'fit';
  const THEME_KEY = 'leitstand.ipam.diagram.theme';
  let theme = (() => { try { return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; } })();
  const setTheme = v => { theme = v; try { localStorage.setItem(THEME_KEY, v); } catch { /* egal */ } paint(); };
  const els = {};

  const locOf = d => (d?.location_id ? model().locations.get(d.location_id) : null);
  const cfgOf = d => ({ ...DEFAULT_CONFIG, ...(d?.config || {}) });
  const getter = d => resolver(cfgOf(d), d.vals, { location: locOf(d), addrs: [...model().addrs.values()] });
  const stamp = () => new Date().toLocaleDateString(locale(), { dateStyle: 'medium' });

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

  const setCfg = patch => { cur.config = { ...cfgOf(cur), ...patch }; queueSave(); paintSide(); paintCanvas(); };
  const setVal = (k, v) => { cur.vals = { ...(cur.vals || {}) }; if (v) cur.vals[k] = v; else delete cur.vals[k]; queueSave(); paintCanvas(); paintCheck(); };

  // ---- Zeichenfläche
  let lastSvg = '';
  function paintCanvas() {
    if (!els.paper || !cur) return;
    const r = draw(cfgOf(cur), getter(cur), { name: cur.name, stamp: stamp(), theme });
    lastSvg = r.svg;
    els.paper.innerHTML = r.svg;
    const svg = els.paper.firstElementChild;
    els.size = r;
    fit();
    els.zoomLbl.textContent = zoom === 'fit' ? t('Einpassen') : `${Math.round(zoom * 100)} %`;
    els.missing = r.missing;
    paintCheck();
  }
  // Einpassen: ganzes Blatt sichtbar (Breite und Höhe), sonst fester Maßstab
  function fit() {
    const svg = els.paper?.firstElementChild;
    if (!svg || !els.size) return;
    const box = els.paper.parentElement;
    const cw = box.clientWidth - 36, ch = box.clientHeight - 36;
    const z = zoom === 'fit' ? Math.max(0.2, Math.min(cw / els.size.width, ch / els.size.height)) : zoom;
    svg.style.width = `${Math.round(els.size.width * z)}px`;
    svg.style.height = `${Math.round(els.size.height * z)}px`;
  }
  const ro = new ResizeObserver(() => { if (zoom === 'fit') fit(); });
  function focusField(k) {
    const inp = els.side?.querySelector(`[data-k="${CSS.escape(k)}"]`);
    if (!inp) return;
    inp.scrollIntoView({ block: 'center', behavior: 'smooth' });
    inp.focus();
    inp.classList.add('dg-flash'); setTimeout(() => inp.classList.remove('dg-flash'), 900);
  }

  // ---- Seitenleiste
  const seg = (opts, val, on) => h('div', { class: 'seg small dg-seg' }, ...opts.map(([v, l]) => h('button', { type: 'button', class: v === val ? 'on' : '', onclick: () => on(v) }, l)));
  function paintSide() {
    if (!els.side) return;
    if (els.side.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') { paintCheck(); return; }
    const cfg = cfgOf(cur);
    const get = getter(cur);
    const locs = [...model().locations.values()].filter(x => visibleTenant(x.tenant_id ?? null)).sort((a, b) => a.name.localeCompare(b.name));
    const locSel = selectEl([['', t('– kein Standort –')], ...locs.map(x => [String(x.id), x.code ? `${x.name} (${x.code})` : x.name])], String(cur.location_id || ''));
    locSel.addEventListener('change', () => { cur.location_id = locSel.value ? Number(locSel.value) : null; queueSave(); paintSide(); paintCanvas(); });
    const naming = input(cfg.naming, { class: 'mono', placeholder: '{code}-{role}{nr}' });
    naming.addEventListener('input', () => { cur.config = { ...cfgOf(cur), naming: naming.value }; queueSave(); paintCanvas(); refreshHints(); });
    const variant = (label, hint, key, opts) => h('div', { class: 'dg-var' }, h('div', { class: 'dg-var-l' }, h('div', {}, label), hint ? h('div', { class: 'muted small' }, hint) : null), seg(opts, cfg[key], v => setCfg({ [key]: v })));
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
      h('div', { class: 'dg-sec' }, h('div', { class: 'section-title' }, t('Ansicht')),
        seg([['l3', t('Logisch (L3)')], ['l2', t('Geräte (L1/L2)')]], cfg.view, v => setCfg({ view: v }))),
      h('div', { class: 'dg-sec' }, h('div', { class: 'section-title' }, t('Baustein: Standort-Kern')),
        variant(t('Provider'), null, 'isp', [[1, t('einer')], [2, t('zwei')]]),
        variant(t('Firewall'), null, 'fw', [[1, t('einzeln')], [2, t('HA-Paar')]]),
        variant(t('Core'), null, 'core', [[1, t('einzeln')], [2, t('Stack')]]),
        variant(t('Out-of-Band'), null, 'oob', [[0, t('aus')], [1, t('an')]])),
      h('div', { class: 'dg-sec' }, h('div', { class: 'section-title' }, t('Werte')),
        field(t('Standort'), locSel, t('Name, Kürzel und Management-IPs kommen aus dem Netzplan')),
        field(t('Namensmuster'), naming, t('{code} = Standort-Kürzel, {role} = FW/CS/OOB, {nr} = 01, 02 …')),
        h('div', { class: 'dg-check' }),
        ...valueRows));
    els.check = els.side.querySelector('.dg-check');
    paintCheck();
  }
  // Herkunft und „fehlt“-Markierung nachführen, ohne das Feld mit dem Fokus neu zu bauen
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
    const m = openModal({ title: t('Diagramm anlegen'), body: h('div', {}, field(t('Name'), name), field(t('Standort'), loc, t('Daten des Standorts füllen die Platzhalter')),
      h('p', { class: 'muted small' }, t('Startet mit dem Baustein „Standort-Kern“ (Provider, Firewall, Core, Out-of-Band); Varianten stellst du danach um.'))) });
    m.overlay.querySelector('.modal').append(h('div', { class: 'modal-foot' }, footer(m, t('Anlegen'), async () => {
      const l = loc.value ? model().locations.get(Number(loc.value)) : null;
      try {
        const d = await api('POST', `${API}/diagrams`, { name: name.value.trim() || (l ? t('Standort-Kern {0}', l.code || l.name) : t('Neues Diagramm')), location_id: loc.value || null, config: DEFAULT_CONFIG, vals: {} });
        list.push(d); cur = d; remember(); m.close(); paint();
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
  const fileName = ext => `${(cur.name || 'diagramm').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'diagramm'}.${ext}`;
  const download = (blob, name) => { const a = h('a', { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
  const exportSvg = () => download(new Blob([lastSvg], { type: 'image/svg+xml' }), fileName('svg'));
  function exportPng() {
    const img = new Image();
    img.onload = () => {
      const s = 4; // hochauflösend (4-fach)
      const c = document.createElement('canvas'); c.width = img.width * s; c.height = img.height * s;
      const g = c.getContext('2d'); g.scale(s, s); g.drawImage(img, 0, 0);
      c.toBlob(b => download(b, fileName('png')), 'image/png');
    };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(lastSvg)}`;
  }
  // Drucken: immer hell (weißes Papier), ohne Rand, Querformat
  function printIt() {
    const r = draw(cfgOf(cur), getter(cur), { name: cur.name, stamp: stamp(), theme: 'light' });
    const f = h('iframe', { style: 'position:fixed;right:0;bottom:0;width:0;height:0;border:0' });
    document.body.append(f);
    const d = f.contentDocument;
    d.open(); d.write(`<!DOCTYPE html><html><head><title>${cur.name.replace(/[<&]/g, '')}</title><style>@page{size:A4 landscape;margin:10mm}html,body{margin:0}svg{width:100%;height:auto;max-height:190mm}</style></head><body>${r.svg}</body></html>`); d.close();
    setTimeout(() => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 1000); }, 150);
  }
  const setZoom = z => { zoom = z; paintCanvas(); };
  const zoomStep = d => { const curZ = zoom === 'fit' ? (els.paper.firstElementChild?.getBoundingClientRect().width || W * G) / (W * G) : zoom; setZoom(Math.min(3, Math.max(0.4, Math.round((curZ + d) * 10) / 10))); };

  // ---- Aufbau
  function paint() {
    if (!root) return;
    if (!cur) {
      Object.keys(els).forEach(k => delete els[k]);
      root.replaceChildren(h('div', { class: 'ipam-detail full dg-root' }, h('div', { class: 'ipam-dhead' }, h('div', { class: 'ipam-dtitle' }, icon('mdi-sitemap-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Diagramme')))),
        h('div', { class: 'dg-empty' }, h('p', {}, t('Noch kein Diagramm. Ein Diagramm setzt sich aus Bausteinen zusammen; Namen und Adressen kommen aus dem Netzplan oder werden von Hand ergänzt.')),
          h('button', { class: 'btn', onclick: newDialog }, t('Diagramm anlegen …')))));
      return;
    }
    const pick = selectEl(list.map(d => [String(d.id), d.name]), String(cur.id));
    pick.addEventListener('change', async () => { if (saveTimer) await saveNow(); cur = list.find(d => d.id === Number(pick.value)); remember(); status = ''; paint(); });
    els.status = h('span', { class: 'muted small dg-status' }, status);
    els.zoomLbl = h('span', { class: 'dg-zoom-l' });
    els.paper = h('div', { class: 'dg-paper' });
    els.paper.addEventListener('click', e => { const p = e.target.closest('[data-ph]') || e.target.closest('[data-focus]'); if (p) focusField(p.dataset.ph || p.dataset.focus); });
    els.side = h('div', { class: 'dg-side' });
    const btn = (ic, title, on) => h('button', { class: 'icon-btn', title, onclick: on }, icon(ic, '', 'sm'));
    root.replaceChildren(h('div', { class: 'ipam-detail full dg-root' },
      h('div', { class: 'ipam-dhead dg-head' },
        h('div', { class: 'ipam-dtitle' }, icon('mdi-sitemap-outline', '', 'sm'), h('span', { class: 'dt-net' }, t('Diagramme'))),
        pick,
        btn('mdi-plus', t('Diagramm anlegen …'), newDialog),
        btn('mdi-pencil-outline', t('Umbenennen …'), renameDialog),
        btn('mdi-trash-can-outline', t('Löschen …'), remove),
        els.status,
        h('span', { class: 'dg-spacer' }),
        h('div', { class: 'dg-zoom' }, btn('mdi-minus', t('Verkleinern'), () => zoomStep(-0.1)), h('button', { class: 'btn small-btn', onclick: () => setZoom('fit'), title: t('Auf Breite einpassen') }, els.zoomLbl), btn('mdi-plus', t('Vergrößern'), () => zoomStep(0.1))),
        h('div', { class: 'seg small', title: t('Farbgebung des Diagramms – gilt auch für den Export') }, ...[['dark', t('Dunkel')], ['light', t('Hell')]].map(([v, l]) => h('button', { class: v === theme ? 'on' : '', onclick: () => setTheme(v) }, l))),
        h('button', { class: 'btn small-btn', onclick: printIt, title: t('Druckt immer hell auf weißem Papier') }, icon('mdi-printer-outline', '', 'sm'), ` ${t('Drucken')}`),
        h('button', { class: 'btn small-btn', onclick: exportSvg }, icon('mdi-download', '', 'sm'), ' SVG'),
        h('button', { class: 'btn small-btn', onclick: exportPng }, icon('mdi-download', '', 'sm'), ' PNG')),
      h('div', { class: 'dg-body' }, h('div', { class: 'dg-canvas' }, els.paper), els.side)));
    ro.disconnect(); ro.observe(els.paper.parentElement);
    paintSide();
    paintCanvas();
  }

  return {
    async render(r) {
      const first = root !== r;
      root = r;
      if (list === null) { await load(); paint(); return; }
      if (first) { paint(); return; }
      // neu geladener Netzplan: Werte aus dem Netzplan neu auflösen
      paintCanvas(); if (els.side && !els.side.contains(document.activeElement)) paintSide(); else if (els.side) refreshHints();
    },
    isBusy: () => saving || !!saveTimer || !!(els.side && els.side.contains(document.activeElement))
  };
}
