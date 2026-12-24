import express from 'express';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, getSettings, saveSettings, transaction, DEFAULT_SETTINGS } from './db.js';
import { loadKey, encrypt, decrypt } from './security.js';
import { request, requestJson, joinUrl } from './http.js';
import * as format from './format.js';
import { checkTile, checkHttp } from './monitor.js';
import { createIpTools } from './iptools.js';
import { loadIntegrations, describe } from './integrations/index.js';
import { importHomepage, convertLegacy, applyLegacyFields } from './importer.js';
import { createHomeAssistant, isEntityId } from './homeassistant.js';
import { fromHomeAssistant, fromOpenMeteo, weatherEntities, WEATHER_PAGE_DEFAULTS } from './weather.js';
import { createOui, extractMacs, parsePrefix } from './oui.js';
import { createIpamModule } from './ipam/index.js';
import { createIam } from './iam/index.js';
import { createAccounting } from './accounting.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.env.DATA_DIR || path.join(root, 'data');
const BG_DIR = path.join(DATA_DIR, 'backgrounds');
const ICON_DIR = path.join(DATA_DIR, 'icons');
const ICON_EXT = /\.(png|jpe?g|svg|webp|gif|ico|avif)$/i;
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_VIEW = (process.env.PUBLIC_VIEW ?? 'true') !== 'false';
const SECURE_COOKIE = process.env.SECURE_COOKIE === 'true';

if (!process.env.ADMIN_PASSWORD) {
  console.error('Umgebungsvariable ADMIN_PASSWORD fehlt – sie ist das Passwort des eingebauten Superusers „admin“.');
  process.exit(1);
}

fs.mkdirSync(BG_DIR, { recursive: true });
fs.mkdirSync(ICON_DIR, { recursive: true });
const db = openDb(DATA_DIR);
const key = loadKey(DATA_DIR);
const integrations = await loadIntegrations();
// Werteauswahl („fields“) aus früher importierten GetHomepage-Widgets nachtragen (einmalig, nur wo noch leer)
try { const n = applyLegacyFields(db, key, integrations); if (n) console.log(`Werteauswahl für ${n} Kachel(n) aus GetHomepage übernommen`); } catch (err) { console.warn('Werteauswahl:', err.message); }
const ha = createHomeAssistant(db, key);
const secrets = { encrypt: value => encrypt(key, value), decrypt: text => decrypt(key, text) };
// Accounting-Log: wer hat wann was getan (eigene Datenbank accounting.db)
const accounting = createAccounting({ dataDir: DATA_DIR });
// Benutzerverwaltung (eigene Datenbank iam.db); Mandanten kommen aus dem Netzplan
let ipam = null;
const iam = createIam({
  dataDir: DATA_DIR, secrets, adminPassword: process.env.ADMIN_PASSWORD, request, accounting,
  tenants: () => ipam?.tenants() || [], spaces: () => ipam?.spaces() || [], secureCookie: SECURE_COOKIE, publicView: PUBLIC_VIEW
});
const oui = createOui({
  dataDir: DATA_DIR,
  bundledFile: process.env.OUI_FILE || path.join(root, 'oui.tsv'),
  autoUpdate: process.env.OUI_AUTO_UPDATE !== 'false'
});
ipam = createIpamModule({
  dataDir: DATA_DIR, secrets,
  http: { requestJson, request },
  access: req => iam.ipamAccess(req),
  accounting,
  // Hersteller zu einer MAC (OUI-Liste des Leitstands)
  macVendor: hex => oui.describe(hex)
});
const WIDGETS = ['calendar', 'quick'];
const CAL_COLORS = /^#[0-9a-f]{6}$/i;
const TOOLS = ['password', 'subnet', 'mac', 'ipinfo', 'ipam', 'familycal'];
const KINDS = ['service', 'bookmark', 'tool'];
const MONITORS = ['none', 'http', 'ping'];

const app = express();
app.disable('x-powered-by');
// JSON-Antworten komprimieren (Brotli bzw. gzip): der Netzplan schickt beim Öffnen viele MB – über eine Leitung von
// außen dauert das sonst lange. Kleine Antworten bleiben unkomprimiert.
app.use((req, res, next) => {
  const ae = String(req.headers['accept-encoding'] || '');
  const enc = /\bbr\b/.test(ae) ? 'br' : /\bgzip\b/.test(ae) ? 'gzip' : null;
  if (!enc || req.path.startsWith('/api/probe-agent')) return next();
  const orig = res.json.bind(res);
  res.json = body => {
    const text = JSON.stringify(body);
    if (text === undefined || text.length < 8192 || res.headersSent) return orig(body);
    const buf = Buffer.from(text);
    const done = (err, out) => {
      if (err || res.headersSent) return err ? orig(body) : undefined;
      res.set('Content-Type', 'application/json; charset=utf-8');
      res.set('Content-Encoding', enc);
      res.append('Vary', 'Accept-Encoding');
      res.set('Content-Length', String(out.length));
      res.end(out);
    };
    if (enc === 'br') zlib.brotliCompress(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } }, done);
    else zlib.gzip(buf, { level: 5 }, done);
    return res;
  };
  next();
});
// Diagnose: langsame Anfragen und blockierte Ereignisschleife ins Protokoll (docker logs)
import('node:perf_hooks').then(({ monitorEventLoopDelay }) => {
  const h = monitorEventLoopDelay({ resolution: 50 });
  h.enable();
  setInterval(() => { const max = h.max / 1e6; if (max > 1500) console.warn(`Leitstand: Server war ${Math.round(max)} ms blockiert (letzte Minute)`); h.reset(); }, 60000).unref();
});
app.use((req, res, next) => {
  const t0 = Date.now();
  res.on('finish', () => { const ms = Date.now() - t0; if (ms > 3000 && !/\/(probe-agent|events|stream)/.test(req.path)) console.warn(`Leitstand: langsame Anfrage ${req.method} ${req.path} ${res.statusCode} ${ms} ms`); });
  next();
});
// Endpunkt für die Probes – vor Sitzung, Accounting und den allgemeinen Parsern: kennt nur Einmalcode bzw.
// Schlüssel der Probe (eigene Größengrenzen, Fehlversuche je Adresse begrenzt). Darf von außen erreichbar sein.
app.use('/api/probe-agent', ipam.probeAgent);
app.use('/probe-install', ipam.probeInstall);
// Netzplan-Import (große DDI-Exporte, z. B. 45.000 Hosts) darf größer sein, sonst 5 MB
const jsonSmall = express.json({ limit: '5mb' });
const jsonImport = express.json({ limit: '80mb' });
app.use((req, res, next) => (/^\/api\/ipam\/(dns\/)?import(\/|$)/.test(req.path) ? jsonImport : jsonSmall)(req, res, next));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use(iam.identify);
app.use(accounting.middleware);
app.use('/api', iam.router);

