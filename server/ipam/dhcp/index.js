// DHCP im Netzplan: Scopes (je Netz), Pools, Reservierungen, Auslastung und Abgleich mit DHCP-Servern.
//
// Der Netzplan ist führend: Scopes und Reservierungen werden hier gepflegt und auf Knopfdruck (mit Vorschau)
// zum DHCP-Server übertragen. Die Auslastung kommt aus den Leases, die die Integrationen ohnehin abholen,
// funktioniert also mit jedem DHCP-Dienst, der Leases liefert (ISC, Kea, Dnsmasq …).
//
// DHCP-Server sind Treiber (siehe kea-opnsense.js) – weitere (z. B. Microsoft DHCP) kommen als eigene Datei dazu
// und werden unten in DRIVERS eingetragen.
import crypto from 'node:crypto';
import { parseAddr, fmt, maskOf } from '../../../public/ipcore.js';
import { T, raw } from '../i18n.js';
import * as keaOpnsense from './kea-opnsense.js';

// Integration (Art) -> Treiber; aktiv, wenn in der Integration „DHCP verwalten“ eingeschaltet ist
const DRIVERS = { opnsense: keaOpnsense };

export const DHCP_SCHEMA = `
  CREATE TABLE IF NOT EXISTS dhcp_scopes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    net_id     INTEGER NOT NULL UNIQUE,
    server_id  INTEGER,
    name       TEXT NOT NULL DEFAULT '',
    gateway    TEXT NOT NULL DEFAULT '',
    dns        TEXT NOT NULL DEFAULT '',
    domain     TEXT NOT NULL DEFAULT '',
    lease_time INTEGER,
    pools      TEXT NOT NULL DEFAULT '[]',
    warn_pct   INTEGER NOT NULL DEFAULT 85,
    full_ok    INTEGER NOT NULL DEFAULT 0,
    remote_id  TEXT NOT NULL DEFAULT '',
    pushed     TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS dhcp_usage (
    scope_id INTEGER NOT NULL,
    hour     TEXT NOT NULL,
    max_used INTEGER NOT NULL,
    size     INTEGER NOT NULL,
    PRIMARY KEY (scope_id, hour)
  );
  -- Entscheidungen „so lassen“ für Dinge, die nur auf dem DHCP-Server stehen (zählen dann nicht mehr als offen)
  CREATE TABLE IF NOT EXISTS dhcp_ignores (
    server_id INTEGER NOT NULL,
    key       TEXT NOT NULL,
    at        TEXT NOT NULL,
    PRIMARY KEY (server_id, key)
  );
  -- Zustand der DHCP-Server fürs Dashboard (alle 5 Minuten): Kea läuft?, CPU, Speicher, Platte
  CREATE TABLE IF NOT EXISTS dhcp_health (
    server_id INTEGER NOT NULL,
    at        TEXT NOT NULL,
    data      TEXT NOT NULL,
    PRIMARY KEY (server_id, at)
  );
  CREATE TABLE IF NOT EXISTS dhcp_current (
    scope_id INTEGER PRIMARY KEY,
    at       TEXT NOT NULL,
    used     INTEGER NOT NULL,
    size     INTEGER NOT NULL
  );
`;

const KEEP_DAYS = 400; // Stundenwerte gut ein Jahr behalten
const json = (v, d) => { try { return JSON.parse(v || '') ?? d; } catch { return d; } };
const nowIso = () => new Date().toISOString();
const v4 = ip => { const a = parseAddr(String(ip || '').trim()); return a && a.fam.v === 4 ? a : null; };
const ipList = v => (Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/)).map(s => String(s).trim()).filter(Boolean);

const AUTO_DELAY = 3000; // Änderungen kurz sammeln (z. B. mehrere Reservierungen hintereinander)

