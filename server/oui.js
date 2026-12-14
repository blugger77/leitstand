// MAC-Hersteller-Datenbank (IEEE-Registrierungen MA-L/MA-M/MA-S).
// Quelle: Wireshark-"manuf"-Liste, ersatzweise die drei CSV-Listen der IEEE.
// Die Liste wird beim Image-Build mitgeliefert (/app/oui.tsv) und auf dem Server
// regelmäßig nach DATA_DIR/oui.tsv aktualisiert. Eigenes Format: "HEX/BITS\tKurz\tName".
import fs from 'node:fs';
import path from 'node:path';

const WIRESHARK = 'https://www.wireshark.org/download/automated/data/manuf';
const IEEE = [
  'https://standards-oui.ieee.org/oui/oui.csv',
  'https://standards-oui.ieee.org/oui28/mam.csv',
  'https://standards-oui.ieee.org/oui36/oui36.csv'
];
// Täglich aktualisieren: stündlich prüfen, laden sobald die Liste älter als 20 Stunden ist
const MAX_AGE_HOURS = 20;
const RETRY_HOURS = 6; // nach einem Fehlschlag (z. B. kein Internet) frühestens wieder nach …
const MIN_ENTRIES = 10000;

const BLOCK = { 24: 'MA-L', 28: 'MA-M', 36: 'MA-S' };

// Bekannte Adressen, die nicht (sinnvoll) in der IEEE-Liste stehen.
// match: Hex-Präfix (12 Stellen = genau diese Adresse); label darf {x} = letztes Byte dezimal enthalten.
const SPECIAL = [
  ['ffffffffffff', 'Broadcast'],
  ['0180c2000000', 'Spanning Tree (STP/RSTP)'],
  ['0180c2000002', 'Slow Protocols (LACP, OAM)'],
  ['0180c2000003', '802.1X (EAPOL)'],
  ['0180c200000e', 'LLDP'],
  ['0180c2000001', 'Ethernet Pause-Frames'],
  ['01000ccccccc', 'Cisco CDP / VTP / DTP'],
  ['01000ccccccd', 'Cisco PVST+'],
  ['01000c', 'Cisco Multicast'],
  ['00000c07ac', 'HSRP v1 – Gruppe {x}'],
  ['00000c9ff', 'HSRP v2 (virtuelle MAC)'],
  ['00005e0001', 'VRRP (IPv4) – VRID {x}'],
  ['00005e0002', 'VRRP (IPv6) – VRID {x}'],
  ['0007b4', 'GLBP (virtuelle MAC)'],
  ['01005e', 'IPv4-Multicast'],
  ['3333', 'IPv6-Multicast'],
  ['0242', 'Docker (Standard-Bridge)'],
  ['525400', 'QEMU/KVM (virtuelle Netzwerkkarte)'],
  ['0a0027', 'VirtualBox (Host-Only-Adapter)']
];

// ---------- Einlesen ----------

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

// Wireshark-manuf: "00:00:0C\tCisco\tCisco Systems, Inc" bzw. "00:55:DA:00:00:00/28\tKurz\tLang"
export function parseManuf(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const cols = line.split('\t');
    const m = /^([0-9A-Fa-f:.-]+)(?:\/(\d+))?$/.exec(cols[0]?.trim() || '');
    if (!m) continue;
    const hex = m[1].replace(/[^0-9a-fA-F]/g, '').toLowerCase();
    const bits = m[2] ? Number(m[2]) : hex.length * 4;
    if (bits < 8 || bits > 48 || bits % 4 || hex.length * 4 < bits) continue;
    const short = clean(cols[1]);
    const long = clean(cols[2]) || short;
    if (!long) continue;
    rows.push([hex.slice(0, bits / 4), bits, short, long]);
  }
  return rows;
}

// IEEE-CSV: Registry,Assignment,Organization Name,Organization Address
export function parseIeeeCsv(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/).slice(1)) {
    if (!line.trim()) continue;
    const [, assignment, name] = parseCsvLine(line);
    const hex = String(assignment || '').toLowerCase();
    if (!/^[0-9a-f]{6,9}$/.test(hex) || !clean(name)) continue;
    rows.push([hex, hex.length * 4, '', clean(name)]);
  }
  return rows;
}

