import esbuild from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

// Bundle TypeScript signalEngine in memory so Node runs the exact same engine as the frontend/Worker
const bundle = esbuild.buildSync({
  entryPoints: [path.join(rootDir, 'src/engine/signalEngine.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});

const signalMod = { exports: {} };
new Function('exports', 'module', 'require', bundle.outputFiles[0].text)(
  signalMod.exports,
  signalMod,
  require
);

const { analyzeCandles, extractBtcContext, extractHigherTimeframeContext } = signalMod.exports;

const WORKER_URL = (process.env.WORKER_URL || '').replace(/\/+$/, '');
const ADMIN_TOKEN = (process.env.ADMIN_TOKEN || '').trim();
const DRY_RUN = process.env.DRY_RUN === '1';

const BINANCE_ENDPOINTS = [
  'https://data-api.binance.vision/api/v3',
  'https://api.binance.com/api/v3',
];

const DEFAULT_POOL = [
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT',
  'ADAUSDT', 'AVAXUSDT', 'TRXUSDT', 'LINKUSDT', 'SUIUSDT', 'DOTUSDT',
  'TONUSDT', 'LTCUSDT', 'BCHUSDT', 'NEARUSDT', 'APTUSDT', 'ARBUSDT',
  'OPUSDT', 'UNIUSDT', 'AAVEUSDT', 'PEPEUSDT', 'SHIBUSDT', 'FILUSDT',
  'ATOMUSDT', 'INJUSDT', 'FETUSDT', 'RENDERUSDT', 'WIFUSDT', 'TAOUSDT',
];

const TIMEFRAMES = ['15m', '1h', '4h'];
const HTF_MAP = {
  '15m': '1h',
  '1h': '4h',
  '4h': '1d',
};

const klineCache = new Map();

async function fetchBinanceKlines(symbol, interval, limit = 400) {
  const key = `${symbol}:${interval}`;
  if (klineCache.has(key)) return klineCache.get(key);

  let lastErr;
  for (const base of BINANCE_ENDPOINTS) {
    try {
      const url = `${base}/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`${base} HTTP ${res.status}`);
      const raw = await res.json();
      const candles = raw.map((k) => ({
        time: Math.floor(k[0] / 1000),
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4]),
        volume: Number(k[5]),
        trades: Number(k[8]) || 0,
        takerBuyVolume: Number(k[9]) || 0,
      }));
      klineCache.set(key, candles);
      return candles;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

async function fetchActiveSymbols() {
  if (!WORKER_URL) return DEFAULT_POOL;
  try {
    const [poolRes, watchRes] = await Promise.all([
      fetch(`${WORKER_URL}/api/pool`),
      fetch(`${WORKER_URL}/api/watchlist`),
    ]);
    const poolJson = poolRes.ok ? await poolRes.json() : { symbols: [] };
    const watchJson = watchRes.ok ? await watchRes.json() : { symbols: [] };
    const merged = new Set([
      ...(Array.isArray(watchJson.symbols) ? watchJson.symbols : []),
      ...(Array.isArray(poolJson.symbols) ? poolJson.symbols : []),
    ]);
    if (!merged.has('BTCUSDT')) merged.add('BTCUSDT');
    return merged.size > 0 ? Array.from(merged) : DEFAULT_POOL;
  } catch {
    return DEFAULT_POOL;
  }
}

async function runWithConcurrency(items, limit, fn) {
  let idx = 0;
  const workers = Array.from({ length: limit }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      await fn(current);
    }
  });
  await Promise.all(workers);
}

async function postIngest(timeframe, items) {
  if (DRY_RUN || !WORKER_URL) {
    console.log(`[DRY_RUN] ${timeframe}: ${items.length} items ready`);
    return { ok: true, ingested: items.length, alerts: 0 };
  }

  let totalIngested = 0;
  let totalAlerts = 0;
  const chunkSize = 12;

  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    const res = await fetch(`${WORKER_URL}/api/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(ADMIN_TOKEN ? { Authorization: `Bearer ${ADMIN_TOKEN}` } : {}),
      },
      body: JSON.stringify({ timeframe, items: chunk }),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Ingest failed (${res.status}): ${text}`);
    }
    const json = JSON.parse(text);
    totalIngested += json.ingested || 0;
    totalAlerts += json.alerts || 0;
  }

  return { ok: true, ingested: totalIngested, alerts: totalAlerts };
}

async function main() {
  if (!WORKER_URL && !DRY_RUN) {
    throw new Error('WORKER_URL environment variable is required');
  }

  const symbols = await fetchActiveSymbols();
  console.log(`Scanning ${symbols.length} Binance USDT symbols across ${TIMEFRAMES.join(', ')}...`);

  // Preload all needed candles (400 bars for 15m/1h/4h, 140 bars for 1d HTF)
  const fetchTasks = [];
  for (const sym of symbols) {
    for (const tf of TIMEFRAMES) {
      fetchTasks.push({ sym, tf, limit: 400 });
    }
    fetchTasks.push({ sym, tf: '1d', limit: 140 });
  }

  let failures = 0;
  await runWithConcurrency(fetchTasks, 6, async ({ sym, tf, limit }) => {
    try {
      await fetchBinanceKlines(sym, tf, limit);
    } catch (err) {
      failures += 1;
      console.warn(`Failed ${sym} ${tf}:`, err.message);
    }
  });

  if (failures === fetchTasks.length) {
    throw new Error('All Binance kline requests failed');
  }

  for (const tf of TIMEFRAMES) {
    const htf = HTF_MAP[tf];
    const btcCandles = klineCache.get(`BTCUSDT:${tf}`) || [];
    const btcContext = btcCandles.length >= 55 ? extractBtcContext(btcCandles) : null;
    const ingestItems = [];

    for (const sym of symbols) {
      const candles = klineCache.get(`${sym}:${tf}`);
      if (!candles || candles.length < 40) continue;

      const htfCandles = klineCache.get(`${sym}:${htf}`) || [];
      const higherTimeframe =
        htfCandles.length >= 55 ? extractHigherTimeframeContext(htfCandles, htf) : null;

      const analysis = analyzeCandles(
        sym,
        candles,
        tf,
        'balanced',
        { higherTimeframe, btcContext, skipBacktest: true },
        false
      );

      const closedIdx = candles.length >= 2 ? candles.length - 2 : candles.length - 1;
      const signalPrice = candles[closedIdx].close;

      ingestItems.push({
        symbol: sym,
        action: analysis.action,
        score: analysis.score,
        confidence: analysis.confidence,
        trend: analysis.trend,
        regime: analysis.regime,
        trendStrength: analysis.trendStrength,
        price: signalPrice,
        summaryReasons: analysis.summaryReasons,
        mtfTrend: analysis.mtfContext?.trend ?? null,
        mtfTimeframe: analysis.mtfContext?.timeframe ?? null,
        squeezeActive: analysis.squeezeActive,
        breakoutAlert: analysis.breakoutAlert ?? null,
        sparkline: candles.slice(-24).map((c) => c.close),
        slPrice: analysis.riskLevels?.stopLoss ?? null,
        tp1Price: analysis.riskLevels?.takeProfit1 ?? null,
        tp2Price: analysis.riskLevels?.takeProfit2 ?? null,
        recentCandles: candles.slice(-75).map((c) => ({
          time: c.time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        })),
      });
    }

    const res = await postIngest(tf, ingestItems);
    console.log(`Ingested ${tf}: ${res.ingested} coins, ${res.alerts} new alerts`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