// ---------- Hilfsfunktionen ----------

const isHttpUrl = v => !v || /^https?:\/\//i.test(String(v));
const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);
const int = (v, def, min, max) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};
const fail = (res, status, message) => res.status(status).json({ error: message });

// Eigene Icons: /data/icons (auch Unterordner), erreichbar unter /icons/…
function listIcons(dir = ICON_DIR, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory() && prefix.split('/').length < 3) out.push(...listIcons(path.join(dir, entry.name), rel));
    else if (entry.isFile() && ICON_EXT.test(entry.name)) out.push(rel);
  }
  return out.sort((a, b) => a.localeCompare(b, 'de'));
}

// Relativen Icon-Pfad prüfen: nur einfache Ordner-/Dateinamen, kein ".."
function safeIconPath(rel) {
  const parts = String(rel || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length || parts.length > 3) return null;
  if (parts.some(p => p.startsWith('.') || !/^[\w .()+-]+$/.test(p))) return null;
  if (!ICON_EXT.test(parts[parts.length - 1])) return null;
  return parts.join('/');
}

// Hochgeladene Dateien nie als ausführbare Seite ausliefern (z. B. SVG mit Skript)
const mediaHeaders = res => {
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self'; sandbox");
  res.setHeader('X-Content-Type-Options', 'nosniff');
};

// Rollen: viewer (sehen) < editor (Kacheln, Design) < admin (Integrationen, Einstellungen, Benutzer)
const requireView = iam.requireView;
const requireEditor = iam.requireApp('editor');
const requireAdmin = iam.requireApp('admin');

// Kachel sichtbar? Leere Gruppenliste = für alle; Bearbeiter sehen alles
const canEdit = req => ['editor', 'admin'].includes(req.iam?.access?.app);
function tileVisible(t, req) {
  const groups = parseJson(t.visible_groups);
  if (!Array.isArray(groups) || !groups.length || canEdit(req)) return true;
  const mine = new Set(req.iam?.access?.groups || []);
  return groups.some(g => mine.has(g));
}

function publicTile(t) {
  return {
    id: t.id,
    groupId: t.group_id,
    kind: t.kind,
    name: t.name,
    description: t.description,
    url: t.url,
    icon: t.icon,
    newTab: t.new_tab === null ? null : !!t.new_tab,
    monitor: t.monitor,
    tool: t.tool,
    integration: t.integration,
    legacyType: t.legacy_type,
    visibleGroups: parseJson(t.visible_groups) || [],
    links: tileLinks(t),
    show: parseJson(t.show) || []
  };
}

// Zusatzlinks einer Kachel (kleine Knöpfe unter dem Namen), jeweils optional überwacht
function tileLinks(t) {
  const list = parseJson(t.links);
  return Array.isArray(list) ? list : [];
}

function loadBoard(req) {
  const tabs = db.prepare('SELECT * FROM tabs ORDER BY sort, id').all();
  const groups = db.prepare('SELECT * FROM groups ORDER BY sort, id').all();
  const tiles = db.prepare('SELECT * FROM tiles ORDER BY sort, id').all();
  return tabs.map(tab => ({
    id: tab.id,
    name: tab.name,
    columns: tab.columns,
    background: tab.background || '',
    accent: tab.accent || '',
    tint: tab.tint ?? -1,
    hover: tab.hover || '',
    link: tab.link || '',
    linkTarget: tab.link_target === 'same' ? 'same' : 'new',
    groups: groups.filter(g => g.tab_id === tab.id).map(g => ({
      id: g.id,
      name: g.name,
      layout: g.layout,
      columns: g.columns,
      widget: g.widget,
      widgetConfig: parseJson(g.widget_config),
      tileStyle: g.tile_style || '',
      markOrigin: !!g.mark_origin,
      tiles: tiles.filter(t => t.group_id === g.id && tileVisible(t, req)).map(publicTile)
    }))
  }));
}

function parseJson(text) {
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

function nextSort(table, column, parentId) {
  const sql = column
    ? `SELECT COALESCE(MAX(sort), -1) AS m FROM ${table} WHERE ${column} = ?`
    : `SELECT COALESCE(MAX(sort), -1) AS m FROM ${table}`;
  const row = column ? db.prepare(sql).get(parentId) : db.prepare(sql).get();
  return row.m + 1;
}

// ---------- Zwischenspeicher für Status und Integrationsdaten ----------

const statusCache = new Map();
const dataCache = new Map();

async function cached(cache, id, ttlMs, producer) {
  const entry = cache.get(id);
  if (entry?.result && Date.now() - entry.at < ttlMs) return entry.result;
  if (entry?.pending) return entry.pending;
  const pending = producer().then(result => {
    cache.set(id, { at: Date.now(), result });
    return result;
  });
  cache.set(id, { ...entry, pending });
  return pending;
}

function invalidate(id) {
  for (const k of statusCache.keys()) if (k === id || String(k) === String(id) || String(k).startsWith(`${id}:`)) statusCache.delete(k);
  dataCache.delete(id);
}

const integrationContext = {
  request,
  requestJson,
  joinUrl,
  format,
  baseUrl: null
};

function runIntegration(tile) {
  const integration = integrations.get(tile.integration);
  if (!integration) return Promise.resolve({ error: 'Integration nicht gefunden' });
  return cached(dataCache, tile.id, int(tile.refresh, 30, 5, 3600) * 1000, async () => {
    try {
      const config = decrypt(key, tile.config_enc) || {};
      const ctx = { ...integrationContext, baseUrl: cfg => cfg.url || tile.url };
      if (!ctx.baseUrl(config)) throw new Error('Keine URL angegeben');
      const out = await integration.fetch(config, ctx);
      // nur die gewählten Werte (leer = alle), in der gewählten Reihenfolge
      const show = parseJson(tile.show);
      let values = out?.values || [];
      if (Array.isArray(show) && show.length) values = show.map(k => values.find(v => v.key === k)).filter(Boolean);
      return { values: values.slice(0, 6).map(v => ({ label: String(v.label), value: String(v.value) })) };
    } catch (err) {
      return { error: err.message };
    }
  });
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

function tilesOfTab(tabId, req) {
  return db.prepare('SELECT t.* FROM tiles t JOIN groups g ON g.id = t.group_id WHERE g.tab_id = ?').all(tabId).filter(t => tileVisible(t, req));
}

// ---------- Öffentliche Endpunkte ----------

app.get('/api/board', requireView, (req, res) => {
  res.json({
    settings: getSettings(db),
    tabs: loadBoard(req),
    icons: listIcons(),
    loggedIn: !!req.iam,
    me: iam.me(req),
    userGroups: canEdit(req) ? iam.listGroups() : []
  });
});

app.get('/api/status', requireView, async (req, res) => {
  // Hauptlink und überwachte Zusatzlinks; Zusatzlinks unter dem Schlüssel „Kachel:Index“
  const jobs = [];
  for (const t of tilesOfTab(int(req.query.tab, 0, 0, 1e9), req)) {
    if (t.monitor !== 'none') jobs.push([String(t.id), () => checkTile(t)]);
    tileLinks(t).forEach((l, i) => {
      if (l.monitor) jobs.push([`${t.id}:${i}`, () => checkHttp(l.url, !!t.insecure)]);
    });
  }
  const results = await mapLimit(jobs, 8, ([id, run]) => cached(statusCache, id, 30_000, run));
  res.json(Object.fromEntries(jobs.map(([id], i) => [id, results[i]])));
});

app.get('/api/data', requireView, async (req, res) => {
  const tiles = tilesOfTab(int(req.query.tab, 0, 0, 1e9), req).filter(t => t.integration);
  const results = await mapLimit(tiles, 6, runIntegration);
  res.json(Object.fromEntries(tiles.map((t, i) => [t.id, results[i]])));
});

// Version der Oberfläche (Prüfsumme aller Dateien unter public/) – der Browser lädt neu, wenn sie sich ändert
const UI_VERSION = (() => {
  const hash = crypto.createHash('sha1');
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else hash.update(e.name).update(fs.readFileSync(full));
    }
  };
  try { walk(path.join(root, 'public')); } catch { hash.update(String(Date.now())); }
  return hash.digest('hex').slice(0, 12);
})();
app.get('/api/version', (req, res) => res.json({ ui: UI_VERSION }));

