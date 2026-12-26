// Netzplan (IPAM) – eigenständiges Modul.
// Eigene Datenbank (DATA_DIR/ipam.db) und eigener Express-Router. Leitstand bindet es mit
//   app.use('/api/ipam', <Anmeldung>, createIpamModule({ dataDir }).router)
// ein; Anmeldung und Oberfläche stellt der Gastgeber. Abhängigkeit: public/ipcore.js (IP-Rechnung).
import express from 'express';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createStore } from './store.js';
import { createJournal } from './journal.js';
import { createTemplates } from './templates.js';
import { createChecks } from './checks.js';
import { createRegistry, REGISTRY_SCHEMA, REGISTRY_TABLES } from './registry.js';
import { createSync } from './sync/index.js';
import { createDhcp, DHCP_SCHEMA } from './dhcp/index.js';
import { createDns, DNS_SCHEMA, DNS_COLUMNS } from './dns/index.js';
import { createDevices, DEVICE_SCHEMA, DEVICE_COLUMNS } from './devices.js';
import { createProbes } from './probes/index.js';
import { createGeo } from './geo.js';
import { createDiagrams } from './diagrams.js';
import { createRacks } from './racks.js';
import { createDevmon, DEVMON_CONFIG_TABLES } from './devmon.js';
import { translate, langOf, T } from './i18n.js';
import { createAccess, AccessError, FULL_ACCESS } from './access.js';
import { parseCidr, parseAddr } from '../../public/ipcore.js';
import { reverseZoneOfNet, zoneFor } from '../../public/ipam/dnsname.js';

// Container-Image der Probe (Docker-Befehl im Einrichtungsdialog); eigene Registry über PROBE_IMAGE
const PROBE_IMAGE = process.env.PROBE_IMAGE || 'ghcr.io/blugger77/leitstand-probe:latest';

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  -- skey/ekey = erste/letzte Adresse als 32 Hex-Stellen (sortier- und vergleichbar)
  CREATE TABLE IF NOT EXISTS spaces (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    sort        INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS nets (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id    INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    family      INTEGER NOT NULL,
    network     TEXT NOT NULL,
    prefix      INTEGER NOT NULL,
    skey        TEXT NOT NULL,
    ekey        TEXT NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'free',
    vlan_id     INTEGER,
    vlan_name   TEXT NOT NULL DEFAULT '',
    location    TEXT NOT NULL DEFAULT '',
    gateway     TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL DEFAULT '',
    UNIQUE (space_id, family, skey, prefix)
  );
  CREATE INDEX IF NOT EXISTS nets_range ON nets (space_id, family, skey);

  CREATE TABLE IF NOT EXISTS addresses (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id    INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    family      INTEGER NOT NULL,
    address     TEXT NOT NULL,
    skey        TEXT NOT NULL,
    hostname    TEXT NOT NULL DEFAULT '',
    mac         TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'used',
    updated_at  TEXT NOT NULL DEFAULT '',
    UNIQUE (space_id, family, skey)
  );

  -- Vorlagen: Zielnetz -> Vorlagen-Netz, mit den Variablenwerten dieses Zielnetzes
  CREATE TABLE IF NOT EXISTS tpl_links (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    net_id  INTEGER NOT NULL UNIQUE REFERENCES nets(id) ON DELETE CASCADE,
    tpl_id  INTEGER NOT NULL REFERENCES nets(id) ON DELETE CASCADE,
    vars    TEXT NOT NULL DEFAULT '{}'
  );

  CREATE TABLE IF NOT EXISTS log (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    at      TEXT NOT NULL,
    action  TEXT NOT NULL,
    detail  TEXT NOT NULL DEFAULT ''
  );

  -- Import-Profile: gespeicherte Zuordnung je Quelle (z. B. „Micetro Networks“), erkannt über die Spaltenköpfe
  CREATE TABLE IF NOT EXISTS import_profiles (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL UNIQUE,
    kind        TEXT NOT NULL DEFAULT 'nets',
    headers     TEXT NOT NULL DEFAULT '[]',
    mapping     TEXT NOT NULL DEFAULT '{}',
    updated_at  TEXT NOT NULL DEFAULT ''
  );
`;

// Spalten, die nach der ersten Version dazugekommen sind
const COLUMNS = {
  spaces: { split_private: 'INTEGER NOT NULL DEFAULT 0', is_template: 'INTEGER NOT NULL DEFAULT 0', vlan_group_id: 'INTEGER', asn_id: 'INTEGER', ad_site_id: 'INTEGER', location_id: 'INTEGER', vrf_id: 'INTEGER', tenant_id: 'INTEGER' },
  tenants: { autark: 'INTEGER NOT NULL DEFAULT 0' },
  vlan_groups: { tenant_id: 'INTEGER' }, vlans: { tenant_id: 'INTEGER' }, ad_sites: { tenant_id: 'INTEGER' }, locations: { tenant_id: 'INTEGER', timezone: "TEXT NOT NULL DEFAULT ''", dev_match: "TEXT NOT NULL DEFAULT ''" }, vrfs: { tenant_id: 'INTEGER' },
  zones: { tenant_id: 'INTEGER' }, custom_fields: { tenant_id: 'INTEGER', visible: 'INTEGER NOT NULL DEFAULT 1' },
  nets: { tpl_link: 'INTEGER', tpl_src: 'INTEGER', vlan_tpl: "TEXT NOT NULL DEFAULT ''", vlan_group_id: 'INTEGER', asn_id: 'INTEGER', ad_site_id: 'INTEGER',
    location_id: 'INTEGER', loc_mode: "TEXT NOT NULL DEFAULT ''", vrf_id: 'INTEGER', custom: "TEXT NOT NULL DEFAULT '{}'", origin_id: 'INTEGER',
    edges_usable: 'INTEGER NOT NULL DEFAULT 0', zone_id: 'INTEGER', tenant_id: 'INTEGER', field_src: "TEXT NOT NULL DEFAULT '{}'" },
  asns: { stages: "TEXT NOT NULL DEFAULT ''", tenant_id: 'INTEGER', plan_x: 'REAL', plan_y: 'REAL' },
  tpl_links: { names: 'TEXT' },
  asn_links: { proto: "TEXT NOT NULL DEFAULT ''", routes: "TEXT NOT NULL DEFAULT ''", policy_in: "TEXT NOT NULL DEFAULT ''", policy_out: "TEXT NOT NULL DEFAULT ''" },
  log: { user: "TEXT NOT NULL DEFAULT ''" },
  dhcp_scopes: { grp: "TEXT NOT NULL DEFAULT ''" },
  dhcp_usage: { max_res: 'INTEGER NOT NULL DEFAULT 0' },
  dhcp_current: { res: 'INTEGER NOT NULL DEFAULT 0' },
  addresses: {
    tpl_link: 'INTEGER', tpl_src: 'INTEGER',
    ping_ok: 'INTEGER', ping_ms: 'REAL', ping_at: 'TEXT', dns_name: 'TEXT', dns_at: 'TEXT',
    location_id: 'INTEGER', loc_mode: "TEXT NOT NULL DEFAULT ''", custom: "TEXT NOT NULL DEFAULT '{}'", origin_id: 'INTEGER', field_src: "TEXT NOT NULL DEFAULT '{}'",
    web_proto: "TEXT NOT NULL DEFAULT ''", web_port: 'INTEGER', dhcp_res: 'INTEGER NOT NULL DEFAULT 0'
  }
};

for (const [t, cols] of Object.entries(DNS_COLUMNS)) COLUMNS[t] = { ...COLUMNS[t], ...cols };
for (const [t, cols] of Object.entries(DEVICE_COLUMNS)) COLUMNS[t] = { ...COLUMNS[t], ...cols };

function migrate(db) {
  // Ältere Datenbanken: AS-Nummer war eindeutig – jetzt darf sie mehrfach vorkommen (Tabelle neu aufbauen)
  const asnSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'asns'").get()?.sql || '';
  if (/asn\s+INTEGER\s+NOT\s+NULL\s+UNIQUE/i.test(asnSql)) {
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec(`BEGIN;
      CREATE TABLE asns_new (id INTEGER PRIMARY KEY AUTOINCREMENT, asn INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active', updated_at TEXT NOT NULL DEFAULT '');
      INSERT INTO asns_new (id, asn, name, description, status, updated_at) SELECT id, asn, name, description, status, updated_at FROM asns;
      DROP TABLE asns;
      ALTER TABLE asns_new RENAME TO asns;
      COMMIT;`);
    db.exec('PRAGMA foreign_keys = ON');
  }
  for (const [table, cols] of Object.entries(COLUMNS)) {
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
    for (const [col, def] of Object.entries(cols)) if (!have.has(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  }
  // VLANs übernehmen den Mandanten ihrer Gruppe
  db.exec('UPDATE vlans SET tenant_id = (SELECT g.tenant_id FROM vlan_groups g WHERE g.id = vlans.group_id) WHERE tenant_id IS NULL AND group_id IS NOT NULL');
  // Mehrfach-Standorte gelöschter Netze/Adressen mit entfernen (läuft im selben Journal-Eintrag)
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS loc_links_net_gone AFTER DELETE ON nets BEGIN DELETE FROM loc_links WHERE kind = 'net' AND ref_id = OLD.id; END;
    CREATE TRIGGER IF NOT EXISTS loc_links_addr_gone AFTER DELETE ON addresses BEGIN DELETE FROM loc_links WHERE kind = 'addr' AND ref_id = OLD.id; END;
  `);
}

