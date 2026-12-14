// Integrationen des Netzplans (zuerst OPNsense) und Zeitpläne für Ping/DNS-Prüfungen.
//
// Ablauf je Integration: Daten abholen (je Quelle eigenes Intervall) → als Beobachtungen speichern →
// mit dem Plan vergleichen (Abweichungen) → je Quelle automatisch übernehmen oder nur melden.
// Übernommene Einträge merken sich ihre Herkunft (origin_id); beim Entfernen der Integration
// lassen sie sich behalten oder wieder aufräumen. Übernahmen laufen als eigene, rückgängig machbare Aktion.
import { parseAddr, keyOf } from '../../../public/ipcore.js';
import * as opnsense from './opnsense.js';
import { T } from '../i18n.js';

const PROVIDERS = { opnsense };
const DAY = 24 * 3600 * 1000;
const TICK = 30 * 1000;

export const SYNC_SCHEMA = `
  CREATE TABLE IF NOT EXISTS integrations (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    kind       TEXT NOT NULL,
    name       TEXT NOT NULL,
    space_id   INTEGER NOT NULL,
    config_enc TEXT,
    settings   TEXT NOT NULL DEFAULT '{}',
    state      TEXT NOT NULL DEFAULT '{}',
    enabled    INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS observations (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    integration_id INTEGER NOT NULL,
    source         TEXT NOT NULL,
    family         INTEGER NOT NULL,
    address        TEXT NOT NULL,
    skey           TEXT NOT NULL,
    mac            TEXT NOT NULL DEFAULT '',
    hostname       TEXT NOT NULL DEFAULT '',
    iface          TEXT NOT NULL DEFAULT '',
    fixed          INTEGER NOT NULL DEFAULT 0,
    first_seen     TEXT NOT NULL,
    last_seen      TEXT NOT NULL,
    UNIQUE (integration_id, source, family, skey)
  );
  CREATE TABLE IF NOT EXISTS observed_nets (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    integration_id INTEGER NOT NULL,
    family         INTEGER NOT NULL,
    network        TEXT NOT NULL,
    prefix         INTEGER NOT NULL,
    skey           TEXT NOT NULL,
    iface          TEXT NOT NULL DEFAULT '',
    vlan           INTEGER,
    gateway        TEXT NOT NULL DEFAULT '',
    first_seen     TEXT NOT NULL,
    last_seen      TEXT NOT NULL,
    UNIQUE (integration_id, family, skey, prefix)
  );
  CREATE TABLE IF NOT EXISTS sync_ignores (
    integration_id INTEGER NOT NULL,
    key            TEXT NOT NULL,
    at             TEXT NOT NULL,
    PRIMARY KEY (integration_id, key)
  );
  CREATE TABLE IF NOT EXISTS schedules (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    kind        TEXT NOT NULL DEFAULT 'check',
    target      TEXT NOT NULL DEFAULT '{}',
    every       INTEGER NOT NULL DEFAULT 60,
    options     TEXT NOT NULL DEFAULT '{}',
    enabled     INTEGER NOT NULL DEFAULT 1,
    last_run    TEXT,
    last_result TEXT NOT NULL DEFAULT ''
  );
`;

// Arten von Abweichungen. auto = darf bei „automatisch übernehmen“ ohne Rückfrage angewendet werden
export const FINDINGS = {
  new_address: { label: 'In Benutzung, nicht im Plan', auto: true },
  status_free: { label: 'Im Plan frei/reserviert, aber in Benutzung', auto: false },
  mac_fill: { label: 'MAC fehlt im Plan', auto: true },
  mac_diff: { label: 'MAC weicht ab', auto: false },
  host_fill: { label: 'Hostname fehlt im Plan', auto: true },
  host_diff: { label: 'Hostname weicht ab', auto: false },
  stale: { label: 'Lange nicht mehr gesehen', auto: false },
  no_net: { label: 'Gesehen, aber kein passendes Netz im Plan', auto: false },
  net_missing: { label: 'Interface-Netz fehlt im Plan', auto: true },
  net_vlan: { label: 'VLAN des Interface-Netzes fehlt/weicht ab', auto: false }
};

const DEFAULT_SETTINGS = {
  sources: {
    leases: { every: 15, mode: 'auto' },
    arp: { every: 15, mode: 'manual' },
    ndp: { every: 60, mode: 'manual' },
    interfaces: { every: 1440, mode: 'manual' }
  },
  staleDays: 30,
  keepDays: 90
};

