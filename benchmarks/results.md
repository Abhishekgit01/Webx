# Webx Live-Site Benchmark Results

- **Run at:** 2026-11-28T19:26:16+00:00
- **Sites loaded:** 19/20 (95%)
- **Product price extraction:** 7/8 (88%)
- **Consent banner rejection (of detected):** 1/1 (detected on 1/7 consent-group sites)
- **Control pages clean:** 5/5

## Failure Breakdown

| Failure Category | Count |
| --- | ---: |
| `no banner` | 5 |
| `blocked by robots.txt` | 1 |

## Per-Site Results

| Site | Group | Robots | Loaded | Consent Tier / CMP | Price (Method) | Trackers | Time | Failure |
| --- | --- | --- | :---: | --- | --- | ---: | ---: | --- |
| IKEA US FADO Table Lamp | product | allowed | yes | local-hide:dom-intervention | $29.99 (`json-ld`) | 0 | 6.24s | — |
| IKEA US LAMPAN Table Lamp | product | allowed | yes | local-hide:dom-intervention | $10.00 (`text-regex`) | 0 | 5.74s | — |
| Books to Scrape - A Light in the Attic | product | no-robots | yes | none | £51.77 (`dom:.price_color`) | 0 | 4.73s | — |
| Books to Scrape - Tipping the Velvet | product | no-robots | yes | none | £53.74 (`dom:.price_color`) | 0 | 4.59s | — |
| Books to Scrape - Soumission | product | no-robots | yes | none | £50.10 (`dom:.price_color`) | 0 | 4.58s | — |
| ScrapingCourse - Adrienne Trek Jacket | product | disallowed | no | none | — | 0 | 0.0s | `blocked by robots.txt` |
| ScrapeMe - Bulbasaur | product | allowed | yes | none | $63.00 (`json-ld`) | 0 | 7.55s | — |
| WebScraper Test - Product 60 | product | allowed | yes | none | $295.99 (`microdata`) | 2 | 3.09s | — |
| Le Monde (EN) | consent | allowed | yes | none | — | 2 | 2.94s | `no banner` |
| IKEA UK | consent | allowed | yes | generic-scoring:dom:#onetrust-reject-all-handler | — | 0 | 5.17s | — |
| The Guardian | consent | allowed | yes | none | — | 0 | 3.43s | `no banner` |
| BBC News | consent | allowed | yes | none | — | 0 | 3.38s | — |
| Deutsche Welle (EN) | consent | allowed | yes | none | — | 1 | 3.53s | `no banner` |
| France 24 (EN) | consent | allowed | yes | none | — | 1 | 3.32s | `no banner` |
| Euronews | consent | allowed | yes | none | — | 6 | 3.64s | `no banner` |
| Example.com | control | no-robots | yes | none | — | 0 | 2.82s | — |
| HTTPBin HTML | control | allowed | yes | none | — | 0 | 3.23s | — |
| Wikipedia - Web browser | control | allowed | yes | none | — | 0 | 3.09s | — |
| MDN - Document | control | allowed | yes | none | — | 0 | 3.03s | — |
| Python.org | control | allowed | yes | none | — | 0 | 3.11s | — |
