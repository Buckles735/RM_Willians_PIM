// Shared auth middleware. Accepts either:
//   1. httpOnly session cookie set by POST /api/auth (browser sessions)
//   2. x-pim-password header (CLI / server-to-server)
//
// If RMW_PIM_PASSWORD is unset, we run in dev mode (open access).

const COOKIE_NAME = 'rmw_pim_session';

function parseCookies(cookieHeader = '') {
  const cookies = {};
  cookieHeader.split(';').forEach(part => {
    const [key, ...val] = part.trim().split('=');
    if (key) cookies[key.trim()] = decodeURIComponent(val.join('='));
  });
  return cookies;
}

export function isAuthenticated(req) {
  const expected = process.env.RMW_PIM_PASSWORD;
  if (!expected) return true; // dev mode

  const cookies = parseCookies(req.headers.cookie || '');
  if (cookies[COOKIE_NAME] === expected) return true;
  if (req.headers['x-pim-password'] === expected) return true;
  return false;
}

export function requireAuth(req, res) {
  if (isAuthenticated(req)) return true;
  res.status(401).json({ error: 'Unauthorized' });
  return false;
}

export function setCorsHeaders(res, req) {
  res.setHeader('Access-Control-Allow-Origin', req?.headers?.origin || '*');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-pim-password');
  res.setHeader('Content-Type', 'application/json');
}

export const COOKIE = COOKIE_NAME;
