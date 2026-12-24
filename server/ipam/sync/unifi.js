// UniFi Network als Datenquelle für den Netzplan – und auf Wunsch als Ziel: Namen (Alias) und feste IPs der Clients
// lassen sich aus dem Netzplan nach UniFi schreiben (der Netzplan ist führend).
// UniFi OS (Cloud Gateway, UDM, Cloud Key, UniFi OS Server) oder klassischer Network-Controller.
// Anmeldung entweder mit API-Key (UniFi OS: Einstellungen → Control Plane → Integrationen) oder mit einem
// lokalen Benutzer (Leserechte; zum Schreiben Administrator-Rechte für die Site).
import { parseAddr, maskOf, fmt } from '../../../public/ipcore.js';

export const NAME = 'UniFi';
export const DESCRIPTION = 'UniFi Network: verbundene Clients, feste IPs und Netze/VLANs';
export const SOURCES = {
  clients: { name: 'Clients', label: 'Verbundene Clients', help: 'Geräte, die gerade im LAN/WLAN sind – mit Name (Alias), Hostname und MAC', short: 'UniFi', type: 'addresses', attrs: ['hostname', 'mac', 'status'], usage: true, defaults: { every: 15, mode: 'auto' } },
  fixed: { name: 'Feste IPs', label: 'Feste IPs', help: 'Bekannte Clients mit fester IP-Zuweisung (auch wenn gerade offline)', short: 'UniFi', type: 'addresses', attrs: ['hostname', 'mac'], defaults: { every: 360, mode: 'manual' } },
  networks: { name: 'Netze', label: 'Netze', help: 'Netze und VLANs aus den UniFi-Einstellungen', short: 'UniFi', type: 'nets', attrs: ['vlan'], defaults: { every: 1440, mode: 'manual' } }
};

export const FIELDS = [
  { key: 'url', label: 'Adresse der UniFi-Konsole', placeholder: 'https://192.168.1.1', required: true },
  { key: 'apikey', label: 'API-Key (empfohlen) – oder Benutzer/Passwort', secret: true },
  { key: 'username', label: 'Benutzer (wenn kein API-Key)' },
  { key: 'password', label: 'Passwort', secret: true },
  { key: 'site', label: 'Site (leer = default)', placeholder: 'default' },
  { key: 'insecure', label: 'Zertifikat nicht prüfen (selbst signiert)', type: 'checkbox' },
  { key: 'write', label: 'Namen und feste IPs aus dem Netzplan in UniFi schreiben dürfen (nur auf Klick im Abgleich; braucht Schreibrechte)', type: 'checkbox' }
];

export const HINT = 'Zum Lesen genügen Leserechte; zum Schreiben von Namen und festen IPs braucht der Benutzer bzw. API-Key Administrator-Rechte. API-Key: UniFi OS → Einstellungen → Control Plane → Integrationen. Alternativ ein lokaler Benutzer (keine Zwei-Faktor-Anmeldung, kein UI-Konto).';
// Kann in das Zielsystem schreiben (wenn in den Einstellungen erlaubt)
export const WRITES = ['name', 'fixed'];

export function validate(cfg) {
  if (!cfg.apikey && !(cfg.username && cfg.password)) return 'API-Key oder Benutzer und Passwort angeben';
  return '';
}

const macOf = v => {
  const hex = String(v || '').replace(/[^0-9a-f]/gi, '');
  return hex.length === 12 ? hex.toLowerCase().match(/../g).join(':') : '';
};
const cookieHeader = setCookie => (setCookie || []).map(c => c.split(';')[0]).join('; ');
const clean = v => String(v || '').replace(/\.$/, '').trim().slice(0, 253);

