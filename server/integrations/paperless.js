// Paperless-ngx – API-Token unter Profil → API-Auth-Token.
export default {
  id: 'paperless',
  name: 'Paperless-ngx',
  description: 'Anzahl Dokumente und Posteingang.',
  fields: [
    { key: 'url', label: 'Paperless-URL', type: 'url', placeholder: 'http://192.168.1.40:8000', help: 'Leer = Link der Kachel' },
    { key: 'token', label: 'API-Token', type: 'password', secret: true, required: true },
    { key: 'insecure', label: 'Zertifikat nicht prüfen', type: 'checkbox' }
  ],
  async fetch(cfg, { requestJson, joinUrl, format, baseUrl }) {
    const s = await requestJson(joinUrl(baseUrl(cfg), '/api/statistics/'), {
      headers: { Authorization: `Token ${cfg.token}` },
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
