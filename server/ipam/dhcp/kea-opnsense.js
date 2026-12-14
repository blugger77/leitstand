// DHCP-Treiber: Kea DHCPv4 auf OPNsense (über deren API).
//
// Jeder DHCP-Treiber liefert dieselbe Schnittstelle, damit der Netzplan nichts über den Server wissen muss:
//   read()  -> { scopes: [{ remote_id, subnet, pools: [[from, to]], gateway, dns: [], domain, lease_time, description }],
//               reservations: [{ remote_id, scope_remote_id, ip, mac, hostname, description }] }
//   apply(ops) -> führt Änderungen aus (op: create|update|delete, what: scope|reservation), danach commit()
// Weitere Treiber (z. B. Microsoft DHCP) kommen als eigene Datei mit derselben Schnittstelle dazu.

export const NAME = 'Kea DHCPv4 (OPNsense)';

// Werte aus dem OPNsense-Modell: Text oder Auswahl-Objekt { key: { value, selected } }
function val(x) {
  if (x === null || x === undefined) return '';
  if (typeof x !== 'object') return String(x);
  const sel = Object.entries(x).filter(([, v]) => v && (v.selected === 1 || v.selected === '1' || v.selected === true)).map(([k]) => k);
  return sel.join(',');
}
const list = v => String(v || '').split(/[\s,]+/).map(s => s.trim()).filter(Boolean);

// „192.168.1.100-192.168.1.200“ bzw. „192.168.1.0/26“ je Zeile
function parsePools(text) {
  return String(text || '').split(/\n+/).map(l => l.trim()).filter(Boolean).map(l => {
    const m = /^([\d.]+)\s*-\s*([\d.]+)$/.exec(l);
    if (m) return [m[1], m[2]];
    return [l, l]; // Subnetz-Schreibweise: wird vom Netzplan nicht verwendet, bleibt aber sichtbar
  });
}

export function createDriver(cfg, { requestJson }) {
  if (!cfg?.url) throw new Error('URL fehlt');
  const base = String(cfg.url).replace(/\/+$/, '');
  const opts = {
    headers: { Authorization: `Basic ${Buffer.from(`${cfg.key || ''}:${cfg.secret || ''}`).toString('base64')}` },
    insecure: !!cfg.insecure,
    timeout: 20000,
    maxBytes: 30_000_000
  };
  const get = p => requestJson(`${base}${p}`, opts);
  const post = (p, body = {}) => requestJson(`${base}${p}`, { ...opts, method: 'POST', body });

  // Antwort prüfen: { result: 'saved', uuid } bzw. { result: 'failed', validations: {...} }
  const check = (r, what) => {
    if (r?.result === 'saved' || r?.result === 'deleted' || r?.status === 'ok') return r;
    const v = r?.validations ? Object.entries(r.validations).map(([k, m]) => `${k.split('.').pop()}: ${m}`).join('; ') : '';
    throw new Error(`${what}: ${v || r?.message || r?.result || 'abgelehnt'}`);
  };

  async function read() {
    const model = await get('/api/kea/dhcpv4/get');
    const d = model?.dhcpv4 || model;
    const subnets = d?.subnets?.subnet4 || {};
    const resv = d?.reservations?.reservation || {};
    const scopes = Object.entries(subnets).map(([uuid, s]) => ({
      remote_id: uuid,
      subnet: val(s.subnet),
      pools: parsePools(val(s.pools)),
      gateway: list(val(s.option_data?.routers))[0] || '',
      dns: list(val(s.option_data?.domain_name_servers)),
      domain: val(s.option_data?.domain_name),
      lease_time: Number(val(s.valid_lifetime)) || null,
      autocollect: val(s.option_data_autocollect) === '1',
      description: val(s.description)
    }));
    const reservations = Object.entries(resv).map(([uuid, r]) => ({
      remote_id: uuid,
      scope_remote_id: val(r.subnet),
      ip: val(r.ip_address),
      mac: val(r.hw_address).toLowerCase(),
      hostname: val(r.hostname),
      description: val(r.description)
    }));
    const general = d?.general || {};
    return { scopes, reservations, enabled: val(general.enabled) === '1', interfaces: list(val(general.interfaces)) };
  }

  const subnetBody = s => ({
    subnet4: {
      subnet: s.subnet,
      pools: (s.pools || []).map(([a, b]) => `${a}-${b}`).join('\n'),
      description: s.description || '',
      // Optionen kommen aus dem Netzplan, nicht automatisch aus der Firewall
      option_data_autocollect: '0',
      option_data: { routers: s.gateway || '', domain_name_servers: (s.dns || []).join(','), domain_name: s.domain || '' },
      valid_lifetime: s.lease_time ? String(s.lease_time) : ''
    }
  });
  const resBody = (r, subnetUuid) => ({
    reservation: { subnet: subnetUuid, ip_address: r.ip, hw_address: r.mac, hostname: r.hostname || '', description: r.description || '' }
  });

  // ops: [{ op, what, data, remote_id, scope_remote_id }] – Reihenfolge: Reservierungen löschen, Scopes, Reservierungen anlegen
  async function apply(ops) {
    const done = [];
    const uuidOf = new Map(); // Netz (CIDR) -> Kea-UUID für neu angelegte Scopes
    const order = { 'reservation:delete': 0, 'scope:delete': 1, 'scope:create': 2, 'scope:update': 3, 'reservation:create': 4, 'reservation:update': 5 };
    for (const o of [...ops].sort((a, b) => order[`${a.what}:${a.op}`] - order[`${b.what}:${b.op}`])) {
      if (o.what === 'scope') {
        if (o.op === 'create') {
          const r = check(await post('/api/kea/dhcpv4/add_subnet', subnetBody(o.data)), `Scope ${o.data.subnet}`);
          uuidOf.set(o.data.subnet, r.uuid);
          done.push({ ...o, remote_id: r.uuid });
        } else if (o.op === 'update') {
          check(await post(`/api/kea/dhcpv4/set_subnet/${o.remote_id}`, subnetBody(o.data)), `Scope ${o.data.subnet}`);
          done.push(o);
        } else {
          check(await post(`/api/kea/dhcpv4/del_subnet/${o.remote_id}`), `Scope ${o.label || o.remote_id}`);
          done.push(o);
        }
      } else {
        const subnetUuid = o.scope_remote_id || uuidOf.get(o.subnet);
        if (o.op === 'create') {
          const r = check(await post('/api/kea/dhcpv4/add_reservation', resBody(o.data, subnetUuid)), `Reservierung ${o.data.ip}`);
          done.push({ ...o, remote_id: r.uuid });
        } else if (o.op === 'update') {
          check(await post(`/api/kea/dhcpv4/set_reservation/${o.remote_id}`, resBody(o.data, subnetUuid)), `Reservierung ${o.data.ip}`);
          done.push(o);
        } else {
          check(await post(`/api/kea/dhcpv4/del_reservation/${o.remote_id}`), `Reservierung ${o.label || o.remote_id}`);
          done.push(o);
        }
      }
    }
    // Konfiguration anwenden (Kea neu laden)
    if (done.length) await post('/api/kea/service/reconfigure');
    return done;
  }

  return { read, apply };
}
