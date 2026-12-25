// Probes: Messpunkte an Standorten (eigener LXC/Rechner mit dem Leitstand Probe-Agent).
//
// Die Probe baut die Verbindung immer selbst auf (ausgehend, HTTPS) und hält Ergebnisse lokal vor, bis der Leitstand
// sie bestätigt (store-and-forward). Der Endpunkt für die Probes (/api/probe-agent/v1) ist der einzige Teil, der
// von außen erreichbar sein muss – er kennt nur Einmalcode (Einrichtung) und Schlüssel der Probe, sonst nichts.
//
// Mandanten: Probe, Tests und Standortgruppen gehören einem Mandanten (oder global). Rechte (für ein späteres IAM
// an einer Stelle): view = lesen, tests = Tests pflegen (schreiben), admin = Probes einrichten/löschen (Verwaltung).
import { begin, commit, rollback, transaction } from '../tx.js';
import crypto from 'node:crypto';
import dnsP from 'node:dns/promises';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { T, raw } from '../i18n.js';

export const PROBE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS probes (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL,
    description   TEXT NOT NULL DEFAULT '',
    tenant_id     INTEGER,
    location_id   INTEGER,
    token_sha256  TEXT,
    enroll_sha256 TEXT,
    enroll_exp    TEXT,
    enrolled_at   TEXT,
    last_seen     TEXT,
    last_ip       TEXT NOT NULL DEFAULT '',
    agent         TEXT NOT NULL DEFAULT '',
    hostname      TEXT NOT NULL DEFAULT '',
    health        TEXT NOT NULL DEFAULT '{}',
    position      TEXT NOT NULL DEFAULT '{}',
    position_at   TEXT,
    last_seq      INTEGER NOT NULL DEFAULT 0,
    update_req    INTEGER NOT NULL DEFAULT 0,
    disabled      INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS probes_token ON probes (token_sha256);
  CREATE TABLE IF NOT EXISTS probe_tests (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id   INTEGER,
    name        TEXT NOT NULL,
    kind        TEXT NOT NULL,
    params      TEXT NOT NULL DEFAULT '{}',
    interval_s  INTEGER NOT NULL DEFAULT 60,
    target      TEXT NOT NULL DEFAULT '{}',
    thresholds  TEXT NOT NULL DEFAULT '{}',
    enabled     INTEGER NOT NULL DEFAULT 1,
    description TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL
  );
  -- Standortgruppen (z. B. „Filialen Süd“): Sicht über mehrere Standorte
  CREATE TABLE IF NOT EXISTS probe_groups (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id    INTEGER,
    name         TEXT NOT NULL,
    location_ids TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE IF NOT EXISTS probe_results (
    probe_id INTEGER NOT NULL,
    seq      INTEGER NOT NULL,
    test_id  INTEGER NOT NULL,
    at       TEXT NOT NULL,
    ok       INTEGER NOT NULL,
    value    REAL,
    a1       REAL,
    a2       REAL,
    data     TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (probe_id, seq)
  );
  CREATE INDEX IF NOT EXISTS probe_results_test ON probe_results (test_id, probe_id, at);
  -- verdichtet je Stunde (bleibt lange): Anzahl, erfolgreich, Summe/Min/Max des Hauptwerts, Summen der Zusatzwerte
  CREATE TABLE IF NOT EXISTS probe_hourly (
    probe_id INTEGER NOT NULL,
    test_id  INTEGER NOT NULL,
    hour     TEXT NOT NULL,
    n        INTEGER NOT NULL DEFAULT 0,
    ok_n     INTEGER NOT NULL DEFAULT 0,
    v_n      INTEGER NOT NULL DEFAULT 0,
    v_sum    REAL NOT NULL DEFAULT 0,
    v_min    REAL,
    v_max    REAL,
    a1_n     INTEGER NOT NULL DEFAULT 0,
    a1_sum   REAL NOT NULL DEFAULT 0,
    a2_n     INTEGER NOT NULL DEFAULT 0,
    a2_sum   REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (probe_id, test_id, hour)
  );
  CREATE TABLE IF NOT EXISTS probe_last (
    probe_id INTEGER NOT NULL,
    test_id  INTEGER NOT NULL,
    at       TEXT NOT NULL,
    ok       INTEGER NOT NULL,
    value    REAL,
    a1       REAL,
    a2       REAL,
    data     TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (probe_id, test_id)
  );
  CREATE TABLE IF NOT EXISTS probe_health (
    probe_id INTEGER NOT NULL,
    at       TEXT NOT NULL,
    data     TEXT NOT NULL,
    PRIMARY KEY (probe_id, at)
  );
  CREATE TABLE IF NOT EXISTS probe_settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  -- Grenzwert-Profile: Warnung/Fehler, Richtung, Verlust, wie lange verletzt bis Alarm und wie lange gut bis Entwarnung
  CREATE TABLE IF NOT EXISTS probe_thresholds (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id  INTEGER,
    name       TEXT NOT NULL,
    data       TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  );
  -- Stundenwerte je einzelnem Wert (API/SNMP-Werte) für Kennzahlen und Prognose über lange Zeit
  CREATE TABLE IF NOT EXISTS probe_value_hourly (
    probe_id INTEGER NOT NULL,
    test_id  INTEGER NOT NULL,
    idx      INTEGER NOT NULL,
    hour     TEXT NOT NULL,
    n        INTEGER NOT NULL DEFAULT 0,
    sum      REAL NOT NULL DEFAULT 0,
    min      REAL,
    max      REAL,
    PRIMARY KEY (probe_id, test_id, idx, hour)
  );
  -- Alarmzustand je Probe und Test: bestätigte Stufe und ein Wechsel, der noch läuft (Alarm- bzw. Entwarn-Dauer)
  CREATE TABLE IF NOT EXISTS probe_alert_state (
    probe_id   INTEGER NOT NULL,
    test_id    INTEGER NOT NULL,
    level      TEXT NOT NULL DEFAULT 'ok',
    since      TEXT,
    cand       TEXT,
    cand_since TEXT,
    alert_id   INTEGER,
    PRIMARY KEY (probe_id, test_id)
  );
  -- Alarme: von bis, höchste Stufe, Spitzenwert
  CREATE TABLE IF NOT EXISTS probe_alerts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    probe_id   INTEGER NOT NULL,
    test_id    INTEGER NOT NULL,
    level      TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at   TEXT,
    peak       REAL,
    last_value REAL,
    message    TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS probe_alerts_open ON probe_alerts (ended_at, started_at);
  -- Eigene Diagramme: mehrere Messreihen (auch verschiedener Probes/Geräte) in einem Diagramm, mit Summen
  CREATE TABLE IF NOT EXISTS probe_charts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id  INTEGER,
    name       TEXT NOT NULL,
    data       TEXT NOT NULL DEFAULT '{}',
    sort       INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );
  -- Messprofile: welche Werte (OIDs bzw. Pfade) von einer Geräteart abgefragt werden; mitgelieferte (builtin) und eigene
  CREATE TABLE IF NOT EXISTS probe_profiles (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    builtin    TEXT,
    tenant_id  INTEGER,
    kind       TEXT NOT NULL,
    name       TEXT NOT NULL,
    data       TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS probe_profiles_builtin ON probe_profiles (builtin) WHERE builtin IS NOT NULL;
  -- Aufträge an eine Probe (Antwort holen, OIDs erkunden, Interfaces holen) – kommen mit der nächsten Meldung
  CREATE TABLE IF NOT EXISTS probe_jobs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    probe_id   INTEGER NOT NULL,
    kind       TEXT NOT NULL,
    params     TEXT NOT NULL DEFAULT '{}',
    status     TEXT NOT NULL DEFAULT 'queued',
    result     TEXT,
    error      TEXT,
    created_at TEXT NOT NULL,
    done_at    TEXT
  );
`;

export const PROBE_KINDS = ['ping', 'smoke', 'dns', 'trace', 'http', 'snmp', 'p2p', 'speed', 'api', 'ntp', 'dhcp', 'ldap', 'radius', 'smtp', 'tcp', 'ssh'];
const MIN_INTERVAL = { ping: 15, smoke: 60, dns: 15, http: 15, trace: 300, snmp: 60, p2p: 15, speed: 600, api: 15, ntp: 15, dhcp: 60, ldap: 30, radius: 30, smtp: 60, tcp: 15, ssh: 60 };
const SNMP_AUTH = ['MD5', 'SHA', 'SHA-256', 'SHA-512'];
const SNMP_PRIV = ['AES', 'DES'];
const DNS_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'PTR', 'SOA', 'SRV', 'TXT', 'CAA'];
const DEFAULTS = { public_url: '', position_url: 'https://ipinfo.io/json', sync_s: 60, retention_days: 30, raw_days: 14, daily_years: 10, timezone: '', p2p_port: 8862, auto_update: true };
const ENROLL_TTL = 24 * 3600 * 1000;
const HEALTH_EVERY = 5 * 60 * 1000;
const DEPLOY_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../deploy/probe');
const INSTALL_FILES = ['probe-install.sh', 'probe-setup.sh', 'probe-agent.py'];

const nowIso = () => new Date().toISOString();
const json = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const tKey = tid => (tid ? `t:${tid}` : 'g');
const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export function createProbes({ db, logger = console, accounting = null, acl, AccessError, fail, isUserError, secrets = null }) {
  db.exec(PROBE_SCHEMA);
  for (const [col, def] of Object.entries({ position_req: 'INTEGER NOT NULL DEFAULT 0', update_at: 'TEXT', reset_at: 'TEXT' })) {
    if (!db.prepare('PRAGMA table_info(probes)').all().some(c => c.name === col)) db.exec(`ALTER TABLE probes ADD COLUMN ${col} ${def}`);
  }
  // ausgeblendete Messungen (Messfehler/Ausreißer): bleiben gespeichert, zählen aber nirgends mit
  if (!db.prepare('PRAGMA table_info(probe_results)').all().some(c => c.name === 'excluded')) db.exec('ALTER TABLE probe_results ADD COLUMN excluded INTEGER NOT NULL DEFAULT 0');
  // store: 'all' = Einzelwerte aufbewahren, 'hourly' = nur Stundenwerte (Einzelwerte nur 2 Stunden)
  if (!db.prepare('PRAGMA table_info(probe_tests)').all().some(c => c.name === 'store')) db.exec("ALTER TABLE probe_tests ADD COLUMN store TEXT NOT NULL DEFAULT 'all'");
  // Dashboards: Kacheln (Diagramm-Vorlage je Test, festes Diagramm, Kennzahl, Zustand) – Bereich wählt man beim Ansehen
  db.exec(`CREATE TABLE IF NOT EXISTS probe_boards (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id  INTEGER,
    name       TEXT NOT NULL,
    data       TEXT NOT NULL DEFAULT '{}',
    sort       INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`);
  // Herkunft beim Anlegen: aus Vorlage („Ping Internet“) oder Kopie eines Tests – nur zur Anzeige
  if (!db.prepare('PRAGMA table_info(probe_tests)').all().some(c => c.name === 'origin')) db.exec("ALTER TABLE probe_tests ADD COLUMN origin TEXT NOT NULL DEFAULT '{}'");
  // Geräteprofile (eigene): Bündel aus Tests für eine Geräteart – Ping, SNMP mit Messprofil, API mit Messprofil
  db.exec(`CREATE TABLE IF NOT EXISTS probe_device_profiles (id INTEGER PRIMARY KEY, tenant_id INTEGER, name TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}', updated_at TEXT)`);
  // Gerätebezug: ein Test gehört höchstens zu einem Gerät der CMDB (Geräte-Test); ohne = Dienst-Test (synthetisch)
  if (!db.prepare('PRAGMA table_info(probe_tests)').all().some(c => c.name === 'device_id')) db.exec('ALTER TABLE probe_tests ADD COLUMN device_id INTEGER');

  // Schichten (DNS/HTTP): Zeiten Gateway/L3/L4 und je Schicht erreicht ja/nein (NULL = nicht gemessen)
  const addCols0 = (table, cols) => { const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name)); let added = false; for (const [c, d] of Object.entries(cols)) if (!have.has(c)) { db.exec(`ALTER TABLE ${table} ADD COLUMN ${c} ${d}`); added = true; } return added; };
  if (addCols0('probe_alerts', { metric: "TEXT NOT NULL DEFAULT ''", unit: "TEXT NOT NULL DEFAULT ''" })) {
    // bisherige Alarme: bei Verlust die höchste Verlustrate aus den Einzelwerten (soweit noch vorhanden), sonst der Messwert mit Einheit
    const U = { ping: 'ms', smoke: 'ms', dns: 'ms', http: 'ms', trace: 'ms', p2p: 'ms', speed: 'Mbit/s', snmp: '%', ntp: 'ms', dhcp: 'ms', ldap: 'ms', radius: 'ms', smtp: 'ms', tcp: 'ms', ssh: 'ms' };
    for (const a of db.prepare('SELECT a.id, a.probe_id, a.test_id, a.started_at, a.ended_at, a.peak, a.message, t.kind FROM probe_alerts a JOIN probe_tests t ON t.id = a.test_id').all()) {
      if (/^Verlust /.test(a.message || '')) {
        const pk = db.prepare('SELECT MAX(a1) AS m FROM probe_results WHERE probe_id = ? AND test_id = ? AND at >= ? AND at <= ?').get(a.probe_id, a.test_id, a.started_at, a.ended_at || new Date().toISOString())?.m;
        const m = /Verlust ([\d.]+)/.exec(a.message);
        db.prepare("UPDATE probe_alerts SET metric = 'loss', unit = '%', peak = ? WHERE id = ?").run(pk ?? (m ? Number(m[1]) : null), a.id);
      } else if (a.peak !== null && a.kind !== 'api' && a.kind !== 'trace') db.prepare("UPDATE probe_alerts SET metric = 'value', unit = ? WHERE id = ?").run(U[a.kind] || '', a.id);
      else if (a.kind === 'trace' && a.peak === 0) db.prepare('UPDATE probe_alerts SET peak = NULL WHERE id = ?').run(a.id);
    }
  }
  // Quittieren: gilt für alle Benutzer; wer, wann, Notiz
  addCols0('probe_alerts', { ack_at: 'TEXT', ack_by: "TEXT NOT NULL DEFAULT ''", ack_note: "TEXT NOT NULL DEFAULT ''", muted: 'INTEGER NOT NULL DEFAULT 0' });
  // Stummschaltungen: je Test auf einer Probe (probe_id) oder auf allen Probes (probe_id NULL);
  // levels 'warn' = nur Warnungen, 'all' = Warnungen und Fehler; bis Zeitpunkt oder bis der Test wieder in Ordnung ist
  db.exec(`CREATE TABLE IF NOT EXISTS probe_mutes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, probe_id INTEGER, test_id INTEGER NOT NULL, levels TEXT NOT NULL DEFAULT 'all',
    until TEXT, until_ok INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`);
  const addCols = (table, cols) => { const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name)); for (const [c, d] of Object.entries(cols)) if (!have.has(c)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${c} ${d}`); };
  // Bereich (z. B. Edge/Core) für die Gliederung in der Seitenleiste, Typ (z. B. LXC Proxmox, Raspberry Pi 4) – leer: vom Agent erkannt
  addCols('probes', { area: "TEXT NOT NULL DEFAULT ''", platform: "TEXT NOT NULL DEFAULT ''" });
  // Einsatzbereiche mit Reihenfolge und Beschreibung; die Probe merkt sich den Namen (probes.area)
  // Sie gehören einem Mandanten (oder sind global – nicht für autarke Mandanten); Name je Mandant eindeutig
  const AREA_SQL = "CREATE TABLE IF NOT EXISTS probe_areas (id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id INTEGER, name TEXT NOT NULL COLLATE NOCASE, description TEXT NOT NULL DEFAULT '', sort INTEGER NOT NULL DEFAULT 0)";
  db.exec(AREA_SQL);
  if (!db.prepare('PRAGMA table_info(probe_areas)').all().some(c => c.name === 'tenant_id')) {
    // ältere Version: Bereiche waren für alle gemeinsam – jeder Mandant, dessen Probes einen Bereich verwenden, bekommt ihn als eigenen
    transaction(db, () => {
      db.exec('ALTER TABLE probe_areas RENAME TO probe_areas_old');
      db.exec(AREA_SQL);
      const put = db.prepare('INSERT INTO probe_areas (tenant_id, name, description, sort) VALUES (?, ?, ?, ?)');
      for (const a of db.prepare('SELECT * FROM probe_areas_old ORDER BY sort, id').all()) {
        const users = db.prepare('SELECT DISTINCT tenant_id FROM probes WHERE lower(area) = lower(?)').all(a.name).map(r => r.tenant_id ?? null);
        for (const tid of users.length ? users : [null]) put.run(tid, a.name, a.description, a.sort);
      }
      db.exec('DROP TABLE probe_areas_old');
    });
  }
  addCols('probe_results', { g_ms: 'REAL', l3_ms: 'REAL', l4_ms: 'REAL', g_ok: 'INTEGER', l3_ok: 'INTEGER', l4_ok: 'INTEGER' });
  const HL = ['g_ms_n', 'g_ms_sum', 'l3_ms_n', 'l3_ms_sum', 'l4_ms_n', 'l4_ms_sum', 'g_n', 'g_okn', 'l3_n', 'l3_okn', 'l4_n', 'l4_okn'];
  addCols('probe_hourly', Object.fromEntries(HL.map(c => [c, c.endsWith('sum') ? 'REAL NOT NULL DEFAULT 0' : 'INTEGER NOT NULL DEFAULT 0'])));
  // Tageswerte (Ortszeit) aus den Stundenwerten – bleiben Jahre, für Monats- und Jahresansichten
  db.exec(`CREATE TABLE IF NOT EXISTS probe_daily (
    probe_id INTEGER NOT NULL, test_id INTEGER NOT NULL, day TEXT NOT NULL, start TEXT NOT NULL,
    n INTEGER NOT NULL DEFAULT 0, ok_n INTEGER NOT NULL DEFAULT 0, v_n INTEGER NOT NULL DEFAULT 0, v_sum REAL NOT NULL DEFAULT 0, v_min REAL, v_max REAL,
    a1_n INTEGER NOT NULL DEFAULT 0, a1_sum REAL NOT NULL DEFAULT 0, a2_n INTEGER NOT NULL DEFAULT 0, a2_sum REAL NOT NULL DEFAULT 0,
    ${HL.map(c => `${c} ${c.endsWith('sum') ? 'REAL' : 'INTEGER'} NOT NULL DEFAULT 0`).join(', ')},
    PRIMARY KEY (probe_id, test_id, day))`);
  addCols('probe_daily', { tz: "TEXT NOT NULL DEFAULT ''" });

  // Testpakete: mehrere Tests gemeinsam zuweisen; die Tests eines Pakets laufen dort, wohin das Paket zugewiesen ist
  db.exec(`CREATE TABLE IF NOT EXISTS probe_packages (
    id INTEGER PRIMARY KEY, tenant_id INTEGER, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', target TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT)`);
  addCols('probe_tests', { package_id: 'INTEGER' });
  // Sicht des Tests für die Gliederung „Internet / intern“: '' = automatisch aus dem Ziel, sonst internet | internal
  addCols('probe_tests', { reach: "TEXT NOT NULL DEFAULT ''" });
  // Alarme aus: der Test misst und zeichnet auf (Verlauf, Alarmliste stumm), macht das Gerät aber nicht kritisch
  addCols('probe_tests', { alarms: 'INTEGER NOT NULL DEFAULT 1' });
  // Pakete sind Container mit Verweisen: ein Test kann in mehreren Paketen stecken und läuft dort, wo er selbst
  // zugewiesen ist, und dort, wo eines seiner Pakete zugewiesen ist
  db.exec('CREATE TABLE IF NOT EXISTS probe_package_tests (package_id INTEGER NOT NULL, test_id INTEGER NOT NULL, PRIMARY KEY (package_id, test_id))');
  // Umstellung: früher gehörte ein Test (als Kopie) zu genau einem Paket und trug dessen Zuweisung. Jetzt wird daraus
  // ein Verweis; die Zuweisung kommt weiter vom Paket, deshalb keine eigene – der Test läuft genau dort, wo er lief.
  {
    const old = db.prepare('SELECT id, package_id FROM probe_tests WHERE package_id IS NOT NULL').all();
    if (old.length) {
      begin(db);
      try {
        for (const r of old) {
          db.prepare('INSERT OR IGNORE INTO probe_package_tests (package_id, test_id) VALUES (?, ?)').run(r.package_id, r.id);
          db.prepare("UPDATE probe_tests SET package_id = NULL, target = '{}' WHERE id = ?").run(r.id);
        }
        commit(db);
      } catch (err) { rollback(db); throw err; }
    }
  }

  const note = (action, detail, tid) => accounting?.note(action, detail, { scopes: [tKey(tid ?? null)] });
  const note0 = (...a) => note(...a);

  // ---------- Rechte (eine Stelle – ein späteres IAM ersetzt nur diese Funktion) ----------
  // level: 'view' lesen · 'tests' Tests pflegen · 'admin' Probes einrichten, Schlüssel, Löschen, Einstellungen
  function allowed(acc, level, tid) {
    const key = tKey(tid ?? null);
    if (level === 'view') return acl.readScope(acc, key);
    if (level === 'tests') return acl.canWrite(acc, key);
    return acl.canWrite(acc, `A:${key}`);
  }
  const need = (acc, level, tid) => { if (!allowed(acc, level, tid)) throw new AccessError(level === 'view' ? T('Keine Leserechte') : T('Keine Berechtigung')); };

  // ---------- Einstellungen ----------
  function settings() {
    const out = { ...DEFAULTS };
    for (const r of db.prepare('SELECT k, v FROM probe_settings').all()) if (r.k !== 'p2p_key') out[r.k] = json(r.v, out[r.k]);
    return out;
  }
  // gemeinsamer Schlüssel für Probe-zu-Probe-Pakete (nie im Browser, nur an die Probes)
  function p2pKey() {
    const r = db.prepare("SELECT v FROM probe_settings WHERE k = 'p2p_key'").get();
    if (r) return json(r.v, '');
    const k = crypto.randomBytes(32).toString('hex');
    db.prepare("INSERT OR REPLACE INTO probe_settings (k, v) VALUES ('p2p_key', ?)").run(JSON.stringify(k));
    return k;
  }
  function putSettings(acc, b) {
    need(acc, 'admin', null);
    const cur = settings();
    if ('public_url' in b) {
      const u = String(b.public_url || '').trim().replace(/\/+$/, '');
      if (u && !/^https?:\/\/[^\s/]+(\/\S*)?$/i.test(u)) fail(T('Adresse mit http(s):// angeben'));
      cur.public_url = u;
    }
    if ('position_url' in b) {
      const u = String(b.position_url || '').trim();
      if (u && !/^https:\/\/\S+$/i.test(u)) fail(T('Adresse mit https:// angeben'));
      cur.position_url = u;
    }
    if ('auto_update' in b) cur.auto_update = !!b.auto_update;
    if ('sync_s' in b) cur.sync_s = Math.min(900, Math.max(15, Math.round(Number(b.sync_s) || 60)));
    if ('retention_days' in b) cur.retention_days = Math.min(90, Math.max(1, Math.round(Number(b.retention_days) || 30)));
    if ('raw_days' in b) cur.raw_days = Math.min(60, Math.max(2, Math.round(Number(b.raw_days) || 14)));
    if ('daily_years' in b) cur.daily_years = Math.min(30, Math.max(1, Math.round(Number(b.daily_years) || 10)));
    if ('timezone' in b) {
      const z = String(b.timezone || '').trim();
      if (z) { try { new Intl.DateTimeFormat('en', { timeZone: z }); } catch { fail(T('Zeitzone „{0}“ unbekannt – z. B. Europe/Vienna oder America/New_York', z)); } }
      cur.timezone = z;
    }
    if ('p2p_port' in b) {
      const v = Math.round(Number(b.p2p_port) || 0);
      if (v && (v < 1024 || v > 65535)) fail(T('Port zwischen 1024 und 65535 (0 = aus)'));
      cur.p2p_port = v;
    }
    const ins = db.prepare('INSERT OR REPLACE INTO probe_settings (k, v) VALUES (?, ?)');
    for (const [k, v] of Object.entries(cur)) ins.run(k, JSON.stringify(v));
    accounting?.note('Probes: Einstellungen geändert', Object.keys(b).join(', '));
    return cur;
  }

  // ---------- Probes ----------
  const probeRow = id => db.prepare('SELECT * FROM probes WHERE id = ?').get(Number(id)) || fail(T('Probe nicht gefunden'));
  const online = p => !!p.last_seen && Date.now() - Date.parse(p.last_seen) < Math.max(3 * settings().sync_s * 1000, 180000);
  const locRow = id => (id ? db.prepare('SELECT id, name, code, tenant_id FROM locations WHERE id = ?').get(Number(id)) : null);
  // Update-Zustand: läuft (angefordert, Probe hat die neue Version noch nicht gemeldet) oder hängt (nach 10 Minuten noch alt –
  // die neue Version ist nicht angelaufen, der Probelauf hat die vorherige zurückgeholt)
  function updateState(p) {
    const old = !!(p.agent && agentInfo().version && cmpVersion(p.agent, agentInfo().version) < 0);
    const failed = json(p.health, {}).update_failed;
    if (old && failed?.version === agentInfo().version && !p.update_req) return { updating: false, update_at: null, update_stuck: false, update_failed: failed };
    const at = p.update_at || autoOffered.get(p.id)?.at || null;
    if (!old || !at) return { updating: false, update_at: null, update_stuck: false };
    const since = Date.now() - Date.parse(at);
    if (!p.update_req && since > 20 * 60000) return { updating: false, update_at: null, update_stuck: false };
    return { updating: true, update_at: at, update_stuck: since > 10 * 60000 && online(p), update_auto: !p.update_req };
  }
  const autoOffered = new Map(); // Probe → letzter automatischer Update-Versuch
  // Zeitzone des Leitstands (Einstellung, sonst die des Containers) und je Probe die ihres Standorts
  const leitstandTz = () => settings().timezone || process.env.TZ || 'Europe/Vienna';
  const probeTz = p => (p?.location_id ? db.prepare('SELECT timezone FROM locations WHERE id = ?').get(p.location_id)?.timezone : '') || leitstandTz();
  function publicProbe(p) {
    const h = json(p.health, {});
    return {
      id: p.id, name: p.name, description: p.description, tenant_id: p.tenant_id ?? null, location_id: p.location_id ?? null, area: p.area || '', platform: p.platform || '', tz: probeTz(p),
      enrolled: !!p.token_sha256, enrolled_at: p.enrolled_at, enroll_pending: !!(p.enroll_sha256 && p.enroll_exp && Date.parse(p.enroll_exp) > Date.now()),
      enroll_exp: p.enroll_exp, last_seen: p.last_seen, online: online(p), last_ip: p.last_ip, agent: p.agent, hostname: p.hostname,
      health: h, position: json(p.position, {}), position_at: p.position_at, update_req: !!p.update_req, disabled: !!p.disabled,
      agentLatest: agentInfo().version, agentOld: !!(p.agent && agentInfo().version && cmpVersion(p.agent, agentInfo().version) < 0),
      ...updateState(p)
    };
  }
  // Ältester vorhandener Messwert (Einzel- oder Stundenwert) über alle Tests – so weit lässt sich in der Zeit zurück.
  // Zehn Minuten gemerkt, die Abfrage läuft über die ganzen Tabellen.
  let dataFromCache = { at: 0, v: null };
  function dataFrom() {
    if (Date.now() - dataFromCache.at < 600000) return dataFromCache.v;
    const h = db.prepare('SELECT MIN(hour) AS m FROM probe_hourly').get()?.m;
    const r = db.prepare('SELECT MIN(at) AS m FROM probe_results').get()?.m;
    const d = db.prepare('SELECT MIN(start) AS m FROM probe_daily').get()?.m;
    const c = [h ? Date.parse(`${h}:00:00Z`) : NaN, r ? Date.parse(r) : NaN, d ? Date.parse(d) : NaN].filter(Number.isFinite);
    dataFromCache = { at: Date.now(), v: c.length ? new Date(Math.min(...c)).toISOString() : null };
    return dataFromCache.v;
  }
  function list(acc) {
    return db.prepare('SELECT * FROM probes ORDER BY lower(name)').all().filter(p => allowed(acc, 'view', p.tenant_id)).map(publicProbe);
  }
  function checkLocation(locationId, tid) {
    if (!locationId) return null;
    const l = locRow(locationId) || fail(T('Standort nicht gefunden'));
    if (l.tenant_id && l.tenant_id !== (tid ?? null)) fail(T('Der Standort gehört zu einem anderen Mandanten'));
    return l.id;
  }
  function newEnroll(id) {
    const code = crypto.randomBytes(18).toString('base64url');
    const exp = new Date(Date.now() + ENROLL_TTL).toISOString();
    db.prepare('UPDATE probes SET enroll_sha256 = ?, enroll_exp = ? WHERE id = ?').run(sha256(code), exp, id);
    return { code, expires: exp };
  }
  // Einsatzbereich: vorhandene Schreibweise übernehmen, neue Bereiche ans Ende der Reihenfolge
  // Einsatzbereich einer Probe von Mandant tid: eigener Bereich des Mandanten, sonst ein globaler (nicht bei autarken), sonst neu beim Mandanten
  const isAutarkT = tid => !!(tid && db.prepare('SELECT autark FROM tenants WHERE id = ?').get(tid)?.autark);
  const areaOf = (name, tid) => db.prepare('SELECT * FROM probe_areas WHERE name = ? AND tenant_id IS ?').get(name, tid ?? null)
    || (tid && !isAutarkT(tid) ? db.prepare('SELECT * FROM probe_areas WHERE name = ? AND tenant_id IS NULL').get(name) : null);
  function areaName(v, tid) {
    const n = String(v || '').trim().slice(0, 40);
    if (!n) return '';
    const ex = areaOf(n, tid);
    if (ex) return ex.name;
    db.prepare('INSERT INTO probe_areas (tenant_id, name, sort) VALUES (?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM probe_areas))').run(tid ?? null, n);
    return n;
  }
  // Bereiche, die Probes haben, aber (z. B. aus älteren Versionen) noch nicht in der Tabelle stehen
  function syncAreas() {
    for (const r of db.prepare("SELECT DISTINCT area, tenant_id FROM probes WHERE area != ''").all()) if (!areaOf(r.area, r.tenant_id)) areaName(r.area, r.tenant_id);
  }
  function areas(acc) {
    syncAreas();
    const vis = db.prepare('SELECT tenant_id, area FROM probes').all().filter(p => allowed(acc, 'view', p.tenant_id));
    return db.prepare('SELECT * FROM probe_areas ORDER BY sort, lower(name)').all().filter(a => allowed(acc, 'view', a.tenant_id ?? null)).map(a => ({
      id: a.id, tenant_id: a.tenant_id ?? null, name: a.name, description: a.description, sort: a.sort,
      probes: vis.filter(p => (p.area || '').toLowerCase() === a.name.toLowerCase() && areaOf(p.area, p.tenant_id)?.id === a.id).length }));
  }
  // verschachtelbar: läuft die Aktion schon in einer Transaktion (Journal für Rückgängig/Protokoll), läuft sie darin mit
  const inTx = fn => transaction(db, fn);
  // Probes, die einen Bereich verwenden (gleicher Name, Bereich passt zu ihrem Mandanten)
  const probesOfArea = a => db.prepare('SELECT id, area, tenant_id FROM probes WHERE lower(area) = lower(?)').all(a.name).filter(p => areaOf(p.area, p.tenant_id)?.id === a.id);
  const areaById = (acc, id) => {
    const a = db.prepare('SELECT * FROM probe_areas WHERE id = ?').get(Number(id));
    if (!a || !allowed(acc, 'view', a.tenant_id ?? null)) fail(T('Einsatzbereich nicht gefunden'));
    need(acc, 'admin', a.tenant_id ?? null);
    return a;
  };
  function saveArea(acc, id, b) {
    const cur = id ? areaById(acc, id) : null;
    const tid = cur ? cur.tenant_id ?? null : b.tenant_id ? Number(b.tenant_id) : acc.view || null;
    if (!cur) need(acc, 'admin', tid);
    const name = 'name' in b || !cur ? String(b.name || '').trim().slice(0, 40) || fail(T('Name fehlt')) : cur.name;
    const dup = db.prepare('SELECT id FROM probe_areas WHERE name = ? AND tenant_id IS ?').get(name, tid);
    if (dup && dup.id !== cur?.id) fail(T('Einen Einsatzbereich mit diesem Namen gibt es schon'));
    const desc = 'description' in b ? String(b.description || '').slice(0, 200) : cur?.description || '';
    inTx(() => {
      if (cur) {
        const users = probesOfArea(cur);
        db.prepare('UPDATE probe_areas SET name = ?, description = ? WHERE id = ?').run(name, desc, cur.id);
        // umbenannt: alle Probes des Bereichs ziehen mit
        if (name !== cur.name) for (const p of users) db.prepare('UPDATE probes SET area = ? WHERE id = ?').run(name, p.id);
      } else db.prepare('INSERT INTO probe_areas (tenant_id, name, description, sort) VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM probe_areas))').run(tid, name, desc);
    });
    note(cur ? 'Einsatzbereich geändert' : 'Einsatzbereich angelegt', name, null);
    return areas(acc);
  }
  function removeArea(acc, id) {
    const a = areaById(acc, id);
    inTx(() => {
      const users = probesOfArea(a);
      db.prepare('DELETE FROM probe_areas WHERE id = ?').run(a.id);
      for (const p of users) db.prepare("UPDATE probes SET area = '' WHERE id = ?").run(p.id);
    });
    note('Einsatzbereich gelöscht', a.name, null);
    return areas(acc);
  }
  function orderAreas(acc, ids) {
    const list = (Array.isArray(ids) ? ids : []).map(id => areaById(acc, id));
    const up = db.prepare('UPDATE probe_areas SET sort = ? WHERE id = ?');
    inTx(() => list.forEach((a, i) => up.run(i + 1, a.id)));
    return areas(acc);
  }
  // mehrere Probes auf einmal: Einsatzbereich und/oder Typ
  function bulkProbes(acc, b) {
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Boolean))];
    if (!ids.length) fail(T('Keine Probe gewählt'));
    const patch = {};
    if ('area' in b) patch.area = b.area;
    if ('platform' in b) patch.platform = b.platform;
    for (const id of ids) update(acc, id, patch);
    return { ok: true, changed: ids.length };
  }
  function create(acc, b) {
    const tid = b.tenant_id ? Number(b.tenant_id) : null;
    need(acc, 'admin', tid);
    const name = String(b.name || '').trim().slice(0, 80) || fail(T('Name fehlt'));
    if (db.prepare('SELECT 1 FROM probes WHERE lower(name) = lower(?)').get(name)) fail(T('Eine Probe mit diesem Namen gibt es schon'));
    const loc = checkLocation(b.location_id, tid);
    const r = db.prepare('INSERT INTO probes (name, description, tenant_id, location_id, area, platform, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(name, String(b.description || '').slice(0, 500), tid, loc, areaName(b.area, tid), String(b.platform || '').trim().slice(0, 60), nowIso());
    const id = Number(r.lastInsertRowid);
    note('Probe angelegt', name, tid);
    const enroll = newEnroll(id);
    return { probe: publicProbe(probeRow(id)), enroll };
  }
  function update(acc, id, b) {
    const p = probeRow(id);
    need(acc, 'admin', p.tenant_id);
    const tid = 'tenant_id' in b ? (b.tenant_id ? Number(b.tenant_id) : null) : p.tenant_id;
    if (tid !== p.tenant_id) need(acc, 'admin', tid);
    const name = 'name' in b ? (String(b.name || '').trim().slice(0, 80) || fail(T('Name fehlt'))) : p.name;
    if (db.prepare('SELECT 1 FROM probes WHERE lower(name) = lower(?) AND id != ?').get(name, p.id)) fail(T('Eine Probe mit diesem Namen gibt es schon'));
    const loc = 'location_id' in b ? checkLocation(b.location_id, tid) : p.location_id;
    db.prepare('UPDATE probes SET name = ?, description = ?, tenant_id = ?, location_id = ?, disabled = ?, area = ?, platform = ? WHERE id = ?')
      .run(name, 'description' in b ? String(b.description || '').slice(0, 500) : p.description, tid, loc, 'disabled' in b ? (b.disabled ? 1 : 0) : p.disabled,
        'area' in b || tid !== p.tenant_id ? areaName('area' in b ? b.area : p.area, tid) : p.area || '', 'platform' in b ? String(b.platform || '').trim().slice(0, 60) : p.platform || '', p.id);
    note('Probe geändert', name, tid);
    return publicProbe(probeRow(p.id));
  }
  function remove(acc, id) {
    const p = probeRow(id);
    need(acc, 'admin', p.tenant_id);
    for (const t of ['probe_results', 'probe_hourly', 'probe_daily', 'probe_last', 'probe_health']) db.prepare(`DELETE FROM ${t} WHERE probe_id = ?`).run(p.id);
    db.prepare('DELETE FROM probes WHERE id = ?').run(p.id);
    note('Probe gelöscht', p.name, p.tenant_id);
    return { ok: true };
  }
  // ---------- ASN und Anbieter je IP (für Traceroute-Hops) ----------
  // Über den DNS-Dienst von Team Cymru: <IP rückwärts>.origin.asn.cymru.com → „ASN | Netz | Land | RIR | Datum“,
  // AS<n>.asn.cymru.com → Name. Ergebnis eine Woche aufheben; private Netze ohne Abfrage.
  db.exec('CREATE TABLE IF NOT EXISTS probe_asn (ip TEXT PRIMARY KEY, asn INTEGER, prefix TEXT, cc TEXT, name TEXT, kind TEXT, at TEXT NOT NULL)');
  const asnNames = new Map();
  function privKind(ip) {
    if (net.isIPv4(ip)) {
      const [a, b] = ip.split('.').map(Number);
      if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'private';
      if (a === 100 && b >= 64 && b <= 127) return 'cgnat';
      if (a === 127 || (a === 169 && b === 254)) return 'local';
      if ((a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19 || b === 51)) || (a === 203 && b === 0) || a >= 224) return 'reserved';
      return null;
    }
    const x = ip.toLowerCase();
    if (x === '::1' || x.startsWith('fe80')) return 'local';
    if (x.startsWith('fc') || x.startsWith('fd')) return 'private';
    if (x.startsWith('2001:db8')) return 'reserved';
    return null;
  }
  function revName(ip) {
    if (net.isIPv4(ip)) return `${ip.split('.').reverse().join('.')}.origin.asn.cymru.com`;
    // IPv6: alle 32 Halbbytes rückwärts
    const parts = ip.split('::');
    const head = parts[0] ? parts[0].split(':') : [];
    const tail = parts[1] ? parts[1].split(':') : [];
    const full = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail].map(g => g.padStart(4, '0')).join('');
    return `${full.split('').reverse().join('.')}.origin6.asn.cymru.com`;
  }
  // Netzplan: Adresse (Hostname) und das kleinste Netz, das sie enthält – nur aus Bereichen, die der Benutzer sehen darf
  function keyOfIp(ip) {
    if (net.isIPv4(ip)) return ip.split('.').map(x => Number(x).toString(16).padStart(2, '0')).join('').padStart(32, '0');
    const parts = ip.split('::');
    const head = parts[0] ? parts[0].split(':') : [];
    const tail = parts[1] ? parts[1].split(':') : [];
    return [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail].map(g => g.padStart(4, '0')).join('').toLowerCase();
  }
  function ipamOf(acc, ip) {
    const fam = net.isIPv4(ip) ? 4 : 6;
    const k = keyOfIp(ip);
    const vis = (tenant, spaceTenant) => allowed(acc, 'view', tenant ?? spaceTenant ?? null);
    const a = db.prepare(`SELECT a.hostname, a.description, a.dns_name, s.name AS space, s.tenant_id AS st FROM addresses a JOIN spaces s ON s.id = a.space_id
      WHERE a.family = ? AND a.skey = ? AND s.is_template = 0 ORDER BY (a.hostname = ''), s.sort, s.id`).all(fam, k).find(r => vis(null, r.st));
    const n = db.prepare(`SELECT n.network, n.prefix, n.name, n.vlan_id, n.tenant_id AS nt, s.name AS space, s.tenant_id AS st FROM nets n JOIN spaces s ON s.id = n.space_id
      WHERE n.family = ? AND n.skey <= ? AND n.ekey >= ? AND n.prefix >= ? AND s.is_template = 0 ORDER BY n.prefix DESC, s.sort, s.id LIMIT 20`).all(fam, k, k, fam === 4 ? 8 : 16).find(r => vis(r.nt, r.st));
    if (!a && !n) return null;
    return { host: a ? a.hostname || a.dns_name || a.description || '' : '', net: n ? `${n.network}/${n.prefix}` : '', net_name: n?.name || '', vlan: n?.vlan_id ?? null, space: (a || n).space };
  }
  const withTimeout = (pr, ms) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
  async function asnOf(acc, ipsRaw) {
    // nur öffentliche Angaben zu IPs, die angemeldete Benutzer ohnehin im Traceroute sehen
    if (!acc) fail(T('Anmeldung erforderlich'));
    const ips = [...new Set(String(ipsRaw || '').split(',').map(x => x.trim()).filter(x => net.isIP(x)))].slice(0, 64);
    const out = {};
    const week = new Date(Date.now() - 7 * 86400000).toISOString();
    const todo = [];
    for (const ip of ips) {
      const pk = privKind(ip);
      const ipam = ipamOf(acc, ip);
      if (pk) { out[ip] = { kind: pk, ...(ipam ? { ipam } : {}) }; continue; }
      const c = db.prepare('SELECT * FROM probe_asn WHERE ip = ? AND at > ?').get(ip, week);
      if (c) out[ip] = { asn: c.asn, prefix: c.prefix, cc: c.cc, name: c.name, kind: c.kind || null, ...(ipam ? { ipam } : {}) };
      else { todo.push(ip); if (ipam) out[ip] = { ipam }; }
    }
    await Promise.all(todo.map(async ip => {
      let r = { asn: null, prefix: '', cc: '', name: '', kind: 'unknown' };
      try {
        const txt = (await withTimeout(dnsP.resolveTxt(revName(ip)), 3000)).map(a => a.join(''))[0] || '';
        const [asn, prefix, cc] = txt.split('|').map(x => x.trim());
        const n = Number(String(asn).split(' ')[0]);
        if (n) {
          r = { asn: n, prefix: prefix || '', cc: cc || '', name: '', kind: null };
          if (!asnNames.has(n)) {
            try {
              const t2 = (await withTimeout(dnsP.resolveTxt(`AS${n}.asn.cymru.com`), 3000)).map(a => a.join(''))[0] || '';
              asnNames.set(n, (t2.split('|')[4] || '').trim());
            } catch { asnNames.set(n, ''); }
          }
          r.name = asnNames.get(n) || '';
        }
      } catch { r.kind = 'unknown'; }
      // nur echte Antworten aufheben; „nicht gefunden“ nach einer Stunde noch einmal versuchen
      db.prepare('INSERT OR REPLACE INTO probe_asn (ip, asn, prefix, cc, name, kind, at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(ip, r.asn, r.prefix, r.cc, r.name, r.kind,
        r.asn ? nowIso() : new Date(Date.now() - 7 * 86400000 + 3600000).toISOString());
      out[ip] = { ...r, ...(out[ip]?.ipam ? { ipam: out[ip].ipam } : {}) };
    }));
    return { ips: out };
  }
  // ---------- Messfehler und Ausreißer ausblenden ----------
  // Stundenwerte einer Stunde neu bilden: aus den Einzelwerten, wenn sie für die ganze Stunde noch da sind, sonst nur
  // die Änderung (Anzahl und Summen; Minimum/Maximum bleiben dann, wie sie waren)
  function rebuildHour(pid, tid, hour, delta) {
    const a = `${hour}:00:00.000Z`;
    const b = new Date(Date.parse(a) + 3600000).toISOString();
    const first = db.prepare('SELECT MIN(at) AS at FROM probe_results WHERE probe_id = ? AND test_id = ?').get(pid, tid).at;
    const t = testRow(tid);
    const complete = first && first <= a && t.store !== 'hourly';
    if (complete) {
      const r = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(ok), 0) AS ok_n, COUNT(value) AS v_n, COALESCE(SUM(value), 0) AS v_sum, MIN(value) AS v_min, MAX(value) AS v_max,
        COUNT(a1) AS a1_n, COALESCE(SUM(a1), 0) AS a1_sum, COUNT(a2) AS a2_n, COALESCE(SUM(a2), 0) AS a2_sum,
        COUNT(g_ms) AS g_ms_n, COALESCE(SUM(g_ms), 0) AS g_ms_sum, COUNT(l3_ms) AS l3_ms_n, COALESCE(SUM(l3_ms), 0) AS l3_ms_sum, COUNT(l4_ms) AS l4_ms_n, COALESCE(SUM(l4_ms), 0) AS l4_ms_sum,
        COUNT(g_ok) AS g_n, COALESCE(SUM(g_ok), 0) AS g_okn, COUNT(l3_ok) AS l3_n, COALESCE(SUM(l3_ok), 0) AS l3_okn, COUNT(l4_ok) AS l4_n, COALESCE(SUM(l4_ok), 0) AS l4_okn
        FROM probe_results WHERE probe_id = ? AND test_id = ? AND excluded = 0 AND at >= ? AND at < ?`).get(pid, tid, a, b);
      if (!r.n) { db.prepare('DELETE FROM probe_hourly WHERE probe_id = ? AND test_id = ? AND hour = ?').run(pid, tid, hour); return; }
      const cols = ['n', 'ok_n', 'v_n', 'v_sum', 'v_min', 'v_max', 'a1_n', 'a1_sum', 'a2_n', 'a2_sum', ...HL];
      db.prepare(`INSERT OR REPLACE INTO probe_hourly (probe_id, test_id, hour, ${cols.join(', ')}) VALUES (?, ?, ?, ${cols.map(() => '?').join(', ')})`).run(pid, tid, hour, ...cols.map(c => r[c]));
      return;
    }
    if (!delta) return;
    // Anzahlen nie unter 0; Summen können negativ sein (z. B. Zeitabweichung bei NTP)
    const sets = Object.keys(delta).map(c => (c === 'n' || c.endsWith('_n') ? `${c} = MAX(0, ${c} + ?)` : `${c} = ${c} + ?`)).join(', ');
    db.prepare(`UPDATE probe_hourly SET ${sets} WHERE probe_id = ? AND test_id = ? AND hour = ?`).run(...Object.values(delta), pid, tid, hour);
  }
  // Messungen im Zeitraum [from, to) aus- oder wieder einblenden
  function setExcluded(acc, probeId, testId, b) {
    const p = probeRow(probeId);
    need(acc, 'tests', p.tenant_id);
    const t = testRow(testId);
    const exclude = b.exclude !== false;
    const ats = Array.isArray(b.ats) ? b.ats.map(String).filter(x => Number.isFinite(Date.parse(x))).slice(0, 2000) : null;
    const f = Date.parse(b.from || '');
    const e = Date.parse(b.to || '');
    if (!ats && !(Number.isFinite(f) && Number.isFinite(e) && f < e)) fail(T('Zeitraum oder Messungen angeben'));
    const rows = ats
      ? ats.flatMap(at => db.prepare('SELECT * FROM probe_results WHERE probe_id = ? AND test_id = ? AND (at = ? OR at = ?) AND excluded = ?').all(p.id, t.id, at, new Date(Date.parse(at)).toISOString(), exclude ? 0 : 1))
      : db.prepare('SELECT * FROM probe_results WHERE probe_id = ? AND test_id = ? AND at >= ? AND at < ? AND excluded = ?').all(p.id, t.id, new Date(f).toISOString(), new Date(e).toISOString(), exclude ? 0 : 1);
    if (!rows.length) return { changed: 0 };
    const hours = new Map();
    begin(db);
    try {
      const sg = exclude ? -1 : 1;
      const inc = (m, k, v) => { m[k] = (m[k] || 0) + v; };
      for (const r of rows) {
        db.prepare('UPDATE probe_results SET excluded = ? WHERE probe_id = ? AND seq = ?').run(exclude ? 1 : 0, r.probe_id, r.seq);
        const hr = r.at.slice(0, 13);
        const d = hours.get(hr) || hours.set(hr, {}).get(hr);
        inc(d, 'n', sg); inc(d, 'ok_n', sg * r.ok);
        if (r.value !== null) { inc(d, 'v_n', sg); inc(d, 'v_sum', sg * r.value); }
        if (r.a1 !== null) { inc(d, 'a1_n', sg); inc(d, 'a1_sum', sg * r.a1); }
        if (r.a2 !== null) { inc(d, 'a2_n', sg); inc(d, 'a2_sum', sg * r.a2); }
      }
      for (const [hr, d] of hours) rebuildHour(p.id, t.id, hr, d);
      commit(db);
    } catch (err) { rollback(db); throw err; }
    // betroffene Tage in den Tageswerten neu rechnen
    rollupDaily(Math.min(...[...hours.keys()].map(hr => Date.parse(`${hr}:00:00Z`))), p.id, t.id);
    rollCache.clear(); volCache.clear();
    dirty = true;
    note(exclude ? 'Probe: Messungen ausgeblendet' : 'Probe: Messungen wieder eingeblendet', `${p.name} · ${t.name}: ${rows.length}`, p.tenant_id);
    return { changed: rows.length };
  }
  // Vorschläge (deutlich über bzw. unter dem Üblichen) und bisher ausgeblendete Messungen im Zeitraum
  function outliers(acc, probeId, testId, hours, from, to) {
    const p = probeRow(probeId);
    need(acc, 'view', p.tenant_id);
    const t = testRow(testId);
    const W = winOf(hours, from, to);
    const a = new Date(W.from).toISOString();
    const b = new Date(W.to).toISOString();
    const rows = db.prepare('SELECT at, value FROM probe_results WHERE probe_id = ? AND test_id = ? AND ok = 1 AND value IS NOT NULL AND excluded = 0 AND at >= ? AND at <= ? ORDER BY at').all(p.id, t.id, a, b);
    const hidden = db.prepare('SELECT at, value, ok FROM probe_results WHERE probe_id = ? AND test_id = ? AND excluded = 1 AND at >= ? AND at <= ? ORDER BY at').all(p.id, t.id, a, b);
    const vals = rows.map(r => r.value).sort((x, y) => x - y);
    const med = vals.length ? vals[Math.floor(vals.length / 2)] : null;
    let suggest = [];
    if (vals.length >= 10) {
      const dev = vals.map(v => Math.abs(v - med)).sort((x, y) => x - y);
      const sigma = Math.max(dev[Math.floor(dev.length / 2)] * 1.4826, Math.abs(med) * 0.05, 1e-6);
      const below = effTh(t).dir === 'below';
      // robust: mehr als 8-fache Streuung vom Median weg und dazu deutlich (doppelt bzw. ein Drittel) anders
      suggest = rows.filter(r => (below ? med - r.value > 8 * sigma && r.value < med / 3 : r.value - med > 8 * sigma && r.value > med * 2))
        .map(r => ({ at: r.at, value: r.value, x: med ? r.value / med : null })).slice(0, 200);
    }
    return { median: med, n: rows.length, suggest, hidden: hidden.slice(-500), ...winOut(W) };
  }
  // Messwerte zurücksetzen: alles Gemessene dieser Probe im Leitstand löschen (Einzel- und Stundenwerte, letzter Stand,
  // Zustand, Alarme, Baselines, Aufträge). Tests, Grenzwerte und Einrichtung bleiben. Die Probe verwirft beim nächsten
  // Melden ihren Puffer bis zu diesem Zeitpunkt, ältere Werte, die trotzdem noch kommen, nimmt der Leitstand nicht mehr an.
  function resetStats(acc, id) {
    const p = probeRow(id);
    need(acc, 'admin', p.tenant_id);
    const at = nowIso();
    const n = db.prepare('SELECT COUNT(*) AS n FROM probe_results WHERE probe_id = ?').get(p.id).n;
    begin(db);
    try {
      for (const tb of ['probe_results', 'probe_hourly', 'probe_daily', 'probe_last', 'probe_health', 'probe_value_hourly', 'probe_alert_state', 'probe_alerts', 'probe_baselines', 'probe_jobs']) db.prepare(`DELETE FROM ${tb} WHERE probe_id = ?`).run(p.id);
      db.prepare('UPDATE probes SET reset_at = ? WHERE id = ?').run(at, p.id);
      commit(db);
    } catch (err) { rollback(db); throw err; }
    rollCache.clear(); volCache.clear();
    dirty = true;
    note('Probe: Messwerte zurückgesetzt', `${p.name}: ${n} Einzelwerte gelöscht`, p.tenant_id);
    return { ok: true, deleted: n, reset_at: at };
  }
  // Neu einrichten: neuer Einmalcode; der alte Schlüssel gilt bis zur neuen Einrichtung weiter (oder sofort nicht mehr)
  function reEnroll(acc, id, { revoke = false } = {}) {
    const p = probeRow(id);
    need(acc, 'admin', p.tenant_id);
    if (revoke) db.prepare('UPDATE probes SET token_sha256 = NULL WHERE id = ?').run(p.id);
    note(revoke ? 'Probe: Schlüssel gesperrt, neu einrichten' : 'Probe: neuer Einrichtungscode', p.name, p.tenant_id);
    return newEnroll(p.id);
  }
  function requestPosition(acc, id) {
    const p = probeRow(id);
    need(acc, 'view', p.tenant_id);
    db.prepare('UPDATE probes SET position_req = 1 WHERE id = ?').run(p.id);
    return { ok: true };
  }
  function requestUpdate(acc, id) {
    const p = probeRow(id);
    need(acc, 'admin', p.tenant_id);
    db.prepare('UPDATE probes SET update_req = 1, update_at = ? WHERE id = ?').run(nowIso(), p.id);
    note('Probe: Agent-Update angefordert', p.name, p.tenant_id);
    return { ok: true };
  }

  // ---------- Standortgruppen ----------
  const groupRow = id => db.prepare('SELECT * FROM probe_groups WHERE id = ?').get(Number(id)) || fail(T('Gruppe nicht gefunden'));
  const pubGroup = g => ({ id: g.id, name: g.name, tenant_id: g.tenant_id ?? null, location_ids: json(g.location_ids, []) });
  const groups = acc => db.prepare('SELECT * FROM probe_groups ORDER BY lower(name)').all().filter(g => allowed(acc, 'view', g.tenant_id)).map(pubGroup);
  function saveGroup(acc, id, b) {
    const cur = id ? groupRow(id) : null;
    const tid = 'tenant_id' in b ? (b.tenant_id ? Number(b.tenant_id) : null) : cur?.tenant_id ?? null;
    if (cur) need(acc, 'tests', cur.tenant_id);
    need(acc, 'tests', tid);
    const name = String(b.name ?? cur?.name ?? '').trim().slice(0, 80) || fail(T('Name fehlt'));
    const locs = [...new Set((b.location_ids ?? json(cur?.location_ids, [])).map(Number).filter(Boolean))].map(l => checkLocation(l, tid));
    if (cur) db.prepare('UPDATE probe_groups SET name = ?, tenant_id = ?, location_ids = ? WHERE id = ?').run(name, tid, JSON.stringify(locs), cur.id);
    else id = Number(db.prepare('INSERT INTO probe_groups (name, tenant_id, location_ids) VALUES (?, ?, ?)').run(name, tid, JSON.stringify(locs)).lastInsertRowid);
    return pubGroup(groupRow(id));
  }
  function removeGroup(acc, id) {
    const g = groupRow(id);
    need(acc, 'tests', g.tenant_id);
    db.prepare('DELETE FROM probe_groups WHERE id = ?').run(g.id);
    return { ok: true };
  }

  // ---------- Tests ----------
  const testRow = id => db.prepare('SELECT * FROM probe_tests WHERE id = ?').get(Number(id)) || fail(T('Test nicht gefunden'));
  const pubTest = t => ({
    id: t.id, tenant_id: t.tenant_id ?? null, name: t.name, kind: t.kind, params: maskParams(t.kind, json(t.params, {})), interval: t.interval_s,
    target: json(t.target, {}), thresholds: json(t.thresholds, {}), effective: effTh(t), enabled: !!t.enabled, description: t.description, updated_at: t.updated_at, store: t.store || 'all',
    packages: pkgsOf(t.id), origin: json(t.origin, {}), device_id: t.device_id ?? null, reach: t.reach || '', alarms: t.alarms !== 0
  });
  const tests = acc => db.prepare('SELECT * FROM probe_tests ORDER BY kind, lower(name)').all().filter(t => allowed(acc, 'view', t.tenant_id)).map(pubTest);
  // Platzhalter, die jede Probe selbst füllt: ihr Gateway und ihre DNS-Server (für Testpakete an vielen Standorten)
  const PH = /^\{(gateway|dns1|dns2)\}$/;
  const hostOk = v => PH.test(v) || (/^[A-Za-z0-9.:_\-[\]]{1,253}$/.test(v) && !v.startsWith('-'));
  const ipOk = v => PH.test(v) || (/^[\d.]+$/.test(v) ? v.split('.').length === 4 && v.split('.').every(x => Number(x) <= 255) : /^[0-9a-f:]+$/i.test(v) && v.includes(':'));
  const enc = v => (secrets ? secrets.encrypt(String(v)) : String(v));
  const dec = v => { try { return secrets ? secrets.decrypt(v) : v; } catch { return ''; } };
  function cleanParams(kind, p, cur = {}) {
    p = p || {};
    if (kind === 'ping') {
      const target = String(p.target || '').trim();
      if (!hostOk(target)) fail(T('Ziel: IP-Adresse oder Name'));
      return { target, count: Math.min(50, Math.max(1, Math.round(Number(p.count) || 10))), interval: Math.min(5, Math.max(0.2, Number(p.interval) || 0.5)), size: Math.min(1472, Math.max(16, Math.round(Number(p.size) || 56))), family: ['4', '6'].includes(String(p.family)) ? String(p.family) : '' };
    }
    // Smoke-Ping: viele Pings je Messung (Standard 20 im Abstand von 1 s) – höchstens 4 Minuten je Messung
    if (kind === 'smoke') {
      const target = String(p.target || '').trim();
      if (!hostOk(target)) fail(T('Ziel: IP-Adresse oder Name'));
      const count = Math.min(100, Math.max(5, Math.round(Number(p.count) || 20)));
      const interval = Math.min(5, Math.max(0.2, Number(p.interval) || 1));
      if (count * interval > 240) fail(T('Smoke-Ping: Pakete × Abstand höchstens 240 Sekunden'));
      return { target, count, interval, size: Math.min(1472, Math.max(16, Math.round(Number(p.size) || 56))), family: ['4', '6'].includes(String(p.family)) ? String(p.family) : '' };
    }
    if (kind === 'dns') {
      const name = String(p.name || '').trim().replace(/\.$/, '');
      if (!/^[A-Za-z0-9_.-]{1,253}$/.test(name) || !name.includes('.')) fail(T('Name: vollständiger DNS-Name, z. B. example.com'));
      const server = String(p.server || '').split(/[\s,;]+/).filter(Boolean);
      for (const s of server) if (!ipOk(s)) fail(T('DNS-Server: „{0}“ ist keine IP-Adresse', raw(s)));
      const type = DNS_TYPES.includes(String(p.type || 'A').toUpperCase()) ? String(p.type || 'A').toUpperCase() : fail(T('Typ nicht unterstützt'));
      const port = Math.round(Number(p.port) || 53);
      if (port < 1 || port > 65535) fail(T('Port zwischen 1 und 65535'));
      return { name, server: server.slice(0, 1).join(''), port, type, uncached: !!p.uncached, tcp: !!p.tcp, timeout: Math.min(10, Math.max(1, Number(p.timeout) || 3)), expect: String(p.expect || '').trim().slice(0, 200), layers: p.layers !== false };
    }
    if (kind === 'trace') {
      const target = String(p.target || '').trim();
      if (!hostOk(target)) fail(T('Ziel: IP-Adresse oder Name'));
      return { target, max_hops: Math.min(64, Math.max(1, Math.round(Number(p.max_hops) || 30))), count: Math.min(10, Math.max(1, Math.round(Number(p.count) || 3))) };
    }
    if (kind === 'http') {
      const url = String(p.url || '').trim();
      if (!/^https?:\/\/[^\s/]+(\/\S*)?$/i.test(url)) fail(T('Adresse mit http(s):// angeben'));
      const st = String(p.expect_status || '').trim();
      if (st && !/^\d{3}(\s*,\s*\d{3})*$/.test(st)) fail(T('Erwarteter Status: z. B. 200 oder 200, 301'));
      return { url, method: p.method === 'HEAD' ? 'HEAD' : 'GET', timeout: Math.min(60, Math.max(1, Number(p.timeout) || 10)), expect_status: st, contains: String(p.contains || '').slice(0, 200), follow: p.follow !== false, verify_tls: p.verify_tls !== false, layers: p.layers !== false };
    }
    if (kind === 'snmp') {
      const host = String(p.host || '').trim();
      if (!hostOk(host)) fail(T('Gerät: IP-Adresse oder Name'));
      const version = String(p.version) === '3' ? '3' : '2c';
      const out = { host, port: Math.min(65535, Math.max(1, Math.round(Number(p.port) || 161))), version, timeout: Math.min(10, Math.max(1, Number(p.timeout) || 3)),
        interfaces: String(p.interfaces || '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 64).join(', '),
        no_interfaces: !!p.no_interfaces, values: cleanValues(p.values, 'snmp'), profile_id: profileRef(p.profile_id, 'snmp'), if_labels: cleanIfLabels(p.if_labels), if_bw: cleanIfBw(p.if_bw) };
      // Zugangsdaten verschlüsselt; leer beim Ändern = bisherigen Wert behalten
      const keep = (k, v) => (v ? enc(v) : cur[`${k}_enc`] || '');
      const clean = v => String(v || '').replace(/[\r\n]/g, '').slice(0, 200);
      if (version === '2c') {
        out.community_enc = keep('community', clean(p.community));
        if (!out.community_enc) fail(T('Community angeben'));
      } else {
        out.user = clean(p.user).trim() || fail(T('Benutzer angeben'));
        out.auth_proto = SNMP_AUTH.includes(p.auth_proto) ? p.auth_proto : 'SHA';
        out.priv_proto = SNMP_PRIV.includes(p.priv_proto) ? p.priv_proto : 'AES';
        out.auth_pass_enc = keep('auth_pass', clean(p.auth_pass));
        out.priv_pass_enc = keep('priv_pass', clean(p.priv_pass));
        if (out.priv_pass_enc && !out.auth_pass_enc) fail(T('Verschlüsselung braucht auch ein Kennwort für die Anmeldung'));
        for (const [k, v] of [['auth_pass', p.auth_pass], ['priv_pass', p.priv_pass]]) if (v && String(v).length < 8) fail(T('{0}: mindestens 8 Zeichen', k === 'auth_pass' ? T('Anmelde-Kennwort') : T('Verschlüsselungs-Kennwort')));
      }
      return out;
    }
    if (kind === 'p2p') {
      const peer = Math.round(Number(p.peer_id)) || fail(T('Gegenstelle wählen'));
      probeRow(peer);
      const via = ['internal', 'public', 'address'].includes(p.via) ? p.via : 'internal';
      const address = String(p.address || '').trim();
      if (via === 'address' && !hostOk(address)) fail(T('Adresse der Gegenstelle: IP-Adresse oder Name'));
      return { peer_id: peer, via, address: via === 'address' ? address : '', port: Math.round(Number(p.port) || 0) || null,
        count: Math.min(100, Math.max(1, Math.round(Number(p.count) || 20))), interval: Math.min(2, Math.max(0.05, Number(p.interval) || 0.2)), size: Math.min(1400, Math.max(48, Math.round(Number(p.size) || 64))) };
    }
    if (kind === 'speed') {
      const url = v => { const u = String(v || '').trim(); if (u && !/^https?:\/\/\S+$/i.test(u)) fail(T('Adresse mit http(s):// angeben')); return u; };
      return { down_mb: Math.min(200, Math.max(1, Number(p.down_mb) || 25)), up_mb: Math.min(100, Math.max(0, Number(p.up_mb ?? 10) || 0)), down_url: url(p.down_url), up_url: url(p.up_url) };
    }
    if (kind === 'api') {
      const url = String(p.url || '').trim();
      if (!/^https?:\/\/[^\s/]+(\/\S*)?$/i.test(url)) fail(T('Adresse mit http(s):// angeben'));
      const st = String(p.expect_status || '').trim();
      if (st && !/^\d{3}(\s*,\s*\d{3})*$/.test(st)) fail(T('Erwarteter Status: z. B. 200 oder 200, 301'));
      const auth = ['none', 'header', 'bearer', 'basic', 'query'].includes(p.auth) ? p.auth : 'none';
      const clean = v => String(v || '').replace(/[\r\n]/g, '').slice(0, 500);
      const headers = (Array.isArray(p.headers) ? p.headers : []).map(x => ({ name: String(x?.name || '').trim(), value: clean(x?.value) }))
        .filter(x => x.name).slice(0, 10);
      for (const x of headers) if (!/^[A-Za-z0-9-]{1,64}$/.test(x.name)) fail(T('Kopfzeile „{0}“: nur Buchstaben, Ziffern und -', raw(x.name)));
      const authName = String(p.auth_name || '').trim();
      if ((auth === 'header' || auth === 'query') && !/^[A-Za-z0-9_.-]{1,64}$/.test(authName)) fail(T('Name für den Schlüssel angeben (z. B. X-API-Key)'));
      const out = { url, method: ['GET', 'POST', 'PUT'].includes(p.method) ? p.method : 'GET', auth, auth_name: authName, auth_prefix: clean(p.auth_prefix).slice(0, 40), user: clean(p.user), headers,
        body: String(p.body || '').slice(0, 4000), format: ['auto', 'json', 'xml', 'text'].includes(p.format) ? p.format : 'auto',
        verify_tls: p.verify_tls !== false, timeout: Math.min(60, Math.max(1, Number(p.timeout) || 10)), expect_status: st,
        values: cleanValues(p.values, 'api'), profile_id: profileRef(p.profile_id, 'api') };
      out.secret_enc = auth === 'none' ? '' : p.secret ? enc(clean(p.secret)) : cur.secret_enc || '';
      if (auth !== 'none' && !out.secret_enc) fail(T('Schlüssel bzw. Kennwort angeben'));
      return out;
    }
    const port = (v, d) => { const n = Math.round(Number(v) || d); if (n < 1 || n > 65535) fail(T('Port zwischen 1 und 65535')); return n; };
    const host = (v, what) => { const x = String(v || '').trim(); if (!hostOk(x)) fail(T('{0}: IP-Adresse oder Name', what)); return x; };
    const clean = (v, n = 200) => String(v || '').replace(/[\r\n]/g, '').slice(0, n);
    // Geheimnis verschlüsselt; leer beim Ändern = bisherigen Wert behalten
    const keep = (k, v) => (v ? enc(clean(v)) : cur[`${k}_enc`] || '');
    const tmo = (v, d, max) => Math.min(max, Math.max(1, Number(v) || d));
    if (kind === 'ssh') {
      const prompt = String(p.prompt || '').trim().slice(0, 200);
      if (prompt) { try { new RegExp(prompt); } catch { fail(T('Muster für die Eingabeaufforderung ungültig')); } }
      const user = clean(p.user, 64).trim();
      if (!/^[A-Za-z0-9._@\\-]{1,64}$/.test(user)) fail(T('Benutzer angeben'));
      const auth = p.auth === 'key' ? 'key' : 'password';
      const out = { host: host(p.host, T('Server')), port: port(p.port, 22), user, auth, prompt, command: clean(p.command, 500), expect: clean(p.expect, 200),
        timeout: tmo(p.timeout, 15, 60), layers: p.layers !== false, hostkey_gen: (Number(cur.hostkey_gen) || 0) + (p.hostkey_reset ? 1 : 0) };
      // Kennwort oder privater Schlüssel (mehrzeilig) verschlüsselt; leer = bisherigen behalten
      const sec = auth === 'key' ? String(p.secret || '').replace(/\r/g, '').slice(0, 8000) : clean(p.secret);
      if (auth === 'key' && sec && !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(sec)) fail(T('Privater Schlüssel im OpenSSH- oder PEM-Format (-----BEGIN … PRIVATE KEY-----)'));
      out.secret_enc = sec ? enc(sec) : cur.auth === auth ? cur.secret_enc || '' : '';
      if (!out.secret_enc) fail(auth === 'key' ? T('Privaten Schlüssel angeben') : T('Kennwort angeben'));
      return out;
    }
    if (kind === 'tcp') {
      const pay = String(p.payload || '').slice(0, 512);
      if (/^hex:/i.test(pay) && !/^hex:([0-9a-f]{2})*$/i.test(pay)) fail(T('Inhalt: hex: und dann Hex-Zeichen paarweise'));
      return { host: host(p.host, T('Ziel')), port: port(p.port, 0), proto: p.proto === 'udp' ? 'udp' : 'tcp', count: Math.min(10, Math.max(1, Math.round(Number(p.count) || 3))), timeout: tmo(p.timeout, 3, 15), payload: p.proto === 'udp' ? pay : '', expect_reply: p.proto === 'udp' && !!p.expect_reply };
    }
    if (kind === 'ntp') {
      return { server: host(p.server, T('Zeitserver')), port: port(p.port, 123), timeout: tmo(p.timeout, 3, 10), max_offset: Math.max(0, Number(p.max_offset) || 0), layers: p.layers !== false };
    }
    if (kind === 'dhcp') {
      const iface = String(p.interface || '').trim();
      if (iface && !/^[A-Za-z0-9_.@-]{1,15}$/.test(iface)) fail(T('Netzwerkkarte: z. B. eth0'));
      const exp = String(p.expect_server || '').split(/[\s,;]+/).filter(Boolean);
      for (const x of exp) if (!/^[\d.]+$/.test(x) || !ipOk(x)) fail(T('DHCP-Server: „{0}“ ist keine IPv4-Adresse', raw(x)));
      return { interface: iface, expect_server: exp.join(', '), random_mac: !!p.random_mac, timeout: tmo(p.timeout, 4, 15) };
    }
    if (kind === 'ldap') {
      const tls = ['none', 'ldaps', 'starttls'].includes(p.tls) ? p.tls : 'none';
      const filter = String(p.filter || '').trim();
      if (filter && !/^\([A-Za-z0-9;.-]+=[^()]*\)$/.test(filter)) fail(T('Filter: einfache Form (attr=wert) oder (attr=*)'));
      const out = { host: host(p.host, T('Server')), port: port(p.port, tls === 'ldaps' ? 636 : 389), tls, verify_tls: p.verify_tls !== false, bind_dn: clean(p.bind_dn, 300),
        base: clean(p.base, 300), scope: ['base', 'one', 'sub'].includes(p.scope) ? p.scope : 'base', filter, min_entries: Math.max(0, Math.round(Number(p.min_entries) || 0)), timeout: tmo(p.timeout, 5, 30), layers: p.layers !== false };
      out.secret_enc = out.bind_dn ? keep('secret', p.secret) : '';
      return out;
    }
    if (kind === 'radius') {
      const out = { server: host(p.server, T('Server')), port: port(p.port, 1812), user: clean(p.user, 120), expect: p.expect === 'reject' ? 'reject' : 'accept', timeout: tmo(p.timeout, 3, 15), layers: p.layers !== false };
      if (!out.user) fail(T('Benutzer angeben'));
      out.secret_enc = keep('secret', p.secret);
      out.password_enc = keep('password', p.password);
      if (!out.secret_enc) fail(T('Shared Secret angeben'));
      return out;
    }
    if (kind === 'smtp') {
      const tls = ['none', 'ssl', 'starttls'].includes(p.tls) ? p.tls : 'starttls';
      const out = { host: host(p.host, T('Server')), port: port(p.port, tls === 'ssl' ? 465 : 25), tls, verify_tls: p.verify_tls !== false, user: clean(p.user, 120), timeout: tmo(p.timeout, 10, 60), layers: p.layers !== false };
      out.secret_enc = out.user ? keep('secret', p.secret) : '';
      if (out.user && !out.secret_enc) fail(T('Kennwort angeben'));
      return out;
    }
    return fail(T('Unbekannte Testart'));
  }
  // Wert-Festlegungen (API: Pfad, SNMP: OID): Bezeichnung, Quelle, Art, Zusammenfassen, Faktor, Teiler, Grenzwerte
  const VALUE_DIMS = ['reach', 'res', 'ports', 'func', 'care'];
  function cleanValues(list, kind) {
    const out = [];
    for (const v of (Array.isArray(list) ? list : []).slice(0, 30)) {
      const src = String(v?.src || '').trim().slice(0, 300);
      if (!src && kind === 'snmp') continue;
      if (kind === 'snmp' && !/^\.?\d+(\.\d+)*$/.test(src)) fail(T('OID „{0}“: nur Ziffern und Punkte', raw(src)));
      const div = String(v?.div || '').trim().slice(0, 300);
      if (div && kind === 'snmp' && !/^\.?\d+(\.\d+)*$/.test(div)) fail(T('OID „{0}“: nur Ziffern und Punkte', raw(div)));
      const n = x => { const r = num(x); return r === null ? undefined : r; };
      out.push({
        label: String(v?.label || src).trim().slice(0, 60) || fail(T('Bezeichnung fehlt')), src: src.replace(/^\./, ''),
        mode: kind === 'snmp' ? (v?.mode === 'walk' ? 'walk' : 'get') : undefined,
        kind: ['number', 'counter', 'text'].includes(v?.kind) ? v.kind : 'number',
        agg: ['first', 'sum', 'avg', 'min', 'max', 'count'].includes(v?.agg) ? v.agg : 'first',
        scale: n(v?.scale) ?? 1, unit: String(v?.unit || '').slice(0, 16), div: div.replace(/^\./, ''), div_mode: v?.div_mode === 'sum' ? 'sum' : 'div',
        warn: n(v?.warn), crit: n(v?.crit), dir: v?.dir === 'below' ? 'below' : 'above', ok: String(v?.ok || '').slice(0, 200),
        // Health-Dimension des Werts (Ressourcen, Funktion …); leer = nach Testart
        dim: VALUE_DIMS.includes(v?.dim) ? v.dim : ''
      });
    }
    return out;
  }
  function profileRef(id, kind) {
    if (!id) return null;
    const pr = db.prepare('SELECT id, kind FROM probe_profiles WHERE id = ?').get(Number(id)) || fail(T('Profil nicht gefunden'));
    if (pr.kind !== kind) fail(T('Profil passt nicht zur Testart'));
    return pr.id;
  }
  // Für den Browser: Zugangsdaten nie mitschicken, nur ob sie gesetzt sind
  function maskParams(kind, p) {
    if (['api', 'ldap', 'smtp', 'radius', 'ssh'].includes(kind)) { const { secret_enc: x, password_enc: pw, ...rest } = p; return { ...rest, has_secret: !!x, ...(kind === 'radius' ? { has_password: !!pw } : {}) }; }
    if (kind !== 'snmp') return p;
    const { community_enc: c, auth_pass_enc: a, priv_pass_enc: v, ...rest } = p;
    return { ...rest, has_community: !!c, has_auth: !!a, has_priv: !!v };
  }
  // Profil + Test zusammen: Werte des Profils zuerst, dann die eigenen des Tests
  function mergedParams(kind, pr) {
    const prof = pr.profile_id ? db.prepare('SELECT * FROM probe_profiles WHERE id = ?').get(pr.profile_id) : null;
    if (!prof) return pr;
    const d = json(prof.data, {});
    const out = { ...pr, values: [...(d.values || []), ...(pr.values || [])] };
    if (kind === 'snmp' && d.no_interfaces && pr.no_interfaces === undefined) out.no_interfaces = true;
    if (kind === 'api') {
      for (const k of ['method', 'auth', 'auth_name', 'auth_prefix', 'format', 'expect_status', 'body']) if ((pr[k] === undefined || pr[k] === '' || (k === 'auth' && pr[k] === 'none' && !pr.secret_enc) || (k === 'method' && pr[k] === 'GET')) && d[k]) out[k] = d[k];
      try { const u = new URL(pr.url); if ((u.pathname === '/' || !u.pathname) && d.path) out.url = `${u.origin}${d.path}${u.search}`; } catch { /* bleibt */ }
    }
    return out;
  }
  function cleanTarget(t, tid) {
    t = t || {};
    const probes = [...new Set((t.probes || []).map(Number).filter(Boolean))];
    for (const id of probes) { const p = probeRow(id); if (tid && p.tenant_id !== tid) fail(T('Probe „{0}“ gehört zu einem anderen Mandanten', raw(p.name))); }
    const locations = [...new Set((t.locations || []).map(Number).filter(Boolean))].map(l => checkLocation(l, tid));
    const grps = [...new Set((t.groups || []).map(Number).filter(Boolean))];
    for (const g of grps) { const gr = groupRow(g); if (tid && gr.tenant_id && gr.tenant_id !== tid) fail(T('Die Gruppe gehört zu einem anderen Mandanten')); }
    return { all: !!t.all, probes, locations, groups: grps };
  }
  function cleanThresholds(th, tid) {
    th = th || {};
    const out = {};
    for (const k of ['warn', 'crit', 'loss_warn', 'loss_crit']) { const v = num(th[k]); if (v !== null && v >= 0) out[k] = v; }
    for (const k of ['breach_s', 'clear_s']) { const v = num(th[k]); if (v !== null && v >= 0) out[k] = Math.min(7 * 86400, Math.round(v)); }
    if (th.dir === 'above' || th.dir === 'below') out.dir = th.dir;
    // Grenzwert-Linien im Diagramm: auto (Warnung, wenn in der Nähe der Werte), warn, crit, both, none
    if (['auto', 'warn', 'crit', 'both', 'none'].includes(th.lines)) out.lines = th.lines;
    // Baseline: gegen den Normalwert dieser Stunde prüfen (eigene Probe oder Referenz-Probe)
    if (th.bl && typeof th.bl === 'object') {
      const b = th.bl;
      const o = { on: !!b.on, source: b.source && b.source !== 'self' ? Number(b.source) || 'self' : 'self', period: b.period === 'snapshot' ? 'snapshot' : 'rolling',
        method: b.method === 'pct' ? 'pct' : 'sigma', weekdays: !!b.weekdays };
      if (o.source !== 'self') probeRow(o.source);
      for (const k of ['warn', 'crit']) { const v = num(b[k]); if (v !== null && v > 0) o[k] = v; }
      out.bl = o;
    }
    if (th.profile_id) {
      const pr = db.prepare('SELECT id, tenant_id, name FROM probe_thresholds WHERE id = ?').get(Number(th.profile_id)) || fail(T('Grenzwert-Profil nicht gefunden'));
      if (pr.tenant_id && pr.tenant_id !== (tid ?? null)) fail(T('Profil „{0}“ gehört zu einem anderen Mandanten', raw(pr.name)));
      out.profile_id = pr.id;
    }
    return out;
  }
  // wirksame Grenzwerte: Profil, darüber die eigenen Werte des Tests
  function effTh(t) {
    const own = json(t?.thresholds, {});
    const prof = own.profile_id ? json(db.prepare('SELECT data FROM probe_thresholds WHERE id = ?').get(own.profile_id)?.data, {}) : {};
    const out = { ...prof };
    for (const [k, v] of Object.entries(own)) if (k !== 'profile_id' && v !== undefined && v !== null && v !== '') out[k] = v;
    if (!out.dir) out.dir = t?.kind === 'speed' ? 'below' : 'above';
    return out;
  }

  // ---------- Grenzwert-Profile ----------
  const pubThProfile = r => ({ id: r.id, tenant_id: r.tenant_id, name: r.name, builtin: !!r.builtin, ...json(r.data, {}),
    used: db.prepare("SELECT COUNT(*) AS n FROM probe_tests WHERE json_extract(thresholds, '$.profile_id') = ?").get(r.id).n });
  // mitgelieferte (Start-)Profile sieht jeder Mandant, auch ein autarker – ändern nur als Kopie
  function thProfiles(acc) { return db.prepare('SELECT * FROM probe_thresholds ORDER BY builtin IS NULL, lower(name)').all().filter(r => r.builtin || allowed(acc, 'view', r.tenant_id)).map(pubThProfile); }
  function saveThProfile(acc, id, b) {
    const cur = id ? db.prepare('SELECT * FROM probe_thresholds WHERE id = ?').get(Number(id)) || fail(T('Grenzwert-Profil nicht gefunden')) : null;
    if (cur?.builtin) fail(T('Mitgelieferte Profile lassen sich nicht ändern – bitte kopieren'));
    const tid = 'tenant_id' in b ? (b.tenant_id ? Number(b.tenant_id) : null) : cur?.tenant_id ?? null;
    if (cur) need(acc, 'tests', cur.tenant_id);
    need(acc, 'tests', tid);
    const name = String(b.name ?? cur?.name ?? '').trim().slice(0, 80) || fail(T('Name fehlt'));
    const d = cleanThresholds({ ...b, profile_id: null });
    d.description = String(b.description || '').slice(0, 300);
    if (cur) db.prepare('UPDATE probe_thresholds SET tenant_id = ?, name = ?, data = ?, updated_at = ? WHERE id = ?').run(tid, name, JSON.stringify(d), nowIso(), cur.id);
    else id = Number(db.prepare('INSERT INTO probe_thresholds (tenant_id, name, data, updated_at) VALUES (?, ?, ?, ?)').run(tid, name, JSON.stringify(d), nowIso()).lastInsertRowid);
    note(cur ? 'Grenzwert-Profil geändert' : 'Grenzwert-Profil angelegt', name, tid);
    return pubThProfile(db.prepare('SELECT * FROM probe_thresholds WHERE id = ?').get(id));
  }
  function removeThProfile(acc, id) {
    const r = db.prepare('SELECT * FROM probe_thresholds WHERE id = ?').get(Number(id)) || fail(T('Grenzwert-Profil nicht gefunden'));
    if (r.builtin) fail(T('Mitgelieferte Profile lassen sich nicht löschen'));
    need(acc, 'tests', r.tenant_id);
    const n = pubThProfile(r).used;
    if (n) fail(T('Profil wird noch von {0} Test(s) verwendet', n));
    db.prepare('DELETE FROM probe_thresholds WHERE id = ?').run(r.id);
    note('Grenzwert-Profil gelöscht', r.name, r.tenant_id);
    return { ok: true };
  }
  // ein paar sinnvolle Profile zum Start, als „mitgeliefert“ (für alle Mandanten, nur lesbar – anpassen als Kopie)
  const START_TH = [
      ['LAN streng', { warn: 5, crit: 20, loss_warn: 1, loss_crit: 5, breach_s: 120, clear_s: 300, description: 'Ping im eigenen Netz: 5/20 ms, Verlust 1/5 %; Alarm nach 2 min, Entwarnung nach 5 min' }],
      ['Internet normal', { warn: 50, crit: 150, loss_warn: 2, loss_crit: 10, breach_s: 300, clear_s: 600, description: 'Ziele im Internet: 50/150 ms, Verlust 2/10 %; Alarm nach 5 min, Entwarnung nach 10 min' }],
      ['DNS', { warn: 50, crit: 500, breach_s: 180, clear_s: 300, description: 'Antwortzeit 50/500 ms; Alarm nach 3 min' }],
      ['Webseite', { warn: 1500, crit: 5000, breach_s: 300, clear_s: 600, description: 'Ladezeit 1,5/5 s; Alarm nach 5 min' }],
      ['Leitung Auslastung', { warn: 80, crit: 95, breach_s: 900, clear_s: 900, description: 'SNMP-Auslastung 80/95 %; Alarm erst nach 15 min durchgehend' }],
      ['Speedtest Glasfaser', { warn: 200, crit: 50, dir: 'below', breach_s: 0, clear_s: 0, description: 'Download unter 200 bzw. 50 Mbit/s' }]];
  if (!db.prepare('PRAGMA table_info(probe_thresholds)').all().some(c => c.name === 'builtin')) {
    db.exec('ALTER TABLE probe_thresholds ADD COLUMN builtin TEXT');
    // ältere Versionen: die Start-Profile ohne Mandant und unverändert gelten als mitgeliefert
    for (const [n, d] of START_TH) {
      const r = db.prepare('SELECT id, data FROM probe_thresholds WHERE name = ? AND tenant_id IS NULL').get(n);
      if (r && JSON.stringify(json(r.data, {})) === JSON.stringify(d)) db.prepare('UPDATE probe_thresholds SET builtin = ? WHERE id = ?').run(n, r.id);
    }
  }
  if (!db.prepare('SELECT 1 FROM probe_thresholds LIMIT 1').get()) {
    const ins = db.prepare('INSERT INTO probe_thresholds (builtin, tenant_id, name, data, updated_at) VALUES (?, NULL, ?, ?, ?)');
    for (const [n, d] of START_TH) ins.run(n, n, JSON.stringify(d), nowIso());
  }
  // Gerät der CMDB für einen Test: muss existieren und zum selben Mandanten gehören wie der Test
  const deviceOf = id => db.prepare('SELECT d.id, d.name, d.kind, d.lifecycle, d.location_id, d.space_id, s.tenant_id FROM devices d JOIN spaces s ON s.id = d.space_id WHERE d.id = ?').get(Number(id));
  function deviceRef(v, tid) {
    if (v === null || v === undefined || v === '') return null;
    const d = deviceOf(v) || fail(T('Gerät nicht gefunden'));
    if ((d.tenant_id ?? null) !== (tid ?? null)) fail(T('Das Gerät „{0}“ gehört zu einem anderen Mandanten als der Test', raw(d.name)));
    return d.id;
  }
  // Gerät im Lager oder ausgemustert: Messung läuft weiter, Alarme stumm
  const devInactive = t => { if (!t?.device_id) return false; const d = db.prepare('SELECT lifecycle FROM devices WHERE id = ?').get(t.device_id); return !!d && (d.lifecycle || 'active') !== 'active'; };
  function saveTest(acc, id, b) {
    const cur = id ? testRow(id) : null;
    const tid = 'tenant_id' in b ? (b.tenant_id ? Number(b.tenant_id) : null) : cur?.tenant_id ?? null;
    if (cur) need(acc, 'tests', cur.tenant_id);
    need(acc, 'tests', tid);
    const kind = cur ? cur.kind : PROBE_KINDS.includes(b.kind) ? b.kind : fail(T('Unbekannte Testart'));
    const name = String(b.name ?? cur?.name ?? '').trim().slice(0, 100) || fail(T('Name fehlt'));
    // Kopie eines Tests: leere Zugangsdaten = die des Originals übernehmen
    const from = !cur && b.copy_from ? testRow(b.copy_from) : null;
    if (from) { need(acc, 'tests', from.tenant_id); if (from.kind !== kind) fail(T('Test passt nicht zum Auftrag')); }
    const params = b.params ? cleanParams(kind, b.params, json((cur || from)?.params, {})) : json(cur?.params, {});
    if (params.profile_id) {
      const pr = db.prepare('SELECT tenant_id, name, builtin FROM probe_profiles WHERE id = ?').get(params.profile_id);
      if (pr?.tenant_id && pr.tenant_id !== tid) fail(T('Profil „{0}“ gehört zu einem anderen Mandanten', raw(pr.name)));
      if (pr && !pr.builtin && !pr.tenant_id && isAutarkT(tid)) fail(T('Profil „{0}“ ist global – der autarke Mandant verwendet nur eigene Profile (vorher kopieren)', raw(pr.name)));
    }
    if (kind === 'p2p' && tid) { const peer = probeRow(params.peer_id); if (peer.tenant_id !== tid) fail(T('Probe „{0}“ gehört zu einem anderen Mandanten', raw(peer.name))); }
    const interval = Math.min(86400, Math.max(MIN_INTERVAL[kind], Math.round(Number(b.interval ?? cur?.interval_s) || 60)));
    // eigene Zuweisung – dazu kommt die Zuweisung der Pakete, in denen der Test steckt
    const target = cleanTarget(b.target ?? json(cur?.target, {}), tid);
    // Pakete: „packages“ ersetzt die Mitgliedschaft; „package_id“ (neuer Test im Paket) fügt eines hinzu
    const pkgIds = Array.isArray(b.packages) ? [...new Set(b.packages.map(Number).filter(Boolean))] : !cur && b.package_id ? [Number(b.package_id)] : null;
    if (pkgIds) for (const pid of pkgIds) { const pk = pkgRow(pid); if (pk.tenant_id && tid && pk.tenant_id !== tid) fail(T('Paket „{0}“ gehört zu einem anderen Mandanten', raw(pk.name))); }
    const thresholds = cleanThresholds(b.thresholds ?? json(cur?.thresholds, {}), tid);
    const deviceId = 'device_id' in b ? deviceRef(b.device_id, tid) : cur?.device_id ?? null;
    const store = ['all', 'hourly'].includes(b.store) ? b.store : cur?.store || 'all';
    const enabled = 'enabled' in b ? (b.enabled ? 1 : 0) : cur ? cur.enabled : 1;
    const desc = String(b.description ?? cur?.description ?? '').slice(0, 500);
    // Herkunft nur beim Anlegen festhalten; Kopie: Name des Originals zum Zeitpunkt der Kopie
    const origin = cur ? null : from ? { type: 'copy', id: from.id, name: from.name }
      : b.origin?.type === 'tpl' && b.origin.name ? { type: 'tpl', name: String(b.origin.name).slice(0, 100) } : {};
    const reach = 'reach' in b ? (['internet', 'internal'].includes(b.reach) ? b.reach : '') : cur?.reach || '';
    const alarms = 'alarms' in b ? (b.alarms === false || b.alarms === 0 ? 0 : 1) : cur ? (cur.alarms ?? 1) : 1;
    if (cur) {
      db.prepare('UPDATE probe_tests SET tenant_id = ?, name = ?, params = ?, interval_s = ?, target = ?, thresholds = ?, enabled = ?, description = ?, updated_at = ?, store = ?, device_id = ?, reach = ?, alarms = ? WHERE id = ?')
        .run(tid, name, JSON.stringify(params), interval, JSON.stringify(target), JSON.stringify(thresholds), enabled, desc, nowIso(), store, deviceId, reach, alarms, cur.id);
      // Herkunft (Vorlage/Kopie) ist nur ein Hinweis – auf Wunsch entfernen
      if (b.origin === null) db.prepare("UPDATE probe_tests SET origin = '{}' WHERE id = ?").run(cur.id);
    } else {
      id = Number(db.prepare('INSERT INTO probe_tests (tenant_id, name, kind, params, interval_s, target, thresholds, enabled, description, updated_at, store, origin, device_id, reach, alarms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(tid, name, kind, JSON.stringify(params), interval, JSON.stringify(target), JSON.stringify(thresholds), enabled, desc, nowIso(), store, JSON.stringify(origin), deviceId, reach, alarms).lastInsertRowid);
    }
    if (pkgIds) {
      const tId = cur ? cur.id : id;
      db.prepare('DELETE FROM probe_package_tests WHERE test_id = ?').run(tId);
      for (const pid of pkgIds) db.prepare('INSERT OR IGNORE INTO probe_package_tests (package_id, test_id) VALUES (?, ?)').run(pid, tId);
      dirty = true;
    }
    note(cur ? 'Probe-Test geändert' : 'Probe-Test angelegt', name, tid);
    return pubTest(testRow(id));
  }
  // ---------- Testpakete ----------
  const pkgRow = id => db.prepare('SELECT * FROM probe_packages WHERE id = ?').get(Number(id)) || fail(T('Paket nicht gefunden'));
  const pkgTestIds = pid => db.prepare('SELECT t.id FROM probe_package_tests l JOIN probe_tests t ON t.id = l.test_id WHERE l.package_id = ? ORDER BY lower(t.name)').all(pid).map(x => x.id);
  const pkgsOf = testId => db.prepare('SELECT l.package_id AS id FROM probe_package_tests l JOIN probe_packages p ON p.id = l.package_id WHERE l.test_id = ? ORDER BY lower(p.name)').all(testId).map(x => x.id);
  const pubPkg = r => ({ id: r.id, tenant_id: r.tenant_id ?? null, name: r.name, description: r.description, target: json(r.target, {}), updated_at: r.updated_at, tests: pkgTestIds(r.id) });
  const packages = acc => db.prepare('SELECT * FROM probe_packages ORDER BY lower(name)').all().filter(r => allowed(acc, 'view', r.tenant_id)).map(pubPkg);
  function savePackage(acc, id, b) {
    b = b || {};
    const cur = id ? pkgRow(id) : null;
    const tid = cur ? cur.tenant_id ?? null : b.tenant_id ? Number(b.tenant_id) : null;
    need(acc, 'tests', tid);
    const name = String(b.name ?? cur?.name ?? '').trim().slice(0, 100) || fail(T('Name fehlt'));
    const dup = db.prepare('SELECT id FROM probe_packages WHERE lower(name) = lower(?) AND id != ?').get(name, cur?.id ?? 0);
    if (dup) fail(T('Ein Paket „{0}“ gibt es schon', raw(name)));
    const desc = String(b.description ?? cur?.description ?? '').slice(0, 500);
    const target = cleanTarget(b.target ?? json(cur?.target, {}), tid);
    begin(db);
    try {
      let pid = cur?.id;
      if (cur) db.prepare('UPDATE probe_packages SET name = ?, description = ?, target = ?, updated_at = ? WHERE id = ?').run(name, desc, JSON.stringify(target), nowIso(), cur.id);
      else pid = Number(db.prepare('INSERT INTO probe_packages (tenant_id, name, description, target, updated_at) VALUES (?, ?, ?, ?, ?)').run(tid, name, desc, JSON.stringify(target), nowIso()).lastInsertRowid);
      const pkg = pkgRow(pid);
      // Verweise: hinzufügen (add_tests) und herausnehmen (remove_tests) – die Tests selbst bleiben, wie sie sind
      const listOf = v => (Array.isArray(v) ? v : []).slice(0, 500).map(Number).filter(Boolean);
      for (const tId of listOf(b.add_tests)) {
        const src = testRow(tId);
        need(acc, 'tests', src.tenant_id);
        if (pkg.tenant_id && src.tenant_id && src.tenant_id !== pkg.tenant_id) fail(T('Test „{0}“ gehört zu einem anderen Mandanten', raw(src.name)));
        db.prepare('INSERT OR IGNORE INTO probe_package_tests (package_id, test_id) VALUES (?, ?)').run(pkg.id, src.id);
      }
      for (const tId of listOf(b.remove_tests)) db.prepare('DELETE FROM probe_package_tests WHERE package_id = ? AND test_id = ?').run(pkg.id, tId);
      commit(db);
      note(cur ? 'Testpaket geändert' : 'Testpaket angelegt', name, tid);
      dirty = true;
      return pubPkg(pkg);
    } catch (err) { rollback(db); throw err; }
  }
  function removePackage(acc, id, withTests) {
    const pkg = pkgRow(id);
    need(acc, 'tests', pkg.tenant_id);
    const ids = pkgTestIds(pkg.id);
    // „mit Tests“: nur Tests, die allein über dieses Paket laufen – ohne eigene Zuweisung und in keinem anderen Paket;
    // die anderen bleiben (ohne diesen Verweis)
    const ownTarget = tId => { const tg = json(testRow(tId).target, {}); return !!(tg.all || (tg.probes || []).length || (tg.locations || []).length || (tg.groups || []).length); };
    const only = ids.filter(tId => !ownTarget(tId) && !db.prepare('SELECT 1 FROM probe_package_tests WHERE test_id = ? AND package_id != ?').get(tId, pkg.id));
    if (withTests) for (const tId of only) removeTest(acc, tId);
    db.prepare('DELETE FROM probe_package_tests WHERE package_id = ?').run(pkg.id);
    db.prepare('DELETE FROM probe_packages WHERE id = ?').run(pkg.id);
    dirty = true;
    note('Testpaket gelöscht', `${pkg.name}${withTests ? ` (${only.length} Tests mit gelöscht)` : ''}`, pkg.tenant_id);
    return { ok: true, deleted: withTests ? only.length : 0, kept: withTests ? ids.length - only.length : ids.length };
  }
  // Test aus einem Paket nehmen (nur der Verweis; der Test läuft weiter, wo er selbst oder über andere Pakete zugewiesen ist)
  function detachTest(acc, id, pkgId) {
    const t = testRow(id);
    need(acc, 'tests', t.tenant_id);
    if (pkgId) db.prepare('DELETE FROM probe_package_tests WHERE test_id = ? AND package_id = ?').run(t.id, Number(pkgId));
    else db.prepare('DELETE FROM probe_package_tests WHERE test_id = ?').run(t.id);
    dirty = true;
    return pubTest(testRow(t.id));
  }
  function removeTest(acc, id) {
    const t = testRow(id);
    need(acc, 'tests', t.tenant_id);
    for (const tb of ['probe_results', 'probe_hourly', 'probe_daily', 'probe_last', 'probe_value_hourly', 'probe_alert_state', 'probe_alerts', 'probe_package_tests']) db.prepare(`DELETE FROM ${tb} WHERE test_id = ?`).run(t.id);
    db.prepare('DELETE FROM probe_tests WHERE id = ?').run(t.id);
    note('Probe-Test gelöscht', t.name, t.tenant_id);
    return { ok: true };
  }
  // Welche Tests laufen auf dieser Probe? (direkt, über ihren Standort, über eine Gruppe mit ihrem Standort, oder „alle“)
  function testsFor(p) {
    const grpIds = new Set(db.prepare('SELECT id, location_ids FROM probe_groups').all().filter(g => p.location_id && json(g.location_ids, []).includes(p.location_id)).map(g => g.id));
    const pkgTg = new Map(db.prepare('SELECT id, target FROM probe_packages').all().map(r => [r.id, json(r.target, {})]));
    const links = new Map();
    for (const l of db.prepare('SELECT package_id, test_id FROM probe_package_tests').all()) (links.get(l.test_id) || links.set(l.test_id, []).get(l.test_id)).push(l.package_id);
    const hits = (tg, t) => (tg.all ? (!t.tenant_id ? true : p.tenant_id === t.tenant_id)
      : (tg.probes || []).includes(p.id) || (p.location_id && (tg.locations || []).includes(p.location_id)) || (tg.groups || []).some(g => grpIds.has(g)));
    return db.prepare('SELECT * FROM probe_tests WHERE enabled = 1 ORDER BY id').all().filter(t => {
      // Mandanten-Test nur auf Probes dieses Mandanten; globale Tests auf globalen Probes (bzw. „alle“: allen)
      if (t.tenant_id && t.tenant_id !== p.tenant_id) return false;
      // eigene Zuweisung oder die eines seiner Pakete – über mehrere Wege trotzdem nur einmal
      return hits(json(t.target, {}), t) || (links.get(t.id) || []).some(pid => pkgTg.has(pid) && hits(pkgTg.get(pid), t));
    });
  }
  // Für die Probe: SNMP-Zugangsdaten entschlüsselt (nur über die verschlüsselte Verbindung), Gegenstelle als Adresse
  function agentParams(t, p) {
    const pos = json(p.position, {});
    const res = (pos.resolvers || []).filter(Boolean);
    const vals = { gateway: pos.gateway?.via || '', dns1: res[0] || '', dns2: res[1] || res[0] || '' };
    const fill = v => (typeof v === 'string' ? v.replace(/\{(gateway|dns1|dns2)\}/g, (m, k) => vals[k] || m) : Array.isArray(v) ? v.map(fill) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)])) : v);
    return fill(agentParams0(t, p));
  }
  function agentParams0(t, p) {
    const pr = json(t.params, {});
    if (t.kind === 'snmp') {
      const { community_enc: c, auth_pass_enc: a, priv_pass_enc: v, ...rest } = mergedParams('snmp', pr);
      return { ...rest, ...(c ? { community: dec(c) } : {}), ...(a ? { auth_pass: dec(a) } : {}), ...(v ? { priv_pass: dec(v) } : {}) };
    }
    if (t.kind === 'api') {
      const { secret_enc: x, ...rest } = mergedParams('api', pr);
      return { ...rest, ...(x ? { secret: dec(x) } : {}) };
    }
    if (['ldap', 'smtp', 'radius', 'ssh'].includes(t.kind)) {
      const { secret_enc: x, password_enc: pw, ...rest } = pr;
      return { ...rest, ...(x ? { secret: dec(x) } : {}), ...(pw ? { password: dec(pw) } : {}) };
    }
    if (t.kind === 'p2p') {
      const peer = db.prepare('SELECT id, name, position FROM probes WHERE id = ?').get(pr.peer_id);
      const pos = json(peer?.position, {});
      let host = null;
      let err = '';
      if (!peer) err = 'Gegenstelle gelöscht';
      else if (peer.id === p.id) err = 'Gegenstelle ist diese Probe selbst';
      else if (pr.via === 'address') host = pr.address;
      else if (pr.via === 'public') host = pos.public?.ip || null;
      else host = (pos.interfaces || []).flatMap(i => i.addrs).map(a => a.split('/')[0]).find(a => !a.includes(':')) || (pos.interfaces || [])[0]?.addrs?.[0]?.split('/')[0] || null;
      if (!host && !err) err = 'Adresse der Gegenstelle noch unbekannt – sie meldet ihre Position mit der nächsten Meldung';
      return { host: err ? null : host, host_error: err, port: pr.port || settings().p2p_port || 8862, peer_name: peer?.name || '', count: pr.count, interval: pr.interval, size: pr.size };
    }
    return pr;
  }
  const agentTests = p => testsFor(p).map(t => ({ id: t.id, kind: t.kind, interval: t.interval_s, params: agentParams(t, p), enabled: true }));

  // ---------- Agent-Datei ----------
  let agentCache = null;
  function agentInfo() {
    const f = path.join(DEPLOY_DIR, 'probe-agent.py');
    try {
      const st = fs.statSync(f);
      if (agentCache?.mtime === st.mtimeMs) return agentCache;
      const buf = fs.readFileSync(f);
      agentCache = { mtime: st.mtimeMs, buf, version: /VERSION = '([^']+)'/.exec(buf.toString())?.[1] || '', sha256: crypto.createHash('sha256').update(buf).digest('hex') };
    } catch { agentCache = { version: '', sha256: '', buf: null }; }
    return agentCache;
  }
  function cmpVersion(a, b) {
    const pa = String(a).split('.').map(Number);
    const pb = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    return 0;
  }

  // ---------- Endpunkt für die Probes ----------
  // Zusatzwerte je Testart für die Verdichtung: a1/a2
  function extract(kind, r) {
    const d = r.data || {};
    if (kind === 'ping' || kind === 'smoke') return [num(d.loss), num(d.jitter)];
    if (kind === 'http') return [num(d.ttfb), num(d.cert_days)];
    if (kind === 'trace') return [Array.isArray(d.hops) ? d.hops.length : null, null];
    if (kind === 'snmp') return [num(d.in_bps), num(d.out_bps)];
    if (kind === 'p2p') return [num(d.loss), num(d.jitter)];
    if (kind === 'speed') return [num(d.up_mbps), num(d.latency)];
    if (kind === 'api') return [num(d.ms), num(d.status)];
    if (kind === 'ntp') return [num(d.offset), num(d.stratum)];
    if (kind === 'tcp') return [num(d.loss), num(d.rtt)];
    if (kind === 'ssh') return [num(d.banner_ms), num(d.command_ms)];
    if (kind === 'dhcp') return [Array.isArray(d.servers) ? d.servers.length : null, null];
    if (kind === 'ldap') return [num(d.bind), num(d.cert_days)];
    if (kind === 'smtp') return [num(d.banner_ms), num(d.cert_days)];
    return [null, null];
  }
  // [g_ms, l3_ms, l4_ms, g_ok, l3_ok, l4_ok]
  function layersOf(kind, data) {
    const L = data?.layers;
    if (!L) return [null, null, null, null, null, null];
    const okOf = x => (!x || x.skipped || x.ok === undefined ? null : x.ok ? 1 : 0);
    const msOf = (x, k) => (okOf(x) === 1 ? num(x[k]) : null);
    return [msOf(L.gw, 'rtt'), msOf(L.l3, 'rtt'), msOf(L.l4, 'ms'), okOf(L.gw), okOf(L.l3), okOf(L.l4)];
  }
  function enroll(body, ip) {
    const code = String(body?.code || '');
    if (!/^[\w-]{20,40}$/.test(code)) fail(T('Einrichtungscode ungültig'));
    const p = db.prepare('SELECT * FROM probes WHERE enroll_sha256 = ?').get(sha256(code));
    if (!p || !p.enroll_exp || Date.parse(p.enroll_exp) < Date.now()) fail(T('Einrichtungscode ungültig oder abgelaufen – im Leitstand neu erzeugen'));
    if (p.disabled) fail(T('Probe ist gesperrt'));
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('UPDATE probes SET token_sha256 = ?, enroll_sha256 = NULL, enroll_exp = NULL, enrolled_at = ?, hostname = ?, agent = ?, last_ip = ?, last_seen = ? WHERE id = ?')
      .run(sha256(token), nowIso(), String(body.hostname || '').slice(0, 100), String(body.version || '').slice(0, 20), ip, nowIso(), p.id);
    accounting?.system?.('Probe eingerichtet', `${p.name} (${ip})`, [tKey(p.tenant_id)]);
    logger.log?.(`Probe ${p.name} eingerichtet (${ip})`);
    return { probe_id: p.id, token, name: p.name };
  }
  function probeOfToken(token) {
    if (!token || !/^[\w-]{30,60}$/.test(token)) return null;
    return db.prepare('SELECT * FROM probes WHERE token_sha256 = ?').get(sha256(token)) || null;
  }
  const insRes = () => db.prepare('INSERT OR IGNORE INTO probe_results (probe_id, seq, test_id, at, ok, value, a1, a2, data, g_ms, l3_ms, l4_ms, g_ok, l3_ok, l4_ok) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const upHour = () => db.prepare(`INSERT INTO probe_hourly (probe_id, test_id, hour, n, ok_n, v_n, v_sum, v_min, v_max, a1_n, a1_sum, a2_n, a2_sum, ${HL.join(', ')})
    VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${HL.map(() => '?').join(', ')})
    ON CONFLICT (probe_id, test_id, hour) DO UPDATE SET n = n + 1, ok_n = ok_n + excluded.ok_n, v_n = v_n + excluded.v_n, v_sum = v_sum + excluded.v_sum,
      v_min = CASE WHEN excluded.v_min IS NULL THEN v_min WHEN v_min IS NULL OR excluded.v_min < v_min THEN excluded.v_min ELSE v_min END,
      v_max = CASE WHEN excluded.v_max IS NULL THEN v_max WHEN v_max IS NULL OR excluded.v_max > v_max THEN excluded.v_max ELSE v_max END,
      a1_n = a1_n + excluded.a1_n, a1_sum = a1_sum + excluded.a1_sum, a2_n = a2_n + excluded.a2_n, a2_sum = a2_sum + excluded.a2_sum,
      ${HL.map(c => `${c} = ${c} + excluded.${c}`).join(', ')}`);
  const upLast = () => db.prepare(`INSERT INTO probe_last (probe_id, test_id, at, ok, value, a1, a2, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (probe_id, test_id) DO UPDATE SET at = excluded.at, ok = excluded.ok, value = excluded.value, a1 = excluded.a1, a2 = excluded.a2, data = excluded.data
    WHERE excluded.at >= probe_last.at`);
  function sync(p, body, ip) {
    if (p.disabled) fail(T('Probe ist gesperrt'));
    const b = body || {};
    const now = Date.now();
    const testsById = new Map(db.prepare('SELECT * FROM probe_tests').all().map(t => [t.id, t]));
    const kinds = new Map([...testsById].map(([id, t]) => [id, t.kind]));
    const vh = db.prepare(`INSERT INTO probe_value_hourly (probe_id, test_id, idx, hour, n, sum, min, max) VALUES (?, ?, ?, ?, 1, ?, ?, ?)
      ON CONFLICT (probe_id, test_id, idx, hour) DO UPDATE SET n = n + 1, sum = sum + excluded.sum,
        min = CASE WHEN min IS NULL OR excluded.min < min THEN excluded.min ELSE min END, max = CASE WHEN max IS NULL OR excluded.max > max THEN excluded.max ELSE max END`);
    const results = Array.isArray(b.results) ? b.results.slice(0, 5000) : [];
    let ack = 0;
    let stored = 0;
    begin(db);
    try {
      const ir = insRes();
      const uh = upHour();
      const ul = upLast();
      for (const r of results) {
        const seq = Math.round(Number(r?.seq));
        if (!Number.isSafeInteger(seq) || seq <= 0) continue;
        ack = Math.max(ack, seq);
        const kind = kinds.get(Number(r.test_id));
        const at = Date.parse(r.at);
        // unbekannte (gelöschte) Tests und unplausible Zeiten nur bestätigen, nicht speichern
        if (!kind || !Number.isFinite(at) || at > now + 3600000 || at < now - 90 * 86400000) continue;
        const iso = new Date(at).toISOString();
        // nach „Messwerte zurücksetzen“: ältere Werte aus dem Puffer der Probe nicht mehr annehmen (nur bestätigen)
        if (p.reset_at && iso < p.reset_at) continue;
        const ok = r.ok ? 1 : 0;
        const data = r.data && typeof r.data === 'object' ? r.data : {};
        const value = applyBw(testsById.get(Number(r.test_id)), data, num(r.value));
        let ds = JSON.stringify(data);
        if (ds.length > 16000) ds = JSON.stringify({ error: data.error ? String(data.error).slice(0, 300) : '', truncated: true });
        const [a1, a2] = extract(kind, { data });
        const ly = layersOf(kind, data);
        if (ir.run(p.id, seq, Number(r.test_id), iso, ok, value, a1, a2, ds, ...ly).changes) {
          stored++;
          const hl = [...ly.slice(0, 3).flatMap(v => [v === null ? 0 : 1, v ?? 0]), ...ly.slice(3).flatMap(v => [v === null ? 0 : 1, v ?? 0])];
          uh.run(p.id, Number(r.test_id), iso.slice(0, 13), ok, value === null ? 0 : 1, value ?? 0, value, value, a1 === null ? 0 : 1, a1 ?? 0, a2 === null ? 0 : 1, a2 ?? 0, ...hl);
          ul.run(p.id, Number(r.test_id), iso, ok, value, a1, a2, ds);
          const t = testsById.get(Number(r.test_id));
          (data.values || []).forEach((v, i) => { if (typeof v?.value === 'number' && Number.isFinite(v.value)) vh.run(p.id, t.id, i, iso.slice(0, 13), v.value, v.value, v.value); });
          try {
            const last = { ok, value, a1, a2, data, at: iso };
            const lv = levelOf(t, last, p.id);
            const th = effTh(t);
            const lossHit = LOSS_KINDS.has(t.kind) && a1 !== null && a1 >= (th.loss_warn ?? 1);
            const pk = lossHit ? { metric: 'loss', v: a1, unit: '%' } : ok && value !== null && t.kind !== 'trace' ? { metric: 'value', v: value, unit: t.kind === 'api' ? '' : UNIT_OF[t.kind] || '' } : { metric: '', v: null, unit: '' };
            const msg = lv === 'ok' ? '' : (!ok ? data.error || T('Messung fehlgeschlagen') : stateReason(t, { ...last, data: ds }, lv, p.id, data)) || (lv === 'bad' ? T('Fehlergrenze verletzt') : T('Warngrenze verletzt'));
            evalAlert(p, t, iso, lv, pk, msg);
          } catch (err) { logger.warn?.('Probe-Alarm:', err.message); }
        }
      }
      const h = b.health && typeof b.health === 'object' ? b.health : {};
      // Uhr der Probe gegen die Uhr des Leitstands (beim Empfang; die Laufzeit der Meldung ist darin enthalten, meist wenige ms)
      if (h.clock && Number.isFinite(Number(h.clock.now))) { h.clock.skew_ms = Math.round(Number(h.clock.now) * 1000 - Date.now()); h.clock.checked = nowIso(); }
      const hs = JSON.stringify(h).slice(0, 20000);
      const sets = ['last_seen = ?', 'last_ip = ?', 'agent = ?', 'health = ?', 'hostname = ?', 'last_seq = MAX(last_seq, ?)'];
      const vals = [nowIso(), ip, String(b.version || '').slice(0, 20), hs, String(h.hostname || p.hostname || '').slice(0, 100), ack];
      if (b.position && typeof b.position === 'object') { sets.push('position = ?', 'position_at = ?'); vals.push(JSON.stringify(b.position).slice(0, 20000), nowIso()); }
      db.prepare(`UPDATE probes SET ${sets.join(', ')} WHERE id = ?`).run(...vals, p.id);
      const lastH = db.prepare('SELECT MAX(at) AS at FROM probe_health WHERE probe_id = ?').get(p.id)?.at;
      if (!lastH || now - Date.parse(lastH) >= HEALTH_EVERY - 10000) db.prepare('INSERT OR REPLACE INTO probe_health (probe_id, at, data) VALUES (?, ?, ?)').run(p.id, nowIso(), hs);
      commit(db);
    } catch (err) { rollback(db); throw err; }
    if (stored) dirty = true;
    const st = settings();
    const tl = agentTests(p);
    const ver = sha256(JSON.stringify(tl)).slice(0, 16);
    const out = { ack, config_version: ver, settings: { sync_s: st.sync_s, retention_days: st.retention_days, public_url: st.position_url, position_s: 1800, p2p_port: st.p2p_port || 0, p2p_key: st.p2p_port ? p2pKey() : '' } };
    if (b.config_version !== ver) out.tests = tl;
    // die Probe verwirft ihren Puffer bis zum Zurücksetzen (einmal, sie merkt sich den Zeitpunkt)
    if (p.reset_at) out.purge_before = p.reset_at;
    {
      const ai = agentInfo();
      const old = ai.version && cmpVersion(b.version || '0', ai.version) < 0;
      if (p.agent && b.version && p.agent !== b.version) note('Probe: Agent aktualisiert', `${p.name}: ${p.agent} → ${b.version}`, p.tenant_id);
      // die Probe meldet: diese Version lief nach dem Update nicht an (zurück zur vorherigen) – Anforderung erledigt
      const failed = b.health?.update_failed;
      const failedNow = failed?.version === ai.version && (!p.update_at || Date.parse(failed.at) > Date.parse(p.update_at));
      if (p.update_req && (!old || failedNow)) {
        db.prepare('UPDATE probes SET update_req = 0, update_at = NULL WHERE id = ?').run(p.id);
        if (failedNow) note('Probe: Agent-Update lief nicht an, vorherige Version läuft', `${p.name}: ${ai.version}`, p.tenant_id);
      }
      if (old && p.update_req && !failedNow) out.update = { version: ai.version, sha256: ai.sha256, force: true };
      else if (old && st.auto_update && failed?.version !== ai.version && cmpVersion(b.version || '0', '1.0.0') >= 0) {
        // automatisch: höchstens alle 30 Minuten anbieten (falls die neue Version nicht anläuft)
        const last = autoOffered.get(p.id);
        if (!last || last.version !== ai.version || Date.now() - Date.parse(last.at) > 30 * 60000) {
          autoOffered.set(p.id, { at: nowIso(), version: ai.version });
          out.update = { version: ai.version, sha256: ai.sha256 };
        }
      }
    }
    if (p.position_req) { out.position_now = true; db.prepare('UPDATE probes SET position_req = 0 WHERE id = ?').run(p.id); }
    takeJobResults(p, b.job_results);
    const jobs = db.prepare("SELECT * FROM probe_jobs WHERE probe_id = ? AND status IN ('queued', 'sent') ORDER BY id").all(p.id);
    if (jobs.length) {
      out.jobs = jobs.map(j => ({ id: j.id, kind: j.kind, params: json(dec(j.params), {}) }));
      db.prepare("UPDATE probe_jobs SET status = 'sent' WHERE probe_id = ? AND status = 'queued'").run(p.id);
    }
    // nach einem Auftrag eine Weile öfter melden, damit die nächsten Antworten schnell da sind
    if (db.prepare('SELECT 1 FROM probe_jobs WHERE probe_id = ? AND created_at > ? LIMIT 1').get(p.id, new Date(now - 10 * 60000).toISOString())) out.fast_s = 300;
    return out;
  }

  // ---------- Messprofile (mitgeliefert und eigene): welche Werte eine Geräteart liefert ----------
  const V = (label, src, o = {}) => ({ label, src, kind: 'number', agg: 'first', scale: 1, unit: '', div: '', div_mode: 'div', dir: 'above', ok: '', ...o });
  const BUILTIN_PROFILES = [
    { key: 'portainer', kind: 'api', name: 'Portainer', data: {
      hint: 'Adresse z. B. https://portainer:9443 · Schlüssel: Portainer › Mein Konto › Zugriffsschlüssel', path: '/api/endpoints', auth: 'header', auth_name: 'X-API-Key', format: 'json',
      values: [V('Umgebungen offline', '[?Status!=1]', { agg: 'count', crit: 1 }), V('Umgebungen gesamt', '[*]', { agg: 'count' }),
        V('Container laufend', '[*].Snapshots[0].RunningContainerCount', { agg: 'sum' }), V('Container gestoppt', '[*].Snapshots[0].StoppedContainerCount', { agg: 'sum' }),
        V('Container ungesund', '[*].Snapshots[0].UnhealthyContainerCount', { agg: 'sum', warn: 1 })] } },
    { key: 'proxmox', kind: 'api', name: 'Proxmox VE', data: {
      hint: 'Adresse z. B. https://proxmox:8006 · Schlüssel: Benutzer@Bereich!TokenID=Geheimnis (API-Token, Rolle PVEAuditor reicht)', path: '/api2/json/nodes', auth: 'header', auth_name: 'Authorization', auth_prefix: 'PVEAPIToken=', format: 'json',
      values: [V('Knoten offline', 'data[?status!=online]', { agg: 'count', crit: 1 }), V('Knoten online', 'data[?status=online]', { agg: 'count' }),
        V('CPU (höchster Knoten)', 'data[*].cpu', { agg: 'max', scale: 100, unit: '%', warn: 80, crit: 95, dim: 'res' }),
        V('RAM belegt', 'data[*].mem', { agg: 'sum', div: 'data[*].maxmem', scale: 100, unit: '%', warn: 85, crit: 95, dim: 'res' })] } },
    { key: 'opnsense-api', kind: 'api', name: 'OPNsense (API)', data: {
      hint: 'Adresse z. B. https://opnsense · Benutzer = API-Key, Kennwort = API-Secret (System › Zugang › Benutzer › API-Schlüssel)', path: '/api/diagnostics/system/system_resources', auth: 'basic', format: 'json',
      values: [V('RAM belegt', 'memory.used', { div: 'memory.total', scale: 100, unit: '%', warn: 85, crit: 95, dim: 'res' }), V('RAM gesamt', 'memory.total', { scale: 1 / 1048576, unit: 'MB', dim: 'res' })] } },
    { key: 'homeassistant', kind: 'api', name: 'Home Assistant', data: {
      hint: 'Adresse z. B. http://homeassistant:8123 · Schlüssel: Profil › Sicherheit › Langlebiges Zugriffstoken', path: '/api/', auth: 'bearer', format: 'json',
      values: [V('Status', 'message', { kind: 'text', ok: 'API running.' })] } },
    { key: 'snmp-cisco', kind: 'snmp', name: 'Cisco (IOS/IOS-XE)', data: {
      hint: 'CPU und Speicher zusätzlich zu den Interfaces', values: [
        V('CPU 5 min', '1.3.6.1.4.1.9.9.109.1.1.1.1.8', { mode: 'walk', agg: 'max', unit: '%', warn: 80, crit: 95, dim: 'res' }),
        V('CPU 1 min', '1.3.6.1.4.1.9.9.109.1.1.1.1.7', { mode: 'walk', agg: 'max', unit: '%', dim: 'res' }),
        V('Speicher belegt', '1.3.6.1.4.1.9.9.48.1.1.1.5.1', { mode: 'get', div: '1.3.6.1.4.1.9.9.48.1.1.1.6.1', div_mode: 'sum', scale: 100, unit: '%', warn: 85, crit: 95, dim: 'res' }),
        // Routing-Tabelle (IP-FORWARD-MIB ipCidrRouteDest): Anzahl Routen – ohne Grenzwert, weil nicht jedes Gerät die Tabelle liefert (in einer Kopie z. B. Fehler unter 1)
        V('Routen', '1.3.6.1.2.1.4.24.4.1.1', { mode: 'walk', agg: 'count', dir: 'below', dim: 'func' })] } },
    { key: 'snmp-paloalto', kind: 'snmp', name: 'Palo Alto (PAN-OS)', data: {
      hint: 'Sitzungen und CPU zusätzlich zu den Interfaces', values: [
        V('Sitzungen Auslastung', '1.3.6.1.4.1.25461.2.1.2.3.1.0', { mode: 'get', unit: '%', warn: 80, crit: 95, dim: 'res' }),
        V('Sitzungen aktiv', '1.3.6.1.4.1.25461.2.1.2.3.3.0', { mode: 'get', dim: 'res' }), V('Sitzungen max.', '1.3.6.1.4.1.25461.2.1.2.3.2.0', { mode: 'get', dim: 'res' }),
        V('CPU Management', '1.3.6.1.2.1.25.3.3.1.2.1', { mode: 'get', unit: '%', warn: 80, crit: 95, dim: 'res' }),
        V('CPU Datenebene', '1.3.6.1.2.1.25.3.3.1.2.2', { mode: 'get', unit: '%', warn: 80, crit: 95, dim: 'res' }),
        V('Routen', '1.3.6.1.2.1.4.24.4.1.1', { mode: 'walk', agg: 'count', dir: 'below', dim: 'func' })] } },
    { key: 'snmp-netsnmp', kind: 'snmp', name: 'OPNsense / Linux (net-snmp)', data: {
      hint: 'OPNsense: Plugin os-net-snmp · Linux: snmpd', values: [
        V('CPU', '1.3.6.1.2.1.25.3.3.1.2', { mode: 'walk', agg: 'avg', unit: '%', warn: 80, crit: 95, dim: 'res' }),
        V('Last 1 min', '1.3.6.1.4.1.2021.10.1.3.1', { mode: 'get', dim: 'res' }),
        V('RAM frei', '1.3.6.1.4.1.2021.4.6.0', { mode: 'get', div: '1.3.6.1.4.1.2021.4.5.0', scale: 100, unit: '%', dir: 'below', warn: 15, crit: 5, dim: 'res' }),
        V('Routen', '1.3.6.1.2.1.4.24.4.1.1', { mode: 'walk', agg: 'count', dir: 'below', dim: 'func' })] } },
    // Synology DSM (SYNOLOGY-SYSTEM/DISK/RAID-MIB): Zustand der Hardware, Platten und Speicherpools.
    // Status-Werte: 1 = normal; Platten 4/5 = Systempartition defekt/abgestürzt; RAID 2–10 = Reparatur/Sync, 11 = degradiert, 12 = abgestürzt
    { key: 'snmp-synology', kind: 'snmp', name: 'Synology DSM', data: {
      hint: 'DSM: Systemsteuerung › Terminal & SNMP › SNMP (SNMPv3 empfohlen, nur lesen)', values: [
        V('System-Status', '1.3.6.1.4.1.6574.1.1.0', { mode: 'get', crit: 2, dim: 'func' }),
        V('Netzteil', '1.3.6.1.4.1.6574.1.3.0', { mode: 'get', crit: 2, dim: 'res' }),
        V('Systemlüfter', '1.3.6.1.4.1.6574.1.4.1.0', { mode: 'get', warn: 2, dim: 'res' }),
        V('Temperatur', '1.3.6.1.4.1.6574.1.2.0', { mode: 'get', unit: '°C', warn: 60, crit: 70, dim: 'res' }),
        V('Platten-Status (schlechtester)', '1.3.6.1.4.1.6574.2.1.1.5', { mode: 'walk', agg: 'max', warn: 4, crit: 5, dim: 'res' }),
        V('Platten-Temperatur (höchste)', '1.3.6.1.4.1.6574.2.1.1.6', { mode: 'walk', agg: 'max', unit: '°C', warn: 50, crit: 60, dim: 'res' }),
        V('Speicherpool-Status (schlechtester)', '1.3.6.1.4.1.6574.3.1.1.3', { mode: 'walk', agg: 'max', warn: 2, crit: 12, dim: 'res' }),
        V('Speicher frei', '1.3.6.1.4.1.6574.3.1.1.4', { mode: 'walk', agg: 'sum', div: '1.3.6.1.4.1.6574.3.1.1.5', scale: 100, unit: '%', dir: 'below', warn: 15, crit: 5, dim: 'res' }),
        V('CPU', '1.3.6.1.2.1.25.3.3.1.2', { mode: 'walk', agg: 'avg', unit: '%', warn: 80, crit: 95, dim: 'res' }),
        V('RAM frei', '1.3.6.1.4.1.2021.4.6.0', { mode: 'get', div: '1.3.6.1.4.1.2021.4.5.0', scale: 100, unit: '%', dir: 'below', warn: 10, crit: 3, dim: 'res' }),
        V('DSM-Update verfügbar', '1.3.6.1.4.1.6574.1.5.4.0', { mode: 'get', dir: 'below', warn: 1, dim: 'care' }),
        V('DSM-Version', '1.3.6.1.4.1.6574.1.5.3.0', { mode: 'get', kind: 'text', dim: 'care' })] } }
  ];
  {
    const up = db.prepare(`INSERT INTO probe_profiles (builtin, tenant_id, kind, name, data, updated_at) VALUES (?, NULL, ?, ?, ?, ?)
      ON CONFLICT (builtin) WHERE builtin IS NOT NULL DO UPDATE SET kind = excluded.kind, name = excluded.name, data = excluded.data`);
    for (const b of BUILTIN_PROFILES) up.run(b.key, b.kind, b.name, JSON.stringify(b.data), nowIso());
  }
  // ---------- Geräteprofile: welche Tests zu einer Geräteart gehören ----------
  // Bausteine sind Ping und die Messprofile (SNMP/API). „Überwachung einrichten“ an einem CMDB-Gerät legt daraus Tests
  // auf der Probe am Standort an – mit Gerätebezug. Jeder Test zählt zu seiner Health-Dimension.
  // Mitgelieferte Geräteprofile (fest, kopierbar). snmp: Messprofil-Schlüssel ('' = nur Interfaces); api: Messprofil plus Adresse ({host} = Gerät)
  const BUILTIN_DEVICE_PROFILES = [
    { key: 'reach', name: 'Nur Erreichbarkeit', kinds: [], ping: true, snmp: null, api: null },
    { key: 'snmp-basic', name: 'SNMP Basis (Uptime, Interfaces)', kinds: [], ping: true, snmp: '', api: null },
    { key: 'fw-opnsense', name: 'Firewall OPNsense', kinds: ['network'], ping: true, snmp: 'snmp-netsnmp', api: { profile: 'opnsense-api', url: 'https://{host}', auth: 'basic', verify_tls: false } },
    { key: 'fw-paloalto', name: 'Firewall Palo Alto', kinds: ['network'], ping: true, snmp: 'snmp-paloalto', api: null },
    { key: 'cisco', name: 'Router / Switch Cisco', kinds: ['network'], ping: true, snmp: 'snmp-cisco', api: null },
    { key: 'linux', name: 'Linux-Server', kinds: ['server', 'vm'], ping: true, snmp: 'snmp-netsnmp', api: null },
    { key: 'nas-synology', name: 'NAS Synology', kinds: ['server'], ping: true, snmp: 'snmp-synology', api: null },
    { key: 'proxmox-host', name: 'Proxmox-Host', kinds: ['server'], ping: true, snmp: null, api: { profile: 'proxmox', url: 'https://{host}:8006', auth: 'header', auth_name: 'Authorization', auth_prefix: 'PVEAPIToken=', verify_tls: false } },
    { key: 'docker', name: 'Docker-Host (Portainer)', kinds: ['server', 'vm'], ping: true, snmp: null, api: { profile: 'portainer', url: 'https://{host}:9443', auth: 'header', auth_name: 'X-API-Key', verify_tls: false } }
  ];
  const DEV_KINDS = ['network', 'server', 'vm', 'camera', 'printer', 'iot', 'other'];
  // Messprofil zu Schlüssel (mitgeliefert) oder Nummer (eigenes)
  const mprofOf = (ref, kind) => {
    if (ref === null || ref === undefined) return null;
    if (ref === '') return { id: null, name: '' };
    const r = typeof ref === 'number' || /^\d+$/.test(String(ref)) ? db.prepare('SELECT * FROM probe_profiles WHERE id = ?').get(Number(ref)) : db.prepare('SELECT * FROM probe_profiles WHERE builtin = ?').get(String(ref));
    return r && r.kind === kind ? { id: r.id, name: r.name, tenant_id: r.tenant_id } : null;
  };
  const pubDevProfile = (x, own = null) => {
    const sp = mprofOf(x.snmp, 'snmp');
    const ap = x.api ? mprofOf(x.api.profile, 'api') : null;
    return { id: own?.id ?? null, key: x.key || `own:${own?.id}`, builtin: !own, tenant_id: own?.tenant_id ?? null, name: x.name, kinds: x.kinds || [], ping: !!x.ping,
      snmp: x.snmp === null || x.snmp === undefined ? null : { profile_id: sp?.id ?? null, name: sp?.name || '' },
      api: x.api ? { ...x.api, profile_id: ap?.id ?? null, name: ap?.name || '' } : null,
      tests: [x.ping ? 'ping' : null, x.snmp !== null && x.snmp !== undefined ? 'snmp' : null, x.api ? 'api' : null].filter(Boolean),
      needs: { snmp: x.snmp !== null && x.snmp !== undefined, api: x.api ? (ap ? db.prepare('SELECT builtin FROM probe_profiles WHERE id = ?').get(ap.id)?.builtin || 'own' : 'own') : null } };
  };
  function deviceProfiles(acc) {
    const own = db.prepare('SELECT * FROM probe_device_profiles ORDER BY name').all().filter(r => !acc || allowed(acc, 'view', r.tenant_id ?? null)).map(r => pubDevProfile({ ...json(r.data, {}), name: r.name }, r));
    // im Einsatz: Tests, die aus dem Profil angelegt wurden (Herkunft „Vorlage“ mit seinem Namen) – nur sichtbare zählen
    const used = new Map();
    if (acc) for (const r of db.prepare("SELECT tenant_id, json_extract(origin, '$.name') AS n FROM probe_tests WHERE json_extract(origin, '$.type') = 'tpl'").all()) {
      if (r.n && allowed(acc, 'view', r.tenant_id ?? null)) used.set(r.n, (used.get(r.n) || 0) + 1);
    }
    return [...BUILTIN_DEVICE_PROFILES.map(x => pubDevProfile(x)), ...own].map(x => ({ ...x, used: used.get(x.name) || 0 }));
  }
  // Profile in einen Mandanten kopieren (mitgelieferte oder globale als eigene Ausgangsbasis): kind = device | measure | threshold
  function copyProfiles(acc, b) {
    const tid = b.tenant_id ? Number(b.tenant_id) : acc.view || null;
    need(acc, 'tests', tid);
    const refs = (Array.isArray(b.ids) ? b.ids : []).slice(0, 200);
    if (!refs.length) fail(T('Nichts ausgewählt'));
    const free = (table, name) => {
      let n = name; let i = 2;
      while (db.prepare(`SELECT 1 FROM ${table} WHERE lower(name) = lower(?) AND tenant_id IS ?`).get(n, tid)) n = `${name} (${i++})`;
      return n;
    };
    const out = [];
    inTx(() => {
      for (const ref of refs) {
        if (b.kind === 'measure') {
          const r = db.prepare('SELECT * FROM probe_profiles WHERE id = ?').get(Number(ref));
          if (!r || !(r.builtin || allowed(acc, 'view', r.tenant_id ?? null))) fail(T('Profil nicht gefunden'));
          const name = free('probe_profiles', r.name);
          db.prepare('INSERT INTO probe_profiles (builtin, tenant_id, kind, name, data, updated_at) VALUES (NULL, ?, ?, ?, ?, ?)').run(tid, r.kind, name, r.data, nowIso());
          out.push(name);
        } else if (b.kind === 'threshold') {
          const r = db.prepare('SELECT * FROM probe_thresholds WHERE id = ?').get(Number(ref));
          if (!r || !(r.builtin || allowed(acc, 'view', r.tenant_id ?? null))) fail(T('Grenzwert-Profil nicht gefunden'));
          const name = free('probe_thresholds', r.name);
          db.prepare('INSERT INTO probe_thresholds (tenant_id, name, data, updated_at) VALUES (?, ?, ?, ?)').run(tid, name, r.data, nowIso());
          out.push(name);
        } else if (b.kind === 'device') {
          const bi = BUILTIN_DEVICE_PROFILES.find(x => x.key === ref);
          let name; let data;
          if (bi) {
            name = bi.name;
            const sn = bi.snmp === null ? null : bi.snmp === '' ? '' : mprofOf(bi.snmp, 'snmp')?.id ?? '';
            const ap = bi.api ? mprofOf(bi.api.profile, 'api') : null;
            data = { kinds: bi.kinds, ping: bi.ping, snmp: sn, api: bi.api && ap ? { ...bi.api, profile: ap.id } : null };
          } else {
            const r = db.prepare('SELECT * FROM probe_device_profiles WHERE id = ?').get(Number(String(ref).replace(/^own:/, '')));
            if (!r || !allowed(acc, 'view', r.tenant_id ?? null)) fail(T('Geräteprofil nicht gefunden'));
            name = r.name; data = json(r.data, {});
          }
          name = free('probe_device_profiles', name);
          db.prepare('INSERT INTO probe_device_profiles (tenant_id, name, data, updated_at) VALUES (?, ?, ?, ?)').run(tid, name, JSON.stringify(data), nowIso());
          out.push(name);
        } else fail(T('Unbekannte Art „{0}“', raw(String(b.kind))));
      }
    });
    note('Profile kopiert', out.join(', '), tid);
    dirty = true;
    return { copied: out.length, names: out };
  }
  const devProfileByKey = (acc, key) => deviceProfiles(acc).find(x => x.key === key) || null;
  function saveDeviceProfile(acc, id, b = {}) {
    const cur = id ? db.prepare('SELECT * FROM probe_device_profiles WHERE id = ?').get(Number(id)) || fail(T('Geräteprofil nicht gefunden')) : null;
    const tid = 'tenant_id' in b ? (b.tenant_id === '' || b.tenant_id === null ? null : Number(b.tenant_id)) : cur?.tenant_id ?? null;
    need(acc, 'tests', tid);
    if (cur) need(acc, 'tests', cur.tenant_id ?? null);
    const name = String(b.name ?? cur?.name ?? '').trim().slice(0, 80) || fail(T('Name fehlt'));
    const snmp = b.snmp === null || b.snmp === undefined || b.snmp === false ? null : b.snmp === '' ? '' : (mprofOf(b.snmp, 'snmp') || fail(T('SNMP-Messprofil nicht gefunden'))).id;
    let api = null;
    if (b.api && b.api.profile_id) {
      const ap = mprofOf(b.api.profile_id, 'api') || fail(T('API-Messprofil nicht gefunden'));
      const url = String(b.api.url || '').trim();
      if (!/^https?:\/\/\{host\}(:\d{1,5})?(\/\S*)?$/i.test(url)) fail(T('Adresse der API: https://{host} oder https://{host}:Port'));
      api = { profile: ap.id, url, auth: ['none', 'header', 'bearer', 'basic', 'query'].includes(b.api.auth) ? b.api.auth : 'none', auth_name: String(b.api.auth_name || '').slice(0, 64),
        auth_prefix: String(b.api.auth_prefix || '').replace(/[\r\n]/g, '').slice(0, 40), verify_tls: b.api.verify_tls === true };
    }
    const data = { kinds: (Array.isArray(b.kinds) ? b.kinds : []).filter(k => DEV_KINDS.includes(k)), ping: b.ping !== false, snmp, api };
    if (!data.ping && data.snmp === null && !data.api) fail(T('Mindestens einen Test wählen'));
    if (cur) db.prepare('UPDATE probe_device_profiles SET tenant_id = ?, name = ?, data = ?, updated_at = ? WHERE id = ?').run(tid, name, JSON.stringify(data), nowIso(), cur.id);
    else id = Number(db.prepare('INSERT INTO probe_device_profiles (tenant_id, name, data, updated_at) VALUES (?, ?, ?, ?)').run(tid, name, JSON.stringify(data), nowIso()).lastInsertRowid);
    note(cur ? 'Geräteprofil geändert' : 'Geräteprofil angelegt', name, tid);
    const r = db.prepare('SELECT * FROM probe_device_profiles WHERE id = ?').get(Number(id));
    return pubDevProfile({ ...json(r.data, {}), name: r.name }, r);
  }
  function removeDeviceProfile(acc, id) {
    const r = db.prepare('SELECT * FROM probe_device_profiles WHERE id = ?').get(Number(id)) || fail(T('Geräteprofil nicht gefunden'));
    need(acc, 'tests', r.tenant_id ?? null);
    db.prepare('DELETE FROM probe_device_profiles WHERE id = ?').run(r.id);
    note('Geräteprofil gelöscht', r.name, r.tenant_id);
    return { ok: true };
  }
  function setupDevice(acc, b = {}) {
    const dev = deviceOf(b.device_id) || fail(T('Gerät nicht gefunden'));
    const tid = dev.tenant_id ?? null;
    need(acc, 'tests', tid);
    const dp = devProfileByKey(acc, b.profile) || fail(T('Unbekanntes Geräteprofil'));
    const host = String(b.host || db.prepare('SELECT address FROM addresses WHERE device_id = ? ORDER BY family, skey LIMIT 1').get(dev.id)?.address || '').trim();
    if (!hostOk(host)) fail(T('Adresse des Geräts angeben (IP oder Name)'));
    // Messpunkt: gewählte Probes, sonst die Probes am Standort des Geräts
    let probeIds = [...new Set((Array.isArray(b.probes) ? b.probes : []).map(Number).filter(Boolean))];
    if (!probeIds.length && dev.location_id) probeIds = db.prepare('SELECT id FROM probes WHERE location_id = ? AND disabled = 0').all(dev.location_id).filter(p => (probeRow(p.id).tenant_id ?? null) === tid || !tid).map(p => p.id);
    if (!probeIds.length) fail(T('Am Standort des Geräts gibt es keine Probe – bitte eine Probe wählen'));
    // erst alles prüfen, dann anlegen (sonst bliebe bei einem Fehler die Hälfte stehen)
    const specs = [];
    if (dp.ping) specs.push({ kind: 'ping', name: `${dev.name} – Erreichbarkeit`, interval: 60, params: { target: host, count: 5 } });
    if (dp.snmp) {
      const sn = b.snmp || {};
      specs.push({ kind: 'snmp', name: `${dev.name} – SNMP`, interval: 60, params: { host, port: Number(sn.port) || 161, version: sn.version === '3' ? '3' : '2c', community: sn.community, user: sn.user, auth_proto: sn.auth_proto, auth_pass: sn.auth_pass, priv_proto: sn.priv_proto, priv_pass: sn.priv_pass, profile_id: dp.snmp.profile_id } });
    }
    if (dp.api) {
      const ap = b.api || {};
      const { profile, profile_id, name: _n, ...def } = dp.api;
      specs.push({ kind: 'api', name: `${dev.name} – API`, interval: 60, params: { ...def, url: def.url.replace('{host}', host), user: ap.user, secret: ap.secret, profile_id } });
    }
    // schon vorhandene gleichartige Geräte-Tests (gleiche Art und gleiches Messprofil) nicht doppelt anlegen
    const have = db.prepare('SELECT kind, params FROM probe_tests WHERE device_id = ?').all(dev.id).map(r => `${r.kind}:${json(r.params, {}).profile_id || ''}`);
    const todo = specs.filter(sp => !have.includes(`${sp.kind}:${sp.params.profile_id || ''}`));
    const skipped = specs.length - todo.length;
    if (!todo.length) fail(T('Diese Tests gibt es für das Gerät schon'));
    for (const sp of todo) cleanParams(sp.kind, sp.params, {});
    const made = todo.map(sp => saveTest(acc, null, { ...sp, tenant_id: tid, device_id: dev.id, target: { probes: probeIds }, origin: { type: 'tpl', name: dp.name } }));
    note('Gerät überwachen', `${dev.name}: ${dp.name} (${made.length} Tests)`, tid);
    return { tests: made, skipped, host };
  }
  // Adresse für einen Test am Gerät: zuerst die Adressen des Geräts in der CMDB, sonst IPAM-Adressen im selben Bereich,
  // deren Hostname zum Gerätenamen passt (z. B. NAS920 ↔ nas920.heim.lan) – als Vorschlag, gewählt wird im Dialog
  function hostCandidates(id) {
    const dev = db.prepare('SELECT id, name, space_id, vendor, model, kind FROM devices WHERE id = ?').get(Number(id));
    if (!dev) return null;
    const cmdb = db.prepare('SELECT address FROM addresses WHERE device_id = ? ORDER BY family, skey').all(dev.id).map(r => r.address);
    const short = String(dev.name || '').trim().toLowerCase();
    const byName = cmdb.length || !short ? [] : db.prepare("SELECT address, hostname FROM addresses WHERE space_id = ? AND hostname != '' ORDER BY family, skey").all(dev.space_id)
      .filter(r => { const h = r.hostname.toLowerCase().replace(/\.$/, ''); return h === short || h.split('.')[0] === short; }).map(r => r.address);
    return { id: dev.id, name: dev.name, kind: dev.kind, vendor: dev.vendor || '', model: dev.model || '', host: cmdb[0] || byName[0] || '', from: cmdb.length ? 'cmdb' : byName.length ? 'ipam' : '', cmdb, ipam: byName };
  }
  const deviceHosts = (acc, ids) => (Array.isArray(ids) ? ids : []).slice(0, 300).map(Number).filter(Boolean).map(hostCandidates).filter(Boolean)
    .filter(x => allowed(acc, 'view', deviceOf(x.id)?.tenant_id ?? null));
  // Probes zur Auswahl als Messpunkt (Name, Standort, online)
  const probeChoices = acc => db.prepare('SELECT * FROM probes ORDER BY name').all().filter(p => allowed(acc, 'view', p.tenant_id ?? null)).map(p => ({ id: p.id, name: p.name, location_id: p.location_id ?? null, online: online(p) }));
  // Mehrere Geräte auf einmal: je Gerät seine erste Adresse und die Probes an seinem Standort (oder die gewählten)
  function setupDevices(acc, b = {}) {
    const ids = [...new Set((Array.isArray(b.device_ids) ? b.device_ids : []).map(Number).filter(Boolean))].slice(0, 200);
    if (!ids.length) fail(T('Keine Geräte gewählt'));
    const results = [];
    for (const id of ids) {
      const name = deviceOf(id)?.name || `#${id}`;
      // Adresse: im Dialog gewählt bzw. eingetragen, sonst aus der CMDB, sonst eine IPAM-Adresse mit passendem Hostnamen
      const given = String(b.hosts?.[id] ?? '').trim();
      const cand = hostCandidates(id);
      const host = given || cand?.host || '';
      if (!host) { results.push({ id, name, tests: 0, error: T('keine Adresse – im Dialog eintragen') }); continue; }
      if (!hostOk(host)) { results.push({ id, name, tests: 0, error: T('ungültige Adresse: {0}', host) }); continue; }
      try {
        const r = setupDevice(acc, { ...b, device_id: id, host });
        results.push({ id, name, tests: r.tests.length, skipped: r.skipped, host, host_from: given ? (b.host_from?.[id] || 'dialog') : cand?.from || '' });
      } catch (err) {
        if (!isUserError(err) && !(err instanceof AccessError)) throw err;
        if (err.message === T('Diese Tests gibt es für das Gerät schon')) results.push({ id, name, tests: 0, skipped: 1, already: true });
        else results.push({ id, name, tests: 0, error: err.message });
      }
    }
    return { results };
  }
  // Ziel-Adresse eines Tests (für Vorschläge „gehört zu Gerät …“)
  const hostOfTest = t => { const pr = json(t.params, {}); return String(pr.host || pr.target || (pr.url ? String(pr.url).replace(/^https?:\/\//i, '').split(/[/:]/)[0] : '') || '').trim().toLowerCase(); };
  const ipsOfDevice = id => db.prepare('SELECT address FROM addresses WHERE device_id = ?').all(id).map(r => String(r.address).toLowerCase());
  // Geräte eines Mandanten, mit denen ein Test verknüpft werden kann (für den Test-Dialog)
  function deviceOptions(acc, tid) {
    tid = tid === '' || tid === undefined || tid === null ? null : Number(tid);
    if (!allowed(acc, 'view', tid)) return [];
    return db.prepare("SELECT d.id, d.name, d.kind, d.lifecycle, d.location_id, s.tenant_id FROM devices d JOIN spaces s ON s.id = d.space_id WHERE s.is_template = 0 AND d.lifecycle != 'retired' ORDER BY d.name").all()
      .filter(d => (d.tenant_id ?? null) === tid).map(d => ({ id: d.id, name: d.name, kind: d.kind, lifecycle: d.lifecycle, location_id: d.location_id, ips: ipsOfDevice(d.id) }));
  }
  // Letzte Ergebnisse eines Geräte-Tests je Probe – für die Anzeige am Gerät (alle Werte, Interfaces, Ping)
  function lastOfTest(t) {
    const cfgs = t.kind === 'snmp' || t.kind === 'api' ? mergedParams(t.kind, json(t.params, {})).values || [] : [];
    return db.prepare('SELECT l.*, p.name AS probe, p.last_seen, p.location_id AS probe_location_id FROM probe_last l JOIN probes p ON p.id = l.probe_id WHERE l.test_id = ? ORDER BY l.at DESC').all(t.id).map(l => {
      const d = json(l.data, {});
      const values = Array.isArray(d.values) ? d.values.map((v, i) => {
        const lv = valueLevel(cfgs[i], v);
        return { label: v.label, value: v.value ?? null, text: v.text ?? null, unit: v.unit || cfgs[i]?.unit || '', error: v.error || '', level: lv, dim: cfgs[i]?.dim || (t.kind === 'snmp' ? 'res' : 'func'),
          warn: cfgs[i]?.warn ?? null, crit: cfgs[i]?.crit ?? null, dir: cfgs[i]?.dir || 'above' };
      }) : [];
      const ifs = Array.isArray(d.interfaces) ? d.interfaces.slice(0, 200).map(x => ({ name: x.name, alias: x.alias || '', oper: x.oper, speed: x.speed ?? null, in_bps: x.in_bps ?? null, out_bps: x.out_bps ?? null, util: x.util ?? null, err: (x.in_err || 0) + (x.out_err || 0), disc: (x.in_disc || 0) + (x.out_disc || 0) })) : [];
      const ping = t.kind === 'ping' || t.kind === 'smoke' ? { avg: l.value, loss: l.a1, jitter: l.a2, min: d.min ?? null, max: d.max ?? null, sent: d.sent ?? null, recv: d.recv ?? null, ip: d.ip || '' } : null;
      return { probe_id: l.probe_id, probe: l.probe, online: online({ last_seen: l.last_seen }), probe_location_id: l.probe_location_id ?? null, at: l.at, ok: !!l.ok, error: d.error || '',
        sysname: d.sysname || '', values, interfaces: ifs, ping, value: l.value ?? null };
    });
  }
  // Kurzfassung für die Tabelle in Monitoring › Geräte: CPU, RAM, Temperatur, Firmware aus SNMP/API-Werten (jüngste Messung)
  function deviceSummary(acc) {
    const out = new Map();
    for (const t of db.prepare("SELECT * FROM probe_tests WHERE device_id IS NOT NULL AND kind IN ('snmp', 'api') AND enabled = 1").all()) {
      if (!allowed(acc, 'view', t.tenant_id)) continue;
      const l = lastOfTest(t).find(x => !x.error && x.values.length);
      if (!l) continue;
      const sm = out.get(t.device_id) || out.set(t.device_id, {}).get(t.device_id);
      const max = (k, v) => { if (v !== null && Number.isFinite(v)) sm[k] = sm[k] === undefined ? v : Math.max(sm[k], v); };
      for (const v of l.values) {
        if (v.error) continue;
        const lab = String(v.label || '');
        if (typeof v.value === 'number') {
          if (/^cpu\b/i.test(lab) && v.unit === '%') max('cpu', v.value);
          else if (/ram|memory|arbeitsspeicher/i.test(lab) && v.unit === '%') max('mem', /frei|free/i.test(lab) ? 100 - v.value : v.value);
          else if (v.unit === '°C' && !/platte|disk/i.test(lab)) max('temp', v.value);
        } else if (v.text && /version|firmware/i.test(lab) && !sm.firmware) sm.firmware = String(v.text).slice(0, 60);
      }
      if (l.sysname && !sm.sysname) sm.sysname = l.sysname;
      if (!sm.at || l.at > sm.at) sm.at = l.at;
    }
    return out;
  }
  // Tests eines Geräts plus Kandidaten zum Verknüpfen (gleicher Mandant, noch ohne Gerät; Treffer auf eine Adresse des Geräts zuerst)
  function deviceTests(acc, deviceId) {
    const dev = deviceOf(deviceId) || fail(T('Gerät nicht gefunden'));
    const tid = dev.tenant_id ?? null;
    if (!allowed(acc, 'view', tid)) throw new AccessError(T('Keine Berechtigung'));
    const ips = ipsOfDevice(dev.id);
    const hl = deviceHealth(acc).get(dev.id) || [];
    const linked = db.prepare('SELECT * FROM probe_tests WHERE device_id = ? ORDER BY name').all(dev.id).map(t => ({ id: t.id, name: t.name, kind: t.kind, enabled: !!t.enabled, host: hostOfTest(t), interval: t.interval_s, health: hl.filter(x => x.test_id === t.id), last: lastOfTest(t) }));
    const candidates = db.prepare('SELECT * FROM probe_tests WHERE device_id IS NULL ORDER BY name').all().filter(t => (t.tenant_id ?? null) === tid)
      .map(t => ({ id: t.id, name: t.name, kind: t.kind, host: hostOfTest(t), match: ips.includes(hostOfTest(t)) || hostOfTest(t) === dev.name.toLowerCase() }))
      .sort((a, b) => Number(b.match) - Number(a.match) || a.name.localeCompare(b.name));
    const prs = db.prepare('SELECT * FROM probes ORDER BY name').all().filter(p => !tid || (p.tenant_id ?? null) === tid || p.tenant_id === null)
      .map(p => ({ id: p.id, name: p.name, location_id: p.location_id ?? null, online: online(p) }));
    const hc = hostCandidates(dev.id);
    return { device: { id: dev.id, name: dev.name, kind: dev.kind, location_id: dev.location_id, tenant_id: tid, ips, lifecycle: dev.lifecycle, vendor: hc?.vendor || '', model: hc?.model || '', host: hc?.host || '', host_from: hc?.from || '' }, linked, candidates, probes: prs, can_write: allowed(acc, 'tests', tid) };
  }
  // Health aus den Geräte-Tests: je Test und Probe der bestätigte Zustand; Probe offline = unbekannt
  // keine Antwort vom Gerät (Zeitüberschreitung, abgewiesen, nicht erreichbar) zählt zur Erreichbarkeit
  const NO_ANSWER = /timeout|no response|refused|unreachable|keine antwort|nicht erreichbar|zeitüberschreitung|ECONN|EHOSTUNREACH/i;
  const RANK_H = { ok: 1, unknown: 2, warn: 3, crit: 4 };
  const DIM_OF = { ping: 'reach', smoke: 'reach', trace: 'reach', p2p: 'reach', snmp: 'res', api: 'func' };
  function deviceHealth(acc) {
    const out = new Map();
    const probesById = new Map(db.prepare('SELECT * FROM probes').all().map(p => [p.id, p]));
    for (const t of db.prepare('SELECT * FROM probe_tests WHERE device_id IS NOT NULL').all()) {
      if (!allowed(acc, 'view', t.tenant_id)) continue;
      const list = out.get(t.device_id) || out.set(t.device_id, []).get(t.device_id);
      if (!t.enabled) { list.push({ dim: DIM_OF[t.kind] || 'func', state: 'unknown', reason: { k: '{0}: pausiert', a: [t.name] }, test_id: t.id, test: t.name }); continue; }
      const runs = db.prepare('SELECT * FROM probe_alert_state WHERE test_id = ?').all(t.id);
      const lastOf = pid => db.prepare('SELECT at, data FROM probe_last WHERE probe_id = ? AND test_id = ?').get(pid, t.id);
      if (!runs.length) { list.push({ dim: DIM_OF[t.kind] || 'func', state: 'unknown', reason: { k: '{0}: noch kein Ergebnis', a: [t.name] }, test_id: t.id, test: t.name }); continue; }
      for (const st of runs) {
        const p = probesById.get(st.probe_id);
        if (!p) continue;
        const base = { test_id: t.id, test: t.name, probe_id: p.id, probe: p.name, probe_location_id: p.location_id ?? null };
        if (!online(p)) { list.push({ ...base, dim: DIM_OF[t.kind] || 'func', state: 'unknown', reason: { k: 'Probe {0} offline – kein Messpunkt', a: [p.name] } }); continue; }
        const msg = st.alert_id ? db.prepare('SELECT message FROM probe_alerts WHERE id = ?').get(st.alert_id)?.message || '' : '';
        const state = st.level === 'bad' ? 'crit' : st.level === 'warn' ? 'warn' : 'ok';
        const last = lastOf(p.id);
        const d = json(last?.data, {});
        // SNMP/API mit Werten: jeder Wert zählt zu seiner Dimension (Messprofil), Interfaces zu Schnittstellen
        if ((t.kind === 'snmp' || t.kind === 'api') && !d.error && (Array.isArray(d.values) || Array.isArray(d.interfaces))) {
          const cfgs = mergedParams(t.kind, json(t.params, {})).values || [];
          const byDim = new Map();
          (d.values || []).forEach((v, i) => {
            const lv = valueLevel(cfgs[i], v);
            if (lv === 'none') return;
            const dm = cfgs[i]?.dim || (t.kind === 'snmp' ? 'res' : 'func');
            const stt = lv === 'bad' ? 'crit' : lv === 'warn' ? 'warn' : 'ok';
            const cur = byDim.get(dm);
            const txt = v.error || (v.text ?? (v.value === null ? '–' : `${+Number(v.value).toFixed(2)}${v.unit ? ` ${v.unit}` : ''}`));
            if (!cur || RANK_H[stt] > RANK_H[cur.state]) byDim.set(dm, { state: stt, reason: stt === 'ok' ? { k: '{0}: OK', a: [t.name] } : { k: '{0}: {1}', a: [t.name, `${v.label} ${txt}`] } });
          });
          for (const [dm, x] of byDim) list.push({ ...base, dim: dm, ...x });
          if (Array.isArray(d.interfaces) && d.interfaces.length) {
            const down = d.interfaces.filter(x => x.oper && x.oper !== 'up');
            list.push({ ...base, dim: 'ports', state: down.length ? 'warn' : 'ok', reason: down.length ? { k: '{0} Interfaces down ({1})', a: [down.length, down.slice(0, 3).map(x => x.alias || x.name).join(', ')] } : { k: 'Interfaces in Ordnung ({0})', a: [t.name] } });
          }
          // Gesamtstufe des Tests höher als alle Werte (z. B. Interface-Auslastung): als eigene Meldung dazu
          const worstV = Math.max(0, ...[...byDim.values()].map(x => RANK_H[x.state]));
          if (RANK_H[state] > worstV) list.push({ ...base, dim: NO_ANSWER.test(msg) ? 'reach' : t.kind === 'snmp' ? 'ports' : 'func', state, reason: { k: '{0}: {1}', a: [t.name, msg || (state === 'crit' ? 'Fehler' : 'Warnung')] } });
          continue;
        }
        // keine Antwort vom Gerät (SNMP/API) bzw. Ping/Dienst: nach Testart
        const dim = (d.error || NO_ANSWER.test(msg)) && (t.kind === 'snmp' || t.kind === 'api') ? 'reach' : DIM_OF[t.kind] || 'func';
        list.push({ ...base, dim, state, reason: state === 'ok' ? { k: '{0}: OK', a: [t.name] } : { k: '{0}: {1}', a: [t.name, msg || d.error || (state === 'crit' ? 'Fehler' : 'Warnung')] } });
      }
    }
    // Tests mit „Alarme aus“: Ergebnis sichtbar, aber das Gerät wird dadurch nicht gelb oder rot
    const quiet = new Set(db.prepare('SELECT id FROM probe_tests WHERE alarms = 0').all().map(r => r.id));
    if (quiet.size) for (const list of out.values()) for (const x of list) {
      if (quiet.has(x.test_id) && (x.state === 'warn' || x.state === 'crit')) { x.state = 'ok'; x.reason = { k: `${x.reason?.k || '{0}'} (ohne Alarm)`, a: x.reason?.a || [x.test] }; }
    }
    return out;
  }
  const pubProfile = r => ({ id: r.id, builtin: !!r.builtin, key: r.builtin || null, tenant_id: r.tenant_id, kind: r.kind, name: r.name, ...json(r.data, {}),
    used: db.prepare('SELECT COUNT(*) AS n FROM probe_tests WHERE json_extract(params, \'$.profile_id\') = ?').get(r.id).n });
  function profiles(acc) {
    // mitgelieferte Profile sind für alle da (auch autarke Mandanten), eigene nach Mandant
    return db.prepare('SELECT * FROM probe_profiles ORDER BY builtin IS NULL, kind, name').all().filter(r => r.builtin || allowed(acc, 'view', r.tenant_id)).map(pubProfile);
  }
  function saveProfile(acc, id, b) {
    const cur = id ? db.prepare('SELECT * FROM probe_profiles WHERE id = ?').get(Number(id)) || fail(T('Profil nicht gefunden')) : null;
    if (cur?.builtin) fail(T('Mitgelieferte Profile lassen sich nicht ändern – bitte kopieren'));
    const tid = 'tenant_id' in b ? (b.tenant_id ? Number(b.tenant_id) : null) : cur?.tenant_id ?? null;
    if (cur) need(acc, 'tests', cur.tenant_id);
    need(acc, 'tests', tid);
    const kind = cur ? cur.kind : ['snmp', 'api'].includes(b.kind) ? b.kind : fail(T('Unbekannte Testart'));
    const name = String(b.name ?? cur?.name ?? '').trim().slice(0, 80) || fail(T('Name fehlt'));
    const d = { hint: String(b.hint || '').slice(0, 300), values: cleanValues(b.values, kind) };
    if (!d.values.length) fail(T('Mindestens einen Wert festlegen'));
    if (kind === 'snmp') d.no_interfaces = !!b.no_interfaces;
    else {
      const path = String(b.path || '').trim();
      if (path && !/^\/\S*$/.test(path)) fail(T('Pfad beginnt mit /'));
      Object.assign(d, { path, auth: ['none', 'header', 'bearer', 'basic', 'query'].includes(b.auth) ? b.auth : 'none', auth_name: String(b.auth_name || '').slice(0, 64),
        auth_prefix: String(b.auth_prefix || '').replace(/[\r\n]/g, '').slice(0, 40), format: ['auto', 'json', 'xml', 'text'].includes(b.format) ? b.format : 'auto',
        method: ['GET', 'POST', 'PUT'].includes(b.method) ? b.method : 'GET', body: String(b.body || '').slice(0, 4000), expect_status: String(b.expect_status || '').trim().slice(0, 40) });
    }
    if (cur) db.prepare('UPDATE probe_profiles SET tenant_id = ?, name = ?, data = ?, updated_at = ? WHERE id = ?').run(tid, name, JSON.stringify(d), nowIso(), cur.id);
    else id = Number(db.prepare('INSERT INTO probe_profiles (builtin, tenant_id, kind, name, data, updated_at) VALUES (NULL, ?, ?, ?, ?, ?)').run(tid, kind, name, JSON.stringify(d), nowIso()).lastInsertRowid);
    note(cur ? 'Messprofil geändert' : 'Messprofil angelegt', name, tid);
    dirty = true;
    return pubProfile(db.prepare('SELECT * FROM probe_profiles WHERE id = ?').get(id));
  }
  function removeProfile(acc, id) {
    const r = db.prepare('SELECT * FROM probe_profiles WHERE id = ?').get(Number(id)) || fail(T('Profil nicht gefunden'));
    if (r.builtin) fail(T('Mitgelieferte Profile lassen sich nicht löschen'));
    need(acc, 'tests', r.tenant_id);
    const n = pubProfile(r).used;
    if (n) fail(T('Profil wird noch von {0} Test(s) verwendet', n));
    db.prepare('DELETE FROM probe_profiles WHERE id = ?').run(r.id);
    note('Messprofil gelöscht', r.name, r.tenant_id);
    return { ok: true };
  }

  // ---------- Aufträge an eine Probe: Antwort holen, OIDs erkunden, Interfaces holen ----------
  // Zugangsdaten gehen verschlüsselt in die Warteschlange und werden nach der Antwort gelöscht.
  function createJob(acc, probeId, b) {
    const p = probeRow(probeId);
    need(acc, 'tests', p.tenant_id);
    if (p.disabled) fail(T('Probe ist gesperrt'));
    const kind = ['api_sample', 'snmp_walk', 'snmp_ifaces', 'dns_raw', 'ssh_check'].includes(b.kind) ? b.kind : fail(T('Unbekannter Auftrag'));
    if (kind === 'ssh_check') {
      // SSH-Test einmal ausführen (Eingabeaufforderung prüfen) – mit den Werten aus dem Dialog, leeres Kennwort = das gespeicherte
      const base = b.test_id ? testRow(b.test_id) : null;
      if (base) { need(acc, 'tests', base.tenant_id); if (base.kind !== 'ssh') fail(T('Test passt nicht zum Auftrag')); }
      const pr = cleanParams('ssh', { ...(b.params || {}), hostkey_reset: false }, base ? json(base.params, {}) : {});
      const params = { ...agentParams({ kind: 'ssh', params: JSON.stringify(pr) }, p), test_id: base?.id || 0 };
      const open = db.prepare("SELECT COUNT(*) AS n FROM probe_jobs WHERE probe_id = ? AND status IN ('queued', 'sent')").get(p.id).n;
      if (open >= 5) fail(T('Die Probe hat noch {0} Aufträge offen – bitte kurz warten', open));
      const jid = Number(db.prepare("INSERT INTO probe_jobs (probe_id, kind, params, status, created_at) VALUES (?, ?, ?, 'queued', ?)").run(p.id, kind, enc(JSON.stringify(params)), nowIso()).lastInsertRowid);
      const fast = p.last_seen && db.prepare('SELECT 1 FROM probe_jobs WHERE probe_id = ? AND id < ? AND created_at > ? LIMIT 1').get(p.id, jid, new Date(Date.now() - 10 * 60000).toISOString());
      return { id: jid, status: 'queued', wait_s: fast ? 5 : settings().sync_s };
    }
    if (kind === 'dns_raw') {
      const q = b.params || {};
      if (!ipOk(String(q.server || ''))) fail(T('DNS-Server: IP-Adresse'));
      const pk = String(q.packet || '');
      if (!/^[A-Za-z0-9+/=]{16,940}$/.test(pk)) fail(T('Anfrage ungültig'));
      const params = { server: String(q.server), port: Math.min(65535, Math.max(1, Math.round(Number(q.port) || 53))), tcp: !!q.tcp, packet: pk, timeout: Math.min(10, Math.max(0.5, Number(q.timeout) || 3)) };
      const jid = Number(db.prepare("INSERT INTO probe_jobs (probe_id, kind, params, status, created_at) VALUES (?, ?, ?, 'queued', ?)").run(p.id, kind, enc(JSON.stringify(params)), nowIso()).lastInsertRowid);
      return { id: jid, status: 'queued', wait_s: settings().sync_s };
    }
    const base = b.test_id ? testRow(b.test_id) : null;
    if (base) need(acc, 'tests', base.tenant_id);
    const tk = kind === 'api_sample' ? 'api' : 'snmp';
    if (base && base.kind !== tk) fail(T('Test passt nicht zum Auftrag'));
    const pr = cleanParams(tk, { ...(b.params || {}), values: [] }, base ? json(base.params, {}) : {});
    let params = agentParams({ kind: tk, params: JSON.stringify(pr) }, pr);
    if (kind === 'snmp_walk') {
      const oid = String(b.oid || '1.3.6.1.2.1.1').trim().replace(/^\./, '');
      if (!/^\d+(\.\d+)*$/.test(oid)) fail(T('OID „{0}“: nur Ziffern und Punkte', raw(oid)));
      params = { ...params, oid };
    }
    const n = db.prepare("SELECT COUNT(*) AS n FROM probe_jobs WHERE probe_id = ? AND status IN ('queued', 'sent')").get(p.id).n;
    if (n >= 5) fail(T('Die Probe hat noch {0} Aufträge offen – bitte kurz warten', n));
    const id = Number(db.prepare("INSERT INTO probe_jobs (probe_id, kind, params, status, created_at) VALUES (?, ?, ?, 'queued', ?)")
      .run(p.id, kind, enc(JSON.stringify(params)), nowIso()).lastInsertRowid);
    const fast = p.last_seen && db.prepare('SELECT 1 FROM probe_jobs WHERE probe_id = ? AND id < ? AND created_at > ? LIMIT 1').get(p.id, id, new Date(Date.now() - 10 * 60000).toISOString());
    return { id, status: 'queued', wait_s: fast ? 5 : settings().sync_s };
  }
  function job(acc, id) {
    const j = db.prepare('SELECT * FROM probe_jobs WHERE id = ?').get(Number(id)) || fail(T('Auftrag nicht gefunden'));
    need(acc, 'tests', probeRow(j.probe_id).tenant_id);
    if (j.status !== 'done' && j.status !== 'error' && Date.now() - Date.parse(j.created_at) > 10 * 60000) {
      db.prepare("UPDATE probe_jobs SET status = 'error', error = ?, params = '', done_at = ? WHERE id = ?").run(T('Die Probe hat nicht geantwortet'), nowIso(), j.id);
      return job(acc, id);
    }
    return { id: j.id, kind: j.kind, status: j.status, error: j.error || '', result: j.result ? json(j.result, null) : null, created_at: j.created_at, done_at: j.done_at };
  }
  // Auftrag stellen und auf das Ergebnis warten (für das DNS-Werkzeug); wirft bei Fehler oder nach der Wartezeit
  async function runJobWait(acc, probeId, body, waitMs = 120000) {
    const j = createJob(acc, probeId, body);
    const t0 = Date.now();
    while (Date.now() - t0 < waitMs) {
      await new Promise(r => setTimeout(r, 500));
      const r = db.prepare('SELECT status, result, error FROM probe_jobs WHERE id = ?').get(j.id);
      if (r?.status === 'done') return json(r.result, null);
      if (r?.status === 'error') fail(r.error || T('Die Probe konnte den Auftrag nicht ausführen'));
    }
    fail(T('Die Probe hat nicht geantwortet'));
  }
  function takeJobResults(p, list) {
    for (const r of (Array.isArray(list) ? list : []).slice(0, 20)) {
      const j = db.prepare('SELECT id FROM probe_jobs WHERE id = ? AND probe_id = ?').get(Number(r?.id), p.id);
      if (!j) continue;
      let res = r.ok ? JSON.stringify(r.result ?? null) : null;
      if (res && res.length > 700000) res = JSON.stringify({ error: 'zu groß' });
      db.prepare('UPDATE probe_jobs SET status = ?, result = ?, error = ?, params = \'\', done_at = ? WHERE id = ?')
        .run(r.ok ? 'done' : 'error', res, r.ok ? null : String(r.error || '').slice(0, 300), nowIso(), j.id);
    }
  }

  // Router ohne Sitzung: nur Einmalcode bzw. Schlüssel der Probe. Fehlversuche je Adresse begrenzt.
  const fails = new Map();
  // Adresse der Probe: hinter einem Proxy (Nginx Proxy Manager) der Eintrag, den der Proxy selbst angehängt hat (der letzte) –
  // die vorderen kann jeder mitschicken
  const ipOf = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',').pop().trim().replace(/^::ffff:/, '');
  const blocked = ip => { const f = fails.get(ip); return !!f && f.n >= 20 && Date.now() - f.since < 15 * 60000; };
  const failed = ip => {
    const f = fails.get(ip);
    if (!f || Date.now() - f.since > 15 * 60000) fails.set(ip, { n: 1, since: Date.now() });
    else f.n++;
    if (fails.size > 5000) fails.clear();
  };
  const agentRouter = express.Router();
  agentRouter.use((req, res, next) => { res.set('Cache-Control', 'no-store'); res.set('X-Content-Type-Options', 'nosniff'); next(); });
  agentRouter.use((req, res, next) => (blocked(ipOf(req)) ? res.status(429).json({ error: 'zu viele Fehlversuche – später erneut' }) : next()));
  const errOut = (res, err, ip) => {
    if (isUserError(err)) { failed(ip); return res.status(400).json({ error: String(err.msg ?? err.message) }); }
    logger.error('Probe-Endpunkt:', err);
    return res.status(500).json({ error: 'interner Fehler' });
  };
  const auth = (req, res) => {
    const m = /^Bearer\s+(\S+)$/.exec(String(req.headers.authorization || ''));
    const p = m ? probeOfToken(m[1]) : null;
    if (!p) { failed(ipOf(req)); res.status(401).json({ error: 'Schlüssel ungültig' }); return null; }
    return p;
  };
  agentRouter.post('/v1/enroll', express.json({ limit: '16kb' }), (req, res) => {
    try { res.json(enroll(req.body, ipOf(req))); } catch (err) { errOut(res, err, ipOf(req)); }
  });
  agentRouter.post('/v1/sync', express.json({ limit: '12mb' }), (req, res) => {
    const p = auth(req, res);
    if (!p) return;
    try { res.json(sync(p, req.body, ipOf(req))); } catch (err) { errOut(res, err, ipOf(req)); }
  });
  agentRouter.get('/v1/agent', (req, res) => {
    const p = auth(req, res);
    if (!p) return;
    const ai = agentInfo();
    if (!ai.buf) return res.status(404).json({ error: 'Agent-Datei fehlt' });
    res.type('text/x-python').send(ai.buf);
  });
  agentRouter.use((req, res) => res.status(404).json({ error: 'unbekannt' }));

  // ---------- Installation (Proxmox-Host oder beliebiger Debian-Rechner) ----------
  const enrollOf = code => {
    if (!/^[\w-]{20,40}$/.test(String(code || ''))) return null;
    const p = db.prepare('SELECT * FROM probes WHERE enroll_sha256 = ?').get(sha256(code));
    return p && p.enroll_exp && Date.parse(p.enroll_exp) > Date.now() ? p : null;
  };
  const fileSum = f => crypto.createHash('sha256').update(fs.readFileSync(path.join(DEPLOY_DIR, f))).digest('hex');
  function installScript(code, base, insecure) {
    const p = enrollOf(code);
    if (!p) return null;
    const url = `${base}/probe-install/${code}`;
    const k = insecure ? 'k' : '';
    const sums = INSTALL_FILES.map(f => `${fileSum(f)} ${f}`).join('\n');
    return `#!/usr/bin/env bash
# Leitstand Probe „${p.name.replace(/[^\w .-]/g, '')}“ – Dateien vom Leitstand laden und einrichten.
# Auf dem Proxmox-Host: legt einen LXC an.  Mit --here: direkt auf diesem Debian/Ubuntu-Rechner einrichten.
# Der Code gilt 24 Stunden und nur für eine Einrichtung. Alle Dateien werden per SHA-256 geprüft.
set -euo pipefail
BASE='${url}'
LEITSTAND='${base}'
CODE='${code}'
DIR="\${LS_DIR:-/root/leitstand-probe}"
[[ $EUID -eq 0 ]] || { echo "Bitte als root ausführen" >&2; exit 1; }
command -v curl >/dev/null || { echo "curl fehlt: apt install curl" >&2; exit 1; }
mkdir -p "$DIR"; cd "$DIR"
echo "▸ Dateien vom Leitstand laden nach $DIR …"
while read -r sum f; do
  curl -fsS${k} "$BASE/$f" -o "$f.neu" || { echo "Download von $f fehlgeschlagen – Code abgelaufen? Im Leitstand neu erzeugen." >&2; exit 1; }
  echo "$sum  $f.neu" | sha256sum -c --quiet - || { rm -f "$f.neu"; echo "Prüfsumme von $f stimmt nicht – abgebrochen" >&2; exit 1; }
  mv "$f.neu" "$f"
done <<'SUMS'
${sums}
SUMS
chmod +x probe-install.sh probe-setup.sh probe-agent.py
EXTRA=()
${insecure ? 'EXTRA+=(--insecure-pin)' : ''}
if [[ " $* " == *" --here "* ]] || ! command -v pct >/dev/null; then
  args=(); for a in "$@"; do [[ "$a" == "--here" ]] || args+=("$a"); done
  exec bash ./probe-setup.sh --url "$LEITSTAND" --code "$CODE" "\${EXTRA[@]}" "\${args[@]}"
fi
exec bash ./probe-install.sh --url "$LEITSTAND" --code "$CODE" "\${EXTRA[@]}" "$@"
`;
  }
  const installFile = (code, file) => (enrollOf(code) && INSTALL_FILES.includes(file) ? path.join(DEPLOY_DIR, file) : null);
  const installRouter = express.Router();
  const baseOf = req => `${String(req.headers['x-forwarded-proto'] || req.protocol).split(',')[0]}://${req.headers['x-forwarded-host'] || req.headers.host}`;
  installRouter.get('/:code/get.sh', (req, res) => {
    // pub=1: Probe an einem anderen Standort – sie meldet sich über die öffentliche Adresse; sonst über die Adresse,
    // unter der dieses Skript gerade geholt wird (Probe im eigenen Netz)
    const pub = settings().public_url;
    const s = installScript(req.params.code, req.query.pub === '1' && pub ? pub : baseOf(req), req.query.k === '1');
    if (!s) { failed(ipOf(req)); return res.status(404).type('text/plain').send('echo "Code abgelaufen oder ungültig – im Leitstand (Netzplan › Probes) neu erzeugen" >&2; exit 1\n'); }
    res.type('text/x-shellscript; charset=utf-8').set('Cache-Control', 'no-store').send(s);
  });
  installRouter.get('/:code/:file', (req, res) => {
    const f = installFile(req.params.code, req.params.file);
    if (!f) return res.status(404).type('text/plain').send('Code abgelaufen oder Datei unbekannt\n');
    res.set('Cache-Control', 'no-store').type('application/octet-stream').sendFile(f);
  });

  // ---------- Auswertung ----------
  // Stufe eines einzelnen Werts nach seiner Festlegung (Zahl: über/unter Grenzwert; Text: erlaubte Werte)
  function valueLevel(cfg, v) {
    if (!cfg || !v) return 'none';
    if (v.error) return v.first ? 'none' : 'bad';
    if (cfg.kind === 'text') {
      const okList = String(cfg.ok || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
      return !okList.length ? 'ok' : okList.includes(String(v.text ?? '').trim().toLowerCase()) ? 'ok' : 'bad';
    }
    if (v.value === null || v.value === undefined) return 'none';
    const below = cfg.dir === 'below';
    const hit = x => x !== undefined && x !== null && (below ? v.value <= x : v.value >= x);
    return hit(cfg.crit) ? 'bad' : hit(cfg.warn) ? 'warn' : 'ok';
  }
  const ORDER = { none: 0, ok: 1, warn: 2, bad: 3 };
  function valueLevels(t, data) {
    const cfgs = mergedParams(t.kind, json(t.params, {})).values || [];
    return (data?.values || []).map((v, i) => valueLevel(cfgs[i], v));
  }
  // kurzer Hinweis, welcher Wert die Warnung auslöst (z. B. „Container ungesund: 2“)
  function valueProblem(t, l) {
    if (!l || (t.kind !== 'api' && t.kind !== 'snmp')) return '';
    const data = json(l.data, {});
    const lv = valueLevels(t, data);
    const i = lv.indexOf('bad') >= 0 ? lv.indexOf('bad') : lv.indexOf('warn');
    if (i < 0) return '';
    const v = data.values[i];
    return `${v.label}: ${v.error || (v.text ?? (v.value === null ? '–' : `${+Number(v.value).toFixed(2)}${v.unit ? ` ${v.unit}` : ''}`))}`;
  }
  const levelOf = (t, last, probeId) => {
    const lv = levelOf0(t, last);
    if (lv === 'none' || lv === 'bad' || !probeId || !last?.ok || t?.kind === 'snmp' || t?.kind === 'api') return lv;
    const be = evalBaseline(t, probeId, last.value, Date.parse(last.at) || Date.now());
    return be && ORDER[be.level] > ORDER[lv] ? be.level : lv;
  };
  const levelOf0 = (t, last) => {
    if (!last) return 'none';
    if (!last.ok) return 'bad';
    const th = t ? effTh(t) : {};
    const below = th.dir === 'below';
    const hit = (v, x) => x !== undefined && x !== null && v !== null && v !== undefined && (below ? v <= x : v >= x);
    if (t && (t.kind === 'api' || t.kind === 'snmp')) {
      const lv = valueLevels(t, json(last.data, last.data || {})).reduce((a, b) => (ORDER[b] > ORDER[a] ? b : a), 'ok');
      if (t.kind === 'api' || json(t.params, {}).no_interfaces) return lv;
      if (lv === 'bad') return 'bad';
      if (lv === 'warn') return json(last.data, last.data || {}).down > 0 || hit(last.value, th.crit ?? 95) ? 'bad' : 'warn';
    }
    if (t?.kind === 'snmp') {
      if (hit(last.value, th.crit ?? 95)) return 'bad';
      if (hit(last.value, th.warn ?? 80)) return 'warn';
      if (json(last.data, last.data || {}).down > 0) return 'warn';
      return 'ok';
    }
    if ((t?.kind === 'ping' || t?.kind === 'smoke' || t?.kind === 'p2p' || t?.kind === 'tcp') && last.a1 !== null) {
      if (last.a1 >= (th.loss_crit ?? 20)) return 'bad';
      if (last.a1 >= (th.loss_warn ?? 1)) return 'warn';
    }
    if (hit(last.value, th.crit)) return 'bad';
    if (hit(last.value, th.warn)) return 'warn';
    if ((t?.kind === 'http' || t?.kind === 'ldap' || t?.kind === 'smtp') && last.a2 !== null && last.a2 !== undefined && last.a2 < 14) return 'warn';
    if (t?.kind === 'dhcp' && json(last.data, last.data || {}).warn) return 'warn';
    return 'ok';
  };

  // Warum ein Test mit Antwort nicht „in Ordnung“ ist: Wert einer Abfrage, Auslastung, Interface aus, Zertifikat, fremder DHCP-Server, Grenzwert, Verlust oder Baseline
  function stateReason(t, l, lv, probeId, data) {
    const vp = valueProblem(t, l);
    if (vp) return vp;
    const th = effTh(t);
    const r = x => +Number(x).toFixed(1);
    if (t.kind === 'snmp' && !json(t.params, {}).no_interfaces) {
      const lim = lv === 'bad' ? th.crit ?? 95 : th.warn ?? 80;
      if (l.value !== null && l.value >= lim) return T('Auslastung {0} % (Grenze {1} %)', r(l.value), lim);
      if (data.down > 0) return T('{0} Interfaces ausgefallen', data.down);
    }
    if ((t.kind === 'http' || t.kind === 'ldap' || t.kind === 'smtp') && l.a2 !== null && l.a2 !== undefined && l.a2 < 14) return T('Zertifikat läuft in {0} Tagen ab', Math.max(0, Math.floor(l.a2)));
    if (t.kind === 'dhcp' && data.warn) return String(data.warn).slice(0, 200);
    return thresholdText(t, l, lv, probeId);
  }
  // Kurzer Text, welcher Grenzwert verletzt ist (für Alarme ohne Fehlermeldung)
  function thresholdText(t, last, lv, probeId) {
    const th = effTh(t);
    const r = x => { const n = Number(x); return +n.toFixed(Math.abs(n) >= 100 ? 0 : Math.abs(n) >= 10 ? 1 : 2); };
    if (probeId && levelOf0(t, last) !== lv) {
      const be = evalBaseline(t, probeId, last.value, Date.parse(last.at) || Date.now());
      if (be && be.level === lv) return be.method === 'pct' ? T('{0} % gegenüber der Baseline ({1} {2})', `${be.dev >= 0 ? '+' : ''}${Math.round(be.dev)}`, r(be.m), UNIT_OF[t.kind] || '') : T('{0} × Streuung gegenüber der Baseline ({1} {2})', `${be.dev >= 0 ? '+' : ''}${r(be.dev)}`, r(be.m), UNIT_OF[t.kind] || '');
    }
    if ((t.kind === 'ping' || t.kind === 'smoke' || t.kind === 'p2p' || t.kind === 'tcp') && last.a1 !== null && last.a1 >= (lv === 'bad' ? th.loss_crit ?? 20 : th.loss_warn ?? 1)) return T('Verlust {0} % (Grenze {1} %)', r(last.a1), lv === 'bad' ? th.loss_crit ?? 20 : th.loss_warn ?? 1);
    const x = lv === 'bad' ? th.crit : th.warn;
    if (last.value === null || x === undefined) return '';
    const u = UNIT_OF[t.kind] ? ` ${UNIT_OF[t.kind]}` : '';
    return T('Wert {0} {1} Grenze {2}', `${r(last.value)}${u}`, th.dir === 'below' ? '≤' : '≥', `${r(x)}${u}`);
  }
  // ---------- Baseline: Normalwert je Stunde des Tages (wahlweise je Wochentag) ----------
  // Aus den Einzelwerten eines Zeitraums: Median, 95-%-Perzentil und normale Streuung (MAD × 1,4826) je Stunde.
  // Mitlaufend = die letzten 14 Tage (höchstens so weit, wie Einzelwerte aufbewahrt werden), stündlich neu berechnet;
  // Schnappschuss = fest gespeichert (ein Tag, 7 Tage oder eigener Zeitraum).
  db.exec(`CREATE TABLE IF NOT EXISTS probe_baselines (
    probe_id INTEGER NOT NULL, test_id INTEGER NOT NULL, kind TEXT NOT NULL, from_at TEXT NOT NULL, to_at TEXT NOT NULL,
    weekdays INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, created_at TEXT, PRIMARY KEY (probe_id, test_id))`);
  const BL_TZ = process.env.TZ || 'Europe/Vienna'; // nur Rückfall – sonst die Zeitzone des Standorts
  const BL_DEF = { sigma: { warn: 3, crit: 5 }, pct: { warn: 50, crit: 100 } };
  // „Montag 9 Uhr“ in der Zeitzone des Standorts der Probe
  const slotFmts = new Map();
  const slotFmtOf = tz => { let f = slotFmts.get(tz); if (!f) { f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23', weekday: 'short' }); slotFmts.set(tz, f); } return f; };
  const WDAY = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
  const slotCache = new Map();
  const slotOf = (ms, weekdays, tz = BL_TZ) => {
    const hk = Math.floor(ms / 3600000);
    const ck = `${tz}|${hk}`;
    let v = slotCache.get(ck);
    if (!v) {
      const parts = Object.fromEntries(slotFmtOf(tz).formatToParts(new Date(hk * 3600000)).map(x => [x.type, x.value]));
      v = { h: Number(parts.hour) % 24, wd: WDAY[parts.weekday] ?? 0 };
      if (slotCache.size > 20000) slotCache.clear();
      slotCache.set(ck, v);
    }
    return weekdays ? v.wd * 24 + v.h : v.h;
  };
  const statsOf = vals => {
    if (!vals.length) return null;
    const a = vals.slice().sort((x, y) => x - y);
    const q = f => a[Math.min(a.length - 1, Math.max(0, Math.round(f * (a.length - 1))))];
    const m = q(0.5);
    const dev = a.map(x => Math.abs(x - m)).sort((x, y) => x - y);
    const mad = dev[Math.floor((dev.length - 1) / 2)] * 1.4826;
    const r = x => +x.toFixed(4);
    return { m: r(m), p: r(q(0.95)), s: r(mad), n: a.length };
  };
  function computeBaseline(probeId, testId, fromMs, toMs, weekdays) {
    const t = testRow(testId);
    let rows = db.prepare('SELECT at, value FROM probe_results WHERE probe_id = ? AND test_id = ? AND ok = 1 AND value IS NOT NULL AND excluded = 0 AND at >= ? AND at < ?')
      .all(probeId, testId, new Date(fromMs).toISOString(), new Date(toMs).toISOString()).map(r => [Date.parse(r.at), r.value]);
    let fromHourly = false;
    // ohne Einzelwerte (z. B. „Nur Stundenwerte“): Stunden-Durchschnitte – grober, aber besser als nichts
    if (rows.length < 20) {
      const hr = db.prepare('SELECT hour, v_n, v_sum FROM probe_hourly WHERE probe_id = ? AND test_id = ? AND hour >= ? AND hour < ? AND v_n > 0')
        .all(probeId, testId, new Date(fromMs).toISOString().slice(0, 13), new Date(toMs).toISOString().slice(0, 13)).map(r => [Date.parse(`${r.hour}:30:00Z`), r.v_sum / r.v_n]);
      if (hr.length > rows.length) { rows = hr; fromHourly = true; }
    }
    if (rows.length < (fromHourly ? 6 : 20)) fail(T('Zu wenige erfolgreiche Messungen im Zeitraum ({0}) – mindestens 20 nötig', rows.length));
    const by = new Map();
    const tz = probeTz(probeRow(probeId));
    for (const [ms, v] of rows) { const k = slotOf(ms, weekdays, tz); (by.get(k) || by.set(k, []).get(k)).push(v); }
    const slots = {};
    for (const [k, vals] of by) slots[k] = statsOf(vals);
    return { slots, all: statsOf(rows.map(r => r[1])), n: rows.length, weekdays: !!weekdays, hourly: fromHourly, unit: UNIT_OF[t.kind] || '', tz };
  }
  const rollCache = new Map();
  function baselineFor(t, probeId) {
    const cfg = effTh(t).bl;
    if (!cfg?.on) return null;
    const src = cfg.source && cfg.source !== 'self' ? Number(cfg.source) : probeId;
    if (cfg.period === 'snapshot') {
      const r = db.prepare('SELECT * FROM probe_baselines WHERE probe_id = ? AND test_id = ?').get(src, t.id);
      return r ? { cfg, src, kind: r.kind, from: r.from_at, to: r.to_at, ...json(r.data, {}) } : { cfg, src, missing: true };
    }
    const key = `${src}:${t.id}:${cfg.weekdays ? 1 : 0}`;
    const c = rollCache.get(key);
    if (c && Date.now() - c.at < 3600000) return c.v;
    const days = Math.min(14, settings().raw_days);
    const to = Date.now();
    let v;
    try { v = { cfg, src, kind: 'rolling', from: new Date(to - days * 86400000).toISOString(), to: new Date(to).toISOString(), ...computeBaseline(src, t.id, to - days * 86400000, to, cfg.weekdays) }; }
    catch (err) { v = { cfg, src, kind: 'rolling', missing: true, error: err.message }; }
    rollCache.set(key, { at: Date.now(), v });
    return v;
  }
  // ältere Schnappschüsse ohne Zone: wie bisher die des Leitstands
  const slotFor = (b, ms) => { const sl = b.slots?.[slotOf(ms, b.weekdays, b.tz || BL_TZ)]; return sl && sl.n >= 5 ? sl : b.all; };
  // Abweichung eines Werts von der Baseline: Stufe, Normalwert, Abweichung (σ oder %)
  function evalBaseline(t, probeId, value, ms) {
    if (value === null || value === undefined || !Number.isFinite(value)) return null;
    const b = baselineFor(t, probeId);
    if (!b || b.missing) return null;
    const sl = slotFor(b, ms);
    if (!sl) return null;
    const below = effTh(t).dir === 'below';
    const def = BL_DEF[b.cfg.method];
    const warn = b.cfg.warn ?? def.warn;
    const crit = b.cfg.crit ?? def.crit;
    let dev;
    if (b.cfg.method === 'pct') dev = sl.m > 0 ? ((value - sl.m) / sl.m) * 100 : 0;
    else dev = (value - sl.m) / Math.max(sl.s, sl.m * 0.05, 0.02);
    const d = below ? -dev : dev;
    return { level: d >= crit ? 'bad' : d >= warn ? 'warn' : 'ok', m: sl.m, p: sl.p, dev, method: b.cfg.method, warn, crit };
  }
  function baselineInfo(acc, probeId, testId) {
    const p = probeRow(probeId);
    need(acc, 'view', p.tenant_id);
    const t = testRow(testId);
    const snap = db.prepare('SELECT probe_id, test_id, kind, from_at, to_at, weekdays, n, created_at, data FROM probe_baselines WHERE probe_id = ? AND test_id = ?').get(p.id, t.id);
    const b = baselineFor(t, p.id);
    const prof = src => { if (!src?.slots) return null; const n = src.weekdays ? 168 : 24; return Array.from({ length: n }, (_, i) => src.slots[i] || null); };
    return {
      config: effTh(t).bl || null, defaults: BL_DEF, tz: probeTz(p), raw_days: settings().raw_days,
      active: b ? { kind: b.kind, src: b.src, from: b.from, to: b.to, n: b.n, missing: !!b.missing, error: b.error || '', weekdays: b.weekdays, hourly: !!b.hourly, all: b.all, profile: prof(b) } : null,
      snapshot: snap ? { kind: snap.kind, from: snap.from_at, to: snap.to_at, weekdays: !!snap.weekdays, n: snap.n, created_at: snap.created_at, profile: prof(json(snap.data, {})), all: json(snap.data, {}).all } : null
    };
  }
  function setBaseline(acc, probeId, testId, b) {
    const p = probeRow(probeId);
    need(acc, 'tests', p.tenant_id);
    const t = testRow(testId);
    const now = Date.now();
    const range = ['day', '7d', 'custom'].includes(b?.range) ? b.range : 'day';
    let from;
    let to;
    if (range === 'custom') {
      from = Date.parse(b.from); to = Date.parse(b.to);
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) fail(T('Zeitraum: von und bis angeben'));
      if (to - from > 31 * 86400000) fail(T('Zeitraum höchstens 31 Tage'));
    } else {
      // „Tag“ = die letzten vollen 24 Stunden, „7 Tage“ = die letzten 7 × 24 Stunden
      to = Math.floor(now / 3600000) * 3600000;
      from = to - (range === '7d' ? 7 : 1) * 86400000;
    }
    const weekdays = range !== 'day' && !!b?.weekdays;
    const d = computeBaseline(p.id, t.id, from, to, weekdays);
    db.prepare('INSERT OR REPLACE INTO probe_baselines (probe_id, test_id, kind, from_at, to_at, weekdays, data, n, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(p.id, t.id, range, new Date(from).toISOString(), new Date(to).toISOString(), weekdays ? 1 : 0, JSON.stringify(d), d.n, nowIso());
    note('Probe: Baseline gesetzt', `${p.name} · ${t.name}: ${new Date(from).toISOString().slice(0, 16)} – ${new Date(to).toISOString().slice(0, 16)} (${d.n} Werte)`, p.tenant_id);
    return baselineInfo(acc, p.id, t.id);
  }
  function removeBaseline(acc, probeId, testId) {
    const p = probeRow(probeId);
    need(acc, 'tests', p.tenant_id);
    db.prepare('DELETE FROM probe_baselines WHERE probe_id = ? AND test_id = ?').run(p.id, Number(testId));
    return { ok: true };
  }

  // ---------- Alarme: erst nach der Alarm-Dauer, Entwarnung erst nach der Entwarn-Dauer ----------
  const LV = { ok: 0, warn: 1, bad: 2 };
  const LOSS_KINDS = new Set(['ping', 'smoke', 'p2p', 'tcp']);
  // pk: { metric: 'loss' | 'value' | '', v, unit } – was die Spitze des Alarms misst
  function evalAlert(p, t, at, level, pk, message) {
    const value = pk?.v ?? null;
    if (level === 'none') return;
    const th = effTh(t);
    const breach = (th.breach_s ?? 0) * 1000;
    const clear = (th.clear_s ?? 0) * 1000;
    const atMs = Date.parse(at);
    let st = db.prepare('SELECT * FROM probe_alert_state WHERE probe_id = ? AND test_id = ?').get(p.id, t.id);
    if (!st) { st = { probe_id: p.id, test_id: t.id, level: 'ok', since: at, cand: null, cand_since: null, alert_id: null }; }
    if (st.since && atMs < Date.parse(st.since)) return; // älter als der bekannte Zustand (nachgereichte Werte)
    if (level === st.level) { st.cand = null; st.cand_since = null; }
    else {
      const up = LV[level] > LV[st.level];
      const candUp = st.cand ? LV[st.cand] > LV[st.level] : null;
      if (!st.cand || candUp !== up) st.cand_since = at;
      st.cand = up ? (st.cand && candUp ? (LV[level] > LV[st.cand] ? level : st.cand) : level) : level;
      if (atMs - Date.parse(st.cand_since) >= (up ? breach : clear)) {
        const to = up ? st.cand : level;
        if (to === 'ok') {
          if (st.alert_id) db.prepare('UPDATE probe_alerts SET ended_at = ?, last_value = ? WHERE id = ?').run(at, value, st.alert_id);
          db.prepare('DELETE FROM probe_mutes WHERE until_ok = 1 AND test_id = ? AND (probe_id = ? OR probe_id IS NULL)').run(t.id, p.id);
          st.alert_id = null;
        } else if (!st.alert_id) {
          st.alert_id = Number(db.prepare('INSERT INTO probe_alerts (probe_id, test_id, level, started_at, peak, last_value, message, metric, unit, muted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(p.id, t.id, to, st.cand_since, value, value, String(message || '').slice(0, 300), pk?.metric || '', pk?.unit || '', muteFor(p.id, t.id, to) || devInactive(t) || t.alarms === 0 ? 1 : 0).lastInsertRowid);
        } else if (LV[to] > LV[db.prepare('SELECT level FROM probe_alerts WHERE id = ?').get(st.alert_id)?.level || 'ok']) {
          db.prepare('UPDATE probe_alerts SET level = ?, message = ?, muted = ? WHERE id = ?').run(to, String(message || '').slice(0, 300), muteFor(p.id, t.id, to) || devInactive(t) || t.alarms === 0 ? 1 : 0, st.alert_id);
        }
        st.level = to; st.since = at; st.cand = null; st.cand_since = null;
      }
    }
    if (st.alert_id && value !== null && value !== undefined) {
      // Spitze nur für dieselbe Kennzahl; ein Alarm ohne Kennzahl (Ausfall zuerst) übernimmt die erste, die kommt
      const cur = db.prepare('SELECT metric FROM probe_alerts WHERE id = ?').get(st.alert_id)?.metric || '';
      if (!cur || cur === pk.metric) {
        const below = th.dir === 'below' && pk.metric === 'value';
        db.prepare(`UPDATE probe_alerts SET last_value = ?, metric = ?, unit = ?, peak = CASE WHEN peak IS NULL OR ? ${below ? '<' : '>'} peak THEN ? ELSE peak END WHERE id = ?`).run(value, pk.metric, pk.unit, value, value, st.alert_id);
      }
    }
    db.prepare(`INSERT INTO probe_alert_state (probe_id, test_id, level, since, cand, cand_since, alert_id) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (probe_id, test_id) DO UPDATE SET level = excluded.level, since = excluded.since, cand = excluded.cand, cand_since = excluded.cand_since, alert_id = excluded.alert_id`)
      .run(p.id, t.id, st.level, st.since, st.cand, st.cand_since, st.alert_id);
  }
  function alertStateOf(probeId, testId) {
    const st = db.prepare('SELECT * FROM probe_alert_state WHERE probe_id = ? AND test_id = ?').get(probeId, testId);
    if (!st) return null;
    const a = st.alert_id ? db.prepare('SELECT * FROM probe_alerts WHERE id = ?').get(st.alert_id) : null;
    return { level: st.level, since: st.since, pending: st.cand, pending_since: st.cand_since, alert: a ? { id: a.id, level: a.level, started_at: a.started_at, peak: a.peak, message: a.message, ack_at: a.ack_at || null, ack_by: a.ack_by || '', ack_note: a.ack_note || '' } : null };
  }
  // ---------- Stummschalten ----------
  const MUTE_MAX_MS = 400 * 86400000;
  const activeMutes = () => db.prepare('SELECT * FROM probe_mutes WHERE until_ok = 1 OR until > ?').all(new Date().toISOString());
  // wirksame Stummschaltung für Probe/Test und Stufe (bad braucht levels 'all')
  function muteFor(probeId, testId, level = null) {
    const now = new Date().toISOString();
    const rows = db.prepare('SELECT * FROM probe_mutes WHERE test_id = ? AND (probe_id = ? OR probe_id IS NULL) AND (until_ok = 1 OR until > ?) ORDER BY until_ok DESC, until DESC').all(Number(testId), Number(probeId), now);
    return rows.find(m => !level || level === 'warn' || m.levels === 'all') || null;
  }
  const pubMute = m => m && { id: m.id, probe_id: m.probe_id, test_id: m.test_id, levels: m.levels, until: m.until, until_ok: !!m.until_ok, note: m.note, created_by: m.created_by, created_at: m.created_at };
  function mutes(acc) {
    return activeMutes().map(m => {
      const t = db.prepare('SELECT name, kind, tenant_id FROM probe_tests WHERE id = ?').get(m.test_id);
      const p = m.probe_id ? db.prepare('SELECT name, tenant_id FROM probes WHERE id = ?').get(m.probe_id) : null;
      if (!t || (m.probe_id && !p)) return null;
      if (!allowed(acc, 'view', p ? p.tenant_id : t.tenant_id ?? null)) return null;
      return { ...pubMute(m), test: t.name, kind: t.kind, probe: p?.name || null };
    }).filter(Boolean);
  }
  function addMute(acc, b = {}, user = '') {
    const t = testRow(b.test_id);
    const p = b.probe_id ? probeRow(b.probe_id) : null;
    need(acc, 'tests', p ? p.tenant_id : t.tenant_id ?? null);
    const levels = b.levels === 'warn' ? 'warn' : 'all';
    const untilOk = !!b.until_ok;
    let until = null;
    if (!untilOk) {
      const ms = Date.parse(b.until);
      if (!Number.isFinite(ms) || ms <= Date.now()) fail(T('Ende der Stummschaltung muss in der Zukunft liegen'));
      until = new Date(Math.min(ms, Date.now() + MUTE_MAX_MS)).toISOString();
    }
    const note = String(b.note ?? '').trim().slice(0, 300);
    // gleiche Stummschaltung (Probe/Test) ersetzen statt stapeln
    db.prepare('DELETE FROM probe_mutes WHERE test_id = ? AND probe_id IS ?').run(t.id, p ? p.id : null);
    const id = Number(db.prepare('INSERT INTO probe_mutes (probe_id, test_id, levels, until, until_ok, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(p ? p.id : null, t.id, levels, until, untilOk ? 1 : 0, note, String(user || ''), new Date().toISOString()).lastInsertRowid);
    // laufender Alarm passender Stufe: gleich als stumm markieren
    for (const a of db.prepare(`SELECT id, level FROM probe_alerts WHERE test_id = ? ${p ? 'AND probe_id = ?' : ''} AND ended_at IS NULL`).all(...[t.id, ...(p ? [p.id] : [])])) {
      if (levels === 'all' || a.level === 'warn') db.prepare('UPDATE probe_alerts SET muted = 1 WHERE id = ?').run(a.id);
    }
    note0('Probes: Stummgeschaltet', `${t.name} · ${p ? p.name : T('alle Probes')} – ${levels === 'warn' ? T('nur Warnungen') : T('Warnungen und Fehler')}, ${untilOk ? T('bis wieder in Ordnung') : T('bis {0}', until)}${note ? ` – ${note}` : ''}`, p ? p.tenant_id : t.tenant_id ?? null);
    return pubMute(db.prepare('SELECT * FROM probe_mutes WHERE id = ?').get(id));
  }
  function removeMute(acc, id) {
    const m = db.prepare('SELECT * FROM probe_mutes WHERE id = ?').get(Number(id));
    if (!m) return { ok: true };
    const t = db.prepare('SELECT name, tenant_id FROM probe_tests WHERE id = ?').get(m.test_id);
    const p = m.probe_id ? db.prepare('SELECT name, tenant_id FROM probes WHERE id = ?').get(m.probe_id) : null;
    need(acc, 'tests', p ? p.tenant_id : t?.tenant_id ?? null);
    db.prepare('DELETE FROM probe_mutes WHERE id = ?').run(m.id);
    note0('Probes: Stummschaltung aufgehoben', `${t?.name || '?'} · ${p ? p.name : T('alle Probes')}`, p ? p.tenant_id : t?.tenant_id ?? null);
    return { ok: true };
  }
  // Obergrenze: beendete, nicht quittierte Alarme zählen und stehen in der Testzeile höchstens so lange
  const ACK_MAX_MS = 7 * 86400000;
  function ackAlerts(acc, b = {}, user = '') {
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Number.isSafeInteger))].slice(0, 2000);
    if (!ids.length) fail(T('Keine Alarme gewählt'));
    const undo = !!b.undo;
    const note = undo ? '' : String(b.note ?? '').trim().slice(0, 300);
    const now = new Date().toISOString();
    let n = 0;
    const byTenant = new Map();
    for (const id of ids) {
      const r = db.prepare('SELECT a.id, a.ack_at, p.tenant_id, p.name AS probe, t.name AS test FROM probe_alerts a JOIN probes p ON p.id = a.probe_id JOIN probe_tests t ON t.id = a.test_id WHERE a.id = ?').get(id);
      if (!r) continue;
      need(acc, 'tests', r.tenant_id);
      if (undo ? !r.ack_at : r.ack_at) continue;
      db.prepare('UPDATE probe_alerts SET ack_at = ?, ack_by = ?, ack_note = ? WHERE id = ?').run(undo ? null : now, undo ? '' : String(user || ''), note, id);
      n++;
      const k = r.tenant_id ?? null;
      if (!byTenant.has(k)) byTenant.set(k, []);
      byTenant.get(k).push(`${r.test} · ${r.probe}`);
    }
    for (const [tid, list] of byTenant) note0(undo ? 'Probes: Quittierung aufgehoben' : 'Probes: Alarme quittiert', `${list.slice(0, 10).join(', ')}${list.length > 10 ? ` +${list.length - 10}` : ''}${note ? ` – ${note}` : ''}`, tid);
    return { ok: true, changed: n };
  }
  // offene (nicht quittierte) Alarme: laufende immer, beendete der letzten 7 Tage
  function unackedCount(acc) {
    const since = new Date(Date.now() - ACK_MAX_MS).toISOString();
    return db.prepare('SELECT a.id, p.tenant_id FROM probe_alerts a JOIN probes p ON p.id = a.probe_id WHERE a.ack_at IS NULL AND a.muted = 0 AND (a.ended_at IS NULL OR a.ended_at >= ?)').all(since).filter(r => allowed(acc, 'view', r.tenant_id)).length;
  }
  function alerts(acc, q = {}) {
    const days = Math.min(400, Math.max(1, Number(q.days) || 30));
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const rows = db.prepare(`SELECT a.*, p.name AS probe, p.tenant_id AS ptid, t.name AS test, t.kind, t.interval_s, t.device_id, (SELECT name FROM devices WHERE id = t.device_id) AS device FROM probe_alerts a JOIN probes p ON p.id = a.probe_id JOIN probe_tests t ON t.id = a.test_id
      WHERE (a.ended_at IS NULL OR a.started_at >= ?) ${q.probe ? 'AND a.probe_id = ?' : ''} ORDER BY a.ended_at IS NOT NULL, a.started_at DESC LIMIT 1000`).all(...[since, ...(q.probe ? [Number(q.probe)] : [])]);
    return rows.filter(r => allowed(acc, 'view', r.ptid)).map(r => ({ id: r.id, probe_id: r.probe_id, probe: r.probe, test_id: r.test_id, test: r.test, kind: r.kind, level: r.level, device_id: r.device_id ?? null, device: r.device || null,
      started_at: r.started_at, ended_at: r.ended_at, peak: r.peak, last_value: r.last_value, message: r.message, metric: r.metric || '', unit: r.unit || '', interval_s: r.interval_s, tz: tzOfProbe(r.probe_id), ack_at: r.ack_at || null, ack_by: r.ack_by || '', ack_note: r.ack_note || '', muted: !!r.muted,
      duration_s: Math.round(((r.ended_at ? Date.parse(r.ended_at) : Date.now()) - Date.parse(r.started_at)) / 1000) }));
  }

  // ---------- Kennzahlen: Stunden-, Tages-, Wochenwerte (Max, Ø, Min) mit Überschreitungen und Prognose ----------
  // Lineare Regression über die Perioden; Band = Streuung der Abweichungen. Gibt Werte für die nächsten Perioden und
  // wann die Linie voraussichtlich einen Grenzwert erreicht.
  function regression(pts) {
    const n = pts.length;
    if (n < 3) return null;
    const mx = pts.reduce((a, q) => a + q.x, 0) / n;
    const my = pts.reduce((a, q) => a + q.y, 0) / n;
    let sxx = 0; let sxy = 0;
    for (const q of pts) { sxx += (q.x - mx) ** 2; sxy += (q.x - mx) * (q.y - my); }
    if (!sxx) return null;
    const slope = sxy / sxx;
    const icpt = my - slope * mx;
    const sd = Math.sqrt(pts.reduce((a, q) => a + (q.y - (icpt + slope * q.x)) ** 2, 0) / Math.max(1, n - 2));
    return { slope, icpt, sd, at: x => icpt + slope * x };
  }
  function kpi(acc, probeId, testId, q = {}) {
    const p = probeRow(probeId);
    need(acc, 'view', p.tenant_id);
    const t = testRow(testId);
    const period = ['hour', 'day', 'week'].includes(q.period) ? q.period : 'day';
    const stat = ['max', 'avg', 'min'].includes(q.stat) ? q.stat : 'max';
    const tz = Math.max(-840, Math.min(840, Number(q.tz) || 0)); // Minuten wie getTimezoneOffset()
    const days = Math.min(period === 'hour' ? 31 : 400, Math.max(1, Number(q.days) || (period === 'hour' ? 7 : period === 'day' ? 60 : 365)));
    const sinceHour = new Date(Date.now() - days * 86400000).toISOString().slice(0, 13);
    const vi = q.value !== undefined && q.value !== '' ? Number(q.value) : null;
    const rows = vi !== null
      ? db.prepare('SELECT hour, n AS vn, sum AS vsum, min AS vmin, max AS vmax FROM probe_value_hourly WHERE probe_id = ? AND test_id = ? AND idx = ? AND hour >= ? ORDER BY hour').all(p.id, t.id, vi, sinceHour)
      : db.prepare('SELECT hour, v_n AS vn, v_sum AS vsum, v_min AS vmin, v_max AS vmax, n, ok_n FROM probe_hourly WHERE probe_id = ? AND test_id = ? AND hour >= ? ORDER BY hour').all(p.id, t.id, sinceHour);
    const len = period === 'hour' ? 3600000 : period === 'day' ? 86400000 : 7 * 86400000;
    // Periodenbeginn in Ortszeit des Browsers (Wochen ab Montag)
    const startOf = ms => {
      const local = ms - tz * 60000;
      if (period === 'hour') return Math.floor(ms / 3600000) * 3600000;
      const day = Math.floor(local / 86400000) * 86400000;
      if (period === 'day') return day + tz * 60000;
      const dow = (new Date(day).getUTCDay() + 6) % 7;
      return day - dow * 86400000 + tz * 60000;
    };
    const m = new Map();
    for (const r of rows) {
      const k = startOf(Date.parse(`${r.hour}:00:00Z`));
      const b = m.get(k) || m.set(k, { n: 0, sum: 0, min: null, max: null, tn: 0, ok: 0 }).get(k);
      b.n += r.vn; b.sum += r.vsum;
      if (r.vmin !== null && (b.min === null || r.vmin < b.min)) b.min = r.vmin;
      if (r.vmax !== null && (b.max === null || r.vmax > b.max)) b.max = r.vmax;
      b.tn += r.n ?? r.vn; b.ok += r.ok_n ?? r.vn;
    }
    const cfg = vi !== null ? (mergedParams(t.kind, json(t.params, {})).values || [])[vi] || {} : null;
    const th = cfg ? { warn: cfg.warn, crit: cfg.crit, dir: cfg.dir || 'above' } : effTh(t);
    const below = th.dir === 'below';
    const hit = (v, x) => x !== undefined && x !== null && v !== null && (below ? v <= x : v >= x);
    const buckets = [...m].sort((a, b) => a[0] - b[0]).map(([k, b]) => {
      const v = !b.n ? null : stat === 'max' ? b.max : stat === 'min' ? b.min : b.sum / b.n;
      return { t: new Date(k).toISOString(), v, n: b.n, ok: b.tn ? b.ok / b.tn : null, level: hit(v, th.crit) ? 'bad' : hit(v, th.warn) ? 'warn' : v === null ? 'none' : 'ok' };
    });
    const vals = buckets.map(b => b.v).filter(v => v !== null);
    const now = Date.now();
    const reg = regression(buckets.filter(b => b.v !== null).map(b => ({ x: (Date.parse(b.t) - now) / len, y: b.v })));
    const ahead = period === 'hour' ? 24 : period === 'day' ? 14 : 8;
    let forecast = null;
    if (reg) {
      const last = Date.parse(buckets[buckets.length - 1].t);
      const fc = [];
      for (let i = 1; i <= ahead; i++) { const tt = last + i * len; const x = (tt - now) / len; fc.push({ t: new Date(tt).toISOString(), v: reg.at(x), lo: reg.at(x) - reg.sd, hi: reg.at(x) + reg.sd }); }
      // wann erreicht die Trendlinie den Grenzwert (höchstens ein Jahr voraus)?
      const eta = x => { if (x === undefined || x === null || !reg.slope) return null; const k = (x - reg.icpt) / reg.slope; if (k <= 0 || k * len > 365 * 86400000) return null; if (below ? reg.slope >= 0 : reg.slope <= 0) return null; return new Date(now + k * len).toISOString(); };
      forecast = { points: fc, slope: reg.slope, sd: reg.sd, warn_at: hit(reg.at(0), th.warn) ? 'now' : eta(th.warn), crit_at: hit(reg.at(0), th.crit) ? 'now' : eta(th.crit) };
    }
    return {
      period, stat, days, value: cfg ? { index: vi, label: cfg.label, unit: cfg.unit, kind: cfg.kind } : null, thresholds: th, buckets, forecast,
      summary: { max: vals.length ? Math.max(...vals) : null, min: vals.length ? Math.min(...vals) : null, avg: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null,
        warn: buckets.filter(b => b.level === 'warn').length, bad: buckets.filter(b => b.level === 'bad').length, periods: buckets.length },
      test: pubTest(t)
    };
  }
  // Ergebnisse einer Probe: je Test der letzte Wert und ein kurzer Verlauf (24 h, je Stunde)
  function probeDetail(acc, id) {
    const p = probeRow(id);
    need(acc, 'view', p.tenant_id);
    const ts = testsFor(p);
    const lasts = new Map(db.prepare('SELECT * FROM probe_last WHERE probe_id = ?').all(p.id).map(r => [r.test_id, r]));
    // kurzer Verlauf je Test: letzte 24 h aus den Einzelwerten, je halbe Stunde (gleich nach dem Einrichten schon sichtbar)
    const STEP = 30 * 60000;
    const t0 = Math.floor((Date.now() - 24 * 3600000) / STEP) * STEP;
    const byTest = new Map();
    const buckets = new Map();
    for (const r of db.prepare('SELECT test_id, at, ok, value, a1 FROM probe_results WHERE probe_id = ? AND at >= ?').iterate(p.id, new Date(t0).toISOString())) {
      const k = `${r.test_id}|${Math.floor(Date.parse(r.at) / STEP)}`;
      const e = buckets.get(k) || buckets.set(k, { test: r.test_id, i: Math.floor(Date.parse(r.at) / STEP), n: 0, ok: 0, vn: 0, vs: 0, an: 0, as: 0 }).get(k);
      e.n++; e.ok += r.ok;
      if (r.value !== null) { e.vn++; e.vs += r.value; }
      if (r.a1 !== null) { e.an++; e.as += r.a1; }
    }
    for (const e of [...buckets.values()].sort((a, b) => a.i - b.i)) (byTest.get(e.test) || byTest.set(e.test, []).get(e.test)).push({ t: new Date(e.i * STEP).toISOString(), avg: e.vn ? e.vs / e.vn : null, ok: e.ok / e.n, a1: e.an ? e.as / e.an : null });
    const healthSeries = db.prepare('SELECT at, data FROM probe_health WHERE probe_id = ? AND at >= ? ORDER BY at').all(p.id, new Date(Date.now() - 24 * 3600000).toISOString())
      .map(r => { const d = json(r.data, {}); return { t: r.at, cpu: d.cpu ?? null, mem: d.mem_total ? (1 - d.mem_avail / d.mem_total) * 100 : null, disk: d.disk_total ? (1 - d.disk_free / d.disk_total) * 100 : null, backlog: d.backlog ?? null }; });
    return {
      probe: publicProbe(p), health: healthSeries,
      tests: ts.map(t => {
        const l = lasts.get(t.id);
        const data = l ? json(l.data, {}) : {};
        const cfgs = (t.kind === 'api' || t.kind === 'snmp') ? mergedParams(t.kind, json(t.params, {})).values || [] : [];
        const raw = levelOf(t, l, p.id);
        const as = alertStateOf(p.id, t.id);
        // Grund für den Zustand (Grenzwert, Verlust, Baseline, Wert einer API/SNMP-Abfrage oder Fehler) und die wirksamen Grenzwerte
        const reason = !l || raw === 'ok' || raw === 'none' ? '' : !l.ok ? String(data.error || '').slice(0, 200) : stateReason(t, l, raw, p.id, data);
        const eth = effTh(t);
        // SNMP mit eingetragener Bandbreite: höchste Auslastung neu aus den Interfaces (wie beim Speichern neuer Messungen)
        const ld = l ? labelIfs(t, data) : data;
        const lastValue = l && t.kind === 'snmp' && !json(t.params, {}).no_interfaces && ifBwMap(t).size && (ld.interfaces || []).some(e => typeof e.util === 'number')
          ? Math.max(...ld.interfaces.filter(e => typeof e.util === 'number').map(e => e.util)) : l?.value;
        // zuletzt beendeter Alarm der letzten 24 h – damit ein kurzer Alarm in der Zeile sichtbar bleibt
        const ra = as?.alert ? null : db.prepare('SELECT id, level, started_at, ended_at, message FROM probe_alerts WHERE probe_id = ? AND test_id = ? AND ended_at IS NOT NULL AND ended_at >= ? AND ack_at IS NULL AND muted = 0 ORDER BY ended_at DESC LIMIT 1').get(p.id, t.id, new Date(Date.now() - ACK_MAX_MS).toISOString()) || null;
        // alle offenen (nicht quittierten) Alarme dieses Zeitraums – für die Liste beim Darüberfahren
        if (ra) {
          ra.list = db.prepare('SELECT id, level, started_at, ended_at, message FROM probe_alerts WHERE probe_id = ? AND test_id = ? AND ended_at IS NOT NULL AND ended_at >= ? AND ack_at IS NULL AND muted = 0 ORDER BY started_at DESC LIMIT 30')
            .all(p.id, t.id, new Date(Date.now() - ACK_MAX_MS).toISOString());
          ra.count = ra.list.length;
        }
        return { ...pubTest(t), recent_alert: ra, mute: pubMute(muteFor(p.id, t.id)), reason, th_eff: { warn: eth.warn, crit: eth.crit, loss_warn: eth.loss_warn, loss_crit: eth.loss_crit, dir: eth.dir }, baseline: l?.ok ? evalBaseline(t, p.id, l.value, Date.parse(l.at)) : null, last: l ? { at: l.at, ok: !!l.ok, value: lastValue, a1: l.a1, a2: l.a2, data: ld } : null, level: as && raw !== 'none' ? as.level : raw, raw_level: raw, alert: as, spark: byTest.get(t.id) || [],
          value_cfg: cfgs.map(c => ({ label: c.label, unit: c.unit, kind: c.kind, warn: c.warn, crit: c.crit, dir: c.dir, ok: c.ok })), value_levels: l ? valueLevels(t, data) : [] };
      })
    };
  }
  // Verlauf eines Tests auf einer Probe: bis 2 Tage aus den Rohwerten (5/15 Minuten), darüber je Stunde/6 Stunden
  // SNMP je Interface: aus den Einzelwerten (so lange sie aufbewahrt werden) – Ein/Aus in bit/s und Auslastung
  // Eigene Namen für Interfaces: „3 = Internet, igb1 = LAN“ – Schlüssel ist Index oder Name (Groß/klein egal)
  function cleanIfLabels(v) {
    const out = [];
    for (const part of String(v || '').split(/[,\n]/)) {
      const m = part.match(/^\s*([^=]+?)\s*=\s*(.+?)\s*$/);
      if (!part.trim()) continue;
      if (!m) fail(T('Eigene Namen: je Eintrag „Index oder Name = Bezeichnung“, z. B. 3 = Internet'));
      if (m[1].length > 40 || m[2].length > 40) fail(T('Eigene Namen: höchstens 40 Zeichen je Teil'));
      out.push(`${m[1]} = ${m[2].replace(/[<>]/g, '')}`);
    }
    return out.slice(0, 64).join(', ');
  }
  // Bandbreite je Interface (Vertrag statt Port), Mbit/s ein/aus: „igb0 = 300/50“, „1 = 1000“ (beide gleich)
  function cleanIfBw(v) {
    const out = [];
    for (const part of String(v || '').split(/[,\n]/)) {
      if (!part.trim()) continue;
      const m = part.match(/^\s*([^=]{1,40}?)\s*=\s*([\d.]+)\s*(?:\/\s*([\d.]+))?\s*$/);
      if (!m || !(Number(m[2]) > 0) || (m[3] !== undefined && !(Number(m[3]) > 0))) fail(T('Bandbreite: je Eintrag „Index oder Name = ein/aus“ in Mbit/s, z. B. igb0 = 300/50'));
      out.push(`${m[1]} = ${Number(m[2])}/${Number(m[3] ?? m[2])}`);
    }
    return out.slice(0, 64).join(', ');
  }
  function ifBwMap(t) {
    const m = new Map();
    for (const part of String(json(t.params, {}).if_bw || '').split(',')) {
      const x = part.match(/^\s*(.+?)\s*=\s*([\d.]+)\/([\d.]+)\s*$/);
      if (x) m.set(x[1].toLowerCase(), { in: Number(x[2]), out: Number(x[3]) });
    }
    return m;
  }
  const ifBw = (m, e) => (e && m.size ? m.get(String(e.idx).toLowerCase()) || m.get(String(e.name || '').toLowerCase()) || null : null);
  // beim Speichern: Auslastung gegen die eingetragene Bandbreite (je Richtung) statt gegen die Port-Geschwindigkeit
  function applyBw(t, d, value) {
    if (t?.kind !== 'snmp' || !d?.interfaces?.length) return value;
    const m = ifBwMap(t);
    if (!m.size) return value;
    let worst = null;
    for (const e of d.interfaces) {
      const bw = ifBw(m, e);
      if (bw) {
        e.bw_in = bw.in; e.bw_out = bw.out;
        if (typeof e.in_bps === 'number') {
          const ui = e.in_bps / (bw.in * 1e6) * 100;
          const uo = typeof e.out_bps === 'number' ? e.out_bps / (bw.out * 1e6) * 100 : 0;
          e.util = Math.round(Math.max(ui, uo) * 100) / 100;
        }
      }
      if (typeof e.util === 'number') worst = worst === null ? e.util : Math.max(worst, e.util);
    }
    return json(t.params, {}).no_interfaces ? value : worst ?? value;
  }
  function ifLabelMap(t) {
    const m = new Map();
    for (const part of String(json(t.params, {}).if_labels || '').split(',')) {
      const i = part.indexOf('=');
      if (i > 0) m.set(part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim());
    }
    return m;
  }
  const ifLabel = (m, e) => (e && m.size ? m.get(String(e.idx).toLowerCase()) || m.get(String(e.name || '').toLowerCase()) || '' : '');
  // eigene Namen in die Interfaces eines Messwerts eintragen (nur für die Anzeige)
  function labelIfs(t, d) {
    if (t.kind !== 'snmp' || !d?.interfaces?.length) return d;
    const m = ifLabelMap(t);
    const bw = ifBwMap(t);
    for (const e of d.interfaces) {
      const l = ifLabel(m, e); if (l) e.label = l;
      const b = ifBw(bw, e);
      if (b) {
        e.bw_in = b.in; e.bw_out = b.out;
        // Auslastung mit der jetzt eingetragenen Bandbreite (auch für Messungen von vor der Eintragung)
        if (typeof e.in_bps === 'number') e.util = Math.round(Math.max(e.in_bps / (b.in * 1e6), (e.out_bps || 0) / (b.out * 1e6)) * 10000) / 100;
      }
    }
    return d;
  }
  function ifaceSeries(p, t, W, iface) {
    const raw = settings().raw_days;
    const from = Math.max(W.from, Date.now() - raw * 86400000);
    const hh = Math.max(0, (W.to - from) / 3600000);
    const bucketMs = bucketFor(W, t.interval_s);
    const m = new Map();
    const labels = ifLabelMap(t);
    const bws = ifBwMap(t);
    let info = null;
    for (const r of db.prepare('SELECT at, ok, data FROM probe_results WHERE probe_id = ? AND test_id = ? AND excluded = 0 AND at >= ? AND at <= ? ORDER BY at').iterate(p.id, t.id, new Date(from).toISOString(), new Date(W.to).toISOString())) {
      const d = json(r.data, {});
      const e = (d.interfaces || []).find(x => String(x.idx) === String(iface));
      if (!e) continue;
      info = { idx: e.idx, name: e.name, alias: e.alias, speed: e.speed, label: ifLabel(labels, e), bw: ifBw(bws, e) };
      if (e.in_bps === null || e.in_bps === undefined) continue;
      const k = Math.floor(Date.parse(r.at) / bucketMs) * bucketMs;
      const b = m.get(k) || m.set(k, { n: 0, in: 0, out: 0, inMax: 0, outMax: 0, util: [], uIn: [], uOut: [], err: null, disc: null }).get(k);
      b.n++; b.ts = (b.ts || 0) + Date.parse(r.at); b.in += e.in_bps; b.out += e.out_bps || 0; b.inMax = Math.max(b.inMax, e.in_bps); b.outMax = Math.max(b.outMax, e.out_bps || 0);
      // Fehler und Verworfene (Zuwachs seit der Messung davor, ein + aus) je Abschnitt aufsummiert
      if (typeof e.in_err === 'number' || typeof e.out_err === 'number') b.err = (b.err || 0) + (e.in_err || 0) + (e.out_err || 0);
      if (typeof e.in_disc === 'number' || typeof e.out_disc === 'number') b.disc = (b.disc || 0) + (e.in_disc || 0) + (e.out_disc || 0);
      // Auslastung mit der jetzt eingetragenen Bandbreite (je Richtung) rechnen – gilt so auch rückwirkend für den Verlauf
      // je Richtung gegen ihre Bandbreite (eingetragen, sonst Port-Geschwindigkeit); im Abschnitt gemittelt wie der Durchsatz
      const bw = ifBw(bws, e);
      const capIn = bw ? bw.in : e.speed; const capOut = bw ? bw.out : e.speed;
      const uIn = capIn > 0 ? e.in_bps / (capIn * 1e6) * 100 : null;
      const uOut = capOut > 0 ? (e.out_bps || 0) / (capOut * 1e6) * 100 : null;
      if (uIn !== null) b.uIn.push(uIn);
      if (uOut !== null) b.uOut.push(uOut);
      const util = bw ? Math.max(uIn ?? 0, uOut ?? 0) : e.util;
      if (util !== null && util !== undefined) b.util.push(Math.round(util * 100) / 100);
    }
    const points = [...m].sort((a, b) => a[0] - b[0]).map(([k, b]) => ({ t: new Date(k).toISOString(), tm: tmOf(b.ts, b.n), n: b.n, ok: 1, in: b.in / b.n, out: b.out / b.n, inMax: b.inMax, outMax: b.outMax, util: b.util.length ? Math.max(...b.util) : null, util_in: b.uIn.length ? Math.round(b.uIn.reduce((a, c) => a + c, 0) / b.uIn.length * 100) / 100 : null, util_out: b.uOut.length ? Math.round(b.uOut.reduce((a, c) => a + c, 0) / b.uOut.length * 100) / 100 : null, err: b.err, disc: b.disc }));
    return { hours: W.h, bucketMs, iface: info, points, test: pubTest(t), limited: from > W.from + 60000, ...winOut(W) };
  }
  // Datenvolumen je Interface im Zeitraum: Durchsatz × Zeit bis zur nächsten Messung (= Zählerzuwachs).
  // Lücken (Probe aus, Gerät nicht erreichbar) zählen nicht mit – dafür steht dabei, wie viel des Zeitraums erfasst ist.
  const volCache = new Map();
  function ifVolumes(acc, probeId, testId, hours, from, to) {
    const p = probeRow(probeId);
    need(acc, 'view', p.tenant_id);
    const t = testRow(testId);
    if (t.kind !== 'snmp') fail(T('Nur für SNMP-Tests'));
    const W = winOf(hours, from, to);
    const raw = settings().raw_days;
    const a = Math.max(W.from, Date.now() - raw * 86400000);
    const key = `${p.id}:${t.id}:${Math.floor(a / 60000)}:${Math.floor(W.to / 60000)}`;
    const c = volCache.get(key);
    if (c && Date.now() - c.at < 60000) return c.v;
    const maxGap = Math.max(180, (t.interval_s || 60) * 3) * 1000;
    const out = {};
    let prev = null;
    let covered = 0;
    for (const r of db.prepare('SELECT at, data FROM probe_results WHERE probe_id = ? AND test_id = ? AND excluded = 0 AND at >= ? AND at <= ? ORDER BY at').iterate(p.id, t.id, new Date(a).toISOString(), new Date(W.to).toISOString())) {
      const at = Date.parse(r.at);
      const d = json(r.data, {});
      // die Rate einer Messung gilt für die Zeit seit der Messung davor
      const dt = prev !== null && at - prev > 0 && at - prev <= maxGap ? (at - prev) / 1000 : 0;
      prev = at;
      if (!dt) continue;
      let any = false;
      for (const e of d.interfaces || []) {
        if (typeof e.in_bps !== 'number') continue;
        const o = out[e.idx] || (out[e.idx] = { in: 0, out: 0, s: 0 });
        o.in += (e.in_bps * dt) / 8; o.out += ((e.out_bps || 0) * dt) / 8; o.s += dt;
        any = true;
      }
      if (any) covered += dt;
    }
    const v = { ...winOut(W), span_s: (W.to - W.from) / 1000, covered_s: Math.round(covered), limited: a > W.from + 60000,
      ifaces: Object.fromEntries(Object.entries(out).map(([k, o]) => [k, { in: Math.round(o.in), out: Math.round(o.out), covered_s: Math.round(o.s) }])) };
    volCache.set(key, { at: Date.now(), v });
    if (volCache.size > 200) volCache.delete(volCache.keys().next().value);
    return v;
  }
  // Verlauf eines einzelnen Werts (API oder eigene SNMP-Werte) aus den Einzelwerten
  function valueSeries(p, t, W, idx) {
    const from = Math.max(W.from, Date.now() - settings().raw_days * 86400000);
    const hh = W.h;
    const bucketMs = bucketFor(W, t.interval_s);
    const m = new Map();
    for (const r of db.prepare('SELECT at, ok, data FROM probe_results WHERE probe_id = ? AND test_id = ? AND excluded = 0 AND at >= ? AND at <= ? ORDER BY at').iterate(p.id, t.id, new Date(from).toISOString(), new Date(W.to).toISOString())) {
      const v = (json(r.data, {}).values || [])[idx];
      const k = Math.floor(Date.parse(r.at) / bucketMs) * bucketMs;
      const b = m.get(k) || m.set(k, { n: 0, ok: 0, vs: [] }).get(k);
      b.n++; b.ts = (b.ts || 0) + Date.parse(r.at); b.ok += r.ok && v && !v.error ? 1 : 0;
      if (v && typeof v.value === 'number') b.vs.push(v.value);
    }
    const allV = [...m.values()].flatMap(b => b.vs);
    const stats = rangeStats(allV, [...m.values()].reduce((a, b) => a + b.n, 0), [...m.values()].reduce((a, b) => a + b.ok, 0), { src: 'raw' });
    const points = [...m].sort((a, b) => a[0] - b[0]).map(([k, b]) => ({ t: new Date(k).toISOString(), tm: tmOf(b.ts, b.n), n: b.n, ok: b.ok / b.n, avg: b.vs.length ? b.vs.reduce((x, y) => x + y, 0) / b.vs.length : null, min: b.vs.length ? Math.min(...b.vs) : null, max: b.vs.length ? Math.max(...b.vs) : null, p95: b.vs.length ? quant(b.vs.slice().sort((x, y) => x - y), 0.95) : null }));
    const cfg = (mergedParams(t.kind, json(t.params, {})).values || [])[idx] || null;
    return { hours: hh, bucketMs, stats, value: cfg ? { index: idx, label: cfg.label, unit: cfg.unit, warn: cfg.warn, crit: cfg.crit, dir: cfg.dir, kind: cfg.kind } : null, points, test: pubTest(t), limited: from > W.from + 60000, ...winOut(W) };
  }
  // Zeitanteile einer Messung (für das gestapelte Diagramm): Teile ergeben zusammen die Gesamtzeit
  const PHASE_KINDS = new Set(['http', 'dns', 'ldap', 'smtp', 'radius', 'ntp', 'ssh']);
  function phasesOf(kind, d, value) {
    if (value === null || value === undefined) return null;
    const L = d.layers || {};
    const pos = v => (Number.isFinite(v) ? Math.max(0, v) : null);
    if (kind === 'http') {
      if (d.ttfb === undefined) return null;
      const o = { dns: pos(d.dns), connect: pos(d.connect), tls: pos(d.tls ?? 0), ttfb: pos(d.ttfb), download: pos(d.download) };
      return Object.values(o).every(v => v !== null) ? o : null;
    }
    const net = L.l3?.ok ? Math.min(Number(L.l3.rtt) || 0, value) : null;
    // ohne Ping-Antwort (Ziel verwirft ICMP): ganze Antwortzeit als ein Anteil, damit die Messung nicht fehlt
    if (kind === 'dns' || kind === 'radius' || kind === 'ntp') return net === null ? { whole: Math.max(0, value) } : { net, server: Math.max(0, value - net) };
    if (kind === 'ldap') {
      const c = L.l4?.ok ? pos(Number(L.l4.ms)) : null;
      if (c === null || d.bind === undefined || d.search === undefined) return null;
      return { connect: c, bind: pos(d.bind), search: pos(d.search), rest: Math.max(0, value - c - d.bind - d.search) };
    }
    if (kind === 'ssh') {
      const c = L.l4?.ok ? pos(Number(L.l4.ms)) : null;
      if (c === null || d.login_ms === undefined) return null;
      return { connect: c, login: Math.max(0, d.login_ms - c), command: pos(d.command_ms ?? 0) };
    }
    if (kind === 'smtp') {
      const c = L.l4?.ok ? pos(Number(L.l4.ms)) : null;
      if (c === null || d.banner_ms === undefined) return null;
      return { connect: c, banner: Math.max(0, d.banner_ms - c), dialog: Math.max(0, value - d.banner_ms) };
    }
    return null;
  }
  const LKEYS = ['g_ok', 'l3_ok', 'l4_ok'];
  const MKEYS = ['g_ms', 'l3_ms', 'l4_ms'];
  // Schichten je Abschnitt: Anteil erreicht (0–1, null = nicht gemessen) und mittlere Zeit
  const layerPoint = (L, M) => {
    if (!L.some(([n]) => n) && !M.some(([n]) => n)) return {};
    const o = {};
    ['gw', 'l3', 'l4'].forEach((k, i) => { o[k] = L[i][0] ? L[i][1] / L[i][0] : null; o[`${k}_ms`] = M[i][0] ? M[i][1] / M[i][0] : null; });
    return o;
  };
  // Baseline als Band je Abschnitt (Normalwert und 95 %) für den Verlauf
  function baselineBand(t, probeId, points, bucketMs, hoursOf, W = null) {
    const b = baselineFor(t, probeId);
    if (!b) return {};
    if (b.missing) return { baseline: { missing: true, kind: b.kind, error: b.error || '' } };
    for (const q of points) { const sl = slotFor(b, Date.parse(q.t) + bucketMs / 2); if (sl) { q.bl = sl.m; q.bl95 = sl.p; } }
    // durchgehendes Band über den ganzen Zeitraum (je Stunde), auch wo gerade keine Messung ist
    const band = [];
    const end = W ? W.to : Date.now();
    const start = W ? W.from : end - hoursOf * 3600000;
    for (let ms = Math.floor(start / 3600000) * 3600000; ms <= end; ms += 3600000) {
      const sl = slotFor(b, ms + 1800000);
      if (sl) band.push({ t: new Date(ms).toISOString(), m: sl.m, p: sl.p });
    }
    return { baseline: { kind: b.kind, from: b.from, to: b.to, n: b.n, method: b.cfg.method, src: b.src, weekdays: b.weekdays, band } };
  }
  // mittlerer Messzeitpunkt eines Abschnitts – dort sitzt der Punkt im Diagramm (eine einzelne Messung genau auf ihrer Zeit)
  const tmOf = (ts, n) => (n ? new Date(Math.round(ts / n)).toISOString() : undefined);
  const quant = (a, q) => { if (!a.length) return null; const i = (a.length - 1) * q; const lo = Math.floor(i); const hi = Math.ceil(i); return a[lo] + (a[hi] - a[lo]) * (i - lo); };
  // Abschnitt eines Verlaufs: so fein wie der Messabstand, höchstens ~400 Abschnitte im Zeitraum, auf dem Raster der Uhr
  // (09:00, 09:05 …). Ab 15 s – bei Tests mit 15 oder 30 s Abstand sieht man in kurzen Zeiträumen jede Messung.
  const NICE_MS = [15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 7 * 86400, 30 * 86400].map(x => x * 1000);
  const MAX_SPAN_H = 24 * 366 * 20;
  // ---------- Tageswerte ----------
  // Ein „Tag“ ist der Tag am Standort der Probe (Zeitzone des Standorts, sonst die des Leitstands) – mit Sommerzeit
  const DAY = 86400000;
  const zFmts = new Map();
  const zFmtOf = tz => {
    let f = zFmts.get(tz);
    if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }); zFmts.set(tz, f); }
    return f;
  };
  const zParts = (ms, tz) => Object.fromEntries(zFmtOf(tz).formatToParts(ms).filter(x => x.type !== 'literal').map(x => [x.type, Number(x.value)]));
  const zOffS = (ms, tz) => { const p = zParts(ms, tz); return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute) - Math.floor(ms / 60000) * 60000; };
  const localDay = (ms, tz) => { const p = zParts(ms, tz); return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`; };
  // Mitternacht (Ortszeit) des Tages, in dem ms liegt
  const midnightOf = (ms, tz) => { const p = zParts(ms, tz); const l = Date.UTC(p.year, p.month - 1, p.day); const g = l - zOffS(l, tz); return l - zOffS(g, tz); };
  // Zeitzone je Probe (für viele Zeilen auf einmal gemerkt)
  const tzOfProbe = (() => { let c = { at: 0, m: new Map() }; return pid => { if (Date.now() - c.at > 60000) c = { at: Date.now(), m: new Map() }; if (!c.m.has(pid)) c.m.set(pid, probeTz(db.prepare('SELECT * FROM probes WHERE id = ?').get(pid))); return c.m.get(pid); }; })();
  const DCOLS = ['n', 'ok_n', 'v_n', 'v_sum', 'a1_n', 'a1_sum', 'a2_n', 'a2_sum', ...HL];
  // Stundenwerte ab einem Zeitpunkt zu Tagen zusammenfassen (optional nur eine Probe, optional ein Test)
  function dailyAgg(sinceMs, pid = null, tid = null) {
    const where = ['hour >= ?']; const args = [new Date(sinceMs).toISOString().slice(0, 13)];
    if (pid !== null) { where.push('probe_id = ?'); args.push(pid); }
    if (tid !== null) { where.push('test_id = ?'); args.push(tid); }
    const m = new Map();
    for (const r of db.prepare(`SELECT probe_id, test_id, hour, v_min, v_max, ${DCOLS.join(', ')} FROM probe_hourly WHERE ${where.join(' AND ')}`).iterate(...args)) {
      const ms = Date.parse(`${r.hour}:00:00Z`);
      const tz = tzOfProbe(r.probe_id);
      const day = localDay(ms, tz);
      const k = `${r.probe_id}|${r.test_id}|${day}`;
      let e = m.get(k);
      if (!e) { e = { probe_id: r.probe_id, test_id: r.test_id, day, tz, start: midnightOf(ms, tz), v_min: null, v_max: null, ...Object.fromEntries(DCOLS.map(c => [c, 0])) }; m.set(k, e); }
      for (const c of DCOLS) e[c] += r[c] || 0;
      if (r.v_min !== null) e.v_min = e.v_min === null ? r.v_min : Math.min(e.v_min, r.v_min);
      if (r.v_max !== null) e.v_max = e.v_max === null ? r.v_max : Math.max(e.v_max, r.v_max);
    }
    return m;
  }
  // Tageswerte nachführen – nur ganze Tage: Tage, deren Mitternacht vor dem gelesenen Bereich liegt, bleiben, wie sie sind
  // (bei sinceMs = 0 alles). Mit pid: ab Mitternacht des Tages in der Zeitzone dieser Probe.
  function rollupDaily(sinceMs, pid = null, tid = null) {
    const h0 = Math.floor(sinceMs / 3600000) * 3600000;
    const from = !sinceMs ? 0 : pid !== null ? midnightOf(h0, tzOfProbe(pid)) : h0 - 26 * 3600000;
    const m = dailyAgg(from, pid, tid);
    if (!m.size) return;
    const st = db.prepare(`INSERT OR REPLACE INTO probe_daily (probe_id, test_id, day, start, tz, v_min, v_max, ${DCOLS.join(', ')}) VALUES (?, ?, ?, ?, ?, ?, ?, ${DCOLS.map(() => '?').join(', ')})`);
    inTx(() => { for (const e of m.values()) if (!from || e.start >= from) st.run(e.probe_id, e.test_id, e.day, new Date(e.start).toISOString(), e.tz, e.v_min, e.v_max, ...DCOLS.map(c => e[c])); });
  }
  // Zeitzone des Standorts geändert (Probe umgezogen oder Standort neu eingestellt): die Tage, für die es noch
  // Stundenwerte gibt, in der neuen Zone neu rechnen – ältere Tage bleiben, wie sie waren
  function ensureDailyTz(pid) {
    const tz = tzOfProbe(pid);
    const first = db.prepare('SELECT MIN(hour) AS h FROM probe_hourly WHERE probe_id = ?').get(pid)?.h;
    if (!first) return;
    const fromMs = Date.parse(`${first}:00:00Z`);
    if (!db.prepare('SELECT 1 FROM probe_daily WHERE probe_id = ? AND start >= ? AND tz != ? LIMIT 1').get(pid, new Date(fromMs - DAY).toISOString(), tz)) return;
    inTx(() => db.prepare('DELETE FROM probe_daily WHERE probe_id = ? AND start >= ?').run(pid, new Date(fromMs - DAY).toISOString()));
    const m = dailyAgg(fromMs - DAY, pid);
    const st = db.prepare(`INSERT OR REPLACE INTO probe_daily (probe_id, test_id, day, start, tz, v_min, v_max, ${DCOLS.join(', ')}) VALUES (?, ?, ?, ?, ?, ?, ?, ${DCOLS.map(() => '?').join(', ')})`);
    inTx(() => { for (const e of m.values()) st.run(e.probe_id, e.test_id, e.day, new Date(e.start).toISOString(), e.tz, e.v_min, e.v_max, ...DCOLS.map(c => e[c])); });
  }
  // Tageswerte eines Tests im Zeitraum – die letzten zwei Tage frisch aus den Stundenwerten
  function dailyRows(pid, tid, fromMs, toMs) {
    ensureDailyTz(pid);
    const fresh = midnightOf(Math.floor((Date.now() - 2 * DAY) / 3600000) * 3600000, tzOfProbe(pid));
    const out = db.prepare('SELECT * FROM probe_daily WHERE probe_id = ? AND test_id = ? AND start >= ? AND start <= ? AND start < ? ORDER BY start')
      .all(pid, tid, new Date(fromMs - DAY).toISOString(), new Date(toMs).toISOString(), new Date(fresh).toISOString()).map(r => ({ ...r, start: Date.parse(r.start) }));
    for (const e of dailyAgg(fresh, pid, tid).values()) if (e.start >= fresh && e.start + DAY > fromMs && e.start <= toMs) out.push(e);
    return out.filter(r => r.start + DAY > fromMs).sort((a, b) => a.start - b.start);
  }

  const bucketFor = (W, intervalS, minMs = 0) => { const want = Math.max(minMs, (Number(intervalS) || 60) * 1000, (W.to - W.from) / 400); return NICE_MS.find(x => x >= want) || NICE_MS[NICE_MS.length - 1]; };
  // Kennzahlen eines Zeitraums aus allen einzelnen Werten (nicht aus den schon gemittelten Abschnitten)
  const rangeStats = (vals, n, okN, extra = {}) => {
    const a = vals.slice().sort((x, y) => x - y);
    return { n, ok: n ? okN / n : null, vn: a.length, avg: a.length ? a.reduce((x, y) => x + y, 0) / a.length : null, min: a.length ? a[0] : null, max: a.length ? a[a.length - 1] : null, p95: a.length ? quant(a, 0.95) : null, ...extra };
  };
  // Zeitraum: „letzte N Stunden“ oder fest von/bis (z. B. heute, ein bestimmter Tag, eine Woche) – bis höchstens jetzt
  function winOf(hours, from, to) {
    const now = Date.now();
    const f = Date.parse(from || '');
    const e = Date.parse(to || '');
    if (Number.isFinite(f) && Number.isFinite(e) && f < e) {
      const b = Math.min(e, now);
      const a = Math.max(f, b - MAX_SPAN_H * 3600000);
      if (a < b) return { from: a, to: b, h: Math.max(1 / 60, (b - a) / 3600000), fixed: true, reqTo: e };
    }
    const h = Math.min(Math.max(Number(hours) || 24, 0.25), MAX_SPAN_H);
    return { from: now - h * 3600000, to: now, h, fixed: false };
  }
  const winOut = W => ({ from: new Date(W.from).toISOString(), to: new Date(W.to).toISOString(), fixed: W.fixed, ...(W.reqTo ? { to_req: new Date(W.reqTo).toISOString() } : {}) });
  // Smoke-Ping: je Abschnitt alle einzelnen Laufzeiten zusammen – daraus Perzentile (der „Rauch“), Median und Verlust.
  // Abschnitt: mindestens ein Messabstand, sonst etwa 300 Abschnitte über den Zeitraum
  const SMOKE_Q = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1];
  function smokePoints(p, t, W) {
    const bucketMs = bucketFor(W, t.interval_s);
    const rows = db.prepare('SELECT at, ok, value, a1, data FROM probe_results WHERE probe_id = ? AND test_id = ? AND excluded = 0 AND at >= ? AND at <= ? ORDER BY at')
      .all(p.id, t.id, new Date(W.from).toISOString(), new Date(W.to).toISOString());
    const m = new Map();
    const all = []; let okN = 0; let sent = 0; let recv = 0;
    for (const r of rows) {
      const k = Math.floor(Date.parse(r.at) / bucketMs) * bucketMs;
      const e = m.get(k) || m.set(k, { n: 0, ok: 0, rtts: [], sent: 0, recv: 0 }).get(k);
      const d = json(r.data, {});
      e.n++; e.ok += r.ok; okN += r.ok;
      if (Array.isArray(d.rtts)) for (const v of d.rtts) if (typeof v === 'number') { e.rtts.push(v); all.push(v); }
      e.sent += Number(d.sent) || 0; e.recv += Number(d.recv) || 0; sent += Number(d.sent) || 0; recv += Number(d.recv) || 0;
    }
    const points = [...m].sort((a, b) => a[0] - b[0]).map(([k, e]) => {
      const a = e.rtts.sort((x, y) => x - y);
      const q = SMOKE_Q.map(x => quant(a, x));
      return { t: new Date(k).toISOString(), n: e.n, ok: e.ok / e.n, avg: q[3], min: q[0], max: q[6], p95: quant(a, 0.95), a1: e.sent ? Math.round((1000 * (e.sent - e.recv)) / e.sent) / 10 : null, a2: null, q, pings: a.length };
    });
    // Breite je Abschnitt: bis zum nächsten Abschnitt, wenn dazwischen keine Lücke ist – so füllen ältere Messungen mit
    // größerem Abstand (z. B. 5 min vor einer Umstellung auf 1 min) ihre Zeit, statt schmale Streifen mit Lücken zu zeigen
    let prevDt = points.length > 1 ? Date.parse(points[1].t) - Date.parse(points[0].t) : null;
    points.forEach((q, i) => {
      const nx = points[i + 1];
      const dt = nx ? Date.parse(nx.t) - Date.parse(q.t) : null;
      const limit = 2.5 * Math.max(bucketMs, t.interval_s * 1000, prevDt ?? 0);
      q.w = dt && dt <= limit ? dt : Math.max(bucketMs, prevDt && prevDt <= limit ? Math.min(prevDt, t.interval_s * 1000 * 5) : bucketMs);
      if (dt) prevDt = dt;
    });
    return { bucketMs, points, stats: rangeStats(all, rows.length, okN, { a1: sent ? Math.round((1000 * (sent - recv)) / sent) / 10 : null, src: 'raw', pkts: all.length }) };
  }
  // Verlauf mit den Alarmen, die in den Zeitraum fallen (für die Markierung im Diagramm)
  function series(acc, probeId, testId, hours, iface, valueIdx, from, to) {
    const r = series0(acc, probeId, testId, hours, iface, valueIdx, from, to);
    if (r && r.from && r.to) {
      r.alarms = db.prepare('SELECT id, level, started_at, ended_at, message, peak, metric, unit FROM probe_alerts WHERE probe_id = ? AND test_id = ? AND started_at <= ? AND (ended_at IS NULL OR ended_at >= ?) ORDER BY started_at LIMIT 500')
        .all(Number(probeId), Number(testId), r.to, r.from);
    }
    return r;
  }
  function series0(acc, probeId, testId, hours, iface, valueIdx, from, to) {
    const p = probeRow(probeId);
    need(acc, 'view', p.tenant_id);
    const t = testRow(testId);
    const W = winOf(hours, from, to);
    const h = W.h;
    if (t.kind === 'snmp' && iface !== undefined && iface !== '') return ifaceSeries(p, t, W, iface);
    if (valueIdx !== undefined && valueIdx !== '' && valueIdx !== null) return valueSeries(p, t, W, Number(valueIdx));
    const since = new Date(W.from);
    const until = new Date(W.to).toISOString();
    let bucketMs;
    let points;
    let stats = null;
    // „Nur Stundenwerte“: Einzelwerte gibt es nur 2 Stunden – der Verlauf kommt dann immer aus den Stundenwerten.
    // Einzelwerte nur, solange sie für den ganzen Zeitraum noch da sind
    const rawOk = W.from >= Date.now() - settings().raw_days * 86400000 + 60000;
    if (t.kind === 'smoke' && t.store !== 'hourly' && rawOk) {
      ({ bucketMs, points, stats } = smokePoints(p, t, W));
    } else if (h <= 48 && t.store !== 'hourly' && rawOk) {
      bucketMs = bucketFor(W, t.interval_s);
      const withPh = PHASE_KINDS.has(t.kind);
      const withHops = t.kind === 'trace';
      const withMinMax = t.kind === 'ping' || t.kind === 'p2p';
      const rows = db.prepare(`SELECT at, ok, value, a1, a2, g_ms, l3_ms, l4_ms, g_ok, l3_ok, l4_ok${withPh || withHops || withMinMax ? ', data' : ''} FROM probe_results WHERE probe_id = ? AND test_id = ? AND excluded = 0 AND at >= ? AND at <= ? ORDER BY at`).all(p.id, t.id, since.toISOString(), until);
      const m = new Map();
      const allV = []; const allA1 = []; let okN = 0; let pminAll; let pmaxAll;
      for (const r of rows) {
        const k = Math.floor(Date.parse(r.at) / bucketMs) * bucketMs;
        const e = m.get(k) || m.set(k, { n: 0, ok: 0, vs: [], a1: [], a2: [], L: LKEYS.map(() => [0, 0]), M: MKEYS.map(() => []) }).get(k);
        e.n++; e.ok += r.ok; okN += r.ok; e.ts = (e.ts || 0) + Date.parse(r.at);
        if (r.value !== null) allV.push(r.value);
        if (r.a1 !== null) allA1.push(r.a1);
        LKEYS.forEach((c, i) => { if (r[c] !== null && r[c] !== undefined) { e.L[i][0]++; e.L[i][1] += r[c]; } });
        MKEYS.forEach((c, i) => { if (r[c] !== null && r[c] !== undefined) e.M[i].push(r[c]); });
        if (withPh && r.ok) {
          const ph = phasesOf(t.kind, json(r.data, {}), r.value);
          if (ph) { e.phn = (e.phn || 0) + 1; e.ph = e.ph || {}; for (const [k, v] of Object.entries(ph)) e.ph[k] = (e.ph[k] || 0) + v; }
        }
        // Ping: kleinste und größte Antwortzeit der einzelnen Pakete (nicht nur der Durchschnitt je Messung)
        if (withMinMax && r.ok) {
          const d = json(r.data, {});
          if (typeof d.min === 'number') { e.pmin = e.pmin === undefined ? d.min : Math.min(e.pmin, d.min); pminAll = pminAll === undefined ? d.min : Math.min(pminAll, d.min); }
          if (typeof d.max === 'number') { e.pmax = e.pmax === undefined ? d.max : Math.max(e.pmax, d.max); pmaxAll = pmaxAll === undefined ? d.max : Math.max(pmaxAll, d.max); }
        }
        // Traceroute: je Hop (nach Position) Laufzeit und Verlust mitteln, IP aus der letzten Messung im Abschnitt
        if (withHops) {
          const hops = json(r.data, {}).hops || [];
          if (hops.length) {
            e.hn = (e.hn || 0) + 1;
            e.H = e.H || [];
            hops.slice(0, 40).forEach((hp, i) => {
              const x = e.H[i] || (e.H[i] = { rn: 0, rs: 0, ln: 0, ls: 0, ip: null });
              if (typeof hp.avg === 'number') { x.rn++; x.rs += hp.avg; }
              if (typeof hp.loss === 'number') { x.ln++; x.ls += hp.loss; }
              x.ip = hp.ip || null;
            });
            e.H.length = Math.min(e.H.length, 40);
            e.hlen = hops.length;
          }
        }
        if (r.value !== null) e.vs.push(r.value);
        if (r.a1 !== null) e.a1.push(r.a1);
        if (r.a2 !== null) e.a2.push(r.a2);
      }
      const avg = l => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : null);
      stats = rangeStats(allV, rows.length, okN, { a1: avg(allA1), a1max: allA1.length ? Math.max(...allA1) : null, pmin: pminAll ?? null, pmax: pmaxAll ?? null, src: 'raw' });
      points = [...m].sort((a, b) => a[0] - b[0]).map(([k, e]) => ({ t: new Date(k).toISOString(), tm: tmOf(e.ts, e.n), n: e.n, ok: e.ok / e.n, avg: avg(e.vs), min: e.vs.length ? Math.min(...e.vs) : null, max: e.vs.length ? Math.max(...e.vs) : null, p95: e.vs.length > 1 ? quant(e.vs.slice().sort((x, y) => x - y), 0.95) : e.vs.length ? e.vs[0] : null, a1: avg(e.a1), a2: avg(e.a2), ...layerPoint(e.L.map(([n, k]) => [n, k]), e.M.map(l => [l.length, l.reduce((a, b) => a + b, 0)])),
        ...(e.phn ? { ph: Object.fromEntries(Object.entries(e.ph).map(([k, v]) => [k, v / e.phn])) } : {}),
        ...(e.pmin !== undefined ? { pmin: e.pmin } : {}), ...(e.pmax !== undefined ? { pmax: e.pmax } : {}),
        ...(e.hn ? { hp: e.H.slice(0, e.hlen).map(x => ({ ip: x.ip, rtt: x.rn ? Math.round((x.rs / x.rn) * 100) / 100 : null, loss: x.ln ? Math.round((x.ls / x.ln) * 10) / 10 : null })) } : {}) }));
    } else if (bucketFor(W, t.interval_s, 3600000) >= DAY) {
      // lange Zeiträume aus den Tageswerten: je Tag, Woche (ab Montag) oder Monat – nach dem Kalender, nicht nach festen Abständen
      const want = bucketFor(W, t.interval_s, 3600000);
      const unit = want <= DAY ? 'day' : want <= 7 * DAY ? 'week' : 'month';
      bucketMs = unit === 'day' ? DAY : unit === 'week' ? 7 * DAY : 30.44 * DAY;
      const rows = dailyRows(p.id, t.id, W.from, W.to);
      const m = new Map();
      for (const r of rows) {
        const d = new Date(`${r.day}T12:00:00Z`);
        const back = unit === 'day' ? 0 : unit === 'week' ? (d.getUTCDay() + 6) % 7 : d.getUTCDate() - 1;
        const k = unit === 'day' ? r.day : unit === 'week' ? new Date(d.getTime() - back * DAY).toISOString().slice(0, 10) : r.day.slice(0, 7);
        const e = m.get(k) || m.set(k, { start: Infinity, n: 0, ok: 0, vn: 0, vs: 0, min: null, max: null, a1n: 0, a1s: 0, a2n: 0, a2s: 0, L: LKEYS.map(() => [0, 0]), M: MKEYS.map(() => [0, 0]) }).get(k);
        e.start = Math.min(e.start, r.start - back * DAY);
        ['g', 'l3', 'l4'].forEach((c, i) => { e.L[i][0] += r[`${c}_n`] || 0; e.L[i][1] += r[`${c}_okn`] || 0; e.M[i][0] += r[`${c}_ms_n`] || 0; e.M[i][1] += r[`${c}_ms_sum`] || 0; });
        e.n += r.n; e.ok += r.ok_n; e.vn += r.v_n; e.vs += r.v_sum; e.a1n += r.a1_n; e.a1s += r.a1_sum; e.a2n += r.a2_n; e.a2s += r.a2_sum;
        if (r.v_min !== null) e.min = e.min === null ? r.v_min : Math.min(e.min, r.v_min);
        if (r.v_max !== null) e.max = e.max === null ? r.v_max : Math.max(e.max, r.v_max);
      }
      points = [...m.values()].sort((a, b) => a.start - b.start).map(e => ({ t: new Date(e.start).toISOString(), n: e.n, ok: e.n ? e.ok / e.n : null, avg: e.vn ? e.vs / e.vn : null, min: e.min, max: e.max, a1: e.a1n ? e.a1s / e.a1n : null, a2: e.a2n ? e.a2s / e.a2n : null, ...layerPoint(e.L, e.M) }));
      let n = 0; let ok = 0; let vn = 0; let vs = 0; let a1n = 0; let a1s = 0; let mn = null; let mx = null;
      for (const r of rows) { n += r.n; ok += r.ok_n; vn += r.v_n; vs += r.v_sum; a1n += r.a1_n; a1s += r.a1_sum; if (r.v_min !== null) mn = mn === null ? r.v_min : Math.min(mn, r.v_min); if (r.v_max !== null) mx = mx === null ? r.v_max : Math.max(mx, r.v_max); }
      stats = { n, ok: n ? ok / n : null, vn, avg: vn ? vs / vn : null, min: mn, max: mx, p95: null, a1: a1n ? a1s / a1n : null, src: 'daily', unit };
    } else {
      bucketMs = bucketFor(W, t.interval_s, 3600000);
      const rows = db.prepare('SELECT * FROM probe_hourly WHERE probe_id = ? AND test_id = ? AND hour >= ? AND hour <= ? ORDER BY hour').all(p.id, t.id, since.toISOString().slice(0, 13), until.slice(0, 13));
      const m = new Map();
      for (const r of rows) {
        const k = Math.floor(Date.parse(`${r.hour}:00:00Z`) / bucketMs) * bucketMs;
        const e = m.get(k) || m.set(k, { n: 0, ok: 0, vn: 0, vs: 0, min: null, max: null, a1n: 0, a1s: 0, a2n: 0, a2s: 0, L: LKEYS.map(() => [0, 0]), M: MKEYS.map(() => [0, 0]) }).get(k);
        ['g', 'l3', 'l4'].forEach((c, i) => { e.L[i][0] += r[`${c}_n`] || 0; e.L[i][1] += r[`${c}_okn`] || 0; e.M[i][0] += r[`${c}_ms_n`] || 0; e.M[i][1] += r[`${c}_ms_sum`] || 0; });
        e.n += r.n; e.ok += r.ok_n; e.vn += r.v_n; e.vs += r.v_sum; e.a1n += r.a1_n; e.a1s += r.a1_sum; e.a2n += r.a2_n; e.a2s += r.a2_sum;
        if (r.v_min !== null) e.min = e.min === null ? r.v_min : Math.min(e.min, r.v_min);
        if (r.v_max !== null) e.max = e.max === null ? r.v_max : Math.max(e.max, r.v_max);
      }
      points = [...m].sort((a, b) => a[0] - b[0]).map(([k, e]) => ({ t: new Date(k).toISOString(), n: e.n, ok: e.n ? e.ok / e.n : null, avg: e.vn ? e.vs / e.vn : null, min: e.min, max: e.max, a1: e.a1n ? e.a1s / e.a1n : null, a2: e.a2n ? e.a2s / e.a2n : null, ...layerPoint(e.L, e.M) }));
      // Kennzahlen aus den Stundenwerten: Ø, Min und Max sind genau, das 95-%-Perzentil lässt sich daraus nicht bilden
      let n = 0; let ok = 0; let vn = 0; let vs = 0; let a1n = 0; let a1s = 0; let mn = null; let mx = null;
      for (const r of rows) { n += r.n; ok += r.ok_n; vn += r.v_n; vs += r.v_sum; a1n += r.a1_n; a1s += r.a1_sum; if (r.v_min !== null) mn = mn === null ? r.v_min : Math.min(mn, r.v_min); if (r.v_max !== null) mx = mx === null ? r.v_max : Math.max(mx, r.v_max); }
      stats = { n, ok: n ? ok / n : null, vn, avg: vn ? vs / vn : null, min: mn, max: mx, p95: null, a1: a1n ? a1s / a1n : null, src: 'hourly' };
    }
    const last = db.prepare('SELECT * FROM probe_last WHERE probe_id = ? AND test_id = ?').get(p.id, t.id);
    // Traceroute: letzte unterschiedliche Wege (Pfadwechsel)
    let paths = null;
    if (t.kind === 'trace') {
      paths = [];
      let prev = null;
      for (const r of db.prepare('SELECT at, data FROM probe_results WHERE probe_id = ? AND test_id = ? AND excluded = 0 AND at >= ? AND at <= ? ORDER BY at').all(p.id, t.id, since.toISOString(), until)) {
        const d = json(r.data, {});
        if (d.path && d.path !== prev) { paths.push({ at: r.at, path: d.path, hops: (d.hops || []).map(x => x.ip || '*') }); prev = d.path; }
      }
      paths = paths.slice(-10);
    }
    return { hours: h, bucketMs, stats, test: pubTest(t), points, last: last ? { at: last.at, ok: !!last.ok, value: last.value, a1: last.a1, a2: last.a2, data: labelIfs(t, json(last.data, {})) } : null, level: levelOf(t, last, p.id), paths, ...winOut(W), ...baselineBand(t, p.id, points, bucketMs, h, W) };
  }
  // ---------- Eigene Diagramme ----------
  // Messreihe: Probe + Test, bei SNMP ein Interface (ein/aus/Summe/Auslastung) oder ein eigener Wert, sonst der Hauptwert
  // bzw. Verlust. Reihen mit gleichem Summen-Namen und gleicher Einheit werden addiert (z. B. zwei ISP-Leitungen).
  const METRICS = ['avg', 'a1', 'a2', 'in', 'out', 'inout', 'util', 'value'];
  function cleanChart(b, tid) {
    const series = [];
    for (const x of (Array.isArray(b.series) ? b.series : []).slice(0, 12)) {
      const p = probeRow(x.probe_id);
      const t = testRow(x.test_id);
      if (tid && (p.tenant_id !== tid)) fail(T('Probe „{0}“ gehört zu einem anderen Mandanten', raw(p.name)));
      const metric = METRICS.includes(x.metric) ? x.metric : 'avg';
      if (['in', 'out', 'inout', 'util'].includes(metric) && (t.kind !== 'snmp' || x.iface === undefined || x.iface === '' || x.iface === null)) fail(T('„{0}“: für Durchsatz ein Interface wählen', raw(t.name)));
      if (metric === 'value' && !Number.isInteger(Number(x.value))) fail(T('„{0}“: Wert wählen', raw(t.name)));
      series.push({ probe_id: p.id, test_id: t.id, metric, iface: ['in', 'out', 'inout', 'util'].includes(metric) ? String(x.iface) : undefined, value: metric === 'value' ? Number(x.value) : undefined,
        label: String(x.label || '').slice(0, 60), group: String(x.group || '').trim().slice(0, 40) });
    }
    if (!series.length) fail(T('Mindestens eine Messreihe wählen'));
    return { series, only_sums: !!b.only_sums, description: String(b.description || '').slice(0, 300) };
  }
  const pubChart = r => ({ id: r.id, tenant_id: r.tenant_id, name: r.name, sort: r.sort, ...json(r.data, {}) });
  function charts(acc) { return db.prepare('SELECT * FROM probe_charts ORDER BY sort, lower(name)').all().filter(r => allowed(acc, 'view', r.tenant_id)).map(pubChart); }
  function saveChart(acc, id, b) {
    const cur = id ? db.prepare('SELECT * FROM probe_charts WHERE id = ?').get(Number(id)) || fail(T('Diagramm nicht gefunden')) : null;
    const tid = 'tenant_id' in b ? (b.tenant_id ? Number(b.tenant_id) : null) : cur?.tenant_id ?? null;
    if (cur) need(acc, 'tests', cur.tenant_id);
    need(acc, 'tests', tid);
    const name = String(b.name ?? cur?.name ?? '').trim().slice(0, 80) || fail(T('Name fehlt'));
    const d = cleanChart(b, tid);
    if (cur) db.prepare('UPDATE probe_charts SET tenant_id = ?, name = ?, data = ?, updated_at = ? WHERE id = ?').run(tid, name, JSON.stringify(d), nowIso(), cur.id);
    else id = Number(db.prepare('INSERT INTO probe_charts (tenant_id, name, data, sort, updated_at) VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM probe_charts), ?)').run(tid, name, JSON.stringify(d), nowIso()).lastInsertRowid);
    note(cur ? 'Diagramm geändert' : 'Diagramm angelegt', name, tid);
    return pubChart(db.prepare('SELECT * FROM probe_charts WHERE id = ?').get(id));
  }
  function removeChart(acc, id) {
    const r = db.prepare('SELECT * FROM probe_charts WHERE id = ?').get(Number(id)) || fail(T('Diagramm nicht gefunden'));
    need(acc, 'tests', r.tenant_id);
    db.prepare('DELETE FROM probe_charts WHERE id = ?').run(r.id);
    note('Diagramm gelöscht', r.name, r.tenant_id);
    return { ok: true };
  }
  const UNIT_OF = { ping: 'ms', smoke: 'ms', dns: 'ms', http: 'ms', trace: 'ms', p2p: 'ms', speed: 'Mbit/s', snmp: '%', api: 'ms', ntp: 'ms', dhcp: 'ms', ldap: 'ms', radius: 'ms', smtp: 'ms', tcp: 'ms', ssh: 'ms' };
  const unitOfMetric = (t, metric, sr) => (['in', 'out', 'inout'].includes(metric) ? 'bit/s' : metric === 'util' ? '%' : metric === 'value' ? sr?.value?.unit || '' : metric === 'a1' && (t.kind === 'ping' || t.kind === 'smoke' || t.kind === 'p2p' || t.kind === 'tcp') ? '%'
    : metric === 'a1' && t.kind === 'speed' ? 'Mbit/s' : metric === 'a1' && t.kind === 'http' ? 'ms' : metric === 'a2' && t.kind === 'speed' ? 'ms' : UNIT_OF[t.kind] || '');
  // Daten für ein Diagramm (gespeichert oder nur zur Vorschau): Reihen auf ein gemeinsames Raster, Summen addiert
  function chartData(acc, id, hours, draft = null, from, to) {
    const r = draft ? null : db.prepare('SELECT * FROM probe_charts WHERE id = ?').get(Number(id)) || fail(T('Diagramm nicht gefunden'));
    if (r) need(acc, 'view', r.tenant_id);
    const d = draft?.__built ? draft.__built : draft ? cleanChart(draft, draft.tenant_id ? Number(draft.tenant_id) : null) : json(r.data, {});
    const h = Math.min(Math.max(Number(hours) || 24, 0.25), MAX_SPAN_H);
    const got = [];
    for (const x of d.series || []) {
      let sr;
      try { sr = series(acc, x.probe_id, x.test_id, h, ['in', 'out', 'inout', 'util'].includes(x.metric) ? x.iface : undefined, x.metric === 'value' ? x.value : undefined, from, to); } catch (err) { if (!isUserError(err) && !(err instanceof AccessError)) throw err; got.push({ x, error: err.message }); continue; }
      const key = x.metric === 'value' ? 'avg' : x.metric;
      const pick = q => (x.metric === 'inout' ? (q.in ?? 0) + (q.out ?? 0) : q[key]);
      const t = testRow(x.test_id);
      const unit = unitOfMetric(t, x.metric, sr);
      const p = probeRow(x.probe_id);
      const ml = { avg: '', a1: t.kind === 'ping' || t.kind === 'smoke' || t.kind === 'p2p' ? T('Verlust') : t.kind === 'speed' ? T('Upload') : T('erstes Byte'), a2: '', in: T('Eingehend'), out: T('Ausgehend'), inout: T('ein + aus'), util: T('Auslastung'), value: sr.value?.label || '' }[x.metric];
      const label = x.label || [p.name, t.name, sr.iface?.label || sr.iface?.name, ml].filter(Boolean).join(' · ');
      got.push({ x, label, unit, bucketMs: sr.bucketMs, points: sr.points.map(q => ({ t: Date.parse(q.t), v: pick(q) })).filter(q => q.v !== null && q.v !== undefined), limited: !!sr.limited });
    }
    // gemeinsames Raster: das gröbste der Reihen
    const B = Math.max(15000, ...got.filter(g => g.bucketMs).map(g => g.bucketMs));
    // gleich große Abschnitte (z. B. Monate nach Kalender) nicht neu rastern – sonst lägen Monate schief
    const same = got.every(g => g.error || g.bucketMs === B);
    const rebucket = pts => {
      const m = new Map();
      for (const q of pts) { const k = same ? q.t : Math.floor(q.t / B) * B; const e = m.get(k) || m.set(k, { s: 0, n: 0 }).get(k); e.s += q.v; e.n++; }
      return new Map([...m].map(([k, e]) => [k, e.s / e.n]));
    };
    const out = [];
    const groups = new Map();
    for (const g of got) {
      if (g.error) { out.push({ label: g.x.label || T('Messreihe'), unit: '', error: g.error, points: [] }); continue; }
      const m = rebucket(g.points);
      if (g.x.group) { const gk = `${g.x.group}|${g.unit}`; const e = groups.get(gk) || groups.set(gk, { label: g.x.group, unit: g.unit, maps: [], members: [] }).get(gk); e.maps.push(m); e.members.push(g.label); }
      if (!(d.only_sums && g.x.group)) out.push({ label: g.label, unit: g.unit, points: [...m].sort((a, b) => a[0] - b[0]).map(([k, v]) => ({ t: new Date(k).toISOString(), v })), limited: g.limited });
    }
    for (const e of groups.values()) {
      const keys = [...new Set(e.maps.flatMap(m => [...m.keys()]))].sort((a, b) => a - b);
      // nur Zeitpunkte, zu denen alle Reihen der Summe einen Wert haben – sonst wäre die Summe zu niedrig
      const pts = keys.filter(k => e.maps.every(m => m.has(k))).map(k => ({ t: new Date(k).toISOString(), v: e.maps.reduce((a, m) => a + m.get(k), 0) }));
      out.push({ label: T('Summe {0}', e.label), unit: e.unit, sum: true, members: e.members, points: pts });
    }
    const W = winOf(hours, from, to);
    return { hours: W.h, bucketMs: B, series: out, name: r?.name || draft?.name || '', ...winOut(W) };
  }

  // ---------- Dashboards ----------
  // Kacheln: „series“ = ein Test auf allen Probes im Bereich (je Probe eine Linie, Summe oder Durchschnitt),
  // „chart“ = ein festes Diagramm, „kpi“ = eine Zahl (letzter Wert, Ø, Min, Max – über die Probes zusammengefasst),
  // „status“ = Zustand der Tests im Bereich. Bereich (global, Standortgruppe, Standort) wählt man beim Ansehen.
  const TILE_TYPES = ['series', 'chart', 'kpi', 'status'];
  function cleanBoard(b, tid) {
    const tiles = [];
    for (const [n, x] of (Array.isArray(b.tiles) ? b.tiles : []).slice(0, 40).entries()) {
      if (!TILE_TYPES.includes(x?.type)) continue;
      if ((x.type === 'series' || x.type === 'kpi') && !Number(x.test_id)) fail(T('Kachel {0}: Test wählen', n + 1));
      if (x.type === 'chart' && !Number(x.chart_id)) fail(T('Kachel {0}: Diagramm wählen', n + 1));
      const width = Math.min(4, Math.max(1, Math.round(Number(x.width) || (x.type === 'kpi' ? 1 : 2))));
      const tile = { type: x.type, width, title: String(x.title || '').trim().slice(0, 60) };
      if (x.type === 'series' || x.type === 'kpi') {
        const t = testRow(x.test_id);
        if (tid && t.tenant_id && t.tenant_id !== tid) fail(T('Test „{0}“ gehört zu einem anderen Mandanten', raw(t.name)));
        const metric = METRICS.includes(x.metric) ? x.metric : 'avg';
        if (['in', 'out', 'inout', 'util'].includes(metric) && (t.kind !== 'snmp' || x.iface === undefined || x.iface === '' || x.iface === null)) fail(T('„{0}“: für Durchsatz ein Interface wählen', raw(t.name)));
        if (metric === 'value' && !Number.isInteger(Number(x.value))) fail(T('„{0}“: Wert wählen', raw(t.name)));
        Object.assign(tile, { test_id: t.id, metric, iface: ['in', 'out', 'inout', 'util'].includes(metric) ? String(x.iface) : undefined, value: metric === 'value' ? Number(x.value) : undefined });
        if (x.type === 'series') tile.combine = ['each', 'sum', 'avg'].includes(x.combine) ? x.combine : 'each';
        else { tile.stat = ['last', 'avg', 'min', 'max'].includes(x.stat) ? x.stat : 'last'; tile.combine = ['avg', 'sum', 'min', 'max'].includes(x.combine) ? x.combine : 'avg'; }
      }
      if (x.type === 'chart') {
        const c = db.prepare('SELECT * FROM probe_charts WHERE id = ?').get(Number(x.chart_id)) || fail(T('Diagramm nicht gefunden'));
        if (tid && c.tenant_id && c.tenant_id !== tid) fail(T('Diagramm „{0}“ gehört zu einem anderen Mandanten', raw(c.name)));
        tile.chart_id = c.id;
      }
      tiles.push(tile);
    }
    const sc = b.scope || {};
    const scope = ['loc', 'grp'].includes(sc.kind) && Number(sc.id) ? { kind: sc.kind, id: Number(sc.id) } : { kind: 'all' };
    return { tiles, scope, description: String(b.description || '').slice(0, 300) };
  }
  const pubBoard = r => ({ id: r.id, tenant_id: r.tenant_id, name: r.name, sort: r.sort, ...json(r.data, {}) });
  function boards(acc) { return db.prepare('SELECT * FROM probe_boards ORDER BY sort, lower(name)').all().filter(r => allowed(acc, 'view', r.tenant_id)).map(pubBoard); }
  function saveBoard(acc, id, b) {
    const cur = id ? db.prepare('SELECT * FROM probe_boards WHERE id = ?').get(Number(id)) || fail(T('Dashboard nicht gefunden')) : null;
    const tid = 'tenant_id' in b ? (b.tenant_id ? Number(b.tenant_id) : null) : cur?.tenant_id ?? null;
    if (cur) need(acc, 'tests', cur.tenant_id);
    need(acc, 'tests', tid);
    const name = String(b.name ?? cur?.name ?? '').trim().slice(0, 80) || fail(T('Name fehlt'));
    const d = cleanBoard(b, tid);
    if (cur) db.prepare('UPDATE probe_boards SET tenant_id = ?, name = ?, data = ?, updated_at = ? WHERE id = ?').run(tid, name, JSON.stringify(d), nowIso(), cur.id);
    else id = Number(db.prepare('INSERT INTO probe_boards (tenant_id, name, data, sort, updated_at) VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM probe_boards), ?)').run(tid, name, JSON.stringify(d), nowIso()).lastInsertRowid);
    note(cur ? 'Dashboard geändert' : 'Dashboard angelegt', name, tid);
    return pubBoard(db.prepare('SELECT * FROM probe_boards WHERE id = ?').get(id));
  }
  function removeBoard(acc, id) {
    const r = db.prepare('SELECT * FROM probe_boards WHERE id = ?').get(Number(id)) || fail(T('Dashboard nicht gefunden'));
    need(acc, 'tests', r.tenant_id);
    db.prepare('DELETE FROM probe_boards WHERE id = ?').run(r.id);
    note('Dashboard gelöscht', r.name, r.tenant_id);
    return { ok: true };
  }
  // Probes im Bereich: sichtbar, passend zum Mandanten des Dashboards, dann global / Standortgruppe / Standort
  function scopeProbes(acc, tid, scope) {
    let ps = db.prepare('SELECT * FROM probes ORDER BY lower(name)').all().filter(p => allowed(acc, 'view', p.tenant_id) && (!tid || p.tenant_id === tid));
    if (scope.kind === 'loc') ps = ps.filter(p => p.location_id === scope.id);
    if (scope.kind === 'grp') {
      const g = db.prepare('SELECT * FROM probe_groups WHERE id = ?').get(scope.id) || fail(T('Standortgruppe nicht gefunden'));
      need(acc, 'view', g.tenant_id);
      const locs = new Set(json(g.location_ids, []));
      ps = ps.filter(p => p.location_id && locs.has(p.location_id));
    }
    return ps;
  }
  const parseScope = v => { const m = /^(loc|grp):(\d+)$/.exec(String(v || '')); return m ? { kind: m[1], id: Number(m[2]) } : { kind: 'all' }; };
  // Ergebnisse eines oder mehrerer Tests über alle Probes, auf denen sie laufen: je Probe Zustand, letzter Wert, Kennzahlen im Zeitraum, dazu ein gemeinsames Diagramm
  function testResults(acc, idsQ, hours, from, to) {
    const ids = [...new Set(String(idsQ || '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, 40);
    if (!ids.length) fail(T('Kein Test gewählt'));
    const ts = ids.map(id => testRow(id)).filter(t => allowed(acc, 'view', t.tenant_id));
    if (!ts.length) fail(T('Test nicht gefunden'));
    const ps = db.prepare('SELECT * FROM probes ORDER BY lower(name)').all().filter(p => allowed(acc, 'view', p.tenant_id));
    const runs = new Map(ps.map(p => [p.id, new Set(testsFor(p).map(t => t.id))]));
    const W = winOf(hours, from, to);
    const rows = [];
    const chartSeries = [];
    for (const t of ts) {
      const rs = ps.filter(p => runs.get(p.id).has(t.id));
      for (const p of rs) {
        const l = db.prepare('SELECT * FROM probe_last WHERE probe_id = ? AND test_id = ?').get(p.id, t.id);
        const lv0 = levelOf(t, l, p.id);
        const as = alertStateOf(p.id, t.id);
        let stats = null; let unit = '';
        try {
          const sr = series(acc, p.id, t.id, hours, undefined, undefined, from, to);
          unit = unitOfMetric(t, 'avg', sr);
          let n = 0, okN = 0, vs = 0, vw = 0, mn = null, mx = null, an = 0, as1 = 0;
          for (const q of sr.points || []) {
            const k = q.n || 1;
            n += k; okN += (q.ok ?? 0) * k;
            if (q.avg !== null && q.avg !== undefined) { vs += q.avg * k; vw += k; }
            if (q.min !== null && q.min !== undefined) mn = mn === null ? q.min : Math.min(mn, q.min);
            if (q.max !== null && q.max !== undefined) mx = mx === null ? q.max : Math.max(mx, q.max);
            if (q.a1 !== null && q.a1 !== undefined) { an += k; as1 += q.a1 * k; }
          }
          stats = n ? { n, ok: okN / n, avg: vw ? vs / vw : null, min: mn, max: mx, a1: an ? as1 / an : null } : null;
        } catch { /* keine Werte */ }
        const d = l ? json(l.data, {}) : {};
        rows.push({ test_id: t.id, probe_id: p.id, probe: p.name, location_id: p.location_id, online: !!publicProbe(p).online, unit,
          level: as && lv0 !== 'none' ? as.level : lv0, last: l ? { at: l.at, ok: !!l.ok, value: l.value, a1: l.a1, error: d.error ? String(d.error).slice(0, 200) : '' } : null, stats });
        chartSeries.push({ probe_id: p.id, test_id: t.id, metric: 'avg', label: ts.length > 1 ? `${raw(t.name)} · ${p.name}` : p.name, group: '' });
      }
    }
    const chart = chartSeries.length ? chartData(acc, null, hours, { __built: { series: chartSeries.slice(0, 24), only_sums: false } }, from, to) : null;
    if (chart) chart.series = chart.series.filter(sr => sr.error || sr.points.length);
    return { tests: ts.map(pubTest), rows, chart, truncated: chartSeries.length > 24, ...winOut(W) };
  }
  function boardData(acc, id, scopeQ, hours, from, to) {
    const r = db.prepare('SELECT * FROM probe_boards WHERE id = ?').get(Number(id)) || fail(T('Dashboard nicht gefunden'));
    need(acc, 'view', r.tenant_id);
    const b = json(r.data, {});
    const scope = scopeQ ? parseScope(scopeQ) : b.scope || { kind: 'all' };
    const ps = scopeProbes(acc, r.tenant_id, scope);
    const runs = new Map(ps.map(p => [p.id, new Set(testsFor(p).map(t => t.id))]));
    const runners = testId => ps.filter(p => runs.get(p.id).has(testId));
    let overview = null;
    const tiles = (b.tiles || []).map((x, i) => {
      try {
        if (x.type === 'chart') return { i, chart: chartData(acc, x.chart_id, hours, null, from, to) };
        if (x.type === 'status') {
          overview = overview || dashboard(acc);
          const ids = new Set(ps.map(p => p.id));
          const levels = { ok: 0, warn: 0, bad: 0, none: 0 };
          const probesOut = overview.probes.filter(p => ids.has(p.id)).map(p => { for (const k of Object.keys(levels)) levels[k] += p.levels?.[k] || 0; return { id: p.id, name: p.name, online: p.online, location_id: p.location_id, levels: p.levels }; });
          return { i, levels, probes: probesOut, problems: overview.problems.filter(q => ids.has(q.probe_id) && !q.pending).slice(0, 12) };
        }
        const t = testRow(x.test_id);
        const rs = runners(t.id);
        if (!rs.length) return { i, empty: T('Keine Probe im Bereich führt „{0}“ aus.', raw(t.name)) };
        const isIf = ['in', 'out', 'inout', 'util'].includes(x.metric);
        if (x.type === 'series') {
          const label = x.title || t.name;
          // Smoke-Ping auf genau einer Probe: das Rauch-Diagramm statt einer einfachen Linie
          if (t.kind === 'smoke' && x.metric === 'avg' && x.combine === 'each' && rs.length === 1) return { i, smoke: series(acc, rs[0].id, t.id, hours, undefined, undefined, from, to), probes: 1 };
          const d = { series: rs.slice(0, 24).map(p => ({ probe_id: p.id, test_id: t.id, metric: x.metric, iface: isIf ? x.iface : undefined, value: x.metric === 'value' ? x.value : undefined, label: p.name, group: '' })), only_sums: false };
          const cd = chartData(acc, null, hours, { __built: d }, from, to);
          const nodata = cd.series.filter(sr => !sr.error && !sr.points.length).map(sr => sr.label);
          if (x.combine !== 'each') {
            // Probes ohne Werte im Zeitraum zählen nicht mit. Ø: je Zeitpunkt die vorhandenen Werte;
            // Summe: nur Zeitpunkte, an denen alle Probes mit Werten einen haben (sonst wäre sie zu niedrig)
            const withData = cd.series.filter(sr => !sr.error && sr.points.length);
            const unit = withData[0]?.unit || '';
            const maps = withData.filter(sr => sr.unit === unit).map(sr => new Map(sr.points.map(q => [q.t, q.v])));
            const keys = [...new Set(maps.flatMap(m => [...m.keys()]))].sort();
            const pts = keys.map(k => { const vs = maps.map(m => m.get(k)).filter(v => v !== undefined && v !== null); if (!vs.length || (x.combine === 'sum' && vs.length < maps.length)) return null; const sum = vs.reduce((a, c) => a + c, 0); return { t: k, v: x.combine === 'avg' ? sum / vs.length : sum }; }).filter(Boolean);
            cd.series = [{ label: x.combine === 'avg' ? T('Ø {0}', label) : T('Summe {0}', label), unit, sum: true, members: withData.map(sr => sr.label), points: pts }];
          } else cd.series = cd.series.filter(sr => sr.error || sr.points.length);
          return { i, chart: cd, probes: rs.length, nodata, truncated: rs.length > 24 };
        }
        // Kennzahl: je Probe den Wert über den Zeitraum, dann über die Probes zusammenfassen
        const key = x.metric === 'value' ? 'avg' : x.metric;
        const per = [];
        let unit = '';
        for (const p of rs) {
          const sr = series(acc, p.id, t.id, hours, isIf ? x.iface : undefined, x.metric === 'value' ? x.value : undefined, from, to);
          unit = unitOfMetric(t, x.metric, sr);
          const vals = sr.points.map(q => (x.metric === 'inout' ? (q.in ?? 0) + (q.out ?? 0) : q[key])).filter(v => v !== null && v !== undefined && Number.isFinite(v));
          if (!vals.length) continue;
          const v = x.stat === 'last' ? vals[vals.length - 1] : x.stat === 'min' ? Math.min(...vals) : x.stat === 'max' ? Math.max(...vals) : vals.reduce((a, c) => a + c, 0) / vals.length;
          per.push({ probe_id: p.id, probe: p.name, v });
        }
        const vs = per.map(q => q.v);
        const value = !vs.length ? null : x.combine === 'sum' ? vs.reduce((a, c) => a + c, 0) : x.combine === 'min' ? Math.min(...vs) : x.combine === 'max' ? Math.max(...vs) : vs.reduce((a, c) => a + c, 0) / vs.length;
        // Stufe nur für den Hauptwert gegen die Grenzwerte des Tests
        const th = effTh(t);
        const below = th.dir === 'below';
        const over = (v, lim) => lim !== undefined && lim !== null && lim !== '' && (below ? v < Number(lim) : v > Number(lim));
        const level = value === null || x.metric !== 'avg' ? null : over(value, th.crit) ? 'bad' : over(value, th.warn) ? 'warn' : 'ok';
        return { i, value, unit, per, probes: rs.length, level };
      } catch (err) {
        if (!isUserError(err) && !(err instanceof AccessError)) throw err;
        return { i, error: err.message };
      }
    });
    const W = winOf(hours, from, to);
    return { id: r.id, name: r.name, scope, probes: ps.map(p => ({ id: p.id, name: p.name })), tiles, hours: W.h, ...winOut(W) };
  }

  // Uhr einer Probe: nicht per NTP synchron (im Container stellt der Host die Uhr) oder ≥ 2 s neben der Uhr des Leitstands
  const CLOCK_MAX_MS = 2000;
  const clockIssue = pub => {
    const ck = pub.health?.clock;
    if (!pub.online || !ck) return null;
    const sk = Number(ck.skew_ms);
    if (Number.isFinite(sk) && Math.abs(sk) >= CLOCK_MAX_MS) return T('Uhr weicht {0} s vom Leitstand ab – Messzeiten sind verschoben', `${sk >= 0 ? '+' : '−'}${(Math.abs(sk) / 1000).toFixed(1)}`);
    if (ck.synced === false && ck.source !== 'host') return T('Uhr nicht per NTP synchron');
    return null;
  };
  // Übersicht: Probes mit Zustand, Kennzahlen, Probleme, Sicht je Standort
  function dashboard(acc) {
    const ps = db.prepare('SELECT * FROM probes ORDER BY lower(name)').all().filter(p => allowed(acc, 'view', p.tenant_id));
    const tmap = new Map(db.prepare('SELECT * FROM probe_tests').all().map(t => [t.id, t]));
    const since = new Date(Date.now() - 24 * 3600000).toISOString();
    const probes = [];
    const problems = [];
    const byLoc = new Map();
    let testCount = 0;
    for (const p of ps) {
      const pub = publicProbe(p);
      const ts = testsFor(p);
      testCount += ts.length;
      const lasts = new Map(db.prepare('SELECT * FROM probe_last WHERE probe_id = ?').all(p.id).map(r => [r.test_id, r]));
      const levels = { ok: 0, warn: 0, bad: 0, none: 0 };
      for (const t of ts) {
        const l = lasts.get(t.id);
        const raw = levelOf(t, l, p.id);
        const as = alertStateOf(p.id, t.id);
        // bestätigte Stufe (nach Alarm- bzw. Entwarn-Dauer); ohne Alarmzustand die aktuelle
        const lv = as && raw !== 'none' ? as.level : raw;
        levels[lv]++;
        const base = { probe_id: p.id, probe: p.name, test_id: t.id, test: t.name, kind: t.kind, at: l?.at, value: l?.value ?? null, a1: l?.a1 ?? null, error: json(l?.data, {}).error || valueProblem(t, l) };
        if (lv === 'bad' || lv === 'warn') problems.push({ ...base, level: lv, since: as?.alert?.started_at || as?.since || null, pending_ok: as?.pending === 'ok' ? as.pending_since : null, muted: pubMute(muteFor(p.id, t.id, lv)) });
        else if (as?.pending && as.pending !== 'ok') problems.push({ ...base, level: as.pending, pending: true, since: as.pending_since, alert_after_s: effTh(t).breach_s ?? 0, muted: pubMute(muteFor(p.id, t.id, as.pending)) });
      }
      const health = db.prepare('SELECT at, data FROM probe_health WHERE probe_id = ? AND at >= ? ORDER BY at').all(p.id, since)
        .map(r => { const d = json(r.data, {}); return { t: r.at, cpu: d.cpu ?? null, mem: d.mem_total ? (1 - d.mem_avail / d.mem_total) * 100 : null, disk: d.disk_total ? (1 - d.disk_free / d.disk_total) * 100 : null }; });
      const ci = clockIssue(pub);
      if (ci) problems.push({ probe_id: p.id, probe: p.name, test_id: null, test: T('Uhrzeit'), kind: 'clock', level: 'warn', error: ci, at: pub.health?.clock?.checked || null });
      probes.push({ ...pub, tests: ts.length, levels, healthSeries: health });
      const lk = p.location_id || 0;
      const e = byLoc.get(lk) || byLoc.set(lk, { location_id: p.location_id || null, probes: 0, online: 0, ok: 0, warn: 0, bad: 0, none: 0 }).get(lk);
      e.probes++; if (pub.online) e.online++;
      for (const k of ['ok', 'warn', 'bad', 'none']) e[k] += levels[k];
    }
    // Leitungen: SNMP-Tests mit Gerät, am stärksten ausgelastetem Interface und Summen
    const lines = [];
    for (const p of ps) {
      for (const t of testsFor(p).filter(x => x.kind === 'snmp')) {
        const l = db.prepare('SELECT * FROM probe_last WHERE probe_id = ? AND test_id = ?').get(p.id, t.id);
        const d = json(l?.data, {});
        const top = (d.interfaces || []).filter(x => x.util !== null && x.util !== undefined).sort((a, b) => b.util - a.util)[0] || null;
        lines.push({ probe_id: p.id, probe: p.name, location_id: p.location_id, test_id: t.id, test: t.name, at: l?.at || null, level: levelOf(t, l, p.id), sysname: d.sysname || '', host: d.host || '',
          in_bps: d.in_bps ?? null, out_bps: d.out_bps ?? null, interfaces: (d.interfaces || []).length, down: d.down || 0, error: d.error || '',
          top: top ? { idx: top.idx, name: top.name, alias: top.alias, label: ifLabel(ifLabelMap(t), top), util: top.util, in_bps: top.in_bps, out_bps: top.out_bps, speed: top.speed } : null });
      }
    }
    const sk = probes.filter(q => q.online && (q.health?.clock?.synced === true || q.health?.clock?.source === 'host') && Number.isFinite(Number(q.health?.clock?.skew_ms))).map(q => Number(q.health.clock.skew_ms)).sort((a, b) => a - b);
    const med = sk.length ? sk[Math.floor(sk.length / 2)] : 0;
    const leitstandClock = sk.length >= 2 && Math.abs(med) >= CLOCK_MAX_MS && sk.every(v => Math.sign(v) === Math.sign(med)) ? { skew_ms: -med, probes: sk.length } : null;
    const order = { bad: 0, warn: 1 };
    problems.sort((a, b) => (a.pending ? 1 : 0) - (b.pending ? 1 : 0) || order[a.level] - order[b.level] || a.probe.localeCompare(b.probe));
    return {
      probes, problems: problems.slice(0, 50), problemCount: problems.filter(x => !x.pending).length, leitstandClock,
      activeAlerts: db.prepare('SELECT a.id, p.tenant_id FROM probe_alerts a JOIN probes p ON p.id = a.probe_id WHERE a.ended_at IS NULL').all().filter(r => allowed(acc, 'view', r.tenant_id)).length, locations: [...byLoc.values()], tests: testCount, lines,
      backlog: probes.reduce((n, p) => n + (p.health?.backlog || 0), 0), settings: allowed(acc, 'admin', null) ? settings() : { sync_s: settings().sync_s },
      unused: [...tmap.values()].filter(t => allowed(acc, 'view', t.tenant_id) && !ps.some(p => testsFor(p).some(x => x.id === t.id))).length
    };
  }

  // ---------- Aufräumen ----------
  let dirty = false;
  function cleanup() {
    const st = settings();
    const cutRaw = new Date(Date.now() - st.raw_days * 86400000).toISOString();
    db.prepare('DELETE FROM probe_results WHERE at < ?').run(cutRaw);
    // erst die Tageswerte nachführen, dann alte Stundenwerte löschen
    rollupDaily(Date.now() - 2 * DAY);
    for (const r of db.prepare('SELECT id FROM probes').all()) ensureDailyTz(r.id);
    db.prepare('DELETE FROM probe_hourly WHERE hour < ?').run(new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 13));
    db.prepare('DELETE FROM probe_daily WHERE start < ?').run(new Date(Date.now() - (st.daily_years || 10) * 366 * DAY).toISOString());
    db.prepare('DELETE FROM probe_health WHERE at < ?').run(new Date(Date.now() - 8 * 86400000).toISOString());
    db.prepare('DELETE FROM probe_jobs WHERE created_at < ?').run(new Date(Date.now() - 3600000).toISOString());
    db.prepare('DELETE FROM probe_value_hourly WHERE hour < ?').run(new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 13));
    db.prepare('DELETE FROM probe_alerts WHERE ended_at IS NOT NULL AND ended_at < ?').run(new Date(Date.now() - 400 * 86400000).toISOString());
    // Tests mit „nur Stundenwerte“: Einzelwerte nur zwei Stunden (für die Kurzansicht)
    db.prepare("DELETE FROM probe_results WHERE at < ? AND test_id IN (SELECT id FROM probe_tests WHERE store = 'hourly')").run(new Date(Date.now() - 2 * 3600000).toISOString());
    db.prepare("UPDATE probes SET enroll_sha256 = NULL, enroll_exp = NULL WHERE enroll_exp IS NOT NULL AND enroll_exp < ?").run(nowIso());
  }
  setInterval(() => { try { cleanup(); } catch (err) { logger.warn?.('Probes aufräumen:', err.message); } }, 3600000).unref?.();
  // einmalig: Tageswerte aus allen vorhandenen Stundenwerten anlegen
  setTimeout(() => { try { if (!db.prepare('SELECT 1 FROM probe_daily LIMIT 1').get()) rollupDaily(0); } catch (err) { logger.warn?.('Probes Tageswerte:', err.message); } }, 5000).unref?.();

  return {
    ackAlerts, unackedCount, mutes, addMute, removeMute, deviceProfiles, copyProfiles, saveDeviceProfile, removeDeviceProfile, setupDevice, setupDevices, probeChoices, deviceSummary, deviceHosts, hostCandidates, deviceHealth, deviceTests, deviceOptions,
    settings, putSettings, list, dataFrom, leitstandTz, probeTz, create, update, remove, areas, saveArea, removeArea, orderAreas, bulkProbes, reEnroll, requestUpdate, requestPosition, groups, saveGroup, removeGroup,
    tests, saveTest, removeTest, probeDetail, baselineInfo, setBaseline, removeBaseline, packages, savePackage, removePackage, detachTest, series, ifVolumes, resetStats, asnOf, outliers, setExcluded, dashboard, agentRouter, installRouter, allowed, agentInfo,
    profiles, saveProfile, removeProfile, createJob, job, runJobWait, charts, saveChart, removeChart, chartData, boards, saveBoard, removeBoard, boardData, testResults, thProfiles, saveThProfile, removeThProfile, alerts, kpi,
    changed: () => { const d = dirty; dirty = false; return d; }, _sync: sync, _enroll: enroll
  };
}
