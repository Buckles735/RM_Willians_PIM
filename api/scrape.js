// Per-page scraper backend. Browser calls this once per "page" of work and
// loops until { done: true } is returned. No SSE, no long-running streams,
// stays well inside Vercel's 5-min function budget.
//
// Camilla's equivalent fetched ONE page from Shopify products.json and
// upserted 250 products. SFCC has no such endpoint, so a "page" here means
// "next batch of N product URLs from the sitemap, fetched + parsed +
// variant-walked + upserted". The browser remembers the URL list (returned
// from the first call) and passes a startIdx + count for subsequent calls.

import { isAuthenticated } from './_auth.js';
import { getDb, withRetry } from './_db.js';
import {
  discoverSitemap, crawlSitemap, filterProductUrls,
  parsePdp, fetchVariants, normaliseProduct,
} from '../src/sfcc-scraper.js';
import { classifyProduct } from '../src/constants.js';

// We're called server-side, but the scraper module flips behaviour based on
// `typeof window`. Force origin fetches by stashing a fake window on globalThis.
function isBrowser() { return typeof window !== 'undefined'; }

const STORE_DOMAINS = {
  au: 'www.rmwilliams.com.au',
};

const BATCH_SIZE = 5; // PDPs per request — keep small, each one fans out to many variation calls.

async function fetchPdp(storeId, urlOrPath) {
  const path = urlOrPath.startsWith('http') ? new URL(urlOrPath).pathname : urlOrPath;
  const target = `https://${STORE_DOMAINS[storeId]}${path}`;
  const r = await fetch(target, {
    headers: {
      'User-Agent': 'RMW-PIM/0.1 (+contact@example.com)',
      Accept: 'text/html,application/xhtml+xml',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} on ${path}`);
  return r.text();
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST')    return res.status(405).json({ error: 'POST only' });
  if (!isAuthenticated(req))    return res.status(401).json({ error: 'Unauthorized' });

  const { phase = 'discover', store = 'au', urls, startIdx = 0, isFirst = false } = req.body || {};
  if (!STORE_DOMAINS[store]) return res.status(400).json({ error: `Unknown store: ${store}` });

  try {
    // ── Phase 1: discover product URLs from the sitemap ──
    if (phase === 'discover') {
      const sitemapPath = await discoverSitemap(store);
      if (!sitemapPath) {
        return res.status(500).json({
          error: 'No sitemap found. Check /robots.txt for the correct path and edit api/proxy.js / src/sfcc-scraper.js SITEMAP_CANDIDATES.',
        });
      }
      const all = [];
      for await (const u of crawlSitemap(store, sitemapPath)) all.push(u);
      const productUrls = filterProductUrls(all);
      return res.status(200).json({
        phase: 'discover',
        store,
        sitemap: sitemapPath,
        totalSitemapUrls: all.length,
        productUrls,
        totalProducts: productUrls.length,
      });
    }

    // ── Phase 2: scrape next batch ──
    if (phase === 'scrape') {
      if (!Array.isArray(urls)) return res.status(400).json({ error: 'urls[] required' });

      const sql = getDb();

      if (isFirst) {
        await withRetry(() => sql`DELETE FROM products    WHERE store_id = ${store}`);
        await withRetry(() => sql`DELETE FROM scrape_meta WHERE store_id = ${store}`);
      }

      const batch = urls.slice(startIdx, startIdx + BATCH_SIZE);
      if (batch.length === 0) {
        await withRetry(() => sql`INSERT INTO scrape_meta (store_id, total_products) VALUES (${store}, ${urls.length})`);
        return res.status(200).json({ phase: 'scrape', done: true, processed: startIdx, total: urls.length });
      }

      let ok = 0, failed = 0;
      const errors = [];

      for (const url of batch) {
        try {
          const html    = await fetchPdp(store, url);
          const parsed  = parsePdp(html, url);
          if (!parsed.master_sku) { failed++; errors.push({ url, err: 'no master sku' }); continue; }

          const variants = await fetchVariants(store, parsed);
          const record   = normaliseProduct(parsed, variants, store);
          const dept     = classifyProduct(record);
          record._ai_dept = dept;

          const jsonStr = JSON.stringify(record);
          await withRetry(() => sql`
            INSERT INTO products (master_sku, store_id, data, ai_dept)
            VALUES (${record.master_sku}, ${store}, ${jsonStr}::jsonb, ${dept})
            ON CONFLICT (master_sku, store_id) DO UPDATE SET
              data       = EXCLUDED.data,
              ai_dept    = EXCLUDED.ai_dept,
              updated_at = NOW()
          `);
          ok++;
        } catch (err) {
          failed++;
          errors.push({ url, err: err.message });
        }
      }

      const nextIdx = startIdx + batch.length;
      return res.status(200).json({
        phase: 'scrape',
        done:  nextIdx >= urls.length,
        processed: nextIdx,
        total: urls.length,
        ok, failed, errors,
        store,
      });
    }

    return res.status(400).json({ error: `Unknown phase: ${phase}` });
  } catch (err) {
    console.error('Scrape error:', err.message);
    return res.status(500).json({ error: err.message });
  }
}
