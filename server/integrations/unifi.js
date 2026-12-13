// UniFi Network – UniFi OS (Cloud Gateway, UDM, UniFi OS Server) oder klassischer Network-Controller.
// Am besten einen eigenen lokalen Benutzer mit Leserechten anlegen.
const sessions = new Map(); // url -> { cookie, csrf, prefix, until }

function cookieHeader(setCookie) {
  return (setCookie || []).map(c => c.split(';')[0]).join('; ');
}

async function login(cfg, base, { request, joinUrl }) {
  const body = { username: cfg.username, password: cfg.password, remember: true };
  const opts = { method: 'POST', body, insecure: !!cfg.insecure };

  // 1. UniFi OS
  let res = await request(joinUrl(base, '/api/auth/login'), opts);
  if (res.status === 200) {
    return {
      cookie: cookieHeader(res.headers['set-cookie']),
      csrf: res.headers['x-csrf-token'] || res.headers['x-updated-csrf-token'] || '',
      prefix: '/proxy/network',
      until: Date.now() + 30 * 60_000
    };
  }
  // 2. Klassischer Controller
  res = await request(joinUrl(base, '/api/login'), opts);
  if (res.status === 200) {
    return { cookie: cookieHeader(res.headers['set-cookie']), csrf: '', prefix: '', until: Date.now() + 30 * 60_000 };
  }
  if (res.status === 401 || res.status === 400 || res.status === 403) throw new Error('Anmeldung fehlgeschlagen – Benutzer/Passwort prüfen');
  throw new Error(`Anmeldung fehlgeschlagen (HTTP ${res.status})`);
}

async function getHealth(cfg, base, ctx) {
  let session = sessions.get(base);
  if (!session || session.until < Date.now()) {
    session = await login(cfg, base, ctx);
    sessions.set(base, session);
  }
  const site = cfg.site || 'default';
  const res = await ctx.request(ctx.joinUrl(base, `${session.prefix}/api/s/${encodeURIComponent(site)}/stat/health`), {
    headers: { Cookie: session.cookie, ...(session.csrf ? { 'X-CSRF-Token': session.csrf } : {}) },
    insecure: !!cfg.insecure
  });
  if (res.status === 401) {
    sessions.delete(base);
    throw new Error('Sitzung abgelaufen – wird beim nächsten Mal erneuert');
  }
  if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
  return res.json().data || [];
}

export default {
  id: 'unifi',
  name: 'UniFi Network',
  description: 'WLAN- und LAN-Clients, Access Points und Internetstatus.',
  fields: [
    { key: 'url', label: 'Controller-URL', type: 'url', placeholder: 'https://192.168.11.11:8943', help: 'Leer = Link der Kachel' },
    { key: 'username', label: 'Benutzer', type: 'text', required: true, help: 'Lokaler Benutzer, Leserechte genügen' },
    { key: 'password', label: 'Passwort', type: 'password', secret: true, required: true },
    { key: 'site', label: 'Site (optional)', type: 'text', placeholder: 'default' },
    { key: 'insecure', label: 'Zertifikat nicht prüfen', type: 'checkbox' }
  ],
  async fetch(cfg, ctx) {
    const base = ctx.baseUrl(cfg).replace(/\/+$/, '');
    let health;
    try {
      health = await getHealth(cfg, base, ctx);
    } catch (err) {
      if (!/Sitzung abgelaufen/.test(err.message)) throw err;
      health = await getHealth(cfg, base, ctx);
    }
    const sub = name => health.find(h => h.subsystem === name) || {};
    const wlan = sub('wlan');
    const lan = sub('lan');
    const www = sub('www');
    const wan = sub('wan');
    const online = (www.status || wan.status) === 'ok';
    return {
      values: [
        { label: 'WLAN', value: ctx.format.number(wlan.num_user ?? 0) },
        { label: 'LAN', value: ctx.format.number(lan.num_user ?? 0) },
        { label: 'APs', value: `${ctx.format.number(wlan.num_ap ?? 0)}` },
        { label: 'Internet', value: online ? (www.latency !== undefined ? `${www.latency} ms` : 'Online') : 'Offline' }
      ]
    };
  }
};
