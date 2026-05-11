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
  hasProductJsonLd, parseContentPage,
} from '../src/sfcc-scraper.js';
import { classifyProduct } from '../src/constants.js';

// We're called server-side, but the scraper module flips behaviour based on
// `typeof window`. Force origin fetches by stashing a fake window on globalThis.
function isBrowser() { return typeof window !== 'undefined'; }

const STORE_DOMAINS = {
  au: 'www.rmwilliams.com.au',
};

// PDPs per request. Each one fans out to as many as a dozen variation calls,
// so keep this conservative to stay inside Vercel's 60s Hobby-tier timeout.
const BATCH_SIZE = Number(process.env.RMW_PIM_BATCH_SIZE || 3);
const FETCH_VARIANTS = process.env.RMW_PIM_FETCH_VARIANTS !== '0'; // default on; set to '0' for fast first scrape

// Returns { status, ok, html, error } — never throws on HTTP errors so the
// orchestrator can route 410/404 responses to url_audit instead of treating
// them as scrape failures.
async function fetchPdp(storeId, urlOrPath) {
  const u = urlOrPath.startsWith('http') ? new URL(urlOrPath) : null;
  const pathQS = u ? u.pathname + u.search : urlOrPath;
  const target = `https://${STORE_DOMAINS[storeId]}${pathQS}`;
  try {
    const r = await fetch(target, {
      headers: {
        'User-Agent': 'RMW-PIM/0.1 (+contact@example.com)',
        Accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(15000),
    });
    const html = await r.text();
    return { status: r.status, ok: r.ok, html, error: null };
  } catch (e) {
    return { status: 0, ok: false, html: '', error: e.message };
  }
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
      // RMW has TWO valid product URL patterns:
      //   /{slug}.html             — newer style (Comfort Craftsman)
      //   /{slug}/{SKU}.html       — older style (Adelaide boot/B550K_DDW01)
      // So we keep the broader .html filter and just exclude non-product
      // content paths. The HTTP 410 dead URLs (e.g. /pocket-skirt/SK...) cost
      // a single failed fetch each — cheap.
      const productUrls = filterProductUrls(all, ['.html'], [
        '/cart', '/account', '/search', '/login', '/checkout', '/order',
        '/wishlist', '/gift-card', '/store-locator', '/find-store',
        '/help', '/about', '/contact', '/customer-service', '/faq',
        '/blog/', '/news/', '/journal/', '/article/', '/stories/',
        '/legal/', '/privacy', '/terms', '/policy', '/policies',
        '/sitemap', '/robots', '/payment/', '/Footer_',
        '/returns', '/shipping', '/care', '/sizing', '/size-guide',
        '/gift-cards', '/repairs', '/repair',
      ]);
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
        await withRetry(() => sql`DELETE FROM products       WHERE store_id = ${store}`);
        await withRetry(() => sql`DELETE FROM content_pages  WHERE store_id = ${store}`);
        await withRetry(() => sql`DELETE FROM url_audit      WHERE store_id = ${store}`);
        await withRetry(() => sql`DELETE FROM scrape_meta    WHERE store_id = ${store}`);
      }

      const batch = urls.slice(startIdx, startIdx + BATCH_SIZE);
      if (batch.length === 0) {
        await withRetry(() => sql`INSERT INTO scrape_meta (store_id, total_products) VALUES (${store}, ${urls.length})`);
        return res.status(200).json({ phase: 'scrape', done: true, processed: startIdx, total: urls.length });
      }

      let okProduct = 0, okContent = 0, dead = 0, failed = 0;
      const errors = [];

      for (const url of batch) {
        const fetched = await fetchPdp(store, url);

        // ── Branch A: HTTP failure (4xx/5xx/network) → url_audit ──
        if (!fetched.ok) {
          const reason = fetched.status
            ? `http_${fetched.status}`
            : (fetched.error?.includes('timeout') ? 'timeout' : 'fetch_failed');
          await withRetry(() => sql`
            INSERT INTO url_audit (url, store_id, status_code, reason, error, last_seen)
            VALUES (${url}, ${store}, ${fetched.status || null}, ${reason}, ${fetched.error || null}, NOW())
            ON CONFLICT (url, store_id) DO UPDATE SET
              status_code = EXCLUDED.status_code,
              reason      = EXCLUDED.reason,
              error       = EXCLUDED.error,
              last_seen   = NOW()
          `);
          dead++;
          continue;
        }

        // ── Branch B: 200 OK, has Product JSON-LD → products table ──
        if (hasProductJsonLd(fetched.html)) {
          try {
            const parsed = parsePdp(fetched.html, url);
            if (!parsed.master_sku) {
              // Got 200 + Product JSON-LD but no SKU — log as audit oddity, not a hard failure
              await withRetry(() => sql`
                INSERT INTO url_audit (url, store_id, status_code, reason, last_seen)
                VALUES (${url}, ${store}, 200, 'product_no_sku', NOW())
                ON CONFLICT (url, store_id) DO UPDATE SET reason = EXCLUDED.reason, last_seen = NOW()
              `);
              failed++;
              errors.push({ url, err: 'product without sku' });
              continue;
            }

            let variants;
            if (FETCH_VARIANTS) {
              variants = await fetchVariants(store, parsed);
            } else {
              variants = [{
                sku: parsed.master_sku, master_sku: parsed.master_sku,
                size: null, color: null, width: null,
                price: parsed.priceNum ?? null,
                available: (parsed.availability || '').toLowerCase() === 'instock' ? 1 : 0,
                availability_message: parsed.availability || null,
              }];
            }
            const record = normaliseProduct(parsed, variants, store);
            const dept = classifyProduct(record);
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
            okProduct++;
            continue;
          } catch (err) {
            failed++;
            errors.push({ url, err: err.message });
            continue;
          }
        }

        // ── Branch C: 200 OK, no Product JSON-LD → content_pages table ──
        try {
          const content = parseContentPage(fetched.html, url);
          const jsonStr = JSON.stringify(content);
          await withRetry(() => sql`
            INSERT INTO content_pages
              (url, store_id, title, description, body_text, primary_image, page_type, data)
            VALUES
              (${url}, ${store}, ${content.title || null}, ${content.description || null},
               ${content.body_text || null}, ${content.primary_image || null},
               ${content.page_type || 'unknown'}, ${jsonStr}::jsonb)
            ON CONFLICT (url, store_id) DO UPDATE SET
              title         = EXCLUDED.title,
              description   = EXCLUDED.description,
              body_text     = EXCLUDED.body_text,
              primary_image = EXCLUDED.primary_image,
              page_type     = EXCLUDED.page_type,
              data          = EXCLUDED.data,
              updated_at    = NOW()
          `);
          okContent++;
        } catch (err) {
          failed++;
          errors.push({ url, err: err.message });
        }
      }

      const nextIdx = startIdx + batch.length;
      const ok = okProduct + okContent;
      return res.status(200).json({
        phase: 'scrape',
        done:  nextIdx >= urls.length,
        processed: nextIdx,
        total: urls.length,
        ok, failed, errors,
        // Per-bucket breakdown so the UI can show "200 products, 150 content, 50 dead"
        ok_product: okProduct,
        ok_content: okContent,
        dead,
        store,
      });
    }

    return res.status(400).json({ error: `Unknown phase: ${phase}` });
  } catch (err) {
    console.error('Scrape error:', err.message);
    return res.status(500).json({ error: err.message });
  }
}
