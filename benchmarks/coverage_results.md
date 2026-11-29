# Step 1B-FIX Coverage Benchmark (Post-Fix Apples-to-Apples)

- **Run at:** 2026-11-29T06:58:22+00:00
- **`MAX_LISTING_CARDS`:** `60` (raised from `12`)
- **Peak VRAM:** `gemma3:4b` = `2933 MiB`, `qwen3.5:2B` = `2933 MiB`
- **`ollama ps` (4B):** `NAME         ID              SIZE      PROCESSOR          CONTEXT    UNTIL               | gemma3:4b    a2af6cc3eb7f    4.2 GB    46%/54% CPU/GPU    2048       4 minutes from now`

## Tier Coverage (Post-Fix Router-Off vs. Router-On `gemma3:4b`)

| Tier | Router-Off (Post-Fix) | Router-On (`gemma3:4b`) |
| --- | ---: | ---: |
| `structured` | 9 | 9 |
| `listing` | 9 | 9 |
| `estimated_regex` | 6 | 6 |
| `estimated_model` | 0 | 0 |
| `unreadable` | 6 | 6 |

## Per-Site Before/After Table (Explaining `structured` 11 → 9)

| # | Site | Pre-Fix Tier | Post-Fix Tier (Off / 4B) | Confidence | Method | Reason for Change |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | Books to Scrape - A Light in the Attic | `structured` | `structured` / `structured` | low | `selectolax:.price_color+price-parser` | unchanged |
| 2 | Books to Scrape - Tipping the Velvet | `structured` | `structured` / `structured` | low | `selectolax:.price_color+price-parser` | unchanged |
| 3 | Books to Scrape - Soumission | `listing` | `listing` / `listing` | medium | `listing-card+price-parser` | unchanged |
| 4 | Books to Scrape - Sharp Objects | `listing` | `listing` / `listing` | medium | `listing-card+price-parser` | unchanged |
| 5 | Books to Scrape - Listing Page 1 | `listing` | `listing` / `listing` | medium | `listing-card+price-parser` | unchanged |
| 6 | Books to Scrape - Mystery Category | `listing` | `listing` / `listing` | medium | `listing-card+price-parser` | unchanged |
| 7 | WebScraper.io - Product 60 | `unreadable` | `structured` / `structured` | high | `selectolax:microdata+price-parser` | Rs./INR currency + DOM quiescence fixed extraction |
| 8 | WebScraper.io - Product 61 | `structured` | `structured` / `structured` | high | `selectolax:microdata+price-parser` | unchanged |
| 9 | WebScraper.io - Laptops Listing | `structured` | `structured` / `structured` | high | `selectolax:microdata+price-parser` | unchanged |
| 10 | WebScraper.io - Tablets Listing | `structured` | `structured` / `structured` | high | `selectolax:microdata+price-parser` | unchanged |
| 11 | DemoBlaze - Samsung Galaxy S6 | `structured` | `estimated_regex` / `estimated_regex` | low | `selectolax:text-regex+price-parser` | regex-only reclassified from structured -> estimated_regex |
| 12 | DemoBlaze - Nokia Lumia 1520 | `structured` | `estimated_regex` / `estimated_regex` | low | `selectolax:text-regex+price-parser` | regex-only reclassified from structured -> estimated_regex |
| 13 | IKEA US - FADO Table Lamp | `structured` | `structured` / `structured` | high | `selectolax:json-ld+price-parser` | unchanged |
| 14 | IKEA US - LAMPAN Table Lamp | `structured` | `estimated_regex` / `estimated_regex` | low | `selectolax:text-regex+price-parser` | regex-only reclassified from structured -> estimated_regex |
| 15 | IKEA US - Table Lamps Listing | `listing` | `listing` / `listing` | medium | `listing-card+price-parser` | unchanged |
| 16 | IKEA UK - Home | `listing` | `listing` / `listing` | medium | `listing-card+price-parser` | unchanged |
| 17 | ScrapeMe - Bulbasaur | `structured` | `structured` / `structured` | high | `selectolax:json-ld+price-parser` | unchanged |
| 18 | ScrapeMe - Ivysaur | `structured` | `structured` / `structured` | high | `selectolax:json-ld+price-parser` | unchanged |
| 19 | AutomationExercise - Blue Top | `unreadable` | `estimated_regex` / `estimated_regex` | low | `selectolax:text-regex+price-parser` | regex-only reclassified from structured -> estimated_regex |
| 20 | AutomationExercise - Men Tshirt | `unreadable` | `estimated_regex` / `estimated_regex` | low | `selectolax:text-regex+price-parser` | regex-only reclassified from structured -> estimated_regex |
| 21 | AutomationExercise - Sleeveless Dress | `unreadable` | `estimated_regex` / `estimated_regex` | low | `selectolax:text-regex+price-parser` | regex-only reclassified from structured -> estimated_regex |
| 22 | AutomationExercise - Products Listing | `unreadable` | `listing` / `listing` | medium | `listing-card+price-parser` | Rs./INR currency + DOM quiescence fixed extraction |
| 23 | ScrapeMe - Shop Listing | `listing` | `listing` / `listing` | medium | `listing-card+price-parser` | unchanged |
| 24 | DemoBlaze - Home Listing | `listing` | `listing` / `listing` | medium | `listing-card+price-parser` | unchanged |
| 25 | Example.com | `unreadable` | `unreadable` / `unreadable` | none | `none` | unchanged |
| 26 | HTTPBin HTML | `unreadable` | `unreadable` / `unreadable` | none | `none` | unchanged |
| 27 | Wikipedia - Web browser | `unreadable` | `unreadable` / `unreadable` | none | `none` | unchanged |
| 28 | MDN - Document | `unreadable` | `unreadable` / `unreadable` | none | `none` | unchanged |
| 29 | Python.org | `unreadable` | `unreadable` / `unreadable` | none | `none` | unchanged |
| 30 | Le Monde (EN) | `structured` | `unreadable` / `unreadable` | none | `none` | regex-only without product signal blocked -> unreadable |

