// DNS-Namen im Netzplan – gemeinsam für Server (Abgleich mit BIND) und Oberfläche (Anzeige, Prüfung beim Tippen).
//
// Domain je Ebene: Bereich → Netz (gilt für alle Unternetze) → Adresse; die genaueste Angabe gewinnt.
// „-“ heißt: ab hier keine DNS-Einträge. Der Name einer Adresse ist ihr Hostname plus Domain;
// ein Hostname mit Punkt am Ende („nas.example.org.“) ist schon vollständig.
import { FAM, fmtV4, fmtV6, fmtV6Full, parseV6, parseV4, reverseZone } from '../ipcore.js';

export const NO_DNS = '-';
export const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS', 'PTR', 'NAPTR', 'SSHFP', 'TLSA', 'DS', 'HTTPS', 'SVCB'];
// Typen, deren Inhalt ein Name ist (Ziel, kleingeschrieben, mit Punkt am Ende)
export const NAME_TYPES = new Set(['CNAME', 'PTR', 'NS', 'DNAME']);

const LABEL_RE = /^(?!-)[a-z0-9_-]{1,63}(?<!-)$/;
const WILD_RE = /^\*$/;

// Ein Name ohne Punkt am Ende, Labels geprüft; erlaubt „*“ als erstes Label und „_“ (SRV, DKIM …)
export function validName(name, { wildcard = true } = {}) {
  const n = String(name || '').replace(/\.$/, '');
  if (!n || n.length > 253) return false;
  return n.split('.').every((l, i) => LABEL_RE.test(l) || (wildcard && i === 0 && WILD_RE.test(l)));
}