const toTsv = rows => rows.map(([hex, bits, short, long]) => `${hex}/${bits}\t${short.replace(/\t/g, ' ')}\t${long.replace(/\t/g, ' ')}`).join('\n') + '\n';

function fromTsv(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    const [key, short, long] = line.split('\t');
    const m = /^([0-9a-f]+)\/(\d+)$/.exec(key || '');
    if (m && long) rows.push([m[1], Number(m[2]), short || '', long]);
  }
  return rows;
}

async function download(url, timeoutMs = 60000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': 'Leitstand (OUI-Update)' } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > 30 * 1024 * 1024) throw new Error(`${url}: zu groß`);
  return text;
}

// Lädt die aktuelle Liste aus dem Internet. Liefert { rows, source }.
export async function fetchOui() {
  const errors = [];
  try {
    const rows = parseManuf(await download(WIRESHARK));
    if (rows.length >= MIN_ENTRIES) return { rows, source: 'Wireshark' };
    errors.push(`Wireshark: nur ${rows.length} Einträge`);
  } catch (err) { errors.push(err.message); }
  try {
    const parts = await Promise.all(IEEE.map(u => download(u)));
    const rows = parts.flatMap(parseIeeeCsv);
    if (rows.length >= MIN_ENTRIES) return { rows, source: 'IEEE' };
    errors.push(`IEEE: nur ${rows.length} Einträge`);
  } catch (err) { errors.push(err.message); }
  throw new Error(`Herstellerliste nicht ladbar – ${errors.join('; ')}`);
}

// ---------- Datenbank ----------

export function createOui({ dataDir, bundledFile, autoUpdate = true, log = console }) {
  const localFile = path.join(dataDir, 'oui.tsv');
  const metaFile = path.join(dataDir, 'oui.json');
  let maps = new Map(); // bits -> Map(hexPrefix -> [short, long])
  let entries = [];
  let meta = { count: 0, source: null, updated: null, file: null };
  let updating = null;

  const readMeta = file => {
    try { return JSON.parse(fs.readFileSync(file.replace(/\.tsv$/, '.json'), 'utf8')); } catch { return {}; }
  };

  function load() {
    // Die jüngere der beiden Dateien gewinnt (mitgelieferte nach Image-Update, sonst die heruntergeladene)
    const candidates = [localFile, bundledFile].filter(f => f && fs.existsSync(f))
      .map(f => ({ f, info: readMeta(f), mtime: fs.statSync(f).mtimeMs }))
      .map(c => ({ ...c, time: Date.parse(c.info.updated || '') || c.mtime }))
      .sort((a, b) => b.time - a.time);
    for (const c of candidates) {
      const rows = fromTsv(fs.readFileSync(c.f, 'utf8'));
      if (!rows.length) continue;
      const next = new Map();
      for (const [hex, bits, short, long] of rows) {
        if (!next.has(bits)) next.set(bits, new Map());
        next.get(bits).set(hex, [short, long]);
      }
      maps = new Map([...next.entries()].sort((a, b) => b[0] - a[0])); // längste Präfixe zuerst
      entries = rows;
      meta = { count: rows.length, source: c.info.source || 'mitgeliefert', updated: new Date(c.time).toISOString(), file: c.f === localFile ? 'data' : 'image' };
      return true;
    }
    return false;
  }

  async function update() {
    if (updating) return updating;
    updating = (async () => {
      const { rows, source } = await fetchOui();
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(`${localFile}.tmp`, toTsv(rows));
      fs.renameSync(`${localFile}.tmp`, localFile);
      fs.writeFileSync(metaFile, JSON.stringify({ source, updated: new Date().toISOString() }));
      load();
      log.info?.(`OUI-Liste aktualisiert: ${rows.length} Einträge (${source})`);
      return status();
    })().finally(() => { updating = null; });
    return updating;
  }

  function status() {
    return { ...meta, updating: !!updating };
  }

  function lookupHex(hex) {
    for (const [bits, map] of maps) {
      if (hex.length * 4 < bits) continue;
      const hit = map.get(hex.slice(0, bits / 4));
      if (hit) return { bits, prefix: hex.slice(0, bits / 4), short: hit[0], vendor: hit[1] };
    }
    return null;
  }

  function special(hex) {
    for (const [match, label] of SPECIAL) {
      if (hex.startsWith(match)) return label.replace('{x}', String(parseInt(hex.slice(10, 12), 16)));
    }
    return null;
  }

  // Eine Adresse (12 Hex-Stellen) oder ein Präfix (6–11 Hex-Stellen) auflösen.
  function describe(hex) {
    const first = parseInt(hex.slice(0, 2), 16);
    const full = hex.length === 12;
    const hit = lookupHex(hex);
    return {
      hex,
      full,
      vendor: hit?.vendor || null,
      short: hit?.short || null,
      block: hit ? (BLOCK[hit.bits] || `/${hit.bits}`) : null,
      prefix: hit?.prefix || null,
      bits: hit?.bits || null,
      multicast: (first & 1) === 1,
      local: (first & 2) === 2,
      special: special(hex)
    };
  }

  // Hersteller nach Namen suchen
  function search(query, limit = 300) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return { total: 0, rows: [] };
    const found = entries.filter(([, , short, long]) => {
      const text = `${short} ${long}`.toLowerCase();
      return words.every(w => text.includes(w));
    });
    found.sort((a, b) => a[3].localeCompare(b[3], 'de') || a[1] - b[1] || a[0].localeCompare(b[0]));
    return {
      total: found.length,
      rows: found.slice(0, limit).map(([hex, bits, short, long]) => ({ prefix: hex, bits, block: BLOCK[bits] || `/${bits}`, short, vendor: long }))
    };
  }

  if (!load()) log.warn?.('Keine OUI-Herstellerliste vorhanden – wird geladen, sobald Internet verfügbar ist.');

  if (autoUpdate) {
    let lastTry = 0;
    const check = () => {
      const ageH = meta.updated ? (Date.now() - Date.parse(meta.updated)) / 3600000 : Infinity;
      if (ageH <= MAX_AGE_HOURS || Date.now() - lastTry < RETRY_HOURS * 3600000) return;
      lastTry = Date.now();
      update().catch(err => log.warn?.(`OUI-Update fehlgeschlagen: ${err.message}`));
    };
    setTimeout(check, 15000).unref();
    setInterval(check, 3600 * 1000).unref();
  }

  return { status, update, describe, search, isLoaded: () => entries.length > 0 };
}

