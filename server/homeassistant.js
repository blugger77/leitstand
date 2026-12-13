import { requestJson, joinUrl } from './http.js';
import { getSecret, setSecret } from './db.js';
import { encrypt, decrypt } from './security.js';

// Verbindung zu Home Assistant (URL + Long-Lived Access Token), verschlüsselt gespeichert.

export function createHomeAssistant(db, key) {
  const load = () => decrypt(key, getSecret(db, 'homeassistant')) || { url: '', token: '', insecure: false };

  function publicConfig() {
    const c = load();
    return { url: c.url, insecure: !!c.insecure, tokenSet: !!c.token };
  }

  function save({ url, token, insecure }) {
    const current = load();
    const next = {
      url: String(url || '').trim().replace(/\/+$/, ''),
      token: token ? String(token).trim() : current.token,
      insecure: !!insecure
    };
    if (next.url && !/^https?:\/\//i.test(next.url)) throw new Error('URL muss mit http:// oder https:// beginnen');
    setSecret(db, 'homeassistant', encrypt(key, next));
    return publicConfig();
  }

  async function call(path, override) {
    const c = override || load();
    if (!c.url || !c.token) throw new Error('Home Assistant ist noch nicht verbunden');
    return requestJson(joinUrl(c.url, path), {
      headers: { Authorization: `Bearer ${c.token}` },
      insecure: !!c.insecure,
      timeout: 10000
    });
  }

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

  return { publicConfig, save, listCalendars, events, test };
}
