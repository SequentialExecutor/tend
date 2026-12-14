import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { createApp, hash } from './app.js';

function database() {
  const documents = new Map();
  const timestamp = data => Object.fromEntries(Object.entries(data).map(([key, value]) =>
    [key, value instanceof Date ? { toMillis: () => value.getTime() } : value]));
  const ref = path => ({
    id: path.split('/').at(-1),
    async get() { return { data: () => documents.get(path) }; },
    async create(data) { assert.ok(!documents.has(path)); documents.set(path, timestamp(data)); },
    async set(data, options) { documents.set(path, timestamp(options?.merge ? { ...documents.get(path), ...data } : data)); },
    async update(data) { assert.ok(documents.has(path)); documents.set(path, timestamp({ ...documents.get(path), ...data })); },
    async delete() { documents.delete(path); }
  });
  return {
    documents,
    collection(name) { return { doc: id => ref(name + '/' + id) }; },
    runTransaction(fn) {
      return fn({
        get: ref => ref.get(), set: (ref, data, opts) => ref.set(data, opts),
        update: (ref, data) => ref.update(data), delete: ref => ref.delete()
      });
    }
  };
}

test('OAuth device binding, encrypted storage, renewal, replay rejection and disconnect', async () => {
  const db = database(), origin = 'https://sequentialexecutor.github.io';
  const device = randomBytes(32).toString('base64url');
  let clock = 100000000, refreshes = 0, failRefresh = false;
  const app = createApp({
    db, origin, clientId: 'test-client', clientSecret: 'fake-secret',
    encryptionKey: randomBytes(32).toString('base64'),
    publicUrl: 'https://auth.example', now: () => clock,
    fetchGoogle: async (url, options) => {
      if (url.includes('/about?')) return { ok: true, json: async () => ({ user: { permissionId: 'account', emailAddress: 'test@example.com' } }) };
      const body = new URLSearchParams(options.body);
      if (body.get('grant_type') === 'refresh_token') {
        refreshes++;
        if (failRefresh) return { ok: false, json: async () => ({ error: 'invalid_grant' }) };
        return { ok: true, json: async () => ({ access_token: 'renewed-access', expires_in: 3600 }) };
      }
      assert.ok(body.get('code_verifier'));
      return { ok: true, json: async () => ({
        access_token: 'initial-access', refresh_token: 'private-refresh', expires_in: 3600,
        scope: 'https://www.googleapis.com/auth/drive.appdata'
      }) };
    }
  });
  const call = method => request(app)[method]('/session/token').set('Origin', origin).set('Authorization', 'Bearer ' + device);
  assert.equal((await request(app).post('/auth/start').set('Origin', 'https://evil.example')).status, 403);
  assert.equal((await call('post')).status, 401);
  const start = await request(app).post('/auth/start').set('Origin', origin).set('Authorization', 'Bearer ' + device);
  assert.equal(start.status, 200);
  const auth = new URL(start.body.url);
  assert.equal(auth.searchParams.get('access_type'), 'offline');
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  assert.equal((await call('post')).status, 202);
  const state = auth.searchParams.get('state');
  assert.equal((await request(app).get('/oauth/callback').query({ state: 'x'.repeat(43), code: 'fake' })).status, 400);
  assert.equal((await request(app).get('/oauth/callback').query({ state, code: 'fake' })).status, 200);
  assert.equal((await request(app).get('/oauth/callback').query({ state, code: 'fake' })).status, 400);
  const stored = db.documents.get('tendSessions/' + hash(device));
  assert.ok(!JSON.stringify(stored).includes('private-refresh'));
  const initial = await call('post');
  assert.equal(initial.body.access_token, 'initial-access');
  assert.equal(initial.body.email, 'test@example.com');
  clock += 3600000;
  const renewed = await call('post');
  assert.equal(renewed.body.access_token, 'renewed-access');
  assert.equal(refreshes, 1);
  assert.equal((await call('post')).body.access_token, 'renewed-access');
  assert.equal(refreshes, 1);
  failRefresh = true; clock += 3600000;
  assert.equal((await call('post')).status, 401);
  assert.ok(!db.documents.has('tendSessions/' + hash(device)));
  await db.collection('tendSessions').doc(hash(device)).set({ expiresAt: new Date(clock + 1000) });
  assert.equal((await request(app).delete('/session').set('Origin', origin).set('Authorization', 'Bearer ' + device)).status, 204);
  assert.equal((await call('post')).status, 401);
});
