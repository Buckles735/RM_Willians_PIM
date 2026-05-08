// Local dev API server.
//
// Two modes, switched via the RMW_PIM_LIVE env var:
//
//   MOCK MODE (default):   in-memory canned products. Instant, no network.
//   LIVE MODE (RMW_PIM_LIVE=1):  actually scrapes www.rmwilliams.com.au,
//                                parses JSON-LD with the same code path
//                                Vercel will use, persists to data/scraped.json.
//
// AI calls in either mode return canned R.M.Williams-voiced rewrites unless
// you also set ANTHROPIC_API_KEY, in which case real Claude calls go through.
//
//   node scripts/dev-server.mjs
//   RMW_PIM_LIVE=1 node scripts/dev-server.mjs
//   RMW_PIM_LIVE=1 RMW_PIM_MAX_PRODUCTS=50 node scripts/dev-server.mjs
//   RMW_PIM_LIVE=1 RMW_PIM_FETCH_VARIANTS=1 node scripts/dev-server.mjs
//   ANTHROPIC_API_KEY=sk-ant-... node scripts/dev-server.mjs
//
// Vite (npm run dev) is configured to proxy /api → :3000.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePdp, normaliseProduct } from '../src/sfcc-scraper.js';
import { classifyProduct } from '../src/constants.js';

const __dirname  = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR   = path.resolve(__dirname, '..', 'data');
const CACHE_FILE = path.join(DATA_DIR, 'scraped.json');

const PORT     = Number(process.env.PORT || 3000);
const PASSWORD = process.env.RMW_PIM_PASSWORD || 'demo';
const LIVE     = process.env.RMW_PIM_LIVE === '1';
const MAX_PRODUCTS    = Number(process.env.RMW_PIM_MAX_PRODUCTS || 25);
const FETCH_VARIANTS  = process.env.RMW_PIM_FETCH_VARIANTS === '1';
const RATE_LIMIT_MS   = Number(process.env.RMW_PIM_RATE_LIMIT_MS || 700);
const USER_AGENT      = 'RMW-PIM-Dev/0.1 (+contact@example.com)';
const RMW_BASE        = 'https://www.rmwilliams.com.au';
const SFCC_SITE_ID    = 'RMWilliams-AU';
const SFCC_LOCALE     = 'en_AU';
const ANTHROPIC_KEY   = process.env.ANTHROPIC_API_KEY || '';

fs.mkdirSync(DATA_DIR, { recursive: true });

// ─── in-memory state ───────────────────────────────────────────────
const state = {
  products: loadCache(),
  scrapeMeta: loadCacheMeta(),
  enrichments: new Map(),
  scrapeLog: [],
};

function loadCache() {
  try {
    if (!fs.existsSync(CACHE_FILE)) return [];
    const json = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
    return Array.isArray(json.products) ? json.products : [];
  } catch { return []; }
}
function loadCacheMeta() {
  try {
    if (!fs.existsSync(CACHE_FILE)) return null;
    const json = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
    return json.scrapeMeta || null;
  } catch { return null; }
}
function saveCache() {
  fs.writeFileSync(CACHE_FILE, JSON.stringify({
    products: state.products,
    scrapeMeta: state.scrapeMeta,
    savedAt: new Date().toISOString(),
  }, null, 2));
}

