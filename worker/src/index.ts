import type {
  BtcMarketContext,
  Candle,
  HigherTimeframeContext,
  SignalAction,
  Timeframe,
} from '../../src/types/crypto';
import {
  analyzeCandles,
  extractBtcContext,
  extractHigherTimeframeContext,
} from '../../src/engine/signalEngine';

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  SCAN_TIMEFRAME?: string;
  SCAN_TIMEFRAMES?: string;
  BATCH_SIZE?: string;
  TOP_POOL_SIZE?: string;
  ADMIN_TOKEN?: string;
}

const BINANCE_REST = [
  'https://data-api.binance.vision/api/v3',
  'https://api4.binance.com/api/v3',
  'https://api.binance.com/api/v3',
];

const TOP_USDT_POOL = [
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT',
  'ADAUSDT', 'AVAXUSDT', 'TRXUSDT', 'LINKUSDT', 'SUIUSDT', 'DOTUSDT',
  'TONUSDT', 'LTCUSDT', 'BCHUSDT', 'NEARUSDT', 'APTUSDT', 'ARBUSDT',
  'OPUSDT', 'UNIUSDT', 'AAVEUSDT', 'PEPEUSDT', 'SHIBUSDT', 'FILUSDT',
  'ATOMUSDT', 'INJUSDT', 'FETUSDT', 'RENDERUSDT', 'WIFUSDT', 'TAOUSDT',
];

function corsHeaders(): HeadersInit {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token',
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(),
    },
  });
}

function isAuthorized(request: Request, env: Env): boolean {
  if (!env.ADMIN_TOKEN) return true;
  const authHeader = request.headers.get('Authorization');
  const tokenHeader = request.headers.get('X-Admin-Token');
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  const provided = bearer || tokenHeader?.trim() || '';
  return provided.length > 0 && provided === env.ADMIN_TOKEN;
}

function getHigherTf(tf: Timeframe): Timeframe {
  switch (tf) {
    case '5m':
    case '15m':
      return '1h';
    case '1h':
      return '4h';
    case '4h':
      return '1d';
    case '1d':
      return '1w';
    case '1w':
      return '1w';
  }
}

