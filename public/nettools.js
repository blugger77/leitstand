// Netzwerk-Tools: Subnetz-Rechner (IPv4/IPv6) und MAC-Hersteller-Suche.
// Gerechnet wird durchgehend mit BigInt, damit IPv4 und IPv6 denselben Code nutzen.
import { h, api, copyText, toast } from './ui.js';

// ====================================================================
// Adressen
// ====================================================================

const FAM = {
  4: { v: 4, bits: 32, defaultPrefix: 24, label: 'IPv4' },
  6: { v: 6, bits: 128, defaultPrefix: 64, label: 'IPv6' }
};

function parseV4(s) {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  let n = 0n;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = (n << 8n) | BigInt(Number(p));
  }
  return n;
}

const fmtV4 = n => [24n, 16n, 8n, 0n].map(s => String((n >> s) & 255n)).join('.');

function parseV6(input) {
  let s = input.replace(/%.+$/, '').toLowerCase(); // Zonen-ID (fe80::1%eth0) ignorieren
  if (!/^[0-9a-f:.]+$/.test(s) || !s.includes(':')) return null;
  // eingebettete IPv4-Adresse am Ende (::ffff:192.168.1.1)
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const n = parseV4(v4[1]);
    if (n === null) return null;
    s = s.slice(0, -v4[1].length) + `${(n >> 16n).toString(16)}:${(n & 0xffffn).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if ([...left, ...right].some(g => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...left, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...right];
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g, 16)), 0n);
}

function v6Groups(n) {
  const g = [];
  for (let i = 7; i >= 0; i--) g.push(Number((n >> BigInt(i * 16)) & 0xffffn));
  return g;
}

// RFC 5952: Kleinbuchstaben, längste Null-Folge (≥ 2 Gruppen) als ::
function fmtV6(n) {
  const g = v6Groups(n);
  let best = -1, bestLen = 0;
  for (let i = 0; i < 8;) {
    if (g[i] !== 0) { i++; continue; }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) { best = i; bestLen = j - i; }
    i = j;
  }
  const hex = g.map(x => x.toString(16));
  if (best < 0) return hex.join(':');
  return `${hex.slice(0, best).join(':')}::${hex.slice(best + bestLen).join(':')}`;
}

const fmtV6Full = n => v6Groups(n).map(x => x.toString(16).padStart(4, '0')).join(':');

function parseAddr(s) {
  const t = s.trim();
  const v4 = parseV4(t);
  if (v4 !== null) return { fam: FAM[4], value: v4 };
  const v6 = parseV6(t);
  if (v6 !== null) return { fam: FAM[6], value: v6 };
  return null;
}

const fmt = (fam, n) => (fam.v === 4 ? fmtV4(n) : fmtV6(n));
const allOnes = fam => (1n << BigInt(fam.bits)) - 1n;
const maskOf = (fam, p) => (allOnes(fam) >> BigInt(fam.bits - p)) << BigInt(fam.bits - p);

// Dotted-Maske → Präfix (oder null, wenn keine zusammenhängende Maske)
function prefixOfMask(n, bits = 32) {
  for (let p = 0; p <= bits; p++) if (maskOf(FAM[4], p) === n) return p;
  return null;
}

// Eingaben wie 10.0.0.1/8, 10.0.0.1 255.0.0.0, 10.0.0.1/255.0.0.0, 10.0.0.1 0.255.255.255 (Wildcard), 2001:db8::/48
export function parseNetwork(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  const m = /^(\S+?)\s*(?:\/\s*|\s+)(\S+)$/.exec(t);
  const addrText = m ? m[1] : t;
  const addr = parseAddr(addrText);
  if (!addr) return null;
  let prefix = addr.fam.defaultPrefix;
  let given = false;
  let note = '';
  if (m) {
    const spec = m[2];
    if (/^\d{1,3}$/.test(spec)) prefix = Number(spec);
    else if (addr.fam.v === 4 && parseV4(spec) !== null) {
      const n = parseV4(spec);
      prefix = prefixOfMask(n);
      if (prefix === null) {
        prefix = prefixOfMask(~n & 0xffffffffn);
        if (prefix !== null) note = 'Als Wildcard-Maske erkannt';
      }
      if (prefix === null) return { error: 'Ungültige Netzmaske – die Einsen müssen zusammenhängen' };
    } else return { error: 'Ungültige Präfixlänge oder Maske' };
    if (prefix > addr.fam.bits) return { error: `Präfix höchstens /${addr.fam.bits}` };
    given = true;
  }
  return { fam: addr.fam, addr: addr.value, addrText, prefix, given, note };
}

// ---------- Adressbereiche (Typ) ----------

const RANGES_RAW = {
  4: [
    ['0.0.0.0/8', 'Dieses Netz (RFC 791)'],
    ['10.0.0.0/8', 'Privat (RFC 1918)'],
    ['100.64.0.0/10', 'Carrier-Grade NAT (RFC 6598)'],
    ['127.0.0.0/8', 'Loopback'],
    ['169.254.0.0/16', 'Link-Local (APIPA)'],
    ['172.16.0.0/12', 'Privat (RFC 1918)'],
    ['192.0.0.0/24', 'IETF-Protokollzuweisung'],
    ['192.0.2.0/24', 'Dokumentation (TEST-NET-1)'],
    ['192.168.0.0/16', 'Privat (RFC 1918)'],
    ['198.18.0.0/15', 'Benchmark-Tests (RFC 2544)'],
    ['198.51.100.0/24', 'Dokumentation (TEST-NET-2)'],
    ['203.0.113.0/24', 'Dokumentation (TEST-NET-3)'],
    ['224.0.0.0/24', 'Multicast (lokales Netz)'],
    ['224.0.0.0/4', 'Multicast'],
    ['255.255.255.255/32', 'Broadcast'],
    ['240.0.0.0/4', 'Reserviert']
  ],
  6: [
    ['::/128', 'Unspezifiziert'],
    ['::1/128', 'Loopback'],
    ['::ffff:0:0/96', 'IPv4-gemappt'],
    ['64:ff9b::/96', 'NAT64'],
    ['2001::/32', 'Teredo'],
    ['2001:db8::/32', 'Dokumentation'],
    ['2002::/16', '6to4'],
    ['fc00::/7', 'Unique Local (ULA, privat)'],
    ['fe80::/10', 'Link-Local'],
    ['ff00::/8', 'Multicast'],
    ['2000::/3', 'Global Unicast (öffentlich)']
  ]
};
const RANGES = Object.fromEntries(Object.entries(RANGES_RAW).map(([v, list]) => [v, list.map(([cidr, label]) => {
  const n = parseNetwork(cidr);
  return { net: n.addr, prefix: n.prefix, label };
}).sort((a, b) => b.prefix - a.prefix)]));

function rangeLabel(fam, addr) {
  for (const r of RANGES[fam.v]) {
    if ((addr & maskOf(fam, r.prefix)) === r.net) return r.label;
  }
  return fam.v === 4 ? 'Öffentlich' : 'Nicht zugewiesen';
}

function v4Class(addr) {
  const o = Number(addr >> 24n);
  if (o < 128) return 'A';
  if (o < 192) return 'B';
  if (o < 224) return 'C';
  if (o < 240) return 'D (Multicast)';
  return 'E (reserviert)';
}

// ---------- Berechnung ----------

export function calcNetwork({ fam, addr, prefix }) {
  const B = BigInt(fam.bits);
  const p = BigInt(prefix);
  const mask = maskOf(fam, prefix);
  const network = addr & mask;
  const size = 1n << (B - p);
  const last = network + size - 1n;
  let first = network, lastHost = last, usable = size;
  if (fam.v === 4 && prefix < 31) { first = network + 1n; lastHost = last - 1n; usable = size - 2n; }
  return { fam, addr, prefix, mask, network, last, size, first, lastHost, usable };
}

function reverseZone(fam, network, prefix) {
  if (fam.v === 4) {
    const octets = fmtV4(network).split('.').slice(0, Math.floor(prefix / 8)).reverse();
    return `${octets.length ? `${octets.join('.')}.` : ''}in-addr.arpa`;
  }
  const nibbles = fmtV6Full(network).replace(/:/g, '').slice(0, Math.floor(prefix / 4)).split('').reverse();
  return `${nibbles.length ? `${nibbles.join('.')}.` : ''}ip6.arpa`;
}

const num = n => n.toLocaleString('de-AT');
const big = n => (n >= 10n ** 15n ? `2^${n.toString(2).length - 1}` : num(n));

// ---------- Zusammenfassen ----------

function rangeToCidrs(fam, start, end) {
  const out = [];
  const B = fam.bits;
  while (start <= end) {
    let p = B;
    // größter Block, der bei start ausgerichtet ist und nicht über end hinausgeht
    while (p > 0) {
      const size = 1n << BigInt(B - p + 1);
      if ((start & (size - 1n)) !== 0n || start + size - 1n > end) break;
      p--;
    }
    out.push({ fam, network: start, prefix: p });
    start += 1n << BigInt(B - p);
  }
  return out;
}

function parseRangeLine(token) {
  const range = /^(\S+)\s*-\s*(\S+)$/.exec(token);
  if (range) {
    const a = parseAddr(range[1]);
    const b = parseAddr(range[2]);
    if (!a || !b || a.fam !== b.fam || b.value < a.value) return null;
    return { fam: a.fam, start: a.value, end: b.value };
  }
  const n = parseNetwork(token);
  if (!n || n.error) return null;
  const prefix = n.given ? n.prefix : n.fam.bits; // einzelne Adresse = /32 bzw. /128
  const c = calcNetwork({ ...n, prefix });
  return { fam: n.fam, start: c.network, end: c.last };
}

export function summarize(text) {
  const tokens = text.split(/[\n,;]+/).map(t => t.replace(/#.*/, '').trim()).filter(Boolean);
  const invalid = [];
  const byFam = { 4: [], 6: [] };
  for (const t of tokens) {
    const r = parseRangeLine(t);
    if (r) byFam[r.fam.v].push(r); else invalid.push(t);
  }
  const result = {};
  for (const v of [4, 6]) {
    const list = byFam[v].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    if (!list.length) continue;
    const merged = [];
    for (const r of list) {
      const prev = merged[merged.length - 1];
      if (prev && r.start <= prev.end + 1n) { if (r.end > prev.end) prev.end = r.end; }
      else merged.push({ ...r });
    }
    const fam = FAM[v];
    const cidrs = merged.flatMap(r => rangeToCidrs(fam, r.start, r.end));
    const total = merged.reduce((acc, r) => acc + r.end - r.start + 1n, 0n);
    // kleinstes gemeinsames Supernetz
    const lo = merged[0].start;
    const hi = merged[merged.length - 1].end;
    let p = fam.bits;
    while (p > 0 && (lo & maskOf(fam, p)) !== (hi & maskOf(fam, p))) p--;
    result[v] = { fam, inputs: list.length, cidrs, total, supernet: { network: lo & maskOf(fam, p), prefix: p } };
  }
  return { result, invalid };
}

// ====================================================================
// Oberfläche Subnetz-Rechner
// ====================================================================

const copyable = (text, label) => h('span', {
  class: 'copyable mono', title: 'Klicken zum Kopieren',
  onclick: async () => { await copyText(text); toast(`${label || text} kopiert`); }
}, text);

const kvRow = (key, value, copy = value) => [
  h('div', { class: 'kv-key' }, key),
  h('div', { class: 'kv-val mono', title: 'Klicken zum Kopieren', onclick: async () => { await copyText(String(copy)); toast(`${key} kopiert`); } }, value)
];

function binaryView(c) {
  const { fam, prefix } = c;
  const rows = fam.v === 4
    ? [['Adresse', c.addr], ['Maske', c.mask], ['Netz', c.network], ['Broadcast', c.last]]
    : [['Adresse', c.addr], ['Netz', c.network], ['Letzte', c.last]];
  const wrap = h('div', { class: `bin-view v${fam.v}` });
  for (const [label, value] of rows) {
    const line = h('div', { class: 'bin-line' }, h('span', { class: 'bin-label' }, label));
    if (fam.v === 4) {
      const bits = value.toString(2).padStart(32, '0');
      for (let o = 0; o < 4; o++) {
        const oct = h('span', { class: 'bin-oct' });
        for (let i = o * 8; i < o * 8 + 8; i++) oct.append(h('span', { class: i < prefix ? 'nb' : 'hb' }, bits[i]));
        line.append(oct);
      }
    } else {
      const hex = fmtV6Full(value).replace(/:/g, '');
      for (let g = 0; g < 8; g++) {
        const grp = h('span', { class: 'bin-oct' });
        for (let i = g * 4; i < g * 4 + 4; i++) {
          const cls = (i + 1) * 4 <= prefix ? 'nb' : i * 4 < prefix ? 'pb' : 'hb';
          grp.append(h('span', { class: cls }, hex[i]));
        }
        line.append(grp);
      }
    }
    wrap.append(line);
  }
  wrap.append(h('div', { class: 'bin-legend muted small' },
    h('span', { class: 'nb' }, '■'), ' Netzanteil  ', h('span', { class: 'hb' }, '■'), ` Hostanteil (${fam.bits - prefix} Bit)`));
  return wrap;
}

function prefixOptions(fam) {
  const opts = [];
  for (let p = fam.bits; p >= 0; p--) {
    const label = fam.v === 4 ? `/${p}  ·  ${fmtV4(maskOf(fam, p))}` : `/${p}`;
    opts.push(h('option', { value: String(p) }, label));
  }
  return opts;
}

function renderSubnet(root, ctx = {}) {
  const saved = (() => { try { return localStorage.getItem('leitstand.subnet'); } catch { return null; } })();
  let current = null;

  const tabs = h('div', { class: 'seg net-tabs' });
  const panes = {};
  const showPane = id => {
    for (const [k, el] of Object.entries(panes)) el.hidden = k !== id;
    for (const b of tabs.children) b.classList.toggle('on', b.dataset.id === id);
    if (id === 'table') paintTable();
  };
  for (const [id, label] of [['calc', 'Rechner'], ['sum', 'Zusammenfassen'], ['table', 'Maskentabelle']]) {
    tabs.append(h('button', { dataset: { id }, onclick: () => showPane(id) }, label));
  }

  // ---------- Rechner ----------
  const input = h('input', { type: 'text', class: 'tool-output mono', spellcheck: false, autocomplete: 'off', value: ctx.arg || saved || '192.168.1.10/24', placeholder: '192.168.1.10/24 · 10.0.0.1 255.255.0.0 · 2001:db8::/48' });
  const prefixSel = h('select', { class: 'prefix-sel mono' });
  let selFam = null;
  const head = h('div', { class: 'net-head' });
  const body = h('div', { class: 'net-body' });
  const split = h('div', { class: 'net-split' });
  const checkInput = h('input', { type: 'text', class: 'mono', spellcheck: false, placeholder: 'Adresse prüfen, z. B. 192.168.1.77' });
  const checkOut = h('span', { class: 'check-out' });

  const setInput = text => { input.value = text; update(); };

  prefixSel.addEventListener('change', () => {
    const addrText = current?.addrText || input.value.trim().split(/[\s/]/)[0];
    setInput(`${addrText}/${prefixSel.value}`);
  });

  const paintCheck = () => {
    checkOut.textContent = '';
    checkOut.className = 'check-out';
    const t = checkInput.value.trim();
    if (!t || !current) return;
    const a = parseAddr(t);
    if (!a) { checkOut.textContent = 'keine gültige Adresse'; checkOut.classList.add('bad'); return; }
    if (a.fam !== current.fam) { checkOut.textContent = `andere Adressfamilie (${a.fam.label})`; checkOut.classList.add('bad'); return; }
    const inside = (a.value & current.mask) === current.network;
    checkOut.textContent = inside ? '✓ liegt im Netz' : '✗ liegt nicht im Netz';
    checkOut.classList.add(inside ? 'good' : 'bad');
  };
  checkInput.addEventListener('input', paintCheck);

  function update() {
    const parsed = parseNetwork(input.value);
    head.replaceChildren();
    body.replaceChildren();
    split.replaceChildren();
    if (!parsed || parsed.error) {
      current = null;
      body.append(h('div', { class: 'kv-error' }, parsed?.error || 'Bitte eine IPv4- oder IPv6-Adresse eingeben, z. B. 192.168.1.10/24'));
      return;
    }
    try { localStorage.setItem('leitstand.subnet', input.value.trim()); } catch { /* egal */ }
    if (selFam !== parsed.fam) { prefixSel.replaceChildren(...prefixOptions(parsed.fam)); selFam = parsed.fam; }
    prefixSel.value = String(parsed.prefix);

    const c = calcNetwork(parsed);
    current = { ...c, addrText: parsed.addrText };
    const { fam } = c;
    const cidr = `${fmt(fam, c.network)}/${c.prefix}`;

    const step = dir => {
      const next = c.network + BigInt(dir) * c.size;
      if (next < 0n || next > allOnes(fam)) return;
      setInput(`${fmt(fam, next)}/${c.prefix}`);
    };
    head.append(
      h('button', { class: 'icon-btn step', title: 'Vorheriges Netz gleicher Größe', disabled: c.network === 0n, onclick: () => step(-1) }, '‹'),
      h('div', { class: 'net-cidr' }, copyable(cidr, 'Netz')),
      h('button', { class: 'icon-btn step', title: 'Nächstes Netz gleicher Größe', disabled: c.last === allOnes(fam), onclick: () => step(1) }, '›'),
      h('div', { class: 'net-chips' },
        h('span', { class: 'chip' }, fam.label),
        h('span', { class: 'chip' }, rangeLabel(fam, c.addr)),
        fam.v === 4 ? h('span', { class: 'chip' }, `Klasse ${v4Class(c.addr)}`) : null,
        parsed.note ? h('span', { class: 'chip warn' }, parsed.note) : null,
        !parsed.given ? h('span', { class: 'chip warn' }, `Kein Präfix angegeben – /${c.prefix} angenommen`) : null));

    const kv = h('div', { class: 'kv' });
    if (fam.v === 4) {
      kv.append(
        ...kvRow('Netzwerk', fmtV4(c.network)),
        ...kvRow('Netzmaske', `${fmtV4(c.mask)}  (/${c.prefix})`, fmtV4(c.mask)),
        ...kvRow('Wildcard', fmtV4(~c.mask & 0xffffffffn)),
        ...kvRow('Broadcast', c.prefix >= 31 ? '–' : fmtV4(c.last)),
        ...kvRow('Erster Host', fmtV4(c.first)),
        ...kvRow('Letzter Host', fmtV4(c.lastHost)),
        ...kvRow('Nutzbare Hosts', `${num(c.usable)}${c.prefix === 31 ? ' (Punkt-zu-Punkt, RFC 3021)' : c.prefix === 32 ? ' (Einzeladresse)' : ''}`, c.usable),
        ...kvRow('Adressen gesamt', num(c.size), c.size),
        ...kvRow('Reverse-Zone', reverseZone(fam, c.network, c.prefix)),
        ...kvRow('Adresse dezimal', String(c.addr)),
        ...kvRow('Adresse hex', `0x${c.addr.toString(16).toUpperCase().padStart(8, '0')}`)
      );
    } else {
      kv.append(
        ...kvRow('Netzwerk', fmtV6(c.network)),
        ...kvRow('Präfix', `/${c.prefix}`),
        ...kvRow('Erste Adresse', fmtV6(c.network)),
        ...kvRow('Letzte Adresse', fmtV6(c.last)),
        ...kvRow('Adresse', fmtV6(c.addr)),
        ...kvRow('Ausgeschrieben', fmtV6Full(c.addr)),
        ...kvRow('Adressen', big(c.size), c.size),
        ...(c.prefix <= 64 ? kvRow('/64-Netze', big(1n << BigInt(64 - c.prefix)), 1n << BigInt(64 - c.prefix)) : []),
        ...kvRow('Reverse-Zone', reverseZone(fam, c.network, c.prefix))
      );
    }
    body.append(
      h('div', { class: 'net-col' }, kv),
      h('div', { class: 'net-col' },
        binaryView(c),
        h('div', { class: 'net-check' }, checkInput, checkOut)));
    paintCheck();
    paintSplit(c);
    if (!panes.table.hidden) paintTable();
  }

  // ---------- Aufteilen ----------
  let splitPrefix = null;
  function paintSplit(c) {
    const { fam } = c;
    const maxPrefix = Math.min(fam.bits, c.prefix + 16);
    if (c.prefix >= fam.bits) return;
    if (splitPrefix === null || splitPrefix <= c.prefix || splitPrefix > maxPrefix) {
      splitPrefix = Math.min(maxPrefix, fam.v === 4 ? Math.max(c.prefix + 1, Math.min(24, maxPrefix)) : Math.max(c.prefix + 1, Math.min(64, maxPrefix)));
      if (splitPrefix <= c.prefix) splitPrefix = c.prefix + 1;
    }
    const sel = h('select', { class: 'mono', onchange: e => { splitPrefix = Number(e.target.value); paintSplit(c); } });
    for (let p = c.prefix + 1; p <= maxPrefix; p++) {
      sel.append(h('option', { value: String(p), selected: p === splitPrefix }, fam.v === 4 ? `/${p}  ·  ${fmtV4(maskOf(fam, p))}` : `/${p}`));
    }
    sel.value = String(splitPrefix);
    const count = 1n << BigInt(splitPrefix - c.prefix);
    const subSize = 1n << BigInt(fam.bits - splitPrefix);
    const hostsEach = fam.v === 4 && splitPrefix < 31 ? subSize - 2n : subSize;
    const LIMIT = 256;
    const shown = count > BigInt(LIMIT) ? LIMIT : Number(count);
    const ownIndex = (c.addr - c.network) / subSize;

    const rows = [];
    for (let i = 0; i < shown; i++) {
      const net = c.network + BigInt(i) * subSize;
      const sub = calcNetwork({ fam, addr: net, prefix: splitPrefix });
      rows.push(h('tr', { class: BigInt(i) === ownIndex ? 'own' : '', title: 'Klicken zum Berechnen', onclick: () => setInput(`${fmt(fam, net)}/${splitPrefix}`) },
        h('td', { class: 'muted' }, String(i + 1)),
        h('td', { class: 'mono' }, `${fmt(fam, net)}/${splitPrefix}`),
        h('td', { class: 'mono' }, `${fmt(fam, sub.first)} – ${fmt(fam, sub.lastHost)}`),
        fam.v === 4 ? h('td', { class: 'mono' }, splitPrefix >= 31 ? '–' : fmtV4(sub.last)) : null));
    }
    const copyAll = async () => {
      const lines = [];
      const n = count > 65536n ? 65536 : Number(count);
      for (let i = 0; i < n; i++) lines.push(`${fmt(fam, c.network + BigInt(i) * subSize)}/${splitPrefix}`);
      await copyText(lines.join('\n'));
      toast(`${num(BigInt(n))} Netze kopiert`);
    };
    split.replaceChildren(...[
      h('div', { class: 'split-head' },
        h('span', { class: 'section-title' }, 'Aufteilen in'),
        sel,
        h('span', { class: 'muted small' }, `${big(count)} Netze à ${big(hostsEach)} ${fam.v === 4 ? 'Hosts' : 'Adressen'}`),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn small-btn', onclick: copyAll, title: count > 65536n ? 'Die ersten 65.536 Netze' : '' }, 'Liste kopieren')),
      h('div', { class: 'split-table' },
        h('table', { class: 'net-table' },
          h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Netz'), h('th', {}, fam.v === 4 ? 'Hosts' : 'Bereich'), fam.v === 4 ? h('th', {}, 'Broadcast') : null)),
          h('tbody', {}, rows))),
      count > BigInt(LIMIT) ? h('div', { class: 'muted small split-more' }, `Angezeigt: die ersten ${LIMIT} von ${big(count)} Netzen`) : null
    ].filter(Boolean));
  }

  input.addEventListener('input', update);
  input.addEventListener('keydown', e => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' || !current) return;
    // Pfeiltasten: Präfix ändern
    e.preventDefault();
    const p = current.prefix + (e.key === 'ArrowUp' ? -1 : 1);
    if (p >= 0 && p <= current.fam.bits) setInput(`${current.addrText}/${p}`);
  });

  panes.calc = h('div', { class: 'net-pane' },
    h('div', { class: 'tool-row' }, input, prefixSel),
    head, h('div', { class: 'net-grid' }, body), split);

  // ---------- Zusammenfassen ----------
  const sumInput = h('textarea', { class: 'tool-output mono sum-input', rows: 7, spellcheck: false, placeholder: 'Netze, Adressen oder Bereiche – je Zeile oder mit Komma getrennt:\n192.168.0.0/24\n192.168.1.0/24\n10.0.0.1 - 10.0.0.30\n2001:db8:1::/48' });
  const sumOut = h('div', { class: 'sum-out' });
  const paintSum = () => {
    sumOut.replaceChildren();
    if (!sumInput.value.trim()) {
      sumOut.append(h('div', { class: 'muted small' }, 'Fasst Netze zur kleinstmöglichen Liste zusammen (Routen-Aggregation) und zeigt das gemeinsame Supernetz.'));
      return;
    }
    const { result, invalid } = summarize(sumInput.value);
    for (const r of Object.values(result)) {
      const text = r.cidrs.map(x => `${fmt(r.fam, x.network)}/${x.prefix}`).join('\n');
      sumOut.append(h('div', { class: 'sum-block' },
        h('div', { class: 'split-head' },
          h('span', { class: 'section-title' }, `${r.fam.label}: ${r.inputs} Einträge → ${r.cidrs.length} ${r.cidrs.length === 1 ? 'Netz' : 'Netze'}`),
          h('span', { class: 'muted small' }, `${big(r.total)} Adressen`),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn small-btn', onclick: async () => { await copyText(text); toast('Zusammenfassung kopiert'); } }, 'Kopieren')),
        h('div', { class: 'sum-list' }, r.cidrs.map(x => copyable(`${fmt(r.fam, x.network)}/${x.prefix}`))),
        h('div', { class: 'muted small' }, 'Gemeinsames Supernetz: ', copyable(`${fmt(r.fam, r.supernet.network)}/${r.supernet.prefix}`, 'Supernetz'))));
    }
    if (invalid.length) sumOut.append(h('div', { class: 'kv-error' }, `Nicht erkannt: ${invalid.slice(0, 8).join(', ')}${invalid.length > 8 ? ' …' : ''}`));
  };
  sumInput.addEventListener('input', paintSum);
  panes.sum = h('div', { class: 'net-pane' }, sumInput, sumOut);
  paintSum();

  // ---------- Maskentabelle ----------
  const tableWrap = h('div', { class: 'split-table tall' });
  function paintTable() {
    const fam = FAM[4];
    const cur = current?.fam.v === 4 ? current.prefix : null;
    const rows = [];
    for (let p = 32; p >= 0; p--) {
      const size = 1n << BigInt(32 - p);
      const usable = p >= 31 ? size : size - 2n;
      rows.push(h('tr', {
        class: p === cur ? 'own' : '',
        title: 'Präfix im Rechner übernehmen',
        onclick: () => { setInput(`${current?.fam.v === 4 ? current.addrText : '192.168.1.0'}/${p}`); showPane('calc'); }
      },
        h('td', { class: 'mono' }, `/${p}`),
        h('td', { class: 'mono' }, fmtV4(maskOf(fam, p))),
        h('td', { class: 'mono' }, fmtV4(~maskOf(fam, p) & 0xffffffffn)),
        h('td', { class: 'mono num' }, num(size)),
        h('td', { class: 'mono num' }, num(usable)),
        h('td', { class: 'mono num muted' }, p <= 24 ? `${num(1n << BigInt(24 - p))} × /24` : `1/${2 ** (p - 24)} /24`)));
    }
    tableWrap.replaceChildren(h('table', { class: 'net-table' },
      h('thead', {}, h('tr', {}, ['Präfix', 'Maske', 'Wildcard', 'Adressen', 'Hosts', 'Größe'].map(t => h('th', {}, t)))),
      h('tbody', {}, rows)));
    tableWrap.querySelector('tr.own')?.scrollIntoView({ block: 'center' });
  }
  panes.table = h('div', { class: 'net-pane' }, tableWrap);

  root.classList.add('net-tool');
  root.append(tabs, panes.calc, panes.sum, panes.table);
  showPane('calc');
  update();
  setTimeout(() => { input.focus(); input.select(); }, 60);
}

// ====================================================================
// MAC-Hersteller
// ====================================================================

const MAC_TEST = /(?:^|[^0-9a-f])(?:[0-9a-f]{1,2}([:-])[0-9a-f]{1,2}(?:\1[0-9a-f]{1,2}){4}|[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}|[0-9a-f]{12})(?:$|[^0-9a-f])/i;
const PREFIX_TEST = /^(?:[0-9a-f]{2}[:.-]?){2}[0-9a-f]{2}(?:[:.-]?[0-9a-f]{1,2}){0,2}$/i;

// Für die Suchleiste: sieht die Eingabe wie eine MAC-Adresse bzw. ein OUI-Präfix aus?
// (mindestens eine Ziffer, damit Wörter wie „facade“ nicht als MAC gelten)
export const looksLikeMac = q => /\d/.test(q) && (MAC_TEST.test(q.trim()) || PREFIX_TEST.test(q.trim()));
// … oder wie eine Adresse/ein Netz?
export function looksLikeNetwork(q) {
  const t = q.trim();
  if (looksLikeMac(t) && !t.includes('/')) return false;
  const n = parseNetwork(t);
  return !!n && !n.error;
}

const FORMATS = {
  colon: { label: 'aa:bb:cc', fn: hex => hex.match(/../g).join(':') },
  colonUp: { label: 'AA:BB:CC', fn: hex => hex.toUpperCase().match(/../g).join(':') },
  dash: { label: 'AA-BB-CC', fn: hex => hex.toUpperCase().match(/../g).join('-') },
  cisco: { label: 'aabb.ccdd', fn: hex => hex.match(/..../g).join('.') },
  bare: { label: 'aabbcc', fn: hex => hex }
};

function fmtPrefix(hex) {
  const up = hex.toUpperCase();
  return (up.match(/.{1,2}/g) || []).join(':');
}

// IPv6-Link-Local-Adresse nach EUI-64 (wie sie z. B. SLAAC bildet)
function eui64(hex) {
  const b = hex.match(/../g).map(x => parseInt(x, 16));
  b[0] ^= 2;
  const iid = [b[0], b[1], b[2], 0xff, 0xfe, b[3], b[4], b[5]];
  let n = 0xfe80n << 112n;
  for (let i = 0; i < 8; i++) n |= BigInt(iid[i]) << BigInt((7 - i) * 8);
  return fmtV6(n);
}

function flagChips(item) {
  const chips = [];
  if (item.block) chips.push(h('span', { class: 'chip' }, `${item.block} · ${fmtPrefix(item.prefix)}`));
  if (item.full) {
    chips.push(h('span', { class: 'chip' }, item.multicast ? 'Multicast/Gruppe' : 'Unicast'));
    chips.push(h('span', { class: `chip${item.local ? ' warn' : ''}` }, item.local ? 'Lokal verwaltet' : 'Global eindeutig'));
  }
  return chips;
}

function vendorText(item) {
  if (item.special && !item.vendor) return item.special;
  if (item.vendor) return item.vendor;
  if (item.local) return 'Lokal verwaltete Adresse';
  return 'Unbekannter Hersteller';
}

function renderMac(root, ctx = {}) {
  let style = (() => { try { return localStorage.getItem('leitstand.macformat') || 'colon'; } catch { return 'colon'; } })();
  if (!FORMATS[style]) style = 'colon';
  let last = null;
  let seq = 0;
  let timer = null;

  const input = h('textarea', {
    class: 'tool-output mono mac-input', rows: 2, spellcheck: false, autocomplete: 'off',
    placeholder: 'MAC-Adresse, OUI (z. B. 00:0C:29) oder Herstellername – auch ganze ARP-/MAC-Tabellen einfügen'
  });
  if (ctx.arg) input.value = ctx.arg;
  const out = h('div', { class: 'mac-out' });
  const foot = h('div', { class: 'mac-foot muted small' });

  const autosize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(220, input.scrollHeight + 2)}px`; };

  const paintFoot = status => {
    foot.replaceChildren();
    if (!status) return;
    const date = status.updated ? new Date(status.updated).toLocaleDateString('de-AT') : null;
    foot.append(h('span', {}, status.count
      ? `Herstellerliste: ${num(BigInt(status.count))} Einträge · Stand ${date} · Quelle ${status.source}`
      : 'Herstellerliste noch nicht geladen – der Server holt sie, sobald er Internet hat.'));
    if (ctx.loggedIn) {
      const btn = h('button', { class: 'btn small-btn', disabled: status.updating, onclick: async () => {
        btn.disabled = true;
        btn.textContent = 'Lädt …';
        try {
          const s = await api('POST', '/api/tools/oui/update');
          toast(`Herstellerliste aktualisiert (${num(BigInt(s.count))} Einträge)`);
          query();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
          btn.textContent = 'Aktualisieren';
        }
      } }, status.updating ? 'Lädt …' : 'Aktualisieren');
      foot.append(btn);
    }
  };

  const formatSeg = () => h('div', { class: 'seg small-seg' }, Object.entries(FORMATS).map(([id, f]) =>
    h('button', { class: id === style ? 'on' : '', onclick: () => {
      style = id;
      try { localStorage.setItem('leitstand.macformat', id); } catch { /* egal */ }
      paint();
    } }, f.label)));

  function paintSingle(item) {
    const card = h('div', { class: 'mac-card' },
      h('div', { class: 'mac-vendor' }, vendorText(item)),
      item.vendor && item.special ? h('div', { class: 'muted' }, item.special) : null,
      h('div', { class: 'net-chips' }, flagChips(item)));
    if (/IEEE Registration Authority/i.test(item.vendor || '')) {
      card.append(h('div', { class: 'mac-hint' }, 'Dieser Block ist in kleinere Blöcke (MA-M/MA-S) aufgeteilt. Für den eigentlichen Hersteller mehr Stellen eingeben.'));
    }
    if (item.full && item.local && !item.special) {
      card.append(h('div', { class: 'mac-hint' }, 'Lokal verwaltet: meist eine zufällige (private) WLAN-Adresse von Handy oder Laptop oder eine virtuelle Schnittstelle. Ein Hersteller lässt sich daraus nicht ableiten.'));
    }
    if (item.full) {
      const kv = h('div', { class: 'kv' });
      for (const [id, f] of Object.entries(FORMATS)) kv.append(...kvRow(f.label, f.fn(item.hex)));
      if (!item.multicast) kv.append(...kvRow('IPv6 Link-Local (EUI-64)', eui64(item.hex)));
      card.append(kv);
    } else {
      card.append(h('div', { class: 'kv' }, ...kvRow('Präfix', fmtPrefix(item.hex))));
    }
    out.append(card);
  }

  function paintList(items) {
    const vendors = new Map();
    for (const it of items) {
      const v = vendorText(it);
      vendors.set(v, (vendors.get(v) || 0) + 1);
    }
    const fmtFn = FORMATS[style].fn;
    const csv = async () => {
      const lines = ['MAC;Hersteller;Hinweis;Anzahl', ...items.map(it => [fmtFn(it.hex), it.vendor || '', [it.special, it.local && !it.special ? 'lokal verwaltet' : ''].filter(Boolean).join(', '), it.count].join(';'))];
      await copyText(lines.join('\n'));
      toast('Liste als CSV kopiert');
    };
    out.append(
      h('div', { class: 'split-head' },
        h('span', { class: 'section-title' }, `${items.length} Adressen · ${vendors.size} ${vendors.size === 1 ? 'Hersteller' : 'Hersteller'}`),
        h('span', { class: 'spacer' }),
        formatSeg(),
        h('button', { class: 'btn small-btn', onclick: csv }, 'Als CSV kopieren')),
      h('div', { class: 'net-chips vendor-chips' }, [...vendors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14)
        .map(([v, n]) => h('span', { class: 'chip' }, `${v} `, h('b', {}, String(n))))),
      h('div', { class: 'split-table tall' },
        h('table', { class: 'net-table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'MAC'), h('th', {}, 'Hersteller'), h('th', {}, 'Hinweis'), h('th', { class: 'num' }, ''))),
          h('tbody', {}, items.map(it => h('tr', {},
            h('td', {}, copyable(fmtFn(it.hex), 'MAC')),
            h('td', { class: it.vendor ? '' : 'muted' }, it.vendor || (it.local ? 'lokal verwaltet' : '–')),
            h('td', { class: 'muted' }, [it.special, it.block].filter(Boolean).join(' · ')),
            h('td', { class: 'muted num' }, it.count > 1 ? `${it.count}×` : '')))))));
  }

  function paintVendors(data) {
    const q = input.value.trim();
    if (!data.total) {
      out.append(h('div', { class: 'muted' }, `Kein Hersteller gefunden für „${q}“.`));
      return;
    }
    const copyAll = async () => {
      await copyText(data.rows.map(r => `${fmtPrefix(r.prefix)}\t${r.block}\t${r.vendor}`).join('\n'));
      toast('Präfixe kopiert');
    };
    out.append(
      h('div', { class: 'split-head' },
        h('span', { class: 'section-title' }, `${num(BigInt(data.total))} Präfixe für „${q}“`),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn small-btn', onclick: copyAll }, 'Liste kopieren')),
      h('div', { class: 'split-table tall' },
        h('table', { class: 'net-table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Präfix'), h('th', {}, 'Block'), h('th', {}, 'Hersteller'))),
          h('tbody', {}, data.rows.map(r => h('tr', {},
            h('td', {}, copyable(fmtPrefix(r.prefix), 'Präfix')),
            h('td', { class: 'muted' }, r.block),
            h('td', {}, r.vendor)))))),
      data.total > data.rows.length ? h('div', { class: 'muted small split-more' }, `Angezeigt: ${data.rows.length} von ${num(BigInt(data.total))} – Suchbegriff genauer fassen`) : '');
  }

  function paintEmpty() {
    const ex = (label, text) => h('button', { class: 'btn small-btn', onclick: () => { input.value = text; autosize(); query(); } }, label);
    out.append(h('div', { class: 'mac-empty' },
      h('div', { class: 'muted' }, 'Funktioniert mit allen üblichen Schreibweisen (aa:bb:cc:dd:ee:ff, AA-BB-…, aabb.ccdd.eeff, aabbccddeeff) und erkennt alle Adressen in eingefügten Tabellen, z. B. aus „arp -a“ oder „show mac address-table“.'),
      h('div', { class: 'examples' },
        ex('Einzelne MAC', 'bc:24:11:5e:20:01'),
        ex('OUI-Präfix', '00:0C:29'),
        ex('Hersteller', 'Ubiquiti'),
        ex('ARP-Tabelle', '? (192.168.11.1) at f0:9f:c2:11:22:33 on en0 ifscope [ethernet]\n? (192.168.11.20) at b8:27:eb:aa:bb:cc on en0 ifscope [ethernet]\n? (192.168.11.31) at 3a:7f:11:22:33:44 on en0 ifscope [ethernet]\n? (192.168.11.40) at 52:54:00:12:34:56 on en0 ifscope [ethernet]'))));
  }

  function paint() {
    out.replaceChildren();
    if (!last) return;
    if (last.mode === 'macs') {
      if (last.items.length === 1) paintSingle(last.items[0]);
      else paintList(last.items);
    } else if (last.mode === 'prefix') paintSingle(last.items[0]);
    else if (last.mode === 'vendor') paintVendors(last);
    else paintEmpty();
  }

  async function query() {
    const my = ++seq;
    try {
      const data = await api('POST', '/api/tools/mac', { q: input.value });
      if (my !== seq) return;
      last = data;
      paint();
      paintFoot(data.status);
    } catch (err) {
      if (my !== seq) return;
      out.replaceChildren(h('div', { class: 'kv-error' }, err.message));
    }
  }

  input.addEventListener('input', () => {
    autosize();
    clearTimeout(timer);
    timer = setTimeout(query, 180);
  });

  root.classList.add('net-tool');
  root.append(input, out, foot);
  query();
  setTimeout(() => { autosize(); input.focus(); input.select(); }, 60);
}

export const NET_TOOLS = {
  subnet: { name: 'Subnetz-Rechner', icon: 'mdi-ip-network', wide: 'xl', render: renderSubnet },
  mac: { name: 'MAC-Hersteller', icon: 'mdi-expansion-card-variant', wide: 'xl', render: renderMac }
};
