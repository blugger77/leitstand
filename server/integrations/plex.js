// Plex Media Server – benötigt den X-Plex-Token.
export default {
  id: 'plex',
  name: 'Plex',
  description: 'Aktive Streams sowie Anzahl Filme und Serien.',
  fields: [
    { key: 'url', label: 'Plex-URL', type: 'url', placeholder: 'http://192.168.1.11:32400', help: 'Leer = Link der Kachel' },
    { key: 'token', label: 'X-Plex-Token', type: 'password', secret: true, required: true },
    { key: 'insecure', label: 'Zertifikat nicht prüfen', type: 'checkbox' }
  ],
  async fetch(cfg, { requestJson, joinUrl, format, baseUrl }) {
    const base = baseUrl(cfg);
    const opts = { headers: { 'X-Plex-Token': cfg.token, Accept: 'application/json' }, insecure: !!cfg.insecure };
    const [sessions, sections] = await Promise.all([
      requestJson(joinUrl(base, '/status/sessions'), opts),
      requestJson(joinUrl(base, '/library/sections'), opts)
    ]);
    const dirs = sections.MediaContainer?.Directory || [];
    const count = async type => {
      let sum = 0;
      for (const d of dirs.filter(x => x.type === type)) {
        const r = await requestJson(joinUrl(base, `/library/sections/${d.key}/all?X-Plex-Container-Start=0&X-Plex-Container-Size=0`), opts);
        sum += Number(r.MediaContainer?.totalSize ?? r.MediaContainer?.size ?? 0);
      }
      return sum;
    };
    const [movies, shows] = await Promise.all([count('movie'), count('show')]);
    return {
      values: [
        { label: 'Streams', value: format.number(sessions.MediaContainer?.size ?? 0) },
        { label: 'Filme', value: format.number(movies) },
        { label: 'Serien', value: format.number(shows) }
      ]
    };
  }
};