// ---------- MACs aus beliebigem Text (ARP-/MAC-Tabellen) holen ----------

const MAC_RE = /(?<![0-9a-f:.-])(?:[0-9a-f]{1,2}([:-])[0-9a-f]{1,2}(?:\1[0-9a-f]{1,2}){4}|[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}|[0-9a-f]{12})(?![0-9a-f:.-])/gi;

export function extractMacs(text, limit = 2000) {
  const out = [];
  const seen = new Map();
  for (const m of text.matchAll(MAC_RE)) {
    const raw = m[0];
    const hex = /[:-]/.test(raw)
      ? raw.split(/[:-]/).map(p => p.padStart(2, '0')).join('').toLowerCase()
      : raw.replace(/\./g, '').toLowerCase();
    if (seen.has(hex)) { seen.get(hex).count++; continue; }
    const item = { hex, count: 1 };
    seen.set(hex, item);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

// Reines Präfix wie "00:1A:2B", "001a2b", "00-1A-2B-3" (6–11 Hex-Stellen)
export function parsePrefix(text) {
  const t = text.trim();
  if (!/^[0-9a-f]{1,2}([:.-]?[0-9a-f]{1,2}){2,5}$/i.test(t) && !/^[0-9a-f]{6,11}$/i.test(t)) return null;
  const hex = t.replace(/[^0-9a-f]/gi, '').toLowerCase();
  return hex.length >= 6 && hex.length <= 11 ? hex : null;
}

// CLI: node server/oui.js <ziel.tsv>  – wird im Dockerfile beim Build ausgeführt
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname) && process.argv[2]) {
  const target = process.argv[2];
  fetchOui().then(({ rows, source }) => {
    fs.writeFileSync(target, toTsv(rows));
    fs.writeFileSync(target.replace(/\.tsv$/, '.json'), JSON.stringify({ source, updated: new Date().toISOString() }));
    console.log(`OUI-Liste: ${rows.length} Einträge (${source}) → ${target}`);
  }).catch(err => { console.error(err.message); process.exit(1); });
}
