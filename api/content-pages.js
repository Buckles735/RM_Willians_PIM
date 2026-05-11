// CRUD for content pages (non-product .html responses captured during scrape).
// GET    /api/content-pages?store=au&offset=0&limit=2000  → paginated list
// DELETE /api/content-pages?store=au                       → wipe store's content
//
// Shape mirrors /api/products so the React side can reuse loaders.

import { getDb, withRetry } from './_db.js';
import { requireAuth, setCorsHeaders } from './_auth.js';

export const config = { api: { bodyParser: { sizeLimit: '10mb' } } };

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
      const pageType = req.query.page_type;

      const total = pageType
        ? await withRetry(() => sql`SELECT COUNT(*) AS n FROM content_pages WHERE store_id = ${store} AND page_type = ${pageType}`)
        : await withRetry(() => sql`SELECT COUNT(*) AS n FROM content_pages WHERE store_id = ${store}`);

      const rows = pageType
        ? await withRetry(() => sql`
            SELECT url, title, description, body_text, primary_image, page_type, data, updated_at
            FROM content_pages WHERE store_id = ${store} AND page_type = ${pageType}
            ORDER BY id LIMIT ${limit} OFFSET ${offset}
          `)
        : await withRetry(() => sql`
            SELECT url, title, description, body_text, primary_image, page_type, data, updated_at
            FROM content_pages WHERE store_id = ${store}
            ORDER BY id LIMIT ${limit} OFFSET ${offset}
          `);

      // Aggregate counts per page_type for the filter chips
      const typeCounts = await withRetry(() => sql`
        SELECT page_type, COUNT(*) AS n
        FROM content_pages WHERE store_id = ${store}
        GROUP BY page_type ORDER BY n DESC
      `);

      return res.status(200).json({
        pages: rows.map(r => ({
          url: r.url,
          title: r.title,
          description: r.description,
          body_text: r.body_text,
          primary_image: r.primary_image,
          page_type: r.page_type,
          updated_at: r.updated_at,
          data: typeof r.data === 'string' ? JSON.parse(r.data) : r.data,
        })),
        hasMore: offset + limit < parseInt(total[0]?.n || 0, 10),
        total:   parseInt(total[0]?.n || 0, 10),
        typeCounts: typeCounts.map(c => ({ page_type: c.page_type, count: parseInt(c.n, 10) })),
        store,
      });
    }

    if (req.method === 'DELETE') {
      await withRetry(() => sql`DELETE FROM content_pages WHERE store_id = ${store}`);
      return res.status(200).json({ success: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('Content pages API error:', err);
    return res.status(500).json({ error: err.message });
  }
}
