// Rechte im Netzplan. Der Gastgeber (Leitstand) liefert je Anfrage:
//   { user, superuser, global: 'rw' | 'ro' | null, tenants: { <id>: 'ro' | 'rw' | 'admin' }, spaces: { <id>: 'none' | 'ro' | 'rw' | 'admin' } }
// Vererbung: Global → Mandant → Bereich. Ein Eintrag bei einem Bereich überschreibt, was vom Mandanten (bzw. bei
// globalen Bereichen von „Netzplan global“) geerbt würde – auch nach unten („none“ = kein Zugriff auf diesen Bereich).
// Bereichs-Schlüssel tragen den Mandanten mit: 's:<Bereich>/t:<Mandant>' bzw. 's:<Bereich>/g'.
// Lesen: globale Einträge (ohne Mandant) alle Netzplan-Benutzer, Einträge eines Mandanten nur mit Rolle dort.
// Schreiben wird je Aktion geprüft: Jede geänderte Zeile im Journal hat einen Bereich (scope):
//   'g' global · 't:<id>' Mandant · 'A:g' / 'A:t:<id>' Verwaltung (eigene Felder, Mandant selbst) · 'su' nur Superuser
import { T, raw } from './i18n.js';

export class AccessError extends Error {
  constructor(msg) { super(String(msg)); this.msg = msg; }
}
const deny = msg => { throw new AccessError(msg); };

// Ohne Gastgeber-Rechte (z. B. Tests, Einzelbetrieb): alles erlaubt
export const FULL_ACCESS = { user: '', superuser: true, global: 'rw', tenants: {} };