export function createClient(cfg, { request }) {
  if (!cfg?.url) throw new Error('URL fehlt');
  const base = String(cfg.url).replace(/\/+$/, '');
  const site = encodeURIComponent(cfg.site || 'default');
  const insecure = !!cfg.insecure;
  let session = null; // { headers, prefix }

  async function login() {
    if (cfg.apikey) {
      // API-Key: UniFi OS mit /proxy/network, sonst klassischer Pfad
      for (const prefix of ['/proxy/network', '']) {
        const res = await request(`${base}${prefix}/api/s/${site}/stat/health`, { headers: { 'X-API-KEY': cfg.apikey }, insecure, timeout: 15000 });
        if (res.status === 200) return { headers: { 'X-API-KEY': cfg.apikey }, prefix };
        if (res.status === 401 || res.status === 403) throw new Error('API-Key abgelehnt – Key und Rechte prüfen');
      }
      throw new Error('UniFi Network nicht gefunden – Adresse prüfen');
    }
    const body = { username: cfg.username, password: cfg.password, remember: true };
    const denied = 'Anmeldung fehlgeschlagen – Benutzer/Passwort prüfen (lokaler Benutzer ohne Zwei-Faktor)';
    // 1. UniFi OS (UDM, Cloud Gateway, Cloud Key Gen2+, UniFi OS Server)
    const os = await request(`${base}/api/auth/login`, { method: 'POST', body, insecure, timeout: 15000 });
    if (os.status === 200) {
      const csrf = os.headers['x-csrf-token'] || os.headers['x-updated-csrf-token'] || '';
      return { headers: { Cookie: cookieHeader(os.headers['set-cookie']), ...(csrf ? { 'X-CSRF-Token': csrf } : {}) }, prefix: '/proxy/network' };
    }
    if (os.status === 429) throw new Error('Zu viele Anmeldeversuche – kurz warten');
    // 2. Klassischer Network-Controller – kennt /api/auth/login nicht und antwortet dort je nach Version mit 401/404
    const classic = await request(`${base}/api/login`, { method: 'POST', body, insecure, timeout: 15000 });
    if (classic.status === 200) {
      const csrf = (classic.headers['set-cookie'] || []).map(c => /^csrf_token=([^;]+)/.exec(c)?.[1]).find(Boolean) || '';
      return { headers: { Cookie: cookieHeader(classic.headers['set-cookie']), ...(csrf ? { 'X-CSRF-Token': csrf } : {}) }, prefix: '' };
    }
    if (classic.status === 429) throw new Error('Zu viele Anmeldeversuche – kurz warten');
    if ([400, 401, 403].includes(classic.status) || [400, 401, 403].includes(os.status)) throw new Error(denied);
    throw new Error(`Anmeldung fehlgeschlagen (HTTP ${os.status}/${classic.status}) – Adresse und Port prüfen`);
  }

  async function call(path, method = 'GET', body = undefined) {
    session ||= await login();
    const res = await request(`${base}${session.prefix}/api/s/${site}${path}`, { method, body, headers: session.headers, insecure, timeout: 20000, maxBytes: 30_000_000 });
    if (res.status === 401 || res.status === 403) throw new Error(method === 'GET' ? 'Zugriff verweigert – Zugangsdaten prüfen' : 'Schreiben verweigert – Benutzer bzw. API-Key braucht Administrator-Rechte');
    if (res.status >= 400) {
      let msg = '';
      try { msg = res.json()?.meta?.msg || ''; } catch { /* egal */ }
      throw new Error(`HTTP ${res.status}${msg ? ` (${msg})` : ''}`);
    }
    const j = res.json();
    return Array.isArray(j?.data) ? j.data : [];
  }
  const get = path => call(path);

  const entry = (ip, row, source, fixed) => {
    const a = parseAddr(String(ip || '').trim());
    if (!a) return null;
    return {
      address: fmt(a.fam, a.value), family: a.fam.v, source,
      mac: macOf(row.mac),
      // Alias aus UniFi („Name“) vor dem gemeldeten Hostnamen
      hostname: clean(row.name || row.hostname),
      iface: String(row.network || row.essid || row.last_connection_network_name || '').slice(0, 60),
      fixed,
      // für den Abgleich in Gegenrichtung: Alias, Client-Datensatz, feste IP
      extra: { alias: clean(row.name), uid: row.user_id || row._id || '', network_id: row.network_id || '', fixed_ip: row.use_fixedip ? String(row.fixed_ip || '') : '' }
    };
  };

  return {
    async clients() {
      const rows = await get('/stat/sta');
      const out = [];
      for (const r of rows) {
        const e = entry(r.ip || r.last_ip, r, 'clients', !!r.use_fixedip);
        if (e) out.push(e);
        for (const v6 of r.ipv6_addresses || []) {
          const e6 = entry(v6, r, 'clients', false);
          if (e6 && !/^fe80:/i.test(e6.address)) out.push(e6);
        }
      }
      return { items: out, note: `${rows.length} Clients` };
    },

    async fixed() {
      const rows = (await get('/rest/user')).filter(r => r.use_fixedip && r.fixed_ip);
      return { items: rows.map(r => entry(r.fixed_ip, r, 'fixed', true)).filter(Boolean) };
    },

    // Netze aus networkconf: ip_subnet ist „Gateway/Präfix“ (z. B. 192.168.10.1/24); WAN/VPN ohne Subnetz entfallen
    async networks() {
      const rows = await get('/rest/networkconf');
      // DHCP macht UniFi nur mit eigenem Gateway (UDM, UCG, UXG, USG) – sonst ist „DHCP an“ in der Netz-Einstellung ohne Wirkung
      const devices = await get('/stat/device-basic').catch(() => []);
      const hasGateway = devices.some(d => ['ugw', 'udm', 'uxg'].includes(String(d.type || '').toLowerCase()));
      const out = [];
      const vlanOnly = [];
      for (const r of rows) {
        if (/^wan|vpn/i.test(String(r.purpose || ''))) continue;
        // „Nur VLAN“ (Gateway ist nicht UniFi, z. B. OPNsense): kein Subnetz – nur Name und VLAN-ID
        if (!r.ip_subnet && !(r.ipv6_interface_type === 'static' && r.ipv6_subnet)) { vlanOnly.push(`${r.name || '?'}${r.vlan ? ` (VLAN ${r.vlan})` : ''}`); continue; }
        for (const subnet of [r.ip_subnet, r.ipv6_interface_type === 'static' ? r.ipv6_subnet : null].filter(Boolean)) {
          const [ip, bitsRaw] = String(subnet).split('/');
          const a = parseAddr(ip);
          const bits = Number(bitsRaw);
          if (!a || !Number.isInteger(bits) || bits >= (a.fam.v === 4 ? 31 : 127)) continue;
          const vlan = r.vlan_enabled !== false && Number(r.vlan) >= 1 && Number(r.vlan) <= 4094 ? Number(r.vlan) : null;
          out.push({
            network: fmt(a.fam, a.value & maskOf(a.fam, bits)), prefix: bits, family: a.fam.v,
            gateway: fmt(a.fam, a.value), iface: String(r.name || '').slice(0, 60), vlan,
            dhcp: a.fam.v === 4 ? hasGateway && !!r.dhcpd_enabled : false, ref: String(r._id || '')
          });
        }
      }
      const note = [`${out.length} mit Subnetz`, vlanOnly.length ? `${vlanOnly.length} nur VLAN ohne Subnetz (übersprungen): ${vlanOnly.slice(0, 8).join(', ')}${vlanOnly.length > 8 ? ' …' : ''}` : ''].filter(Boolean).join(' · ');
      return { items: out, note };
    },

    // Topologie für Diagramme: UniFi-Geräte (Switches, APs, Gateways) mit Uplink (an welchem Gerät und Port)
    async topology() {
      const rows = await get('/stat/device');
      const TYPE = { usw: 'switch', uap: 'ap', ugw: 'gateway', udm: 'gateway', uxg: 'gateway', ucg: 'gateway', uck: 'server', uph: 'phone' };
      const devices = rows.map(d => {
        const up = d.uplink || {};
        const ports = (d.port_table || []).map(pt => ({ idx: pt.port_idx, name: String(pt.name || '').slice(0, 40), up: !!pt.up, speed: Number(pt.speed) || 0, uplink: !!pt.is_uplink, poe: !!pt.poe_enable }));
        return {
          src: 'unifi', mac: macOf(d.mac), name: clean(d.name || d.hostname || d.model || d.mac), model: String(d.model_name || d.model || '').slice(0, 40),
          kind: TYPE[String(d.type || '').toLowerCase()] || 'switch', ip: String(d.ip || ''), version: String(d.version || ''), state: Number(d.state) === 1 ? 'online' : 'offline',
          uplink: up.uplink_mac || up.uplink_device_name ? { mac: macOf(up.uplink_mac), port: Number(up.uplink_remote_port) || null, local: Number(up.port_idx) || null, speed: Number(up.speed) || 0, wireless: String(up.type || '') === 'wireless', name: String(up.uplink_device_name || '') } : null,
          ports: ports.length, ports_up: ports.filter(x => x.up).length,
          lldp: (d.lldp_table || []).slice(0, 64).map(l => ({ mac: macOf(l.chassis_id), port: String(l.port_id || ''), local: Number(l.local_port_idx) || null, name: String(l.chassis_name || l.system_name || '') }))
        };
      });
      // Netze aus der UniFi-Konfiguration: liefern VLAN-ID und Namen, wenn die Firewall sie nicht kennt
      const conf = await get('/rest/networkconf').catch(() => []);
      const nets = [];
      for (const c of conf) {
        const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/.exec(String(c.ip_subnet || ''));
        if (!m || String(c.purpose || '') === 'wan') continue;
        const bits = Number(m[2]);
        const v = m[1].split('.').reduce((a, x) => a * 256 + Number(x), 0);
        const net = bits ? v - (v % 2 ** (32 - bits)) : 0;
        const ip = [24, 16, 8, 0].map(k => Math.floor(net / 2 ** k) % 256).join('.');
        const vlan = c.vlan_enabled !== false && Number(c.vlan) >= 1 && Number(c.vlan) <= 4094 ? Number(c.vlan) : null;
        nets.push({ src: 'unifi', network: ip, prefix: bits, family: 4, gateway: m[1], iface: String(c.name || '').slice(0, 60), vlan, role: String(c.purpose || '') === 'remote-user-vpn' ? 'vpn' : 'lan' });
      }
      return { devices, nets };
    },

    // Geräte-Monitoring: UniFi-Geräte mit Zustand, Ports (Link, Speed, PoE), LLDP-Nachbarn und Uplink.
    // Liefert einheitliche Datensätze (wie Proxmox): key = MAC.
    async devices() {
      const rows = await get('/stat/device');
      const TYPE = { usw: 'switch', uap: 'ap', ugw: 'gateway', udm: 'gateway', uxg: 'gateway', ucg: 'gateway', uck: 'server', uph: 'phone', unvr: 'nvr', uas: 'server' };
      const num = v => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
      const items = rows.map(d => {
        const up = d.uplink || {};
        const ss = d['system-stats'] || {};
        const temps = (d.temperatures || []).map(x => num(x.value)).filter(v => v !== null);
        const temp = num(d.general_temperature) ?? (temps.length ? Math.max(...temps) : null);
        const ports = (d.port_table || []).map(pt => ({
          idx: Number(pt.port_idx) || 0, name: String(pt.name || '').slice(0, 40), up: !!pt.up, speed: Number(pt.speed) || 0, duplex: pt.full_duplex === undefined ? null : !!pt.full_duplex,
          poe: !!pt.poe_enable, poe_w: num(pt.poe_power), uplink: !!pt.is_uplink, media: String(pt.media || '').slice(0, 20), sfp: !!pt.sfp_found,
          rx: num(pt.rx_bytes), tx: num(pt.tx_bytes), err: (Number(pt.rx_errors) || 0) + (Number(pt.tx_errors) || 0)
        })).filter(pt => pt.idx > 0).slice(0, 128);
        const mac = macOf(d.mac);
        return {
          key: mac, mac, name: clean(d.name || d.hostname || d.model || d.mac), kind: TYPE[String(d.type || '').toLowerCase()] || 'network',
          vendor: 'Ubiquiti', model: String(d.model_name || d.model || '').slice(0, 60), serial: String(d.serial || '').slice(0, 60),
          ip: String(d.ip || ''), firmware: String(d.version || '').slice(0, 40), update: d.upgradable ? String(d.upgrade_to_firmware || '?').slice(0, 40) : '',
          online: Number(d.state) === 1, state: Number(d.state) || 0, uptime: num(d.uptime), cpu: num(ss.cpu), mem: num(ss.mem), temp,
          // wann sich das Gerät zuletzt beim Controller gemeldet hat (kann älter sein als unsere Abfrage)
          last_seen: num(d.last_seen) ? new Date(num(d.last_seen) * 1000).toISOString() : null,
          clients: num(d.num_sta), ports,
          lldp: (d.lldp_table || []).slice(0, 64).map(l => ({ mac: macOf(l.chassis_id), port: String(l.port_id || '').slice(0, 40), local: Number(l.local_port_idx) || null, name: String(l.chassis_name || l.system_name || '').slice(0, 80) })),
          parent: macOf(up.uplink_mac) || '', parent_port: Number(up.uplink_remote_port) || null
        };
      }).filter(d => d.key);
      return { items, note: `${items.length} Geräte` };
    },

    // Client in UniFi setzen: Name (Alias) und/oder feste IP. Ohne Client-Datensatz wird er über die MAC angelegt.
    // createName: Name nur für einen neu angelegten Client (beim Setzen einer festen IP)
    async setClient({ mac, uid = '', name, fixed_ip, network_id, createName }) {
      const m = macOf(mac);
      if (!m) throw new Error('MAC fehlt');
      let id = uid;
      if (!id) {
        const found = await get(`/stat/user/${m}`).catch(() => []);
        id = found[0]?._id || '';
      }
      if (!id) {
        const newName = name !== undefined ? name : createName;
        await call('/group/user', 'POST', { objects: [{ data: { mac: m, ...(newName ? { name: newName } : {}) } }] });
        const found = await get(`/stat/user/${m}`);
        id = found[0]?._id || '';
        if (!id) throw new Error('Client konnte nicht angelegt werden');
        if (fixed_ip === undefined) return { id };
      }
      const body = {};
      if (name !== undefined) body.name = name;
      if (fixed_ip !== undefined) {
        if (fixed_ip) Object.assign(body, { use_fixedip: true, fixed_ip, ...(network_id ? { network_id } : {}) });
        else Object.assign(body, { use_fixedip: false });
      }
      await call(`/rest/user/${id}`, 'PUT', body);
      return { id };
    }
  };
}
