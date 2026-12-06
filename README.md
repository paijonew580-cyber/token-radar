# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/paijonew580-cyber/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/paijonew580-cyber/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Ranks the pre-token protocols of one sealed DefiLlama snapshot by the value a
token launch would plausibly carry, and turns each rank into a costed farm plan.

## The model

Fitted from the snapshot itself on every run (`lib/model.ts`):

1. **Comps curve** — log-log least squares of market cap on TVL over the
   protocols that already record a token, after a declared market-cap/TVL ratio
   window and iterative residual clipping.
2. **Category factor** — each category's median actual/predicted ratio, shrunk
   toward 1 by its comp count and bounded.
3. **Launch odds** — the tokenised share by category and by age cohort,
   smoothed toward the global rate, applied as a bounded factor.
4. **Momentum, maturity, breadth** — 7-day TVL change, years run token-free and
   chain count, each inside declared bounds.

Validation travels with the board: leave-one-out errors for the fit (hat
matrix), a walk-forward split by listing date, and an ablation against a single
median multiple and per-category median multiples. Wrapped, staked, versioned
and exchange products are excluded from the early board with reasons counted in
the board's audit block; every watchlist protocol is always ranked.

## Run it

Node 22, standard library only, no network:

```sh
node main.ts --input <snapshot.json|directory>
```

Writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and
`dossier.json` (built by the unmodified `vendor/makefun-board.ts`) to `/output`,
or to `$MAKEFUN_OUTPUT_DIR` when set. Two runs over the same snapshot are
byte-identical.

---
<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
