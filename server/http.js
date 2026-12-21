import http from 'node:http';
import https from 'node:https';

// Kleiner HTTP-Client für Integrationen und Statusprüfung.
// insecure: true erlaubt selbst signierte Zertifikate (typisch im Heimnetz).
export function request(url, { method = 'GET', headers = {}, body, timeout = 8000, insecure = false, maxBytes = 3_000_000 } = {}) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = new URL(url); } catch { return reject(new Error('Ungültige URL')); }
    if (!['http:', 'https:'].includes(target.protocol)) return reject(new Error('Nur http/https erlaubt'));

    const payload = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body));
    const finalHeaders = { 'User-Agent': 'Leitstand', Accept: 'application/json, */*', ...headers };
    if (payload !== undefined && !Object.keys(finalHeaders).some(h => h.toLowerCase() === 'content-type')) {
      finalHeaders['Content-Type'] = 'application/json';
    }
    // feste Länge statt „chunked“ – manche Geräte (Firewalls, Controller) verstehen nur das
    if (payload !== undefined) finalHeaders['Content-Length'] = Buffer.byteLength(payload);

    const lib = target.protocol === 'https:' ? https : http;
    const started = Date.now();
    const req = lib.request(target, { method, headers: finalHeaders, timeout, rejectUnauthorized: !insecure }, res => {
      const chunks = [];
      let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) req.destroy(new Error('Antwort zu groß'));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: res.statusCode,
          headers: res.headers,
          ms: Date.now() - started,
          text,
          json() {
            try { return JSON.parse(text); } catch { throw new Error(`Keine gültige JSON-Antwort (HTTP ${res.statusCode})`); }
          }
        });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Zeitüberschreitung')));
    req.on('error', err => reject(new Error(friendlyError(err))));
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

// Liefert JSON und wirft bei HTTP-Fehlern eine verständliche Meldung.
export async function requestJson(url, options) {
  const res = await request(url, options);
  if (res.status === 401 || res.status === 403) throw new Error('Zugriff verweigert – Zugangsdaten prüfen');
  if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function friendlyError(err) {
  const map = {
    ECONNREFUSED: 'Verbindung abgelehnt',
    ENOTFOUND: 'Host nicht gefunden',
    EHOSTUNREACH: 'Host nicht erreichbar',
    ETIMEDOUT: 'Zeitüberschreitung',
    DEPTH_ZERO_SELF_SIGNED_CERT: 'Selbst signiertes Zertifikat – „Zertifikat nicht prüfen“ aktivieren',
    SELF_SIGNED_CERT_IN_CHAIN: 'Selbst signiertes Zertifikat – „Zertifikat nicht prüfen“ aktivieren',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'Zertifikat nicht prüfbar – „Zertifikat nicht prüfen“ aktivieren',
    ERR_TLS_CERT_ALTNAME_INVALID: 'Zertifikat passt nicht zum Hostnamen'
  };
  return map[err.code] || err.message;
}

export function joinUrl(base, path) {
  return String(base).replace(/\/+$/, '') + path;
}
