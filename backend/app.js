import express from 'express';
import { createHash, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';

const scope = 'https://www.googleapis.com/auth/drive.appdata';
const lifetime = 180 * 24 * 60 * 60 * 1000;
export const hash = value => createHash('sha256').update(value).digest('base64url');
const random = () => randomBytes(32).toString('base64url');
const validKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

export function createApp({ db, clientId, clientSecret, encryptionKey, publicUrl, origin,
  fetchGoogle = fetch, now = Date.now }) {
  const key = Buffer.from(encryptionKey, 'base64');
  if (key.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY must encode 32 bytes');
  const redirectUri = new URL('/oauth/callback', publicUrl).href;
  const seal = value => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  };
  const open = text => {
    const data = Buffer.from(text, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]));
  };
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"
    });
    if (req.path === '/health' || req.path === '/oauth/callback') return next();
    if (req.get('origin') !== origin) return res.status(403).json({ error: 'Origin not allowed' });
    res.set({
      'Access-Control-Allow-Origin': origin, Vary: 'Origin',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'POST, DELETE, OPTIONS'
    });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: '2kb' }));
  app.get('/health', (req, res) => res.json({ ok: true }));
  const sessionRef = req => {
    const secret = req.get('authorization')?.replace(/^Bearer /, '');
    if (!validKey(secret)) return null;
    return db.collection('tendSessions').doc(hash(secret));
  };
  const tokenRequest = async body => {
    const response = await fetchGoogle('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...body }),
      signal: AbortSignal.timeout(20000)
    });
    const data = await response.json();
    if (!response.ok) {
      const error = new Error('Google authorization failed');
      error.invalidGrant = data.error === 'invalid_grant';
      throw error;
    }
    if (!data.access_token || !Number.isFinite(Number(data.expires_in))) throw new Error('Invalid Google response');
    return data;
  };
  app.post('/auth/start', async (req, res) => {
    const ref = sessionRef(req);
    if (!ref) return res.status(401).json({ error: 'Invalid device session' });
    const state = random(), verifier = random();
    await db.runTransaction(async transaction => {
      const previous = (await transaction.get(ref)).data();
      if (previous?.lastStart > now() - 30000) throw Object.assign(new Error('Try again shortly'), { status: 429 });
      transaction.set(ref, { lastStart: now(), expiresAt: new Date(now() + lifetime) }, { merge: true });
    });
    await db.collection('tendOAuthStates').doc(hash(state)).create({
      sessionId: ref.id, verifier, expiresAt: new Date(now() + 10 * 60 * 1000)
    });
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, response_type: 'code',
      scope, state, code_challenge: hash(verifier), code_challenge_method: 'S256',
      access_type: 'offline', prompt: 'consent select_account'
    }).toString();
    res.json({ url: url.href });
  });
  app.get('/oauth/callback', async (req, res) => {
    if (!validKey(req.query.state)) return res.status(400).send('Invalid sign-in state. Return to Tend and reconnect.');
    const stateRef = db.collection('tendOAuthStates').doc(hash(req.query.state));
    const pending = await db.runTransaction(async transaction => {
      const data = (await transaction.get(stateRef)).data();
      if (!data || data.expiresAt.toMillis() < now()) return null;
      transaction.delete(stateRef);
      return data;
    });
    if (!pending) return res.status(400).send('Sign-in expired or already used. Return to Tend and reconnect.');
    if (req.query.error || typeof req.query.code !== 'string') {
      return res.status(400).send('Google sign-in was cancelled. Return to Tend to try again.');
    }
    const tokens = await tokenRequest({
      code: req.query.code, code_verifier: pending.verifier,
      redirect_uri: redirectUri, grant_type: 'authorization_code'
    });
    if (!tokens.refresh_token || !(tokens.scope || '').split(' ').includes(scope)) {
      return res.status(400).send('Google Drive offline access was not granted. Return to Tend and reconnect.');
    }
    const response = await fetchGoogle('https://www.googleapis.com/drive/v3/about?fields=user(permissionId,emailAddress)', {
      headers: { Authorization: 'Bearer ' + tokens.access_token }, signal: AbortSignal.timeout(20000)
    });
    if (!response.ok) throw new Error('Google account lookup failed');
    const { user } = await response.json();
    if (!user?.permissionId) throw new Error('Missing Google account');
    const ref = db.collection('tendSessions').doc(pending.sessionId);
    const credentials = seal({
      refreshToken: tokens.refresh_token, accessToken: tokens.access_token,
      accessExpiresAt: now() + Number(tokens.expires_in) * 1000
    });
    await db.runTransaction(async transaction => {
      const existing = (await transaction.get(ref)).data();
      if (!existing || existing.expiresAt.toMillis() < now()) throw new Error('Device session expired');
      transaction.update(ref, {
        credentials, email: user.emailAddress || '', account: user.permissionId,
        expiresAt: new Date(now() + lifetime)
      });
    });
    res.type('html').send('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Tend connected</title><h1>Google Drive connected</h1><p>Close this tab and return to Tend.</p></html>');
  });
  app.post('/session/token', async (req, res) => {
    const ref = sessionRef(req);
    if (!ref) return res.status(401).json({ error: 'Reconnect Google Drive' });
    const snapshot = await ref.get(), data = snapshot.data();
    if (!data || data.expiresAt.toMillis() < now()) return res.status(401).json({ error: 'Reconnect Google Drive' });
    if (!data.credentials) return res.status(202).json({ pending: true });
    const credentials = open(data.credentials);
    if (credentials.accessExpiresAt < now() + 60000) {
      let renewed;
      try {
        renewed = await tokenRequest({ refresh_token: credentials.refreshToken, grant_type: 'refresh_token' });
      } catch (error) {
        if (!error.invalidGrant) throw error;
        await db.runTransaction(async transaction => {
          const current = (await transaction.get(ref)).data();
          if (current?.credentials === data.credentials) transaction.delete(ref);
        });
        return res.status(401).json({ error: 'Google access expired or was revoked. Reconnect Google Drive.' });
      }
      credentials.accessToken = renewed.access_token;
      credentials.accessExpiresAt = now() + Number(renewed.expires_in) * 1000;
      if (renewed.refresh_token) credentials.refreshToken = renewed.refresh_token;
      const updated = await db.runTransaction(async transaction => {
        const current = (await transaction.get(ref)).data();
        if (!current || current.credentials !== data.credentials) return false;
        transaction.update(ref, { credentials: seal(credentials) });
        return true;
      });
      if (!updated) return res.status(409).json({ error: 'Session changed. Retry.' });
    }
    res.json({
      access_token: credentials.accessToken,
      expires_in: Math.max(0, Math.floor((credentials.accessExpiresAt - now()) / 1000)),
      email: data.email, account: data.account
    });
  });
  app.delete('/session', async (req, res) => {
    const ref = sessionRef(req);
    if (!ref) return res.status(401).json({ error: 'Invalid device session' });
    await ref.delete();
    res.sendStatus(204);
  });
  app.use((error, req, res, next) => {
    // Keep credentials and Google response bodies out of application error logs.
    res.status(error.status || (error.type === 'entity.too.large' ? 413 : 500))
      .json({ error: error.status === 429 ? 'Try again shortly' : 'Unable to complete Google Drive connection. Try again.' });
  });
  return app;
}
