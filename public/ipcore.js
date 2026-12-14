// Gemeinsame IP-Logik (IPv4/IPv6 mit BigInt) für Browser und Server.
// Keine DOM-Abhängigkeiten – wird von nettools.js, ipam.js und server/ipam.js genutzt.


export const FAM = {
  4: { v: 4, bits: 32, defaultPrefix: 24, label: 'IPv4' },
  6: { v: 6, bits: 128, defaultPrefix: 64, label: 'IPv6' }
};

export function parseV4(s) {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  let n = 0n;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = (n << 8n) | BigInt(Number(p));
  }
  return n;
}

export const fmtV4 = n => [24n, 16n, 8n, 0n].map(s => String((n >> s) & 255n)).join('.');

export function parseV6(input) {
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

export function v6Groups(n) {
  const g = [];
  for (let i = 7; i >= 0; i--) g.push(Number((n >> BigInt(i * 16)) & 0xffffn));
  return g;
}

// RFC 5952: Kleinbuchstaben, längste Null-Folge (≥ 2 Gruppen) als ::
export function fmtV6(n) {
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

export const fmtV6Full = n => v6Groups(n).map(x => x.toString(16).padStart(4, '0')).join(':');

export function parseAddr(s) {
  const t = s.trim();
  const v4 = parseV4(t);
  if (v4 !== null) return { fam: FAM[4], value: v4 };
  const v6 = parseV6(t);
  if (v6 !== null) return { fam: FAM[6], value: v6 };
  return null;
}

export const fmt = (fam, n) => (fam.v === 4 ? fmtV4(n) : fmtV6(n));
export const allOnes = fam => (1n << BigInt(fam.bits)) - 1n;
export const maskOf = (fam, p) => (allOnes(fam) >> BigInt(fam.bits - p)) << BigInt(fam.bits - p);

// Dotted-Maske → Präfix (oder null, wenn keine zusammenhängende Maske)
export function prefixOfMask(n, bits = 32) {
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
export const RANGES = Object.fromEntries(Object.entries(RANGES_RAW).map(([v, list]) => [v, list.map(([cidr, label]) => {
  const n = parseNetwork(cidr);
  return { net: n.addr, prefix: n.prefix, label };
}).sort((a, b) => b.prefix - a.prefix)]));

export function rangeLabel(fam, addr) {
  for (const r of RANGES[fam.v]) {
    if ((addr & maskOf(fam, r.prefix)) === r.net) return r.label;
  }
  return fam.v === 4 ? 'Öffentlich' : 'Nicht zugewiesen';
}

export function v4Class(addr) {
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

export function reverseZone(fam, network, prefix) {
  if (fam.v === 4) {
    const octets = fmtV4(network).split('.').slice(0, Math.floor(prefix / 8)).reverse();
    return `${octets.length ? `${octets.join('.')}.` : ''}in-addr.arpa`;
  }
  const nibbles = fmtV6Full(network).replace(/:/g, '').slice(0, Math.floor(prefix / 4)).split('').reverse();
  return `${nibbles.length ? `${nibbles.join('.')}.` : ''}ip6.arpa`;
}

// Zahlenformat (Tausendertrennzeichen) – der Netzplan stellt es auf seine Sprache um
let numberLocale = 'de-AT';
export const setNumberLocale = l => { numberLocale = l; };
export const num = n => n.toLocaleString(numberLocale);
export const big = n => (n >= 10n ** 15n ? `2^${n.toString(2).length - 1}` : num(n));

// ---------- Zusammenfassen ----------

export function rangeToCidrs(fam, start, end) {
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

export function parseRangeLine(token) {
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


// ---------- Hilfen für den Netzplan ----------

// Sortierschlüssel: 32 Hex-Stellen, damit SQL/Strings numerisch richtig sortieren
export const keyOf = n => n.toString(16).padStart(32, '0');
export const cidrText = (fam, network, prefix) => `${fmt(fam, network)}/${prefix}`;
export const lastOf = (fam, network, prefix) => network | (allOnes(fam) >> BigInt(prefix));
export const containsNet = (fam, network, prefix, other, otherPrefix) =>
  otherPrefix >= prefix && (other & maskOf(fam, prefix)) === network;

// Streng: genau ein Netz in CIDR-Schreibweise (oder mit Maske), Netzadresse wird normalisiert
export function parseCidr(text) {
  const n = parseNetwork(text);
  if (!n || n.error) return { error: n?.error || 'Ungültiges Netz' };
  if (!n.given) return { error: 'Bitte mit Präfix angeben, z. B. 192.168.10.0/24' };
  const network = n.addr & maskOf(n.fam, n.prefix);
  return { fam: n.fam, network, prefix: n.prefix, adjusted: network !== n.addr };
}
