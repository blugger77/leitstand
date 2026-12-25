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
const WHAT = { vlans: 'VLAN', templates: 'Vorlage', nets: 'Vorlage', vlan_groups: 'VLAN-Gruppe', asns: 'ASN', ad_sites: 'AD-Site', vrfs: 'VRF', locations: 'Standort', zones: 'Sicherheitszone', custom_fields: 'Feld' };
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
  // Autarke Mandanten verwenden keine globalen Einträge
  const isAutark = id => (id ? !!db.prepare('SELECT autark FROM tenants WHERE id = ?').get(id)?.autark : false);
  const compatible = (holder, ref) => (ref === null || ref === undefined ? !isAutark(holder) : ref === holder);

  // Zuordnung prüfen: holder = Mandant des Bereichs/Standorts, key = Spalte (asn_id …) bzw. Tabelle
  function checkRef(holder, keyOrTable, id) {
    if (!id) return;
    const table = REF_TABLES[keyOrTable] || keyOrTable;
    const ref = tenantOf(table, id);
    if (!compatible(holder, ref)) {
      if (ref === null) fail(T('{0} „{1}“ ist global – der autarke Mandant „{2}“ verwendet nur eigene Einträge', what(table), nameOf(table, id), tenantName(holder)));
      fail(T('{0} „{1}“ gehört zu Mandant „{2}“ und kann hier nicht verwendet werden{3}', what(table), nameOf(table, id), tenantName(ref),
        holder ? T(' (hier: Mandant „{0}“)', tenantName(holder)) : T(' (hier: ohne Mandant – nur globale Einträge)')));
    }
  }
  function checkRefs(holder, attrs) {
    for (const key of Object.keys(REF_TABLES)) if (attrs[key]) checkRef(holder, key, attrs[key]);
  }

  // Wer verwendet einen Eintrag? Liste von { tenant, label } (tenant = Mandant des Verwenders, null = ohne Mandant)
  function users(table, id) {
    const out = [];
    const q = (sql, ...args) => db.prepare(sql).all(...args);
    for (const [holder, col] of HOLDERS[table] || []) {
      if (holder === 'spaces') {
        for (const s of q(`SELECT name, tenant_id FROM spaces WHERE ${col} = ? AND is_template = 0`, id)) out.push({ tenant: s.tenant_id ?? null, label: T('Bereich {0}', raw(s.name)) });
      } else {
        const label = holder === 'nets' ? "n.network || '/' || n.prefix" : 'n.address';
        for (const r of q(`SELECT ${label} AS l, s.name AS sp, s.tenant_id AS t FROM ${holder} n JOIN spaces s ON s.id = n.space_id WHERE n.${col} = ? AND s.is_template = 0`, id)) {
          out.push({ tenant: r.t ?? null, label: raw(`${r.l} (${r.sp})`) });
        }
      }
    }
    if (table === 'locations') {
      for (const r of q(`SELECT COALESCE(n.network || '/' || n.prefix, a.address) AS l, s.name AS sp, s.tenant_id AS t FROM loc_links k
          LEFT JOIN nets n ON k.kind = 'net' AND n.id = k.ref_id LEFT JOIN addresses a ON k.kind = 'addr' AND a.id = k.ref_id
          JOIN spaces s ON s.id = COALESCE(n.space_id, a.space_id) WHERE k.location_id = ?`, id)) out.push({ tenant: r.t ?? null, label: raw(`${r.l} (${r.sp})`) });
    }
    if (['vlan_groups', 'asns', 'ad_sites'].includes(table)) {
      const col = { vlan_groups: 'vlan_group_id', asns: 'asn_id', ad_sites: 'ad_site_id' }[table];
      for (const r of q(`SELECT name, tenant_id FROM locations WHERE ${col} = ?`, id)) out.push({ tenant: r.tenant_id ?? null, label: T('Standort {0}', raw(r.name)) });
    }
    if (table === 'asns') {
      for (const r of q(`SELECT b.asn, b.name, b.tenant_id FROM asn_links l JOIN asns b ON b.id = CASE WHEN l.asn_id = ? THEN l.upstream_id ELSE l.asn_id END
          WHERE l.asn_id = ? OR l.upstream_id = ?`, id, id, id)) {
        // Verbindungen zu globalen ASNs zählen nicht als Verwendung (beide Seiten dürfen global sein)
        if (r.tenant_id !== null) out.push({ tenant: r.tenant_id, label: T('Verbindung zu AS{0}', raw(`${r.asn}${r.name ? ` (${r.name})` : ''}`)) });
      }
    }
    if (table === 'vlan_groups') {
      for (const r of q('SELECT vid, tenant_id FROM vlans WHERE group_id = ? AND tenant_id IS NOT NULL', id)) out.push({ tenant: r.tenant_id, label: raw(`VLAN ${r.vid}`) });
    }
    if (table === 'vlans') {
      // VLAN-ID in Netzen (ohne eigene Gruppe bzw. mit der Gruppe dieses VLANs)
      const v = db.prepare('SELECT * FROM vlans WHERE id = ?').get(id);
      if (v) {
        for (const r of q(`SELECT n.network || '/' || n.prefix AS l, s.name AS sp, s.tenant_id AS t FROM nets n JOIN spaces s ON s.id = n.space_id
            WHERE n.vlan_id = ? AND s.is_template = 0 AND (n.vlan_group_id IS ? OR n.vlan_group_id IS NULL) LIMIT 200`, v.vid, v.group_id)) out.push({ tenant: r.t ?? null, label: raw(`${r.l} (${r.sp})`) });
      }
    }
    if (table === 'custom_fields') {
      const key = db.prepare('SELECT key FROM custom_fields WHERE id = ?').get(id)?.key;
      for (const t of ['nets', 'addresses']) {
        for (const r of q(`SELECT s.tenant_id AS t, COUNT(*) AS c FROM ${t} x JOIN spaces s ON s.id = x.space_id WHERE json_extract(x.custom, ?) IS NOT NULL GROUP BY s.tenant_id`, `$."${key}"`)) {
          out.push({ tenant: r.t ?? null, label: t === 'nets' ? T('{0} Netze', r.c) : T('{0} Adressen', r.c) });
        }
      }
    }
    if (table === 'templates') {
      for (const r of q(`SELECT n.network || '/' || n.prefix AS l, s.name AS sp, s.tenant_id AS t FROM tpl_links k JOIN nets n ON n.id = k.net_id JOIN spaces s ON s.id = n.space_id WHERE k.tpl_id = ?`, id)) {
        out.push({ tenant: r.t ?? null, label: raw(`${r.l} (${r.sp})`) });
      }
    }
    return out;
  }

  // Wer würde einen Eintrag nicht mehr verwenden dürfen, wenn er zu Mandant "to" wechselt? (Texte, höchstens 20)
  // to = null (global): nur autarke Mandanten haben dann ein Problem
  function usageConflicts(table, id, to) {
    return users(table, id).filter(u => !compatible(u.tenant, to)).map(u => u.label).slice(0, 20);
  }

  // Mandant eines Verwaltungs-Eintrags setzen (nach Prüfung)
  function setTenant(table, row, to) {
    if ((row.tenant_id ?? null) === to) return;
    const c = usageConflicts(table, row.id, to);
    if (table === 'templates') table = 'nets';
    if (c.length && to === null) {
      fail(T('{0} „{1}“ kann nicht global werden – ein autarker Mandant verwendet ihn: {2}', what(table), nameOf(table, row.id), listMsg(c)));
    }
    if (c.length) {
      fail(T('{0} „{1}“ kann nicht zu Mandant „{2}“ wechseln – noch verwendet von: {3}. Vorher dort ändern oder „global“ lassen.',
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

  // Globale Einträge: Liste mit Verwendung und Vorschlag (genau ein Mandant verwendet ihn → dieser)
  const ASSIGNABLE = ['locations', 'vlan_groups', 'vlans', 'asns', 'ad_sites', 'vrfs', 'zones', 'custom_fields', 'templates'];
  // Einträge, die einfach einem Mandanten gehören (ohne Verwendungsprüfung)
  const OWNED = ['racks', 'diagrams', 'probes', 'probe_tests', 'probe_packages', 'probe_profiles', 'probe_device_profiles', 'probe_thresholds', 'probe_boards', 'probe_charts', 'probe_groups', 'probe_areas', 'dns_servers', 'dns_zones'];
  function globals() {
    const out = [];
    for (const table of ASSIGNABLE) {
      const rows = table === 'templates'
        ? db.prepare(`SELECT n.* FROM nets n JOIN spaces s ON s.id = n.space_id WHERE s.is_template = 1 AND n.tenant_id IS NULL AND NOT EXISTS (
            SELECT 1 FROM nets p WHERE p.space_id = n.space_id AND p.family = n.family AND p.prefix < n.prefix AND p.skey <= n.skey AND p.ekey >= n.ekey)`).all()
        : table === 'vlans' ? db.prepare('SELECT * FROM vlans WHERE tenant_id IS NULL AND group_id IS NULL').all()
          : db.prepare(`SELECT * FROM ${table} WHERE tenant_id IS NULL`).all();
      for (const r of rows) {
        const us = users(table, r.id);
        const tenants = [...new Set(us.map(u => u.tenant))];
        const label = table === 'asns' ? `AS${r.asn}${r.name ? ` · ${r.name}` : ''}` : table === 'vlans' ? `VLAN ${r.vid}${r.name ? ` · ${r.name}` : ''}`
          : table === 'templates' ? `${r.name || r.network} (${r.network}/${r.prefix})` : r.name;
        out.push({ table, id: r.id, label, uses: us.length, tenants, suggest: tenants.length === 1 && tenants[0] !== null ? tenants[0] : null });
      }
    }
    // Monitoring, Racks, Pläne und DNS ohne Mandant – Vorschlag über den Standort bzw. die Bereiche (nur wenn eindeutig)
    const has = tb => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tb);
    const locT = id => (id ? db.prepare('SELECT tenant_id FROM locations WHERE id = ?').get(id)?.tenant_id ?? null : null);
    for (const table of OWNED.filter(has)) {
      for (const r of db.prepare(`SELECT * FROM ${table} WHERE tenant_id IS NULL`).all()) {
        // mitgelieferte Messprofile sind für alle da – nicht zuordnen
        if ((table === 'probe_profiles' || table === 'probe_thresholds') && r.builtin) continue;
        let suggest = null;
        // Profile: verwendet von Tests – deren Mandanten
        const usedBy = table === 'probe_profiles' ? db.prepare("SELECT tenant_id FROM probe_tests WHERE json_extract(params, '$.profile_id') = ?").all(r.id)
          : table === 'probe_thresholds' ? db.prepare("SELECT tenant_id FROM probe_tests WHERE json_extract(thresholds, '$.profile_id') = ?").all(r.id)
            : table === 'probe_device_profiles' ? db.prepare("SELECT tenant_id FROM probe_tests WHERE json_extract(origin, '$.type') = 'tpl' AND json_extract(origin, '$.name') = ?").all(r.name)
              : table === 'probe_areas' ? db.prepare('SELECT tenant_id FROM probes WHERE lower(area) = lower(?)').all(r.name) : null;
        if (usedBy) {
          const ts = [...new Set(usedBy.map(u => u.tenant_id ?? null))];
          out.push({ table, id: r.id, label: r.name, uses: usedBy.length, tenants: ts, suggest: ts.length === 1 ? ts[0] : null });
          continue;
        }
        if ('location_id' in r) suggest = locT(r.location_id);
        if (table === 'probe_tests' && r.device_id) suggest = db.prepare('SELECT s.tenant_id FROM devices d JOIN spaces s ON s.id = d.space_id WHERE d.id = ?').get(r.device_id)?.tenant_id ?? null;
        if (table === 'dns_servers') {
          let sp = []; try { sp = JSON.parse(r.spaces || '[]'); } catch { /* egal */ }
          const ts = [...new Set(sp.map(sid => db.prepare('SELECT tenant_id FROM spaces WHERE id = ?').get(Number(sid))?.tenant_id ?? null))];
          suggest = ts.length === 1 ? ts[0] : null;
        }
        out.push({ table, id: r.id, label: r.name, uses: null, tenants: [], suggest });
      }
    }
    return out;
  }

  // Globale Einträge, die ein Mandant verwendet (verhindern „autark“)
  const globalsUsedBy = tenantId => globals().filter(g => g.tenants.includes(tenantId));

  return { OWNED, users, globals, globalsUsedBy, isAutark, tenantRef, spaceTenant, isTemplateSpace, tenantOf, compatible, checkRef, checkRefs, usageConflicts, setTenant, spaceConflicts, clearConflicts, tenantName };
}
