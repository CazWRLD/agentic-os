---
name: tradingview
description: >
  Drive Dj's TradingView chart: change the symbol or timeframe, add or remove indicators, draw lines
  and shapes, set or delete price alerts, read prices, bars and indicator values, take a chart screenshot.
  Use whenever Dj mentions TradingView, a chart, a ticker, a timeframe, an indicator (RSI, EMA, MACD,
  Bollinger...), support or resistance lines, or a price alert. Never places, changes or cancels orders.
metadata:
  version: "1.0.0"
---

# TradingView

TradingView opens over the browser panel as its own window, so Dj watches every change you make.
Everything goes through one command, run in the terminal. It prints one JSON object.

```
tradingview.cmd <command> [args]
```

(The wrapper lives in `C:\Users\Dejerion\bin`. It runs `node C:\Users\Dejerion\agentic-os-app\scripts\tradingview.mjs`.)

## Commands

| Goal | Command |
|---|---|
| What's on the chart now | `tradingview.cmd status` |
| Open TradingView (optionally on a symbol) | `tradingview.cmd open OANDA:XAUUSD` |
| Find a symbol's exact name | `tradingview.cmd search gold` |
| Change symbol | `tradingview.cmd symbol NASDAQ:AAPL` |
| Change timeframe | `tradingview.cmd timeframe 15m` (1m 5m 15m 30m 1h 4h 1D 1W 1M) |
| Chart type | `tradingview.cmd type candles` (bars, line, area, heikin-ashi, hollow, baseline) |
| List indicators | `tradingview.cmd indicators` |
| Add indicator | `tradingview.cmd add-indicator rsi` or `add-indicator "Exponential Moving Average" --inputs '{"length":50}'` |
| Remove indicator | `tradingview.cmd remove-indicator <id or name or all>` |
| Indicator values, latest bar | `tradingview.cmd values` |
| Price bars (OHLCV) | `tradingview.cmd bars 100` |
| Horizontal line | `tradingview.cmd hline 3800 --text "Resistance"` |
| Other drawings | `tradingview.cmd draw trend_line 2026-12-01 3700 2026-12-04 3790` (rectangle, fib_retracement, horizontal_ray, vertical_line, arrow_up, arrow_down, text) |
| List / remove drawings | `tradingview.cmd drawings`, `tradingview.cmd remove-drawing <id or all>` |
| Price alerts | `tradingview.cmd alerts`, `tradingview.cmd alert above 3850 --message "Gold breakout"`, `tradingview.cmd delete-alert <id>` |
| Screenshot | `tradingview.cmd screenshot` (prints the PNG path; look at it to describe the chart) |

Short names work for common indicators: ema, sma, rsi, macd, bb, vwap, atr, stoch, adx, obv, ichimoku, supertrend.

## How to work

- Symbols use TradingView's `EXCHANGE:TICKER` form. When unsure, run `search` first and pick the match Dj means. Dj watches gold as `OANDA:XAUUSD`.
- After a change, say what the chart now shows in one line (symbol, timeframe, last close). Don't paste the JSON.
- For analysis, read `bars` and `values` and work from the numbers. Use `screenshot` when the picture matters (patterns, levels you drew).
- Indicator values say `still loading` for a moment after adding one; run `values` again a few seconds later.
- Alerts, saved layouts and some drawings need the TradingView window signed in. If `status` shows `"signed_in": false`, ask Dj to sign in once in the TradingView window (it stays signed in).
- `remove-indicator all`, `remove-drawing all` and `delete-alert` remove Dj's work. Run them only when Dj asked for that.

## Never

- Never place, modify or cancel an order, open the trading panel, or connect or touch a broker account. This skill has no command for it, and you don't work around that with clicks, keyboard shortcuts or scripts. If Dj asks for a trade, give Dj the level and size you would use and let Dj place it.
- Never type passwords or sign in for Dj.
