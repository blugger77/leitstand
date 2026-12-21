// Zusatzangaben für Netze und Adressen: Standort-Zuordnung, Sicherheitszone, eigene Felder, Herkunft (Integration).
//
// Standort (loc_mode / location_id):
//   ''      + location_id = NULL  → vom übergeordneten Netz bzw. Bereich erben
//   ''      + location_id = X     → genau ein Standort
//   'none'                         → bewusst keinem Standort zugeordnet (Transit-/Linknetz zum Provider …)
//   'multi' + Einträge in loc_links → mehreren Standorten (Linknetz zwischen Standorten, Anycast)
//
// Eigene Felder: Werte als JSON in "custom"; im Request als "cf:<key>": Wert ("" löscht).
import { T, raw } from './i18n.js';
import { normDomain, normAliases } from '../../public/ipam/dnsname.js';

const LOC_MODES = ['', 'none', 'multi'];

export function createExtras(db, { fail, tenancy }) {
  const fields = () => db.prepare('SELECT * FROM custom_fields ORDER BY sort, id').all();
  const requireLocation = id => db.prepare('SELECT * FROM locations WHERE id = ?').get(Number(id)) || fail(T('Standort nicht gefunden'));

  // body.location_ref: '' (erben) | 'none' | 'multi' | <id>; bei 'multi' body.location_ids = [ids]
  // ("location" ist das Textfeld „Interface“ der Netze)
  function locationOf(body) {
    if (!('location_ref' in body)) return null;
    const v = body.location_ref === null || body.location_ref === undefined ? '' : String(body.location_ref);
    if (v === '' || v === 'inherit') return { loc_mode: '', location_id: null, links: [] };
    if (v === 'none') return { loc_mode: 'none', location_id: null, links: [] };
    if (v === 'multi') {
      const ids = [...new Set((Array.isArray(body.location_ids) ? body.location_ids : []).map(Number))];
      if (!ids.length) fail(T('Mindestens einen Standort auswählen'));
      ids.forEach(requireLocation);
      return { loc_mode: 'multi', location_id: null, links: ids };
    }
    return { loc_mode: '', location_id: requireLocation(v).id, links: [] };
  }

  function check(field, raw) {
    const v = String(raw ?? '').trim();
    if (v === '' || v === '-') return '';
    if (v.length > 500) fail(T('{0}: zu lang', field.name));
    if (field.type === 'number' && !/^-?\d+([.,]\d+)?$/.test(v)) fail(T('{0}: Zahl erwartet', field.name));
    // Datum: eine mitgelieferte Uhrzeit wird abgeschnitten; Datum + Uhrzeit: „JJJJ-MM-TT HH:MM[:SS]“ (auch mit „T“)
    const dt = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(v);
    if (field.type === 'date') {
      if (!dt) fail(T('{0}: Datum als JJJJ-MM-TT', field.name));
      return dt[1];
    }
    if (field.type === 'datetime') {
      if (!dt) fail(T('{0}: Datum und Uhrzeit als JJJJ-MM-TT HH:MM:SS', field.name));
      return `${dt[1]} ${dt[2] ?? '00'}:${dt[3] ?? '00'}:${dt[4] ?? '00'}`;
    }
    if (field.type === 'select') {
      const opts = field.options.split(',').map(o => o.trim()).filter(Boolean);
      if (!opts.includes(v)) fail(T('{0}: erlaubt sind {1}', field.name, opts.join(', ')));
    }
    return field.type === 'number' ? v.replace(',', '.') : v;
  }

  // "cf:<key>"-Werte in das vorhandene JSON übernehmen
  function customOf(body, cur, target, holderTenant) {
    const keys = Object.keys(body).filter(k => k.startsWith('cf:'));
    if (!keys.length) return null;
    const defs = new Map(fields().filter(f => f.target === target || f.target === 'both').map(f => [f.key, f]));
    // Felder eines Mandanten gelten nur in dessen Bereichen
    for (const k of keys) {
      const def = defs.get(k.slice(3));
      if (def && holderTenant !== undefined && String(body[k] ?? '').trim() !== '' && !tenancy.compatible(holderTenant, def.tenant_id ?? null)) {
        fail(T('Feld „{0}“ gehört zu Mandant „{1}“', def.name, tenancy.tenantName(def.tenant_id)));
      }
    }
    let data = {};
    try { data = JSON.parse(cur.custom || '{}') || {}; } catch { data = {}; }
    for (const k of keys) {
      const def = defs.get(k.slice(3));
      if (!def) fail(T('Unbekanntes Feld „{0}“', k.slice(3)));
      const v = check(def, body[k]);
      if (v === '') delete data[def.key]; else data[def.key] = v;
    }
    return JSON.stringify(data);
  }

  // tbl: 'nets' | 'addresses'. userEdit: Änderung durch den Benutzer -> Eintrag gehört nicht mehr der Integration
  function write(tbl, cur, body, { userEdit = true } = {}) {
    const kind = tbl === 'nets' ? 'net' : 'addr';
    const template = tenancy.isTemplateSpace(cur.space_id);
    const holder = template ? undefined : tenancy.spaceTenant(cur.space_id);
    const loc = locationOf(body);
    if (loc && holder !== undefined) for (const id of [loc.location_id, ...loc.links].filter(Boolean)) tenancy.checkRef(holder, 'locations', id);
    const custom = customOf(body, cur, tbl, holder);
    const sets = [];
    const vals = [];
    if (loc) {
      sets.push('loc_mode = ?', 'location_id = ?');
      vals.push(loc.loc_mode, loc.location_id);
      db.prepare('DELETE FROM loc_links WHERE kind = ? AND ref_id = ?').run(kind, cur.id);
      for (const id of loc.links) db.prepare('INSERT INTO loc_links (kind, ref_id, location_id) VALUES (?, ?, ?)').run(kind, cur.id, id);
    }
    if (custom !== null) { sets.push('custom = ?'); vals.push(custom); }
    // Netz- und Broadcast-Adresse als normale Adressen nutzbar (NAT-Pool u. ä.)
    if (tbl === 'nets' && 'edges_usable' in body) { sets.push('edges_usable = ?'); vals.push(body.edges_usable ? 1 : 0); }
    // Sicherheitszone: keine oder genau eine (wird nicht vererbt)
    if (tbl === 'nets' && 'zone_id' in body) {
      const z = body.zone_id === null || body.zone_id === '' || body.zone_id === undefined ? null : Number(body.zone_id);
      if (z !== null && !db.prepare('SELECT 1 FROM zones WHERE id = ?').get(z)) fail(T('Sicherheitszone nicht gefunden'));
      if (holder !== undefined) tenancy.checkRef(holder, 'zones', z);
      sets.push('zone_id = ?'); vals.push(z);
    }
    // Vorlagen: Mandant der Vorlage (leer = für alle Mandanten)
    if (tbl === 'nets' && template && 'tenant_id' in body) { sets.push('tenant_id = ?'); vals.push(tenancy.tenantRef(body.tenant_id)); }
    // DNS: Domain (Netz, Adresse; '' = erben, '-' = kein DNS) und weitere Namen (Adresse → CNAMEs)
    if ('dns_domain' in body) {
      const d = normDomain(body.dns_domain);
      if (d.error) fail(T('DNS-Domain „{0}“ ist ungültig', raw(body.dns_domain)));
      sets.push('dns_domain = ?'); vals.push(d.value);
    }
    if (tbl === 'addresses' && 'dns_alias' in body) {
      const al = normAliases(body.dns_alias);
      if (al.error) fail(T(al.error, raw(al.args[0])));
      sets.push('dns_alias = ?'); vals.push(al.value);
    }
    if (userEdit && cur.origin_id) sets.push('origin_id = NULL');
    // Herkunft je Feld: von einer Integration gesetzt (body.__src = { feld: quelle }, body.__srcInt = Integration)
    // oder – sobald du ein Feld selbst änderst – manuell (Eintrag entfällt)
    const src = fieldSrcUpdate(tbl, cur, body, userEdit);
    if (src !== null) { sets.push('field_src = ?'); vals.push(src); }
    if (sets.length) db.prepare(`UPDATE ${tbl} SET ${sets.join(', ')} WHERE id = ?`).run(...vals, cur.id);
  }

  const TRACKED = { addresses: ['hostname', 'mac', 'status'], nets: ['name', 'vlan_id', 'gateway', 'status'] };
  const norm = (f, v) => (v === null || v === undefined ? '' : f === 'mac' ? String(v).replace(/[^0-9a-f]/gi, '').toLowerCase() : String(v).trim());
  function fieldSrcUpdate(tbl, cur, body, userEdit) {
    let map;
    try { map = JSON.parse(cur.field_src || '{}') || {}; } catch { map = {}; }
    const before = JSON.stringify(map);
    if (userEdit) {
      for (const f of TRACKED[tbl]) if (f in body && map[f] && norm(f, body[f]) !== norm(f, cur[f])) delete map[f];
    }
    // Geleerte Werte (z. B. MAC/Hostname beim Bereinigen) und „frei“ tragen keine Herkunft mehr
    for (const f of TRACKED[tbl]) {
      if (!(f in body) || !map[f]) continue;
      const v = body[f];
      if (v === '' || v === null || (f === 'status' && v === 'free')) delete map[f];
    }
    if (body.__src) {
      const at = new Date().toISOString();
      for (const [f, source] of Object.entries(body.__src)) if (TRACKED[tbl].includes(f) && source) map[f] = { s: source, i: body.__srcInt ?? null, at };
    }
    const after = JSON.stringify(map);
    return after === before ? null : after;
  }

  // Für Kopien (Struktur kopieren): Standort und eigene Felder übernehmen
  function copy(tbl, fromRow, toId) {
    const kind = tbl === 'nets' ? 'net' : 'addr';
    db.prepare(`UPDATE ${tbl} SET loc_mode = ?, location_id = ?, custom = ? WHERE id = ?`).run(fromRow.loc_mode || '', fromRow.location_id ?? null, fromRow.custom || '{}', toId);
    if (tbl === 'nets') db.prepare('UPDATE nets SET edges_usable = ?, zone_id = ? WHERE id = ?').run(fromRow.edges_usable ? 1 : 0, fromRow.zone_id ?? null, toId);
    db.prepare('DELETE FROM loc_links WHERE kind = ? AND ref_id = ?').run(kind, toId);
    for (const l of db.prepare('SELECT location_id FROM loc_links WHERE kind = ? AND ref_id = ?').all(kind, fromRow.id)) {
      db.prepare('INSERT INTO loc_links (kind, ref_id, location_id) VALUES (?, ?, ?)').run(kind, toId, l.location_id);
    }
  }

  return { write, copy, fields, LOC_MODES };
}
