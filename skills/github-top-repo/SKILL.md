---
name: github-top-repo
description: Search GitHub for a query, sort repositories by Most stars descending, and open the top repository with deterministic owner/repo URL verification.
---

# GitHub Top Repo

## Steps
1. `search(query)` — open GitHub search (`button[data-target*="qbsearch"]` / `input#query-builder-test` / `input[name="q"]`) and submit `query`.
2. `sort(stars_desc)` — apply `Most stars` (`s=stars&o=desc`) sort.
3. `open_repo(query)` — open the top repository and verify URL matches `github.com/<owner>/<repo>`.

## Deterministic Verification & PolicyGate
- Read-only repository discovery on `github.com`; blocks `delete`, `fork`, `star`, `merge`, `push`, `login`, `submit`.
- Produces Ed25519-signed chained receipts.
