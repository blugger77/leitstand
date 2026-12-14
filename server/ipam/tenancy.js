// Mandantenfähigkeit des Netzplans.
// Bereiche gehören zu einem Mandanten (oder keinem). Standorte, VLAN-Gruppen, ASNs, AD-Sites, VRFs, Zonen, eigene Felder
// und Vorlagen haben einen optionalen Mandanten: leer = gemeinsam für alle. Regel: Ein Eintrag darf nur Gemeinsames oder
// Einträge desselben Mandanten verwenden (ein Netz von Firma A also keinen Standort von Firma B).
import { T, raw, Msg } from './i18n.js';

// Liste aus übersetzbaren Teilen (Msg) und Benutzerwerten
const listMsg = items => new Msg(items.map((_, i) => `{${i}}`).join(', '), items);

// Spalte → Tabelle der Zuordnungen, die einen Mandanten haben
export const REF_TABLES = { vlan_group_id: 'vlan_groups', asn_id: 'asns', ad_site_id: 'ad_sites', vrf_id: 'vrfs', location_id: 'locations', zone_id: 'zones' };
export const TENANT_TABLES = ['vlan_groups', 'asns', 'ad_sites', 'locations', 'vrfs', 'zones', 'custom_fields'];
const WHAT = { vlan_groups: 'VLAN-Gruppe', asns: 'ASN', ad_sites: 'AD-Site', vrfs: 'VRF', locations: 'Standort', zones: 'Sicherheitszone', custom_fields: 'Feld' };
// Welche Spalten in Bereichen, Netzen und Adressen auf eine Tabelle zeigen
const HOLDERS = {
  vlan_groups: [['spaces', 'vlan_group_id'], ['nets', 'vlan_group_id']],
  asns: [['spaces', 'asn_id'], ['nets', 'asn_id']],
  ad_sites: [['spaces', 'ad_site_id'], ['nets', 'ad_site_id']],
  vrfs: [['spaces', 'vrf_id'], ['nets', 'vrf_id']],
  locations: [['spaces', 'location_id'], ['nets', 'location_id'], ['addresses', 'location_id']],
  zones: [['nets', 'zone_id']]
};

