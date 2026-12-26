// Zuordnungen je Geräteart für Home Assistant als Monitoring-Quelle.
// HA kennt hunderte Geräte (auch Dienste, Wetter, Sonne …). Eine Zuordnung sagt: welche HA-Geräte gehören dazu (Muster auf
// Hersteller, Modell, Integration, Name oder Bereich) und welche Entität in welche Health-Dimension zählt (Regeln).
// Mitgeliefert: Shelly, Dreame-Saugroboter, Allgemein (Muster leer = passt erst, wenn man eins setzt). Eigene entstehen als Kopie.
// Erreichbarkeit kommt immer aus HA selbst: sind alle Entitäten eines Geräts „nicht verfügbar“, ist es offline.

export const HA_FIELDS = ['vendor', 'model', 'integration', 'name', 'area'];
export const HA_DIMS = ['reach', 'res', 'ports', 'func', 'care'];
export const HA_KINDS = ['iot', 'vacuum', 'sensor', 'camera', 'printer', 'other'];

const rule = (label, sel, o) => ({ label, domain: '', dc: '', id: '', unit: '', type: 'num', dim: 'res', warn: null, crit: null, dir: 'above', warn_states: '', crit_states: '', ok_states: '', each: false, col: '', ...sel, ...o });

export const BUILTIN_HA_MAPS = [
  { key: 'shelly', name: 'Shelly', match: { field: 'vendor', pattern: '^shelly' }, kind: 'iot', rules: [
    rule('Gerätetemperatur', { domain: 'sensor', dc: 'temperature', id: 'temperature' }, { dim: 'res', warn: 75, crit: 90, col: 'temp' }),
    rule('WLAN-Signal', { domain: 'sensor', dc: 'signal_strength' }, { dim: 'reach', dir: 'below', warn: -78, crit: -88 }),
    rule('Störung', { domain: 'binary_sensor', dc: 'problem' }, { type: 'state', dim: 'func', warn_states: 'on', each: true }),
    rule('Firmware', { domain: 'update' }, { type: 'update', dim: 'care' })] },
  { key: 'dreame', name: 'Dreame-Saugroboter', match: { field: 'vendor', pattern: 'dreame' }, kind: 'vacuum', rules: [
    rule('Fehler', { domain: 'sensor', id: '_error$' }, { type: 'state', dim: 'func', ok_states: 'no_error,none,ok,0,kein_fehler,keine_störung' }),
    rule('Zustand', { domain: 'vacuum' }, { type: 'state', dim: 'func', warn_states: 'error' }),
    rule('Akku', { domain: 'sensor', dc: 'battery' }, { dim: 'res', dir: 'below', warn: 15, crit: 5 }),
    rule('Verschleißteile', { domain: 'sensor', id: '_left$', unit: '%' }, { dim: 'care', dir: 'below', warn: 10, each: true }),
    rule('Firmware', { domain: 'update' }, { type: 'update', dim: 'care' })] },
  { key: 'generic', name: 'Allgemein', match: { field: 'vendor', pattern: '' }, kind: 'iot', rules: [
    rule('Störung', { domain: 'binary_sensor', dc: 'problem' }, { type: 'state', dim: 'func', warn_states: 'on', each: true }),
    rule('Akku', { domain: 'sensor', dc: 'battery' }, { dim: 'res', dir: 'below', warn: 15, crit: 5, each: true }),
    rule('Firmware', { domain: 'update' }, { type: 'update', dim: 'care' })] }
];
export const DEFAULT_HA = { on: ['shelly', 'dreame'], patterns: {}, own: [] };

const num = v => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const str = (v, n = 200) => String(v ?? '').trim().slice(0, n);
const states = v => str(v, 300).toLowerCase().split(',').map(x => x.trim().replace(/\s+/g, '_')).filter(Boolean);
const okRe = (p, fail, T) => { if (!p) return ''; try { new RegExp(p, 'i'); } catch { fail(T('Ungültiges Muster: {0}', p)); } return p; };

// Eingabe prüfen (eigene Zuordnungen, eingeschaltete mitgelieferte, abweichende Muster für mitgelieferte)
export function cleanHa(b, { fail, T }) {
  const on = (Array.isArray(b?.on) ? b.on : []).filter(k => BUILTIN_HA_MAPS.some(m => m.key === k));
  const patterns = {};
  for (const [k, v] of Object.entries(b?.patterns || {})) if (BUILTIN_HA_MAPS.some(m => m.key === k)) patterns[k] = { field: HA_FIELDS.includes(v?.field) ? v.field : 'vendor', pattern: okRe(str(v?.pattern), fail, T) };
  const own = (Array.isArray(b?.own) ? b.own : []).slice(0, 30).map((m, i) => ({
    key: `own${i + 1}`, name: str(m.name, 60) || fail(T('Name der Zuordnung fehlt')),
    match: { field: HA_FIELDS.includes(m.match?.field) ? m.match.field : 'vendor', pattern: okRe(str(m.match?.pattern), fail, T) || fail(T('Muster der Zuordnung „{0}“ fehlt', str(m.name, 60))) },
    kind: HA_KINDS.includes(m.kind) ? m.kind : 'iot',
    rules: (Array.isArray(m.rules) ? m.rules : []).slice(0, 30).map(r => ({
      label: str(r.label, 60) || fail(T('Bezeichnung der Regel fehlt')), domain: str(r.domain, 40).toLowerCase(), dc: str(r.dc, 40).toLowerCase(), id: okRe(str(r.id), fail, T), unit: str(r.unit, 16),
      type: ['num', 'state', 'update'].includes(r.type) ? r.type : 'num', dim: HA_DIMS.includes(r.dim) ? r.dim : 'res',
      warn: num(r.warn), crit: num(r.crit), dir: r.dir === 'below' ? 'below' : 'above',
      warn_states: states(r.warn_states).join(','), crit_states: states(r.crit_states).join(','), ok_states: states(r.ok_states).join(','),
      each: !!r.each, col: r.col === 'temp' ? 'temp' : ''
    }))
  }));
  return { on, patterns, own };
}
// alle wirksamen Zuordnungen in Reihenfolge: eigene zuerst (überstimmen), dann eingeschaltete mitgelieferte
export function activeMaps(ha) {
  const cfg = { ...DEFAULT_HA, ...(ha || {}) };
  return [...(cfg.own || []), ...BUILTIN_HA_MAPS.filter(m => cfg.on.includes(m.key)).map(m => (cfg.patterns?.[m.key] ? { ...m, match: cfg.patterns[m.key] } : m))]
    .filter(m => m.match?.pattern);
}

