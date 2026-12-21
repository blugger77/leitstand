// Integrationen des Netzplans (zuerst OPNsense) und Zeitpläne für Ping/DNS-Prüfungen.
//
// Ablauf je Integration: Daten abholen (je Quelle eigenes Intervall) → als Beobachtungen speichern →
// mit dem Plan vergleichen (Abweichungen) → je Quelle nur melden, Neues übernehmen oder auch Bestehendes überschreiben.
// Vorrang je Attribut (z. B. Hostname: Manuell > DHCP > ARP): welche Quelle gilt und ob sie einen manuellen Wert schlägt.
// Jedes übernommene Feld merkt sich seine Quelle (field_src) – sichtbar in den Tabellen.
// Übernommene Einträge merken sich ihre Herkunft (origin_id); beim Entfernen der Integration
// lassen sie sich behalten oder wieder aufräumen. Übernahmen laufen als eigene, rückgängig machbare Aktion.
import { parseAddr, keyOf, rangeLabel } from '../../../public/ipcore.js';
import * as opnsense from './opnsense.js';
import * as unifi from './unifi.js';
import * as dns from './dns.js';
import { T } from '../i18n.js';

const PROVIDERS = { opnsense, unifi, dns };
const DAY = 24 * 3600 * 1000;
const TICK = 10 * 1000; // feiner Takt, damit auch „alle 30 Sekunden“ pünktlich läuft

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
  CREATE TABLE IF NOT EXISTS sync_prefs (
    k TEXT PRIMARY KEY,
    v TEXT NOT NULL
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

// Arten von Abweichungen.
//   auto      = Neues/Fehlendes: wird bei „Neues übernehmen“ und „überschreiben“ automatisch übernommen
//   overwrite = bestehenden Wert ändern: nur bei „überschreiben“ – und nur, wenn die Quelle laut Vorrang gewinnt
export const FINDINGS = {
  new_address: { label: 'In Benutzung, nicht im Plan', auto: true },
  status_free: { label: 'Im Plan frei/reserviert, aber in Benutzung', overwrite: true, field: 'status' },
  mac_fill: { label: 'MAC fehlt im Plan', auto: true, field: 'mac' },
  mac_diff: { label: 'MAC weicht ab', overwrite: true, field: 'mac' },
  host_fill: { label: 'Hostname fehlt im Plan', auto: true, field: 'hostname' },
  host_diff: { label: 'Hostname weicht ab', overwrite: true, field: 'hostname' },
  stale: { label: 'Lange nicht mehr gesehen' },
  no_net: { label: 'Gesehen, aber kein passendes Netz im Plan' },
  net_missing: { label: 'Netz fehlt im Plan', auto: true },
  net_vlan: { label: 'VLAN des Netzes fehlt/weicht ab', overwrite: true, field: 'vlan' },
  mac_moved: { label: 'Gerät hat jetzt eine andere IP', auto: true }
};
const ATTRS = ['hostname', 'mac', 'status', 'vlan'];

const MODES = ['manual', 'auto', 'overwrite'];
// Quellen, die zeigen, dass eine Adresse in Benutzung ist (für „Zuletzt gesehen“)
const USAGE_SOURCES = [...new Set(Object.values(PROVIDERS).flatMap(p => Object.entries(p.SOURCES).filter(([, d]) => d.usage).map(([k]) => k)))];
const DEFAULT_LIMITS = { staleDays: 30, keepDays: 90 };

const json = (v, d) => { try { return JSON.parse(v || '') ?? d; } catch { return d; } };
const nowIso = () => new Date().toISOString();
const firstLabel = h => String(h || '').toLowerCase().split('.')[0];

export function createSync({ db, store, journal, checks, secrets, http, logger = console, onFetched = null }) {
  db.exec(SYNC_SCHEMA);
  const { fail } = store.internal;
  const running = new Set();

  // ---------- Integrationen verwalten ----------

  const requireIntegration = id => db.prepare('SELECT * FROM integrations WHERE id = ?').get(Number(id)) || fail(T('Integration nicht gefunden'));
  const providerOf = kind => PROVIDERS[kind] || fail(T('Unbekannte Integration'));
  const configOf = row => (row.config_enc ? secrets.decrypt(row.config_enc) || {} : {});

  // Einstellungen je Integration: Intervall und Modus je Quelle (Standard aus dem Provider), Fristen
  function settingsOf(raw, base, kind) {
    const p = PROVIDERS[kind] || opnsense;
    base ||= { sources: Object.fromEntries(Object.entries(p.SOURCES).map(([k, d]) => [k, { ...d.defaults }])), ...DEFAULT_LIMITS };
    const s = { staleDays: base.staleDays, keepDays: base.keepDays, sources: {} };
    for (const [k, d] of Object.entries(p.SOURCES)) {
      const def = base.sources?.[k] || d.defaults;
      const v = raw?.sources?.[k] || {};
      s.sources[k] = {
        // Minuten; 0,5 = alle 30 Sekunden
        every: (() => { const n = Number(v.every ?? def.every); return n === 0.5 || (Number.isInteger(n) && n >= 0) ? Math.min(10080, n) : def.every; })(),
        mode: MODES.includes(v.mode ?? def.mode) ? (v.mode ?? def.mode) : 'manual'
      };
    }
    s.autoFree = raw?.autoFree !== undefined ? !!raw.autoFree : !!base.autoFree;
    // Filter für Adressen: nur private (RFC 1918, ULA, CGNAT …) und/oder bestimmte Netze/Interfaces auslassen
    s.privateOnly = raw?.privateOnly !== undefined ? !!raw.privateOnly : !!base.privateOnly;
    const ex = raw?.excludeIfaces !== undefined ? raw.excludeIfaces : base.excludeIfaces;
    s.excludeIfaces = (Array.isArray(ex) ? ex : String(ex || '').split(',')).map(x => String(x).trim()).filter(Boolean).slice(0, 50);
    if (raw?.staleDays !== undefined) s.staleDays = raw.staleDays;
    if (raw?.keepDays !== undefined) s.keepDays = raw.keepDays;
    if (raw?.priority) s.priority = raw.priority; // ältere Version: Vorrang je Integration – wird beim ersten Mal in den Bereichs-Vorrang übernommen
    s.staleDays = Math.max(1, Math.min(3650, Number(s.staleDays) || DEFAULT_LIMITS.staleDays));
    s.keepDays = Math.max(s.staleDays, Math.min(3650, Number(s.keepDays) || DEFAULT_LIMITS.keepDays));
    return s;
  }
  const rowSettings = row => settingsOf(json(row.settings, {}), null, row.kind);
  const sourceDef = (kind, src) => PROVIDERS[kind]?.SOURCES?.[src] || {};

  // ---------- Vorrang je Bereich über alle Integrationen ----------
  // Je Attribut eine Reihe aus „manual“ und den Quellen aller Integrationen des Bereichs („<id>:<quelle>“); vorne gewinnt.
  function prioKeys(spaceId, attr) {
    const keys = [];
    for (const r of db.prepare('SELECT id, kind FROM integrations WHERE space_id = ? ORDER BY id').all(spaceId)) {
      for (const [src, d] of Object.entries(PROVIDERS[r.kind]?.SOURCES || {})) if ((d.attrs || []).includes(attr)) keys.push(`${r.id}:${src}`);
    }
    return keys;
  }
  function priorityOf(spaceId) {
    const stored = json(db.prepare('SELECT v FROM sync_prefs WHERE k = ?').get(`prio:${spaceId}`)?.v, null);
    const out = {};
    for (const attr of ATTRS) {
      const valid = ['manual', ...prioKeys(spaceId, attr)];
      let list = Array.isArray(stored?.[attr]) ? stored[attr].filter((k, i, a) => valid.includes(k) && a.indexOf(k) === i) : null;
      if (!list) {
        // Erstbelegung: frühere Einstellung der ersten Integration übernehmen, sonst „Manuell“ vorne
        const first = db.prepare('SELECT id, settings FROM integrations WHERE space_id = ? ORDER BY id').get(spaceId);
        const legacy = first ? json(first.settings, {}).priority?.[attr] : null;
        list = Array.isArray(legacy) ? legacy.map(x => (x === 'manual' ? x : `${first.id}:${x}`)).filter(k => valid.includes(k)) : ['manual'];
      }
      out[attr] = [...list, ...valid.filter(k => !list.includes(k))];
    }
    return out;
  }
  function setPriority(spaceId, body) {
    const cur = priorityOf(spaceId);
    const next = {};
    for (const attr of ATTRS) {
      const want = Array.isArray(body?.[attr]) ? body[attr].map(String) : cur[attr];
      next[attr] = [...want.filter((k, i) => cur[attr].includes(k) && want.indexOf(k) === i), ...cur[attr].filter(k => !want.includes(k))];
    }
    db.prepare('INSERT INTO sync_prefs (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').run(`prio:${spaceId}`, JSON.stringify(next));
    store.note('Abgleich: Vorrang geändert', db.prepare('SELECT name FROM spaces WHERE id = ?').get(spaceId)?.name || '');
    return priorityView(spaceId);
  }
  // Für die Oberfläche: Reihen mit Beschriftung
  function priorityView(spaceId) {
    const names = new Map(db.prepare('SELECT id, kind, name FROM integrations WHERE space_id = ?').all(spaceId).map(r => [String(r.id), r]));
    const label = k => {
      if (k === 'manual') return { key: k, integration: null, source: 'manual' };
      const [id, src] = k.split(':');
      const r = names.get(id);
      return { key: k, integration: r?.name || '?', kind: r?.kind, source: src, label: sourceDef(r?.kind, src).label || src, short: sourceDef(r?.kind, src).short || src };
    };
    const prio = priorityOf(spaceId);
    return { space_id: Number(spaceId), attrs: Object.fromEntries(ATTRS.map(a => [a, prio[a].map(label)]).filter(([a, l]) => l.length > 1)) };
  }

  // Für den Browser: nie das Secret
  function publicOf(row) {
    const cfg = configOf(row);
    const p = providerOf(row.kind);
    const config = {};
    for (const f of p.FIELDS) config[f.key] = f.secret ? undefined : cfg[f.key] ?? (f.type === 'checkbox' ? false : '');
    return {
      id: row.id, kind: row.kind, name: row.name, space_id: row.space_id, enabled: !!row.enabled, created_at: row.created_at,
      config, has_secret: !!cfg.secret, saved: Object.fromEntries(p.FIELDS.filter(f => f.secret).map(f => [f.key, !!cfg[f.key]])),
      settings: rowSettings(row), state: json(row.state, {}),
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
  // Pflichtfelder und Provider-eigene Prüfung
  function checkConfig(kind, cfg) {
    const p = providerOf(kind);
    const missing = p.FIELDS.filter(f => f.required && !cfg[f.key]).map(f => f.label);
    if (missing.length) fail(T('Bitte angeben: {0}', missing.join(', ')));
    const err = p.validate?.(cfg);
    if (err) fail(T(err));
  }

  function create(body) {
    const kind = String(body.kind || 'opnsense');
    providerOf(kind);
    const name = String(body.name || '').trim().slice(0, 60) || providerOf(kind).NAME;
    const cfg = mergedConfig(kind, body.config || {});
    checkConfig(kind, cfg);
    const id = Number(db.prepare('INSERT INTO integrations (kind, name, space_id, config_enc, settings, enabled, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)')
      .run(kind, name, validSpace(body.space_id), secrets.encrypt(cfg), JSON.stringify(settingsOf(body.settings || {}, null, kind)), nowIso()).lastInsertRowid);
    store.note('Integration angelegt', name);
    return publicOf(requireIntegration(id));
  }

  function update(id, body) {
    const row = requireIntegration(id);
    const cfg = body.config ? mergedConfig(row.kind, body.config, configOf(row)) : configOf(row);
    if (body.config) checkConfig(row.kind, cfg);
    const settings = body.settings ? settingsOf(body.settings, rowSettings(row), row.kind) : rowSettings(row);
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
    checkConfig(kind, cfg);
    const client = p.createClient(cfg, http);
    const out = {};
    const spaceId = Number(body.space_id || row?.space_id);
    for (const source of Object.keys(p.SOURCES)) {
      try {
        // Quellen mit Zielen (DNS): zum Testen nur ein paar Adressen
        const r = await client[source](p.SOURCES[source].targets ? { targets: targetsOf(spaceId).slice(0, 8) } : {});
        out[source] = { ok: true, count: r.items.length, note: r.note || '' };
      } catch (err) {
        out[source] = { ok: false, error: err.message };
      }
    }
    return out;
  }

  // Gefilterte Adressen (Einstellungen der Integration): öffentliche bzw. aus ausgeschlossenen Netzen/Interfaces
  function filteredOut(settings, e) {
    if (settings.privateOnly) {
      const a = parseAddr(e.address);
      if (a && /öffentlich/i.test(rangeLabel(a.fam, a.value) || '')) return true; // öffentlich (auch Global Unicast bei IPv6)
    }
    const ex = settings.excludeIfaces.map(x => x.toLowerCase());
    return !!(ex.length && e.iface && ex.includes(String(e.iface).toLowerCase()));
  }

  // Adressen eines Bereichs, die eine Quelle mit Zielen (z. B. DNS) prüft
  const targetsOf = spaceId => db.prepare('SELECT address, family FROM addresses WHERE space_id = ? ORDER BY family, skey').all(Number(spaceId) || 0);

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
    const settings = rowSettings(row);
    const list = sources || Object.keys(p.SOURCES);
    const state = json(row.state, {});
    state.sources ||= {};
    try {
      const client = p.createClient(configOf(row), http);
      for (const source of list) {
        const at = nowIso();
        try {
          const def = p.SOURCES[source] || {};
          const r = await client[source](def.targets ? { targets: targetsOf(row.space_id) } : {});
          db.exec('BEGIN');
          try {
            for (const e of r.items) {
              const a = parseAddr(def.type === 'nets' ? e.network : e.address);
              if (!a) continue;
              if (def.type !== 'nets' && filteredOut(settings, e)) continue;
              if (def.type === 'nets') upsertNet.run(row.id, e.family, e.network, e.prefix, keyOf(a.value), e.iface, e.vlan, e.gateway, at, at);
              else upsertObs.run(row.id, source, e.family, e.address, keyOf(a.value), e.mac, e.hostname, e.iface, e.fixed ? 1 : 0, at, at);
            }
            db.exec('COMMIT');
          } catch (err) { db.exec('ROLLBACK'); throw err; }
          // DNS-Integration: vollen Namen auch in „Reverse-DNS“ eintragen (wie beim Prüfen; ändert sonst nichts)
          if (Array.isArray(r.resolved)) {
            const upd = db.prepare('UPDATE addresses SET dns_name = ?, dns_at = ? WHERE space_id = ? AND family = ? AND skey = ?');
            for (const x of r.resolved) { const a = parseAddr(x.address); if (a) upd.run(x.name, at, row.space_id, x.family, keyOf(a.value)); }
          }
          state.sources[source] = { at, ok: true, count: r.items.length, note: r.note || '' };
        } catch (err) {
          state.sources[source] = { at, ok: false, error: err.message, count: 0 };
        }
      }
      // Was jetzt gefiltert ist, auch aus früheren Abrufen vergessen
      for (const o of db.prepare('SELECT id, address, iface FROM observations WHERE integration_id = ?').all(row.id)) {
        if (filteredOut(settings, o)) db.prepare('DELETE FROM observations WHERE id = ?').run(o.id);
      }
      backfillSources(row);
      // Alte Beobachtungen vergessen
      const cutoff = new Date(Date.now() - settings.keepDays * DAY).toISOString();
      db.prepare('DELETE FROM observations WHERE integration_id = ? AND last_seen < ?').run(row.id, cutoff);
      db.prepare('DELETE FROM observed_nets WHERE integration_id = ? AND last_seen < ?').run(row.id, cutoff);
      // Automatisch übernehmen: Neues bei „Neues übernehmen“/„überschreiben“, Abweichungen nur bei „überschreiben“
      // und nur, wenn die Quelle laut Vorrang gewinnt
      const fetched = new Set(list);
      const modeOf = src => settings.sources[src]?.mode || 'manual';
      const auto = findings(row.id).filter(f => {
        if (f.ignored) return false;
        const def = FINDINGS[f.type];
        if (f.type === 'mac_moved' && !f.autoOk) return false;
        if (def.auto) {
          const srcs = f.type === 'new_address' ? f.sources : [f.src];
          return srcs.some(x => fetched.has(x) && ['auto', 'overwrite'].includes(modeOf(x)));
        }
        if (def.overwrite) return f.wins && fetched.has(f.src) && modeOf(f.src) === 'overwrite';
        if (f.type === 'stale') return settings.autoFree && f.fromSync;
        return false;
      });
      if (auto.length) {
        const r = applyFindings(row.id, auto.map(f => f.key), 'automatisch');
        state.lastAuto = { at: nowIso(), ...r };
      }
      state.lastRun = nowIso();
      return { state };
    } finally {
      running.delete(row.id);
      db.prepare('UPDATE integrations SET state = ? WHERE id = ?').run(JSON.stringify(state), row.id);
      // z. B. DHCP-Auslastung aus den frischen Leases berechnen
      if (onFetched) {
        try { onFetched(row.space_id, list); } catch (err) { logger.warn?.(`[ipam] Nach dem Abruf: ${err.message}`); }
      }
    }
  }

  // ---------- Herkunft nachtragen ----------
  // Einträge, die die Integration früher angelegt hat (origin_id, seitdem nicht von Hand geändert), bekommen die
  // Herkunft ihrer Werte nachträglich – sofern der Wert noch zu einer Beobachtung passt. Kein Eintrag im Verlauf.
  // all: alle Einträge des Bereichs (nicht nur von der Integration angelegte) – „Herkunft zuordnen“
  function backfillSources(row, all = false) {
    const p = providerOf(row.kind);
    const prio = priorityOf(row.space_id);
    const rank = (attr, x) => { const i = prio[attr].indexOf(`${row.id}:${x}`); return i < 0 ? 99 : i; };
    const netSrc = Object.entries(p.SOURCES).find(([, d]) => d.type === 'nets')?.[0] || 'interfaces';
    const obsAt = db.prepare('SELECT * FROM observations WHERE integration_id = ? AND family = ? AND skey = ?');
    const save = (tbl, id, tags) => db.prepare(`UPDATE ${tbl} SET field_src = ? WHERE id = ?`).run(JSON.stringify(tags), id);
    let n = 0;
    const addrList = all ? db.prepare('SELECT * FROM addresses WHERE space_id = ?').all(row.space_id) : db.prepare('SELECT * FROM addresses WHERE origin_id = ?').all(row.id);
    for (const a of addrList) {
      let tags;
      try { tags = JSON.parse(a.field_src || '{}') || {}; } catch { tags = {}; }
      const obs = obsAt.all(row.id, a.family, a.skey);
      if (!obs.length) continue;
      let changed = false;
      for (const field of ['hostname', 'mac']) {
        if (!a[field] || tags[field]) continue;
        const same = v => (field === 'mac' ? v === a.mac : firstLabel(v) === firstLabel(a.hostname));
        const o = obs.filter(x => x[field] && same(x[field]) && (p.SOURCES[x.source]?.attrs || []).includes(field)).sort((x, y) => rank(field, x.source) - rank(field, y.source))[0];
        if (o) { tags[field] = { s: o.source, i: row.id, at: o.last_seen }; changed = true; }
      }
      const use = obs.filter(x => p.SOURCES[x.source]?.usage);
      if (!tags.status && ['used', 'dhcp'].includes(a.status) && use.length) {
        const o = [...use].sort((x, y) => rank('status', x.source) - rank('status', y.source))[0];
        tags.status = { s: o.source, i: row.id, at: o.last_seen };
        changed = true;
      }
      if (changed) { save('addresses', a.id, tags); n++; }
    }
    // Netze mit gleichem Präfix wie ein Interface-Netz: VLAN/Gateway, wenn sie übereinstimmen
    if (all) {
      for (const on of db.prepare('SELECT * FROM observed_nets WHERE integration_id = ?').all(row.id)) {
        const net = db.prepare('SELECT * FROM nets WHERE space_id = ? AND family = ? AND skey = ? AND prefix = ?').get(row.space_id, on.family, on.skey, on.prefix);
        if (!net || net.origin_id === row.id) continue;
        let tags;
        try { tags = JSON.parse(net.field_src || '{}') || {}; } catch { tags = {}; }
        let changed = false;
        if (!tags.vlan_id && on.vlan && net.vlan_id === on.vlan) { tags.vlan_id = { s: netSrc, i: row.id, at: on.last_seen }; changed = true; }
        if (!tags.gateway && on.gateway && net.gateway === on.gateway) { tags.gateway = { s: netSrc, i: row.id, at: on.last_seen }; changed = true; }
        if (changed) { save('nets', net.id, tags); n++; }
      }
    }
    for (const net of db.prepare('SELECT * FROM nets WHERE origin_id = ?').all(row.id)) {
      let tags;
      try { tags = JSON.parse(net.field_src || '{}') || {}; } catch { tags = {}; }
      let changed = false;
      for (const f of ['name', 'vlan_id', 'gateway', 'status']) {
        if (tags[f] || net[f] === null || net[f] === '' || net[f] === undefined) continue;
        tags[f] = { s: netSrc, i: row.id, at: net.updated_at };
        changed = true;
      }
      if (changed) { save('nets', net.id, tags); n++; }
    }
    return n;
  }

  // Herkunft zuordnen: Werte im Bereich, die genau dem entsprechen, was die Quellen melden, gelten ab jetzt als von
  // dort übernommen – bei „Neues + überschreiben“ folgen sie künftigen Änderungen der Quelle. Rückgängig machbar.
  function adoptSources(id) {
    const row = requireIntegration(id);
    const n = journal.run(`${row.name}: Herkunft zugeordnet`, () => backfillSources(row, true));
    store.note(`${row.name}: Herkunft zugeordnet`, `${n} Einträge`);
    return { tagged: n };
  }

  // ---------- Abgleich ----------

  function findings(id) {
    const row = requireIntegration(id);
    const settings = rowSettings(row);
    const staleCut = new Date(Date.now() - settings.staleDays * DAY).toISOString();
    const ignored = new Set(db.prepare('SELECT key FROM sync_ignores WHERE integration_id = ?').all(row.id).map(r => r.key));
    const out = [];
    const add = f => out.push({ ...f, label: FINDINGS[f.type].label, ignored: ignored.has(f.key) });
    const netAt = db.prepare('SELECT * FROM nets WHERE space_id = ? AND family = ? AND skey <= ? AND ekey >= ? ORDER BY prefix DESC LIMIT 1');
    const addrAt = db.prepare('SELECT * FROM addresses WHERE space_id = ? AND family = ? AND skey = ?');
    // Segment einer Adresse: das Netz mit DHCP-Scope (falls vorhanden), sonst das innerste Netz
    const scopeNetAt = db.prepare(`SELECT n.* FROM nets n JOIN dhcp_scopes d ON d.net_id = n.id
      WHERE n.space_id = ? AND n.family = ? AND n.skey <= ? AND n.ekey >= ? ORDER BY n.prefix DESC LIMIT 1`);
    const segAt = (space, fam, skey) => scopeNetAt.get(space, fam, skey, skey) || netAt.get(space, fam, skey, skey);

    // Beobachtungen je Adresse zusammenfassen; je Attribut gilt die Quelle mit dem höchsten Vorrang –
    // über alle Integrationen des Bereichs („<integration>:<quelle>“, dazu „manual“)
    const p = providerOf(row.kind);
    const prio = priorityOf(row.space_id);
    const keyOfSrc = src => `${row.id}:${src}`;
    const rank = (attr, k) => { const i = prio[attr].indexOf(k); return i < 0 ? 99 : i; };
    const ownerKey = tag => (tag ? (tag.i ? `${tag.i}:${tag.s}` : tag.s) : null);
    const usage = src => !!p.SOURCES[src]?.usage;
    const byAddr = new Map();
    for (const o of db.prepare('SELECT * FROM observations WHERE integration_id = ?').all(row.id)) {
      const k = `${o.family}:${o.skey}`;
      (byAddr.get(k) || byAddr.set(k, []).get(k)).push(o);
    }
    const best = (obs, attr, field) => {
      const c = obs.filter(o => o[field] && (p.SOURCES[o.source]?.attrs || []).includes(attr)).sort((a, b) => rank(attr, keyOfSrc(a.source)) - rank(attr, keyOfSrc(b.source)))[0];
      return c ? { value: c[field], src: c.source } : { value: '', src: '' };
    };
    // Gewinnt die Quelle gegen den bisherigen Wert? Unbeschriftete Werte gelten als manuell.
    // other = der Wert gehört einer anderen Integration mit höherem Vorrang → gar nicht melden (die andere ist maßgeblich)
    const judge = (attr, src, planRow, field) => {
      let tags;
      try { tags = JSON.parse(planRow.field_src || '{}'); } catch { tags = {}; }
      const owner = ownerKey(tags[field]) || (planRow[field] !== null && planRow[field] !== undefined && planRow[field] !== '' ? 'manual' : null);
      const win = !owner || rank(attr, keyOfSrc(src)) <= rank(attr, owner);
      return { owner, wins: win, other: !win && owner !== 'manual' && !owner.startsWith(`${row.id}:`) };
    };
    const hexOf = v => String(v || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
    const sameMac = db.prepare("SELECT address, family, skey, mac, dhcp_res FROM addresses WHERE space_id = ? AND family = ? AND skey >= ? AND skey <= ? AND mac != ''");
    const st = json(row.state, {});
    const arpNow = (fam, skey) => (byAddr.get(`${fam}:${skey}`) || []).some(o => p.SOURCES[o.source]?.usage && !p.SOURCES[o.source]?.dhcp
      && st.sources?.[o.source]?.ok && o.last_seen >= st.sources[o.source].at);
    const macElsewhere = (net, macValue, address, obs) => {
      const h = hexOf(macValue);
      const others = sameMac.all(row.space_id, net.family, net.skey, net.ekey).filter(x => x.address !== address && hexOf(x.mac) === h);
      if (!others.length) return false;
      // Reservierung vorhanden, oder das Gerät antwortet gerade (ARP) unter der anderen Adresse und hier gibt es nur den Lease
      const onlyLease = !obs.some(o => p.SOURCES[o.source]?.usage && !p.SOURCES[o.source]?.dhcp);
      return others.some(x => x.dhcp_res) || (onlyLease && others.some(x => arpNow(x.family, x.skey)));
    };
    for (const obs of byAddr.values()) {
      const o0 = obs[0];
      const use = obs.filter(o => usage(o.source));
      const m = {
        family: o0.family, skey: o0.skey, address: o0.address,
        sources: [...new Set(obs.map(o => o.source))],
        last_seen: use.reduce((x, o) => (o.last_seen > x ? o.last_seen : x), ''),
        iface: obs.find(o => o.iface)?.iface || ''
      };
      const host = best(obs, 'hostname', 'hostname');
      const mac = best(obs, 'mac', 'mac');
      // Status „in Benutzung“: aus der vordersten Quelle, die Benutzung zeigt; DHCP-Quelle ohne feste Zuordnung → dhcp
      const stObs = [...use].sort((a, b) => rank('status', keyOfSrc(a.source)) - rank('status', keyOfSrc(b.source)))[0];
      const stSrc = stObs?.source || '';
      const inUse = stObs && p.SOURCES[stSrc]?.dhcp && !stObs.fixed ? 'dhcp' : 'used';
      const seen = { mac: mac.value, hostname: host.value, iface: m.iface, last_seen: m.last_seen || obs.reduce((x, o) => (o.last_seen > x ? o.last_seen : x), ''),
        sources: m.sources, fixed: obs.some(o => o.fixed), src: { mac: mac.src, hostname: host.src, status: stSrc }, status: inUse };
      const base = { address: m.address, family: m.family, sources: m.sources, seen };
      const addr = addrAt.get(row.space_id, m.family, m.skey);
      const inUseNow = use.length > 0 && m.last_seen >= staleCut;
      if (!addr) {
        if (!inUseNow) continue; // nur Hostnamen (z. B. DNS) oder lange nicht gesehen: nichts anlegen
        const net = netAt.get(row.space_id, m.family, m.skey, m.skey);
        // Alter Lease eines Geräts, das im Netz schon unter einer anderen Adresse geführt wird (Reservierung,
        // oder nur noch der DHCP-Lease ohne ARP) – nicht wieder anlegen
        const seg = net ? segAt(row.space_id, m.family, m.skey) : null;
        if (seg && mac.value && macElsewhere(seg, mac.value, m.address, obs)) continue;
        if (net) add({ ...base, type: 'new_address', key: `new_address|${m.address}`, net: `${net.network}/${net.prefix}`, net_id: net.id });
        else add({ ...base, type: 'no_net', key: `no_net|${m.address}` });
        continue;
      }
      // Alter Lease eines umgezogenen Geräts: nichts wieder befüllen (das erledigt „Gerät hat jetzt eine andere IP“)
      if (mac.value && !addr.dhcp_res) {
        const seg = segAt(row.space_id, m.family, m.skey);
        if (seg && macElsewhere(seg, mac.value, m.address, obs)) continue;
      }
      const plan = { id: addr.id, hostname: addr.hostname, mac: addr.mac, status: addr.status };
      const b = { ...base, plan, addr_id: addr.id };
      if (use.length && m.last_seen < staleCut) {
        if (['used', 'dhcp'].includes(addr.status)) {
          // automatisch freigeben nur, wenn der Status aus dem Abgleich stammt (nicht von Hand gesetzt)
          let tags;
          try { tags = JSON.parse(addr.field_src || '{}'); } catch { tags = {}; }
          add({ ...b, type: 'stale', key: `stale|${m.address}|${m.last_seen.slice(0, 10)}`, owner: ownerKey(tags.status) || 'manual', fromSync: !!tags.status });
        }
        continue;
      }
      const diff = (type, attr, field, src, extraKey) => {
        const j = judge(attr, src, addr, field);
        if (!j.other) add({ ...b, type, key: `${type}|${m.address}${extraKey ? `|${extraKey}` : ''}`, src, owner: j.owner, wins: j.wins });
      };
      if (inUseNow && ['free', 'reserved'].includes(addr.status)) diff('status_free', 'status', 'status', stSrc);
      if (mac.value && !addr.mac) add({ ...b, type: 'mac_fill', key: `mac_fill|${m.address}|${mac.value}`, src: mac.src });
      else if (mac.value && addr.mac && mac.value !== addr.mac) diff('mac_diff', 'mac', 'mac', mac.src, mac.value);
      // Gehört die Adresse zu einem Gerät, kommt der Name vom Gerät (Netzplan führend) – keine Hostnamen-Vorschläge
      if (addr.device_id) { /* Name aus dem Gerät */ } else if (host.value && !addr.hostname) add({ ...b, type: 'host_fill', key: `host_fill|${m.address}|${host.value}`, src: host.src });
      else if (host.value && addr.hostname && host.value !== addr.hostname
        && (firstLabel(host.value) !== firstLabel(addr.hostname) || p.SOURCES[host.src]?.exactName)) diff('host_diff', 'hostname', 'hostname', host.src, host.value);
    }
    // Eine MAC gehört je Netz zu einer IP: Gerät hat die Adresse gewechselt (z. B. neue Reservierung) → alter Eintrag ist überholt
    macMoves(row, add, segAt);
    // Netze (Interfaces bzw. UniFi-Netze)
    const netSrc = Object.entries(p.SOURCES).find(([, d]) => d.type === 'nets')?.[0] || 'interfaces';
    for (const on of db.prepare('SELECT * FROM observed_nets WHERE integration_id = ?').all(row.id)) {
      const cidr = `${on.network}/${on.prefix}`;
      const seen = { iface: on.iface, vlan: on.vlan, gateway: on.gateway, last_seen: on.last_seen, sources: [netSrc], src: { vlan: netSrc } };
      const net = db.prepare('SELECT * FROM nets WHERE space_id = ? AND family = ? AND skey = ? AND prefix = ?').get(row.space_id, on.family, on.skey, on.prefix);
      if (!net) add({ type: 'net_missing', key: `net_missing|${cidr}`, address: cidr, family: on.family, sources: [netSrc], seen, src: netSrc });
      else if (on.vlan && net.vlan_id !== on.vlan) {
        const j = judge('vlan', netSrc, net, 'vlan_id');
        if (!j.other) add({ type: 'net_vlan', key: `net_vlan|${cidr}|${on.vlan}`, address: cidr, family: on.family, sources: [netSrc], seen, net_id: net.id, plan: { vlan_id: net.vlan_id }, src: netSrc, owner: j.owner, wins: j.wins });
      }
    }
    return out;
  }

  // Gleiche MAC an mehreren Adressen desselben Netzes. Maßgeblich ist die Adresse, unter der das Gerät jetzt
  // gesehen wird (im letzten Abruf): eine Reservierung vor ARP vor dem jüngsten Lease. Die anderen sind überholt.
  // Automatisch bereinigt wird nur, wenn das sicher ist: die Reservierung ist in Benutzung oder der alte Eintrag
  // wird gar nicht mehr gesehen – und er ist nicht von Hand gepflegt (aus dem Abgleich angelegt oder Status DHCP).
  function macMoves(row, add, segAt) {
    const p = providerOf(row.kind);
    const state = json(row.state, {});
    const hex = m => String(m || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
    const obsAt = db.prepare('SELECT * FROM observations WHERE integration_id = ? AND family = ? AND skey = ?');
    const groups = new Map();
    for (const a of db.prepare("SELECT * FROM addresses WHERE space_id = ? AND mac != ''").all(row.space_id)) {
      const h = hex(a.mac);
      if (h.length !== 12) continue;
      const net = segAt(row.space_id, a.family, a.skey);
      if (!net) continue;
      const k = `${net.id}|${h}`;
      (groups.get(k) || groups.set(k, []).get(k)).push(a);
    }
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const info = list.map(a => {
        const obs = obsAt.all(row.id, a.family, a.skey).filter(o => p.SOURCES[o.source]?.usage);
        // „jetzt“ = im letzten erfolgreichen Abruf der Quelle dabei
        const now = obs.filter(o => state.sources?.[o.source]?.ok && o.last_seen >= state.sources[o.source].at);
        return {
          a, now, current: now.length > 0, arp: now.some(o => !p.SOURCES[o.source]?.dhcp),
          first: obs.reduce((x, o) => (!x || o.first_seen < x ? o.first_seen : x), ''),
          last: obs.reduce((x, o) => (o.last_seen > x ? o.last_seen : x), '')
        };
      });
      const cur = info.filter(x => x.current);
      if (!cur.length) continue;
      const winner = cur.find(x => x.a.dhcp_res) || (cur.length === 1 ? cur[0] : null)
        || cur.filter(x => x.arp).sort((x, y) => (y.first > x.first ? 1 : -1))[0] || [...cur].sort((x, y) => (y.first > x.first ? 1 : -1))[0];
      if (!winner) continue;
      for (const x of info.filter(y => y !== winner && !y.a.dhcp_res)) {
        let tags;
        try { tags = JSON.parse(x.a.field_src || '{}'); } catch { tags = {}; }
        const fromSync = !!x.a.origin_id || x.a.status === 'dhcp' || !!tags.status;
        const safe = (winner.a.dhcp_res && winner.current) || !x.current;
        const src = winner.now[0]?.source || '';
        add({
          type: 'mac_moved', key: `mac_moved|${x.a.address}|${winner.a.address}`, address: x.a.address, family: x.a.family, addr_id: x.a.id,
          sources: [...new Set(winner.now.map(o => o.source))], src, autoOk: fromSync && safe,
          plan: { id: x.a.id, hostname: x.a.hostname, mac: x.a.mac, status: x.a.status },
          seen: { mac: winner.a.mac, hostname: winner.a.hostname, last_seen: winner.last, moved_to: winner.a.address, still: x.current, src: {} },
          remove: !!x.a.origin_id && !x.a.description
        });
      }
    }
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
              status: f.seen.status, __origin: row.id, __srcInt: row.id,
              __src: { hostname: f.seen.hostname ? f.seen.src.hostname : '', mac: f.seen.mac ? f.seen.src.mac : '', status: f.seen.src.status }
            });
          } else if (f.type === 'net_missing') {
            const net = store.createNet({
              space_id: row.space_id, cidr: f.address, name: f.seen.iface, status: 'assigned',
              ...(f.seen.vlan ? { vlan_id: f.seen.vlan } : {}), gateway: f.seen.gateway,
              __srcInt: row.id, __src: { name: f.src, vlan_id: f.seen.vlan ? f.src : '', gateway: f.seen.gateway ? f.src : '', status: f.src }
            });
            db.prepare('UPDATE nets SET origin_id = ? WHERE id = ?').run(row.id, net.id);
          } else if (f.type === 'mac_moved') {
            // Überholt: von der Integration angelegt und ohne Beschreibung → löschen, sonst frei und ohne MAC/Hostname
            const cur = requireAddress(f.addr_id);
            if (f.remove) store.removeAddress(cur.id);
            else applyAddress(cur, { status: 'free', mac: '', hostname: '', __sync: true, __srcInt: row.id, __src: {} });
          } else if (f.type === 'net_vlan') {
            applyUpdate(requireNet(f.net_id), { vlan_id: f.seen.vlan, __sync: true, __srcInt: row.id, __src: { vlan_id: f.src } });
          } else {
            const cur = requireAddress(f.addr_id);
            const body = {
              status_free: { status: f.seen.status },
              mac_fill: { mac: f.seen.mac }, mac_diff: { mac: f.seen.mac },
              host_fill: { hostname: f.seen.hostname }, host_diff: { hostname: f.seen.hostname },
              stale: { status: 'free' }
            }[f.type];
            const field = FINDINGS[f.type].field;
            const src = field ? f.seen.src?.[field] : '';
            // „Lange nicht gesehen“ → frei: kein Wert der Quelle mehr
            applyAddress(cur, { ...body, __sync: true, __srcInt: row.id, __src: src ? { [field]: src } : {} });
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
      FROM observations o JOIN integrations i ON i.id = o.integration_id
      WHERE o.source IN (${USAGE_SOURCES.map(() => '?').join(',')}) GROUP BY i.space_id, o.family, o.skey`).all(...USAGE_SOURCES);
  }

  function list() {
    return db.prepare('SELECT * FROM integrations ORDER BY id').all().map(r => {
      const p = publicOf(r);
      const f = findings(r.id).filter(x => !x.ignored);
      return { ...p, open: f.length };
    });
  }

  const kinds = () => Object.entries(PROVIDERS).map(([id, p]) => ({ id, name: p.NAME, description: p.DESCRIPTION, hint: p.HINT || '', fields: p.FIELDS, sources: p.SOURCES }));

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
      const settings = rowSettings(row);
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
  // Herkunftsmarken an leeren Werten bzw. am Status „frei“ entfernen (Altlasten früherer Versionen)
  function cleanEmptySources() {
    let n = 0;
    for (const a of db.prepare("SELECT id, mac, hostname, status, field_src FROM addresses WHERE field_src NOT IN ('', '{}')").all()) {
      let map;
      try { map = JSON.parse(a.field_src) || {}; } catch { continue; }
      const before = JSON.stringify(map);
      if (map.mac && !a.mac) delete map.mac;
      if (map.hostname && !a.hostname) delete map.hostname;
      if (map.status && a.status === 'free') delete map.status;
      const after = JSON.stringify(map);
      if (after !== before) { db.prepare('UPDATE addresses SET field_src = ? WHERE id = ?').run(after, a.id); n++; }
    }
    return n;
  }

  function start() {
    if (timer) return;
    try { const n = cleanEmptySources(); if (n) logger.log?.(`Netzplan: Herkunftsmarken an ${n} leeren Werten entfernt`); } catch (err) { logger.error(err.message); }
    for (const r of db.prepare('SELECT * FROM integrations').all()) {
      try { const n = backfillSources(r); if (n) logger.log?.(`Netzplan: Herkunft für ${n} Einträge von „${r.name}“ nachgetragen`); } catch (err) { logger.error(err.message); }
    }
    timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try { await tick(); } finally { busy = false; }
    }, TICK);
    timer.unref?.();
  }

  return {
    kinds, list, create, update, remove, test, fetchNow, findings, applyFindings, ignore, seen, adoptSources, priorityView, setPriority,
    schedules, createSchedule, updateSchedule, removeSchedule, runSchedule, start
  };
}

