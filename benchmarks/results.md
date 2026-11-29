# Webx Live-Site Benchmark Results

- **Run at:** 2026-11-29T05:57:55+00:00
- **Sites loaded:** 19/20 (95%)
- **Product price extraction:** 7/8 (88%)
- **Consent banner rejection (of detected):** 0/0 (detected on 0/7 consent-group sites)
- **Control pages clean:** 5/5

## Failure Breakdown

| Failure Category | Count |
| --- | ---: |
| `no banner` | 6 |
| `blocked by robots.txt` | 1 |

## Per-Site Results

| Site | Group | Robots | Loaded | Consent Tier / CMP | Price (Method) | Trackers | Time | Failure |
| --- | --- | --- | :---: | --- | --- | ---: | ---: | --- |
| IKEA US FADO Table Lamp | product | allowed | yes | local-hide:dom-intervention | $29.99 (`json-ld`) | 0 | 8.06s | — |
| IKEA US LAMPAN Table Lamp | product | allowed | yes | none | $10.00 (`text-regex`) | 0 | 8.02s | — |
| Books to Scrape - A Light in the Attic | product | no-robots | yes | none | £51.77 (`dom:.price_color`) | 0 | 7.21s | — |
| Books to Scrape - Tipping the Velvet | product | no-robots | yes | none | £53.74 (`dom:.price_color`) | 0 | 7.14s | — |
| Books to Scrape - Soumission | product | no-robots | yes | none | £50.10 (`dom:.price_color`) | 0 | 6.18s | — |
| ScrapingCourse - Adrienne Trek Jacket | product | disallowed | no | none | — | 0 | 0.0s | `blocked by robots.txt` |
| ScrapeMe - Bulbasaur | product | allowed | yes | none | $63.00 (`json-ld`) | 0 | 7.4s | — |
| WebScraper Test - Product 60 | product | allowed | yes | none | $295.99 (`microdata`) | 2 | 4.47s | — |
| Le Monde (EN) | consent | allowed | yes | none | — | 2 | 3.48s | `no banner` |
| IKEA UK | consent | allowed | yes | none | — | 0 | 6.6s | `no banner` |
| The Guardian | consent | allowed | yes | none | — | 0 | 3.6s | `no banner` |
| BBC News | consent | allowed | yes | none | — | 0 | 8.66s | — |
| Deutsche Welle (EN) | consent | allowed | yes | none | — | 1 | 6.39s | `no banner` |
| France 24 (EN) | consent | allowed | yes | none | — | 1 | 4.06s | `no banner` |
| Euronews | consent | allowed | yes | none | — | 6 | 7.86s | `no banner` |
| Example.com | control | no-robots | yes | none | — | 0 | 3.06s | — |
| HTTPBin HTML | control | allowed | yes | none | — | 0 | 5.6s | — |
| Wikipedia - Web browser | control | allowed | yes | none | — | 0 | 3.38s | — |
| MDN - Document | control | allowed | yes | none | — | 0 | 7.15s | — |
| Python.org | control | allowed | yes | none | — | 0 | 7.24s | — |
