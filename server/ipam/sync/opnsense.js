// OPNsense als Datenquelle für den Netzplan (nur lesend).
// Benötigt einen API-Schlüssel (System → Zugang → Benutzer → API-Schlüssel) mit Leserechten auf
// DHCP-Leases und -Reservierungen (Dnsmasq, Kea oder ISC), Diagnose: ARP/NDP und Interfaces.
import { parseAddr, maskOf, fmt } from '../../../public/ipcore.js';

// Je Quelle: type addresses|nets, attrs = Attribute, die sie liefert, usage = zeigt „in Benutzung“,
// dhcp = nicht feste Einträge sind DHCP, short = Kürzel für Marken, defaults = Intervall/Modus beim Anlegen
export const NAME = 'OPNsense';
export const DESCRIPTION = 'Firewall: DHCP-Leases, ARP/NDP und Interface-Netze';
export const SOURCES = {
  leases: { name: 'DHCP', label: 'DHCP-Leases', help: 'Dnsmasq, Kea oder ISC – je nachdem, was auf der Firewall läuft', short: 'DHCP', type: 'addresses', attrs: ['hostname', 'mac', 'status'], usage: true, dhcp: true, defaults: { every: 15, mode: 'auto' } },
  arp: { name: 'ARP', label: 'ARP-Tabelle', help: 'IPv4-Geräte, mit denen die Firewall zuletzt gesprochen hat', short: 'ARP', type: 'addresses', attrs: ['hostname', 'mac', 'status'], usage: true, defaults: { every: 15, mode: 'manual' } },
  ndp: { name: 'NDP', label: 'NDP-Tabelle', help: 'dasselbe für IPv6', short: 'NDP', type: 'addresses', attrs: ['hostname', 'mac', 'status'], usage: true, defaults: { every: 60, mode: 'manual' } },
  reservations: { name: 'Reservierungen', label: 'DHCP-Reservierungen', help: 'Feste Zuordnungen MAC → IP (Kea-Reservierungen oder Dnsmasq-Hosts) – zum Vergleich mit den Reservierungen im Plan', short: 'RES', type: 'addresses', attrs: ['hostname', 'mac'], reservation: true, defaults: { every: 60, mode: 'observe' } },
  interfaces: { name: 'Interfaces', label: 'Interface-Netze', help: 'Netze und VLANs der Firewall-Interfaces', short: 'IF', type: 'nets', attrs: ['vlan'], defaults: { every: 1440, mode: 'manual' } }
};

export const FIELDS = [
  { key: 'url', label: 'URL der Firewall', placeholder: 'https://192.168.1.1', required: true },
  { key: 'key', label: 'API-Key', secret: true, required: true },
  { key: 'secret', label: 'API-Secret', secret: true, required: true },
  { key: 'insecure', label: 'Zertifikat nicht prüfen (selbst signiert)', type: 'checkbox' },
  { key: 'dhcp', label: 'DHCP mit Kea verwalten (Scopes und Reservierungen aus dem Netzplan übertragen – braucht Schreibrechte für „Services: Kea DHCP“)', type: 'checkbox' },
  { key: 'dhcpAuto', label: 'DHCP-Änderungen sofort übertragen (ohne Vorschau, wenige Sekunden nach jeder Änderung im Netzplan)', type: 'checkbox' }
];

export const HINT = 'Der API-Benutzer braucht nur Leserechte (DHCP-Leases und -Reservierungen, Diagnose: ARP/NDP, Interfaces) – Schreibrechte für Kea nur, wenn der Netzplan DHCP verwalten soll. Für Diagramme „aus den Geräten“ zusätzlich lesend: Systeminformationen, Firmware-Status und Gateway-Status (fehlt etwas, bleibt das Feld im Plan leer).';

const pick = (row, ...keys) => {
  for (const k of keys) if (row?.[k] !== undefined && row[k] !== null && row[k] !== '') return row[k];
  return '';
};
const macOf = v => {
  const hex = String(v || '').replace(/[^0-9a-f]/gi, '');
  return hex.length === 12 ? hex.toLowerCase().match(/../g).join(':') : '';
};
const rowsOf = r => (Array.isArray(r) ? r : Array.isArray(r?.rows) ? r.rows : []);

