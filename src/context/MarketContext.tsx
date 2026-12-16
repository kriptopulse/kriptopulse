import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import type { Ticker24h, Timeframe } from '../types/crypto';
import {
  fetch24hUsdtTickers,
  subscribeAllMiniTickers,
  type ConnectionState,
} from '../services/binanceApi';
import {
  fetchCloudHistory,
  fetchCloudPool,
  fetchCloudSignals,
  fetchCloudStats,
  fetchCloudScanHealth,
  isCloudWorkerConfigured,
  type CloudHistoryItem,
  type CloudSignalItem,
  type CloudSignalStats,
  type CloudScanHealth,
} from '../services/workerApi';

interface MarketContextValue {
  tickers: Ticker24h[];
  loadingTickers: boolean;
  apiError: string | null;
  reloadMarkets: () => void;
  connectionState: ConnectionState;
  availableSymbols: string[];
  cloudTimeframe: Timeframe;
  setCloudTimeframe: (tf: Timeframe) => void;
  cloudSignalsMap: Record<string, CloudSignalItem>;
  allCloudSignals: CloudSignalItem[];
  cloudHistory: CloudHistoryItem[];
  cloudStats: CloudSignalStats | null;
  scanHealth: CloudScanHealth | null;
  poolSymbols: string[];
  setPoolSymbols: (syms: string[]) => void;
  lastCloudSyncAt: number | null;
  refreshCloudNow: () => void;
  clearCloudCacheState: () => void;
}

const MarketContext = createContext<MarketContextValue | null>(null);

export function MarketProvider({ children }: { children: ReactNode }) {
  const [tickers, setTickers] = useState<Ticker24h[]>([]);
  const [loadingTickers, setLoadingTickers] = useState(true);
  const [apiError, setApiError] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');

  const [cloudTimeframe, setCloudTimeframe] = useState<Timeframe>('1h');
  const [cloudSignalsMap, setCloudSignalsMap] = useState<Record<string, CloudSignalItem>>({});
  const [allCloudSignals, setAllCloudSignals] = useState<CloudSignalItem[]>([]);
  const [cloudHistory, setCloudHistory] = useState<CloudHistoryItem[]>([]);
  const [cloudStats, setCloudStats] = useState<CloudSignalStats | null>(null);
  const [scanHealth, setScanHealth] = useState<CloudScanHealth | null>(null);
  const [poolSymbols, setPoolSymbols] = useState<string[]>([]);
  const [lastCloudSyncAt, setLastCloudSyncAt] = useState<number | null>(null);
  const [cloudRefreshSeq, setCloudRefreshSeq] = useState(0);

  const reloadMarkets = useCallback(async () => {
    setLoadingTickers((prev) => (tickers.length === 0 ? true : prev));
    setApiError(null);
    try {
      const data = await fetch24hUsdtTickers();
      setTickers(data);
    } catch (err) {
      setApiError(
        err instanceof Error
          ? `Binance piyasa verileri alınamadı: ${err.message}`
          : 'Binance piyasa verileri alınamadı'
      );
    } finally {
      setLoadingTickers(false);
    }
  }, [tickers.length]);

  useEffect(() => {
    reloadMarkets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Single shared Binance WebSocket across all routes
  useEffect(() => {
    const unsubscribe = subscribeAllMiniTickers(
      (updates) => {
        const updateBySymbol = new Map(updates.map((u) => [u.symbol, u]));
        setTickers((prev) => {
          if (prev.length === 0) return prev;
          let changed = false;
          const next = prev.map((t) => {
            const u = updateBySymbol.get(t.symbol);
            if (!u) return t;
            changed = true;
            const openRef = u.open || t.lastPrice / (1 + t.priceChangePercent / 100);
            const pct = openRef > 0 ? ((u.close - openRef) / openRef) * 100 : t.priceChangePercent;
            return {
              ...t,
              lastPrice: u.close,
              highPrice: Math.max(t.highPrice, u.high),
              lowPrice: t.lowPrice > 0 ? Math.min(t.lowPrice, u.low) : u.low,
              quoteVolume: u.quoteVolume || t.quoteVolume,
              priceChangePercent: pct,
            };
          });
          return changed ? next : prev;
        });
      },
      setConnectionState
    );
    return unsubscribe;
  }, []);

  // Shared Cloud D1 sync every 60s (runs even in background tabs)
  useEffect(() => {
    if (!isCloudWorkerConfigured()) return;
    let active = true;
    let controller = new AbortController();

    const syncFromCloud = () => {
      controller.abort();
      controller = new AbortController();

      Promise.all([
        fetchCloudSignals('all', controller.signal),
        fetchCloudHistory(undefined, 30, controller.signal),
        fetchCloudStats(controller.signal),
        fetchCloudPool(controller.signal),
        fetchCloudScanHealth(controller.signal),
      ])
        .then(([allSignals, history, stats, pool, health]) => {
          if (!active) return;
          setAllCloudSignals(allSignals);
          const map: Record<string, CloudSignalItem> = {};
          for (const item of allSignals) {
            if (item.timeframe === cloudTimeframe) {
              map[item.symbol] = item;
            }
          }
          setCloudSignalsMap(map);
          setCloudHistory(history);
          if (stats) setCloudStats(stats);
          if (pool) setPoolSymbols(pool);
          if (health) setScanHealth(health);
          setLastCloudSyncAt(Math.floor(Date.now() / 1000));
        })
        .catch(() => undefined);
    };

    syncFromCloud();
    const timer = setInterval(syncFromCloud, 60_000);

    return () => {
      active = false;
      clearInterval(timer);
      controller.abort();
    };
  }, [cloudTimeframe, cloudRefreshSeq]);

  const refreshCloudNow = useCallback(() => {
    setCloudRefreshSeq((v) => v + 1);
  }, []);

  const clearCloudCacheState = useCallback(() => {
    setCloudSignalsMap({});
    setAllCloudSignals([]);
    setCloudHistory([]);
    setCloudStats(null);
    setScanHealth(null);
  }, []);

  const availableSymbols = tickers.map((t) => t.symbol);

  return (
    <MarketContext.Provider
      value={{
        tickers,
        loadingTickers,
        apiError,
        reloadMarkets,
        connectionState,
        availableSymbols,
        cloudTimeframe,
        setCloudTimeframe,
        cloudSignalsMap,
        allCloudSignals,
        cloudHistory,
        cloudStats,
        scanHealth,
        poolSymbols,
        setPoolSymbols,
        lastCloudSyncAt,
        refreshCloudNow,
        clearCloudCacheState,
      }}
    >
      {children}
    </MarketContext.Provider>
  );
}

export function useMarket(): MarketContextValue {
  const ctx = useContext(MarketContext);
  if (!ctx) {
    throw new Error('useMarket must be used inside MarketProvider');
  }
  return ctx;
}
