// Paperless-ngx – Anmeldung per API-Token (Profil → API-Auth-Token) oder Benutzer + Passwort.
export default {
  id: 'paperless',
  name: 'Paperless-ngx',
  description: 'Anzahl Dokumente und Posteingang.',
  fields: [
    { key: 'url', label: 'Paperless-URL', type: 'url', placeholder: 'http://192.168.1.40:8000', help: 'Leer = Link der Kachel' },
    { key: 'username', label: 'Benutzer', type: 'text', help: 'Entweder Benutzer + Passwort oder API-Token' },
    { key: 'password', label: 'Passwort', type: 'password', secret: true },
    { key: 'token', label: 'API-Token', type: 'password', secret: true },
    { key: 'insecure', label: 'Zertifikat nicht prüfen', type: 'checkbox' }
  ],
  async fetch(cfg, { requestJson, joinUrl, format, baseUrl }) {
    let authorization;
    if (cfg.token) authorization = `Token ${cfg.token}`;
    else if (cfg.username && cfg.password) authorization = `Basic ${Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64')}`;
    else throw new Error('Benutzer + Passwort oder API-Token angeben');

    const s = await requestJson(joinUrl(baseUrl(cfg), '/api/statistics/'), {
      headers: { Authorization: authorization },
      insecure: !!cfg.insecure
    });
    return {
      values: [
        { label: 'Dokumente', value: format.number(s.documents_total) },
        { label: 'Posteingang', value: format.number(s.documents_inbox) }
      ]
    };
  }
};
