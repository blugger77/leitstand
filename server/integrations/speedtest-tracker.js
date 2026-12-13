// Speedtest Tracker (alexjustesen/speedtest-tracker) – misst regelmäßig die Internet-Geschwindigkeit.
// Mit API-Token wird die aktuelle API (v1) genutzt, ohne Token die ältere öffentliche Schnittstelle.
export default {
  id: 'speedtest-tracker',
  name: 'Speedtest Tracker',
  description: 'Letzte Messung: Download, Upload und Ping.',
  fields: [
    { key: 'url', label: 'Speedtest-Tracker-URL', type: 'url', placeholder: 'http://192.168.1.50:8765', help: 'Leer = Link der Kachel' },
    { key: 'token', label: 'API-Token', type: 'password', secret: true, help: 'Ab Version 1.x nötig (Einstellungen → API-Tokens)' },
    { key: 'insecure', label: 'Zertifikat nicht prüfen', type: 'checkbox' }
  ],
  async fetch(cfg, { requestJson, joinUrl, format, baseUrl }) {
    const base = baseUrl(cfg);
    if (cfg.token) {
      const r = await requestJson(joinUrl(base, '/api/v1/results/latest'), {
        headers: { Authorization: `Bearer ${cfg.token}` },
        insecure: !!cfg.insecure
      });
      const d = r.data || {};
      return {
        values: [
          { label: 'Download', value: format.bitrate(d.download_bits) },
          { label: 'Upload', value: format.bitrate(d.upload_bits) },
          { label: 'Ping', value: `${format.number(d.ping)} ms` }
        ]
      };
    }
    const r = await requestJson(joinUrl(base, '/api/speedtest/latest'), { insecure: !!cfg.insecure });
    const d = r.data || {};
    return {
      values: [
        { label: 'Download', value: format.bitrate(Number(d.download) * 1e6) },
        { label: 'Upload', value: format.bitrate(Number(d.upload) * 1e6) },
        { label: 'Ping', value: `${format.number(d.ping)} ms` }
      ]
    };
  }
};
