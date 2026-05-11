-- R.M.Williams PIM — content pages + URL audit (Phase 1.5)
-- Run via: psql "$DATABASE_URL" -f migrations/0002_content_and_audit.sql
--
-- Adds two tables that capture the rest of the scraped site beyond product
-- PDPs. content_pages stores brand stories, journal entries, help docs,
-- policy pages, etc. url_audit stores 4xx / 5xx URLs we encountered so the
-- team has an inventory of dead pages to redirect.
--
-- Safe to re-run — every CREATE uses IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS content_pages (
  id            SERIAL PRIMARY KEY,
  url           TEXT   NOT NULL,
  store_id      TEXT   NOT NULL DEFAULT 'au',
  title         TEXT,
  description   TEXT,
  body_text     TEXT,                    -- first ~3000 chars of visible body
  primary_image TEXT,
  page_type     TEXT,                    -- heuristic: journal / help / policy / brand / category / unknown
  data          JSONB  NOT NULL,         -- full record incl. all images, OG meta, etc.
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (url, store_id)
);

CREATE INDEX IF NOT EXISTS idx_content_store     ON content_pages(store_id);
CREATE INDEX IF NOT EXISTS idx_content_page_type ON content_pages(page_type, store_id);


CREATE TABLE IF NOT EXISTS url_audit (
  id            SERIAL PRIMARY KEY,
  url           TEXT   NOT NULL,
  store_id      TEXT   NOT NULL DEFAULT 'au',
  status_code   INTEGER,                  -- HTTP status from the upstream fetch
  reason        TEXT,                     -- e.g. 'http_410', 'no_product_jsonld', 'fetch_failed'
  error         TEXT,                     -- raw error message if any
  first_seen    TIMESTAMPTZ DEFAULT NOW(),
  last_seen     TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (url, store_id)
);

CREATE INDEX IF NOT EXISTS idx_audit_store        ON url_audit(store_id);
CREATE INDEX IF NOT EXISTS idx_audit_status_code  ON url_audit(status_code, store_id);
CREATE INDEX IF NOT EXISTS idx_audit_reason       ON url_audit(reason, store_id);
