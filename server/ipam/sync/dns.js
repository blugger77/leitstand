// DNS als Datenquelle: Reverse-Lookup (PTR) der eingetragenen Adressen gegen einen oder zwei DNS-Server.
// Liefert nur Hostnamen – sagt nichts darüber, ob eine Adresse in Benutzung ist.
import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';

export const NAME = 'DNS';
export const DESCRIPTION = 'Hostnamen per Reverse-Lookup (PTR) von deinen DNS-Servern';
export const SOURCES = {
  ptr: { name: 'PTR', label: 'Reverse-Lookup (PTR)', help: 'Für jede eingetragene Adresse des Bereichs den Namen beim DNS-Server nachschlagen', short: 'DNS', type: 'addresses', attrs: ['hostname'], targets: true, exactName: true, defaults: { every: 360, mode: 'auto' } }
};

export const FIELDS = [
  { key: 'server1', label: 'DNS-Server', placeholder: '192.168.1.1', required: true },
  { key: 'server2', label: 'Zweiter DNS-Server (optional)', placeholder: '192.168.1.2' },
  { key: 'strip', label: 'Domain abschneiden (nur den Namen vorne verwenden, z. B. nas.home.lan → nas)', type: 'checkbox' },
  { key: 'capitalize', label: 'Ersten Buchstaben groß schreiben (nas → Nas)', type: 'checkbox' }
];

export const HINT = 'Gefragt wird vom Leitstand-Server aus. Der erste Server antwortet normalerweise; der zweite springt ein, wenn er nicht erreichbar ist.';

export function validate(cfg) {
  for (const k of ['server1', 'server2']) {
    const v = String(cfg[k] || '').trim();
    if (!v) continue;
    // erlaubt: 192.168.1.1, 192.168.1.1:5353, ::1, [::1]:5353
    const host = v.startsWith('[') ? v.slice(1, v.indexOf(']')) : v.split(':').length === 2 ? v.split(':')[0] : v;
    if (!isIP(host)) return `„${v}“ ist keine IP-Adresse`;
  }
  return cfg.server1 ? '' : 'DNS-Server angeben';
}

// Name wie gewünscht aufbereiten
export function shapeName(name, cfg) {
  let n = String(name || '').replace(/\.$/, '').trim();
  if (!n) return '';
  if (cfg.strip) n = n.split('.')[0];
  if (cfg.capitalize) n = n.charAt(0).toUpperCase() + n.slice(1);
  return n.slice(0, 253);
}

// Name für die Rückwärtsabfrage: 10.0.8.12 → 12.8.0.10.in-addr.arpa, IPv6 als Nibbles unter ip6.arpa
export function arpaOf(address) {
  if (isIP(address) === 4) return `${address.split('.').reverse().join('.')}.in-addr.arpa`;
  const parts = address.split('::');
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length > 1 && parts[1] ? parts[1].split(':') : [];
  const groups = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail].map(g => g.padStart(4, '0'));
  return `${groups.join('').split('').reverse().join('.')}.ip6.arpa`;
}
const NO_NAME = ['ENOTFOUND', 'ENODATA', 'NXDOMAIN', 'NOTFOUND'];

export function createClient(cfg) {
  const servers = [cfg.server1, cfg.server2].map(s => String(s || '').trim()).filter(Boolean);
  if (!servers.length) throw new Error('DNS-Server fehlt');
  const resolver = new Resolver({ timeout: 2500, tries: 2 });
  resolver.setServers(servers);

  return {
    // targets: Adressen des Bereichs (vom Abgleich übergeben)
    async ptr({ targets = [] } = {}) {
      const out = [];
      const resolved = []; // voller Name (bzw. leer = kein PTR) für die Spalte „DNS (aufgelöst)“
      let found = 0;
      let failed = 0;
      let lastErr = '';
      const queue = [...targets];
      const worker = async () => {
        while (queue.length) {
          const t = queue.shift();
          try {
            const names = await resolver.resolvePtr(arpaOf(t.address));
            resolved.push({ address: t.address, family: t.family, name: String(names?.[0] || '').replace(/\.$/, '') });
            const hostname = shapeName(names?.[0], cfg);
            if (hostname) { out.push({ address: t.address, family: t.family, source: 'ptr', mac: '', hostname, iface: '', fixed: false }); found++; }
          } catch (err) {
            if (!NO_NAME.includes(err.code)) { failed++; lastErr = err.code || err.message; } else resolved.push({ address: t.address, family: t.family, name: '' });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(24, queue.length || 1) }, worker));
      if (targets.length && failed === targets.length) throw new Error(`DNS-Server antwortet nicht (${lastErr})`);
      if (!targets.length) {
        // nichts zu prüfen: wenigstens die Erreichbarkeit testen
        try { await resolver.resolvePtr(arpaOf('127.0.0.1')); } catch (err) { if (!NO_NAME.includes(err.code)) throw new Error(`DNS-Server antwortet nicht (${err.code || err.message})`); }
      }
      return { items: out, resolved, note: `${found} von ${targets.length} Adressen mit Namen${failed ? `, ${failed} ohne Antwort` : ''}` };
    },
  };
}