// ─── canned mock catalogue (mock mode only) ───────────────────────
const MOCK_PRODUCTS = [
  {
    master_sku: 'B543-MASTER', id: 'B543-MASTER', handle: 'comfort-craftsman',
    title: 'Comfort Craftsman Boot', vendor: 'R.M.Williams',
    productType: 'Boots', _ai_dept: 'boots',
    breadcrumbs: ['Men', 'Boots', 'Comfort Craftsman'],
    tags: ['boots', 'craftsman', 'whole-cut', 'goodyear'],
    url: 'https://www.rmwilliams.com.au/p/comfort-craftsman',
    img: 'https://images.unsplash.com/photo-1605812860427-4024433a70fd?w=800',
    images: [
      { src: 'https://images.unsplash.com/photo-1605812860427-4024433a70fd?w=800', alt: 'Comfort Craftsman side', position: 0 },
      { src: 'https://images.unsplash.com/photo-1542838686-37da4a9fd1b3?w=800', alt: 'Comfort Craftsman top', position: 1 },
    ],
    description: 'Whole-cut leather boot, made in Adelaide. Goodyear-welted construction with a removable comfort insole.',
    price: '595.00', priceNum: 595, priceRange: '595.00', currency: 'AUD',
    availability: 'InStock', inStockCount: 3, variantCount: 6,
    sizes: ['9', '10', '11'], widths: ['G', 'H'], colours: ['Chestnut'],
    review_rating: 4.7, review_count: 812, storeId: 'au',
    variants: [
      { sku: 'B543-9-G',  master_sku: 'B543-MASTER', size: '9',  width: 'G', price: 595, available: 1, availability_message: 'In Stock' },
      { sku: 'B543-9-H',  master_sku: 'B543-MASTER', size: '9',  width: 'H', price: 595, available: 0, availability_message: 'Out of Stock' },
      { sku: 'B543-10-G', master_sku: 'B543-MASTER', size: '10', width: 'G', price: 595, available: 1, availability_message: 'In Stock' },
      { sku: 'B543-10-H', master_sku: 'B543-MASTER', size: '10', width: 'H', price: 595, available: 1, availability_message: 'In Stock' },
      { sku: 'B543-11-G', master_sku: 'B543-MASTER', size: '11', width: 'G', price: 595, available: 0, availability_message: 'Out of Stock' },
      { sku: 'B543-11-H', master_sku: 'B543-MASTER', size: '11', width: 'H', price: 595, available: 0, availability_message: 'Out of Stock' },
    ],
  },
  {
    master_sku: 'K901-MASTER', id: 'K901-MASTER', handle: 'dynamic-flex-craftsman',
    title: 'Dynamic Flex Craftsman Boot', vendor: 'R.M.Williams',
    productType: 'Boots', _ai_dept: 'boots',
    breadcrumbs: ['Men', 'Boots', 'Dynamic Flex Craftsman'],
    tags: ['boots', 'craftsman', 'flexible'],
    url: 'https://www.rmwilliams.com.au/p/dynamic-flex-craftsman',
    img: 'https://images.unsplash.com/photo-1520639888713-7851133b1ed0?w=800',
    images: [{ src: 'https://images.unsplash.com/photo-1520639888713-7851133b1ed0?w=800', alt: 'Dynamic Flex', position: 0 }],
    description: 'All-day comfort with a flexible sole. Yearling leather upper, cushioned EVA midsole.',
    price: '645.00', priceNum: 645, priceRange: '645.00', currency: 'AUD',
    availability: 'InStock', inStockCount: 2, variantCount: 3,
    sizes: ['8', '9', '10'], widths: [], colours: ['Black'],
    review_rating: 4.6, review_count: 511, storeId: 'au',
    variants: [
      { sku: 'K901-8',  master_sku: 'K901-MASTER', size: '8',  width: null, price: 645, available: 1 },
      { sku: 'K901-9',  master_sku: 'K901-MASTER', size: '9',  width: null, price: 645, available: 1 },
      { sku: 'K901-10', master_sku: 'K901-MASTER', size: '10', width: null, price: 645, available: 0 },
    ],
  },
  {
    master_sku: 'BLT-101', id: 'BLT-101', handle: '1-1-2-solid-hide-belt',
    title: '1 1/2" Solid Hide Belt', vendor: 'R.M.Williams',
    productType: 'Belts', _ai_dept: 'belts',
    breadcrumbs: ['Men', 'Leather Goods', 'Belts'],
    tags: ['belt', 'leather'],
    url: 'https://www.rmwilliams.com.au/p/1-1-2-solid-hide-belt',
    img: 'https://images.unsplash.com/photo-1624222247344-550fb60583dc?w=800',
    images: [{ src: 'https://images.unsplash.com/photo-1624222247344-550fb60583dc?w=800', alt: 'Solid hide belt', position: 0 }],
    description: 'Solid hide belt — single piece of yearling leather, brass buckle.',
    price: '149.00', priceNum: 149, priceRange: '149.00', currency: 'AUD',
    availability: 'InStock', inStockCount: 4, variantCount: 4,
    sizes: ['32', '34', '36', '38'], widths: [], colours: ['Chestnut'],
    review_rating: 4.8, review_count: 234, storeId: 'au',
    variants: [
      { sku: 'BLT-101-32', master_sku: 'BLT-101', size: '32', width: null, price: 149, available: 1 },
      { sku: 'BLT-101-34', master_sku: 'BLT-101', size: '34', width: null, price: 149, available: 1 },
      { sku: 'BLT-101-36', master_sku: 'BLT-101', size: '36', width: null, price: 149, available: 1 },
      { sku: 'BLT-101-38', master_sku: 'BLT-101', size: '38', width: null, price: 149, available: 1 },
    ],
  },
  {
    master_sku: 'SHT-204', id: 'SHT-204', handle: 'angus-shirt',
    title: 'Angus Shirt — Tailored Fit', vendor: 'R.M.Williams',
    productType: 'Shirts', _ai_dept: 'shirts',
    breadcrumbs: ['Men', 'Apparel', 'Shirts'],
    tags: [], // intentionally empty so the gap analysis flags this product
    url: 'https://www.rmwilliams.com.au/p/angus-shirt',
    img: null, images: [],
    description: 'Cotton shirt.', // intentionally too short — gap will flag
    price: '129.00', priceNum: 129, priceRange: '129.00', currency: 'AUD',
    availability: 'InStock', inStockCount: 0, variantCount: 5,
    sizes: ['S', 'M', 'L', 'XL', 'XXL'], widths: [], colours: ['White'], storeId: 'au',
    variants: [
      { sku: 'SHT-204-S',   master_sku: 'SHT-204', size: 'S',   width: null, price: 129, available: 0 },
      { sku: 'SHT-204-M',   master_sku: 'SHT-204', size: 'M',   width: null, price: 129, available: 0 },
      { sku: 'SHT-204-L',   master_sku: 'SHT-204', size: 'L',   width: null, price: 129, available: 0 },
      { sku: 'SHT-204-XL',  master_sku: 'SHT-204', size: 'XL',  width: null, price: 129, available: 0 },
      { sku: 'SHT-204-XXL', master_sku: 'SHT-204', size: 'XXL', width: null, price: 129, available: 0 },
    ],
  },
  {
    master_sku: 'WLT-77', id: 'WLT-77', handle: 'singleton-wallet',
    title: 'Singleton Wallet', vendor: 'R.M.Williams',
    productType: 'Wallets', _ai_dept: 'wallets',
    breadcrumbs: ['Men', 'Leather Goods', 'Wallets'],
    tags: ['wallet', 'leather', 'bifold'],
    url: 'https://www.rmwilliams.com.au/p/singleton-wallet',
    img: 'https://images.unsplash.com/photo-1627123424574-724758594e93?w=800',
    images: [{ src: 'https://images.unsplash.com/photo-1627123424574-724758594e93?w=800', alt: 'Singleton wallet', position: 0 }],
    description: 'Bifold wallet in yearling leather. Six card slots, two note compartments, contrast stitching.',
    price: '99.00', priceNum: 99, priceRange: '99.00', currency: 'AUD',
    availability: 'InStock', inStockCount: 1, variantCount: 1,
    sizes: [], widths: [], colours: ['Black'], storeId: 'au',
    variants: [{ sku: 'WLT-77', master_sku: 'WLT-77', size: null, width: null, price: 99, available: 1 }],
  },
];

