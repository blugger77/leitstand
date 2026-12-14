// Verwaltung von VLANs, ASNs, AD-Sites, Standorten, VRFs und eigenen Feldern des Netzplans.
// VLANs sind in Gruppen organisiert (z. B. je Standort/Switch-Domäne), dieselbe VLAN-ID darf es in
// verschiedenen Gruppen geben. ASNs haben Beziehungen: Transit (Upstream → dahinterliegendes AS) oder Peering.
import { transaction } from './tx.js';
import { T } from './i18n.js';

export const VLAN_STATUS = ['active', 'planned', 'reserved', 'deprecated'];
export const ASN_STATUS = ['active', 'planned', 'reserved', 'deprecated'];
const LINK_KINDS = ['transit', 'peering'];
const MAX_BULK = 4096;

export const REGISTRY_SCHEMA = `
  CREATE TABLE IF NOT EXISTS vlan_groups (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    sort        INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS vlans (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id    INTEGER REFERENCES vlan_groups(id) ON DELETE SET NULL,
    vid         INTEGER NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'active',
    updated_at  TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS asns (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    asn         INTEGER NOT NULL UNIQUE,
    name        TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'active',
    updated_at  TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS ad_sites (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    location    TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'active',
    updated_at  TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS locations (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL,
    code          TEXT NOT NULL DEFAULT '',
    address       TEXT NOT NULL DEFAULT '',
    contact       TEXT NOT NULL DEFAULT '',
    description   TEXT NOT NULL DEFAULT '',
    status        TEXT NOT NULL DEFAULT 'active',
    vlan_group_id INTEGER,
    asn_id        INTEGER,
    ad_site_id    INTEGER,
    updated_at    TEXT NOT NULL DEFAULT ''
  );
  -- Mehrfach-Standorte von Netzen/Adressen (Linknetze, Anycast)
  CREATE TABLE IF NOT EXISTS loc_links (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL,
    ref_id      INTEGER NOT NULL,
    location_id INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS loc_links_ref ON loc_links (kind, ref_id);
  CREATE TABLE IF NOT EXISTS vrfs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    rd          TEXT NOT NULL DEFAULT '',
    rt_import   TEXT NOT NULL DEFAULT '',
    rt_export   TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'active',
    updated_at  TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS custom_fields (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    key      TEXT NOT NULL UNIQUE,
    name     TEXT NOT NULL,
    target   TEXT NOT NULL DEFAULT 'nets',
    type     TEXT NOT NULL DEFAULT 'text',
    options  TEXT NOT NULL DEFAULT '',
    inherit  INTEGER NOT NULL DEFAULT 0,
    sort     INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS asn_links (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    asn_id      INTEGER NOT NULL REFERENCES asns(id) ON DELETE CASCADE,
    upstream_id INTEGER NOT NULL REFERENCES asns(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL DEFAULT 'transit',
    note        TEXT NOT NULL DEFAULT '',
    UNIQUE (asn_id, upstream_id)
  );
`;

export const REGISTRY_TABLES = ['vlan_groups', 'vlans', 'asns', 'asn_links', 'ad_sites', 'locations', 'loc_links', 'vrfs', 'custom_fields'];
const FIELD_TYPES = ['text', 'number', 'date', 'select'];
const FIELD_TARGETS = ['nets', 'addresses', 'both'];

const str = (v, max = 200) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
const text = (v, max = 2000) => String(v ?? '').trim().slice(0, max);
const statusOf = (v, list, fallback) => (list.includes(String(v ?? '').toLowerCase()) ? String(v).toLowerCase() : fallback);

// „AS65001“, „65001“ oder asdot „1.10“ → Zahl
export function parseAsn(v) {
  const t = String(v ?? '').trim().replace(/^as/i, '');
  let n;
  if (/^\d+\.\d+$/.test(t)) {
    const [hi, lo] = t.split('.').map(Number);
    if (hi > 65535 || lo > 65535) return null;
    n = hi * 65536 + lo;
  } else if (/^\d+$/.test(t)) n = Number(t);
  else return null;
  return Number.isInteger(n) && n >= 1 && n <= 4294967295 ? n : null;
}

