// POST /api/auth        { password } → sets httpOnly cookie
// DELETE /api/auth                    → clears cookie
// GET  /api/auth                     → returns { authenticated, passwordRequired }

import { COOKIE, isAuthenticated, setCorsHeaders } from './_auth.js';

const COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 days

function checkPassword(provided) {
  const expected = process.env.RMW_PIM_PASSWORD;
  if (!expected) return true;
  return provided === expected;
}

export default async function handler(req, res) {
  setCorsHeaders(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'POST') {
    const { password } = req.body || {};
    if (!checkPassword(password)) return res.status(401).json({ error: 'Incorrect password' });
    const expected = process.env.RMW_PIM_PASSWORD || '';
    res.setHeader(
      'Set-Cookie',
      `${COOKIE}=${encodeURIComponent(expected)}; HttpOnly; Secure; SameSite=Strict; Max-Age=${COOKIE_MAX_AGE}; Path=/`
    );
    return res.status(200).json({ ok: true });
  }

  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; Secure; SameSite=Strict; Max-Age=0; Path=/`);
    return res.status(200).json({ ok: true });
  }

  if (req.method === 'GET') {
    return res.status(200).json({
      authenticated: isAuthenticated(req),
      passwordRequired: !!process.env.RMW_PIM_PASSWORD,
    });
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
