// Home Assistant als Quelle für das Geräte-Monitoring: Geräte aus der Geräteverwaltung von HA mit ihren Entitäten.
// Nur lesen: ein langlebiger Zugangs-Token eines eigenen HA-Benutzers (ohne Administrator-Rechte genügt).
// Welche HA-Geräte überwacht werden und wie ihre Entitäten in den Gesundheitszustand eingehen,
// legen die Zuordnungen je Geräteart an der Quelle fest (Monitoring › Geräte › Quellen …) – nicht hier.
// Liefert keine Adressen für den Abgleich (keine Quellen), nur Geräte (devices()).
import WebSocket from 'ws';

export const NAME = 'Home Assistant';
export const DESCRIPTION = 'Home Assistant: Geräte (z. B. Shelly, Saugroboter) für das Geräte-Monitoring';
export const SOURCES = {};
export const FIELDS = [
  { key: 'url', label: 'Home-Assistant-Adresse', placeholder: 'http://192.168.1.10:8123', required: true },
  { key: 'token', label: 'Langlebiger Zugangs-Token', secret: true },
  { key: 'insecure', label: 'Zertifikat nicht prüfen (selbst signiert)', type: 'checkbox' }
];
export const HINT = 'Home Assistant: eigenen Benutzer „leitstand“ anlegen (ohne Administrator-Rechte, nur lokal anmelden), damit anmelden und unter Profil › Sicherheit einen langlebigen Zugangs-Token erstellen. Der Leitstand liest nur: Geräte, Entitäten und Zustände – er schaltet nichts.';

export function validate(cfg) {
  if (!cfg.token) return 'Zugangs-Token angeben';
  if (!/^https?:\/\/[^\s/]+/i.test(String(cfg.url || ''))) return 'Adresse mit http:// oder https:// angeben';
  return '';
}

const clean = v => String(v ?? '').trim().slice(0, 120);
const ipOfUrl = u => { const m = /^https?:\/\/\[?([0-9a-f.:]+)\]?(?::\d+)?(?:\/|$)/i.exec(String(u || '')); return m && (/^\d+\.\d+\.\d+\.\d+$/.test(m[1]) || m[1].includes(':')) ? m[1] : ''; };
const macOf = v => { const hex = String(v || '').replace(/[^0-9a-f]/gi, ''); return hex.length === 12 ? hex.toLowerCase().match(/../g).join(':') : ''; };

// Ein Durchgang über die WebSocket-API: anmelden, Geräte, Entitäten, Bereiche und Zustände holen, schließen
function fetchAll(cfg) {
  const url = `${String(cfg.url).replace(/\/+$/, '').replace(/^http/i, 'ws')}/api/websocket`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { rejectUnauthorized: !cfg.insecure, handshakeTimeout: 10000, maxPayload: 64 * 1024 * 1024 });
    const want = { 1: 'config/device_registry/list', 2: 'config/entity_registry/list', 3: 'config/area_registry/list', 4: 'get_states' };
    const got = {};
    let done = false;
    const finish = (err, val) => { if (done) return; done = true; clearTimeout(timer); try { ws.close(); } catch { /* egal */ } if (err) reject(err); else resolve(val); };
    const timer = setTimeout(() => finish(new Error('Zeitüberschreitung')), 30000);
    ws.on('error', err => finish(new Error(/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT/.test(err.message) ? 'Home Assistant nicht erreichbar' : /certificate|self.signed/i.test(err.message) ? 'Zertifikat ungültig – ggf. „Zertifikat nicht prüfen“ einschalten' : err.message)));
    ws.on('close', () => finish(new Error('Verbindung beendet')));
    ws.on('message', raw => {
      let m; try { m = JSON.parse(String(raw)); } catch { return; }
      if (m.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: cfg.token }));
      else if (m.type === 'auth_invalid') finish(new Error('Token abgelehnt – Zugangs-Token prüfen'));
      else if (m.type === 'auth_ok') for (const [id, type] of Object.entries(want)) ws.send(JSON.stringify({ id: Number(id), type }));
      else if (m.type === 'result' && want[m.id]) {
        if (!m.success) return finish(new Error(m.error?.code === 'unauthorized' ? 'Keine Rechte für die Geräteverwaltung – Benutzer braucht ggf. Administrator-Rechte' : `HA: ${m.error?.message || 'Fehler'}`));
        got[m.id] = m.result;
        if (Object.keys(want).every(k => got[k])) finish(null, { devices: got[1], entities: got[2], areas: got[3], states: got[4] });
      }
    });
  });
}

export function createClient(cfg) {
  if (!cfg?.url) throw new Error('URL fehlt');
  return {
    // Rohdaten je HA-Gerät: Stammdaten plus seine Entitäten (Zustand, Geräteklasse, Einheit). Welche Geräte zählen
    // und was daraus folgt, entscheidet das Monitoring mit den Zuordnungen je Geräteart.
    async devices() {
      const r = await fetchAll(cfg);
      const areas = new Map((r.areas || []).map(a => [a.area_id, a.name]));
      const states = new Map((r.states || []).map(s => [s.entity_id, s]));
      const byDev = new Map();
      for (const e of r.entities || []) {
        if (!e.device_id || e.disabled_by) continue;
        const st = states.get(e.entity_id);
        const at = st?.attributes || {};
        (byDev.get(e.device_id) || byDev.set(e.device_id, []).get(e.device_id)).push({
          id: e.entity_id, domain: e.entity_id.split('.')[0], state: st ? String(st.state) : 'unavailable',
          dc: String(at.device_class || e.device_class || e.original_device_class || ''), unit: String(at.unit_of_measurement || ''),
          name: clean(at.friendly_name || e.name || e.original_name || e.entity_id), cat: e.entity_category || '',
          latest: at.latest_version ? clean(at.latest_version) : '', installed: at.installed_version ? clean(at.installed_version) : ''
        });
      }
      const items = [];
      for (const d of r.devices || []) {
        if (d.disabled_by || d.entry_type === 'service') continue;
        const ents = byDev.get(d.id) || [];
        if (!ents.length) continue;
        const mac = macOf((d.connections || []).find(c => c[0] === 'mac')?.[1]);
        items.push({
          key: d.id, mac, name: clean(d.name_by_user || d.name || d.id), kind: 'iot', vendor: clean(d.manufacturer), model: clean(d.model), serial: clean(d.serial_number),
          ip: ipOfUrl(d.configuration_url), firmware: clean(d.sw_version), update: '', online: null, state: null, uptime: null, cpu: null, mem: null, temp: null,
          clients: null, ports: [], lldp: [], parent: d.via_device_id || '', parent_port: null,
          area: areas.get(d.area_id) || '', integration: clean((d.identifiers || [])[0]?.[0] || ''), entities: ents.slice(0, 150)
        });
      }
      return { items, note: `${items.length} Geräte in Home Assistant` };
    }
  };
}
