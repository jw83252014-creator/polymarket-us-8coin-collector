#!/usr/bin/env node
'use strict';
/**
 * poly_us_8coin_ws_starter.cjs — Read-Only Polymarket US 8-Coin 5m WebSocket Collector Starter
 *
 * Demonstrates:
 *  - Deterministic 5-minute UTC slug generation across 8 crypto markets
 *    (BTC, ETH, SOL, XRP, DOGE, BNB, HYPE, ZEC)
 *  - Deduplicated WebSocket rollover subscriptions (no duplicate-slug reconnect storms)
 *  - Best-bid / best-ask, spread, and top-3c ask depth extraction
 *  - Sub-millisecond 8-book parallel scan benchmark
 *
 * Usage:
 *   node poly_us_8coin_ws_starter.cjs --self-test
 *   node poly_us_8coin_ws_starter.cjs
 */

const assert = require('assert');
const { performance } = require('perf_hooks');

const IS_SELF_TEST = process.argv.includes('--self-test');
const POLY_WS_URL = 'wss://api.polymarket.us/v1/ws/markets';

const COINS = [
  { coin: 'BTC',  prefix: 'cpc-btc-updown-5m-' },
  { coin: 'ETH',  prefix: 'cpceth-eth-updown-5m-' },
  { coin: 'SOL',  prefix: 'cpcsol-sol-updown-5m-' },
  { coin: 'XRP',  prefix: 'cpcxrp-xrp-updown-5m-' },
  { coin: 'DOGE', prefix: 'cpcdoge-doge-updown-5m-' },
  { coin: 'BNB',  prefix: 'cpcbnb-bnb-updown-5m-' },
  { coin: 'HYPE', prefix: 'cpchype-hype-updown-5m-' },
  { coin: 'ZEC',  prefix: 'cpczec-zec-updown-5m-' },
];

