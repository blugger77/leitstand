// Geräte-Monitoring: Zustand der Geräte aus zentralen Systemen (UniFi Network, Proxmox VE) – ergänzt das synthetische
// Monitoring der Probes. Zusammenhang mit dem Rest des Netzplans:
//   Integration (Abgleich › Integrationen: Adresse, Zugangsdaten, Bereich)  →  Quelle (hier: an/aus, Intervall, Standort, Alarme)
//   gemeldetes Gerät  →  Gerät im IPAM (über Zuordnung, MAC, IP oder Name)  →  Standort und Rack-Einbau  →  Ports im Rack
// Das IPAM-Gerät bleibt der eine Stammsatz. Zugangsdaten bleiben verschlüsselt in der Integration und verlassen nie den Server.
// Konfiguration (Quellen, Zuordnungen, Stummschaltungen) läuft über das Journal (Rückgängig, Zeitmaschine, Backup);
// Messwerte und Alarme nicht – wie bei den Probes.
import { cleanHost } from '../../public/ipam/dnsname.js';
import { ping as pingHost } from './checks.js';

const nowIso = () => new Date().toISOString();
const json = (v, d) => { try { return JSON.parse(v || '') ?? d; } catch { return d; } };
const hexOf = v => String(v || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
const macText = v => { const h = hexOf(v); return h.length === 12 ? h.match(/../g).join(':') : ''; };
const TICK = 15 * 1000;
const KEEP_MISSING_DAYS = 30;
const ALERT_KEEP_DAYS = 400;
const FAILS_FOR_ALARM = 3;
// „Direkt“: einzelne Geräte aus dem Inventar, die der Leitstand selbst anpingt (keine Integration)
const DIRECT = 0;
const MISSING_DAYS = 7;
const RULE_FIELDS = ['name', 'model', 'ip', 'tags', 'kind'];

export const DEVMON_SCHEMA = `
  CREATE TABLE IF NOT EXISTS devmon_sources (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    integration_id INTEGER NOT NULL UNIQUE,
    space_id       INTEGER NOT NULL,
    enabled        INTEGER NOT NULL DEFAULT 1,
    every_min      INTEGER NOT NULL DEFAULT 2,
    location_id    INTEGER,
    alarms         INTEGER NOT NULL DEFAULT 1,
    port_alarms    INTEGER NOT NULL DEFAULT 1,
    guest_alarms   INTEGER NOT NULL DEFAULT 0,
    updated_at     TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS devmon_links (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    integration_id INTEGER NOT NULL,
    ext_key        TEXT NOT NULL,
    device_id      INTEGER,
    space_id       INTEGER NOT NULL,
    ignored        INTEGER NOT NULL DEFAULT 0,
    created_at     TEXT NOT NULL DEFAULT '',
    UNIQUE (integration_id, ext_key)
  );
  CREATE TABLE IF NOT EXISTS devmon_mutes (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    integration_id INTEGER NOT NULL,
    ext_key        TEXT NOT NULL DEFAULT '',
    space_id       INTEGER NOT NULL,
    until          TEXT,
    note           TEXT NOT NULL DEFAULT '',
    created_by     TEXT NOT NULL DEFAULT '',
    created_at     TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS devmon_state (
    integration_id INTEGER NOT NULL,
    ext_key        TEXT NOT NULL,
    data           TEXT NOT NULL DEFAULT '{}',
    online         INTEGER,
    seen_at        TEXT NOT NULL,
    changed_at     TEXT NOT NULL,
    PRIMARY KEY (integration_id, ext_key)
  );
  CREATE TABLE IF NOT EXISTS devmon_runs (
    integration_id INTEGER PRIMARY KEY,
    last_at        TEXT,
    ok_at          TEXT,
    ok             INTEGER NOT NULL DEFAULT 0,
    error          TEXT NOT NULL DEFAULT '',
    fails          INTEGER NOT NULL DEFAULT 0,
    count          INTEGER NOT NULL DEFAULT 0,
    ms             INTEGER
  );
  CREATE TABLE IF NOT EXISTS devmon_alerts (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    integration_id INTEGER NOT NULL,
    ext_key        TEXT NOT NULL DEFAULT '',
    space_id       INTEGER NOT NULL,
    kind           TEXT NOT NULL,
    port           TEXT NOT NULL DEFAULT '',
    level          TEXT NOT NULL,
    started_at     TEXT NOT NULL,
    ended_at       TEXT,
    message        TEXT NOT NULL DEFAULT '',
    ack_at         TEXT,
    ack_by         TEXT NOT NULL DEFAULT '',
    ack_note       TEXT NOT NULL DEFAULT '',
    muted          INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS devmon_alerts_open ON devmon_alerts (ended_at, started_at);
`;
// Tabellen mit Konfiguration – für Journal (Rückgängig/Zeitmaschine) und Backup
export const DEVMON_CONFIG_TABLES = ['devmon_sources', 'devmon_links', 'devmon_mutes'];

// Geräte, die für das Monitoring geeignete Integrationen liefern
const DEVICE_KINDS = ['unifi', 'proxmox'];
// welche gemeldeten Geräte ohne Zuordnung schon alarmieren: Netzwerkgeräte und Hosts; VMs/LXC nur, wenn übernommen
const GUEST = new Set(['vm', 'lxc']);

export function createDevmon({ db, acl, sync, devices, journal, accounting, fail, T, AccessError, logger = console }) {
  db.exec(DEVMON_SCHEMA);
  // Standort-Regeln je Quelle; zuletzt gesehen je Inventar-Gerät (für „nicht mehr gemeldet“)
  const cols = (t) => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name));
  if (!cols('devmon_sources').has('loc_rules')) db.exec("ALTER TABLE devmon_sources ADD COLUMN loc_rules TEXT NOT NULL DEFAULT '[]'");
  for (const [c, d] of [['mon_seen', 'TEXT'], ['mon_src', "TEXT NOT NULL DEFAULT ''"]]) if (!cols('devices').has(c)) db.exec(`ALTER TABLE devices ADD COLUMN ${c} ${d}`);
  const running = new Set();

  const spaceRow = id => db.prepare('SELECT id, tenant_id, is_template FROM spaces WHERE id = ?').get(Number(id));
  const tenantOfSpace = id => spaceRow(id)?.tenant_id ?? null;
  const scopeOf = spaceId => acl.scopeOfSpace(spaceId);
  const canRead = (acc, spaceId) => acl.readScope(acc, scopeOf(spaceId));
  const canWrite = (acc, spaceId) => acl.canWrite(acc, scopeOf(spaceId));
  const needWrite = (acc, spaceId) => { if (!canWrite(acc, spaceId)) throw new AccessError(T('Keine Schreibrechte für {0}', acl.describe(scopeOf(spaceId)))); };
  const note = (action, detail, spaceId) => accounting?.note(action, detail, { scopes: [scopeOf(spaceId)] });

  // Standort muss zum Mandanten passen: eigener oder globaler (globale nicht bei autarken Mandanten)
  function checkLocTenant(locId, tid) {
    const l = db.prepare('SELECT id, tenant_id FROM locations WHERE id = ?').get(Number(locId)) || fail(T('Standort nicht gefunden'));
    const lt = l.tenant_id ?? null;
    const autark = tid ? !!db.prepare('SELECT autark FROM tenants WHERE id = ?').get(tid)?.autark : false;
    if (lt === (tid ?? null) || (lt === null && tid && !autark)) return l.id;
    fail(T('Der Standort gehört zu einem anderen Mandanten'));
  }
  // ---------- Quellen ----------
  const integrations = () => db.prepare('SELECT id, kind, name, space_id, enabled FROM integrations ORDER BY name COLLATE NOCASE').all().filter(r => DEVICE_KINDS.includes(r.kind));
  const sourceRow = iid => db.prepare('SELECT * FROM devmon_sources WHERE integration_id = ?').get(Number(iid));
  // Standard für eine Integration ohne eigene Einstellungen: aus (bis man sie einschaltet)
  const settingsOf = (intg, row = sourceRow(intg.id)) => ({
    enabled: row ? !!row.enabled : false, every_min: row?.every_min ?? 2, location_id: row?.location_id ?? null,
    alarms: row ? !!row.alarms : true, port_alarms: row ? !!row.port_alarms : true, guest_alarms: row ? !!row.guest_alarms : false,
    loc_rules: json(row?.loc_rules, [])
  });
  // Regeln prüfen: Feld, Muster (regulärer Ausdruck), Ziel = Kürzel/Name aus dem Treffer oder fester Standort
  function rulesIn(list, tid) {
    if (!Array.isArray(list)) fail(T('Regeln als Liste angeben'));
    return list.slice(0, 50).map(r => {
      const field = RULE_FIELDS.includes(r.field) ? r.field : fail(T('Unbekanntes Feld'));
      const pattern = String(r.pattern || '').trim().slice(0, 200);
      if (!pattern) fail(T('Muster fehlt'));
      try { new RegExp(pattern, 'i'); } catch { fail(T('Ungültiges Muster: {0}', pattern)); }
      const to = r.to === 'fixed' ? 'fixed' : 'code';
      const location_id = to === 'fixed' ? checkLocTenant(r.location_id, tid) : null;
      return { field, pattern, to, location_id };
    });
  }
  const runOf = iid => db.prepare('SELECT * FROM devmon_runs WHERE integration_id = ?').get(Number(iid)) || null;
  function saveSource(acc, iid, b = {}) {
    const intg = db.prepare('SELECT id, kind, name, space_id FROM integrations WHERE id = ?').get(Number(iid)) || fail(T('Integration nicht gefunden'));
    if (!DEVICE_KINDS.includes(intg.kind)) fail(T('Diese Integration liefert keine Geräte'));
    needWrite(acc, intg.space_id);
    const cur = settingsOf(intg);
    const every = 'every_min' in b ? Number(b.every_min) : cur.every_min;
    if (!Number.isInteger(every) || every < 1 || every > 60) fail(T('Intervall 1 bis 60 Minuten'));
    let loc = 'location_id' in b ? (b.location_id === null || b.location_id === '' ? null : Number(b.location_id)) : cur.location_id;
    if (loc !== null) checkLocTenant(loc, tenantOfSpace(intg.space_id));
    const v = {
      enabled: 'enabled' in b ? (b.enabled ? 1 : 0) : (cur.enabled ? 1 : 0), every, loc,
      alarms: 'alarms' in b ? (b.alarms ? 1 : 0) : (cur.alarms ? 1 : 0), port_alarms: 'port_alarms' in b ? (b.port_alarms ? 1 : 0) : (cur.port_alarms ? 1 : 0),
      guest_alarms: 'guest_alarms' in b ? (b.guest_alarms ? 1 : 0) : (cur.guest_alarms ? 1 : 0)
    };
    const rules = 'loc_rules' in b ? rulesIn(b.loc_rules, tenantOfSpace(intg.space_id)) : cur.loc_rules;
    db.prepare(`INSERT INTO devmon_sources (integration_id, space_id, enabled, every_min, location_id, alarms, port_alarms, guest_alarms, loc_rules, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (integration_id) DO UPDATE SET space_id = excluded.space_id, enabled = excluded.enabled, every_min = excluded.every_min, location_id = excluded.location_id,
      alarms = excluded.alarms, port_alarms = excluded.port_alarms, guest_alarms = excluded.guest_alarms, loc_rules = excluded.loc_rules, updated_at = excluded.updated_at`)
      .run(intg.id, intg.space_id, v.enabled, v.every, v.loc, v.alarms, v.port_alarms, v.guest_alarms, JSON.stringify(rules), nowIso());
    // ausgeschaltet: laufende Alarme dieser Quelle beenden
    if (!v.enabled) closeAll(intg.id);
    return settingsOf(intg);
  }

  // ---------- Abfrage ----------
  async function poll(iid) {
    const id = Number(iid);
    if (running.has(id)) return { busy: true };
    running.add(id);
    const t0 = Date.now();
    const at = nowIso();
    try {
      const client = sync.clientFor(id);
      if (typeof client.devices !== 'function') throw new Error('Integration liefert keine Geräte');
      const r = await Promise.race([client.devices(), new Promise((_, rej) => setTimeout(() => rej(new Error('Zeitüberschreitung')), 45000))]);
      const items = (r.items || []).slice(0, 5000);
      const up = db.prepare(`INSERT INTO devmon_state (integration_id, ext_key, data, online, seen_at, changed_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (integration_id, ext_key) DO UPDATE SET data = excluded.data, seen_at = excluded.seen_at,
        changed_at = CASE WHEN devmon_state.online IS excluded.online THEN devmon_state.changed_at ELSE excluded.changed_at END, online = excluded.online`);
      db.exec('BEGIN');
      try {
        for (const it of items) up.run(id, String(it.key), JSON.stringify(it), it.online ? 1 : 0, at, at);
        // nicht mehr gemeldet: nach einer Frist entfernen
        db.prepare('DELETE FROM devmon_state WHERE integration_id = ? AND seen_at < ?').run(id, new Date(Date.now() - KEEP_MISSING_DAYS * 864e5).toISOString());
        db.prepare(`INSERT INTO devmon_runs (integration_id, last_at, ok_at, ok, error, fails, count, ms) VALUES (?, ?, ?, 1, '', 0, ?, ?)
          ON CONFLICT (integration_id) DO UPDATE SET last_at = excluded.last_at, ok_at = excluded.ok_at, ok = 1, error = '', fails = 0, count = excluded.count, ms = excluded.ms`).run(id, at, at, items.length, Date.now() - t0);
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      evaluate(id, at);
      return { ok: true, count: items.length };
    } catch (err) {
      const msg = String(err.message || err).slice(0, 300);
      db.prepare(`INSERT INTO devmon_runs (integration_id, last_at, ok, error, fails, count, ms) VALUES (?, ?, 0, ?, 1, 0, ?)
        ON CONFLICT (integration_id) DO UPDATE SET last_at = excluded.last_at, ok = 0, error = excluded.error, fails = devmon_runs.fails + 1, ms = excluded.ms`).run(id, at, msg, Date.now() - t0);
      evaluateFailure(id, at, msg);
      return { ok: false, error: msg };
    } finally { running.delete(id); }
  }

  // ---------- Direkt: einzelne Geräte aus dem Inventar anpingen (vom Leitstand-Server aus) ----------
  const KIND_BACK = { network: 'network', server: 'server', vm: 'vm', camera: 'nvr', printer: 'network', iot: 'network', pc: 'server', tv: 'network' };
  const directRunning = new Set();
  const directDevices = () => db.prepare("SELECT id, space_id, name, kind, vendor, model, serial, lifecycle, monitor FROM devices WHERE monitor != ''").all()
    .map(d => ({ ...d, mon: json(d.monitor, null) })).filter(d => d.mon?.method === 'ping');
  const targetOf = d => d.mon.target || db.prepare('SELECT address FROM addresses WHERE device_id = ? ORDER BY family, skey LIMIT 1').get(d.id)?.address || '';
  const upState = () => db.prepare(`INSERT INTO devmon_state (integration_id, ext_key, data, online, seen_at, changed_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (integration_id, ext_key) DO UPDATE SET data = excluded.data, seen_at = excluded.seen_at,
    changed_at = CASE WHEN devmon_state.online IS excluded.online THEN devmon_state.changed_at ELSE excluded.changed_at END, online = excluded.online`);
  async function pollDirect(d) {
    if (directRunning.has(d.id)) return { busy: true };
    directRunning.add(d.id);
    const key = `dev:${d.id}`;
    const at = nowIso();
    try {
      const target = targetOf(d);
      const prev = db.prepare('SELECT * FROM devmon_state WHERE integration_id = ? AND ext_key = ?').get(DIRECT, key);
      const pd = json(prev?.data, {});
      let ok = false, ms = null;
      if (target) { const r = await pingHost(target, target.includes(':'), 2); ok = r.ok; ms = r.ms; }
      const fails = ok ? 0 : (pd.fails || 0) + 1;
      // erst nach zwei Fehlversuchen in Folge offline – ein verlorenes Paket ist kein Ausfall
      const online = ok ? true : fails >= 2 || !prev ? false : !!prev.online;
      const data = { key, mac: '', name: d.name, kind: KIND_BACK[d.kind] || 'network', vendor: d.vendor || '', model: d.model || '', serial: d.serial || '', ip: target, firmware: '', update: '',
        online, state: online ? 1 : 0, uptime: null, cpu: null, mem: null, temp: null, clients: null, ports: [], lldp: [], parent: '', parent_port: null,
        ms, fails, method: 'ping', note: target ? '' : 'Kein Ziel: IP am Gerät oder bei der Überwachung eintragen' };
      upState().run(DIRECT, key, JSON.stringify(data), online ? 1 : 0, at, at);
      if (d.mon.alarms !== false && (d.lifecycle || 'active') === 'active' && online === false && (fails >= 2 || !target)) raise(DIRECT, d.space_id, key, 'offline', '', 'bad', target ? 'Gerät offline (Ping)' : 'Kein Ziel für den Ping', at);
      else clear(DIRECT, key, 'offline', '', at);
      return { ok: true, online };
    } finally { directRunning.delete(d.id); }
  }
  function tickDirect(now) {
    const list = directDevices();
    const keep = new Set(list.map(d => `dev:${d.id}`));
    // nicht mehr überwacht: Zustand weg, laufende Alarme beenden
    for (const r of db.prepare('SELECT ext_key FROM devmon_state WHERE integration_id = ?').all(DIRECT)) {
      if (keep.has(r.ext_key)) continue;
      db.prepare('DELETE FROM devmon_state WHERE integration_id = ? AND ext_key = ?').run(DIRECT, r.ext_key);
      db.prepare('UPDATE devmon_alerts SET ended_at = ? WHERE integration_id = ? AND ext_key = ? AND ended_at IS NULL').run(nowIso(), DIRECT, r.ext_key);
    }
    for (const d of list) {
      if (d.lifecycle === 'retired') continue;
      const last = db.prepare('SELECT seen_at FROM devmon_state WHERE integration_id = ? AND ext_key = ?').get(DIRECT, `dev:${d.id}`)?.seen_at;
      if (!last || now - Date.parse(last) >= (d.mon.every || 2) * 60000 - 2000) pollDirect(d).catch(err => logger.warn?.('Direkt-Überwachung:', err.message));
    }
  }

  function tick() {
    const now = Date.now();
    try { tickDirect(now); } catch (err) { logger.warn?.('Direkt-Überwachung:', err.message); }
    for (const intg of integrations()) {
      const s = settingsOf(intg);
      if (!s.enabled || !intg.enabled || running.has(intg.id)) continue;
      const last = runOf(intg.id)?.last_at;
      if (!last || now - Date.parse(last) >= s.every_min * 60000 - 2000) poll(intg.id).catch(err => logger.warn?.('Geräte-Monitoring:', err.message));
    }
    // alte Alarme aufräumen (selten)
    if (Math.random() < 0.01) db.prepare('DELETE FROM devmon_alerts WHERE ended_at IS NOT NULL AND ended_at < ?').run(new Date(now - ALERT_KEEP_DAYS * 864e5).toISOString());
  }
  let timer = null;
  const start = () => { if (!timer) { timer = setInterval(tick, TICK); timer.unref?.(); setTimeout(tick, 3000).unref?.(); } };

  // ---------- Zuordnung gemeldet → IPAM-Gerät ----------
  // Reihenfolge: feste Zuordnung (auch „ignorieren“) → MAC → IP → Name. Gesucht wird im Bereich der Integration.
  function matcher(spaceId) {
    const devs = db.prepare('SELECT id, name, macs, location_id FROM devices WHERE space_id = ?').all(spaceId);
    const byMac = new Map();
    const byName = new Map();
    for (const d of devs) {
      for (const m of json(d.macs, [])) byMac.set(macText(m), d.id);
      byName.set(cleanHost(d.name), d.id);
    }
    const byIp = new Map();
    for (const a of db.prepare('SELECT address, mac, device_id FROM addresses WHERE space_id = ? AND device_id IS NOT NULL').all(spaceId)) {
      byIp.set(a.address, a.device_id);
      if (a.mac && !byMac.has(macText(a.mac))) byMac.set(macText(a.mac), a.device_id);
    }
    return (iid, it) => {
      const ln = db.prepare('SELECT device_id, ignored FROM devmon_links WHERE integration_id = ? AND ext_key = ?').get(iid, String(it.key));
      if (ln?.ignored) return { device_id: null, how: 'ignored' };
      if (ln?.device_id && db.prepare('SELECT 1 FROM devices WHERE id = ?').get(ln.device_id)) return { device_id: ln.device_id, how: 'link' };
      const mac = macText(it.mac);
      if (mac && byMac.has(mac)) return { device_id: byMac.get(mac), how: 'mac' };
      if (it.ip && byIp.has(it.ip)) return { device_id: byIp.get(it.ip), how: 'ip' };
      const nk = cleanHost(it.name || '');
      if (nk && byName.has(nk)) return { device_id: byName.get(nk), how: 'name' };
      return { device_id: null, how: '' };
    };
  }
  // Standort: am Gerät eingetragen → Rack des Geräts → Standard der Quelle
  // Standort: am Gerät eingetragen → Rack des Geräts → Regeln der Quelle → Muster am Standort → Standard der Quelle
  const locsOfTenant = tid => {
    const autark = tid ? !!db.prepare('SELECT autark FROM tenants WHERE id = ?').get(tid)?.autark : false;
    return db.prepare('SELECT id, name, code, tenant_id, dev_match FROM locations').all().filter(l => (l.tenant_id ?? null) === (tid ?? null) || ((l.tenant_id ?? null) === null && tid && !autark));
  };
  const fieldOf = (d, f) => (f === 'tags' ? String(d.extra?.tags || '') : String(d[f] ?? ''));
  function ruleLocation(src, d, tid) {
    if (!d) return null;
    const locs = locsOfTenant(tid);
    for (const r of src.loc_rules || []) {
      let m;
      try { m = new RegExp(r.pattern, 'i').exec(fieldOf(d, r.field)); } catch { continue; }
      if (!m) continue;
      if (r.to === 'fixed') { if (locs.some(l => l.id === r.location_id)) return { id: r.location_id, from: 'rule' }; continue; }
      const key = String(m[1] ?? m[0]).toLowerCase();
      const hit = locs.find(l => l.code && l.code.toLowerCase() === key) || locs.find(l => l.name.toLowerCase() === key);
      if (hit) return { id: hit.id, from: 'rule' };
    }
    for (const l of locs) {
      if (!l.dev_match) continue;
      try { if (new RegExp(l.dev_match, 'i').test(String(d.name || ''))) return { id: l.id, from: 'pattern' }; } catch { /* ungültig */ }
    }
    return null;
  }
  function locationOf(deviceId, src, d = null, tid = null) {
    if (deviceId) {
      const dv = db.prepare('SELECT location_id FROM devices WHERE id = ?').get(deviceId);
      if (dv?.location_id) return { id: dv.location_id, from: 'device' };
      const rk = db.prepare('SELECT r.location_id FROM rack_items i JOIN racks r ON r.id = i.rack_id WHERE i.device_id = ? AND r.location_id IS NOT NULL LIMIT 1').get(deviceId);
      if (rk?.location_id) return { id: rk.location_id, from: 'rack' };
    }
    const rl = ruleLocation(src, d, tid);
    if (rl) return rl;
    return src.location_id ? { id: src.location_id, from: 'source' } : { id: null, from: '' };
  }
  const rackOf = deviceId => (deviceId ? db.prepare('SELECT i.id AS item_id, i.rack_id, i.port_map, i.name AS item_name, r.name AS rack_name FROM rack_items i JOIN racks r ON r.id = i.rack_id WHERE i.device_id = ? ORDER BY i.id').all(deviceId) : []);

  // ---------- Alarme ----------
  const openAlert = (iid, key, kind, port) => db.prepare('SELECT * FROM devmon_alerts WHERE integration_id = ? AND ext_key = ? AND kind = ? AND port = ? AND ended_at IS NULL').get(iid, key, kind, port);
  const mutedNow = (iid, key) => !!db.prepare("SELECT 1 FROM devmon_mutes WHERE integration_id = ? AND (ext_key = '' OR ext_key = ?) AND (until IS NULL OR until > ?)").get(iid, key, nowIso());
  function raise(iid, spaceId, key, kind, port, level, message, at) {
    const o = openAlert(iid, key, kind, port);
    if (o) { if (o.message !== message || o.level !== level) db.prepare('UPDATE devmon_alerts SET message = ?, level = ? WHERE id = ?').run(message, level, o.id); return; }
    db.prepare('INSERT INTO devmon_alerts (integration_id, ext_key, space_id, kind, port, level, started_at, message, muted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(iid, key, spaceId, kind, port, level, at, message, mutedNow(iid, key) ? 1 : 0);
  }
  const clear = (iid, key, kind, port, at) => db.prepare('UPDATE devmon_alerts SET ended_at = ? WHERE integration_id = ? AND ext_key = ? AND kind = ? AND port = ? AND ended_at IS NULL').run(at, iid, key, kind, port);
  const closeAll = iid => db.prepare('UPDATE devmon_alerts SET ended_at = ? WHERE integration_id = ? AND ended_at IS NULL').run(nowIso(), Number(iid));

  function evaluateFailure(iid, at, msg) {
    const intg = db.prepare('SELECT id, name, space_id FROM integrations WHERE id = ?').get(iid);
    if (!intg) return;
    const s = settingsOf(intg);
    const fails = runOf(iid)?.fails || 0;
    if (s.alarms && fails >= FAILS_FOR_ALARM) raise(iid, intg.space_id, '', 'source', '', 'bad', `Quelle nicht erreichbar: ${msg}`, at);
  }
  // nach einer erfolgreichen Abfrage: Gerät offline, dokumentierter Port ohne Link. Abhängigkeiten: ist das Gerät davor
  // (Uplink-Switch, Proxmox-Host) offline, gibt es nur dessen Alarm.
  function evaluate(iid, at) {
    const intg = db.prepare('SELECT id, name, space_id FROM integrations WHERE id = ?').get(iid);
    if (!intg) return;
    const s = settingsOf(intg);
    clear(iid, '', 'source', '', at);
    const rows = db.prepare('SELECT * FROM devmon_state WHERE integration_id = ?').all(iid).map(r => ({ ...r, d: json(r.data, {}) }));
    const byKey = new Map(rows.map(r => [r.ext_key, r]));
    const match = matcher(intg.space_id);
    const parentDown = r => { let p = r.d.parent ? byKey.get(r.d.parent) : null; for (let i = 0; p && i < 8; i++) { if (p.online === 0 && p.seen_at === at) return p; p = p.d.parent ? byKey.get(p.d.parent) : null; } return null; };
    const current = new Set();
    const lifeOf = id => db.prepare('SELECT lifecycle FROM devices WHERE id = ?').get(id)?.lifecycle || 'active';
    for (const r of rows) {
      const fresh = r.seen_at === at;
      const m = match(iid, r.d);
      if (m.how === 'ignored') continue;
      // Inventar: zuletzt von einer Quelle gemeldet (ohne Journal – reiner Zustand)
      if (fresh && m.device_id) db.prepare('UPDATE devices SET mon_seen = ?, mon_src = ? WHERE id = ?').run(at, intg.name, m.device_id);
      // im Lager oder ausgemustert: keine Alarme
      if (m.device_id && lifeOf(m.device_id) !== 'active') continue;
      const watched = !GUEST.has(r.d.kind) || m.device_id || s.guest_alarms;
      if (!s.alarms || !watched || !fresh) continue;
      if (r.online === 0) {
        const pd = parentDown(r);
        if (!pd) { raise(iid, intg.space_id, r.ext_key, 'offline', '', 'bad', GUEST.has(r.d.kind) ? 'Gestoppt' : 'Gerät offline', at); current.add(`${r.ext_key}|offline|`); }
        continue;
      }
      // dokumentierte Ports (Rack-Doku: belegt oder beschriftet) ohne Link
      if (!s.port_alarms || !m.device_id || !(r.d.ports || []).length) continue;
      for (const it of rackOf(m.device_id)) {
        const pm = json(it.port_map, {});
        for (const [k, e] of Object.entries(pm)) {
          if (!/^\d+$/.test(k) || !(e && (e.used || e.peer || String(e.to || '').trim()))) continue;
          const pt = r.d.ports.find(p => p.idx === Number(k));
          if (!pt || pt.up) continue;
          raise(iid, intg.space_id, r.ext_key, 'port', k, 'warn', String(e.to || '').trim() ? `Port ${k} ohne Link (Doku: ${String(e.to).trim().slice(0, 80)})` : `Port ${k} ohne Link (als belegt dokumentiert)`, at);
          current.add(`${r.ext_key}|port|${k}`);
        }
      }
    }
    for (const a of db.prepare("SELECT id, ext_key, kind, port FROM devmon_alerts WHERE integration_id = ? AND ended_at IS NULL AND kind != 'source'").all(iid)) {
      if (!current.has(`${a.ext_key}|${a.kind}|${a.port}`)) db.prepare('UPDATE devmon_alerts SET ended_at = ? WHERE id = ?').run(at, a.id);
    }
  }

  // ---------- Übersicht ----------
  function overview(acc) {
    const locs = new Map(db.prepare('SELECT id, name FROM locations').all().map(l => [l.id, l.name]));
    const sources = [];
    const items = [];
    for (const intg of integrations()) {
      if (!canRead(acc, intg.space_id)) continue;
      const s = settingsOf(intg);
      const run = runOf(intg.id);
      sources.push({ integration_id: intg.id, kind: intg.kind, name: intg.name, space_id: intg.space_id, tenant_id: tenantOfSpace(intg.space_id), integration_enabled: !!intg.enabled,
        settings: s, run, running: running.has(intg.id), can_write: canWrite(acc, intg.space_id) });
      const match = matcher(intg.space_id);
      const openA = db.prepare('SELECT ext_key, kind, port, level, message, muted, ack_at FROM devmon_alerts WHERE integration_id = ? AND ended_at IS NULL').all(intg.id);
      const mutes = db.prepare('SELECT * FROM devmon_mutes WHERE integration_id = ? AND (until IS NULL OR until > ?)').all(intg.id, nowIso());
      for (const r of db.prepare('SELECT * FROM devmon_state WHERE integration_id = ? ORDER BY ext_key').all(intg.id)) {
        const d = json(r.data, {});
        const m = match(intg.id, d);
        const dev = m.device_id ? db.prepare('SELECT id, name, kind, location_id FROM devices WHERE id = ?').get(m.device_id) : null;
        const loc = locationOf(m.device_id, s, d, tenantOfSpace(intg.space_id));
        const racks = rackOf(m.device_id).map(x => ({ rack_id: x.rack_id, item_id: x.item_id, rack: x.rack_name, item: x.item_name, port_map: json(x.port_map, {}) }));
        items.push({
          integration_id: intg.id, source: intg.name, source_kind: intg.kind, ext_key: r.ext_key, ...d,
          online: r.online === null ? null : !!r.online, seen_at: r.seen_at, changed_at: r.changed_at, stale: !!(run?.ok_at && r.seen_at < run.ok_at),
          device_id: m.device_id, match: m.how, device: dev ? { id: dev.id, name: dev.name, kind: dev.kind } : null,
          lifecycle: dev ? db.prepare('SELECT lifecycle FROM devices WHERE id = ?').get(dev.id)?.lifecycle || 'active' : null,
          location_id: loc.id, location: loc.id ? locs.get(loc.id) || '' : '', loc_from: loc.from, racks,
          alerts: openA.filter(a => a.ext_key === r.ext_key), muted: mutes.find(mu => mu.ext_key === r.ext_key) || null,
          space_id: intg.space_id, tenant_id: tenantOfSpace(intg.space_id)
        });
      }
    }
    // Direkt überwachte Inventar-Geräte
    const directRows = db.prepare('SELECT * FROM devmon_state WHERE integration_id = ?').all(DIRECT);
    let anyDirect = false;
    for (const r of directRows) {
      const id = Number(r.ext_key.slice(4));
      const dev = db.prepare('SELECT id, name, kind, space_id, location_id, lifecycle FROM devices WHERE id = ?').get(id);
      if (!dev || !canRead(acc, dev.space_id)) continue;
      anyDirect = true;
      const d = json(r.data, {});
      const loc = locationOf(dev.id, { location_id: null, loc_rules: [] });
      items.push({
        integration_id: DIRECT, source: 'Direkt', source_kind: 'direct', ext_key: r.ext_key, ...d,
        online: r.online === null ? null : !!r.online, seen_at: r.seen_at, changed_at: r.changed_at, stale: false,
        device_id: dev.id, match: 'link', device: { id: dev.id, name: dev.name, kind: dev.kind }, lifecycle: dev.lifecycle || 'active',
        location_id: loc.id, location: loc.id ? locs.get(loc.id) || '' : '', loc_from: loc.from,
        racks: rackOf(dev.id).map(x => ({ rack_id: x.rack_id, item_id: x.item_id, rack: x.rack_name, item: x.item_name, port_map: json(x.port_map, {}) })),
        alerts: db.prepare('SELECT ext_key, kind, port, level, message, muted, ack_at FROM devmon_alerts WHERE integration_id = ? AND ext_key = ? AND ended_at IS NULL').all(DIRECT, r.ext_key),
        muted: db.prepare('SELECT * FROM devmon_mutes WHERE integration_id = ? AND ext_key = ? AND (until IS NULL OR until > ?)').get(DIRECT, r.ext_key, nowIso()) || null,
        space_id: dev.space_id, tenant_id: tenantOfSpace(dev.space_id), can_write: canWrite(acc, dev.space_id)
      });
    }
    if (anyDirect) sources.push({ integration_id: DIRECT, kind: 'direct', name: 'Direkt', direct: true, settings: { enabled: true }, run: null, running: false, can_write: false });
    return { sources, items, kinds: DEVICE_KINDS };
  }

  // Live-Zustand je IPAM-Gerät für die Rack-Doku: erreichbar und Ports (Link, Speed, PoE)
  function liveByDevice(acc) {
    const out = new Map();
    for (const intg of integrations()) {
      if (!canRead(acc, intg.space_id) || !settingsOf(intg).enabled) continue;
      const match = matcher(intg.space_id);
      for (const r of db.prepare('SELECT * FROM devmon_state WHERE integration_id = ?').all(intg.id)) {
        const d = json(r.data, {});
        const m = match(intg.id, d);
        if (!m.device_id || out.has(m.device_id)) continue;
        const ports = {};
        for (const p of d.ports || []) ports[String(p.idx)] = { up: !!p.up, speed: p.speed || 0, poe_w: p.poe_w ?? null, duplex: p.duplex, err: p.err || 0, uplink: !!p.uplink, name: p.name || '' };
        out.set(m.device_id, { online: r.online === null ? null : !!r.online, seen_at: r.seen_at, ports, source: intg.name });
      }
    }
    for (const r of db.prepare('SELECT * FROM devmon_state WHERE integration_id = ?').all(DIRECT)) {
      const id = Number(r.ext_key.slice(4));
      const dev = db.prepare('SELECT space_id FROM devices WHERE id = ?').get(id);
      if (!dev || out.has(id) || !canRead(acc, dev.space_id)) continue;
      out.set(id, { online: r.online === null ? null : !!r.online, seen_at: r.seen_at, ports: null, source: 'Direkt' });
    }
    return out;
  }

  // ---------- Aktionen ----------
  const stateOf = (iid, key) => {
    const r = db.prepare('SELECT * FROM devmon_state WHERE integration_id = ? AND ext_key = ?').get(Number(iid), String(key));
    return r ? { ...r, d: json(r.data, {}) } : fail(T('Gerät nicht gefunden'));
  };
  const intgOf = iid => db.prepare('SELECT id, kind, name, space_id FROM integrations WHERE id = ?').get(Number(iid)) || fail(T('Integration nicht gefunden'));
  const KIND_MAP = { switch: 'network', ap: 'network', gateway: 'network', network: 'network', nvr: 'camera', phone: 'phone', server: 'server', host: 'server', vm: 'vm', lxc: 'vm' };
  // Gemeldetes Gerät als IPAM-Gerät übernehmen (Name, MAC, Standort, Hersteller, Modell, Seriennummer) und zuordnen
  function adopt(acc, b = {}) {
    const intg = intgOf(b.integration_id);
    needWrite(acc, intg.space_id);
    const st = stateOf(intg.id, b.ext_key);
    const d = st.d;
    const s = settingsOf(intg);
    return journal.run(`Monitoring: Gerät übernommen: ${String(b.name || d.name).slice(0, 80)}`, () => {
      const dev = devices.create({
        space_id: intg.space_id, name: String(b.name || d.name || d.key).trim(), kind: KIND_MAP[d.kind] || 'other', macs: d.mac ? [d.mac] : [],
        description: '', location_id: 'location_id' in b ? b.location_id || null : s.location_id, vendor: d.vendor || '', model: d.model || '', serial: d.serial || ''
      });
      db.prepare(`INSERT INTO devmon_links (integration_id, ext_key, device_id, space_id, ignored, created_at) VALUES (?, ?, ?, ?, 0, ?)
        ON CONFLICT (integration_id, ext_key) DO UPDATE SET device_id = excluded.device_id, ignored = 0`).run(intg.id, String(b.ext_key), dev.id, intg.space_id, nowIso());
      note('Monitoring: Gerät übernommen', `${dev.name} (${intg.name})`, intg.space_id);
      return dev;
    });
  }
  // fest zuordnen (device_id), Zuordnung lösen (null) oder ignorieren (ignored: true)
  function link(acc, b = {}) {
    const intg = intgOf(b.integration_id);
    needWrite(acc, intg.space_id);
    const st = stateOf(intg.id, b.ext_key);
    const devId = b.device_id ? Number(b.device_id) : null;
    if (devId && !db.prepare('SELECT 1 FROM devices WHERE id = ? AND space_id = ?').get(devId, intg.space_id)) fail(T('Gerät nicht im Bereich der Integration'));
    const ignored = b.ignored ? 1 : 0;
    if (!devId && !ignored) db.prepare('DELETE FROM devmon_links WHERE integration_id = ? AND ext_key = ?').run(intg.id, String(b.ext_key));
    else db.prepare(`INSERT INTO devmon_links (integration_id, ext_key, device_id, space_id, ignored, created_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (integration_id, ext_key) DO UPDATE SET device_id = excluded.device_id, ignored = excluded.ignored`).run(intg.id, String(b.ext_key), devId, intg.space_id, ignored, nowIso());
    if (ignored) db.prepare('UPDATE devmon_alerts SET ended_at = ? WHERE integration_id = ? AND ext_key = ? AND ended_at IS NULL').run(nowIso(), intg.id, String(b.ext_key));
    return { ok: true, name: st.d.name };
  }
  const directIntg = key => { const dev = db.prepare('SELECT space_id FROM devices WHERE id = ?').get(Number(String(key).slice(4))) || fail(T('Gerät nicht gefunden')); return { id: DIRECT, name: 'Direkt', space_id: dev.space_id }; };
  function addMute(acc, b = {}, user = '') {
    const intg = Number(b.integration_id) === DIRECT ? directIntg(b.ext_key) : intgOf(b.integration_id);
    needWrite(acc, intg.space_id);
    const key = String(b.ext_key || '');
    let until = b.until ? new Date(b.until) : null;
    if (until && (!Number.isFinite(until.getTime()) || until.getTime() < Date.now())) fail(T('Bitte ein Datum in der Zukunft wählen'));
    if (!until && !b.until_ok) fail(T('Bitte ein Datum wählen'));
    const id = Number(db.prepare('INSERT INTO devmon_mutes (integration_id, ext_key, space_id, until, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(intg.id, key, intg.space_id, until ? until.toISOString() : null, String(b.note || '').trim().slice(0, 300), String(user || ''), nowIso()).lastInsertRowid);
    db.prepare(`UPDATE devmon_alerts SET muted = 1 WHERE integration_id = ? AND ended_at IS NULL ${key ? 'AND ext_key = ?' : ''}`).run(...[intg.id, ...(key ? [key] : [])]);
    return { id };
  }
  function removeMute(acc, id) {
    const mu = db.prepare('SELECT * FROM devmon_mutes WHERE id = ?').get(Number(id)) || fail(T('Stummschaltung nicht gefunden'));
    needWrite(acc, mu.space_id);
    db.prepare('DELETE FROM devmon_mutes WHERE id = ?').run(mu.id);
    return { ok: true };
  }

  // ---------- Alarme für die gemeinsame Alarmliste (Monitoring › Alarme) ----------
  function deviceName(iid, key) {
    if (!key) return null;
    const r = db.prepare('SELECT data FROM devmon_state WHERE integration_id = ? AND ext_key = ?').get(iid, key);
    return json(r?.data, {}).name || key;
  }
  function alerts(acc, q = {}) {
    const days = Math.min(400, Math.max(1, Number(q.days) || 30));
    const since = new Date(Date.now() - days * 864e5).toISOString();
    const locs = new Map(db.prepare('SELECT id, name FROM locations').all().map(l => [l.id, l.name]));
    const rows = db.prepare('SELECT a.*, COALESCE(i.name, \'Direkt\') AS source FROM devmon_alerts a LEFT JOIN integrations i ON i.id = a.integration_id WHERE (a.ended_at IS NULL OR a.started_at >= ?) ORDER BY a.ended_at IS NOT NULL, a.started_at DESC LIMIT 1000').all(since);
    const out = [];
    const matchers = new Map();
    for (const r of rows) {
      if (!canRead(acc, r.space_id)) continue;
      const intg = { id: r.integration_id, space_id: r.space_id };
      const s = settingsOf({ id: r.integration_id }, sourceRow(r.integration_id));
      if (!matchers.has(r.space_id)) matchers.set(r.space_id, matcher(r.space_id));
      const st = r.ext_key ? db.prepare('SELECT data FROM devmon_state WHERE integration_id = ? AND ext_key = ?').get(r.integration_id, r.ext_key) : null;
      const d = json(st?.data, {});
      const m = r.integration_id === DIRECT ? { device_id: Number(String(r.ext_key).slice(4)) || null } : r.ext_key && st ? matchers.get(r.space_id)(intg.id, d) : { device_id: null };
      const loc = locationOf(m.device_id, s, d, tenantOfSpace(r.space_id));
      out.push({
        id: `d${r.id}`, src: 'dev', integration_id: r.integration_id, ext_key: r.ext_key, device_id: m.device_id || null, tenant_id: tenantOfSpace(r.space_id),
        probe: loc.id ? locs.get(loc.id) || r.source : r.source, probe_id: null, test: r.ext_key ? deviceName(r.integration_id, r.ext_key) : r.source, test_id: null,
        kind: 'device', dev_kind: d.kind || '', level: r.level, started_at: r.started_at, ended_at: r.ended_at, peak: null, last_value: null, message: r.message, metric: '', unit: '', interval_s: null, tz: null,
        ack_at: r.ack_at || null, ack_by: r.ack_by || '', ack_note: r.ack_note || '', muted: !!r.muted,
        duration_s: Math.round(((r.ended_at ? Date.parse(r.ended_at) : Date.now()) - Date.parse(r.started_at)) / 1000)
      });
    }
    return out;
  }
  function ack(acc, b = {}, user = '') {
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(x => Number(String(x).replace(/^d/, ''))).filter(Number.isSafeInteger))].slice(0, 2000);
    if (!ids.length) fail(T('Keine Alarme gewählt'));
    const undo = !!b.undo;
    const nt = undo ? '' : String(b.note ?? '').trim().slice(0, 300);
    const now = nowIso();
    let n = 0;
    const bySpace = new Map();
    for (const id of ids) {
      const r = db.prepare('SELECT * FROM devmon_alerts WHERE id = ?').get(id);
      if (!r) continue;
      needWrite(acc, r.space_id);
      if (undo ? !r.ack_at : r.ack_at) continue;
      db.prepare('UPDATE devmon_alerts SET ack_at = ?, ack_by = ?, ack_note = ? WHERE id = ?').run(undo ? null : now, undo ? '' : String(user || ''), nt, id);
      n++;
      if (!bySpace.has(r.space_id)) bySpace.set(r.space_id, []);
      bySpace.get(r.space_id).push(deviceName(r.integration_id, r.ext_key) || r.kind);
    }
    for (const [sp, list] of bySpace) note(undo ? 'Monitoring: Quittierung aufgehoben' : 'Monitoring: Geräte-Alarme quittiert', `${list.slice(0, 10).join(', ')}${list.length > 10 ? ` +${list.length - 10}` : ''}${nt ? ` – ${nt}` : ''}`, sp);
    return { ok: true, changed: n };
  }
  const unackedCount = acc => db.prepare('SELECT space_id FROM devmon_alerts WHERE ack_at IS NULL AND muted = 0 AND (ended_at IS NULL OR ended_at >= ?)').all(new Date(Date.now() - 7 * 864e5).toISOString()).filter(r => canRead(acc, r.space_id)).length;
  const mutes = acc => db.prepare('SELECT m.*, COALESCE(i.name, \'Direkt\') AS source FROM devmon_mutes m LEFT JOIN integrations i ON i.id = m.integration_id WHERE m.until IS NULL OR m.until > ? ORDER BY m.created_at DESC').all(nowIso())
    .filter(mu => canRead(acc, mu.space_id)).map(mu => ({ ...mu, device: mu.ext_key ? deviceName(mu.integration_id, mu.ext_key) : null }));

  // Integration entfernt: Zustand, Läufe, Alarme und Einstellungen mit entfernen
  function cleanup() {
    const ids = new Set([DIRECT, ...db.prepare('SELECT id FROM integrations').all().map(r => r.id)]);
    for (const tb of ['devmon_state', 'devmon_runs', 'devmon_alerts']) {
      for (const r of db.prepare(`SELECT DISTINCT integration_id FROM ${tb}`).all()) if (!ids.has(r.integration_id)) db.prepare(`DELETE FROM ${tb} WHERE integration_id = ?`).run(r.integration_id);
    }
  }
  setInterval(cleanup, 3600 * 1000).unref?.();

  const pollDevice = async (acc, id) => { const d = directDevices().find(x => x.id === Number(id)) || fail(T('Gerät wird nicht direkt überwacht')); needWrite(acc, d.space_id); return pollDirect(d); };
  return { start, poll, pollDevice, overview, liveByDevice, saveSource, adopt, link, addMute, removeMute, alerts, ack, unackedCount, mutes, needWrite: (acc, iid) => needWrite(acc, intgOf(iid).space_id) };
}
