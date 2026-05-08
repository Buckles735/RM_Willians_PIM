// CRUD for products. Per-store row separation via store_id column.
// GET    /api/products?store=au&offset=0&limit=2000 → paginated list + meta
// POST   /api/products                              → bulk upsert
// DELETE /api/products?store=au                     → wipe store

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

    if (req.method === 'POST') {
      const { products, replace = true, totalProducts } = req.body || {};
      if (!Array.isArray(products)) return res.status(400).json({ error: 'products array required' });

      if (replace) {
        await withRetry(() => sql`DELETE FROM products    WHERE store_id = ${store}`);
        await withRetry(() => sql`DELETE FROM scrape_meta WHERE store_id = ${store}`);
      }

      for (let i = 0; i < products.length; i += 50) {
        const chunk = products.slice(i, i + 50);
        for (const p of chunk) {
          const masterSku = p.master_sku || p.id;
          if (!masterSku) continue;
          const jsonStr = JSON.stringify(p);
          await withRetry(() => sql`
            INSERT INTO products (master_sku, store_id, data, ai_dept)
            VALUES (${masterSku}, ${store}, ${jsonStr}::jsonb, ${p._ai_dept || null})
            ON CONFLICT (master_sku, store_id) DO UPDATE SET
              data       = EXCLUDED.data,
              ai_dept    = EXCLUDED.ai_dept,
              updated_at = NOW()
          `);
        }
      }

      if (replace && totalProducts) {
        await withRetry(() => sql`INSERT INTO scrape_meta (store_id, total_products) VALUES (${store}, ${totalProducts})`);
      }

      return res.status(200).json({ success: true, totalProducts: products.length, store });
    }

    if (req.method === 'GET') {
      const offset = parseInt(req.query.offset || '0', 10);
      const limit  = Math.min(parseInt(req.query.limit || '2000', 10), 2000);

      const meta  = await withRetry(() => sql`SELECT * FROM scrape_meta WHERE store_id = ${store} ORDER BY id DESC LIMIT 1`);
      const total = await withRetry(() => sql`SELECT COUNT(*) AS n FROM products WHERE store_id = ${store}`);
      const rows  = await withRetry(() => sql`
        SELECT data, ai_dept
        FROM products WHERE store_id = ${store}
        ORDER BY id LIMIT ${limit} OFFSET ${offset}
      `);

      const products = rows.map(row => {
        const p = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
        if (row.ai_dept) p._ai_dept = row.ai_dept;
        return p;
      });

      return res.status(200).json({
        products,
        hasMore: offset + limit < parseInt(total[0]?.n || 0, 10),
        total:   parseInt(total[0]?.n || 0, 10),
        store,
        meta: meta.length ? {
          totalProducts: meta[0].total_products,
          scrapedAt:     meta[0].scraped_at,
        } : null,
      });
    }

    if (req.method === 'DELETE') {
      await withRetry(() => sql`DELETE FROM products    WHERE store_id = ${store}`);
      await withRetry(() => sql`DELETE FROM scrape_meta WHERE store_id = ${store}`);
      await withRetry(() => sql`DELETE FROM enrichments WHERE store_id = ${store}`);
      return res.status(200).json({ success: true, message: `Cleared store: ${store}` });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('Products API error:', err);
    return res.status(500).json({ error: err.message });
  }
}
