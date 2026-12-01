import crypto from 'node:crypto';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { rateLimitConfig } from '../config/rateLimits.js';
import { logger } from '../config/logger.js';

/**
 * Rate limiters (in-memory store; correct for a single Render instance — see README for
 * scaling to several instances with a shared store).
 *
 * Layering:
 *   /api/*            apiIpCeiling (every request, per IP, generous for campus NAT)
 *                     apiLimiter   (per signed-in session, or per IP when anonymous)
 *   /api/auth/login   three failure-only limiters (per account+IP, per account, per IP)
 *   /api/auth/refresh refreshLimiter, /api/auth/signup signupLimiter
 * The general limiters skip /auth/* so login traffic is never double-counted.
 */

const MINUTE = 60 * 1000;
const hash = (value) => crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 32);

// IPv6 addresses are grouped by /56 subnet so one host can't rotate addresses to evade limits.
export const clientIpKey = (req) => ipKeyGenerator(req.ip || req.socket?.remoteAddress || 'unknown');

const normalizedEmail = (req) => {
  const email = req.body?.email;
  return typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : null;
};

const bearerToken = (req) => {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token || null;
};

/** Consistent JSON 429 body; `retryAfter` (seconds) mirrors the Retry-After header. */
const jsonHandler = (code, message) => (req, res) => {
  const header = Number.parseInt(res.getHeader('Retry-After'), 10);
  const resetMs = req.rateLimit?.resetTime ? req.rateLimit.resetTime.getTime() - Date.now() : 0;
  const retryAfter = Number.isFinite(header) && header > 0 ? header : Math.max(1, Math.ceil(resetMs / 1000));
  if (code.startsWith('LOGIN')) {
    logger.warn(`[RateLimit] ${code} for ip=${req.ip}${normalizedEmail(req) ? ` account=${hash(normalizedEmail(req)).slice(0, 8)}` : ''}`);
  }
  res.status(429).json({ error: message, code, retryAfter });
};

const isAuthPath = (req) => req.path.startsWith('/auth/');
const isHealthPath = (req) => req.path === '/health';

const base = (windowMinutes) => ({
  windowMs: windowMinutes * MINUTE,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
});

/* ───────────── General API ───────────── */

export const createApiIpCeiling = (cfg = rateLimitConfig.api) => rateLimit({
  ...base(cfg.windowMinutes),
  identifier: 'api-ip',
  limit: cfg.perIpCeiling,
  skip: isHealthPath,
  keyGenerator: (req) => `ip:${clientIpKey(req)}`,
  handler: jsonHandler('API_RATE_LIMITED', 'Too many requests from your network. Please wait a moment and try again.'),
});

export const createApiLimiter = (cfg = rateLimitConfig.api) => rateLimit({
  ...base(cfg.windowMinutes),
  identifier: 'api',
  // Signed-in sessions get their own bucket; anonymous traffic is grouped by IP.
  limit: (req) => (bearerToken(req) ? cfg.perSession : cfg.perAnonymousIp),
  skip: (req) => isAuthPath(req) || isHealthPath(req),
  keyGenerator: (req) => {
    const token = bearerToken(req);
    return token ? `session:${hash(token)}` : `anon:${clientIpKey(req)}`;
  },
  handler: jsonHandler('API_RATE_LIMITED', 'Too many requests. Please wait a moment and try again.'),
});

/* ───────────── Login (failed attempts only) ───────────── */

// Only wrong credentials or malformed submissions count. Successful sign-ins, our own 429s,
// and upstream errors (5xx, provider throttling) never use up a user's attempts.
const countsAsFailedLogin = (res) => res.statusCode === 400 || res.statusCode === 401;

const failedLoginOnly = {
  skipSuccessfulRequests: true,
  requestWasSuccessful: (req, res) => !countsAsFailedLogin(res),
};

const LOGIN_LOCKED_MESSAGE = 'Too many failed sign-in attempts. Please wait before trying again.';

export const createLoginLimiters = (cfg = rateLimitConfig.login) => [
  // Credential stuffing across many accounts from one IP (high, so a campus NAT is fine).
  rateLimit({
    ...base(cfg.windowMinutes),
    ...failedLoginOnly,
    identifier: 'login-ip',
    limit: cfg.failuresPerIp,
    keyGenerator: (req) => `login-ip:${clientIpKey(req)}`,
    handler: jsonHandler('LOGIN_RATE_LIMITED_IP', 'Too many failed sign-in attempts from your network. Please wait before trying again.'),
  }),
  // Distributed guessing against one account from many IPs.
  rateLimit({
    ...base(cfg.windowMinutes),
    ...failedLoginOnly,
    identifier: 'login-account',
    limit: cfg.failuresPerAccount,
    skip: (req) => !normalizedEmail(req),
    keyGenerator: (req) => `login-acct:${hash(normalizedEmail(req))}`,
    handler: jsonHandler('LOGIN_RATE_LIMITED_ACCOUNT', LOGIN_LOCKED_MESSAGE),
  }),
  // One person guessing one account from one network: the tightest limit, and it only affects that pair,
  // so other students on the same campus IP can still sign in.
  rateLimit({
    ...base(cfg.windowMinutes),
    ...failedLoginOnly,
    identifier: 'login-account-ip',
    limit: cfg.failuresPerAccountPerIp,
    keyGenerator: (req) => `login-acct-ip:${hash(`${normalizedEmail(req) || ''}|${clientIpKey(req)}`)}`,
    handler: jsonHandler('LOGIN_RATE_LIMITED', LOGIN_LOCKED_MESSAGE),
  }),
];

/* ───────────── Refresh & signup ───────────── */

export const createRefreshLimiter = (cfg = rateLimitConfig.refresh) => rateLimit({
  ...base(cfg.windowMinutes),
  identifier: 'refresh',
  limit: cfg.perIp,
  keyGenerator: (req) => `refresh:${clientIpKey(req)}`,
  handler: jsonHandler('REFRESH_RATE_LIMITED', 'Too many session refresh requests. Please wait a moment.'),
});

export const createSignupLimiter = (cfg = rateLimitConfig.signup) => rateLimit({
  ...base(cfg.windowMinutes),
  identifier: 'signup',
  limit: cfg.perIp,
  keyGenerator: (req) => `signup:${clientIpKey(req)}`,
  handler: jsonHandler('SIGNUP_RATE_LIMITED', 'Too many sign-up attempts. Please try again later.'),
});

// Shared instances used by the app.
export const apiIpCeiling = createApiIpCeiling();
export const apiLimiter = createApiLimiter();
export const loginLimiters = createLoginLimiters();
export const refreshLimiter = createRefreshLimiter();
export const signupLimiter = createSignupLimiter();
