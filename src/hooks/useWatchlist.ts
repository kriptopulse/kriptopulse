import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchCloudWatchlist,
  isCloudWorkerConfigured,
  syncCloudWatchlist,
  toggleCloudWatchlist,
} from '../services/workerApi';

const STORAGE_KEY = 'kriptopulse_watchlist_v1';

export const DEFAULT_WATCHLIST = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'AVAXUSDT',
  'ADAUSDT',
  'DOGEUSDT',
  'LINKUSDT',
  'SUIUSDT',
  'ARBUSDT',
  'NEARUSDT',
];

export function useWatchlist() {
  const [watchlist, setWatchlist] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch {
      // Fallback to default
    }
    return DEFAULT_WATCHLIST;
  });

  const initialWatchlistRef = useRef(watchlist);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(watchlist));
    } catch {
      // Ignore storage error
    }
  }, [watchlist]);

  // Cross-device D1 sync on initial mount
  useEffect(() => {
    if (!isCloudWorkerConfigured()) return;
    const controller = new AbortController();

    fetchCloudWatchlist(controller.signal)
      .then((cloudSymbols) => {
        if (!cloudSymbols) return;
        if (cloudSymbols.length > 0) {
          setWatchlist(cloudSymbols);
        } else if (initialWatchlistRef.current.length > 0) {
          // Seed D1 watchlist on first run
          syncCloudWatchlist(initialWatchlistRef.current);
        }
      })
      .catch(() => undefined);

    return () => controller.abort();
  }, []);

  const toggleWatchlist = useCallback((symbol: string) => {
    const upper = symbol.toUpperCase();
    setWatchlist((prev) =>
      prev.includes(upper) ? prev.filter((s) => s !== upper) : [...prev, upper]
    );

    if (isCloudWorkerConfigured()) {
      toggleCloudWatchlist(upper).then((synced) => {
        if (synced) setWatchlist(synced);
      });
    }
  }, []);

  const isWatched = useCallback(
    (symbol: string) => watchlist.includes(symbol.toUpperCase()),
    [watchlist]
  );

  return { watchlist, toggleWatchlist, isWatched };
}
