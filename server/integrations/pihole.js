// Pi-hole – Version 5 (API-Token) und Version 6 (App-Passwort/Web-Passwort mit Sitzung).
const sessions = new Map(); // v6: url -> { sid, until }

async function v6Session(cfg, base, { request, joinUrl }) {
  const cachedSession = sessions.get(base);
  if (cachedSession && cachedSession.until > Date.now()) return cachedSession.sid;
  const res = await request(joinUrl(base, '/api/auth'), {
    method: 'POST',
    body: { password: cfg.password },
    insecure: !!cfg.insecure
  });
  const data = res.json();
  if (!data.session?.valid) throw new Error('Anmeldung fehlgeschlagen – Passwort prüfen');
  // Sitzung etwas vor Ablauf erneuern
  sessions.set(base, { sid: data.session.sid, until: Date.now() + Math.max(60, (data.session.validity || 300) - 30) * 1000 });
  return data.session.sid;
}

export default {
  id: 'pihole',
  name: 'Pi-hole',
  description: 'Anfragen, Blockierungen und Status.',
  // Werte, die die Kachel zeigen kann (Auswahl im Kachel-Dialog; Schlüssel wie bei GetHomepage „fields“)
  metrics: [
    { key: 'queries', label: 'Anfragen heute' },
    { key: 'blocked', label: 'Blockiert heute' },
    { key: 'blocked_percent', label: 'Blockier-Quote' },
    { key: 'gravity', label: 'Domains auf Listen (v6)' },
    { key: 'status', label: 'Status (v5)' }
  ],
  // Einrichtung auf dem Zielsystem (Doku im Kachel-Dialog und unter „Integrationen einrichten“)
  setup: {
    where: 'Pi-hole-Weboberfläche',
    steps: [
      '**Version 6:** Einstellungen → Web-Interface / API, oben auf „Expert“ schalten → „Configure app password“ → App-Passwort erzeugen, kopieren und mit „Enable new app password“ übernehmen. In Leitstand Version `6` wählen.',
      '**Version 5:** Einstellungen → API → „Show API token“ → Token kopieren. In Leitstand Version `5` wählen.',
      'URL ohne `/admin`, z. B. `http://192.168.11.91`.'
    ],
    notes: ['Bei v6 geht statt App-Passwort auch das normale Admin-Passwort – das App-Passwort ist aber sicherer und lässt sich getrennt widerrufen.']
  },
  fields: [
    { key: 'url', label: 'Pi-hole-URL', type: 'url', placeholder: 'http://192.168.11.91', help: 'Ohne /admin. Leer = Link der Kachel' },
    { key: 'version', label: 'Version', type: 'select', options: ['5', '6'] },
    { key: 'password', label: 'API-Token (v5) bzw. Passwort (v6)', type: 'password', secret: true, required: true, help: 'v5: Einstellungen → API → Show API token. v6: App-Passwort unter Einstellungen → Web-Interface/API' },
    { key: 'insecure', label: 'Zertifikat nicht prüfen', type: 'checkbox' }
  ],
  async fetch(cfg, ctx) {
    const { requestJson, request, joinUrl, format, baseUrl } = ctx;
    const base = baseUrl(cfg).replace(/\/admin\/?$/, '');

    if (cfg.version === '6') {
      let sid = await v6Session(cfg, base, ctx);
      let res = await request(joinUrl(base, '/api/stats/summary'), { headers: { 'X-FTL-SID': sid }, insecure: !!cfg.insecure });
      if (res.status === 401) {
        sessions.delete(base);
        sid = await v6Session(cfg, base, ctx);
        res = await request(joinUrl(base, '/api/stats/summary'), { headers: { 'X-FTL-SID': sid }, insecure: !!cfg.insecure });
      }
      if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
      const s = res.json();
      return {
        values: [
          { key: 'queries', label: 'Anfragen', value: format.number(s.queries?.total) },
          { key: 'blocked', label: 'Blockiert', value: format.number(s.queries?.blocked) },
          { key: 'blocked_percent', label: 'Quote', value: format.percent(s.queries?.percent_blocked, 1) },
          { key: 'gravity', label: 'Listen', value: format.number(s.gravity?.domains_being_blocked) }
        ]
      };
    }

    const s = await requestJson(joinUrl(base, `/admin/api.php?summaryRaw&auth=${encodeURIComponent(cfg.password)}`), { insecure: !!cfg.insecure });
    if (Array.isArray(s) || s.dns_queries_today === undefined) throw new Error('Keine Daten – API-Token prüfen');
    return {
      values: [
        { key: 'queries', label: 'Anfragen', value: format.number(s.dns_queries_today) },
        { key: 'blocked', label: 'Blockiert', value: format.number(s.ads_blocked_today) },
        { key: 'blocked_percent', label: 'Quote', value: format.percent(s.ads_percentage_today, 1) },
        { key: 'status', label: 'Status', value: s.status === 'enabled' ? 'Aktiv' : 'Aus' }
      ]
    };
  }
};