// Domain-Feld (Bereich, Netz, Adresse): '' = erben, '-' = kein DNS, sonst Domain
export function normDomain(value) {
  const v = String(value ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (!v || v === NO_DNS) return { value: v };
  if (!validName(v, { wildcard: false })) return { value: v, error: 'Ungültige Domain' };
  return { value: v };
}

const UMLAUT = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss', é: 'e', è: 'e', á: 'a', à: 'a', ó: 'o', ò: 'o', í: 'i', ú: 'u', ñ: 'n', ç: 'c' };
// Hostname → gültiger DNS-Name (klein, Umlaute umschreiben, Leerzeichen/Sonderzeichen → „-“)
export function cleanHost(host) {
  const s = String(host || '').trim().toLowerCase().replace(/[äöüßéèáàóòíúñç]/g, c => UMLAUT[c]);
  return s.split('.').map(l => l.replace(/[^a-z0-9_-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '').slice(0, 63)).filter(Boolean).join('.');
}

// Längste passende Zone für einen Namen (ohne Punkt am Ende)
export function zoneFor(name, zones) {
  let best = null;
  for (const z of zones) {
    const zn = typeof z === 'string' ? z : z.name;
    if ((name === zn || name.endsWith(`.${zn}`)) && (!best || zn.length > (typeof best === 'string' ? best : best.name).length)) best = z;
  }
  return best;
}

// Vollständiger Name einer Adresse: { fqdn, cleaned (Hostname wurde angepasst), dotted (Hostname mit Punkten) } oder { skip }
export function fqdnOf(hostname, domain, zones = []) {
  const raw = String(hostname || '').trim();
  if (!raw) return { skip: 'noname' };
  if (domain === NO_DNS) return { skip: 'off' };
  const absolute = raw.endsWith('.');
  const host = cleanHost(raw);
  if (!host) return { skip: 'invalid' };
  const cleaned = host !== raw.toLowerCase().replace(/\.$/, '');
  if (absolute) return { fqdn: host, cleaned };
  if (host.includes('.')) {
    // schon mit Domain eingetragen (nas.my.home) oder eine bekannte Zone am Ende
    if (domain && (host === domain || host.endsWith(`.${domain}`))) return { fqdn: host, cleaned };
    if (zoneFor(host, zones)) return { fqdn: host, cleaned };
    if (!domain) return { skip: 'nodomain', host };
    return { fqdn: `${host}.${domain}`, cleaned, dotted: true };
  }
  if (!domain) return { skip: 'nodomain', host };
  return { fqdn: `${host}.${domain}`, cleaned };
}

// „Weitere Namen“ einer Adresse: Komma, Leerzeichen oder Zeilen getrennt
export const aliasList = v => [...new Set(String(v || '').split(/[\s,;]+/).map(s => s.trim().toLowerCase()).filter(Boolean))];

export function normAliases(value) {
  const list = aliasList(value);
  for (const a of list) if (!validName(a.replace(/\.$/, ''))) return { value: list.join(', '), error: 'Ungültiger Name: {0}', args: [a] };
  return { value: list.join(', ') };
}

export function aliasFqdn(alias, domain, zones = []) {
  const a = String(alias || '').trim().toLowerCase();
  if (a.endsWith('.')) return a.slice(0, -1);
  if (a.includes('.') && (zoneFor(a, zones) || (domain && a.endsWith(`.${domain}`)))) return a;
  return domain && domain !== NO_DNS ? `${a}.${domain}` : null;
}

// Reverse-Name einer Adresse (fam = 4|6, value = BigInt)
export function reverseName(fam, value) {
  if (fam === 4) return `${fmtV4(value).split('.').reverse().join('.')}.in-addr.arpa`;
  return `${fmtV6Full(value).replace(/:/g, '').split('').reverse().join('.')}.ip6.arpa`;
}

// Reverse-Zone für ein Netz: IPv4 auf ganze Oktette (/8, /16, /24), IPv6 auf Nibbles; kleinere Netze → die umfassende /24
export function reverseZoneOfNet(fam, network, prefix) {
  const f = FAM[fam];
  const step = fam === 4 ? 8 : 4;
  const p = Math.min(Math.floor(prefix / step) * step, fam === 4 ? 24 : 124);
  return reverseZone(f, network, Math.max(p, step));
}

export const isReverse = z => z.endsWith('.in-addr.arpa') || z.endsWith('.ip6.arpa') || z === 'in-addr.arpa' || z === 'ip6.arpa';

// Inhalt eines Eintrags vereinheitlichen (für den Vergleich Plan ↔ Server)
export function normData(type, data, origin = '') {
  let d = String(data ?? '').trim().replace(/\s+/g, ' ');
  const abs = n => {
    if (n === '@') return `${origin}.`;
    if (n.endsWith('.')) return n.toLowerCase();
    return origin ? `${n}.${origin}.`.toLowerCase() : `${n}.`.toLowerCase();
  };
  if (NAME_TYPES.has(type)) return abs(d);
  if (type === 'MX') { const [p, n] = d.split(' '); return `${Number(p)} ${abs(n || '')}`; }
  if (type === 'SRV') { const [a, b, c, n] = d.split(' '); return `${Number(a)} ${Number(b)} ${Number(c)} ${abs(n || '')}`; }
  if (type === 'AAAA') { const v = parseV6(d); return v === null ? d.toLowerCase() : fmtV6(v); }
  if (type === 'A') { const v = parseV4(d); return v === null ? d : fmtV4(v); }
  if (type === 'TXT' || type === 'SPF') {
    // ohne Anführungszeichen eingegeben: als eine Zeichenkette nehmen
    if (!d.startsWith('"')) return txtQuote(d);
    return d;
  }
  if (type === 'CAA') { const m = /^(\d+)\s+(\S+)\s+(.*)$/.exec(d); return m ? `${Number(m[1])} ${m[2].toLowerCase()} ${m[3].startsWith('"') ? m[3] : `"${m[3]}"`}` : d; }
  return d;
}

// TXT in Stücke ≤ 255 Zeichen, mit Anführungszeichen
export function txtQuote(s) {
  const esc = String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const parts = [];
  for (let i = 0; i < esc.length || !parts.length; i += 255) parts.push(`"${esc.slice(i, i + 255)}"`);
  return parts.join(' ');
}

// Inhalt eines Eintrags prüfen – liefert eine Fehlermeldung oder ''
export function checkData(type, data) {
  const d = String(data ?? '').trim();
  if (!d) return 'Inhalt fehlt';
  if (/[\u0000-\u001f]/.test(d)) return 'Steuerzeichen im Inhalt';
  const nameOk = n => n === '@' || validName(n.replace(/\.$/, ''), { wildcard: false });
  const int = (v, max) => /^\d+$/.test(v) && Number(v) <= max;
  const parts = d.split(/\s+/);
  switch (type) {
    case 'A': return /^(\d{1,3})(\.\d{1,3}){3}$/.test(d) && d.split('.').every(x => Number(x) <= 255) ? '' : 'Keine gültige IPv4-Adresse';
    case 'AAAA': return /^[0-9a-f:]+$/i.test(d) && d.includes(':') ? '' : 'Keine gültige IPv6-Adresse';
    case 'CNAME': case 'PTR': case 'NS': case 'DNAME': return nameOk(d) ? '' : 'Kein gültiger Name';
    case 'MX': return parts.length === 2 && int(parts[0], 65535) && nameOk(parts[1]) ? '' : 'Format: Priorität Ziel (z. B. 10 mail.my.home.)';
    case 'SRV': return parts.length === 4 && parts.slice(0, 3).every(p => int(p, 65535)) && nameOk(parts[3]) ? '' : 'Format: Priorität Gewicht Port Ziel (z. B. 10 5 5060 sip.my.home.)';
    case 'CAA': return /^\d+\s+(issue|issuewild|iodef|issuemail)\s+\S/i.test(d) ? '' : 'Format: Flag Tag Wert (z. B. 0 issue "letsencrypt.org")';
    case 'TXT': case 'SPF': return d.length > 4000 ? 'Zu lang' : '';
    default: return d.length > 4000 ? 'Zu lang' : '';
  }
}

// TTL-Eingabe: Sekunden oder 5m, 1h, 1d, 1w
export function parseTtl(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return null;
  const m = /^(\d+)\s*([smhdw]?)$/.exec(s);
  if (!m) return NaN;
  return Number(m[1]) * ({ '': 1, s: 1, m: 60, h: 3600, d: 86400, w: 604800 }[m[2]]);
}
export const ttlText = s => (s === null || s === undefined ? '' : s % 604800 === 0 ? `${s / 604800}w` : s % 86400 === 0 ? `${s / 86400}d` : s % 3600 === 0 ? `${s / 3600}h` : s % 60 === 0 ? `${s / 60}m` : `${s}s`);