const json = (v, d) => { try { return JSON.parse(v || '') ?? d; } catch { return d; } };
const nowIso = () => new Date().toISOString();
const firstLabel = h => String(h || '').toLowerCase().split('.')[0];

export function createSync({ db, store, journal, checks, secrets, http, logger = console }) {
  db.exec(SYNC_SCHEMA);
  const { fail } = store.internal;
  const running = new Set();

  // ---------- Integrationen verwalten ----------

  const requireIntegration = id => db.prepare('SELECT * FROM integrations WHERE id = ?').get(Number(id)) || fail(T('Integration nicht gefunden'));
  const providerOf = kind => PROVIDERS[kind] || fail(T('Unbekannte Integration'));
  const configOf = row => (row.config_enc ? secrets.decrypt(row.config_enc) || {} : {});

  function settingsOf(raw, base = DEFAULT_SETTINGS) {
    const s = { ...base, ...raw, sources: { ...base.sources } };
    for (const [k, def] of Object.entries(base.sources)) {
      const v = raw?.sources?.[k] || {};
      s.sources[k] = {
        every: Number.isInteger(Number(v.every ?? def.every)) ? Math.max(0, Math.min(10080, Number(v.every ?? def.every))) : def.every,
        mode: (v.mode ?? def.mode) === 'auto' ? 'auto' : 'manual'
      };
    }
    s.staleDays = Math.max(1, Math.min(3650, Number(s.staleDays) || DEFAULT_SETTINGS.staleDays));
    s.keepDays = Math.max(s.staleDays, Math.min(3650, Number(s.keepDays) || DEFAULT_SETTINGS.keepDays));
    return s;
  }

  // Für den Browser: nie das Secret
  function publicOf(row) {
    const cfg = configOf(row);
    const p = providerOf(row.kind);
    const config = {};
    for (const f of p.FIELDS) config[f.key] = f.secret ? undefined : cfg[f.key] ?? (f.type === 'checkbox' ? false : '');
    return {
      id: row.id, kind: row.kind, name: row.name, space_id: row.space_id, enabled: !!row.enabled, created_at: row.created_at,
      config, has_secret: !!cfg.secret, settings: settingsOf(json(row.settings, {})), state: json(row.state, {}),
      observations: db.prepare('SELECT COUNT(*) AS c FROM observations WHERE integration_id = ?').get(row.id).c,
      created: db.prepare('SELECT (SELECT COUNT(*) FROM addresses WHERE origin_id = ?) + (SELECT COUNT(*) FROM nets WHERE origin_id = ?) AS c').get(row.id, row.id).c
    };
  }

  function validSpace(id) {
    const sp = db.prepare('SELECT * FROM spaces WHERE id = ?').get(Number(id));
    if (!sp) fail(T('Bereich nicht gefunden'));
    if (sp.is_template) fail(T('Der Vorlagen-Bereich kann nicht abgeglichen werden'));
    return sp.id;
  }

  function mergedConfig(kind, body, old = {}) {
    const p = providerOf(kind);
    const cfg = {};
    for (const f of p.FIELDS) {
      const v = body?.[f.key];
      if (f.type === 'checkbox') cfg[f.key] = v === undefined ? !!old[f.key] : !!v;
      else if (f.secret) cfg[f.key] = v ? String(v) : old[f.key] || '';
      else cfg[f.key] = v === undefined ? old[f.key] || '' : String(v).trim();
    }
    if (cfg.url && !/^https?:\/\//i.test(cfg.url)) fail(T('URL mit http:// oder https:// angeben'));
    return cfg;
  }

  function create(body) {
    const kind = String(body.kind || 'opnsense');
    providerOf(kind);
    const name = String(body.name || '').trim().slice(0, 60) || 'OPNsense';
    const cfg = mergedConfig(kind, body.config || {});
    if (!cfg.url || !cfg.key || !cfg.secret) fail(T('URL, API-Key und API-Secret angeben'));
    const id = Number(db.prepare('INSERT INTO integrations (kind, name, space_id, config_enc, settings, enabled, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)')
      .run(kind, name, validSpace(body.space_id), secrets.encrypt(cfg), JSON.stringify(settingsOf(body.settings || {})), nowIso()).lastInsertRowid);
    store.note('Integration angelegt', name);
    return publicOf(requireIntegration(id));
  }

  function update(id, body) {
    const row = requireIntegration(id);
    const cfg = body.config ? mergedConfig(row.kind, body.config, configOf(row)) : configOf(row);
    const settings = body.settings ? settingsOf(body.settings, settingsOf(json(row.settings, {}))) : settingsOf(json(row.settings, {}));
    db.prepare('UPDATE integrations SET name = ?, space_id = ?, config_enc = ?, settings = ?, enabled = ? WHERE id = ?').run(
      'name' in body ? String(body.name || '').trim().slice(0, 60) || row.name : row.name,
      'space_id' in body ? validSpace(body.space_id) : row.space_id,
      secrets.encrypt(cfg), JSON.stringify(settings),
      'enabled' in body ? (body.enabled ? 1 : 0) : row.enabled, row.id);
    store.note('Integration geändert', row.name);
    return publicOf(requireIntegration(row.id));
  }

  // mode 'keep': übernommene Einträge bleiben (gehören dann dem Plan), 'cleanup': von ihr angelegte Einträge entfernen.
  // Einträge, die du inzwischen selbst bearbeitet hast, zählen als deine und bleiben in beiden Fällen.
  function remove(id, mode) {
    const row = requireIntegration(id);
    const result = journal.run(`Integration „${row.name}“ entfernt${mode === 'cleanup' ? ' (aufgeräumt)' : ''}`, () => {
      let addresses = 0;
      let nets = 0;
      if (mode === 'cleanup') {
        addresses = db.prepare('DELETE FROM addresses WHERE origin_id = ?').run(row.id).changes;
        nets = db.prepare('DELETE FROM nets WHERE origin_id = ?').run(row.id).changes; // Unternetze rücken eine Ebene nach oben
      } else {
        db.prepare('UPDATE addresses SET origin_id = NULL WHERE origin_id = ?').run(row.id);
        db.prepare('UPDATE nets SET origin_id = NULL WHERE origin_id = ?').run(row.id);
      }
      return { addresses, nets };
    });
    for (const t of ['observations', 'observed_nets', 'sync_ignores']) db.prepare(`DELETE FROM ${t} WHERE integration_id = ?`).run(row.id);
    db.prepare('DELETE FROM integrations WHERE id = ?').run(row.id);
    store.note('Integration entfernt', `${row.name}${mode === 'cleanup' ? `: ${result.addresses} Adressen, ${result.nets} Netze entfernt` : ' (Daten behalten)'}`);
    return result;
  }

  // ---------- Abholen ----------

  // Verbindung testen: jede Quelle einmal abfragen (ohne zu speichern)
  async function test(body) {
    const row = body.id ? requireIntegration(body.id) : null;
    const kind = row?.kind || String(body.kind || 'opnsense');
    const p = providerOf(kind);
    const cfg = mergedConfig(kind, body.config || {}, row ? configOf(row) : {});
    const client = p.createClient(cfg, http);
    const out = {};
    for (const source of Object.keys(p.SOURCES)) {
      try {
        const r = await client[source]();
        out[source] = { ok: true, count: r.items.length, note: r.note || '' };
      } catch (err) {
        out[source] = { ok: false, error: err.message };
      }
    }
    return out;
  }

  const upsertObs = db.prepare(`INSERT INTO observations (integration_id, source, family, address, skey, mac, hostname, iface, fixed, first_seen, last_seen)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (integration_id, source, family, skey) DO UPDATE SET mac = excluded.mac, hostname = excluded.hostname,
      iface = excluded.iface, fixed = excluded.fixed, last_seen = excluded.last_seen`);
  const upsertNet = db.prepare(`INSERT INTO observed_nets (integration_id, family, network, prefix, skey, iface, vlan, gateway, first_seen, last_seen)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (integration_id, family, skey, prefix) DO UPDATE SET iface = excluded.iface, vlan = excluded.vlan,
      gateway = excluded.gateway, last_seen = excluded.last_seen`);

  // sources: Liste der Quellen; ohne Angabe alle aktivierten
  async function fetchNow(id, sources = null) {
    const row = requireIntegration(id);
    if (running.has(row.id)) fail(T('Abruf läuft bereits'));
    running.add(row.id);
    const p = providerOf(row.kind);
    const settings = settingsOf(json(row.settings, {}));
    const list = sources || Object.keys(p.SOURCES);
    const state = json(row.state, {});
    state.sources ||= {};
    try {
      const client = p.createClient(configOf(row), http);
      for (const source of list) {
        const at = nowIso();
        try {
          const r = await client[source]();
          db.exec('BEGIN');
          try {
            for (const e of r.items) {
              const a = parseAddr(source === 'interfaces' ? e.network : e.address);
              if (!a) continue;
              if (source === 'interfaces') upsertNet.run(row.id, e.family, e.network, e.prefix, keyOf(a.value), e.iface, e.vlan, e.gateway, at, at);
              else upsertObs.run(row.id, source, e.family, e.address, keyOf(a.value), e.mac, e.hostname, e.iface, e.fixed ? 1 : 0, at, at);
            }
            db.exec('COMMIT');
          } catch (err) { db.exec('ROLLBACK'); throw err; }
          state.sources[source] = { at, ok: true, count: r.items.length, note: r.note || '' };
        } catch (err) {
          state.sources[source] = { at, ok: false, error: err.message, count: 0 };
        }
      }
      // Alte Beobachtungen vergessen
      const cutoff = new Date(Date.now() - settings.keepDays * DAY).toISOString();
      db.prepare('DELETE FROM observations WHERE integration_id = ? AND last_seen < ?').run(row.id, cutoff);
      db.prepare('DELETE FROM observed_nets WHERE integration_id = ? AND last_seen < ?').run(row.id, cutoff);
      // Automatisch übernehmen, was die Quellen mit „automatisch“ betrifft
      const autoSources = new Set(list.filter(s => settings.sources[s]?.mode === 'auto'));
      if (autoSources.size) {
        const auto = findings(row.id).filter(f => FINDINGS[f.type].auto && !f.ignored && f.sources.some(s => autoSources.has(s)));
        if (auto.length) {
          const r = applyFindings(row.id, auto.map(f => f.key), 'automatisch');
          state.lastAuto = { at: nowIso(), ...r };
        }
      }
      state.lastRun = nowIso();
      return { state };
    } finally {
      running.delete(row.id);
      db.prepare('UPDATE integrations SET state = ? WHERE id = ?').run(JSON.stringify(state), row.id);
    }
  }

  // ---------- Abgleich ----------

  function findings(id) {
    const row = requireIntegration(id);
    const settings = settingsOf(json(row.settings, {}));
    const staleCut = new Date(Date.now() - settings.staleDays * DAY).toISOString();
    const ignored = new Set(db.prepare('SELECT key FROM sync_ignores WHERE integration_id = ?').all(row.id).map(r => r.key));
    const out = [];
    const add = f => out.push({ ...f, label: FINDINGS[f.type].label, ignored: ignored.has(f.key) });
    const netAt = db.prepare('SELECT * FROM nets WHERE space_id = ? AND family = ? AND skey <= ? AND ekey >= ? ORDER BY prefix DESC LIMIT 1');
    const addrAt = db.prepare('SELECT * FROM addresses WHERE space_id = ? AND family = ? AND skey = ?');

    // Beobachtungen je Adresse zusammenfassen (Leases liefern meist den besseren Hostnamen)
    const merged = new Map();
    for (const o of db.prepare('SELECT * FROM observations WHERE integration_id = ? ORDER BY source = \'leases\'').all(row.id)) {
      const k = `${o.family}:${o.skey}`;
      const m = merged.get(k) || { family: o.family, skey: o.skey, address: o.address, mac: '', hostname: '', iface: '', fixed: false, last_seen: '', sources: [] };
      m.sources.push(o.source);
      if (o.mac) m.mac = o.mac;
      if (o.hostname) m.hostname = o.hostname;
      if (o.iface) m.iface = o.iface;
      m.fixed ||= !!o.fixed;
      if (o.last_seen > m.last_seen) m.last_seen = o.last_seen;
      merged.set(k, m);
    }
    for (const m of merged.values()) {
      const seen = { mac: m.mac, hostname: m.hostname, iface: m.iface, last_seen: m.last_seen, sources: m.sources, fixed: m.fixed };
      const base = { address: m.address, family: m.family, sources: m.sources, seen };
      const addr = addrAt.get(row.space_id, m.family, m.skey);
      const recent = m.last_seen >= staleCut;
      if (!addr) {
        if (!recent) continue;
        const net = netAt.get(row.space_id, m.family, m.skey, m.skey);
        if (net) add({ ...base, type: 'new_address', key: `new_address|${m.address}`, net: `${net.network}/${net.prefix}`, net_id: net.id });
        else add({ ...base, type: 'no_net', key: `no_net|${m.address}` });
        continue;
      }
      const plan = { id: addr.id, hostname: addr.hostname, mac: addr.mac, status: addr.status };
      const b = { ...base, plan, addr_id: addr.id };
      if (!recent) {
        if (['used', 'dhcp'].includes(addr.status)) add({ ...b, type: 'stale', key: `stale|${m.address}|${m.last_seen.slice(0, 10)}` });
        continue;
      }
      if (['free', 'reserved'].includes(addr.status)) add({ ...b, type: 'status_free', key: `status_free|${m.address}` });
      if (m.mac && !addr.mac) add({ ...b, type: 'mac_fill', key: `mac_fill|${m.address}|${m.mac}` });
      else if (m.mac && addr.mac && m.mac !== addr.mac) add({ ...b, type: 'mac_diff', key: `mac_diff|${m.address}|${m.mac}` });
      if (m.hostname && !addr.hostname) add({ ...b, type: 'host_fill', key: `host_fill|${m.address}|${m.hostname}` });
      else if (m.hostname && addr.hostname && firstLabel(m.hostname) !== firstLabel(addr.hostname)) add({ ...b, type: 'host_diff', key: `host_diff|${m.address}|${m.hostname}` });
    }
    // Interface-Netze
    for (const on of db.prepare('SELECT * FROM observed_nets WHERE integration_id = ?').all(row.id)) {
      const cidr = `${on.network}/${on.prefix}`;
      const seen = { iface: on.iface, vlan: on.vlan, gateway: on.gateway, last_seen: on.last_seen, sources: ['interfaces'] };
      const net = db.prepare('SELECT * FROM nets WHERE space_id = ? AND family = ? AND skey = ? AND prefix = ?').get(row.space_id, on.family, on.skey, on.prefix);
      if (!net) add({ type: 'net_missing', key: `net_missing|${cidr}`, address: cidr, family: on.family, sources: ['interfaces'], seen });
      else if (on.vlan && net.vlan_id !== on.vlan) {
        add({ type: 'net_vlan', key: `net_vlan|${cidr}|${on.vlan}`, address: cidr, family: on.family, sources: ['interfaces'], seen, net_id: net.id, plan: { vlan_id: net.vlan_id } });
      }
    }
    return out;
  }

  // Ausgewählte Abweichungen in den Plan übernehmen – eine Aktion im Rückgängig-Verlauf
  function applyFindings(id, keys, how = '') {
    const row = requireIntegration(id);
    const wanted = new Set(keys || []);
    const list = findings(row.id).filter(f => wanted.has(f.key) && f.type !== 'no_net');
    if (!list.length) return { applied: 0 };
    const { requireAddress, applyAddress, requireNet, applyUpdate } = store.internal;
    let applied = 0;
    const errors = [];
    journal.run(`${row.name}: ${list.length} ${list.length === 1 ? 'Abweichung' : 'Abweichungen'} übernommen${how ? ` (${how})` : ''}`, () => {
      for (const f of list) {
        try {
          if (f.type === 'new_address') {
            store.createAddress({
              space_id: row.space_id, address: f.address, hostname: f.seen.hostname, mac: f.seen.mac,
              status: f.sources.includes('leases') && !f.seen.fixed ? 'dhcp' : 'used', __origin: row.id
            });
          } else if (f.type === 'net_missing') {
            const net = store.createNet({
              space_id: row.space_id, cidr: f.address, name: f.seen.iface, status: 'assigned',
              ...(f.seen.vlan ? { vlan_id: f.seen.vlan } : {}), gateway: f.seen.gateway
            });
            db.prepare('UPDATE nets SET origin_id = ? WHERE id = ?').run(row.id, net.id);
          } else if (f.type === 'net_vlan') {
            applyUpdate(requireNet(f.net_id), { vlan_id: f.seen.vlan, __sync: true });
          } else {
            const cur = requireAddress(f.addr_id);
            const body = {
              status_free: { status: f.sources.includes('leases') && !f.seen.fixed ? 'dhcp' : 'used' },
              mac_fill: { mac: f.seen.mac }, mac_diff: { mac: f.seen.mac },
              host_fill: { hostname: f.seen.hostname }, host_diff: { hostname: f.seen.hostname },
              stale: { status: 'free' }
            }[f.type];
            applyAddress(cur, { ...body, __sync: true });
          }
          applied++;
        } catch (err) {
          if (!store.isUserError(err)) throw err;
          errors.push(T('{0}: {1}', f.address, err.msg ?? err.message));
        }
      }
    });
    store.note(`${row.name}: Abgleich übernommen`, `${applied}${errors.length ? `, ${errors.length} nicht möglich` : ''}${how ? ` (${how})` : ''}`);
    return { applied, errors };
  }

  function ignore(id, keys, on = true) {
    const row = requireIntegration(id);
    for (const k of keys || []) {
      if (on) db.prepare('INSERT OR IGNORE INTO sync_ignores (integration_id, key, at) VALUES (?, ?, ?)').run(row.id, String(k), nowIso());
      else db.prepare('DELETE FROM sync_ignores WHERE integration_id = ? AND key = ?').run(row.id, String(k));
    }
    return { ok: true };
  }

  // „Zuletzt gesehen“ je Adresse für die Adress-Tabelle
  function seen() {
    return db.prepare(`SELECT i.space_id, o.family, o.address, MAX(o.last_seen) AS last_seen, group_concat(DISTINCT o.source) AS sources,
        max(o.mac) AS mac, max(o.hostname) AS hostname, i.name AS integration
      FROM observations o JOIN integrations i ON i.id = o.integration_id GROUP BY i.space_id, o.family, o.skey`).all();
  }

  function list() {
    return db.prepare('SELECT * FROM integrations ORDER BY id').all().map(r => {
      const p = publicOf(r);
      const f = findings(r.id).filter(x => !x.ignored);
      return { ...p, open: f.length };
    });
  }

  const kinds = () => Object.entries(PROVIDERS).map(([id, p]) => ({ id, name: id === 'opnsense' ? 'OPNsense' : id, fields: p.FIELDS, sources: p.SOURCES }));

  // ---------- Zeitpläne (Ping/DNS) ----------

  const requireSchedule = id => db.prepare('SELECT * FROM schedules WHERE id = ?').get(Number(id)) || fail(T('Zeitplan nicht gefunden'));
  const schedPublic = s => ({ ...s, target: json(s.target, {}), options: json(s.options, {}), enabled: !!s.enabled, last_result: json(s.last_result, null) });

  function scheduleAttrs(body, cur = {}) {
    const target = 'target' in body ? body.target : json(cur.target, { all: true });
    const netIds = Array.isArray(target?.net_ids) ? target.net_ids.map(Number).filter(Number.isInteger) : [];
    if (!target?.all && !netIds.length) fail(T('Netze auswählen oder „alle eingetragenen Adressen“'));
    netIds.forEach(n => store.internal.requireNet(n));
    const every = Number('every' in body ? body.every : cur.every ?? 60);
    if (!Number.isInteger(every) || every < 5 || every > 10080) fail(T('Intervall zwischen 5 Minuten und 7 Tagen'));
    const kind = ('kind' in body ? body.kind : cur.kind) === 'scan' ? 'scan' : 'check';
    const opts = 'options' in body ? body.options || {} : json(cur.options, {});
    return {
      name: String('name' in body ? body.name : cur.name || '').trim().slice(0, 60) || (kind === 'scan' ? 'Netze abtasten' : 'Ping/DNS prüfen'),
      kind, every,
      target: JSON.stringify(target?.all ? { all: true } : { net_ids: netIds }),
      options: JSON.stringify({ ping: opts.ping !== false, dns: opts.dns !== false, add: !!opts.add }),
      enabled: 'enabled' in body ? (body.enabled ? 1 : 0) : cur.enabled ?? 1
    };
  }

  function createSchedule(body) {
    const a = scheduleAttrs(body);
    if (a.kind === 'scan' && JSON.parse(a.target).all) fail(T('Abtasten nur für ausgewählte Netze'));
    const id = Number(db.prepare('INSERT INTO schedules (name, kind, target, every, options, enabled) VALUES (?, ?, ?, ?, ?, ?)')
      .run(a.name, a.kind, a.target, a.every, a.options, a.enabled).lastInsertRowid);
    store.note('Zeitplan angelegt', a.name);
    return schedPublic(requireSchedule(id));
  }

  function updateSchedule(id, body) {
    const s = requireSchedule(id);
    const a = scheduleAttrs(body, s);
    db.prepare('UPDATE schedules SET name = ?, kind = ?, target = ?, every = ?, options = ?, enabled = ? WHERE id = ?').run(a.name, a.kind, a.target, a.every, a.options, a.enabled, s.id);
    return schedPublic(requireSchedule(s.id));
  }

  function removeSchedule(id) {
    const s = requireSchedule(id);
    db.prepare('DELETE FROM schedules WHERE id = ?').run(s.id);
    store.note('Zeitplan gelöscht', s.name);
  }

  async function runSchedule(id) {
    const s = requireSchedule(id);
    if (running.has(`s${s.id}`)) fail(T('Zeitplan läuft bereits'));
    running.add(`s${s.id}`);
    const target = json(s.target, {});
    const opts = json(s.options, {});
    const at = nowIso();
    let result;
    try {
      if (s.kind === 'scan') {
        const sums = { checked: 0, reachable: 0, resolved: 0, added: 0 };
        for (const netId of target.net_ids || []) {
          const r = await checks.scan(netId, { ping: opts.ping, dns: opts.dns, add: opts.add });
          for (const k of Object.keys(sums)) sums[k] += r[k] || 0;
        }
        result = { at, ok: true, ...sums };
      } else {
        const ids = target.all
          ? db.prepare('SELECT a.id FROM addresses a JOIN spaces s ON s.id = a.space_id WHERE s.is_template = 0').all().map(r => r.id)
          : (target.net_ids || []).flatMap(n => {
            const net = db.prepare('SELECT * FROM nets WHERE id = ?').get(n);
            return net ? db.prepare('SELECT id FROM addresses WHERE space_id = ? AND family = ? AND skey >= ? AND skey <= ?').all(net.space_id, net.family, net.skey, net.ekey).map(r => r.id) : [];
          });
        const unique = [...new Set(ids)];
        const sums = { checked: 0, reachable: 0, resolved: 0 };
        for (let i = 0; i < unique.length; i += 4096) {
          const r = await checks.check({ ids: unique.slice(i, i + 4096), ping: opts.ping, dns: opts.dns });
          for (const k of Object.keys(sums)) sums[k] += r[k] || 0;
        }
        result = { at, ok: true, ...sums };
      }
    } catch (err) {
      result = { at, ok: false, error: err.message };
    } finally {
      running.delete(`s${s.id}`);
    }
    db.prepare('UPDATE schedules SET last_run = ?, last_result = ? WHERE id = ?').run(at, JSON.stringify(result), s.id);
    return result;
  }

  const schedules = () => db.prepare('SELECT * FROM schedules ORDER BY id').all().map(schedPublic);

  // ---------- Taktgeber ----------

  const due = (last, minutes) => !last || Date.now() - Date.parse(last) >= minutes * 60 * 1000;

  async function tick() {
    for (const row of db.prepare('SELECT * FROM integrations WHERE enabled = 1').all()) {
      if (running.has(row.id)) continue;
      const settings = settingsOf(json(row.settings, {}));
      const state = json(row.state, {});
      const sources = Object.entries(settings.sources)
        .filter(([k, v]) => v.every > 0 && due(state.sources?.[k]?.at, v.every)).map(([k]) => k);
      if (sources.length) await fetchNow(row.id, sources).catch(err => logger.error(`Netzplan-Integration ${row.name}:`, err.message));
    }
    for (const s of db.prepare('SELECT * FROM schedules WHERE enabled = 1').all()) {
      if (!running.has(`s${s.id}`) && due(s.last_run, s.every)) await runSchedule(s.id).catch(err => logger.error(`Netzplan-Zeitplan ${s.name}:`, err.message));
    }
  }

  let timer = null;
  let busy = false;
  function start() {
    if (timer) return;
    timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try { await tick(); } finally { busy = false; }
    }, TICK);
    timer.unref?.();
  }

  return {
    kinds, list, create, update, remove, test, fetchNow, findings, applyFindings, ignore, seen,
    schedules, createSchedule, updateSchedule, removeSchedule, runSchedule, start
  };
}