app.get('/api/integrations', requireView, (req, res) => res.json(describe(integrations)));

// Eigene IP (intern/öffentlich) und Analyse öffentlicher IPs – server/iptools.js
const ipTools = createIpTools({ request });
app.get('/api/myip', requireView, async (req, res) => res.json(await ipTools.myIp(req)));
app.get('/api/ipinfo', requireView, async (req, res) => {
  try { res.json(await ipTools.analyze(String(req.query.ip || ''))); } catch (err) { fail(res, 400, err.message); }
});
// Hostname auflösen (Schnell-Eingabe): A und AAAA über den Resolver des Servers
app.get('/api/resolve', requireView, async (req, res) => {
  const name = String(req.query.name || '').trim().replace(/\.$/, '');
  if (!/^(?=.{1,253}$)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*$/i.test(name)) return fail(res, 400, 'Ungültiger Name');
  const { promises: dnsp } = await import('node:dns');
  const tries = await Promise.allSettled([dnsp.resolve4(name), dnsp.resolve6(name), dnsp.lookup(name, { all: true })]);
  const addrs = new Set();
  for (const t of tries) if (t.status === 'fulfilled') for (const a of t.value) addrs.add(typeof a === 'string' ? a : a.address);
  res.json({ name, addresses: [...addrs] });
});

// Live-Portscan von außen: nur angemeldet ab Redakteur (verbraucht ein Tageskontingent beim Anbieter)
app.get('/api/portscan', requireEditor, async (req, res) => {
  const ports = String(req.query.ports || '').split(',').filter(Boolean).slice(0, 40);
  try { res.json(await ipTools.portscan(String(req.query.ip || ''), { fresh: req.query.fresh === '1', ports })); } catch (err) { fail(res, 400, err.message); }
});

// Wetter für die Kopfzeile: aus Home Assistant (wenn Wetterseite aktiv und HA verbunden),
// sonst Open-Meteo. 5 bzw. 15 Minuten zwischengespeichert.
const weatherCache = new Map();
app.get('/api/weather', requireView, async (req, res) => {
  const s = getSettings(db);
  const page = s.weatherPage;
  const lat = Number(String(s.weatherLat).replace(',', '.'));
  const lon = Number(String(s.weatherLon).replace(',', '.'));
  const hasCoords = s.weatherLat !== '' && s.weatherLon !== '' && Number.isFinite(lat) && Number.isFinite(lon);
  const useHa = page.enabled && ha.isConfigured();
  if (!useHa && !hasCoords) return res.json(null);

  const count = s.weatherDays;
  const cacheKey = useHa ? `ha|${page.weather_entity}|${count}` : `om|${lat},${lon}|${count}`;
  const result = await cached(weatherCache, cacheKey, (useHa ? 5 : 15) * 60_000, async () => {
    const name = s.weatherName || page.name;
    const errors = [];
    if (useHa) {
      try { return await fromHomeAssistant(ha, page, name, count); } catch (err) { errors.push(`Home Assistant: ${err.message}`); }
    }
    if (hasCoords) {
      try { return { ...(await fromOpenMeteo(lat, lon, name, count)), warning: errors[0] }; } catch (err) { errors.push(`Open-Meteo: ${err.message}`); }
    }
    return { error: errors.join(' · ') };
  });
  if (result?.error || result?.warning) weatherCache.delete(cacheKey);
  res.json({ ...result, page: useHa });
});

// Wetterseite: Zustände und Verlauf aus Home Assistant – nur für die freigegebenen Entitäten
app.get('/api/ha/weather/states', requireView, async (req, res) => {
  const page = getSettings(db).weatherPage;
  if (!page.enabled) return fail(res, 404, 'Wetterseite ist ausgeschaltet');
  try {
    res.json(await ha.states(weatherEntities(page)));
  } catch (err) {
    fail(res, 502, err.message);
  }
});

app.post('/api/ha/weather/ws', requireView, async (req, res) => {
  const page = getSettings(db).weatherPage;
  if (!page.enabled) return fail(res, 404, 'Wetterseite ist ausgeschaltet');
  try {
    res.json(await ha.weatherWs(req.body?.msg, new Set(weatherEntities(page)), page.weather_entity));
  } catch (err) {
    fail(res, 400, err.message);
  }
});

app.get('/api/backgrounds', requireView, (req, res) => {
  const files = fs.readdirSync(BG_DIR).filter(f => /\.(jpe?g|png|webp|gif|avif|mp4|webm)$/i.test(f)).sort();
  res.json(files.map(f => `/backgrounds/${f}`));
});

app.use('/backgrounds', requireView, express.static(BG_DIR, { maxAge: '7d', dotfiles: 'deny', setHeaders: mediaHeaders }));
app.use('/icons', requireView, express.static(ICON_DIR, { maxAge: '1d', dotfiles: 'deny', setHeaders: mediaHeaders }));
// Material Design Icons mitgeliefert – die Oberfläche hängt nicht mehr am CDN (das z. B. ein DNS-Filter sperren kann)
app.use('/vendor/mdi', express.static(path.join(path.dirname(new URL(import.meta.url).pathname), '../node_modules/@mdi/svg/svg'), { maxAge: '30d', immutable: true, dotfiles: 'deny', setHeaders: mediaHeaders }));

