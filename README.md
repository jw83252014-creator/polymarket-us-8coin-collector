# Polymarket US 8-Coin 5-Minute Live Collector — Architecture & Open-Source WS Starter

A lightweight, sub-millisecond multi-market execution architecture for **Polymarket US 5-minute crypto binary markets** (`BTC`, `ETH`, `SOL`, `XRP`, `DOGE`, `BNB`, `HYPE`, `ZEC`), built and benchmarked from Virginia (`us-east4`).

> **Note:** This repository shares the **systems architecture, latency engineering, reconciliation state machine, and a runnable 8-coin WebSocket quote collector starter**. Proprietary pricing, volatility calibration, and alpha selection weights are intentionally omitted.

---

## Why Multi-Coin Parallel Collection?

Single-asset 5-minute bots suffer from two structural traps:
1. **Forced trades in dead regimes:** When `BTC` goes flat, a single-coin bot either sits idle or lowers its edge threshold and bleeds fees.
2. **Single-venue blindness:** Liquidity, spreads, and short-horizon mispricings rotate constantly across `BTC`, `ETH`, `SOL`, `XRP`, `DOGE`, `BNB`, `HYPE`, and `ZEC`.

By multiplexing **all 8 live order books into one in-memory scan loop**, a single lightweight Node.js process evaluates every open 5-minute market in **< 0.05 ms (P50 ~16–20 µs)** and routes capital only to the single cleanest, deepest, tightest-spread opportunity per window.

---

## Architecture Overview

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
| 8-Coin In-Memory Scan | **16–20 µs** | Pure in-RAM evaluation, zero blocking I/O on hot path |
| Decision-to-Wire (`d2w`) | **1.6 ms – 12.4 ms** | HTTP/2 Keep-Alive (`undici` `noDelay: true`) + 5-Guard Pre-Cache |
| Warm Virginia -> `api.polymarket.us` REST RTT | **16.1 ms – 23.1 ms** | Measured against authenticated `/v1/orders/open` |
| Crypto 5m IOC Matching Engine Ack | **218 ms – 524 ms** | Exchange-side taker matching hold; requires pre-trade adverse-flow survivability checks |

---

## Four Production SRE Patterns Included in This Architecture

1. **5-Guard Pre-Cache (Zero Hot-Path REST Blocking):**
   Pre-fetches balances and open-position sanity asynchronously every `4.5s` (with `7.0s` TTL and `20s` HTTP `429/1015` exponential backoff) and uses `orders.list()` for keep-alive instead of high-rate balance polling.
2. **Deterministic Terminal-State Reconciliation:**
   Every IOC order polls until a verified terminal state (`FILLED`, `CANCELED`, `REJECTED`, `EXPIRED`) or explicitly cancels and re-verifies before releasing the position lock — preventing duplicate orders or ghost inventory on timeout.
3. **WS Rollover Subscription Deduplication:**
   Tracks active subscribed slugs in a `Set` across 5-minute boundary rollovers (`00/05/10/.../55z`) and treats idempotent `already subscribed` notices as non-fatal rather than triggering reconnect loops.
4. **Multi-Bot Share Isolation:**
   Any independent risk/exit guardian reads all active bot state files (`botBefore` and `botAfter` bracketed across `portfolio.positions()`) and subtracts bot-owned integer shares from `qtyAvailableDecimal`, failing closed on any unreadable state file.

---

## Quick Start — Runnable 8-Coin Public Book Collector Starter

This repo includes [`poly_us_8coin_ws_starter.cjs`](./poly_us_8coin_ws_starter.cjs), a clean read-only starter that connects directly to the Polymarket US Public Markets WebSocket for all 8 five-minute crypto markets, tracks live BBO + spread + top-3c ask depth, and benchmarks 8-coin scan latency in microseconds.

```bash
# 1) Install WebSocket dependency
npm install ws

# 2) Run built-in self-tests
node poly_us_8coin_ws_starter.cjs --self-test

# 3) Stream live 8-coin 5-minute order books (read-only, no API keys needed)
node poly_us_8coin_ws_starter.cjs
```

---

## License

MIT — built for the `@Polymarket` / `@PolymarketBuild` developer ecosystem.
