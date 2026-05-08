# R.M.Williams PIM

A multi-store Product Information Manager for R.M.Williams, built on the same architecture as the Camilla PIM. The difference: instead of scraping Shopify's `products.json`, we scrape Salesforce Commerce Cloud (SFCC / SFRA) by walking the XML sitemap, parsing JSON-LD on each PDP, and walking the `Product-Variation` AJAX endpoint for per-SKU stock.

## Features (Phase 1)

- SFCC scraper — sitemap discovery, PDP JSON-LD parse, variant matrix from the SFCC `Product-Variation` endpoint
- Per-store Postgres schema (Neon) with `store_id` column namespacing
- Auth via httpOnly session cookie
- Dashboard — KPIs, top categories, scrape control with progress
- Products — search, filter by category, sort, in-stock view
- Product detail — image gallery, size × width variant matrix, gap analysis, AI rewrites for description / SEO title / meta / tags
- Settings — brand voice peek, danger-zone clear-store

Phase 2+ ports the rest: batch enrichment via Anthropic Message Batches API, SEO Brief, locks, redirects, image audit, PageSpeed, GSC + uplift, Google Ads, Meta Ads.

## Storefronts

| Store | Domain | Currency | SFCC site_id |
|-------|--------|----------|--------------|
| AU    | rmwilliams.com.au | AUD | RMWilliams-AU (verify on first scrape) |

Add more in `src/constants.js` → `STORES`.

## Architecture

```
rmw_pim_app/
├── api/                      # Vercel serverless (Node)
│   ├── _auth.js              # cookie / header auth middleware
│   ├── _db.js                # Neon connection + retry helper
│   ├── auth.js               # POST/DELETE/GET session
│   ├── proxy.js              # SFCC sitemap / PDP / variation passthrough
│   ├── scrape.js             # phase=discover then phase=scrape (per-batch)
│   ├── products.js           # CRUD, paginated GET
│   ├── enrichments.js        # AI output persistence per (sku, type)
│   └── ai.js                 # Claude single-message proxy (batch comes Phase 3)
├── migrations/
│   └── 0001_init.sql         # products / enrichments / scrape_meta / seo_brief
├── src/
│   ├── App.jsx               # Login, sidebar, dashboard, products, detail, settings
│   ├── main.jsx
│   ├── constants.js          # STORES, DEPTS, RMW brand, classifyProduct, computeGaps
│   ├── sfcc-scraper.js       # sitemap + PDP parse + variation walk
│   └── ai.js                 # Claude rewrite wrappers (description / title / meta / tags)
└── (vite + vercel config)
```

## Setup

See **SETUP.md** for the full sequence. The TL;DR:

1. Create a Neon Postgres database, run `migrations/0001_init.sql` against it.
2. Set Vercel env vars: `DATABASE_URL`, `ANTHROPIC_API_KEY`, optionally `RMW_PIM_PASSWORD`.
3. `npm install`
4. `vercel dev` (or `vercel deploy` for prod)

## Verifying SFCC config

After deploying, watch the network tab when you click a size swatch on a real PDP at rmwilliams.com.au. The request URL is shaped like:

```
/on/demandware.store/Sites-{SITE_ID}-Site/{LOCALE}/Product-Variation?...
```

Copy the `SITE_ID` and `LOCALE` into `src/constants.js → STORES[0].sfcc_site_id` / `sfcc_locale`. The defaults are best-guesses; if the variant matrix comes back empty, this is the first thing to check.

## Sister project

The `rmw_pim/` folder next to this one is a Python-only proof-of-concept that handles the scrape side end-to-end with SQLite + a self-contained HTML report. The JSON-LD and variation-endpoint logic in `rmw_pim_app/src/sfcc-scraper.js` is a JS port of the same code. Useful for offline experiments; not needed for the PIM itself.
