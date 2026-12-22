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

  // Listen über die Such-Endpunkte (GET /dhcpv4/get liefert in aktuellen Versionen nur die allgemeinen Einstellungen)
  const search = async p => {
    try {
      const r = await post(p, { current: 1, rowCount: -1, searchPhrase: '' });
      return Array.isArray(r?.rows) ? r.rows : [];
    } catch {
      const r = await get(`${p}?current=1&rowCount=-1`);
      return Array.isArray(r?.rows) ? r.rows : [];
    }
  };
  // Einzelabfragen begrenzt parallel
  async function each(list, fn, n = 6) {
    const out = new Array(list.length);
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
      while (i < list.length) { const k = i++; out[k] = await fn(list[k]); }
    }));
    return out;
  }
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // Zustand für das Dashboard: läuft Kea? CPU, Speicher, Platte, Laufzeit der Firewall. Jeder Teil darf fehlen
  // (z. B. fehlende API-Rechte „Diagnostics“) – dann bleibt er leer.
  async function health() {
    const out = { kea: null, cpu: null, mem: null, disk: null, uptime: null, load: null, missing: [] };
    let firstErr = null;
    const tryGet = async (p, what) => { try { return await get(p); } catch (err) { firstErr ??= err; out.missing.push(what); return null; } };
    const st = await tryGet('/api/kea/service/status', 'kea');
    if (st) out.kea = String(st.status || '').toLowerCase() || null;
    const res = await tryGet('/api/diagnostics/system/system_resources', 'resources');
    const mem = res?.memory;
    if (mem && Number(mem.total)) out.mem = { total: Number(mem.total), used: Number(mem.used ?? (Number(mem.total) - Number(mem.free || 0))) };
    const disk = await tryGet('/api/diagnostics/system/system_disk', 'disk');
    const root = (disk?.devices || []).find(d => d.mountpoint === '/') || (disk?.devices || [])[0];
    if (root) {
      const num = v => { const m = /^([\d.]+)\s*([KMGT]?)/i.exec(String(v || '')); if (!m) return null; return Number(m[1]) * ({ '': 1, K: 1024, M: 1 << 20, G: 1 << 30, T: 2 ** 40 }[m[2].toUpperCase()] || 1); };
      const used = num(root.used);
      const avail = num(root.available);
      if (used !== null && avail !== null) out.disk = { total: used + avail, free: avail, pct: Number(String(root.used_pct || '').replace('%', '')) || null };
    }
    const act = await tryGet('/api/diagnostics/activity/get_activity', 'activity');
    const cpuLine = (act?.headers || []).find(l => /^CPU:/i.test(String(l)));
    const idle = cpuLine ? /([\d.]+)% idle/i.exec(cpuLine) : null;
    if (idle) out.cpu = Math.max(0, Math.min(100, 100 - Number(idle[1])));
    const tm = await tryGet('/api/diagnostics/system/system_time', 'time');
    if (tm) { out.uptime = tm.uptime || null; out.load = tm.loadavg || null; }
    // gar nichts erreichbar: als Fehler melden (nicht als fehlende Rechte)
    if (out.missing.length === 5 && firstErr) throw firstErr;
    return out;
  }

  async function read() {
    const model = await get('/api/kea/dhcpv4/get');
    const general = (model?.dhcpv4 || model)?.general || {};
    // Subnetze: UUIDs aus der Suche, Details (Optionen, Pools) je Subnetz
    const rows = await search('/api/kea/dhcpv4/search_subnet');
    const details = await each(rows.filter(r => r.uuid), async r => ({ uuid: r.uuid, s: (await get(`/api/kea/dhcpv4/get_subnet/${r.uuid}`))?.subnet4 || {} }));
    const scopes = details.map(({ uuid, s }) => ({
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
    // Reservierungen: in der Suche steht beim Subnetz dessen Anzeige (CIDR) – über die Subnetze zur UUID
    const byCidr = new Map(scopes.map(x => [x.subnet, x.remote_id]));
    const reservations = (await search('/api/kea/dhcpv4/search_reservation')).filter(r => r.uuid).map(r => {
      const sub = val(r.subnet);
      return {
        remote_id: r.uuid,
        scope_remote_id: UUID.test(sub) ? sub : byCidr.get(sub) || '',
        ip: val(r.ip_address),
        mac: val(r.hw_address).toLowerCase(),
        hostname: val(r.hostname),
        description: val(r.description)
      };
    });
    return { scopes, reservations, enabled: val(general.enabled) === '1', interfaces: list(val(general.interfaces)), defaultLease: Number(val(general.valid_lifetime)) || null };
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

  // IPv4-Netz als Zahlen: „192.168.5.0/24“ → { n, mask }
  const ip2n = ip => String(ip).split('.').reduce((a, x) => a * 256 + (Number(x) & 255), 0);
  const cidr = c => {
    const [ip, bits] = String(c || '').split('/');
    const b = Number(bits);
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip || '') || !(b >= 0 && b <= 32)) return null;
    const mask = b === 0 ? 0 : (0xffffffff << (32 - b)) >>> 0;
    return { n: (ip2n(ip) & mask) >>> 0, mask, addr: ip2n(ip) };
  };
  // Interfaces der Firewall, deren IPv4-Adresse im Netz liegt (z. B. Scope 192.168.20.0/24 → opt3 mit 192.168.20.1/24)
  async function firewallIfaces() {
    const r = await get('/api/interfaces/overview/interfaces_info');
    return (Array.isArray(r?.rows) ? r.rows : []).filter(x => x.identifier).map(x => ({
      id: String(x.identifier), name: String(x.description || x.identifier),
      nets: (Array.isArray(x.ipv4) ? x.ipv4 : []).map(a => cidr(a?.ipaddr)).filter(Boolean)
    }));
  }
  const ifacesFor = (all, subnet) => {
    const s = cidr(subnet);
    if (!s) return [];
    return all.filter(i => i.nets.some(a => ((a.addr & s.mask) >>> 0) === s.n && a.mask === s.mask));
  };

  // Kea hört nur auf den Interfaces in den allgemeinen Einstellungen: neuer Scope → dessen Interface dazu,
  // gelöschter Scope → Interface weg, wenn dort kein anderer Scope mehr liegt. Andere Interfaces bleiben, wie sie sind.
  async function syncIfaces(added, removed) {
    const out = { added: [], removed: [], missing: [], keaOff: false, error: null };
    if (!added.length && !removed.length) return out;
    try {
      const model = await get('/api/kea/dhcpv4/get');
      const general = (model?.dhcpv4 || model)?.general || {};
      out.keaOff = val(general.enabled) !== '1';
      const cur = list(val(general.interfaces));
      let all;
      try { all = await firewallIfaces(); } catch { out.error = 'Interfaces der Firewall nicht lesbar (API-Recht „Status: Interfaces“ fehlt?)'; return out; }
      const next = new Set(cur);
      for (const sub of added) {
        const hit = ifacesFor(all, sub);
        if (!hit.length) out.missing.push(sub);
        for (const i of hit) if (!next.has(i.id)) { next.add(i.id); out.added.push(`${i.name} (${sub})`); }
      }
      if (removed.length) {
        const left = (await search('/api/kea/dhcpv4/search_subnet')).map(r => val(r.subnet));
        const still = new Set(left.flatMap(sub => ifacesFor(all, sub).map(i => i.id)));
        for (const sub of removed) {
          for (const i of ifacesFor(all, sub)) if (next.has(i.id) && !still.has(i.id)) { next.delete(i.id); out.removed.push(`${i.name} (${sub})`); }
        }
      }
      if (out.added.length || out.removed.length) check(await post('/api/kea/dhcpv4/set', { dhcpv4: { general: { interfaces: [...next].join(',') } } }), 'Kea-Interfaces');
    } catch (err) {
      out.error = err.message;
    }
    return out;
  }

  // ops: [{ op, what, data, remote_id, scope_remote_id }] – Reihenfolge: Reservierungen löschen, Scopes, Reservierungen anlegen
  async function apply(ops) {
    const done = [];
    const nets = { added: [], removed: [] };
    try {
      await applyAll(ops, done, nets);
    } catch (err) {
      err.done = done;
      // Was schon gespeichert ist, trotzdem aktiv schalten
      if (done.length) {
        err.ifaces = await syncIfaces(nets.added, nets.removed).catch(() => null);
        await post('/api/kea/service/reconfigure').catch(() => {});
      }
      throw err;
    }
    if (done.length) {
      done.ifaces = await syncIfaces(nets.added, nets.removed);
      await post('/api/kea/service/reconfigure');
    }
    return done;
  }

  async function applyAll(ops, done, nets) {
    const uuidOf = new Map(); // Netz (CIDR) -> Kea-UUID für neu angelegte Scopes
    const order = { 'reservation:delete': 0, 'scope:delete': 1, 'scope:create': 2, 'scope:update': 3, 'reservation:create': 4, 'reservation:update': 5 };
    for (const o of [...ops].sort((a, b) => order[`${a.what}:${a.op}`] - order[`${b.what}:${b.op}`])) {
      if (o.what === 'scope') {
        if (o.op === 'create') {
          const r = check(await post('/api/kea/dhcpv4/add_subnet', subnetBody(o.data)), `Scope ${o.data.subnet}`);
          uuidOf.set(o.data.subnet, r.uuid);
          nets.added.push(o.data.subnet);
          done.push({ ...o, remote_id: r.uuid });
        } else if (o.op === 'update') {
          check(await post(`/api/kea/dhcpv4/set_subnet/${o.remote_id}`, subnetBody(o.data)), `Scope ${o.data.subnet}`);
          done.push(o);
        } else {
          // Netz vorher merken – danach gibt es den Scope nicht mehr
          const sub = val((await get(`/api/kea/dhcpv4/get_subnet/${o.remote_id}`).catch(() => null))?.subnet4?.subnet) || o.subnet || '';
          check(await post(`/api/kea/dhcpv4/del_subnet/${o.remote_id}`), `Scope ${o.label || o.remote_id}`);
          if (sub) nets.removed.push(sub);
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
  }

  return { read, apply, health };
}
