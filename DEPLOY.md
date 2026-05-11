# Deploy R.M.Williams PIM to a live URL

End-to-end deployment checklist. Reading time: 2 minutes. Setup time: 15 minutes.

You'll end with a URL like `https://rmw-pim.vercel.app` you can share with the client. Everything below uses free tiers — no credit card needed.

## Prerequisites checklist

- [ ] **GitHub** — your repo already pushed (you did this earlier)
- [ ] **Neon** — Postgres host. Free tier is fine. https://neon.tech
- [ ] **Vercel** — function host. Free Hobby tier. https://vercel.com
- [ ] **Anthropic** — for AI rewrites. https://console.anthropic.com (you can deploy without this and add it later; AI buttons will just error)

## Step 1 — Create the Neon database (2 min)

1. Go to https://neon.tech → **Sign up** (use GitHub for one-click)
2. Create a new project. Name it `rmw-pim`. Region: pick whichever is closest to your Vercel region (default US East is fine).
3. After it's created, you'll land on the dashboard. Find the **Connection string** card → click the eye to reveal → click the copy icon. It looks like:

   ```
   postgresql://neondb_owner:abc123...@ep-xyz.us-east-1.aws.neon.tech/neondb?sslmode=require
   ```

   Save it — you'll need it twice.

4. Apply the schema. From your Mac terminal:

   ```bash
   cd ~/Documents/Claude/Projects/RM_Williams/rmw_pim_app
   psql "PASTE_NEON_STRING_HERE" -f migrations/0001_init.sql
   ```

   You should see four `CREATE TABLE` lines. If `psql` isn't installed, `brew install libpq && brew link --force libpq` first.

## Step 2 — Get an Anthropic API key (1 min)

1. Go to https://console.anthropic.com → log in
2. **API Keys** → **Create Key** → name it `rmw-pim` → copy it
3. Looks like `sk-ant-api03-...`. Save it.

You can skip this step initially — the app still works for scrape + gap analysis without AI. Add it later if/when you want the rewrite buttons live.

## Step 3 — Install the Vercel CLI (1 min)

```bash
npm install -g vercel
vercel login
```

Authorises via browser. Pick GitHub.

## Step 4 — Link and deploy (3 min)

From the app folder:

```bash
cd ~/Documents/Claude/Projects/RM_Williams/rmw_pim_app
vercel
```

It'll ask:

| Prompt | Answer |
|--------|--------|
| Set up and deploy? | **Y** |
| Which scope? | your account |
| Link to existing project? | **N** |
| Project name? | `rmw-pim` (or whatever you want — becomes the URL) |
| Directory? | `./` (just press Enter) |
| Modify settings? | **N** — it auto-detects Vite |

Vercel deploys a preview build. You'll get a URL like `rmw-pim-abc123.vercel.app`. At this stage the API will 500 — that's expected, no env vars yet.

## Step 5 — Set environment variables (3 min)

In Vercel dashboard:

1. Go to your `rmw-pim` project → **Settings** → **Environment Variables**
2. Add these three, with **Production / Preview / Development** all checked:

| Name | Value |
|------|-------|
| `DATABASE_URL` | the Neon connection string from Step 1 |
| `ANTHROPIC_API_KEY` | the Anthropic key from Step 2 (or leave unset for now) |
| `RMW_PIM_PASSWORD` | any password you want clients to use, e.g. `rmw-preview-2026` |

3. Click **Save** after each.

## Step 6 — Redeploy with env vars (1 min)

Env var changes don't take effect until the next deploy. Push the production build:

```bash
vercel deploy --prod
```

This builds against the new env vars and promotes to your primary URL. The output gives you the final URL — that's the one to share with the client. Looks like:

```
✅ Production: https://rmw-pim.vercel.app
```

## Step 7 — First scrape (5 min)

1. Open the production URL
2. Log in with the password you set
3. **Dashboard → Scrape catalogue**
4. The first scrape runs in two phases:
   - **discover** (~10 s) — pulls the sitemap, returns every PDP URL it finds
   - **scrape** (~5-15 min for a full catalogue) — your browser loops, calling `/api/scrape` once per batch of 3 PDPs

   You'll see the progress bar advance. Each /api/scrape call takes 20-40 s on Hobby tier because each PDP fans out to multiple Product-Variation calls for the size × width matrix.

5. When it's done, click **Products** — you'll see the full catalogue, filterable by category, sortable, with gap analysis on every product.

## Sharing with the client

- The URL: whatever Vercel gave you in Step 6.
- The password: whatever you set for `RMW_PIM_PASSWORD`.
- What they can do: browse products, see gap analysis per product, see size × width stock matrices, try AI rewrites (if you set the Anthropic key). All data is read-only on their end unless you give them admin write access (none of the current routes write back to RMW, only the local Postgres).

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| Build fails with "Cannot find module" | run `npm install` locally first to be sure it builds; commit the resulting `package-lock.json` and redeploy |
| `/api/products` 500 with "DATABASE_URL not set" | env var didn't take. Re-check Vercel settings, redeploy. |
| `/api/products` 500 with `relation "products" does not exist` | you skipped Step 1.4 — run the migration against Neon |
| `/api/scrape` times out at 60s | turn off variant fetching: set `RMW_PIM_FETCH_VARIANTS=0` in Vercel env vars and redeploy. Faster but no per-size stock matrix. |
| Scrape errors with "No master_sku in JSON-LD" | the SFCC `site_id` or PDP URL pattern is wrong. Inspect a live rmwilliams.com.au PDP in DevTools as described in SETUP.md step 8. |
| AI buttons return 401 / 500 | Anthropic key wrong or unset. Re-check `ANTHROPIC_API_KEY` in Vercel. |

## What's free, what costs

- **Neon free tier**: 0.5 GB storage, autoscaling compute, fine for this PIM
- **Vercel Hobby**: 100 GB bandwidth, 100 GB-hours function execution. Easily enough for a single catalogue.
- **Anthropic API**: pay-per-token. A full rewrite of every product description on a 500-product catalogue is roughly US$5-10. Per individual rewrite click is sub-cent.

## Next phase

Once the client has signed off on Phase 1, ping me with "let's do Phase 2" and we add: batch engine (rewrite all products in one go via Anthropic's Message Batches API), SEO Brief editor, image audit, PageSpeed Insights per PDP.