export function createRegistry(db, store) {
  const { fail, log, now } = store.internal;

  // ---------- VLAN-Gruppen ----------

  const requireGroup = id => db.prepare('SELECT * FROM vlan_groups WHERE id = ?').get(Number(id)) || fail(T('VLAN-Gruppe nicht gefunden'));

  function createGroup(body) {
    const name = str(body.name);
    if (!name) fail(T('Name fehlt'));
    const sort = (db.prepare('SELECT MAX(sort) AS m FROM vlan_groups').get().m ?? 0) + 1;
    const id = Number(db.prepare('INSERT INTO vlan_groups (name, description, sort) VALUES (?, ?, ?)').run(name, text(body.description), sort).lastInsertRowid);
    log('VLAN-Gruppe angelegt', name);
    return requireGroup(id);
  }

  function updateGroup(id, body) {
    const g = requireGroup(id);
    const name = 'name' in body ? str(body.name) : g.name;
    if (!name) fail(T('Name fehlt'));
    db.prepare('UPDATE vlan_groups SET name = ?, description = ? WHERE id = ?').run(name, 'description' in body ? text(body.description) : g.description, g.id);
    log('VLAN-Gruppe geändert', name);
    return requireGroup(g.id);
  }

  // mode 'keep': VLANs bleiben (ohne Gruppe), 'all': VLANs der Gruppe werden mit gelöscht
  function removeGroup(id, mode) {
    const g = requireGroup(id);
    transaction(db, () => {
      if (mode === 'all') db.prepare('DELETE FROM vlans WHERE group_id = ?').run(g.id);
      // Zuordnungen lösen (über das Journal rückgängig machbar)
      db.prepare('UPDATE nets SET vlan_group_id = NULL WHERE vlan_group_id = ?').run(g.id);
      db.prepare('UPDATE spaces SET vlan_group_id = NULL WHERE vlan_group_id = ?').run(g.id);
      db.prepare('DELETE FROM vlan_groups WHERE id = ?').run(g.id);
    });
    log('VLAN-Gruppe gelöscht', `${g.name}${mode === 'all' ? ' (mit VLANs)' : ''}`);
  }

  // ---------- VLANs ----------

  const requireVlan = id => db.prepare('SELECT * FROM vlans WHERE id = ?').get(Number(id)) || fail(T('VLAN nicht gefunden'));
  const vlanLabel = v => `VLAN ${v.vid}${v.name ? ` (${v.name})` : ''}`;

  function vlanAttrs(body, cur = {}) {
    const a = {
      group_id: 'group_id' in body ? (body.group_id === null || body.group_id === '' ? null : Number(body.group_id)) : cur.group_id ?? null,
      vid: 'vid' in body ? Number(String(body.vid).trim()) : cur.vid,
      name: 'name' in body ? str(body.name, 100) : cur.name ?? '',
      description: 'description' in body ? text(body.description) : cur.description ?? '',
      status: 'status' in body ? statusOf(body.status, VLAN_STATUS, 'active') : cur.status ?? 'active'
    };
    if (!Number.isInteger(a.vid) || a.vid < 1 || a.vid > 4094) fail(T('VLAN-ID muss zwischen 1 und 4094 liegen'));
    if (a.group_id !== null) requireGroup(a.group_id);
    const dup = db.prepare('SELECT id FROM vlans WHERE vid = ? AND group_id IS ? AND id != ?').get(a.vid, a.group_id, cur.id ?? -1);
    if (dup) fail(T('VLAN {0} gibt es in dieser Gruppe bereits', a.vid));
    return a;
  }

  function writeVlan(cur, body) {
    const a = vlanAttrs(body, cur);
    db.prepare('UPDATE vlans SET group_id = ?, vid = ?, name = ?, description = ?, status = ?, updated_at = ? WHERE id = ?')
      .run(a.group_id, a.vid, a.name, a.description, a.status, now(), cur.id);
    return { ...cur, ...a };
  }

  function createVlan(body) {
    const a = vlanAttrs(body);
    const id = Number(db.prepare('INSERT INTO vlans (group_id, vid, name, description, status, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(a.group_id, a.vid, a.name, a.description, a.status, now()).lastInsertRowid);
    log('VLAN angelegt', vlanLabel(a));
    return requireVlan(id);
  }

  // Mehrere VLAN-IDs auf einmal (z. B. „100-110, 200“)
  function createVlans(body) {
    const ids = new Set();
    for (const part of String(body.range ?? '').split(/[,;\s]+/).filter(Boolean)) {
      const m = /^(\d+)(?:-(\d+))?$/.exec(part);
      if (!m) fail(T('„{0}“ ist keine VLAN-ID oder kein Bereich', part));
      const from = Number(m[1]);
      const to = Number(m[2] ?? m[1]);
      if (from < 1 || to > 4094 || to < from) fail(T('Bereich {0} ungültig (1–4094)', part));
      for (let v = from; v <= to; v++) ids.add(v);
    }
    if (!ids.size) fail(T('Keine VLAN-IDs angegeben'));
    if (ids.size > MAX_BULK) fail(T('Höchstens {0} VLANs auf einmal', MAX_BULK));
    let created = 0;
    const skipped = [];
    transaction(db, () => {
      for (const vid of ids) {
        const groupId = body.group_id ? Number(body.group_id) : null;
        if (db.prepare('SELECT 1 FROM vlans WHERE vid = ? AND group_id IS ?').get(vid, groupId)) { skipped.push(vid); continue; }
        const a = vlanAttrs({ ...body, vid, name: String(body.name ?? '').replace(/\{vid\}/g, vid) });
        db.prepare('INSERT INTO vlans (group_id, vid, name, description, status, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(a.group_id, a.vid, a.name, a.description, a.status, now());
        created++;
      }
    });
    log('VLANs angelegt', `${created}${skipped.length ? `, ${skipped.length} schon vorhanden` : ''}`);
    return { created, skipped };
  }

  function updateVlan(id, body) {
    const v = writeVlan(requireVlan(id), body);
    log('VLAN geändert', vlanLabel(v));
    return requireVlan(v.id);
  }

  function updateVlans(items) {
    if (!Array.isArray(items) || !items.length) fail(T('Keine VLANs ausgewählt'));
    const changed = transaction(db, () => items.slice(0, MAX_BULK).map(it => writeVlan(requireVlan(it?.id), it)));
    log('VLANs geändert', `${changed.length}: ${changed.slice(0, 5).map(vlanLabel).join(', ')}${changed.length > 5 ? ' …' : ''}`);
    return { updated: changed.length };
  }

  function removeVlans(ids) {
    if (!Array.isArray(ids) || !ids.length) fail(T('Keine VLANs ausgewählt'));
    const list = ids.map(requireVlan);
    transaction(db, () => list.forEach(v => db.prepare('DELETE FROM vlans WHERE id = ?').run(v.id)));
    log('VLANs gelöscht', `${list.length}: ${list.slice(0, 5).map(vlanLabel).join(', ')}${list.length > 5 ? ' …' : ''}`);
    return { deleted: list.length };
  }

  // ---------- ASNs ----------

  const requireAsn = id => db.prepare('SELECT * FROM asns WHERE id = ?').get(Number(id)) || fail(T('ASN nicht gefunden'));
  const asnLabel = a => `AS${a.asn}${a.name ? ` (${a.name})` : ''}`;

  function asnAttrs(body, cur = {}) {
    const a = {
      asn: 'asn' in body ? parseAsn(body.asn) : cur.asn,
      name: 'name' in body ? str(body.name, 100) : cur.name ?? '',
      description: 'description' in body ? text(body.description) : cur.description ?? '',
      status: 'status' in body ? statusOf(body.status, ASN_STATUS, 'active') : cur.status ?? 'active'
    };
    if (!a.asn) fail(T('Ungültige AS-Nummer (1–4294967295, auch „AS65001“ oder „1.10“)'));
    const dup = db.prepare('SELECT id FROM asns WHERE asn = ? AND id != ?').get(a.asn, cur.id ?? -1);
    if (dup) fail(T('AS{0} gibt es bereits', a.asn));
    return a;
  }

  function writeAsn(cur, body) {
    const a = asnAttrs(body, cur);
    db.prepare('UPDATE asns SET asn = ?, name = ?, description = ?, status = ?, updated_at = ? WHERE id = ?').run(a.asn, a.name, a.description, a.status, now(), cur.id);
    return { ...cur, ...a };
  }

  function createAsn(body) {
    const a = asnAttrs(body);
    const id = Number(db.prepare('INSERT INTO asns (asn, name, description, status, updated_at) VALUES (?, ?, ?, ?, ?)').run(a.asn, a.name, a.description, a.status, now()).lastInsertRowid);
    if (body.upstream_id) linkAsn({ asn_id: id, upstream_id: body.upstream_id, kind: body.kind || 'transit' });
    log('ASN angelegt', asnLabel(a));
    return requireAsn(id);
  }

  function updateAsn(id, body) {
    const a = writeAsn(requireAsn(id), body);
    log('ASN geändert', asnLabel(a));
    return requireAsn(a.id);
  }

  function updateAsns(items) {
    if (!Array.isArray(items) || !items.length) fail(T('Keine ASNs ausgewählt'));
    const changed = transaction(db, () => items.slice(0, MAX_BULK).map(it => writeAsn(requireAsn(it?.id), it)));
    log('ASNs geändert', `${changed.length}: ${changed.slice(0, 5).map(asnLabel).join(', ')}${changed.length > 5 ? ' …' : ''}`);
    return { updated: changed.length };
  }

  function removeAsns(ids) {
    if (!Array.isArray(ids) || !ids.length) fail(T('Keine ASNs ausgewählt'));
    const list = ids.map(requireAsn);
    transaction(db, () => list.forEach(a => {
      db.prepare('UPDATE nets SET asn_id = NULL WHERE asn_id = ?').run(a.id);
      db.prepare('UPDATE spaces SET asn_id = NULL WHERE asn_id = ?').run(a.id);
      db.prepare('DELETE FROM asn_links WHERE asn_id = ? OR upstream_id = ?').run(a.id, a.id);
      db.prepare('DELETE FROM asns WHERE id = ?').run(a.id);
    }));
    log('ASNs gelöscht', `${list.length}: ${list.slice(0, 5).map(asnLabel).join(', ')}${list.length > 5 ? ' …' : ''}`);
    return { deleted: list.length };
  }

  // ---------- AD-Sites ----------
  // Wie im Active Directory: Name ohne Leerzeichen/Sonderzeichen, eindeutig (ohne Groß-/Kleinschreibung)

  const requireSite = id => db.prepare('SELECT * FROM ad_sites WHERE id = ?').get(Number(id)) || fail(T('AD-Site nicht gefunden'));

  function siteAttrs(body, cur = {}) {
    const a = {
      name: 'name' in body ? str(body.name, 63) : cur.name ?? '',
      description: 'description' in body ? text(body.description) : cur.description ?? '',
      location: 'location' in body ? str(body.location, 100) : cur.location ?? '',
      status: 'status' in body ? statusOf(body.status, ASN_STATUS, 'active') : cur.status ?? 'active'
    };
    if (!a.name) fail(T('Name fehlt'));
    if (!/^[A-Za-z0-9-]+$/.test(a.name)) fail(T('Site-Name nur mit Buchstaben, Ziffern und Bindestrich (wie im Active Directory)'));
    if (db.prepare('SELECT 1 FROM ad_sites WHERE lower(name) = lower(?) AND id != ?').get(a.name, cur.id ?? -1)) fail(T('AD-Site „{0}“ gibt es bereits', a.name));
    return a;
  }

  function writeSite(cur, body) {
    const a = siteAttrs(body, cur);
    db.prepare('UPDATE ad_sites SET name = ?, description = ?, location = ?, status = ?, updated_at = ? WHERE id = ?').run(a.name, a.description, a.location, a.status, now(), cur.id);
    return { ...cur, ...a };
  }

  function createSite(body) {
    const a = siteAttrs(body);
    const id = Number(db.prepare('INSERT INTO ad_sites (name, description, location, status, updated_at) VALUES (?, ?, ?, ?, ?)').run(a.name, a.description, a.location, a.status, now()).lastInsertRowid);
    log('AD-Site angelegt', a.name);
    return requireSite(id);
  }

  function updateSite(id, body) {
    const a = writeSite(requireSite(id), body);
    log('AD-Site geändert', a.name);
    return requireSite(a.id);
  }

  function updateSites(items) {
    if (!Array.isArray(items) || !items.length) fail(T('Keine AD-Sites ausgewählt'));
    const changed = transaction(db, () => items.slice(0, MAX_BULK).map(it => writeSite(requireSite(it?.id), it)));
    log('AD-Sites geändert', `${changed.length}: ${changed.slice(0, 5).map(x => x.name).join(', ')}${changed.length > 5 ? ' …' : ''}`);
    return { updated: changed.length };
  }

  function removeSites(ids) {
    if (!Array.isArray(ids) || !ids.length) fail(T('Keine AD-Sites ausgewählt'));
    const list = ids.map(requireSite);
    transaction(db, () => list.forEach(x => {
      db.prepare('UPDATE nets SET ad_site_id = NULL WHERE ad_site_id = ?').run(x.id);
      db.prepare('UPDATE spaces SET ad_site_id = NULL WHERE ad_site_id = ?').run(x.id);
      db.prepare('DELETE FROM ad_sites WHERE id = ?').run(x.id);
    }));
    log('AD-Sites gelöscht', `${list.length}: ${list.slice(0, 5).map(x => x.name).join(', ')}${list.length > 5 ? ' …' : ''}`);
    return { deleted: list.length };
  }

  // ---------- Standorte ----------
  // Ein Standort bündelt VLAN-Gruppe, ASN und AD-Site; Netze mit diesem Standort bekommen die drei Werte,
  // solange sie selbst nichts anderes haben.

  const requireLocation = id => db.prepare('SELECT * FROM locations WHERE id = ?').get(Number(id)) || fail(T('Standort nicht gefunden'));
  const refId = (v, table, what) => {
    if (v === null || v === undefined || v === '') return null;
    const id = Number(v);
    if (!Number.isInteger(id) || !db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) fail(T('{0} nicht gefunden', what));
    return id;
  };

  function locationAttrs(body, cur = {}) {
    const pick = (k, max = 200) => (k in body ? str(body[k], max) : cur[k] ?? '');
    const a = {
      name: pick('name', 100), code: pick('code', 20), address: pick('address', 300), contact: pick('contact', 300),
      description: 'description' in body ? text(body.description) : cur.description ?? '',
      status: 'status' in body ? statusOf(body.status, ASN_STATUS, 'active') : cur.status ?? 'active',
      vlan_group_id: 'vlan_group_id' in body ? refId(body.vlan_group_id, 'vlan_groups', 'VLAN-Gruppe') : cur.vlan_group_id ?? null,
      asn_id: 'asn_id' in body ? refId(body.asn_id, 'asns', 'ASN') : cur.asn_id ?? null,
      ad_site_id: 'ad_site_id' in body ? refId(body.ad_site_id, 'ad_sites', 'AD-Site') : cur.ad_site_id ?? null
    };
    if (!a.name) fail(T('Name fehlt'));
    if (db.prepare('SELECT 1 FROM locations WHERE lower(name) = lower(?) AND id != ?').get(a.name, cur.id ?? -1)) fail(T('Standort „{0}“ gibt es bereits', a.name));
    return a;
  }
  const LOC_COLS = ['name', 'code', 'address', 'contact', 'description', 'status', 'vlan_group_id', 'asn_id', 'ad_site_id'];

  function writeLocation(cur, body) {
    const a = locationAttrs(body, cur);
    db.prepare(`UPDATE locations SET ${LOC_COLS.map(c => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...LOC_COLS.map(c => a[c]), now(), cur.id);
    return { ...cur, ...a };
  }

  function createLocation(body) {
    const a = locationAttrs(body);
    const id = Number(db.prepare(`INSERT INTO locations (${LOC_COLS.join(', ')}, updated_at) VALUES (${LOC_COLS.map(() => '?').join(', ')}, ?)`)
      .run(...LOC_COLS.map(c => a[c]), now()).lastInsertRowid);
    log('Standort angelegt', a.name);
    return requireLocation(id);
  }

  function updateLocation(id, body) {
    const a = writeLocation(requireLocation(id), body);
    log('Standort geändert', a.name);
    return requireLocation(a.id);
  }

  function updateLocations(items) {
    if (!Array.isArray(items) || !items.length) fail(T('Keine Standorte ausgewählt'));
    const changed = transaction(db, () => items.slice(0, MAX_BULK).map(it => writeLocation(requireLocation(it?.id), it)));
    log('Standorte geändert', `${changed.length}: ${changed.slice(0, 5).map(x => x.name).join(', ')}${changed.length > 5 ? ' …' : ''}`);
    return { updated: changed.length };
  }

  function removeLocations(ids) {
    if (!Array.isArray(ids) || !ids.length) fail(T('Keine Standorte ausgewählt'));
    const list = ids.map(requireLocation);
    transaction(db, () => list.forEach(x => {
      for (const t of ['nets', 'addresses', 'spaces']) db.prepare(`UPDATE ${t} SET location_id = NULL WHERE location_id = ?`).run(x.id);
      db.prepare('DELETE FROM loc_links WHERE location_id = ?').run(x.id);
      db.prepare('DELETE FROM locations WHERE id = ?').run(x.id);
    }));
    log('Standorte gelöscht', list.map(x => x.name).join(', '));
    return { deleted: list.length };
  }

  // ---------- VRFs ----------

  const requireVrf = id => db.prepare('SELECT * FROM vrfs WHERE id = ?').get(Number(id)) || fail(T('VRF nicht gefunden'));
  const VRF_COLS = ['name', 'rd', 'rt_import', 'rt_export', 'description', 'status'];
  // RD/RT: ASN:Nummer oder IP:Nummer, mehrere RTs mit Komma
  const RD_RE = /^(\d{1,10}|\d{1,3}(\.\d{1,3}){3}):\d{1,10}$/;

  function vrfAttrs(body, cur = {}) {
    const pick = (k, max = 200) => (k in body ? str(body[k], max) : cur[k] ?? '');
    const a = {
      name: pick('name', 64), rd: pick('rd', 40), rt_import: pick('rt_import', 400), rt_export: pick('rt_export', 400),
      description: 'description' in body ? text(body.description) : cur.description ?? '',
      status: 'status' in body ? statusOf(body.status, ASN_STATUS, 'active') : cur.status ?? 'active'
    };
    if (!a.name) fail(T('Name fehlt'));
    if (a.rd && !RD_RE.test(a.rd)) fail(T('RD als ASN:Nummer oder IP:Nummer, z. B. 65000:10'));
    for (const rt of [a.rt_import, a.rt_export].join(',').split(/[,\s]+/).filter(Boolean)) if (!RD_RE.test(rt)) fail(T('Route-Target „{0}“ ungültig (z. B. 65000:10)', rt));
    if (db.prepare('SELECT 1 FROM vrfs WHERE lower(name) = lower(?) AND id != ?').get(a.name, cur.id ?? -1)) fail(T('VRF „{0}“ gibt es bereits', a.name));
    if (a.rd && db.prepare('SELECT 1 FROM vrfs WHERE rd = ? AND id != ?').get(a.rd, cur.id ?? -1)) fail(T('RD {0} ist schon vergeben', a.rd));
    return a;
  }

  function writeVrf(cur, body) {
    const a = vrfAttrs(body, cur);
    db.prepare(`UPDATE vrfs SET ${VRF_COLS.map(c => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...VRF_COLS.map(c => a[c]), now(), cur.id);
    return { ...cur, ...a };
  }

  function createVrf(body) {
    const a = vrfAttrs(body);
    const id = Number(db.prepare(`INSERT INTO vrfs (${VRF_COLS.join(', ')}, updated_at) VALUES (${VRF_COLS.map(() => '?').join(', ')}, ?)`).run(...VRF_COLS.map(c => a[c]), now()).lastInsertRowid);
    log('VRF angelegt', a.name);
    return requireVrf(id);
  }

  function updateVrf(id, body) {
    const a = writeVrf(requireVrf(id), body);
    log('VRF geändert', a.name);
    return requireVrf(a.id);
  }

  function updateVrfs(items) {
    if (!Array.isArray(items) || !items.length) fail(T('Keine VRFs ausgewählt'));
    const changed = transaction(db, () => items.slice(0, MAX_BULK).map(it => writeVrf(requireVrf(it?.id), it)));
    log('VRFs geändert', changed.map(x => x.name).slice(0, 5).join(', '));
    return { updated: changed.length };
  }

  function removeVrfs(ids) {
    if (!Array.isArray(ids) || !ids.length) fail(T('Keine VRFs ausgewählt'));
    const list = ids.map(requireVrf);
    transaction(db, () => list.forEach(x => {
      db.prepare('UPDATE nets SET vrf_id = NULL WHERE vrf_id = ?').run(x.id);
      db.prepare('UPDATE spaces SET vrf_id = NULL WHERE vrf_id = ?').run(x.id);
      db.prepare('DELETE FROM vrfs WHERE id = ?').run(x.id);
    }));
    log('VRFs gelöscht', list.map(x => x.name).join(', '));
    return { deleted: list.length };
  }

  // ---------- Eigene Felder ----------

  const requireField = id => db.prepare('SELECT * FROM custom_fields WHERE id = ?').get(Number(id)) || fail(T('Feld nicht gefunden'));

  function fieldAttrs(body, cur = {}) {
    const a = {
      name: 'name' in body ? str(body.name, 60) : cur.name ?? '',
      target: 'target' in body ? (FIELD_TARGETS.includes(body.target) ? body.target : 'nets') : cur.target ?? 'nets',
      type: 'type' in body ? (FIELD_TYPES.includes(body.type) ? body.type : 'text') : cur.type ?? 'text',
      options: 'options' in body ? String(body.options ?? '').split(',').map(o => o.trim()).filter(Boolean).join(', ').slice(0, 1000) : cur.options ?? '',
      inherit: 'inherit' in body ? (body.inherit ? 1 : 0) : cur.inherit ?? 0
    };
    if (!a.name) fail(T('Name fehlt'));
    if (a.type === 'select' && !a.options) fail(T('Auswahlwerte angeben, z. B. „Produktion, Test, Labor“'));
    return a;
  }

  function createField(body) {
    const a = fieldAttrs(body);
    const base = a.name.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'feld';
    let key = base;
    for (let i = 2; db.prepare('SELECT 1 FROM custom_fields WHERE key = ?').get(key); i++) key = `${base}_${i}`;
    const sort = (db.prepare('SELECT MAX(sort) AS m FROM custom_fields').get().m ?? 0) + 1;
    const id = Number(db.prepare('INSERT INTO custom_fields (key, name, target, type, options, inherit, sort) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(key, a.name, a.target, a.type, a.options, a.inherit, sort).lastInsertRowid);
    log('Eigenes Feld angelegt', a.name);
    return requireField(id);
  }

  function updateField(id, body) {
    const f = requireField(id);
    const a = fieldAttrs(body, f);
    db.prepare('UPDATE custom_fields SET name = ?, target = ?, type = ?, options = ?, inherit = ? WHERE id = ?').run(a.name, a.target, a.type, a.options, a.inherit, f.id);
    if (Number.isInteger(body.sort)) db.prepare('UPDATE custom_fields SET sort = ? WHERE id = ?').run(body.sort, f.id);
    log('Eigenes Feld geändert', a.name);
    return requireField(f.id);
  }

  // Werte des Felds werden mit entfernt (über Rückgängig wiederherstellbar)
  function removeField(id) {
    const f = requireField(id);
    transaction(db, () => {
      for (const t of ['nets', 'addresses']) {
        db.prepare(`UPDATE ${t} SET custom = json_remove(custom, ?) WHERE json_extract(custom, ?) IS NOT NULL`).run(`$.${f.key}`, `$.${f.key}`);
      }
      db.prepare('DELETE FROM custom_fields WHERE id = ?').run(f.id);
    });
    log('Eigenes Feld gelöscht', f.name);
  }

  // Liegt "target" (über Transit-Beziehungen) hinter "from"? – verhindert Kreise
  function isBehind(fromId, targetId) {
    const seen = new Set();
    const stack = [fromId];
    while (stack.length) {
      const id = stack.pop();
      if (id === targetId) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const r of db.prepare("SELECT asn_id FROM asn_links WHERE upstream_id = ? AND kind = 'transit'").all(id)) stack.push(r.asn_id);
    }
    return false;
  }

  // asn_id liegt hinter upstream_id (Transit) bzw. ist Peer von upstream_id
  function linkAsn(body) {
    const a = requireAsn(body.asn_id);
    const up = requireAsn(body.upstream_id);
    const kind = LINK_KINDS.includes(body.kind) ? body.kind : 'transit';
    if (a.id === up.id) fail(T('Ein AS kann nicht sein eigener Upstream sein'));
    if (db.prepare('SELECT 1 FROM asn_links WHERE (asn_id = ? AND upstream_id = ?) OR (asn_id = ? AND upstream_id = ?)').get(a.id, up.id, up.id, a.id)) {
      fail(T('Zwischen AS{0} und AS{1} gibt es bereits eine Verbindung', a.asn, up.asn));
    }
    if (kind === 'transit' && isBehind(a.id, up.id)) fail(T('AS{0} liegt bereits hinter AS{1} – das ergäbe einen Kreis', up.asn, a.asn));
    const id = Number(db.prepare('INSERT INTO asn_links (asn_id, upstream_id, kind, note) VALUES (?, ?, ?, ?)').run(a.id, up.id, kind, str(body.note)).lastInsertRowid);
    log('ASN-Verbindung angelegt', `AS${a.asn} ${kind === 'transit' ? 'hinter' : 'peert mit'} AS${up.asn}`);
    return db.prepare('SELECT * FROM asn_links WHERE id = ?').get(id);
  }

  function updateLink(id, body) {
    const l = db.prepare('SELECT * FROM asn_links WHERE id = ?').get(Number(id)) || fail(T('Verbindung nicht gefunden'));
    const kind = LINK_KINDS.includes(body.kind) ? body.kind : l.kind;
    if (kind === 'transit' && l.kind !== 'transit' && isBehind(l.asn_id, l.upstream_id)) fail(T('Das ergäbe einen Kreis'));
    db.prepare('UPDATE asn_links SET kind = ?, note = ? WHERE id = ?').run(kind, 'note' in body ? str(body.note) : l.note, l.id);
    log('ASN-Verbindung geändert', `#${l.id}`);
    return db.prepare('SELECT * FROM asn_links WHERE id = ?').get(l.id);
  }

  function unlinkAsn(id) {
    const l = db.prepare('SELECT * FROM asn_links WHERE id = ?').get(Number(id)) || fail(T('Verbindung nicht gefunden'));
    db.prepare('DELETE FROM asn_links WHERE id = ?').run(l.id);
    const a = requireAsn(l.asn_id);
    const up = requireAsn(l.upstream_id);
    log('ASN-Verbindung entfernt', `AS${a.asn} – AS${up.asn}`);
  }

  function dump() {
    return {
      vlan_groups: db.prepare('SELECT * FROM vlan_groups ORDER BY sort, id').all(),
      vlans: db.prepare('SELECT * FROM vlans ORDER BY group_id, vid').all(),
      asns: db.prepare('SELECT * FROM asns ORDER BY asn').all(),
      asn_links: db.prepare('SELECT * FROM asn_links ORDER BY id').all(),
      ad_sites: db.prepare('SELECT * FROM ad_sites ORDER BY lower(name)').all(),
      locations: db.prepare('SELECT * FROM locations ORDER BY lower(name)').all(),
      loc_links: db.prepare('SELECT kind, ref_id, location_id FROM loc_links').all(),
      vrfs: db.prepare('SELECT * FROM vrfs ORDER BY lower(name)').all(),
      custom_fields: db.prepare('SELECT * FROM custom_fields ORDER BY sort, id').all().map(f => ({ ...f, inherit: !!f.inherit }))
    };
  }

  return {
    dump,
    createGroup, updateGroup, removeGroup,
    createVlan, createVlans, updateVlan, updateVlans, removeVlans,
    createAsn, updateAsn, updateAsns, removeAsns, linkAsn, updateLink, unlinkAsn,
    createSite, updateSite, updateSites, removeSites,
    createLocation, updateLocation, updateLocations, removeLocations,
    createVrf, updateVrf, updateVrfs, removeVrfs,
    createField, updateField, removeField
  };
}
