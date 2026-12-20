// Paperless-ngx – Anmeldung per API-Token (Profil → API-Auth-Token) oder Benutzer + Passwort.
// Reihenfolge: Token → Basic-Auth → Token über /api/token/ holen (klappt auch, wenn Basic-Auth
// am Proxy verloren geht). Ist bei Benutzer+Passwort die Zwei-Faktor-Anmeldung aktiv, geht nur der Token.

const clean = v => String(v || '').trim();
const detailOf = res => {
  try { const j = JSON.parse(res.text); return j.detail || j.non_field_errors?.join(' ') || ''; } catch { return ''; }
};

export default {
  id: 'paperless',
  name: 'Paperless-ngx',
  description: 'Anzahl Dokumente und Posteingang. Am zuverlässigsten mit API-Token (Paperless: Profil → API-Auth-Token).',
  // Werte, die die Kachel zeigen kann (Auswahl im Kachel-Dialog; Schlüssel wie bei GetHomepage „fields“)
  metrics: [
    { key: 'total', label: 'Dokumente' },
    { key: 'inbox', label: 'Posteingang' }
  ],
  // Einrichtung auf dem Zielsystem (Doku im Kachel-Dialog und unter „Integrationen einrichten“)
  setup: {
    where: 'Paperless-ngx',
    steps: [
      'Oben rechts auf den Benutzer → „Mein Profil“ → bei **API-Auth-Token** einen Token erzeugen bzw. kopieren.',
      'In Leitstand nur den Token eintragen (ohne „Token “ davor) – Benutzer und Passwort können dann leer bleiben.',
      'Alternativ Benutzer + Passwort – geht nicht, wenn für den Benutzer die Zwei-Faktor-Anmeldung aktiv ist.'
    ],
    notes: ['Die Statistik zählt nur Dokumente, die dieser Benutzer sehen darf.', 'Liegt ein Login-Proxy (z. B. Authentik) davor, die interne Adresse von Paperless verwenden.']
  },
  fields: [
    { key: 'url', label: 'Paperless-URL', type: 'url', placeholder: 'http://192.168.1.40:8000', help: 'Leer = Link der Kachel. Bei Unterpfad mit angeben, z. B. https://host/paperless' },
    { key: 'username', label: 'Benutzer', type: 'text', help: 'Entweder Benutzer + Passwort oder API-Token' },
    { key: 'password', label: 'Passwort', type: 'password', secret: true },
    { key: 'token', label: 'API-Token', type: 'password', secret: true, help: 'Nur der Token selbst, ohne „Token “ davor' },
    { key: 'insecure', label: 'Zertifikat nicht prüfen', type: 'checkbox' }
  ],
  async fetch(cfg, { request, joinUrl, format, baseUrl }) {
    // Seitenpfade der Oberfläche (z. B. /dashboard aus dem Kachel-Link) abschneiden
    const base = baseUrl(cfg).replace(/\/+$/, '').replace(/\/(api|dashboard|documents|login|accounts)(\/.*)?$/, '');
    const token = clean(cfg.token).replace(/^token\s+/i, '');
    const user = clean(cfg.username);
    const pass = String(cfg.password || '');
    if (!token && !(user && pass)) throw new Error('Benutzer + Passwort oder API-Token angeben');
    const insecure = !!cfg.insecure;
    const url = joinUrl(base, '/api/statistics/');
    const tried = [];

    const attempt = async (label, authorization) => {
      const res = await request(url, { headers: { Authorization: authorization, Accept: 'application/json' }, insecure });
      if (res.status >= 300 && res.status < 400) {
        throw new Error(`Weiterleitung nach ${res.headers.location || '?'} – liegt ein Login-Proxy (z. B. Authentik) davor? Interne Adresse verwenden`);
      }
      if (res.status === 401 || res.status === 403) { tried.push(`${label}: ${detailOf(res) || `HTTP ${res.status}`}`); return null; }
      if (res.status === 404) throw new Error(`${url} nicht gefunden – URL prüfen`);
      if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
      const ct = String(res.headers['content-type'] || '');
      if (!ct.includes('json')) throw new Error('Antwort ist keine API-Antwort (HTML?) – URL prüfen');
      return res.json();
    };

    let s = null;
    if (token) s = await attempt('Token', `Token ${token}`);
    if (!s && user && pass) {
      s = await attempt('Benutzer/Passwort', `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`);
      if (!s) {
        // Token mit Benutzer + Passwort anfordern
        const res = await request(joinUrl(base, '/api/token/'), {
          method: 'POST', insecure,
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: { username: user, password: pass }
        });
        const got = res.status < 300 ? (() => { try { return JSON.parse(res.text).token; } catch { return ''; } })() : '';
        if (got) s = await attempt('Token (angefordert)', `Token ${got}`);
        else tried.push(`Token anfordern: ${detailOf(res) || `HTTP ${res.status}`}`);
      }
    }
    if (!s) throw new Error(`Zugriff verweigert – ${tried.join(' · ')}`);
    return {
      values: [
        { key: 'total', label: 'Dokumente', value: format.number(s.documents_total) },
        { key: 'inbox', label: 'Posteingang', value: format.number(s.documents_inbox) }
      ]
    };
  }
};
