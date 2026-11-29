# Step 1B-CLOSE Coverage Benchmark (30 Sites · 5 Categories)

- **Run at:** 2026-11-29T06:44:38+00:00
- **Local LLM Router Model:** `gemma3:4b`
- **Control pages misread:** **0/6**

## Router-Off vs. Router-On Tier Coverage

| Tier | Router-Off (Baseline) | Router-On (`gemma3:4b`) |
| --- | ---: | ---: |
| `structured` | 11 | 9 |
| `listing` | 8 | 9 |
| `estimated` | 0 | 5 |
| `unreadable` | 11 | 7 |

## Failure Breakdown

| Failure Category | Count |
| --- | ---: |
| `no_price` | 1 |

## Listing Pages (Detected vs. Actual Card Count)

| Site | Detected Cards | Actual Cards (confirm from screenshot) | Screenshot |
| --- | ---: | --- | --- |
| Books to Scrape - Soumission | 2 | *(blank)* | [03-books_media.png](../benchmarks/coverage_shots/03-books_media.png) |
| Books to Scrape - Sharp Objects | 3 | *(blank)* | [04-books_media.png](../benchmarks/coverage_shots/04-books_media.png) |
| Books to Scrape - Listing Page 1 | 12 | *(blank)* | [05-books_media.png](../benchmarks/coverage_shots/05-books_media.png) |
| Books to Scrape - Mystery Category | 12 | *(blank)* | [06-books_media.png](../benchmarks/coverage_shots/06-books_media.png) |
| WebScraper.io - Laptops Listing | 1 | *(blank)* | [09-electronics_tech.png](../benchmarks/coverage_shots/09-electronics_tech.png) |
| WebScraper.io - Tablets Listing | 1 | *(blank)* | [10-electronics_tech.png](../benchmarks/coverage_shots/10-electronics_tech.png) |
| IKEA US - Table Lamps Listing | 12 | *(blank)* | [15-home_retail.png](../benchmarks/coverage_shots/15-home_retail.png) |
| IKEA UK - Home | 7 | *(blank)* | [16-home_retail.png](../benchmarks/coverage_shots/16-home_retail.png) |
| AutomationExercise - Products Listing | 12 | *(blank)* | [22-apparel_general.png](../benchmarks/coverage_shots/22-apparel_general.png) |
| ScrapeMe - Shop Listing | 12 | *(blank)* | [23-apparel_general.png](../benchmarks/coverage_shots/23-apparel_general.png) |
| DemoBlaze - Home Listing | 9 | *(blank)* | [24-apparel_general.png](../benchmarks/coverage_shots/24-apparel_general.png) |

## Full 30-Site Results

| # | Category | Site | Tier | Method | Price | Failure | Time |
| ---: | --- | --- | --- | --- | --- | --- | ---: |
| 1 | books_media | Books to Scrape - A Light in the Attic | `structured` | `selectolax:.price_color+price-parser` | £51.77 | `—` | 4195ms |
| 2 | books_media | Books to Scrape - Tipping the Velvet | `structured` | `selectolax:.price_color+price-parser` | £53.74 | `—` | 3730ms |
| 3 | books_media | Books to Scrape - Soumission | `listing` | `listing-card+price-parser` | £53.74 | `—` | 3716ms |
| 4 | books_media | Books to Scrape - Sharp Objects | `listing` | `listing-card+price-parser` | £50.10 | `—` | 3216ms |
| 5 | books_media | Books to Scrape - Listing Page 1 | `listing` | `listing-card+price-parser` | £51.77 | `—` | 3557ms |
| 6 | books_media | Books to Scrape - Mystery Category | `listing` | `listing-card+price-parser` | £47.82 | `—` | 3717ms |
| 7 | electronics_tech | WebScraper.io - Product 60 | `structured` | `selectolax:microdata+price-parser` | $295.99 | `—` | 2948ms |
| 8 | electronics_tech | WebScraper.io - Product 61 | `structured` | `selectolax:microdata+price-parser` | $299.00 | `—` | 2616ms |
| 9 | electronics_tech | WebScraper.io - Laptops Listing | `structured` | `selectolax:microdata+price-parser` | $295.99 | `—` | 3530ms |
| 10 | electronics_tech | WebScraper.io - Tablets Listing | `structured` | `selectolax:microdata+price-parser` | $69.99 | `—` | 2702ms |
| 11 | electronics_tech | DemoBlaze - Samsung Galaxy S6 | `unreadable` | `none` | — | `no_price` | 11263ms |
| 12 | electronics_tech | DemoBlaze - Nokia Lumia 1520 | `estimated` | `selectolax:text-regex+price-parser` | $820.00 | `—` | 3400ms |
| 13 | home_retail | IKEA US - FADO Table Lamp | `structured` | `selectolax:json-ld+price-parser` | $29.99 | `—` | 8479ms |
| 14 | home_retail | IKEA US - LAMPAN Table Lamp | `estimated` | `selectolax:text-regex+price-parser` | $10.00 | `—` | 10698ms |
| 15 | home_retail | IKEA US - Table Lamps Listing | `listing` | `listing-card+price-parser` | $29.00 | `—` | 3284ms |
| 16 | home_retail | IKEA UK - Home | `listing` | `listing-card+price-parser` | £35.00 | `—` | 5609ms |
| 17 | home_retail | ScrapeMe - Bulbasaur | `structured` | `selectolax:json-ld+price-parser` | £63.00 | `—` | 9156ms |
| 18 | home_retail | ScrapeMe - Ivysaur | `structured` | `selectolax:json-ld+price-parser` | £87.00 | `—` | 6068ms |
| 19 | apparel_general | AutomationExercise - Blue Top | `estimated` | `selectolax:text-regex+price-parser` | Rs500.00 | `—` | 4748ms |
| 20 | apparel_general | AutomationExercise - Men Tshirt | `estimated` | `selectolax:text-regex+price-parser` | Rs400.00 | `—` | 3758ms |
| 21 | apparel_general | AutomationExercise - Sleeveless Dress | `estimated` | `selectolax:text-regex+price-parser` | Rs1,000.00 | `—` | 3868ms |
| 22 | apparel_general | AutomationExercise - Products Listing | `listing` | `listing-card+price-parser` | Rs500.00 | `—` | 3968ms |
| 23 | apparel_general | ScrapeMe - Shop Listing | `listing` | `listing-card+price-parser` | £63.00 | `—` | 6760ms |
| 24 | apparel_general | DemoBlaze - Home Listing | `listing` | `listing-card+price-parser` | $360.00 | `—` | 4133ms |
| 25 | reference_control | Example.com | `unreadable` | `none` | — | `—` | 9037ms |
| 26 | reference_control | HTTPBin HTML | `unreadable` | `none` | — | `—` | 5610ms |
| 27 | reference_control | Wikipedia - Web browser | `unreadable` | `none` | — | `—` | 5549ms |
| 28 | reference_control | MDN - Document | `unreadable` | `none` | — | `—` | 5933ms |
| 29 | reference_control | Python.org | `unreadable` | `none` | — | `—` | 4566ms |
| 30 | reference_control | Le Monde (EN) | `unreadable` | `none` | — | `—` | 5325ms |
