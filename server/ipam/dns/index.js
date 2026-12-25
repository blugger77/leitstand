// DNS im Netzplan: BIND9-Server (über den Leitstand DNS-Agenten), Zonen, Einträge, Prüfung, Abgleich, Statistik, Sicherung.
//
// Der Netzplan ist führend. Aus den Adressen entstehen A/AAAA (Hostname + Domain), PTR (wenn es die Reverse-Zone gibt)
// und CNAMEs („weitere Namen“). Dazu kommen freie Einträge je Zone (MX, TXT, SRV, Wildcards …).
// Übertragen wird nur auf den Primary; der Secondary folgt über Catalog-Zone und Zonentransfer.
//
// Sicherheit beim Abgleich: gelöscht wird auf dem Server nur, was der Leitstand selbst angelegt hat (dns_owned)
// oder was ein Name/Typ ersetzt, den der Plan führt. Alles andere steht unter „Nur auf dem Server“ zur Entscheidung.
import fs from 'node:fs';
import { Resolver } from 'node:dns/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAddr, fmt, keyOf } from '../../../public/ipcore.js';
import * as D from '../../../public/ipam/dnsname.js';
import { call, rawRequest, cmpVersion, normFp, fpText } from './agent.js';
import { parseZone, zoneFromFilename } from './zonefile.js';
import { createDnsQueries } from './queries.js';
import { request as httpRequest } from '../../http.js';
import * as DT from './dnstool.js';
import { T, raw } from '../i18n.js';
import { AccessError } from '../access.js';

