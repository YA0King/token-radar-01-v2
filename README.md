# token-radar-01-v2

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/YA0King/token-radar-01-v2/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/YA0King/token-radar-01-v2/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Launch Radar: ranks all 198 pre-token protocols in the sealed DefiLlama snapshot by implied launch value — a Huber-robust size curve fitted on traded peers, blended with shrunk category ratios, times launch odds from a logit that survived two held-out tests — with a costed farm plan for every row.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input snapshot.json
```

`main.ts` reads the sealed snapshot (`snapshot.json`, from the competition kit), writes `out/board.json`, `out/data.js`, `out/dashboard/` and `out/screenshots/`, and `out/dossier.json`. Node 22.18 or later, standard library only, no network. The run is deterministic: the same snapshot bytes always write the same output bytes.

## How the model works

- **Size curve.** Among the 128 traded peers (a token with a market cap), log10(market cap) = 2.809 + 0.552 × log10(TVL), Huber-robust. Residual spread 0.902 dex, so every row carries a value range, not a point.
- **Category blend.** The fitted value is half the size curve and half a category median market-cap/TVL ratio shrunk toward the global median. It beat the bare curve on both held-out splits (random 5-fold RMSE 0.908 vs 0.916 dex; walk-forward 0.908 vs 0.917), so it stayed.
- **Growth in value: dropped.** Adding the 7-day growth slope moved RMSE by less than 0.01 dex on both splits, so it was left out — fast growers carry no higher multiple among traded peers.
- **Launch odds.** A logit on log TVL, age, 7-day growth and category. Random 5-fold AUC 0.728, Brier 0.210; walk-forward (older → newer) AUC 0.619, Brier 0.243. A placebo with shuffled labels scores AUC 0.511: the pipeline finds nothing where there is nothing to find.
- **Implied value** is odds × fitted value, in traded market-cap terms. No FDV uplift is applied: the snapshot carries no FDV, and inventing one would flatter every row.
- **Farm economics.** $5,000 for 90 days, a 5% farmer allocation split pro-rata over the quarter of TVL assumed to belong to claiming farmers, gas by chain, 2.5 active hours at $15/hr, and a 4.5% T-bill baseline. Verdicts: 48 FARM, 57 THIN, 93 SKIP. At 5% with no haircut every row is SKIP — farming only pays when rewards concentrate on active users, and the dashboard says so on every detail view.

## Coverage

758 protocols in the snapshot: 198 ranked, 144 set aside with a stated reason (wrapped/staked/bridged products, versioned names, CEX and liquid-staking categories), 416 already record a token. All 40 of the house watchlist are ranked.

## Layout

- `main.ts` — entrypoint: reads the snapshot, writes the board, data, dashboard and dossier.
- `lib/model.ts` — the model: size curve, launch odds, held-out tests, farm economics, farm plans.
- `dashboard/` — the static page (index.html, app.js, app.css). It renders from `data.js` with no network and recomputes each row's implied value from the model, so the page and the board can be seen to agree.
- `screenshots/` — board, detail and filtered views, taken from the page itself.
- `vendor/makefun-board.ts` — the kit's dossier builder, vendored unchanged.

---

<sub>Entered on [make.fun](https://make.fun/?ref=hbp2ss0e&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
