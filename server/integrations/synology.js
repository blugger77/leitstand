// Synology DSM 7 – eigener Benutzer empfohlen (Speicherinfos benötigen Administratorrechte, ohne 2FA).
const sessions = new Map(); // url+user -> { sid, until }

const ERRORS = {
  400: 'Benutzer oder Passwort falsch',
  401: 'Konto deaktiviert',
  402: 'Keine Berechtigung',
  403: '2-Faktor-Anmeldung aktiv – eigenen Benutzer ohne 2FA verwenden',
  407: 'IP gesperrt (zu viele Fehlversuche)'
};

async function login(cfg, base, { requestJson, joinUrl }) {
  const q = new URLSearchParams({
    api: 'SYNO.API.Auth', version: '6', method: 'login',
    account: cfg.username, passwd: cfg.password, session: 'Leitstand', format: 'sid'
  });
  const r = await requestJson(joinUrl(base, `/webapi/entry.cgi?${q}`), { insecure: !!cfg.insecure });
  if (!r.success) throw new Error(ERRORS[r.error?.code] || `Anmeldung fehlgeschlagen (Code ${r.error?.code})`);
  return r.data.sid;
}

async function call(cfg, base, ctx, api, method, version = 1) {
  const id = `${base}|${cfg.username}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    let s = sessions.get(id);
    if (!s || s.until < Date.now()) {
      s = { sid: await login(cfg, base, ctx), until: Date.now() + 20 * 60_000 };
      sessions.set(id, s);
    }
    const q = new URLSearchParams({ api, version: String(version), method, _sid: s.sid });
    const r = await ctx.requestJson(ctx.joinUrl(base, `/webapi/entry.cgi?${q}`), { insecure: !!cfg.insecure });
    if (r.success) return r.data;
    // 105/106/107/119 = Sitzung ungültig -> einmal neu anmelden
    if ([105, 106, 107, 119].includes(r.error?.code) && attempt === 0) {
      sessions.delete(id);
      continue;
    }
    throw new Error(ERRORS[r.error?.code] || `${api}: Fehler ${r.error?.code}`);
  }
  throw new Error('Anmeldung fehlgeschlagen');
}

export default {
  id: 'synology',
  name: 'Synology DSM',
  description: 'CPU, RAM und Belegung der Volumes.',
  // Werte, die die Kachel zeigen kann (Auswahl im Kachel-Dialog; Schlüssel wie bei GetHomepage „fields“)
  metrics: [
    { key: 'resources.cpu', label: 'CPU' },
    { key: 'resources.mem', label: 'RAM' },
    { key: 'volumeUsed', label: 'Volume belegt' },
    { key: 'volumeAvailable', label: 'Volume frei' }
  ],
  // Einrichtung auf dem Zielsystem (Doku im Kachel-Dialog und unter „Integrationen einrichten“)
  setup: {
    where: 'Synology DSM (Systemsteuerung)',
    steps: [
      'Benutzer und Gruppe → Erstellen: eigenen Benutzer anlegen, z. B. `leitstand`, mit Anwendungsrecht für **DSM**.',
      'Für CPU und RAM reicht ein normaler Benutzer. Für die Volume-Werte (belegt/frei) muss er in der Gruppe **administrators** sein – das verlangt DSM.',
      'Für diesen Benutzer **keine Zwei-Faktor-Anmeldung** einrichten – sonst kann sich Leitstand nicht anmelden.',
      'URL mit Port: `https://…:5001` (bzw. `http://…:5000`).'
    ],
    notes: ['Volume leer lassen = alle Volumes zusammen; sonst z. B. `volume_1`.']
  },
  fields: [
    { key: 'url', label: 'DSM-URL', type: 'url', placeholder: 'https://192.168.1.11:5001', help: 'Leer = Link der Kachel' },
    { key: 'username', label: 'Benutzer', type: 'text', required: true },
    { key: 'password', label: 'Passwort', type: 'password', secret: true, required: true },
    { key: 'volume', label: 'Volume (optional)', type: 'text', placeholder: 'volume_1', help: 'Leer = alle Volumes zusammen' },
    { key: 'insecure', label: 'Zertifikat nicht prüfen', type: 'checkbox' }
  ],
  async fetch(cfg, ctx) {
    const base = ctx.baseUrl(cfg);
    const { format } = ctx;
    const values = [];

    const util = await call(cfg, base, ctx, 'SYNO.Core.System.Utilization', 'get');
    const cpu = Number(util.cpu?.user_load ?? 0) + Number(util.cpu?.system_load ?? 0);
    values.push({ key: 'resources.cpu', label: 'CPU', value: format.percent(cpu) });
    values.push({ key: 'resources.mem', label: 'RAM', value: format.percent(util.memory?.real_usage) });

    try {
      const storage = await call(cfg, base, ctx, 'SYNO.Storage.CGI.Storage', 'load_info');
      let vols = storage.volumes || [];
      if (cfg.volume) vols = vols.filter(v => v.id === cfg.volume || v.vol_path === `/${cfg.volume}`);
      const total = vols.reduce((s, v) => s + Number(v.size?.total || 0), 0);
      const used = vols.reduce((s, v) => s + Number(v.size?.used || 0), 0);
      if (total > 0) {
        values.push({ key: 'volumeUsed', label: 'Belegt', value: format.percent(used / total * 100) });
        values.push({ key: 'volumeAvailable', label: 'Frei', value: format.bytes(total - used) });
      }
    } catch {
      // Speicherinfos nur mit Administratorrechten – CPU/RAM trotzdem anzeigen
    }
    return { values };
  }
};
