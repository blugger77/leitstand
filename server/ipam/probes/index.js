// Probes: Messpunkte an Standorten (eigener LXC/Rechner mit dem Leitstand Probe-Agent).
//
// Die Probe baut die Verbindung immer selbst auf (ausgehend, HTTPS) und hält Ergebnisse lokal vor, bis der Leitstand
// sie bestätigt (store-and-forward). Der Endpunkt für die Probes (/api/probe-agent/v1) ist der einzige Teil, der
// von außen erreichbar sein muss – er kennt nur Einmalcode (Einrichtung) und Schlüssel der Probe, sonst nichts.
//
// Mandanten: Probe, Tests und Standortgruppen gehören einem Mandanten (oder global). Rechte (für ein späteres IAM
// an einer Stelle): view = lesen, tests = Tests pflegen (schreiben), admin = Probes einrichten/löschen (Verwaltung).
import crypto from 'node:crypto';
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
`;

export const PROBE_KINDS = ['ping', 'dns', 'trace', 'http', 'snmp', 'p2p', 'speed'];
const MIN_INTERVAL = { ping: 30, dns: 30, http: 30, trace: 300, snmp: 60, p2p: 30, speed: 900 };
const SNMP_AUTH = ['MD5', 'SHA', 'SHA-256', 'SHA-512'];
const SNMP_PRIV = ['AES', 'DES'];
const DNS_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'PTR', 'SOA', 'SRV', 'TXT', 'CAA'];
const DEFAULTS = { public_url: '', position_url: 'https://ipinfo.io/json', sync_s: 60, retention_days: 30, raw_days: 14, p2p_port: 8862 };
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
  for (const [col, def] of Object.entries({ position_req: 'INTEGER NOT NULL DEFAULT 0' })) {
    if (!db.prepare('PRAGMA table_info(probes)').all().some(c => c.name === col)) db.exec(`ALTER TABLE probes ADD COLUMN ${col} ${def}`);
  }

  const note = (action, detail, tid) => accounting?.note(action, detail, { scopes: [tKey(tid ?? null)] });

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
    if ('sync_s' in b) cur.sync_s = Math.min(900, Math.max(15, Math.round(Number(b.sync_s) || 60)));
    if ('retention_days' in b) cur.retention_days = Math.min(90, Math.max(1, Math.round(Number(b.retention_days) || 30)));
    if ('raw_days' in b) cur.raw_days = Math.min(60, Math.max(2, Math.round(Number(b.raw_days) || 14)));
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
  function publicProbe(p) {
    const h = json(p.health, {});
    return {
      id: p.id, name: p.name, description: p.description, tenant_id: p.tenant_id ?? null, location_id: p.location_id ?? null,
      enrolled: !!p.token_sha256, enrolled_at: p.enrolled_at, enroll_pending: !!(p.enroll_sha256 && p.enroll_exp && Date.parse(p.enroll_exp) > Date.now()),
      enroll_exp: p.enroll_exp, last_seen: p.last_seen, online: online(p), last_ip: p.last_ip, agent: p.agent, hostname: p.hostname,
      health: h, position: json(p.position, {}), position_at: p.position_at, update_req: !!p.update_req, disabled: !!p.disabled,
      agentLatest: agentInfo().version, agentOld: !!(p.agent && agentInfo().version && cmpVersion(p.agent, agentInfo().version) < 0)
    };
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
  function create(acc, b) {
    const tid = b.tenant_id ? Number(b.tenant_id) : null;
    need(acc, 'admin', tid);
    const name = String(b.name || '').trim().slice(0, 80) || fail(T('Name fehlt'));
    if (db.prepare('SELECT 1 FROM probes WHERE lower(name) = lower(?)').get(name)) fail(T('Eine Probe mit diesem Namen gibt es schon'));
    const loc = checkLocation(b.location_id, tid);
    const r = db.prepare('INSERT INTO probes (name, description, tenant_id, location_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(name, String(b.description || '').slice(0, 500), tid, loc, nowIso());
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
    db.prepare('UPDATE probes SET name = ?, description = ?, tenant_id = ?, location_id = ?, disabled = ? WHERE id = ?')
      .run(name, 'description' in b ? String(b.description || '').slice(0, 500) : p.description, tid, loc, 'disabled' in b ? (b.disabled ? 1 : 0) : p.disabled, p.id);
    note('Probe geändert', name, tid);
    return publicProbe(probeRow(p.id));
  }
  function remove(acc, id) {
    const p = probeRow(id);
    need(acc, 'admin', p.tenant_id);
    for (const t of ['probe_results', 'probe_hourly', 'probe_last', 'probe_health']) db.prepare(`DELETE FROM ${t} WHERE probe_id = ?`).run(p.id);
    db.prepare('DELETE FROM probes WHERE id = ?').run(p.id);
    note('Probe gelöscht', p.name, p.tenant_id);
    return { ok: true };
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
    db.prepare('UPDATE probes SET update_req = 1 WHERE id = ?').run(p.id);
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
    target: json(t.target, {}), thresholds: json(t.thresholds, {}), enabled: !!t.enabled, description: t.description, updated_at: t.updated_at
  });
  const tests = acc => db.prepare('SELECT * FROM probe_tests ORDER BY kind, lower(name)').all().filter(t => allowed(acc, 'view', t.tenant_id)).map(pubTest);
  const hostOk = v => /^[A-Za-z0-9.:_\-[\]]{1,253}$/.test(v) && !v.startsWith('-');
  const ipOk = v => /^[\d.]+$/.test(v) ? v.split('.').length === 4 && v.split('.').every(x => Number(x) <= 255) : /^[0-9a-f:]+$/i.test(v) && v.includes(':');
  const enc = v => (secrets ? secrets.encrypt(String(v)) : String(v));
  const dec = v => { try { return secrets ? secrets.decrypt(v) : v; } catch { return ''; } };
  function cleanParams(kind, p, cur = {}) {
    p = p || {};
    if (kind === 'ping') {
      const target = String(p.target || '').trim();
      if (!hostOk(target)) fail(T('Ziel: IP-Adresse oder Name'));
      return { target, count: Math.min(50, Math.max(1, Math.round(Number(p.count) || 10))), interval: Math.min(5, Math.max(0.2, Number(p.interval) || 0.5)), size: Math.min(1472, Math.max(16, Math.round(Number(p.size) || 56))), family: ['4', '6'].includes(String(p.family)) ? String(p.family) : '' };
    }
    if (kind === 'dns') {
      const name = String(p.name || '').trim().replace(/\.$/, '');
      if (!/^[A-Za-z0-9_.-]{1,253}$/.test(name) || !name.includes('.')) fail(T('Name: vollständiger DNS-Name, z. B. example.com'));
      const server = String(p.server || '').split(/[\s,;]+/).filter(Boolean);
      for (const s of server) if (!ipOk(s)) fail(T('DNS-Server: „{0}“ ist keine IP-Adresse', raw(s)));
      const type = DNS_TYPES.includes(String(p.type || 'A').toUpperCase()) ? String(p.type || 'A').toUpperCase() : fail(T('Typ nicht unterstützt'));
      const port = Math.round(Number(p.port) || 53);
      if (port < 1 || port > 65535) fail(T('Port zwischen 1 und 65535'));
      return { name, server: server.slice(0, 1).join(''), port, type, uncached: !!p.uncached, tcp: !!p.tcp, timeout: Math.min(10, Math.max(1, Number(p.timeout) || 3)), expect: String(p.expect || '').trim().slice(0, 200) };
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
      return { url, method: p.method === 'HEAD' ? 'HEAD' : 'GET', timeout: Math.min(60, Math.max(1, Number(p.timeout) || 10)), expect_status: st, contains: String(p.contains || '').slice(0, 200), follow: p.follow !== false, verify_tls: p.verify_tls !== false };
    }
    if (kind === 'snmp') {
      const host = String(p.host || '').trim();
      if (!hostOk(host)) fail(T('Gerät: IP-Adresse oder Name'));
      const version = String(p.version) === '3' ? '3' : '2c';
      const out = { host, port: Math.min(65535, Math.max(1, Math.round(Number(p.port) || 161))), version, timeout: Math.min(10, Math.max(1, Number(p.timeout) || 3)),
        interfaces: String(p.interfaces || '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 64).join(', ') };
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
    return fail(T('Unbekannte Testart'));
  }
  // Für den Browser: Zugangsdaten nie mitschicken, nur ob sie gesetzt sind
  function maskParams(kind, p) {
    if (kind !== 'snmp') return p;
    const { community_enc: c, auth_pass_enc: a, priv_pass_enc: v, ...rest } = p;
    return { ...rest, has_community: !!c, has_auth: !!a, has_priv: !!v };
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
  function cleanThresholds(th) {
    th = th || {};
    const out = {};
    for (const k of ['warn', 'crit', 'loss_warn', 'loss_crit']) { const v = num(th[k]); if (v !== null && v >= 0) out[k] = v; }
    return out;
  }
  function saveTest(acc, id, b) {
    const cur = id ? testRow(id) : null;
    const tid = 'tenant_id' in b ? (b.tenant_id ? Number(b.tenant_id) : null) : cur?.tenant_id ?? null;
    if (cur) need(acc, 'tests', cur.tenant_id);
    need(acc, 'tests', tid);
    const kind = cur ? cur.kind : PROBE_KINDS.includes(b.kind) ? b.kind : fail(T('Unbekannte Testart'));
    const name = String(b.name ?? cur?.name ?? '').trim().slice(0, 100) || fail(T('Name fehlt'));
    const params = b.params ? cleanParams(kind, b.params, json(cur?.params, {})) : json(cur?.params, {});
    if (kind === 'p2p' && tid) { const peer = probeRow(params.peer_id); if (peer.tenant_id !== tid) fail(T('Probe „{0}“ gehört zu einem anderen Mandanten', raw(peer.name))); }
    const interval = Math.min(86400, Math.max(MIN_INTERVAL[kind], Math.round(Number(b.interval ?? cur?.interval_s) || 60)));
    const target = cleanTarget(b.target ?? json(cur?.target, {}), tid);
    const thresholds = cleanThresholds(b.thresholds ?? json(cur?.thresholds, {}));
    const enabled = 'enabled' in b ? (b.enabled ? 1 : 0) : cur ? cur.enabled : 1;
    const desc = String(b.description ?? cur?.description ?? '').slice(0, 500);
    if (cur) {
      db.prepare('UPDATE probe_tests SET tenant_id = ?, name = ?, params = ?, interval_s = ?, target = ?, thresholds = ?, enabled = ?, description = ?, updated_at = ? WHERE id = ?')
        .run(tid, name, JSON.stringify(params), interval, JSON.stringify(target), JSON.stringify(thresholds), enabled, desc, nowIso(), cur.id);
    } else {
      id = Number(db.prepare('INSERT INTO probe_tests (tenant_id, name, kind, params, interval_s, target, thresholds, enabled, description, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(tid, name, kind, JSON.stringify(params), interval, JSON.stringify(target), JSON.stringify(thresholds), enabled, desc, nowIso()).lastInsertRowid);
    }
    note(cur ? 'Probe-Test geändert' : 'Probe-Test angelegt', name, tid);
    return pubTest(testRow(id));
  }
  function removeTest(acc, id) {
    const t = testRow(id);
    need(acc, 'tests', t.tenant_id);
    for (const tb of ['probe_results', 'probe_hourly', 'probe_last']) db.prepare(`DELETE FROM ${tb} WHERE test_id = ?`).run(t.id);
    db.prepare('DELETE FROM probe_tests WHERE id = ?').run(t.id);
    note('Probe-Test gelöscht', t.name, t.tenant_id);
    return { ok: true };
  }
  // Welche Tests laufen auf dieser Probe? (direkt, über ihren Standort, über eine Gruppe mit ihrem Standort, oder „alle“)
  function testsFor(p) {
    const grpIds = new Set(db.prepare('SELECT id, location_ids FROM probe_groups').all().filter(g => p.location_id && json(g.location_ids, []).includes(p.location_id)).map(g => g.id));
    return db.prepare('SELECT * FROM probe_tests WHERE enabled = 1 ORDER BY id').all().filter(t => {
      // Mandanten-Test nur auf Probes dieses Mandanten; globale Tests auf globalen Probes (bzw. „alle“: allen)
      if (t.tenant_id && t.tenant_id !== p.tenant_id) return false;
      const tg = json(t.target, {});
      if (tg.all) return !t.tenant_id ? true : p.tenant_id === t.tenant_id;
      return (tg.probes || []).includes(p.id) || (p.location_id && (tg.locations || []).includes(p.location_id)) || (tg.groups || []).some(g => grpIds.has(g));
    });
  }
  // Für die Probe: SNMP-Zugangsdaten entschlüsselt (nur über die verschlüsselte Verbindung), Gegenstelle als Adresse
  function agentParams(t, p) {
    const pr = json(t.params, {});
    if (t.kind === 'snmp') {
      const { community_enc: c, auth_pass_enc: a, priv_pass_enc: v, ...rest } = pr;
      return { ...rest, ...(c ? { community: dec(c) } : {}), ...(a ? { auth_pass: dec(a) } : {}), ...(v ? { priv_pass: dec(v) } : {}) };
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
    if (kind === 'ping') return [num(d.loss), num(d.jitter)];
    if (kind === 'http') return [num(d.ttfb), num(d.cert_days)];
    if (kind === 'trace') return [Array.isArray(d.hops) ? d.hops.length : null, null];
    if (kind === 'snmp') return [num(d.in_bps), num(d.out_bps)];
    if (kind === 'p2p') return [num(d.loss), num(d.jitter)];
    if (kind === 'speed') return [num(d.up_mbps), num(d.latency)];
    return [null, null];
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
  const insRes = () => db.prepare('INSERT OR IGNORE INTO probe_results (probe_id, seq, test_id, at, ok, value, a1, a2, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const upHour = () => db.prepare(`INSERT INTO probe_hourly (probe_id, test_id, hour, n, ok_n, v_n, v_sum, v_min, v_max, a1_n, a1_sum, a2_n, a2_sum)
    VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (probe_id, test_id, hour) DO UPDATE SET n = n + 1, ok_n = ok_n + excluded.ok_n, v_n = v_n + excluded.v_n, v_sum = v_sum + excluded.v_sum,
      v_min = CASE WHEN excluded.v_min IS NULL THEN v_min WHEN v_min IS NULL OR excluded.v_min < v_min THEN excluded.v_min ELSE v_min END,
      v_max = CASE WHEN excluded.v_max IS NULL THEN v_max WHEN v_max IS NULL OR excluded.v_max > v_max THEN excluded.v_max ELSE v_max END,
      a1_n = a1_n + excluded.a1_n, a1_sum = a1_sum + excluded.a1_sum, a2_n = a2_n + excluded.a2_n, a2_sum = a2_sum + excluded.a2_sum`);
  const upLast = () => db.prepare(`INSERT INTO probe_last (probe_id, test_id, at, ok, value, a1, a2, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (probe_id, test_id) DO UPDATE SET at = excluded.at, ok = excluded.ok, value = excluded.value, a1 = excluded.a1, a2 = excluded.a2, data = excluded.data
    WHERE excluded.at >= probe_last.at`);
  function sync(p, body, ip) {
    if (p.disabled) fail(T('Probe ist gesperrt'));
    const b = body || {};
    const now = Date.now();
    const kinds = new Map(db.prepare('SELECT id, kind FROM probe_tests').all().map(t => [t.id, t.kind]));
    const results = Array.isArray(b.results) ? b.results.slice(0, 5000) : [];
    let ack = 0;
    let stored = 0;
    db.exec('BEGIN');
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
        const ok = r.ok ? 1 : 0;
        const value = num(r.value);
        const data = r.data && typeof r.data === 'object' ? r.data : {};
        let ds = JSON.stringify(data);
        if (ds.length > 16000) ds = JSON.stringify({ error: data.error ? String(data.error).slice(0, 300) : '', truncated: true });
        const [a1, a2] = extract(kind, { data });
        if (ir.run(p.id, seq, Number(r.test_id), iso, ok, value, a1, a2, ds).changes) {
          stored++;
          uh.run(p.id, Number(r.test_id), iso.slice(0, 13), ok, value === null ? 0 : 1, value ?? 0, value, value, a1 === null ? 0 : 1, a1 ?? 0, a2 === null ? 0 : 1, a2 ?? 0);
          ul.run(p.id, Number(r.test_id), iso, ok, value, a1, a2, ds);
        }
      }
      const h = b.health && typeof b.health === 'object' ? b.health : {};
      const hs = JSON.stringify(h).slice(0, 20000);
      const sets = ['last_seen = ?', 'last_ip = ?', 'agent = ?', 'health = ?', 'hostname = ?', 'last_seq = MAX(last_seq, ?)'];
      const vals = [nowIso(), ip, String(b.version || '').slice(0, 20), hs, String(h.hostname || p.hostname || '').slice(0, 100), ack];
      if (b.position && typeof b.position === 'object') { sets.push('position = ?', 'position_at = ?'); vals.push(JSON.stringify(b.position).slice(0, 20000), nowIso()); }
      db.prepare(`UPDATE probes SET ${sets.join(', ')} WHERE id = ?`).run(...vals, p.id);
      const lastH = db.prepare('SELECT MAX(at) AS at FROM probe_health WHERE probe_id = ?').get(p.id)?.at;
      if (!lastH || now - Date.parse(lastH) >= HEALTH_EVERY - 10000) db.prepare('INSERT OR REPLACE INTO probe_health (probe_id, at, data) VALUES (?, ?, ?)').run(p.id, nowIso(), hs);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    if (stored) dirty = true;
    const st = settings();
    const tl = agentTests(p);
    const ver = sha256(JSON.stringify(tl)).slice(0, 16);
    const out = { ack, config_version: ver, settings: { sync_s: st.sync_s, retention_days: st.retention_days, public_url: st.position_url, position_s: 1800, p2p_port: st.p2p_port || 0, p2p_key: st.p2p_port ? p2pKey() : '' } };
    if (b.config_version !== ver) out.tests = tl;
    if (p.update_req) {
      const ai = agentInfo();
      if (ai.version && cmpVersion(b.version || '0', ai.version) < 0) out.update = { version: ai.version, sha256: ai.sha256 };
      else db.prepare('UPDATE probes SET update_req = 0 WHERE id = ?').run(p.id);
    }
    if (p.position_req) { out.position_now = true; db.prepare('UPDATE probes SET position_req = 0 WHERE id = ?').run(p.id); }
    return out;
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
  const levelOf = (t, last) => {
    if (!last) return 'none';
    if (!last.ok) return 'bad';
    const th = t ? json(t.thresholds, {}) : {};
    if (t?.kind === 'speed') {
      if (last.value !== null && th.crit !== undefined && last.value <= th.crit) return 'bad';
      if (last.value !== null && th.warn !== undefined && last.value <= th.warn) return 'warn';
      return 'ok';
    }
    if (t?.kind === 'snmp') {
      if (last.value !== null && last.value >= (th.crit ?? 95)) return 'bad';
      if (last.value !== null && last.value >= (th.warn ?? 80)) return 'warn';
      if (json(last.data, last.data || {}).down > 0) return 'warn';
      return 'ok';
    }
    if ((t?.kind === 'ping' || t?.kind === 'p2p') && last.a1 !== null) {
      if (last.a1 >= (th.loss_crit ?? 20)) return 'bad';
      if (last.a1 >= (th.loss_warn ?? 1)) return 'warn';
    }
    if (last.value !== null) {
      if (th.crit !== undefined && last.value >= th.crit) return 'bad';
      if (th.warn !== undefined && last.value >= th.warn) return 'warn';
    }
    if (t?.kind === 'http' && last.a2 !== null && last.a2 < 14) return 'warn';
    return 'ok';
  };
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
      tests: ts.map(t => { const l = lasts.get(t.id); return { ...pubTest(t), last: l ? { at: l.at, ok: !!l.ok, value: l.value, a1: l.a1, a2: l.a2, data: json(l.data, {}) } : null, level: levelOf(t, l), spark: byTest.get(t.id) || [] }; })
    };
  }
  // Verlauf eines Tests auf einer Probe: bis 2 Tage aus den Rohwerten (5/15 Minuten), darüber je Stunde/6 Stunden
  // SNMP je Interface: aus den Einzelwerten (so lange sie aufbewahrt werden) – Ein/Aus in bit/s und Auslastung
  function ifaceSeries(p, t, h, iface) {
    const raw = settings().raw_days;
    const hh = Math.min(h, raw * 24);
    const bucketMs = hh <= 6 ? 60000 : hh <= 24 ? 5 * 60000 : hh <= 48 ? 15 * 60000 : hh <= 24 * 7 ? 3600000 : 3 * 3600000;
    const m = new Map();
    let info = null;
    for (const r of db.prepare('SELECT at, ok, data FROM probe_results WHERE probe_id = ? AND test_id = ? AND at >= ? ORDER BY at').iterate(p.id, t.id, new Date(Date.now() - hh * 3600000).toISOString())) {
      const d = json(r.data, {});
      const e = (d.interfaces || []).find(x => String(x.idx) === String(iface));
      if (!e) continue;
      info = { idx: e.idx, name: e.name, alias: e.alias, speed: e.speed };
      if (e.in_bps === null || e.in_bps === undefined) continue;
      const k = Math.floor(Date.parse(r.at) / bucketMs) * bucketMs;
      const b = m.get(k) || m.set(k, { n: 0, in: 0, out: 0, inMax: 0, outMax: 0, util: [] }).get(k);
      b.n++; b.in += e.in_bps; b.out += e.out_bps || 0; b.inMax = Math.max(b.inMax, e.in_bps); b.outMax = Math.max(b.outMax, e.out_bps || 0);
      if (e.util !== null && e.util !== undefined) b.util.push(e.util);
    }
    const points = [...m].sort((a, b) => a[0] - b[0]).map(([k, b]) => ({ t: new Date(k).toISOString(), n: b.n, ok: 1, in: b.in / b.n, out: b.out / b.n, inMax: b.inMax, outMax: b.outMax, util: b.util.length ? Math.max(...b.util) : null }));
    return { hours: hh, bucketMs, iface: info, points, test: pubTest(t), limited: hh < h };
  }
  function series(acc, probeId, testId, hours, iface) {
    const p = probeRow(probeId);
    need(acc, 'view', p.tenant_id);
    const t = testRow(testId);
    const h = Math.min(Math.max(Number(hours) || 24, 1), 24 * 400);
    if (t.kind === 'snmp' && iface !== undefined && iface !== '') return ifaceSeries(p, t, h, iface);
    const since = new Date(Date.now() - h * 3600000);
    let bucketMs;
    let points;
    if (h <= 48) {
      bucketMs = h <= 6 ? 60000 : h <= 24 ? 5 * 60000 : 15 * 60000;
      const rows = db.prepare('SELECT at, ok, value, a1, a2 FROM probe_results WHERE probe_id = ? AND test_id = ? AND at >= ? ORDER BY at').all(p.id, t.id, since.toISOString());
      const m = new Map();
      for (const r of rows) {
        const k = Math.floor(Date.parse(r.at) / bucketMs) * bucketMs;
        const e = m.get(k) || m.set(k, { n: 0, ok: 0, vs: [], a1: [], a2: [] }).get(k);
        e.n++; e.ok += r.ok;
        if (r.value !== null) e.vs.push(r.value);
        if (r.a1 !== null) e.a1.push(r.a1);
        if (r.a2 !== null) e.a2.push(r.a2);
      }
      const avg = l => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : null);
      points = [...m].sort((a, b) => a[0] - b[0]).map(([k, e]) => ({ t: new Date(k).toISOString(), n: e.n, ok: e.ok / e.n, avg: avg(e.vs), min: e.vs.length ? Math.min(...e.vs) : null, max: e.vs.length ? Math.max(...e.vs) : null, a1: avg(e.a1), a2: avg(e.a2) }));
    } else {
      bucketMs = h <= 24 * 14 ? 3600000 : 6 * 3600000;
      const rows = db.prepare('SELECT * FROM probe_hourly WHERE probe_id = ? AND test_id = ? AND hour >= ? ORDER BY hour').all(p.id, t.id, since.toISOString().slice(0, 13));
      const m = new Map();
      for (const r of rows) {
        const k = Math.floor(Date.parse(`${r.hour}:00:00Z`) / bucketMs) * bucketMs;
        const e = m.get(k) || m.set(k, { n: 0, ok: 0, vn: 0, vs: 0, min: null, max: null, a1n: 0, a1s: 0, a2n: 0, a2s: 0 }).get(k);
        e.n += r.n; e.ok += r.ok_n; e.vn += r.v_n; e.vs += r.v_sum; e.a1n += r.a1_n; e.a1s += r.a1_sum; e.a2n += r.a2_n; e.a2s += r.a2_sum;
        if (r.v_min !== null) e.min = e.min === null ? r.v_min : Math.min(e.min, r.v_min);
        if (r.v_max !== null) e.max = e.max === null ? r.v_max : Math.max(e.max, r.v_max);
      }
      points = [...m].sort((a, b) => a[0] - b[0]).map(([k, e]) => ({ t: new Date(k).toISOString(), n: e.n, ok: e.n ? e.ok / e.n : null, avg: e.vn ? e.vs / e.vn : null, min: e.min, max: e.max, a1: e.a1n ? e.a1s / e.a1n : null, a2: e.a2n ? e.a2s / e.a2n : null }));
    }
    const last = db.prepare('SELECT * FROM probe_last WHERE probe_id = ? AND test_id = ?').get(p.id, t.id);
    // Traceroute: letzte unterschiedliche Wege (Pfadwechsel)
    let paths = null;
    if (t.kind === 'trace') {
      paths = [];
      let prev = null;
      for (const r of db.prepare('SELECT at, data FROM probe_results WHERE probe_id = ? AND test_id = ? AND at >= ? ORDER BY at').all(p.id, t.id, since.toISOString())) {
        const d = json(r.data, {});
        if (d.path && d.path !== prev) { paths.push({ at: r.at, path: d.path, hops: (d.hops || []).map(x => x.ip || '*') }); prev = d.path; }
      }
      paths = paths.slice(-10);
    }
    return { hours: h, bucketMs, test: pubTest(t), points, last: last ? { at: last.at, ok: !!last.ok, value: last.value, a1: last.a1, a2: last.a2, data: json(last.data, {}) } : null, level: levelOf(t, last), paths };
  }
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
        const lv = levelOf(t, l);
        levels[lv]++;
        if (lv === 'bad' || lv === 'warn') problems.push({ probe_id: p.id, probe: p.name, test_id: t.id, test: t.name, kind: t.kind, level: lv, at: l?.at, value: l?.value ?? null, a1: l?.a1 ?? null, error: json(l?.data, {}).error || '' });
      }
      const health = db.prepare('SELECT at, data FROM probe_health WHERE probe_id = ? AND at >= ? ORDER BY at').all(p.id, since)
        .map(r => { const d = json(r.data, {}); return { t: r.at, cpu: d.cpu ?? null, mem: d.mem_total ? (1 - d.mem_avail / d.mem_total) * 100 : null, disk: d.disk_total ? (1 - d.disk_free / d.disk_total) * 100 : null }; });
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
        lines.push({ probe_id: p.id, probe: p.name, location_id: p.location_id, test_id: t.id, test: t.name, at: l?.at || null, level: levelOf(t, l), sysname: d.sysname || '', host: d.host || '',
          in_bps: d.in_bps ?? null, out_bps: d.out_bps ?? null, interfaces: (d.interfaces || []).length, down: d.down || 0, error: d.error || '',
          top: top ? { idx: top.idx, name: top.name, alias: top.alias, util: top.util, in_bps: top.in_bps, out_bps: top.out_bps, speed: top.speed } : null });
      }
    }
    const order = { bad: 0, warn: 1 };
    problems.sort((a, b) => order[a.level] - order[b.level] || a.probe.localeCompare(b.probe));
    return {
      probes, problems: problems.slice(0, 50), problemCount: problems.length, locations: [...byLoc.values()], tests: testCount, lines,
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
    db.prepare('DELETE FROM probe_hourly WHERE hour < ?').run(new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 13));
    db.prepare('DELETE FROM probe_health WHERE at < ?').run(new Date(Date.now() - 8 * 86400000).toISOString());
    db.prepare("UPDATE probes SET enroll_sha256 = NULL, enroll_exp = NULL WHERE enroll_exp IS NOT NULL AND enroll_exp < ?").run(nowIso());
  }
  setInterval(() => { try { cleanup(); } catch (err) { logger.warn?.('Probes aufräumen:', err.message); } }, 3600000).unref?.();

  return {
    settings, putSettings, list, create, update, remove, reEnroll, requestUpdate, requestPosition, groups, saveGroup, removeGroup,
    tests, saveTest, removeTest, probeDetail, series, dashboard, agentRouter, installRouter, allowed, agentInfo,
    changed: () => { const d = dirty; dirty = false; return d; }, _sync: sync, _enroll: enroll
  };
}