export const DNS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS dns_servers (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT NOT NULL,
    url          TEXT NOT NULL,
    config_enc   TEXT,
    fingerprint  TEXT NOT NULL DEFAULT '',
    role         TEXT NOT NULL DEFAULT '',
    primary_id   INTEGER,
    spaces       TEXT NOT NULL DEFAULT '[]',
    auto         INTEGER NOT NULL DEFAULT 0,
    backup_every INTEGER NOT NULL DEFAULT 24,
    backup_keep  INTEGER NOT NULL DEFAULT 14,
    state        TEXT NOT NULL DEFAULT '{}',
    created_at   TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS dns_zones (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id   INTEGER NOT NULL,
    name        TEXT NOT NULL,
    managed     INTEGER NOT NULL DEFAULT 1,
    ttl         INTEGER,
    note        TEXT NOT NULL DEFAULT '',
    present     INTEGER NOT NULL DEFAULT 1,
    serial      INTEGER,
    UNIQUE (server_id, name)
  );
  CREATE TABLE IF NOT EXISTS dns_records (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    zone_id    INTEGER NOT NULL,
    name       TEXT NOT NULL,
    type       TEXT NOT NULL,
    ttl        INTEGER,
    data       TEXT NOT NULL,
    comment    TEXT NOT NULL DEFAULT '',
    enabled    INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS dns_owned (
    server_id INTEGER NOT NULL,
    key       TEXT NOT NULL,
    PRIMARY KEY (server_id, key)
  );
  CREATE TABLE IF NOT EXISTS dns_ignores (
    server_id INTEGER NOT NULL,
    key       TEXT NOT NULL,
    at        TEXT NOT NULL,
    PRIMARY KEY (server_id, key)
  );
  CREATE TABLE IF NOT EXISTS ipam_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS dns_stats (
    server_id INTEGER NOT NULL,
    at        TEXT NOT NULL,
    data      TEXT NOT NULL,
    PRIMARY KEY (server_id, at)
  );
`;
export const DNS_COLUMNS = {
  spaces: { dns_domain: "TEXT NOT NULL DEFAULT ''" },
  // auto: sofort übertragen je Zone – NULL = wie der Server, 0 = bei Bedarf, 1 = automatisch
  dns_zones: { auto: 'INTEGER', tenant_id: 'INTEGER' },
  nets: { dns_domain: "TEXT NOT NULL DEFAULT ''" },
  // dns_fwd: Vorwärtsauflösung beim Prüfen (JSON-Liste der IPs, [] = keine Antwort), dns_fqdn: der dabei gefragte Name
  addresses: { dns_domain: "TEXT NOT NULL DEFAULT ''", dns_alias: "TEXT NOT NULL DEFAULT ''", dns_fwd: 'TEXT', dns_fqdn: 'TEXT', dns_fwd_at: 'TEXT' }
};

const AGENT_PATH = fileURLToPath(new URL('../../../deploy/dns/ns-agent.py', import.meta.url));
const DEPLOY_DIR = path.dirname(AGENT_PATH);
const STATS_EVERY = 5 * 60 * 1000;
const STATS_KEEP_DAYS = 8;
const AUTO_DELAY = 3000;
const TICK = 60 * 1000;
const json = (v, d) => { try { return JSON.parse(v || '') ?? d; } catch { return d; } };
const nowIso = () => new Date().toISOString();
const sep = '\t';
const recKey = r => [r.zone, r.name, r.type, r.data].join(sep);
const setKey = r => [r.zone, r.name, r.type].join(sep);
const issue = (level, code, msg, args = [], extra = {}) => ({ level, code, msg, args: args.map(a => String(a)), ...extra });

// Bundled agent: Version der mitgelieferten Datei (für „Agent aktualisieren“)
function bundledAgent() {
  try {
    const src = fs.readFileSync(AGENT_PATH);
    const m = /^VERSION = '([0-9.]+)'/m.exec(src.toString('utf8'));
    return { src, version: m ? m[1] : null };
  } catch { return { src: null, version: null }; }
}

export function createDns({ db, store, journal, secrets, dataDir, logger = console, onChange = () => {}, recheckForward = async () => {} }) {
  const { fail } = store.internal;
  const note = (a, d) => store.note(a, d);
  const backupRoot = path.join(dataDir, 'dns-backups');
  const addrStates = new Map(); // Primary-ID → { at, map: Adresse-ID → Zustand }

  // ---------- Server ----------

  // Ein DNS-Server gehört einem Mandanten (oder ist globale Infrastruktur). Ältere Einträge: Mandant aus den bedienten Bereichen,
  // wenn alle zum selben Mandanten gehören
  if (!db.prepare('PRAGMA table_info(dns_servers)').all().some(c => c.name === 'tenant_id')) {
    db.exec('ALTER TABLE dns_servers ADD COLUMN tenant_id INTEGER');
    for (const r of db.prepare('SELECT id, spaces FROM dns_servers').all()) {
      const ts = [...new Set(json(r.spaces, []).map(sid => db.prepare('SELECT tenant_id FROM spaces WHERE id = ?').get(Number(sid))?.tenant_id ?? null))];
      if (ts.length === 1 && ts[0]) db.prepare('UPDATE dns_servers SET tenant_id = ? WHERE id = ?').run(ts[0], r.id);
    }
  }
  const tenantRef = v => (v ? (db.prepare('SELECT 1 FROM tenants WHERE id = ?').get(Number(v)) ? Number(v) : fail(T('Mandant nicht gefunden'))) : null);

  const rowOf = id => db.prepare('SELECT * FROM dns_servers WHERE id = ?').get(Number(id)) || fail(T('DNS-Server nicht gefunden'));
  const stateOf = row => json(row.state, {});
  const setState = (id, patch) => {
    const row = db.prepare('SELECT state FROM dns_servers WHERE id = ?').get(id);
    if (!row) return;
    db.prepare('UPDATE dns_servers SET state = ? WHERE id = ?').run(JSON.stringify({ ...json(row.state, {}), ...patch }), id);
  };
  const connOf = row => ({ url: row.url, token: (row.config_enc ? secrets.decrypt(row.config_enc) : null)?.token || '', fingerprint: row.fingerprint });
  const agent = (row, method, p, body, opts) => call(connOf(row), method, p, body, opts);
  const userErr = err => fail(T(err.message));
  const primaries = () => db.prepare("SELECT * FROM dns_servers WHERE role = 'primary' ORDER BY id").all();
  const requirePrimary = id => {
    const row = rowOf(id);
    if (row.role !== 'primary') fail(T('Zonen und Einträge gehören zum Primary – {0} ist Secondary', raw(row.name)));
    return row;
  };

  function publicServer(row) {
    const st = stateOf(row);
    const latest = bundledAgent().version;
    return {
      id: row.id, tenant_id: row.tenant_id ?? null, name: row.name, url: row.url, fingerprint: fpText(row.fingerprint), role: row.role, primary_id: row.primary_id,
      spaces: json(row.spaces, []), auto: !!row.auto, backup_every: row.backup_every, backup_keep: row.backup_keep,
      hostname: st.hostname || '', agent: st.agent || '', agentLatest: latest, agentOld: !!(st.agent && latest && cmpVersion(st.agent, latest) < 0),
      status: st.status || null, statusAt: st.statusAt || null, error: st.error || '', open: st.open ?? null, openZones: st.openZones || {}, checkedAt: st.checkedAt || null,
      checkError: st.checkError || '', issues: st.issues || null, autoState: st.autoState || null, lastBackup: st.lastBackup || null,
      settings: st.settings || null, updating: !!updating.get(row.id), autoUpdate: st.autoUpdate || null
    };
  }
  const list = () => db.prepare("SELECT * FROM dns_servers ORDER BY CASE role WHEN 'primary' THEN 0 ELSE 1 END, name").all().map(publicServer);

  // Abfragen und Filter (Blocklisten) – gelten für alle eigenen DNS-Server
  const queries = createDnsQueries({
    db, dataDir, agent, fail, logger, onChange: () => onChange(),
    servers: () => db.prepare("SELECT * FROM dns_servers ORDER BY CASE role WHEN 'primary' THEN 0 ELSE 1 END, id").all(),
    stateOf, setState: (id, patch) => setState(id, patch), note: (a, d) => note(a, d)
  });

  // Erstverbindung prüfen: Fingerabdruck zeigen, Token testen, Rolle und Name lesen
  async function test(body, current = null) {
    const url = String(body.url || current?.url || '').trim().replace(/\/+$/, '');
    if (!/^https:\/\/[^/\s]+$/i.test(url)) fail(T('Agent-URL wie https://192.168.5.53:9053 angeben'));
    const token = String(body.token || '').trim() || (current?.config_enc ? secrets.decrypt(current.config_enc)?.token : '') || '';
    let fingerprint = normFp(body.fingerprint ?? current?.fingerprint ?? '');
    let r;
    try {
      r = await rawRequest({ url, fingerprint }, 'GET', '/api/health', undefined, { timeout: 8000 });
    } catch (err) {
      if (err.mismatch) fail(T('Zertifikat passt nicht: erwartet {0}, Server zeigt {1}', raw(fpText(fingerprint)), raw(err.fingerprint)));
      fail(T(err.message));
    }
    const health = json(r.body.toString('utf8'), null);
    if (!health?.ok || !health.agent) fail(T('Antwort ist nicht vom Leitstand DNS-Agenten'));
    if (!fingerprint) fingerprint = normFp(r.fingerprint);
    if (!fingerprint) fail(T('Kein Zertifikat erhalten'));
    const seen = r.fingerprint;
    const out = { url, fingerprint: fpText(fingerprint), seen, health, trustedFp: !!normFp(body.fingerprint ?? current?.fingerprint ?? '') };
    if (!token) return { ...out, needToken: true };
    try {
      out.status = await call({ url, token, fingerprint }, 'GET', '/api/status', undefined, { timeout: 15000 });
    } catch (err) { fail(T(err.message)); }
    out.token = token;
    return out;
  }

  // Secondary dem Primary zuordnen (über die IP aus der Agent-Konfiguration)
  function pairOf(status) {
    if (status?.role !== 'secondary' || !status.primary?.ip) return null;
    const ip = status.primary.ip;
    for (const p of primaries()) {
      const st = stateOf(p);
      let host = '';
      try { host = new URL(p.url).hostname.replace(/^\[|\]$/g, ''); } catch { /* egal */ }
      if (host === ip || (st.settings?.nameservers || []).some(n => n.ip === ip)) return p.id;
    }
    return null;
  }

  const hostOfUrl = u => { try { return new URL(u).hostname.replace(/^\[|\]$/g, ''); } catch { return ''; } };
  async function create(body) {
    const r = await test(body);
    if (r.needToken) fail(T('Agent-Token fehlt'));
    if (db.prepare('SELECT 1 FROM dns_servers WHERE url = ?').get(r.url)) fail(T('{0} ist schon eingetragen', raw(r.url)));
    const taken = n => !!db.prepare('SELECT 1 FROM dns_servers WHERE lower(name) = lower(?)').get(n);
    let name = String(body.name || '').trim().slice(0, 60);
    if (name && taken(name)) fail(T('Den Namen „{0}“ hat schon ein anderer Server', raw(name)));
    if (!name) name = [r.status.hostname, `${r.status.hostname}-${r.status.role}`, hostOfUrl(r.url)].find(n => n && !taken(n)) || r.url;
    const id = Number(db.prepare(`INSERT INTO dns_servers (tenant_id, name, url, config_enc, fingerprint, role, primary_id, spaces, auto, state, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`).run(tenantRef(body.tenant_id), name, r.url, secrets.encrypt({ token: r.token }), normFp(r.fingerprint), r.status.role,
      pairOf(r.status), JSON.stringify(Array.isArray(body.spaces) ? body.spaces.map(Number) : []),
      JSON.stringify({ hostname: r.status.hostname, agent: r.status.agent, status: r.status, statusAt: nowIso() }), nowIso()).lastInsertRowid);
    note('DNS-Server eingetragen', `${name} (${r.status.role})`);
    // Secondaries, die vorher da waren, jetzt zuordnen
    if (r.status.role === 'primary') for (const s of db.prepare("SELECT * FROM dns_servers WHERE role = 'secondary' AND primary_id IS NULL").all()) {
      const pid = pairOf(stateOf(s).status);
      if (pid) db.prepare('UPDATE dns_servers SET primary_id = ? WHERE id = ?').run(pid, s.id);
    }
    const row = rowOf(id);
    if (row.role === 'primary') await refresh(id).catch(() => {});
    onChange();
    return publicServer(rowOf(id));
  }

  async function update(id, body) {
    const row = rowOf(id);
    const sets = {};
    if ('name' in body) {
      sets.name = String(body.name || '').trim().slice(0, 60) || row.name;
      if (db.prepare('SELECT 1 FROM dns_servers WHERE lower(name) = lower(?) AND id != ?').get(sets.name, id)) fail(T('Den Namen „{0}“ hat schon ein anderer Server', raw(sets.name)));
    }
    if ('url' in body || 'token' in body || 'fingerprint' in body) {
      const r = await test(body, row);
      if (r.needToken) fail(T('Agent-Token fehlt'));
      if (r.status.role !== row.role) fail(T('Dieser Agent ist {0}, eingetragen war {1} – bitte als neuen Server eintragen', raw(r.status.role), raw(row.role)));
      Object.assign(sets, { url: r.url, fingerprint: normFp(r.fingerprint), config_enc: secrets.encrypt({ token: r.token }) });
    }
    if ('spaces' in body) sets.spaces = JSON.stringify((Array.isArray(body.spaces) ? body.spaces : []).map(Number).filter(Boolean));
    if ('auto' in body) sets.auto = body.auto ? 1 : 0;
    if ('backup_every' in body) {
      const v = Number(body.backup_every);
      if (![0, 6, 12, 24, 48, 168].includes(v)) fail(T('Sicherungsintervall: aus, 6, 12, 24, 48 Stunden oder wöchentlich'));
      sets.backup_every = v;
    }
    if ('backup_keep' in body) {
      const v = Number(body.backup_keep);
      if (!(Number.isInteger(v) && v >= 1 && v <= 365)) fail(T('Anzahl Sicherungen zwischen 1 und 365'));
      sets.backup_keep = v;
    }
    if ('primary_id' in body) sets.primary_id = body.primary_id ? Number(body.primary_id) : null;
    if ('tenant_id' in body) sets.tenant_id = tenantRef(body.tenant_id);
    const keys = Object.keys(sets);
    if (keys.length) db.prepare(`UPDATE dns_servers SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map(k => sets[k]), row.id);
    note('DNS-Server geändert', sets.name || row.name);
    if (sets.auto) scheduleAuto();
    onChange();
    return publicServer(rowOf(id));
  }

  function remove(id) {
    const row = rowOf(id);
    const zones = db.prepare('SELECT id FROM dns_zones WHERE server_id = ?').all(row.id).map(z => z.id);
    for (const z of zones) db.prepare('DELETE FROM dns_records WHERE zone_id = ?').run(z);
    for (const t of ['dns_zones', 'dns_owned', 'dns_ignores', 'dns_stats']) db.prepare(`DELETE FROM ${t} WHERE server_id = ?`).run(row.id);
    db.prepare('UPDATE dns_servers SET primary_id = NULL WHERE primary_id = ?').run(row.id);
    db.prepare('DELETE FROM dns_servers WHERE id = ?').run(row.id);
    note('DNS-Server entfernt', row.name);
    onChange();
    return { ok: true, note: 'Sicherungen bleiben im Datenordner unter dns-backups erhalten.' };
  }

  // Status und Einstellungen holen, Zonenliste angleichen
  async function refresh(id) {
    const row = rowOf(id);
    let status;
    let settings = null;
    try {
      status = await agent(row, 'GET', '/api/status', undefined, { timeout: 15000 });
      if (row.role === 'primary') settings = await agent(row, 'GET', '/api/settings', undefined, { timeout: 10000 });
    } catch (err) {
      const was = stateOf(row).error;
      setState(row.id, { error: err.message, statusAt: nowIso() });
      if (was !== err.message) onChange();
      fail(T(err.message));
    }
    // Neu zeichnen lassen nur, wenn sich etwas Sichtbares geändert hat (sonst springt die Ansicht alle paar Minuten)
    const sig = () => JSON.stringify([stateOf(rowOf(id)).error || '', stateOf(rowOf(id)).agent || '', rowOf(id).role,
      db.prepare('SELECT name, present, serial FROM dns_zones WHERE server_id = ? ORDER BY name').all(id),
      (({ running, zones, forwarders, primary, secondaries }) => [running, (zones || []).map(z => `${z.name}:${z.serial}`), forwarders, primary, secondaries])(stateOf(rowOf(id)).status || {})]);
    const before = sig();
    setState(row.id, { status, settings, hostname: status.hostname, agent: status.agent, statusAt: nowIso(), error: '' });
    // Filter/Abfrage-Log wie im Leitstand eingestellt? (neuer Server, Agent gerade aktualisiert) – sonst angleichen
    if (status.blocking) {
      const fc = queries.config();
      if (!!status.query_log !== fc.query_log || !!status.blocking.enabled !== !!fc.blocking.enabled) {
        agent(row, 'PUT', '/api/blocking', { ...fc.blocking, query_log: fc.query_log }, { timeout: 120000 })
          .catch(err => logger.warn?.('DNS-Filter angleichen:', err.message));
      }
    }
    if (status.role !== row.role) db.prepare('UPDATE dns_servers SET role = ? WHERE id = ?').run(status.role, row.id);
    if (status.role === 'secondary' && !row.primary_id) {
      const pid = pairOf(status);
      if (pid) db.prepare('UPDATE dns_servers SET primary_id = ? WHERE id = ?').run(pid, row.id);
    }
    if (status.role === 'primary') {
      const have = new Map(db.prepare('SELECT * FROM dns_zones WHERE server_id = ?').all(row.id).map(z => [z.name, z]));
      const seen = new Set();
      for (const z of status.zones || []) {
        seen.add(z.name);
        if (have.has(z.name)) db.prepare('UPDATE dns_zones SET present = 1, serial = ? WHERE id = ?').run(z.serial ?? null, have.get(z.name).id);
        else db.prepare('INSERT INTO dns_zones (server_id, name, managed, present, serial) VALUES (?, ?, 1, 1, ?)').run(row.id, z.name, z.serial ?? null);
      }
      for (const [name, z] of have) if (!seen.has(name) && z.present) db.prepare('UPDATE dns_zones SET present = 0 WHERE id = ?').run(z.id);
    }
    if (sig() !== before) onChange();
    return publicServer(rowOf(id));
  }

  async function refreshAll() {
    for (const r of db.prepare('SELECT id FROM dns_servers').all()) await refresh(r.id).catch(() => {});
  }

  // Status eines Primary mit seinen Secondaries: Seriennummern je Zone vergleichen
  async function overview(id) {
    const row = rowOf(id);
    const pid = row.role === 'primary' ? row.id : row.primary_id;
    const group = pid ? db.prepare('SELECT * FROM dns_servers WHERE id = ? OR primary_id = ?').all(pid, pid) : [row];
    const out = [];
    for (const s of group) {
      try { await refresh(s.id); } catch { /* Fehler steht im Status */ }
      out.push(publicServer(rowOf(s.id)));
    }
    const prim = out.find(s => s.role === 'primary');
    const zones = (prim?.status?.zones || []).map(z => ({
      name: z.name, serial: z.serial,
      secondaries: out.filter(s => s.role === 'secondary').map(s => {
        const sz = (s.status?.zones || []).find(x => x.name === z.name);
        return { id: s.id, name: s.name, serial: sz?.serial ?? null, state: !s.status ? 'unknown' : !sz ? 'missing' : sz.serial === z.serial ? 'ok' : 'behind' };
      })
    }));
    return { servers: out, zones };
  }

  async function checkConf(id) {
    const row = rowOf(id);
    try { return await agent(row, 'GET', '/api/check', undefined, { timeout: 60000 }); } catch (err) { userErr(err); }
  }

  // ---------- Einstellungen des Servers (Forwarder, Weiterleitungen, Zugriff, Nameserver …) ----------

  async function getSettings(id) {
    const row = rowOf(id);
    try { return await agent(row, 'GET', '/api/settings'); } catch (err) { userErr(err); }
  }

  async function putSettings(id, body) {
    const row = rowOf(id);
    const b = {};
    const ips = (v, what) => D.aliasList(v).map(x => { if (!parseAddr(x)) fail(T('{0}: „{1}“ ist keine IP-Adresse', what, raw(x))); return x; });
    const nets = (v, what) => D.aliasList(v).map(x => {
      if (['any', 'none', 'localhost', 'localnets'].includes(x)) return x;
      const [a, p] = x.split('/');
      const ad = parseAddr(a);
      if (!ad || (p !== undefined && !(Number(p) >= 0 && Number(p) <= ad.fam.bits))) fail(T('{0}: „{1}“ ist kein Netz', what, raw(x)));
      return x;
    });
    if ('forwarders' in body) b.forwarders = ips(body.forwarders, T('Forwarder'));
    if ('forward_only' in body) b.forward_only = !!body.forward_only;
    if ('recursion' in body) b.recursion = !!body.recursion;
    if ('allow_query' in body) b.allow_query = nets(body.allow_query, T('Abfragen erlaubt'));
    if ('allow_recursion' in body) b.allow_recursion = nets(body.allow_recursion, T('Rekursion erlaubt'));
    if ('dnssec_validation' in body) b.dnssec_validation = ['auto', 'yes', 'no'].includes(body.dnssec_validation) ? body.dnssec_validation : fail(T('DNSSEC-Prüfung: auto, ja oder nein'));
    if ('max_cache_mb' in body) {
      const v = Math.round(Number(body.max_cache_mb));
      if (!(v >= 32 && v <= 16384)) fail(T('Cache: zwischen 32 MB und 16 GB'));
      b.max_cache_mb = v;
    }
    if ('default_ttl' in body) {
      const v = D.parseTtl(body.default_ttl);
      if (!(v >= 60 && v <= 604800)) fail(T('Standard-TTL zwischen 1 Minute und 7 Tagen'));
      b.default_ttl = v;
    }
    if ('forward_zones' in body) {
      const seen = new Set();
      b.forward_zones = (body.forward_zones || []).map(fz => {
        const n = D.normDomain(fz.name);
        if (!n.value || n.error || n.value === D.NO_DNS) fail(T('Weiterleitung: ungültige Domain „{0}“', raw(fz.name)));
        if (seen.has(n.value)) fail(T('Weiterleitung für {0} doppelt', raw(n.value)));
        seen.add(n.value);
        const fw = ips(fz.forwarders, T('Weiterleitung {0}', raw(n.value)));
        if (!fw.length) fail(T('Weiterleitung {0}: mindestens einen DNS-Server angeben', raw(n.value)));
        if (db.prepare('SELECT 1 FROM dns_zones WHERE server_id = ? AND name = ? AND present = 1').get(row.id, n.value)) fail(T('{0} ist eine eigene Zone – eine Weiterleitung dafür geht nicht', raw(n.value)));
        return { name: n.value, forwarders: fw, mode: fz.mode === 'first' ? 'first' : 'only' };
      });
    }
    if ('nameservers' in body) {
      b.nameservers = (body.nameservers || []).filter(n => n.name || n.ip).map(n => {
        const name = String(n.name || '').trim().toLowerCase().replace(/\.$/, '');
        if (!D.validName(name, { wildcard: false }) || !name.includes('.')) fail(T('Nameserver: „{0}“ ist kein vollständiger Name (z. B. ns1.my.home)', raw(n.name)));
        const ip = String(n.ip || '').trim();
        if (ip && !parseAddr(ip)) fail(T('Nameserver {0}: „{1}“ ist keine IP-Adresse', raw(name), raw(ip)));
        return { name: `${name}.`, ip: ip || null };
      });
      if (!b.nameservers.length) fail(T('Mindestens einen Nameserver angeben'));
    }
    if ('soa' in body) {
      const s = body.soa || {};
      const cur = (await getSettings(id)).soa || {};
      b.soa = { ...cur };
      for (const [k, lo, hi] of [['refresh', 60, 604800], ['retry', 60, 604800], ['expire', 3600, 4838400], ['minimum', 0, 86400]]) {
        if (!(k in s)) continue;
        const v = D.parseTtl(s[k]);
        if (!(v >= lo && v <= hi)) fail(T('SOA {0}: zwischen {1} und {2}', k, D.ttlText(lo), D.ttlText(hi)));
        b.soa[k] = v;
      }
      if ('rname' in s) b.soa.rname = String(s.rname || 'hostmaster').trim().replace(/@/, '.').replace(/\.$/, '') || 'hostmaster';
    }
    let r;
    try { r = await agent(row, 'PUT', '/api/settings', b, { timeout: 60000 }); } catch (err) { userErr(err); }
    note('DNS-Einstellungen geändert', `${row.name}: ${Object.keys(b).join(', ')}`);
    await refresh(row.id).catch(() => {});
    return r;
  }

  // ---------- Zonen ----------

  const zoneRow = id => db.prepare('SELECT * FROM dns_zones WHERE id = ?').get(Number(id)) || fail(T('Zone nicht gefunden'));
  const zonesOf = sid => db.prepare('SELECT * FROM dns_zones WHERE server_id = ? ORDER BY name').all(sid);
  const publicZone = z => ({ id: z.id, server_id: z.server_id, name: z.name, managed: !!z.managed, ttl: z.ttl, note: z.note, present: !!z.present, serial: z.serial, reverse: D.isReverse(z.name), auto: z.auto === null || z.auto === undefined ? null : !!z.auto, tenant_id: z.tenant_id ?? null });

  // Mandant einer Zone vorschlagen: alle Adressen mit Hostname, deren Namen (bzw. PTR) in die Zone fallen –
  // gehören sie alle zu Bereichen desselben Mandanten, bekommt die Zone diesen Mandanten, sonst bleibt sie global
  function guessTenant(zoneName) {
    const zn = String(zoneName).toLowerCase();
    const reverse = D.isReverse(zn);
    const tenants = new Set();
    const rows = db.prepare(`SELECT a.*, s.tenant_id AS s_tenant FROM addresses a JOIN spaces s ON s.id = a.space_id
      WHERE s.is_template = 0 AND a.status != 'free' AND a.hostname != ''`).all();
    const fq = fqdnResolver();
    for (const a of rows) {
      let name;
      if (reverse) { const pa = parseAddr(a.address); if (!pa) continue; name = D.reverseName(pa.fam.v, pa.value).toLowerCase(); }
      else name = String(fq(a) || '').toLowerCase();
      if (!name || (name !== zn && !name.endsWith(`.${zn}`))) continue;
      tenants.add(a.s_tenant ?? 0);
      if (tenants.size > 1) return null;
    }
    const [t1] = [...tenants];
    return t1 ? t1 : null;
  }

  async function createZone(serverId, body) {
    const row = requirePrimary(serverId);
    const n = D.normDomain(body.name);
    if (!n.value || n.error || n.value === D.NO_DNS) fail(T('Ungültiger Zonenname „{0}“', raw(body.name)));
    const ttl = body.ttl === '' || body.ttl === undefined || body.ttl === null ? null : D.parseTtl(body.ttl);
    if (ttl !== null && !(ttl >= 60 && ttl <= 604800)) fail(T('TTL zwischen 1 Minute und 7 Tagen'));
    const st = stateOf(row).settings || await getSettings(row.id);
    if (!(st.nameservers || []).length) fail(T('Zuerst die Nameserver festlegen (Server › Einstellungen › Nameserver) – sie kommen in jede neue Zone'));
    if ((st.forward_zones || []).some(fz => fz.name === n.value)) fail(T('Für {0} gibt es eine Weiterleitung – zuerst dort entfernen', raw(n.value)));
    const ex = db.prepare('SELECT * FROM dns_zones WHERE server_id = ? AND name = ?').get(row.id, n.value);
    if (ex?.present) fail(T('Zone {0} gibt es schon', raw(n.value)));
    try { await agent(row, 'POST', '/api/zones', { name: n.value, ttl: ttl || undefined }, { timeout: 60000 }); } catch (err) { userErr(err); }
    // Mandant: angegeben, sonst bei Reverse-Zonen aus den Netzen (wenn eindeutig), sonst global
    const tenant = 'tenant_id' in body ? tenantIdOf(body.tenant_id) : ex ? ex.tenant_id : D.isReverse(n.value) ? guessTenant(n.value) : null;
    if (ex) db.prepare('UPDATE dns_zones SET present = 1, ttl = COALESCE(?, ttl), managed = 1, tenant_id = ? WHERE id = ?').run(ttl, tenant, ex.id);
    else db.prepare('INSERT INTO dns_zones (server_id, name, managed, ttl, note, present, tenant_id) VALUES (?, ?, 1, ?, ?, 1, ?)').run(row.id, n.value, ttl, String(body.note || '').slice(0, 200), tenant);
    note('DNS-Zone angelegt', `${n.value} auf ${row.name}`);
    await refresh(row.id).catch(() => {});
    scheduleAuto();
    return publicZone(db.prepare('SELECT * FROM dns_zones WHERE server_id = ? AND name = ?').get(row.id, n.value));
  }

  const tenantIdOf = v => {
    if (v === null || v === undefined || v === '' || v === 'g') return null;
    const id = Number(v);
    if (!db.prepare('SELECT 1 FROM tenants WHERE id = ?').get(id)) fail(T('Mandant nicht gefunden'));
    return id;
  };

  async function createZones(serverId, names) {
    const out = { created: [], errors: [] };
    for (const name of names || []) {
      try { await createZone(serverId, { name }); out.created.push(name); } catch (err) { out.errors.push(`${name}: ${err.msg ?? err.message}`); }
    }
    return out;
  }

  function updateZone(id, body) {
    const z = zoneRow(id);
    const ttl = 'ttl' in body ? (body.ttl === '' || body.ttl === null ? null : D.parseTtl(body.ttl)) : z.ttl;
    if (ttl !== null && !(ttl >= 60 && ttl <= 604800)) fail(T('TTL zwischen 1 Minute und 7 Tagen'));
    const managed = 'managed' in body ? (body.managed ? 1 : 0) : z.managed;
    const auto = 'auto' in body ? (body.auto === null || body.auto === '' || body.auto === 'server' ? null : body.auto ? 1 : 0) : z.auto;
    const tenant = 'tenant_id' in body ? tenantIdOf(body.tenant_id) : z.tenant_id;
    db.prepare('UPDATE dns_zones SET ttl = ?, managed = ?, note = ?, auto = ?, tenant_id = ? WHERE id = ?').run(ttl, managed, 'note' in body ? String(body.note || '').slice(0, 200) : z.note, auto, tenant, z.id);
    note('DNS-Zone geändert', tenant !== z.tenant_id ? `${z.name} (Mandant: ${tenant ? db.prepare('SELECT name FROM tenants WHERE id = ?').get(tenant)?.name : 'global'})` : z.name);
    scheduleAuto();
    onChange();
    return publicZone(zoneRow(id));
  }

  // Was hängt an einer Zone? (für die Rückfrage vor dem Löschen)
  function zoneUsage(id) {
    const z = zoneRow(id);
    const p = plan(rowOf(z.server_id));
    const recs = p.records.filter(r => r.zone === z.name);
    return { zone: z.name, generated: recs.filter(r => r.src.kind !== 'rec').length, extra: db.prepare('SELECT COUNT(*) AS n FROM dns_records WHERE zone_id = ?').get(z.id).n };
  }

  async function removeZone(id, { purge = false, keepRecords = false } = {}) {
    const z = zoneRow(id);
    const row = rowOf(z.server_id);
    if (z.present) {
      try { await agent(row, 'DELETE', `/api/zones/${encodeURIComponent(z.name)}${purge ? '?purge=1' : ''}`, undefined, { timeout: 60000 }); } catch (err) {
        if (err.status !== 404) userErr(err);
      }
    }
    if (keepRecords) db.prepare('UPDATE dns_zones SET present = 0 WHERE id = ?').run(z.id);
    else {
      db.prepare('DELETE FROM dns_records WHERE zone_id = ?').run(z.id);
      db.prepare('DELETE FROM dns_zones WHERE id = ?').run(z.id);
    }
    db.prepare('DELETE FROM dns_owned WHERE server_id = ? AND key LIKE ?').run(row.id, `${z.name}${sep}%`);
    note('DNS-Zone gelöscht', `${z.name} auf ${row.name}`);
    await refresh(row.id).catch(() => {});
    return { ok: true };
  }

  // ---------- Freie Einträge je Zone ----------

  const recRow = id => db.prepare('SELECT * FROM dns_records WHERE id = ?').get(Number(id)) || fail(T('Eintrag nicht gefunden'));
  const absName = (name, zone) => {
    const n = String(name || '').trim().toLowerCase();
    if (!n || n === '@') return zone;
    if (n.endsWith('.')) return n.slice(0, -1);
    return `${n}.${zone}`;
  };
  const relName = (fq, zone) => (fq === zone ? '@' : fq.endsWith(`.${zone}`) ? fq.slice(0, -zone.length - 1) : `${fq}.`);

  function recAttrs(body, z, cur = {}) {
    const has = k => k in body;
    const type = String(has('type') ? body.type : cur.type || '').toUpperCase();
    if (!D.RECORD_TYPES.includes(type)) fail(T('Typ {0} wird nicht unterstützt', raw(type || '?')));
    const fq = absName(has('name') ? body.name : cur.name, z.name);
    if (!D.validName(fq)) fail(T('Ungültiger Name „{0}“', raw(has('name') ? body.name : cur.name)));
    if (fq !== z.name && !fq.endsWith(`.${z.name}`)) fail(T('{0} gehört nicht zur Zone {1}', raw(fq), raw(z.name)));
    const data = String(has('data') ? body.data : cur.data || '').trim();
    const err = D.checkData(type, data);
    if (err) fail(T(err));
    if (type === 'NS' && fq === z.name) fail(T('NS-Einträge der Zone selbst kommen aus den Nameservern (Server › Einstellungen)'));
    if (type === 'CNAME' && fq === z.name) fail(T('Ein CNAME direkt auf der Zone ({0}) ist nicht erlaubt – dort stehen SOA und NS', raw(z.name)));
    const ttl = has('ttl') ? (body.ttl === '' || body.ttl === null ? null : D.parseTtl(body.ttl)) : cur.ttl ?? null;
    if (ttl !== null && !(Number.isInteger(ttl) && ttl >= 0 && ttl <= 2147483647)) fail(T('Ungültige TTL'));
    const out = {
      name: relName(fq, z.name), type, ttl, data: D.normData(type, data, z.name),
      comment: has('comment') ? String(body.comment || '').slice(0, 200) : cur.comment ?? '',
      enabled: has('enabled') ? (body.enabled ? 1 : 0) : cur.enabled ?? 1
    };
    // Abhängigkeiten gleich beim Speichern prüfen: CNAME verträgt keine anderen Einträge desselben Namens
    if (out.enabled) {
      const p = plan(rowOf(z.server_id), { skipRec: cur.id });
      const same = p.records.filter(r => r.zone === z.name && r.name === fq);
      if (type === 'CNAME' && same.length) fail(T('{0} hat schon Einträge ({1}) – ein CNAME muss allein stehen', raw(fq), raw([...new Set(same.map(r => r.type))].join(', '))));
      if (type !== 'CNAME' && same.some(r => r.type === 'CNAME')) fail(T('{0} ist ein CNAME – daneben sind keine anderen Einträge erlaubt', raw(fq)));
      if (same.some(r => r.type === type && r.data === out.data)) fail(T('Diesen Eintrag gibt es schon ({0})', raw(same.find(r => r.type === type && r.data === out.data).src.label)));
    }
    return out;
  }

  function createRecord(zoneId, body) {
    const z = zoneRow(zoneId);
    const a = recAttrs(body, z);
    const id = Number(db.prepare('INSERT INTO dns_records (zone_id, name, type, ttl, data, comment, enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(z.id, a.name, a.type, a.ttl, a.data, a.comment, a.enabled, nowIso()).lastInsertRowid);
    note('DNS-Eintrag angelegt', `${a.name} ${a.type} in ${z.name}`);
    return recRow(id);
  }
  function updateRecord(id, body) {
    const cur = recRow(id);
    const z = zoneRow(cur.zone_id);
    const a = recAttrs(body, z, cur);
    db.prepare('UPDATE dns_records SET name = ?, type = ?, ttl = ?, data = ?, comment = ?, enabled = ?, updated_at = ? WHERE id = ?')
      .run(a.name, a.type, a.ttl, a.data, a.comment, a.enabled, nowIso(), cur.id);
    note('DNS-Eintrag geändert', `${a.name} ${a.type} in ${z.name}`);
    return recRow(id);
  }
  function removeRecords(ids) {
    const list = (ids || []).map(recRow);
    for (const r of list) db.prepare('DELETE FROM dns_records WHERE id = ?').run(r.id);
    note('DNS-Einträge gelöscht', `${list.length}`);
    return { removed: list.length };
  }

  // ---------- Namen hinter dem Reverse-Proxy (Nginx Proxy Manager) ----------
  // Statt Wildcard: je Dienst ein Eintrag (CNAME auf den Proxy-Namen oder A auf seine IP). Optional liest der Leitstand
  // die Proxy-Hosts aus dem Nginx Proxy Manager und zeigt, welche Namen im DNS fehlen oder übrig sind.
  const PROXY_KEY = 'dns_proxy';
  function proxyCfg() {
    const v = json(db.prepare('SELECT value FROM ipam_settings WHERE key = ?').get(PROXY_KEY)?.value, {}) || {};
    return { target_name: v.target_name || '', target_ip: v.target_ip || '', type: v.type === 'A' ? 'A' : 'CNAME', npm_url: v.npm_url || '', npm_user: v.npm_user || '',
      npm_pass_enc: v.npm_pass_enc || '', insecure: v.insecure !== false, auto_create: !!v.auto_create, last_auto: v.last_auto || null };
  }
  const pubProxyCfg = c => { const { npm_pass_enc: x, ...rest } = c; return { ...rest, has_pass: !!x }; };
  function putProxyCfg(b) {
    const c = proxyCfg();
    if ('target_name' in b) {
      const n = String(b.target_name || '').trim().toLowerCase().replace(/\.$/, '');
      if (n && !D.validName(n)) fail(T('Ungültiger Name „{0}“', raw(n)));
      c.target_name = n;
    }
    if ('target_ip' in b) {
      const ip = String(b.target_ip || '').trim();
      if (ip && !parseAddr(ip)) fail(T('Ungültige IP-Adresse „{0}“', raw(ip)));
      c.target_ip = ip;
    }
    if ('type' in b) c.type = b.type === 'A' ? 'A' : 'CNAME';
    if ('npm_url' in b) {
      const u = String(b.npm_url || '').trim().replace(/\/+$/, '');
      if (u && !/^https?:\/\/[^\s/]+(:\d+)?$/i.test(u)) fail(T('Adresse des Nginx Proxy Managers wie http://192.168.5.2:81'));
      c.npm_url = u;
    }
    if ('npm_user' in b) c.npm_user = String(b.npm_user || '').trim().slice(0, 200);
    if (b.npm_pass) c.npm_pass_enc = secrets.encrypt(String(b.npm_pass));
    if (b.npm_clear) { c.npm_pass_enc = ''; c.npm_user = ''; c.npm_url = ''; }
    if ('insecure' in b) c.insecure = !!b.insecure;
    if ('auto_create' in b) c.auto_create = !!b.auto_create;
    if (c.type === 'CNAME' && !c.target_name && (c.target_ip || 'target_name' in b)) fail(T('Für CNAME den Namen des Proxys angeben (z. B. npm.my.home)'));
    db.prepare('INSERT INTO ipam_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(PROXY_KEY, JSON.stringify(c));
    npmCache = null;
    note('DNS: Reverse-Proxy-Einstellungen', c.target_name || c.target_ip);
    return pubProxyCfg(c);
  }
  // Proxy-Hosts aus dem Nginx Proxy Manager (API: Token holen, dann /api/nginx/proxy-hosts), kurz zwischengespeichert
  let npmCache = null;
  async function npmHosts(force = false) {
    const c = proxyCfg();
    if (!c.npm_url || !c.npm_user || !c.npm_pass_enc) return null;
    if (!force && npmCache && Date.now() - npmCache.at < 60000) return npmCache.data;
    let data;
    try {
      const tok = await httpRequest(`${c.npm_url}/api/tokens`, { method: 'POST', body: { identity: c.npm_user, secret: secrets.decrypt(c.npm_pass_enc) }, insecure: c.insecure, timeout: 8000 });
      if (tok.status === 401 || tok.status === 400) throw new Error(T('Anmeldung beim Nginx Proxy Manager abgelehnt – E-Mail und Kennwort prüfen'));
      if (tok.status >= 300) throw new Error(`HTTP ${tok.status}`);
      const token = tok.json().token;
      const hdr = { Authorization: `Bearer ${token}` };
      const get = async path => { const r = await httpRequest(`${c.npm_url}${path}`, { headers: hdr, insecure: c.insecure, timeout: 8000 }); if (r.status >= 300) throw new Error(`HTTP ${r.status} (${path})`); return r.json(); };
      const [proxy, redir] = await Promise.all([get('/api/nginx/proxy-hosts'), get('/api/nginx/redirection-hosts').catch(() => [])]);
      data = { hosts: [...proxy.map(x => ({ id: x.id, kind: 'proxy', names: x.domain_names || [], enabled: !!x.enabled, target: `${x.forward_scheme || 'http'}://${x.forward_host}:${x.forward_port}`, ssl: !!x.certificate_id })),
        ...redir.map(x => ({ id: x.id, kind: 'redirect', names: x.domain_names || [], enabled: !!x.enabled, target: x.forward_domain_name ? `→ ${x.forward_domain_name}` : '', ssl: !!x.certificate_id }))], error: '' };
    } catch (err) { data = { hosts: [], error: err.message }; }
    npmCache = { at: Date.now(), data };
    return data;
  }
  const allZones = () => db.prepare("SELECT z.* FROM dns_zones z JOIN dns_servers s ON s.id = z.server_id WHERE s.role = 'primary'").all();
  const zoneFor = fq => allZones().filter(z => fq === z.name || fq.endsWith(`.${z.name}`)).sort((a, b) => b.name.length - a.name.length)[0] || null;
  async function proxyOverview(force = false) {
    const c = proxyCfg();
    const tgt = c.target_name ? `${c.target_name}.` : '';
    const byName = new Map();
    const row = fq => byName.get(fq) || byName.set(fq, { name: fq, dns: [], npm: [] }).get(fq);
    const wildcards = [];
    const others = new Map(); // Name → andere Einträge (zeigen nicht auf den Proxy)
    let targetOk = false;
    for (const sv of primaries()) {
      for (const r of plan(sv).records) {
        if (r.type !== 'PTR' && r.type !== 'NS') (others.get(r.name) || others.set(r.name, []).get(r.name)).push({ type: r.type, data: r.data, src: r.src?.label || '', rec_id: r.src?.kind === 'rec' ? r.src.id : null });
        const points = (r.type === 'CNAME' && tgt && r.data === tgt) || ((r.type === 'A' || r.type === 'AAAA') && c.target_ip && r.data === c.target_ip);
        if (c.target_name && r.name === c.target_name && (r.type === 'A' || r.type === 'AAAA')) targetOk = true;
        if (!points || r.name === c.target_name) continue;
        const e = { type: r.type, data: r.data, zone: r.zone, rec_id: r.src?.kind === 'rec' ? r.src.id : null, src: r.src?.label || '', generated: r.src?.kind !== 'rec' };
        if (r.name.startsWith('*.')) wildcards.push({ name: r.name, ...e }); else row(r.name).dns.push(e);
      }
    }
    const npm = await npmHosts(force);
    for (const h of npm?.hosts || []) for (const n of h.names) row(String(n).toLowerCase().replace(/\.$/, '')).npm.push(h);
    const rows = [...byName.values()].map(r => {
      const z = zoneFor(r.name);
      const wildNpm = r.name.startsWith('*.');
      const other = r.dns.length ? [] : (others.get(r.name) || []);
      const status = wildNpm ? 'wildcard' : r.dns.length && r.npm.length ? 'ok' : r.npm.length ? (!z ? 'foreign' : other.length ? 'conflict' : 'missing') : npm ? 'orphan' : 'ok';
      return { ...r, zone: z?.name || null, status, other };
    }).sort((a, b) => a.name.localeCompare(b.name));
    return { config: pubProxyCfg(c), target_ok: !c.target_name || c.type === 'A' || targetOk, npm: npm ? { error: npm.error, hosts: npm.hosts.length } : null, wildcards, rows,
      counts: { conflict: rows.filter(r => r.status === 'conflict').length, ok: rows.filter(r => r.status === 'ok').length, missing: rows.filter(r => r.status === 'missing').length, orphan: rows.filter(r => r.status === 'orphan').length, foreign: rows.filter(r => r.status === 'foreign').length } };
  }
  // Namen anlegen: je Name ein Eintrag in der passenden Zone (CNAME auf den Proxy bzw. A auf seine IP); fehlt der
  // Proxy-Name selbst, wird er mit angelegt
  function proxyCreate(names, comment = '', replace = []) {
    // ersetzen: freie Einträge (nicht aus dem Netzplan) dieser Namen vorher löschen
    const rep0 = new Set((replace || []).map(n => String(n).toLowerCase().replace(/\.$/, '')));
    if (rep0.size) {
      const ids = [];
      for (const sv of primaries()) for (const r of plan(sv).records) if (rep0.has(r.name) && r.src?.kind === 'rec' && r.type !== 'PTR') ids.push(r.src.id);
      if (ids.length) removeRecords([...new Set(ids)]);
    }
    const c = proxyCfg();
    if (c.type === 'CNAME' ? !c.target_name : !c.target_ip) fail(T('Zuerst unter „Einstellungen“ den Proxy festlegen'));
    const made = []; const skipped = [];
    if (c.type === 'CNAME' && c.target_ip) {
      const tz = zoneFor(c.target_name);
      if (tz && !plan(rowOf(tz.server_id)).records.some(r => r.name === c.target_name && (r.type === 'A' || r.type === 'AAAA'))) {
        try { createRecord(tz.id, { name: `${c.target_name}.`, type: parseAddr(c.target_ip)?.fam?.v === 6 ? 'AAAA' : 'A', data: c.target_ip, comment: T('Reverse-Proxy') }); made.push(c.target_name); } catch (err) { skipped.push({ name: c.target_name, error: err.message }); }
      }
    }
    for (const raw0 of (names || []).slice(0, 500)) {
      const fq = String(raw0 || '').trim().toLowerCase().replace(/\.$/, '');
      const z = zoneFor(fq);
      if (!z) { skipped.push({ name: fq, error: T('keine eigene Zone für diesen Namen') }); continue; }
      try {
        createRecord(z.id, { name: `${fq}.`, type: c.type, data: c.type === 'CNAME' ? `${c.target_name}.` : c.target_ip, comment: comment || T('Reverse-Proxy') });
        made.push(fq);
      } catch (err) { skipped.push({ name: fq, error: err.message }); }
    }
    if (made.length) { note('DNS: Proxy-Namen angelegt', made.join(', ')); onChange(); }
    return { made, skipped };
  }
  async function proxyAuto() {
    const c = proxyCfg();
    if (!c.auto_create || !c.npm_url) return;
    const o = await proxyOverview(true);
    const miss = o.rows.filter(r => r.status === 'missing').map(r => r.name);
    if (miss.length) proxyCreate(miss, T('Reverse-Proxy (automatisch)'));
  }

  // ---------- DNS-Werkzeug: Abfrage wie dig, an mehrere Server, mit Auswertung ----------
  const PUBLIC_DNS = [['1.1.1.1', 'Cloudflare'], ['9.9.9.9', 'Quad9'], ['8.8.8.8', 'Google']];
  const systemResolvers = () => { try { return [...fs.readFileSync('/etc/resolv.conf', 'utf8').matchAll(/^nameserver\s+(\S+)/gm)].map(m => m[1]).filter(x => parseAddr(x)); } catch { return []; } };
  function toolServers(canSee = () => true) {
    const own = db.prepare("SELECT * FROM dns_servers ORDER BY CASE role WHEN 'primary' THEN 0 ELSE 1 END, name").all().filter(canSee).map(r => {
      let ip = ''; try { ip = new URL(r.url).hostname.replace(/^\[|\]$/g, ''); } catch { /* egal */ }
      return { key: `srv:${r.id}`, label: r.name, ip, port: 53, kind: 'own', role: r.role };
    }).filter(x => parseAddr(x.ip));
    return { own, system: systemResolvers().map(ip => ({ key: `ip:${ip}`, label: T('DNS des Leitstands ({0})', ip), ip, port: 53, kind: 'system' })),
      public: PUBLIC_DNS.map(([ip, n]) => ({ key: `ip:${ip}`, label: `${n} (${ip})`, ip, port: 53, kind: 'public' })) };
  }
  const parseTarget = key => {
    const all = toolServers();
    const hit = [...all.own, ...all.system, ...all.public].find(x => x.key === key);
    if (hit) return hit;
    const v = String(key || '').replace(/^ip:/, '').trim();
    const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(v) || /^([\d.]+)(?::(\d+))?$/.exec(v) || /^([0-9a-f:]+)$/i.exec(v);
    if (!m || !parseAddr(m[1])) fail(T('„{0}“ ist keine IP-Adresse', raw(v)));
    return { key: `ip:${v}`, label: v, ip: m[1], port: Number(m[2]) || 53, kind: 'custom' };
  };
  async function ask(target, name, type, o, via) {
    const q = DT.buildQuery(name, type, o);
    let res;
    let viaText = o.tcp ? 'TCP' : 'UDP';
    const send = async tcp => {
      if (via) { const r = await via({ server: target.ip, port: target.port, tcp, packet: q.buf.toString('base64'), timeout: 4 }); return { buf: Buffer.from(r.response, 'base64'), ms: r.ms }; }
      return tcp ? DT.sendTcp(target.ip, target.port, q.buf) : DT.sendUdp(target.ip, target.port, q.buf);
    };
    res = await send(!!o.tcp);
    let parsed = DT.parse(res.buf);
    let retried = false;
    if (parsed.flags.tc && !o.tcp) { res = await send(true); parsed = DT.parse(res.buf); retried = true; viaText = 'TCP, nach Abschneiden über UDP'; }
    return { parsed, ms: res.ms, retried, dig: DT.digText(name, type, target.ip, target.port, parsed, res.ms, { ...o, via: viaText }) };
  }
  async function dnsTool(body, { viaProbe = null, probeName = '' } = {}) {
    let name = String(body.name || '').trim().replace(/\.$/, '').toLowerCase();
    let type = String(body.type || 'A').toUpperCase();
    if (!name) fail(T('Namen eingeben'));
    // IP eingegeben: Rückwärts-Abfrage (PTR)
    const asIp = parseAddr(name) ? name : null;
    if (asIp && (type === 'A' || type === 'AAAA' || type === 'PTR')) { name = DT.reverseName(asIp); type = 'PTR'; }
    if (!D.validName(name) && !/^[a-z0-9_.-]+$/.test(name)) fail(T('Ungültiger Name „{0}“', raw(name)));
    if (!DT.TYPES[type]) fail(T('Typ {0} wird nicht unterstützt', raw(type)));
    const keys = (Array.isArray(body.servers) && body.servers.length ? body.servers : [toolServers().own[0]?.key || toolServers().system[0]?.key]).filter(Boolean).slice(0, 8);
    if (!keys.length) fail(T('DNS-Server wählen'));
    const o = { rd: body.rd !== false, cd: !!body.cd, dnssec: !!body.dnssec, tcp: !!body.tcp, nsid: !!body.nsid, edns: body.edns !== false };
    const targets = keys.map(parseTarget);
    const results = await Promise.all(targets.map(async tg => {
      try { const r = await ask(tg, name, type, o, viaProbe); return { ...tg, ok: true, rcode: r.parsed.rcode, ms: r.ms, parsed: r.parsed, dig: r.dig, retried: r.retried }; } catch (err) { return { ...tg, ok: false, error: err.message, timeout: !!err.timeout }; }
    }));
    const analysis = [];
    const add = (level, text) => analysis.push({ level, text });
    const first = results[0];
    const ans = r => (r.parsed?.answer || []).filter(a => a.type === type).map(a => a.data).sort();
    const chain = r => (r.parsed?.answer || []).filter(a => a.type === 'CNAME').map(a => `${a.name} → ${a.data}`);
    // 1) Antwort des ersten Servers
    for (const r of results) {
      const who = `${r.label}`;
      if (!r.ok) { add('err', r.timeout ? T('{0} antwortet nicht – IP oder Port falsch, Firewall (UDP/TCP 53) oder der Server lässt {1} nicht fragen', who, viaProbe ? probeName : T('den Leitstand')) : T('{0}: {1}', who, r.error)); continue; }
      const p = r.parsed;
      const ede = (p.edns?.ede || []).map(e => `EDE ${e.code} ${e.name}${e.text ? ` (${e.text})` : ''}`).join(', ');
      if (p.rcode === 'NOERROR' && ans(r).length) add('ok', T('{0}: {1} Antwort(en) in {2} ms{3}', who, ans(r).length, Math.round(r.ms), p.flags.aa ? T(' – autoritativ (aus der eigenen Zone)') : T(' – aus Cache bzw. aufgelöst')));
      else if (p.rcode === 'NOERROR' && chain(r).length) add('info', T('{0}: nur ein CNAME ({1}), das Ziel hat keinen {2}-Eintrag', who, chain(r).join(', '), type));
      else if (p.rcode === 'NOERROR') add('warn', T('{0}: Der Name existiert, hat aber keinen {1}-Eintrag (NODATA)', who, type));
      else if (p.rcode === 'NXDOMAIN') add('warn', T('{0}: NXDOMAIN – den Namen gibt es nicht, oder er ist gesperrt{1}', who, ede ? ` – ${ede}` : ''));
      else if (p.rcode === 'SERVFAIL') add('err', T('{0}: SERVFAIL – der Server kommt selbst nicht weiter (Forwarder nicht erreichbar, DNSSEC-Fehler, Zone kaputt){1}', who, ede ? ` – ${ede}` : ''));
      else if (p.rcode === 'REFUSED') add('err', T('{0}: REFUSED – der Server verweigert die Antwort; {1} darf ihn nicht fragen (allow-query/allow-recursion) oder er ist nicht zuständig', who, viaProbe ? probeName : T('der Leitstand')));
      else add('warn', T('{0}: Antwortcode {1}', who, p.rcode));
      if (ede && p.rcode === 'NOERROR') add('info', T('{0} meldet {1}', who, ede));
      // Sperre durch den eigenen Filter: BIND hängt den SOA der Sperrzone an (block.rpz.leitstand)
      const rpz = [...(p.authority || []), ...(p.additional || [])].find(a => /\.rpz\.leitstand\.$/.test(a.name) || a.name === 'block.rpz.leitstand.');
      if (rpz) add('err', T('{0}: vom DNS-Filter gesperrt (Sperrzone {1}) – unter „Filter“ die Liste prüfen oder den Namen erlauben', who, rpz.name.replace(/\.$/, '')));
      if (!p.flags.ra && o.rd && p.rcode !== 'NOERROR') add('info', T('{0} bietet keine Rekursion an (kein RA) – fragt nur eigene Zonen', who));
      if (o.dnssec && p.flags.ad) add('ok', T('{0}: DNSSEC geprüft (AD)', who));
      if (o.dnssec && !p.flags.ad && p.rcode === 'NOERROR' && !p.flags.aa) add('info', T('{0}: Antwort nicht DNSSEC-geprüft (kein AD) – Zone unsigniert oder Prüfung aus', who));
      if (r.retried) add('info', T('{0}: Antwort zu groß für UDP – über TCP wiederholt', who));
      if (r.ms > 300) add('warn', T('{0}: langsam ({1} ms)', who, Math.round(r.ms)));
      if (p.edns?.nsid) add('info', T('{0}: NSID {1}', who, p.edns.nsid));
    }
    // 2) Vergleich der Server
    const okRes = results.filter(r => r.ok);
    if (okRes.length > 1) {
      const sig = r => `${r.rcode}|${ans(r).join(',')}`;
      const groups = new Map();
      for (const r of okRes) (groups.get(sig(r)) || groups.set(sig(r), []).get(sig(r))).push(r.label);
      if (groups.size === 1) add('ok', T('Alle {0} Server antworten gleich', okRes.length));
      else add('warn', T('Server antworten unterschiedlich: {0}', [...groups].map(([k, v]) => `${v.join(', ')}: ${k.split('|')[0]}${k.split('|')[1] ? ` ${k.split('|')[1]}` : ''}`).join(' · ')));
      const own = okRes.filter(r => r.kind === 'own');
      const pub = okRes.filter(r => r.kind === 'public');
      if (own.some(r => r.rcode === 'NXDOMAIN') && pub.some(r => r.rcode === 'NOERROR' && ans(r).length)) add('warn', T('Öffentliche Server kennen den Namen, die eigenen nicht – typisch für den DNS-Filter (Sperrliste) oder einen Filter beim Forwarder'));
      if (own.some(r => r.rcode === 'SERVFAIL') && pub.some(r => r.rcode === 'NOERROR')) add('warn', T('Öffentliche Server lösen auf, die eigenen liefern SERVFAIL – Forwarder prüfen oder DNSSEC-Problem (mit „DNSSEC-Prüfung aus“ gegenprüfen)'));
    }
    // 3) SERVFAIL: mit CD gegenprüfen, ob DNSSEC schuld ist
    const sf = results.find(r => r.ok && r.rcode === 'SERVFAIL');
    if (sf && !o.cd) {
      try { const r = await ask(sf, name, type, { ...o, cd: true }, viaProbe); if (r.parsed.rcode === 'NOERROR') add('err', T('{0}: mit abgeschalteter DNSSEC-Prüfung (CD) kommt eine Antwort – die Signatur der Zone ist fehlerhaft (DNSSEC bogus)', sf.label)); else add('info', T('{0}: auch ohne DNSSEC-Prüfung {1} – eher Forwarder oder Zone', sf.label, r.parsed.rcode)); } catch { /* egal */ }
    }
    // 4) Filter: gesperrt?
    if (okRes.some(r => r.kind === 'own' && r.rcode === 'NXDOMAIN') || (body.filter_check && okRes.length)) {
      try {
        const w = await queries.why(name);
        const lst = (w?.lists || (w?.by || []).map(n => ({ name: n }))).map(l => (l.desc ? `${l.name} (${l.desc})` : l.name)).join(', ');
        if (w?.blocked) add('err', T('Im DNS-Filter gesperrt: {0}', lst));
        else if ((w?.by || []).length) add('info', T('Filter: {0}', lst));
        else add('info', T('Nicht im DNS-Filter gesperrt'));
      } catch { /* kein Filter / kein Server */ }
    }
    // 5) Eigene Zone: was der Leitstand erwartet
    const z = zoneFor(name);
    const netplan = [];
    if (z) {
      const sv = rowOf(z.server_id);
      const recs = plan(sv).records.filter(r => r.name === name);
      const want = recs.filter(r => r.type === type).map(r => r.data).sort();
      const cn = recs.filter(r => r.type === 'CNAME');
      const wild = !recs.length ? plan(sv).records.filter(r => r.name.startsWith('*.') && name.endsWith(r.name.slice(1)) && (r.type === type || r.type === 'CNAME')) : [];
      add('info', T('{0} gehört zur eigenen Zone {1}', name, z.name));
      for (const r of recs) netplan.push({ type: r.type, data: r.data, src: r.src?.label || '', kind: r.src?.kind === 'rec' ? 'record' : 'netplan' });
      const prim = okRes.find(r => r.kind === 'own' && r.role === 'primary') || okRes.find(r => r.kind === 'own');
      if (prim) {
        const got = ans(prim);
        if (want.length && want.join(',') !== got.join(',')) add('warn', T('Abweichung zum Leitstand: erwartet {0}, {1} liefert {2} – Abgleich prüfen', want.join(', '), prim.label, got.join(', ') || prim.rcode));
        else if (want.length) add('ok', T('Stimmt mit dem Leitstand überein ({0})', want.join(', ')));
        if (!recs.length && got.length && wild.length) add('warn', T('Kein eigener Eintrag – die Antwort kommt aus der Wildcard {0}', wild.map(w => `${w.name} ${w.type} ${w.data}`).join(', ')));
        else if (!recs.length && got.length) add('warn', T('Der Server kennt den Namen, im Leitstand gibt es dafür keinen Eintrag (direkt am Server angelegt?)'));
        if (!want.length && cn.length && !got.length && type !== 'CNAME') add('info', T('{0} ist ein CNAME auf {1}', name, cn.map(c => c.data).join(', ')));
        if (!recs.length && !got.length && prim.rcode === 'NXDOMAIN') add('info', T('Im Leitstand gibt es keinen Eintrag für {0}', name));
      }
    } else {
      // Suchdomain-Falle: unbekannter Name + Wildcard in einer eigenen Zone
      const ownWild = [];
      for (const sv of primaries()) for (const r of plan(sv).records) if (r.name.startsWith('*.') && !r.name.slice(2).includes('*')) ownWild.push(r);
      if (okRes.some(r => r.rcode === 'NXDOMAIN') && ownWild.length) add('warn', T('Achtung Suchdomain: Geräte mit Suchdomain {0} fragen danach {1} – das trifft die Wildcard und zeigt auf {2}', ownWild[0].name.slice(2), `${name}.${ownWild[0].name.slice(2)}`, ownWild[0].data));
    }
    // 6) Adressen im Netzplan
    const ips = [...new Set(okRes.flatMap(r => (r.parsed.answer || []).filter(a => a.type === 'A' || a.type === 'AAAA').map(a => a.data)))].slice(0, 10);
    const inPlan = [];
    for (const ip of ips) {
      const a = parseAddr(ip);
      if (!a) continue;
      const rows = db.prepare('SELECT a.address, a.hostname, a.description, a.status, s.name AS space FROM addresses a JOIN spaces s ON s.id = a.space_id WHERE a.skey = ? AND a.family = ?').all(keyOf(a.value), a.fam.v);
      if (rows.length) for (const r of rows) inPlan.push({ ip, hostname: r.hostname, description: r.description, status: r.status, space: r.space });
      else inPlan.push({ ip, missing: true });
    }
    for (const x of inPlan) if (x.missing && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|f[cd])/i.test(x.ip)) add('info', T('{0} ist eine interne Adresse, steht aber nicht im Netzplan', x.ip));
    for (const x of inPlan) if (!x.missing && x.hostname && !name.startsWith(`${x.hostname.toLowerCase()}.`) && name !== x.hostname.toLowerCase() && type !== 'PTR') add('info', T('{0} gehört im Netzplan zu „{1}“ ({2})', x.ip, x.hostname, x.space));
    const ttl = first?.ok ? Math.min(...(first.parsed.answer || []).map(a => a.ttl).concat([Infinity])) : Infinity;
    if (Number.isFinite(ttl)) add('info', T('TTL {0} – so lange behalten Clients die Antwort', D.ttlText ? D.ttlText(ttl) : `${ttl} s`));
    const t0 = targets[0];
    return {
      query: { name, type, asIp, options: o, via: viaProbe ? probeName : 'Leitstand' },
      results: results.map(r => ({ key: r.key, label: r.label, ip: r.ip, port: r.port, kind: r.kind, ok: r.ok, error: r.error || '', rcode: r.rcode || '', ms: r.ms ?? null, flags: r.parsed?.flags || null,
        answer: r.parsed?.answer || [], authority: r.parsed?.authority || [], additional: r.parsed?.additional || [], edns: r.parsed?.edns || null, dig: r.dig || '' })),
      analysis, netplan, addresses: inPlan,
      dig_cmd: `dig ${o.tcp ? '+tcp ' : ''}${o.dnssec ? '+dnssec ' : ''}${o.rd ? '' : '+norecurse '}${o.cd ? '+cd ' : ''}@${t0.ip}${t0.port !== 53 ? ` -p ${t0.port}` : ''} ${name} ${type}`
    };
  }

  // ---------- Soll-Stand aus dem Netzplan + Prüfung ----------

  const spacesFor = sv => {
    const pick = json(sv.spaces, []);
    return db.prepare('SELECT id, name, dns_domain FROM spaces WHERE is_template = 0').all().filter(s => !pick.length || pick.includes(s.id));
  };

  // Domain-Vererbung: Adresse → innerstes Netz mit Domain → Bereich
  function domainResolver(spaceIds) {
    const nets = db.prepare("SELECT id, space_id, family, skey, ekey, prefix, network, dns_domain FROM nets WHERE dns_domain != ''").all().filter(n => spaceIds.has(n.space_id));
    const spaces = new Map(db.prepare('SELECT id, dns_domain FROM spaces').all().map(s => [s.id, s.dns_domain]));
    return a => {
      if (a.dns_domain) return { domain: a.dns_domain, from: 'addr' };
      let best = null;
      for (const n of nets) if (n.space_id === a.space_id && n.family === a.family && n.skey <= a.skey && n.ekey >= a.skey && (!best || n.prefix > best.prefix)) best = n;
      if (best) return { domain: best.dns_domain, from: 'net', net: `${best.network}/${best.prefix}` };
      const s = spaces.get(a.space_id);
      return s ? { domain: s, from: 'space' } : { domain: '', from: '' };
    };
  }

  // Liefert { records: [{ zone, name, type, data, ttl, src }], issues, zones, defaultTtl }
  // Dynamisches DNS: Geräte mit „DNS folgt der aktuellen IP“ bekommen A/AAAA (und PTR) nur für die Adresse, unter der
  // sie zuletzt gesehen wurden (je IP-Familie) – die übrigen Adressen des Geräts fallen aus dem Plan und werden beim
  // Übertragen entfernt. Ohne jede Beobachtung bleiben alle Adressen stehen.
  function dynamicStale(addrs) {
    const out = new Set();
    let dyn;
    try { dyn = new Set(db.prepare('SELECT id FROM devices WHERE dynamic_dns = 1').all().map(d => d.id)); } catch { return out; }
    if (!dyn.size) return out;
    const seen = new Map(db.prepare(`SELECT i.space_id, o.family, o.skey, MAX(o.last_seen) AS t FROM observations o JOIN integrations i ON i.id = o.integration_id
      GROUP BY i.space_id, o.family, o.skey`).all().map(r => [`${r.space_id}|${r.family}|${r.skey}`, r.t]));
    const groups = new Map();
    for (const a of addrs) {
      if (!a.device_id || !dyn.has(a.device_id)) continue;
      const t = [seen.get(`${a.space_id}|${a.family}|${a.skey}`), a.ping_ok === 1 ? a.ping_at : null].filter(Boolean).sort().pop() || '';
      const k = `${a.device_id}|${a.family}`;
      (groups.get(k) || groups.set(k, []).get(k)).push({ a, t });
    }
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const cur = list.reduce((x, y) => (y.t > x.t ? y : x), list[0]);
      if (!cur.t) continue;
      for (const x of list) if (x !== cur) out.add(x.a.id);
    }
    return out;
  }

  function plan(sv, { skipRec = null } = {}) {
    const st = stateOf(sv).settings || {};
    const defTtl = st.default_ttl || 3600;
    const zones = zonesOf(sv.id).filter(z => z.present);
    const managed = zones.filter(z => z.managed);
    const allNames = zones.map(z => z.name);
    const nsNames = new Set((st.nameservers || []).map(n => String(n.name).toLowerCase().replace(/\.$/, '')));
    const spaces = spacesFor(sv);
    const spaceIds = new Set(spaces.map(s => s.id));
    const spaceName = new Map(spaces.map(s => [s.id, s.name]));
    const resolve = domainResolver(spaceIds);
    const issues = [];
    const records = [];
    const agg = new Map(); // gesammelte Hinweise (z. B. „keine Zone für …“)
    const bump = (k, mk) => { const x = agg.get(k) || mk(); x.count++; agg.set(k, x); return x; };
    const zoneTtl = z => z.ttl || defTtl;
    const addrs = db.prepare("SELECT id, space_id, family, address, skey, hostname, status, dns_domain, dns_alias, device_id, ping_ok, ping_at FROM addresses WHERE status != 'free' AND (hostname != '' OR dns_alias != '')").all()
      .filter(a => spaceIds.has(a.space_id));
    const notCurrent = dynamicStale(addrs);
    for (const a of addrs) {
      if (notCurrent.has(a.id)) continue; // dynamisches Gerät: der Name zeigt nur auf die Adresse, unter der es zuletzt gesehen wurde
      const { domain, from, net } = resolve(a);
      const ad = parseAddr(a.address);
      if (!ad) continue;
      const label = `${a.address}${a.hostname ? ` (${a.hostname})` : ''}`;
      const ref = { kind: 'addr', id: a.id, space_id: a.space_id, address: a.address, label, space: spaceName.get(a.space_id) || '' };
      if (!a.hostname) {
        if (a.dns_alias && domain !== D.NO_DNS) issues.push(issue('warn', 'alias_noname', '{0}: weitere Namen ohne Hostname – ohne Hostname gibt es kein Ziel für die CNAMEs', [label], { refs: [ref] }));
        continue;
      }
      const r = D.fqdnOf(a.hostname, domain, allNames);
      if (r.skip === 'off') continue;
      if (r.skip === 'nodomain') {
        bump('nodomain', () => ({ ...issue('info', 'nodomain', '{0} Adressen mit Hostname, aber ohne Domain – Domain am Bereich oder Netz eintragen'), refs: [] })).refs.push(ref);
        continue;
      }
      if (r.skip) { issues.push(issue('warn', 'badname', '{0}: Hostname „{1}“ ergibt keinen gültigen DNS-Namen', [a.address, a.hostname], { refs: [ref] })); continue; }
      if (r.cleaned) issues.push(issue('info', 'cleaned', '{0}: Hostname „{1}“ wird im DNS zu „{2}“', [a.address, a.hostname, r.fqdn], { refs: [ref] }));
      ref.fqdn = r.fqdn;
      ref.domainFrom = from;
      ref.domainNet = net;
      const zone = D.zoneFor(r.fqdn, managed);
      if (!zone) {
        if (!D.zoneFor(r.fqdn, zones)) {
          const parent = r.fqdn.split('.').slice(1).join('.');
          const x = bump(`nozone:${parent}`, () => ({ ...issue('warn', 'nozone', 'Keine Zone für {1} – {0} Adressen bekommen keinen Eintrag', [0, parent]), fix: { zone: parent }, refs: [] }));
          x.refs.push(ref);
        }
      } else {
        records.push({ zone: zone.name, name: r.fqdn, type: ad.fam.v === 4 ? 'A' : 'AAAA', data: fmt(ad.fam, ad.value), ttl: zoneTtl(zone), src: ref });
      }
      // PTR, wenn es eine passende Reverse-Zone gibt
      const rn = D.reverseName(ad.fam.v, ad.value);
      const rz = D.zoneFor(rn, managed);
      if (rz) records.push({ zone: rz.name, name: rn, type: 'PTR', data: `${r.fqdn}.`, ttl: zoneTtl(rz), src: { ...ref, ptr: true } });
      else if (!D.zoneFor(rn, zones)) {
        const net24 = D.reverseZoneOfNet(ad.fam.v, ad.value, ad.fam.v === 4 ? 24 : 64);
        bump(`norev:${net24}`, () => ({ ...issue('info', 'norev', 'Keine Reverse-Zone {1} – {0} Adressen ohne PTR', [0, net24]), fix: { zone: net24 }, refs: [] })).refs.push(ref);
      }
      // Weitere Namen → CNAME
      for (const al of D.aliasList(a.dns_alias)) {
        const fq = D.aliasFqdn(al, domain, allNames);
        if (!fq || !D.validName(fq)) { issues.push(issue('warn', 'badalias', '{0}: weiterer Name „{1}“ ist ungültig', [label, al], { refs: [ref] })); continue; }
        const az = D.zoneFor(fq, managed);
        if (!az) {
          if (!D.zoneFor(fq, zones)) issues.push(issue('warn', 'aliasnozone', '{0}: für den weiteren Namen {1} gibt es keine Zone', [label, fq], { refs: [ref], fix: { zone: fq.split('.').slice(1).join('.') } }));
          continue;
        }
        if (fq === az.name) { issues.push(issue('error', 'cnameapex', '{0}: {1} ist die Zone selbst – dort ist kein CNAME möglich', [label, fq], { refs: [ref] })); continue; }
        records.push({ zone: az.name, name: fq, type: 'CNAME', data: `${r.fqdn}.`, ttl: zoneTtl(az), src: { ...ref, alias: al } });
      }
    }
    for (const x of agg.values()) {
      if (x.code === 'nozone' || x.code === 'norev') x.args[0] = String(x.refs.length);
      else x.args = [String(x.refs.length)];
      delete x.count;
      issues.push(x);
    }
    // Unterzonen (k8s.my.home in my.home): Delegation mit den eigenen Nameservern in der übergeordneten Zone
    for (const c of managed) {
      const parent = D.zoneFor(c.name.split('.').slice(1).join('.'), managed.filter(z => z.id !== c.id));
      if (!parent) continue;
      for (const n of st.nameservers || []) {
        records.push({ zone: parent.name, name: c.name, type: 'NS', data: D.normData('NS', n.name), ttl: zoneTtl(parent), src: { kind: 'deleg', label: `Delegation ${c.name}`, zone_id: c.id } });
      }
    }
    // Freie Einträge
    const zoneById = new Map(managed.map(z => [z.id, z]));
    for (const e of db.prepare('SELECT * FROM dns_records WHERE enabled = 1').all()) {
      const z = zoneById.get(e.zone_id);
      if (!z || e.id === skipRec) continue;
      const fq = absName(e.name, z.name);
      records.push({ zone: z.name, name: fq, type: e.type, data: e.data, ttl: e.ttl ?? zoneTtl(z), src: { kind: 'rec', id: e.id, zone_id: z.id, label: `${e.name} ${e.type}`, comment: e.comment } });
    }
    check(records, issues, { managed, nsNames });
    return { records, issues, zones, defaultTtl: defTtl, nsNames };
  }

  // Abhängigkeiten und Widersprüche – Fehler sperren die betroffenen Einträge fürs Übertragen
  function check(records, issues, { managed, nsNames }) {
    const byName = new Map();
    for (const r of records) { if (!byName.has(r.name)) byName.set(r.name, []); byName.get(r.name).push(r); }
    const refsOf = list => list.map(r => r.src);
    const block = (list, msg) => list.forEach(r => { r.blocked = msg; });
    for (const [name, list] of byName) {
      const cn = list.filter(r => r.type === 'CNAME');
      if (cn.length && list.length > cn.length) {
        const other = list.filter(r => r.type !== 'CNAME');
        issues.push(issue('error', 'cname_mix', '{0}: CNAME und {1} beim selben Namen – ein CNAME muss allein stehen', [name, [...new Set(other.map(r => r.type))].join(', ')], { refs: refsOf(list) }));
        block(cn, 'cname_mix');
      }
      if (cn.length > 1 && new Set(cn.map(r => r.data)).size > 1) {
        issues.push(issue('error', 'cname_multi', '{0}: mehrere CNAMEs mit verschiedenen Zielen ({1})', [name, cn.map(r => r.data).join(', ')], { refs: refsOf(cn) }));
        block(cn, 'cname_multi');
      }
      const ptr = list.filter(r => r.type === 'PTR');
      if (ptr.length > 1 && new Set(ptr.map(r => r.data)).size > 1) {
        issues.push(issue('warn', 'ptr_multi', '{0}: mehrere PTR ({1}) – meist dieselbe IP in mehreren Bereichen; übertragen wird nur der erste', [name, ptr.map(r => r.data).join(', ')], { refs: refsOf(ptr) }));
        block(ptr.slice(1), 'ptr_multi');
      }
      if (name.startsWith('*.') && list.length) issues.push(issue('info', 'wildcard', '{0} beantwortet jeden unbekannten Namen unter {1} ({2}) – Tippfehler und fehlende Einträge fallen dann nicht auf', [name, name.slice(2), list.map(r => `${r.type} ${r.data}`).join(', ')], { refs: refsOf(list) }));
      const spf = list.filter(r => r.type === 'TXT' && /^"v=spf1[ "]/i.test(r.data));
      if (spf.length > 1) issues.push(issue('warn', 'spf_multi', '{0}: {1} SPF-Einträge (TXT „v=spf1 …“) – erlaubt ist nur einer, sonst werten Mailserver SPF als Fehler', [name, spf.length], { refs: refsOf(spf) }));
      const a = list.filter(r => (r.type === 'A' || r.type === 'AAAA') && r.src.kind === 'addr');
      if (new Set(a.map(r => r.data)).size > 1) issues.push(issue('warn', 'name_multi', '{0} zeigt auf mehrere Adressen ({1}) – Absicht (Round-Robin) oder doppelter Hostname?', [name, a.map(r => r.data).join(', ')], { refs: refsOf(a) }));
      // doppelte identische Einträge (z. B. freier Eintrag = erzeugter Eintrag)
      const seen = new Map();
      for (const r of list) {
        const k = `${r.type} ${r.data}`;
        if (seen.has(k)) { r.blocked = 'dup'; if (r.src.kind === 'rec') issues.push(issue('info', 'dup', '{0} {1}: gibt es schon aus {2} – der freie Eintrag ist überflüssig', [name, r.type, seen.get(k).src.label], { refs: [r.src] })); } else seen.set(k, r);
      }
    }
    // Ziele prüfen (CNAME, MX, SRV, NS innerhalb eigener Zonen)
    const apex = new Set(managed.map(z => z.name));
    const has = n => byName.has(n) || nsNames.has(n) || apex.has(n);
    const isCname = n => (byName.get(n) || []).some(r => r.type === 'CNAME');
    for (const r of records) {
      let target = null;
      if (r.type === 'CNAME' || r.type === 'NS') target = r.data;
      else if (r.type === 'MX') target = r.data.split(' ')[1];
      else if (r.type === 'SRV') target = r.data.split(' ')[3];
      if (!target || target === '.') continue;
      const t = target.replace(/\.$/, '').toLowerCase();
      if (!D.zoneFor(t, managed)) continue;
      const wildcard = [...byName.keys()].some(n => n.startsWith('*.') && t.endsWith(n.slice(1)));
      if (!has(t) && !wildcard) issues.push(issue('warn', 'target_missing', '{0} {1} zeigt auf {2} – den Namen gibt es in keiner eigenen Zone', [r.name, r.type, t], { refs: [r.src] }));
      else if (r.type !== 'CNAME' && isCname(t)) issues.push(issue('warn', 'target_cname', '{0} {1} zeigt auf {2}, das ist ein CNAME – bei {1} muss das Ziel ein A/AAAA-Eintrag sein', [r.name, r.type, t], { refs: [r.src] }));
    }
    if (!managed.length) issues.push(issue('info', 'nozones', 'Noch keine Zonen – unter „Zonen“ anlegen (Vorschläge aus deinen Domains und Netzen)'));
  }

  const issueCounts = list => ({ error: list.filter(i => i.level === 'error').length, warn: list.filter(i => i.level === 'warn').length, info: list.filter(i => i.level === 'info').length });

  // Sicht eines Benutzers: welche Zonen und Bereiche darf er sehen (null = alles)
  // view = { zone: name => bool, space: id => bool }
  const zoneOk = (view, name) => !view || view.zone(name);
  const issueOk = (view, i) => !view || (i.refs?.length ? i.refs.some(r => r.space_id && view.space(r.space_id)) : (i.fix?.zone ? false : view.infra));
  function planView(serverId, view = null) {
    const sv = requirePrimary(serverId);
    const p = plan(sv);
    setState(sv.id, { issues: issueCounts(p.issues) });
    return {
      records: p.records.filter(r => zoneOk(view, r.zone)),
      issues: view ? p.issues.filter(i => issueOk(view, i)).map(i => (i.refs ? { ...i, refs: i.refs.filter(r => view.space(r.space_id)) } : i)) : p.issues,
      zones: p.zones.filter(z => zoneOk(view, z.name)).map(publicZone), defaultTtl: p.defaultTtl
    };
  }

  // ---------- Ist-Stand vom Server ----------

  const glueOf = st => new Map((st?.nameservers || []).filter(n => n.ip).map(n => [String(n.name).toLowerCase().replace(/\.$/, ''), n.ip]));
  async function actual(sv, zoneNames) {
    const st = stateOf(sv).settings || {};
    const glue = glueOf(st);
    const out = new Map();
    const queue = [...zoneNames];
    const errors = [];
    const worker = async () => {
      while (queue.length) {
        const z = queue.shift();
        try {
          const r = await agent(sv, 'GET', `/api/zones/${encodeURIComponent(z)}/records`, undefined, { timeout: 120000 });
          const recs = [];
          for (const x of r.records) {
            const name = x.name.replace(/\.$/, '');
            if (x.type === 'SOA') continue;
            if (x.type === 'NS' && name === z) continue;
            // Glue der Nameserver (setzt der Agent) – nie löschen oder als „nur auf dem Server“ melden
            const isGlue = (x.type === 'A' || x.type === 'AAAA') && glue.get(name) === x.data;
            recs.push({ zone: z, name, type: x.type, data: D.normData(x.type, x.data, z), ttl: x.ttl, ...(isGlue ? { glue: true } : {}) });
          }
          out.set(z, { serial: r.serial, records: recs });
        } catch (err) { errors.push(`${z}: ${err.message}`); }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    return { zones: out, errors };
  }

  // ---------- Abgleich ----------

  const ownedSet = sid => new Set(db.prepare('SELECT key FROM dns_owned WHERE server_id = ?').all(sid).map(r => r.key));
  const ignoredSet = sid => new Set(db.prepare('SELECT key FROM dns_ignores WHERE server_id = ?').all(sid).map(r => r.key));

  // Zu löschende Einträge (nicht mehr im Plan) einer Adresse zuordnen: A/AAAA über die IP, PTR über den Reverse-Namen
  function deleteOpsByAddr(ops) {
    const dels = ops.filter(o => o.op === 'delete' && ['A', 'AAAA', 'PTR'].includes(o.type));
    const out = new Map(); // op.key → [Adress-IDs]
    if (!dels.length) return out;
    const byIp = new Map();
    const byRev = new Map();
    for (const a of db.prepare('SELECT id, family, address FROM addresses').all()) {
      const pa = parseAddr(a.address);
      if (!pa) continue;
      const k = String(a.address).toLowerCase();
      if (!byIp.has(k)) byIp.set(k, []); byIp.get(k).push(a.id);
      const rn = D.reverseName(a.family, pa.value).toLowerCase();
      if (!byRev.has(rn)) byRev.set(rn, []); byRev.get(rn).push(a.id);
    }
    for (const o of dels) {
      let ids = null;
      if (o.type === 'PTR') ids = byRev.get(String(o.name).replace(/\.$/, '').toLowerCase());
      else ids = byIp.get(String(o.data).toLowerCase());
      if (ids?.length) out.set(o.key, ids);
    }
    // weitere Namen (CNAME) auf einen Namen, dessen A/AAAA ebenfalls wegkommt, gehören zur selben Adresse
    const nameIds = new Map(dels.filter(o => o.type !== 'PTR' && out.has(o.key)).map(o => [String(o.name).toLowerCase(), out.get(o.key)]));
    for (const o of ops) {
      if (o.op !== 'delete' || o.type !== 'CNAME') continue;
      const ids = nameIds.get(String(o.data).replace(/\.$/, '').toLowerCase());
      if (ids) out.set(o.key, ids);
    }
    return out;
  }

  async function computeDiff(sv, zoneFilter = null) {
    const p = plan(sv);
    const managed = p.zones.filter(z => z.managed && (!zoneFilter || zoneFilter.includes(z.name))).map(z => z.name);
    const act = await actual(sv, managed);
    const want = new Map();
    for (const r of p.records) if (!r.blocked && managed.includes(r.zone)) want.set(recKey(r), r);
    const have = new Map();
    for (const { records } of act.zones.values()) for (const r of records) have.set(recKey(r), r);
    const planSets = new Set([...want.values()].map(setKey));
    // Namen im Plan: ein CNAME auf dem Server daneben (oder umgekehrt) muss weichen, sonst ignoriert BIND das Neue
    const planNames = new Set([...want.values()].map(r => `${r.zone}${sep}${r.name}`));
    const planCnames = new Set([...want.values()].filter(r => r.type === 'CNAME').map(r => `${r.zone}${sep}${r.name}`));
    const owned = ownedSet(sv.id);
    const ignored = ignoredSet(sv.id);
    const ops = [];
    const remote = [];
    for (const [k, r] of want) {
      if (!act.zones.has(r.zone)) continue; // Zone nicht lesbar
      const h = have.get(k);
      if (!h) ops.push({ key: `add${sep}${k}`, op: 'create', zone: r.zone, name: r.name, type: r.type, data: r.data, ttl: r.ttl, src: r.src });
      else if (h.ttl !== r.ttl && !h.glue) ops.push({ key: `ttl${sep}${k}`, op: 'ttl', zone: r.zone, name: r.name, type: r.type, data: r.data, ttl: r.ttl, oldTtl: h.ttl, src: r.src });
    }
    for (const [k, h] of have) {
      if (want.has(k) || h.glue) continue;
      const nk = `${h.zone}${sep}${h.name}`;
      if (planSets.has(setKey(h))) ops.push({ key: `del${sep}${k}`, op: 'delete', reason: 'replaced', ...h });
      else if ((h.type === 'CNAME' && planNames.has(nk)) || planCnames.has(nk)) ops.push({ key: `del${sep}${k}`, op: 'delete', reason: 'conflict', ...h });
      else if (owned.has(k)) ops.push({ key: `del${sep}${k}`, op: 'delete', reason: 'gone', ...h });
      else remote.push({ key: `rem${sep}${k}`, op: 'remote', ignored: ignored.has(k), ...h });
    }
    const order = { delete: 0, ttl: 1, create: 2 };
    ops.sort((a, b) => a.zone.localeCompare(b.zone) || a.name.localeCompare(b.name) || order[a.op] - order[b.op]);
    remote.sort((a, b) => a.zone.localeCompare(b.zone) || a.name.localeCompare(b.name));
    const blocked = p.records.filter(r => r.blocked && !['dup', 'ptr_multi'].includes(r.blocked) && managed.includes(r.zone));
    const open = ops.length + remote.filter(r => !r.ignored).length;
    if (!zoneFilter) {
      // offene Abweichungen je Zone – damit Zähler je Mandant (Zonen-Besitzer bzw. Auswahl oben) stimmen
      const openZones = {};
      for (const o of [...ops, ...remote.filter(r => !r.ignored)]) openZones[o.zone] = (openZones[o.zone] || 0) + 1;
      setState(sv.id, { open, openZones, checkedAt: nowIso(), checkError: act.errors.join('; '), issues: issueCounts(p.issues) });
      // Zustand je Adresse für die Spalte „DNS-Name“: steht im DNS / noch nicht übertragen / Fehler / keine Zone
      const rank = { ok: 0, ttl: 1, unknown: 2, stale: 3, pending: 4, nozone: 5, error: 6 };
      const m = new Map();
      const parts = new Map(); // Adresse → { 'A': 'ok', 'PTR': 'pending', 'CNAME x': … } (welcher Teil fehlt)
      const set = (id, s, part) => {
        const cur = m.get(id); if (!cur || rank[s] > rank[cur]) m.set(id, s);
        if (part) { if (!parts.has(id)) parts.set(id, {}); const pp = parts.get(id); if (!pp[part] || rank[s] > rank[pp[part]]) pp[part] = s; }
      };
      for (const r of p.records) {
        if (r.src.kind !== 'addr') continue;
        const part = r.src.ptr ? 'PTR' : r.src.alias ? `CNAME ${r.name}` : r.type;
        if (r.blocked && !['dup', 'ptr_multi'].includes(r.blocked)) { set(r.src.id, 'error', part); continue; }
        if (r.blocked) continue;
        if (!act.zones.has(r.zone)) { set(r.src.id, 'unknown', part); continue; }
        const h = have.get(recKey(r));
        set(r.src.id, !h ? 'pending' : h.ttl === r.ttl ? 'ok' : 'ttl', part);
      }
      // Einträge, die noch im DNS stehen, obwohl die Adresse keinen mehr bekommt (Status Frei, Hostname leer …)
      for (const [, ids] of deleteOpsByAddr(ops)) for (const id of ids) if (!m.has(id)) set(id, 'stale');
      // Teile nur dort mitgeben, wo sie sich unterscheiden (sonst sagt der Gesamtzustand alles)
      for (const [id, pp] of parts) if (new Set(Object.values(pp)).size > 1) m.set(id, `${m.get(id)}|${Object.entries(pp).map(([k, v]) => `${k}=${v}`).join(';')}`);
      for (const i of p.issues) if (i.code === 'nozone') for (const ref of i.refs || []) if (ref.kind === 'addr') set(ref.id, 'nozone');
      // Weitere Namen, die auf eine Adresse zeigen: CNAMEs auf ihren Namen und A/AAAA mit ihrer IP –
      // aus dem Plan (weitere Namen, freie Einträge) und nur auf dem Server
      const nameTo = new Map();
      const ipTo = new Map();
      for (const r of p.records) {
        if (r.src.kind !== 'addr' || r.src.ptr || r.src.alias || !['A', 'AAAA'].includes(r.type)) continue;
        nameTo.set(r.name.toLowerCase(), r.src.id);
        if (!ipTo.has(r.data)) ipTo.set(r.data, { id: r.src.id, name: r.name.toLowerCase() });
      }
      const names = new Map();
      const seen = new Set();
      const addName = (id, x) => {
        const k = `${id}${sep}${x.name}${sep}${x.type}`;
        if (seen.has(k)) return;
        seen.add(k);
        if (!names.has(id)) names.set(id, []);
        names.get(id).push(x);
      };
      const consider = (r, from, pushed) => {
        const nm = r.name.toLowerCase();
        if (r.type === 'CNAME') {
          const target = String(r.data).replace(/\.$/, '').toLowerCase();
          const id = nameTo.get(target);
          if (id && nm !== target) addName(id, { name: r.name, type: 'CNAME', from, pushed });
        } else if (r.type === 'A' || r.type === 'AAAA') {
          const o = ipTo.get(r.data);
          if (o && nm !== o.name && nameTo.get(nm) !== o.id) addName(o.id, { name: r.name, type: r.type, from, pushed });
        }
      };
      for (const r of p.records) {
        if (r.blocked || r.src.ptr || (r.src.kind === 'addr' && !r.src.alias)) continue;
        consider(r, r.src.kind === 'addr' ? 'alias' : 'record', have.has(recKey(r)));
      }
      for (const [k, h] of have) if (!want.has(k) && !h.glue) consider(h, 'server', true);
      addrStates.set(sv.id, { at: nowIso(), map: m, names });
    }
    return {
      at: nowIso(), ops, remote, blocked, issues: p.issues, errors: act.errors,
      zones: [...act.zones].map(([name, z]) => ({ name, serial: z.serial, records: z.records.length })), open, plan: p, actual: act
    };
  }

  async function diff(serverId, zone = null, view = null) {
    const sv = requirePrimary(serverId);
    if (zone && !zoneOk(view, zone)) throw new AccessError(T('Keine Leserechte'));
    const d = await computeDiff(sv, zone ? [zone] : null);
    onChange();
    const { plan: _p, actual: _a, ...rest } = d;
    if (!view) return rest;
    const ops = rest.ops.filter(o => zoneOk(view, o.zone));
    const remote = rest.remote.filter(o => zoneOk(view, o.zone));
    return {
      ...rest, ops, remote,
      blocked: (rest.blocked || []).filter(o => zoneOk(view, o.zone)),
      issues: rest.issues.filter(i => issueOk(view, i)),
      errors: (rest.errors || []).filter(e => [...String(e).split(':').slice(0, 1)].every(z => zoneOk(view, z))),
      zones: rest.zones.filter(z => zoneOk(view, z.name)),
      open: ops.length
    };
  }

  // Übertragen: ausgewählte Änderungen (Plan → Server) und Löschungen von „nur auf dem Server“
  // Kurzfassung für Verlauf und Accounting: welche Namen sind betroffen
  function summarizeOps(list) {
    const verb = { create: '+', ttl: '~', delete: '−', remote: '−' };
    const items = list.map(o => `${verb[o.op] || ''}${o.name} ${o.type}`);
    return items.length > 12 ? `${items.slice(0, 12).join(', ')} … (+${items.length - 12})` : items.join(', ');
  }
  // allowZone: nur Zonen, in die der Benutzer schreiben darf (Mandant der Zone); null = System/Admin
  async function push(serverId, keys, { auto = false, allowZone = null } = {}) {
    const sv = requirePrimary(serverId);
    const d = await computeDiff(sv);
    const zoneSet = keys && keys.zones instanceof Set ? keys.zones : null;
    const pick = keys === 'all' || zoneSet ? null : new Set(keys || []);
    const chosen = [...d.ops, ...d.remote].filter(o => (pick ? pick.has(o.key) : o.op !== 'remote' && (!zoneSet || zoneSet.has(o.zone))));
    if (allowZone && pick) {
      const bad = chosen.find(o => !allowZone(o.zone));
      if (bad) throw new AccessError(T('Keine Schreibrechte für die Zone {0}', raw(bad.zone)));
    }
    // „alle“ bzw. ganze Zonen: nur die Zonen, in die der Benutzer schreiben darf
    if (allowZone && !pick) chosen.splice(0, chosen.length, ...chosen.filter(o => allowZone(o.zone)));
    if (!chosen.length) return { applied: 0, open: d.open };
    const byZone = new Map();
    for (const o of chosen) {
      if (!byZone.has(o.zone)) byZone.set(o.zone, { delete: [], add: [], ops: [] });
      const z = byZone.get(o.zone);
      z.ops.push(o);
      if (o.op === 'delete' || o.op === 'remote' || o.op === 'ttl') z.delete.push({ name: o.name, type: o.type, data: o.data });
      if (o.op === 'create' || o.op === 'ttl') z.add.push({ name: o.name, ttl: o.ttl, type: o.type, data: o.data });
    }
    let applied = 0;
    const errors = [];
    const addOwned = db.prepare('INSERT OR IGNORE INTO dns_owned (server_id, key) VALUES (?, ?)');
    const delOwned = db.prepare('DELETE FROM dns_owned WHERE server_id = ? AND key = ?');
    const delIgnore = db.prepare('DELETE FROM dns_ignores WHERE server_id = ? AND key = ?');
    for (const [zone, z] of byZone) {
      // in Paketen, damit auch große Übernahmen durchgehen
      for (let i = 0; i < Math.max(z.delete.length, z.add.length); i += 400) {
        const body = { delete: z.delete.slice(i, i + 400), add: z.add.slice(i, i + 400) };
        if (!body.delete.length && !body.add.length) continue;
        try {
          const r = await agent(sv, 'POST', `/api/zones/${encodeURIComponent(zone)}/update`, body, { timeout: 180000 });
          applied += r.applied;
        } catch (err) { errors.push(`${zone}: ${err.message}`); break; }
      }
      if (!errors.some(e => e.startsWith(`${zone}:`))) {
        for (const o of z.ops) {
          const k = recKey(o);
          if (o.op === 'create' || o.op === 'ttl') addOwned.run(sv.id, k);
          else { delOwned.run(sv.id, k); delIgnore.run(sv.id, k); }
        }
      }
    }
    note(auto ? 'DNS automatisch übertragen' : 'DNS übertragen', `${sv.name}: ${chosen.length} Änderungen (${summarizeOps(chosen)})${errors.length ? `, Fehler: ${errors.join('; ')}` : ''}`);
    const after = await computeDiff(sv).catch(() => null);
    // Vorwärtsprüfung der betroffenen Adressen gleich neu – sonst zeigt die Tabelle noch das alte Ergebnis
    const delMap = deleteOpsByAddr(chosen);
    const touched = [...new Set([...chosen.map(o => o.src).filter(x => x && x.kind === 'addr' && x.id).map(x => x.id), ...[...delMap.values()].flat()])];
    if (touched.length) await recheckForward(touched).catch(err => logger.warn?.('DNS-Vorwärtsprüfung:', err.message));
    onChange();
    if (errors.length && !applied) fail(T('Übertragen fehlgeschlagen: {0}', raw(errors.join('; '))));
    return { applied: chosen.length, open: after?.open ?? null, errors };
  }

  // Einträge bestimmter Adressen übertragen (A/AAAA, PTR, weitere Namen) – aus der Adress-Tabelle heraus
  // dryRun: nur zeigen, was für diese Adressen anstünde (z. B. nach dem Umbenennen fragen, ob gleich übertragen werden soll)
  async function pushAddresses(ids, { allowZone = null, dryRun = false } = {}) {
    const want = new Set((ids || []).map(Number).filter(Boolean));
    if (!want.size) fail(T('Keine Adressen angegeben'));
    let applied = 0;
    const errors = [];
    const preview = [];
    for (const sv of primaries()) {
      const d = await computeDiff(sv);
      const delMap = deleteOpsByAddr(d.ops);
      const all = d.ops.filter(o => ((o.op === 'create' || o.op === 'ttl') && o.src?.kind === 'addr' && want.has(o.src.id))
        || (o.op === 'delete' && (delMap.get(o.key) || []).some(id => want.has(id))));
      if (dryRun) {
        const auto = autoZones(sv);
        for (const o of all) preview.push({ op: o.op, zone: o.zone, name: o.name, type: o.type, data: o.data, server: sv.name, auto: auto.has(o.zone), allowed: !allowZone || allowZone(o.zone) });
        continue;
      }
      // Einträge in Zonen anderer Mandanten bleiben liegen (melden, nicht übertragen)
      const keys = all.filter(o => !allowZone || allowZone(o.zone)).map(o => o.key);
      for (const z of new Set(all.filter(o => allowZone && !allowZone(o.zone)).map(o => o.zone))) errors.push(T('Keine Schreibrechte für die Zone {0}', raw(z)));
      if (!keys.length) continue;
      const r = await push(sv.id, keys, { allowZone });
      applied += r.applied;
      errors.push(...(r.errors || []));
    }
    return dryRun ? { ops: preview } : { applied, errors };
  }

  function ignore(serverId, keys, on = true) {
    const sv = requirePrimary(serverId);
    const recs = (keys || []).map(k => k.replace(/^rem\t/, ''));
    for (const k of recs) {
      if (on) db.prepare('INSERT OR REPLACE INTO dns_ignores (server_id, key, at) VALUES (?, ?, ?)').run(sv.id, k, nowIso());
      else db.prepare('DELETE FROM dns_ignores WHERE server_id = ? AND key = ?').run(sv.id, k);
    }
    return { changed: recs.length };
  }

  // ---------- Übernehmen (vom Server oder aus Zonendateien) ----------

  // Einträge einordnen: Adresse (Hostname), weiterer Name, freier Eintrag, schon da, nicht nötig
  function classify(sv, entries, { spaceId = null, keepTtl = false, extraZones = [] } = {}) {
    const p = plan(sv);
    const allZones = [...new Set([...p.zones.map(z => z.name), ...extraZones])];
    const spaces = spacesFor(sv);
    const target = spaceId ? spaces.find(s => s.id === Number(spaceId)) : spaces[0];
    const spaceIds = new Set(spaces.map(s => s.id));
    const resolve = domainResolver(spaceIds);
    const planKeys = new Set(p.records.map(recKey));
    const planNames = new Map();
    for (const r of p.records) if (r.src.kind === 'addr' && !r.src.ptr && !r.src.alias) planNames.set(r.name, r);
    const planTypes = new Map(); // Name → Typen im Plan (für CNAME-Konflikte)
    for (const r of p.records) { if (!planTypes.has(r.name)) planTypes.set(r.name, new Set()); planTypes.get(r.name).add(r.type); }
    const glue = glueOf(stateOf(sv).settings);
    const extraKeys = new Set(db.prepare('SELECT r.*, z.name AS zone FROM dns_records r JOIN dns_zones z ON z.id = r.zone_id WHERE z.server_id = ?').all(sv.id).map(r => recKey({ zone: r.zone, name: absName(r.name, r.zone), type: r.type, data: r.data })));
    const addrByIp = new Map();
    const addrRows = db.prepare('SELECT id, space_id, family, address, skey, hostname, status, dns_domain, dns_alias FROM addresses').all().filter(a => spaceIds.has(a.space_id));
    for (const a of addrRows) { const k = `${a.family}|${a.skey}`; if (!addrByIp.has(k) || a.space_id === target?.id) addrByIp.set(k, a); }
    const hostIndex = new Map(); // erster Teil des Hostnamens → Adressen (veraltete IPs erkennen)
    for (const a of addrRows) if (a.hostname) { const h = D.cleanHost(a.hostname).split('.')[0]; if (!hostIndex.has(h)) hostIndex.set(h, []); hostIndex.get(h).push(a); }
    const netAt = db.prepare('SELECT id, network, prefix FROM nets WHERE space_id = ? AND family = ? AND skey <= ? AND ekey >= ? ORDER BY prefix DESC LIMIT 1');
    // Namen aus dieser Übernahme (für CNAME-Ziele und PTR)
    const fileA = new Map();
    for (const e of entries) if (e.type === 'A' || e.type === 'AAAA') { if (!fileA.has(e.name)) fileA.set(e.name, []); fileA.get(e.name).push(e); }
    const ptrSeen = new Map();
    const rows = [];
    for (const [i, e0] of entries.entries()) {
      const e = { ...e0 };
      const row = { i, zone: e.zone, name: e.name, type: e.type, data: e.data, ttl: e.ttl, issues: [], choices: ['skip'] };
      rows.push(row);
      // doppelte Zone im Namen (Punkt am Ende vergessen): wlan2.my.home.my.home → wlan2.my.home
      const dz = e.zone && e.name.endsWith(`.${e.zone}.${e.zone}`);
      if (dz) {
        row.fixed = e.name.slice(0, -e.zone.length - 1);
        row.issues.push(issue('warn', 'doubled', 'Name {0} enthält die Zone doppelt (Punkt am Ende vergessen?) – wird zu {1}', [e.name, row.fixed]));
        e.name = row.fixed;
        row.name = e.name;
      }
      if (['CNAME', 'MX', 'SRV', 'NS', 'PTR'].includes(e.type) && e.zone) {
        const t = e.type === 'MX' ? e.data.split(' ')[1] : e.type === 'SRV' ? e.data.split(' ')[3] : e.data;
        if (t && t.endsWith(`.${e.zone}.${e.zone}.`)) {
          const fixedT = `${t.slice(0, -e.zone.length - 2)}.`;
          row.issues.push(issue('warn', 'doubled_t', 'Ziel {0} enthält die Zone doppelt – wird zu {1}', [t, fixedT]));
          e.data = e.data.replace(t, fixedT);
          row.data = e.data;
        }
      }
      if (e.ttl && e.ttl > 86400 && e.ttl !== e.defTtl) row.issues.push(issue('info', 'longttl', 'TTL {0} ist sehr lang – Änderungen erreichen Clients erst nach dieser Zeit', [D.ttlText(e.ttl)]));
      const zoneKnown = allZones.includes(e.zone);
      if (e.type === 'SOA' || (e.type === 'NS' && e.name === e.zone)) {
        row.action = 'skip'; row.why = 'server';
        if (e.type === 'NS') {
          const t = e.data.replace(/\.$/, '');
          if (D.zoneFor(t, allZones) && !fileA.has(t) && !planNames.has(t) && !p.nsNames.has(t)) row.issues.push(issue('warn', 'ns_noaddr', 'NS {0} hat keine Adresse – Nameserver-Einträge setzt der neue Server selbst', [t]));
        }
        continue;
      }
      if (p.nsNames.has(e.name) && (e.type === 'A' || e.type === 'AAAA')) {
        row.action = 'skip'; row.why = 'glue';
        if (glue.get(e.name) && glue.get(e.name) !== e.data) row.issues.push(issue('info', 'glue_new', '{0} ist jetzt {1} (aus den Nameserver-Einstellungen)', [e.name, glue.get(e.name)]));
        continue;
      }
      // CNAME verträgt keine anderen Einträge desselben Namens
      const types = planTypes.get(e.name);
      if (types && ((e.type === 'CNAME' && !types.has('CNAME')) || (e.type !== 'CNAME' && types.has('CNAME')))) {
        row.action = 'skip'; row.choices = ['skip'];
        row.issues.push(issue('warn', 'nameused', '{0} gibt es im Netzplan schon als {1} – {2} daneben ist nicht möglich', [e.name, [...types].join(', '), e.type]));
        continue;
      }
      const key = recKey({ zone: e.zone, name: e.name, type: e.type, data: D.normData(e.type, e.data, e.zone) });
      if (planKeys.has(key) || extraKeys.has(key)) { row.action = 'skip'; row.why = 'same'; continue; }
      if (e.type === 'A' || e.type === 'AAAA') {
        const ad = parseAddr(e.data);
        if (!ad) { row.action = 'skip'; row.issues.push(issue('error', 'badip', 'Keine gültige Adresse: {0}', [e.data])); continue; }
        const k = `${ad.fam.v}|${keyOf(ad.value)}`;
        const a = addrByIp.get(k);
        const first = e.name.split('.')[0];
        // gleicher Hostname im Plan bei einer anderen IP → wahrscheinlich veraltet
        const elsewhere = (hostIndex.get(first) || []).filter(x => x.address !== fmt(ad.fam, ad.value));
        if (a) {
          const dom = resolve(a).domain;
          const gen = a.hostname ? D.fqdnOf(a.hostname, dom, allZones).fqdn : null;
          row.addr = { id: a.id, address: a.address, hostname: a.hostname, space_id: a.space_id };
          if (gen === e.name) { row.action = 'skip'; row.why = 'same'; continue; }
          if (!a.hostname) { row.action = 'address'; row.choices = ['address', 'record', 'skip']; row.set = hostFor(e.name, dom); continue; }
          row.issues.push(issue('warn', 'othername', 'Im Netzplan heißt {0} „{1}“ – {2} als weiteren Namen (CNAME) übernehmen?', [a.address, gen || a.hostname, e.name]));
          row.action = elsewhere.length ? 'skip' : 'alias';
          if (elsewhere.length) row.issues.push(issue('warn', 'stale', '{0} hat im Netzplan die Adresse {1} – Eintrag mit {2} ist vermutlich veraltet', [first, elsewhere.map(x => x.address).join(', '), e.data]));
          row.choices = ['alias', 'record', 'skip'];
          continue;
        }
        if (elsewhere.length) {
          row.issues.push(issue('warn', 'stale', '{0} hat im Netzplan die Adresse {1} – Eintrag mit {2} ist vermutlich veraltet', [first, elsewhere.map(x => x.address).join(', '), e.data]));
          row.action = 'skip'; row.choices = ['skip', 'record'];
          if (target && netAt.get(target.id, ad.fam.v, keyOf(ad.value), keyOf(ad.value))) row.choices.push('address');
          row.newAddr = target ? { space_id: target.id, address: fmt(ad.fam, ad.value) } : null;
          row.set = hostFor(e.name, '');
          continue;
        }
        const n = target ? netAt.get(target.id, ad.fam.v, keyOf(ad.value), keyOf(ad.value)) : null;
        if (n) {
          row.action = 'address'; row.choices = ['address', 'record', 'skip'];
          row.newAddr = { space_id: target.id, address: fmt(ad.fam, ad.value), net: `${n.network}/${n.prefix}` };
          // Domain, die die neue Adresse erben würde
          const dom = resolve({ space_id: target.id, family: ad.fam.v, skey: keyOf(ad.value), dns_domain: '' }).domain;
          row.set = hostFor(e.name, dom);
        } else {
          row.action = 'record'; row.choices = ['record', 'skip'];
          row.issues.push(issue('info', 'nonet', '{0} liegt in keinem Netz des Plans – als freier Eintrag', [e.data]));
        }
        continue;
      }
      if (e.type === 'PTR') {
        const t = e.data.replace(/\.$/, '');
        if (ptrSeen.has(e.name)) row.issues.push(issue('warn', 'ptrdup', 'Weiterer PTR für {0} (schon {1})', [e.name, ptrSeen.get(e.name)]));
        else ptrSeen.set(e.name, t);
        const fa = fileA.get(t);
        const pr = p.records.find(r => r.name === e.name && r.type === 'PTR');
        if (pr && pr.data !== e.data) row.issues.push(issue('warn', 'ptrother', 'Netzplan erzeugt für {0} den PTR {1}', [e.name, pr.data]));
        row.action = 'skip'; row.why = fa || pr ? 'auto' : 'noptr';
        row.choices = ['skip', 'record'];
        if (!fa && !pr && !planNames.has(t)) row.issues.push(issue('info', 'ptr_orphan', 'PTR zeigt auf {0}, den Namen gibt es nicht – entsteht künftig automatisch aus der Adresse', [t]));
        continue;
      }
      if (e.type === 'CNAME') {
        const t = e.data.replace(/\.$/, '');
        const pn = planNames.get(t);
        const fa = fileA.get(t);
        if (pn) { row.action = 'alias'; row.choices = ['alias', 'record', 'skip']; row.addr = { id: pn.src.id, address: pn.src.address, hostname: pn.src.label }; continue; }
        if (fa?.length) {
          const ad = parseAddr(fa[0].data);
          const a = ad && addrByIp.get(`${ad.fam.v}|${keyOf(ad.value)}`);
          if (a) { row.action = 'alias'; row.choices = ['alias', 'record', 'skip']; row.addr = { id: a.id, address: a.address, hostname: a.hostname }; row.viaFile = t; continue; }
        }
        row.action = 'record'; row.choices = ['record', 'skip'];
        if (D.zoneFor(t, allZones) && !fa) row.issues.push(issue('warn', 'target_missing', '{0} CNAME zeigt auf {1} – den Namen gibt es nicht', [e.name, t]));
        continue;
      }
      if (!zoneKnown) row.issues.push(issue('info', 'newzone', 'Zone {0} wird angelegt', [e.zone]));
      row.action = 'record'; row.choices = ['record', 'skip'];
    }
    if (keepTtl === false) for (const r of rows) r.keepTtl = false;
    return { rows, target: target ? { id: target.id, name: target.name } : null };
  }

  // Name → Hostname (+ Domain der Adresse, wenn sie nicht zur geerbten passt)
  function hostFor(fq, dom) {
    if (dom && fq.endsWith(`.${dom}`)) return { hostname: fq.slice(0, -dom.length - 1), dns_domain: '' };
    const [h, ...rest] = fq.split('.');
    return { hostname: h, dns_domain: rest.join('.') };
  }

  // Auswahl ausführen: Adressen setzen/anlegen, weitere Namen ergänzen, freie Einträge anlegen
  function adopt(sv, rows, picks, { keepTtl = false } = {}) {
    const zones = new Map(zonesOf(sv.id).map(z => [z.name, z]));
    const res = { addresses: 0, created: 0, aliases: 0, records: 0, skipped: 0, errors: [] };
    for (const r of rows) {
      const action = picks?.[r.i] ?? r.action;
      if (!r.choices.includes(action) && action !== r.action) { res.skipped++; continue; }
      try {
        if (action === 'address' && r.addr) {
          store.updateAddress(r.addr.id, { hostname: r.set.hostname, dns_domain: r.set.dns_domain });
          res.addresses++;
        } else if (action === 'address' && r.newAddr) {
          store.createAddress({ space_id: r.newAddr.space_id, address: r.newAddr.address, hostname: r.set.hostname, dns_domain: r.set.dns_domain, status: 'used' });
          res.created++;
        } else if (action === 'alias' && r.addr) {
          const a = db.prepare('SELECT * FROM addresses WHERE id = ?').get(r.addr.id);
          const list = D.aliasList(a.dns_alias);
          const alias = `${r.name}.`;
          if (!list.includes(alias)) { store.updateAddress(a.id, { dns_alias: [...list, alias].join(', ') }); res.aliases++; } else res.skipped++;
        } else if (action === 'record') {
          const z = zones.get(r.zone) || fail(T('Zone {0} fehlt', raw(r.zone)));
          db.prepare('INSERT INTO dns_records (zone_id, name, type, ttl, data, comment, enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)')
            .run(z.id, relName(r.name, z.name), r.type, keepTtl ? r.ttl : null, D.normData(r.type, r.data, z.name), 'übernommen', nowIso());
          res.records++;
        } else res.skipped++;
      } catch (err) { res.errors.push(`${r.name} ${r.type}: ${err.msg ?? err.message}`); }
    }
    return res;
  }

  // Nur auf dem Server → in den Plan übernehmen
  async function pull(serverId, keys, inContext = fn => fn()) {
    const sv = requirePrimary(serverId);
    const d = await computeDiff(sv);
    const pick = new Set(keys || []);
    const entries = d.remote.filter(o => pick.has(o.key)).map(o => ({ zone: o.zone, name: o.name, type: o.type, data: o.data, ttl: o.ttl }));
    if (!entries.length) fail(T('Nichts ausgewählt'));
    const { rows } = classify(sv, entries);
    // vom Server übernommen: Rückfragen-Fälle (veraltet) nicht überspringen, sondern als freier Eintrag behalten
    const picks = Object.fromEntries(rows.map(r => [r.i, r.action === 'skip' && r.why !== 'same' && r.why !== 'auto' && r.choices.includes('record') ? 'record' : r.action]));
    const res = inContext(() => { const x = adopt(sv, rows, picks, { keepTtl: true }); note('DNS vom Server übernommen', `${sv.name}: ${entries.length}`); return x; });
    // jetzt gehört es dem Plan
    for (const e of entries) db.prepare('INSERT OR IGNORE INTO dns_owned (server_id, key) VALUES (?, ?)').run(sv.id, recKey(e));
    await computeDiff(sv).catch(() => {});
    onChange();
    return res;
  }

  // Zonendateien: lesen, einordnen (Vorschau), übernehmen
  function readFiles(files) {
    const out = [];
    for (const f of (files || []).slice(0, 50)) {
      const text = String(f.text || '');
      if (text.length > 20 << 20) fail(T('{0} ist zu groß', raw(f.name)));
      const guess = String(f.zone || '').trim().toLowerCase().replace(/\.$/, '') || zoneFromFilename(f.name);
      const parsed = parseZone(text, guess);
      const zone = String(f.zone || '').trim().toLowerCase().replace(/\.$/, '') || parsed.origin || guess;
      out.push({ name: f.name, zone, parsed, guess });
    }
    return out;
  }

  function importAnalyze(body) {
    const sv = requirePrimary(body.server_id);
    const files = readFiles(body.files);
    const entries = [];
    const fileInfo = [];
    for (const f of files) {
      const info = { name: f.name, zone: f.zone, records: f.parsed.records.length, problems: f.parsed.problems, issues: [], soa: f.parsed.soa };
      if (!f.zone || !D.validName(f.zone)) info.issues.push(issue('error', 'nozone', 'Zonenname unbekannt – bitte eintragen'));
      else {
        const exists = zonesOf(sv.id).some(z => z.name === f.zone && z.present);
        info.exists = exists;
        if (!exists) info.issues.push(issue('info', 'newzone', 'Zone {0} gibt es auf {1} noch nicht – wird beim Übernehmen angelegt', [f.zone, sv.name]));
      }
      const s = f.parsed.soa;
      if (s && !/^20\d{6}\d{2}$/.test(String(s.serial))) info.issues.push(issue('info', 'serial', 'Seriennummer {0} hat nicht das übliche Format JJJJMMTTnn – egal, der neue Server zählt selbst hoch', [s.serial]));
      if (s && s.minimum > 86400) info.issues.push(issue('info', 'longmin', 'Negative-Cache-TTL {0} ist lang – nicht vorhandene Namen bleiben so lange „unbekannt“', [D.ttlText(s.minimum)]));
      if (f.parsed.defaultTtl > 86400) info.issues.push(issue('warn', 'longttl', 'Standard-TTL {0} ist sehr lang – übernommen wird die TTL des neuen Servers ({1})', [D.ttlText(f.parsed.defaultTtl), D.ttlText(stateOf(sv).settings?.default_ttl || 3600)]));
      fileInfo.push(info);
      for (const r of f.parsed.records) {
        if (!f.zone) continue;
        if (r.name !== f.zone && !r.name.endsWith(`.${f.zone}`)) { info.problems.push({ line: r.line, msg: '{0} liegt außerhalb der Zone {1}', args: [r.name, f.zone] }); continue; }
        entries.push({ zone: f.zone, name: r.name, type: r.type, data: r.data, ttl: r.ttl, defTtl: f.parsed.defaultTtl, file: f.name, line: r.line });
      }
    }
    const { rows, target } = classify(sv, entries, { spaceId: body.space_id, extraZones: files.map(f => f.zone).filter(Boolean) });
    rows.forEach(r => { r.file = entries[r.i].file; r.line = entries[r.i].line; });
    return { files: fileInfo, rows, target, spaces: spacesFor(sv).map(s => ({ id: s.id, name: s.name, dns_domain: s.dns_domain })) };
  }

  async function importApply(body, inContext = fn => fn()) {
    const sv = requirePrimary(body.server_id);
    const a = importAnalyze(body);
    if (a.files.some(f => f.issues.some(i => i.level === 'error'))) fail(T('Erst bei allen Dateien den Zonenname eintragen'));
    // fehlende Zonen anlegen
    const zonesCreated = [];
    for (const f of a.files) {
      if (f.exists) continue;
      const used = a.rows.some(r => r.zone === f.zone);
      if (!used && !body.createEmpty) continue;
      await createZone(sv.id, { name: f.zone });
      zonesCreated.push(f.zone);
    }
    const res = inContext(() => {
      const x = adopt(sv, a.rows, body.picks || {}, { keepTtl: !!body.keepTtl });
      note('Zonendateien übernommen', `${sv.name}: ${a.files.map(f => f.zone).join(', ')}`);
      return x;
    });
    await computeDiff(sv).catch(() => {});
    onChange();
    return { ...res, zonesCreated };
  }

  // ---------- Vorschläge (Zonen, Nameserver) ----------

  function suggest(serverId) {
    const sv = requirePrimary(serverId);
    const p = plan(sv);
    const have = new Set(p.zones.map(z => z.name));
    const forward = p.issues.filter(i => i.code === 'nozone' && i.fix).map(i => ({ name: i.fix.zone, count: i.refs.length }))
      .filter(x => x.name && !have.has(x.name));
    // Domains, die im Plan stehen, auch ohne Adressen
    for (const d of new Set([...db.prepare("SELECT dns_domain FROM spaces WHERE dns_domain NOT IN ('', '-')").all(), ...db.prepare("SELECT dns_domain FROM nets WHERE dns_domain NOT IN ('', '-')").all()].map(r => r.dns_domain))) {
      if (!have.has(d) && !forward.some(f => f.name === d) && !D.zoneFor(d, [...have])) forward.push({ name: d, count: 0 });
    }
    const reverse = p.issues.filter(i => i.code === 'norev' && i.fix).map(i => ({ name: i.fix.zone, count: i.refs.length })).filter(x => !have.has(x.name))
      .sort((a, b) => b.count - a.count);
    const st = stateOf(sv).settings || {};
    const secs = db.prepare("SELECT * FROM dns_servers WHERE role = 'secondary' AND primary_id = ?").all(sv.id);
    const firstDomain = forward[0]?.name || p.zones.find(z => !D.isReverse(z.name))?.name || spacesFor(sv).find(s => s.dns_domain && s.dns_domain !== '-')?.dns_domain || '';
    const host = u => { try { return new URL(u).hostname.replace(/^\[|\]$/g, ''); } catch { return ''; } };
    const nameservers = (st.nameservers || []).length ? st.nameservers.map(n => ({ name: String(n.name).replace(/\.$/, ''), ip: n.ip || '' })) : [
      { name: firstDomain ? `${stateOf(sv).hostname || 'ns1'}.${firstDomain}` : '', ip: host(sv.url) },
      ...secs.map(s => ({ name: firstDomain ? `${stateOf(s).hostname || 'ns2'}.${firstDomain}` : '', ip: host(s.url) }))
    ];
    return { forward: forward.sort((a, b) => b.count - a.count), reverse, nameservers, firstDomain };
  }

  // ---------- Statistik ----------

  async function sampleStats() {
    const cut = new Date(Date.now() - STATS_KEEP_DAYS * 86400000).toISOString();
    db.prepare('DELETE FROM dns_stats WHERE at < ?').run(cut);
    for (const row of db.prepare('SELECT * FROM dns_servers').all()) {
      try {
        const s = await agent(row, 'GET', '/api/stats', undefined, { timeout: 15000 });
        const top = Object.fromEntries(Object.entries(s.qtypes || {}).map(([k, v]) => [k, Number(v)]));
        const data = {
          boot: s.boot_time, requests: s.requests, success: s.success, nxdomain: s.nxdomain, servfail: s.servfail, refused: s.refused,
          recursion: s.recursion, udp: s.udp, tcp: s.tcp, qtypes: top, rcodes: s.rcodes,
          zones: Object.fromEntries(Object.entries(s.zones || {}).map(([k, v]) => [k, v.queries || 0])),
          // ab Agent 1.4: Antwortzeiten der Weiterleitung, DNSSEC, Cache, Systemwerte des Containers
          rtt: s.rtt || null, dnssec: s.dnssec || null, cache: s.cache || null, sys: s.sys || null,
          probe: await probe(row)
        };
        db.prepare('INSERT OR REPLACE INTO dns_stats (server_id, at, data) VALUES (?, ?, ?)').run(row.id, nowIso(), JSON.stringify(data));
      } catch { /* Server nicht erreichbar – Lücke im Verlauf */ }
    }
  }

  // Testabfragen vom Leitstand an den Server: eine Zone des Servers (beantwortet er selbst) und ein Name im Internet
  // (über seine Weiterleitung). Gemessen wird die Zeit bis zur Antwort – so, wie ein Client sie erlebt.
  async function probe(row) {
    const ip = (() => { try { return new URL(row.url).hostname.replace(/^\[|\]$/g, ''); } catch { return ''; } })();
    if (!ip) return null;
    const r = new Resolver({ timeout: 3000, tries: 1 });
    r.setServers([ip.includes(':') ? `[${ip}]:53` : `${ip}:53`]);
    const zone = db.prepare("SELECT name FROM dns_zones WHERE present = 1 AND name NOT LIKE '%.arpa' ORDER BY name LIMIT 1").get()?.name;
    const time = async fn => { const t0 = process.hrtime.bigint(); try { await fn(); return { ms: Number(process.hrtime.bigint() - t0) / 1e6, ok: true }; } catch (err) { return { ms: Number(process.hrtime.bigint() - t0) / 1e6, ok: false, error: err.code || err.message }; } };
    const auth = zone ? await time(() => r.resolveSoa(zone)) : null;
    const ext = await time(() => r.resolve4('example.com'));
    return { auth, ext, zone: zone || '' };
  }

  // ---------- Dashboard ----------
  // Je Server: Systemwerte (CPU, Speicher, Netz, Platte) als Verlauf, Abfrage-Leistung (Cache, Antwortzeiten,
  // Fehler), Sicherheit (DNSSEC, Name unbekannt); Raten aus aufeinanderfolgenden Zählerständen
  // span: Stunden bis jetzt (Zahl) oder { from, to } (ISO)
  function dashboard(span = 24, canSee = () => true) {
    const now = Date.now();
    const toMs = typeof span === 'object' && span?.to ? Math.min(now, Date.parse(span.to)) : now;
    const fromMs = typeof span === 'object' && span?.from ? Math.max(Date.parse(span.from), now - STATS_KEEP_DAYS * 86400000) : toMs - Math.min(Math.max(Number(span) || 24, 1), STATS_KEEP_DAYS * 24) * 3600000;
    const h = Math.max(0.25, (toMs - fromMs) / 3600000);
    const since = new Date(fromMs - STATS_EVERY).toISOString();
    const until = new Date(toMs).toISOString();
    const bucketMs = h <= 6 ? 5 * 60000 : h <= 24 ? 15 * 60000 : h <= 72 ? 3600000 : 6 * 3600000;
    const RTT_KEYS = ['10', '100', '500', '800', '1600', '1600+'];
    const out = [];
    for (const row of db.prepare("SELECT * FROM dns_servers ORDER BY CASE role WHEN 'primary' THEN 0 ELSE 1 END, id").all().filter(canSee)) {
      const samples = db.prepare('SELECT at, data FROM dns_stats WHERE server_id = ? AND at >= ? AND at <= ? ORDER BY at').all(row.id, since, until).map(x => ({ at: x.at, ...json(x.data, {}) }));
      const sum = { requests: 0, success: 0, nxdomain: 0, servfail: 0, refused: 0, recursion: 0, tcp: 0, udp: 0, hits: 0, misses: 0, valOk: 0, valFail: 0 };
      const rtt = Object.fromEntries(RTT_KEYS.map(k => [k, 0]));
      const buckets = new Map();
      const add = (t, k, v) => { const b = buckets.get(t) || buckets.set(t, {}).get(t); (b[k] ||= []).push(v); };
      const d = (a, b, f) => { const x = f(b) - f(a); return Number.isFinite(x) && x >= 0 ? x : null; };
      for (let i = 1; i < samples.length; i++) {
        const a = samples[i - 1];
        const b = samples[i];
        const dt = (Date.parse(b.at) - Date.parse(a.at)) / 1000;
        if (!(dt > 0)) continue;
        const t = Math.floor(Date.parse(b.at) / bucketMs) * bucketMs;
        const restarted = a.boot !== b.boot || (b.requests ?? 0) < (a.requests ?? 0);
        if (!restarted) {
          for (const k of ['requests', 'success', 'nxdomain', 'servfail', 'refused', 'recursion', 'tcp', 'udp']) { const x = d(a, b, o => o[k] || 0); if (x) sum[k] += x; }
          const hx = d(a, b, o => o.cache?.hits || 0); if (hx) sum.hits += hx;
          const mx = d(a, b, o => o.cache?.misses || 0); if (mx) sum.misses += mx;
          const vo = d(a, b, o => o.dnssec?.ok || 0); if (vo) sum.valOk += vo;
          const vf = d(a, b, o => o.dnssec?.fail || 0); if (vf) sum.valFail += vf;
          for (const k of RTT_KEYS) { const x = d(a, b, o => o.rtt?.[k] || 0); if (x) rtt[k] += x; }
          const rq = d(a, b, o => o.requests || 0);
          if (rq !== null) add(t, 'qps', rq / dt);
        }
        const sa = a.sys;
        const sb = b.sys;
        if (sa && sb) {
          const tot = d(sa, sb, o => o.cpu_total);
          const idle = d(sa, sb, o => o.cpu_idle);
          if (tot) add(t, 'cpu', Math.max(0, Math.min(100, (1 - idle / tot) * 100)));
          const nt = d(sa, sb, o => o.named_ticks);
          if (tot && nt !== null) add(t, 'named', Math.max(0, Math.min(100, (nt / tot) * 100)));
          const rx = d(sa, sb, o => o.rx); if (rx !== null) add(t, 'rx', (rx * 8) / dt);
          const tx = d(sa, sb, o => o.tx); if (tx !== null) add(t, 'tx', (tx * 8) / dt);
        }
        if (sb?.mem_total) add(t, 'mem', (1 - sb.mem_avail / sb.mem_total) * 100);
        if (sb?.disk_total) add(t, 'disk', (1 - sb.disk_free / sb.disk_total) * 100);
        if (b.probe?.auth?.ok) add(t, 'auth', b.probe.auth.ms);
        if (b.probe?.ext?.ok) add(t, 'ext', b.probe.ext.ms);
      }
      const avg = l => (l && l.length ? l.reduce((x, y) => x + y, 0) / l.length : null);
      const series = [...buckets].sort((x, y) => x[0] - y[0]).map(([t, v]) => ({ t: new Date(t).toISOString(), ...Object.fromEntries(Object.entries(v).map(([k, l]) => [k, avg(l)])) }));
      const last = samples[samples.length - 1] || null;
      const sys = last?.sys || null;
      // Platte: Vorhersage aus dem Trend (lineare Regression über alle Werte). Erst ab einem Tag Verlauf –
      // ein einmaliger Sprung (z. B. Filterlisten heruntergeladen, Update) würde sonst hochgerechnet.
      // Gezeigt wird sie nur, wenn die Platte in absehbarer Zeit (unter 60 Tagen) voll wäre.
      let diskDays = null;
      const pts = samples.filter(x => x.sys?.disk_total).map(x => [Date.parse(x.at) / 86400000, x.sys.disk_total - x.sys.disk_free]);
      if (sys?.disk_total && pts.length >= 12 && pts[pts.length - 1][0] - pts[0][0] >= 1) {
        const mx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
        const my = pts.reduce((a, p) => a + p[1], 0) / pts.length;
        const sxx = pts.reduce((a, p) => a + (p[0] - mx) ** 2, 0);
        const grow = sxx ? pts.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0) / sxx : 0; // Byte je Tag
        if (grow > 1e6 && sys.disk_free / grow < 60) diskDays = sys.disk_free / grow;
      }
      const probes = samples.map(x => x.probe).filter(Boolean);
      const pStat = k => { const l = probes.map(p => p[k]).filter(Boolean); const ok = l.filter(p => p.ok); return l.length ? { avg: avg(ok.map(p => p.ms)), last: l[l.length - 1], fail: l.length - ok.length, n: l.length } : null; };
      const st = stateOf(row);
      out.push({
        id: row.id, name: row.name, role: row.role, url: row.url, primary_id: row.primary_id ?? null,
        running: st.status?.running ?? null, error: st.error || '', statusAt: st.statusAt || null, agent: st.agent || null, bind: st.status?.bind || '',
        boot: last?.boot || null, zones: (st.status?.zones || []).length, querylog: st.status?.querylog_active ?? null,
        sys: sys ? { cpus: sys.ncpu, load: sys.load || null, memTotal: sys.mem_total, memAvail: sys.mem_avail, namedRss: sys.named_rss ?? null, diskTotal: sys.disk_total, diskFree: sys.disk_free, sizes: sys.sizes || {}, diskDays } : null,
        totals: sum, rtt, probe: { auth: pStat('auth'), ext: pStat('ext') }, series, samples: samples.length
      });
    }
    return { hours: h, from: new Date(fromMs).toISOString(), to: until, bucketMs, servers: out };
  }

  // Raten aus Zählerständen: je Zeitabschnitt Anfragen, NXDOMAIN …; Neustart (Zähler kleiner) = ab 0
  function stats(serverId, span = 24) {
    const row = rowOf(serverId);
    const now = Date.now();
    const toMs = typeof span === 'object' && span?.to ? Math.min(now, Date.parse(span.to)) : now;
    const fromMs = typeof span === 'object' && span?.from ? Math.max(Date.parse(span.from), now - STATS_KEEP_DAYS * 86400000) : toMs - Math.min(Math.max(Number(span) || 24, 1), STATS_KEEP_DAYS * 24) * 3600000;
    const h = Math.max(0.25, (toMs - fromMs) / 3600000);
    const since = new Date(fromMs - STATS_EVERY).toISOString();
    const samples = db.prepare('SELECT at, data FROM dns_stats WHERE server_id = ? AND at >= ? AND at <= ? ORDER BY at').all(row.id, since, new Date(toMs).toISOString()).map(s => ({ at: s.at, ...json(s.data, {}) }));
    const bucketMs = h <= 6 ? 5 * 60000 : h <= 24 ? 3600000 / 4 : h <= 72 ? 3600000 : 6 * 3600000;
    const keys = ['requests', 'success', 'nxdomain', 'servfail', 'refused', 'recursion'];
    const buckets = new Map();
    const totals = Object.fromEntries(keys.map(k => [k, 0]));
    const qtypes = {};
    const zoneQ = {};
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1];
      const b = samples[i];
      const restarted = a.boot !== b.boot || (b.requests ?? 0) < (a.requests ?? 0);
      const t = Math.floor(new Date(b.at).getTime() / bucketMs) * bucketMs;
      if (!buckets.has(t)) buckets.set(t, Object.fromEntries(keys.map(k => [k, 0])));
      const bk = buckets.get(t);
      for (const k of keys) { const d = restarted ? (b[k] || 0) : (b[k] || 0) - (a[k] || 0); if (d > 0) { bk[k] += d; totals[k] += d; } }
      for (const [k, v] of Object.entries(b.qtypes || {})) { const d = restarted ? v : v - (a.qtypes?.[k] || 0); if (d > 0) qtypes[k] = (qtypes[k] || 0) + d; }
      for (const [k, v] of Object.entries(b.zones || {})) { const d = restarted ? v : v - (a.zones?.[k] || 0); if (d > 0) zoneQ[k] = (zoneQ[k] || 0) + d; }
    }
    const last = samples[samples.length - 1];
    return {
      hours: h, to: new Date(toMs).toISOString(), bucketMs, since: samples[0]?.at || null, samples: samples.length,
      series: [...buckets].sort((x, y) => x[0] - y[0]).map(([t, v]) => ({ t: new Date(t).toISOString(), ...v })),
      totals, qtypes, zones: zoneQ, boot: last?.boot || null, counters: last ? Object.fromEntries(keys.map(k => [k, last[k] || 0])) : null
    };
  }

  // ---------- Sicherung ----------

  const dirOf = id => path.join(backupRoot, String(Number(id)));
  const safeFile = (id, file) => {
    const f = path.basename(String(file || ''));
    if (!/^[\w.-]+\.tar\.gz$/.test(f)) fail(T('Ungültiger Dateiname'));
    const p = path.join(dirOf(id), f);
    if (!fs.existsSync(p)) fail(T('Sicherung nicht gefunden'));
    return p;
  };
  function backups(id) {
    rowOf(id);
    const dir = dirOf(id);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(f => f.endsWith('.tar.gz')).map(f => {
      const st = fs.statSync(path.join(dir, f));
      return { file: f, size: st.size, at: st.mtime.toISOString(), auto: f.includes('-auto-'), before: f.includes('-vorher-') };
    }).sort((a, b) => b.at.localeCompare(a.at));
  }

  async function backupNow(id, kind = 'manuell') {
    const row = rowOf(id);
    let r;
    try { r = await rawRequest(connOf(row), 'GET', '/api/backup', undefined, { timeout: 180000, maxBytes: 500 << 20 }); } catch (err) { userErr(err); }
    if (r.status !== 200) { const e = json(r.body.toString('utf8'), {}); fail(T(e.error || `HTTP ${r.status}`)); }
    const dir = dirOf(row.id);
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const file = `${(stateOf(row).hostname || row.name).replace(/[^\w-]+/g, '_')}-${kind}-${stamp}.tar.gz`;
    fs.writeFileSync(path.join(dir, file), r.body, { mode: 0o600 });
    // ältere automatische Sicherungen über der Anzahl entfernen (manuelle und „vorher“ bleiben)
    const autos = backups(row.id).filter(b => b.auto);
    for (const b of autos.slice(row.backup_keep)) fs.rmSync(path.join(dir, b.file), { force: true });
    setState(row.id, { lastBackup: { at: nowIso(), file, size: r.body.length, kind } });
    if (kind !== 'auto') note('DNS gesichert', `${row.name}: ${file}`);
    onChange();
    return { file, size: r.body.length };
  }

  const backupPath = (id, file) => safeFile(id, file);
  function removeBackup(id, file) { fs.rmSync(safeFile(id, file), { force: true }); return { ok: true }; }

  async function restore(id, { file = null, data = null } = {}) {
    const row = rowOf(id);
    const buf = data || fs.readFileSync(safeFile(id, file));
    if (buf.length < 100 || buf[0] !== 0x1f || buf[1] !== 0x8b) fail(T('Keine gültige Sicherung (.tar.gz)'));
    // vorher den aktuellen Stand sichern – zusätzlich zur Sicherung im Agenten
    let before = null;
    try { before = (await backupNow(row.id, 'vorher')).file; } catch (err) { logger.warn?.('DNS: Sicherung vor dem Wiederherstellen fehlgeschlagen', err.message); }
    let r;
    try { r = await agent(row, 'POST', '/api/restore', buf, { timeout: 300000 }); } catch (err) { fail(T('Wiederherstellen fehlgeschlagen: {0}', raw(err.message))); }
    note('DNS wiederhergestellt', `${row.name}: ${file || 'hochgeladene Datei'}`);
    await refresh(row.id).catch(() => {});
    return { ...r, before };
  }

  // ---------- Agent aktualisieren ----------

  const updating = new Map(); // Server → Update läuft gerade (Knopf oder automatisch)
  async function updateAgent(id) {
    const row = rowOf(id);
    if (updating.get(row.id)) fail(T('Für {0} läuft schon ein Update', raw(row.name)));
    updating.set(row.id, true);
    onChange();
    try { return await doUpdateAgent(row); } finally { updating.delete(row.id); onChange(); }
  }
  async function doUpdateAgent(row) {
    const { src, version } = bundledAgent();
    if (!src) fail(T('Agent-Datei fehlt im Leitstand'));
    let r;
    try { r = await agent(row, 'POST', '/api/agent-update', src, { timeout: 30000, ctype: 'text/x-python' }); } catch (err) {
      if (err.status === 404) fail(T('Dieser Agent kann sich noch nicht selbst aktualisieren – einmalig auf dem Proxmox-Host „bash ns-update.sh“ ausführen (Anleitung unter Einrichtung)'));
      userErr(err);
    }
    // warten, bis der neue Agent antwortet
    for (let i = 0; i < 20; i++) {
      await new Promise(res => setTimeout(res, 1000));
      try {
        const h = await call({ url: row.url, fingerprint: row.fingerprint }, 'GET', '/api/health', undefined, { timeout: 3000 });
        if (h.agent === version) { await refresh(row.id).catch(() => {}); note('DNS-Agent aktualisiert', `${row.name}: ${r.from} → ${version}`); return { from: r.from, to: version }; }
      } catch { /* startet noch */ }
    }
    fail(T('Agent antwortet nach dem Update nicht – im Container „systemctl status leitstand-dns-agent“ prüfen'));
  }

  // Dateien für Proxmox (Installation/Update) zum Herunterladen
  const DEPLOY_FILES = ['ns-install.sh', 'ns-setup.sh', 'ns-agent.py', 'ns-update.sh', 'README.md', 'ANLEITUNG.md', 'GUIDE.en.md'];
  const INSTALL_FILES = ['ns-install.sh', 'ns-setup.sh', 'ns-agent.py', 'ns-update.sh', 'ANLEITUNG.md'];

  // Installation direkt aus dem Leitstand: zeitlich begrenzter Link, über den der Proxmox-Host die Dateien lädt
  // (ohne Anmeldung, nur mit dem Code) und sich nach der Installation selbst einträgt.
  const LINK_TTL = 60 * 60 * 1000;
  const links = new Map();
  function createInstallLink() {
    for (const [c, l] of links) if (l.exp < Date.now()) links.delete(c);
    const code = crypto.randomBytes(18).toString('base64url');
    links.set(code, { exp: Date.now() + LINK_TTL, registered: [] });
    return { code, expires: new Date(Date.now() + LINK_TTL).toISOString() };
  }
  const linkOf = code => { const l = links.get(String(code || '')); return l && l.exp > Date.now() ? l : null; };
  const sha256 = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  function installScript(code, base) {
    if (!linkOf(code)) return null;
    const url = `${base}/dns-install/${code}`;
    const sums = INSTALL_FILES.map(f => `${sha256(path.join(DEPLOY_DIR, f))} ${f}`).join('\n');
    return `#!/usr/bin/env bash
# Leitstand DNS – Installationsdateien vom Leitstand laden und Installation starten (auf dem Proxmox-Host).
#   bash <(curl -fsSLk '${url}/get.sh') --role primary …
# Der Link gilt eine Stunde. Alle Dateien werden per SHA-256 geprüft.
set -euo pipefail
BASE='${url}'
DIR="\${LS_DIR:-/root/leitstand-dns}"
[[ $EUID -eq 0 ]] || { echo "Bitte als root auf dem Proxmox-Host ausführen" >&2; exit 1; }
command -v pct >/dev/null || { echo "pct nicht gefunden – bitte auf dem Proxmox-Host ausführen (Weboberfläche › Knoten › Shell)" >&2; exit 1; }
command -v curl >/dev/null || { echo "curl fehlt: apt install curl" >&2; exit 1; }
mkdir -p "$DIR"
cd "$DIR"
echo "▸ Dateien vom Leitstand laden nach $DIR …"
while read -r sum f; do
  curl -fsSk "$BASE/$f" -o "$f.neu" || { echo "Download von $f fehlgeschlagen – Link abgelaufen? Im Leitstand neu erzeugen." >&2; exit 1; }
  echo "$sum  $f.neu" | sha256sum -c --quiet - || { rm -f "$f.neu"; echo "Prüfsumme von $f stimmt nicht – abgebrochen" >&2; exit 1; }
  mv "$f.neu" "$f"
done <<'SUMS'
${sums}
SUMS
chmod +x ns-install.sh ns-setup.sh ns-update.sh
echo "▸ Dateien geprüft: $(ls -1 | tr '\n' ' ')"
if [[ $# -eq 0 ]]; then
  echo "Weiter mit: cd $DIR && bash ns-install.sh --role primary"
  exit 0
fi
# Agent in bestehenden Containern aktualisieren: … get.sh) --update [CTID …]
if [[ "$1" == "--update" ]]; then shift; exec bash ns-update.sh "$@"; fi
if [[ -t 0 ]]; then exec bash ns-install.sh "$@"; else exec bash ns-install.sh "$@" </dev/tty; fi
`;
  }
  function installFile(code, name) {
    if (!linkOf(code) || !INSTALL_FILES.includes(name)) return null;
    return path.join(DEPLOY_DIR, name);
  }
  // Vom Installationsskript: Agent eintragen (oder bei Neuinstallation Token/Zertifikat aktualisieren)
  async function installRegister(code, body) {
    const l = linkOf(code);
    if (!l) fail(T('Link abgelaufen – im Leitstand neu erzeugen'));
    if (l.registered.length >= 4) fail(T('Über diesen Link wurden schon genug Server eingetragen'));
    const url = String(body.agent_url || '').trim().replace(/\/+$/, '');
    const conn = { url, token: String(body.agent_token || ''), fingerprint: String(body.agent_cert_sha256 || '') };
    if (!conn.token || !conn.fingerprint) fail(T('Zugangsdaten unvollständig'));
    const ex = db.prepare('SELECT * FROM dns_servers WHERE url = ?').get(url);
    let sv;
    if (ex) sv = await update(ex.id, conn);
    else sv = await create({ ...conn, name: String(body.hostname || '') });
    l.registered.push(sv.id);
    note('DNS-Server über die Installation eingetragen', `${sv.name} (${sv.role})`);
    return { ok: true, id: sv.id, message: ex ? `${sv.name}: Token und Zertifikat im Leitstand aktualisiert` : `${sv.name} (${sv.role}) im Leitstand eingetragen` };
  }
  function deployFile(name) {
    if (!DEPLOY_FILES.includes(name)) fail(T('Datei nicht gefunden'));
    const p = path.join(DEPLOY_DIR, name);
    if (!fs.existsSync(p)) fail(T('Datei nicht gefunden'));
    return p;
  }

  // ---------- Automatik: sofort übertragen, Statistik, Sicherungen ----------

  let autoTimer = null;
  let autoRunning = false;
  // Zonen, die sofort übertragen werden: Einstellung der Zone, sonst die des Servers
  const autoZones = sv => new Set(db.prepare('SELECT name, auto FROM dns_zones WHERE server_id = ?').all(sv.id)
    .filter(z => (z.auto === null ? !!sv.auto : !!z.auto)).map(z => z.name));
  const anyAuto = () => db.prepare("SELECT 1 FROM dns_servers s WHERE s.role = 'primary' AND (s.auto = 1 OR EXISTS (SELECT 1 FROM dns_zones z WHERE z.server_id = s.id AND z.auto = 1))").get();
  function scheduleAuto() {
    if (!anyAuto()) return;
    clearTimeout(autoTimer);
    autoTimer = setTimeout(runAuto, AUTO_DELAY);
  }
  // Nach Änderungen im Plan: offene Abweichungen neu zählen (Marke am DNS-Reiter), ohne zu übertragen
  let recountTimer = null;
  const RECOUNT_DELAY = 1500;
  async function recount() {
    const sig = () => JSON.stringify(primaries().map(sv => { const st = stateOf(sv); const e = addrStates.get(sv.id); return [sv.id, st.open, st.issues, st.checkError, e ? [...e.map.entries()] : null, e?.names ? [...e.names.entries()] : null]; }));
    const before = sig();
    for (const sv of primaries()) await computeDiff(sv).catch(() => {});
    if (sig() !== before) onChange();
  }
  function afterWrite() {
    scheduleAuto();
    if (!primaries().length) return;
    clearTimeout(recountTimer);
    recountTimer = setTimeout(() => { recount().catch(() => {}); }, RECOUNT_DELAY);
    recountTimer.unref?.();
  }
  async function runAuto() {
    if (autoRunning) { scheduleAuto(); return; }
    autoRunning = true;
    try {
      for (const sv of db.prepare("SELECT * FROM dns_servers WHERE role = 'primary'").all()) {
        const zones = autoZones(sv);
        if (!zones.size) continue;
        try {
          const r = await push(sv.id, sv.auto && zones.size === db.prepare('SELECT COUNT(*) AS n FROM dns_zones WHERE server_id = ?').get(sv.id).n ? 'all' : { zones }, { auto: true });
          setState(sv.id, { autoState: { at: nowIso(), ok: !r.errors?.length, applied: r.applied, error: r.errors?.join('; ') || '' } });
        } catch (err) { setState(sv.id, { autoState: { at: nowIso(), ok: false, applied: 0, error: err.msg ?? err.message } }); }
      }
      onChange();
    } finally { autoRunning = false; }
  }

  let lastStats = 0;
  let lastRecount = 0;
  let lastProxy = 0;
  let lastAutoUpd = Date.now() - 8 * 60000; // erster Versuch etwa zwei Minuten nach dem Start
  let ticking = false;
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      if (Date.now() - lastStats >= STATS_EVERY - 5000) { lastStats = Date.now(); await sampleStats(); }
      if (Date.now() - lastRecount >= 10 * 60000) { lastRecount = Date.now(); await recount(); }
      if (Date.now() - lastAutoUpd >= 10 * 60000) { lastAutoUpd = Date.now(); await autoUpdateAgents(); }
      if (Date.now() - lastProxy >= 5 * 60000) { lastProxy = Date.now(); await proxyAuto().catch(err => logger.warn?.('DNS: Proxy-Namen:', err.message)); }
      for (const row of db.prepare('SELECT * FROM dns_servers WHERE backup_every > 0').all()) {
        const last = stateOf(row).lastAuto ? new Date(stateOf(row).lastAuto).getTime() : 0;
        if (Date.now() - last < row.backup_every * 3600000) continue;
        try { await backupNow(row.id, 'auto'); } catch (err) { setState(row.id, { backupError: err.msg ?? err.message }); }
        setState(row.id, { lastAuto: nowIso() });
      }
    } catch (err) { logger.warn?.('DNS:', err.message); } finally { ticking = false; }
  }
  function start() {
    // nach dem Start: Status holen und einmal vergleichen (Zustand je Adresse, offene Abweichungen)
    setTimeout(() => { refreshAll().then(() => { lastRecount = Date.now(); return recount(); }).catch(() => {}); tick(); }, 5000).unref?.();
    setInterval(tick, TICK).unref?.();
  }

  // Für die Übersicht des Netzplans: Server, Zonen, freie Einträge, Agent-Version
  // ---------- Namensauflösung für die Spalte „Reverse-DNS“ (Prüfen/Scannen im Netzplan) ----------
  // system = DNS-Server des Leitstand-Containers, leitstand = eigene DNS-Server (ns1/ns2), custom = eingetragene IPs
  // Agents automatisch aktualisieren (Standard: an) – nach einem Leitstand-Update holt der Leitstand die Agents nach
  const agentAuto = () => db.prepare("SELECT value FROM ipam_settings WHERE key = 'dns_agent_auto'").get()?.value !== '0';
  function setAgentAuto(on) {
    db.prepare("INSERT INTO ipam_settings (key, value) VALUES ('dns_agent_auto', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(on ? '1' : '0');
    note(on ? 'DNS: Agents automatisch aktualisieren an' : 'DNS: Agents automatisch aktualisieren aus', '');
    return { auto: agentAuto() };
  }
  // je Server höchstens alle 6 Stunden versuchen; Secondaries zuerst, damit die Auflösung über ns1 weiterläuft
  async function autoUpdateAgents() {
    if (!agentAuto()) return;
    const latest = bundledAgent().version;
    if (!latest) return;
    const rows = db.prepare("SELECT * FROM dns_servers ORDER BY CASE role WHEN 'secondary' THEN 0 ELSE 1 END, id").all();
    for (const row of rows) {
      const st = stateOf(row);
      if (!st.agent || st.error || st.agent.startsWith('1.0') || cmpVersion(st.agent, latest) >= 0) continue;
      const last = st.autoUpdate?.at ? Date.parse(st.autoUpdate.at) : 0;
      if (st.autoUpdate?.to === latest && Date.now() - last < 6 * 3600000) continue;
      try {
        const r = await updateAgent(row.id);
        setState(row.id, { autoUpdate: { at: nowIso(), ok: true, from: r.from, to: latest } });
      } catch (err) {
        setState(row.id, { autoUpdate: { at: nowIso(), ok: false, from: st.agent, to: latest, error: err.msg ?? err.message } });
        logger.warn?.(`DNS: Agent-Update ${row.name}:`, err.msg ?? err.message);
      }
    }
  }
  function getResolver() {
    const row = db.prepare("SELECT value FROM ipam_settings WHERE key = 'resolver'").get();
    const r = json(row?.value, {}) || {};
    const mode = ['system', 'leitstand', 'custom'].includes(r.mode) ? r.mode : 'system';
    return { mode, servers: Array.isArray(r.servers) ? r.servers : [], effective: resolverServers({ mode, servers: r.servers || [] }) };
  }
  function ownServerIps() {
    const ips = [];
    for (const s of db.prepare("SELECT * FROM dns_servers ORDER BY CASE role WHEN 'primary' THEN 0 ELSE 1 END, id").all()) {
      let ip = '';
      try { ip = new URL(s.url).hostname.replace(/^\[|\]$/g, ''); } catch { /* egal */ }
      if (ip && parseAddr(ip) && !ips.includes(ip)) ips.push(ip);
    }
    return ips;
  }
  function resolverServers(r = null) {
    const cfg = r || getResolver();
    if (cfg.mode === 'leitstand') return ownServerIps();
    if (cfg.mode === 'custom') return (cfg.servers || []).filter(Boolean);
    return [];
  }
  function setResolver(body) {
    const mode = ['system', 'leitstand', 'custom'].includes(body.mode) ? body.mode : fail(T('Unbekannte Auswahl'));
    // IP oder IP:Port bzw. [IPv6]:Port
    const ipPort = x => { const m = /^\[([^\]]+)\]:(\d+)$/.exec(x) || /^([\d.]+):(\d+)$/.exec(x); return m ? parseAddr(m[1]) && Number(m[2]) > 0 && Number(m[2]) < 65536 : !!parseAddr(x); };
    const servers = D.aliasList(body.servers).map(x => { if (!ipPort(x)) fail(T('„{0}“ ist keine IP-Adresse', raw(x))); return x; });
    if (mode === 'custom' && !servers.length) fail(T('Mindestens einen DNS-Server angeben'));
    if (mode === 'leitstand' && !ownServerIps().length) fail(T('Noch kein eigener DNS-Server verbunden'));
    db.prepare("INSERT OR REPLACE INTO ipam_settings (key, value) VALUES ('resolver', ?)").run(JSON.stringify({ mode, servers }));
    note('Namensauflösung geändert', mode === 'custom' ? servers.join(', ') : mode);
    // alte Ergebnisse galten für den vorigen DNS-Server: neu prüfen (im Hintergrund)
    recheckForward(null).then(n => { if (n) onChange(); }).catch(err => logger.warn?.('DNS-Vorwärtsprüfung:', err.message));
    onChange();
    return getResolver();
  }

  // Name einer Adresse, wie der Plan ihn bildet (für die Vorwärtsprüfung beim „Prüfen“)
  function fqdnResolver() {
    const resolve = domainResolver(new Set(db.prepare('SELECT id FROM spaces').all().map(s => s.id)));
    const zones = db.prepare('SELECT name FROM dns_zones WHERE present = 1').all().map(z => z.name);
    return a => (a.hostname ? D.fqdnOf(a.hostname, resolve(a).domain, zones).fqdn || null : null);
  }

  // Zustand je Adresse aus dem letzten Abgleich aller Primaries
  function addrStateMap() {
    const out = {};
    let at = null;
    const names = {};
    for (const { at: a, map, names: nm } of addrStates.values()) {
      for (const [id, s] of map) out[id] = s;
      for (const [id, l] of nm || []) names[id] = [...(names[id] || []), ...l];
      if (!at || a < at) at = a;
    }
    return { states: out, names, at };
  }

  // Mandanten ohne Infrastruktur-Rechte sehen von den Servern nur das Nötigste (Name, Rolle, Erreichbarkeit)
  const slimServer = s => ({ id: s.id, name: s.name, role: s.role, primary_id: s.primary_id, auto: s.auto, error: s.error ? T('nicht erreichbar') : '', status: s.status ? { ok: true } : null, open: null, openZones: s.openZones, slim: true });
  function dump(view = null) {
    const zones = db.prepare('SELECT * FROM dns_zones ORDER BY name').all().filter(z => zoneOk(view, z.name));
    const zoneIds = new Set(zones.map(z => z.id));
    return {
      // Server des Mandanten ganz, fremde nur schlank und nur, wenn eine sichtbare Zone darauf liegt
      servers: view ? list().filter(sv => view.server(sv) || zones.some(z => z.server_id === sv.id)).map(sv => (view.server(sv) ? sv : slimServer(sv))) : list(),
      zones: zones.map(publicZone),
      records: db.prepare('SELECT * FROM dns_records ORDER BY zone_id, name, type').all().filter(r => zoneIds.has(r.zone_id)),
      agentLatest: bundledAgent().version, agentAuto: agentAuto(),
      open: db.prepare("SELECT state FROM dns_servers WHERE role = 'primary'").all().reduce((n, r) => {
        const st = json(r.state, {});
        return n + (view ? Object.entries(st.openZones || {}).filter(([z]) => zoneOk(view, z)).reduce((x, [, c]) => x + c, 0) : st.open || 0);
      }, 0)
    };
  }

  return {
    list, dump, setAgentAuto, dnsTool, toolServers, proxyOverview, putProxyCfg, proxyCreate, addrStateMap, fqdnResolver, getResolver, setResolver, resolverServers, test, checkConf, create, update, remove, refresh, overview, getSettings, putSettings,
    createZone, createZones, updateZone, zoneUsage, removeZone, createRecord, updateRecord, removeRecords,
    planView, diff, push, pushAddresses, ignore, queries, pull, importAnalyze, importApply, suggest, stats, backups, backupNow, backupPath, removeBackup, restore,
    updateAgent, deployFile, createInstallLink, installScript, installFile, installRegister, afterWrite, start, sampleStats, dashboard,
    serverOf: id => rowOf(id), zoneOf: id => zoneRow(id), recordOf: id => recRow(id), guessTenant,
    zoneTenant: name => db.prepare('SELECT tenant_id FROM dns_zones WHERE name = ? ORDER BY tenant_id IS NULL LIMIT 1').get(String(name))?.tenant_id ?? null
  };
}