export function createClient(cfg, { requestJson }) {
  if (!cfg?.url) throw new Error('URL fehlt');
  const base = String(cfg.url).replace(/\/+$/, '');
  const opts = {
    headers: { Authorization: `Basic ${Buffer.from(`${cfg.key || ''}:${cfg.secret || ''}`).toString('base64')}` },
    insecure: !!cfg.insecure,
    timeout: 15000,
    maxBytes: 20_000_000
  };
  const get = p => requestJson(`${base}${p}`, opts);
  // Such-Endpunkte: alles auf einmal (rowCount -1), erst POST, dann GET
  const search = async p => {
    try {
      return rowsOf(await requestJson(`${base}${p}`, { ...opts, method: 'POST', body: { current: 1, rowCount: -1, searchPhrase: '' } }));
    } catch (err) {
      if (/Zugriff verweigert/.test(err.message)) throw err;
      return rowsOf(await get(`${p}?current=1&rowCount=-1`));
    }
  };
  // Erster Endpunkt, der antwortet
  const first = async list => {
    let lastErr;
    for (const fn of list) {
      try { return await fn(); } catch (err) { lastErr = err; }
    }
    throw lastErr;
  };

  const entry = (address, row, source) => {
    const a = parseAddr(String(address || '').trim());
    if (!a) return null;
    return {
      address: fmt(a.fam, a.value), family: a.fam.v, source,
      mac: macOf(pick(row, 'mac', 'hwaddr', 'hw_address', 'hwaddress', 'macaddr')),
      hostname: String(pick(row, 'hostname', 'client-hostname', 'client_hostname', 'name')).replace(/\.$/, '').slice(0, 253),
      iface: String(pick(row, 'if_descr', 'intf_description', 'interface', 'if', 'intf')).slice(0, 60),
      // feste Zuordnung (Reservierung/statischer Lease) oder dynamisch
      fixed: row?.is_reserved === true || row?.is_reserved === '1' || /static|reserved/i.test(String(pick(row, 'type')))
    };
  };

  // Abgelaufene/freigegebene Leases zählen nicht (ISC: state/ends, Kea: state 1 = abgelehnt, 2 = abgelaufen, expire)
  const leaseActive = r => {
    const st = String(r.state ?? r.binding_state ?? '').toLowerCase();
    if (['expired', 'free', 'released', 'abandoned', 'backup', 'declined', '1', '2'].includes(st)) return false;
    const exp = Number(r.expire ?? r.expires);
    if (Number.isFinite(exp) && exp > 1e9 && exp * 1000 < Date.now()) return false;
    const ends = Date.parse(r.ends ?? '');
    if (!Number.isNaN(ends) && ends < Date.now() && r.type !== 'static') return false;
    return true;
  };

  return {
    // Alle DHCP-Dienste abfragen, die antworten (z. B. Kea für v4 und Dnsmasq für v6)
    async leases() {
      const tries = [
        ['Dnsmasq', '/api/dnsmasq/leases/search'],
        ['Kea v4', '/api/kea/leases4/search'],
        ['Kea v6', '/api/kea/leases6/search'],
        ['ISC v4', '/api/dhcpv4/leases/search_lease'],
        ['ISC v6', '/api/dhcpv6/leases/search_lease']
      ];
      const out = [];
      const used = [];
      let denied = null;
      for (const [name, path] of tries) {
        try {
          const rows = await search(path);
          if (rows.length) used.push(`${name} (${rows.length})`);
          for (const r of rows.filter(leaseActive)) {
            const e = entry(pick(r, 'address', 'ip', 'ipaddr'), r, 'leases');
            if (e) out.push(e);
          }
        } catch (err) {
          if (/Zugriff verweigert/.test(err.message)) denied = err;
        }
      }
      if (!out.length && denied) throw denied;
      return { items: out, note: used.length ? used.join(', ') : 'keine Leases gefunden' };
    },

    async arp() {
      const rows = await first([() => search('/api/diagnostics/interface/search_arp'), async () => rowsOf(await get('/api/diagnostics/interface/getArp'))]);
      return { items: rows.filter(r => !r.expired || r.expired === '0').map(r => entry(pick(r, 'ip', 'address'), r, 'arp')).filter(Boolean) };
    },

    async ndp() {
      const rows = await first([() => search('/api/diagnostics/interface/search_ndp'), async () => rowsOf(await get('/api/diagnostics/interface/getNdp'))]);
      return { items: rows.map(r => entry(String(pick(r, 'ip', 'address')).split('%')[0], r, 'ndp')).filter(e => e && !/^fe80:/i.test(e.address)) };
    },

    // Feste Zuordnungen: Kea-Reservierungen (v4) und Dnsmasq-Hosts – was antwortet, zählt
    async reservations() {
      const out = [];
      const used = [];
      let denied = null;
      const tries = [
        ['Kea', '/api/kea/dhcpv4/search_reservation', r => [[pick(r, 'ip_address', 'ipaddr'), r]]],
        ['Dnsmasq', '/api/dnsmasq/settings/search_host', r => String(pick(r, 'ip', 'address')).split(/[,\s]+/).filter(Boolean).map(ip => [ip, { ...r, hostname: pick(r, 'host', 'hostname'), mac: pick(r, 'hwaddr', 'mac') }])]
      ];
      for (const [name, path, ips] of tries) {
        try {
          const rows = await search(path);
          if (rows.length) used.push(`${name} (${rows.length})`);
          for (const r of rows) for (const [ip, row] of ips(r)) {
            const e = entry(ip, { ...row, mac: row.mac || row.hw_address }, 'reservations');
            if (e && e.mac) out.push({ ...e, fixed: true });
          }
        } catch (err) {
          if (/Zugriff verweigert/.test(err.message)) denied = err;
        }
      }
      if (!out.length && denied) throw denied;
      return { items: out, note: used.length ? used.join(', ') : 'keine Reservierungen gefunden' };
    },

    // Topologie für Diagramme: Name/Version der Firewall, Gateways (WAN), eigene MACs und Interface-Netze
    async topology() {
      // einzelne Abfragen dürfen fehlen (Rechte), aber nicht alle – sonst ist die Firewall nicht erreichbar
      const errs = [];
      const soft = pr => pr.catch(err => { errs.push(err); return {}; });
      const [sys, fw, gw, conf, names] = await Promise.all([
        soft(get('/api/diagnostics/system/systemInformation')),
        soft(get('/api/core/firmware/status')),
        soft(get('/api/routes/gateway/status')),
        soft(get('/api/diagnostics/interface/getInterfaceConfig')),
        soft(get('/api/diagnostics/interface/getInterfaceNames'))
      ]);
      if (errs.length === 5) throw errs[0];
      const macs = [...new Set(Object.values(conf || {}).map(c => macOf(c?.macaddr || c?.['macaddr_hw'] || '')).filter(Boolean))];
      const gateways = rowsOf(gw?.items ? gw.items : gw).map(g => ({ name: String(g.name || '').slice(0, 60), address: String(g.address || g.gateway || ''), status: String(g.status_translated || g.status || ''), iface: String(names?.[g.interface] || g.interface || '').slice(0, 60), monitor: String(g.monitor || '') })).filter(g => g.name);
      const nets = (await this.interfaces().catch(() => ({ items: [] }))).items.filter(n => n.family === 4);
      const name = String(sys?.name || sys?.hostname || (Array.isArray(sys) ? '' : '') || '').slice(0, 80);
      return {
        firewall: { src: 'opnsense', name: name || 'OPNsense', model: `OPNsense ${String(fw?.product_version || fw?.product?.product_version || '').slice(0, 30)}`.trim(), macs, ip: base.replace(/^https?:\/\//, '').replace(/[:/].*$/, '') },
        gateways, nets
      };
    },

    // Netze der Interfaces (ohne Link-Local, Host-Routen und Loopback)
    async interfaces() {
      const [conf, names] = await Promise.all([
        get('/api/diagnostics/interface/getInterfaceConfig'),
        get('/api/diagnostics/interface/getInterfaceNames').catch(() => ({}))
      ]);
      const out = [];
      for (const [dev, c] of Object.entries(conf || {})) {
        if (/^(lo|enc|pflog|pfsync)\d/.test(dev)) continue;
        const tag = Number(c?.vlan?.tag ?? c?.vlan_tag ?? (/(?:vlan|_vlan|\.)(\d{1,4})$/i.exec(dev)?.[1]));
        for (const ip of [...(c?.ipv4 || []), ...(c?.ipv6 || [])]) {
          const a = parseAddr(String(ip.ipaddr || '').split('%')[0]);
          const bits = Number(ip.subnetbits);
          if (!a || !Number.isInteger(bits) || ip['link-local'] || /^fe80:/i.test(ip.ipaddr)) continue;
          if (bits >= (a.fam.v === 4 ? 31 : 127)) continue;
          const network = a.value & maskOf(a.fam, bits);
          out.push({
            network: fmt(a.fam, network), prefix: bits, family: a.fam.v,
            gateway: fmt(a.fam, a.value), iface: String(names?.[dev] || dev).slice(0, 60), device: dev,
            vlan: Number.isInteger(tag) && tag >= 1 && tag <= 4094 ? tag : null
          });
        }
      }
      return { items: out };
    }
  };
}

