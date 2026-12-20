// Generische Integration: beliebige JSON-API abfragen und Werte daraus anzeigen.
function readPath(obj, pathText) {
  const parts = String(pathText).trim().replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
  let cur = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[p];
  }
  return cur;
}

function parseHeaders(text) {
  const headers = {};
  for (const line of String(text || '').split('\n')) {
    const idx = line.indexOf(':');
    if (idx > 0) headers[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return headers;
}

export default {
  id: 'json-api',
  name: 'Eigene JSON-API',
  description: 'Fragt eine beliebige JSON-Schnittstelle ab und zeigt ausgewählte Werte an.',
  // Einrichtung auf dem Zielsystem (Doku im Kachel-Dialog und unter „Integrationen einrichten“)
  setup: {
    where: 'Beliebige JSON-Schnittstelle',
    steps: [
      'API-URL eintragen, die JSON liefert (im Browser testen).',
      'Braucht die Schnittstelle eine Anmeldung, Header eintragen, z. B. `Authorization: Bearer …` oder `X-API-Key: …` (eine Zeile pro Header).',
      'Unter „Anzuzeigende Werte“ je Zeile `Bezeichnung = pfad.zum.wert | format`, z. B. `CPU = data.cpu | percent`.'
    ],
    notes: ['Formate: number, decimal, percent, bytes, bitrate, duration, date, text.']
  },
  fields: [
    { key: 'url', label: 'API-URL', type: 'url', required: true, placeholder: 'http://192.168.1.10:8080/api/status' },
    { key: 'method', label: 'Methode', type: 'select', options: ['GET', 'POST'] },
    { key: 'headers', label: 'Header', type: 'textarea', secret: true, placeholder: 'Authorization: Bearer abc123', help: 'Eine Zeile pro Header' },
    { key: 'body', label: 'Body (nur bei POST)', type: 'textarea' },
    { key: 'mappings', label: 'Anzuzeigende Werte', type: 'textarea', required: true, placeholder: 'CPU = data.cpu | percent\nRAM = data.mem | bytes', help: 'Eine Zeile pro Wert: Bezeichnung = pfad.zum.wert | format (number, decimal, percent, bytes, bitrate, duration, date, text)' },
    { key: 'insecure', label: 'Zertifikat nicht prüfen', type: 'checkbox' }
  ],
  async fetch(cfg, { requestJson, format }) {
    const data = await requestJson(cfg.url, {
      method: cfg.method || 'GET',
      headers: parseHeaders(cfg.headers),
      body: cfg.method === 'POST' && cfg.body ? cfg.body : undefined,
      insecure: !!cfg.insecure
    });
    const values = [];
    for (const line of String(cfg.mappings || '').split('\n')) {
      const m = /^\s*([^=]+?)\s*=\s*([^|]+?)\s*(?:\|\s*(\w+))?\s*$/.exec(line);
      if (!m) continue;
      values.push({ label: m[1], value: format.apply(m[3], readPath(data, m[2])) });
    }
    return { values };
  }
};
