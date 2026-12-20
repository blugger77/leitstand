import net from 'node:net';
import dns from 'node:dns';

// Eigene IP (intern/öffentlich) und Analyse öffentlicher IP-Adressen.
// Quellen: Reverse-DNS (eigener Resolver), RIPEstat (ASN, Präfix, Standort, Abuse-Kontakt),
// RDAP (Registrierung beim zuständigen RIR) und DNS-Blocklisten.

const V4_RANGES = [
  ['0.0.0.0/8', 'Dieses Netz'], ['10.0.0.0/8', 'Privat (RFC 1918)'], ['100.64.0.0/10', 'Carrier-Grade-NAT (RFC 6598)'],
  ['127.0.0.0/8', 'Loopback'], ['169.254.0.0/16', 'Link-Local (APIPA)'], ['172.16.0.0/12', 'Privat (RFC 1918)'],
  ['192.0.0.0/24', 'IETF-Protokolle'], ['192.0.2.0/24', 'Dokumentation (TEST-NET-1)'], ['192.168.0.0/16', 'Privat (RFC 1918)'],
  ['198.18.0.0/15', 'Benchmark (RFC 2544)'], ['198.51.100.0/24', 'Dokumentation (TEST-NET-2)'],
  ['203.0.113.0/24', 'Dokumentation (TEST-NET-3)'], ['224.0.0.0/4', 'Multicast'], ['240.0.0.0/4', 'Reserviert']
];
const V6_RANGES = [
  [/^::1?$/, 'Loopback / unspezifiziert'], [/^f[cd]/i, 'Unique Local (ULA)'], [/^fe[89ab]/i, 'Link-Local'],
  [/^ff/i, 'Multicast'], [/^2001:0?db8:/i, 'Dokumentation'], [/^::ffff:/i, 'IPv4-gemappt']
];

const v4Num = ip => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);

export function classify(ip) {
  const v = net.isIP(ip);
  if (v === 4) {
    const n = v4Num(ip);
    for (const [cidr, label] of V4_RANGES) {
      const [base, p] = cidr.split('/');
      const size = 2 ** (32 - Number(p));
      const start = v4Num(base);
      if (n >= start && n < start + size) return { version: 4, public: false, label };
    }
    return { version: 4, public: true, label: 'Öffentlich' };
  }
  if (v === 6) {
    for (const [re, label] of V6_RANGES) if (re.test(ip)) return { version: 6, public: false, label };
    return { version: 6, public: /^[23]/.test(ip), label: /^[23]/.test(ip) ? 'Öffentlich (Global Unicast)' : 'Reserviert' };
  }
  return null;
}

const plainIp = ip => String(ip || '').trim().replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, '$1');

const withTimeout = (promise, ms, msg = 'Zeitüberschreitung') =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(msg)), ms))]);

