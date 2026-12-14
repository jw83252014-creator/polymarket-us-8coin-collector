# Polymarket US 8-Coin 5-Minute Live Collector — Architecture, Quant Framework & Open-Source WS Starter

A lightweight, sub-millisecond multi-market execution architecture for **Polymarket US 5-minute crypto binary markets** (`BTC`, `ETH`, `SOL`, `XRP`, `DOGE`, `BNB`, `HYPE`, `ZEC`), built and benchmarked from Virginia (`us-east4`).

> **Note:** This repository documents the **systems architecture, quantitative microstructure concepts, latency engineering, reconciliation state machine, and a runnable read-only 8-coin WebSocket quote collector starter**. Exact proprietary signal weights, entry thresholds, and live sizing parameters are intentionally omitted.

---

## Why Multi-Coin Parallel Collection?

Single-asset 5-minute bots suffer from two structural traps:
1. **Forced trades in sleepy regimes:** When `BTC` goes flat, a single-coin bot either sits idle or lowers its edge hurdle and bleeds fees.
2. **Liquidity rotation across venues:** Spreads, book depth, and short-horizon pricing lag rotate continuously across `BTC`, `ETH`, `SOL`, `XRP`, `DOGE`, `BNB`, `HYPE`, and `ZEC`.

By multiplexing **all 8 live order books into one in-memory scan loop**, a single Node.js process evaluates every open 5-minute contract in **< 0.05 ms (P50 ~16–45 µs)** and routes capital only to the single cleanest, deepest, tightest-spread opportunity per window.

---

## Quantitative Microstructure & Pricing Framework (The "Why")

Short-horizon (`5m`) crypto prediction markets behave like **ultra-short-dated digital (binary) options with a 60-second Asian TWAP settlement window**. Getting execution right requires five institutional building blocks:

1. **Digital Black-Scholes + 60-Second TWAP Settlement Bridge (`N(d2)`):**
   - For `tLeft > 60s`, contract fair value follows a continuous digital probability over the distance between live multi-exchange spot and the window strike (`priceToBeat`), adjusting effective remaining variance for the terminal 60-second TWAP averaging period (`effT = tLeft - 40s`).
   - Inside the final `60s`, the settlement price is a **partially locked arithmetic average** of already-elapsed seconds plus remaining Brownian bridge variance (`stdRem ∝ (rem/60) · σ · √(rem/3)`). Treating a `5m` contract like an instant-expiry binary inside the final minute causes severe mispricing.
2. **Multi-Horizon Realized Volatility Decay (Eliminating "Ghost-Storm" Bias):**
   - Naive `max(ewma60s, rv1h)` volatility floors stay polluted for up to 60 minutes after a brief 5–10 minute liquidation spike. When realized `15m` volatility cools sharply below trailing `1h` volatility, an un-decayed `1h` floor systematically overprices out-of-the-money underdogs and suppresses timely profit-taking.
   - Pairing fast `60s` EWMA + `15m` realized volatility with a **staleness-decayed `1h`/`6h` anchor** preserves rapid upside response during volatility shocks while letting fair value normalize cleanly once a storm dies down.
3. **Fee Curve Convexity & Entry Band Economics:**
   - Polymarket US taker fees follow the parabolic curve `fee(p) = 0.07 · p · (1 - p)` (peaking at `1.75c` at `50c`, tapering toward the wings).
   - Combining fee drag, spread cost, and asymmetric payoff convexity favors liquid mid-to-underdog pricing (`25c–60c`) over crowded `70c–85c` favorites, where a single volatility shock erases multiple winning rounds.
4. **Matching-Engine Latency & Adverse-Selection Markouts (`1s / 10s / 30s / 60s`):**
   - Even with `1.6–12ms` decision-to-wire and `16–23ms` warm Virginia REST RTT, crypto `5m` IOC taker orders experience a `220–525ms` exchange matching hold.
   - Logging post-fill bid/mid markouts at `1s`, `10s`, `30s`, and `60s` separates true pricing edge from adverse selection ("getting run over during the 500ms hold") and motivates pre-trade order-book imbalance & short-impulse survivability checks.
