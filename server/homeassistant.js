import WebSocket from 'ws';
import { requestJson, joinUrl } from './http.js';
import { getSecret, setSecret } from './db.js';
import { encrypt, decrypt } from './security.js';

// Verbindung zu Home Assistant (URL + Long-Lived Access Token), verschlüsselt gespeichert.
// REST für Kalender und Zustände, WebSocket für Statistik und Wettervorhersage.

const STAT_PERIODS = ['5minute', 'hour', 'day', 'week', 'month'];
const STAT_TYPES = ['mean', 'min', 'max', 'change', 'sum', 'state'];
const FORECAST_TYPES = ['daily', 'hourly', 'twice_daily'];
const ENTITY = /^[a-z_]+\.[a-z0-9_]+$/;

export function createHomeAssistant(db, key) {
  const load = () => decrypt(key, getSecret(db, 'homeassistant')) || { url: '', token: '', insecure: false };
  const cache = new Map();

  async function cached(id, ttl, producer) {
    const hit = cache.get(id);
    if (hit && Date.now() - hit.at < ttl) return hit.value;
    const value = await producer();
    cache.set(id, { at: Date.now(), value });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return value;
  }

  function publicConfig() {
    const c = load();
    return { url: c.url, insecure: !!c.insecure, tokenSet: !!c.token };
  }

  const isConfigured = () => {
    const c = load();
    return !!(c.url && c.token);
  };

  function save({ url, token, insecure }) {
    const current = load();
    const next = {
      url: String(url || '').trim().replace(/\/+$/, ''),
      token: token ? String(token).trim() : current.token,
      insecure: !!insecure
    };
    if (next.url && !/^https?:\/\//i.test(next.url)) throw new Error('URL muss mit http:// oder https:// beginnen');
    setSecret(db, 'homeassistant', encrypt(key, next));
    cache.clear();
    closeSocket();
    return publicConfig();
  }

  async function call(path, override) {
    const c = override || load();
    if (!c.url || !c.token) throw new Error('Home Assistant ist noch nicht verbunden');
    return requestJson(joinUrl(c.url, path), {
      headers: { Authorization: `Bearer ${c.token}` },
      insecure: !!c.insecure,
      timeout: 10000,
      maxBytes: 20_000_000
    });
  }

  // ---------- WebSocket (eine dauerhafte Verbindung, bei Bedarf neu aufgebaut) ----------

  let socket = null;
  let ready = null;
  let nextId = 1;
  const pending = new Map();

  function closeSocket() {
    if (socket) socket.terminate();
    socket = null;
    ready = null;
  }

  function connect() {
    if (ready) return ready;
    const c = load();
    if (!c.url || !c.token) return Promise.reject(new Error('Home Assistant ist noch nicht verbunden'));
    ready = new Promise((resolve, reject) => {
      const sock = new WebSocket(`${c.url.replace(/^http/i, 'ws')}/api/websocket`, { rejectUnauthorized: !c.insecure, handshakeTimeout: 10000 });
      const timer = setTimeout(() => { sock.terminate(); reject(new Error('Home Assistant antwortet nicht')); }, 12000);
      sock.on('message', raw => {
        let m;
        try { m = JSON.parse(raw); } catch { return; }
        if (m.type === 'auth_required') sock.send(JSON.stringify({ type: 'auth', access_token: c.token }));
        else if (m.type === 'auth_ok') { clearTimeout(timer); socket = sock; resolve(sock); }
        else if (m.type === 'auth_invalid') { clearTimeout(timer); reject(new Error('Token ungültig')); sock.close(); }
        else if (m.type === 'result' && pending.has(m.id)) {
          const p = pending.get(m.id);
          pending.delete(m.id);
          if (m.success) p.resolve(m.result);
          else p.reject(new Error(m.error?.message || 'Fehler von Home Assistant'));
        }
      });
      sock.on('close', () => {
        if (socket === sock) { socket = null; ready = null; }
        for (const p of pending.values()) p.reject(new Error('Verbindung zu Home Assistant getrennt'));
        pending.clear();
      });
      sock.on('error', err => { clearTimeout(timer); reject(new Error(err.code === 'ECONNREFUSED' ? 'Verbindung abgelehnt' : err.message)); });
    });
    ready.catch(() => { ready = null; });
    return ready;
  }

  async function ws(msg) {
    const sock = await connect();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('Zeitüberschreitung')); }, 20000);
      pending.set(id, {
        resolve: v => { clearTimeout(timer); resolve(v); },
        reject: e => { clearTimeout(timer); reject(e); }
      });
      sock.send(JSON.stringify({ ...msg, id }));
    });
  }

  // ---------- Kalender ----------

  async function listCalendars(override) {
    const list = await call('/api/calendars', override);
    return list.map(c => ({ entity: c.entity_id, name: c.name || c.entity_id }))
      .sort((a, b) => a.name.localeCompare(b.name, 'de'));
  }

  async function events(entity, startIso, endIso) {
    if (!/^calendar\.[\w]+$/.test(entity)) throw new Error('Ungültiger Kalender');
    const list = await call(`/api/calendars/${entity}?start=${encodeURIComponent(startIso)}&end=${encodeURIComponent(endIso)}`);
    return list.map(e => ({
      title: e.summary || '(ohne Titel)',
      location: e.location || '',
      allDay: !!e.start?.date && !e.start?.dateTime,
      start: e.start?.dateTime || e.start?.date,
      end: e.end?.dateTime || e.end?.date
    }));
  }

  // Termine unverändert (für den Familienkalender, der das HA-Format selbst auswertet)
  async function rawEvents(entity, startIso, endIso) {
    if (!/^calendar\.[a-z0-9_]+$/.test(entity)) throw new Error('Ungültiger Kalender');
    const id = `ev|${entity}|${startIso.slice(0, 16)}|${endIso.slice(0, 16)}`;
    return cached(id, 60_000, () => call(`/api/calendars/${entity}?start=${encodeURIComponent(startIso)}&end=${encodeURIComponent(endIso)}`));
  }

  // Termin anlegen, ändern, löschen – nur bekannte Felder werden weitergegeben
  const EVENT_KEYS = ['summary', 'dtstart', 'dtend', 'rrule', 'description', 'location'];
  async function calendarWrite(msg, entity) {
    if (!['calendar/event/create', 'calendar/event/update', 'calendar/event/delete'].includes(msg?.type)) throw new Error('Aufruf nicht erlaubt');
    if (msg.entity_id !== entity) throw new Error('Kalender nicht freigegeben');
    const clean = { type: msg.type, entity_id: entity };
    if (msg.type !== 'calendar/event/create') {
      if (typeof msg.uid !== 'string' || !msg.uid) throw new Error('Termin fehlt');
      clean.uid = msg.uid;
      if (typeof msg.recurrence_id === 'string') clean.recurrence_id = msg.recurrence_id;
      if (msg.recurrence_range === 'THISANDFUTURE') clean.recurrence_range = 'THISANDFUTURE';
    }
    if (msg.type !== 'calendar/event/delete') {
      const ev = msg.event || {};
      clean.event = Object.fromEntries(EVENT_KEYS.filter(k => typeof ev[k] === 'string' && ev[k] !== '').map(k => [k, ev[k].slice(0, 4000)]));
      if (!clean.event.summary || !clean.event.dtstart || !clean.event.dtend) throw new Error('Titel, Beginn und Ende sind nötig');
    }
    const result = await ws(clean);
    // gespeicherte Termine verwerfen, damit die Änderung sofort sichtbar ist
    for (const k of [...cache.keys()]) if (k.startsWith(`ev|${entity}|`)) cache.delete(k);
    return result;
  }

  // Test mit noch nicht gespeicherten Eingaben (leeres Token = gespeichertes verwenden)
  async function test({ url, token, insecure }) {
    const current = load();
    const config = {
      url: String(url || '').trim().replace(/\/+$/, ''),
      token: token ? String(token).trim() : current.token,
      insecure: !!insecure
    };
    const calendars = await listCalendars(config);
    return { calendars: calendars.length };
  }

  // ---------- Zustände und Wetterseite ----------

  // Alle Zustände einmal holen und kurz merken; herausgegeben wird nur, was freigegeben ist
  const allStates = () => cached('states', 20_000, async () => {
    const list = await call('/api/states');
    return Object.fromEntries(list.map(s => [s.entity_id, s]));
  });

  async function states(ids) {
    const all = await allStates();
    return Object.fromEntries(ids.filter(id => all[id]).map(id => [id, all[id]]));
  }

  async function missing(ids) {
    const all = await allStates();
    return ids.filter(id => !all[id]);
  }

  // Nur die Aufrufe, die die Wetterseite braucht – und nur für freigegebene Entitäten
  async function weatherWs(msg, allowed, weatherEntity) {
    if (msg?.type === 'recorder/statistics_during_period') {
      const ids = Array.isArray(msg.statistic_ids) ? msg.statistic_ids : [];
      if (!ids.length || ids.some(id => !allowed.has(id))) throw new Error('Statistik nicht freigegeben');
      if (!STAT_PERIODS.includes(msg.period)) throw new Error('Ungültiger Zeitraum');
      const types = (Array.isArray(msg.types) ? msg.types : []).filter(t => STAT_TYPES.includes(t));
      const start = new Date(msg.start_time);
      if (Number.isNaN(start.getTime())) throw new Error('Ungültige Startzeit');
      const clean = { type: msg.type, start_time: start.toISOString(), statistic_ids: ids, period: msg.period, types };
      // Startzeit auf die Minute runden, damit mehrere Browser denselben Zwischenspeicher treffen
      const keyId = JSON.stringify({ ...clean, start_time: Math.floor(start.getTime() / 60000) });
      return cached(keyId, msg.period === '5minute' ? 60_000 : 5 * 60_000, () => ws(clean));
    }
    if (msg?.type === 'call_service' && msg.domain === 'weather' && msg.service === 'get_forecasts') {
      const type = msg.service_data?.type;
      if (msg.target?.entity_id !== weatherEntity || !FORECAST_TYPES.includes(type)) throw new Error('Vorhersage nicht freigegeben');
      const clean = { type: 'call_service', domain: 'weather', service: 'get_forecasts', service_data: { type }, target: { entity_id: weatherEntity }, return_response: true };
      return cached(`fc|${weatherEntity}|${type}`, 10 * 60_000, () => ws(clean));
    }
    throw new Error('Aufruf nicht erlaubt');
  }

  return { publicConfig, isConfigured, save, listCalendars, events, rawEvents, calendarWrite, test, states, missing, weatherWs };
}

export function isEntityId(v) {
  return typeof v === 'string' && ENTITY.test(v);
}
