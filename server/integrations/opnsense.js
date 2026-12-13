// OPNsense – API-Key und Secret (System → Zugang → Benutzer → API-Schlüssel).
// Einzelne Abfragen dürfen fehlschlagen; angezeigt wird, was die Firewall liefert.

function bytesOf(iface) {
  if (!iface) return null;
  const rx = Number(iface['bytes received'] ?? iface.bytes_received ?? iface.inbytes);
  const tx = Number(iface['bytes transmitted'] ?? iface.bytes_transmitted ?? iface.outbytes);
  return Number.isFinite(rx) && Number.isFinite(tx) ? { rx, tx } : null;
}

export default {
  id: 'opnsense',
  name: 'OPNsense',
  description: 'Systemlast, RAM, Laufzeit und WAN-Datenvolumen.',
  fields: [
    { key: 'url', label: 'OPNsense-URL', type: 'url', placeholder: 'https://192.168.1.1', help: 'Leer = Link der Kachel' },
    { key: 'key', label: 'API-Key', type: 'text', required: true },
    { key: 'secret', label: 'API-Secret', type: 'password', secret: true, required: true },
    { key: 'wan', label: 'WAN-Interface', type: 'text', placeholder: 'wan', help: 'Interne Bezeichnung, meist „wan“' },
    { key: 'insecure', label: 'Zertifikat nicht prüfen', type: 'checkbox' }
  ],
  async fetch(cfg, { requestJson, joinUrl, format, baseUrl }) {
    const base = baseUrl(cfg);
    const opts = {
      headers: { Authorization: `Basic ${Buffer.from(`${cfg.key}:${cfg.secret}`).toString('base64')}` },
      insecure: !!cfg.insecure
    };
    const get = p => requestJson(joinUrl(base, p), opts);

    const [resources, time, traffic] = await Promise.allSettled([
      get('/api/diagnostics/system/systemResources'),
      get('/api/diagnostics/system/systemTime'),
      get('/api/diagnostics/traffic/interface')
    ]);
    // Wenn alles scheitert, den ersten Fehler zeigen (z. B. Zugriff verweigert)
    if ([resources, time, traffic].every(r => r.status === 'rejected')) throw resources.reason;

    const values = [];
    if (time.status === 'fulfilled') {
      const load = String(time.value.loadavg || '').split(',')[0]?.trim();
      if (load) values.push({ label: 'Last', value: format.number(Number(load), 2) });
    }
    if (resources.status === 'fulfilled') {
      const m = resources.value.memory || {};
      const total = Number(m.total);
      const used = Number(m.used);
      if (total > 0 && Number.isFinite(used)) values.push({ label: 'RAM', value: format.percent(used / total * 100) });
    }
    if (time.status === 'fulfilled' && time.value.uptime) {
      // z. B. "12 days, 03:14:07" -> "12 T"
      const up = String(time.value.uptime);
      const days = /(\d+)\s*day/.exec(up);
      values.push({ label: 'Laufzeit', value: days ? `${days[1]} T` : up.split(',')[0] });
    }
    if (traffic.status === 'fulfilled') {
      const ifaces = traffic.value.interfaces || {};
      const wan = bytesOf(ifaces[cfg.wan || 'wan']);
      if (wan) {
        values.push({ label: 'WAN ↓', value: format.bytes(wan.rx) });
        values.push({ label: 'WAN ↑', value: format.bytes(wan.tx) });
      }
    }
    if (!values.length) throw new Error('Keine auswertbaren Daten – Rechte des API-Benutzers prüfen');
    return { values };
  }
};
