// Anmeldung mit Microsoft Entra ID (OpenID Connect, Authorization Code mit PKCE).
// Der Server tauscht den Code gegen Tokens, prüft die Signatur des ID-Tokens (JWKS) sowie Aussteller,
// Zielgruppe, Ablauf und Nonce, und liest die Gruppen (Claim „groups“, bei vielen Gruppen über Microsoft Graph).
import crypto from 'node:crypto';

const DEFAULTS = {
  enabled: false,
  authority: 'https://login.microsoftonline.com',
  graphUrl: 'https://graph.microsoft.com',
  tenantId: '',
  clientId: '',
  redirectUri: '',
  label: 'Mit Microsoft anmelden',
  autoCreate: true,
  requireGrant: true
};
const b64url = buf => Buffer.from(buf).toString('base64url');

export function createEntra({ request, secrets, getSetting, setSetting, onLogin, startSession, audit, logger }) {
  const pending = new Map(); // state -> { verifier, nonce, created }
  let discovery = null; // { key, at, doc, jwks }

  const config = () => ({ ...DEFAULTS, ...getSetting('entra', {}) });
  const secretOf = () => { const enc = getSetting('entraSecret', null); return enc ? secrets.decrypt(enc) : ''; };

  function publicConfig() {
    const c = config();
    return { ...c, hasSecret: !!getSetting('entraSecret', null) };
  }

  function saveConfig(b) {
    const c = config();
    const str = (v, n = 300) => String(v ?? '').trim().slice(0, n);
    const next = {
      enabled: !!b.enabled,
      authority: str(b.authority ?? c.authority).replace(/\/+$/, '') || DEFAULTS.authority,
      graphUrl: str(b.graphUrl ?? c.graphUrl).replace(/\/+$/, '') || DEFAULTS.graphUrl,
      tenantId: str(b.tenantId ?? c.tenantId, 80),
      clientId: str(b.clientId ?? c.clientId, 80),
      redirectUri: str(b.redirectUri ?? c.redirectUri),
      label: str(b.label ?? c.label, 60) || DEFAULTS.label,
      autoCreate: 'autoCreate' in b ? !!b.autoCreate : c.autoCreate,
      requireGrant: 'requireGrant' in b ? !!b.requireGrant : c.requireGrant
    };
    if (!/^https?:\/\//.test(next.authority)) throw Object.assign(new Error('Authority muss mit https:// beginnen'), { status: 400 });
    if (next.enabled && (!next.tenantId || !next.clientId || !next.redirectUri)) throw Object.assign(new Error('Für die Anmeldung braucht es Tenant-ID, Client-ID und Redirect-URI'), { status: 400 });
    if (next.redirectUri && !/^https?:\/\/[^/]+\/api\/auth\/entra\/callback$/.test(next.redirectUri)) {
      throw Object.assign(new Error('Redirect-URI muss auf /api/auth/entra/callback enden, z. B. https://leitstand.example.lan/api/auth/entra/callback'), { status: 400 });
    }
    setSetting('entra', next);
    if (typeof b.clientSecret === 'string' && b.clientSecret) setSetting('entraSecret', secrets.encrypt(b.clientSecret.trim()));
    if (b.clientSecret === null) setSetting('entraSecret', null);
    discovery = null;
    return publicConfig();
  }

  const loginOption = () => { const c = config(); return c.enabled ? { enabled: true, label: c.label } : { enabled: false }; };

  async function getJson(url) {
    const res = await request(url, { timeout: 10000 });
    if (res.status >= 400) throw new Error(`HTTP ${res.status} von ${new URL(url).host}`);
    return res.json();
  }

  async function discover(c = config()) {
    const key = `${c.authority}|${c.tenantId}`;
    if (discovery && discovery.key === key && Date.now() - discovery.at < 3600_000) return discovery;
    const doc = await getJson(`${c.authority}/${encodeURIComponent(c.tenantId)}/v2.0/.well-known/openid-configuration`);
    const jwks = await getJson(doc.jwks_uri);
    discovery = { key, at: Date.now(), doc, jwks };
    return discovery;
  }

  // Verbindung prüfen (Einstellungen-Dialog): Discovery und Schlüssel erreichbar?
  async function test(b) {
    const c = { ...config(), ...(b.tenantId ? { tenantId: b.tenantId } : {}), ...(b.authority ? { authority: b.authority } : {}) };
    discovery = null;
    const d = await discover(c);
    return { ok: true, issuer: d.doc.issuer, keys: d.jwks.keys?.length || 0 };
  }

  async function start(req, res) {
    const c = config();
    if (!c.enabled) throw Object.assign(new Error('Anmeldung mit Microsoft ist nicht eingeschaltet'), { status: 400 });
    const d = await discover(c);
    const state = b64url(crypto.randomBytes(24));
    const nonce = b64url(crypto.randomBytes(24));
    const verifier = b64url(crypto.randomBytes(48));
    pending.set(state, { verifier, nonce, created: Date.now() });
    for (const [k, v] of pending) if (Date.now() - v.created > 600_000) pending.delete(k);
    const url = new URL(d.doc.authorization_endpoint);
    url.search = new URLSearchParams({
      client_id: c.clientId, response_type: 'code', redirect_uri: c.redirectUri, response_mode: 'query',
      scope: 'openid profile email User.Read', state, nonce,
      code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256'
    }).toString();
    res.redirect(302, url.toString());
  }

  // ID-Token prüfen (RS256 mit dem Schlüssel aus dem JWKS)
  function verifyIdToken(token, d, c, nonce) {
    const [h, p, s] = String(token).split('.');
    if (!s) throw new Error('Ungültiges ID-Token');
    const header = JSON.parse(Buffer.from(h, 'base64url').toString());
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    if (header.alg !== 'RS256') throw new Error(`Signaturverfahren ${header.alg} nicht erlaubt`);
    const jwk = (d.jwks.keys || []).find(k => k.kid === header.kid);
    if (!jwk) throw Object.assign(new Error('Signaturschlüssel unbekannt'), { rekey: true });
    const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(s, 'base64url'));
    if (!ok) throw Object.assign(new Error('Signatur des ID-Tokens ungültig'), { rekey: true });
    const issuer = String(d.doc.issuer).replace('{tenantid}', claims.tid || '');
    if (claims.iss !== issuer) throw new Error('Falscher Aussteller');
    if (claims.aud !== c.clientId) throw new Error('Token ist nicht für diese Anwendung');
    const t = Math.floor(Date.now() / 1000);
    if (!(claims.exp > t - 60) || (claims.nbf && claims.nbf > t + 60)) throw new Error('Token abgelaufen');
    if (claims.nonce !== nonce) throw new Error('Nonce stimmt nicht');
    if (!claims.oid) throw new Error('Token ohne Object-ID (oid)');
    return claims;
  }

  // Gruppen: Claim „groups“; bei zu vielen Gruppen (Overage) über Microsoft Graph
  async function groupsOf(claims, accessToken, c) {
    if (Array.isArray(claims.groups)) return claims.groups;
    if (claims._claim_names?.groups && accessToken) {
      const res = await request(`${c.graphUrl}/v1.0/me/getMemberObjects`, {
        method: 'POST', timeout: 10000, headers: { Authorization: `Bearer ${accessToken}` }, body: { securityEnabledOnly: false }
      });
      if (res.status >= 400) throw new Error(`Gruppen konnten nicht gelesen werden (Graph HTTP ${res.status}) – Berechtigung GroupMember.Read.All prüfen`);
      return res.json().value || [];
    }
    return [];
  }

  async function callback(req, res) {
    const back = msg => res.redirect(302, `/?login_error=${encodeURIComponent(msg)}`);
    try {
      const c = config();
      if (!c.enabled) return back('Anmeldung mit Microsoft ist nicht eingeschaltet');
      if (req.query.error) return back(String(req.query.error_description || req.query.error).slice(0, 300));
      const p = pending.get(String(req.query.state || ''));
      if (!p) return back('Anmeldung abgelaufen – bitte erneut versuchen');
      pending.delete(String(req.query.state));
      const d = await discover(c);
      const form = new URLSearchParams({
        client_id: c.clientId, client_secret: secretOf(), grant_type: 'authorization_code', code: String(req.query.code || ''),
        redirect_uri: c.redirectUri, code_verifier: p.verifier, scope: 'openid profile email User.Read'
      }).toString();
      const tr = await request(d.doc.token_endpoint, { method: 'POST', timeout: 10000, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form });
      const tokens = tr.json();
      if (tr.status >= 400 || !tokens.id_token) return back(tokens.error_description || tokens.error || `Token-Abruf fehlgeschlagen (HTTP ${tr.status})`);
      // Schlüsselwechsel bei Microsoft: bei unbekanntem/ungültigem Schlüssel einmal neu laden
      let claims;
      try { claims = verifyIdToken(tokens.id_token, d, c, p.nonce); } catch (err) {
        if (!err.rekey) throw err;
        discovery = null;
        claims = verifyIdToken(tokens.id_token, await discover(c), c, p.nonce);
      }
      if (c.tenantId && !['common', 'organizations'].includes(c.tenantId) && claims.tid && claims.tid !== c.tenantId && !/[^0-9a-f-]/i.test(c.tenantId)) {
        return back('Falscher Microsoft-Tenant');
      }
      const groups = await groupsOf(claims, tokens.access_token, c);
      const user = onLogin(claims, groups, req);
      startSession(req, res, user, 'entra');
      req.iam = { user };
      audit(req, 'Angemeldet', `Microsoft Entra ID (${groups.length} Gruppen)`);
      res.redirect(302, '/');
    } catch (err) {
      logger.warn?.(`Entra-Anmeldung: ${err.message}`);
      audit(req, 'Anmeldung fehlgeschlagen (Microsoft)', err.message);
      back(err.message);
    }
  }

  return { config, publicConfig, saveConfig, loginOption, start, callback, test };
}