const R = (k, ...a) => ({ k, a });
const selOk = (r, e) => (!r.domain || e.domain === r.domain) && (!r.dc || e.dc === r.dc) && (!r.unit || e.unit === r.unit) && (!r.id || new RegExp(r.id, 'i').test(e.id));
const fmt = v => String(Math.round(v * 10) / 10);

// Rohgeräte aus HA → Monitoring-Geräte: nur passende, mit Erreichbarkeit, Art und Health-Aussagen je Dimension
// ov: eigene Grenzwerte je Gerät (Schlüssel der Quelle) und Regel – { key: { 'WLAN-Signal': { warn, crit } } }
export function applyHa(items, ha, ov = new Map()) {
  const maps = activeMaps(ha);
  const out = [];
  for (const d of items) {
    const m = maps.find(x => new RegExp(x.match.pattern, 'i').test(String(d[x.match.field] || '')));
    if (!m) continue;
    const ents = d.entities || [];
    const avail = ents.filter(e => e.state !== 'unavailable');
    const hdims = [];
    let temp = null;
    let update = '';
    let firmware = d.firmware;
    const own = ov.get(String(d.key)) || {};
    // Werte je Zahlen-Regel: fürs Anpassen der Grenzwerte an einem einzelnen Gerät
    const nums = [];
    if (avail.length) {
      for (const r of m.rules) {
        const hits = avail.filter(e => e.state !== 'unknown' && selOk(r, e));
        if (!hits.length) continue;
        const res = [];
        for (const e of hits) {
          if (r.type === 'update') {
            if (e.installed && !firmware) firmware = e.installed;
            if (e.state === 'on') { update = e.latest || update || '?'; res.push({ state: 'warn', reason: R('Update auf {0} verfügbar', e.latest || '?'), e }); } else res.push({ state: 'ok', reason: R('{0}: OK', r.label), e });
            continue;
          }
          if (r.type === 'state') {
            const sv = e.state.toLowerCase().replace(/\s+/g, '_');
            const crit = r.crit_states ? r.crit_states.split(',').includes(sv) : false;
            const warn = r.warn_states ? r.warn_states.split(',').includes(sv) : false;
            const notOk = r.ok_states ? !r.ok_states.split(',').includes(sv) : false;
            const st = crit ? 'crit' : warn || notOk ? 'warn' : 'ok';
            res.push({ state: st, reason: st === 'ok' ? R('{0}: OK', r.label) : R('{0}: {1}', r.each ? e.name : r.label, e.state), e });
            continue;
          }
          const v = num(e.state);
          if (v === null) continue;
          if (r.col === 'temp') temp = temp === null ? v : Math.max(temp, v);
          const hit = x => x !== null && x !== undefined && (r.dir === 'below' ? v <= x : v >= x);
          const o = own[r.label] || {};
          const warn = 'warn' in o ? o.warn : r.warn; const crit = 'crit' in o ? o.crit : r.crit;
          if (!nums.some(n => n.label === r.label)) nums.push({ label: r.label, dir: r.dir || 'above', warn: r.warn ?? null, crit: r.crit ?? null, own: Object.keys(o).length ? { warn: o.warn ?? null, crit: o.crit ?? null } : null, value: v, unit: e.unit || '' });
          const st = hit(crit) ? 'crit' : hit(warn) ? 'warn' : 'ok';
          res.push({ state: st, reason: st === 'ok' ? R('{0}: OK', r.label) : R('{0}: {1}', r.each ? e.name : r.label, `${fmt(v)}${e.unit ? ` ${e.unit}` : ''}`), e });
        }
        if (!res.length) continue;
        // je Regel: einzeln (each) jede Entität, sonst nur die schlechteste
        const RANKS = { ok: 1, warn: 3, crit: 4 };
        if (r.each) for (const x of res.filter(y => y.state !== 'ok')) hdims.push({ dim: r.dim, state: x.state, reason: x.reason });
        const worst = res.reduce((a, b) => (RANKS[b.state] > RANKS[a.state] ? b : a), res[0]);
        if (!r.each || worst.state === 'ok') hdims.push({ dim: r.dim, state: worst.state, reason: worst.reason });
      }
    }
    const { entities, ...rest } = d;
    out.push({ ...rest, kind: m.kind, map: m.name, firmware, update, temp, online: avail.length > 0, state: avail.length ? 1 : 0, hdims,
      extra: { area: d.area, integration: d.integration, map: m.name, entities: ents.length, unavailable: ents.length - avail.length }, ha_nums: nums });
  }
  return out;
}
