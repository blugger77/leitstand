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
    -- frühere abdeckende Indizes fürs Dashboard: ersetzt durch die Stunden-Summen (qhour)
    DROP INDEX IF EXISTS q_dash;
    DROP INDEX IF EXISTS q_blk;
    PRAGMA temp_store = MEMORY;
    -- Stunden-Summen: je Stunde (UTC), Client, Name, Typ, geblockt und Server die Anzahl – Auswertungen über
    -- Tage lesen diese statt jeder einzelnen Abfrage (per Trigger aktuell gehalten)
    CREATE TABLE IF NOT EXISTS qhour (
      h TEXT NOT NULL, client TEXT NOT NULL, name TEXT NOT NULL, qtype TEXT NOT NULL, blocked INTEGER NOT NULL, server_id INTEGER NOT NULL, n INTEGER NOT NULL,
      PRIMARY KEY (h, client, name, qtype, blocked, server_id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS qhour_meta (k TEXT PRIMARY KEY, v TEXT);
  `);
  // dieselbe Zeile nie doppelt (z. B. wenn ein Server das Log nach einem Neustart noch einmal liefert)
  try {
    qdb.exec('DELETE FROM queries WHERE id NOT IN (SELECT MIN(id) FROM queries GROUP BY server_id, at, client, name, qtype)');
    qdb.exec('CREATE UNIQUE INDEX IF NOT EXISTS q_uniq ON queries (server_id, at, client, name, qtype)');
  } catch (err) { logger.warn?.('DNS-Abfragen:', err.message); }
  // Trigger: neue Abfragen zählen, nachträglich als geblockt markierte umbuchen (Löschen beim Aufräumen nicht –
  // dort fallen die alten Stunden als Ganzes weg)
  const UPS = (row, blk, d) => `INSERT INTO qhour (h, client, name, qtype, blocked, server_id, n) VALUES (substr(${row}.at, 1, 13), ${row}.client, ${row}.name, ${row}.qtype, ${blk}, ${row}.server_id, ${d})
      ON CONFLICT (h, client, name, qtype, blocked, server_id) DO UPDATE SET n = n + ${d};`;
  const hourState = () => qdb.prepare("SELECT v FROM qhour_meta WHERE k = 'state'").get()?.v || '';
  if (!hourState()) {
    // einmalig: Trigger anlegen, bisherige Abfragen (bis zur jetzigen höchsten Nummer) im Hintergrund aufsummieren
    const maxId = qdb.prepare('SELECT MAX(id) AS m FROM queries').get()?.m || 0;
    qdb.exec(`
      CREATE TRIGGER IF NOT EXISTS qh_ins AFTER INSERT ON queries BEGIN ${UPS('NEW', 'NEW.blocked', 1)} END;
      CREATE TRIGGER IF NOT EXISTS qh_upd AFTER UPDATE OF blocked ON queries WHEN OLD.blocked != NEW.blocked BEGIN ${UPS('OLD', 'OLD.blocked', -1)} ${UPS('NEW', 'NEW.blocked', 1)} END;`);
    qdb.prepare("INSERT OR REPLACE INTO qhour_meta (k, v) VALUES ('state', ?)").run(`fill:${maxId}`);
  }
  // Auffüllen tageweise (neueste zuerst), zwischendurch Luft für andere Anfragen
  const hoursReady = () => hourState() === 'ready';
  (function fillHours() {
    const st = hourState();
    if (!st.startsWith('fill:')) return;
    const maxId = Number(st.slice(5));
    const done = qdb.prepare("SELECT v FROM qhour_meta WHERE k = 'filled_to'").get()?.v || null; // ältester fertiger Tag
    const first = qdb.prepare('SELECT MIN(at) AS a FROM queries').get()?.a;
    // je Stunde ein Schritt (kurz, blockiert nichts merklich); „filled_to“ = älteste fertige Stunde
    const hr = done ? new Date(Date.parse(`${done}:00:00Z`) - 3600000).toISOString().slice(0, 13) : new Date(Date.now() + 3600000).toISOString().slice(0, 13);
    if (!first || hr < first.slice(0, 13)) { qdb.prepare("INSERT OR REPLACE INTO qhour_meta (k, v) VALUES ('state', 'ready')").run(); logger.info?.('DNS-Abfragen: Stunden-Summen bereit'); return; }
    try {
      qdb.exec('BEGIN');
      qdb.prepare(`INSERT INTO qhour (h, client, name, qtype, blocked, server_id, n)
        SELECT substr(at, 1, 13), client, name, qtype, blocked, server_id, COUNT(*) FROM queries WHERE at >= ? AND at < ? AND id <= ? GROUP BY 1, 2, 3, 4, 5, 6
        ON CONFLICT (h, client, name, qtype, blocked, server_id) DO UPDATE SET n = n + excluded.n`).run(hr, `${hr}:99`, maxId);
      qdb.prepare("INSERT OR REPLACE INTO qhour_meta (k, v) VALUES ('filled_to', ?)").run(hr);
      qdb.exec('COMMIT');
    } catch (err) { try { qdb.exec('ROLLBACK'); } catch { /* egal */ } logger.warn?.('DNS-Abfragen (Stunden-Summen):', err.message); return; }
    setTimeout(fillHours, 50).unref?.();
  })();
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

  // ---------- Ausnahmen verwalten (Immer erlaubt, eigene Sperrliste, Clients ohne Filter) ----------
  // Die Server bekommen nur die Werte; Kommentar, Datum und Ablaufzeit (für „Clients ohne Filter“ auf Zeit) bleiben im Leitstand
  const EX_KINDS = ['allow', 'deny', 'bypass'];
  const meta = () => getSetting('dns_filter_meta', { allow: {}, deny: {}, bypass: {} });
  const saveMeta = m => setSetting('dns_filter_meta', m);
  const normName = v => String(v || '').trim().replace(/\.$/, '').toLowerCase();
  // Netzplan: IP → Adresse (Hostname, FQDN, Beschreibung, MAC, Gerät)
  function ipInfo(ip) {
    const a = db.prepare('SELECT address, hostname, dns_fqdn, dns_name, description, mac, device_id FROM addresses WHERE address = ? ORDER BY id LIMIT 1').get(String(ip));
    if (!a) return null;
    let device = '';
    if (a.device_id) { try { device = db.prepare('SELECT name FROM devices WHERE id = ?').get(a.device_id)?.name || ''; } catch { device = ''; } }
    return { hostname: a.hostname || '', fqdn: a.dns_fqdn || a.dns_name || '', description: a.description || '', mac: a.mac || '', device };
  }
  const isIp = v => /^[0-9.]+$|^[0-9a-f:]+$/i.test(v);
  function exceptions() {
    const b = config().blocking;
    const m = meta();
    const since = new Date(Date.now() - 86400000).toISOString();
    const nameHits = qdb.prepare("SELECT COUNT(*) AS n, SUM(blocked) AS b FROM queries WHERE at >= ? AND (name = ? OR name LIKE ?)");
    const clientHits = qdb.prepare('SELECT COUNT(*) AS n, SUM(blocked) AS b, COUNT(DISTINCT name) AS d FROM queries WHERE at >= ? AND client = ?');
    const row = (kind, v) => {
      const mm = m[kind]?.[v] || {};
      const base = { value: v, note: mm.note || '', added_at: mm.at || null, until: mm.until || null };
      if (kind === 'bypass') {
        const plain = v.replace(/\/(32|128)$/, '');
        const info = isIp(plain) ? ipInfo(plain) : null;
        const hits = isIp(plain) ? clientHits.get(since, plain) : null;
        return { ...base, ip: isIp(plain) ? plain : null, info, hits24: hits ? { n: hits.n || 0, names: hits.d || 0 } : null };
      }
      const h = nameHits.get(since, v, `%.${v}`);
      return { ...base, hits24: { n: h.n || 0, blocked: h.b || 0 } };
    };
    return Object.fromEntries(EX_KINDS.map(k => [k, (b[k] || []).slice(0, 2000).map(v => row(k, v))]));
  }
  async function addExceptions(body) {
    const kind = EX_KINDS.includes(body.kind) ? body.kind : fail(T('Unbekannte Liste'));
    const vals = [...new Set((Array.isArray(body.values) ? body.values : String(body.values || '').split(/[\s,;]+/)).map(v => (kind === 'bypass' ? String(v || '').trim() : normName(v))).filter(Boolean))].slice(0, 500);
    if (!vals.length) fail(T('Nichts eingetragen'));
    const b = { ...config().blocking };
    const m = meta();
    const now = new Date().toISOString();
    const mins = Number(body.minutes) || 0;
    const until = kind === 'bypass' && mins > 0 ? new Date(Date.now() + Math.min(mins, 10080) * 60000).toISOString() : null;
    b[kind] = [...new Set([...(b[kind] || []), ...vals])];
    // erlauben und sperren schließen sich aus
    if (kind === 'allow') b.deny = (b.deny || []).filter(x => !vals.includes(x));
    if (kind === 'deny') b.allow = (b.allow || []).filter(x => !vals.includes(x));
    const r = await putConfig({ blocking: b });
    // was der Server daraus gemacht hat (Netze normalisiert: 192.168.5.20 → 192.168.5.20/32)
    const stored = r.config.blocking[kind] || [];
    m[kind] = m[kind] || {};
    for (const v of vals) {
      const key = kind === 'bypass' ? stored.find(x => x === v || x.replace(/\/(32|128)$/, '') === v) || v : v;
      m[kind][key] = { ...(m[kind][key] || {}), at: m[kind][key]?.at || now, note: body.note !== undefined ? String(body.note || '').slice(0, 200) : m[kind][key]?.note || '', until };
    }
    saveMeta(m);
    note('DNS-Filter: Ausnahme hinzugefügt', `${kind}: ${vals.join(', ')}${until ? ` bis ${until}` : ''}`);
    return exceptions();
  }
  function setExceptionNote(body) {
    const kind = EX_KINDS.includes(body.kind) ? body.kind : fail(T('Unbekannte Liste'));
    const m = meta();
    m[kind] = m[kind] || {};
    m[kind][body.value] = { ...(m[kind][body.value] || {}), note: String(body.note || '').slice(0, 200) };
    saveMeta(m);
    return exceptions();
  }
  async function removeExceptions(body) {
    const kind = EX_KINDS.includes(body.kind) ? body.kind : fail(T('Unbekannte Liste'));
    const vals = new Set(Array.isArray(body.values) ? body.values.map(String) : []);
    const b = { ...config().blocking };
    b[kind] = (b[kind] || []).filter(x => !vals.has(x));
    await putConfig({ blocking: b });
    const m = meta();
    for (const v of vals) delete m[kind]?.[v];
    saveMeta(m);
    note('DNS-Filter: Ausnahme entfernt', `${kind}: ${[...vals].join(', ')}`);
    return exceptions();
  }
  // „Clients ohne Filter“ auf Zeit: abgelaufene wieder filtern (jede Minute geprüft)
  let expiring = false;
  async function expireBypass() {
    if (expiring) return;
    const m = meta();
    const now = Date.now();
    const gone = Object.entries(m.bypass || {}).filter(([, v]) => v.until && Date.parse(v.until) <= now).map(([k]) => k);
    if (!gone.length) return;
    expiring = true;
    try { await removeExceptions({ kind: 'bypass', values: gone }); note('DNS-Filter: Client wieder gefiltert', gone.join(', ')); } catch (err) { logger.warn?.('DNS-Filter:', err.message); } finally { expiring = false; }
  }
  setInterval(() => { expireBypass(); }, 60000).unref?.();

  // ---------- Client-Profil: was ein Gerät fragt, was geblockt wurde, ob es gerade ungefiltert ist ----------
  function clientProfile(q = {}) {
    const client = String(q.client || '').trim();
    if (!/^[0-9a-fA-F.:]{2,45}$/.test(client)) fail(T('Ungültige Adresse'));
    const hours = Math.min(24 * 90, Math.max(1, Number(q.hours) || 24));
    const since = new Date(Date.now() - hours * 3600000).toISOString();
    const one = (sql, ...a) => qdb.prepare(sql).get(...a);
    const tot = one('SELECT COUNT(*) AS n, SUM(blocked) AS b, COUNT(DISTINCT name) AS d, MIN(at) AS first, MAX(at) AS last FROM queries WHERE client = ? AND at >= ?', client, since);
    const bucket = hours <= 1 ? 60000 : hours <= 6 ? 300000 : hours <= 24 ? 900000 : hours <= 24 * 7 ? 3600000 : 86400000;
    const series = qdb.prepare(`SELECT CAST(strftime('%s', at) AS INTEGER) * 1000 / ${bucket} AS k, COUNT(*) AS n, SUM(blocked) AS b FROM queries WHERE client = ? AND at >= ? GROUP BY k ORDER BY k`).all(client, since)
      .map(r => ({ t: new Date(r.k * bucket).toISOString(), n: r.n, b: r.b || 0 }));
    const names = qdb.prepare(`SELECT name, COUNT(*) AS n, SUM(blocked) AS b, MIN(at) AS first, MAX(at) AS last, GROUP_CONCAT(DISTINCT qtype) AS types FROM queries WHERE client = ? AND at >= ? GROUP BY name ORDER BY n DESC LIMIT 400`).all(client, since)
      .map(r => ({ name: r.name, n: r.n, blocked: r.b || 0, first: r.first, last: r.last, types: String(r.types || '').split(',').filter(Boolean) }));
    const b = config().blocking;
    const m = meta();
    // liegt die Adresse im Netz eines Eintrags? (IPv4 mit Präfix, IPv6 nur genau)
    const inNet = (ip, net) => {
      const [base, bitsS] = net.split('/');
      if (ip.includes(':') || base.includes(':')) return base === ip;
      const d = 2 ** (32 - (bitsS === undefined ? 32 : Number(bitsS)));
      const toN = x => x.split('.').reduce((acc, o) => acc * 256 + Number(o), 0);
      return Math.floor(toN(ip) / d) === Math.floor(toN(base) / d);
    };
    const by = (b.bypass || []).find(net => inNet(client, net));
    return {
      client, hours, bucketMs: bucket, info: ipInfo(client),
      totals: { queries: tot.n || 0, blocked: tot.b || 0, names: tot.d || 0 }, first: tot.first, last: tot.last,
      bypass: by ? { net: by, until: m.bypass?.[by]?.until || null, note: m.bypass?.[by]?.note || '' } : null,
      filter: { enabled: !!b.enabled },
      series, names,
      allowed: (b.allow || []).filter(a => names.some(x => x.name === a || x.name.endsWith(`.${a}`)))
    };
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
    try { qdb.prepare('DELETE FROM queries WHERE at < ?').run(cut); qdb.prepare('DELETE FROM qhour WHERE h < ?').run(cut.slice(0, 13)); } catch (err) { logger.warn?.('DNS-Abfragen:', err.message); }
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
    const f = filterOf(q);
    return { sql: `WHERE ${[...w, ...f.w].join(' AND ')}`, args: [...args, ...f.args], hours };
  }
  // Filter ohne Zeit (gelten für Einzelabfragen und Stunden-Summen gleich)
  function filterOf(q) {
    const w = [];
    const args = [];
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
    return { w, args };
  }
  // Zeitfenster [von, bis) als Zwischentabelle „w“ (client, name, qtype, blocked, server_id, h, n):
  // ab 6 Stunden aus den Stunden-Summen plus den angeschnittenen Rand-Stunden aus den Einzelabfragen,
  // darunter direkt aus den Einzelabfragen (je Minute zusammengefasst)
  function windowOf(q) {
    const hours = Math.min(24 * 90, Math.max(1, Number(q.hours) || 24));
    const to = q.to && !Number.isNaN(Date.parse(q.to)) ? new Date(Math.min(Date.now() + 60000, Date.parse(q.to))) : new Date();
    const from = q.from && !Number.isNaN(Date.parse(q.from)) ? new Date(q.from) : new Date(Date.now() - hours * 3600000);
    return { from, to, hours: Math.max(1 / 60, (to - from) / 3600000) };
  }
  function withWin(q, fn) {
    const { from, to, hours } = windowOf(q);
    const f = filterOf(q);
    const fw = f.w.length ? ` AND ${f.w.join(' AND ')}` : '';
    const fa = from.toISOString(); const ta = to.toISOString();
    const hourly = hours > 6 && hoursReady();
    qdb.exec('DROP TABLE IF EXISTS temp.w');
    if (hourly) {
      // volle Stunden aus qhour, Ränder aus queries
      const h0 = new Date(Math.ceil(from / 3600000) * 3600000).toISOString(); const h1 = new Date(Math.floor(to / 3600000) * 3600000).toISOString();
      qdb.prepare(`CREATE TEMP TABLE w AS
        SELECT client, name, qtype, blocked, server_id, h, n FROM qhour WHERE h >= ? AND h < ?${fw}
        UNION ALL SELECT client, name, qtype, blocked, server_id, substr(at, 1, 13) AS h, COUNT(*) AS n FROM queries WHERE at >= ? AND at < ?${fw} GROUP BY 1, 2, 3, 4, 5, 6
        UNION ALL SELECT client, name, qtype, blocked, server_id, substr(at, 1, 13) AS h, COUNT(*) AS n FROM queries WHERE at >= ? AND at < ?${fw} GROUP BY 1, 2, 3, 4, 5, 6`)
        .run(h0.slice(0, 13), h1.slice(0, 13), ...f.args, fa, h0 < ta ? h0 : ta, ...f.args, h1 > fa ? h1 : fa, ta, ...f.args);
    } else {
      qdb.prepare(`CREATE TEMP TABLE w AS SELECT client, name, qtype, blocked, server_id, substr(at, 1, 16) AS h, COUNT(*) AS n FROM queries WHERE at >= ? AND at < ?${fw} GROUP BY 1, 2, 3, 4, 5, 6`).run(fa, ta, ...f.args);
    }
    try { return fn({ from, to, hours, hourly }); } finally { qdb.exec('DROP TABLE IF EXISTS temp.w'); }
  }
  // Auffällige Clients (einfache Regeln, je Zeitraum): sehr viele Anfragen, sehr viele verschiedene Namen
  // (typisch für Schadsoftware, die zufällige Namen probiert) oder viele geblockte Anfragen
  function suspicious(q = {}, pre = null) {
    const { sql, args, hours } = where(q);
    // Schwellen je Tag: Länge des betrachteten Zeitraums (von–bis bzw. die letzten Stunden)
    const span = q.from && q.to ? Math.max(1, (Date.parse(q.to) - Date.parse(q.from)) / 3600000) : hours;
    const f = span / 24;
    const rows = pre || qdb.prepare(`SELECT client AS k, COUNT(*) AS n, COUNT(DISTINCT name) AS d, SUM(blocked) AS b FROM queries ${sql} GROUP BY client`).all(...args);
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

  // Für das Dashboard: Summen, geblockte Top-Namen und auffällige Clients in zwei Durchläufen über die Indizes,
  // eine Minute zwischengespeichert (das Dashboard fragt regelmäßig neu)
  const dashCache = new Map();
  function dashSummary(q = {}) {
    const min = v => (v ? Math.round(Date.parse(v) / 60000) : '');
    const key = JSON.stringify([min(q.from), min(q.to), q.xclients || '']);
    const hit = dashCache.get(key);
    if (hit && Date.now() - hit.at < 60000) return hit.v;
    const v = withWin(q, () => {
      const rows = qdb.prepare('SELECT client AS k, SUM(n) AS n, COUNT(DISTINCT name) AS d, SUM(blocked * n) AS b FROM w GROUP BY client').all();
      const totals = { queries: rows.reduce((a, r) => a + r.n, 0), blocked: rows.reduce((a, r) => a + (r.b || 0), 0), clients: rows.length };
      const blockedDomains = qdb.prepare('SELECT name AS k, SUM(n) AS n, SUM(n) AS b FROM w WHERE blocked = 1 GROUP BY name ORDER BY n DESC LIMIT 5').all();
      return { totals, blockedDomains, suspicious: suspicious(q, rows) };
    });
    dashCache.set(key, { at: Date.now(), v });
    if (dashCache.size > 20) dashCache.delete(dashCache.keys().next().value);
    return v;
  }

  function list(q = {}) {
    const { sql, args } = where(q);
    const limit = Math.min(5000, Math.max(1, Number(q.limit) || 500));
    const names = clientNames();
    const srv = new Map(servers().map(r => [r.id, r.name]));
    return qdb.prepare(`SELECT * FROM queries ${sql} ORDER BY at DESC, id DESC LIMIT ?`).all(...args, limit)
      .map(r => ({ ...r, host: names.get(r.client) || '', server: srv.get(r.server_id) || '' }));
  }
  // Auswertung (Top-DNS, Geblockt): eine Zwischentabelle fürs Zeitfenster, darauf alle Zahlen – kurz zwischengespeichert,
  // die Seite fragt regelmäßig neu
  const statsCache = new Map();
  function stats(q = {}) {
    const min = v => (v ? Math.round(Date.parse(v) / 60000) : '');
    const key = JSON.stringify([q.from ? min(q.from) : `h${q.hours}`, min(q.to), q.client, q.name, q.blocked, q.qtype, q.server, q.xclients, q.noptr, q.top, q.btop, Math.floor(Date.now() / 30000)]);
    const hit = statsCache.get(key);
    if (hit) return hit;
    const v = withWin(q, w => statsOf(q, w));
    statsCache.set(key, v);
    while (statsCache.size > 30) statsCache.delete(statsCache.keys().next().value);
    return v;
  }
  function statsOf(q, { from, to, hours }) {
    const one = (sq, ...a) => qdb.prepare(sq).get(...a);
    const all = (sq, ...a) => qdb.prepare(sq).all(...a);
    const tot = one('SELECT SUM(n) AS n, SUM(blocked * n) AS b, COUNT(DISTINCT client) AS c, COUNT(DISTINCT name) AS d FROM w');
    const names = clientNames();
    const topN = Math.min(100, Math.max(5, Number(q.top) || 15));
    const top = (col, extra = '', n = topN) => all(`SELECT ${col} AS k, SUM(n) AS n, SUM(blocked * n) AS b FROM w${extra} GROUP BY ${col} ORDER BY n DESC LIMIT ${n}`);
    // Abschnitte: bis 1 h je Minute, bis 6 h je 5 Minuten, bis 1 Tag je Viertelstunde, bis 8 Tage je Stunde, sonst je Tag
    const bucket = hours <= 1.05 ? 60000 : hours <= 6 ? 300000 : hours <= 24 ? 900000 : hours <= 24 * 8 ? 3600000 : 86400000;
    // h ist „JJJJ-MM-TTTHH“ (Stunden) bzw. „JJJJ-MM-TTTHH:MM“ (Minuten)
    const tOf = hs => Date.parse(hs.length === 13 ? `${hs}:00:00Z` : `${hs}:00Z`);
    const bk = hs => Math.floor(tOf(hs) / bucket) * bucket;
    const sMap = new Map();
    for (const r of all('SELECT h, SUM(n) AS n, SUM(blocked * n) AS b FROM w GROUP BY h')) {
      const k = bk(r.h); const e = sMap.get(k) || { t: new Date(k).toISOString(), n: 0, b: 0 };
      e.n += r.n; e.b += r.b || 0; sMap.set(k, e);
    }
    const series = [...sMap.values()].sort((x, y) => (x.t < y.t ? -1 : 1));
    const types = top('qtype', '', 12);
    const blockedClients = all(`SELECT client AS k, SUM(blocked * n) AS b, SUM(n) AS n FROM w GROUP BY client HAVING b > 0 ORDER BY b DESC LIMIT ${topN}`).map(r => ({ ...r, host: names.get(r.k) || '' }));
    const btop = Math.min(20, Math.max(1, Number(q.btop) || 15));
    const top5 = all(`SELECT name FROM w WHERE blocked = 1 GROUP BY name ORDER BY SUM(n) DESC LIMIT ${btop}`).map(r => r.name);
    const bseries = new Map();
    for (const r of all('SELECT h, name, SUM(n) AS n FROM w WHERE blocked = 1 GROUP BY h, name')) {
      const k = bk(r.h);
      const e = bseries.get(k) || { t: new Date(k).toISOString(), v: {} };
      const kk = top5.includes(r.name) ? r.name : '';
      e.v[kk] = (e.v[kk] || 0) + r.n;
      bseries.set(k, e);
    }
    const perSrv = new Map(all('SELECT server_id AS id, SUM(n) AS n FROM w GROUP BY server_id').map(r => [r.id, r.n]));
    return {
      hours, bucketMs: bucket, from: from.toISOString(), to: to.toISOString(),
      totals: { queries: tot.n || 0, blocked: tot.b || 0, clients: tot.c || 0, domains: tot.d || 0 },
      clients: top('client').map(r => ({ ...r, host: names.get(r.k) || '' })),
      domains: top('name'),
      blockedDomains: top('name', ' WHERE blocked = 1'),
      types, series, blockedClients, blockedTop: top5, blockedSeries: [...bseries.values()].sort((x, y) => (x.t < y.t ? -1 : 1)),
      since: one('SELECT MIN(at) AS at FROM queries')?.at || null,
      // je DNS-Server: wie viele Abfragen dort ankamen und wann zuletzt abgeholt wurde
      servers: servers().map(row => {
        const stt = stateOf(row);
        // logging: schreibt BIND wirklich mit? (null = unbekannt, ältere Agenten melden das nicht)
        return { id: row.id, name: row.name, role: row.role, n: perSrv.get(row.id) || 0, at: stt.qAt || null, error: stt.qError || null, logging: stt.status?.querylog_active ?? null, diag: stt.qDiag || null };
      })
    };
  }

  return { config, putConfig, suspicious, dashSummary, status, pause, updateLists, why, whyMany, quick, collect, list, stats, exceptions, addExceptions, setExceptionNote, removeExceptions, clientProfile, ipInfo, presets: BLOCKLIST_PRESETS };
}
