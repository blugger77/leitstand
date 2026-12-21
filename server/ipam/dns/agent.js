// Verbindung zum Leitstand DNS-Agenten (läuft neben BIND im LXC/Docker-Container).
//
// HTTPS mit selbst signiertem Zertifikat: statt einer Zertifizierungsstelle wird der SHA-256-Fingerabdruck
// geprüft, den das Installationsskript ausgibt. Erst wenn er passt, geht die Anfrage (mit Token) hinaus.
import tls from 'node:tls';
import http from 'node:http';
import net from 'node:net';

export const normFp = v => String(v || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
export const fpText = v => (normFp(v).match(/../g) || []).join(':');

export class AgentError extends Error {
  constructor(msg, status = 0) { super(msg); this.status = status; }
}

const FRIENDLY = {
  ECONNREFUSED: 'Verbindung abgelehnt – läuft der Agent (Port richtig)?',
  EHOSTUNREACH: 'Host nicht erreichbar',
  ENETUNREACH: 'Netz nicht erreichbar',
  ETIMEDOUT: 'Zeitüberschreitung',
  ENOTFOUND: 'Host nicht gefunden',
  ECONNRESET: 'Verbindung abgebrochen',
  EPROTO: 'TLS-Fehler – ist das wirklich der Agent (https)?'
};

// Rohanfrage. body: Objekt (JSON), Buffer oder undefined. Liefert { status, headers, body: Buffer, fingerprint }
export function rawRequest({ url, token, fingerprint }, method, path, body, { timeout = 15000, maxBytes = 64 << 20, ctype } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { return reject(new AgentError('Ungültige Agent-URL')); }
    if (u.protocol !== 'https:') return reject(new AgentError('Agent-URL muss mit https:// beginnen'));
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const port = Number(u.port || 9053);
    const payload = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
    const sock = tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'] });
    const timer = setTimeout(() => { sock.destroy(); done(reject, new AgentError(FRIENDLY.ETIMEDOUT)); }, timeout);
    sock.on('error', err => done(reject, new AgentError(FRIENDLY[err.code] || err.message)));
    sock.once('secureConnect', () => {
      const seen = normFp(sock.getPeerCertificate()?.fingerprint256);
      const want = normFp(fingerprint);
      if (want && seen !== want) {
        sock.destroy();
        return done(reject, Object.assign(new AgentError('Zertifikat passt nicht zum hinterlegten Fingerabdruck – anderer Server oder neu installiert?'), { fingerprint: fpText(seen), mismatch: true }));
      }
      if (!want && token) {
        // ohne Fingerabdruck kein Token schicken: nur die Gegenstelle zeigen (Erstverbindung)
        sock.destroy();
        return done(reject, Object.assign(new AgentError('Fingerabdruck fehlt'), { fingerprint: fpText(seen), needFp: true }));
      }
      const headers = { Host: u.host, 'User-Agent': 'Leitstand', Accept: 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (payload) { headers['Content-Type'] = ctype || (Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json'); headers['Content-Length'] = payload.length; }
      const req = http.request({ method, path, headers, createConnection: () => sock }, res => {
        const chunks = [];
        let size = 0;
        res.on('data', c => { size += c.length; if (size > maxBytes) { req.destroy(); done(reject, new AgentError('Antwort zu groß')); } else chunks.push(c); });
        res.on('end', () => done(resolve, { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), fingerprint: fpText(seen) }));
        res.on('error', err => done(reject, new AgentError(err.message)));
      });
      req.on('error', err => done(reject, new AgentError(FRIENDLY[err.code] || err.message)));
      if (payload) req.write(payload);
      req.end();
    });
  });
}

// JSON-Anfrage mit verständlichen Fehlern
export async function call(conn, method, path, body, opts) {
  const r = await rawRequest(conn, method, path, body, opts);
  let data = null;
  try { data = r.body.length ? JSON.parse(r.body.toString('utf8')) : null; } catch { /* kein JSON */ }
  if (r.status === 401) throw new AgentError('Token falsch – im Container mit „ns-agent.py token“ ein neues erzeugen', 401);
  if (r.status === 403) throw new AgentError(data?.error || 'Zugriff von dieser Adresse nicht erlaubt (allowed_clients im Agenten)', 403);
  if (r.status === 404 && data?.error === 'Unbekannter Pfad') throw new AgentError('Funktion fehlt im Agenten – Agent aktualisieren', 404);
  if (r.status >= 400) throw new AgentError(data?.error || `HTTP ${r.status}`, r.status);
  if (data === null) throw new AgentError(`Keine gültige Antwort vom Agenten (HTTP ${r.status})`);
  return data;
}

// Versionen vergleichen: 1.10.0 > 1.9.2
export const cmpVersion = (a, b) => {
  const x = String(a || '0').split('.').map(Number);
  const y = String(b || '0').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
};
