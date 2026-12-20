// SABnzbd – API-Key unter Konfiguration → Allgemein.
export default {
  id: 'sabnzbd',
  name: 'SABnzbd',
  description: 'Download-Tempo, Warteschlange und Restzeit.',
  // Werte, die die Kachel zeigen kann (Auswahl im Kachel-Dialog; Schlüssel wie bei GetHomepage „fields“)
  metrics: [
    { key: 'rate', label: 'Download-Tempo' },
    { key: 'queue', label: 'Warteschlange' },
    { key: 'timeleft', label: 'Restzeit' }
  ],
  // Einrichtung auf dem Zielsystem (Doku im Kachel-Dialog und unter „Integrationen einrichten“)
  setup: {
    where: 'SABnzbd',
    steps: [
      'Konfiguration (Zahnrad) → Allgemein → Sicherheit → **API-Schlüssel** kopieren (nicht den NZB-Schlüssel).',
      'URL mit Port, z. B. `http://192.168.1.30:8080` – bei einem Unterpfad diesen mit angeben.'
    ],
    notes: []
  },
  fields: [
    { key: 'url', label: 'SABnzbd-URL', type: 'url', placeholder: 'http://192.168.1.30:8080', help: 'Leer = Link der Kachel' },
    { key: 'apiKey', label: 'API-Key', type: 'password', secret: true, required: true },
    { key: 'insecure', label: 'Zertifikat nicht prüfen', type: 'checkbox' }
  ],
  async fetch(cfg, { requestJson, joinUrl, format, baseUrl }) {
    const res = await requestJson(joinUrl(baseUrl(cfg), `/api?mode=queue&output=json&apikey=${encodeURIComponent(cfg.apiKey)}`), {
      insecure: !!cfg.insecure
    });
    if (res.error) throw new Error(res.error);
    const q = res.queue || {};
    // kbpersec ist KB/s -> in bit/s umrechnen
    const speed = Number(q.kbpersec || 0) * 1024 * 8;
    return {
      values: [
        { key: 'rate', label: 'Tempo', value: q.paused ? 'Pausiert' : format.bitrate(speed) },
        { key: 'queue', label: 'Warteschlange', value: format.number(q.noofslots ?? 0) },
        { key: 'timeleft', label: 'Restzeit', value: Number(q.noofslots) ? q.timeleft : '–' }
      ]
    };
  }
};
