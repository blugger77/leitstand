// Zonendateien (BIND-Format) lesen: $ORIGIN, $TTL, $INCLUDE (gemeldet, nicht gelesen), relative Namen, „@“,
// leere Besitzer (= vorheriger Name), Klammern über mehrere Zeilen, Kommentare, Zeichenketten in Anführungszeichen,
// TTL/Klasse in beliebiger Reihenfolge, TTL-Einheiten (1h, 2d …).
import { RECORD_TYPES } from '../../../public/ipam/dnsname.js';

const KNOWN = new Set([...RECORD_TYPES, 'SOA', 'DNAME', 'SPF', 'LOC', 'HINFO', 'RP', 'AFSDB', 'DNSKEY', 'RRSIG', 'NSEC', 'NSEC3', 'NSEC3PARAM', 'CDS', 'CDNSKEY', 'URI', 'OPENPGPKEY']);
const TTL_RE = /^\d+[smhdw]?(\d+[smhdw])*$/i;
const ttlSec = s => {
  if (/^\d+$/.test(s)) return Number(s);
  let n = 0;
  for (const [, v, u] of s.toLowerCase().matchAll(/(\d+)([smhdw])/g)) n += Number(v) * { s: 1, m: 60, h: 3600, d: 86400, w: 604800 }[u];
  return n;
};

// Zeilen in Wörter zerlegen (Klammern zusammenführen, Kommentare weg, "…" als ein Wort)
function logicalLines(text) {
  const out = [];
  let cur = [];
  let depth = 0;
  let startLine = 1;
  let lineNo = 0;
  let leadingBlank = false;
  for (const line of text.split(/\r?\n/)) {
    lineNo++;
    if (depth === 0) { cur = []; startLine = lineNo; leadingBlank = /^[ \t]/.test(line); }
    let i = 0;
    while (i < line.length) {
      const c = line[i];
      if (c === ';') break;
      if (c === ' ' || c === '\t') { i++; continue; }
      if (c === '(') { depth++; i++; continue; }
      if (c === ')') { depth = Math.max(0, depth - 1); i++; continue; }
      if (c === '"') {
        let j = i + 1;
        let s = '"';
        while (j < line.length && line[j] !== '"') { if (line[j] === '\\' && j + 1 < line.length) { s += line[j] + line[j + 1]; j += 2; } else s += line[j++]; }
        cur.push(`${s}"`);
        i = j + 1;
        continue;
      }
      let j = i;
      while (j < line.length && !' \t;()"'.includes(line[j])) j++;
      cur.push(line.slice(i, j));
      i = j;
    }
    if (depth === 0 && cur.length) out.push({ words: cur, line: startLine, blank: leadingBlank });
  }
  if (depth !== 0 && cur.length) out.push({ words: cur, line: startLine, blank: leadingBlank, unclosed: true });
  return out;
}

// Liefert { origin, records: [{ name, ttl, type, data, line }], problems: [{ line, msg }], defaultTtl, soa }
export function parseZone(text, origin = '') {
  let org = String(origin || '').toLowerCase().replace(/\.$/, '');
  let defTtl = null;
  let last = null;
  let lastTtl = null;
  const records = [];
  const problems = [];
  let soa = null;
  const abs = n => {
    const l = n.toLowerCase();
    if (l === '@') return org;
    if (l.endsWith('.')) return l.slice(0, -1);
    return org ? `${l}.${org}` : l;
  };
  for (const { words, line, blank, unclosed } of logicalLines(text)) {
    if (unclosed) problems.push({ line, msg: 'Klammer nicht geschlossen', args: [] });
    const w = [...words];
    const d = w[0].toUpperCase();
    if (d === '$ORIGIN') { org = (w[1] || '').toLowerCase().replace(/\.$/, ''); continue; }
    if (d === '$TTL') { defTtl = ttlSec(w[1] || '0'); continue; }
    if (d === '$INCLUDE') { problems.push({ line, msg: '$INCLUDE {0} wird nicht gelesen – Datei einzeln hochladen', args: [w[1] || ''] }); continue; }
    if (d === '$GENERATE') { problems.push({ line, msg: '$GENERATE wird nicht unterstützt', args: [] }); continue; }
    let name;
    if (blank) name = last;
    else name = abs(w.shift());
    if (name === null || name === undefined) { problems.push({ line, msg: 'Eintrag ohne Namen', args: [] }); continue; }
    let ttl = null;
    // TTL und Klasse in beliebiger Reihenfolge
    for (let k = 0; k < 2 && w.length; k++) {
      if (TTL_RE.test(w[0])) ttl = ttlSec(w.shift());
      else if (/^(IN|CH|HS|CS)$/i.test(w[0])) w.shift();
    }
    const type = (w.shift() || '').toUpperCase();
    if (!KNOWN.has(type)) { problems.push({ line, msg: 'Unbekannter Typ „{0}“', args: [type] }); continue; }
    let data = w.join(' ');
    if (!data) { problems.push({ line, msg: '{0} ohne Inhalt', args: [type] }); continue; }
    if (type === 'SOA') {
      const [mname, rname, serial, refresh, retry, expire, minimum] = w;
      soa = { name, mname: abs(mname || ''), rname: abs(rname || ''), serial: Number(serial), refresh: ttlSec(refresh || '0'), retry: ttlSec(retry || '0'), expire: ttlSec(expire || '0'), minimum: ttlSec(minimum || '0'), line };
      if (!org) org = name;
      if (defTtl === null) defTtl = soa.minimum;
    }
    // Namen im Inhalt absolut machen (relativ zum $ORIGIN der Zeile)
    if (['CNAME', 'PTR', 'NS', 'DNAME'].includes(type)) data = `${abs(w[0])}.`;
    else if (type === 'MX' && w.length === 2) data = `${Number(w[0])} ${abs(w[1])}.`;
    else if (type === 'SRV' && w.length === 4) data = `${w.slice(0, 3).map(Number).join(' ')} ${w[3] === '.' ? '.' : `${abs(w[3])}.`}`;
    if (ttl === null) ttl = lastTtl ?? defTtl;
    last = name;
    lastTtl = ttl;
    records.push({ name, ttl, type, data, line });
  }
  return { origin: org, records, problems, defaultTtl: defTtl, soa };
}

// Zonenname aus dem Dateinamen raten: db.my.home, my.home.zone, my.home.db, 11.168.192.in-addr.arpa
export function zoneFromFilename(file) {
  let n = String(file || '').split(/[\\/]/).pop().toLowerCase();
  n = n.replace(/\.(zone|db|txt|hosts)$/, '').replace(/^(db|zone)\./, '');
  return /^[a-z0-9_.-]+\.[a-z0-9-]+$/.test(n) ? n : '';
}
