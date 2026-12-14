/* Tend device authorization. Google refresh tokens stay on the auth server. */
(function () {
  'use strict';
  const endpoint = 'https://tend-drive-auth-iunz4j63jq-uc.a.run.app';
  const storageKey = 'tend-drive-device-session-v1';
  let cached = null;
  let restoring = null;
  let connecting = false;

  function storedSession() {
    return localStorage.getItem(storageKey);
  }

  function makeSession() {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  async function call(path, method, session) {
    const response = await fetch(endpoint + path, {
      method,
      headers: { Authorization: 'Bearer ' + session },
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(30000)
    });
    if (response.status === 401) {
      if (storedSession() === session) localStorage.removeItem(storageKey);
      cached = null;
      throw new Error('Google Drive needs to be reconnected.');
    }
    if (response.status === 202) return null;
    if (response.status === 204) return true;
    if (!response.ok) {
      if (response.status === 429) throw new Error('Please wait a moment before connecting again.');
      throw new Error('The Google Drive connection service could not respond. Try again shortly.');
    }
    return response.json();
  }

  async function getToken(force = false) {
    const session = storedSession();
    if (!session) return null;
    if (!force && cached && cached.session === session && cached.expires > Date.now() + 90000) {
      return { ...cached.data, expires_in: Math.floor((cached.expires - Date.now()) / 1000) };
    }
    if (restoring) return restoring;
    const job = (async () => {
      const data = await call('/session/token', 'POST', session);
      if (storedSession() !== session) return null;
      if (data) {
        if (!data.access_token || !Number.isFinite(Number(data.expires_in))) {
          throw new Error('Invalid Google Drive connection response.');
        }
        cached = { session, data, expires: Date.now() + Number(data.expires_in) * 1000 };
      }
      return data;
    })();
    restoring = job;
    try { return await job; }
    finally { if (restoring === job) restoring = null; }
  }

  async function connect() {
    if (connecting) throw new Error('Google sign-in is already open.');
    // Open immediately within the click so browsers allow the sign-in window.
    const popup = window.open('about:blank', '_blank', 'popup,width=520,height=700');
    if (!popup) throw new Error('Allow the Google sign-in popup, then try Connect Google Drive again.');
    connecting = true;
    cached = null;
    const previous = storedSession();
    const session = makeSession();
    localStorage.setItem(storageKey, session);
    try {
      const result = await call('/auth/start', 'POST', session);
      const authUrl = new URL(result.url);
      if (authUrl.origin !== 'https://accounts.google.com') throw new Error('Invalid Google sign-in address.');
      popup.location.href = authUrl.href;
      const deadline = Date.now() + 5 * 60 * 1000;
      while (Date.now() < deadline) {
        if (storedSession() !== session) throw new Error('The device connection changed. Try again.');
        const data = await getToken(true);
        if (data) {
          popup.close();
          if (previous) await call('/session', 'DELETE', previous).catch(() => {});
          return data;
        }
        if (popup.closed) throw new Error('Google sign-in was closed before it finished.');
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
      throw new Error('Google sign-in timed out. Try connecting again.');
    } catch (error) {
      await call('/session', 'DELETE', session).catch(() => {});
      if (storedSession() === session) {
        if (previous) localStorage.setItem(storageKey, previous);
        else localStorage.removeItem(storageKey);
      }
      throw error;
    } finally {
      connecting = false;
      if (!popup.closed) popup.close();
    }
  }

  async function disconnect() {
    const session = storedSession();
    if (session) await call('/session', 'DELETE', session);
    if (storedSession() === session) localStorage.removeItem(storageKey);
    cached = null;
  }

  window.tendBackendAuth = { connect, getToken, disconnect, hasSession: () => !!storedSession() };
})();