export function createTenancy(db, { fail }) {
  const nameOf = (table, id) => {
    const r = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
    if (!r) return raw(`#${id}`);
    return raw(table === 'asns' ? `AS${r.asn}${r.name ? ` (${r.name})` : ''}` : r.name);
  };
  const tenantName = id => raw(id ? db.prepare('SELECT name FROM tenants WHERE id = ?').get(id)?.name || `#${id}` : '');
  const what = table => T(WHAT[table]);

  // Mandant aus dem Request: '' / null = gemeinsam
  function tenantRef(v) {
    if (v === null || v === undefined || v === '') return null;
    const id = Number(v);
    if (!Number.isInteger(id) || !db.prepare('SELECT 1 FROM tenants WHERE id = ?').get(id)) fail(T('Mandant nicht gefunden'));
    return id;
  }
  const spaceTenant = spaceId => db.prepare('SELECT tenant_id FROM spaces WHERE id = ?').get(spaceId)?.tenant_id ?? null;
  const isTemplateSpace = spaceId => !!db.prepare('SELECT 1 FROM spaces WHERE id = ? AND is_template = 1').get(spaceId);
  const tenantOf = (table, id) => (id ? db.prepare(`SELECT tenant_id FROM ${table} WHERE id = ?`).get(id)?.tenant_id ?? null : null);
  const compatible = (holder, ref) => ref === null || ref === undefined || ref === holder;

  // Zuordnung prüfen: holder = Mandant des Bereichs/Standorts, key = Spalte (asn_id …) bzw. Tabelle
  function checkRef(holder, keyOrTable, id) {
    if (!id) return;
    const table = REF_TABLES[keyOrTable] || keyOrTable;
    const ref = tenantOf(table, id);
    if (!compatible(holder, ref)) {
      fail(T('{0} „{1}“ gehört zu Mandant „{2}“ und kann hier nicht verwendet werden{3}', what(table), nameOf(table, id), tenantName(ref),
        holder ? T(' (hier: Mandant „{0}“)', tenantName(holder)) : T(' (hier: ohne Mandant – nur gemeinsame Einträge)')));
    }
  }
  function checkRefs(holder, attrs) {
    for (const key of Object.keys(REF_TABLES)) if (attrs[key]) checkRef(holder, key, attrs[key]);
  }

  // Wer würde einen Eintrag nicht mehr verwenden dürfen, wenn er zu Mandant "to" wechselt? (Texte, höchstens 20)
  function usageConflicts(table, id, to) {
    if (to === null) return [];
    const out = [];
    const other = (sql, ...args) => db.prepare(sql).all(...args);
    for (const [holder, col] of HOLDERS[table] || []) {
      if (holder === 'spaces') {
        for (const s of other(`SELECT name FROM spaces WHERE ${col} = ? AND is_template = 0 AND tenant_id IS NOT ?`, id, to)) out.push(T('Bereich {0}', raw(s.name)));
      } else {
        const label = holder === 'nets' ? "n.network || '/' || n.prefix" : 'n.address';
        for (const r of other(`SELECT ${label} AS l, s.name AS sp FROM ${holder} n JOIN spaces s ON s.id = n.space_id WHERE n.${col} = ? AND s.is_template = 0 AND s.tenant_id IS NOT ? LIMIT 25`, id, to)) {
          out.push(raw(`${r.l} (${r.sp})`));
        }
      }
    }
    if (table === 'locations') {
      for (const r of other(`SELECT COALESCE(n.network || '/' || n.prefix, a.address) AS l, s.name AS sp FROM loc_links k
          LEFT JOIN nets n ON k.kind = 'net' AND n.id = k.ref_id LEFT JOIN addresses a ON k.kind = 'addr' AND a.id = k.ref_id
          JOIN spaces s ON s.id = COALESCE(n.space_id, a.space_id) WHERE k.location_id = ? AND s.tenant_id IS NOT ? LIMIT 25`, id, to)) out.push(raw(`${r.l} (${r.sp})`));
    }
    if (['vlan_groups', 'asns', 'ad_sites'].includes(table)) {
      const col = { vlan_groups: 'vlan_group_id', asns: 'asn_id', ad_sites: 'ad_site_id' }[table];
      for (const r of other(`SELECT name FROM locations WHERE ${col} = ? AND tenant_id IS NOT ?`, id, to)) out.push(T('Standort {0}', raw(r.name)));
    }
    if (table === 'asns') {
      for (const r of other(`SELECT b.asn, b.name FROM asn_links l JOIN asns b ON b.id = CASE WHEN l.asn_id = ? THEN l.upstream_id ELSE l.asn_id END
          WHERE (l.asn_id = ? OR l.upstream_id = ?) AND b.tenant_id IS NOT NULL AND b.tenant_id != ?`, id, id, id, to)) out.push(T('Verbindung zu AS{0}', raw(`${r.asn}${r.name ? ` (${r.name})` : ''}`)));
    }
    if (table === 'custom_fields') {
      const key = db.prepare('SELECT key FROM custom_fields WHERE id = ?').get(id)?.key;
      for (const t of ['nets', 'addresses']) {
        const n = db.prepare(`SELECT COUNT(*) AS c FROM ${t} x JOIN spaces s ON s.id = x.space_id WHERE json_extract(x.custom, ?) IS NOT NULL AND s.tenant_id IS NOT ?`).get(`$."${key}"`, to).c;
        if (n) out.push(t === 'nets' ? T('{0} Netze anderer Mandanten', n) : T('{0} Adressen anderer Mandanten', n));
      }
    }
    return out.slice(0, 20);
  }

  // Mandant eines Verwaltungs-Eintrags setzen (nach Prüfung)
  function setTenant(table, row, to) {
    if ((row.tenant_id ?? null) === to) return;
    const c = usageConflicts(table, row.id, to);
    if (c.length) {
      fail(T('{0} „{1}“ kann nicht zu Mandant „{2}“ wechseln – noch verwendet von: {3}. Vorher dort ändern oder „gemeinsam“ lassen.',
        what(table), nameOf(table, row.id), tenantName(to), listMsg(c)));
    }
    db.prepare(`UPDATE ${table} SET tenant_id = ? WHERE id = ?`).run(to, row.id);
  }

  // Bereich wechselt zu Mandant "to": welche Zuordnungen darin passen dann nicht mehr?
  function spaceConflicts(spaceId, to) {
    const out = [];
    const space = db.prepare('SELECT * FROM spaces WHERE id = ?').get(spaceId);
    const bad = (table, id) => { const t = tenantOf(table, id); return id && !compatible(to, t); };
    for (const [key, table] of Object.entries(REF_TABLES)) {
      if (key !== 'zone_id' && bad(table, space[key])) out.push({ table: 'spaces', id: space.id, key, label: space.name, what: WHAT[table], name: String(nameOf(table, space[key])), ref: `${WHAT[table]} ${nameOf(table, space[key])}` });
    }
    for (const holder of ['nets', 'addresses']) {
      const cols = holder === 'nets' ? Object.keys(REF_TABLES) : ['location_id'];
      for (const key of cols) {
        const table = REF_TABLES[key];
        const rows = db.prepare(`SELECT x.id, x.${key} AS ref, ${holder === 'nets' ? "x.network || '/' || x.prefix" : 'x.address'} AS l FROM ${holder} x
          JOIN ${table} r ON r.id = x.${key} WHERE x.space_id = ? AND r.tenant_id IS NOT NULL AND r.tenant_id IS NOT ?`).all(spaceId, to);
        for (const r of rows) out.push({ table: holder, id: r.id, key, label: r.l, what: WHAT[table], name: String(nameOf(table, r.ref)), ref: `${WHAT[table]} ${nameOf(table, r.ref)}` });
      }
    }
    for (const r of db.prepare(`SELECT k.id, k.kind, k.ref_id, k.location_id FROM loc_links k JOIN locations l ON l.id = k.location_id
        WHERE l.tenant_id IS NOT NULL AND l.tenant_id IS NOT ?`).all(to)) {
      const x = r.kind === 'net' ? db.prepare("SELECT network || '/' || prefix AS l, space_id FROM nets WHERE id = ?").get(r.ref_id) : db.prepare('SELECT address AS l, space_id FROM addresses WHERE id = ?').get(r.ref_id);
      if (x?.space_id === spaceId) out.push({ table: 'loc_links', id: r.id, key: 'location_id', label: x.l, what: WHAT.locations, name: String(nameOf('locations', r.location_id)), ref: `${WHAT.locations} ${nameOf('locations', r.location_id)}` });
    }
    for (const f of db.prepare('SELECT * FROM custom_fields WHERE tenant_id IS NOT NULL AND tenant_id IS NOT ?').all(to)) {
      for (const holder of ['nets', 'addresses']) {
        for (const r of db.prepare(`SELECT id, ${holder === 'nets' ? "network || '/' || prefix" : 'address'} AS l FROM ${holder} WHERE space_id = ? AND json_extract(custom, ?) IS NOT NULL`).all(spaceId, `$."${f.key}"`)) {
          out.push({ table: holder, id: r.id, key: `cf:${f.key}`, label: r.l, what: WHAT.custom_fields, name: f.name, ref: `${WHAT.custom_fields} ${f.name}` });
        }
      }
    }
    return out;
  }

  // Unpassende Zuordnungen entfernen (beim Verschieben mit „Zuordnungen entfernen“)
  function clearConflicts(list) {
    for (const c of list) {
      if (c.table === 'loc_links') db.prepare('DELETE FROM loc_links WHERE id = ?').run(c.id);
      else if (c.key.startsWith('cf:')) db.prepare(`UPDATE ${c.table} SET custom = json_remove(custom, ?) WHERE id = ?`).run(`$."${c.key.slice(3)}"`, c.id);
      else db.prepare(`UPDATE ${c.table} SET ${c.key} = NULL WHERE id = ?`).run(c.id);
    }
    // Netze/Adressen, die nur noch „mehrere Standorte“ ohne Einträge haben, erben wieder
    db.prepare("UPDATE nets SET loc_mode = '' WHERE loc_mode = 'multi' AND NOT EXISTS (SELECT 1 FROM loc_links k WHERE k.kind = 'net' AND k.ref_id = nets.id)").run();
    db.prepare("UPDATE addresses SET loc_mode = '' WHERE loc_mode = 'multi' AND NOT EXISTS (SELECT 1 FROM loc_links k WHERE k.kind = 'addr' AND k.ref_id = addresses.id)").run();
  }

  return { tenantRef, spaceTenant, isTemplateSpace, tenantOf, compatible, checkRef, checkRefs, usageConflicts, setTenant, spaceConflicts, clearConflicts, tenantName };
}
