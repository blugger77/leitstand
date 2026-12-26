// Geräte-Monitoring: Zustand der Geräte aus zentralen Systemen (UniFi Network, Proxmox VE) – ergänzt das synthetische
// Monitoring der Probes. Zusammenhang mit dem Rest des Netzplans:
//   Integration (Abgleich › Integrationen: Adresse, Zugangsdaten, Bereich)  →  Quelle (hier: an/aus, Intervall, Standort, Alarme)
//   gemeldetes Gerät  →  Gerät im IPAM (über Zuordnung, MAC, IP oder Name)  →  Standort und Rack-Einbau  →  Ports im Rack
// Das IPAM-Gerät bleibt der eine Stammsatz. Zugangsdaten bleiben verschlüsselt in der Integration und verlassen nie den Server.
// Konfiguration (Quellen, Zuordnungen, Stummschaltungen) läuft über das Journal (Rückgängig, Zeitmaschine, Backup);
// Messwerte und Alarme nicht – wie bei den Probes.
import { begin, commit, rollback } from './tx.js';
import { cleanHost } from '../../public/ipam/dnsname.js';
import { cleanHa, applyHa, DEFAULT_HA, BUILTIN_HA_MAPS } from './devmon-ha.js';

const nowIso = () => new Date().toISOString();
const json = (v, d) => { try { return JSON.parse(v || '') ?? d; } catch { return d; } };
const hexOf = v => String(v || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
const macText = v => { const h = hexOf(v); return h.length === 12 ? h.match(/../g).join(':') : ''; };
const TICK = 15 * 1000;
const KEEP_MISSING_DAYS = 30;
const ALERT_KEEP_DAYS = 400;
const FAILS_FOR_ALARM = 3;
const MISSING_DAYS = 7;
const RULE_FIELDS = ['name', 'model', 'ip', 'tags', 'kind', 'area'];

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
const DEVICE_KINDS = ['unifi', 'proxmox', 'homeassistant'];
// welche gemeldeten Geräte ohne Zuordnung schon alarmieren: Netzwerkgeräte und Hosts; VMs/LXC nur, wenn übernommen
const GUEST = new Set(['vm', 'lxc']);

export function createDevmon({ db, acl, sync, devices, journal, accounting, fail, T, AccessError, logger = console }) {
  db.exec(DEVMON_SCHEMA);
  // Standort-Regeln je Quelle; zuletzt gesehen je Inventar-Gerät (für „nicht mehr gemeldet“)
  const cols = (t) => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name));
  if (!cols('devmon_sources').has('loc_rules')) db.exec("ALTER TABLE devmon_sources ADD COLUMN loc_rules TEXT NOT NULL DEFAULT '[]'");
  // Home Assistant: Zuordnungen je Geräteart (eingeschaltete mitgelieferte, eigene)
  // „ruht zwischendurch“: offline ist bis zu so vielen Stunden normal (z. B. Rauchmelder, Sensoren mit Akku)
  // eigene Grenzwerte je Gerät für Zahlen-Regeln der Quelle (z. B. WLAN-Signal hier schwächer erlaubt)
  if (!cols('devmon_links').has('th')) db.exec("ALTER TABLE devmon_links ADD COLUMN th TEXT NOT NULL DEFAULT ''");
  if (!cols('devmon_links').has('sleep_h')) db.exec('ALTER TABLE devmon_links ADD COLUMN sleep_h INTEGER NOT NULL DEFAULT 0');
  if (!cols('devmon_sources').has('ha_maps')) db.exec("ALTER TABLE devmon_sources ADD COLUMN ha_maps TEXT NOT NULL DEFAULT ''");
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
    loc_rules: json(row?.loc_rules, []),
    ...(intg.kind === 'homeassistant' ? { ha: { ...DEFAULT_HA, ...json(row?.ha_maps, {}) } } : {})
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
    const ha = intg.kind === 'homeassistant' ? ('ha' in b ? cleanHa(b.ha, { fail, T }) : cur.ha) : null;
    db.prepare(`INSERT INTO devmon_sources (integration_id, space_id, enabled, every_min, location_id, alarms, port_alarms, guest_alarms, loc_rules, ha_maps, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (integration_id) DO UPDATE SET space_id = excluded.space_id, enabled = excluded.enabled, every_min = excluded.every_min, location_id = excluded.location_id,
      alarms = excluded.alarms, port_alarms = excluded.port_alarms, guest_alarms = excluded.guest_alarms, loc_rules = excluded.loc_rules, ha_maps = excluded.ha_maps, updated_at = excluded.updated_at`)
      .run(intg.id, intg.space_id, v.enabled, v.every, v.loc, v.alarms, v.port_alarms, v.guest_alarms, JSON.stringify(rules), ha ? JSON.stringify(ha) : '', nowIso());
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
      // Home Assistant: nur Geräte, die zu einer Zuordnung passen – mit Erreichbarkeit und Health aus den Regeln
      const intgRow = db.prepare('SELECT id, kind FROM integrations WHERE id = ?').get(id);
      const items = (intgRow?.kind === 'homeassistant' ? applyHa(r.items || [], settingsOf(intgRow).ha, ownTh(intgRow.id)) : r.items || []).slice(0, 5000);
      const up = db.prepare(`INSERT INTO devmon_state (integration_id, ext_key, data, online, seen_at, changed_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (integration_id, ext_key) DO UPDATE SET data = excluded.data, seen_at = excluded.seen_at,
        changed_at = CASE WHEN devmon_state.online IS excluded.online THEN devmon_state.changed_at ELSE excluded.changed_at END, online = excluded.online`);
      // bisherige Namen: hat die Quelle ein Gerät umbenannt, zieht die CMDB mit (siehe unten)
      const oldNames = new Map(db.prepare("SELECT ext_key, json_extract(data, '$.name') AS n FROM devmon_state WHERE integration_id = ?").all(id).map(x => [x.ext_key, x.n || '']));
      begin(db);
      try {
        for (const it of items) up.run(id, String(it.key), JSON.stringify(it), it.online ? 1 : 0, at, at);
        // nicht mehr gemeldet: nach einer Frist entfernen
        db.prepare('DELETE FROM devmon_state WHERE integration_id = ? AND seen_at < ?').run(id, new Date(Date.now() - KEEP_MISSING_DAYS * 864e5).toISOString());
        db.prepare(`INSERT INTO devmon_runs (integration_id, last_at, ok_at, ok, error, fails, count, ms) VALUES (?, ?, ?, 1, '', 0, ?, ?)
          ON CONFLICT (integration_id) DO UPDATE SET last_at = excluded.last_at, ok_at = excluded.ok_at, ok = 1, error = '', fails = 0, count = excluded.count, ms = excluded.ms`).run(id, at, at, items.length, Date.now() - t0);
        commit(db);
      } catch (err) { rollback(db); throw err; }
      followNames(id, items, oldNames);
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

  // Umbenennen in der Quelle (z. B. in UniFi): das verknüpfte CMDB-Gerät bekommt den neuen Namen – aber nur,
  // wenn es bisher genau den alten Namen der Quelle trug (von Hand vergebene Namen bleiben)
  function followNames(iid, items, oldNames) {
    const intg = db.prepare('SELECT id, space_id FROM integrations WHERE id = ?').get(iid);
    if (!intg) return;
    const changed = items.filter(it => { const o = oldNames.get(String(it.key)); return o && it.name && o !== it.name; });
    if (!changed.length) return;
    const match = matcher(intg.space_id);
    for (const it of changed) {
      const old = oldNames.get(String(it.key));
      const m = match(iid, it);
      if (!m?.device_id || m.how === 'ignored') continue;
      const dev = db.prepare('SELECT id, name FROM devices WHERE id = ?').get(m.device_id);
      if (!dev || dev.name !== old) continue;
      try {
        journal.run(`Name aus der Quelle übernommen: ${old} → ${it.name}`, () => devices.update(dev.id, { name: it.name }));
      } catch (err) { logger.warn?.('Geräte-Monitoring (Name):', err.message); }
    }
  }

  function tick() {
    const now = Date.now();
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
  const ownTh = iid => new Map(db.prepare("SELECT ext_key, th FROM devmon_links WHERE integration_id = ? AND th != ''").all(Number(iid)).map(r => { try { return [r.ext_key, JSON.parse(r.th)]; } catch { return [r.ext_key, {}]; } }));
  const sleepOf = (iid, key) => db.prepare('SELECT sleep_h FROM devmon_links WHERE integration_id = ? AND ext_key = ?').get(Number(iid), String(key))?.sleep_h || 0;
  // ruht das Gerät gerade noch im erlaubten Rahmen? (offline seit changed_at)
  const resting = (r, h) => h > 0 && r.online === 0 && Date.now() - Date.parse(r.changed_at || r.seen_at) < h * 3600e3;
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
        if (resting(r, sleepOf(iid, r.ext_key))) continue;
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

  // ---------- Health ----------
  // Bewertung je Dimension (Erreichbarkeit, Ressourcen, Schnittstellen, Funktion, Pflege); gesamt = schlechteste mit Begründung.
  // Zustände: ok · warn · crit · unknown (keine/veraltete Daten, kein Messpunkt) · unmonitored (keine Quelle) · maint (Lager/ausgemustert).
  // Begründungen als { k: Text mit {0}, a: Werte } – der Browser übersetzt.
  const RANK = { unmonitored: 0, maint: 0, ok: 1, unknown: 2, warn: 3, crit: 4 };
  const DIMS = ['reach', 'res', 'ports', 'func', 'care'];
  const R = (k, ...a) => ({ k, a });
  let probeHealth = () => new Map();
  const setProbeHealth = fn => { probeHealth = fn; };
  // Kurzfassung aus Probe-Werten (CPU, RAM, Temperatur, Firmware) für Geräte ohne Quelle
  let probeSummary = () => new Map();
  const setProbeSummary = fn => { probeSummary = fn; };
  // Daten zu alt? Quelle seit mehr als 3 Intervallen (mindestens 10 Minuten) ohne erfolgreiche Abfrage
  const freshLimit = s => Math.max(3 * (s.every_min || 2), 10) * 60000;
  function healthOf(it, probeDims = []) {
    const dims = Object.fromEntries(DIMS.map(k => [k, null]));
    // je Dimension: eine echte Aussage (OK/Warnung/Kritisch) schlägt „unbekannt“ (z. B. Probe offline, aber UniFi meldet online); sonst gilt die schlechteste
    const better = (nw, c) => !c || (c.state === 'unknown' && nw !== 'unknown') || (nw !== 'unknown' && RANK[nw] > RANK[c.state]);
    const put = (k, state, reason) => { const c = dims[k]; if (better(state, c)) dims[k] = { state, reason, more: c ? (c.more || 0) + 1 : 0 }; else c.more = (c.more || 0) + 1; };
    if (it.source_kind && it.source_kind !== 'cmdb') {
      const d = it;
      const tooOld = it.run_ok_at && Date.now() - Date.parse(it.run_ok_at) > it.fresh_ms;
      if (!it.run_ok_at || tooOld) put('reach', 'unknown', R('Daten veraltet – {0} zuletzt erfolgreich {1}', it.source, it.run_ok_at || '–'));
      else if (it.stale) put('reach', 'unknown', R('von {0} nicht mehr gemeldet', it.source));
      else if (it.online === false && it.sleep_h) {
        const since = it.changed_at || it.seen_at;
        if (Date.now() - Date.parse(since) < it.sleep_h * 3600e3) put('reach', 'ok', R('ruht – zuletzt aktiv {0}, normal bis {1} h ({2})', since, it.sleep_h, it.source));
        else put('reach', 'crit', R('zuletzt aktiv {0} – länger als {1} h ({2})', since, it.sleep_h, it.source));
      } else if (it.online === false) put('reach', 'crit', R(d.kind === 'vm' || d.kind === 'lxc' ? 'gestoppt ({0})' : 'offline ({0})', it.source));
      else put('reach', 'ok', R('online ({0})', it.source));
      if (it.online && !tooOld && !it.stale) {
        const lim = (k, v, w, c, label, unit) => { if (v === null || v === undefined) return; if (v >= c) put('res', 'crit', R(`${label} {0} ${unit}`, Math.round(v))); else if (v >= w) put('res', 'warn', R(`${label} {0} ${unit}`, Math.round(v))); else put('res', 'ok', R('Ressourcen in Ordnung')); };
        lim('cpu', d.cpu, 80, 95, 'CPU', '%');
        lim('mem', d.mem, 85, 95, 'RAM', '%');
        lim('temp', d.temp, 75, 85, 'Temperatur', '°C');
        lim('disk', d.extra?.disk, 85, 95, 'Speicher', '%');
        const portA = (it.alerts || []).filter(a => a.kind === 'port');
        if (portA.length) put('ports', 'warn', portA.length === 1 ? R('Port {0} ohne Link (dokumentiert)', portA[0].port) : R('{0} dokumentierte Ports ohne Link', portA.length));
        else if ((d.ports || []).length) put('ports', 'ok', R('{0} von {1} Ports verbunden', d.ports.filter(x => x.up).length, d.ports.length));
        if (d.update) put('care', 'warn', R('Firmware-Update auf {0} verfügbar', d.update));
        else if (d.firmware) put('care', 'ok', R('Firmware {0}', d.firmware));
        // weitere Aussagen der Quelle je Dimension (Proxmox: ZFS, SMART, Backups …; Home Assistant: Zuordnungen je Geräteart)
        for (const x of d.hdims || []) if (DIMS.includes(x.dim) && RANK[x.state] !== undefined) put(x.dim, x.state, x.reason);
      }
    }
    for (const pd of probeDims) put(pd.dim, pd.state, pd.reason);
    const active = DIMS.filter(k => k !== 'care' && dims[k]);
    let state = 'unmonitored';
    let reason = R('keine Quelle – Überwachung einrichten');
    if (active.length) {
      const worst = active.reduce((a, k) => (RANK[dims[k].state] > RANK[dims[a].state] ? k : a), active[0]);
      state = dims[worst].state;
      reason = dims[worst].reason;
    }
    // Pflege (Update) macht nie kritisch, nur einen Hinweis
    const care = dims.care?.state === 'warn' ? dims.care.reason : null;
    if (it.lifecycle === 'stock' || it.lifecycle === 'retired') return { state: 'maint', reason: R(it.lifecycle === 'stock' ? 'Lager – keine Alarme' : 'ausgemustert – keine Alarme'), dims, care, under: state };
    return { state, reason, dims, care, muted: !!it.muted };
  }

  // Ziel-Adresse der Geräte-Tests eines Geräts (Ping zuerst)
  function testHostOf(devId) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'probe_tests'").get()) return '';
    for (const r of db.prepare("SELECT params FROM probe_tests WHERE device_id = ? ORDER BY kind = 'ping' DESC, id").all(devId)) {
      let p; try { p = JSON.parse(r.params || '{}'); } catch { continue; }
      const h = String(p.target || p.host || (p.url ? String(p.url).replace(/^https?:\/\//i, '').split(/[/:]/)[0] : '') || '').trim();
      if (h) return h;
    }
    return '';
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
          run_ok_at: run?.ok_at || null, fresh_ms: freshLimit(s), source_enabled: s.enabled,
          device_id: m.device_id, match: m.how, device: dev ? { id: dev.id, name: dev.name, kind: dev.kind } : null,
          lifecycle: dev ? db.prepare('SELECT lifecycle FROM devices WHERE id = ?').get(dev.id)?.lifecycle || 'active' : null,
          location_id: loc.id, location: loc.id ? locs.get(loc.id) || '' : '', loc_from: loc.from, racks,
          alerts: openA.filter(a => a.ext_key === r.ext_key), muted: mutes.find(mu => mu.ext_key === r.ext_key) || null, sleep_h: sleepOf(intg.id, r.ext_key),
          space_id: intg.space_id, tenant_id: tenantOfSpace(intg.space_id)
        });
      }
    }
    // Alle Geräte der CMDB: ohne Quelle erscheinen sie als „nicht überwacht“ (oder mit Health aus Probe-Messungen)
    const seen = new Set(items.filter(x => x.device_id).map(x => x.device_id));
    const ph = probeHealth(acc);
    const ps = probeSummary(acc);
    const KIND_OF = { network: 'network', server: 'server', vm: 'vm', camera: 'nvr', printer: 'printer', phone: 'phone', iot: 'iot' };
    for (const dev of db.prepare("SELECT id, space_id, name, kind, vendor, model, serial, location_id, lifecycle FROM devices WHERE lifecycle != 'retired' ORDER BY name").all()) {
      if (seen.has(dev.id) || !canRead(acc, dev.space_id)) continue;
      const sp = spaceRow(dev.space_id);
      if (!sp || sp.is_template) continue;
      const loc = locationOf(dev.id, { location_id: null, loc_rules: [] });
      const ipCmdb = db.prepare('SELECT address FROM addresses WHERE device_id = ? ORDER BY family, skey LIMIT 1').get(dev.id)?.address || '';
      // ohne Adresse in der CMDB: die Adresse, die ein Geräte-Test misst (zur Anzeige – zuordnen im Abschnitt „Überwachung“)
      const ipTest = ipCmdb ? '' : testHostOf(dev.id);
      const ip = ipCmdb || ipTest;
      const mac = (() => { try { return JSON.parse(db.prepare('SELECT macs FROM devices WHERE id = ?').get(dev.id)?.macs || '[]')[0] || ''; } catch { return ''; } })();
      const probes = ph.get(dev.id) || [];
      // Endgeräte ohne Messung nicht aufblähen: nur Infrastruktur oder Geräte mit Probe-Messungen
      if (!probes.length && !['network', 'server', 'vm', 'camera', 'printer'].includes(dev.kind)) continue;
      items.push({ integration_id: null, source: probes.length ? 'Probe' : '', source_kind: 'cmdb', ext_key: `cmdb:${dev.id}`, key: `cmdb:${dev.id}`,
        name: dev.name, kind: KIND_OF[dev.kind] || 'network', vendor: dev.vendor || '', model: dev.model || '', serial: dev.serial || '', ip, ip_from: ipTest ? 'test' : '', mac, ports: [], lldp: [],
        cpu: ps.get(dev.id)?.cpu ?? null, mem: ps.get(dev.id)?.mem ?? null, temp: ps.get(dev.id)?.temp ?? null, firmware: ps.get(dev.id)?.firmware || '', run_ok_at: ps.get(dev.id)?.at || null, from_probe: ps.has(dev.id),
        online: null, seen_at: null, changed_at: null, stale: false, device_id: dev.id, match: 'cmdb', device: { id: dev.id, name: dev.name, kind: dev.kind }, lifecycle: dev.lifecycle || 'active',
        location_id: loc.id, location: loc.id ? locs.get(loc.id) || '' : '', loc_from: loc.from,
        racks: rackOf(dev.id).map(x => ({ rack_id: x.rack_id, item_id: x.item_id, rack: x.rack_name, item: x.item_name, port_map: json(x.port_map, {}) })),
        alerts: [], muted: null, space_id: dev.space_id, tenant_id: sp.tenant_id ?? null, can_write: canWrite(acc, dev.space_id) });
    }
    for (const it of items) {
      it.probes = it.device_id ? ph.get(it.device_id) || [] : [];
      it.health = healthOf(it, it.probes);
    }
    // Abhängigkeit: hängt das Gerät an einem Uplink, der selbst offline ist, ist sein Zustand unbekannt (nicht kritisch)
    for (const it of items) {
      if (!it.parent || it.health.state !== 'crit' || it.health.dims.reach?.state !== 'crit') continue;
      const up = items.find(x => x.integration_id === it.integration_id && x.ext_key === it.parent);
      if (up && up.online === false) {
        it.health.dims.reach = { state: 'unknown', reason: R('hinter {0} – Uplink offline', up.name) };
        const rest = DIMS.filter(k => k !== 'care' && it.health.dims[k]).map(k => it.health.dims[k]);
        const w = rest.reduce((a, b) => (RANK[b.state] > RANK[a.state] ? b : a), rest[0]);
        Object.assign(it.health, { state: w.state, reason: w.reason, depends: up.name });
      }
    }
    return { sources, items, kinds: DEVICE_KINDS, ha_builtin: BUILTIN_HA_MAPS };
  }
  // Health je CMDB-Gerät (für CMDB-Liste, Rack, Pläne)
  function healthByDevice(acc) {
    const out = new Map();
    for (const it of overview(acc).items) {
      if (!it.device_id) continue;
      const cur = out.get(it.device_id);
      if (!cur || RANK[it.health.state] > RANK[cur.state]) out.set(it.device_id, { state: it.health.state, reason: it.health.reason, care: it.health.care, source: it.source });
    }
    return out;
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
    return out;
  }

  // ---------- Aktionen ----------
  const stateOf = (iid, key) => {
    const r = db.prepare('SELECT * FROM devmon_state WHERE integration_id = ? AND ext_key = ?').get(Number(iid), String(key));
    return r ? { ...r, d: json(r.data, {}) } : fail(T('Gerät nicht gefunden'));
  };
  const intgOf = iid => db.prepare('SELECT id, kind, name, space_id FROM integrations WHERE id = ?').get(Number(iid)) || fail(T('Integration nicht gefunden'));
  const KIND_MAP = { switch: 'network', ap: 'network', gateway: 'network', network: 'network', nvr: 'camera', phone: 'phone', server: 'server', host: 'server', vm: 'vm', lxc: 'vm', iot: 'iot', vacuum: 'iot', sensor: 'iot', camera: 'camera', printer: 'printer' };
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
        description: '', location_id: 'location_id' in b ? b.location_id || null : locationOf(null, s, d, tenantOfSpace(intg.space_id)).id ?? s.location_id, vendor: d.vendor || '', model: d.model || '', serial: d.serial || ''
      });
      db.prepare(`INSERT INTO devmon_links (integration_id, ext_key, device_id, space_id, ignored, created_at) VALUES (?, ?, ?, ?, 0, ?)
        ON CONFLICT (integration_id, ext_key) DO UPDATE SET device_id = excluded.device_id, ignored = 0`).run(intg.id, String(b.ext_key), dev.id, intg.space_id, nowIso());
      note('Monitoring: Gerät übernommen', `${dev.name} (${intg.name})`, intg.space_id);
      return dev;
    });
  }
  // Gemeldetes Gerät für Sammelaktionen: zugeordnetes CMDB-Gerät (falls vorhanden), gemeldete IP, Name
  function reported(acc, iid, key) {
    const intg = intgOf(iid);
    if (!canRead(acc, intg.space_id)) throw new AccessError(T('Keine Berechtigung'));
    const st = stateOf(intg.id, key);
    const m = matcher(intg.space_id)(intg.id, st.d);
    return { integration_id: intg.id, ext_key: String(key), name: st.d.name, ip: String(st.d.ip || ''), device_id: m.how === 'ignored' ? null : m.device_id || null, ignored: m.how === 'ignored' };
  }
  // Mehrere gemeldete Geräte in die CMDB übernehmen; schon zugeordnete bleiben, Fehler je Gerät (z. B. Name schon vergeben)
  function adoptMany(acc, b = {}) {
    const list = (Array.isArray(b.items) ? b.items : []).slice(0, 300);
    if (!list.length) fail(T('Keine Geräte gewählt'));
    const results = [];
    for (const x of list) {
      try {
        const r = reported(acc, x.integration_id, x.ext_key);
        if (r.ignored) { results.push({ ...r, error: T('ignoriert') }); continue; }
        if (r.device_id) { results.push({ ...r, adopted: false }); continue; }
        const dev = adopt(acc, { integration_id: r.integration_id, ext_key: r.ext_key });
        results.push({ ...r, device_id: dev.id, adopted: true });
      } catch (err) {
        if (!(err instanceof AccessError)) logger.warn?.(`devmon: Übernahme ${x.ext_key}: ${err.message}`);
        results.push({ integration_id: x.integration_id, ext_key: x.ext_key, name: String(x.name || x.ext_key), error: err.message });
      }
    }
    return { results };
  }
  // fest zuordnen (device_id), Zuordnung lösen (null) oder ignorieren (ignored: true)
  function link(acc, b = {}) {
    const intg = intgOf(b.integration_id);
    needWrite(acc, intg.space_id);
    const st = stateOf(intg.id, b.ext_key);
    const devId = b.device_id ? Number(b.device_id) : null;
    if (devId && !db.prepare('SELECT 1 FROM devices WHERE id = ? AND space_id = ?').get(devId, intg.space_id)) fail(T('Gerät nicht im Bereich der Integration'));
    const ignored = b.ignored ? 1 : 0;
    if (!devId && !ignored && !sleepOf(intg.id, b.ext_key) && !ownTh(intg.id).has(String(b.ext_key))) db.prepare('DELETE FROM devmon_links WHERE integration_id = ? AND ext_key = ?').run(intg.id, String(b.ext_key));
    else db.prepare(`INSERT INTO devmon_links (integration_id, ext_key, device_id, space_id, ignored, created_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (integration_id, ext_key) DO UPDATE SET device_id = excluded.device_id, ignored = excluded.ignored`).run(intg.id, String(b.ext_key), devId, intg.space_id, ignored, nowIso());
    if (ignored) db.prepare('UPDATE devmon_alerts SET ended_at = ? WHERE integration_id = ? AND ext_key = ? AND ended_at IS NULL').run(nowIso(), intg.id, String(b.ext_key));
    return { ok: true, name: st.d.name };
  }
  function addMute(acc, b = {}, user = '') {
    const intg = intgOf(b.integration_id);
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

  // Mehrere gemeldete Geräte auf einmal: stummschalten, ignorieren, wieder überwachen oder – wenn die Quelle sie
  // nicht mehr meldet – gleich entfernen (sonst nach KEEP_MISSING_DAYS von selbst)
  function bulk(acc, b = {}, user = '') {
    const list = Array.isArray(b.items) ? b.items.slice(0, 2000) : [];
    if (!list.length) fail(T('Keine Geräte ausgewählt'));
    let n = 0;
    for (const x of list) {
      const intg = intgOf(x.integration_id);
      needWrite(acc, intg.space_id);
      const key = String(x.ext_key || '');
      if (!key) continue;
      if (b.action === 'mute') addMute(acc, { integration_id: intg.id, ext_key: key, until: b.until, until_ok: b.until_ok, note: b.note }, user);
      else if (b.action === 'ignore' || b.action === 'unignore') {
        // feste Zuordnung zu einem CMDB-Gerät bleibt beim Wieder-Überwachen erhalten
        const cur = db.prepare('SELECT device_id FROM devmon_links WHERE integration_id = ? AND ext_key = ?').get(intg.id, key);
        link(acc, { integration_id: intg.id, ext_key: key, device_id: b.action === 'unignore' ? cur?.device_id ?? null : null, ignored: b.action === 'ignore' });
      } else if (b.action === 'sleep') {
        const hrs = Math.max(0, Math.min(24 * 30, Math.round(Number(b.hours) || 0)));
        const ln = db.prepare('SELECT device_id, ignored FROM devmon_links WHERE integration_id = ? AND ext_key = ?').get(intg.id, key);
        if (!hrs && ln && !ln.device_id && !ln.ignored && !ownTh(intg.id).has(key)) db.prepare('DELETE FROM devmon_links WHERE integration_id = ? AND ext_key = ?').run(intg.id, key);
        else if (ln) db.prepare('UPDATE devmon_links SET sleep_h = ? WHERE integration_id = ? AND ext_key = ?').run(hrs, intg.id, key);
        else if (hrs) db.prepare('INSERT INTO devmon_links (integration_id, ext_key, device_id, space_id, ignored, sleep_h, created_at) VALUES (?, ?, NULL, ?, 0, ?, ?)').run(intg.id, key, intg.space_id, hrs, nowIso());
        // läuft gerade ein Offline-Alarm und das Gerät ruht im erlaubten Rahmen: beenden
        const st = db.prepare('SELECT * FROM devmon_state WHERE integration_id = ? AND ext_key = ?').get(intg.id, key);
        if (st && resting(st, hrs)) db.prepare("UPDATE devmon_alerts SET ended_at = ? WHERE integration_id = ? AND ext_key = ? AND kind = 'offline' AND ended_at IS NULL").run(nowIso(), intg.id, key);
      } else if (b.action === 'th') {
        // { label: { warn, crit } } – leer: wieder die Werte der Zuordnung
        const clean = {};
        for (const [lab, o] of Object.entries(b.th || {})) {
          const c = {};
          for (const k of ['warn', 'crit']) if (o && k in o) { const v = o[k] === null || o[k] === '' ? null : Number(o[k]); if (v === null || Number.isFinite(v)) c[k] = v; }
          if (Object.keys(c).length) clean[String(lab).slice(0, 80)] = c;
        }
        const js = Object.keys(clean).length ? JSON.stringify(clean) : '';
        const ln = db.prepare('SELECT device_id, ignored, sleep_h FROM devmon_links WHERE integration_id = ? AND ext_key = ?').get(intg.id, key);
        if (ln) {
          if (!js && !ln.device_id && !ln.ignored && !ln.sleep_h) db.prepare('DELETE FROM devmon_links WHERE integration_id = ? AND ext_key = ?').run(intg.id, key);
          else db.prepare('UPDATE devmon_links SET th = ? WHERE integration_id = ? AND ext_key = ?').run(js, intg.id, key);
        } else if (js) db.prepare('INSERT INTO devmon_links (integration_id, ext_key, device_id, space_id, ignored, th, created_at) VALUES (?, ?, NULL, ?, 0, ?, ?)').run(intg.id, key, intg.space_id, js, nowIso());
      } else if (b.action === 'forget') {
        const st = db.prepare('SELECT seen_at FROM devmon_state WHERE integration_id = ? AND ext_key = ?').get(intg.id, key);
        const run = db.prepare('SELECT ok_at FROM devmon_runs WHERE integration_id = ?').get(intg.id);
        if (!st || !run?.ok_at || st.seen_at >= run.ok_at) continue; // nur, was die Quelle nicht mehr meldet
        db.prepare('DELETE FROM devmon_state WHERE integration_id = ? AND ext_key = ?').run(intg.id, key);
        db.prepare('UPDATE devmon_alerts SET ended_at = ? WHERE integration_id = ? AND ext_key = ? AND ended_at IS NULL').run(nowIso(), intg.id, key);
      } else fail(T('Unbekannte Aktion'));
      n++;
    }
    // neue Grenzwerte gelten ab der nächsten Abfrage – die gleich anstoßen
    if (b.action === 'th') for (const iid of new Set(list.map(x => Number(x.integration_id)))) poll(iid).catch(() => {});
    return { changed: n };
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
    const rows = db.prepare('SELECT a.*, i.name AS source FROM devmon_alerts a JOIN integrations i ON i.id = a.integration_id WHERE (a.ended_at IS NULL OR a.started_at >= ?) ORDER BY a.ended_at IS NOT NULL, a.started_at DESC LIMIT 1000').all(since);
    const out = [];
    const matchers = new Map();
    for (const r of rows) {
      if (!canRead(acc, r.space_id)) continue;
      const intg = { id: r.integration_id, space_id: r.space_id };
      const s = settingsOf({ id: r.integration_id }, sourceRow(r.integration_id));
      if (!matchers.has(r.space_id)) matchers.set(r.space_id, matcher(r.space_id));
      const st = r.ext_key ? db.prepare('SELECT data FROM devmon_state WHERE integration_id = ? AND ext_key = ?').get(r.integration_id, r.ext_key) : null;
      const d = json(st?.data, {});
      const m = r.ext_key && st ? matchers.get(r.space_id)(intg.id, d) : { device_id: null };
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
  const mutes = acc => db.prepare('SELECT m.*, i.name AS source FROM devmon_mutes m JOIN integrations i ON i.id = m.integration_id WHERE m.until IS NULL OR m.until > ? ORDER BY m.created_at DESC').all(nowIso())
    .filter(mu => canRead(acc, mu.space_id)).map(mu => ({ ...mu, device: mu.ext_key ? deviceName(mu.integration_id, mu.ext_key) : null }));

  // Integration entfernt: Zustand, Läufe, Alarme und Einstellungen mit entfernen
  function cleanup() {
    const ids = new Set(db.prepare('SELECT id FROM integrations').all().map(r => r.id));
    for (const tb of ['devmon_state', 'devmon_runs', 'devmon_alerts']) {
      for (const r of db.prepare(`SELECT DISTINCT integration_id FROM ${tb}`).all()) if (!ids.has(r.integration_id)) db.prepare(`DELETE FROM ${tb} WHERE integration_id = ?`).run(r.integration_id);
    }
  }
  setInterval(cleanup, 3600 * 1000).unref?.();

  return { start, poll, overview, healthByDevice, setProbeHealth, setProbeSummary, reported, adoptMany, liveByDevice, saveSource, adopt, link, bulk, addMute, removeMute, alerts, ack, unackedCount, mutes, needWrite: (acc, iid) => needWrite(acc, intgOf(iid).space_id) };
}
