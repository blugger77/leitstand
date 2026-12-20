// Speedtest Tracker (alexjustesen/speedtest-tracker) – misst regelmäßig die Internet-Geschwindigkeit.
// Mit API-Token wird die aktuelle API (v1) genutzt, ohne Token die ältere öffentliche Schnittstelle.
export default {
  id: 'speedtest-tracker',
  name: 'Speedtest Tracker',
  description: 'Letzte Messung: Download, Upload und Ping.',
  // Werte, die die Kachel zeigen kann (Auswahl im Kachel-Dialog; Schlüssel wie bei GetHomepage „fields“)
  metrics: [
    { key: 'download', label: 'Download' },
    { key: 'upload', label: 'Upload' },
    { key: 'ping', label: 'Ping' }
  ],
  // Einrichtung auf dem Zielsystem (Doku im Kachel-Dialog und unter „Integrationen einrichten“)
  setup: {
    where: 'Speedtest Tracker',
    steps: [
      '**Ab Version 1.x:** im Admin-Bereich → „API Tokens“ → neuen Token anlegen, mit Berechtigung zum Lesen der Ergebnisse (`results:read`), Token kopieren.',
      '**Ältere Versionen (0.x):** kein Token nötig – Feld leer lassen.'
    ],
    notes: []
  },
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
          { key: 'download', label: 'Download', value: format.bitrate(d.download_bits) },
          { key: 'upload', label: 'Upload', value: format.bitrate(d.upload_bits) },
          { key: 'ping', label: 'Ping', value: `${format.number(d.ping)} ms` }
        ]
      };
    }
    const r = await requestJson(joinUrl(base, '/api/speedtest/latest'), { insecure: !!cfg.insecure });
    const d = r.data || {};
    return {
      values: [
        { key: 'download', label: 'Download', value: format.bitrate(Number(d.download) * 1e6) },
        { key: 'upload', label: 'Upload', value: format.bitrate(Number(d.upload) * 1e6) },
        { key: 'ping', label: 'Ping', value: `${format.number(d.ping)} ms` }
      ]
    };
  }
};