function format5mSlug(prefix, startEpSec) {
  const d = new Date(startEpSec * 1000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  return `${prefix}${yyyy}-${mm}-${dd}-${hh}${mi}z`;
}

function current5mStartEpoch(nowMs = Date.now()) {
  return Math.floor(nowMs / 1000 / 300) * 300;
}

function parseBookSnapshot(bids, offers) {
  // Normalize [{ price: { value } | number, quantity | size }] -> best bid/ask + top-3c ask depth
  const norm = (arr) =>
    (Array.isArray(arr) ? arr : [])
      .map((lvl) => {
        const rawPx = lvl && typeof lvl.price === 'object' ? lvl.price.value : lvl && lvl.price;
        const px = Number(rawPx);
        const qty = Number(lvl && (lvl.quantity ?? lvl.size ?? 0));
        return Number.isFinite(px) && px > 0 && px < 1 && Number.isFinite(qty) && qty > 0
          ? { pxC: Math.round(px * 100), qty }
          : null;
      })
      .filter(Boolean);

  const b = norm(bids).sort((a, z) => z.pxC - a.pxC);
  const o = norm(offers).sort((a, z) => a.pxC - z.pxC);
  const yesBid = b.length ? b[0].pxC : null;
  const yesAsk = o.length ? o[0].pxC : null;
  if (yesBid == null || yesAsk == null || yesAsk < yesBid) return null;

  const noBid = 100 - yesAsk;
  const noAsk = 100 - yesBid;
  const yesAskDepth3c = o.filter((x) => x.pxC <= yesAsk + 3).reduce((s, x) => s + x.qty, 0);
  const noAskDepth3c = b.filter((x) => x.pxC >= yesBid - 3).reduce((s, x) => s + x.qty, 0);

  return {
    yesBid,
    yesAsk,
    noBid,
    noAsk,
    spreadC: yesAsk - yesBid,
    yesAskDepth3c: +yesAskDepth3c.toFixed(1),
    noAskDepth3c: +noAskDepth3c.toFixed(1),
  };
}

function scanCleanestBook(booksByCoin, maxSpreadC = 3, minDepth3c = 100) {
  let best = null;
  for (const [coin, b] of Object.entries(booksByCoin)) {
    if (!b || b.spreadC < 1 || b.spreadC > maxSpreadC) continue;
    const minSideDepth = Math.min(b.yesAskDepth3c, b.noAskDepth3c);
    if (minSideDepth < minDepth3c) continue;
    const quality = minSideDepth / Math.max(1, b.spreadC);
    if (!best || quality > best.quality) {
      best = { coin, spreadC: b.spreadC, minSideDepth, quality: +quality.toFixed(1) };
    }
  }
  return best;
}

if (IS_SELF_TEST) {
  // 1. Deterministic 5m slug generation
  const ep = Date.UTC(2026, 11, 14, 22, 45, 0) / 1000;
  assert.strictEqual(format5mSlug('cpc-btc-updown-5m-', ep), 'cpc-btc-updown-5m-2026-12-14-2245z');
  assert.strictEqual(format5mSlug('cpczec-zec-updown-5m-', ep), 'cpczec-zec-updown-5m-2026-12-14-2245z');

  // 2. Book parsing & depth aggregation
  const parsed = parseBookSnapshot(
    [{ price: { value: '0.48' }, quantity: 140 }, { price: { value: '0.46' }, quantity: 200 }],
    [{ price: { value: '0.50' }, quantity: 180 }, { price: { value: '0.52' }, quantity: 90 }]
  );
  assert.strictEqual(parsed.yesBid, 48);
  assert.strictEqual(parsed.yesAsk, 50);
  assert.strictEqual(parsed.spreadC, 2);
  assert.strictEqual(parsed.yesAskDepth3c, 270);
  assert.strictEqual(parsed.noAskDepth3c, 340);

  // 3. 8-Coin microsecond parallel scan benchmark
  const mockBooks = {};
  for (const { coin } of COINS) {
    mockBooks[coin] = { yesBid: 49, yesAsk: 51, noBid: 49, noAsk: 51, spreadC: 2, yesAskDepth3c: 250, noAskDepth3c: 250 };
  }
  mockBooks.XRP.spreadC = 1;
  mockBooks.XRP.yesAskDepth3c = 420;
  mockBooks.XRP.noAskDepth3c = 380;
  const t0 = performance.now();
  let top = null;
  for (let i = 0; i < 100; i++) top = scanCleanestBook(mockBooks);
  const avgUs = ((performance.now() - t0) / 100) * 1000;
  assert.strictEqual(top.coin, 'XRP');
  assert(avgUs < 500, `8-coin scan exceeded 500us: ${avgUs.toFixed(1)}us`);

  console.log(`SELF_TEST_PASS: poly_us_8coin_ws_starter (3/3 PASS, avg 8-coin scan = ${avgUs.toFixed(1)} us)`);
  process.exit(0);
}

// ======================== LIVE READ-ONLY COLLECTOR ========================

const WebSocket = require('ws');

const booksByCoin = {};
const slugToCoin = new Map();
const subscribedSlugs = new Set();
let ws = null;
let lastEp = 0;

function syncSubscriptions() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const ep = current5mStartEpoch();
  if (ep === lastEp && subscribedSlugs.size === COINS.length) return;
  lastEp = ep;

  const targetSlugs = [];
  slugToCoin.clear();
  for (const { coin, prefix } of COINS) {
    const slug = format5mSlug(prefix, ep);
    slugToCoin.set(slug, coin);
    if (!subscribedSlugs.has(slug)) targetSlugs.push(slug);
  }
  if (!targetSlugs.length) return;

  ws.send(JSON.stringify({
    requestId: `sub-${ep}`,
    subscribe: {
      subscriptionType: 'SUBSCRIPTION_TYPE_MARKET_DATA',
      marketSlugs: targetSlugs,
    },
  }));
  for (const s of targetSlugs) subscribedSlugs.add(s);
}

function connect() {
  subscribedSlugs.clear();
  lastEp = 0;
  ws = new WebSocket(POLY_WS_URL);
  ws.on('open', () => {
    console.log('[8COIN-STARTER] Connected to Polymarket US Public Markets WS');
    syncSubscriptions();
  });
  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(String(raw));
      const md = msg.marketData || msg.data || msg;
      const slug = md && (md.marketSlug || md.slug);
      const coin = slug ? slugToCoin.get(slug) : null;
      if (!coin) return;
      const parsed = parseBookSnapshot(md.bids, md.offers || md.asks);
      if (parsed) booksByCoin[coin] = { ...parsed, slug, updatedMs: Date.now() };
    } catch (_) {}
  });
  ws.on('error', (err) => console.error('[8COIN-STARTER] WS err:', err.message));
  ws.on('close', () => {
    console.log('[8COIN-STARTER] Reconnecting in 3s...');
    setTimeout(connect, 3000);
  });
}

connect();
setInterval(syncSubscriptions, 2000);
setInterval(() => {
  const t0 = performance.now();
  const top = scanCleanestBook(booksByCoin);
  const scanUs = ((performance.now() - t0) * 1000).toFixed(1);
  const active = Object.keys(booksByCoin).length;
  console.log(`[8COIN-STARTER] activeBooks=${active}/8 | scan=${scanUs}us | cleanest=${top ? `${top.coin} (spread=${top.spreadC}c, depth=${top.minSideDepth})` : 'NONE'}`);
}, 5000);