// ─── live SFCC fetchers ───────────────────────────────────────────
let lastFetchAt = 0;
async function politeFetch(url, init = {}) {
  const wait = lastFetchAt + RATE_LIMIT_MS - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastFetchAt = Date.now();
  return fetch(url, {
    ...init,
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-AU,en;q=0.9',
      ...(init.headers || {}),
    },
    signal: init.signal || AbortSignal.timeout(20000),
  });
}

async function liveDiscoverProductUrls(log) {
  // Read /robots.txt to find the canonical sitemap URL(s)
  log.push(`Fetching ${RMW_BASE}/robots.txt`);
  let sitemapUrls = [];
  try {
    const r = await politeFetch(`${RMW_BASE}/robots.txt`);
    const txt = await r.text();
    sitemapUrls = [...txt.matchAll(/^Sitemap:\s*(.+)$/gim)].map(m => m[1].trim());
    log.push(`robots.txt listed ${sitemapUrls.length} sitemap(s)`);
  } catch (e) {
    log.push(`robots.txt fetch failed: ${e.message}`);
  }
  // Fallbacks
  if (!sitemapUrls.length) {
    sitemapUrls = [`${RMW_BASE}/sitemap_index.xml`, `${RMW_BASE}/sitemap.xml`];
  }

  // Walk sitemaps (BFS, follow nested sitemap indexes)
  const seen = new Set();
  const stack = [...sitemapUrls];
  const productUrls = new Set();

  while (stack.length && productUrls.size < MAX_PRODUCTS * 4) {
    const u = stack.pop();
    if (seen.has(u)) continue;
    seen.add(u);
    let xml;
    try {
      const r = await politeFetch(u);
      if (!r.ok) { log.push(`sitemap ${u} → HTTP ${r.status}`); continue; }
      xml = await r.text();
    } catch (e) { log.push(`sitemap ${u} fetch failed: ${e.message}`); continue; }

    log.push(`Parsed sitemap ${u} (${xml.length} bytes)`);
    const isIndex = xml.includes('<sitemapindex');
    const locs = [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)].map(m => m[1].trim());

    for (const loc of locs) {
      if (isIndex || loc.endsWith('.xml')) {
        if (!seen.has(loc)) stack.push(loc);
      } else if (loc.includes('/p/') && !loc.includes('/cart') && !loc.includes('/account')) {
        productUrls.add(loc);
      }
    }
  }

  const list = [...productUrls];
  log.push(`Discovered ${list.length} product URLs (capping at ${MAX_PRODUCTS})`);
  return list.slice(0, MAX_PRODUCTS);
}

