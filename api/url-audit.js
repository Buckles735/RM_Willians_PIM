// URL audit — every 4xx/5xx response and weird oddity from the scrape.
// GET    /api/url-audit?store=au&offset=0&limit=2000  → paginated audit list
// DELETE /api/url-audit?store=au                       → wipe store's audit log

import { getDb, withRetry } from './_db.js';
import { requireAuth, setCorsHeaders } from './_auth.js';

const VALID_STORES = ['au'];

export default async function handler(req, res) {
  setCorsHeaders(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (!requireAuth(req, res)) return;

  const store = req.query.store || req.body?.store || 'au';
  if (!VALID_STORES.includes(store)) return res.status(400).json({ error: `Invalid store: ${store}` });

  try {
    const sql = getDb();

    if (req.method === 'GET') {
      const offset = parseInt(req.query.offset || '0', 10);
      const limit  = Math.min(parseInt(req.query.limit || '2000', 10), 2000);

      const total = await withRetry(() => sql`SELECT COUNT(*) AS n FROM url_audit WHERE store_id = ${store}`);
      const rows  = await withRetry(() => sql`
        SELECT url, status_code, reason, error, first_seen, last_seen
        FROM url_audit WHERE store_id = ${store}
        ORDER BY status_code, url
        LIMIT ${limit} OFFSET ${offset}
      `);

      // Aggregate per status code for the filter chips
      const statusCounts = await withRetry(() => sql`
        SELECT status_code, reason, COUNT(*) AS n
        FROM url_audit WHERE store_id = ${store}
        GROUP BY status_code, reason
        ORDER BY n DESC
      `);

      return res.status(200).json({
        urls: rows.map(r => ({
          url: r.url,
          status_code: r.status_code,
          reason: r.reason,
          error: r.error,
          first_seen: r.first_seen,
          last_seen: r.last_seen,
        })),
        hasMore: offset + limit < parseInt(total[0]?.n || 0, 10),
        total:   parseInt(total[0]?.n || 0, 10),
        statusCounts: statusCounts.map(c => ({
          status_code: c.status_code,
          reason: c.reason,
          count: parseInt(c.n, 10),
        })),
        store,
      });
    }

    if (req.method === 'DELETE') {
      await withRetry(() => sql`DELETE FROM url_audit WHERE store_id = ${store}`);
      return res.status(200).json({ success: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('URL audit API error:', err);
    return res.status(500).json({ error: err.message });
  }
}
