// DNS-Werkzeug: eigene DNS-Abfragen (UDP/TCP, EDNS, DNSSEC-Bit) mit vollständiger Antwort – Kopf, Flags, alle
// Abschnitte, EDNS-Optionen (Extended DNS Errors) – und eine Ausgabe wie dig. Ohne externe Pakete.
import dgram from 'node:dgram';
import net from 'node:net';
import crypto from 'node:crypto';

export const TYPES = { A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, HINFO: 13, MX: 15, TXT: 16, AAAA: 28, SRV: 33, NAPTR: 35, DS: 43, SSHFP: 44, RRSIG: 46, NSEC: 47, DNSKEY: 48, NSEC3: 50, NSEC3PARAM: 51, TLSA: 52, SVCB: 64, HTTPS: 65, CAA: 257, ANY: 255 };
const TYPE_NAMES = Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [v, k]));
TYPE_NAMES[41] = 'OPT';
export const RCODES = ['NOERROR', 'FORMERR', 'SERVFAIL', 'NXDOMAIN', 'NOTIMP', 'REFUSED', 'YXDOMAIN', 'YXRRSET', 'NXRRSET', 'NOTAUTH', 'NOTZONE'];
const RCODE_EXT = { 16: 'BADVERS', 17: 'BADKEY', 18: 'BADTIME', 23: 'BADCOOKIE' };
// Extended DNS Errors (RFC 8914)
export const EDE = {
  0: 'Other', 1: 'Unsupported DNSKEY Algorithm', 2: 'Unsupported DS Digest Type', 3: 'Stale Answer', 4: 'Forged Answer', 5: 'DNSSEC Indeterminate',
  6: 'DNSSEC Bogus', 7: 'Signature Expired', 8: 'Signature Not Yet Valid', 9: 'DNSKEY Missing', 10: 'RRSIGs Missing', 11: 'No Zone Key Bit Set', 12: 'NSEC Missing',
  13: 'Cached Error', 14: 'Not Ready', 15: 'Blocked', 16: 'Censored', 17: 'Filtered', 18: 'Prohibited', 19: 'Stale NXDomain Answer', 20: 'Not Authoritative',
  21: 'Not Supported', 22: 'No Reachable Authority', 23: 'Network Error', 24: 'Invalid Data', 25: 'Signature Expired before Valid', 26: 'Too Early', 27: 'Unsupported NSEC3 Iterations Value',
  28: 'Unable to conform to policy', 29: 'Synthesized', 30: 'Invalid Query Type'
};

const encName = name => {
  const parts = String(name).replace(/\.$/, '').split('.').filter(Boolean);
  const bufs = parts.map(p => { const b = Buffer.from(p, 'utf8'); if (b.length > 63) throw new Error(`Namensteil zu lang: ${p}`); return Buffer.concat([Buffer.from([b.length]), b]); });
  return Buffer.concat([...bufs, Buffer.from([0])]);
};
// Anfrage bauen: RD (Rekursion gewünscht), CD (DNSSEC-Prüfung aus), EDNS mit DO-Bit
export function buildQuery(name, type, { rd = true, cd = false, edns = true, dnssec = false, nsid = false } = {}) {
  const qtype = TYPES[String(type).toUpperCase()];
  if (!qtype) throw new Error(`Typ ${type} wird nicht unterstützt`);
  const id = crypto.randomInt(0, 0x10000);
  const flags = (rd ? 0x0100 : 0) | (cd ? 0x0010 : 0);
  const head = Buffer.alloc(12);
  head.writeUInt16BE(id, 0); head.writeUInt16BE(flags, 2); head.writeUInt16BE(1, 4); head.writeUInt16BE(0, 6); head.writeUInt16BE(0, 8); head.writeUInt16BE(edns ? 1 : 0, 10);
  const q = Buffer.concat([encName(name), Buffer.from([qtype >> 8, qtype & 255, 0, 1])]);
  let opt = Buffer.alloc(0);
  if (edns) {
    const opts = nsid ? Buffer.from([0, 3, 0, 0]) : Buffer.alloc(0);
    opt = Buffer.alloc(11);
    opt.writeUInt8(0, 0); opt.writeUInt16BE(41, 1); opt.writeUInt16BE(1232, 3); opt.writeUInt8(0, 5); opt.writeUInt8(0, 6);
    opt.writeUInt16BE(dnssec ? 0x8000 : 0, 7); opt.writeUInt16BE(opts.length, 9);
    opt = Buffer.concat([opt, opts]);
  }
  return { id, buf: Buffer.concat([head, q, opt]) };
}