app.get('/api/icons', requireView, (req, res) => res.json(listIcons()));

// Kalender aus Home Assistant für eine Kalender-Gruppe, 5 Minuten zwischengespeichert
const calendarCache = new Map();
app.get('/api/calendar/:groupId', requireView, async (req, res) => {
  const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(int(req.params.groupId, 0, 0, 1e9));
  const config = parseJson(group?.widget_config);
  if (!group || group.widget !== 'calendar' || !config) return fail(res, 404, 'Kalender nicht gefunden');
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(req.query.start) ? req.query.start : new Date().toISOString().slice(0, 10);
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + config.days);
  const cacheKey = `${group.id}|${startDate}|${group.widget_config}`;
  const result = await cached(calendarCache, cacheKey, 5 * 60_000, async () => {
    const events = [];
    const errors = [];
    await Promise.all(config.calendars.map(async (cal, idx) => {
      try {
        for (const e of await ha.events(cal.entity, start.toISOString(), end.toISOString())) events.push({ ...e, cal: idx });
      } catch (err) {
        errors.push(`${cal.name}: ${err.message}`);
      }
    }));
    events.sort((a, b) => (b.allDay - a.allDay) || String(a.start).localeCompare(String(b.start)));
    return { calendars: config.calendars, events, errors };
  });
  if (result.errors.length) calendarCache.delete(cacheKey);
  res.json(result);
});

// Familienkalender (calendar-popup.js): nur der eingestellte Kalender und die Wetter-Entität
function familyConfig() {
  const s = getSettings(db);
  return {
    entity: s.familyCalendar.entity,
    weather: s.weatherPage.enabled ? s.weatherPage.weather_entity : ''
  };
}

app.get('/api/ha/family/states', requireView, async (req, res) => {
  const cfg = familyConfig();
  if (!cfg.entity) return fail(res, 404, 'Familienkalender ist noch nicht eingerichtet');
  try {
    const st = await ha.states([cfg.entity, cfg.weather].filter(Boolean));
    // Ohne Anmeldung nur lesen: Funktionen zum Anlegen/Ändern/Löschen ausblenden
    if (!req.iam?.access?.app && st[cfg.entity]) {
      st[cfg.entity] = { ...st[cfg.entity], attributes: { ...st[cfg.entity].attributes, supported_features: 0 } };
    }
    res.json(st);
  } catch (err) {
    fail(res, 502, err.message);
  }
});

app.get('/api/ha/family/events', requireView, async (req, res) => {
  const cfg = familyConfig();
  if (!cfg.entity) return fail(res, 404, 'Familienkalender ist noch nicht eingerichtet');
  const start = new Date(String(req.query.start || ''));
  const end = new Date(String(req.query.end || ''));
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start || end - start > 900 * 86400000) {
    return fail(res, 400, 'Ungültiger Zeitraum');
  }
  try {
    res.json(await ha.rawEvents(cfg.entity, start.toISOString(), end.toISOString()));
  } catch (err) {
    fail(res, 502, err.message);
  }
});

app.post('/api/ha/family/ws', requireView, async (req, res) => {
  const cfg = familyConfig();
  const msg = req.body?.msg;
  try {
    if (msg?.type === 'call_service') {
      if (!cfg.weather) throw new Error('Keine Wetter-Entität eingestellt');
      return res.json(await ha.weatherWs(msg, new Set(), cfg.weather));
    }
    if (!req.iam?.access?.app) return fail(res, 401, 'Zum Ändern von Terminen bitte in Leitstand anmelden');
    if (!cfg.entity) throw new Error('Familienkalender ist noch nicht eingerichtet');
    res.json(await ha.calendarWrite(msg, cfg.entity));
  } catch (err) {
    fail(res, 400, err.message);
  }
});

// Anmeldung, Sitzungen, Benutzer und Rechte: server/iam/ (Routen /api/auth/* und /api/iam/*)

// ---------- Bearbeiten (nur angemeldet) ----------

// Wertebereiche und erlaubte Werte der Design-Einstellungen (sonst 0–100 bzw. freier Text)
const RANGES = { iconScale: [60, 200], tint: [0, 40], tabBgDuration: [0, 4000], tabTileDuration: [0, 1500], weatherDays: [3, 5], minColumn: [200, 520], gap: [0, 48], radius: [0, 32], tileScale: [70, 150], uiScale: [70, 150], textOutline: [0, 2], clockScale: [60, 200], bgSaturation: [0, 200], bgRotate: [0, 1440] };
const ENUMS = {
  pageWidth: ['normal', 'wide', 'full'],
  columnsMode: ['tab', 'auto'],
  tileStyle: ['list', 'cards', 'icons'],
  tileAlign: ['free', 'rows', 'uniform'],
  hoverFx: ['none', 'lift', 'glow', 'zoom'],
  clockStyle: ['simple', 'flip', 'analog', 'both'],
  tabBgFx: ['none', 'fade', 'zoom'],
  tabTileFx: ['none', 'fade', 'slide', 'rise', 'zoom'],
  tabHoverFx: ['none', 'soft', 'color', 'underline', 'lift', 'glow'],
  accent: ['slate', 'sage', 'sand', 'rose', 'steel', 'lavender']
};
const DESIGN_KEYS = ['accent', 'tint', 'listDividers', 'tileAlign', 'equalGroups', 'iconScale', 'background', 'backgroundDim', 'backgroundBlur', 'glassBlur', 'cardOpacity', 'shadow', 'showClock',
  'pageWidth', 'columnsMode', 'minColumn', 'gap', 'tileStyle', 'radius', 'tileScale', 'showDescriptions', 'hoverFx',
  'uiScale', 'textOutline', 'clockStyle', 'clockSeconds', 'clockScale', 'showIp', 'bgSaturation', 'bgRotate',
  'tabBgFx', 'tabBgDuration', 'tabTileFx', 'tabTileDuration', 'tabHoverFx'];

function cleanSettings(b) {
  const values = {};
  for (const [k, def] of Object.entries(DEFAULT_SETTINGS)) {
    if (!(k in b) || typeof def === 'object') continue;
    if (typeof def === 'boolean') values[k] = !!b[k];
    else if (typeof def === 'number') values[k] = int(b[k], def, ...(RANGES[k] || [0, 100]));
    else if (ENUMS[k]) values[k] = ENUMS[k].includes(b[k]) ? b[k] : def;
    else values[k] = str(b[k], 300);
  }
  return values;
}