async function fetchBinanceJson<T>(path: string): Promise<T> {
  const errs: string[] = [];
  for (const base of BINANCE_REST) {
    try {
      const res = await fetch(`${base}${path}`, {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`${base} HTTP ${res.status}`);
      return (await res.json()) as T;
    } catch (err) {
      errs.push(err instanceof Error ? err.message : String(err));
    }
  }
  throw new Error(errs.join(' | '));
}

type RawKline = [
  number, string, string, string, string, string,
  number, string, number, string, string, string
];

async function fetchWorkerKlines(symbol: string, tf: Timeframe, limit: number): Promise<Candle[]> {
  const raw = await fetchBinanceJson<RawKline[]>(
    `/klines?symbol=${encodeURIComponent(symbol)}&interval=${tf}&limit=${limit}`
  );
  return raw.map((k) => ({
    time: Math.floor(k[0] / 1000),
    open: Number(k[1]),
    high: Number(k[2]),
    low: Number(k[3]),
    close: Number(k[4]),
    volume: Number(k[5]),
    trades: Number(k[8]) || 0,
    takerBuyVolume: Number(k[9]) || 0,
  }));
}

const ALLOWED_TFS = new Set<Timeframe>(['5m', '15m', '1h', '4h', '1d', '1w']);

function parseTimeframes(env: Env): Timeframe[] {
  const raw = env.SCAN_TIMEFRAMES || env.SCAN_TIMEFRAME || '15m,1h,4h';
  const list = raw
    .split(',')
    .map((s) => s.trim() as Timeframe)
    .filter((tf) => ALLOWED_TFS.has(tf));
  return list.length > 0 ? list : ['1h'];
}

function getTfSeconds(tf: Timeframe): number {
  switch (tf) {
    case '5m':
      return 300;
    case '15m':
      return 900;
    case '1h':
      return 3600;
    case '4h':
      return 14400;
    case '1d':
      return 86400;
    case '1w':
      return 604800;
  }
}

function onlyClosedCandles(candles: Candle[], tf: Timeframe): Candle[] {
  const nowSec = Math.floor(Date.now() / 1000);
  const duration = getTfSeconds(tf);
  return candles.filter((candle) => candle.time + duration <= nowSec);
}

function toDirection(action?: string | null): 'BUY' | 'SELL' | 'NEUTRAL' {
  if (action === 'BUY' || action === 'STRONG_BUY') return 'BUY';
  if (action === 'SELL' || action === 'STRONG_SELL') return 'SELL';
  return 'NEUTRAL';
}

function shouldOpenPaperTrade(
  tf: Timeframe,
  newDir: 'BUY' | 'SELL' | 'NEUTRAL',
  mtfTrend?: string | null,
  trendStrength = 0
): boolean {
  if (newDir === 'NEUTRAL') return false;
  if (!ALLOWED_TFS.has(tf)) return false;
  if (trendStrength < 20) return false;
  if (newDir === 'BUY' && mtfTrend === 'DOWNTREND') return false;
  if (newDir === 'SELL' && mtfTrend === 'UPTREND') return false;
  return true;
}

async function resolveOpenSignalsForSymbol(
  db: D1Database,
  symbol: string,
  tf: Timeframe,
  candles: Candle[]
): Promise<void> {
  if (candles.length < 2) return;
  const openRows = await db
    .prepare(
      `SELECT id, action, price, sl_price, tp1_price, tp2_price, position_size_usd, created_at
       FROM signal_history
       WHERE symbol = ? AND timeframe = ? AND status = 'OPEN'`
    )
    .bind(symbol, tf)
    .all<{
      id: number;
      action: string;
      price: number;
      sl_price: number | null;
      tp1_price: number | null;
      tp2_price: number | null;
      position_size_usd: number | null;
      created_at: number;
    }>();

  const rows = openRows.results || [];
  if (rows.length === 0) return;

  const tfSec = getTfSeconds(tf);
  const nowSec = Math.floor(Date.now() / 1000);
  const latestClose = candles[candles.length - 1].close;

  for (const row of rows) {
    const dir = toDirection(row.action);
    if (dir === 'NEUTRAL') continue;

    const posSize = Number(row.position_size_usd) || 1000;
    const sl = row.sl_price ?? (dir === 'BUY' ? row.price * 0.96 : row.price * 1.04);
    const tp1 = row.tp1_price ?? (dir === 'BUY' ? row.price * 1.035 : row.price * 0.965);
    const tp2 = row.tp2_price ?? (dir === 'BUY' ? row.price * 1.065 : row.price * 0.935);
    const breakevenSl = dir === 'BUY' ? row.price * 1.0025 : row.price * 0.9975;

    let status: string | null = null;
    let exitPrice: number | null = null;
    let tp1Taken = false;

    const futureBars = candles.filter((c) => c.time > row.created_at);
    for (const bar of futureBars) {
      if (dir === 'BUY') {
        if (!tp1Taken) {
          if (bar.low <= sl) {
            status = 'SL_HIT';
            exitPrice = sl;
            break;
          }
          if (bar.high >= tp2) {
            tp1Taken = true;
            status = 'TP2_HIT';
            exitPrice = tp2;
            break;
          }
          if (bar.high >= tp1) {
            // Take 50% profit at TP1 and move Stop-Loss to Breakeven for the remaining 50%
            tp1Taken = true;
          }
        } else {
          if (bar.high >= tp2) {
            status = 'TP2_HIT';
            exitPrice = tp2;
            break;
          }
          if (bar.low <= breakevenSl) {
            status = 'TP1_HIT';
            exitPrice = breakevenSl;
            break;
          }
        }
      } else {
        if (!tp1Taken) {
          if (bar.high >= sl) {
            status = 'SL_HIT';
            exitPrice = sl;
            break;
          }
          if (bar.low <= tp2) {
            tp1Taken = true;
            status = 'TP2_HIT';
            exitPrice = tp2;
            break;
          }
          if (bar.low <= tp1) {
            tp1Taken = true;
          }
        } else {
          if (bar.low <= tp2) {
            status = 'TP2_HIT';
            exitPrice = tp2;
            break;
          }
          if (bar.high >= breakevenSl) {
            status = 'TP1_HIT';
            exitPrice = breakevenSl;
            break;
          }
        }
      }
    }

    // Expire signal after 72 bars if still open
    if (!status && nowSec - row.created_at >= tfSec * 72) {
      status = tp1Taken ? 'TP1_HIT' : 'EXPIRED';
      exitPrice = latestClose;
    }

    const calcPct = (p: number) =>
      dir === 'BUY' ? ((p - row.price) / row.price) * 100 : ((row.price - p) / row.price) * 100;

    if (status && exitPrice !== null) {
      const rawPct = tp1Taken
        ? 0.5 * calcPct(tp1) + 0.5 * calcPct(exitPrice)
        : calcPct(exitPrice);
      const netPct = Number((rawPct - 0.2).toFixed(2));
      const pnlUsd = Number(((posSize * netPct) / 100).toFixed(2));

      await db
        .prepare(
          `UPDATE signal_history
           SET status = ?, exit_price = ?, current_price = ?, return_pct = ?, pnl_usd = ?, resolved_at = ?
           WHERE id = ?`
        )
        .bind(status, exitPrice, exitPrice, netPct, pnlUsd, nowSec, row.id)
        .run();
    } else {
      // Live floating Paper Trading PnL (50% locked at TP1 if hit + 50% at latestClose)
      const rawPct = tp1Taken
        ? 0.5 * calcPct(tp1) + 0.5 * calcPct(latestClose)
        : calcPct(latestClose);
      const netPct = Number((rawPct - 0.2).toFixed(2));
      const pnlUsd = Number(((posSize * netPct) / 100).toFixed(2));

      await db
        .prepare(
          `UPDATE signal_history
           SET current_price = ?, return_pct = ?, pnl_usd = ?
           WHERE id = ?`
        )
        .bind(latestClose, netPct, pnlUsd, row.id)
        .run();
    }
  }
}

async function getWatchlistSymbols(db: D1Database): Promise<string[]> {
  try {
    const rows = await db
      .prepare(`SELECT symbol FROM watchlist ORDER BY created_at ASC`)
      .all<{ symbol: string }>();
    return (rows.results || []).map((r) => r.symbol);
  } catch {
    return [];
  }
}

async function getScanPoolSymbols(db: D1Database): Promise<string[]> {
  try {
    const rows = await db
      .prepare(`SELECT symbol FROM scan_pool ORDER BY added_at ASC, symbol ASC`)
      .all<{ symbol: string }>();
    const existing = (rows.results || []).map((r) => r.symbol);
    if (existing.length > 0) return existing;

    // Seed default TOP_USDT_POOL on first run
    const nowSec = Math.floor(Date.now() / 1000);
    const stmts = TOP_USDT_POOL.map((sym, idx) =>
      db
        .prepare(`INSERT OR IGNORE INTO scan_pool (symbol, added_at) VALUES (?, ?)`)
        .bind(sym, nowSec + idx)
    );
    await db.batch(stmts);
    return [...TOP_USDT_POOL];
  } catch {
    return [...TOP_USDT_POOL];
  }
}

async function runBatchScan(
  env: Env,
  requestedTf?: Timeframe | null
): Promise<{ scanned: number; alerts: number; timeframe: Timeframe; errors: string[] }> {
  const tfList = parseTimeframes(env);
  const batchSize = Math.min(8, Math.max(1, Number(env.BATCH_SIZE || '5')));

  // Combine D1 watchlist (prioritized) + dynamic scan_pool
  const [watchlistSymbols, scanPoolSymbols] = await Promise.all([
    getWatchlistSymbols(env.DB),
    getScanPoolSymbols(env.DB),
  ]);
  const poolSet = new Set<string>([...watchlistSymbols, ...scanPoolSymbols]);
  const topSymbols = Array.from(poolSet);

  // Read rotation state from D1
  const stateRows = await env.DB.prepare(
    `SELECT key, value FROM scan_state WHERE key IN ('batch_offset', 'tf_index')`
  ).all<{ key: string; value: string }>();

  const stateMap = new Map((stateRows.results || []).map((r) => [r.key, Number(r.value) || 0]));
  const offset = (stateMap.get('batch_offset') ?? 0) % topSymbols.length;
  const tfIndex = (stateMap.get('tf_index') ?? 0) % tfList.length;
  const tf: Timeframe = requestedTf && ALLOWED_TFS.has(requestedTf) ? requestedTf : tfList[tfIndex];
  const htf = getHigherTf(tf);

  const batch: string[] = [];
  for (let i = 0; i < Math.min(batchSize, topSymbols.length); i++) {
    batch.push(topSymbols[(offset + i) % topSymbols.length]);
  }
  if (!batch.includes('BTCUSDT')) {
    batch.unshift('BTCUSDT');
  }

  // 3. Fetch BTC context first (220 bars covers EMA200 with low CPU)
  let btcContext: BtcMarketContext | null = null;
  let btcCandlesCached: Candle[] | null = null;
  try {
    btcCandlesCached = await fetchWorkerKlines('BTCUSDT', tf, 220);
    btcContext = extractBtcContext(onlyClosedCandles(btcCandlesCached, tf));
  } catch {
    // Continue without BTC context
  }

  let scanned = 0;
  let alerts = 0;
  const errors: string[] = [];
  const nowSec = Math.floor(Date.now() / 1000);

  for (const symbol of batch) {
    try {
      const candles =
        symbol === 'BTCUSDT' && btcCandlesCached
          ? btcCandlesCached
          : await fetchWorkerKlines(symbol, tf, 220);

      if (candles.length < 40) continue;

      let htfCtx: HigherTimeframeContext | null = null;
      if (htf !== tf) {
        try {
          const htfCandles = onlyClosedCandles(await fetchWorkerKlines(symbol, htf, 100), htf);
          htfCtx = extractHigherTimeframeContext(htfCandles, htf);
        } catch {
          htfCtx = null;
        }
      }

      const analysis = analyzeCandles(
        symbol,
        candles,
        tf,
        'balanced',
        { higherTimeframe: htfCtx, btcContext, skipBacktest: true },
        false
      );

      const lastClosedIdx = Math.max(0, candles.length - 2);
      const closedCandles = candles.slice(0, lastClosedIdx + 1);
      const lastClosedCandle = closedCandles[closedCandles.length - 1];
      const latestPrice = lastClosedCandle.close;
      const sparkline = closedCandles.slice(-24).map((c) => c.close);

      const prevRow = await env.DB.prepare(
        `SELECT action FROM signals_latest WHERE symbol = ? AND timeframe = ?`
      )
        .bind(symbol, tf)
        .first<{ action: string }>();

      await env.DB.prepare(
        `INSERT INTO signals_latest (
          symbol, timeframe, action, score, confidence, trend, regime,
          trend_strength, price, summary_reasons, mtf_trend, mtf_timeframe,
          squeeze_active, breakout_alert, sparkline, updated_at, candle_time
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(symbol, timeframe) DO UPDATE SET
          action = excluded.action,
          score = excluded.score,
          confidence = excluded.confidence,
          trend = excluded.trend,
          regime = excluded.regime,
          trend_strength = excluded.trend_strength,
          price = excluded.price,
          summary_reasons = excluded.summary_reasons,
          mtf_trend = excluded.mtf_trend,
          mtf_timeframe = excluded.mtf_timeframe,
          squeeze_active = excluded.squeeze_active,
          breakout_alert = excluded.breakout_alert,
          sparkline = excluded.sparkline,
          updated_at = excluded.updated_at,
          candle_time = excluded.candle_time
        WHERE signals_latest.candle_time IS NULL
           OR signals_latest.candle_time < excluded.candle_time`
      )
        .bind(
          symbol,
          tf,
          analysis.action,
          analysis.score,
          analysis.confidence,
          analysis.trend,
          analysis.regime,
          analysis.trendStrength,
          latestPrice,
          JSON.stringify(analysis.summaryReasons),
          analysis.mtfContext?.trend ?? null,
          analysis.mtfContext?.timeframe ?? null,
          analysis.squeezeActive ? 1 : 0,
          analysis.breakoutAlert ?? null,
          JSON.stringify(sparkline),
          nowSec,
          lastClosedCandle.time
        )
        .run();

      scanned += 1;

      // Resolve any open historical signals for this symbol/timeframe using fresh candles
      await resolveOpenSignalsForSymbol(env.DB, symbol, tf, closedCandles);

      // Hysteresis: only log new signal if direction changed (not BUY<->STRONG_BUY oscillation)
      // and no same-direction signal was logged in the last 4 bars
      const newDir = toDirection(analysis.action);
      const prevDir = toDirection(prevRow?.action);
      const cooldownSec = getTfSeconds(tf) * 4;

      if (
        shouldOpenPaperTrade(tf, newDir, analysis.mtfContext?.trend, analysis.trendStrength) &&
        newDir !== prevDir
      ) {
        const recentSame = await env.DB.prepare(
          `SELECT id FROM signal_history
           WHERE symbol = ? AND timeframe = ? AND created_at > ?
           LIMIT 1`
        )
          .bind(symbol, tf, nowSec - cooldownSec)
          .first<{ id: number }>();

        if (!recentSame) {
          const slPrice = analysis.riskLevels?.stopLoss ?? null;
          const tp1Price = analysis.riskLevels?.takeProfit1 ?? null;
          const tp2Price = analysis.riskLevels?.takeProfit2 ?? null;

          await env.DB.prepare(
            `INSERT INTO signal_history (
              symbol, timeframe, action, score, price, reasons,
              sl_price, tp1_price, tp2_price, position_size_usd,
              current_price, status, return_pct, pnl_usd, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1000, ?, 'OPEN', -0.2, -2.0, ?)`
          )
            .bind(
              symbol,
              tf,
              analysis.action,
              analysis.score,
              latestPrice,
              JSON.stringify(analysis.summaryReasons),
              slPrice,
              tp1Price,
              tp2Price,
              latestPrice,
              nowSec
            )
            .run();

          alerts += 1;
        }
      }
    } catch (err) {
      errors.push(`${symbol}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (!requestedTf) {
    const nextTfIndex = (tfIndex + 1) % tfList.length;
    const nextOffset =
      nextTfIndex === 0 ? (offset + batchSize) % topSymbols.length : offset;

    const stmts = [
      env.DB.prepare(
        `INSERT INTO scan_state (key, value) VALUES ('tf_index', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      ).bind(String(nextTfIndex)),
      env.DB.prepare(
        `INSERT INTO scan_state (key, value) VALUES ('batch_offset', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      ).bind(String(nextOffset)),
    ];

    // Retention: once per full cycle, clean resolved signal_history older than 60 days
    if (nextTfIndex === 0 && nextOffset === 0) {
      const cutoff = nowSec - 60 * 86400;
      stmts.push(
        env.DB.prepare(
          `DELETE FROM signal_history WHERE status != 'OPEN' AND created_at < ?`
        ).bind(cutoff)
      );
    }

    await env.DB.batch(stmts);
  }

  return { scanned, alerts, timeframe: tf, errors };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);

    if (!url.pathname.startsWith('/api/') && env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    if (url.pathname === '/api/health') {
      const latest = await env.DB.prepare(
        `SELECT MAX(updated_at) AS lastScanAt, MAX(candle_time) AS lastCandleTime,
                COUNT(*) AS totalRows FROM signals_latest`
      ).first<{ lastScanAt: number | null; lastCandleTime: number | null; totalRows: number }>();
      const latestRun = await env.DB.prepare(
        `SELECT status, source, started_at AS startedAt, finished_at AS finishedAt,
                universe_count AS universeCount, scanned_count AS scannedCount,
                failed_count AS failedCount, error_summary AS errorSummary
         FROM scan_runs ORDER BY finished_at DESC LIMIT 1`
      ).first();

      return jsonResponse({
        ok: true,
        authRequired: Boolean(env.ADMIN_TOKEN),
        lastScanAt: latest?.lastScanAt ?? null,
        lastCandleTime: latest?.lastCandleTime ?? null,
        totalRows: latest?.totalRows ?? 0,
        latestRun: latestRun ?? null,
      });
    }

    if (url.pathname === '/api/auth-status' && request.method === 'GET') {
      return jsonResponse({
        protected: Boolean(env.ADMIN_TOKEN),
        authorized: isAuthorized(request, env),
      });
    }

    if (url.pathname === '/api/scan-run' && request.method === 'POST') {
      if (!isAuthorized(request, env)) {
        return jsonResponse({ ok: false, error: 'Unauthorized' }, 401);
      }
      try {
        const body = (await request.json()) as {
          status?: string;
          source?: string;
          startedAt?: number;
          finishedAt?: number;
          universeCount?: number;
          scannedCount?: number;
          failedCount?: number;
          errors?: string[];
        };
        const startedAt = Number(body.startedAt);
        const finishedAt = Number(body.finishedAt);
        const status = body.status === 'success' || body.status === 'partial' ? body.status : 'failed';
        if (!Number.isFinite(startedAt) || !Number.isFinite(finishedAt) || finishedAt < startedAt) {
          return jsonResponse({ ok: false, error: 'Invalid scan timestamps' }, 400);
        }
        const errorSummary = Array.isArray(body.errors)
          ? body.errors.slice(0, 8).map((e) => String(e).slice(0, 180)).join(' | ').slice(0, 1200)
          : null;
        await env.DB.prepare(
          `INSERT INTO scan_runs (
            status, source, started_at, finished_at, universe_count,
            scanned_count, failed_count, error_summary
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          status,
          String(body.source || 'github-actions').slice(0, 40),
          Math.floor(startedAt),
          Math.floor(finishedAt),
          Math.max(0, Math.floor(Number(body.universeCount) || 0)),
          Math.max(0, Math.floor(Number(body.scannedCount) || 0)),
          Math.max(0, Math.floor(Number(body.failedCount) || 0)),
          errorSummary
        ).run();
        await env.DB.prepare(
          `DELETE FROM scan_runs WHERE id NOT IN (
            SELECT id FROM scan_runs ORDER BY finished_at DESC LIMIT 500
          )`
        ).run();
        return jsonResponse({ ok: true });
      } catch (err) {
        return jsonResponse({ ok: false, error: err instanceof Error ? err.message : 'Scan log failed' }, 500);
      }
    }

    if (url.pathname === '/api/signals' && request.method === 'GET') {
      const tf = url.searchParams.get('timeframe') || env.SCAN_TIMEFRAME || '1h';
      const rows =
        tf === 'all'
          ? await env.DB.prepare(
              `SELECT * FROM signals_latest ORDER BY ABS(score - 50) DESC, updated_at DESC`
            ).all()
          : await env.DB.prepare(
              `SELECT * FROM signals_latest WHERE timeframe = ? ORDER BY ABS(score - 50) DESC, updated_at DESC`
            )
              .bind(tf)
              .all();

      const items = (rows.results || []).map((r) => ({
        ...r,
        summary_reasons: JSON.parse(String(r.summary_reasons || '[]')),
        sparkline: r.sparkline ? JSON.parse(String(r.sparkline)) : [],
        squeeze_active: Boolean(r.squeeze_active),
      }));

      return jsonResponse({ timeframe: tf, count: items.length, items });
    }

    if (url.pathname === '/api/history' && request.method === 'GET') {
      const symbol = url.searchParams.get('symbol')?.toUpperCase();
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || '30')));

      const query = symbol
        ? env.DB.prepare(
            `SELECT * FROM signal_history WHERE symbol = ? ORDER BY created_at DESC LIMIT ?`
          ).bind(symbol, limit)
        : env.DB.prepare(
            `SELECT * FROM signal_history ORDER BY created_at DESC LIMIT ?`
          ).bind(limit);

      const rows = await query.all();
      const items = (rows.results || []).map((r) => ({
        ...r,
        reasons: JSON.parse(String(r.reasons || '[]')),
      }));

      return jsonResponse({ count: items.length, items });
    }

    if (url.pathname === '/api/stats' && request.method === 'GET') {
      const grouped = await env.DB.prepare(
        `SELECT timeframe, status, COUNT(*) AS cnt,
                SUM(CASE WHEN return_pct > 0 THEN 1 ELSE 0 END) AS wins,
                SUM(COALESCE(return_pct, 0)) AS sum_ret,
                SUM(COALESCE(pnl_usd, 0)) AS sum_pnl
         FROM signal_history
         GROUP BY timeframe, status`
      ).all<{
        timeframe: string;
        status: string;
        cnt: number;
        wins: number;
        sum_ret: number;
        sum_pnl: number;
      }>();

      const rows = grouped.results || [];
      let total = 0;
      let openCount = 0;
      let resolvedCount = 0;
      let wins = 0;
      let sumRet = 0;
      let realizedPnlUsd = 0;
      let unrealizedPnlUsd = 0;
      let tp1Hits = 0;
      let tp2Hits = 0;
      let slHits = 0;

      const byTfAcc: Record<
        string,
        { total: number; resolved: number; wins: number; sumRet: number; pnlUsd: number }
      > = {
        '15m': { total: 0, resolved: 0, wins: 0, sumRet: 0, pnlUsd: 0 },
        '1h': { total: 0, resolved: 0, wins: 0, sumRet: 0, pnlUsd: 0 },
        '4h': { total: 0, resolved: 0, wins: 0, sumRet: 0, pnlUsd: 0 },
      };

      for (const r of rows) {
        const cnt = Number(r.cnt) || 0;
        const w = Number(r.wins) || 0;
        const sr = Number(r.sum_ret) || 0;
        const sp = Number(r.sum_pnl) || 0;
        total += cnt;
        if (r.status === 'OPEN') {
          openCount += cnt;
          unrealizedPnlUsd += sp;
        } else {
          resolvedCount += cnt;
          wins += w;
          sumRet += sr;
          realizedPnlUsd += sp;
          if (r.status === 'TP1_HIT') tp1Hits += cnt;
          else if (r.status === 'TP2_HIT') tp2Hits += cnt;
          else if (r.status === 'SL_HIT') slHits += cnt;
        }

        if (byTfAcc[r.timeframe]) {
          byTfAcc[r.timeframe].total += cnt;
          byTfAcc[r.timeframe].pnlUsd += sp;
          if (r.status !== 'OPEN') {
            byTfAcc[r.timeframe].resolved += cnt;
            byTfAcc[r.timeframe].wins += w;
            byTfAcc[r.timeframe].sumRet += sr;
          }
        }
      }

      const byTimeframe: Record<
        string,
        { total: number; winRate: number; avgReturnPct: number; pnlUsd: number }
      > = {};
      for (const tf of ['15m', '1h', '4h']) {
        const acc = byTfAcc[tf];
        byTimeframe[tf] = {
          total: acc.total,
          winRate: acc.resolved > 0 ? Math.round((acc.wins / acc.resolved) * 100) : 0,
          avgReturnPct: acc.resolved > 0 ? Number((acc.sumRet / acc.resolved).toFixed(2)) : 0,
          pnlUsd: Number(acc.pnlUsd.toFixed(2)),
        };
      }

      const startingCapitalUsd = 10000;
      const totalPnlUsd = Number((realizedPnlUsd + unrealizedPnlUsd).toFixed(2));

      return jsonResponse({
        total,
        openCount,
        resolvedCount,
        wins,
        losses: resolvedCount - wins,
        winRate: resolvedCount > 0 ? Math.round((wins / resolvedCount) * 100) : 0,
        avgReturnPct: resolvedCount > 0 ? Number((sumRet / resolvedCount).toFixed(2)) : 0,
        tp1Hits,
        tp2Hits,
        slHits,
        startingCapitalUsd,
        positionSizeUsd: 1000,
        realizedPnlUsd: Number(realizedPnlUsd.toFixed(2)),
        unrealizedPnlUsd: Number(unrealizedPnlUsd.toFixed(2)),
        totalPnlUsd,
        equityUsd: Number((startingCapitalUsd + totalPnlUsd).toFixed(2)),
        byTimeframe,
      });
    }

    if (url.pathname === '/api/reset-history' && request.method === 'POST') {
      if (!isAuthorized(request, env)) {
        return jsonResponse({ error: 'Unauthorized' }, 401);
      }
      await env.DB.batch([
        env.DB.prepare(`DELETE FROM signal_history`),
        env.DB.prepare(`DELETE FROM signals_latest`),
        env.DB.prepare(`DELETE FROM scan_state`),
      ]);
      return jsonResponse({ ok: true });
    }

    if (url.pathname === '/api/watchlist' && request.method === 'GET') {
      const symbols = await getWatchlistSymbols(env.DB);
      return jsonResponse({ symbols });
    }

    if (url.pathname === '/api/watchlist' && request.method === 'PUT') {
      if (!isAuthorized(request, env)) {
        return jsonResponse({ ok: false, error: 'Yetkisiz işlem (Admin Token gerekli)' }, 401);
      }
      try {
        const body = (await request.json()) as { symbols?: string[] };
        const clean = Array.isArray(body.symbols)
          ? Array.from(
              new Set(
                body.symbols
                  .map((s) => String(s).trim().toUpperCase())
                  .filter((s) => /^[A-Z0-9]{2,15}USDT$/.test(s))
              )
            ).slice(0, 50)
          : [];

        const nowSec = Math.floor(Date.now() / 1000);
        const stmts = [env.DB.prepare(`DELETE FROM watchlist`)];
        for (const sym of clean) {
          stmts.push(
            env.DB.prepare(
              `INSERT INTO watchlist (symbol, created_at) VALUES (?, ?)`
            ).bind(sym, nowSec)
          );
        }
        await env.DB.batch(stmts);
        return jsonResponse({ ok: true, symbols: clean });
      } catch (err) {
        return jsonResponse(
          { ok: false, error: err instanceof Error ? err.message : 'Invalid payload' },
          400
        );
      }
    }

    if (url.pathname === '/api/watchlist/toggle' && request.method === 'POST') {
      if (!isAuthorized(request, env)) {
        return jsonResponse({ ok: false, error: 'Yetkisiz işlem (Admin Token gerekli)' }, 401);
      }
      try {
        const body = (await request.json()) as { symbol?: string };
        const sym = String(body.symbol || '').trim().toUpperCase();
        if (!/^[A-Z0-9]{2,15}USDT$/.test(sym)) {
          return jsonResponse({ ok: false, error: 'Invalid symbol' }, 400);
        }
        const existing = await env.DB.prepare(
          `SELECT symbol FROM watchlist WHERE symbol = ?`
        )
          .bind(sym)
          .first<{ symbol: string }>();

        if (existing) {
          await env.DB.prepare(`DELETE FROM watchlist WHERE symbol = ?`).bind(sym).run();
        } else {
          await env.DB.prepare(
            `INSERT INTO watchlist (symbol, created_at) VALUES (?, ?)`
          )
            .bind(sym, Math.floor(Date.now() / 1000))
            .run();
        }
        const symbols = await getWatchlistSymbols(env.DB);
        return jsonResponse({ ok: true, symbols });
      } catch (err) {
        return jsonResponse(
          { ok: false, error: err instanceof Error ? err.message : 'Toggle failed' },
          400
        );
      }
    }

    // Dynamic Scan Pool Management
    if (url.pathname === '/api/pool' && request.method === 'GET') {
      const symbols = await getScanPoolSymbols(env.DB);
      return jsonResponse({ symbols });
    }

    if (url.pathname === '/api/pool' && request.method === 'POST') {
      if (!isAuthorized(request, env)) {
        return jsonResponse({ ok: false, error: 'Yetkisiz işlem (Admin Token gerekli)' }, 401);
      }
      try {
        const body = (await request.json()) as { symbol?: string };
        const sym = String(body.symbol || '').trim().toUpperCase();
        if (!/^[A-Z0-9]{2,15}USDT$/.test(sym)) {
          return jsonResponse({ ok: false, error: 'Geçersiz sembol (ör. TAOUSDT)' }, 400);
        }
        await env.DB.prepare(
          `INSERT OR IGNORE INTO scan_pool (symbol, added_at) VALUES (?, ?)`
        )
          .bind(sym, Math.floor(Date.now() / 1000))
          .run();
        const symbols = await getScanPoolSymbols(env.DB);
        return jsonResponse({ ok: true, symbols });
      } catch (err) {
        return jsonResponse(
          { ok: false, error: err instanceof Error ? err.message : 'Add failed' },
          400
        );
      }
    }

    if (url.pathname === '/api/pool' && request.method === 'DELETE') {
      if (!isAuthorized(request, env)) {
        return jsonResponse({ ok: false, error: 'Yetkisiz işlem (Admin Token gerekli)' }, 401);
      }
      const sym = String(url.searchParams.get('symbol') || '').trim().toUpperCase();
      if (!sym) return jsonResponse({ ok: false, error: 'Missing symbol' }, 400);
      await env.DB.prepare(`DELETE FROM scan_pool WHERE symbol = ?`).bind(sym).run();
      const symbols = await getScanPoolSymbols(env.DB);
      return jsonResponse({ ok: true, symbols });
    }

    // Personal Chart Notes / Drawings Persistence
    if (url.pathname === '/api/notes' && request.method === 'GET') {
      const sym = String(url.searchParams.get('symbol') || '').trim().toUpperCase();
      const rows = sym
        ? await env.DB.prepare(
            `SELECT id, symbol, price, label, kind, created_at AS createdAt FROM chart_notes WHERE symbol = ? ORDER BY created_at DESC`
          )
            .bind(sym)
            .all()
        : await env.DB.prepare(
            `SELECT id, symbol, price, label, kind, created_at AS createdAt FROM chart_notes ORDER BY created_at DESC LIMIT 100`
          ).all();
      return jsonResponse({ items: rows.results || [] });
    }

    if (url.pathname === '/api/notes' && request.method === 'POST') {
      if (!isAuthorized(request, env)) {
        return jsonResponse({ ok: false, error: 'Yetkisiz işlem (Admin Token gerekli)' }, 401);
      }
      try {
        const body = (await request.json()) as {
          id?: string;
          symbol?: string;
          price?: number;
          label?: string;
          kind?: string;
          createdAt?: number;
        };
        const id = String(body.id || crypto.randomUUID());
        const sym = String(body.symbol || '').trim().toUpperCase();
        const price = Number(body.price);
        const label = String(body.label || 'Not').trim().slice(0, 48);
        const kind = ['SUPPORT', 'RESISTANCE', 'ALERT', 'NOTE'].includes(String(body.kind))
          ? String(body.kind)
          : 'NOTE';
        const createdAt = Number(body.createdAt) || Math.floor(Date.now() / 1000);

        if (!sym || !Number.isFinite(price) || price <= 0) {
          return jsonResponse({ ok: false, error: 'Geçersiz not verisi' }, 400);
        }

        await env.DB.prepare(
          `INSERT INTO chart_notes (id, symbol, price, label, kind, created_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             price = excluded.price,
             label = excluded.label,
             kind = excluded.kind`
        )
          .bind(id, sym, price, label, kind, createdAt)
          .run();

        return jsonResponse({ ok: true, item: { id, symbol: sym, price, label, kind, createdAt } });
      } catch (err) {
        return jsonResponse(
          { ok: false, error: err instanceof Error ? err.message : 'Save failed' },
          400
        );
      }
    }

    if (url.pathname === '/api/notes' && request.method === 'DELETE') {
      if (!isAuthorized(request, env)) {
        return jsonResponse({ ok: false, error: 'Yetkisiz işlem (Admin Token gerekli)' }, 401);
      }
      const id = String(url.searchParams.get('id') || '').trim();
      if (!id) return jsonResponse({ ok: false, error: 'Missing id' }, 400);
      await env.DB.prepare(`DELETE FROM chart_notes WHERE id = ?`).bind(id).run();
      return jsonResponse({ ok: true });
    }

    if (url.pathname === '/api/scan' && request.method === 'POST') {
      if (!isAuthorized(request, env)) {
        return jsonResponse({ error: 'Unauthorized' }, 401);
      }
      try {
        const reqTf = url.searchParams.get('timeframe') as Timeframe | null;
        const result = await runBatchScan(env, reqTf);
        return jsonResponse({ ok: true, ...result });
      } catch (err) {
        return jsonResponse(
          {
            ok: false,
            error: err instanceof Error ? err.message : 'Scan failed',
          },
          500
        );
      }
    }

    // Ingest pre-computed 100% Binance signals from GitHub Actions / external runner
    if (url.pathname === '/api/ingest' && request.method === 'POST') {
      if (!isAuthorized(request, env)) {
        return jsonResponse({ ok: false, error: 'Unauthorized' }, 401);
      }
      try {
        const body = (await request.json()) as {
          timeframe?: Timeframe;
          items?: Array<{
            symbol: string;
            action: SignalAction;
            score: number;
            confidence: number;
            trend: string;
            regime: string;
            trendStrength: number;
            price: number;
            summaryReasons: string[];
            mtfTrend?: string | null;
            mtfTimeframe?: string | null;
            squeezeActive?: boolean;
            breakoutAlert?: string | null;
            sparkline?: number[];
            candleTime?: number;
            slPrice?: number | null;
            tp1Price?: number | null;
            tp2Price?: number | null;
            recentCandles?: Candle[];
          }>;
        };

        const tf = body.timeframe;
        if (!tf || !ALLOWED_TFS.has(tf) || !Array.isArray(body.items)) {
          return jsonResponse({ ok: false, error: 'Invalid ingest payload' }, 400);
        }

        const nowSec = Math.floor(Date.now() / 1000);
        const cooldownSec = getTfSeconds(tf) * 4;
        let ingested = 0;
        let alerts = 0;

        for (const item of body.items) {
          if (!item.symbol || !Number.isFinite(item.price)) continue;

          const prevRow = await env.DB.prepare(
            `SELECT action FROM signals_latest WHERE symbol = ? AND timeframe = ?`
          )
            .bind(item.symbol, tf)
            .first<{ action: string }>();

          await env.DB.prepare(
            `INSERT INTO signals_latest (
              symbol, timeframe, action, score, confidence, trend, regime,
              trend_strength, price, summary_reasons, mtf_trend, mtf_timeframe,
              squeeze_active, breakout_alert, sparkline, updated_at, candle_time
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(symbol, timeframe) DO UPDATE SET
              action = excluded.action,
              score = excluded.score,
              confidence = excluded.confidence,
              trend = excluded.trend,
              regime = excluded.regime,
              trend_strength = excluded.trend_strength,
              price = excluded.price,
              summary_reasons = excluded.summary_reasons,
              mtf_trend = excluded.mtf_trend,
              mtf_timeframe = excluded.mtf_timeframe,
              squeeze_active = excluded.squeeze_active,
              breakout_alert = excluded.breakout_alert,
              sparkline = excluded.sparkline,
              updated_at = excluded.updated_at,
              candle_time = excluded.candle_time
            WHERE signals_latest.candle_time IS NULL
               OR signals_latest.candle_time < excluded.candle_time`
          )
            .bind(
              item.symbol,
              tf,
              item.action,
              item.score,
              item.confidence,
              item.trend,
              item.regime,
              item.trendStrength,
              item.price,
              JSON.stringify(item.summaryReasons || []),
              item.mtfTrend ?? null,
              item.mtfTimeframe ?? null,
              item.squeezeActive ? 1 : 0,
              item.breakoutAlert ?? null,
              JSON.stringify(item.sparkline || []),
              nowSec,
              Number.isFinite(item.candleTime) ? item.candleTime : nowSec
            )
            .run();

          if (Array.isArray(item.recentCandles) && item.recentCandles.length >= 2) {
            await resolveOpenSignalsForSymbol(env.DB, item.symbol, tf, item.recentCandles);
          }

          const newDir = toDirection(item.action);
          const prevDir = toDirection(prevRow?.action);

          if (shouldOpenPaperTrade(tf, newDir, item.mtfTrend, item.trendStrength)) {
            const existingOpenOrRecent = await env.DB.prepare(
              `SELECT id FROM signal_history
               WHERE symbol = ? AND timeframe = ?
                 AND (status = 'OPEN' OR created_at > ?)
               LIMIT 1`
            )
              .bind(item.symbol, tf, nowSec - cooldownSec)
              .first<{ id: number }>();

            if (!existingOpenOrRecent && (newDir !== prevDir || prevDir === 'NEUTRAL' || !prevRow)) {
              await env.DB.prepare(
                `INSERT INTO signal_history (
                  symbol, timeframe, action, score, price, reasons,
                  sl_price, tp1_price, tp2_price, position_size_usd,
                  current_price, status, return_pct, pnl_usd, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1000, ?, 'OPEN', -0.2, -2.0, ?)`
              )
                .bind(
                  item.symbol,
                  tf,
                  item.action,
                  item.score,
                  item.price,
                  JSON.stringify(item.summaryReasons || []),
                  item.slPrice ?? null,
                  item.tp1Price ?? null,
                  item.tp2Price ?? null,
                  item.price,
                  nowSec
                )
                .run();

              alerts += 1;
            } else if (!existingOpenOrRecent && newDir === prevDir) {
              // Self-heal: signal stayed active in signals_latest while missing from signal_history
              await env.DB.prepare(
                `INSERT INTO signal_history (
                  symbol, timeframe, action, score, price, reasons,
                  sl_price, tp1_price, tp2_price, position_size_usd,
                  current_price, status, return_pct, pnl_usd, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1000, ?, 'OPEN', -0.2, -2.0, ?)`
              )
                .bind(
                  item.symbol,
                  tf,
                  item.action,
                  item.score,
                  item.price,
                  JSON.stringify(item.summaryReasons || []),
                  item.slPrice ?? null,
                  item.tp1Price ?? null,
                  item.tp2Price ?? null,
                  item.price,
                  nowSec
                )
                .run();
              alerts += 1;
            }
          }

          ingested += 1;
        }

        return jsonResponse({ ok: true, timeframe: tf, ingested, alerts });
      } catch (err) {
        return jsonResponse(
          {
            ok: false,
            error: err instanceof Error ? err.message : 'Ingest failed',
          },
          500
        );
      }
    }

    return jsonResponse({ error: 'Not Found' }, 404);
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runBatchScan(env));
  },
};