export function createIpTools({ request }) {
  const cache = new Map();
  const memo = async (key, ttl, fn) => {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value;
    const value = await fn();
    cache.set(key, { at: Date.now(), value });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return value;
  };

  // JSON holen und Weiterleitungen folgen (rdap.org leitet zum zuständigen RIR weiter)
  async function getJson(url, hops = 4) {
    const res = await request(url, { timeout: 7000, headers: { Accept: 'application/rdap+json, application/json' } });
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location && hops > 0) {
      return getJson(new URL(res.headers.location, url).href, hops - 1);
    }
    if (res.status === 404) throw new Error('nicht gefunden');
    if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function getText(url) {
    const res = await request(url, { timeout: 5000, headers: { Accept: 'text/plain, application/json' } });
    if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
    return res.text.trim();
  }

  // Öffentliche IP des Servers (= Internet-Anschluss, über den Leitstand ins Netz geht)
  async function serverPublic(version) {
    const sources = version === 6
      ? ['https://api6.ipify.org', 'https://ipv6.icanhazip.com']
      : ['https://api.ipify.org', 'https://ipv4.icanhazip.com', 'https://ifconfig.me/ip'];
    for (const url of sources) {
      try {
        const ip = plainIp(await getText(url));
        if (net.isIP(ip) === version) return ip;
      } catch { /* nächste Quelle */ }
    }
    return null;
  }

  // Adresse des Browsers: direkte Verbindung, hinter einem Reverse-Proxy im LAN der weitergereichte Client
  function clientIp(req) {
    const socket = plainIp(req.socket?.remoteAddress);
    const fwd = plainIp(String(req.headers['x-forwarded-for'] || '').split(',')[0] || req.headers['x-real-ip']);
    const sc = classify(socket);
    if (fwd && net.isIP(fwd) && sc && !sc.public) return fwd;
    return socket;
  }

  async function myIp(req) {
    const client = clientIp(req);
    const c = classify(client);
    const [v4, v6] = await Promise.all([
      memo('pub4', 5 * 60_000, () => serverPublic(4)),
      memo('pub6', 5 * 60_000, () => serverPublic(6))
    ]);
    return {
      client,
      clientLabel: c?.label || '',
      clientPublic: c?.public ? client : null,
      server: { v4, v6 }
    };
  }

  async function reverse(ip) {
    try {
      const names = await withTimeout(dns.promises.reverse(ip), 4000);
      // Forward-Bestätigung: zeigt der Name wieder auf die Adresse?
      const confirmed = await Promise.all(names.slice(0, 3).map(async name => {
        try {
          const addrs = await withTimeout(net.isIP(ip) === 4 ? dns.promises.resolve4(name) : dns.promises.resolve6(name), 3000);
          return addrs.some(a => plainIp(a) === ip);
        } catch { return false; }
      }));
      return { names, confirmed: names.length ? confirmed.some(Boolean) : null };
    } catch {
      return { names: [], confirmed: null };
    }
  }

  async function ripe(ip) {
    const base = 'https://stat.ripe.net/data';
    const q = `resource=${encodeURIComponent(ip)}&sourceapp=leitstand`;
    const [prefix, geo, abuse] = await Promise.allSettled([
      getJson(`${base}/prefix-overview/data.json?${q}`),
      getJson(`${base}/maxmind-geo-lite/data.json?${q}`),
      getJson(`${base}/abuse-contact-finder/data.json?${q}`)
    ]);
    const out = {};
    if (prefix.status === 'fulfilled') {
      const d = prefix.value?.data || {};
      out.prefix = d.resource || null;
      out.announced = d.announced ?? null;
      out.asns = (d.asns || []).map(a => ({ asn: a.asn, holder: a.holder }));
      out.block = d.block ? { name: d.block.name, desc: d.block.desc } : null;
    } else out.prefixError = prefix.reason?.message;
    if (geo.status === 'fulfilled') {
      const loc = geo.value?.data?.located_resources?.[0]?.locations?.[0];
      if (loc) out.geo = { country: loc.country || '', city: loc.city || '', lat: loc.latitude, lon: loc.longitude, coverage: loc.covered_percentage };
    }
    if (abuse.status === 'fulfilled') out.abuse = abuse.value?.data?.abuse_contacts || [];
    return out;
  }

  async function rdap(ip) {
    const d = await getJson(`https://rdap.org/ip/${encodeURIComponent(ip)}`);
    const vcardName = e => (e?.vcardArray?.[1] || []).find(x => x[0] === 'fn')?.[3] || '';
    const ev = a => (d.events || []).find(e => e.eventAction === a)?.eventDate || null;
    const org = (d.entities || []).find(e => (e.roles || []).includes('registrant')) || (d.entities || [])[0];
    const port43 = d.port43 || '';
    return {
      name: d.name || '',
      handle: d.handle || '',
      range: d.startAddress && d.endAddress ? `${d.startAddress} – ${d.endAddress}` : '',
      cidr: (d.cidr0_cidrs || []).map(c => `${c.v4prefix || c.v6prefix}/${c.length}`).join(', '),
      type: d.type || '',
      country: d.country || '',
      org: vcardName(org),
      registered: ev('registration'),
      changed: ev('last changed'),
      remarks: (d.remarks || []).flatMap(r => r.description || []).slice(0, 4),
      source: port43
    };
  }

  // DNS-Blocklisten (nur IPv4). Spamhaus antwortet öffentlichen Resolvern mit 127.255.255.x = nicht prüfbar.
  const DNSBL = [
    ['zen.spamhaus.org', 'Spamhaus ZEN'], ['bl.spamcop.net', 'SpamCop'], ['b.barracudacentral.org', 'Barracuda'],
    ['dnsbl.dronebl.org', 'DroneBL'], ['psbl.surriel.com', 'PSBL']
  ];
  async function blocklists(ip) {
    if (net.isIP(ip) !== 4) return [];
    const rev = ip.split('.').reverse().join('.');
    const look = name => withTimeout(dns.promises.resolve4(name), 3500);
    return Promise.all(DNSBL.map(async ([zone, name]) => {
      // Gegenprobe: 127.0.0.2 ist auf jeder Liste eingetragen. Fehlt sie, funktioniert die Abfrage nicht
      // (z. B. Resolver ohne Internet) – dann nicht fälschlich „nicht gelistet“ melden.
      const probe = await look(`2.0.0.127.${zone}`).then(a => a.some(x => /^127\.0\.0\.\d+$/.test(x)), () => false);
      if (!probe) return { name, zone, state: 'unknown', detail: 'Liste vom Server aus nicht abfragbar' };
      try {
        const a = await look(`${rev}.${zone}`);
        if (a.some(x => x.startsWith('127.255.255.'))) return { name, zone, state: 'unknown', detail: 'Abfrage abgelehnt (öffentlicher Resolver)' };
        return { name, zone, state: 'listed', detail: a.join(', ') };
      } catch (err) {
        if (['ENOTFOUND', 'ENODATA'].includes(err.code)) return { name, zone, state: 'clean', detail: '' };
        return { name, zone, state: 'unknown', detail: err.code || err.message };
      }
    }));
  }

  // Shodan InternetDB: was Shodan beim letzten Scan gesehen hat (kein Echtzeit-Stand, frei ohne Schlüssel)
  async function shodan(ip) {
    const res = await request(`https://internetdb.shodan.io/${encodeURIComponent(ip)}`, { timeout: 7000 });
    if (res.status === 404) return { known: false };
    if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
    const d = res.json();
    return {
      known: true,
      ports: (d.ports || []).map(Number).sort((a, b) => a - b),
      hostnames: d.hostnames || [],
      cpes: d.cpes || [],
      vulns: d.vulns || [],
      tags: d.tags || []
    };
  }

  // Live-Portscan von außen. Standard: portchecker.io (Open Source, kostenlos, ohne Schlüssel, nur IPv4,
  // meldet je TCP-Port „verbindbar“ ja/nein). Mit HACKERTARGET_API_KEY stattdessen Nmap über HackerTarget
  // (unterscheidet zu/gefiltert, aber nur dessen feste Portliste). Ergebnis 15 Minuten gemerkt.
  const SERVICES = {
    21: 'ftp', 22: 'ssh', 23: 'telnet', 25: 'smtp', 53: 'dns', 80: 'http', 110: 'pop3', 143: 'imap', 443: 'https',
    445: 'smb', 465: 'smtps', 587: 'submission', 993: 'imaps', 995: 'pop3s', 1194: 'openvpn', 1723: 'pptp',
    3000: 'web', 3306: 'mysql', 3389: 'rdp', 5000: 'synology', 5001: 'synology-ssl', 5432: 'postgres', 5900: 'vnc',
    8000: 'web', 8006: 'proxmox', 8080: 'http-alt', 8081: 'http-alt', 8123: 'home-assistant', 8443: 'https-alt',
    9000: 'web', 9443: 'portainer', 32400: 'plex', 51820: 'wireguard'
  };
  const DEFAULT_PORTS = [21, 22, 23, 25, 53, 80, 110, 143, 443, 445, 587, 993, 1194, 1723, 3306, 3389, 5000, 5001,
    5432, 5900, 8006, 8080, 8123, 8443, 9443, 32400];

  async function portscan(input, { fresh = false, ports: wanted = [] } = {}) {
    const ip = plainIp(input);
    const scope = classify(ip);
    if (!scope) throw new Error('Keine gültige IP-Adresse');
    if (!scope.public) throw new Error('Nur öffentliche Adressen lassen sich von außen prüfen');
    const htKey = process.env.HACKERTARGET_API_KEY || '';
    const ports = [...new Set([...DEFAULT_PORTS, ...wanted.map(Number).filter(p => Number.isInteger(p) && p >= 1 && p <= 65535)])]
      .sort((a, b) => a - b).slice(0, 60);
    const key = `p|${ip}|${htKey ? 'ht' : ports.join(',')}`;
    if (fresh) cache.delete(key);
    return memo(key, 15 * 60_000, async () => {
      try {
        if (htKey) return await hackertarget(ip, htKey);
        if (scope.version !== 4) throw new Error('Der Portscan von außen kann derzeit nur IPv4-Adressen prüfen');
        const res = await request('https://portchecker.io/api/query', {
          method: 'POST', timeout: 45_000,
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: { host: ip, ports }
        });
        if (res.status === 429) throw new Error('Portscanner gerade ausgelastet (zu viele Anfragen) – in ein paar Minuten nochmal');
        let d;
        try { d = res.json(); } catch { throw new Error(`Portscanner: unerwartete Antwort (HTTP ${res.status})`); }
        if (res.status >= 400 || d.error) throw new Error(`Portscanner: ${d.msg || d.detail || `HTTP ${res.status}`}`);
        return {
          ip, at: new Date().toISOString(), source: 'portchecker.io', states: 'binary',
          ports: (d.check || []).map(c => ({ port: c.port, proto: 'tcp', state: c.status ? 'open' : 'noanswer', service: SERVICES[c.port] || '' }))
        };
      } catch (err) {
        cache.delete(key);
        throw err;
      }
    });
  }

  async function hackertarget(ip, apikey) {
    const res = await request(`https://api.hackertarget.com/nmap/?q=${encodeURIComponent(ip)}&apikey=${encodeURIComponent(apikey)}`, { timeout: 60_000, headers: { Accept: 'text/plain' } });
    const text = res.text || '';
    if (res.status >= 400 || /^error|exceeded/i.test(text.trim())) {
      throw new Error(/exceeded/i.test(text) ? 'Tageskontingent bei HackerTarget aufgebraucht' : `HackerTarget: ${text.trim().slice(0, 160) || `HTTP ${res.status}`}`);
    }
    const ports = [];
    for (const line of text.split('\n')) {
      const m = /^(\d+)\/(tcp|udp)\s+(\S+)\s+(\S+)?/.exec(line.trim());
      if (m) ports.push({ port: Number(m[1]), proto: m[2], state: m[3], service: m[4] || '' });
    }
    if (!ports.length && !/Host seems down|0 hosts up/i.test(text)) throw new Error('HackerTarget: unerwartete Antwort');
    return { ip, at: new Date().toISOString(), ports, source: 'HackerTarget (Nmap)', states: 'nmap', hostDown: !ports.length };
  }

  async function analyze(input) {
    const ip = plainIp(input);
    const scope = classify(ip);
    if (!scope) throw new Error('Keine gültige IP-Adresse');
    return memo(`a|${ip}`, 10 * 60_000, async () => {
      const result = { ip, version: scope.version, public: scope.public, label: scope.label, errors: [] };
      result.reverse = await reverse(ip);
      if (!scope.public) return result;
      const [r, reg, bl, sh] = await Promise.allSettled([ripe(ip), rdap(ip), blocklists(ip), shodan(ip)]);
      if (sh.status === 'fulfilled') result.shodan = sh.value;
      else result.errors.push(`Shodan: ${sh.reason?.message}`);
      if (r.status === 'fulfilled') Object.assign(result, { network: r.value });
      else result.errors.push(`RIPEstat: ${r.reason?.message}`);
      if (reg.status === 'fulfilled') result.rdap = reg.value;
      else result.errors.push(`RDAP: ${reg.reason?.message}`);
      result.blocklists = bl.status === 'fulfilled' ? bl.value : [];
      if (result.errors.length) setTimeout(() => cache.delete(`a|${ip}`), 60_000); // Fehler nicht lange merken
      return result;
    });
  }

  return { myIp, analyze, portscan, classify };
}
