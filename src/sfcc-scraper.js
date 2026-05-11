// Salesforce Commerce Cloud (SFCC / SFRA) scraper — Node + browser compatible.
//
// Camilla scraped Shopify's products.json. RMW runs SFCC, so we have to do
// it the harder way: pull the XML sitemap, fetch each PDP HTML, and pull
// the product schema out of the JSON-LD blob the SFRA reference architecture
// emits on every product page. Per-variant inventory comes from
// /on/demandware.store/Sites-{site}-Site/{locale}/Product-Variation, which
// returns availability + price for any combination of size / colour / width.
//
// Logic mirrors rmw_pim/pim/{sitemap,parser,variants}.py — keep them in sync.

import { STORES } from './constants.js';

// ─── helpers ────────────────────────────────────────────────────────────

function getStore(storeId) {
  return STORES.find(s => s.id === storeId) || STORES[0];
}

// In the browser we always go via the /api/proxy passthrough — the SFCC
// origin doesn't send CORS headers, and we want the Vercel CDN cache.
function viaProxy() {
  return typeof window !== 'undefined';
}

function proxyUrl(storeId, params) {
  const qs = new URLSearchParams({ store: storeId, ...params });
  return `/api/proxy?${qs}`;
}

function originUrl(storeId, path) {
  const store = getStore(storeId);
  return `${store.url}${path}`;
}

// ─── sitemap ────────────────────────────────────────────────────────────

// RMW serves its sitemap through an SFCC pipeline controller at
// /Sitemap?lang=en_AU (capital S, no .xml extension, locale as query
// param). We list the conventional .xml paths first as a generic
// fallback, then the RMW-specific one.
const SITEMAP_CANDIDATES = [
  '/sitemap_index.xml',
  '/sitemap.xml',
  '/sitemap-1.xml',
  '/Sitemap?lang=en_AU',
  '/Sitemap',
];

export async function discoverSitemap(storeId) {
  for (const path of SITEMAP_CANDIDATES) {
    const url = viaProxy()
      ? proxyUrl(storeId, { sitemap: path })
      : originUrl(storeId, path);
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const text = await res.text();
      if (text.includes('<urlset') || text.includes('<sitemapindex')) {
        return path;
      }
    } catch { /* try next */ }
  }
  return null;
}

// Walk a sitemap (or sitemap index) and yield every <loc> URL.
export async function* crawlSitemap(storeId, sitemapPath, maxDepth = 3) {
  const seen = new Set();
  const stack = [{ path: sitemapPath, depth: 0 }];

  while (stack.length) {
    const { path, depth } = stack.pop();
    if (seen.has(path) || depth > maxDepth) continue;
    seen.add(path);

    const url = viaProxy() ? proxyUrl(storeId, { sitemap: path }) : originUrl(storeId, path);
    let text;
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      text = await res.text();
    } catch { continue; }

    const isIndex = text.includes('<sitemapindex');
    const locs = [...text.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)].map(m => m[1].trim());
    for (const loc of locs) {
      // Normalise — sitemaps usually contain absolute URLs but some are relative
      const isXml = loc.endsWith('.xml');
      if (isIndex || isXml) {
        // Convert absolute URL to path so the next iteration uses the proxy too
        let nextPath = loc;
        try { nextPath = new URL(loc).pathname; } catch { /* relative */ }
        stack.push({ path: nextPath, depth: depth + 1 });
      } else {
        yield loc;
      }
    }
  }
}

