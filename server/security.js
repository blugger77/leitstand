import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Schlüssel für die Verschlüsselung von API-Keys/Passwörtern in der Datenbank.
// Entweder aus SECRET_KEY oder automatisch erzeugt in /data/secret.key.
export function loadKey(dataDir) {
  if (process.env.SECRET_KEY) {
    return crypto.createHash('sha256').update(process.env.SECRET_KEY).digest();
  }
  const file = path.join(dataDir, 'secret.key');
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
}

export function encrypt(key, value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

export function decrypt(key, text) {
  if (!text) return null;
  const raw = Buffer.from(text, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  const data = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
  return JSON.parse(data.toString('utf8'));
}

// Einfache Sitzungsverwaltung für den Bearbeitungsmodus (ein Admin-Passwort).
export function createAuth(password) {
  const sessions = new Map();
  const target = crypto.createHash('sha256').update(password).digest();
  const LIFETIME = 30 * 24 * 3600 * 1000;

  function parseCookies(header = '') {
    const out = {};
    for (const part of header.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
    return out;
  }

  function isLoggedIn(req) {
    const token = parseCookies(req.headers.cookie).leitstand_session;
    const expires = token && sessions.get(token);
    if (!expires || expires < Date.now()) {
      if (token) sessions.delete(token);
      return false;
    }
    sessions.set(token, Date.now() + LIFETIME);
    return true;
  }

  function checkPassword(input) {
    const hash = crypto.createHash('sha256').update(String(input ?? '')).digest();
    return crypto.timingSafeEqual(hash, target);
  }

  function login(res, secure) {
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, Date.now() + LIFETIME);
    res.setHeader('Set-Cookie', `leitstand_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${LIFETIME / 1000}${secure ? '; Secure' : ''}`);
  }

  function logout(req, res) {
    const token = parseCookies(req.headers.cookie).leitstand_session;
    if (token) sessions.delete(token);
    res.setHeader('Set-Cookie', 'leitstand_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
  }

  return { isLoggedIn, checkPassword, login, logout };
}
