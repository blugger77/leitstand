// DNS-Abfragen (wer hat was gefragt, was wurde geblockt) und Filter (Blocklisten) – ähnlich Pi-hole.
// Die Agents schreiben das BIND-Abfrage-Log; der Leitstand holt es regelmäßig ab und wertet es aus.
// Eigene Datenbank (dns-queries.db), damit das Netzplan-Backup klein bleibt.
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { T, raw } from '../i18n.js';

export const BLOCKLIST_PRESETS = [
  { name: 'StevenBlack Unified (Werbung, Malware)', url: 'https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts' },
  { name: 'HaGeZi Multi NORMAL', url: 'https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/domains/multi.txt' },
  { name: 'HaGeZi Pro', url: 'https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/domains/pro.txt' },
  { name: 'OISD small', url: 'https://small.oisd.nl/domainswild2' },
  { name: 'OISD big', url: 'https://big.oisd.nl/domainswild2' },
  { name: 'HaGeZi Threat Intelligence (Malware, Phishing)', url: 'https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/domains/tif.txt' }
];

const BLOCKING_DEFAULTS = {
  enabled: false, mode: 'nxdomain', subdomains: true, lists: [], deny: [], allow: [], bypass: [], update_hours: 24
};

export function createDnsQueries({ db, dataDir, agent, servers, stateOf, setState, fail, note, logger = console, onChange = () => {} }) {
  const qdb = new DatabaseSync(path.join(dataDir, 'dns-queries.db'));
  qdb.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS queries (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      at        TEXT NOT NULL,
      server_id INTEGER NOT NULL,
      client    TEXT NOT NULL,
      name      TEXT NOT NULL,
      qtype     TEXT NOT NULL DEFAULT '',
      blocked   INTEGER NOT NULL DEFAULT 0,
      via       TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS q_at ON queries (at);
    CREATE INDEX IF NOT EXISTS q_client ON queries (client, at);
    CREATE INDEX IF NOT EXISTS q_name ON queries (name, at);
  `);
  // dieselbe Zeile nie doppelt (z. B. wenn ein Server das Log nach einem Neustart noch einmal liefert)
  try {
    qdb.exec('DELETE FROM queries WHERE id NOT IN (SELECT MIN(id) FROM queries GROUP BY server_id, at, client, name, qtype)');
    qdb.exec('CREATE UNIQUE INDEX IF NOT EXISTS q_uniq ON queries (server_id, at, client, name, qtype)');
  } catch (err) { logger.warn?.('DNS-Abfragen:', err.message); }
  const getSetting = (k, d) => { const r = db.prepare('SELECT value FROM ipam_settings WHERE key = ?').get(k); return r ? JSON.parse(r.value) : d; };
  const setSetting = (k, v) => db.prepare('INSERT OR REPLACE INTO ipam_settings (key, value) VALUES (?, ?)').run(k, JSON.stringify(v));

  // ---------- Einstellungen (gelten für alle eigenen DNS-Server) ----------

  const config = () => {
    const c = getSetting('dns_filter', {});
    return {
      query_log: !!c.query_log,
      retention_days: Math.min(90, Math.max(1, Number(c.retention_days) || 7)),
      blocking: { ...BLOCKING_DEFAULTS, ...(c.blocking || {}) }
    };
  };

  async function eachServer(fn) {
    const out = [];
    for (const row of servers()) {
      try { out.push({ id: row.id, name: row.name, role: row.role, ok: true, ...(await fn(row)) }); } catch (err) {
        out.push({ id: row.id, name: row.name, role: row.role, ok: false, error: T(err.message), old: err.status === 404 });
      }
    }
    return out;
  }

  async function putConfig(body) {
    whyCache.clear();
    const cur = config();
    const next = {
      query_log: 'query_log' in body ? !!body.query_log : cur.query_log,
      retention_days: 'retention_days' in body ? Number(body.retention_days) : cur.retention_days,
      blocking: { ...cur.blocking, ...(body.blocking || {}) }
    };
    if (!(next.retention_days >= 1 && next.retention_days <= 90)) fail(T('Aufbewahrung 1 bis 90 Tage'));
    if (!servers().length) fail(T('Noch kein eigener DNS-Server verbunden'));
    // erst an alle Server – lehnt einer ab (z. B. ungültige Liste), bleibt die Einstellung wie sie war
    const res = await eachServer(async row => ({ status: await agent(row, 'PUT', '/api/blocking', { ...next.blocking, query_log: next.query_log }, { timeout: 120000 }) }));
    const bad = res.filter(r => !r.ok);
    if (bad.length === res.length) fail(T('Nicht übernommen: {0}', raw(bad.map(b => `${b.name}: ${b.old ? T('Agent zu alt – bitte aktualisieren') : b.error}`).join('; '))));
    // was der Agent bereinigt hat (Namen klein, Netze normalisiert …) übernehmen
    const clean = res.find(r => r.ok)?.status?.config;
    // Beschreibungen bleiben im Leitstand (der DNS-Agent braucht sie nicht)
    const descOf = new Map(next.blocking.lists.map(l => [l.url, String(l.desc || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 300)]));
    if (clean) next.blocking = { ...next.blocking, ...clean };
    next.blocking.lists = next.blocking.lists.map(l => ({ ...l, desc: descOf.get(l.url) || '' }));
    setSetting('dns_filter', next);
    note('DNS-Filter geändert', `${next.blocking.enabled ? 'Filter an' : 'Filter aus'}, ${next.blocking.lists.filter(l => l.enabled !== false).length} Listen, Abfrage-Log ${next.query_log ? 'an' : 'aus'}`);
    onChange();
    return { config: next, servers: res };
  }

  async function status() {
    const c = config();
    const res = await eachServer(async row => ({ status: await agent(row, 'GET', '/api/blocking', undefined, { timeout: 15000 }) }));
    return { config: c, presets: BLOCKLIST_PRESETS, servers: res };
  }
  // Filter vorübergehend aus (Minuten; 0 = sofort wieder an) – die Server schalten ihn von selbst wieder ein
  async function pause(minutes) {
    const m = Math.round(Number(minutes) || 0);
    if (!(m >= 0 && m <= 1440)) fail(T('Pause: 0 bis 1440 Minuten'));
    const res = await eachServer(async row => {
      const status = await agent(row, 'PUT', '/api/blocking', { pause_minutes: m }, { timeout: 60000 });
      // gemerkten Server-Status gleich angleichen (Marke „Pause“ in der Seitenleiste)
      const cur = stateOf(row).status || {};
      setState(row.id, { status: { ...cur, blocking: { ...(cur.blocking || {}), paused_until: status.paused_until || null } } });
      return { status };
    });
    if (!res.some(r => r.ok)) fail(T('Nicht übernommen: {0}', raw(res.map(b => `${b.name}: ${b.old ? T('Agent zu alt – bitte aktualisieren') : b.error}`).join('; '))));
    note(m ? 'DNS-Filter pausiert' : 'DNS-Filter fortgesetzt', m ? `${m} Minuten` : '');
    onChange();
    return { servers: res, paused_until: res.find(r => r.ok)?.status?.paused_until || null };
  }
  async function updateLists() {
    whyCache.clear();
    const res = await eachServer(async row => ({ status: await agent(row, 'POST', '/api/blocking/update', {}, { timeout: 30000 }) }));
    note('DNS-Filter: Listen neu laden', res.map(r => `${r.name}: ${r.ok ? 'gestartet' : r.error}`).join(', '));
    return { servers: res };
  }
  // Treffer mit Beschreibung der Liste (sofern eingetragen)
  const withInfo = v => {
    if (!v) return v;
    const lists = config().blocking.lists || [];
    return { ...v, lists: (v.by || []).map(n => { const l = lists.find(x => x.name === n || x.url === n); return { name: n, desc: l?.desc || '' }; }) };
  };
  async function why(name) {
    const row = servers().find(r => r.role === 'primary') || servers()[0];
    if (!row) fail(T('Noch kein eigener DNS-Server verbunden'));
    return withInfo(await agent(row, 'GET', `/api/blocking/check?name=${encodeURIComponent(String(name || ''))}`, undefined, { timeout: 60000 }));
  }
  // Grund für viele Namen auf einmal (Spalte „Grund“ im Abfrage-Log) – 10 Minuten zwischengespeichert;
  // ältere DNS-Agenten ohne Sammelabfrage: einzeln, höchstens 15 Namen je Aufruf
  const whyCache = new Map();
  async function whyMany(list) {
    const names = [...new Set((Array.isArray(list) ? list : []).map(n => String(n || '').trim().replace(/\.$/, '').toLowerCase()).filter(Boolean))].slice(0, 300);
    const now = Date.now();
    const out = {};
    const miss = [];
    for (const n of names) { const c = whyCache.get(n); if (c && now - c.at < 600000) out[n] = c.v; else miss.push(n); }
    if (miss.length) {
      const row = servers().find(r => r.role === 'primary') || servers()[0];
      if (!row) fail(T('Noch kein eigener DNS-Server verbunden'));
      let got = null;
      try { got = (await agent(row, 'POST', '/api/blocking/check-many', { names: miss }, { timeout: 60000 })).names || {}; } catch { got = null; }
      if (!got) {
        got = {};
        for (const n of miss.slice(0, 15)) { try { got[n] = await agent(row, 'GET', `/api/blocking/check?name=${encodeURIComponent(n)}`, undefined, { timeout: 20000 }); } catch { /* ohne Grund */ } }
      }
      for (const [n, v] of Object.entries(got)) { whyCache.set(n, { at: now, v }); out[n] = v; }
      if (whyCache.size > 5000) for (const [k, v] of whyCache) if (now - v.at > 600000) whyCache.delete(k);
    }
    return { names: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, withInfo(v)])) };
  }
  // Schnell: Name erlauben oder sperren (aus der Abfrageliste)
  async function quick(name, action) {
    const n = String(name || '').trim().replace(/\.$/, '').toLowerCase();
    if (!n) fail(T('Kein Name angegeben'));
    const b = { ...config().blocking };
    const del = (list, x) => list.filter(y => y !== x);
    if (action === 'allow') { b.allow = [...new Set([...b.allow, n])]; b.deny = del(b.deny, n); }
    else if (action === 'deny') { b.deny = [...new Set([...b.deny, n])]; b.allow = del(b.allow, n); }
    else if (action === 'reset') { b.allow = del(b.allow, n); b.deny = del(b.deny, n); }
    else fail(T('Unbekannte Aktion'));
    return putConfig({ blocking: b });
  }

  // ---------- Abholen ----------

  const ins = qdb.prepare('INSERT OR IGNORE INTO queries (at, server_id, client, name, qtype, blocked, via) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const markBlocked = qdb.prepare(`UPDATE queries SET blocked = 1, via = ? WHERE id = (
    SELECT id FROM queries WHERE server_id = ? AND client = ? AND name = ? AND at >= ? AND at <= ? AND blocked = 0 ORDER BY id DESC LIMIT 1)`);
  let collecting = false;
  async function collect() {
    if (collecting) return;
    collecting = true;
    try {
      // eigene Abfragen der DNS-Server (Seriennummern, Zonentransfers) sind keine Client-Anfragen
      const own = new Set(['127.0.0.1', '::1', ...servers().map(r => { try { return new URL(r.url).hostname.replace(/^\[|\]$/g, ''); } catch { return ''; } })]);
      const internal = e => e.q === 'AXFR' || e.q === 'IXFR' || (e.q === 'SOA' && own.has(e.c));
      // nach der Einstellung im Leitstand (nicht nach dem zuletzt abgefragten Server-Status – der kann älter sein)
      const c = config();
      if (!c.query_log && !c.blocking.enabled) return;
      for (const row of servers()) {
        const st = stateOf(row);
        // Stand „inode:offset“ – der Doppelpunkt bleibt unkodiert (ältere Agenten dekodieren die Adresse nicht
        // und hätten sonst jedes Mal am Anfang der Datei angefangen)
        let cursor = st.qcursor || '';
        // Zur Fehlersuche je Server merken: wie viele Zeilen der Agent geliefert hat und wie viele neu dazukamen
        let got = 0;
        let added = 0;
        let skipped = 0;
        let failed = false;
        for (let round = 0; round < 10; round++) {
          let r;
          try { r = await agent(row, 'GET', `/api/querylog?cursor=${encodeURIComponent(cursor).replace(/%3A/gi, ':')}&limit=20000`, undefined, { timeout: 60000 }); } catch (err) { setState(row.id, { qError: err.msg ?? err.message, qErrorAt: new Date().toISOString() }); failed = true; break; }
          qdb.exec('BEGIN');
          try {
            for (const e of r.entries || []) {
              got++;
              if (internal(e)) { skipped++; continue; }
              if (e.b) {
                const t = Date.parse(e.t);
                const lo = new Date(t - 5000).toISOString();
                const hi = new Date(t + 2000).toISOString();
                if (!markBlocked.run(e.via || '', row.id, e.c, e.n, lo, hi).changes) added += ins.run(e.t, row.id, e.c, e.n, e.q || '', 1, e.via || '').changes;
              } else added += ins.run(e.t, row.id, e.c, e.n, e.q || '', 0, '').changes;
            }
            qdb.exec('COMMIT');
          } catch (err) { qdb.exec('ROLLBACK'); throw err; }
          cursor = r.cursor;
          setState(row.id, { qcursor: cursor, qAt: new Date().toISOString(), qError: null });
          if (!r.more) break;
        }
        // Summen der letzten Stunde (rollierend) für die Anzeige „Anfragen je Server“
        if (failed) continue;
        const prev = stateOf(row).qDiag || {};
        const fresh = prev.since && Date.now() - Date.parse(prev.since) < 3600000;
        setState(row.id, { qDiag: { since: fresh ? prev.since : new Date().toISOString(), got: (fresh ? prev.got : 0) + got, added: (fresh ? prev.added : 0) + added, skipped: (fresh ? prev.skipped : 0) + skipped, last: { at: new Date().toISOString(), got, added, cursor } } });
      }
    } catch (err) { logger.warn?.('DNS-Abfragen:', err.message); } finally { collecting = false; }
  }
  function trim() {
    const cut = new Date(Date.now() - config().retention_days * 86400000).toISOString();
    try { qdb.prepare('DELETE FROM queries WHERE at < ?').run(cut); } catch (err) { logger.warn?.('DNS-Abfragen:', err.message); }
  }
  setInterval(() => { collect(); }, 15000).unref?.();
  setInterval(trim, 3600000).unref?.();
  setTimeout(trim, 20000).unref?.();

  // ---------- Auswerten ----------

  // IP → Hostname aus dem Netzplan (für „wer“)
  function clientNames() {
    const m = new Map();
    for (const a of db.prepare("SELECT address, hostname FROM addresses WHERE hostname != ''").all()) if (!m.has(a.address)) m.set(a.address, a.hostname);
    return m;
  }
  function where(q) {
    const w = [];
    const args = [];
    const hours = Math.min(24 * 90, Math.max(1, Number(q.hours) || 24));
    w.push('at >= ?'); args.push(new Date(Date.now() - hours * 3600000).toISOString());
    // Ausschnitt (z. B. eine angeklickte Säule im Verlauf)
    if (q.from && !Number.isNaN(Date.parse(q.from))) { w.push('at >= ?'); args.push(new Date(q.from).toISOString()); }
    if (q.to && !Number.isNaN(Date.parse(q.to))) { w.push('at < ?'); args.push(new Date(q.to).toISOString()); }
    if (q.client) { w.push('client = ?'); args.push(String(q.client)); }
    if (q.name) { w.push('name LIKE ?'); args.push(`%${String(q.name).toLowerCase()}%`); }
    if (q.blocked === '1' || q.blocked === '0') { w.push('blocked = ?'); args.push(Number(q.blocked)); }
    if (q.qtype) {
      // mehrere Typen: A,AAAA,HTTPS
      const types = String(q.qtype).split(',').map(x => x.trim().toUpperCase()).filter(x => /^[A-Z0-9]{1,10}$/.test(x)).slice(0, 20);
      if (types.length) { w.push(`qtype IN (${types.map(() => '?').join(', ')})`); args.push(...types); }
    }
    if (q.server) { w.push('server_id = ?'); args.push(Number(q.server)); }
    // Ansicht: ausgeblendete Clients (z. B. der Leitstand selbst) und Rückwärtsabfragen (PTR) weglassen
    const hide = String(q.xclients || '').split(',').map(x => x.trim()).filter(x => /^[0-9a-fA-F.:]{2,45}$/.test(x)).slice(0, 50);
    if (hide.length) { w.push(`client NOT IN (${hide.map(() => '?').join(', ')})`); args.push(...hide); }
    if (q.noptr === '1') w.push("qtype != 'PTR'");
    return { sql: `WHERE ${w.join(' AND ')}`, args, hours };
  }
  // Auffällige Clients (einfache Regeln, je Zeitraum): sehr viele Anfragen, sehr viele verschiedene Namen
  // (typisch für Schadsoftware, die zufällige Namen probiert) oder viele geblockte Anfragen
  function suspicious(q = {}) {
    const { sql, args, hours } = where(q);
    const f = hours / 24;
    const rows = qdb.prepare(`SELECT client AS k, COUNT(*) AS n, COUNT(DISTINCT name) AS d, SUM(blocked) AS b FROM queries ${sql} GROUP BY client`).all(...args);
    if (!rows.length) return [];
    const median = l => { const v = [...l].sort((x, y) => x - y); return v[Math.floor(v.length / 2)] || 0; };
    const mn = median(rows.map(r => r.n));
    const md = median(rows.map(r => r.d));
    const names = clientNames();
    const out = [];
    for (const r of rows) {
      const why = [];
      if (r.n >= Math.max(2000 * f, 10 * mn)) why.push({ code: 'many', n: r.n, median: mn });
      if (r.d >= Math.max(500 * f, 10 * md) && r.d / r.n > 0.5) why.push({ code: 'names', n: r.d, median: md });
      if ((r.b || 0) >= Math.max(50 * f, 20) && r.b / r.n > 0.2) why.push({ code: 'blocked', n: r.b, share: r.b / r.n });
      if (why.length) out.push({ client: r.k, host: names.get(r.k) || '', queries: r.n, names: r.d, blocked: r.b || 0, why });
    }
    return out.sort((a, b) => b.why.length - a.why.length || b.queries - a.queries).slice(0, 20);
  }

  function list(q = {}) {
    const { sql, args } = where(q);
    const limit = Math.min(5000, Math.max(1, Number(q.limit) || 500));
    const names = clientNames();
    const srv = new Map(servers().map(r => [r.id, r.name]));
    return qdb.prepare(`SELECT * FROM queries ${sql} ORDER BY at DESC, id DESC LIMIT ?`).all(...args, limit)
      .map(r => ({ ...r, host: names.get(r.client) || '', server: srv.get(r.server_id) || '' }));
  }
  function stats(q = {}) {
    const { sql, args, hours } = where(q);
    const one = (s, ...a) => qdb.prepare(s).get(...a);
    const tot = one(`SELECT COUNT(*) AS n, SUM(blocked) AS b, COUNT(DISTINCT client) AS c, COUNT(DISTINCT name) AS d FROM queries ${sql}`, ...args);
    const names = clientNames();
    const topN = Math.min(100, Math.max(5, Number(q.top) || 15));
    const top = (col, extra = '', n = topN) => qdb.prepare(`SELECT ${col} AS k, COUNT(*) AS n, SUM(blocked) AS b FROM queries ${sql}${extra} GROUP BY ${col} ORDER BY n DESC LIMIT ${n}`).all(...args);
    const bucket = hours <= 1 ? 60000 : hours <= 6 ? 300000 : hours <= 24 ? 900000 : hours <= 24 * 7 ? 3600000 : 86400000;
    const series = qdb.prepare(`SELECT CAST(strftime('%s', at) AS INTEGER) * 1000 / ${bucket} AS k, COUNT(*) AS n, SUM(blocked) AS b FROM queries ${sql} GROUP BY k ORDER BY k`).all(...args)
      .map(r => ({ t: new Date(r.k * bucket).toISOString(), n: r.n, b: r.b || 0 }));
    const types = top('qtype', '', 12);
    // Geblockt im Detail: Clients mit den meisten Sperren, Verlauf je gesperrtem Namen (die häufigsten, Standard 15, + Rest)
    const blockedClients = qdb.prepare(`SELECT client AS k, SUM(blocked) AS b, COUNT(*) AS n FROM queries ${sql} GROUP BY client HAVING b > 0 ORDER BY b DESC LIMIT ${topN}`).all(...args)
      .map(r => ({ ...r, host: names.get(r.k) || '' }));
    const btop = Math.min(20, Math.max(1, Number(q.btop) || 15));
    const top5 = qdb.prepare(`SELECT name FROM queries ${sql} AND blocked = 1 GROUP BY name ORDER BY COUNT(*) DESC LIMIT ${btop}`).all(...args).map(r => r.name);
    const bseries = new Map();
    for (const r of qdb.prepare(`SELECT CAST(strftime('%s', at) AS INTEGER) * 1000 / ${bucket} AS k, name, COUNT(*) AS n FROM queries ${sql} AND blocked = 1 GROUP BY k, name`).all(...args)) {
      const e = bseries.get(r.k) || { t: new Date(r.k * bucket).toISOString(), v: {} };
      const key = top5.includes(r.name) ? r.name : '';
      e.v[key] = (e.v[key] || 0) + r.n;
      bseries.set(r.k, e);
    }
    return {
      hours, bucketMs: bucket,
      totals: { queries: tot.n || 0, blocked: tot.b || 0, clients: tot.c || 0, domains: tot.d || 0 },
      clients: top('client').map(r => ({ ...r, host: names.get(r.k) || '' })),
      domains: top('name'),
      blockedDomains: top('name', ' AND blocked = 1'),
      types, series, blockedClients, blockedTop: top5, blockedSeries: [...bseries.values()],
      since: one('SELECT MIN(at) AS at FROM queries')?.at || null,
      // je DNS-Server: wie viele Abfragen dort ankamen und wann zuletzt abgeholt wurde
      servers: servers().map(row => {
        const stt = stateOf(row);
        const n = one(`SELECT COUNT(*) AS n FROM queries ${sql} AND server_id = ?`, ...args, row.id)?.n || 0;
        // logging: schreibt BIND wirklich mit? (null = unbekannt, ältere Agenten melden das nicht)
        return { id: row.id, name: row.name, role: row.role, n, at: stt.qAt || null, error: stt.qError || null, logging: stt.status?.querylog_active ?? null, diag: stt.qDiag || null };
      })
    };
  }

  return { config, putConfig, suspicious, status, pause, updateLists, why, whyMany, quick, collect, list, stats, presets: BLOCKLIST_PRESETS };
}
