// Portainer – benötigt einen Access Token (Benutzer → My account → Access tokens).
export default {
  id: 'portainer',
  name: 'Portainer',
  description: 'Laufende und gestoppte Container einer Umgebung.',
  fields: [
    { key: 'url', label: 'Portainer-URL', type: 'url', placeholder: 'https://192.168.1.20:9443', help: 'Leer = Link der Kachel' },
    { key: 'apiKey', label: 'Access Token', type: 'password', secret: true, required: true },
    { key: 'env', label: 'Umgebungs-ID', type: 'number', placeholder: '1', help: 'Steht in der Portainer-URL, meist 1 oder 2' },
    { key: 'insecure', label: 'Zertifikat nicht prüfen', type: 'checkbox' }
  ],
  async fetch(cfg, { requestJson, joinUrl, format, baseUrl }) {
    const env = Number(cfg.env) || 1;
    const containers = await requestJson(joinUrl(baseUrl(cfg), `/api/endpoints/${env}/docker/containers/json?all=1`), {
      headers: { 'X-API-Key': cfg.apiKey },
      insecure: !!cfg.insecure
    });
    const running = containers.filter(c => c.State === 'running').length;
    const stopped = containers.filter(c => c.State === 'exited').length;
    return {
      values: [
        { label: 'Laufend', value: format.number(running) },
        { label: 'Gestoppt', value: format.number(stopped) },
        { label: 'Gesamt', value: format.number(containers.length) }
      ]
    };
  }
};