async function liveScrapePdp(url, log) {
  let pathOnly = url;
  try { pathOnly = new URL(url).pathname; } catch {}
  const target = pathOnly.startsWith('http') ? pathOnly : `${RMW_BASE}${pathOnly}`;
  const r = await politeFetch(target);
  if (!r.ok) throw new Error(`HTTP ${r.status} on ${pathOnly}`);
  const html = await r.text();
  const parsed = parsePdp(html, target);
  if (!parsed.master_sku) throw new Error('no master_sku in JSON-LD');
  log.push(`✓ ${parsed.master_sku}: ${parsed.title || '(no title)'}`);

  let variants = [];
  if (FETCH_VARIANTS) {
    variants = await liveFetchVariants(parsed, log);
  } else {
    // Synthesise a single variant from the master record so the UI can render
    variants = [{
      sku: parsed.master_sku, master_sku: parsed.master_sku,
      size: null, color: null, width: null,
      price: parsed.priceNum ?? null,
      available: (parsed.availability || '').toLowerCase() === 'instock' ? 1 : 0,
      availability_message: parsed.availability || null,
    }];
  }

  const record = normaliseProduct(parsed, variants, 'au');
  record._ai_dept = classifyProduct(record);
  return record;
}

async function liveFetchVariants(parsed, log) {
  const masterPid = parsed.variation_hints?.master_pid || parsed.master_sku;
  const attrMap = parsed.variation_hints?.attribute_values || {};
  const keys = Object.keys(attrMap);
  if (!masterPid || !keys.length) {
    return [{
      sku: masterPid, master_sku: masterPid,
      size: null, color: null, width: null,
      price: parsed.priceNum ?? null,
      available: (parsed.availability || '').toLowerCase() === 'instock' ? 1 : 0,
      availability_message: parsed.availability || null,
    }];
  }
  // Cartesian product of attribute values
  const combos = [{}];
  for (const k of keys) {
    const next = [];
    for (const combo of combos) {
      for (const v of attrMap[k]) next.push({ ...combo, [k]: v });
    }
    combos.length = 0; combos.push(...next);
  }
  const out = [];
  const seen = new Set();
  for (const combo of combos) {
    const params = new URLSearchParams({ pid: masterPid, quantity: '1', ajax: 'true' });
    for (const [k, v] of Object.entries(combo)) params.set(`dwvar_${masterPid}_${k}`, v);
    const url = `${RMW_BASE}/on/demandware.store/Sites-${SFCC_SITE_ID}-Site/${SFCC_LOCALE}/Product-Variation?${params}`;
    try {
      const r = await politeFetch(url, { headers: { Accept: 'application/json' } });
      if (!r.ok) continue;
      const j = await r.json();
      const node = (function pick(n) {
        if (!n || typeof n !== 'object') return null;
        if (Array.isArray(n)) { for (const v of n) { const x = pick(v); if (x) return x; } return null; }
        if ('id' in n && ('available' in n || 'availability' in n || 'price' in n)) return n;
        for (const v of Object.values(n)) { const x = pick(v); if (x) return x; }
        return null;
      })(j);
      if (!node) continue;
      const sku = String(node.id || '').trim();
      if (!sku || seen.has(sku)) continue;
      seen.add(sku);
      out.push({
        sku, master_sku: masterPid,
        size: combo.size ?? null, color: combo.color ?? null, width: combo.width ?? null,
        price: typeof node.price === 'object' ? (node.price?.sales?.value ?? null) : node.price,
        available: node.available ? 1 : 0,
        availability_message: node.availability?.messages?.[0] ?? null,
      });
    } catch { /* skip */ }
  }
  log.push(`  → ${out.length} variants (${out.filter(v => v.available).length} in stock)`);
  return out;
}