## Listing Pages (Detected vs. Visible Cards)

| Site | Detected Cards | Visible Cards | Actual Cards (user confirms) |
| --- | ---: | ---: | --- |
| Books to Scrape - Soumission | 2 | 2 | *(blank)* |
| Books to Scrape - Sharp Objects | 3 | 3 | *(blank)* |
| Books to Scrape - Listing Page 1 | 20 | 20 | *(blank)* |
| Books to Scrape - Mystery Category | 20 | 20 | *(blank)* |
| WebScraper.io - Laptops Listing | 1 | 117 | *(blank)* |
| WebScraper.io - Tablets Listing | 1 | 21 | *(blank)* |
| IKEA US - Table Lamps Listing | 23 | 0 | *(blank)* |
| IKEA UK - Home | 7 | 0 | *(blank)* |
| AutomationExercise - Products Listing | 34 | 34 | *(blank)* |
| ScrapeMe - Shop Listing | 16 | 16 | *(blank)* |
| DemoBlaze - Home Listing | 9 | 9 | *(blank)* |

## Tier 3 Model Comparison (`gemma3:4b` vs. `qwen3.5-abliterated:2B`)

| Site | 4B Tier / Price | 4B T3 Latency | 2B Tier / Price | 2B T3 Latency |
| --- | --- | ---: | --- | ---: |
| Example.com | `unreadable` (—) | 7368ms | `—` (—) | 0ms |
| HTTPBin HTML | `unreadable` (—) | 2727ms | `—` (—) | 0ms |
| Wikipedia - Web browser | `unreadable` (—) | 2489ms | `—` (—) | 0ms |
| MDN - Document | `unreadable` (—) | 2623ms | `—` (—) | 0ms |
| Python.org | `unreadable` (—) | 2555ms | `—` (—) | 0ms |
| Le Monde (EN) | `unreadable` (—) | 2554ms | `—` (—) | 0ms |
