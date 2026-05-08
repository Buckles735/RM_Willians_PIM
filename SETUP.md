# Setup — R.M.Williams PIM

## 1. Prerequisites

You'll need:

- **Node.js 18+** and **npm** (`brew install node` on macOS)
- A **Neon** account for Postgres (free tier is fine): https://neon.tech
- A **Vercel** account for hosting + serverless functions: https://vercel.com
- An **Anthropic** API key for AI rewrites: https://console.anthropic.com
- Optional: a **Vercel CLI** login (`npm i -g vercel && vercel login`)

## 2. Create the database

1. In Neon, create a new project. Copy the connection string (`postgresql://…`).
2. Apply the migration:

   ```bash
   psql "$DATABASE_URL" -f migrations/0001_init.sql
   ```

   You should see four `CREATE TABLE` and a few `CREATE INDEX` lines.

## 3. Configure environment variables

In Vercel → your project → Settings → Environment Variables, add:

| Name | Value | Required |
|------|-------|----------|
| `DATABASE_URL`         | the Neon connection string from step 2  | yes |
| `ANTHROPIC_API_KEY`    | your Anthropic API key                  | yes |
| `RMW_PIM_PASSWORD`     | a password to gate access (any string)  | recommended |

Locally, create `.env.local` in this directory with the same keys.

If `RMW_PIM_PASSWORD` is unset, the app runs in open mode — fine for local dev, never deploy to prod that way.

## 4. Install dependencies

```bash
cd rmw_pim_app
npm install
```

## 5. Run locally

```bash
vercel dev          # starts API on :3000
# in another tab:
npm run dev         # starts Vite on :5173, proxying /api → :3000
```

Open http://localhost:5173.

If you don't have the Vercel CLI, you can run a Vite-only dev server (`npm run dev`) — but `/api/*` routes will 404 until you deploy or run `vercel dev`.

## 6. Deploy

```bash
vercel deploy --prod
```

Vercel will build the Vite app, deploy the API routes as serverless functions, and give you a URL.

## 7. First scrape

1. Open the deployed site, log in if you set a password.
2. Go to the **Dashboard** tab.
3. Click **Scrape catalogue**.
4. The scraper runs in two phases:
   - **discover** — pulls `/sitemap_index.xml` and filters down to PDP URLs
   - **scrape** — fetches each PDP, parses JSON-LD, walks the variation endpoint, upserts to Postgres in batches of 5 PDPs per request (so each call stays inside Vercel's per-function timeout)

   The progress bar shows `processed / total`. The first scrape on a fresh DB usually takes a few minutes for a few hundred products.

## 8. Verifying SFCC config

If variants come back empty after your first scrape, the SFCC `site_id` or `locale_path` in `src/constants.js` is wrong. To find the real values:

1. Open any product page at `https://www.rmwilliams.com.au/p/...` in Chrome.
2. Open DevTools → Network → filter on `Product-Variation`.
3. Click any size or width swatch.
4. In the request URL `/on/demandware.store/Sites-{SITE_ID}-Site/{LOCALE}/Product-Variation?...` copy the values into `STORES[0].sfcc_site_id` and `STORES[0].sfcc_locale`.
5. Redeploy and re-scrape (or click **Settings → Clear store data** then **Scrape catalogue**).

## 9. Where stuff lives

- **Products** — `products.data` JSONB column. One row per (master_sku, store_id).
- **Variants** — embedded inside `products.data.variants` (an array). Per-variant stock is a 0/1 in the `available` field.
- **AI output** — `enrichments.data` JSONB column, keyed on (sku, type, store_id). Type is one of `description`, `title`, `meta`, `tags`.
- **Scrape runs** — `scrape_meta` row per scrape (one per store).
- **SEO brief** — `seo_brief` table is in the schema but unused in Phase 1; activates in Phase 3 when the Brief editor + batch engine ship.

## 10. What's next

Phase 2 adds: the Batch engine (Anthropic Message Batches), SEO Brief editor, image audit, PageSpeed Insights. Phase 3 brings GSC, Google Ads, Meta Ads. The schema and architecture are already shaped for them — pinging me with "let's do Phase 2" picks up where we left off.