// ─── tiny HTTP helpers ────────────────────────────────────────────
function readBody(req) {
  return new Promise(resolve => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      if (!body) return resolve({});
      try { resolve(JSON.parse(body)); } catch { resolve({}); }
    });
  });
}
function send(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-pim-password',
    ...extraHeaders,
  });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}
function isAuthed(req) {
  const cookie = req.headers.cookie || '';
  if (cookie.includes(`rmw_pim_session=${encodeURIComponent(PASSWORD)}`)) return true;
  if (req.headers['x-pim-password'] === PASSWORD) return true;
  return false;
}

// ─── routes ───────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname;

  if (req.method === 'OPTIONS') return send(res, 200, '');

  if (pathname === '/api/auth') {
    if (req.method === 'GET')    return send(res, 200, { authenticated: isAuthed(req), passwordRequired: true });
    if (req.method === 'POST') {
      const body = await readBody(req);
      if (body.password !== PASSWORD) return send(res, 401, { error: `Incorrect password (try "${PASSWORD}")` });
      return send(res, 200, { ok: true }, {
        'Set-Cookie': `rmw_pim_session=${encodeURIComponent(PASSWORD)}; HttpOnly; SameSite=Lax; Max-Age=2592000; Path=/`,
      });
    }
    if (req.method === 'DELETE') return send(res, 200, { ok: true }, { 'Set-Cookie': 'rmw_pim_session=; Max-Age=0; Path=/' });
  }
  if (!isAuthed(req)) return send(res, 401, { error: 'Unauthorized' });

  // ── /api/products
  if (pathname === '/api/products') {
    const store = url.searchParams.get('store') || 'au';
    if (req.method === 'GET') {
      return send(res, 200, {
        products: state.products,
        hasMore: false,
        total: state.products.length,
        store,
        meta: state.scrapeMeta,
      });
    }
    if (req.method === 'DELETE') {
      state.products = []; state.scrapeMeta = null;
      saveCache();
      return send(res, 200, { success: true });
    }
  }

  // ── /api/scrape — branches on LIVE vs MOCK
  if (pathname === '/api/scrape' && req.method === 'POST') {
    const body = await readBody(req);

    if (body.phase === 'discover') {
      state.scrapeLog = [];
      let productUrls;
      if (LIVE) {
        try {
          productUrls = await liveDiscoverProductUrls(state.scrapeLog);
        } catch (e) {
          return send(res, 500, { error: `live discover failed: ${e.message}` });
        }
      } else {
        productUrls = MOCK_PRODUCTS.map(p => p.url);
      }
      return send(res, 200, {
        phase: 'discover', store: 'au',
        sitemap: LIVE ? '(robots.txt + live sitemap)' : '(mock)',
        totalSitemapUrls: productUrls.length,
        productUrls,
        totalProducts: productUrls.length,
        log: state.scrapeLog.slice(-20),
      });
    }

    if (body.phase === 'scrape') {
      const startIdx = body.startIdx || 0;
      const batch = (body.urls || []).slice(startIdx, startIdx + (LIVE ? 3 : 2));
      let ok = 0, failed = 0;
      const errors = [];

      if (body.isFirst) { state.products = []; state.scrapeMeta = null; }

      for (const u of batch) {
        try {
          let record;
          if (LIVE) {
            record = await liveScrapePdp(u, state.scrapeLog);
          } else {
            record = MOCK_PRODUCTS.find(m => m.url === u);
          }
          if (!record) { failed++; errors.push({ url: u, err: 'not found' }); continue; }
          // Replace if same master_sku already in state
          state.products = state.products.filter(p => p.master_sku !== record.master_sku);
          state.products.push(record);
          ok++;
        } catch (e) {
          failed++;
          errors.push({ url: u, err: e.message });
          state.scrapeLog.push(`✗ ${u}: ${e.message}`);
        }
      }
      const nextIdx = startIdx + batch.length;
      const done = nextIdx >= (body.urls || []).length;
      if (done) {
        state.scrapeMeta = { totalProducts: state.products.length, scrapedAt: new Date().toISOString() };
        saveCache();
      } else {
        // Persist partway in case the user closes the tab
        saveCache();
      }
      return send(res, 200, {
        phase: 'scrape', done, processed: nextIdx, total: (body.urls || []).length,
        ok, failed, errors,
        log: state.scrapeLog.slice(-10),
      });
    }
  }

  // ── /api/enrichments
  if (pathname === '/api/enrichments') {
    if (req.method === 'GET') {
      const sku = url.searchParams.get('sku'), type = url.searchParams.get('type'), store = url.searchParams.get('store') || 'au';
      const data = state.enrichments.get(`${sku}|${type}|${store}`);
      return data ? send(res, 200, { data }) : send(res, 404, { data: null });
    }
    if (req.method === 'POST') {
      const body = await readBody(req);
      state.enrichments.set(`${body.sku}|${body.type}|${body.store || 'au'}`, body.data);
      return send(res, 200, { success: true });
    }
  }

  // ── /api/ai — real Claude if ANTHROPIC_API_KEY is set, otherwise canned
  if (pathname === '/api/ai' && req.method === 'POST') {
    const body = await readBody(req);
    if (ANTHROPIC_KEY) {
      try {
        const r = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': ANTHROPIC_KEY,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: 'claude-sonnet-4-5-20250929',
            max_tokens: body.maxTokens || 1200,
            system: body.system,
            messages: [{ role: 'user', content: body.user }],
          }),
        });
        if (!r.ok) return send(res, r.status, { error: `Claude ${r.status}: ${await r.text()}` });
        const data = await r.json();
        const text = data.content?.map(b => b.text || '').join('') || '';
        try {
          const clean = text.replace(/```json|```/g, '').trim();
          return send(res, 200, JSON.parse(clean));
        } catch { return send(res, 200, { _raw: text }); }
      } catch (e) {
        return send(res, 500, { error: e.message });
      }
    }
    // Canned response
    const userText = body.user || '';
    const titleHint = (userText.match(/Title:\s*(.+)/) || [])[1]?.trim() || 'product';
    let canned = {};
    if (body.system?.includes('senior copywriter')) {
      canned = {
        description: `The ${titleHint} is built in our Salisbury workshop from a single piece of yearling leather. Goodyear-welted construction means the boot can be re-soled, again and again. Whole-cut, side-seamless, finished by hand. Inside, a removable comfort insole takes the daily knock.`,
        shortDescription: `Whole-cut yearling boot, hand-finished in Adelaide.`,
        wordCount: 47,
        keyHighlights: ['Whole-cut leather', 'Goodyear welted', 'Made in Adelaide', 'Re-soleable for life'],
        tone: 'plainspoken, confident',
      };
    } else if (body.system?.includes('SEO and copywriting')) {
      canned = { title: `${titleHint} | R.M.Williams`, titleLength: `${titleHint} | R.M.Williams`.length, reasoning: 'Product type leads, brand follows, no filler.' };
    } else if (body.system?.includes('SEO specialist')) {
      canned = {
        metaDescription: `${titleHint} — yearling leather, made in Adelaide since 1932. Re-soleable for life. Shop at R.M.Williams.`,
        metaLength: 110, primaryKeywords: ['R.M.Williams', titleHint, 'leather boots', 'made in Australia'],
      };
    } else {
      canned = {
        tags: ['boots', 'whole-cut', 'goodyear-welted', 'yearling-leather', 'made-in-australia', 'craftsman', 'work-and-dress', 'chestnut'],
        leatherType: 'Yearling cattle hide',
        constructionNotes: 'Goodyear-welted, whole-cut upper, no side seam.',
        fitNotes: 'True to size; consider H width if you require additional toe-box room.',
        occasionTags: ['work', 'weekend', 'smart-casual'],
        colourFamily: 'Chestnut / brown',
        careInstructions: 'Brush after each wear, condition with leather cream every 2-3 months.',
      };
    }
    await new Promise(r => setTimeout(r, 600));
    return send(res, 200, canned);
  }

  // ── /api/scrape-log — surface live scraper progress for debugging
  if (pathname === '/api/scrape-log' && req.method === 'GET') {
    return send(res, 200, { log: state.scrapeLog.slice(-50) });
  }

  return send(res, 404, { error: `Not implemented in mock: ${pathname}` });
});

