// VLAN-, ASN- und AD-Site-Verwaltung des Netzplans.
// VLANs sind in Gruppen organisiert (z. B. je Standort/Switch-Domäne), dieselbe VLAN-ID darf es in
// verschiedenen Gruppen geben. ASNs haben Beziehungen: Transit (Upstream → dahinterliegendes AS) oder Peering.
import { transaction } from './tx.js';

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
  CREATE TABLE IF NOT EXISTS asn_links (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    asn_id      INTEGER NOT NULL REFERENCES asns(id) ON DELETE CASCADE,
    upstream_id INTEGER NOT NULL REFERENCES asns(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL DEFAULT 'transit',
    note        TEXT NOT NULL DEFAULT '',
    UNIQUE (asn_id, upstream_id)
  );
`;

export const REGISTRY_TABLES = ['vlan_groups', 'vlans', 'asns', 'asn_links', 'ad_sites'];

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

  const requireGroup = id => db.prepare('SELECT * FROM vlan_groups WHERE id = ?').get(Number(id)) || fail('VLAN-Gruppe nicht gefunden');

  function createGroup(body) {
    const name = str(body.name);
    if (!name) fail('Name fehlt');
    const sort = (db.prepare('SELECT MAX(sort) AS m FROM vlan_groups').get().m ?? 0) + 1;
    const id = Number(db.prepare('INSERT INTO vlan_groups (name, description, sort) VALUES (?, ?, ?)').run(name, text(body.description), sort).lastInsertRowid);
    log('VLAN-Gruppe angelegt', name);
    return requireGroup(id);
  }

  function updateGroup(id, body) {
    const g = requireGroup(id);
    const name = 'name' in body ? str(body.name) : g.name;
    if (!name) fail('Name fehlt');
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

  const requireVlan = id => db.prepare('SELECT * FROM vlans WHERE id = ?').get(Number(id)) || fail('VLAN nicht gefunden');
  const vlanLabel = v => `VLAN ${v.vid}${v.name ? ` (${v.name})` : ''}`;

  function vlanAttrs(body, cur = {}) {
    const a = {
      group_id: 'group_id' in body ? (body.group_id === null || body.group_id === '' ? null : Number(body.group_id)) : cur.group_id ?? null,
      vid: 'vid' in body ? Number(String(body.vid).trim()) : cur.vid,
      name: 'name' in body ? str(body.name, 100) : cur.name ?? '',
      description: 'description' in body ? text(body.description) : cur.description ?? '',
      status: 'status' in body ? statusOf(body.status, VLAN_STATUS, 'active') : cur.status ?? 'active'
    };
    if (!Number.isInteger(a.vid) || a.vid < 1 || a.vid > 4094) fail('VLAN-ID muss zwischen 1 und 4094 liegen');
    if (a.group_id !== null) requireGroup(a.group_id);
    const dup = db.prepare('SELECT id FROM vlans WHERE vid = ? AND group_id IS ? AND id != ?').get(a.vid, a.group_id, cur.id ?? -1);
    if (dup) fail(`VLAN ${a.vid} gibt es in dieser Gruppe bereits`);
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
      if (!m) fail(`„${part}“ ist keine VLAN-ID oder kein Bereich`);
      const from = Number(m[1]);
      const to = Number(m[2] ?? m[1]);
      if (from < 1 || to > 4094 || to < from) fail(`Bereich ${part} ungültig (1–4094)`);
      for (let v = from; v <= to; v++) ids.add(v);
    }
    if (!ids.size) fail('Keine VLAN-IDs angegeben');
    if (ids.size > MAX_BULK) fail(`Höchstens ${MAX_BULK} VLANs auf einmal`);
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
    if (!Array.isArray(items) || !items.length) fail('Keine VLANs ausgewählt');
    const changed = transaction(db, () => items.slice(0, MAX_BULK).map(it => writeVlan(requireVlan(it?.id), it)));
    log('VLANs geändert', `${changed.length}: ${changed.slice(0, 5).map(vlanLabel).join(', ')}${changed.length > 5 ? ' …' : ''}`);
    return { updated: changed.length };
  }

  function removeVlans(ids) {
    if (!Array.isArray(ids) || !ids.length) fail('Keine VLANs ausgewählt');
    const list = ids.map(requireVlan);
    transaction(db, () => list.forEach(v => db.prepare('DELETE FROM vlans WHERE id = ?').run(v.id)));
    log('VLANs gelöscht', `${list.length}: ${list.slice(0, 5).map(vlanLabel).join(', ')}${list.length > 5 ? ' …' : ''}`);
    return { deleted: list.length };
  }

  // ---------- ASNs ----------

  const requireAsn = id => db.prepare('SELECT * FROM asns WHERE id = ?').get(Number(id)) || fail('ASN nicht gefunden');
  const asnLabel = a => `AS${a.asn}${a.name ? ` (${a.name})` : ''}`;

  function asnAttrs(body, cur = {}) {
    const a = {
      asn: 'asn' in body ? parseAsn(body.asn) : cur.asn,
      name: 'name' in body ? str(body.name, 100) : cur.name ?? '',
      description: 'description' in body ? text(body.description) : cur.description ?? '',
      status: 'status' in body ? statusOf(body.status, ASN_STATUS, 'active') : cur.status ?? 'active'
    };
    if (!a.asn) fail('Ungültige AS-Nummer (1–4294967295, auch „AS65001“ oder „1.10“)');
    const dup = db.prepare('SELECT id FROM asns WHERE asn = ? AND id != ?').get(a.asn, cur.id ?? -1);
    if (dup) fail(`AS${a.asn} gibt es bereits`);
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
    if (!Array.isArray(items) || !items.length) fail('Keine ASNs ausgewählt');
    const changed = transaction(db, () => items.slice(0, MAX_BULK).map(it => writeAsn(requireAsn(it?.id), it)));
    log('ASNs geändert', `${changed.length}: ${changed.slice(0, 5).map(asnLabel).join(', ')}${changed.length > 5 ? ' …' : ''}`);
    return { updated: changed.length };
  }

  function removeAsns(ids) {
    if (!Array.isArray(ids) || !ids.length) fail('Keine ASNs ausgewählt');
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

  const requireSite = id => db.prepare('SELECT * FROM ad_sites WHERE id = ?').get(Number(id)) || fail('AD-Site nicht gefunden');

  function siteAttrs(body, cur = {}) {
    const a = {
      name: 'name' in body ? str(body.name, 63) : cur.name ?? '',
      description: 'description' in body ? text(body.description) : cur.description ?? '',
      location: 'location' in body ? str(body.location, 100) : cur.location ?? '',
      status: 'status' in body ? statusOf(body.status, ASN_STATUS, 'active') : cur.status ?? 'active'
    };
    if (!a.name) fail('Name fehlt');
    if (!/^[A-Za-z0-9-]+$/.test(a.name)) fail('Site-Name nur mit Buchstaben, Ziffern und Bindestrich (wie im Active Directory)');
    if (db.prepare('SELECT 1 FROM ad_sites WHERE lower(name) = lower(?) AND id != ?').get(a.name, cur.id ?? -1)) fail(`AD-Site „${a.name}“ gibt es bereits`);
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
    if (!Array.isArray(items) || !items.length) fail('Keine AD-Sites ausgewählt');
    const changed = transaction(db, () => items.slice(0, MAX_BULK).map(it => writeSite(requireSite(it?.id), it)));
    log('AD-Sites geändert', `${changed.length}: ${changed.slice(0, 5).map(x => x.name).join(', ')}${changed.length > 5 ? ' …' : ''}`);
    return { updated: changed.length };
  }

  function removeSites(ids) {
    if (!Array.isArray(ids) || !ids.length) fail('Keine AD-Sites ausgewählt');
    const list = ids.map(requireSite);
    transaction(db, () => list.forEach(x => {
      db.prepare('UPDATE nets SET ad_site_id = NULL WHERE ad_site_id = ?').run(x.id);
      db.prepare('UPDATE spaces SET ad_site_id = NULL WHERE ad_site_id = ?').run(x.id);
      db.prepare('DELETE FROM ad_sites WHERE id = ?').run(x.id);
    }));
    log('AD-Sites gelöscht', `${list.length}: ${list.slice(0, 5).map(x => x.name).join(', ')}${list.length > 5 ? ' …' : ''}`);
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

  // asn_id liegt hinter upstream_id (Transit) bzw. ist Peer von upstream_id
  function linkAsn(body) {
    const a = requireAsn(body.asn_id);
    const up = requireAsn(body.upstream_id);
    const kind = LINK_KINDS.includes(body.kind) ? body.kind : 'transit';
    if (a.id === up.id) fail('Ein AS kann nicht sein eigener Upstream sein');
    if (db.prepare('SELECT 1 FROM asn_links WHERE (asn_id = ? AND upstream_id = ?) OR (asn_id = ? AND upstream_id = ?)').get(a.id, up.id, up.id, a.id)) {
      fail(`Zwischen AS${a.asn} und AS${up.asn} gibt es bereits eine Verbindung`);
    }
    if (kind === 'transit' && isBehind(a.id, up.id)) fail(`AS${up.asn} liegt bereits hinter AS${a.asn} – das ergäbe einen Kreis`);
    const id = Number(db.prepare('INSERT INTO asn_links (asn_id, upstream_id, kind, note) VALUES (?, ?, ?, ?)').run(a.id, up.id, kind, str(body.note)).lastInsertRowid);
    log('ASN-Verbindung angelegt', `AS${a.asn} ${kind === 'transit' ? 'hinter' : 'peert mit'} AS${up.asn}`);
    return db.prepare('SELECT * FROM asn_links WHERE id = ?').get(id);
  }

  function updateLink(id, body) {
    const l = db.prepare('SELECT * FROM asn_links WHERE id = ?').get(Number(id)) || fail('Verbindung nicht gefunden');
    const kind = LINK_KINDS.includes(body.kind) ? body.kind : l.kind;
    if (kind === 'transit' && l.kind !== 'transit' && isBehind(l.asn_id, l.upstream_id)) fail('Das ergäbe einen Kreis');
    db.prepare('UPDATE asn_links SET kind = ?, note = ? WHERE id = ?').run(kind, 'note' in body ? str(body.note) : l.note, l.id);
    log('ASN-Verbindung geändert', `#${l.id}`);
    return db.prepare('SELECT * FROM asn_links WHERE id = ?').get(l.id);
  }

  function unlinkAsn(id) {
    const l = db.prepare('SELECT * FROM asn_links WHERE id = ?').get(Number(id)) || fail('Verbindung nicht gefunden');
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
      ad_sites: db.prepare('SELECT * FROM ad_sites ORDER BY lower(name)').all()
    };
  }

  return {
    dump,
    createGroup, updateGroup, removeGroup,
    createVlan, createVlans, updateVlan, updateVlans, removeVlans,
    createAsn, updateAsn, updateAsns, removeAsns, linkAsn, updateLink, unlinkAsn,
    createSite, updateSite, updateSites, removeSites
  };
}
