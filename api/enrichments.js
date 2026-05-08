// AI enrichments — one row per (sku, type, store_id).
// type ∈ { 'description' | 'title' | 'meta' | 'tags' | ... }

import { getDb, withRetry } from './_db.js';
import { requireAuth, setCorsHeaders } from './_auth.js';

export default async function handler(req, res) {
  setCorsHeaders(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (!requireAuth(req, res)) return;

  try {
    const sql   = getDb();
    const store = req.query.store || req.body?.store || 'au';

    if (req.method === 'GET') {
      const { sku, type } = req.query;
      if (!sku || !type) return res.status(400).json({ error: 'sku and type required' });

      const rows = await withRetry(() => sql`
        SELECT data FROM enrichments
        WHERE sku = ${sku} AND type = ${type} AND store_id = ${store}
        LIMIT 1
      `);
      if (!rows.length) return res.status(404).json({ data: null });
      const data = typeof rows[0].data === 'string' ? JSON.parse(rows[0].data) : rows[0].data;
      return res.status(200).json({ data });
    }

    if (req.method === 'POST') {
      const { sku, type, data } = req.body || {};
      if (!sku || !type || !data) return res.status(400).json({ error: 'sku, type, data required' });

      const jsonStr = JSON.stringify(data);
      await withRetry(() => sql`
        INSERT INTO enrichments (sku, type, store_id, data)
        VALUES (${sku}, ${type}, ${store}, ${jsonStr}::jsonb)
        ON CONFLICT (sku, type, store_id) DO UPDATE SET
          data       = EXCLUDED.data,
          updated_at = NOW()
      `);
      return res.status(200).json({ success: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('Enrichments API error:', err);
    return res.status(500).json({ error: err.message });
  }
}