function readName(buf, off, depth = 0) {
  const labels = [];
  let jumped = false;
  let end = off;
  while (true) {
    if (off >= buf.length || depth > 20) throw new Error('Antwort beschädigt');
    const len = buf[off];
    if (len === 0) { off++; break; }
    if ((len & 0xc0) === 0xc0) {
      const ptr = ((len & 0x3f) << 8) | buf[off + 1];
      if (!jumped) end = off + 2;
      jumped = true; depth++;
      off = ptr;
      continue;
    }
    labels.push(buf.slice(off + 1, off + 1 + len).toString('latin1'));
    off += len + 1;
  }
  return { name: labels.length ? `${labels.join('.')}.` : '.', off: jumped ? end : off };
}
const b64 = b => b.toString('base64');
const hex = b => b.toString('hex').toUpperCase();
// IPv6 in Kurzform (längste Folge von Nullgruppen als ::)
function v6(d) {
  const g = d.toString('hex').match(/.{4}/g).map(x => x.replace(/^0+(?=.)/, ''));
  let best = [-1, 0];
  for (let i = 0; i < 8;) { if (g[i] !== '0') { i++; continue; } let j = i; while (j < 8 && g[j] === '0') j++; if (j - i > best[1]) best = [i, j - i]; i = j; }
  if (best[1] < 2) return g.join(':');
  return `${g.slice(0, best[0]).join(':')}::${g.slice(best[0] + best[1]).join(':')}`;
}
function rdata(buf, type, off, len) {
  const d = buf.slice(off, off + len);
  const nameAt = o => readName(buf, o).name;
  switch (type) {
    case 1: return len === 4 ? [...d].join('.') : hex(d);
    case 28: return len === 16 ? v6(d) : hex(d);
    case 2: case 5: case 12: return nameAt(off);
    case 6: { const m = readName(buf, off); const r = readName(buf, m.off); const v = [0, 4, 8, 12, 16].map(i => buf.readUInt32BE(r.off + i)); return `${m.name} ${r.name} ${v.join(' ')}`; }
    case 15: return `${d.readUInt16BE(0)} ${nameAt(off + 2)}`;
    case 16: { const out = []; let i = 0; while (i < d.length) { const l = d[i]; out.push(`"${d.slice(i + 1, i + 1 + l).toString('utf8').replace(/"/g, '\\"')}"`); i += l + 1; } return out.join(' '); }
    case 33: return `${d.readUInt16BE(0)} ${d.readUInt16BE(2)} ${d.readUInt16BE(4)} ${nameAt(off + 6)}`;
    case 257: { const tl = d[1]; return `${d[0]} ${d.slice(2, 2 + tl).toString('latin1')} "${d.slice(2 + tl).toString('utf8')}"`; }
    case 43: return `${d.readUInt16BE(0)} ${d[2]} ${d[3]} ${hex(d.slice(4))}`;
    case 48: return `${d.readUInt16BE(0)} ${d[2]} ${d[3]} ${b64(d.slice(4)).slice(0, 40)}…`;
    case 46: {
      const tc = d.readUInt16BE(0); const signer = readName(buf, off + 18);
      const ts = n => new Date(n * 1000).toISOString().replace(/[-:T]/g, '').slice(0, 14);
      return `${TYPE_NAMES[tc] || tc} ${d[2]} ${d[3]} ${d.readUInt32BE(4)} ${ts(d.readUInt32BE(8))} ${ts(d.readUInt32BE(12))} ${d.readUInt16BE(16)} ${signer.name} ${b64(buf.slice(signer.off, off + len)).slice(0, 24)}…`;
    }
    default: return `\\# ${len} ${hex(d).slice(0, 80)}`;
  }
}
export function parse(buf) {
  if (buf.length < 12) throw new Error('Antwort zu kurz');
  const id = buf.readUInt16BE(0);
  const f = buf.readUInt16BE(2);
  const counts = [4, 6, 8, 10].map(o => buf.readUInt16BE(o));
  let off = 12;
  const question = [];
  for (let i = 0; i < counts[0]; i++) { const n = readName(buf, off); off = n.off; question.push({ name: n.name, type: TYPE_NAMES[buf.readUInt16BE(off)] || buf.readUInt16BE(off) }); off += 4; }
  const sections = [[], [], []];
  let edns = null;
  for (let s = 0; s < 3; s++) {
    for (let i = 0; i < counts[s + 1]; i++) {
      const n = readName(buf, off); off = n.off;
      const type = buf.readUInt16BE(off); const cls = buf.readUInt16BE(off + 2); const ttl = buf.readUInt32BE(off + 4); const len = buf.readUInt16BE(off + 8);
      off += 10;
      if (type === 41) {
        const ede = []; let nsid = '';
        let o = off;
        while (o + 4 <= off + len) {
          const code = buf.readUInt16BE(o); const l = buf.readUInt16BE(o + 2); const v = buf.slice(o + 4, o + 4 + l);
          if (code === 15 && l >= 2) ede.push({ code: v.readUInt16BE(0), name: EDE[v.readUInt16BE(0)] || '?', text: v.slice(2).toString('utf8') });
          if (code === 3) nsid = v.toString('utf8').replace(/[^\x20-\x7e]/g, '') || hex(v);
          o += 4 + l;
        }
        edns = { udp: cls, ext_rcode: ttl >>> 24, version: (ttl >>> 16) & 255, do: !!(ttl & 0x8000), ede, nsid };
      } else {
        sections[s].push({ name: n.name, ttl, cls: cls === 1 ? 'IN' : cls, type: TYPE_NAMES[type] || `TYPE${type}`, data: rdata(buf, type, off, len) });
      }
      off += len;
    }
  }
  const rc = (f & 0xf) | ((edns?.ext_rcode || 0) << 4);
  return {
    id, opcode: (f >> 11) & 0xf, rcode: RCODES[rc] || RCODE_EXT[rc] || String(rc),
    flags: { qr: !!(f & 0x8000), aa: !!(f & 0x0400), tc: !!(f & 0x0200), rd: !!(f & 0x0100), ra: !!(f & 0x0080), ad: !!(f & 0x0020), cd: !!(f & 0x0010) },
    question, answer: sections[0], authority: sections[1], additional: sections[2], edns, size: buf.length
  };
}

