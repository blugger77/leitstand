// Verwaltung von Mandanten, Sicherheitszonen, VLANs, ASNs, AD-Sites, Standorten, VRFs und eigenen Feldern des Netzplans.
// VLANs sind in Gruppen organisiert (z. B. je Standort/Switch-Domäne), dieselbe VLAN-ID darf es in
// verschiedenen Gruppen geben. ASNs haben Beziehungen: Transit (Upstream → dahinterliegendes AS) oder Peering.
import { transaction } from './tx.js';
import { T, raw } from './i18n.js';

export const VLAN_STATUS = ['active', 'planned', 'reserved', 'deprecated'];
export const ASN_STATUS = ['active', 'planned', 'reserved', 'deprecated'];
const LINK_KINDS = ['transit', 'peering'];
// Was über eine Verbindung gelernt wird (Sicht des AS dahinter bzw. beider Peers)
const LINK_ROUTES = ['', 'full', 'default', 'partial', 'customer', 'none'];
const LINK_PROTOS = ['', 'ebgp', 'ibgp', 'static', 'ospf', 'other'];
export const STAGES = ['P', 'Q', 'D'];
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
    asn         INTEGER NOT NULL,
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
  -- Mandanten (Firma A, Privat, Produktion …) gruppieren die Bereiche
  CREATE TABLE IF NOT EXISTS tenants (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    sort        INTEGER NOT NULL DEFAULT 0
  );
  -- Sicherheitszonen: ein Netz gehört keiner oder genau einer Zone an
  CREATE TABLE IF NOT EXISTS zones (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    color       TEXT NOT NULL DEFAULT '',
    level       TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    sort        INTEGER NOT NULL DEFAULT 0,
    updated_at  TEXT NOT NULL DEFAULT ''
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

export const REGISTRY_TABLES = ['tenants', 'zones', 'vlan_groups', 'vlans', 'asns', 'asn_links', 'ad_sites', 'locations', 'loc_links', 'vrfs', 'custom_fields'];
const FIELD_TYPES = ['text', 'number', 'date', 'datetime', 'select'];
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
  const { fail, log, now, tenancy } = store.internal;
  // Mandant aus dem Request (leer = gemeinsam); Namen müssen nur innerhalb eines Mandanten (und gegenüber Gemeinsamem) eindeutig sein
  const tenantIn = (body, cur = {}) => ('tenant_id' in body ? tenancy.tenantRef(body.tenant_id) : cur.tenant_id ?? null);
  const SCOPE = '(tenant_id IS ? OR tenant_id IS NULL OR ? IS NULL)';

  // ---------- VLAN-Gruppen ----------

  const requireGroup = id => db.prepare('SELECT * FROM vlan_groups WHERE id = ?').get(Number(id)) || fail(T('VLAN-Gruppe nicht gefunden'));

  function createGroup(body) {
    const name = str(body.name);
    if (!name) fail(T('Name fehlt'));
    const sort = (db.prepare('SELECT MAX(sort) AS m FROM vlan_groups').get().m ?? 0) + 1;
    const id = Number(db.prepare('INSERT INTO vlan_groups (name, description, sort, tenant_id) VALUES (?, ?, ?, ?)').run(name, text(body.description), sort, tenantIn(body)).lastInsertRowid);
    log('VLAN-Gruppe angelegt', name);
    return requireGroup(id);
  }

  function updateGroup(id, body) {
    const g = requireGroup(id);
    const name = 'name' in body ? str(body.name) : g.name;
    if (!name) fail(T('Name fehlt'));
    db.prepare('UPDATE vlan_groups SET name = ?, description = ? WHERE id = ?').run(name, 'description' in body ? text(body.description) : g.description, g.id);
    tenancy.setTenant('vlan_groups', g, tenantIn(body, g));
    // VLANs der Gruppe folgen ihrem Mandanten
    const gt = requireGroup(g.id).tenant_id ?? null;
    if (gt !== null) db.prepare('UPDATE vlans SET tenant_id = ? WHERE group_id = ? AND tenant_id IS NOT ?').run(gt, g.id, gt);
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
    // Mandant: in einer Gruppe mit Mandant gilt deren Mandant; ohne Gruppe bzw. in gemeinsamen Gruppen ein eigener (leer = gemeinsam)
    const groupTenant = a.group_id !== null ? requireGroup(a.group_id).tenant_id ?? null : null;
    a.tenant_id = tenantIn(body, cur);
    if (groupTenant !== null) {
      if ('tenant_id' in body && a.tenant_id !== null && a.tenant_id !== groupTenant) fail(T('Die VLAN-Gruppe gehört zu einem anderen Mandanten'));
      a.tenant_id = groupTenant;
    }
    const dup = a.group_id !== null
      ? db.prepare('SELECT id FROM vlans WHERE vid = ? AND group_id = ? AND id != ?').get(a.vid, a.group_id, cur.id ?? -1)
      : db.prepare(`SELECT id FROM vlans WHERE vid = ? AND group_id IS NULL AND id != ? AND ${SCOPE}`).get(a.vid, cur.id ?? -1, a.tenant_id, a.tenant_id);
    if (dup) fail(T('VLAN {0} gibt es in dieser Gruppe bereits', a.vid));
    return a;
  }

  function writeVlan(cur, body) {
    const a = vlanAttrs(body, cur);
    db.prepare('UPDATE vlans SET group_id = ?, vid = ?, name = ?, description = ?, status = ?, tenant_id = ?, updated_at = ? WHERE id = ?')
      .run(a.group_id, a.vid, a.name, a.description, a.status, a.tenant_id, now(), cur.id);
    return { ...cur, ...a };
  }

  function createVlan(body) {
    const a = vlanAttrs(body);
    const id = Number(db.prepare('INSERT INTO vlans (group_id, vid, name, description, status, tenant_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(a.group_id, a.vid, a.name, a.description, a.status, a.tenant_id, now()).lastInsertRowid);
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
        let a;
        try {
          a = vlanAttrs({ ...body, vid, name: String(body.name ?? '').replace(/\{vid\}/g, vid) });
        } catch (err) {
          if (String(err.msg?.key ?? '').startsWith('VLAN {0} gibt es')) { skipped.push(vid); continue; }
          throw err;
        }
        db.prepare('INSERT INTO vlans (group_id, vid, name, description, status, tenant_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(a.group_id, a.vid, a.name, a.description, a.status, a.tenant_id, now());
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
  // Stages als Liste aus P, Q, D (Komma, Leerzeichen oder Array)
  const stagesOf = v => {
    const list = (Array.isArray(v) ? v : String(v ?? '').split(/[\s,;]+/)).map(x => String(x).trim().toUpperCase()).filter(Boolean);
    for (const x of list) if (!STAGES.includes(x)) fail(T('Stage „{0}“ unbekannt – erlaubt sind {1}', x, STAGES.join(', ')));
    return STAGES.filter(x => list.includes(x)).join(',');
  };

  function asnAttrs(body, cur = {}) {
    const a = {
      asn: 'asn' in body ? parseAsn(body.asn) : cur.asn,
      name: 'name' in body ? str(body.name, 100) : cur.name ?? '',
      description: 'description' in body ? text(body.description) : cur.description ?? '',
      status: 'status' in body ? statusOf(body.status, ASN_STATUS, 'active') : cur.status ?? 'active',
      stages: 'stages' in body ? stagesOf(body.stages) : cur.stages ?? '',
      tenant_id: tenantIn(body, cur)
    };
    if (!a.asn) fail(T('Ungültige AS-Nummer (1–4294967295, auch „AS65001“ oder „1.10“)'));
    // Dieselbe AS-Nummer darf mehrfach vorkommen (z. B. Meraki-Areas), muss dann aber am Namen unterscheidbar sein
    const dup = db.prepare(`SELECT id FROM asns WHERE asn = ? AND lower(name) = lower(?) AND id != ? AND ${SCOPE}`).get(a.asn, a.name, cur.id ?? -1, a.tenant_id, a.tenant_id);
    if (dup) fail(T('AS{0} mit diesem Namen gibt es bereits – mehrfach vergebene ASNs am Namen unterscheiden', a.asn));
    return a;
  }

  function writeAsn(cur, body) {
    const a = asnAttrs(body, cur);
    db.prepare('UPDATE asns SET asn = ?, name = ?, description = ?, status = ?, stages = ?, updated_at = ? WHERE id = ?').run(a.asn, a.name, a.description, a.status, a.stages, now(), cur.id);
    tenancy.setTenant('asns', cur, a.tenant_id);
    return { ...cur, ...a };
  }

  function createAsn(body) {
    const a = asnAttrs(body);
    const id = Number(db.prepare('INSERT INTO asns (asn, name, description, status, stages, tenant_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(a.asn, a.name, a.description, a.status, a.stages, a.tenant_id, now()).lastInsertRowid);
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

  // Plan-Anordnung: eigene Positionen der ASNs (null = automatisch). reset leert alle übergebenen.
  function setAsnLayout(body) {
    const items = Array.isArray(body?.positions) ? body.positions.slice(0, 2000) : [];
    if (!items.length) fail(T('Keine ASNs ausgewählt'));
    const num = v => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);
    transaction(db, () => items.forEach(it => {
      const a = requireAsn(it?.id);
      const x = body.reset ? null : num(it.x);
      const y = body.reset ? null : num(it.y);
      if (a.plan_x !== x || a.plan_y !== y) db.prepare('UPDATE asns SET plan_x = ?, plan_y = ? WHERE id = ?').run(x, y, a.id);
    }));
    log(body.reset ? 'ASN-Plan automatisch angeordnet' : 'ASN-Plan angeordnet', items.length === 1 ? asnLabel(requireAsn(items[0].id)) : `${items.length} ASNs`);
    return { ok: true };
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
      status: 'status' in body ? statusOf(body.status, ASN_STATUS, 'active') : cur.status ?? 'active',
      tenant_id: tenantIn(body, cur)
    };
    if (!a.name) fail(T('Name fehlt'));
    if (!/^[A-Za-z0-9-]+$/.test(a.name)) fail(T('Site-Name nur mit Buchstaben, Ziffern und Bindestrich (wie im Active Directory)'));
    if (db.prepare(`SELECT 1 FROM ad_sites WHERE lower(name) = lower(?) AND id != ? AND ${SCOPE}`).get(a.name, cur.id ?? -1, a.tenant_id, a.tenant_id)) fail(T('AD-Site „{0}“ gibt es bereits', a.name));
    return a;
  }

  function writeSite(cur, body) {
    const a = siteAttrs(body, cur);
    db.prepare('UPDATE ad_sites SET name = ?, description = ?, location = ?, status = ?, updated_at = ? WHERE id = ?').run(a.name, a.description, a.location, a.status, now(), cur.id);
    tenancy.setTenant('ad_sites', cur, a.tenant_id);
    return { ...cur, ...a };
  }

  function createSite(body) {
    const a = siteAttrs(body);
    const id = Number(db.prepare('INSERT INTO ad_sites (name, description, location, status, tenant_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(a.name, a.description, a.location, a.status, a.tenant_id, now()).lastInsertRowid);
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

  const tzIn = v => {
    const z = String(v || '').trim();
    if (!z) return '';
    try { new Intl.DateTimeFormat('en', { timeZone: z }); } catch { fail(T('Zeitzone „{0}“ unbekannt – z. B. Europe/Vienna oder America/New_York', z)); }
    return z;
  };
  const matchIn = v => {
    const p = str(v, 200);
    if (p) { try { new RegExp(p, 'i'); } catch { fail(T('Ungültiges Muster: {0}', raw(p))); } }
    return p;
  };
  function locationAttrs(body, cur = {}) {
    const pick = (k, max = 200) => (k in body ? str(body[k], max) : cur[k] ?? '');
    const a = {
      name: pick('name', 100), code: pick('code', 20), address: pick('address', 300), contact: pick('contact', 300),
      description: 'description' in body ? text(body.description) : cur.description ?? '',
      status: 'status' in body ? statusOf(body.status, ASN_STATUS, 'active') : cur.status ?? 'active',
      vlan_group_id: 'vlan_group_id' in body ? refId(body.vlan_group_id, 'vlan_groups', 'VLAN-Gruppe') : cur.vlan_group_id ?? null,
      asn_id: 'asn_id' in body ? refId(body.asn_id, 'asns', 'ASN') : cur.asn_id ?? null,
      ad_site_id: 'ad_site_id' in body ? refId(body.ad_site_id, 'ad_sites', 'AD-Site') : cur.ad_site_id ?? null,
      // Zeitzone (IANA, z. B. Europe/Vienna) – leer = Zeitzone des Leitstands
      timezone: 'timezone' in body ? tzIn(body.timezone) : cur.timezone ?? '',
      // Muster (regulärer Ausdruck) für Gerätenamen: Geräte aus dem Monitoring, deren Name passt, gehören hierher
      dev_match: 'dev_match' in body ? matchIn(body.dev_match) : cur.dev_match ?? '',
      tenant_id: tenantIn(body, cur)
    };
    if (!a.name) fail(T('Name fehlt'));
    if (db.prepare(`SELECT 1 FROM locations WHERE lower(name) = lower(?) AND id != ? AND ${SCOPE}`).get(a.name, cur.id ?? -1, a.tenant_id, a.tenant_id)) fail(T('Standort „{0}“ gibt es bereits', a.name));
    // Ein Standort darf nur gemeinsame bzw. eigene VLAN-Gruppen, ASNs und AD-Sites bündeln
    tenancy.checkRefs(a.tenant_id, { vlan_group_id: a.vlan_group_id, asn_id: a.asn_id, ad_site_id: a.ad_site_id });
    return a;
  }
  const LOC_COLS = ['name', 'code', 'address', 'contact', 'description', 'status', 'vlan_group_id', 'asn_id', 'ad_site_id', 'timezone', 'dev_match'];
  // Mandant erst nach der Prüfung der Verwendung umstellen

  function writeLocation(cur, body) {
    const a = locationAttrs(body, cur);
    db.prepare(`UPDATE locations SET ${LOC_COLS.map(c => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...LOC_COLS.map(c => a[c]), now(), cur.id);
    tenancy.setTenant('locations', cur, a.tenant_id);
    return { ...cur, ...a };
  }

  function createLocation(body) {
    const a = locationAttrs(body);
    const id = Number(db.prepare(`INSERT INTO locations (${LOC_COLS.join(', ')}, tenant_id, updated_at) VALUES (${LOC_COLS.map(() => '?').join(', ')}, ?, ?)`)
      .run(...LOC_COLS.map(c => a[c]), a.tenant_id, now()).lastInsertRowid);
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
      status: 'status' in body ? statusOf(body.status, ASN_STATUS, 'active') : cur.status ?? 'active',
      tenant_id: tenantIn(body, cur)
    };
    if (!a.name) fail(T('Name fehlt'));
    if (a.rd && !RD_RE.test(a.rd)) fail(T('RD als ASN:Nummer oder IP:Nummer, z. B. 65000:10'));
    for (const rt of [a.rt_import, a.rt_export].join(',').split(/[,\s]+/).filter(Boolean)) if (!RD_RE.test(rt)) fail(T('Route-Target „{0}“ ungültig (z. B. 65000:10)', rt));
    if (db.prepare(`SELECT 1 FROM vrfs WHERE lower(name) = lower(?) AND id != ? AND ${SCOPE}`).get(a.name, cur.id ?? -1, a.tenant_id, a.tenant_id)) fail(T('VRF „{0}“ gibt es bereits', a.name));
    if (a.rd && db.prepare(`SELECT 1 FROM vrfs WHERE rd = ? AND id != ? AND ${SCOPE}`).get(a.rd, cur.id ?? -1, a.tenant_id, a.tenant_id)) fail(T('RD {0} ist schon vergeben', a.rd));
    return a;
  }

  function writeVrf(cur, body) {
    const a = vrfAttrs(body, cur);
    db.prepare(`UPDATE vrfs SET ${VRF_COLS.map(c => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...VRF_COLS.map(c => a[c]), now(), cur.id);
    tenancy.setTenant('vrfs', cur, a.tenant_id);
    return { ...cur, ...a };
  }

  function createVrf(body) {
    const a = vrfAttrs(body);
    const id = Number(db.prepare(`INSERT INTO vrfs (${VRF_COLS.join(', ')}, tenant_id, updated_at) VALUES (${VRF_COLS.map(() => '?').join(', ')}, ?, ?)`).run(...VRF_COLS.map(c => a[c]), a.tenant_id, now()).lastInsertRowid);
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
      inherit: 'inherit' in body ? (body.inherit ? 1 : 0) : cur.inherit ?? 0,
      // 1 = als Spalte standardmäßig sichtbar, 0 = nur einblendbar
      visible: 'visible' in body ? (body.visible === false || body.visible === 0 || body.visible === '0' ? 0 : 1) : cur.visible ?? 1,
      tenant_id: tenantIn(body, cur)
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
    const id = Number(db.prepare('INSERT INTO custom_fields (key, name, target, type, options, inherit, visible, sort, tenant_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(key, a.name, a.target, a.type, a.options, a.inherit, a.visible, sort, a.tenant_id).lastInsertRowid);
    log('Eigenes Feld angelegt', a.name);
    return requireField(id);
  }

  function updateField(id, body) {
    const f = requireField(id);
    const a = fieldAttrs(body, f);
    db.prepare('UPDATE custom_fields SET name = ?, target = ?, type = ?, options = ?, inherit = ?, visible = ? WHERE id = ?').run(a.name, a.target, a.type, a.options, a.inherit, a.visible, f.id);
    tenancy.setTenant('custom_fields', f, a.tenant_id);
    if (Number.isInteger(body.sort)) db.prepare('UPDATE custom_fields SET sort = ? WHERE id = ?').run(body.sort, f.id);
    log('Eigenes Feld geändert', a.name);
    return requireField(f.id);
  }

  // Wie oft ist ein Feld befüllt (Netze, Adressen)?
  const fieldUsage = f => Object.fromEntries(['nets', 'addresses'].map(t => [t,
    db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE json_extract(custom, ?) IS NOT NULL`).get(`$."${f.key}"`).n]));

  function clearValues(f) {
    let n = 0;
    for (const t of ['nets', 'addresses']) {
      n += db.prepare(`UPDATE ${t} SET custom = json_remove(custom, ?) WHERE json_extract(custom, ?) IS NOT NULL`).run(`$."${f.key}"`, `$."${f.key}"`).changes;
    }
    return n;
  }

  // Alle Werte eines Felds entfernen (das Feld selbst bleibt)
  function clearField(id) {
    const f = requireField(id);
    const cleared = transaction(db, () => clearValues(f));
    log('Werte eines eigenen Felds bereinigt', `${f.name}: ${cleared}`);
    return { cleared };
  }

  // Ein benutztes Feld lässt sich nur zusammen mit einer Bereinigung aller Werte löschen (mode = 'cleanup')
  function removeField(id, mode = '') {
    const f = requireField(id);
    const use = fieldUsage(f);
    const used = use.nets + use.addresses;
    if (used && mode !== 'cleanup') fail(T('„{0}“ ist bei {1} Netzen und {2} Adressen befüllt – zuerst bereinigen oder mit Bereinigung löschen', f.name, use.nets, use.addresses));
    transaction(db, () => {
      clearValues(f);
      db.prepare('DELETE FROM custom_fields WHERE id = ?').run(f.id);
    });
    log('Eigenes Feld gelöscht', used ? `${f.name} (${used} Werte bereinigt)` : f.name);
    return { cleared: used };
  }

  // Mehrere Felder auf einmal: set = { tenant_id?, target?, inherit?, visible? } – alles oder nichts
  function bulkFields(ids, set = {}) {
    if (!Array.isArray(ids) || !ids.length) fail(T('Keine Felder ausgewählt'));
    const list = ids.map(requireField);
    const body = Object.fromEntries(['tenant_id', 'target', 'inherit', 'visible'].filter(k => k in set).map(k => [k, set[k]]));
    if (!Object.keys(body).length) fail(T('Nichts zu ändern'));
    transaction(db, () => { for (const f of list) updateFieldQuiet(f, body); });
    log('Eigene Felder geändert', `${list.length}: ${list.slice(0, 5).map(f => f.name).join(', ')}${list.length > 5 ? ' …' : ''}`);
    return { updated: list.length };
  }
  function updateFieldQuiet(f, body) {
    const a = fieldAttrs(body, f);
    db.prepare('UPDATE custom_fields SET target = ?, inherit = ?, visible = ? WHERE id = ?').run(a.target, a.inherit, a.visible, f.id);
    if ('tenant_id' in body) tenancy.setTenant('custom_fields', f, a.tenant_id);
  }
  // Mehrere Felder löschen; cleanup: befüllte Felder samt Werten (sonst nur unbenutzte)
  function bulkRemoveFields(ids, cleanup = false) {
    if (!Array.isArray(ids) || !ids.length) fail(T('Keine Felder ausgewählt'));
    const list = ids.map(requireField);
    let cleared = 0;
    const usedOnes = list.filter(f => { const u = fieldUsage(f); return u.nets + u.addresses > 0; });
    if (usedOnes.length && !cleanup) fail(T('{0} der Felder sind noch befüllt – nur mit Bereinigung löschen', usedOnes.length));
    transaction(db, () => {
      for (const f of list) {
        cleared += clearValues(f);
        db.prepare('DELETE FROM custom_fields WHERE id = ?').run(f.id);
      }
    });
    log('Eigene Felder gelöscht', `${list.length}: ${list.slice(0, 5).map(f => f.name).join(', ')}${list.length > 5 ? ' …' : ''}${cleared ? ` (${cleared} Werte bereinigt)` : ''}`);
    return { deleted: list.length, cleared };
  }

  // ---------- Mandanten ----------

  const requireTenant = id => db.prepare('SELECT * FROM tenants WHERE id = ?').get(Number(id)) || fail(T('Mandant nicht gefunden'));

  function createTenant(body) {
    const name = str(body.name, 100);
    if (!name) fail(T('Name fehlt'));
    if (db.prepare('SELECT 1 FROM tenants WHERE lower(name) = lower(?)').get(name)) fail(T('Mandant „{0}“ gibt es bereits', name));
    const sort = (db.prepare('SELECT MAX(sort) AS m FROM tenants').get().m ?? 0) + 1;
    const id = Number(db.prepare('INSERT INTO tenants (name, description, sort, autark) VALUES (?, ?, ?, ?)').run(name, text(body.description), sort, body.autark ? 1 : 0).lastInsertRowid);
    log('Mandant angelegt', name);
    return requireTenant(id);
  }

  function updateTenant(id, body) {
    const tn = requireTenant(id);
    const name = 'name' in body ? str(body.name, 100) : tn.name;
    if (!name) fail(T('Name fehlt'));
    if (db.prepare('SELECT 1 FROM tenants WHERE lower(name) = lower(?) AND id != ?').get(name, tn.id)) fail(T('Mandant „{0}“ gibt es bereits', name));
    db.prepare('UPDATE tenants SET name = ?, description = ? WHERE id = ?').run(name, 'description' in body ? text(body.description) : tn.description, tn.id);
    // Autark: keine globalen Einträge mehr – nur möglich, wenn der Mandant keine verwendet
    if ('autark' in body && !!body.autark !== !!tn.autark) {
      if (body.autark) {
        const used = tenancy.globalsUsedBy(tn.id);
        if (used.length) {
          fail(T('„{0}“ verwendet noch {1} globale Einträge (z. B. {2}) – zuerst über „Globale Einträge zuordnen …“ dem Mandanten zuordnen', raw(name), used.length, raw(used.slice(0, 3).map(u => u.label).join(', '))));
        }
      }
      db.prepare('UPDATE tenants SET autark = ? WHERE id = ?').run(body.autark ? 1 : 0, tn.id);
    }
    if (Number.isInteger(body.sort)) db.prepare('UPDATE tenants SET sort = ? WHERE id = ?').run(body.sort, tn.id);
    log('Mandant geändert', name);
    return requireTenant(tn.id);
  }

  // mode 'keep': Bereiche bleiben (ohne Mandant), 'all': Bereiche samt Netzen und Adressen löschen
  function removeTenant(id, mode = 'keep') {
    const tn = requireTenant(id);
    transaction(db, () => {
      if (mode === 'all') db.prepare('DELETE FROM spaces WHERE tenant_id = ?').run(tn.id);
      else db.prepare('UPDATE spaces SET tenant_id = NULL WHERE tenant_id = ?').run(tn.id);
      // Seine Standorte, VLAN-Gruppen, ASNs … und Vorlagen werden gemeinsam
      for (const t of ['vlans', 'vlan_groups', 'asns', 'ad_sites', 'locations', 'vrfs', 'zones', 'custom_fields', 'nets']) db.prepare(`UPDATE ${t} SET tenant_id = NULL WHERE tenant_id = ?`).run(tn.id);
      db.prepare('DELETE FROM tenants WHERE id = ?').run(tn.id);
    });
    log(mode === 'all' ? 'Mandant samt Bereichen gelöscht' : 'Mandant gelöscht', tn.name);
  }

  // Globale Einträge Mandanten zuordnen: items = [{ table, id, tenant_id }] – alles oder nichts
  const ASSIGN_TABLES = { locations: 'locations', vlan_groups: 'vlan_groups', vlans: 'vlans', asns: 'asns', ad_sites: 'ad_sites', vrfs: 'vrfs', zones: 'zones', custom_fields: 'custom_fields', templates: 'nets' };
  function assignTenants(items) {
    if (!Array.isArray(items) || !items.length) fail(T('Nichts ausgewählt'));
    const done = transaction(db, () => items.slice(0, MAX_BULK * 4).map(it => {
      const table = ASSIGN_TABLES[it?.table] || (tenancy.OWNED.includes(it?.table) ? it.table : null);
      if (!table) fail(T('Unbekannte Art „{0}“', raw(String(it?.table))));
      const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(it.id)) || fail(T('Eintrag nicht gefunden'));
      const to = tenancy.tenantRef(it.tenant_id);
      if (tenancy.OWNED.includes(table)) db.prepare(`UPDATE ${table} SET tenant_id = ? WHERE id = ?`).run(to, row.id);
      else tenancy.setTenant(it.table, row, to);
      // VLAN-Gruppe: ihre VLANs folgen
      if (table === 'vlan_groups' && to !== null) db.prepare('UPDATE vlans SET tenant_id = ? WHERE group_id = ?').run(to, row.id);
      return it;
    }));
    log('Globale Einträge zugeordnet', String(done.length));
    return { assigned: done.length };
  }

  // ---------- Sicherheitszonen ----------

  const requireZone = id => db.prepare('SELECT * FROM zones WHERE id = ?').get(Number(id)) || fail(T('Sicherheitszone nicht gefunden'));
  const ZONE_COLS = ['name', 'color', 'level', 'description'];

  function zoneAttrs(body, cur = {}) {
    const a = {
      name: 'name' in body ? str(body.name, 64) : cur.name ?? '',
      color: 'color' in body ? str(body.color, 20) : cur.color ?? '',
      level: 'level' in body ? str(body.level, 40) : cur.level ?? '',
      description: 'description' in body ? text(body.description) : cur.description ?? '',
      tenant_id: tenantIn(body, cur)
    };
    if (!a.name) fail(T('Name fehlt'));
    if (a.color && !/^#[0-9a-f]{6}$/i.test(a.color)) fail(T('Farbe als #rrggbb angeben'));
    if (db.prepare(`SELECT 1 FROM zones WHERE lower(name) = lower(?) AND id != ? AND ${SCOPE}`).get(a.name, cur.id ?? -1, a.tenant_id, a.tenant_id)) fail(T('Zone „{0}“ gibt es bereits', a.name));
    return a;
  }

  function writeZone(cur, body) {
    const a = zoneAttrs(body, cur);
    db.prepare(`UPDATE zones SET ${ZONE_COLS.map(c => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...ZONE_COLS.map(c => a[c]), now(), cur.id);
    tenancy.setTenant('zones', cur, a.tenant_id);
    return { ...cur, ...a };
  }

  function createZone(body) {
    const a = zoneAttrs(body);
    const sort = (db.prepare('SELECT MAX(sort) AS m FROM zones').get().m ?? 0) + 1;
    const id = Number(db.prepare(`INSERT INTO zones (${ZONE_COLS.join(', ')}, sort, tenant_id, updated_at) VALUES (${ZONE_COLS.map(() => '?').join(', ')}, ?, ?, ?)`)
      .run(...ZONE_COLS.map(c => a[c]), sort, a.tenant_id, now()).lastInsertRowid);
    log('Sicherheitszone angelegt', a.name);
    return requireZone(id);
  }

  function updateZone(id, body) {
    const a = writeZone(requireZone(id), body);
    log('Sicherheitszone geändert', a.name);
    return requireZone(a.id);
  }

  function updateZones(items) {
    if (!Array.isArray(items) || !items.length) fail(T('Keine Zonen ausgewählt'));
    const changed = transaction(db, () => items.slice(0, MAX_BULK).map(it => writeZone(requireZone(it?.id), it)));
    log('Sicherheitszonen geändert', changed.map(x => x.name).slice(0, 5).join(', '));
    return { updated: changed.length };
  }

  // Netze der Zone werden „ohne Zone“
  function removeZones(ids) {
    if (!Array.isArray(ids) || !ids.length) fail(T('Keine Zonen ausgewählt'));
    const list = ids.map(requireZone);
    transaction(db, () => list.forEach(z => {
      db.prepare('UPDATE nets SET zone_id = NULL WHERE zone_id = ?').run(z.id);
      db.prepare('DELETE FROM zones WHERE id = ?').run(z.id);
    }));
    log('Sicherheitszonen gelöscht', list.map(x => x.name).join(', '));
    return { deleted: list.length };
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

  // Routing/Filter einer Verbindung: Protokoll, was gelernt wird, Filter eingehend/ausgehend (aus Sicht von asn_id)
  function linkPolicy(body, cur = {}) {
    const pick = (k, list) => (k in body ? (list.includes(String(body[k] ?? '')) ? String(body[k] ?? '') : fail(T('Ungültiger Wert für {0}', k))) : cur[k] ?? '');
    return {
      proto: pick('proto', LINK_PROTOS),
      routes: pick('routes', LINK_ROUTES),
      policy_in: 'policy_in' in body ? str(body.policy_in, 200) : cur.policy_in ?? '',
      policy_out: 'policy_out' in body ? str(body.policy_out, 200) : cur.policy_out ?? ''
    };
  }

  // "65001", "AS65001", "65001:Name" → ASN-Eintrag; bei mehrfach vergebenen Nummern ist der Name nötig
  function resolveAsn(token) {
    const s = String(token ?? '').trim();
    const m = s.match(/^(?:as)?([\d.]+)(?:\s*[:/]\s*(.+))?$/i);
    const n = m ? parseAsn(m[1]) : null;
    if (!n) fail(T('„{0}“ ist keine AS-Nummer', s));
    let list = db.prepare('SELECT * FROM asns WHERE asn = ?').all(n);
    if (m[2]) list = list.filter(x => x.name.toLowerCase() === m[2].trim().toLowerCase());
    if (!list.length) fail(T('AS{0} ist nicht angelegt', m[2] ? `${n}:${m[2].trim()}` : n));
    if (list.length > 1) fail(T('AS{0} gibt es mehrfach – als „{0}:Name“ angeben', n));
    return list[0];
  }

  // Upstreams und Peers eines AS als Liste setzen (Liste in der Tabelle: "65001, 65002")
  // upstreams: Transit-Verbindungen, bei denen dieses AS hinter dem anderen liegt; peers: Peerings in beide Richtungen
  function setLinks(id, body) {
    const a = requireAsn(id);
    const parse = v => [...new Map((Array.isArray(v) ? v : String(v ?? '').split(/[,;\s]+(?=(?:as)?\d)/i)).map(x => String(x).trim()).filter(Boolean)
      .map(resolveAsn).map(x => [x.id, x])).values()];
    return transaction(db, () => {
      const changes = [];
      const sync = (kind, want, mine) => {
        if (want.some(x => x.id === a.id)) fail(T('Ein AS kann nicht mit sich selbst verbunden sein'));
        const have = mine();
        for (const l of have) {
          const other = l.asn_id === a.id ? l.upstream_id : l.asn_id;
          if (!want.some(x => x.id === other)) { db.prepare('DELETE FROM asn_links WHERE id = ?').run(l.id); changes.push(`-${kind}`); }
        }
        for (const x of want) {
          if (have.some(l => (l.asn_id === a.id ? l.upstream_id : l.asn_id) === x.id)) continue;
          const other = db.prepare('SELECT * FROM asn_links WHERE (asn_id = ? AND upstream_id = ?) OR (asn_id = ? AND upstream_id = ?)').get(a.id, x.id, x.id, a.id);
          if (other) fail(T('Zwischen AS{0} und AS{1} gibt es schon eine andere Verbindung ({2})', a.asn, x.asn, other.kind === 'transit' ? (other.asn_id === a.id ? 'Upstream' : T('dahinter')) : 'Peering'));
          linkAsn({ asn_id: a.id, upstream_id: x.id, kind });
          changes.push(`+${kind}`);
        }
      };
      if ('upstreams' in body) sync('transit', parse(body.upstreams), () => db.prepare("SELECT * FROM asn_links WHERE asn_id = ? AND kind = 'transit'").all(a.id));
      if ('peers' in body) sync('peering', parse(body.peers), () => db.prepare("SELECT * FROM asn_links WHERE kind = 'peering' AND (asn_id = ? OR upstream_id = ?)").all(a.id, a.id));
      log('ASN-Verbindungen gesetzt', `${asnLabel(a)}: ${changes.length}`);
      return { changed: changes.length };
    });
  }

  // asn_id liegt hinter upstream_id (Transit) bzw. ist Peer von upstream_id
  function linkAsn(body) {
    const a = requireAsn(body.asn_id);
    const up = requireAsn(body.upstream_id);
    const kind = LINK_KINDS.includes(body.kind) ? body.kind : 'transit';
    if (a.id === up.id) fail(T('Ein AS kann nicht sein eigener Upstream sein'));
    const at = a.tenant_id ?? null;
    const ut = up.tenant_id ?? null;
    if ((at === null && tenancy.isAutark(ut)) || (ut === null && tenancy.isAutark(at))) {
      fail(T('Autarke Mandanten verbinden ihre ASNs nur mit eigenen ASNs, nicht mit globalen'));
    }
    if (a.tenant_id && up.tenant_id && a.tenant_id !== up.tenant_id) {
      fail(T('AS{0} und AS{1} gehören zu verschiedenen Mandanten – verbinden lassen sich nur ASNs desselben Mandanten oder globale', a.asn, up.asn));
    }
    if (db.prepare('SELECT 1 FROM asn_links WHERE (asn_id = ? AND upstream_id = ?) OR (asn_id = ? AND upstream_id = ?)').get(a.id, up.id, up.id, a.id)) {
      fail(T('Zwischen AS{0} und AS{1} gibt es bereits eine Verbindung', a.asn, up.asn));
    }
    if (kind === 'transit' && isBehind(a.id, up.id)) fail(T('AS{0} liegt bereits hinter AS{1} – das ergäbe einen Kreis', up.asn, a.asn));
    const p = linkPolicy(body);
    const id = Number(db.prepare('INSERT INTO asn_links (asn_id, upstream_id, kind, note, proto, routes, policy_in, policy_out) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(a.id, up.id, kind, str(body.note), p.proto, p.routes, p.policy_in, p.policy_out).lastInsertRowid);
    log('ASN-Verbindung angelegt', `AS${a.asn} ${kind === 'transit' ? 'hinter' : 'peert mit'} AS${up.asn}`);
    return db.prepare('SELECT * FROM asn_links WHERE id = ?').get(id);
  }

  function updateLink(id, body) {
    const l = db.prepare('SELECT * FROM asn_links WHERE id = ?').get(Number(id)) || fail(T('Verbindung nicht gefunden'));
    const kind = LINK_KINDS.includes(body.kind) ? body.kind : l.kind;
    if (kind === 'transit' && l.kind !== 'transit' && isBehind(l.asn_id, l.upstream_id)) fail(T('Das ergäbe einen Kreis'));
    const p = linkPolicy(body, l);
    db.prepare('UPDATE asn_links SET kind = ?, note = ?, proto = ?, routes = ?, policy_in = ?, policy_out = ? WHERE id = ?')
      .run(kind, 'note' in body ? str(body.note) : l.note, p.proto, p.routes, p.policy_in, p.policy_out, l.id);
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
      tenants: db.prepare('SELECT * FROM tenants ORDER BY sort, id').all(),
      zones: db.prepare('SELECT * FROM zones ORDER BY sort, id').all(),
      asns: db.prepare('SELECT * FROM asns ORDER BY asn, lower(name)').all(),
      asn_links: db.prepare('SELECT * FROM asn_links ORDER BY id').all(),
      ad_sites: db.prepare('SELECT * FROM ad_sites ORDER BY lower(name)').all(),
      locations: db.prepare('SELECT * FROM locations ORDER BY lower(name)').all(),
      loc_links: db.prepare('SELECT kind, ref_id, location_id FROM loc_links').all(),
      vrfs: db.prepare('SELECT * FROM vrfs ORDER BY lower(name)').all(),
      custom_fields: db.prepare('SELECT * FROM custom_fields ORDER BY sort, id').all().map(f => ({ ...f, inherit: !!f.inherit, visible: f.visible !== 0, usage: fieldUsage(f) }))
    };
  }

  return {
    dump,
    createGroup, updateGroup, removeGroup,
    createVlan, createVlans, updateVlan, updateVlans, removeVlans,
    createAsn, updateAsn, updateAsns, removeAsns, linkAsn, updateLink, unlinkAsn, setAsnLayout,
    createSite, updateSite, updateSites, removeSites,
    createLocation, updateLocation, updateLocations, removeLocations,
    createVrf, updateVrf, updateVrfs, removeVrfs,
    createField, updateField, bulkFields, bulkRemoveFields, removeField, clearField,
    createTenant, updateTenant, removeTenant, assignTenants,
    createZone, updateZone, updateZones, removeZones,
    setLinks
  };
}