// Vom Gastgeber (Leitstand) bereitgestellt:
//   secrets: { encrypt(value) -> text, decrypt(text) -> value }  – für Zugangsdaten der Integrationen
//   http:    { requestJson(url, options) }                         – HTTP-Client (inkl. selbst signierter Zertifikate)
//   access:  req -> { user, superuser, global, tenants }             – Rechte des Benutzers (siehe access.js)
export function createIpamModule({ dataDir, logger = console, secrets, http, access = () => FULL_ACCESS, macVendor = null, accounting = null }) {
  const db = new DatabaseSync(path.join(dataDir, 'ipam.db'));
  db.exec(SCHEMA);
  db.exec(REGISTRY_SCHEMA);
  db.exec(DHCP_SCHEMA);
  db.exec(DNS_SCHEMA);
  db.exec(DEVICE_SCHEMA);
  migrate(db);
  const journal = createJournal(db, ['spaces', 'nets', 'addresses', 'tpl_links', ...REGISTRY_TABLES, 'dhcp_scopes', 'dns_records', 'devices']);
  const store = createStore(db, { onLog: (action, detail) => { journal.setLabel(`${action}: ${detail}`); accounting?.note(action, detail); }, user: () => journal.currentUser() });
  const templates = createTemplates(db, store);
  // Rückwärtsauflösung über die im Netzplan gewählten DNS-Server (dns wird weiter unten angelegt)
  const checks = createChecks(db, store, journal, () => dns.resolverServers(), () => dns.fqdnResolver());
  const registry = createRegistry(db, store);
  // Änderungszähler: die Oberfläche fragt ihn regelmäßig ab und lädt neu, wenn sich etwas getan hat
  // (eigene Änderungen, andere Benutzer, Abgleich im Hintergrund, DHCP-Übertragung)
  let version = Date.now();
  const bump = () => { version++; };
  const dhcp = createDhcp({ db, store, journal, secrets, http, logger, onChange: bump });
  const sync = createSync({
    db, store, journal, checks, secrets, http, logger,
    onFetched: (spaceId, sources) => {
      if (sources.includes('leases')) dhcp.updateUsage(spaceId);
      deviceUpkeep();
      // dynamisches DNS: neue Beobachtungen können die aktuelle Adresse eines Geräts ändern
      if (db.prepare('SELECT 1 FROM devices WHERE dynamic_dns = 1 LIMIT 1').get()) dns.afterWrite();
      bump();
    }
  });
  // Geräte: MACs erkennen, alte Adressen nach der Frist bereinigen (nach jedem Abruf und alle 5 Minuten)
  const devices = createDevices({ db, store, journal, logger });
  function deviceUpkeep() {
    try {
      const linked = devices.autoLink();
      const r = devices.cleanup();
      if (linked || r.freed) { bump(); dns.afterWrite(); }
    } catch (err) { logger.warn?.('Geräte:', err.message); }
  }
  setInterval(deviceUpkeep, 5 * 60 * 1000).unref?.();
  const dns = createDns({ db, store, journal, secrets, dataDir, logger, onChange: bump, recheckForward: ids => checks.recheckForward(ids) });
  checks.setProbeSink((spaceId, results, opts) => sync.recordProbe(spaceId, results, opts));
  sync.start();
  dhcp.start();
  dns.start();
  const acl = createAccess(db);
  const diagrams = createDiagrams({ db, acl, fail: store.internal.fail, T, AccessError });
  const racks = createRacks({ db, acl, fail: store.internal.fail, T, AccessError });
  const geo = createGeo({ fail: store.internal.fail, T, logger, isUserError: e => store.isUserError(e) });
  const probes = createProbes({ db, logger, accounting, acl, AccessError, fail: store.internal.fail, isUserError: e => store.isUserError(e), secrets });
  // Geräte-Monitoring: nutzt die Integrationen des Abgleichs (Zugangsdaten), die IPAM-Geräte und die Rack-Doku
  const devmon = createDevmon({ db, acl, sync, devices, journal, accounting, fail: store.internal.fail, T, AccessError, logger });
  // Health aus Geräte-Tests der Probes fließt in das Geräte-Monitoring
  devmon.setProbeHealth(acc => probes.deviceHealth(acc));
  devmon.setProbeSummary(acc => probes.deviceSummary(acc));
  // Rack-Doku: Live-Ports und Health je verknüpftem CMDB-Gerät
  racks.setLive(acc => {
    const live = devmon.liveByDevice(acc);
    for (const [id, hl] of devmon.healthByDevice(acc)) live.set(id, { online: null, ports: null, ...(live.get(id) || {}), health: hl });
    return live;
  });
  devmon.start();
  journal.setScoper(id => { const sc = acl.scopesOfBatch(id); accounting?.addScopes(sc); return sc; });
  // Rack-Doku, Pläne, Monitoring, Abgleich, Import-Profile in Rückgängig/Wiederholen und Zeitmaschine (Tabellen gibt es ab hier)
  journal.addTables(['racks', 'rack_items', 'diagrams', 'dns_zones', 'schedules', 'sync_ignores', 'import_profiles',
    'probe_areas', 'probe_groups', 'probe_tests', 'probe_packages', 'probe_package_tests', 'probe_profiles', 'probe_device_profiles', 'probe_thresholds', 'probe_mutes', 'probe_boards', 'probe_charts', 'probe_baselines']);
  journal.addTables(DEVMON_CONFIG_TABLES);
  journal.addTables(['probes', 'probe_settings', 'integrations'], { snapshot: false });
  const router = express.Router();

  // Rechte der Anfrage für das Journal (Prüfung je Aktion, Rückgängig/Verlauf je Benutzer)
  // Mandant oben in der Oberfläche (Cookie, gilt auch für Downloads und Links): beschränkt die Rechte der Anfrage auf diesen Mandanten
  const viewOf = req => { const m = /(?:^|;\s*)ipam_tenant=(\d+)/.exec(req.headers.cookie || ''); return m ? Number(m[1]) : null; };
  const realAccOf = req => req._ipamReal || (req._ipamReal = access(req) || { ...FULL_ACCESS, superuser: false, global: null });
  const accOf = req => req._ipamAcc || (req._ipamAcc = acl.effective(realAccOf(req), viewOf(req)));
  const ctxOf = req => {
    const acc = accOf(req);
    return {
      user: acc.user,
      check: scopes => acl.checkScopes(acc, scopes),
      allowed: scopes => scopes.every(k => acl.canWrite(acc, k)),
      readable: scopes => scopes.every(k => (k === 'su' ? !!(acc.superuser || acc.realSuper) : acl.readScope(acc, k.replace(/^A:/, ''))))
    };
  };
  const need = (req, key) => acl.need(accOf(req), key);
  const needRead = (req, key) => acl.needRead(accOf(req), key);
  const needSuper = req => { if (!realAccOf(req).superuser) throw new AccessError(T('Nur für Superuser')); };
  // Integrationen: Bereich des Zielbereichs, Verwaltung = Admin des Mandanten (bzw. global RW)
  const integrationScope = id => {
    const row = db.prepare('SELECT space_id FROM integrations WHERE id = ?').get(Number(id));
    return row ? acl.scopeOfSpace(row.space_id) : 'g';
  };
  const scheduleScopes = target => (target?.all ? ['su'] : (target?.net_ids || []).map(acl.scopeOfNet));

  const isUserError = err => store.isUserError(err) || journal.isUserError(err);
  // Fehler aus der Eingabeprüfung als 400 melden, alles andere als echten Fehler.
  // Schreibende Aufrufe laufen als eine Aktion, die sich rückgängig machen lässt.
  const handle = (fn, write) => (req, res) => {
    try {
      const result = journal.withContext(ctxOf(req), () => (write
        ? journal.run(null, () => {
          const r = fn(req);
          templates.afterWrite(journal.touchedSpaces()); // Vorlage geändert -> verknüpfte Netze angleichen
          return r;
        })
        : fn(req)));
      if (req.method !== 'GET') {
        // neue/geänderte Adresse mit der MAC eines Geräts: gleich zuordnen (Name vom Gerät)
        // automatische Aktion (System) – bleibt im Bereich des Geräts, also beim selben Mandanten
        try { devices.autoLink(); } catch (err) { logger.warn?.('Geräte:', err.message); }
        bump(); dhcp.afterWrite(); dns.afterWrite();
      }
      res.json(result ?? { ok: true });
    } catch (err) {
      if (err instanceof AccessError) return res.status(403).json({ error: translate(err.msg, langOf(req)) });
      if (isUserError(err)) return res.status(400).json({ error: translate(err.msg ?? err.message, langOf(req)) });
      logger.error('Netzplan:', err);
      res.status(500).json({ error: translate('Interner Fehler im Netzplan', langOf(req)) });
    }
  };
  // Länger laufende Prüfungen (Ping/DNS) – asynchron, Ergebnisse werden nicht ins Rückgängig-Journal geschrieben
  const slow = fn => async (req, res) => {
    try {
      const result = await fn(req);
      if (req.method !== 'GET') bump();
      res.json(result);
    } catch (err) {
      if (err instanceof AccessError) return res.status(403).json({ error: translate(err.msg, langOf(req)) });
      if (isUserError(err)) return res.status(400).json({ error: translate(err.msg ?? err.message, langOf(req)) });
      logger.error('Netzplan:', err);
      res.status(500).json({ error: translate('Interner Fehler im Netzplan', langOf(req)) });
    }
  };
  const route = fn => handle(fn, true);
  // Konfiguration (Diagramme, Monitoring, Abgleich, Import-Profile): als rückgängig machbare Aktion mit Bezeichnung
  const logged = (label, fn) => read(req => journal.run(typeof label === 'function' ? label(req) : label, () => fn(req)));
  const read = fn => handle(fn, false);
  const body = req => req.body || {};

  // Hersteller je MAC-Präfix (nur für MACs, die im Plan vorkommen): { hex12: [kurz, lang] } bzw. lokal vergebene MAC
  function vendorsOf(addresses) {
    const out = {};
    if (!macVendor) return out;
    for (const a of addresses || []) {
      const hex = String(a.mac || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
      if (hex.length !== 12 || hex in out) continue;
      try {
        const d = macVendor(hex);
        if (d.vendor) out[hex] = [d.short || d.vendor, d.vendor];
        else if (d.local) out[hex] = ['', '', 1];
      } catch { /* ohne Liste: nichts */ }
    }
    return out;
  }

  // Mandanten, zwischen denen der Benutzer oben wechseln darf (nach seinen echten Rechten, nicht nach der Auswahl)
  function viewTenants(req) {
    const real = acl.effective(realAccOf(req), null);
    return db.prepare('SELECT id, name, autark FROM tenants ORDER BY lower(name)').all()
      .filter(tn => real.superuser || real.tenants?.[tn.id] || Object.entries(real.spaces || {}).some(([sid, r]) => r !== 'none' && db.prepare('SELECT tenant_id FROM spaces WHERE id = ?').get(Number(sid))?.tenant_id === tn.id))
      .map(tn => ({ id: tn.id, name: tn.name, autark: !!tn.autark }));
  }

  // Alles auf einmal – beschränkt auf das, was der Benutzer sehen darf
  router.get('/version', (req, res) => res.json({ v: version }));
  router.get('/', read(req => {
    const acc = accOf(req);
    const d = acl.filterDump(acc, { ...store.dump(), ...registry.dump(), seen: sync.seen(), devices: devices.list() });
    const dhcpScopes = dhcp.list().filter(x => acl.readScope(acc, acl.scopeOfNet(x.net_id)));
    const dhcpOpen = dhcp.servers().filter(sv => acl.readScope(acc, acl.scopeOfSpace(sv.space_id))).reduce((n, sv) => n + (sv.open || 0), 0);
    // DNS: globale Leser alles, Mandanten ihre Zonen und die Zustände ihrer Adressen
    const view = dnsView(req);
    const dnsAllowed = acc.superuser || acl.readScope(acc, 'g') || Object.keys(acc.tenants || {}).length > 0;
    const dnsD = dnsAllowed ? dns.dump(view) : null;
    // offene DNS-Abweichungen je Zone (nur sichtbare) und Mandant der Zone – der Reiter zählt nach der Auswahl oben
    const dnsOpenZones = {};
    for (const sv of dnsD?.servers || []) for (const [z, c] of Object.entries(sv.openZones || {})) if (!view || view.zone(z)) dnsOpenZones[z] = (dnsOpenZones[z] || 0) + c;
    const dnsZoneTenant = Object.fromEntries((dnsD?.zones || []).map(z => [z.name, z.tenant_id ?? null]));
    const dnsOpen = Object.values(dnsOpenZones).reduce((n, c) => n + c, 0);
    const dnsZones = dnsD ? dnsD.zones.filter(z => z.present).map(z => z.name) : [];
    const resolver = dns.getResolver();
    let dnsState = null;
    if (dnsD) {
      const st = dns.addrStateMap();
      if (view) {
        const ids = new Set(d.addresses.map(a => String(a.id)));
        const pick = o => Object.fromEntries(Object.entries(o || {}).filter(([id]) => ids.has(String(id))));
        st.states = pick(st.states);
        st.names = pick(st.names);
      }
      dnsState = { servers: dnsD.servers.filter(s => s.role === 'primary').length, ...st };
    }
    // Namen der Integrationen (für „woher kommt der Wert“ in den Hinweisen) – nur sichtbare Bereiche
    const integrationNames = Object.fromEntries(db.prepare('SELECT id, name, space_id FROM integrations').all()
      .filter(r => acc.superuser || acl.readScope(acc, acl.scopeOfSpace(r.space_id))).map(r => [r.id, r.name]));
    return { ...d, version, tz: probes.leitstandTz(), integrationNames, dhcp: dhcpScopes, dhcpOpen, dnsOpen, dnsOpenZones, dnsZoneTenant, dnsZones, dnsState, resolver, vendors: vendorsOf(d.addresses), history: journal.history(), access: { user: acc.user, superuser: !!acc.superuser, realSuper: !!realAccOf(req).superuser, view: acc.view || null, global: acc.global, tenants: acc.tenants, spaces: acc.spaces || {}, viewAs: acc.viewAs || null }, viewTenants: viewTenants(req) };
  }));

  // Standorte, VRFs, eigene Felder
  router.post('/locations', route(req => registry.createLocation(body(req))));
  router.post('/locations/bulk', route(req => registry.updateLocations(body(req).items)));
  router.post('/locations/bulk-delete', route(req => registry.removeLocations(body(req).ids)));
  router.put('/locations/:id', route(req => registry.updateLocation(req.params.id, body(req))));
  router.post('/vrfs', route(req => registry.createVrf(body(req))));
  router.post('/vrfs/bulk', route(req => registry.updateVrfs(body(req).items)));
  router.post('/vrfs/bulk-delete', route(req => registry.removeVrfs(body(req).ids)));
  router.put('/vrfs/:id', route(req => registry.updateVrf(req.params.id, body(req))));
  router.post('/fields', route(req => registry.createField(body(req))));
  router.post('/fields/bulk', route(req => registry.bulkFields(body(req).ids, body(req).set)));
  router.post('/fields/bulk-delete', route(req => registry.bulkRemoveFields(body(req).ids, !!body(req).cleanup)));
  router.put('/fields/:id', route(req => registry.updateField(req.params.id, body(req))));
  router.delete('/fields/:id', route(req => registry.removeField(req.params.id, req.query.mode)));
  router.post('/fields/:id/clear', route(req => registry.clearField(req.params.id)));
  router.get('/tenants/globals', read(req => {
    const acc = accOf(req);
    if (!acc.superuser && acc.global !== 'rw' && !Object.values(acc.tenants).includes('admin')) throw new AccessError(T('Nur für Admins'));
    return store.internal.tenancy.globals();
  }));
  // DNS-Server stehen nicht im Journal: Rechte hier prüfen (global schreiben und Zielmandant schreiben)
  router.post('/tenants/assign', route(req => {
    for (const it of (Array.isArray(body(req).items) ? body(req).items : []).filter(x => x?.table === 'dns_servers')) { need(req, 'g'); need(req, tKey(it.tenant_id ? Number(it.tenant_id) : null)); }
    return registry.assignTenants(body(req).items);
  }));
  router.post('/tenants', route(req => registry.createTenant(body(req))));
  router.put('/tenants/:id', route(req => registry.updateTenant(req.params.id, body(req))));
  router.delete('/tenants/:id', route(req => registry.removeTenant(req.params.id, req.query.mode === 'all' ? 'all' : 'keep')));
  router.post('/zones', route(req => registry.createZone(body(req))));
  router.post('/zones/bulk', route(req => registry.updateZones(body(req).items)));
  router.post('/zones/bulk-delete', route(req => registry.removeZones(body(req).ids)));
  router.put('/zones/:id', route(req => registry.updateZone(req.params.id, body(req))));
  router.put('/asns/:id/links', route(req => registry.setLinks(req.params.id, body(req))));

  // Integrationen (Abgleich) und Zeitpläne – Konfiguration nicht im Rückgängig-Verlauf, Übernahmen schon
  // Rechte: sehen = Leserecht im Zielbereich, Abweichungen übernehmen = Schreibrecht,
  // Integration einrichten/ändern/entfernen (Zugangsdaten) = Admin des Mandanten bzw. global RW
  router.get('/sync', read(req => {
    const acc = accOf(req);
    const all = sync.list();
    return {
      kinds: sync.kinds(),
      integrations: all.filter(i => acl.readScope(acc, acl.scopeOfSpace(i.space_id))),
      schedules: sync.schedules().filter(sc => scheduleScopes(sc.target).every(k => (k === 'su' ? acc.superuser : acl.readScope(acc, k))))
    };
  }));
  router.post('/sync/integrations', logged('Integration angelegt', req => {
    need(req, `A:${acl.scopeOfSpace(body(req).space_id)}`);
    const r = sync.create(body(req));
    // liefert die Integration Geräte (UniFi, Proxmox, Home Assistant): Geräte-Monitoring gleich einschalten und einmal abrufen
    const id = r?.id ?? r?.integration?.id;
    if (id && ['unifi', 'proxmox', 'homeassistant'].includes(body(req).kind)) {
      try { devmon.saveSource(accOf(req), id, { enabled: true }); setTimeout(() => devmon.poll(id).catch(() => {}), 500); } catch { /* Monitoring optional */ }
    }
    return r;
  }));
  router.post('/sync/test', slow(req => {
    const acc = accOf(req);
    if (!acc.superuser && acc.global !== 'rw' && !Object.values(acc.tenants).includes('admin')) throw new AccessError(T('Nur für Admins'));
    return sync.test(body(req));
  }));
  router.put('/sync/integrations/:id', logged('Integration geändert', req => {
    need(req, `A:${integrationScope(req.params.id)}`);
    if ('space_id' in body(req)) need(req, `A:${acl.scopeOfSpace(body(req).space_id)}`);
    return sync.update(req.params.id, body(req));
  }));
  router.delete('/sync/integrations/:id', logged('Integration entfernt', req => { need(req, `A:${integrationScope(req.params.id)}`); return sync.remove(req.params.id, req.query.mode === 'cleanup' ? 'cleanup' : 'keep'); }));
  router.post('/sync/integrations/:id/fetch', slow(req => { need(req, integrationScope(req.params.id)); return sync.fetchNow(req.params.id, body(req).sources || null); }));
  router.get('/sync/integrations/:id/findings', read(req => { needRead(req, integrationScope(req.params.id)); return sync.findings(req.params.id); }));
  router.post('/sync/integrations/:id/apply', read(req => {
    need(req, integrationScope(req.params.id));
    const r = sync.applyFindings(req.params.id, body(req).keys);
    return { ...r, errors: (r.errors || []).map(e => translate(e, langOf(req))) };
  }));
  // Ins Zielsystem schreiben (z. B. Namen/feste IPs nach UniFi): Schreibrecht im Bereich der Integration
  router.post('/sync/integrations/:id/push', slow(async req => {
    need(req, integrationScope(req.params.id));
    const r = await sync.pushFindings(req.params.id, body(req).keys);
    return { ...r, errors: (r.errors || []).map(e => translate(e, langOf(req))) };
  }));
  router.post('/sync/integrations/:id/adopt', read(req => { need(req, integrationScope(req.params.id)); return sync.adoptSources(req.params.id); }));
  router.post('/sync/integrations/:id/ignore', logged('Abweichungen ignoriert', req => { need(req, integrationScope(req.params.id)); return sync.ignore(req.params.id, body(req).keys, body(req).ignore !== false); }));
  const scheduleOf = id => db.prepare('SELECT target FROM schedules WHERE id = ?').get(Number(id));
  const needSchedule = (req, target) => { for (const k of scheduleScopes(target)) (k === 'su' ? needSuper(req) : need(req, k)); };
  router.post('/sync/schedules', logged('Zeitplan angelegt', req => { needSchedule(req, body(req).target || { all: true }); return sync.createSchedule(body(req)); }));
  router.put('/sync/schedules/:id', logged('Zeitplan geändert', req => {
    needSchedule(req, JSON.parse(scheduleOf(req.params.id)?.target || '{}'));
    if ('target' in body(req)) needSchedule(req, body(req).target);
    return sync.updateSchedule(req.params.id, body(req));
  }));
  router.delete('/sync/schedules/:id', logged('Zeitplan entfernt', req => { needSchedule(req, JSON.parse(scheduleOf(req.params.id)?.target || '{}')); return sync.removeSchedule(req.params.id); }));
  router.post('/sync/schedules/:id/run', slow(req => { needSchedule(req, JSON.parse(scheduleOf(req.params.id)?.target || '{}')); return sync.runSchedule(req.params.id); }));

  // VLANs und ASNs
  // DHCP: Scopes gehören zum Netz (Rechte des Netzes), Server-Abgleich = Schreibrecht in dessen Bereich
  const scopeKey = id => acl.scopeOfNet(dhcp.scopeNet(id));
  router.get('/dhcp', read(req => {
    const acc = accOf(req);
    return {
      scopes: dhcp.list().filter(s => acl.readScope(acc, acl.scopeOfNet(s.net_id))),
      servers: dhcp.servers().filter(s => acl.readScope(acc, acl.scopeOfSpace(s.space_id)))
    };
  }));
  router.get('/dhcp/dashboard', read(req => {
    const acc = accOf(req);
    // Mandanten-Ansicht: nur die Bereiche, die gerade angezeigt werden
    const only = req.query.spaces ? new Set(String(req.query.spaces).split(',').map(Number)) : null;
    const spaceOk = sid => (!only || only.has(Number(sid))) && acl.readScope(acc, acl.scopeOfSpace(sid));
    const d = dhcp.dashboard(req.query.from ? { from: req.query.from, to: req.query.to } : req.query.hours, spaceOk);
    d.servers = d.servers.filter(s => spaceOk(s.space_id));
    return d;
  }));
  router.get('/dhcp/suggest/:net', read(req => { needRead(req, acl.scopeOfNet(req.params.net)); return dhcp.suggest(req.params.net); }));
  router.get('/dhcp/scopes/:id/usage', read(req => { needRead(req, scopeKey(req.params.id)); return dhcp.series(req.params.id, req.query.hours); }));
  router.post('/dhcp/scopes', route(req => dhcp.create(body(req))));
  router.post('/dhcp/scopes/bulk', route(req => dhcp.bulk(body(req))));
  router.put('/dhcp/scopes/:id', route(req => dhcp.update(req.params.id, body(req))));
  router.delete('/dhcp/scopes/:id', route(req => dhcp.remove(req.params.id)));
  router.post('/dhcp/reserve', route(req => dhcp.reserve(body(req))));
  router.post('/dhcp/unreserve', route(req => dhcp.unreserve(body(req))));
  router.post('/dhcp/import-isc', read(req => {
    const b = body(req);
    if (!b.apply) { needRead(req, acl.scopeOfSpace(b.space_id)); return dhcp.importIsc(b); }
    need(req, acl.scopeOfSpace(b.space_id));
    return dhcp.importIsc(b);
  }));
  router.get('/dhcp/servers/:id/diff', slow(req => { needRead(req, integrationScope(req.params.id)); return dhcp.diff(req.params.id); }));
  router.post('/dhcp/servers/:id/push', slow(req => { need(req, integrationScope(req.params.id)); return dhcp.push(req.params.id, body(req).keys); }));
  router.post('/dhcp/servers/:id/ignore', read(req => { need(req, integrationScope(req.params.id)); const r = dhcp.ignore(req.params.id, body(req).keys, body(req).ignore !== false); dhcp.diff(req.params.id).catch(() => {}); return r; }));
  router.post('/dhcp/servers/:id/pull', slow(req => {
    need(req, integrationScope(req.params.id));
    return dhcp.pull(req.params.id, body(req).keys, fn => journal.withContext(ctxOf(req), fn));
  }));

  // DNS (BIND über den Leitstand DNS-Agenten): Lesen mit globalem Leserecht, Ändern mit globalem Schreibrecht
  // DNS-Server, Einrichtung, Import und Abgleich-Werkzeuge: Infrastruktur (global)
  // Gemeinsame DNS-Funktionen (Filter, Abfrage-Log, Proxy, Agent-Installation, Import): globales Recht – oder der Mandant besitzt
  // die ganze DNS-Infrastruktur (alle DNS-Server gehören ihm, z. B. ein Heimnetz als autarker Mandant)
  const dnsInfra = (req, write) => {
    const acc = accOf(req);
    if (write ? acl.canWrite(acc, 'g') : acl.readScope(acc, 'g')) return;
    const all = db.prepare('SELECT tenant_id FROM dns_servers').all();
    if (all.length && all.every(r => r.tenant_id && (write ? acl.canWrite(acc, tKey(r.tenant_id)) : acl.readScope(acc, tKey(r.tenant_id))))) return;
    need(req, 'g');
  };
  const dnsRead = req => dnsInfra(req, false);
  const dnsWrite = req => dnsInfra(req, true);
  // DNS-Server gehören einem Mandanten (oder sind globale Infrastruktur): Lesen/Ändern je Server
  const srvScope = id => tKey(db.prepare('SELECT tenant_id FROM dns_servers WHERE id = ?').get(Number(id))?.tenant_id ?? null);
  const srvRead = (req, id) => needRead(req, srvScope(id));
  const srvWrite = (req, id) => need(req, srvScope(id));
  // Plan/Abweichungen/Übertragen eines Servers: sein Mandant – oder eine eigene Zone liegt auf ihm (dann nur diese Zonen)
  const srvOrZones = (req, id, write) => {
    const acc = accOf(req);
    const key = srvScope(id);
    if (write ? acl.canWrite(acc, key) : acl.readScope(acc, key)) return;
    const prim = db.prepare('SELECT id, role, primary_id FROM dns_servers WHERE id = ?').get(Number(id));
    const pid = prim?.role === 'secondary' ? prim.primary_id : prim?.id;
    const zones = db.prepare('SELECT tenant_id FROM dns_zones WHERE server_id = ?').all(pid ?? -1);
    if (zones.some(z => (write ? acl.canWrite(acc, tKey(z.tenant_id ?? null)) : acl.readScope(acc, tKey(z.tenant_id ?? null))))) return;
    needRead(req, key);
  };
  // Mandant eines neuen Servers: angegeben, sonst der oben gewählte
  const newSrvTenant = req => { const b = body(req); return 'tenant_id' in b ? (b.tenant_id ? Number(b.tenant_id) : null) : accOf(req).view || null; };
  // Zonen gehören einem Mandanten (oder global): Sicht und Schreibrecht je Zone
  const zoneTenantMap = () => { const m = new Map(); for (const z of db.prepare('SELECT name, tenant_id FROM dns_zones').all()) if (!m.has(z.name)) m.set(z.name, z.tenant_id ?? null); return m; };
  const tKey = tid => (tid ? `t:${tid}` : 'g');
  function dnsView(req) {
    const acc = accOf(req);
    if (acc.superuser) return null;
    const zt = zoneTenantMap();
    return {
      infra: acl.readScope(acc, 'g'),
      server: sv => acl.readScope(acc, tKey(sv.tenant_id ?? null)),
      zone: name => acl.readScope(acc, tKey(zt.get(name) ?? null)),
      space: id => acl.readScope(acc, acl.scopeOfSpace(id))
    };
  }
  function dnsAllowZone(req) {
    const acc = accOf(req);
    if (acc.superuser) return null;
    const zt = zoneTenantMap();
    return name => acl.canWrite(acc, tKey(zt.get(name) ?? null));
  }
  // Irgendetwas im DNS lesen/schreiben dürfen (global oder ein Mandant)
  const dnsAny = (req, write) => {
    const acc = accOf(req);
    if (acc.superuser || (write ? acc.global === 'rw' : acc.global)) return;
    if (Object.values(acc.tenants || {}).some(r => !write || r === 'rw' || r === 'admin')) return;
    acl.need(acc, 'g');
  };
  // Abfrage-Log und Filter: wer was abfragt, betrifft alle Mandanten – nur für Administratoren der Infrastruktur (global schreiben)
  const dnsAdmin = req => dnsInfra(req, true);
  const inJournal = (req, label) => fn => journal.withContext(ctxOf(req), () => journal.run(label, fn));
  router.get('/dns', read(req => {
    dnsAny(req, false);
    // Infrastruktur-Rechte für die Oberfläche (Dashboard, Filter, Abfrage-Log, Proxy, Einrichtung): global oder alle DNS-Server gehören dem Mandanten
    const can = write => { try { dnsInfra(req, write); return true; } catch { return false; } };
    return { ...dns.dump(dnsView(req)), perm: { infra: can(false), write: can(true) } };
  }));
  router.post('/dns/test', slow(async req => { if (body(req).id) srvWrite(req, body(req).id); else need(req, tKey(newSrvTenant(req))); const r = await dns.test(body(req), body(req).id ? dns.serverOf(body(req).id) : null); delete r.token; return r; }));
  router.get('/dns/servers/:id/check', slow(req => { srvRead(req, req.params.id); return dns.checkConf(req.params.id); }));
  router.post('/dns/servers', slow(req => { const tid = newSrvTenant(req); need(req, tKey(tid)); return dns.create({ ...body(req), tenant_id: tid }); }));
  router.put('/dns/servers/:id', slow(req => { srvWrite(req, req.params.id); if ('tenant_id' in body(req)) need(req, tKey(body(req).tenant_id ? Number(body(req).tenant_id) : null)); return dns.update(req.params.id, body(req)); }));
  router.delete('/dns/servers/:id', read(req => { srvWrite(req, req.params.id); return dns.remove(req.params.id); }));
  router.post('/dns/servers/:id/refresh', slow(req => { srvRead(req, req.params.id); return dns.refresh(req.params.id); }));
  router.get('/dns/servers/:id/overview', slow(req => { srvRead(req, req.params.id); return dns.overview(req.params.id); }));
  router.get('/dns/servers/:id/settings', slow(req => { srvRead(req, req.params.id); return dns.getSettings(req.params.id); }));
  router.put('/dns/servers/:id/settings', slow(req => { srvWrite(req, req.params.id); return dns.putSettings(req.params.id, body(req)); }));
  router.get('/dns/servers/:id/plan', read(req => { srvOrZones(req, req.params.id, false); return dns.planView(req.params.id, dnsView(req)); }));
  router.get('/dns/servers/:id/suggest', read(req => { srvRead(req, req.params.id); return dns.suggest(req.params.id); }));
  router.get('/dns/servers/:id/diff', slow(req => { srvOrZones(req, req.params.id, false); return dns.diff(req.params.id, req.query.zone || null, dnsView(req)); }));
  router.post('/dns/servers/:id/push', slow(req => { srvOrZones(req, req.params.id, true); return dns.push(req.params.id, body(req).keys, { allowZone: dnsAllowZone(req) }); }));
  // Abfragen und Filter (Blocklisten)
  router.get('/dns/queries', read(req => { dnsAdmin(req); return dns.queries.list(req.query); }));
  router.get('/dns/queries/stats', read(req => { dnsAdmin(req); return dns.queries.stats(req.query); }));
  // Dashboard: Server (Zustand, System, Leistung) für alle mit globaler Leseberechtigung; Abfrage-Auswertung
  // (geblockt, auffällige Clients) nur für Administratoren, weil sie Abfragen aller Mandanten zeigt
  router.get('/dns/dashboard', read(req => {
    dnsAny(req, false);
    const acc = accOf(req);
    return dns.dashboard(req.query.from ? { from: req.query.from, to: req.query.to } : Number(req.query.hours) || 24, r => acl.readScope(acc, tKey(r.tenant_id ?? null)));
  }));
  // Abfrage-Auswertung fürs Dashboard (Geblockt, auffällige Clients) – eigener Aufruf, damit der Rest sofort erscheint
  router.get('/dns/dashboard/queries', read(req => {
    dnsAdmin(req);
    const hours = Math.min(24 * 8, Math.max(1, Number(req.query.hours) || 24));
    const to = req.query.to && !Number.isNaN(Date.parse(req.query.to)) ? new Date(req.query.to) : new Date();
    const from = req.query.from && !Number.isNaN(Date.parse(req.query.from)) ? new Date(req.query.from) : new Date(to - hours * 3600000);
    if (to - from > 8 * 86400000) throw Object.assign(new Error('Zeitraum zu lang'), { status: 400 });
    const q = { hours: Math.max(1, Math.ceil((Date.now() - from) / 3600000) + 1), from: from.toISOString(), to: to.toISOString(), xclients: req.query.xclients || '' };
    const cfg = dns.queries.config();
    return { ...dns.queries.dashSummary(q), config: { query_log: cfg.query_log, blocking: cfg.blocking.enabled } };
  }));
  router.get('/dns/filter', slow(req => { dnsAdmin(req); return dns.queries.status(); }));
  router.put('/dns/filter', slow(req => { dnsWrite(req); return dns.queries.putConfig(body(req)); }));
  router.post('/dns/filter/pause', slow(req => { dnsWrite(req); return dns.queries.pause(body(req).minutes); }));
  router.post('/dns/filter/update', slow(req => { dnsWrite(req); return dns.queries.updateLists(); }));
  router.post('/dns/filter/quick', slow(req => { dnsWrite(req); return dns.queries.quick(body(req).name, body(req).action); }));
  router.get('/dns/filter/why', slow(req => { dnsAdmin(req); return dns.queries.why(req.query.name); }));
  router.post('/dns/filter/why-many', slow(req => { dnsAdmin(req); return dns.queries.whyMany(req.body?.names); }));
  router.get('/dns/filter/exceptions', read(req => { dnsAdmin(req); return dns.queries.exceptions(); }));
  router.post('/dns/filter/exceptions', slow(req => { dnsWrite(req); return dns.queries.addExceptions(body(req)); }));
  router.put('/dns/filter/exceptions', read(req => { dnsWrite(req); return dns.queries.setExceptionNote(body(req)); }));
  router.post('/dns/filter/exceptions/remove', slow(req => { dnsWrite(req); return dns.queries.removeExceptions(body(req)); }));
  router.get('/dns/clients/profile', read(req => { dnsAdmin(req); return dns.queries.clientProfile(req.query); }));
  router.post('/dns/push-addresses', slow(req => {
    dnsAny(req, true);
    const ids = (body(req).ids || []).map(Number);
    for (const sc of new Set(ids.map(id => acl.scopeOfAddress(id)))) need(req, sc);
    return dns.pushAddresses(ids, { allowZone: dnsAllowZone(req) });
  }));
  // Was stünde für diese Adressen im DNS an? (ändert nichts)
  router.get('/dns/preview-addresses', slow(req => {
    dnsAny(req, false);
    const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean).slice(0, 500);
    for (const sc of new Set(ids.map(id => acl.scopeOfAddress(id)))) needRead(req, sc);
    return dns.pushAddresses(ids, { allowZone: dnsAllowZone(req), dryRun: true });
  }));
  router.post('/dns/servers/:id/ignore', read(req => { srvWrite(req, req.params.id); return dns.ignore(req.params.id, body(req).keys, body(req).ignore !== false); }));
  router.post('/dns/servers/:id/pull', slow(req => { srvWrite(req, req.params.id); return dns.pull(req.params.id, body(req).keys, inJournal(req, null)); }));
  router.get('/dns/zones/guess-tenant', read(req => { dnsRead(req); return { tenant_id: dns.guessTenant(String(req.query.name || '')) }; }));
  router.post('/dns/servers/:id/zones', slow(req => { srvWrite(req, req.params.id); return Array.isArray(body(req).names) ? dns.createZones(req.params.id, body(req).names) : dns.createZone(req.params.id, body(req)); }));
  router.get('/dns/servers/:id/stats', read(req => { srvRead(req, req.params.id); return dns.stats(req.params.id, req.query.from ? { from: req.query.from, to: req.query.to } : req.query.hours); }));
  router.get('/dns/servers/:id/backups', read(req => { srvRead(req, req.params.id); return dns.backups(req.params.id); }));
  router.post('/dns/servers/:id/backups', slow(req => { srvWrite(req, req.params.id); return dns.backupNow(req.params.id); }));
  router.get('/dns/servers/:id/backups/:file', (req, res) => {
    try { srvWrite(req, req.params.id); res.download(dns.backupPath(req.params.id, req.params.file)); } catch (err) { res.status(err instanceof AccessError ? 403 : 400).json({ error: translate(err.msg ?? err.message, langOf(req)) }); }
  });
  router.delete('/dns/servers/:id/backups/:file', read(req => { srvWrite(req, req.params.id); return dns.removeBackup(req.params.id, req.params.file); }));
  router.post('/dns/servers/:id/restore', express.raw({ type: 'application/octet-stream', limit: '300mb' }), slow(req => {
    srvWrite(req, req.params.id);
    return Buffer.isBuffer(req.body) && req.body.length ? dns.restore(req.params.id, { data: req.body }) : dns.restore(req.params.id, { file: req.query.file });
  }));
  router.post('/dns/servers/:id/agent-update', slow(req => { srvWrite(req, req.params.id); return dns.updateAgent(req.params.id); }));
  router.put('/dns/agent-auto', route(req => { dnsWrite(req); return dns.setAgentAuto(!!body(req).auto); }));
  router.get('/dns/tool/servers', read(req => { dnsAny(req, true); const acc = accOf(req); return { ...dns.toolServers(r => acl.readScope(acc, tKey(r.tenant_id ?? null))), probes: probes.list(acc).filter(p => p.enrolled && !p.disabled).map(p => ({ id: p.id, name: p.name, online: p.online, agent: p.agent })) }; }));
  router.post('/dns/tool', slow(async req => {
    dnsAny(req, true);
    const b = body(req);
    if (!b.via || b.via === 'leitstand') return dns.dnsTool(b);
    const acc = accOf(req);
    const pr = probes.list(acc).find(p => p.id === Number(b.via)) || store.internal.fail(T('Probe nicht gefunden'));
    return dns.dnsTool(b, { probeName: pr.name, viaProbe: params => probes.runJobWait(acc, pr.id, { kind: 'dns_raw', params }, 150000) });
  }));
  router.get('/dns/proxy', slow(req => { dnsWrite(req); return dns.proxyOverview(req.query.refresh === '1'); }));
  router.put('/dns/proxy/settings', route(req => { dnsWrite(req); return dns.putProxyCfg(body(req)); }));
  router.post('/dns/proxy/create', route(req => { dnsWrite(req); return dns.proxyCreate(body(req).names, body(req).comment, body(req).replace); }));
  router.get('/resolver', read(req => dns.getResolver()));
  router.put('/resolver', route(req => { need(req, 'g'); return dns.setResolver(body(req)); }));
  router.post('/dns/install-link', read(req => { dnsWrite(req); return dns.createInstallLink(); }));
  router.get('/dns/guide', (req, res) => {
    try { dnsRead(req); res.type('text/markdown; charset=utf-8').sendFile(dns.deployFile(req.query.lang === 'en' ? 'GUIDE.en.md' : 'ANLEITUNG.md')); } catch (err) { res.status(err instanceof AccessError ? 403 : 404).json({ error: translate(err.msg ?? err.message, langOf(req)) }); }
  });
  router.get('/dns/deploy/:file', (req, res) => {
    try { dnsRead(req); res.download(dns.deployFile(req.params.file)); } catch (err) { res.status(err instanceof AccessError ? 403 : 404).json({ error: translate(err.msg ?? err.message, langOf(req)) }); }
  });
  router.put('/dns/zones/:id', route(req => {
    // Mandant und „verwaltet“ legt die Infrastruktur fest; TTL, Notiz und Übertragungsart der Besitzer der Zone
    const b = body(req);
    if ('tenant_id' in b || 'managed' in b) dnsWrite(req); else need(req, acl.scopeOfZone(req.params.id));
    return dns.updateZone(req.params.id, b);
  }));
  router.get('/dns/zones/:id/usage', read(req => { needRead(req, acl.scopeOfZone(req.params.id)); return dns.zoneUsage(req.params.id); }));
  router.delete('/dns/zones/:id', slow(req => { dnsWrite(req); return dns.removeZone(req.params.id, { purge: req.query.purge === '1', keepRecords: req.query.keep === '1' }); }));
  router.post('/dns/zones/:id/records', route(req => { need(req, acl.scopeOfZone(req.params.id)); return dns.createRecord(req.params.id, body(req)); }));
  router.put('/dns/records/:id', route(req => { need(req, acl.scopeOfZone(dns.recordOf(req.params.id).zone_id)); return dns.updateRecord(req.params.id, body(req)); }));
  router.post('/dns/records/delete', route(req => { for (const id of body(req).ids || []) need(req, acl.scopeOfZone(dns.recordOf(id).zone_id)); return dns.removeRecords(body(req).ids); }));
  router.post('/dns/import/analyze', read(req => { dnsRead(req); return dns.importAnalyze(body(req)); }));
  router.post('/dns/import/apply', slow(req => { dnsWrite(req); return dns.importApply(body(req), inJournal(req, null)); }));

  router.post('/vlan-groups', route(req => registry.createGroup(body(req))));
  router.put('/vlan-groups/:id', route(req => registry.updateGroup(req.params.id, body(req))));
  router.delete('/vlan-groups/:id', route(req => registry.removeGroup(req.params.id, req.query.mode)));
  router.post('/vlans', route(req => registry.createVlan(body(req))));
  router.post('/vlans/range', route(req => registry.createVlans(body(req))));
  router.post('/vlans/bulk', route(req => registry.updateVlans(body(req).items)));
  router.post('/vlans/bulk-delete', route(req => registry.removeVlans(body(req).ids)));
  router.put('/vlans/:id', route(req => registry.updateVlan(req.params.id, body(req))));
  router.post('/asns', route(req => registry.createAsn(body(req))));
  router.post('/asns/bulk', route(req => registry.updateAsns(body(req).items)));
  router.post('/asns/bulk-delete', route(req => registry.removeAsns(body(req).ids)));
  router.put('/asns/layout', route(req => registry.setAsnLayout(body(req))));
  router.put('/asns/:id', route(req => registry.updateAsn(req.params.id, body(req))));
  router.post('/ad-sites', route(req => registry.createSite(body(req))));
  router.post('/ad-sites/bulk', route(req => registry.updateSites(body(req).items)));
  router.post('/ad-sites/bulk-delete', route(req => registry.removeSites(body(req).ids)));
  router.put('/ad-sites/:id', route(req => registry.updateSite(req.params.id, body(req))));
  router.post('/asn-links', route(req => registry.linkAsn(body(req))));
  router.put('/asn-links/:id', route(req => registry.updateLink(req.params.id, body(req))));
  router.delete('/asn-links/:id', route(req => registry.unlinkAsn(req.params.id)));
  router.get('/history', read(req => journal.history(Number(req.query.limit) || 0)));
  // Zeitmaschine und Protokoll betreffen alle Mandanten – nur Superuser
  router.post('/undo', read(req => {
    const label = journal.history().undo?.label;
    const result = journal.undo(body(req).to ?? null);
    store.note('Rückgängig gemacht', result.undone > 1 ? `${result.undone} Aktionen` : label || '');
    return result;
  }));
  router.post('/redo', read(() => {
    const label = journal.history().redo?.label;
    const result = journal.redo();
    store.note('Wiederholt', label || '');
    return result;
  }));
  router.post('/snapshots/:id/restore', read(req => {
    needSuper(req);
    const result = journal.restoreSnapshot(req.params.id);
    store.note('Zeitmaschine', `zurück zu „${result.restored}“`);
    return result;
  }));
  router.get('/snapshots', read(req => { needSuper(req); return journal.listSnapshots(); }));
  router.post('/snapshots', read(req => { needSuper(req); return { id: journal.createSnapshot(body(req).name) }; }));
  router.delete('/snapshots/:id', read(req => { needSuper(req); return journal.removeSnapshot(req.params.id); }));
  router.get('/log', read(req => { needSuper(req); return store.logList(req.query.limit); }));
  router.post('/spaces', route(req => store.createSpace(body(req))));
  router.put('/spaces/:id', route(req => store.updateSpace(req.params.id, body(req))));
  router.get('/spaces/:id/tenant-check', read(req => { needRead(req, acl.scopeOfSpace(req.params.id)); return store.tenantCheck(req.params.id, req.query.tenant_id); }));
  router.delete('/spaces/:id', route(req => store.removeSpace(req.params.id)));
  // Was gehört zu einem Netz (DHCP-Scope, Reverse-Zone)? Für die Dialoge beim Anlegen (cidr + space_id) und Löschen (net_id)
  router.get('/nets/related', read(req => {
    const acc = accOf(req);
    let fam, value, prefix, spaceId, subtree = new Set();
    if (req.query.net_id) {
      const net = db.prepare('SELECT * FROM nets WHERE id = ?').get(Number(req.query.net_id)) || (() => { throw new AccessError(T('Netz nicht gefunden')); })();
      needRead(req, acl.scopeOfNet(net.id));
      fam = net.family; value = parseAddr(net.network).value; prefix = net.prefix; spaceId = net.space_id;
      const all = req.query.mode === 'all';
      for (const n of db.prepare('SELECT id FROM nets WHERE space_id = ? AND family = ? AND skey >= ? AND ekey <= ? AND (id = ? OR ?)').all(net.space_id, net.family, net.skey, net.ekey, net.id, all ? 1 : 0)) subtree.add(n.id);
    } else {
      const c = parseCidr(String(req.query.cidr || ''));
      if (c.error) return { reverse: null, scopes: [], dhcpServers: [] };
      fam = c.fam.v; value = c.network; prefix = c.prefix; spaceId = Number(req.query.space_id) || null;
      if (spaceId) needRead(req, acl.scopeOfSpace(spaceId));
    }
    const canDns = acc.superuser || acl.canWrite(acc, 'g');
    // Reverse-Zone: zu kleine Netze teilen sich die /24 (bzw. /64-Nibble) mit anderen
    const name = reverseZoneOfNet(fam, value, prefix);
    const zones = db.prepare('SELECT z.*, s.name AS server_name, s.role FROM dns_zones z JOIN dns_servers s ON s.id = z.server_id WHERE z.present = 1').all();
    const exact = zones.find(z => z.name === name && z.role === 'primary') || null;
    const covering = zoneFor(name, zones.filter(z => z.role === 'primary'));
    // braucht noch ein anderes Netz diese Zone?
    let others = 0;
    for (const n of db.prepare('SELECT id, family, network, prefix FROM nets WHERE family = ?').all(fam)) {
      if (subtree.has(n.id)) continue;
      const a = parseAddr(n.network);
      if (a && reverseZoneOfNet(fam, a.value, n.prefix) === name) others++;
    }
    const primary = db.prepare("SELECT id, name FROM dns_servers WHERE role = 'primary' ORDER BY id").get() || null;
    const scopes = [...subtree].map(id => db.prepare('SELECT id, net_id, server_id, pools FROM dhcp_scopes WHERE net_id = ?').get(id)).filter(Boolean)
      .map(s => ({ ...s, network: db.prepare('SELECT network, prefix FROM nets WHERE id = ?').get(s.net_id) }));
    const dhcpServers = dhcp.servers().filter(sv => sv.space_id === spaceId).map(sv => ({ id: sv.id, name: sv.name, space_id: sv.space_id, auto: sv.auto }));
    return {
      reverse: { name, exists: !!exact, zone_id: exact?.id ?? null, server: exact?.server_name || primary?.name || '', covered_by: !exact && covering ? covering.name : '', others, primary_id: primary?.id ?? null, can: canDns && !!primary },
      scopes, dhcpServers
    };
  }));
  router.post('/nets', route(req => store.createNet(body(req))));
  router.post('/nets/bulk', route(req => store.updateMany(body(req).items)));
  // Netze löschen; scopes=1: DHCP-Scopes der gelöschten Netze mit aus dem Plan nehmen (im selben Schritt, also mit ↶ zurückholbar)
  const scopesOfNets = (ids, mode) => {
    const out = [];
    for (const id of ids) {
      const net = db.prepare('SELECT * FROM nets WHERE id = ?').get(Number(id));
      if (!net) continue;
      const q = mode === 'all'
        ? db.prepare('SELECT s.id FROM dhcp_scopes s JOIN nets n ON n.id = s.net_id WHERE n.space_id = ? AND n.family = ? AND n.skey >= ? AND n.ekey <= ?').all(net.space_id, net.family, net.skey, net.ekey)
        : db.prepare('SELECT id FROM dhcp_scopes WHERE net_id = ?').all(net.id);
      for (const r of q) out.push(r.id);
    }
    return [...new Set(out)];
  };
  const removeNets = (ids, mode, withScopes) => {
    const scopes = withScopes ? scopesOfNets(ids, mode) : [];
    for (const id of scopes) dhcp.remove(id);
    const r = ids.length === 1 && !Array.isArray(ids[0]) ? store.removeNet(ids[0], mode) : store.removeMany(ids, mode);
    return { ...(r || {}), scopes: scopes.length };
  };
  router.post('/nets/bulk-delete', route(req => removeNets(body(req).ids, body(req).mode === 'all' ? 'all' : 'net', !!body(req).scopes)));
  router.put('/nets/:id', route(req => store.updateNet(req.params.id, body(req))));
  router.delete('/nets/:id', route(req => removeNets([req.params.id], req.query.mode === 'all' ? 'all' : 'net', req.query.scopes === '1')));
  router.delete('/nets/:id/children', route(req => store.removeChildren(req.params.id, req.query.mode === 'all' ? 'all' : 'keep')));
  router.post('/nets/:id/split', route(req => store.split(req.params.id, body(req))));
  router.post('/nets/:id/merge', route(req => store.merge(req.params.id, body(req))));
  router.post('/nets/:id/copy-structure', route(req => store.copyStructure(req.params.id, body(req))));
  // Ping/DNS/Scan schreiben Ergebnisse (bzw. neue Adressen) – Schreibrecht im Bereich nötig
  router.post('/check', slow(req => {
    const b = body(req);
    const keys = new Set([...(Array.isArray(b.ids) ? b.ids.slice(0, 20000).map(acl.scopeOfAddress) : []), ...(b.net_id ? [acl.scopeOfNet(b.net_id)] : [])]);
    for (const k of keys) need(req, k);
    return checks.check(b);
  }));
  // Dauer-Ping (Dialog „Ping“): GET, damit nicht jede Sekunde ein Eintrag im Accounting-Log entsteht;
  // die Tabelle wird nur neu geladen, wenn sich online/offline ändert
  router.get('/addresses/:id/ping', async (req, res) => {
    try {
      needRead(req, acl.scopeOfAddress(req.params.id));
      const r = await checks.pingOnce(req.params.id);
      if (r.changed) bump();
      res.json(r);
    } catch (err) {
      if (err instanceof AccessError) return res.status(403).json({ error: translate(err.msg, langOf(req)) });
      if (isUserError(err)) return res.status(400).json({ error: translate(err.msg ?? err.message, langOf(req)) });
      logger.error('Netzplan:', err);
      res.status(500).json({ error: translate('Interner Fehler im Netzplan', langOf(req)) });
    }
  });
  router.post('/nets/:id/scan', slow(req => { need(req, acl.scopeOfNet(req.params.id)); return checks.scan(req.params.id, body(req)); }));
  router.get('/templates', read(req => templates.list().filter(tp => acl.canRead(accOf(req), tp.tenant_id ?? null))));
  router.post('/nets/:id/save-template', route(req => templates.saveAsTemplate(req.params.id, body(req))));
  router.post('/nets/:id/template', route(req => templates.applyTemplate(req.params.id, body(req))));
  router.put('/nets/:id/template', route(req => templates.setVariables(req.params.id, body(req))));
  router.delete('/nets/:id/template', route(req => templates.unlink(req.params.id, { remove: req.query.remove === '1' })));
  router.post('/nets/:id/addresses', route(req => store.addAddresses(req.params.id, body(req))));
  // DHCP-Reservierung ist eine Eigenschaft der Adresse (Häkchen im Adress-Dialog)
  const withRes = (a, b) => { if ('dhcp_res' in b) dhcp.setReservation(a.id, !!b.dhcp_res); return a; };
  // Geräte (je Bereich; Rechte wie die Adressen des Bereichs)
  const devScope = req => { const b = body(req); return acl.scopeOfSpace(b.space_id ?? devices.requireDevice(req.params.id).space_id); };
  router.post('/devices', route(req => { need(req, devScope(req)); return devices.create(body(req)); }));
  // mehrere Geräte gemeinsam ändern: nur die übergebenen Felder, alles in einem Rückgängig-Schritt
  const BULK_DEV = ['kind', 'owner', 'description', 'location_id', 'vendor', 'model', 'lifecycle', 'dynamic_dns'];
  router.post('/devices/bulk', logged(req => `Geräte gemeinsam geändert: ${(body(req).ids || []).length}`, req => {
    const b = body(req);
    const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map(Number))].slice(0, 2000) : [];
    if (!ids.length) throw Object.assign(new Error('Keine Geräte ausgewählt'), { status: 400 });
    const changes = Object.fromEntries(Object.entries(b.changes || {}).filter(([k]) => BULK_DEV.includes(k)));
    if (!Object.keys(changes).length) throw Object.assign(new Error('Nichts zu ändern'), { status: 400 });
    for (const id of ids) need(req, acl.scopeOfSpace(devices.requireDevice(id).space_id));
    for (const id of ids) devices.update(id, changes);
    return { updated: ids.length };
  }));
  router.put('/devices/:id', route(req => {
    need(req, acl.scopeOfSpace(devices.requireDevice(req.params.id).space_id));
    if (body(req).space_id) need(req, devScope(req));
    const b = body(req);
    const r = devices.update(req.params.id, b);
    // Ausmustern: Geräte-Tests behalten (Standard), pausieren oder löschen
    if (b.lifecycle === 'retired' && ['pause', 'delete'].includes(b.tests_action)) {
      const ids = db.prepare('SELECT id FROM probe_tests WHERE device_id = ?').all(r.id).map(x => x.id);
      journal.run(`Geräte-Tests ${b.tests_action === 'pause' ? 'pausiert' : 'gelöscht'}: ${r.name}`, () => {
        for (const id of ids) {
          if (b.tests_action === 'pause') db.prepare('UPDATE probe_tests SET enabled = 0 WHERE id = ?').run(id);
          else probes.removeTest(accOf(req), id);
        }
      });
    }
    return r;
  }));
  // Geräteprofile (welche Tests zu einer Geräteart gehören) und „Überwachung einrichten“ an einem CMDB-Gerät
  router.get('/probe-device-profiles', read(req => probes.deviceProfiles(accOf(req))));
  router.post('/probe-profiles-copy', logged('Profile kopiert', req => probes.copyProfiles(accOf(req), body(req))));
  router.post('/probe-device-profiles', logged('Geräteprofil angelegt', req => probes.saveDeviceProfile(accOf(req), null, body(req))));
  router.put('/probe-device-profiles/:id', logged('Geräteprofil geändert', req => probes.saveDeviceProfile(accOf(req), req.params.id, body(req))));
  router.delete('/probe-device-profiles/:id', logged('Geräteprofil gelöscht', req => probes.removeDeviceProfile(accOf(req), req.params.id)));
  router.get('/probe-device-tests/:id', read(req => probes.deviceTests(accOf(req), req.params.id)));
  router.get('/probe-choices', read(req => probes.probeChoices(accOf(req))));
  router.post('/probe-device-hosts', read(req => probes.deviceHosts(accOf(req), body(req).device_ids)));
  router.get('/probe-device-options', read(req => probes.deviceOptions(accOf(req), req.query.tenant_id)));
  router.post('/probe-device-setup-bulk', logged(req => `Geräte überwachen: ${(body(req).device_ids || []).length} Geräte`, req => {
    const r = probes.setupDevices(accOf(req), body(req));
    for (const x of r.results) if (x.tests && x.host) x.attached = attachTo(req, x.id, x.host);
    return r;
  }));
  // nach dem Einrichten: gemessene IP dem Gerät zuordnen (wenn gewünscht und im IPAM vorhanden) – im selben Rückgängig-Schritt
  const attachTo = (req, devId, host) => {
    if (body(req).attach === false || !host) return null;
    const d = devices.requireDevice(devId);
    if (!acl.canWrite(accOf(req), acl.scopeOfSpace(d.space_id))) return { ok: false, reason: 'keine Schreibrechte', address: host };
    return devices.attachAddress(devId, host);
  };
  router.post('/probe-device-setup', logged(req => `Gerät überwachen: ${devices.requireDevice(body(req).device_id).name}`, req => {
    const r = probes.setupDevice(accOf(req), body(req));
    return { ...r, attached: attachTo(req, body(req).device_id, r.host) };
  }));
  router.post('/devices/:id/attach-address', logged(req => `Adresse zu Gerät: ${devices.requireDevice(req.params.id).name}`, req => {
    need(req, acl.scopeOfSpace(devices.requireDevice(req.params.id).space_id));
    return devices.attachAddress(req.params.id, body(req).address, { force: body(req).force === true });
  }));
  router.delete('/devices/:id', route(req => { need(req, acl.scopeOfSpace(devices.requireDevice(req.params.id).space_id)); return devices.remove(req.params.id); }));
  // Markierte Adressen: Schreibrechte im Bereich der Adressen (und des Ziel-Geräts)
  const needAddrSpaces = (req, ids) => devices.spacesOfAddresses(ids).forEach(id => need(req, acl.scopeOfSpace(id)));
  router.post('/devices/from-addresses', route(req => {
    const b = body(req);
    needAddrSpaces(req, b.address_ids);
    if (b.device_id) need(req, acl.scopeOfSpace(devices.requireDevice(b.device_id).space_id));
    return devices.fromAddresses(b);
  }));
  router.post('/devices/unlink', route(req => { needAddrSpaces(req, body(req).address_ids); return devices.unlink(body(req).address_ids); }));
  const canReadSpace = (req, id) => acl.readScope(accOf(req), acl.scopeOfSpace(id));
  router.get('/devices/suggestions', read(req => devices.suggestions(req.query.space_id).filter(x => canReadSpace(req, x.space_id ?? devices.requireDevice(x.device_id).space_id))));
  // Bereinigung je Bereich – jeder sieht und ändert nur seine Bereiche
  router.get('/devices/cleanup', read(req => devices.spaceIdsReal().filter(id => canReadSpace(req, id)).map(id => devices.cleanupPlan(id))));
  router.put('/devices/cleanup/:space', route(req => { need(req, acl.scopeOfSpace(req.params.space)); return devices.setCleanup(req.params.space, body(req)); }));
  router.post('/devices/cleanup/:space', route(req => { need(req, acl.scopeOfSpace(req.params.space)); return devices.cleanup({ spaceId: req.params.space, force: true }); }));
  router.post('/addresses', route(req => withRes(store.createAddress(body(req)), body(req))));
  router.post('/addresses/bulk', route(req => store.updateAddresses(body(req).items)));
  router.post('/addresses/clear', route(req => store.clearAddresses(body(req).ids, { full: !!body(req).full })));
  router.post('/addresses/bulk-delete', route(req => store.removeAddresses(body(req).ids)));
  router.put('/addresses/:id', route(req => withRes(store.updateAddress(req.params.id, body(req)), body(req))));
  router.delete('/addresses/:id', route(req => store.removeAddress(req.params.id)));
  // Import: mehrere Teile (z. B. aus XML erst Netze, dann Adressen) in einer Aktion; Vorschau schreibt nichts
  const importParts = b => (Array.isArray(b.parts) ? b.parts : [{ text: b.text, mapping: b.mapping }]).slice(0, 10);
  router.post('/import/preview', read(req => {
    const b = body(req);
    needRead(req, acl.scopeOfSpace(b.space_id));
    return { parts: importParts(b).map(p => store.importCsv(b.space_id, p.text, { dryRun: true, mapping: p.mapping || null })) };
  }));
  router.post('/import', route(req => {
    const b = body(req);
    const parts = importParts(b);
    // zuerst eintragen: gibt der Aktion im Rückgängig-Verlauf ihren Namen
    const sp = db.prepare('SELECT name FROM spaces WHERE id = ?').get(Number(b.space_id));
    store.note('Import (CSV/Excel/XML)', `${sp?.name || ''}${parts.length > 1 ? ` · ${parts.length} Teile` : ''}`);
    const res = parts.map(p => store.importCsv(b.space_id, p.text, { mapping: p.mapping || null }));
    const sum = k => res.reduce((n, r) => n + (r[k] || 0), 0);
    return { nets: sum('nets'), updated: sum('updated'), addresses: sum('addresses'), errors: res.flatMap(r => r.errors).slice(0, 25), warnings: res.flatMap(r => r.warnings || []).slice(0, 25), parts: res };
  }));
  // Import-Profile: Zuordnung über Spaltennamen (nicht Position) – { cols: { Kopf: Ziel }, values: { Kopf: { Wert: Aktion } }, createRefs }
  // Profile speichern darf, wer irgendwo schreiben (importieren) darf
  const needProfileWrite = req => {
    const a = accOf(req);
    if (!a.superuser && a.global !== 'rw' && !Object.values(a.tenants || {}).some(r => r === 'rw' || r === 'admin')) throw new AccessError(T('Keine Schreibrechte'));
  };
  const profileOut = p => ({ id: p.id, name: p.name, kind: p.kind, headers: JSON.parse(p.headers || '[]'), mapping: JSON.parse(p.mapping || '{}'), updated_at: p.updated_at });
  router.get('/import/profiles', read(() => db.prepare('SELECT * FROM import_profiles ORDER BY lower(name)').all().map(profileOut)));
  router.post('/import/profiles', logged('Import-Profil gespeichert', req => {
    const b = body(req);
    needProfileWrite(req);
    const name = String(b.name || '').trim().slice(0, 80);
    if (!name) store.internal.fail(T('Name fehlt'));
    const headers = (Array.isArray(b.headers) ? b.headers : []).map(x => String(x).slice(0, 200)).slice(0, 300);
    const m = b.mapping || {};
    const mapping = JSON.stringify({ cols: m.cols || {}, values: m.values || {}, createRefs: !!m.createRefs });
    const at = new Date().toISOString();
    db.prepare(`INSERT INTO import_profiles (name, kind, headers, mapping, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET kind = excluded.kind, headers = excluded.headers, mapping = excluded.mapping, updated_at = excluded.updated_at`)
      .run(name, b.kind === 'addresses' ? 'addresses' : 'nets', JSON.stringify(headers), mapping, at);
    return profileOut(db.prepare('SELECT * FROM import_profiles WHERE name = ?').get(name));
  }));
  router.delete('/import/profiles/:id', logged('Import-Profil gelöscht', req => {
    needProfileWrite(req);
    db.prepare('DELETE FROM import_profiles WHERE id = ?').run(Number(req.params.id));
    return { ok: true };
  }));
  router.get('/export', (req, res) => {
    const what = req.query.what === 'addresses' ? 'addresses' : 'nets';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="netzplan-${what === 'addresses' ? 'adressen' : 'netze'}.csv"`);
    const acc = accOf(req);
    if (req.query.space) {
      if (!acl.readScope(acc, acl.scopeOfSpace(req.query.space))) return res.status(403).json({ error: translate(T('Keine Leserechte'), langOf(req)) });
      return res.send(store.exportCsv(req.query.space, what));
    }
    // Alles: nur die sichtbaren Bereiche
    const visible = db.prepare('SELECT id, tenant_id FROM spaces WHERE is_template = 0').all().filter(sp => acl.canRead(acc, sp.tenant_id ?? null)).map(sp => sp.id);
    res.send(store.exportCsv(null, what, visible));
  });

  // Netzwerk-Diagramme (Bausteine + Werte; gezeichnet im Browser)
  // eigener Ablauf ohne Journal und ohne Neuladen des Netzplans (Speichern läuft beim Bearbeiten laufend mit)
  const quiet = fn => (req, res) => {
    try { res.json(fn(req) ?? { ok: true }); } catch (err) {
      if (err instanceof AccessError) return res.status(403).json({ error: translate(err.msg, langOf(req)) });
      if (isUserError(err)) return res.status(400).json({ error: translate(err.msg ?? err.message, langOf(req)) });
      logger.error('Netzplan:', err);
      res.status(500).json({ error: translate('Interner Fehler im Netzplan', langOf(req)) });
    }
  };
  // Topologie aus OPNsense/UniFi für automatisch gezeichnete Diagramme (nur Integrationen, die der Benutzer lesen darf)
  router.get('/diagrams/topology', slow(async req => {
    const acc = accOf(req);
    return sync.topology(row => acl.readScope(acc, integrationScope(row.id)));
  }));
  // Rack-Dokumentation
  router.get('/racks', quiet(req => ({ racks: racks.list(accOf(req)) })));
  // schreibende Rack-Aufrufe laufen als Aktion im Journal (Strg+Z, Zeitmaschine)
  const rackName = id => db.prepare('SELECT name FROM racks WHERE id = ?').get(Number(id))?.name || `#${id}`;
  const itemName = id => db.prepare('SELECT name FROM rack_items WHERE id = ?').get(Number(id))?.name || `#${id}`;
  const rackAct = (label, fn) => quiet(req => journal.withContext(ctxOf(req), () => journal.run(label(req), () => fn(req))));
  router.post('/racks', rackAct(req => `Rack angelegt: ${body(req).name || ''}`, req => racks.create(accOf(req), body(req), accOf(req).user)));
  router.put('/racks/:id', rackAct(req => `Rack geändert: ${rackName(req.params.id)}`, req => racks.update(accOf(req), req.params.id, body(req), accOf(req).user)));
  router.delete('/racks/:id', rackAct(req => `Rack gelöscht: ${rackName(req.params.id)}`, req => racks.remove(accOf(req), req.params.id)));
  router.post('/racks/:id/clone', rackAct(req => `Rack geklont: ${rackName(req.params.id)}`, req => racks.clone(accOf(req), req.params.id, body(req), accOf(req).user)));
  router.post('/racks/:id/shift', rackAct(req => `Einbauten verschoben: ${rackName(req.params.id)}`, req => racks.shiftItems(accOf(req), req.params.id, body(req))));
  router.post('/racks-order', rackAct(() => 'Racks umsortiert', req => racks.reorder(accOf(req), body(req).ids)));
  router.post('/racks/:id/items', rackAct(req => `Einbau hinzugefügt: ${body(req).name || ''}`, req => racks.addItem(accOf(req), req.params.id, body(req))));
  router.put('/rack-items/:id', rackAct(req => `Einbau geändert: ${itemName(req.params.id)}`, req => racks.updateItem(accOf(req), req.params.id, body(req))));
  router.delete('/rack-items/:id', rackAct(req => `Einbau entfernt: ${itemName(req.params.id)}`, req => racks.removeItem(accOf(req), req.params.id)));
  router.get('/diagrams', quiet(req => ({ diagrams: diagrams.list(accOf(req)) })));
  router.post('/diagrams', logged('Plan angelegt', req => diagrams.create(accOf(req), body(req), accOf(req).user)));
  router.put('/diagrams/:id', logged('Plan geändert', req => diagrams.update(accOf(req), req.params.id, body(req), accOf(req).user)));
  router.delete('/diagrams/:id', logged('Plan gelöscht', req => diagrams.remove(accOf(req), req.params.id)));

  // Zeitzone aus Adresse (Standorte) – fragt den Adressdienst, schreibt nichts
  router.get('/geo/timezone', slow(async req => { accOf(req); return geo.timezoneOf(req.query.q, langOf(req) === 'en' ? 'en' : 'de'); }));

  // ---------- Probes (Messpunkte an Standorten) ----------
  // Rechte prüft das Modul selbst (view/tests/admin je Mandant); nicht im Rückgängig-Journal (wie DNS-Zonen)
  router.get('/probes', read(req => {
    const acc = accOf(req);
    const admin = probes.allowed(acc, 'admin', null) || Object.values(acc.tenants || {}).includes('admin');
    const canTests = admin || probes.allowed(acc, 'tests', null) || Object.values(acc.tenants || {}).some(v => v === 'tests' || v === 'rw' || v === 'admin');
    return { probes: probes.list(acc), tests: probes.tests(acc), groups: probes.groups(acc), thresholdProfiles: probes.thProfiles(acc), charts: probes.charts(acc), boards: probes.boards(acc), areas: probes.areas(acc), packages: probes.packages(acc), agentLatest: probes.agentInfo().version, dataFrom: probes.dataFrom(), tz: probes.leitstandTz(), alertsUnacked: probes.unackedCount(acc) + devmon.unackedCount(acc), mutes: probes.mutes(acc), devMutes: devmon.mutes(acc), canAdmin: admin, canSettings: probes.allowed(acc, 'admin', null), canTests, publicUrl: admin ? probes.settings().public_url : '', probeImage: admin ? PROBE_IMAGE : '' };
  }));
  router.get('/probes/guide', (req, res) => {
    const f = path.join(path.dirname(new URL(import.meta.url).pathname), '../../deploy/probe', req.query.lang === 'en' ? 'GUIDE.en.md' : 'ANLEITUNG.md');
    res.type('text/markdown; charset=utf-8').sendFile(f, err => { if (err && !res.headersSent) res.status(404).json({ error: 'nicht gefunden' }); });
  });
  router.get('/probes/dashboard', read(req => probes.dashboard(accOf(req))));
  router.get('/probes/settings', read(req => { if (!probes.allowed(accOf(req), 'admin', null)) throw new AccessError(T('Keine Berechtigung')); return probes.settings(); }));
  router.put('/probes/settings', logged('Monitoring-Einstellungen geändert', req => probes.putSettings(accOf(req), body(req))));
  router.post('/probes', logged('Probe angelegt', req => probes.create(accOf(req), body(req))));
  router.get('/probes/:id', read(req => probes.probeDetail(accOf(req), req.params.id)));
  router.get('/probe-areas', read(req => probes.areas(accOf(req))));
  router.post('/probe-areas', logged('Bereich angelegt', req => probes.saveArea(accOf(req), null, body(req))));
  router.post('/probe-areas/order', logged('Bereiche umsortiert', req => probes.orderAreas(accOf(req), body(req).ids)));
  router.put('/probe-areas/:id', logged('Bereich geändert', req => probes.saveArea(accOf(req), req.params.id, body(req))));
  router.delete('/probe-areas/:id', logged('Bereich entfernt', req => probes.removeArea(accOf(req), req.params.id)));
  router.post('/probes/bulk', logged('Probes geändert', req => probes.bulkProbes(accOf(req), body(req))));
  router.put('/probes/:id', logged('Probe geändert', req => probes.update(accOf(req), req.params.id, body(req))));
  router.delete('/probes/:id', logged('Probe entfernt', req => probes.remove(accOf(req), req.params.id)));
  router.post('/probes/:id/enroll', read(req => probes.reEnroll(accOf(req), req.params.id, { revoke: !!body(req).revoke })));
  router.post('/probes/:id/update', read(req => probes.requestUpdate(accOf(req), req.params.id)));
  router.post('/probes/:id/reset-stats', read(req => probes.resetStats(accOf(req), req.params.id)));
  router.get('/probe-asn', slow(req => probes.asnOf(accOf(req), req.query.ips)));
  router.get('/probes/:id/outliers/:test', read(req => probes.outliers(accOf(req), req.params.id, req.params.test, req.query.hours, req.query.from, req.query.to)));
  router.post('/probes/:id/outliers/:test', read(req => probes.setExcluded(accOf(req), req.params.id, req.params.test, body(req))));
  router.post('/probes/:id/position', read(req => probes.requestPosition(accOf(req), req.params.id)));
  router.get('/probes/:id/series/:test', read(req => probes.series(accOf(req), req.params.id, req.params.test, req.query.hours, req.query.iface, req.query.value, req.query.from, req.query.to)));
  router.get('/probes/:id/ifvolume/:test', read(req => probes.ifVolumes(accOf(req), req.params.id, req.params.test, req.query.hours, req.query.from, req.query.to)));
  router.post('/probes/:id/jobs', read(req => probes.createJob(accOf(req), req.params.id, body(req))));
  router.get('/probe-jobs/:id', read(req => probes.job(accOf(req), req.params.id)));
  router.get('/probe-profiles', read(req => probes.profiles(accOf(req))));
  router.get('/probes/:id/kpi/:test', read(req => probes.kpi(accOf(req), req.params.id, req.params.test, req.query)));
  router.get('/probe-mutes', read(req => ({ mutes: probes.mutes(accOf(req)) })));
  router.post('/probe-mutes', logged('Stummschaltung angelegt', req => probes.addMute(accOf(req), body(req), accOf(req).user)));
  router.delete('/probe-mutes/:id', logged('Stummschaltung entfernt', req => probes.removeMute(accOf(req), req.params.id)));
  // Gemeinsame Alarmliste: Probes (synthetisch) und Geräte (Monitoring › Geräte); Geräte-Alarme haben ids „d…“
  router.post('/probe-alerts/ack', read(req => {
    const b = body(req);
    const ids = Array.isArray(b.ids) ? b.ids : [];
    const dev = ids.filter(x => /^d\d+$/.test(String(x)));
    const prb = ids.filter(x => !/^d\d+$/.test(String(x)));
    let changed = 0;
    if (prb.length) changed += probes.ackAlerts(accOf(req), { ...b, ids: prb }, accOf(req).user).changed;
    if (dev.length) changed += devmon.ack(accOf(req), { ...b, ids: dev }, accOf(req).user).changed;
    return { ok: true, changed };
  }));
  router.get('/probe-alerts', read(req => [...probes.alerts(accOf(req), req.query), ...devmon.alerts(accOf(req), req.query)]
    .sort((x, y) => (!x.ended_at === !y.ended_at ? (y.started_at > x.started_at ? 1 : -1) : x.ended_at ? 1 : -1))
    .map(a => ({ ...a, message: translate(a.message || '', langOf(req)) }))));
  // ---------- Geräte-Monitoring ----------
  router.get('/devmon', read(req => devmon.overview(accOf(req))));
  router.get('/devmon/health', read(req => Object.fromEntries(devmon.healthByDevice(accOf(req)))));
  router.put('/devmon/sources/:id', logged(req => `Monitoring: Quelle geändert`, req => devmon.saveSource(accOf(req), req.params.id, body(req))));
  router.post('/devmon/sources/:id/poll', slow(req => { devmon.needWrite(accOf(req), req.params.id); return devmon.poll(req.params.id); }));
  router.post('/devmon/adopt', read(req => devmon.adopt(accOf(req), body(req))));
  router.post('/devmon/adopt-bulk', logged(req => `Monitoring: ${(body(req).items || []).length} Geräte übernommen`, req => devmon.adoptMany(accOf(req), body(req))));
  // Aus Monitoring › Geräte: nicht übernommene Geräte zuerst in die CMDB, dann Überwachung einrichten – mit der gemeldeten IP als Rückfall
  router.post('/devmon/setup-bulk', logged(req => `Geräte überwachen: ${(body(req).items || []).length} Geräte`, req => {
    const acc = accOf(req);
    const b = body(req);
    const ad = devmon.adoptMany(acc, { items: b.items });
    const ok = ad.results.filter(x => x.device_id && !x.error);
    // Adresse je Gerät: im Dialog gewählt/eingetragen (hosts_by_item), sonst übernimmt setupDevices CMDB bzw. IPAM, zuletzt die gemeldete IP
    const byItem = b.hosts_by_item || {};
    const hosts = {};
    const from = {};
    for (const x of ok) {
      const k = `${x.integration_id}|${x.ext_key}`;
      if (byItem[k]?.host) { hosts[x.device_id] = byItem[k].host; from[x.device_id] = byItem[k].from || 'dialog'; }
      else if (!probes.hostCandidates(x.device_id)?.host && x.ip) { hosts[x.device_id] = x.ip; from[x.device_id] = 'source'; }
    }
    const st = ok.length ? probes.setupDevices(acc, { ...b, device_ids: ok.map(x => x.device_id), hosts, host_from: from }) : { results: [] };
    for (const x of st.results) if (x.tests && x.host) x.attached = attachTo(req, x.id, x.host);
    const byDev = new Map(st.results.map(x => [x.id, x]));
    return { results: ad.results.map(x => ({ name: x.name, adopted: !!x.adopted, ...(x.error ? { tests: 0, error: x.error } : byDev.get(x.device_id) || {}) })) };
  }));
  // Inventar: „nicht mehr gemeldet“ zur Kenntnis nehmen und behalten (bis die Quelle es wieder meldet)
  router.post('/devices/:id/keep', read(req => { need(req, acl.scopeOfSpace(devices.requireDevice(req.params.id).space_id)); db.prepare('UPDATE devices SET mon_seen = NULL WHERE id = ?').run(Number(req.params.id)); return { ok: true }; }));
  router.put('/devmon/link', logged(req => `Monitoring: Zuordnung geändert`, req => devmon.link(accOf(req), body(req))));
  router.post('/devmon/bulk', logged(req => `Monitoring: ${(body(req).items || []).length} Geräte – ${({ mute: 'stummgeschaltet', ignore: 'ignoriert', unignore: 'wieder überwacht', forget: 'entfernt', sleep: 'ruht zwischendurch', th: 'eigene Grenzwerte' })[body(req).action] || ''}`, req => devmon.bulk(accOf(req), body(req), accOf(req).user)));
  router.post('/devmon/mutes', logged('Monitoring: stummgeschaltet', req => devmon.addMute(accOf(req), body(req), accOf(req).user)));
  router.delete('/devmon/mutes/:id', logged('Monitoring: Stummschaltung aufgehoben', req => devmon.removeMute(accOf(req), req.params.id)));
  router.get('/probe-charts', read(req => probes.charts(accOf(req))));
  router.post('/probe-charts', logged('Diagramm angelegt', req => probes.saveChart(accOf(req), null, body(req))));
  router.post('/probe-charts/preview', read(req => probes.chartData(accOf(req), null, body(req).hours, body(req))));
  router.put('/probe-charts/:id', logged('Diagramm geändert', req => probes.saveChart(accOf(req), req.params.id, body(req))));
  router.delete('/probe-charts/:id', logged('Diagramm entfernt', req => probes.removeChart(accOf(req), req.params.id)));
  router.get('/probe-charts/:id/data', read(req => probes.chartData(accOf(req), req.params.id, req.query.hours, null, req.query.from, req.query.to)));
  router.post('/probe-boards', logged('Board angelegt', req => probes.saveBoard(accOf(req), null, body(req))));
  router.put('/probe-boards/:id', logged('Board geändert', req => probes.saveBoard(accOf(req), req.params.id, body(req))));
  router.delete('/probe-boards/:id', logged('Board entfernt', req => probes.removeBoard(accOf(req), req.params.id)));
  router.get('/probe-results', read(req => probes.testResults(accOf(req), req.query.tests, req.query.hours, req.query.from, req.query.to)));
  router.get('/probe-boards/:id/data', read(req => probes.boardData(accOf(req), req.params.id, req.query.scope, req.query.hours, req.query.from, req.query.to)));
  router.get('/probe-thresholds', read(req => probes.thProfiles(accOf(req))));
  router.post('/probe-thresholds', logged('Schwellwerte angelegt', req => probes.saveThProfile(accOf(req), null, body(req))));
  router.put('/probe-thresholds/:id', logged('Schwellwerte geändert', req => probes.saveThProfile(accOf(req), req.params.id, body(req))));
  router.delete('/probe-thresholds/:id', logged('Schwellwerte entfernt', req => probes.removeThProfile(accOf(req), req.params.id)));
  router.post('/probe-profiles', logged('Probe-Profil angelegt', req => probes.saveProfile(accOf(req), null, body(req))));
  router.put('/probe-profiles/:id', logged('Probe-Profil geändert', req => probes.saveProfile(accOf(req), req.params.id, body(req))));
  router.delete('/probe-profiles/:id', logged('Probe-Profil entfernt', req => probes.removeProfile(accOf(req), req.params.id)));
  router.post('/probe-tests', logged('Test angelegt', req => probes.saveTest(accOf(req), null, body(req))));
  router.put('/probe-tests/:id', logged('Test geändert', req => probes.saveTest(accOf(req), req.params.id, body(req))));
  router.delete('/probe-tests/:id', logged('Test entfernt', req => probes.removeTest(accOf(req), req.params.id)));
  router.get('/probes/:id/baseline/:test', read(req => probes.baselineInfo(accOf(req), req.params.id, req.params.test)));
  router.post('/probes/:id/baseline/:test', logged('Basislinie gesetzt', req => probes.setBaseline(accOf(req), req.params.id, req.params.test, body(req))));
  router.delete('/probes/:id/baseline/:test', logged('Basislinie entfernt', req => probes.removeBaseline(accOf(req), req.params.id, req.params.test)));
  router.post('/probe-tests/:id/detach', logged('Test aus Paket gelöst', req => probes.detachTest(accOf(req), req.params.id, body(req).package_id)));
  router.post('/probe-packages', logged('Testpaket angelegt', req => probes.savePackage(accOf(req), null, body(req))));
  router.put('/probe-packages/:id', logged('Testpaket geändert', req => probes.savePackage(accOf(req), req.params.id, body(req))));
  router.delete('/probe-packages/:id', logged('Testpaket entfernt', req => probes.removePackage(accOf(req), req.params.id, req.query.tests === '1')));
  router.post('/probe-groups', logged('Gruppe angelegt', req => probes.saveGroup(accOf(req), null, body(req))));
  router.put('/probe-groups/:id', logged('Gruppe geändert', req => probes.saveGroup(accOf(req), req.params.id, body(req))));
  router.delete('/probe-groups/:id', logged('Gruppe entfernt', req => probes.removeGroup(accOf(req), req.params.id)));

  // Mandanten für die Benutzerverwaltung des Gastgebers
  const tenants = () => db.prepare('SELECT id, name, autark FROM tenants ORDER BY sort, id').all().map(x => ({ ...x, autark: !!x.autark }));
  // Bereiche für das IAM (Rechte-Baum Global → Mandant → Bereich)
  const spaces = () => db.prepare('SELECT id, name, tenant_id FROM spaces WHERE is_template = 0 ORDER BY name COLLATE NOCASE').all();

  // Installation vom Proxmox-Host aus (ohne Anmeldung, nur mit dem zeitlich begrenzten Code)
  const install = express.Router();
  const baseOf = req => `${String(req.headers['x-forwarded-proto'] || req.protocol).split(',')[0]}://${req.headers['x-forwarded-host'] || req.headers.host}`;
  install.get('/:code/get.sh', (req, res) => {
    const s = dns.installScript(req.params.code, baseOf(req));
    if (!s) return res.status(404).type('text/plain').send('echo "Link abgelaufen oder ungültig – im Leitstand (Netzplan › DNS › Einrichtung) neu erzeugen" >&2; exit 1\n');
    res.type('text/x-shellscript; charset=utf-8').set('Cache-Control', 'no-store').send(s);
  });
  install.get('/:code/:file', (req, res) => {
    const p = dns.installFile(req.params.code, req.params.file);
    if (!p) return res.status(404).type('text/plain').send('Link abgelaufen oder Datei unbekannt\n');
    res.set('Cache-Control', 'no-store').type('application/octet-stream').sendFile(p);
  });
  install.post('/:code/register', express.json({ limit: '20kb' }), async (req, res) => {
    try { res.json(await dns.installRegister(req.params.code, req.body || {})); } catch (err) {
      res.status(400).json({ error: translate(err.msg ?? err.message, 'de') });
    }
  });

  return { router, store, tenants, spaces, install, probeAgent: probes.agentRouter, probeInstall: probes.installRouter };
}