// senden: UDP (bei TC automatisch TCP) oder gleich TCP
export function sendUdp(server, port, buf, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket(net.isIPv6(server) ? 'udp6' : 'udp4');
    const t0 = process.hrtime.bigint();
    const id = buf.readUInt16BE(0);
    const timer = setTimeout(() => { sock.close(); reject(Object.assign(new Error('keine Antwort (Zeitüberschreitung)'), { timeout: true })); }, timeout);
    sock.on('message', msg => {
      if (msg.length < 2 || msg.readUInt16BE(0) !== id) return;
      clearTimeout(timer); sock.close();
      resolve({ buf: msg, ms: Number(process.hrtime.bigint() - t0) / 1e6 });
    });
    sock.on('error', err => { clearTimeout(timer); try { sock.close(); } catch { /* zu */ } reject(err); });
    sock.send(buf, port, server);
  });
}
export function sendTcp(server, port, buf, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const t0 = process.hrtime.bigint();
    const sock = net.connect({ host: server, port });
    let data = Buffer.alloc(0);
    const timer = setTimeout(() => { sock.destroy(); reject(Object.assign(new Error('keine Antwort (Zeitüberschreitung)'), { timeout: true })); }, timeout);
    sock.on('connect', () => { const l = Buffer.alloc(2); l.writeUInt16BE(buf.length); sock.write(Buffer.concat([l, buf])); });
    sock.on('data', d => {
      data = Buffer.concat([data, d]);
      if (data.length >= 2 && data.length >= 2 + data.readUInt16BE(0)) { clearTimeout(timer); sock.end(); resolve({ buf: data.slice(2, 2 + data.readUInt16BE(0)), ms: Number(process.hrtime.bigint() - t0) / 1e6 }); }
    });
    sock.on('error', err => { clearTimeout(timer); reject(err); });
  });
}