// RMW's live catalogue uses a single-segment URL shape: /{slug}.html with
// no subdirectory. Everything with a subdirectory before .html is either a
// content page (/payment/Footer_payment.html) or a legacy product URL that
// returns 410 Gone (/pocket-skirt/SK8650101.html). We default to enforcing
// single-segment unless the caller opts out via allowSubdirectories=true.
export function filterProductUrls(urls, mustContain = ['/p/'], mustNotContain = ['/cart', '/account', '/search'], opts = {}) {
  const { singleSegmentHtmlOnly = false } = opts;
  const seen = new Set();
  const out = [];
  for (const u of urls) {
    if (mustContain.length && !mustContain.some(s => u.includes(s))) continue;
    if (mustNotContain.some(s => u.includes(s))) continue;
    if (singleSegmentHtmlOnly) {
      // Path must be exactly `/{slug}.html` — no subdirectories.
      let pathname;
      try { pathname = new URL(u, 'https://x').pathname; } catch { continue; }
      // Strip leading slash, must contain no further slash, must end .html
      const stripped = pathname.replace(/^\//, '');
      if (stripped.includes('/')) continue;
      if (!stripped.endsWith('.html')) continue;
    }
    if (seen.has(u)) continue;
    seen.add(u);
    out.push(u);
  }
  return out;
}

// ─── PDP HTML parsing ───────────────────────────────────────────────────

// Pull every JSON-LD blob out of an HTML string. Tolerant of HTML-entity-
// encoded JSON which SFCC occasionally emits.
export function extractJsonLd(html) {
  const blobs = [];
  const re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    let raw = m[1].trim();
    if (!raw) continue;
    try {
      blobs.push(JSON.parse(raw));
    } catch {
      const cleaned = raw.replace(/&quot;/g, '"').replace(/&amp;/g, '&');
      try { blobs.push(JSON.parse(cleaned)); } catch { /* skip */ }
    }
  }
  return blobs;
}

function* walk(node) {
  if (Array.isArray(node)) {
    for (const v of node) yield* walk(v);
  } else if (node && typeof node === 'object') {
    yield node;
    for (const v of Object.values(node)) {
      if (v && typeof v === 'object') yield* walk(v);
    }
  }
}

function toNumber(v) {
  if (v == null) return null;
  if (typeof v === 'number') return v;
  const s = String(v).replace(/[^\d.\-]/g, '');
  return s ? Number(s) : null;
}

