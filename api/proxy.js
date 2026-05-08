// Proxy passthrough for SFCC fetches. Camilla's proxy.js routed to Shopify
// products.json — ours routes to either:
//   - the XML sitemap                                           (?sitemap=/sitemap.xml)
//   - the Product-Variation JSON endpoint                       (?variation=/on/demandware.store/...)
//   - any PDP HTML by URL path                                  (?pdp=/p/comfort-craftsman)
//
// Unlike Shopify's products.json, SFCC endpoints don't send CORS headers,
// so we *must* go through this proxy from the browser.

const STORE_DOMAINS = {
  au: 'www.rmwilliams.com.au',
  // Add more storefronts here when you switch on multi-region.
};

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return res.status(200).end();
  }

  const { store = 'au', sitemap, pdp, variation } = req.query;
  const domain = STORE_DOMAINS[store];
  if (!domain) {
    return res.status(400).json({ error: `Unknown store: "${store}". Valid: ${Object.keys(STORE_DOMAINS).join(', ')}` });
  }

  let path;
  if (sitemap)   path = sitemap;
  else if (pdp)  path = pdp;
  else if (variation) path = variation;
  else return res.status(400).json({ error: 'one of ?sitemap | ?pdp | ?variation required' });

  // Defence in depth: only allow same-origin paths so the proxy can't be
  // used as an open redirect / SSRF tool.
  if (!path.startsWith('/')) {
    return res.status(400).json({ error: 'path must start with /' });
  }

  const target = `https://${domain}${path}`;
  try {
    const upstream = await fetch(target, {
      headers: {
        'User-Agent': 'RMW-PIM/0.1 (+contact@example.com)',
        Accept: variation ? 'application/json' : 'text/html,application/xml;q=0.9,application/json;q=0.9,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(15000),
    });

    const text = await upstream.text();
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 's-maxage=300'); // 5min CDN cache (matches Camilla)
    if (sitemap)        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    else if (variation) res.setHeader('Content-Type', 'application/json; charset=utf-8');
    else                res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(upstream.status).send(text);
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}
