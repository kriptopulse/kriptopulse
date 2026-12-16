import type { Candle, Ticker24h, Timeframe } from '../types/crypto';

const REST_ENDPOINTS = [
  'https://data-api.binance.vision/api/v3',
  'https://api.binance.com/api/v3',
];

const WS_ENDPOINTS = [
  'wss://data-stream.binance.vision/ws',
  'wss://stream.binance.com:9443/ws',
];

const EXCLUDED_BASES = new Set([
  'USDC',
  'FDUSD',
  'TUSD',
  'BUSD',
  'DAI',
  'USDP',
  'USD1',
  'EUR',
  'EURI',
  'AEUR',
  'USDE',
  'BFUSD',
  'RLUSD',
  'XUSD',
]);

const KLINE_CACHE_TTL_MS = 45_000;
const klineCache = new Map<string, { data: Candle[]; fetchedAt: number }>();
const inFlightKlines = new Map<string, Promise<Candle[]>>();

let lastUsedWeight = 0;
let lastWeightCheckedAt = 0;

export function getHigherTimeframe(tf: Timeframe): Timeframe {
  switch (tf) {
    case '5m':
      return '1h';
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

export function clearKlineCache(): void {
  klineCache.clear();
}

export function getRateLimitStatus(): { usedWeight: number; throttled: boolean } {
  const fresh = Date.now() - lastWeightCheckedAt < 60_000;
  const w = fresh ? lastUsedWeight : 0;
  return { usedWeight: w, throttled: w > 850 };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true }
    );
  });
}

function isValidSpotUsdtPair(symbol: string): boolean {
  if (!symbol.endsWith('USDT')) return false;
  const base = symbol.slice(0, -4);
  if (!base || EXCLUDED_BASES.has(base)) return false;
  if (
    base.endsWith('UP') ||
    base.endsWith('DOWN') ||
    base.endsWith('BULL') ||
    base.endsWith('BEAR')
  ) {
    return false;
  }
  return true;
}

async function fetchWithFallback<T>(path: string, signal?: AbortSignal): Promise<T> {
  if (Date.now() - lastWeightCheckedAt < 60_000) {
    if (lastUsedWeight >= 1050) {
      await sleep(1400, signal);
    } else if (lastUsedWeight >= 850) {
      await sleep(350, signal);
    }
  }

  let lastError: unknown;
  for (const base of REST_ENDPOINTS) {
    try {
      const res = await fetch(`${base}${path}`, { signal });
      const weightHeader = res.headers.get('X-MBX-USED-WEIGHT-1M');
      if (weightHeader) {
        const parsed = Number(weightHeader);
        if (Number.isFinite(parsed)) {
          lastUsedWeight = parsed;
          lastWeightCheckedAt = Date.now();
        }
      }

      if (res.status === 429 || res.status === 418) {
        const retryAfter = Number(res.headers.get('Retry-After') || '3');
        await sleep(Math.min(10, Math.max(1, retryAfter)) * 1000, signal);
        throw new Error(`Rate limit (${res.status})`);
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      lastError = err;
    }
  }
  throw lastError ?? new Error('Binance API bağlantısı kurulamadı');
}

interface RawBinanceTicker24h {
  symbol: string;
  lastPrice: string;
  priceChange: string;
  priceChangePercent: string;
  highPrice: string;
  lowPrice: string;
  volume: string;
  quoteVolume: string;
}

export async function fetch24hUsdtTickers(signal?: AbortSignal): Promise<Ticker24h[]> {
  const raw = await fetchWithFallback<RawBinanceTicker24h[]>('/ticker/24hr', signal);

  return raw
    .filter((t) => isValidSpotUsdtPair(t.symbol) && Number(t.lastPrice) > 0 && Number(t.quoteVolume) > 50000)
    .map((t) => ({
      symbol: t.symbol,
      baseAsset: t.symbol.slice(0, -4),
      quoteAsset: 'USDT',
      lastPrice: Number(t.lastPrice),
      priceChange: Number(t.priceChange),
      priceChangePercent: Number(t.priceChangePercent),
      highPrice: Number(t.highPrice),
      lowPrice: Number(t.lowPrice),
      volume: Number(t.volume),
      quoteVolume: Number(t.quoteVolume),
    }))
    .sort((a, b) => b.quoteVolume - a.quoteVolume);
}

export async function fetchSingle24hTicker(symbol: string, signal?: AbortSignal): Promise<Ticker24h> {
  const t = await fetchWithFallback<RawBinanceTicker24h>(
    `/ticker/24hr?symbol=${encodeURIComponent(symbol.toUpperCase())}`,
    signal
  );
  return {
    symbol: t.symbol,
    baseAsset: t.symbol.endsWith('USDT') ? t.symbol.slice(0, -4) : t.symbol,
    quoteAsset: 'USDT',
    lastPrice: Number(t.lastPrice),
    priceChange: Number(t.priceChange),
    priceChangePercent: Number(t.priceChangePercent),
    highPrice: Number(t.highPrice),
    lowPrice: Number(t.lowPrice),
    volume: Number(t.volume),
    quoteVolume: Number(t.quoteVolume),
  };
}

type RawKline = [
  number, // 0 Open time (ms)
  string, // 1 Open
  string, // 2 High
  string, // 3 Low
  string, // 4 Close
  string, // 5 Volume
  number, // 6 Close time
  string, // 7 Quote asset volume
  number, // 8 Number of trades
  string, // 9 Taker buy base asset volume
  string, // 10 Taker buy quote asset volume
  string  // 11 Ignore
];

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

export async function fetchKlines(
  symbol: string,
  interval: Timeframe,
  limit = 400,
  signal?: AbortSignal,
  bypassCache = false
): Promise<Candle[]> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const upper = symbol.toUpperCase();
  const cacheKey = `${upper}:${interval}:${limit}`;

  if (!bypassCache) {
    const cached = klineCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < KLINE_CACHE_TTL_MS) {
      return cached.data;
    }

    const existingPromise = inFlightKlines.get(cacheKey);
    if (existingPromise) {
      return raceWithAbort(existingPromise, signal);
    }
  }

  // Do not bind single-caller AbortSignal to shared in-flight request (prevents StrictMode remount poison)
  const reqPromise = fetchWithFallback<RawKline[]>(
    `/klines?symbol=${encodeURIComponent(upper)}&interval=${interval}&limit=${limit}`,
    bypassCache ? signal : undefined
  )
    .then((raw) => {
      const candles: Candle[] = raw.map((k) => ({
        time: Math.floor(k[0] / 1000),
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4]),
        volume: Number(k[5]),
        trades: Number(k[8]) || 0,
        takerBuyVolume: Number(k[9]) || 0,
      }));
      klineCache.set(cacheKey, { data: candles, fetchedAt: Date.now() });
      return candles;
    })
    .finally(() => {
      inFlightKlines.delete(cacheKey);
    });

  if (!bypassCache) {
    inFlightKlines.set(cacheKey, reqPromise);
  }

  return raceWithAbort(reqPromise, signal);
}