export function createAccess(db) {
  const roleIn = (acc, tid) => (acc.superuser ? 'admin' : acc.tenants?.[tid] || null);
  const canRead = (acc, tid) => (tid === null || tid === undefined ? acc.superuser || !!acc.global : !!roleIn(acc, tid));
  const autark = tid => !!db.prepare('SELECT autark FROM tenants WHERE id = ?').get(Number(tid))?.autark;
  const tenantOfSpace = sid => db.prepare('SELECT tenant_id FROM spaces WHERE id = ?').get(Number(sid))?.tenant_id ?? null;

  // Tatsächliche Rechte einer Anfrage:
  // 1. Globales Lesen „über Mandanten“ (kein eigenes Recht auf „Netzplan global“) gilt nur, wenn mindestens einer dieser
  //    Mandanten nicht autark ist – wer nur in autarken Mandanten Rechte hat, sieht keine globalen Einträge.
  // 2. Mandant oben gewählt (view): Rechte auf diesen Mandanten beschränkt – auch für Superuser. Andere Mandanten und globale
  //    Bereiche sind dann unsichtbar, globale Einträge nur lesbar (bei autarken Mandanten gar nicht). Superuser-Verwaltung
  //    ('su', z. B. Mandanten anlegen) bleibt dem echten Superuser erlaubt.
  function effective(acc, view) {
    let a = acc;
    if (!a.superuser && a.globalVia === 'tenants') {
      const tids = new Set(Object.keys(a.tenants || {}).map(Number));
      for (const [sid, r] of Object.entries(a.spaces || {})) if (r !== 'none') { const t = tenantOfSpace(sid); if (t === null) tids.add(null); else tids.add(t); }
      if (![...tids].some(t => t === null || !autark(t))) a = { ...a, global: null };
    }
    const tid = Number(view);
    if (!view || !Number.isInteger(tid) || !db.prepare('SELECT 1 FROM tenants WHERE id = ?').get(tid)) return a;
    const role = a.superuser ? 'admin' : a.tenants?.[tid] || null;
    const spaces = Object.fromEntries(Object.entries(a.spaces || {}).filter(([sid]) => tenantOfSpace(sid) === tid));
    const allowed = !!role || Object.values(spaces).some(r => r !== 'none');
    return {
      user: a.user, viewAs: a.viewAs || null, superuser: false, realSuper: !!acc.superuser, view: tid, viewDenied: !allowed,
      global: allowed && !autark(tid) && (a.superuser || a.global) ? 'ro' : null,
      tenants: role ? { [tid]: role } : {}, spaces
    };
  }
  // Rolle in einem Bereich: eigener Eintrag (Überschreibung) vor dem geerbten Recht des Mandanten bzw. von „global“
  const inherited = (acc, tid) => (tid ? acc.tenants?.[tid] || null : acc.global === 'rw' ? 'admin' : acc.global ? 'ro' : null);
  function spaceRole(acc, sid, tid) {
    if (acc.superuser) return 'admin';
    if (acc.view && (tid ?? null) !== acc.view) return null;
    const o = acc.spaces?.[sid];
    if (o) return o === 'none' ? null : o;
    return inherited(acc, tid);
  }
  const parseSpaceKey = key => { const m = /^(?:A:)?s:(\d+)\/(?:t:(\d+)|g)$/.exec(key || ''); return m ? { sid: Number(m[1]), tid: m[2] ? Number(m[2]) : null } : null; };

  function canWrite(acc, key) {
    if (acc.superuser) return true;
    if (key === null || key === undefined) return true;
    if (key === 'su') return !!acc.realSuper;
    if (key === 'g' || key === 'A:g') return acc.global === 'rw';
    const sk = parseSpaceKey(key);
    if (sk) { const r = spaceRole(acc, sk.sid, sk.tid); return key.startsWith('A:') ? r === 'admin' : r === 'rw' || r === 'admin'; }
    const admin = key.startsWith('A:');
    const tid = Number(key.replace(/^A:/, '').replace(/^t:/, ''));
    const role = roleIn(acc, tid);
    return admin ? role === 'admin' : role === 'rw' || role === 'admin';
  }

  // ---------- Bereich einer Zeile ----------

  const spaceRow = id => db.prepare('SELECT id, tenant_id, is_template FROM spaces WHERE id = ?').get(id);
  const tScope = tid => (tid ? `t:${tid}` : 'g');
  const sScope = sp => `s:${sp.id}/${sp.tenant_id ? `t:${sp.tenant_id}` : 'g'}`;
  // Vorlagen: Mandant der Vorlage (oberstes Netz im Vorlagen-Bereich)
  function templateScope(v) {
    if (v.tenant_id) return tScope(v.tenant_id);
    const key = v.skey;
    const root = db.prepare('SELECT tenant_id FROM nets WHERE space_id = ? AND family = ? AND skey <= ? AND ekey >= ? AND tenant_id IS NOT NULL ORDER BY prefix LIMIT 1')
      .get(v.space_id, v.family, key, key);
    return tScope(root?.tenant_id);
  }

  // Bereiche aller Zeilen einer Aktion
  function scopesOfBatch(batchId) {
    const rows = db.prepare('SELECT tbl, op, old, new FROM changes WHERE batch = ?').all(batchId);
    const parsed = rows.map(r => ({ tbl: r.tbl, op: r.op, old: r.old ? JSON.parse(r.old) : null, new: r.new ? JSON.parse(r.new) : null }));
    // Bereiche und Netze/Adressen, die in dieser Aktion gelöscht wurden, stehen nur noch im Journal
    const spaces = new Map();
    const owners = new Map();
    for (const r of parsed) {
      for (const v of [r.old, r.new].filter(Boolean)) {
        if (r.tbl === 'spaces') spaces.set(v.id, v);
        if (r.tbl === 'nets') owners.set(`net:${v.id}`, v);
        if (r.tbl === 'addresses') owners.set(`addr:${v.id}`, v);
      }
    }
    const space = id => spaces.get(id) || spaceRow(id);
    const holderScope = v => {
      const sp = space(v.space_id);
      if (!sp) return 'g';
      return sp.is_template ? templateScope(v) : sScope(sp);
    };
    const ownerScope = (kind, id) => {
      const v = owners.get(`${kind}:${id}`) || db.prepare(`SELECT * FROM ${kind === 'net' ? 'nets' : 'addresses'} WHERE id = ?`).get(id);
      return v ? holderScope(v) : null;
    };
    const keys = new Set();
    for (const r of parsed) {
      for (const v of [r.old, r.new].filter(Boolean)) {
        switch (r.tbl) {
          case 'spaces': if (!v.is_template) keys.add(tScope(v.tenant_id)); break;
          case 'nets': case 'addresses': case 'devices': keys.add(holderScope(v)); break;
          case 'tpl_links': { const s = ownerScope('net', v.net_id); if (s) keys.add(s); break; }
          case 'dhcp_scopes': { const s = ownerScope('net', v.net_id); keys.add(s || 'g'); break; }
          // Einträge gehören dem Mandanten ihrer Zone
          case 'dns_records': keys.add(tScope(db.prepare('SELECT tenant_id FROM dns_zones WHERE id = ?').get(v.zone_id)?.tenant_id ?? null)); break;
          case 'loc_links': { const s = ownerScope(v.kind, v.ref_id); keys.add(s || 'g'); break; }
          case 'asn_links': {
            const ts = [v.asn_id, v.upstream_id].map(id => db.prepare('SELECT tenant_id FROM asns WHERE id = ?').get(id)?.tenant_id ?? null).filter(Boolean);
            if (ts.length) ts.forEach(t => keys.add(tScope(t))); else keys.add('g');
            break;
          }
          case 'tenants': keys.add(r.op === 'U' ? `A:t:${v.id}` : 'su'); break;
          case 'rack_items': {
            const rk = parsed.find(x => x.tbl === 'racks' && (x.old?.id === v.rack_id || x.new?.id === v.rack_id));
            keys.add(tScope((rk?.old || rk?.new || db.prepare('SELECT tenant_id FROM racks WHERE id = ?').get(v.rack_id))?.tenant_id ?? null));
            break;
          }
          case 'integrations': keys.add(v.space_id ? holderScope(v) : 'g'); break;
          case 'devmon_sources': case 'devmon_links': case 'devmon_mutes': keys.add(holderScope(v)); break;
          case 'custom_fields': keys.add(`A:${tScope(v.tenant_id)}`); break;
          // Monitoring: Zuordnungen gehören dem Mandanten ihres Pakets bzw. ihrer Probe
          case 'probe_package_tests': keys.add(tScope(db.prepare('SELECT tenant_id FROM probe_packages WHERE id = ?').get(v.package_id)?.tenant_id
            ?? parsed.find(x => x.tbl === 'probe_packages' && (x.old?.id === v.package_id || x.new?.id === v.package_id))?.[r.op === 'D' ? 'old' : 'new']?.tenant_id ?? null)); break;
          case 'probe_mutes': case 'probe_baselines': keys.add(tScope(db.prepare('SELECT tenant_id FROM probes WHERE id = ?').get(v.probe_id)?.tenant_id ?? null)); break;
          case 'sync_ignores': { const it = db.prepare('SELECT space_id FROM integrations WHERE id = ?').get(v.integration_id); keys.add(it?.space_id ? holderScope(it) : 'g'); break; }
          default: keys.add(tScope(v.tenant_id ?? null));
        }
      }
    }
    return [...keys];
  }

  const tenantName = id => raw(db.prepare('SELECT name FROM tenants WHERE id = ?').get(id)?.name || `#${id}`);
  function describe(key) {
    if (key === 'su') return T('nur Superuser');
    const sk = parseSpaceKey(key);
    if (sk) {
      const name = raw(db.prepare('SELECT name FROM spaces WHERE id = ?').get(sk.sid)?.name || `#${sk.sid}`);
      return key.startsWith('A:') ? T('Verwaltung von Bereich „{0}“', name) : T('Bereich „{0}“', name);
    }
    if (key === 'g') return T('globale Einträge');
    if (key === 'A:g') return T('Verwaltung globaler Einträge');
    const admin = key.startsWith('A:');
    const name = tenantName(Number(key.replace(/^A:/, '').replace(/^t:/, '')));
    return admin ? T('Verwaltung von Mandant „{0}“', name) : T('Mandant „{0}“', name);
  }

  // Aktion prüfen (läuft im Journal vor dem Speichern; Fehler macht alles rückgängig)
  function checkScopes(acc, scopes) {
    const bad = scopes.find(k => !canWrite(acc, k));
    if (bad) deny(T('Keine Schreibrechte für {0}', describe(bad)));
  }

  // Bereich eines Bereichs/Netzes/einer Adresse (für Aufrufe ohne Journal: Ping, Scan, Integrationen)
  const scopeOfSpace = id => { const sp = spaceRow(Number(id)); return sp ? (sp.is_template ? 'g' : sScope(sp)) : 'g'; };
  const scopeOfNet = id => { const n = db.prepare('SELECT space_id FROM nets WHERE id = ?').get(Number(id)); return n ? scopeOfSpace(n.space_id) : 'g'; };
  const scopeOfZone = id => tScope(db.prepare('SELECT tenant_id FROM dns_zones WHERE id = ?').get(Number(id))?.tenant_id ?? null);
  const scopeOfAddress = id => { const a = db.prepare('SELECT space_id FROM addresses WHERE id = ?').get(Number(id)); return a ? scopeOfSpace(a.space_id) : 'g'; };
  const tenantOfScope = key => { const sk = parseSpaceKey(key); if (sk) return sk.tid; return key.startsWith('t:') ? Number(key.slice(2)) : null; };
  const readScope = (acc, key) => { const sk = parseSpaceKey(key); return sk ? !!spaceRole(acc, sk.sid, sk.tid) : canRead(acc, tenantOfScope(key)); };
  const canReadSpace = (acc, sp) => !!sp && (sp.is_template ? true : !!spaceRole(acc, sp.id, sp.tenant_id ?? null));

  function need(acc, key, what = null) {
    if (!canWrite(acc, key)) deny(what || T('Keine Schreibrechte für {0}', describe(key)));
  }
  function needRead(acc, key) {
    if (!readScope(acc, key)) deny(T('Keine Leserechte'));
  }

  // ---------- Lesen: Daten auf das Sichtbare beschränken ----------

  function filterDump(acc, d) {
    if (acc.superuser) return d;
    const visTenant = tid => canRead(acc, tid ?? null);
    const spaces = d.spaces.filter(sp => canReadSpace(acc, sp));
    const spaceIds = new Set(spaces.map(s => s.id));
    const tplSpaces = new Set(spaces.filter(s => s.is_template).map(s => s.id));
    // Vorlagen: oberste Netze bestimmen den Mandanten
    const tplRoots = d.nets.filter(n => tplSpaces.has(n.space_id) && n.tenant_id);
    const tplKey = v => tplRoots.find(r => r.space_id === v.space_id && r.family === v.family && r.tenant_id && containsRow(r, v))?.tenant_id ?? null;
    const visNet = n => spaceIds.has(n.space_id) && (!tplSpaces.has(n.space_id) || visTenant(tplKey(n)));
    const nets = d.nets.filter(visNet);
    const netIds = new Set(nets.map(n => n.id));
    const addresses = d.addresses.filter(a => spaceIds.has(a.space_id) && (!tplSpaces.has(a.space_id) || visTenant(tplKey(a))));
    const addrIds = new Set(addresses.map(a => a.id));
    const vis = list => (list || []).filter(x => visTenant(x.tenant_id ?? null));
    const asns = vis(d.asns);
    const asnIds = new Set(asns.map(a => a.id));
    return {
      ...d,
      spaces, nets, addresses,
      links: (d.links || []).filter(l => netIds.has(l.net_id)),
      tenants: (d.tenants || []).filter(t => roleIn(acc, t.id) || spaces.some(sp => sp.tenant_id === t.id)),
      zones: vis(d.zones), vlan_groups: vis(d.vlan_groups), vlans: vis(d.vlans), asns,
      asn_links: (d.asn_links || []).filter(l => asnIds.has(l.asn_id) && asnIds.has(l.upstream_id)),
      ad_sites: vis(d.ad_sites), locations: vis(d.locations), vrfs: vis(d.vrfs), custom_fields: vis(d.custom_fields),
      loc_links: (d.loc_links || []).filter(l => (l.kind === 'net' ? netIds : addrIds).has(l.ref_id)),
      seen: (d.seen || []).filter(s => spaceIds.has(s.space_id)),
      devices: (d.devices || []).filter(x => spaceIds.has(x.space_id))
    };
  }

  // Netz enthält Netz/Adresse? (über die Adresstexte der Dump-Zeilen)
  function containsRow(root, v) {
    const r = db.prepare('SELECT skey, ekey FROM nets WHERE id = ?').get(root.id);
    const key = v.network !== undefined
      ? db.prepare('SELECT skey FROM nets WHERE id = ?').get(v.id)?.skey
      : db.prepare('SELECT skey FROM addresses WHERE id = ?').get(v.id)?.skey;
    return !!r && !!key && key >= r.skey && key <= r.ekey;
  }

  return { effective, canRead, canWrite, roleIn, spaceRole, canReadSpace, scopesOfBatch, checkScopes, describe, need, needRead, readScope, filterDump, scopeOfSpace, scopeOfNet, scopeOfAddress, scopeOfZone, tenantOfScope };
}
