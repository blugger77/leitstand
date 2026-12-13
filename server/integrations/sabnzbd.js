// SABnzbd – API-Key unter Konfiguration → Allgemein.
export default {
  id: 'sabnzbd',
  name: 'SABnzbd',
  description: 'Download-Tempo, Warteschlange und Restzeit.',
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
        { label: 'Tempo', value: q.paused ? 'Pausiert' : format.bitrate(speed) },
        { label: 'Warteschlange', value: format.number(q.noofslots ?? 0) },
        { label: 'Restzeit', value: Number(q.noofslots) ? q.timeleft : '–' }
      ]
    };
  }
};
