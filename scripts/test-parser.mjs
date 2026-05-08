// Quick offline check that parsePdp() pulls JSON-LD + variation hints out
// of an SFCC-shaped fixture page. Run with `node scripts/test-parser.mjs`.

import { parsePdp, extractJsonLd, normaliseProduct } from '../src/sfcc-scraper.js';

const FIXTURE = `
<!doctype html>
<html><head>
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "Product",
  "name": "Comfort Craftsman Boot",
  "sku": "B543-AU-MASTER",
  "description": "Whole-cut leather boot, made in Adelaide.",
  "image": [
    "https://cdn.example.com/img/B543-1.jpg",
    "https://cdn.example.com/img/B543-2.jpg"
  ],
  "brand": {"@type": "Brand", "name": "R.M.Williams"},
  "offers": {
    "@type": "Offer",
    "priceCurrency": "AUD",
    "price": "595.00",
    "availability": "https://schema.org/InStock"
  },
  "aggregateRating": { "@type": "AggregateRating", "ratingValue": "4.7", "reviewCount": "812" }
}
</script>
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  "itemListElement": [
    {"@type": "ListItem", "position": 1, "name": "Men"},
    {"@type": "ListItem", "position": 2, "name": "Boots"},
    {"@type": "ListItem", "position": 3, "name": "Comfort Craftsman"}
  ]
}
</script>
</head>
<body data-pid="B543-AU-MASTER">
  <button data-attr-type="size" data-attr-value="9">9</button>
  <button data-attr-type="size" data-attr-value="10">10</button>
  <button data-attr-type="width" data-attr-value="G">G</button>
  <button data-attr-type="width" data-attr-value="H">H</button>
</body></html>
`;

function assert(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); process.exit(1); }
  console.log('  ok:', msg);
}

const p = parsePdp(FIXTURE, 'https://www.rmwilliams.com.au/p/comfort-craftsman');

assert(p.master_sku === 'B543-AU-MASTER', 'master_sku from JSON-LD');
assert(p.title === 'Comfort Craftsman Boot', 'title from JSON-LD');
assert(p.brand === 'R.M.Williams', 'brand from JSON-LD');
assert(p.priceNum === 595, 'priceNum');
assert(p.currency === 'AUD', 'currency');
assert(p.availability === 'InStock', 'availability');
assert(Array.isArray(p.breadcrumbs) && p.breadcrumbs[0] === 'Men', 'breadcrumbs');
assert(p.primary_category === 'Boots', 'primary_category');
assert(p.images.length >= 2, 'images >= 2');
assert(p.review_rating === 4.7, 'review_rating');
assert(p.review_count === 812, 'review_count');
assert(p.variation_hints.master_pid === 'B543-AU-MASTER', 'master_pid from data-pid');
assert(p.variation_hints.attribute_values.size?.includes('9'), 'size 9 swatch');
assert(p.variation_hints.attribute_values.width?.includes('H'), 'width H swatch');

// Pretend variant API returned 6 in-stock variants
const variants = [
  { sku: 'B543-9-G',  master_sku: 'B543-AU-MASTER', size: '9',  width: 'G', price: 595, available: 1, availability_message: 'In Stock' },
  { sku: 'B543-9-H',  master_sku: 'B543-AU-MASTER', size: '9',  width: 'H', price: 595, available: 0, availability_message: 'Out of Stock' },
  { sku: 'B543-10-G', master_sku: 'B543-AU-MASTER', size: '10', width: 'G', price: 595, available: 1, availability_message: 'In Stock' },
  { sku: 'B543-10-H', master_sku: 'B543-AU-MASTER', size: '10', width: 'H', price: 595, available: 1, availability_message: 'In Stock' },
];
const norm = normaliseProduct(p, variants, 'au');
assert(norm.master_sku === 'B543-AU-MASTER', 'normalised master_sku');
assert(norm.inStockCount === 3, 'inStockCount = 3');
assert(norm.variantCount === 4, 'variantCount = 4');
assert(norm.priceNum === 595, 'normalised priceNum');
assert(norm.sizes.length === 2, 'sizes from variation_hints');
assert(norm.widths.length === 2, 'widths from variation_hints');
assert(norm.handle === 'comfort-craftsman', 'handle from URL');

console.log('\nAll parser checks passed.');
