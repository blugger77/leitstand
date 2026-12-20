// Portainer – benötigt einen Access Token (Benutzer → My account → Access tokens).
export default {
  id: 'portainer',
  name: 'Portainer',
  description: 'Laufende und gestoppte Container einer Umgebung.',
  // Werte, die die Kachel zeigen kann (Auswahl im Kachel-Dialog; Schlüssel wie bei GetHomepage „fields“)
  metrics: [
    { key: 'running', label: 'Laufende Container' },
    { key: 'stopped', label: 'Gestoppte Container' },
    { key: 'total', label: 'Container gesamt' }
  ],
  // Einrichtung auf dem Zielsystem (Doku im Kachel-Dialog und unter „Integrationen einrichten“)
  setup: {
    where: 'Portainer',
    steps: [
      'Oben rechts auf den Benutzer → „My account“ → „Access tokens“ → „Add access token“, Namen vergeben (z. B. `leitstand`) und den Token kopieren – er wird nur einmal angezeigt.',
      'Umgebungs-ID: die Docker-Umgebung öffnen; die Zahl in der Adresse `#!/2/docker/…` ist die ID (hier 2).',
      'Der Benutzer braucht Zugriff auf diese Umgebung (Administrator oder eine Rolle mit Lesezugriff).',
      'URL: `https://…:9443` (bzw. `http://…:9000`).'
    ],
    notes: ['Angezeigte Werte wie bei GetHomepage: laufende, gestoppte und alle Container – Auswahl unten unter „Angezeigte Werte“.']
  },
  fields: [
    { key: 'url', label: 'Portainer-URL', type: 'url', placeholder: 'https://192.168.1.20:9443', help: 'Leer = Link der Kachel' },
    { key: 'apiKey', label: 'Access Token', type: 'password', secret: true, required: true },
    { key: 'env', label: 'Umgebungs-ID', type: 'number', placeholder: '1', help: 'Steht in der Portainer-URL, meist 1 oder 2' },
    { key: 'insecure', label: 'Zertifikat nicht prüfen', type: 'checkbox' }
  ],
  async fetch(cfg, { request, joinUrl, format, baseUrl }) {
    // Kachel-Link wie https://portainer/#!/2/docker/containers: Adresse ohne #-Teil, Umgebung daraus übernehmen
    const raw = String(baseUrl(cfg));
    const base = raw.split('#')[0].replace(/\/+$/, '');
    const env = Number(cfg.env) || Number(/#!\/(\d+)\//.exec(raw)?.[1]) || 1;
    const opts = { headers: { 'X-API-Key': String(cfg.apiKey || '').trim(), Accept: 'application/json' }, insecure: !!cfg.insecure };
    const get = async path => {
      const res = await request(joinUrl(base, path), opts);
      if (res.status === 401 || res.status === 403) throw new Error('Zugriff verweigert – Access Token prüfen bzw. Rechte des Benutzers auf diese Umgebung');
      return res;
    };
    const values = (running, stopped, total, via) => ({
      values: [
        { key: 'running', label: 'Laufend', value: format.number(running) },
        { key: 'stopped', label: 'Gestoppt', value: format.number(stopped) },
        { key: 'total', label: 'Gesamt', value: format.number(total) }
      ],
      via
    });

    // 1. direkt die Container der Umgebung (aktuell)
    const live = await get(`/api/endpoints/${env}/docker/containers/json?all=1`);
    if (live.status < 300) {
      const containers = live.json();
      return values(containers.filter(c => c.State === 'running').length,
        containers.filter(c => c.State === 'exited').length, containers.length, 'live');
    }

    // 2. sonst Portainers eigener Stand der Umgebung (funktioniert auch bei Edge-Agents)
    const ep = await get(`/api/endpoints/${env}`);
    if (ep.status < 300) {
      const snap = ep.json()?.Snapshots?.[0];
      if (snap && Number.isFinite(snap.RunningContainerCount)) {
        const total = snap.ContainerCount ?? (snap.RunningContainerCount + snap.StoppedContainerCount);
        return values(snap.RunningContainerCount, snap.StoppedContainerCount, total, 'snapshot');
      }
      throw new Error(`Umgebung ${env} gefunden, aber Docker darin nicht erreichbar (HTTP ${live.status}) – läuft der Agent?`);
    }

    // 3. Fehler genau benennen: ist das überhaupt Portainer, und welche Umgebungen gibt es?
    const status = await request(joinUrl(base, '/api/status'), opts).catch(() => null);
    const isPortainer = status && status.status < 300 && /Version/i.test(status.text);
    if (!isPortainer) throw new Error(`Unter ${base} antwortet kein Portainer (/api/status: ${status ? `HTTP ${status.status}` : 'keine Antwort'}) – URL und Port prüfen, z. B. https://…:9443`);
    const list = await get('/api/endpoints');
    let envs = [];
    try { envs = list.json().map(e => `${e.Id} „${e.Name}“`); } catch { /* egal */ }
    throw new Error(`Umgebung ${env} gibt es nicht${envs.length ? ` – vorhanden: ${envs.join(', ')}` : ' (keine Umgebung für diesen Token sichtbar)'}`);
  }
};
