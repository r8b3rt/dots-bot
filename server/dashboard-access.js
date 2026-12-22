import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const deriveKey = promisify(scrypt);

const SESSION_COOKIE = 'dots_panel_session';
const SESSION_SECONDS = 3600;
const ATTEMPT_WINDOW_MS = 60_000;
const ATTEMPT_LIMIT = 5;
const LONG_WINDOW_MS = 60 * ATTEMPT_WINDOW_MS;
const LONG_LIMIT = 20;
const MAX_VERIFYING = 2;
const MAX_SESSIONS = 1024;

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function createDashboardAccess({ tokenHash, passwordHash }) {
  const passwordConfig = /^([a-f0-9]{32}):([a-f0-9]{64})$/.exec(passwordHash ?? '');
  const enabled = /^[a-f0-9]{64}$/.test(tokenHash ?? '') && Boolean(passwordConfig);
  const sessions = new Map();
  const attempts = [];
  let verifying = 0;
  const salt = passwordConfig && Buffer.from(passwordConfig[1], 'hex');
  const expected = passwordConfig && Buffer.from(passwordConfig[2], 'hex');

  function sessionKey(req) {
    const value = (req.headers.cookie ?? '').match(/(?:^|;\s*)dots_panel_session=([a-f0-9]{64})(?=;|$)/)?.[1];
    return value && hash(tokenHash + value);
  }

  function setCookie(req, res, value, maxAge) {
    const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https'
      || req.headers.host?.toLowerCase() === 'd03.projectset.ru' || req.headers.origin === 'https://d03.projectset.ru';
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`);
  }

  function getSession(req) {
    const key = sessionKey(req);
    const session = sessions.get(key);
    if (session?.expires > Date.now()) return session;
    if (session) sessions.delete(key);
  }

  function startSession(req, res, project) {
    const now = Date.now();
    for (const [key, session] of sessions) {
      if (session.expires <= now) sessions.delete(key);
    }
    sessions.delete(sessionKey(req));
    while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
    const value = randomBytes(32).toString('hex');
    sessions.set(hash(tokenHash + value), { expires: now + SESSION_SECONDS * 1000, project });
    setCookie(req, res, value, SESSION_SECONDS);
  }

  async function verifyPassword(res, password) {
    if (!passwordConfig) return 503;
    const now = Date.now();
    // Global rolling limits also cover distributed guesses behind a proxy:
    // never trust spoofable client-address headers.
    while (attempts.length && attempts[0] <= now - LONG_WINDOW_MS) attempts.shift();
    const recent = attempts.filter(at => at > now - ATTEMPT_WINDOW_MS);
    const retryAt = Math.max(
      recent.length >= ATTEMPT_LIMIT ? recent[0] + ATTEMPT_WINDOW_MS : now,
      attempts.length >= LONG_LIMIT ? attempts[0] + LONG_WINDOW_MS : now,
      verifying >= MAX_VERIFYING ? now + 1000 : now,
    );
    if (retryAt > now) {
      res.setHeader('Retry-After', Math.max(1, Math.ceil((retryAt - now) / 1000)));
      return 429;
    }
    // A non-string follows the same expensive path but can never authenticate.
    // The HTTP body budget limits inputs; no password-length rule is exposed.
    const valid = typeof password === 'string';
    attempts.push(now);
    verifying++;
    try {
      const actual = await deriveKey(valid ? password : '', salt, 32);
      return timingSafeEqual(actual, expected) && valid ? 200 : 401;
    } catch { return 503; }
    finally { verifying--; }
  }

  return {
    enabled,
    hasSession(req) {
      return Boolean(getSession(req));
    },
    hasProjectSession(req) {
      return getSession(req)?.project === true;
    },
    startTokenSession(req, res) {
      startSession(req, res, false);
    },
    async signIn(req, res, password) {
      const status = await verifyPassword(res, password);
      if (status !== 200) return status;
      if (!res.destroyed) startSession(req, res, true);
      return 200;
    },
    signOut(req, res) {
      sessions.delete(sessionKey(req));
      setCookie(req, res, '', 0);
    },
  };
}
