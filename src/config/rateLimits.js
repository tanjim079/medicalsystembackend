/**
 * Rate-limit and proxy-trust configuration.
 *
 * Every value can be tuned with an environment variable on Render without a code change.
 * Windows are in minutes; limits are request counts per window.
 */

const int = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/**
 * Resolves Express's `trust proxy` setting.
 *
 * Render's proxy *appends* the connecting address to X-Forwarded-For instead of replacing it,
 * so trusting the whole header (`true`) would let a client spoof its IP by sending its own
 * X-Forwarded-For. Trusting a fixed number of hops uses the right-most entries, which are
 * written by Render and cannot be forged by the client.
 *
 * TRUST_PROXY accepts:
 *   - a hop count, e.g. "1" (default in production: Render's single proxy hop)
 *   - "false" / "0" to disable (default outside production: req.ip is the socket address)
 *   - a comma-separated list of trusted proxy IPs/CIDRs, e.g. "loopback, 10.0.0.0/8"
 * "true" is rejected because it is spoofable behind an appending proxy.
 */
export const resolveTrustProxy = (raw = process.env.TRUST_PROXY, nodeEnv = process.env.NODE_ENV) => {
  if (raw === undefined || raw.trim() === '') {
    return { value: nodeEnv === 'production' ? 1 : false };
  }
  const value = raw.trim().toLowerCase();
  if (value === 'false' || value === '0') return { value: false };
  if (value === 'true') {
    return { value: 1, warning: 'TRUST_PROXY=true is spoofable behind Render; trusting 1 hop instead.' };
  }
  if (/^\d+$/.test(value)) return { value: Number.parseInt(value, 10) };
  return { value: raw.split(',').map((s) => s.trim()).filter(Boolean) };
};

export const rateLimitConfig = {
  // General API traffic (dashboards fire several requests per page).
  api: {
    windowMinutes: int('RATE_LIMIT_API_WINDOW_MIN', 15),
    // Per signed-in session (keyed by access token), so users behind one campus NAT don't share a bucket.
    perSession: int('RATE_LIMIT_API_PER_SESSION', 1000),
    // Per anonymous client IP (public pages such as the doctor directory and test list).
    perAnonymousIp: int('RATE_LIMIT_API_PER_ANON_IP', 300),
    // Hard ceiling per IP across all traffic, sized for a shared university network.
    perIpCeiling: int('RATE_LIMIT_API_IP_CEILING', 6000),
  },
  // Failed logins only: successful sign-ins are not counted.
  login: {
    windowMinutes: int('RATE_LIMIT_LOGIN_WINDOW_MIN', 15),
    // One person guessing one account's password from one network.
    failuresPerAccountPerIp: int('RATE_LIMIT_LOGIN_FAILS_PER_ACCOUNT_IP', 5),
    // Distributed guessing against one account from many IPs.
    failuresPerAccount: int('RATE_LIMIT_LOGIN_FAILS_PER_ACCOUNT', 30),
    // Credential stuffing (many accounts) from one IP; generous for a shared campus network.
    failuresPerIp: int('RATE_LIMIT_LOGIN_FAILS_PER_IP', 100),
  },
  refresh: {
    windowMinutes: int('RATE_LIMIT_REFRESH_WINDOW_MIN', 15),
    perIp: int('RATE_LIMIT_REFRESH_PER_IP', 600),
  },
  signup: {
    windowMinutes: int('RATE_LIMIT_SIGNUP_WINDOW_MIN', 60),
    perIp: int('RATE_LIMIT_SIGNUP_PER_IP', 20),
  },
};