server.listen(PORT, () => {
  const banner = '─'.repeat(58);
  console.log(`\n  ${banner}`);
  console.log(`  R.M.Williams PIM — dev API on http://localhost:${PORT}`);
  console.log(`  ${banner}`);
  console.log(`  mode:           ${LIVE ? 'LIVE — will scrape rmwilliams.com.au' : 'MOCK — canned products'}`);
  console.log(`  ai:             ${ANTHROPIC_KEY ? 'real Claude (ANTHROPIC_API_KEY set)' : 'canned responses'}`);
  console.log(`  password:       "${PASSWORD}"`);
  if (LIVE) {
    console.log(`  max products:   ${MAX_PRODUCTS}   (RMW_PIM_MAX_PRODUCTS)`);
    console.log(`  fetch variants: ${FETCH_VARIANTS} (RMW_PIM_FETCH_VARIANTS=1 to enable — slower)`);
    console.log(`  rate limit:     ${RATE_LIMIT_MS}ms between requests`);
  }
  console.log(`  cache file:     ${path.relative(process.cwd(), CACHE_FILE)} (${state.products.length} products preloaded)`);
  console.log(`  ${banner}`);
  console.log(`\n  Then in another terminal:  npm run dev`);
  console.log(`  Open:                      http://localhost:5173\n`);
});
