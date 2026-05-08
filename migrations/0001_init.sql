-- R.M.Williams PIM — Neon Postgres schema (Phase 1)
-- Run via: psql $DATABASE_URL -f migrations/0001_init.sql
--
-- The schema mirrors Camilla PIM exactly so feature ports stay 1:1. The
-- difference is the source data: instead of Shopify products.json we ingest
-- Salesforce Commerce Cloud (SFCC / SFRA) JSON-LD scraped from PDPs.
--
-- Multi-store ready (store_id column on every row), seeded with a single
-- "au" row. Add UK / US / EU later by inserting rows + scraping.

CREATE TABLE IF NOT EXISTS products (
  id          SERIAL PRIMARY KEY,
  master_sku  TEXT   NOT NULL,            -- SFCC master / style ID (was shopify_id in Camilla)
  store_id    TEXT   NOT NULL DEFAULT 'au',
  data        JSONB  NOT NULL,            -- normalised PIM record
  ai_dept     TEXT,                       -- classification result (boots, shirts, ...)
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (master_sku, store_id)
);

CREATE TABLE IF NOT EXISTS enrichments (
  id         SERIAL PRIMARY KEY,
  sku        TEXT   NOT NULL,             -- master_sku of the product being enriched
  type       TEXT   NOT NULL,             -- 'description' | 'title' | 'meta' | 'tags' | ...
  store_id   TEXT   NOT NULL DEFAULT 'au',
  data       JSONB  NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (sku, type, store_id)
);

CREATE TABLE IF NOT EXISTS scrape_meta (
  id             SERIAL PRIMARY KEY,
  store_id       TEXT NOT NULL DEFAULT 'au',
  total_products INTEGER,
  scraped_at     TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_products_store      ON products(store_id);
CREATE INDEX IF NOT EXISTS idx_products_master_sku ON products(master_sku, store_id);
CREATE INDEX IF NOT EXISTS idx_products_ai_dept    ON products(ai_dept, store_id);
CREATE INDEX IF NOT EXISTS idx_enrichments_sku_type ON enrichments(sku, type, store_id);
CREATE INDEX IF NOT EXISTS idx_scrape_meta_store    ON scrape_meta(store_id);

-- SEO Brief — editable brand voice / SEO rules / category notes / keywords
-- (gets injected into batch prompts in later phases)
CREATE TABLE IF NOT EXISTS seo_brief (
  id         SERIAL PRIMARY KEY,
  store_id   VARCHAR(10) NOT NULL DEFAULT 'global',
  section    VARCHAR(50) NOT NULL,        -- 'brand_voice' | 'seo_rules' | 'category_notes' | 'keywords'
  content    TEXT        NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (store_id, section)
);
