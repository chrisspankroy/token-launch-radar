# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/chrisspankroy/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/chrisspankroy/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Launch Radar ranks the protocols whose token does not exist yet by what a launch would be worth: an OLS fit of the market's own mcap/TVL pricing of 119 token-bearing protocols, per-category offsets shrunk toward the market, growth and tenure adjustments — every constant fitted from the sealed snapshot at run time, no protocol name special-cased. Every ranked row carries a nine-step farm plan with costs, durations and the risks named, and the page separates the pre-token board from the tokens that already trade.

## Run it

```sh
# from the repository root, with the competition's sealed snapshot at ../input/snapshot.json
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
# then open out/dashboard/index.html in a browser; the board, detail, live-token and method views
# are all static, no network
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=fzavgetp&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>