// ---------- Accounting-Log ----------
// Admins sehen alles, Mandanten-Admins nur Einträge ihrer Mandanten. Abholen per API-Schlüssel: ?since=<id> (aufsteigend).
function accountingView(req, res) {
  if (!req.iam) { fail(res, 401, 'Anmeldung erforderlich'); return null; }
  const a = req.iam.access || {};
  const admin = !!a.superuser || a.app === 'admin';
  const tenants = Object.entries(a.tenants || {}).filter(([, r]) => r === 'admin').map(([id]) => String(id));
  if (!admin && !tenants.length) { fail(res, 403, 'Keine Berechtigung'); return null; }
  const canSee = admin ? () => true : e => e.scopes.some(sc => { const m = /^(?:A:)?(?:s:\d+\/)?t:(\d+)$/.exec(sc); return m && tenants.includes(m[1]); });
  return { admin, canSee };
}
app.get('/api/accounting', (req, res) => {
  const v = accountingView(req, res);
  if (!v) return;
  const entries = accounting.list(req.query, v.canSee);
  res.json({ entries, admin: v.admin, actors: v.admin ? accounting.actors() : [...new Set(entries.map(e => e.actor))].sort(), retentionDays: accounting.getConfig().retentionDays });
});
app.get('/api/accounting/export.csv', (req, res) => {
  const v = accountingView(req, res);
  if (!v) return;
  const rows = accounting.list({ ...req.query, limit: 5000 }, v.canSee);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="leitstand-accounting-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(`\ufeff${accounting.csv(rows)}`);
});
app.get('/api/accounting/config', requireAdmin, (req, res) => res.json({ ...accounting.getConfig(), maxDays: accounting.MAX_DAYS }));
app.put('/api/accounting/config', requireAdmin, (req, res) => {
  try { res.json(accounting.putConfig(req.body || {})); } catch (err) { fail(res, err.status || 500, err.message); }
});
app.post('/api/accounting/test', requireAdmin, (req, res) => {
  try { accounting.test(req.body?.syslog); res.json({ ok: true }); } catch (err) { fail(res, err.status || 500, err.message); }
});

app.put('/api/settings', requireEditor, (req, res) => {
  const values = cleanSettings(req.body || {});
  if (values.searchUrl && !isHttpUrl(values.searchUrl)) return fail(res, 400, 'Such-URL muss mit http(s) beginnen');
  if (values.background && !isHttpUrl(values.background) && !values.background.startsWith('/backgrounds/')) {
    return fail(res, 400, 'Ungültiger Hintergrund');
  }
  saveSettings(db, values);
  res.json(getSettings(db));
});

// Design-Profile: benannte Sammlungen von Design-Einstellungen
app.put('/api/designprofiles', requireEditor, (req, res) => {
  const list = Array.isArray(req.body?.profiles) ? req.body.profiles.slice(0, 30) : [];
  const profiles = list.map(p => {
    const values = cleanSettings(p?.values || {});
    for (const k of Object.keys(values)) if (!DESIGN_KEYS.includes(k)) delete values[k];
    if (values.background && !isHttpUrl(values.background) && !values.background.startsWith('/backgrounds/')) delete values.background;
    return { name: str(p?.name, 40) || 'Profil', values };
  });
  saveSettings(db, { designProfiles: profiles });
  res.json(getSettings(db));
});

// Wetterseite: welche Home-Assistant-Entitäten verwendet werden
app.put('/api/weatherpage', requireEditor, (req, res) => {
  const b = req.body || {};
  const entities = {};
  for (const k of Object.keys(WEATHER_PAGE_DEFAULTS.entities)) {
    const v = str(b.entities?.[k], 120);
    if (v && !isEntityId(v)) return fail(res, 400, `Ungültige Entität: ${v}`);
    entities[k] = v;
  }
  const weatherEntity = str(b.weather_entity, 120);
  if (!/^weather\.[a-z0-9_]+$/.test(weatherEntity)) return fail(res, 400, 'Wetter-Entität muss mit „weather.“ beginnen');
  saveSettings(db, { weatherPage: { enabled: !!b.enabled, name: str(b.name, 60) || 'Garten', weather_entity: weatherEntity, entities } });
  weatherCache.clear();
  res.json(getSettings(db));
});

app.put('/api/familycalendar', requireEditor, (req, res) => {
  const entity = str(req.body?.entity, 120);
  if (entity && !/^calendar\.[a-z0-9_]+$/.test(entity)) return fail(res, 400, 'Kalender muss mit „calendar.“ beginnen');
  saveSettings(db, { familyCalendar: { entity } });
  res.json(getSettings(db));
});

// Prüfen, welche der eingetragenen Entitäten es in Home Assistant nicht gibt
app.post('/api/weatherpage/check', requireEditor, async (req, res) => {
  try {
    const b = req.body || {};
    const ids = [b.weather_entity, ...Object.values(b.entities || {})].filter(isEntityId);
    res.json({ missing: await ha.missing(ids), checked: ids.length });
  } catch (err) {
    fail(res, 400, err.message);
  }
});