5. **Dynamic Expected-Value Exit Management (No Praying to the Bell):**
   - Rather than holding every binary contract blindly to expiration, positions continuously compare net realizable exit bid (`bid - fee(bid)`) against live fair probability `pWin`. When market bids overshoot model fair value by a sustained hysteresis margin, dynamic IOC exits harvest profit early and compress tail variance.

---

## System Architecture

```text
  [Coinbase WS]  (BTC, ETH, SOL, XRP, DOGE)  ──┐
                                               ├──► In-Memory L1/L2 State & Microsecond Scanner
  [Kraken v2 WS] (BNB, HYPE, ZEC)            ──┤           │
                                               │           ▼
  [Polymarket US Public Markets WS] (8 books)──┘    Liquidity / Spread / Depth Filter
                                                           │
                                                           ▼
                                               5-Guard Pre-Cache (4.5s poll / 7.0s TTL)
                                                           │
                                                           ▼
                                            IOC Execution Wire (1.6ms–12ms Decision-to-Wire)
                                                           │
                                                           ▼
                                       Deterministic Terminal-State Reconciliation + Dynamic Exit
```

---

## Production Latency Profile (Measured from Virginia `us-east4`)

| Stage | Observed Latency | Engineering Notes |
|---|---:|---|
| 8-Coin In-Memory Scan | **16–45 µs** | Pure in-RAM evaluation, zero blocking I/O on hot path |
| Decision-to-Wire (`d2w`) | **1.6 ms – 12.4 ms** | HTTP/2 Keep-Alive (`undici` `noDelay: true`) + 5-Guard Pre-Cache |
| Warm Virginia -> `api.polymarket.us` REST RTT | **16.1 ms – 23.1 ms** | Measured against authenticated `/v1/orders/open` |
| Crypto 5m IOC Matching Engine Ack | **218 ms – 524 ms** | Exchange-side taker matching hold; audited via `1s/10s/30s/60s` markouts |

---

## Four Production SRE Patterns Included

1. **5-Guard Pre-Cache (Zero Hot-Path REST Blocking):**
   Pre-fetches balances and open-position sanity asynchronously every `4.5s` (`7.0s` TTL, `20s` HTTP `429/1015` backoff) and uses `orders.list()` for keep-alive instead of high-rate balance polling.
2. **Deterministic Terminal-State Reconciliation:**
   Every IOC order polls until a verified terminal state (`FILLED`, `CANCELED`, `REJECTED`, `EXPIRED`) or explicitly cancels and re-verifies before releasing the position lock — preventing duplicate orders or ghost inventory.
3. **WS Rollover Subscription Deduplication:**
   Tracks subscribed slugs in a `Set` across `5m` UTC boundaries (`00/05/10/.../55z`) and treats idempotent `already subscribed` server notices as non-fatal.
4. **Multi-Bot Share Isolation:**
   Independent exit guardians bracket `portfolio.positions()` with before/after bot state reads and subtract bot-owned integer shares from `qtyAvailableDecimal`, failing closed on any unreadable state file.

---

## Quick Start — Runnable 8-Coin Public Book Collector Starter

[`poly_us_8coin_ws_starter.cjs`](./poly_us_8coin_ws_starter.cjs) connects read-only to the Polymarket US Public Markets WebSocket for all 8 five-minute crypto markets, tracks live BBO + spread + top-3c ask depth, and benchmarks 8-coin parallel scan latency in microseconds.

```bash
npm install ws
node poly_us_8coin_ws_starter.cjs --self-test
node poly_us_8coin_ws_starter.cjs
```

---

## Related Open-Source Prediction-Market & Microstructure Repos (`0Σ`)

- **[`crosscoin-open-bench`](https://github.com/jw83252014-creator/crosscoin-open-bench)** — Public shadow/paper benchmark suite for `5m`/`15m` cross-coin crypto prediction-market microstructure studies.
- **[`angel-wings`](https://github.com/jw83252014-creator/angel-wings)** — `250ms` non-locking, regime-adaptive trailing profit shield & math copilot core for manual Polymarket & Kalshi trades (MIT).
- **[`regime-desk`](https://github.com/jw83252014-creator/regime-desk)** — Paper-only regime-routed bot desk for Kalshi `15m` BTC markets with honest delayed fill modeling.

---

## License

MIT — built for the `@Polymarket` / `@PolymarketBuild` & `@Kalshi` developer ecosystem.