export interface MiniTickerUpdate {
  symbol: string;
  close: number;
  open: number;
  high: number;
  low: number;
  quoteVolume: number;
}

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

export function subscribeAllMiniTickers(
  onUpdates: (updates: MiniTickerUpdate[]) => void,
  onStatus?: (state: ConnectionState) => void
): () => void {
  let ws: WebSocket | null = null;
  let closedByUser = false;
  let endpointIdx = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    if (closedByUser) return;
    onStatus?.(endpointIdx === 0 ? 'connecting' : 'reconnecting');

    const url = `${WS_ENDPOINTS[endpointIdx % WS_ENDPOINTS.length]}/!miniTicker@arr`;
    ws = new WebSocket(url);

    ws.onopen = () => {
      onStatus?.('connected');
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as Array<{
          s: string;
          c: string;
          o: string;
          h: string;
          l: string;
          q: string;
        }>;
        if (!Array.isArray(data)) return;

        const updates: MiniTickerUpdate[] = [];
        for (const item of data) {
          if (item.s && item.s.endsWith('USDT')) {
            updates.push({
              symbol: item.s,
              close: Number(item.c),
              open: Number(item.o),
              high: Number(item.h),
              low: Number(item.l),
              quoteVolume: Number(item.q),
            });
          }
        }
        if (updates.length > 0) {
          onUpdates(updates);
        }
      } catch {
        // Ignore malformed frame
      }
    };

    ws.onerror = () => {
      ws?.close();
    };

    ws.onclose = () => {
      if (closedByUser) {
        onStatus?.('disconnected');
        return;
      }
      onStatus?.('reconnecting');
      endpointIdx += 1;
      retryTimer = setTimeout(connect, 2500);
    };
  };

  connect();

  return () => {
    closedByUser = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      ws.close();
    }
  };
}

export function subscribeKline(
  symbol: string,
  interval: Timeframe,
  onCandle: (candle: Candle, isClosed: boolean) => void,
  onStatus?: (state: ConnectionState) => void
): () => void {
  let ws: WebSocket | null = null;
  let closedByUser = false;
  let endpointIdx = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const streamName = `${symbol.toLowerCase()}@kline_${interval}`;

  const connect = () => {
    if (closedByUser) return;
    onStatus?.(endpointIdx === 0 ? 'connecting' : 'reconnecting');

    const url = `${WS_ENDPOINTS[endpointIdx % WS_ENDPOINTS.length]}/${streamName}`;
    ws = new WebSocket(url);

    ws.onopen = () => {
      onStatus?.('connected');
    };

    ws.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as {
          k?: {
            t: number;
            o: string;
            h: string;
            l: string;
            c: string;
            v: string;
            V?: string;
            n?: number;
            x: boolean;
          };
        };
        if (!payload.k) return;
        const k = payload.k;
        onCandle(
          {
            time: Math.floor(k.t / 1000),
            open: Number(k.o),
            high: Number(k.h),
            low: Number(k.l),
            close: Number(k.c),
            volume: Number(k.v),
            takerBuyVolume: k.V ? Number(k.V) : 0,
            trades: k.n ?? 0,
          },
          Boolean(k.x)
        );
      } catch {
        // Ignore parse issues
      }
    };

    ws.onerror = () => {
      ws?.close();
    };

    ws.onclose = () => {
      if (closedByUser) {
        onStatus?.('disconnected');
        return;
      }
      onStatus?.('reconnecting');
      endpointIdx += 1;
      retryTimer = setTimeout(connect, 2500);
    };
  };

  connect();

  return () => {
    closedByUser = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      ws.close();
    }
  };
}
