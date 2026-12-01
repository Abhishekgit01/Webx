---
name: shopping-cheapest-under
description: Search any e-commerce storefront for an item, sort by price low-to-high while ignoring sponsored ads and unit prices, and open the cheapest organic result within budget.
---

# Shopping: Cheapest Under Budget

## Steps
1. `search(item)` — locate search input (`searchbox`/`textbox`/`combobox`), type `item`, submit.
2. `sort(price_asc)` — select or click `Price: Low to High` and deterministically verify ascending organic prices.
3. `open_result(price <= budget)` — filter out sponsored cards, MRPs, unit prices, and delivery fees; open cheapest organic result `<= budget`.

## Deterministic Verification & PolicyGate
- Excludes `.AdHolder`, `[data-component-type="sp-sponsored-result"]`, `sponsored-ads.amazon`, `/sspa/click`, and struck-through MRPs.
- Hard-blocks consequential actions (`buy`, `pay`, `checkout`, `cart`, `order`, `login`) via `WebxPolicy.PolicyGate`.
- Produces Ed25519-signed hash-chained receipts.
