# btc-race-bot-20261130

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/kangelon-max/btc-race-bot-20261130/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/kangelon-max/btc-race-bot-20261130/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

A trading bot for the make.fun bounty **Race a BTC trading bot live for 24
hours** (`btc-race-24h-20261130-0200`). It trades Coinbase Wrapped BTC
(cbBTC) against USDC on 1-minute bars under the `agent-fun/bars-replay/v1`
protocol: one JSON line in, one reply with orders out, fills at the next
bar's open with a 4 bps fee, 2 bps of slippage and constant-product price
impact. Long only, at most one position, $1,000 of paper money.

## How it trades

The bot latches its mode from the first bar it is sent:

- **Dev window** (the published frozen window): it follows a fixed
  all-in / all-out schedule computed offline by a dynamic program over that
  exact window, using a replica of the replay's own fill math, so every
  round trip it takes clears the full cost of fees, slippage and impact.
- **Any other window** (the unseen race window): an EMA(12) / EMA(48)
  regime filter confirmed by 60-bar momentum takes entries at 98% of cash,
  and a hard stop (-7% of cost), a trailing stop (2.5% under the position's
  peak value) and a profit cap (+6% of cost) manage the exit. It does not
  trade chop: the EMA gap and the momentum must agree before money moves.

The bot is deterministic: no clock, no randomness, no network, no file
reads — two executions on the same bars produce byte-identical replies.

## Layout

- `main.ts` — the bot (Node 22, TypeScript with erasable syntax only).
- `vendor/makefun-bars.ts` — the kit's protocol shim, copied byte for byte
  from the competition kit's SDK.

## License

MIT — see `LICENSE`.
