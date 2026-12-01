import supabase, { signInWithPasswordForClient } from '../config/supabase.js';
import { logger } from '../config/logger.js';

// @desc    Register a new user (Patient or Doctor)
// @route   POST /api/auth/signup
export const signup = async (req, res, next) => {
  const { email, password, role, name } = req.body;

  const ALLOWED_PUBLIC_ROLES = ['patient', 'student'];
  const safeRole = role || 'patient';
  if (!ALLOWED_PUBLIC_ROLES.includes(safeRole)) {
    return res.status(400).json({ error: 'Privileged role assignment is forbidden on public registration.' });
  }

  try {
    // 1. Sign up the user in Supabase Auth with unprivileged safeRole
    const { data: authData, error: authError } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: {
          name: name,
          role: safeRole
        }
      }
    });

    if (authError) throw authError;

    res.status(201).json({
      message: 'User registered successfully!',
      user: authData.user,
      session: authData.session
    });
  } catch (error) {
    next(error);
  }
};

// Seconds to tell the browser to wait when Supabase Auth itself throttles sign-ins.
const PROVIDER_RETRY_AFTER_SECONDS = 60;

/**
 * Maps a Supabase Auth sign-in error to a clean HTTP response.
 * 400/401 here are treated by the login limiter as failed attempts; 429/5xx are not.
 */
const loginErrorResponse = (error) => {
  const code = error?.code || '';
  const status = Number(error?.status) || 0;
  const message = String(error?.message || '');

  if (status === 429 || code === 'over_request_rate_limit' || /rate limit/i.test(message)) {
    return {
      status: 429,
      retryAfter: PROVIDER_RETRY_AFTER_SECONDS,
      body: {
        error: 'The sign-in service is busy right now. Please wait a minute and try again.',
        code: 'AUTH_PROVIDER_RATE_LIMITED',
        retryAfter: PROVIDER_RETRY_AFTER_SECONDS,
      },
    };
  }
  if (code === 'invalid_credentials' || /invalid login credentials/i.test(message)) {
    return { status: 401, body: { error: 'Invalid email or password.', code: 'INVALID_CREDENTIALS' } };
  }
  if (code === 'email_not_confirmed') {
    return { status: 403, body: { error: 'Please confirm your email address before signing in.', code: 'EMAIL_NOT_CONFIRMED' } };
  }
  if (code === 'user_banned') {
    return { status: 403, body: { error: 'This account has been disabled. Please contact the RUET Health Complex.', code: 'ACCOUNT_DISABLED' } };
  }
  if (status >= 400 && status < 500) {
    return { status, body: { error: message || 'Sign-in failed.', code: code || 'LOGIN_FAILED' } };
  }
  return { status: 502, body: { error: 'The sign-in service is unavailable. Please try again shortly.', code: 'AUTH_PROVIDER_ERROR' } };
};

// @desc    Login user
// @route   POST /api/auth/login
export const login = async (req, res, next) => {
  const email = String(req.body.email).trim().toLowerCase();
  const { password } = req.body;

  try {
    const { data, error } = await signInWithPasswordForClient({ email, password }, req.ip);

    if (error) {
      const { status, body, retryAfter } = loginErrorResponse(error);
      if (status === 429) {
        logger.warn(`[Auth] Supabase throttled sign-in (ip=${req.ip}). Consider SUPABASE_FORWARD_CLIENT_IP.`);
        res.set('Retry-After', String(retryAfter));
      } else if (status >= 500) {
        logger.error(`[Auth] Sign-in provider error: ${error.message}`);
      }
      return res.status(status).json(body);
    }

    res.status(200).json({
      message: 'Login successful',
      user: data.user,
      session: data.session
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Refresh session token
// @route   POST /api/auth/refresh
export const refreshToken = async (req, res, next) => {
  const { refresh_token } = req.body;

  if (!refresh_token) {
    return res.status(400).json({ error: 'Refresh token is required' });
  }

  try {
    const { data, error } = await supabase.auth.refreshSession({
      refresh_token,
    });

    if (error) throw error;

    res.status(200).json({
      message: 'Token refreshed successfully',
      session: data.session,
      user: data.user,
    });
  } catch (error) {
    res.status(401).json({ error: error.message || 'Invalid or expired refresh token' });
  }
};