app.post('/api/backgrounds', requireEditor, express.raw({ type: '*/*', limit: '300mb' }), (req, res) => {
  const original = str(req.headers['x-filename'], 120);
  const ext = path.extname(original).toLowerCase();
  if (!/^\.(jpe?g|png|webp|gif|avif|mp4|webm)$/.test(ext)) return fail(res, 400, 'Erlaubt: JPG, PNG, WebP, GIF, AVIF, MP4, WebM');
  if (!req.body?.length) return fail(res, 400, 'Leere Datei');
  const base = path.basename(original, ext).replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 60) || 'hintergrund';
  const name = `${base}-${crypto.randomBytes(3).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(BG_DIR, name), req.body);
  res.json({ path: `/backgrounds/${name}` });
});

app.delete('/api/backgrounds/:name', requireEditor, (req, res) => {
  const name = path.basename(req.params.name);
  const file = path.join(BG_DIR, name);
  if (fs.existsSync(file)) fs.unlinkSync(file);
  const settings = getSettings(db);
  if (settings.background === `/backgrounds/${name}`) saveSettings(db, { background: '' });
  res.json({ ok: true });
});

app.post('/api/icons', requireEditor, express.raw({ type: '*/*', limit: '10mb' }), (req, res) => {
  const rel = safeIconPath(decodeURIComponent(String(req.headers['x-filename'] || '')));
  if (!rel) return fail(res, 400, 'Erlaubt: PNG, JPG, SVG, WebP, GIF, ICO, AVIF');
  if (!req.body?.length) return fail(res, 400, 'Leere Datei');
  const target = path.join(ICON_DIR, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, req.body);
  res.json({ path: `/icons/${rel}` });
});

app.delete('/api/icons', requireEditor, (req, res) => {
  const rel = safeIconPath(req.query.path);
  if (!rel) return fail(res, 400, 'Ungültiger Pfad');
  const file = path.join(ICON_DIR, rel);
  if (fs.existsSync(file)) fs.unlinkSync(file);
  res.json({ ok: true });
});

// Home Assistant
app.get('/api/homeassistant', requireAdmin, (req, res) => res.json(ha.publicConfig()));

app.put('/api/homeassistant', requireAdmin, (req, res) => {
  try {
    res.json(ha.save(req.body || {}));
    calendarCache.clear();
  } catch (err) {
    fail(res, 400, err.message);
  }
});

app.post('/api/homeassistant/test', requireAdmin, async (req, res) => {
  try {
    res.json(await ha.test(req.body || {}));
  } catch (err) {
    fail(res, 400, err.message);
  }
});

app.get('/api/homeassistant/calendars', requireEditor, async (req, res) => {
  try {
    res.json(await ha.listCalendars());
  } catch (err) {
    fail(res, 400, err.message);
  }
});

// Tabs
// Hintergrund eines Tabs: leer (= global), hochgeladener Hintergrund oder http(s)-URL; null = ungültig
function tabBackground(b) {
  const v = str(b?.background, 1000);
  if (!v) return '';
  return isHttpUrl(v) || /^\/backgrounds\/[^/]+$/.test(v) ? v : null;
}

// Akzentfarbe eines Tabs: leer (= global), eine der Akzentfarben oder eigene Farbe #rrggbb
const tabAccent = b => {
  const v = str(b?.accent, 20);
  return ENUMS.accent.includes(v) || /^#[0-9a-f]{6}$/i.test(v) ? v : '';
};

const tabHover = b => (ENUMS.tabHoverFx.includes(b?.hover) ? b.hover : '');
// Link-Tab: http(s)-Adresse oder Pfad im Leitstand (/…); null = ungültig
const tabLink = b => {
  const v = str(b?.link, 1000);
  if (!v) return '';
  return /^https?:\/\/\S+$/i.test(v) || /^\/(?!\/)\S*$/.test(v) ? v : null;
};
const tabLinkTarget = b => (b?.linkTarget === 'same' ? 'same' : 'new');

app.post('/api/tabs', requireEditor, (req, res) => {
  const name = str(req.body?.name, 80);
  if (!name) return fail(res, 400, 'Name fehlt');
  const background = tabBackground(req.body);
  if (background === null) return fail(res, 400, 'Ungültiger Hintergrund');
  const link = tabLink(req.body);
  if (link === null) return fail(res, 400, 'Link muss mit http://, https:// oder / beginnen');
  const id = db.prepare('INSERT INTO tabs (name, sort, columns, background, accent, tint, hover, link, link_target) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(name, nextSort('tabs'), int(req.body?.columns, 4, 1, 8), background, tabAccent(req.body), int(req.body?.tint, -1, -1, 40), tabHover(req.body), link, tabLinkTarget(req.body)).lastInsertRowid;
  res.json({ id: Number(id) });
});

app.put('/api/tabs/:id', requireEditor, (req, res) => {
  const name = str(req.body?.name, 80);
  if (!name) return fail(res, 400, 'Name fehlt');
  const background = tabBackground(req.body);
  if (background === null) return fail(res, 400, 'Ungültiger Hintergrund');
  const link = tabLink(req.body);
  if (link === null) return fail(res, 400, 'Link muss mit http://, https:// oder / beginnen');
  db.prepare('UPDATE tabs SET name = ?, columns = ?, background = ?, accent = ?, tint = ?, hover = ?, link = ?, link_target = ? WHERE id = ?')
    .run(name, int(req.body?.columns, 4, 1, 8), background, tabAccent(req.body), int(req.body?.tint, -1, -1, 40), tabHover(req.body), link, tabLinkTarget(req.body), int(req.params.id, 0, 0, 1e9));
  res.json({ ok: true });
});

app.delete('/api/tabs/:id', requireEditor, (req, res) => {
  db.prepare('DELETE FROM tabs WHERE id = ?').run(int(req.params.id, 0, 0, 1e9));
  res.json({ ok: true });
});

// Gruppen
function groupValues(b) {
  const widget = WIDGETS.includes(b?.widget) ? b.widget : null;
  let widgetConfig = null;
  if (widget === 'calendar') {
    const cals = Array.isArray(b?.widgetConfig?.calendars) ? b.widgetConfig.calendars : [];
    widgetConfig = {
      days: [7, 14].includes(Number(b?.widgetConfig?.days)) ? Number(b.widgetConfig.days) : 7,
      calendars: cals
        .filter(c => /^calendar\.[\w]+$/.test(c?.entity))
        .slice(0, 20)
        .map(c => ({ entity: c.entity, name: str(c.name, 60) || c.entity, color: CAL_COLORS.test(c.color) ? c.color : '#8ea3c0' }))
    };
  }
  return {
    name: str(b?.name, 80),
    layout: widget ? 'row' : (b?.layout === 'row' ? 'row' : 'column'),
    columns: int(b?.columns, 4, 1, 8),
    widget,
    widget_config: widgetConfig ? JSON.stringify(widgetConfig) : null,
    tile_style: ['list', 'cards', 'icons'].includes(b?.tileStyle) ? b.tileStyle : '',
    mark_origin: b?.markOrigin ? 1 : 0
  };
}

app.post('/api/groups', requireEditor, (req, res) => {
  const v = groupValues(req.body);
  const tabId = int(req.body?.tabId, 0, 0, 1e9);
  if (!v.name) return fail(res, 400, 'Name fehlt');
  if (!db.prepare('SELECT id FROM tabs WHERE id = ?').get(tabId)) return fail(res, 400, 'Tab nicht gefunden');
  const id = db.prepare('INSERT INTO groups (tab_id, name, sort, layout, columns, widget, widget_config, tile_style, mark_origin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(tabId, v.name, nextSort('groups', 'tab_id', tabId), v.layout, v.columns, v.widget, v.widget_config, v.tile_style, v.mark_origin).lastInsertRowid;
  res.json({ id: Number(id) });
});

app.put('/api/groups/:id', requireEditor, (req, res) => {
  const v = groupValues(req.body);
  const id = int(req.params.id, 0, 0, 1e9);
  const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(id);
  if (!group) return fail(res, 404, 'Gruppe nicht gefunden');
  if (!v.name) return fail(res, 400, 'Name fehlt');
  let tabId = group.tab_id;
  let sort = group.sort;
  const wantedTab = int(req.body?.tabId, group.tab_id, 0, 1e9);
  if (wantedTab !== group.tab_id && db.prepare('SELECT id FROM tabs WHERE id = ?').get(wantedTab)) {
    tabId = wantedTab;
    sort = nextSort('groups', 'tab_id', wantedTab);
  }
  db.prepare('UPDATE groups SET name = ?, layout = ?, columns = ?, tab_id = ?, sort = ?, widget = ?, widget_config = ?, tile_style = ?, mark_origin = ? WHERE id = ?')
    .run(v.name, v.layout, v.columns, tabId, sort, v.widget, v.widget_config, v.tile_style, v.mark_origin, id);
  calendarCache.clear();
  res.json({ ok: true });
});

app.delete('/api/groups/:id', requireEditor, (req, res) => {
  db.prepare('DELETE FROM groups WHERE id = ?').run(int(req.params.id, 0, 0, 1e9));
  res.json({ ok: true });
});

// Kacheln
// admin = darf Integrationen samt Zugangsdaten setzen; Redakteure ändern nur Aussehen/Link/Sichtbarkeit
function tileValues(b, existing, admin = true) {
  const kind = KINDS.includes(b?.kind) ? b.kind : 'service';
  const v = {
    kind,
    name: str(b?.name, 120),
    description: str(b?.description, 300),
    url: str(b?.url, 1000),
    icon: str(b?.icon, 500),
    new_tab: b?.newTab === null || b?.newTab === undefined ? null : (b.newTab ? 1 : 0),
    monitor: MONITORS.includes(b?.monitor) ? b.monitor : 'none',
    monitor_url: str(b?.monitorUrl, 1000),
    insecure: b?.insecure ? 1 : 0,
    tool: kind === 'tool' && TOOLS.includes(b?.tool) ? b.tool : null,
    integration: kind === 'service' && integrations.has(b?.integration) ? b.integration : null,
    refresh: int(b?.refresh, 30, 5, 3600),
    config_enc: null,
    visible_groups: JSON.stringify([...new Set((Array.isArray(b?.visibleGroups) ? b.visibleGroups : []).map(Number).filter(Number.isInteger))].slice(0, 50)),
    links: '[]',
    show: '[]'
  };
  const links = (Array.isArray(b?.links) ? b.links : []).slice(0, 8).map(l => ({
    name: str(l?.name, 40), url: str(l?.url, 1000), icon: str(l?.icon, 500), monitor: !!l?.monitor
  })).filter(l => l.name || l.url);
  for (const l of links) {
    if (!l.name) throw new Error('Zusatzlink: Name fehlt');
    if (!isHttpUrl(l.url)) throw new Error(`Zusatzlink „${l.name}“: Link muss mit http:// oder https:// beginnen`);
  }
  if (kind === 'tool' && links.length) throw new Error('Tools haben keine Zusatzlinks');
  v.links = JSON.stringify(links);
  // angezeigte Werte: nur Schlüssel, die die Integration kennt (Redakteure dürfen das ändern)
  const metricKeys = new Set((integrations.get(b?.integration || existing?.integration)?.metrics || []).map(m => m.key));
  v.show = JSON.stringify((Array.isArray(b?.show) ? b.show : []).map(String).filter(k => metricKeys.has(k)).slice(0, 6));
  if (!v.name) throw new Error('Name fehlt');
  if (!isHttpUrl(v.url)) throw new Error('Link muss mit http:// oder https:// beginnen');
  if (v.monitor === 'http' && !isHttpUrl(v.monitor_url)) throw new Error('Prüf-URL muss mit http:// oder https:// beginnen');
  if (kind === 'tool' && !v.tool) throw new Error('Tool auswählen');

  if (!admin) {
    v.integration = existing?.integration ?? null;
    v.config_enc = existing?.config_enc ?? null;
    if (v.integration && v.kind !== 'service') throw new Error('Kachel mit Integration – Typ kann nur ein Admin ändern');
    return v;
  }
  if (v.integration) {
    const def = integrations.get(v.integration);
    const previous = existing?.integration === v.integration ? (decrypt(key, existing.config_enc) || {}) : {};
    const input = b?.config || {};
    const config = {};
    for (const field of def.fields || []) {
      let value = input[field.key];
      if (field.type === 'checkbox') value = !!value;
      else value = str(value, 4000);
      // Leeres Secret-Feld = bisherigen Wert behalten
      if (field.secret && !value && previous[field.key]) value = previous[field.key];
      if (field.required && !value) throw new Error(`${field.label}: Pflichtfeld`);
      if (field.type === 'url' && value && !isHttpUrl(value)) throw new Error(`${field.label}: muss mit http(s) beginnen`);
      config[field.key] = value;
    }
    v.config_enc = encrypt(key, config);
  }
  return v;
}

