// Server-side Claude proxy. Keeps ANTHROPIC_API_KEY out of the browser.
// Phase 1 supports single messages only; batch endpoints come in Phase 3.

import { isAuthenticated } from './_auth.js';

const ANTHROPIC_API = 'https://api.anthropic.com/v1/messages';
const MODEL = 'claude-sonnet-4-5-20250929';

export const config = { api: { bodyParser: { sizeLimit: '10mb' } } };

function headers() {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY not set in Vercel environment variables');
  return {
    'Content-Type':      'application/json',
    'x-api-key':         key,
    'anthropic-version': '2023-06-01',
  };
}

function setCors(req, res) {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json');
}

export default async function handler(req, res) {
  setCors(req, res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST')    return res.status(405).json({ error: 'POST only' });
  if (!isAuthenticated(req))    return res.status(401).json({ error: 'Unauthorized' });

  const { system, user, maxTokens = 1200 } = req.body || {};
  if (!system || !user) {
    return res.status(400).json({ error: 'system and user prompts required' });
  }

  try {
    const upstream = await fetch(ANTHROPIC_API, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        model:      MODEL,
        max_tokens: maxTokens,
        system,
        messages: [{ role: 'user', content: user }],
      }),
    });

    if (!upstream.ok) {
      const err = await upstream.text();
      return res.status(upstream.status).json({ error: `Claude API ${upstream.status}: ${err}` });
    }

    const data = await upstream.json();
    const text = data.content?.map(b => b.text || '').join('') || '';

    // Parse JSON output if Claude returned it; otherwise pass through raw.
    try {
      const clean  = text.replace(/```json|```/g, '').trim();
      const parsed = JSON.parse(clean);
      return res.status(200).json(parsed);
    } catch {
      return res.status(200).json({ _raw: text });
    }
  } catch (err) {
    console.error('AI API error:', err.message);
    return res.status(500).json({ error: err.message });
  }
}