// Ausgabe wie dig
export function digText(name, type, server, port, r, ms, opts = {}) {
  const fl = Object.entries(r.flags).filter(([, v]) => v).map(([k]) => k).join(' ');
  const sec = (title, list) => (list.length ? [`;; ${title} SECTION:`, ...list.map(x => `${x.name.padEnd(30)} ${String(x.ttl).padStart(6)} ${x.cls} ${x.type.padEnd(6)} ${x.data}`), ''] : []);
  return [
    `; <<>> Leitstand DNS-Werkzeug <<>> ${opts.tcp ? '+tcp ' : ''}${opts.dnssec ? '+dnssec ' : ''}${opts.rd === false ? '+norecurse ' : ''}${opts.cd ? '+cd ' : ''}@${server}${port !== 53 ? ` -p ${port}` : ''} ${name} ${type}`,
    `;; ->>HEADER<<- opcode: QUERY, status: ${r.rcode}, id: ${r.id}`,
    `;; flags: ${fl}; QUERY: ${r.question.length}, ANSWER: ${r.answer.length}, AUTHORITY: ${r.authority.length}, ADDITIONAL: ${r.additional.length + (r.edns ? 1 : 0)}`,
    '',
    ...(r.edns ? [';; OPT PSEUDOSECTION:', `; EDNS: version: ${r.edns.version}, flags:${r.edns.do ? ' do' : ''}; udp: ${r.edns.udp}`, ...r.edns.ede.map(e => `; EDE: ${e.code} (${e.name})${e.text ? `: (${e.text})` : ''}`), ...(r.edns.nsid ? [`; NSID: ${r.edns.nsid}`] : []), ''] : []),
    ';; QUESTION SECTION:', ...r.question.map(q => `;${q.name.padEnd(29)}        IN ${q.type}`), '',
    ...sec('ANSWER', r.answer), ...sec('AUTHORITY', r.authority), ...sec('ADDITIONAL', r.additional),
    `;; Query time: ${Math.round(ms)} msec`,
    `;; SERVER: ${server}#${port}(${server}) (${opts.via || (opts.tcp ? 'TCP' : 'UDP')})`,
    `;; WHEN: ${new Date().toUTCString()}`,
    `;; MSG SIZE  rcvd: ${r.size}`
  ].join('\n');
}
// IP → Name für PTR (in-addr.arpa / ip6.arpa)
export function reverseName(ip) {
  if (net.isIPv4(ip)) return `${ip.split('.').reverse().join('.')}.in-addr.arpa`;
  if (net.isIPv6(ip)) {
    const parts = ip.split('::');
    const head = parts[0] ? parts[0].split(':') : [];
    const tail = parts[1] ? parts[1].split(':') : [];
    const full = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail].map(x => x.padStart(4, '0')).join('');
    return `${full.split('').reverse().join('.')}.ip6.arpa`;
  }
  return null;
}