app.get('/api/tiles/:id', requireEditor, (req, res) => {
  const t = db.prepare('SELECT * FROM tiles WHERE id = ?').get(int(req.params.id, 0, 0, 1e9));
  if (!t) return fail(res, 404, 'Kachel nicht gefunden');
  const config = decrypt(key, t.config_enc) || {};
  const def = integrations.get(t.integration);
  const secretsSet = [];
  for (const field of def?.fields || []) {
    if (field.secret && config[field.key]) {
      secretsSet.push(field.key);
      config[field.key] = '';
    }
  }
  const legacy = decrypt(key, t.legacy_enc);
  const legacyKeys = legacy ? Object.keys(legacy).filter(k => k !== 'type') : [];
  res.json({
    ...publicTile(t),
    monitorUrl: t.monitor_url,
    insecure: !!t.insecure,
    refresh: t.refresh,
    config,
    secretsSet,
    legacy: legacy ? { type: legacy.type, keys: legacyKeys } : null
  });
});

const isAdminReq = req => !!req.iam?.access?.superuser || req.iam?.access?.app === 'admin';

app.post('/api/tiles', requireEditor, (req, res) => {
  const groupId = int(req.body?.groupId, 0, 0, 1e9);
  if (!db.prepare('SELECT id FROM groups WHERE id = ?').get(groupId)) return fail(res, 400, 'Gruppe nicht gefunden');
  try {
    const v = tileValues(req.body, null, isAdminReq(req));
    const id = db.prepare(`INSERT INTO tiles
      (group_id, kind, name, description, url, icon, new_tab, sort, monitor, monitor_url, insecure, tool, integration, refresh, config_enc, visible_groups, links, show)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(groupId, v.kind, v.name, v.description, v.url, v.icon, v.new_tab, nextSort('tiles', 'group_id', groupId),
        v.monitor, v.monitor_url, v.insecure, v.tool, v.integration, v.refresh, v.config_enc, v.visible_groups, v.links, v.show).lastInsertRowid;
    res.json({ id: Number(id) });
  } catch (err) {
    fail(res, 400, err.message);
  }
});

app.put('/api/tiles/:id', requireEditor, (req, res) => {
  const id = int(req.params.id, 0, 0, 1e9);
  const existing = db.prepare('SELECT * FROM tiles WHERE id = ?').get(id);
  if (!existing) return fail(res, 404, 'Kachel nicht gefunden');
  try {
    const v = tileValues(req.body, existing, isAdminReq(req));
    db.prepare(`UPDATE tiles SET kind = ?, name = ?, description = ?, url = ?, icon = ?, new_tab = ?, monitor = ?,
      monitor_url = ?, insecure = ?, tool = ?, integration = ?, refresh = ?, config_enc = ?, visible_groups = ?, links = ?, show = ? WHERE id = ?`)
      .run(v.kind, v.name, v.description, v.url, v.icon, v.new_tab, v.monitor, v.monitor_url, v.insecure,
        v.tool, v.integration, v.refresh, v.config_enc, v.visible_groups, v.links, v.show, id);
    invalidate(id);
    res.json({ ok: true });
  } catch (err) {
    fail(res, 400, err.message);
  }
});

app.delete('/api/tiles/:id', requireEditor, (req, res) => {
  const id = int(req.params.id, 0, 0, 1e9);
  db.prepare('DELETE FROM tiles WHERE id = ?').run(id);
  invalidate(id);
  res.json({ ok: true });
});

// Integration testen, ohne zu speichern
app.post('/api/integrations/test', requireAdmin, async (req, res) => {
  try {
    const existing = req.body?.id ? db.prepare('SELECT * FROM tiles WHERE id = ?').get(int(req.body.id, 0, 0, 1e9)) : null;
    const v = tileValues({ ...req.body, kind: 'service' }, existing);
    if (!v.integration) return fail(res, 400, 'Keine Integration gewählt');
    const testId = `test-${crypto.randomUUID()}`;
    const result = await runIntegration({ ...v, id: testId, refresh: 5 });
    dataCache.delete(testId);
    res.json(result);
  } catch (err) {
    fail(res, 400, err.message);
  }
});

// Gemerkte GetHomepage-Widgets nachträglich in Integrationen umwandeln
app.post('/api/import/convert', requireEditor, (req, res) => {
  const report = convertLegacy(db, key, integrations);
  dataCache.clear();
  res.json(report);
});

// Reihenfolge per Drag & Drop
app.post('/api/reorder', requireEditor, (req, res) => {
  const { kind, parentId, ids } = req.body || {};
  if (!Array.isArray(ids)) return fail(res, 400, 'ids fehlen');
  const list = ids.map(x => int(x, 0, 0, 1e9));
  const parent = int(parentId, 0, 0, 1e9);
  transaction(db, () => {
    if (kind === 'tabs') {
      const stmt = db.prepare('UPDATE tabs SET sort = ? WHERE id = ?');
      list.forEach((id, i) => stmt.run(i, id));
    } else if (kind === 'groups') {
      const stmt = db.prepare('UPDATE groups SET sort = ?, tab_id = ? WHERE id = ?');
      list.forEach((id, i) => stmt.run(i, parent, id));
    } else if (kind === 'tiles') {
      const stmt = db.prepare('UPDATE tiles SET sort = ?, group_id = ? WHERE id = ?');
      list.forEach((id, i) => stmt.run(i, parent, id));
    }
  });
  res.json({ ok: true });
});

// Import aus GetHomepage
app.post('/api/import', requireEditor, (req, res) => {
  try {
    const report = importHomepage(db, key, req.body || {}, { replace: !!req.body?.replace });
    report.conversion = convertLegacy(db, key, integrations);
    statusCache.clear();
    dataCache.clear();
    res.json(report);
  } catch (err) {
    fail(res, 400, err.message);
  }
});

// ---------- Netzwerk-Tools ----------

// MAC-Adressen (auch ganze ARP-/MAC-Tabellen), OUI-Präfix oder Herstellername auflösen
app.post('/api/tools/mac', requireView, (req, res) => {
  const q = String(req.body?.q ?? '').slice(0, 200000);
  const status = oui.status();
  const macs = extractMacs(q);
  if (macs.length) {
    return res.json({ mode: 'macs', status, items: macs.map(m => ({ ...oui.describe(m.hex), count: m.count })) });
  }
  const prefix = parsePrefix(q);
  if (prefix) return res.json({ mode: 'prefix', status, items: [oui.describe(prefix)] });
  const text = q.trim();
  if (text.length >= 2) return res.json({ mode: 'vendor', status, ...oui.search(text.slice(0, 100)) });
  res.json({ mode: 'empty', status, items: [] });
});

app.get('/api/tools/oui', requireView, (req, res) => res.json(oui.status()));

app.post('/api/tools/oui/update', requireAdmin, async (req, res) => {
  try {
    res.json(await oui.update());
  } catch (err) {
    fail(res, 502, err.message);
  }
});

// ---------- Netzplan (IPAM): eigenständiges Modul, nur angemeldet (auch lesend) ----------

app.use('/api/ipam', iam.requireIpam, ipam.router);
// DNS-Installation vom Proxmox-Host: Dateien und Eintragen nur mit zeitlich begrenztem Code aus dem Netzplan
app.use('/dns-install', ipam.install);

// ---------- Oberfläche ----------

app.use('/vendor/sortable.min.js', (req, res) => res.sendFile(path.join(root, 'node_modules/sortablejs/Sortable.min.js')));
// Oberflächen-Dateien immer neu prüfen lassen (ETag), damit nach einem Update keine alten Skripte laufen
// Oberfläche (JS/CSS/HTML) komprimiert ausliefern – einmal je Datei komprimiert und im Speicher gehalten
const staticCache = new Map();
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const ae = String(req.headers['accept-encoding'] || '');
  const enc = /\bbr\b/.test(ae) ? 'br' : /\bgzip\b/.test(ae) ? 'gzip' : null;
  const rel = req.path === '/' ? '/index.html' : req.path;
  const ext = path.extname(rel).toLowerCase();
  const TYPES = { '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.md': 'text/markdown; charset=utf-8' };
  if (!enc || !TYPES[ext]) return next();
  const file = path.join(root, 'public', path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(path.join(root, 'public') + path.sep)) return next();
  let st;
  try { st = fs.statSync(file); } catch { return next(); }
  if (!st.isFile() || st.size < 1024) return next();
  const key = `${file}|${enc}`;
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}-${enc}"`;
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('ETag', etag);
  res.setHeader('Vary', 'Accept-Encoding');
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  const hit = staticCache.get(key);
  const send = buf => { res.setHeader('Content-Type', TYPES[ext]); res.setHeader('Content-Encoding', enc); res.setHeader('Content-Length', String(buf.length)); res.end(req.method === 'HEAD' ? undefined : buf); };
  if (hit && hit.etag === etag) return send(hit.buf);
  fs.readFile(file, (err, raw) => {
    if (err) return next();
    const done = (e, out) => { if (e) return next(); staticCache.set(key, { etag, buf: out }); send(out); };
    if (enc === 'br') zlib.brotliCompress(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }, done);
    else zlib.gzip(raw, { level: 9 }, done);
  });
});
app.use(express.static(path.join(root, 'public'), { setHeaders: res => res.setHeader('Cache-Control', 'no-cache') }));

app.listen(PORT, () => {
  console.log(`Leitstand läuft auf Port ${PORT} (${integrations.size} Integrationen geladen)`);
});