export function createDhcp({ db, store, journal, secrets, http, logger = console, onChange = () => {} }) {
  const { fail } = store.internal;
  const note = (a, d) => store.note(a, d);

  const requireScope = id => db.prepare('SELECT * FROM dhcp_scopes WHERE id = ?').get(Number(id)) || fail(T('DHCP-Scope nicht gefunden'));
  const netRow = id => db.prepare('SELECT * FROM nets WHERE id = ?').get(Number(id));
  const netLabel = n => `${n.network}/${n.prefix}`;
  const poolsOf = s => json(s.pools, []);

  // Host-Bereich eines IPv4-Netzes (ohne Netz-/Broadcast-Adresse, außer /31 und /32 oder „nutzbar“)
  function hostRange(net) {
    const a = v4(net.network);
    const size = 1n << BigInt(32 - net.prefix);
    const edges = net.prefix < 31 && !net.edges_usable;
    return { first: edges ? a.value + 1n : a.value, last: edges ? a.value + size - 2n : a.value + size - 1n, fam: a.fam };
  }
  const poolSize = pools => pools.reduce((n, [f, t]) => { const a = v4(f); const b = v4(t); return a && b ? n + Number(b.value - a.value + 1n) : n; }, 0);
  const inPools = (pools, value) => pools.some(([f, t]) => { const a = v4(f); const b = v4(t); return a && b && value >= a.value && value <= b.value; });

  // ---------- Prüfen und Speichern ----------

  function attrs(body, net, cur = {}) {
    const hr = hostRange(net);
    const inNet = (ip, what) => {
      const a = v4(ip);
      if (!a) fail(T('{0}: keine gültige IPv4-Adresse', raw(ip)));
      if (a.value < hr.first || a.value > hr.last) fail(T('{0} „{1}“ liegt nicht im Netz {2}', what, raw(ip), raw(netLabel(net))));
      return a;
    };
    const has = k => k in body;
    const out = {
      name: has('name') ? String(body.name || '').trim().slice(0, 80) : cur.name ?? '',
      grp: has('grp') ? String(body.grp || '').trim().slice(0, 40) : cur.grp ?? '',
      gateway: has('gateway') ? String(body.gateway || '').trim() : cur.gateway ?? '',
      dns: has('dns') ? ipList(body.dns).join(',') : cur.dns ?? '',
      domain: has('domain') ? String(body.domain || '').trim().slice(0, 200) : cur.domain ?? '',
      lease_time: has('lease_time') ? (body.lease_time === '' || body.lease_time === null ? null : Number(body.lease_time)) : cur.lease_time ?? null,
      warn_pct: has('warn_pct') ? Number(body.warn_pct) : cur.warn_pct ?? 85,
      full_ok: has('full_ok') ? (body.full_ok ? 1 : 0) : cur.full_ok ?? 0,
      server_id: has('server_id') ? (body.server_id ? Number(body.server_id) : null) : cur.server_id ?? null
    };
    const gw = out.gateway ? inNet(out.gateway, T('Gateway')) : null;
    for (const d of ipList(out.dns)) if (!v4(d)) fail(T('DNS-Server „{0}“ ist keine IPv4-Adresse', raw(d)));
    if (out.lease_time !== null && !(Number.isInteger(out.lease_time) && out.lease_time >= 60 && out.lease_time <= 31536000)) fail(T('Lease-Zeit zwischen 60 Sekunden und 1 Jahr'));
    if (!(Number.isInteger(out.warn_pct) && out.warn_pct >= 1 && out.warn_pct <= 100)) fail(T('Warnschwelle zwischen 1 und 100 %'));
    if (out.server_id !== null && !servers().some(s => s.id === out.server_id)) fail(T('DHCP-Server nicht gefunden'));
    // Pools: [von, bis] im Netz, ohne Gateway, nicht überlappend
    const raw_pools = has('pools') ? body.pools : poolsOf(cur);
    const pools = (Array.isArray(raw_pools) ? raw_pools : []).map(p => (Array.isArray(p) ? p : [p?.from, p?.to])).filter(([f, t]) => f || t);
    if (!pools.length) fail(T('Mindestens einen Pool (von – bis) angeben'));
    const ranges = pools.map(([f, t]) => {
      const a = inNet(f, T('Pool-Beginn'));
      const b = inNet(t, T('Pool-Ende'));
      if (a.value > b.value) fail(T('Pool {0} – {1}: Beginn liegt nach dem Ende', raw(f), raw(t)));
      if (gw && gw.value >= a.value && gw.value <= b.value) fail(T('Das Gateway {0} liegt im Pool {1} – {2}', raw(out.gateway), raw(f), raw(t)));
      return [a.value, b.value, fmt(a.fam, a.value), fmt(b.fam, b.value)];
    }).sort((x, y) => (x[0] < y[0] ? -1 : 1));
    for (let i = 1; i < ranges.length; i++) if (ranges[i][0] <= ranges[i - 1][1]) fail(T('Pools {0} und {1} überschneiden sich', raw(`${ranges[i - 1][2]}–${ranges[i - 1][3]}`), raw(`${ranges[i][2]}–${ranges[i][3]}`)));
    out.pools = JSON.stringify(ranges.map(r => [r[2], r[3]]));
    return out;
  }

  function create(body) {
    const net = netRow(body.net_id) || fail(T('Netz nicht gefunden'));
    if (net.family !== 4) fail(T('DHCP-Scopes gibt es vorerst nur für IPv4-Netze'));
    if (db.prepare('SELECT is_template FROM spaces WHERE id = ?').get(net.space_id)?.is_template) fail(T('Vorlagen können keinen DHCP-Scope haben'));
    if (db.prepare('SELECT 1 FROM dhcp_scopes WHERE net_id = ?').get(net.id)) fail(T('{0} hat schon einen DHCP-Scope', raw(netLabel(net))));
    const a = attrs({ gateway: net.gateway || '', name: net.name || '', ...body }, net);
    const id = Number(db.prepare(`INSERT INTO dhcp_scopes (net_id, server_id, name, grp, gateway, dns, domain, lease_time, pools, warn_pct, full_ok, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(net.id, a.server_id, a.name, a.grp, a.gateway, a.dns, a.domain, a.lease_time, a.pools, a.warn_pct, a.full_ok, nowIso()).lastInsertRowid);
    note('DHCP-Scope angelegt', netLabel(net));
    refreshCurrent(net.space_id);
    return publicScope(requireScope(id));
  }

  function update(id, body) {
    const s = requireScope(id);
    const net = netRow(s.net_id) || fail(T('Netz nicht gefunden'));
    const a = attrs(body, net, s);
    db.prepare(`UPDATE dhcp_scopes SET server_id = ?, name = ?, grp = ?, gateway = ?, dns = ?, domain = ?, lease_time = ?, pools = ?, warn_pct = ?, full_ok = ?, updated_at = ? WHERE id = ?`)
      .run(a.server_id, a.name, a.grp, a.gateway, a.dns, a.domain, a.lease_time, a.pools, a.warn_pct, a.full_ok, nowIso(), s.id);
    note('DHCP-Scope geändert', netLabel(net));
    refreshCurrent(net.space_id);
    return publicScope(requireScope(s.id));
  }

  // Mehrere Scopes auf einmal: nur die angegebenen Felder (z. B. Lease-Zeit, Domain, DNS, Gruppe) – eine Aktion
  const BULK_FIELDS = ['lease_time', 'domain', 'dns', 'warn_pct', 'full_ok', 'server_id', 'grp'];
  function bulk(body) {
    const ids = Array.isArray(body.ids) ? body.ids.map(Number) : [];
    if (!ids.length) fail(T('Keine Scopes ausgewählt'));
    const changes = Object.fromEntries(Object.entries(body.changes || {}).filter(([k]) => BULK_FIELDS.includes(k)));
    if (!Object.keys(changes).length) fail(T('Nichts zum Ändern ausgewählt'));
    note('DHCP-Scopes gemeinsam geändert', `${ids.length} Scopes: ${Object.keys(changes).join(', ')}`);
    for (const id of ids) update(id, changes);
    return { updated: ids.length };
  }

  // Scope löschen: Reservierungsmarken im Netz entfallen mit
  function remove(id) {
    const s = requireScope(id);
    const net = netRow(s.net_id);
    // Bei „sofort übertragen“ auch auf dem Server löschen (nach dem Speichern, siehe autoPush)
    if (s.server_id && s.remote_id) pendingDeletes.push({ server_id: s.server_id, remote_id: s.remote_id });
    if (net) db.prepare('UPDATE addresses SET dhcp_res = 0 WHERE space_id = ? AND family = 4 AND skey >= ? AND skey <= ? AND dhcp_res = 1').run(net.space_id, net.skey, net.ekey);
    db.prepare('DELETE FROM dhcp_scopes WHERE id = ?').run(s.id);
    db.prepare('DELETE FROM dhcp_current WHERE scope_id = ?').run(s.id);
    note('DHCP-Scope gelöscht', net ? netLabel(net) : `#${s.id}`);
    return { ok: true, remote: !!s.remote_id };
  }

  // Vorschlag für einen neuen Scope: größter freier zusammenhängender Block ohne Gateway und belegte Adressen
  function suggest(netId) {
    const net = netRow(netId) || fail(T('Netz nicht gefunden'));
    if (net.family !== 4) fail(T('DHCP-Scopes gibt es vorerst nur für IPv4-Netze'));
    const hr = hostRange(net);
    const taken = new Set(db.prepare("SELECT address FROM addresses WHERE space_id = ? AND family = 4 AND skey >= ? AND skey <= ? AND status != 'free'")
      .all(net.space_id, net.skey, net.ekey).map(r => v4(r.address).value));
    const gateway = net.gateway || (net.prefix < 31 ? fmt(hr.fam, hr.first) : '');
    if (v4(gateway)) taken.add(v4(gateway).value);
    // Lücken zwischen belegten Adressen (sortiert) – auch für große Netze schnell
    const sorted = [...taken].filter(v => v >= hr.first && v <= hr.last).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    let best = null;
    let prev = hr.first - 1n;
    for (const v of [...sorted, hr.last + 1n]) {
      if (v - prev > 1n && (!best || v - prev - 1n > best[1] - best[0] + 1n)) best = [prev + 1n, v - 1n];
      prev = v;
    }
    // Sehr große Netze: Vorschlag auf 1024 Adressen begrenzen
    if (best && best[1] - best[0] > 1023n) best = [best[0], best[0] + 1023n];
    return {
      name: net.name || '', gateway,
      pools: best ? [[fmt(hr.fam, best[0]), fmt(hr.fam, best[1])]] : [],
      servers: servers().filter(sv => sv.space_id === net.space_id).map(sv => ({ id: sv.id, name: sv.name }))
    };
  }

  // ---------- Reservierungen (Eigenschaft der Adresse) ----------

  const scopeOfAddr = a => db.prepare(`SELECT s.* FROM dhcp_scopes s JOIN nets n ON n.id = s.net_id
    WHERE n.space_id = ? AND n.family = 4 AND n.skey <= ? AND n.ekey >= ? ORDER BY n.prefix DESC LIMIT 1`).get(a.space_id, a.skey, a.skey);

  // mode: keep = Reservierung auf der jetzigen IP; move = auf die nächste freie Adresse außerhalb der Pools
  function reserve(body) {
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 4096) : [];
    if (!ids.length) fail(T('Keine Adressen ausgewählt'));
    const out = { reserved: 0, moved: [] };
    const plannedTaken = new Set();
    for (const id of ids) {
      const a = db.prepare('SELECT * FROM addresses WHERE id = ?').get(Number(id)) || fail(T('Adresse nicht gefunden'));
      if (!a.mac) fail(T('{0}: ohne MAC-Adresse keine Reservierung möglich', raw(a.address)));
      const scope = scopeOfAddr(a) || fail(T('{0}: das Netz hat keinen DHCP-Scope', raw(a.address)));
      const pools = poolsOf(scope);
      const dupe = db.prepare('SELECT address FROM addresses WHERE space_id = ? AND id != ? AND dhcp_res = 1 AND mac = ?').get(a.space_id, a.id, a.mac);
      if (dupe) fail(T('MAC {0} ist schon für {1} reserviert', raw(a.mac), raw(dupe.address)));
      // Ziel: so behalten, nächste freie Adresse außerhalb der Pools (move) oder eine gewählte Adresse (to, nur einzeln)
      const net = netRow(scope.net_id);
      const hr = hostRange(net);
      const gw = v4(scope.gateway || net.gateway)?.value;
      let target = null;
      if (body.mode === 'to') {
        if (ids.length !== 1) fail(T('Eine bestimmte Adresse geht nur für eine einzelne Reservierung'));
        const want = v4(body.ip) || fail(T('{0}: keine gültige IPv4-Adresse', raw(body.ip || '')));
        if (want.value < hr.first || want.value > hr.last) fail(T('{0} „{1}“ liegt nicht im Netz {2}', T('Adresse'), raw(body.ip), raw(netLabel(net))));
        if (want.value === gw) fail(T('{0} ist das Gateway', raw(body.ip)));
        const other = db.prepare('SELECT * FROM addresses WHERE space_id = ? AND family = 4 AND address = ?').get(a.space_id, fmt(want.fam, want.value));
        if (other && other.id !== a.id && other.status !== 'free' && other.mac && other.mac.toLowerCase() !== a.mac.toLowerCase()) {
          fail(T('{0} ist schon belegt ({1})', raw(other.address), raw(other.hostname || other.mac)));
        }
        if (want.value !== v4(a.address).value) target = want.value;
      } else if (body.mode === 'move' && inPools(pools, v4(a.address).value)) {
        const used = new Set(db.prepare("SELECT address FROM addresses WHERE space_id = ? AND family = 4 AND skey >= ? AND skey <= ? AND status != 'free'")
          .all(net.space_id, net.skey, net.ekey).map(r => v4(r.address).value));
        for (let v = hr.first; v <= hr.last; v++) {
          if (used.has(v) || plannedTaken.has(v) || v === gw || inPools(pools, v)) continue;
          target = v;
          break;
        }
        if (target === null) fail(T('{0}: keine freie Adresse außerhalb der Pools', raw(netLabel(net))));
      }
      if (target !== null) {
        plannedTaken.add(target);
        const ip = fmt(v4(a.address).fam, target);
        const existing = db.prepare('SELECT * FROM addresses WHERE space_id = ? AND family = 4 AND address = ?').get(a.space_id, ip);
        if (existing) {
          store.internal.applyAddress(existing, { hostname: a.hostname, mac: a.mac, description: a.description || existing.description, status: 'used' });
          db.prepare('UPDATE addresses SET dhcp_res = 1 WHERE id = ?').run(existing.id);
        } else {
          const n = store.createAddress({ space_id: a.space_id, address: ip, hostname: a.hostname, mac: a.mac, description: a.description, status: 'used' });
          db.prepare('UPDATE addresses SET dhcp_res = 1 WHERE id = ?').run(n.id);
        }
        out.moved.push({ from: a.address, to: ip });
      } else {
        db.prepare('UPDATE addresses SET dhcp_res = 1 WHERE id = ?').run(a.id);
      }
      out.reserved++;
    }
    note('DHCP-Reservierung', `${out.reserved}${out.moved.length ? ` (${out.moved.length} auf neue Adresse)` : ''}`);
    refreshAll();
    return out;
  }

  // Aus dem Adress-Dialog: ein/aus; ohne MAC fällt eine Reservierung weg
  function setReservation(id, on) {
    const a = db.prepare('SELECT * FROM addresses WHERE id = ?').get(Number(id));
    if (!a) return;
    if (on && !a.dhcp_res) reserve({ ids: [a.id], mode: 'keep' });
    if ((!on || !a.mac) && a.dhcp_res) db.prepare('UPDATE addresses SET dhcp_res = 0 WHERE id = ?').run(a.id);
    refreshAll();
  }

  function unreserve(body) {
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 4096) : [];
    let n = 0;
    for (const id of ids) n += db.prepare('UPDATE addresses SET dhcp_res = 0 WHERE id = ? AND dhcp_res = 1').run(Number(id)).changes;
    note('DHCP-Reservierung entfernt', String(n));
    refreshAll();
    return { removed: n };
  }

  // ---------- Auslastung ----------

  // Aktive Leases je Bereich: Beobachtungen der Quelle „leases“, die im letzten Abruf der jeweiligen Integration dabei waren
  function activeLeaseValues(spaceId) {
    const out = new Set();
    for (const i of db.prepare('SELECT id, state FROM integrations WHERE space_id = ?').all(spaceId)) {
      const at = json(i.state, {}).sources?.leases?.at;
      if (!at) continue;
      for (const o of db.prepare("SELECT address FROM observations WHERE integration_id = ? AND source = 'leases' AND family = 4 AND last_seen >= ?").all(i.id, at)) {
        const a = v4(o.address);
        if (a) out.add(a.value);
      }
    }
    return out;
  }

  // Nach jedem Abruf: aktuelle Auslastung und das Maximum der laufenden Stunde je Scope
  // Belegung je Pool: dynamisch vergebene Leases (ohne reservierte Adressen) plus Reservierungen im Pool.
  // Reservierungen im Pool zählen immer – die Adresse ist für andere Geräte gesperrt, auch wenn das Gerät aus ist.
  // Gespeichert wird je Stunde der höchste Gesamtwert, dazu der Anteil der Reservierungen in diesem Moment.
  function updateUsage(spaceId, { hourly = true } = {}) {
    const scopes = db.prepare('SELECT s.*, n.space_id, n.skey AS nskey, n.ekey AS nekey FROM dhcp_scopes s JOIN nets n ON n.id = s.net_id WHERE n.space_id = ?').all(spaceId);
    if (!scopes.length) return;
    const leases = activeLeaseValues(spaceId);
    const at = nowIso();
    const hour = at.slice(0, 13);
    for (const s of scopes) {
      const pools = poolsOf(s);
      const size = poolSize(pools);
      const reserved = new Set(db.prepare("SELECT address FROM addresses WHERE space_id = ? AND family = 4 AND skey >= ? AND skey <= ? AND dhcp_res = 1 AND mac != ''")
        .all(s.space_id, s.nskey, s.nekey).map(r => v4(r.address).value).filter(v => inPools(pools, v)));
      let dyn = 0;
      for (const v of leases) if (inPools(pools, v) && !reserved.has(v)) dyn++;
      const res = reserved.size;
      const used = Math.min(size, dyn + res);
      db.prepare(`INSERT INTO dhcp_current (scope_id, at, used, size, res) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (scope_id) DO UPDATE SET at = excluded.at, used = excluded.used, size = excluded.size, res = excluded.res`).run(s.id, at, used, size, res);
      if (!hourly) continue;
      db.prepare(`INSERT INTO dhcp_usage (scope_id, hour, max_used, size, max_res) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (scope_id, hour) DO UPDATE SET
          max_res = CASE WHEN excluded.max_used >= max_used THEN excluded.max_res ELSE max_res END,
          max_used = max(max_used, excluded.max_used), size = excluded.size`).run(s.id, hour, used, size, res);
    }
    const cut = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString().slice(0, 13);
    db.prepare('DELETE FROM dhcp_usage WHERE hour < ?').run(cut);
  }

  // Nach Änderungen (Pool, Reservierung) die aktuelle Belegung gleich neu zählen; Stundenwerte nur mit Leases
  const refreshAll = () => { for (const r of db.prepare('SELECT DISTINCT n.space_id FROM dhcp_scopes s JOIN nets n ON n.id = s.net_id').all()) refreshCurrent(r.space_id); };
  function refreshCurrent(spaceId) {
    updateUsage(spaceId, { hourly: activeLeaseValues(spaceId).size > 0 });
  }

  const pct = (used, size) => (size > 0 ? Math.round((used / size) * 1000) / 10 : 0);
  function peak(scopeId, hours) {
    const from = new Date(Date.now() - hours * 3600000).toISOString().slice(0, 13);
    const r = db.prepare('SELECT max_used, max_res, size FROM dhcp_usage WHERE scope_id = ? AND hour >= ? ORDER BY max_used * 1.0 / max(size, 1) DESC LIMIT 1').get(scopeId, from);
    return r ? { used: r.max_used, res: r.max_res, size: r.size, pct: pct(r.max_used, r.size) } : null;
  }

  // Stundenwerte für die Grafik (fehlende Stunden bleiben leer)
  function series(id, hours = 24) {
    const s = requireScope(id);
    const h = Math.max(1, Math.min(24 * KEEP_DAYS, Number(hours) || 24));
    const from = new Date(Date.now() - h * 3600000).toISOString().slice(0, 13);
    const rows = db.prepare('SELECT hour, max_used, max_res, size FROM dhcp_usage WHERE scope_id = ? AND hour >= ? ORDER BY hour').all(s.id, from);
    return { scope_id: s.id, hours: h, points: rows.map(r => ({ hour: `${r.hour}:00:00Z`, used: r.max_used, res: r.max_res, size: r.size, pct: pct(r.max_used, r.size), resPct: pct(r.max_res, r.size) })) };
  }

  // ---------- Übersicht ----------

  // Was beim DHCP-Server ankommen soll – Prüfsumme zeigt „seit der Übertragung geändert“
  function desired(s, net = netRow(s.net_id)) {
    const res = net ? db.prepare('SELECT address, mac, hostname, description FROM addresses WHERE space_id = ? AND family = 4 AND skey >= ? AND skey <= ? AND dhcp_res = 1 AND mac != \'\' ORDER BY skey')
      .all(net.space_id, net.skey, net.ekey) : [];
    return {
      subnet: net ? netLabel(net) : '', pools: poolsOf(s), gateway: s.gateway, dns: ipList(s.dns), domain: s.domain, lease_time: s.lease_time,
      description: s.name, reservations: res.map(r => ({ ip: r.address, mac: r.mac.toLowerCase(), hostname: hostLabel(r.hostname), description: r.description.split('\n')[0].slice(0, 200) }))
    };
  }
  const hash = d => crypto.createHash('sha1').update(JSON.stringify(d)).digest('hex').slice(0, 16);
  // DHCP-Hostnamen dürfen keine Leerzeichen/Umlaute enthalten
  const hostLabel = h => String(h || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss').replace(/[^A-Za-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);

  function publicScope(s) {
    const net = netRow(s.net_id);
    const pools = poolsOf(s);
    const cur = db.prepare('SELECT * FROM dhcp_current WHERE scope_id = ?').get(s.id);
    const d = desired(s, net);
    const spark = series(s.id, 24).points;
    return {
      id: s.id, net_id: s.net_id, space_id: net?.space_id ?? null, network: net ? netLabel(net) : '', net_name: net?.name || '', grp: s.grp || '',
      vlan_id: net?.vlan_id ?? null, name: s.name, gateway: s.gateway, dns: ipList(s.dns), domain: s.domain, lease_time: s.lease_time,
      pools, size: poolSize(pools), warn_pct: s.warn_pct, full_ok: !!s.full_ok, server_id: s.server_id,
      server: s.server_id ? db.prepare('SELECT name FROM integrations WHERE id = ?').get(s.server_id)?.name || '' : '',
      reservations: d.reservations.length,
      current: cur ? { at: cur.at, used: cur.used, res: cur.res, dyn: cur.used - cur.res, size: cur.size, pct: pct(cur.used, cur.size), resPct: pct(cur.res, cur.size) } : null,
      resInPool: cur ? cur.res : null,
      peak24: peak(s.id, 24), peak7d: peak(s.id, 168), peak30d: peak(s.id, 720), peakAll: peak(s.id, 24 * KEEP_DAYS),
      since: db.prepare('SELECT MIN(hour) AS h FROM dhcp_usage WHERE scope_id = ?').get(s.id)?.h || null,
      spark: spark.map(p => ({ hour: p.hour, pct: p.pct })),
      sync: !s.server_id ? 'none' : !s.pushed ? 'new' : s.pushed !== hash(d) ? 'changed' : (serverInfo.get(s.server_id)?.drift || []).includes(s.id) ? 'drift' : 'ok',
      remote_id: s.remote_id || ''
    };
  }

  function list() {
    return db.prepare('SELECT s.* FROM dhcp_scopes s JOIN nets n ON n.id = s.net_id ORDER BY n.space_id, n.skey').all().map(publicScope);
  }

  // ---------- DHCP-Server (Treiber) ----------

  const configOf = row => (row.config_enc ? secrets.decrypt(row.config_enc) || {} : {});
  function servers() {
    return db.prepare('SELECT * FROM integrations ORDER BY id').all().filter(r => DRIVERS[r.kind] && configOf(r).dhcp)
      .map(r => ({ id: r.id, name: r.name, kind: r.kind, space_id: r.space_id, driver: DRIVERS[r.kind].NAME, auto: !!configOf(r).dhcpAuto, autoState: autoState.get(r.id) || null,
        defaultLease: serverInfo.get(r.id)?.defaultLease ?? null,
        open: serverInfo.get(r.id)?.open ?? null, checkedAt: serverInfo.get(r.id)?.at ?? null, checkError: serverInfo.get(r.id)?.error ?? null }));
  }

  // ---------- Sofort übertragen ----------
  // Nach jeder Änderung im Netzplan (gebündelt, wenige Sekunden später): bei Servern mit „sofort übertragen“
  // alles Offene übertragen – Scopes und Reservierungen anlegen/ändern, im Plan entfernte Reservierungen und
  // im Plan gelöschte Scopes auf dem Server löschen. Scopes, die es nur auf dem Server gibt, bleiben unberührt.
  const pendingDeletes = [];
  const autoState = new Map();
  const serverInfo = new Map(); // zuletzt vom Server gelesen (z. B. Standard-Lease-Zeit)
  let autoTimer = null;
  let autoRunning = false;
  function afterWrite() {
    if (!servers().length) { pendingDeletes.length = 0; return; }
    if (!servers().some(sv => sv.auto)) pendingDeletes.length = 0;
    clearTimeout(autoTimer);
    autoTimer = setTimeout(runAuto, AUTO_DELAY);
    autoTimer.unref?.();
  }
  async function runAuto() {
    if (autoRunning) { afterWrite(); return; }
    autoRunning = true;
    try {
      const dels = pendingDeletes.splice(0);
      for (const sv of servers()) {
        try {
          const d = await diff(sv.id); // aktualisiert auch die Zahl der offenen Abweichungen
          if (!sv.auto) continue;
          // gelöschte Scopes: nur wenn der Plan diesen Server-Scope nicht (wieder) führt, z. B. nach Rückgängig
          const delKeys = d.remoteOnly.filter(o => dels.some(x => x.server_id === sv.id && x.remote_id === o.remote_id)).map(o => o.key);
          const keys = [...d.ops.map(o => o.key), ...delKeys];
          if (!keys.length) continue;
          const r = await push(sv.id, keys);
          autoState.set(sv.id, { at: nowIso(), ok: true, applied: r.applied, open: r.open, ifaces: r.ifaces });
        } catch (err) {
          if (!sv.auto) { markError(sv.id, err); continue; }
          autoState.set(sv.id, { at: nowIso(), ok: false, error: err.msg ? String(err.msg.key ?? err.msg) : err.message });
          logger.warn?.(`Netzplan: DHCP sofort übertragen (${sv.name}): ${err.message || err.msg}`);
        }
      }
      onChange();
    } finally {
      autoRunning = false;
    }
  }
  const markError = (id, err) => serverInfo.set(id, { ...(serverInfo.get(id) || {}), at: nowIso(), error: err.msg ? String(err.msg.key ?? err.msg) : err.message });

  // Im Hintergrund regelmäßig vergleichen – so fallen auch Änderungen direkt auf der Firewall auf
  const CHECK_EVERY = 5 * 60000;
  let checkTimer = null;
  function start() {
    if (checkTimer) return;
    const tick = async () => {
      if (autoRunning) return;
      for (const sv of servers()) {
        const last = serverInfo.get(sv.id)?.at;
        if (last && Date.now() - Date.parse(last) < CHECK_EVERY) continue;
        try { await diff(sv.id); } catch (err) { markError(sv.id, err); onChange(); }
      }
    };
    setTimeout(tick, 10000).unref?.();
    checkTimer = setInterval(() => { tick(); sampleHealth().catch(() => {}); }, 60000);
    setTimeout(() => sampleHealth().catch(() => {}), 15000).unref?.();
    checkTimer.unref?.();
  }

  // ---------- Dashboard ----------
  const HEALTH_EVERY = 5 * 60000;
  let lastHealth = 0;
  async function sampleHealth() {
    if (Date.now() - lastHealth < HEALTH_EVERY - 5000) return;
    lastHealth = Date.now();
    db.prepare('DELETE FROM dhcp_health WHERE at < ?').run(new Date(Date.now() - 8 * 86400000).toISOString());
    for (const sv of servers()) {
      let data;
      try {
        const { driver } = driverOf(sv.id);
        data = driver.health ? await driver.health() : null;
      } catch (err) { data = { error: err.msg ? String(err.msg.key ?? err.msg) : err.message }; }
      if (data) db.prepare('INSERT OR REPLACE INTO dhcp_health (server_id, at, data) VALUES (?, ?, ?)').run(sv.id, nowIso(), JSON.stringify(data));
    }
  }

  // Server (Zustand, Systemwerte mit Verlauf), Auslastung über alle Pools, Hygiene der Leases
  // span: Stunden bis jetzt (Zahl) oder { from, to } (ISO) – Zeitraum der Auswertung
  function dashboard(span = 24, visibleScope = () => true, visibleSpace = () => true) {
    const now = Date.now();
    const toMs = typeof span === 'object' && span?.to ? Math.min(now, Date.parse(span.to)) : now;
    const fromMs = typeof span === 'object' && span?.from ? Math.max(Date.parse(span.from), now - 8 * 86400000) : toMs - Math.min(Math.max(Number(span) || 24, 1), 24 * 7) * 3600000;
    const h = Math.max(0.25, (toMs - fromMs) / 3600000);
    const since = new Date(fromMs).toISOString();
    const until = new Date(toMs).toISOString();
    const bucketMs = h <= 6 ? 5 * 60000 : h <= 24 ? 15 * 60000 : h <= 72 ? 3600000 : 6 * 3600000;
    const srv = servers().map(sv => {
      const rows = db.prepare('SELECT at, data FROM dhcp_health WHERE server_id = ? AND at >= ? AND at <= ? ORDER BY at').all(sv.id, since, until).map(r => ({ at: r.at, ...json(r.data, {}) }));
      const b = new Map();
      for (const r of rows) {
        const t = Math.floor(Date.parse(r.at) / bucketMs) * bucketMs;
        const e = b.get(t) || b.set(t, { cpu: [], mem: [], disk: [] }).get(t);
        if (r.cpu !== null && r.cpu !== undefined) e.cpu.push(r.cpu);
        if (r.mem?.total) e.mem.push((r.mem.used / r.mem.total) * 100);
        if (r.disk?.total) e.disk.push(((r.disk.total - r.disk.free) / r.disk.total) * 100);
      }
      const avg = l => (l.length ? l.reduce((x, y) => x + y, 0) / l.length : null);
      const series = [...b].sort((x, y) => x[0] - y[0]).map(([t, e]) => ({ t: new Date(t).toISOString(), cpu: avg(e.cpu), mem: avg(e.mem), disk: avg(e.disk) }));
      return { ...sv, health: rows[rows.length - 1] || null, series };
    });
    const sc = list().filter(visibleScope);
    // Gesamtbelegung je Stunde (Summe der Stundenhöchstwerte aller Pools)
    const ids = sc.map(x => x.id);
    const usage = ids.length ? db.prepare(`SELECT hour, SUM(max_used) AS used, SUM(size) AS size FROM dhcp_usage WHERE scope_id IN (${ids.map(() => '?').join(',')}) AND hour >= ? AND hour <= ? GROUP BY hour ORDER BY hour`).all(...ids, since.slice(0, 13), until.slice(0, 13)) : [];
    // Hygiene: Leases der letzten Zeit (aus den Integrationen) gegen den Plan
    const leases = db.prepare(`SELECT o.address, o.mac, o.hostname, o.first_seen, o.last_seen, i.space_id FROM observations o JOIN integrations i ON i.id = o.integration_id
      WHERE o.source = 'leases' AND o.family = 4 AND o.last_seen >= ? AND o.first_seen <= ?`).all(since, until).filter(l => visibleSpace(l.space_id));
    const known = new Set(db.prepare("SELECT space_id, lower(mac) AS mac FROM addresses WHERE mac != ''").all().map(r => `${r.space_id}|${r.mac}`));
    for (const d of db.prepare('SELECT space_id, macs FROM devices').all()) for (const m of json(d.macs, [])) known.add(`${d.space_id}|${String(m).toLowerCase()}`);
    const local = m => { const x = parseInt(String(m || '').slice(1, 2), 16); return Number.isFinite(x) && (x & 2) === 2; };
    const fresh = leases.filter(l => l.mac && !known.has(`${l.space_id}|${String(l.mac).toLowerCase()}`));
    const newOnes = fresh.filter(l => l.first_seen >= since && l.first_seen <= until).sort((a, b) => b.first_seen.localeCompare(a.first_seen));
    const staleRes = db.prepare('SELECT a.address, a.hostname, a.space_id FROM addresses a WHERE a.dhcp_res = 1').all().filter(a => visibleSpace(a.space_id));
    const seenAt = new Map(db.prepare("SELECT address, MAX(last_seen) AS at FROM observations WHERE family = 4 GROUP BY address").all().map(r => [r.address, r.at]));
    const cut30 = new Date(Date.now() - 30 * 86400000).toISOString();
    const unusedRes = staleRes.filter(a => !seenAt.get(a.address) || seenAt.get(a.address) < cut30);
    return {
      hours: h, from: since, to: until, bucketMs, servers: srv,
      usage: usage.map(u => ({ t: `${u.hour}:00:00Z`, used: u.used, size: u.size })),
      hygiene: {
        leases: leases.length, unknown: fresh.length, random: leases.filter(l => local(l.mac)).length,
        newDevices: newOnes.slice(0, 15).map(l => ({ address: l.address, mac: l.mac, hostname: l.hostname, first_seen: l.first_seen })), newCount: newOnes.length,
        unusedReservations: unusedRes.length, unusedList: unusedRes.slice(0, 10)
      }
    };
  }

  // „So lassen“ merken bzw. wieder öffnen
  function ignore(serverId, keys, on = true) {
    const id = Number(serverId);
    for (const k of keys || []) {
      if (on) db.prepare('INSERT OR REPLACE INTO dhcp_ignores (server_id, key, at) VALUES (?, ?, ?)').run(id, String(k), nowIso());
      else db.prepare('DELETE FROM dhcp_ignores WHERE server_id = ? AND key = ?').run(id, String(k));
    }
    return { ok: true };
  }

  function driverOf(serverId) {
    const row = db.prepare('SELECT * FROM integrations WHERE id = ?').get(Number(serverId)) || fail(T('DHCP-Server nicht gefunden'));
    const drv = DRIVERS[row.kind];
    const cfg = configOf(row);
    if (!drv || !cfg.dhcp) fail(T('Bei dieser Integration ist „DHCP verwalten“ nicht eingeschaltet'));
    return { row, driver: drv.createDriver(cfg, http) };
  }

  const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // Unterschiede Plan ↔ Server; jede Zeile hat einen Schlüssel, damit man einzelne übertragen kann
  async function diff(serverId) {
    const { row, driver } = driverOf(serverId);
    const remote = await driver.read();
    const plan = db.prepare('SELECT * FROM dhcp_scopes WHERE server_id = ?').all(row.id);
    const ops = [];
    const matched = new Set();
    for (const s of plan) {
      const net = netRow(s.net_id);
      if (!net) continue;
      const d = desired(s, net);
      const r = remote.scopes.find(x => x.remote_id === s.remote_id) || remote.scopes.find(x => x.subnet === d.subnet);
      if (r) matched.add(r.remote_id);
      const changes = [];
      if (!r) changes.push('neu');
      else {
        if (!sameList(r.pools, d.pools)) changes.push(`Pools ${r.pools.map(p => p.join('–')).join(', ') || '–'} → ${d.pools.map(p => p.join('–')).join(', ')}`);
        if (r.gateway !== d.gateway) changes.push(`Gateway ${r.gateway || '–'} → ${d.gateway || '–'}`);
        if (!sameList(r.dns, d.dns)) changes.push(`DNS ${r.dns.join(', ') || '–'} → ${d.dns.join(', ') || '–'}`);
        if ((r.domain || '') !== (d.domain || '')) changes.push(`Domain ${r.domain || '–'} → ${d.domain || '–'}`);
        if ((r.lease_time || null) !== (d.lease_time || null)) changes.push(`Lease ${r.lease_time || '–'} → ${d.lease_time || '–'}`);
        if ((r.description || '') !== (d.description || '')) changes.push(`Name „${r.description || ''}“ → „${d.description || ''}“`);
        if (r.autocollect) changes.push('automatische Optionen aus → Werte aus dem Netzplan');
      }
      if (changes.length) ops.push({ key: `scope:${s.id}`, what: 'scope', op: r ? 'update' : 'create', scope_id: s.id, remote_id: r?.remote_id || '', subnet: d.subnet, label: d.subnet, detail: changes.join(' · '), data: d });
      // Reservierungen dieses Scopes
      const rres = r ? remote.reservations.filter(x => x.scope_remote_id === r.remote_id) : [];
      const used = new Set();
      for (const want of d.reservations) {
        const got = rres.find(x => x.mac === want.mac) || rres.find(x => x.ip === want.ip);
        if (got) used.add(got.remote_id);
        const ch = [];
        if (got) {
          if (got.ip !== want.ip) ch.push(`IP ${got.ip} → ${want.ip}`);
          if (got.mac !== want.mac) ch.push(`MAC ${got.mac} → ${want.mac}`);
          if ((got.hostname || '') !== want.hostname) ch.push(`Hostname ${got.hostname || '–'} → ${want.hostname || '–'}`);
          if ((got.description || '') !== want.description) ch.push('Beschreibung');
        }
        if (!got || ch.length) {
          ops.push({ key: `res:${s.id}:${want.mac}`, what: 'reservation', op: got ? 'update' : 'create', scope_id: s.id, remote_id: got?.remote_id || '', scope_remote_id: r?.remote_id || '',
            subnet: d.subnet, label: `${want.ip} · ${want.mac}${want.hostname ? ` · ${want.hostname}` : ''}`, detail: got ? ch.join(' · ') : 'neu', data: want });
        }
      }
      for (const x of rres.filter(z => !used.has(z.remote_id))) {
        ops.push({ key: `resdel:${x.remote_id}`, what: 'reservation', op: 'delete', scope_id: s.id, remote_id: x.remote_id, subnet: d.subnet,
          label: `${x.ip} · ${x.mac}${x.hostname ? ` · ${x.hostname}` : ''}`, detail: 'nur auf dem Server – löschen oder in den Plan übernehmen', remote: x });
      }
    }
    // Stimmt ein Scope samt Reservierungen schon mit dem Server überein: als übertragen merken (auch nachträglich)
    for (const s of plan) {
      const r = remote.scopes.find(x => x.remote_id === s.remote_id) || remote.scopes.find(x => x.subnet === desired(s).subnet);
      if (!r || ops.some(o => o.scope_id === s.id)) continue;
      db.prepare('UPDATE dhcp_scopes SET remote_id = ?, pushed = ? WHERE id = ?').run(r.remote_id, hash(desired(s)), s.id);
    }
    // Scopes, die es nur auf dem Server gibt
    const remoteOnly = remote.scopes.filter(x => !matched.has(x.remote_id)).map(x => ({
      key: `remote:${x.remote_id}`, what: 'scope', op: 'delete', remote_id: x.remote_id, subnet: x.subnet, label: x.subnet,
      detail: `nur auf dem Server: Pools ${x.pools.map(p => p.join('–')).join(', ') || '–'}, ${remote.reservations.filter(r => r.scope_remote_id === x.remote_id).length} Reservierungen`,
      remote: x, reservations: remote.reservations.filter(r => r.scope_remote_id === x.remote_id)
    }));
    // „So lassen“-Entscheidungen; offen = alles, was weder übertragen noch entschieden ist
    const ignored = new Set(db.prepare('SELECT key FROM dhcp_ignores WHERE server_id = ?').all(row.id).map(r => r.key));
    for (const o of [...ops, ...remoteOnly]) if (o.op === 'delete' && ignored.has(o.key)) o.ignored = true;
    // Entscheidungen zu Dingen, die es nicht mehr gibt, vergessen
    for (const k of ignored) if (![...ops, ...remoteOnly].some(o => o.key === k)) db.prepare('DELETE FROM dhcp_ignores WHERE server_id = ? AND key = ?').run(row.id, k);
    const open = [...ops, ...remoteOnly].filter(o => !o.ignored).length;
    // Weicht ab: Scope gilt als übertragen, aber der Server hat etwas anderes (z. B. auf der Firewall geändert)
    const drift = plan.filter(sc => sc.pushed && sc.pushed === hash(desired(sc)) && ops.some(o => o.scope_id === sc.id && !o.ignored)).map(sc => sc.id);
    const before = serverInfo.get(row.id);
    serverInfo.set(row.id, { defaultLease: remote.defaultLease ?? null, at: nowIso(), open, drift, error: null });
    if (before?.open !== open || JSON.stringify(before?.drift || []) !== JSON.stringify(drift)) onChange();
    return { server: { id: row.id, name: row.name, driver: DRIVERS[row.kind].NAME }, enabled: remote.enabled, defaultLease: remote.defaultLease ?? null, interfaces: remote.interfaces, ops, remoteOnly, open, at: nowIso() };
  }

  // Ausgewählte Änderungen zum Server übertragen
  async function push(serverId, keys) {
    const want = new Set(keys || []);
    const d = await diff(serverId);
    const ops = [...d.ops, ...d.remoteOnly].filter(o => want.has(o.key));
    // Scope nur auf dem Server löschen: seine Reservierungen zuerst
    for (const o of ops.filter(x => x.key.startsWith('remote:'))) {
      for (const r of o.reservations || []) if (!ops.some(x => x.remote_id === r.remote_id)) ops.push({ key: `resdel:${r.remote_id}`, what: 'reservation', op: 'delete', remote_id: r.remote_id, label: `${r.ip} · ${r.mac}` });
    }
    if (!ops.length) fail(T('Nichts ausgewählt'));
    const { driver } = driverOf(serverId);
    // Reservierungen in neuen Scopes brauchen deren UUID – der Treiber ordnet sie über das Netz zu
    let done;
    let failure = null;
    try {
      done = await driver.apply(ops);
    } catch (err) {
      done = err.done || [];
      failure = err;
    }
    for (const o of done) {
      if (o.what === 'scope' && o.op !== 'delete' && o.scope_id) db.prepare('UPDATE dhcp_scopes SET remote_id = ? WHERE id = ?').run(o.remote_id, o.scope_id);
    }
    // Übertragen-Stand merken, wenn für den Scope nichts mehr offen ist
    const after = await diff(serverId);
    // Übertragen-Stand: nichts mehr offen – oder alles, was für den Scope offen war, wurde gesendet
    // (bleibt danach trotzdem ein Unterschied, zeigt ihn die Server-Ansicht)
    const sent = new Set(done.map(o => o.key));
    for (const s of db.prepare('SELECT * FROM dhcp_scopes WHERE server_id = ?').all(Number(serverId))) {
      const before = d.ops.filter(o => o.scope_id === s.id);
      const allSent = before.length > 0 && before.every(o => sent.has(o.key));
      if (!after.ops.some(o => o.scope_id === s.id) || allSent) db.prepare('UPDATE dhcp_scopes SET pushed = ? WHERE id = ?').run(hash(desired(s)), s.id);
    }
    const ifaces = done.ifaces || failure?.ifaces || null;
    note('DHCP übertragen', `${d.server.name}: ${done.length} Änderungen${ifaces?.added?.length ? ` · Interfaces dazu: ${ifaces.added.join(', ')}` : ''}${ifaces?.removed?.length ? ` · Interfaces weg: ${ifaces.removed.join(', ')}` : ''}`);
    if (failure) fail(T('{0} übertragen, dann abgelehnt: {1}', done.length, raw(failure.message)));
    return { applied: done.length, open: after.ops.length, ifaces };
  }

  // Vom Server in den Plan übernehmen: nur-auf-dem-Server-Scopes (Netz wird bei Bedarf angelegt) und -Reservierungen
  // inContext: führt die Übernahme mit den Rechten des Benutzers aus (Journal prüft die Bereiche)
  async function pull(serverId, keys, inContext = fn => fn()) {
    const want = new Set(keys || []);
    const { row } = driverOf(serverId);
    const d = await diff(serverId);
    let scopes = 0;
    let reservations = 0;
    const pulled = [];
    inContext(() => journal.run(`${row.name}: DHCP vom Server übernommen`, () => {
      for (const o of d.remoteOnly.filter(x => want.has(x.key))) {
        let net = db.prepare('SELECT * FROM nets WHERE space_id = ? AND family = 4 AND network = ? AND prefix = ?').get(row.space_id, ...o.subnet.split('/').map((x, i) => (i ? Number(x) : x)));
        if (!net) net = store.createNet({ space_id: row.space_id, cidr: o.subnet, name: o.remote.description || '', status: 'assigned' });
        if (!db.prepare('SELECT 1 FROM dhcp_scopes WHERE net_id = ?').get(net.id)) {
          const created = create({ net_id: net.id, server_id: row.id, name: o.remote.description || net.name || '', gateway: o.remote.gateway, dns: o.remote.dns, domain: o.remote.domain, lease_time: o.remote.lease_time, pools: o.remote.pools });
          db.prepare('UPDATE dhcp_scopes SET remote_id = ? WHERE id = ?').run(o.remote_id, created.id);
          pulled.push(created.id);
          scopes++;
        }
        for (const r of o.reservations) reservations += adoptReservation(row.space_id, r);
      }
      for (const o of d.ops.filter(x => want.has(x.key) && x.key.startsWith('resdel:'))) reservations += adoptReservation(row.space_id, o.remote);
    }));
    // Übernommene Scopes entsprechen dem Server – abgesehen von Optionen, die der Server selbst ermittelt
    for (const id of pulled) { const s = requireScope(id); db.prepare('UPDATE dhcp_scopes SET pushed = ? WHERE id = ?').run(hash(desired(s)), id); }
    return { scopes, reservations };
  }

  // Reservierung als Adresse in den Plan (vorhandene Adresse: MAC/Hostname nur ergänzen)
  function adoptReservation(spaceId, r) {
    if (!v4(r.ip)) return 0;
    const ex = db.prepare('SELECT * FROM addresses WHERE space_id = ? AND family = 4 AND address = ?').get(spaceId, r.ip);
    if (ex) {
      store.internal.applyAddress(ex, { ...(ex.mac ? {} : { mac: r.mac }), ...(ex.hostname ? {} : { hostname: r.hostname || '' }), ...(ex.status === 'free' ? { status: 'used' } : {}) });
      db.prepare('UPDATE addresses SET dhcp_res = 1 WHERE id = ?').run(ex.id);
    } else {
      const a = store.createAddress({ space_id: spaceId, address: r.ip, mac: r.mac, hostname: r.hostname || '', description: r.description || '', status: 'used' });
      db.prepare('UPDATE addresses SET dhcp_res = 1 WHERE id = ?').run(a.id);
    }
    return 1;
  }

  // ---------- Import aus der OPNsense-Konfiguration (ISC DHCPv4) ----------
  // Der Browser schickt nur die Abschnitte <dhcpd>, <interfaces> und die Domain – nie die ganze config.xml.

  function parseXml(text) {
    const root = { name: '#', children: [], text: '' };
    const stack = [root];
    const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([A-Za-z_][\w.-]*)([^>]*?)(\/?)>|([^<]+)/g;
    let m;
    const decode = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
    while ((m = re.exec(String(text || '')))) {
      const top = stack[stack.length - 1];
      if (m[1] !== undefined) top.text += m[1];
      else if (m[3]) {
        if (m[2]) { if (stack.length > 1) stack.pop(); continue; }
        const node = { name: m[3], children: [], text: '' };
        top.children.push(node);
        if (!m[5]) stack.push(node);
      } else if (m[6]) top.text += decode(m[6]);
    }
    return root;
  }
  const kids = (n, name) => (n?.children || []).filter(c => !name || c.name === name);
  const kid = (n, name) => kids(n, name)[0];
  const txt = (n, name) => (kid(n, name)?.text || '').trim();

  function iscScopes(body) {
    const space = db.prepare('SELECT * FROM spaces WHERE id = ?').get(Number(body.space_id)) || fail(T('Bereich nicht gefunden'));
    const dhcpd = kid(parseXml(body.dhcpd), 'dhcpd') || fail(T('Kein <dhcpd>-Abschnitt gefunden – ist ISC DHCPv4 in dieser Konfiguration eingerichtet?'));
    const ifaces = kid(parseXml(body.interfaces), 'interfaces');
    const sysDomain = String(body.domain || '').trim();
    const out = [];
    for (const ifc of kids(dhcpd)) {
      const conf = kid(ifaces, ifc.name);
      const ip = txt(conf, 'ipaddr');
      const bits = Number(txt(conf, 'subnet'));
      const a = v4(ip);
      const ranges = [kid(ifc, 'range'), ...kids(ifc, 'pool').map(p => kid(p, 'range'))].filter(Boolean)
        .map(r => [txt(r, 'from'), txt(r, 'to')]).filter(([f, t]) => v4(f) && v4(t));
      const statics = kids(ifc, 'staticmap').map(sm => ({ mac: txt(sm, 'mac').toLowerCase(), ip: txt(sm, 'ipaddr'), hostname: txt(sm, 'hostname'), description: txt(sm, 'descr') }));
      const enabled = !!kid(ifc, 'enable') && txt(ifc, 'enable') !== '0';
      const row = {
        iface: ifc.name, descr: txt(conf, 'descr') || ifc.name.toUpperCase(), enabled,
        network: a && Number.isInteger(bits) ? `${fmt(a.fam, a.value & maskOf(a.fam, bits))}/${bits}` : '',
        pools: ranges, gateway: txt(ifc, 'gateway') || (a ? ip : ''), dns: kids(ifc, 'dnsserver').map(n => n.text.trim()).filter(Boolean),
        domain: txt(ifc, 'domain') || sysDomain, lease_time: Number(txt(ifc, 'defaultleasetime')) || null,
        statics: statics.filter(x => v4(x.ip) && x.mac), staticsNoIp: statics.filter(x => !v4(x.ip)).length
      };
      if (!row.network) row.problem = T('Interface ohne feste IPv4-Adresse (z. B. DHCP-Client) – kein Netz ableitbar');
      else if (!row.pools.length && !row.statics.length) row.problem = T('Weder Bereich noch statische Zuordnungen');
      if (row.network) {
        const [net, prefix] = row.network.split('/');
        const n = db.prepare('SELECT * FROM nets WHERE space_id = ? AND family = 4 AND network = ? AND prefix = ?').get(space.id, net, Number(prefix));
        row.net_id = n?.id ?? null;
        row.existing_scope = n ? !!db.prepare('SELECT 1 FROM dhcp_scopes WHERE net_id = ?').get(n.id) : false;
      }
      out.push(row);
    }
    return { space_id: space.id, rows: out };
  }

  // Vorschau oder Übernahme. pick = Liste der Interfaces; createNets: fehlende Netze anlegen
  function importIsc(body) {
    const p = iscScopes(body);
    if (!body.apply) return p;
    const pick = new Set(body.pick || p.rows.filter(r => !r.problem && r.enabled).map(r => r.iface));
    const res = { scopes: 0, updated: 0, reservations: 0, nets: 0, errors: [] };
    journal.run('DHCP aus OPNsense (ISC) übernommen', () => {
      for (const r of p.rows.filter(x => pick.has(x.iface) && !x.problem)) {
        try {
          let netId = r.net_id;
          if (!netId) {
            if (!body.createNets) { res.errors.push(T('{0}: Netz {1} fehlt im Plan', raw(r.descr), raw(r.network))); continue; }
            netId = store.createNet({ space_id: p.space_id, cidr: r.network, name: r.descr, status: 'assigned', gateway: r.gateway }).id;
            res.nets++;
          }
          const attrs = { name: r.descr, gateway: r.gateway, dns: r.dns, domain: r.domain, lease_time: r.lease_time, pools: r.pools, server_id: body.server_id || null };
          const ex = db.prepare('SELECT id FROM dhcp_scopes WHERE net_id = ?').get(netId);
          if (r.pools.length) {
            if (ex) { update(ex.id, attrs); res.updated++; } else { create({ net_id: netId, ...attrs }); res.scopes++; }
          }
          for (const sm of r.statics) res.reservations += adoptReservation(p.space_id, sm);
        } catch (err) {
          if (!store.isUserError(err)) throw err;
          res.errors.push(`${r.descr}: ${err.msg ?? err.message}`);
        }
      }
    });
    return res;
  }

  return {
    list, create, update, bulk, remove, suggest, start, ignore, dashboard, reserve, unreserve, setReservation, afterWrite, updateUsage, series, servers, diff, push, pull, importIsc,
    scopeNet: id => requireScope(id).net_id
  };
}
