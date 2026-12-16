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
const TOP_UNIVERSE_SIZE = 100;
const MIN_QUOTE_VOLUME = 2_000_000;
const EXCLUDED_BASES = new Set([
  'USDC', 'FDUSD', 'TUSD', 'BUSD', 'DAI', 'USDP', 'USD1', 'EUR', 'EURI',
  'AEUR', 'USDE', 'BFUSD', 'RLUSD', 'XUSD',
]);
const HTF_MAP = {
  '15m': '1h',
  '1h': '4h',
  '4h': '1d',
};
const TF_SECONDS = { '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };

const klineCache = new Map();
const runState = {
  startedAt: Math.floor(Date.now() / 1000),
  universeCount: 0,
  scannedCount: 0,
  failedCount: 0,
  errors: [],
};

function isScanEligibleSymbol(symbol) {
  if (!symbol.endsWith('USDT')) return false;
  const base = symbol.slice(0, -4);
  if (!base || EXCLUDED_BASES.has(base)) return false;
  return !['UP', 'DOWN', 'BULL', 'BEAR'].some((suffix) => base.endsWith(suffix));
}

async function fetchBinanceUniverse() {
  let lastErr;
  for (const base of BINANCE_ENDPOINTS) {
    try {
      const res = await fetch(`${base}/ticker/24hr`, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`${base} HTTP ${res.status}`);
      const tickers = await res.json();
      return tickers
        .filter((item) => isScanEligibleSymbol(item.symbol) && Number(item.quoteVolume) >= MIN_QUOTE_VOLUME)
        .sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume))
        .slice(0, TOP_UNIVERSE_SIZE)
        .map((item) => item.symbol);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Binance 24h universe unavailable');
}

async function fetchBinanceKlines(symbol, interval, limit = 400) {
  const key = `${symbol}:${interval}`;
  if (klineCache.has(key)) return klineCache.get(key);

  let lastErr;
  for (const base of BINANCE_ENDPOINTS) {
    try {
      const url = `${base}/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`;
      let res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (res.status === 429 || res.status === 418) {
        const retryAfter = Math.min(30, Math.max(1, Number(res.headers.get('Retry-After') || 3)));
        await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000));
        res = await fetch(url, { headers: { Accept: 'application/json' } });
      }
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

function onlyClosedCandles(candles, timeframe) {
  const seconds = TF_SECONDS[timeframe];
  const now = Math.floor(Date.now() / 1000);
  return candles.filter((candle) => candle.time + seconds <= now);
}

async function fetchActiveSymbols() {
  let dynamicSymbols = [];
  try {
    dynamicSymbols = await fetchBinanceUniverse();
  } catch (err) {
    console.warn('Could not load dynamic Binance universe:', err.message);
    runState.failedCount = 1;
    runState.errors.push(`Dynamic market universe: ${err.message}`);
  }

  if (!WORKER_URL) return dynamicSymbols.length ? dynamicSymbols : DEFAULT_POOL;
  try {
    const [poolRes, watchRes] = await Promise.all([
      fetch(`${WORKER_URL}/api/pool`),
      fetch(`${WORKER_URL}/api/watchlist`),
    ]);
    const poolJson = poolRes.ok ? await poolRes.json() : { symbols: [] };
    const watchJson = watchRes.ok ? await watchRes.json() : { symbols: [] };
    const overrides = new Set([
      ...(Array.isArray(watchJson.symbols) ? watchJson.symbols : []),
      ...(Array.isArray(poolJson.symbols) ? poolJson.symbols : []),
    ]);
    const merged = new Set([...overrides, ...dynamicSymbols]);
    if (dynamicSymbols.length === 0) {
      for (const symbol of DEFAULT_POOL) {
        if (merged.size >= TOP_UNIVERSE_SIZE + overrides.size) break;
        merged.add(symbol);
      }
    }
    merged.add('BTCUSDT');
    return Array.from(merged).filter(isScanEligibleSymbol);
  } catch {
    return dynamicSymbols.length ? [...new Set([...dynamicSymbols, ...DEFAULT_POOL])] : DEFAULT_POOL;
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
  runState.startedAt = Math.floor(Date.now() / 1000);
  if (!WORKER_URL && !DRY_RUN) {
    throw new Error('WORKER_URL environment variable is required');
  }

  const symbols = await fetchActiveSymbols();
  runState.universeCount = symbols.length;
  console.log(`Scanning ${symbols.length} Binance USDT symbols across ${TIMEFRAMES.join(', ')}...`);

  // Preload all needed candles (400 bars for 15m/1h/4h, 140 bars for 1d HTF)
  const fetchTasks = [];
  for (const sym of symbols) {
    for (const tf of TIMEFRAMES) {
      fetchTasks.push({ sym, tf, limit: 400 });
    }
    fetchTasks.push({ sym, tf: '1d', limit: 140 });
  }

  let failures = runState.failedCount;
  let klineFailures = 0;
  await runWithConcurrency(fetchTasks, 6, async ({ sym, tf, limit }) => {
    try {
      await fetchBinanceKlines(sym, tf, limit);
    } catch (err) {
      failures += 1;
      klineFailures += 1;
      runState.errors.push(`${sym} ${tf}: ${err.message}`);
      console.warn(`Failed ${sym} ${tf}:`, err.message);
    }
  });
  runState.failedCount = failures;

  if (klineFailures >= fetchTasks.length) {
    throw new Error('All Binance kline requests failed');
  }

  let totalIngested = 0;
  for (const tf of TIMEFRAMES) {
    const htf = HTF_MAP[tf];
    const btcCandles = onlyClosedCandles(klineCache.get(`BTCUSDT:${tf}`) || [], tf);
    const btcContext = btcCandles.length >= 55 ? extractBtcContext(btcCandles) : null;
    const ingestItems = [];

    for (const sym of symbols) {
      const candles = klineCache.get(`${sym}:${tf}`);
      if (!candles || candles.length < 40) continue;

      const htfCandles = onlyClosedCandles(klineCache.get(`${sym}:${htf}`) || [], htf);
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
      const closedCandles = candles.slice(0, closedIdx + 1);
      const signalCandle = candles[closedIdx];
      const signalPrice = signalCandle.close;

      ingestItems.push({
        symbol: sym,
        action: analysis.action,
        score: analysis.score,
        confidence: analysis.confidence,
        trend: analysis.trend,
        regime: analysis.regime,
        trendStrength: analysis.trendStrength,
        price: signalPrice,
        candleTime: signalCandle.time,
        summaryReasons: analysis.summaryReasons,
        mtfTrend: analysis.mtfContext?.trend ?? null,
        mtfTimeframe: analysis.mtfContext?.timeframe ?? null,
        squeezeActive: analysis.squeezeActive,
        breakoutAlert: analysis.breakoutAlert ?? null,
        sparkline: closedCandles.slice(-24).map((c) => c.close),
        slPrice: analysis.riskLevels?.stopLoss ?? null,
        tp1Price: analysis.riskLevels?.takeProfit1 ?? null,
        tp2Price: analysis.riskLevels?.takeProfit2 ?? null,
        recentCandles: closedCandles.slice(-75).map((c) => ({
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
    totalIngested += res.ingested;
    runState.scannedCount = symbols.filter((symbol) => (klineCache.get(`${symbol}:15m`) || []).length >= 40).length;
    console.log(`Ingested ${tf}: ${res.ingested} coins, ${res.alerts} new alerts`);
  }

  const runSummary = {
    status: failures > 0 ? 'partial' : 'success',
    source: 'github-actions',
    startedAt: runState.startedAt,
    finishedAt: Math.floor(Date.now() / 1000),
    universeCount: symbols.length,
    scannedCount: totalIngested,
    failedCount: failures,
    errors: failures > 0 ? runState.errors : [],
  };
  await postScanRun(runSummary);
  console.log(`Scan summary: ${JSON.stringify(runSummary)}`);
}

async function postScanRun(summary) {
  if (DRY_RUN || !WORKER_URL) return;
  try {
    const res = await fetch(`${WORKER_URL}/api/scan-run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(ADMIN_TOKEN ? { Authorization: `Bearer ${ADMIN_TOKEN}` } : {}),
      },
      body: JSON.stringify(summary),
    });
    if (!res.ok) throw new Error(`Scan status failed (${res.status}): ${await res.text()}`);
  } catch (err) {
    console.warn(err.message);
  }
}

main().catch(async (err) => {
  console.error(err);
  const now = Math.floor(Date.now() / 1000);
  await postScanRun({
    status: 'failed',
    source: 'github-actions',
    startedAt: runState.startedAt,
    finishedAt: now,
    universeCount: runState.universeCount,
    scannedCount: runState.scannedCount,
    failedCount: Math.max(1, runState.failedCount),
    errors: [err.message || String(err)],
  });
  process.exit(1);
});