function stripHtml(s) {
  if (!s) return s;
  return String(s).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

// Given an HTML page + URL, return a normalised PIM product record (mirrors
// the shape api/products.js stores in the products.data JSONB column).
export function parsePdp(html, url) {
  const blobs = extractJsonLd(html);

  const product = {
    url,
    images: [],
    breadcrumbs: [],
    variants: [],
    raw_jsonld: blobs,
    variation_hints: { master_pid: null, attribute_values: {}, variation_urls: [] },
  };

  for (const blob of blobs) {
    for (const node of walk(blob)) {
      const types = Array.isArray(node['@type'])
        ? node['@type'].map(t => String(t).toLowerCase())
        : (node['@type'] ? [String(node['@type']).toLowerCase()] : []);

      if (types.includes('product')) {
        product.title  = product.title  || node.name;
        product.master_sku = product.master_sku || node.sku || node.productID;
        product.description = product.description || stripHtml(node.description);
        const brand = node.brand;
        if (typeof brand === 'string') product.brand = product.brand || brand;
        else if (brand && brand.name) product.brand = product.brand || brand.name;

        const img = node.image;
        if (Array.isArray(img)) {
          for (let i = 0; i < img.length; i++) {
            if (typeof img[i] === 'string') {
              product.images.push({ src: img[i], alt: product.title || '', position: product.images.length });
              product.primary_image = product.primary_image || img[i];
            }
          }
        } else if (typeof img === 'string') {
          product.primary_image = product.primary_image || img;
          product.images.push({ src: img, alt: product.title || '', position: product.images.length });
        }

        const offers = node.offers;
        const offerNodes = Array.isArray(offers) ? offers : (offers ? [offers] : []);
        for (const off of offerNodes) {
          if (!off || typeof off !== 'object') continue;
          const price = toNumber(off.price ?? off.lowPrice);
          if (price != null) product.priceNum = product.priceNum ?? price;
          const high = toNumber(off.highPrice);
          if (high != null) product.compareAtPrice = product.compareAtPrice ?? high;
          product.currency = product.currency || off.priceCurrency;
          if (typeof off.availability === 'string') {
            product.availability = product.availability || off.availability.split('/').pop();
          }
        }

        const agg = node.aggregateRating;
        if (agg && typeof agg === 'object') {
          product.review_rating = product.review_rating ?? toNumber(agg.ratingValue);
          const rc = agg.reviewCount ?? agg.ratingCount;
          product.review_count = product.review_count ?? (rc != null ? Math.round(toNumber(rc)) : null);
        }
      } else if (types.includes('breadcrumblist')) {
        const items = Array.isArray(node.itemListElement) ? node.itemListElement : [];
        const crumbs = [];
        for (const it of items) {
          if (!it || typeof it !== 'object') continue;
          const target = it.item || it.name;
          let name = null;
          if (target && typeof target === 'object' && target.name) name = target.name;
          else if (typeof it.name === 'string') name = it.name;
          else if (typeof target === 'string') name = target;
          if (name) crumbs.push(String(name));
        }
        if (crumbs.length) product.breadcrumbs = crumbs;
      }
    }
  }

  // DOM-side enrichments — light and tolerant; we don't ship a real DOM
  // parser, just regex out the shapes SFRA tends to use.
  // master PID
  const pidMatch = html.match(/data-pid=["']([^"']+)["']/i)
                || html.match(/data-product-id=["']([^"']+)["']/i);
  if (pidMatch) product.variation_hints.master_pid = pidMatch[1];
  if (!product.master_sku && product.variation_hints.master_pid) {
    product.master_sku = product.variation_hints.master_pid;
  }

  // Variation attribute swatches: <button data-attr-type="size" data-attr-value="9">
  const swatchRe = /data-attr-type=["']([^"']+)["'][^>]*data-attr-value=["']([^"']+)["']/gi;
  let s;
  while ((s = swatchRe.exec(html))) {
    const type = s[1].toLowerCase();
    const val = s[2];
    if (!product.variation_hints.attribute_values[type]) {
      product.variation_hints.attribute_values[type] = [];
    }
    if (!product.variation_hints.attribute_values[type].includes(val)) {
      product.variation_hints.attribute_values[type].push(val);
    }
  }

  if (product.breadcrumbs.length >= 2) {
    product.primary_category = product.breadcrumbs[product.breadcrumbs.length - 2];
  }

  // ── Open Graph / Twitter / DOM fallbacks ──
  // RMW's older `/{slug}/{SKU}.html` PDPs emit a thin JSON-LD block (sku +
  // short description only) and put title, image, price, currency on the
  // OG meta tags instead. Pull those when JSON-LD didn't cover them.
  const metaContent = (regex) => {
    const m = html.match(regex);
    return m ? m[1].trim() : null;
  };

  if (!product.title) {
    product.title = metaContent(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
                 || metaContent(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i)
                 || metaContent(/<meta[^>]+name=["']twitter:title["'][^>]+content=["']([^"']+)["']/i)
                 || metaContent(/<title[^>]*>([^<]+)<\/title>/i);
  }

  if (!product.description) {
    product.description = metaContent(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)
                       || metaContent(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);
  }

  if (!product.primary_image) {
    const ogImg = metaContent(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)
               || metaContent(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i)
               || metaContent(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);
    if (ogImg) {
      product.primary_image = ogImg;
      // Avoid duplicating if it's already in the gallery
      if (!product.images.some(i => i.src === ogImg)) {
        product.images.unshift({ src: ogImg, alt: product.title || '', position: 0 });
      }
    }
  }

  // Additional og:image entries (some sites emit multiple)
  const ogImageRe = /<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/gi;
  let imgMatch;
  while ((imgMatch = ogImageRe.exec(html))) {
    const src = imgMatch[1];
    if (!product.images.some(i => i.src === src)) {
      product.images.push({ src, alt: product.title || '', position: product.images.length });
    }
  }

  if (product.priceNum == null) {
    const priceStr = metaContent(/<meta[^>]+property=["']product:price:amount["'][^>]+content=["']([^"']+)["']/i)
                  || metaContent(/<meta[^>]+property=["']og:price:amount["'][^>]+content=["']([^"']+)["']/i)
                  || metaContent(/<meta[^>]+itemprop=["']price["'][^>]+content=["']([^"']+)["']/i);
    const price = toNumber(priceStr);
    if (price != null) product.priceNum = price;
  }

  if (!product.currency) {
    product.currency = metaContent(/<meta[^>]+property=["']product:price:currency["'][^>]+content=["']([^"']+)["']/i)
                    || metaContent(/<meta[^>]+property=["']og:price:currency["'][^>]+content=["']([^"']+)["']/i)
                    || metaContent(/<meta[^>]+itemprop=["']priceCurrency["'][^>]+content=["']([^"']+)["']/i);
  }

  if (!product.availability) {
    const avail = metaContent(/<meta[^>]+property=["']product:availability["'][^>]+content=["']([^"']+)["']/i)
               || metaContent(/<meta[^>]+property=["']og:availability["'][^>]+content=["']([^"']+)["']/i);
    if (avail) {
      // Normalise "in stock" → "InStock"
      const a = avail.toLowerCase().replace(/[\s-]+/g, '');
      if (a.includes('instock')) product.availability = 'InStock';
      else if (a.includes('outofstock') || a.includes('discontinued')) product.availability = 'OutOfStock';
      else product.availability = avail;
    }
  }

  // Last-ditch: scan the DOM for product gallery images. SFRA tends to use
  // class names containing "product-image" or data attrs like data-image-src.
  if (!product.primary_image) {
    const imgRe = /<img[^>]+(?:class=["'][^"']*(?:product[-_]?image|primary[-_]?image|hero[-_]?image)[^"']*["'][^>]*src|data-(?:image-)?src)=["']([^"']+)["']/gi;
    let m;
    while ((m = imgRe.exec(html)) && product.images.length < 6) {
      const src = m[1];
      if (src && !src.startsWith('data:') && !product.images.some(i => i.src === src)) {
        product.images.push({ src, alt: product.title || '', position: product.images.length });
        product.primary_image = product.primary_image || src;
      }
    }
  }

  // SKU-matched fallback: scan ALL src/data-src/srcset/content attributes for
  // any URL containing the master SKU. RMW's image CDN names files after the
  // SKU (e.g. B550K_DDW01_1.jpg) so this is a near-perfect heuristic for the
  // older PDP shape that lacks both JSON-LD image and og:image meta.
  if (product.master_sku) {
    const escaped = product.master_sku.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const skuImgRe = new RegExp(
      `["']?(?:src|data-src|data-original|content|href)["']?\\s*=\\s*["']` +
      `([^"']*${escaped}[^"']*\\.(?:jpe?g|png|webp|avif|gif))(?:\\?[^"']*)?["']`,
      'gi'
    );
    let m;
    while ((m = skuImgRe.exec(html)) && product.images.length < 12) {
      let src = m[1];
      if (src.startsWith('//')) src = 'https:' + src;
      else if (src.startsWith('/')) {
        try { src = new URL(src, url).toString(); } catch { /* skip */ }
      }
      if (src && !src.startsWith('data:') && !product.images.some(i => i.src === src)) {
        product.images.push({ src, alt: product.title || '', position: product.images.length });
        product.primary_image = product.primary_image || src;
      }
    }

    // Also walk <picture><source srcset="..."> — used for responsive images.
    // We pick the first URL from each srcset (lowest density) for stability.
    const srcsetRe = new RegExp(
      `srcset\\s*=\\s*["']([^"']*${escaped}[^"']*)["']`, 'gi'
    );
    while ((m = srcsetRe.exec(html)) && product.images.length < 12) {
      const first = m[1].trim().split(/[\s,]+/)[0];
      let src = first;
      if (src && src.startsWith('//')) src = 'https:' + src;
      else if (src && src.startsWith('/')) {
        try { src = new URL(src, url).toString(); } catch { /* skip */ }
      }
      if (src && !src.startsWith('data:') && !product.images.some(i => i.src === src)) {
        product.images.push({ src, alt: product.title || '', position: product.images.length });
        product.primary_image = product.primary_image || src;
      }
    }
  }

  return product;
}

// ─── content page parser ────────────────────────────────────────────────
// For pages that load with 200 OK but have no Product JSON-LD — brand stories,
// journal entries, help docs, policy pages, category pages. We extract title,
// description, body text, primary image, and a heuristic page_type.

function metaContent(html, regex) {
  const m = html.match(regex);
  return m ? m[1].trim() : null;
}

export function classifyPageType(url, html = '') {
  const u = (url || '').toLowerCase();
  if (/\/journal\/|\/stories\/|\/news\/|\/blog\//.test(u)) return 'journal';
  if (/\/help|\/faq|\/customer-service|\/contact/.test(u)) return 'help';
  if (/\/legal|\/privacy|\/terms|\/policy|\/policies/.test(u)) return 'policy';
  if (/\/returns|\/shipping|\/sizing|\/size-guide|\/care|\/repairs|\/repair/.test(u)) return 'service';
  if (/\/about|\/heritage|\/our-craft|\/our-story|\/founder/.test(u)) return 'brand';
  if (/\/gift-card|\/lookbook|\/campaign/.test(u)) return 'marketing';
  // Single-segment .html with no other signals — likely a category or hub page.
  try {
    const path = new URL(u, 'https://x').pathname;
    const stripped = path.replace(/^\//, '').replace(/\.html$/, '');
    if (!stripped.includes('/') && stripped.length < 30) return 'category';
  } catch {}
  return 'unknown';
}

export function parseContentPage(html, url) {
  const title = metaContent(html, /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
             || metaContent(html, /<meta[^>]+name=["']twitter:title["'][^>]+content=["']([^"']+)["']/i)
             || metaContent(html, /<title[^>]*>([^<]+)<\/title>/i);

  const description = metaContent(html, /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)
                   || metaContent(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);

  const primary_image = metaContent(html, /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)
                     || metaContent(html, /<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);

  // Strip scripts and styles, then extract visible body text.
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<header[\s\S]*?<\/header>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 3000);

  // Pull all OG/twitter images for a small gallery
  const images = [];
  const imgRe = /<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/gi;
  let m;
  while ((m = imgRe.exec(html))) {
    const src = m[1];
    if (!images.some(i => i.src === src)) {
      images.push({ src, alt: title || '', position: images.length });
    }
  }
  if (primary_image && !images.some(i => i.src === primary_image)) {
    images.unshift({ src: primary_image, alt: title || '', position: 0 });
  }

  return {
    url,
    title,
    description,
    body_text: body,
    primary_image,
    images,
    page_type: classifyPageType(url, html),
    scraped_at: new Date().toISOString(),
  };
}

// Detect if HTML contains a Product JSON-LD blob without doing the full parse.
// Used by the scrape orchestrator to route a URL to products vs content_pages.
export function hasProductJsonLd(html) {
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const raw = m[1].trim();
    if (!raw) continue;
    // Cheap string check before parsing — bails out on >99% of non-product blobs
    if (!/"@type"\s*:\s*\[?\s*"[^"]*(?:[Pp]roduct)/.test(raw)) continue;
    try {
      const data = JSON.parse(raw.replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
      const stack = Array.isArray(data) ? [...data] : [data];
      while (stack.length) {
        const n = stack.pop();
        if (!n || typeof n !== 'object') continue;
        const types = Array.isArray(n['@type']) ? n['@type'] : (n['@type'] ? [n['@type']] : []);
        if (types.some(t => String(t).toLowerCase() === 'product')) return true;
        for (const v of Object.values(n)) if (v && typeof v === 'object') stack.push(v);
      }
    } catch { /* malformed JSON-LD — skip */ }
  }
  return false;
}

// ─── variation walk ─────────────────────────────────────────────────────

function cartesian(map) {
  const keys = Object.keys(map);
  if (!keys.length) return [];
  const acc = [{}];
  for (const k of keys) {
    const next = [];
    for (const combo of acc) {
      for (const v of map[k]) {
        next.push({ ...combo, [k]: v });
      }
    }
    acc.length = 0;
    acc.push(...next);
  }
  return acc;
}

function pickVariantNode(payload) {
  const candidates = [];
  (function visit(n) {
    if (Array.isArray(n)) { for (const v of n) visit(v); }
    else if (n && typeof n === 'object') {
      if ('id' in n && ('available' in n || 'availability' in n || 'price' in n)) {
        candidates.push(n);
      }
      for (const v of Object.values(n)) visit(v);
    }
  })(payload);
  candidates.sort((a, b) =>
    Object.values(b).filter(v => v != null && v !== '').length -
    Object.values(a).filter(v => v != null && v !== '').length
  );
  return candidates[0] || null;
}

export async function fetchVariants(storeId, product) {
  const store = getStore(storeId);
  const masterPid = product.variation_hints?.master_pid || product.master_sku;
  if (!masterPid) return [];

  const attrMap = product.variation_hints?.attribute_values || {};
  const combos = cartesian(attrMap);
  if (!combos.length) {
    return [{
      sku: masterPid,
      master_sku: masterPid,
      size: null, color: null, width: null,
      price: product.priceNum ?? null,
      available: (product.availability || '').toLowerCase() === 'instock' ? 1 : 0,
      availability_message: product.availability || null,
    }];
  }

  const out = [];
  const seen = new Set();

  for (const combo of combos) {
    const params = new URLSearchParams({
      pid: masterPid,
      quantity: '1',
      ajax: 'true',
    });
    for (const [k, v] of Object.entries(combo)) {
      params.set(`dwvar_${masterPid}_${k}`, v);
    }
    const path = `/on/demandware.store/Sites-${store.sfcc_site_id}-Site/${store.sfcc_locale}/Product-Variation?${params}`;
    const url = viaProxy() ? proxyUrl(storeId, { variation: path }) : originUrl(storeId, path);

    let payload;
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) continue;
      payload = await res.json();
    } catch { continue; }

    const node = pickVariantNode(payload);
    if (!node) continue;

    const sku = String(node.id || '').trim();
    if (!sku || seen.has(sku)) continue;
    seen.add(sku);

    const price = node.price && typeof node.price === 'object'
      ? (node.price.sales && typeof node.price.sales === 'object' ? node.price.sales.value : null)
      : node.price;
    let availMsg = null;
    if (node.availability && typeof node.availability === 'object') {
      const msgs = node.availability.messages;
      if (Array.isArray(msgs) && msgs.length) availMsg = msgs[0];
    }

    out.push({
      sku,
      master_sku: masterPid,
      size: combo.size ?? null,
      color: combo.color ?? null,
      width: combo.width ?? null,
      price: typeof price === 'number' ? price : null,
      available: node.available ? 1 : 0,
      availability_message: availMsg,
    });
  }

  return out;
}

// ─── normalise ──────────────────────────────────────────────────────────
// Convert a parsed PDP + variants into the JSONB row shape that
// /api/products will store. Mirrors Camilla's normaliseProduct().
export function normaliseProduct(parsed, variants, storeId) {
  const prices = variants.map(v => v.price).filter(p => typeof p === 'number');
  const inStockCount = variants.filter(v => v.available).length;

  return {
    id: parsed.master_sku,                  // primary key for SFCC = master SKU
    master_sku: parsed.master_sku,
    handle: (parsed.url || '').split('/').filter(Boolean).pop() || parsed.master_sku,
    title: parsed.title,
    vendor: parsed.brand || 'R.M.Williams',
    productType: parsed.primary_category || '',
    breadcrumbs: parsed.breadcrumbs || [],
    tags: [],                               // populated later by enrichments
    url: parsed.url,
    img: parsed.primary_image || (parsed.images?.[0]?.src) || null,
    images: parsed.images || [],
    description: parsed.description || '',
    bodyHtml: '',                           // we don't grab the marketing body yet
    body_html: '',
    price: prices.length ? prices[0].toFixed(2) : (parsed.priceNum ? parsed.priceNum.toFixed(2) : 'N/A'),
    priceNum: prices.length ? Math.min(...prices) : (parsed.priceNum || 0),
    comparePrice: parsed.compareAtPrice ? parsed.compareAtPrice.toFixed(2) : null,
    comparePriceNum: parsed.compareAtPrice || null,
    onSale: !!(parsed.compareAtPrice && parsed.priceNum && parsed.compareAtPrice > parsed.priceNum),
    priceRange: prices.length
      ? (Math.min(...prices) === Math.max(...prices)
          ? Math.min(...prices).toFixed(2)
          : `${Math.min(...prices).toFixed(2)}–${Math.max(...prices).toFixed(2)}`)
      : 'N/A',
    currency: parsed.currency || 'AUD',
    availability: parsed.availability || (inStockCount > 0 ? 'InStock' : 'OutOfStock'),
    inStockCount,
    variantCount: variants.length,
    variants,
    sizes:  Object.values(parsed.variation_hints?.attribute_values?.size  || []),
    colours: Object.values(parsed.variation_hints?.attribute_values?.color || []),
    widths:  Object.values(parsed.variation_hints?.attribute_values?.width || []),
    review_rating: parsed.review_rating ?? null,
    review_count:  parsed.review_count ?? null,
    storeId,
    scraped_at: new Date().toISOString(),
    _raw: undefined,                        // don't bloat JSONB with raw HTML
  };
}
