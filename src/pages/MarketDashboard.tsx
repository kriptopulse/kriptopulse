import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Cloud,
  Database,
  Flame,
  History,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import type {
  BtcMarketContext,
  CoinAnalysis,
  HigherTimeframeContext,
  SignalAction,
  StrategyMode,
  Ticker24h,
  Timeframe,
  TrendDirection,
} from '../types/crypto';
import {
  clearKlineCache,
  fetchKlines,
  getHigherTimeframe,
} from '../services/binanceApi';
import {
  addCloudPoolSymbol,
  isCloudWorkerConfigured,
  removeCloudPoolSymbol,
  resetCloudHistory,
} from '../services/workerApi';
import { useMarket } from '../context/MarketContext';
import {
  extractBtcContext,
  extractHigherTimeframeContext,
} from '../engine/signalEngine';
import { analyzeCandlesAsync } from '../workers/workerClient';
import { formatCompactVolume, formatPercent, formatPrice, formatTimestamp } from '../utils/format';
import { SignalBadge, TrendBadge } from '../components/SignalBadge';
import { MiniSparkline } from '../components/MiniSparkline';

interface MarketDashboardProps {
  watchlist: string[];
  toggleWatchlist: (symbol: string) => void;
  isWatched: (symbol: string) => boolean;
}

type FilterTab = 'watchlist' | 'top' | 'buy' | 'sell' | 'all';
type SortKey = 'volume' | 'change' | 'score' | 'price';

interface ScannedCoinData {
  analysis: CoinAnalysis;
  sparkline: number[];
  scannedAt: number;
}

const TIMEFRAMES: { value: Timeframe; label: string }[] = [
  { value: '15m', label: '15dk' },
  { value: '1h', label: '1S' },
  { value: '4h', label: '4S' },
  { value: '1d', label: '1G' },
];

const CLOUD_TIMEFRAMES = new Set<Timeframe>(['15m', '1h', '4h']);

const STRATEGY_MODES: { value: StrategyMode; label: string; hint: string }[] = [
  { value: 'aggressive', label: 'Agresif', hint: 'Daha sık erken sinyal' },
  { value: 'balanced', label: 'Dengeli', hint: 'Önerilen çoklu onay' },
  { value: 'conservative', label: 'Muhafazakar', hint: 'Daha yüksek sinyal eşiği' },
];

export function MarketDashboard({
  watchlist,
  toggleWatchlist,
  isWatched,
}: MarketDashboardProps) {
  const navigate = useNavigate();
  const {
    tickers,
    loadingTickers,
    apiError,
    reloadMarkets,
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
  } = useMarket();

  const [timeframe, setTimeframe] = useState<Timeframe>(cloudTimeframe);
  const [strategyMode, setStrategyMode] = useState<StrategyMode>('balanced');
  const [activeTab, setActiveTab] = useState<FilterTab>('top');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('volume');
  const [sortAsc, setSortAsc] = useState(false);

  const [scannedMap, setScannedMap] = useState<Record<string, ScannedCoinData>>({});
  const [sidebarTab, setSidebarTab] = useState<'live' | 'history'>('live');
  const [liveTfFilter, setLiveTfFilter] = useState<'all' | '15m' | '1h' | '4h'>('all');
  const [showPoolManager, setShowPoolManager] = useState(false);
  const [poolInput, setPoolInput] = useState('');
  const [poolFeedback, setPoolFeedback] = useState<string | null>(null);
  const [forceLocalScan, setForceLocalScan] = useState(false);
  const [btcContext, setBtcContext] = useState<BtcMarketContext | null>(null);

  const isCloudAuthoritative =
    isCloudWorkerConfigured() &&
    strategyMode === 'balanced' &&
    CLOUD_TIMEFRAMES.has(timeframe) &&
    !forceLocalScan;
  const [scanProgress, setScanProgress] = useState<{ done: number; total: number } | null>(null);
  const [scanTrigger, setScanTrigger] = useState(0);

  const tickersRef = useRef<Ticker24h[]>([]);
  tickersRef.current = tickers;

  // Keep shared cloudTimeframe synced with UI selector
  useEffect(() => {
    setCloudTimeframe(timeframe);
  }, [timeframe, setCloudTimeframe]);

  const handleManualRescan = () => {
    clearKlineCache();
    setScanTrigger((v) => v + 1);
  };

  // Reset local override when switching back to cloud-covered timeframe/mode
  useEffect(() => {
    if (strategyMode === 'balanced' && CLOUD_TIMEFRAMES.has(timeframe)) {
      setForceLocalScan(false);
    }
  }, [timeframe, strategyMode]);

  // Run browser-side scan ONLY when not in Cloud-First mode (e.g. 1d, Agresif/Muhafazakar, or manual Lokal Tara)
  useEffect(() => {
    if (tickers.length === 0) return;

    if (isCloudAuthoritative) {
      setScannedMap({});
      setScanProgress(null);
      return;
    }

    const controller = new AbortController();
    const targetSet = new Set<string>(watchlist);
    for (const t of tickers.slice(0, 32)) {
      targetSet.add(t.symbol);
    }
    const targets = Array.from(targetSet).filter((sym) =>
      tickers.some((t) => t.symbol === sym)
    );

    let cancelled = false;
    setScanProgress({ done: 0, total: targets.length });

    const runScan = async () => {
      const htf = getHigherTimeframe(timeframe);

      // 1. Preload BTC context once for market regime filtering
      let resolvedBtcCtx: BtcMarketContext | null = null;
      try {
        const btcCandles = await fetchKlines('BTCUSDT', timeframe, 320, controller.signal);
        if (cancelled) return;
        resolvedBtcCtx = extractBtcContext(btcCandles);
        setBtcContext(resolvedBtcCtx);
      } catch {
        // Proceed without BTC context if unavailable
      }

      const concurrency = 6;
      let cursor = 0;
      let completed = 0;

      const worker = async () => {
        while (!cancelled && cursor < targets.length) {
          const sym = targets[cursor++];
          try {
            const [candles, htfCandles] = await Promise.all([
              fetchKlines(sym, timeframe, 320, controller.signal),
              htf !== timeframe
                ? fetchKlines(sym, htf, 100, controller.signal).catch(() => [])
                : Promise.resolve([]),
            ]);
            if (cancelled) return;
            if (candles.length >= 40) {
              const higherTimeframe: HigherTimeframeContext | null =
                htf !== timeframe && htfCandles.length >= 55
                  ? extractHigherTimeframeContext(htfCandles, htf)
                  : null;

              const analysis = await analyzeCandlesAsync(
                sym,
                candles,
                timeframe,
                strategyMode,
                { higherTimeframe, btcContext: resolvedBtcCtx },
                false
              );
              if (cancelled) return;

              const sparkline = candles.slice(-24).map((c) => c.close);
              setScannedMap((prev) => ({
                ...prev,
                [sym]: { analysis, sparkline, scannedAt: Date.now() },
              }));
            }
          } catch {
            // Skip failed single coin
          } finally {
            completed += 1;
            if (!cancelled) {
              setScanProgress(
                completed >= targets.length ? null : { done: completed, total: targets.length }
              );
            }
          }
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      if (!cancelled) setScanProgress(null);
    };

    runScan();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    tickers.length > 0,
    timeframe,
    strategyMode,
    scanTrigger,
    watchlist.join(','),
    isCloudAuthoritative,
  ]);

  // Scan searched coins on-demand if not yet scanned
  useEffect(() => {
    const q = searchQuery.trim().toUpperCase();
    if (!q || tickers.length === 0) return;

    const matching = tickers
      .filter((t) => t.symbol.includes(q) || t.baseAsset.includes(q))
      .slice(0, 6)
      .filter((t) => !scannedMap[t.symbol]);

    if (matching.length === 0) return;

    const timer = setTimeout(async () => {
      const htf = getHigherTimeframe(timeframe);
      for (const t of matching) {
        try {
          const [candles, htfCandles] = await Promise.all([
            fetchKlines(t.symbol, timeframe, 320),
            htf !== timeframe ? fetchKlines(t.symbol, htf, 100).catch(() => []) : Promise.resolve([]),
          ]);
          if (candles.length >= 40) {
            const higherTimeframe =
              htf !== timeframe && htfCandles.length >= 55
                ? extractHigherTimeframeContext(htfCandles, htf)
                : null;
            const analysis = await analyzeCandlesAsync(
              t.symbol,
              candles,
              timeframe,
              strategyMode,
              { higherTimeframe, btcContext },
              false
            );
            const sparkline = candles.slice(-24).map((c) => c.close);
            setScannedMap((prev) => ({
              ...prev,
              [t.symbol]: { analysis, sparkline, scannedAt: Date.now() },
            }));
          }
        } catch {
          // Ignore
        }
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [searchQuery, tickers, timeframe, strategyMode, scannedMap, btcContext]);

  const summaryStats = useMemo(() => {
    const unified = new Map<
      string,
      { action: SignalAction; trend: TrendDirection }
    >();

    for (const [sym, item] of Object.entries(cloudSignalsMap)) {
      unified.set(sym, { action: item.action, trend: item.trend });
    }
    for (const [sym, s] of Object.entries(scannedMap)) {
      unified.set(sym, { action: s.analysis.action, trend: s.analysis.trend });
    }

    const list = Array.from(unified.values());
    const buySignals = list.filter((s) => s.action === 'BUY' || s.action === 'STRONG_BUY');
    const sellSignals = list.filter((s) => s.action === 'SELL' || s.action === 'STRONG_SELL');
    const uptrends = list.filter((s) => s.trend === 'UPTREND').length;
    const downtrends = list.filter((s) => s.trend === 'DOWNTREND').length;

    return {
      scannedCount: list.length,
      buyCount: buySignals.length,
      strongBuyCount: list.filter((s) => s.action === 'STRONG_BUY').length,
      sellCount: sellSignals.length,
      strongSellCount: list.filter((s) => s.action === 'STRONG_SELL').length,
      uptrends,
      downtrends,
    };
  }, [scannedMap, cloudSignalsMap]);

  const activeSignalsFeed = useMemo(() => {
    const entries: Array<{
      key: string;
      symbol: string;
      timeframe: Timeframe;
      action: SignalAction;
      score: number;
      reasons: string[];
      mtfTimeframe?: Timeframe | null;
      timestamp?: number | null;
      trendLabel: string;
    }> = [];

    const seen = new Set<string>();
    for (const { analysis } of Object.values(scannedMap)) {
      const k = `${analysis.symbol}:${analysis.timeframe}`;
      seen.add(k);
      if (analysis.action !== 'NEUTRAL') {
        entries.push({
          key: k,
          symbol: analysis.symbol,
          timeframe: analysis.timeframe,
          action: analysis.action,
          score: analysis.score,
          reasons: analysis.summaryReasons,
          mtfTimeframe: analysis.mtfContext?.timeframe ?? null,
          timestamp: analysis.latestSignal?.time ?? null,
          trendLabel: analysis.trendLabel,
        });
      }
    }

    for (const c of allCloudSignals) {
      const k = `${c.symbol}:${c.timeframe}`;
      if (seen.has(k)) continue;
      if (c.action !== 'NEUTRAL') {
        entries.push({
          key: k,
          symbol: c.symbol,
          timeframe: c.timeframe,
          action: c.action,
          score: c.score,
          reasons: c.summary_reasons,
          mtfTimeframe: c.mtf_timeframe,
          timestamp: c.updated_at,
          trendLabel:
            c.trend === 'UPTREND'
              ? 'Yükseliş Trendi'
              : c.trend === 'DOWNTREND'
              ? 'Düşüş Trendi'
              : 'Yatay',
        });
      }
    }

    return entries
      .filter((e) => (liveTfFilter === 'all' ? true : e.timeframe === liveTfFilter))
      .sort((a, b) => Math.abs(b.score - 50) - Math.abs(a.score - 50))
      .slice(0, 15);
  }, [scannedMap, allCloudSignals, liveTfFilter]);

  const displayedTickers = useMemo(() => {
    const q = searchQuery.trim().toUpperCase();
    let list = tickers;

    const getAction = (sym: string) =>
      scannedMap[sym]?.analysis.action ?? cloudSignalsMap[sym]?.action;
    const getScore = (sym: string) =>
      scannedMap[sym]?.analysis.score ?? cloudSignalsMap[sym]?.score ?? 50;

    if (q) {
      list = list.filter((t) => t.symbol.includes(q) || t.baseAsset.includes(q));
    } else if (activeTab === 'watchlist') {
      list = list.filter((t) => watchlist.includes(t.symbol));
    } else if (activeTab === 'top') {
      list = list.slice(0, 40);
    } else if (activeTab === 'buy') {
      list = list.filter((t) => {
        const act = getAction(t.symbol);
        return act === 'BUY' || act === 'STRONG_BUY';
      });
    } else if (activeTab === 'sell') {
      list = list.filter((t) => {
        const act = getAction(t.symbol);
        return act === 'SELL' || act === 'STRONG_SELL';
      });
    } else if (activeTab === 'all') {
      list = list.slice(0, 120);
    }

    const sorted = [...list].sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'volume') cmp = a.quoteVolume - b.quoteVolume;
      else if (sortKey === 'change') cmp = a.priceChangePercent - b.priceChangePercent;
      else if (sortKey === 'price') cmp = a.lastPrice - b.lastPrice;
      else if (sortKey === 'score') {
        cmp = getScore(a.symbol) - getScore(b.symbol);
      }
      return sortAsc ? cmp : -cmp;
    });

    return sorted;
  }, [tickers, searchQuery, activeTab, watchlist, scannedMap, cloudSignalsMap, sortKey, sortAsc]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc((prev) => !prev);
    else {
      setSortKey(key);
      setSortAsc(false);
    }
  };

  const openCoinDetail = (symbol: string) => {
    navigate(`/coin/${symbol}?tf=${timeframe}&mode=${strategyMode}`);
  };

  return (
    <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 space-y-6">
      {/* BTC High-Risk Regime Warning Banner */}
      {btcContext?.isHighRiskDump && (
        <div className="flex items-center gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          <AlertTriangle size={16} className="text-amber-400 shrink-0" />
          <span>
            <strong>BTC Piyasa Baskısı:</strong> Bitcoin son 4 mumda{' '}
            <strong className="font-mono">{formatPercent(btcContext.recentChangePercent)}</strong>{' '}
            hareketle zayıf seyrediyor (ADX: {btcContext.adx}). Altcoin alım sinyalleri otomatik
            olarak daha temkinli puanlanmaktadır.
          </span>
        </div>
      )}

      {/* Top KPI Cards */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 backdrop-blur-sm">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Binance USDT Piyasası</span>
            <BarChart3 size={16} className="text-amber-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-white tabular-nums">{tickers.length}</span>
            <span className="text-xs text-slate-400">
              parite • {summaryStats.scannedCount} tarandı
            </span>
          </div>
          {scanProgress ? (
            <div className="mt-2.5">
              <div className="flex justify-between text-[11px] text-amber-300 mb-1">
                <span>MTF & Sinyaller taranıyor...</span>
                <span className="tabular-nums">
                  {scanProgress.done}/{scanProgress.total}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full bg-amber-400 transition-all duration-300"
                  style={{
                    width: `${Math.round((scanProgress.done / Math.max(1, scanProgress.total)) * 100)}%`,
                  }}
                />
              </div>
            </div>
          ) : isCloudAuthoritative ? (
            <p className="mt-2 line-clamp-2 break-words text-xs text-sky-300/90" title={scanHealth?.latestRun?.errorSummary ?? undefined}>
              Son tarama:{' '}
              {scanHealth?.latestRun
                ? `${Date.now() / 1000 - scanHealth.latestRun.finishedAt > 900 ? 'Gecikmeli • ' : ''}${scanHealth.latestRun.status === 'success' ? 'Başarılı' : scanHealth.latestRun.status === 'partial' ? 'Kısmi' : 'Hata'} • ${formatTimestamp(scanHealth.latestRun.finishedAt)} • ${scanHealth.latestRun.scannedCount}/${scanHealth.latestRun.universeCount} parite`
                : 'henüz kayıt yok'}
              {scanHealth?.latestRun?.failedCount ? ` • ${scanHealth.latestRun.failedCount} veri hatası` : ''}
              {scanHealth?.latestRun?.errorSummary ? ` • ${scanHealth.latestRun.errorSummary}` : ''}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">
              Son kapanmış mum: {scanHealth?.lastCandleTime ? formatTimestamp(scanHealth.lastCandleTime) : '—'}
              {lastCloudSyncAt ? ` • Ekran yenilendi: ${formatTimestamp(lastCloudSyncAt)}` : ''}
            </p>
          ) : (
            <p className="mt-2 text-xs text-slate-400">
              Zaman dilimi: <span className="font-semibold text-slate-200">{timeframe}</span> •
              Üst TF: <span className="font-semibold text-sky-300">{getHigherTimeframe(timeframe)}</span>
            </p>
          )}
        </div>

        <button
          onClick={() => setActiveTab('buy')}
          className="text-left rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.05] p-4 hover:border-emerald-400/40 transition-colors"
        >
          <div className="flex items-center justify-between text-xs text-emerald-300/80">
            <span>Alım Sinyalleri</span>
            <ArrowUpRight size={17} className="text-emerald-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-emerald-300 tabular-nums">
              {summaryStats.buyCount}
            </span>
            <span className="text-xs text-emerald-400/80">
              ({summaryStats.strongBuyCount} Güçlü Al)
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-400">
            Kapanış onaylı alım sinyallerini filtreleyin
          </p>
        </button>

        <button
          onClick={() => setActiveTab('sell')}
          className="text-left rounded-2xl border border-rose-500/20 bg-rose-500/[0.05] p-4 hover:border-rose-400/40 transition-colors"
        >
          <div className="flex items-center justify-between text-xs text-rose-300/80">
            <span>Satım Sinyalleri</span>
            <ArrowDownRight size={17} className="text-rose-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-rose-300 tabular-nums">
              {summaryStats.sellCount}
            </span>
            <span className="text-xs text-rose-400/80">
              ({summaryStats.strongSellCount} Güçlü Sat)
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-400">
            Kapanış onaylı satım sinyallerini filtreleyin
          </p>
        </button>

        <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Genel Trend Dağılımı</span>
            <Sparkles size={16} className="text-sky-400" />
          </div>
          <div className="mt-2 flex items-center gap-4">
            <div className="flex items-center gap-1.5 text-emerald-300 font-semibold text-sm tabular-nums">
              <TrendingUp size={15} />
              {summaryStats.uptrends} Yükseliş
            </div>
            <div className="flex items-center gap-1.5 text-rose-300 font-semibold text-sm tabular-nums">
              <TrendingDown size={15} />
              {summaryStats.downtrends} Düşüş
            </div>
          </div>
          <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-800 flex">
            {summaryStats.scannedCount > 0 && (
              <>
                <div
                  className="bg-emerald-400 transition-all"
                  style={{
                    width: `${(summaryStats.uptrends / summaryStats.scannedCount) * 100}%`,
                  }}
                />
                <div
                  className="bg-amber-400/50 transition-all"
                  style={{
                    width: `${
                      ((summaryStats.scannedCount -
                        summaryStats.uptrends -
                        summaryStats.downtrends) /
                        summaryStats.scannedCount) *
                      100
                    }%`,
                  }}
                />
                <div
                  className="bg-rose-400 transition-all"
                  style={{
                    width: `${(summaryStats.downtrends / summaryStats.scannedCount) * 100}%`,
                  }}
                />
              </>
            )}
          </div>
        </div>
      </section>

      {apiError && (
        <div className="flex items-center justify-between rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          <span>{apiError}</span>
          <button
            onClick={reloadMarkets}
            className="rounded-lg bg-rose-500/20 px-3 py-1 text-xs font-semibold hover:bg-rose-500/30"
          >
            Tekrar Dene
          </button>
        </div>
      )}

      {/* Main Layout: Scanner Table + Active Signals Feed */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <section className="xl:col-span-9 rounded-2xl border border-slate-800/90 bg-slate-900/55 overflow-hidden flex flex-col">
          <div className="border-b border-slate-800/80 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'top', label: 'Popüler (Top 40)' },
                    { id: 'watchlist', label: `Takip Listem (${watchlist.length})` },
                    { id: 'buy', label: `Al Sinyalleri (${summaryStats.buyCount})` },
                    { id: 'sell', label: `Sat Sinyalleri (${summaryStats.sellCount})` },
                    { id: 'all', label: 'Tüm Piyasa' },
                  ] as { id: FilterTab; label: string }[]
                ).map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-all ${
                      activeTab === tab.id
                        ? 'bg-amber-400 text-slate-950 shadow-sm shadow-amber-400/20'
                        : 'bg-slate-800/70 text-slate-300 hover:bg-slate-800 hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search
                    size={14}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                  />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Coin ara (BTC, ETH, SOL...)"
                    className="h-8 w-48 sm:w-56 rounded-lg border border-slate-800 bg-slate-950/80 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-400/60 focus:outline-none"
                  />
                </div>
                <button
                  onClick={() => {
                    if (isCloudAuthoritative) {
                      setForceLocalScan(true);
                    }
                    handleManualRescan();
                  }}
                  title="Tarayıcıdan anlık lokal tarama başlat"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 text-xs font-medium text-slate-200 hover:bg-slate-700 transition-colors"
                >
                  <RefreshCw size={13} className={scanProgress ? 'animate-spin text-amber-400' : ''} />
                  <span className="hidden sm:inline">
                    {isCloudAuthoritative ? 'Lokal Tara' : 'Yeniden Tara'}
                  </span>
                </button>
                {isCloudWorkerConfigured() && (
                  <button
                    onClick={() => setShowPoolManager((v) => !v)}
                    title="Arka plan Worker tarama havuzunu yönet"
                    className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                      showPoolManager
                        ? 'border-sky-400/60 bg-sky-500/15 text-sky-200'
                        : 'border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-700'
                    }`}
                  >
                    <Database size={13} />
                    <span className="hidden sm:inline">Havuz ({poolSymbols.length})</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                  Zaman Dilimi:
                </span>
                <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950/70 p-0.5">
                  {TIMEFRAMES.map((tf) => (
                    <button
                      key={tf.value}
                      onClick={() => setTimeframe(tf.value)}
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                        timeframe === tf.value
                          ? 'bg-slate-800 text-amber-300'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {tf.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                  Sinyal Hassasiyeti:
                </span>
                <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950/70 p-0.5">
                  {STRATEGY_MODES.map((m) => (
                    <button
                      key={m.value}
                      title={m.hint}
                      onClick={() => setStrategyMode(m.value)}
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                        strategyMode === m.value
                          ? 'bg-slate-800 text-sky-300'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Dynamic Worker Scan Pool Manager */}
            {showPoolManager && isCloudWorkerConfigured() && (
              <div className="mt-2 rounded-xl border border-sky-500/25 bg-slate-950/75 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-bold text-white">
                      Arka Plan Worker Tarama Havuzu ({poolSymbols.length} Binance USDT Paritesi)
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      Cron her dakika bu havuzdan 5 coini 15m/1h/4h olarak tarar.
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={poolInput}
                      onChange={(e) => {
                        setPoolInput(e.target.value);
                        setPoolFeedback(null);
                      }}
                      placeholder="Binance coin ekle (ör. WLD)"
                      className="h-8 w-44 rounded-lg border border-slate-800 bg-slate-900 px-2.5 text-xs text-white placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        const raw = poolInput.trim().toUpperCase();
                        if (!raw) return;
                        const sym = raw.endsWith('USDT') ? raw : `${raw}USDT`;
                        if (tickers.length > 0 && !tickers.some((t) => t.symbol === sym)) {
                          setPoolFeedback(`${sym} Binance Spot USDT piyasasında bulunamadı.`);
                          return;
                        }
                        const updated = await addCloudPoolSymbol(sym);
                        if (updated) {
                          setPoolSymbols(updated);
                          setPoolInput('');
                          setPoolFeedback(`${sym} havuza eklendi.`);
                        }
                      }}
                      className="inline-flex h-8 items-center gap-1 rounded-lg bg-sky-500 px-2.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                    >
                      <Plus size={13} /> Ekle
                    </button>
                  </div>
                </div>

                {poolFeedback && (
                  <p className="text-[11px] text-sky-300">{poolFeedback}</p>
                )}

                <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
                  {poolSymbols.map((sym) => (
                    <span
                      key={sym}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-900 px-2 py-0.5 text-[11px] font-medium text-slate-200"
                    >
                      {sym.replace('USDT', '')}
                      {sym !== 'BTCUSDT' && (
                        <button
                          type="button"
                          onClick={async () => {
                            const updated = await removeCloudPoolSymbol(sym);
                            if (updated) setPoolSymbols(updated);
                          }}
                          className="text-slate-500 hover:text-rose-400"
                          title={`${sym} havuzdan çıkar`}
                        >
                          <X size={11} />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-800/80 bg-slate-950/50 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="py-3 pl-4 pr-2 w-9"></th>
                  <th className="py-3 px-3">Parite</th>
                  <th
                    onClick={() => handleSort('price')}
                    className="py-3 px-3 cursor-pointer hover:text-white select-none text-right"
                  >
                    Fiyat (USDT)
                  </th>
                  <th
                    onClick={() => handleSort('change')}
                    className="py-3 px-3 cursor-pointer hover:text-white select-none text-right"
                  >
                    24s Değişim
                  </th>
                  <th
                    onClick={() => handleSort('volume')}
                    className="py-3 px-3 cursor-pointer hover:text-white select-none text-right hidden md:table-cell"
                  >
                    24s Hacim
                  </th>
                  <th className="py-3 px-3 hidden lg:table-cell">Trend & Rejim</th>
                  <th
                    onClick={() => handleSort('score')}
                    className="py-3 px-3 cursor-pointer hover:text-white select-none"
                  >
                    Sinyal
                  </th>
                  <th className="py-3 px-3 hidden xl:table-cell">Son 24 Mum</th>
                  <th className="py-3 pl-3 pr-4 text-right">Detay</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {loadingTickers && (
                  <tr>
                    <td colSpan={9} className="py-12 text-center text-sm text-slate-400">
                      Binance canlı piyasa verileri yükleniyor...
                    </td>
                  </tr>
                )}

                {!loadingTickers && displayedTickers.length === 0 && (
                  <tr>
                    <td colSpan={9} className="py-12 text-center text-sm text-slate-400">
                      Bu filtreye uyan parite bulunamadı.
                    </td>
                  </tr>
                )}

                {displayedTickers.map((t) => {
                  const scanned = scannedMap[t.symbol];
                  const cloud = cloudSignalsMap[t.symbol];
                  const rowAction = scanned?.analysis.action ?? cloud?.action;
                  const rowScore = scanned?.analysis.score ?? cloud?.score;
                  const rowTrend = scanned?.analysis.trend ?? cloud?.trend;
                  const rowStrength = scanned?.analysis.trendStrength ?? cloud?.trend_strength;
                  const rowRegime = scanned?.analysis.regime ?? cloud?.regime;
                  const rowReason =
                    scanned?.analysis.summaryReasons[0] ?? cloud?.summary_reasons[0];
                  const rowSqueeze = scanned?.analysis.squeezeActive ?? cloud?.squeeze_active ?? false;
                  const watched = isWatched(t.symbol);
                  const isUp = t.priceChangePercent >= 0;

                  return (
                    <tr
                      key={t.symbol}
                      onClick={() => openCoinDetail(t.symbol)}
                      className="group cursor-pointer hover:bg-slate-800/40 transition-colors"
                    >
                      <td
                        className="py-3 pl-4 pr-2"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleWatchlist(t.symbol);
                        }}
                      >
                        <button
                          type="button"
                          title={watched ? 'Takip listesinden çıkar' : 'Takip listesine ekle'}
                          className="rounded p-1 hover:bg-slate-800 transition-colors"
                        >
                          <Star
                            size={15}
                            className={
                              watched
                                ? 'fill-amber-400 text-amber-400'
                                : 'text-slate-600 group-hover:text-slate-400'
                            }
                          />
                        </button>
                      </td>

                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2.5">
                          <div
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-800 font-bold text-amber-300 border border-slate-700/70 ${
                              t.baseAsset.length >= 5
                                ? 'text-[9px]'
                                : t.baseAsset.length === 4
                                ? 'text-[10px]'
                                : 'text-[11px]'
                            }`}
                          >
                            {t.baseAsset.slice(0, 5)}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 font-semibold text-white group-hover:text-amber-300 transition-colors">
                              <span>
                                {t.baseAsset}
                                <span className="text-xs font-normal text-slate-500">/USDT</span>
                              </span>
                              {rowSqueeze && (
                                <span className="rounded bg-violet-500/20 px-1.5 py-0.2 text-[10px] font-medium text-violet-300 border border-violet-400/30">
                                  Sıkışma
                                </span>
                              )}
                            </div>
                            {rowReason && (
                              <p className="text-[11px] text-slate-400 line-clamp-1 max-w-[260px]">
                                {rowReason}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="py-3 px-3 text-right font-mono text-sm font-semibold text-white tabular-nums">
                        ${formatPrice(t.lastPrice)}
                      </td>

                      <td className="py-3 px-3 text-right font-mono text-xs font-semibold tabular-nums">
                        <span
                          className={`inline-flex items-center rounded px-1.5 py-0.5 ${
                            isUp
                              ? 'bg-emerald-500/10 text-emerald-400'
                              : 'bg-rose-500/10 text-rose-400'
                          }`}
                        >
                          {formatPercent(t.priceChangePercent)}
                        </span>
                      </td>

                      <td className="py-3 px-3 text-right font-mono text-xs text-slate-300 tabular-nums hidden md:table-cell">
                        {formatCompactVolume(t.quoteVolume)}
                      </td>

                      <td className="py-3 px-3 hidden lg:table-cell">
                        {rowTrend ? (
                          <div className="flex flex-col gap-1">
                            <TrendBadge trend={rowTrend} />
                            <span className="text-[10px] text-slate-500 tabular-nums">
                              ADX: {rowStrength} •{' '}
                              {rowRegime === 'TRENDING' ? 'Trend' : 'Yatay'}
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-600">—</span>
                        )}
                      </td>

                      <td className="py-3 px-3">
                        {rowAction ? (
                          <div className="flex flex-col gap-1 items-start">
                            <SignalBadge action={rowAction} />
                            <span className="text-[10px] text-slate-400 tabular-nums">
                              Skor: {rowScore}/100
                              {scanned?.analysis.formingSignal ? ' • Aday' : ''}
                            </span>
                          </div>
                        ) : isCloudAuthoritative ? (
                          <span className="text-xs text-slate-500">Havuz dışı</span>
                        ) : (
                          <span className="inline-block h-5 w-16 animate-pulse rounded bg-slate-800/80" />
                        )}
                      </td>

                      <td className="py-3 px-3 hidden xl:table-cell">
                        {scanned ? (
                          <MiniSparkline values={scanned.sparkline} />
                        ) : cloud?.sparkline && cloud.sparkline.length >= 2 ? (
                          <MiniSparkline values={cloud.sparkline} />
                        ) : isCloudAuthoritative ? (
                          <span className="text-[11px] text-slate-500">
                            {cloud ? 'D1 Senkron' : '—'}
                          </span>
                        ) : (
                          <div className="h-7 w-24 animate-pulse rounded bg-slate-800/50" />
                        )}
                      </td>

                      <td className="py-3 pl-3 pr-4 text-right">
                        <span className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1 text-xs font-medium text-slate-200 group-hover:border-amber-400/50 group-hover:text-amber-300 transition-colors">
                          Grafik
                          <ArrowUpRight size={13} />
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Right Sidebar: Live Signal Feed & Cloud History (D1) */}
        <aside className="xl:col-span-3 space-y-4">
          <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950/70 p-0.5 w-full">
                <button
                  onClick={() => setSidebarTab('live')}
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                    sidebarTab === 'live'
                      ? 'bg-slate-800 text-amber-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Flame size={13} />
                  Canlı Sinyaller
                </button>
                <button
                  onClick={() => setSidebarTab('history')}
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                    sidebarTab === 'history'
                      ? 'bg-slate-800 text-sky-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <History size={13} />
                  Bulut Geçmişi
                </button>
              </div>
            </div>

            {sidebarTab === 'live' ? (
              <div className="space-y-2.5">
                <div className="flex items-center gap-1 rounded-lg border border-slate-800/80 bg-slate-950/60 p-0.5">
                  {(
                    [
                      { id: 'all', label: 'Tümü' },
                      { id: '15m', label: '15dk' },
                      { id: '1h', label: '1S' },
                      { id: '4h', label: '4S' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setLiveTfFilter(f.id)}
                      className={`flex-1 rounded-md py-1 text-[11px] font-semibold transition-colors ${
                        liveTfFilter === f.id
                          ? 'bg-amber-400 text-slate-950'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <div className="space-y-2.5 max-h-[540px] overflow-y-auto pr-1">
                  {activeSignalsFeed.length === 0 && (
                    <p className="py-6 text-center text-xs text-slate-400">
                      {scanProgress
                        ? 'Sinyaller hesaplanıyor...'
                        : 'Bu filtrede aktif güçlü sinyal bulunamadı.'}
                    </p>
                  )}

                  {activeSignalsFeed.map((entry) => {
                    const ticker = tickers.find((t) => t.symbol === entry.symbol);
                    return (
                      <button
                        key={entry.key}
                        onClick={() =>
                          navigate(`/coin/${entry.symbol}?tf=${entry.timeframe}&mode=${strategyMode}`)
                        }
                        className="w-full text-left rounded-xl border border-slate-800/80 bg-slate-950/60 p-3 hover:border-amber-400/40 hover:bg-slate-900/90 transition-all"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-sm text-white">
                              {entry.symbol.replace('USDT', '')}
                            </span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                              {entry.timeframe}
                            </span>
                            <span className="text-xs font-mono text-slate-400 tabular-nums">
                              {ticker ? `$${formatPrice(ticker.lastPrice)}` : ''}
                            </span>
                          </div>
                          <SignalBadge action={entry.action} />
                        </div>

                        <p className="mt-1.5 text-xs text-slate-300 line-clamp-2">
                          {entry.reasons.slice(0, 2).join(' • ')}
                        </p>

                        <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500">
                          <span>
                            Skor: {entry.score}/100
                            {entry.mtfTimeframe ? ` • MTF ${entry.mtfTimeframe}` : ''}
                          </span>
                          <span>
                            {entry.timestamp
                              ? formatTimestamp(entry.timestamp)
                              : entry.trendLabel}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {/* Paper Trading Kasa & Sinyal Karnesi */}
                {cloudStats && (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-3 space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-white">Sanal Sinyal Takibi ($1.000 / İşlem)</span>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.confirm('Tüm geçmiş sinyaller ve sanal kâr/zarar sıfırlansın mı?')) {
                            return;
                          }
                          const ok = await resetCloudHistory();
                          if (ok) {
                            clearCloudCacheState();
                            refreshCloudNow();
                          }
                        }}
                        className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-400 hover:border-rose-500/50 hover:text-rose-300 transition-colors"
                      >
                        Sıfırla
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded-lg bg-slate-900/90 px-2.5 py-1.5 border border-slate-800/80">
                        <span className="text-[10px] text-slate-500 block">Sanal Kasa</span>
                        <span className="font-mono font-bold text-white tabular-nums">
                          ${cloudStats.equityUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </div>
                      <div className="rounded-lg bg-slate-900/90 px-2.5 py-1.5 border border-slate-800/80">
                        <span className="text-[10px] text-slate-500 block">Toplam Kâr/Zarar</span>
                        <span
                          className={`font-mono font-bold tabular-nums ${
                            cloudStats.totalPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {cloudStats.totalPnlUsd >= 0 ? '+' : '-'}$
                          {Math.abs(cloudStats.totalPnlUsd).toFixed(2)}
                        </span>
                      </div>
                      <div className="rounded-lg bg-slate-900/90 px-2.5 py-1.5 border border-slate-800/80">
                        <span className="text-[10px] text-slate-500 block">Gerçekleşen</span>
                        <span
                          className={`font-mono font-semibold tabular-nums ${
                            cloudStats.realizedPnlUsd >= 0 ? 'text-emerald-300' : 'text-rose-300'
                          }`}
                        >
                          {cloudStats.realizedPnlUsd >= 0 ? '+' : '-'}$
                          {Math.abs(cloudStats.realizedPnlUsd).toFixed(2)}
                        </span>
                      </div>
                      <div className="rounded-lg bg-slate-900/90 px-2.5 py-1.5 border border-slate-800/80">
                        <span className="text-[10px] text-slate-500 block">Açık İşlemler</span>
                        <span
                          className={`font-mono font-semibold tabular-nums ${
                            cloudStats.unrealizedPnlUsd >= 0 ? 'text-emerald-300' : 'text-rose-300'
                          }`}
                        >
                          {cloudStats.unrealizedPnlUsd >= 0 ? '+' : '-'}$
                          {Math.abs(cloudStats.unrealizedPnlUsd).toFixed(2)}
                        </span>
                      </div>
                    </div>

                    <p className="text-[10px] leading-relaxed text-amber-200/70">
                      Sabit komisyon varsayımı ve AL/SAT yönlü sanal pozisyon modeli kullanır; gerçek Spot portföy performansı değildir.
                    </p>
                    <div className="flex items-center justify-between text-[10px] text-slate-400 pt-1 border-t border-slate-800/70">
                      <span>
                        Başarı: <strong className="text-white">%{cloudStats.winRate}</strong> (
                        {cloudStats.resolvedCount} kapalı • {cloudStats.openCount} açık)
                      </span>
                      <span>
                        <span className="text-emerald-400">TP:{cloudStats.tp1Hits + cloudStats.tp2Hits}</span>{' '}
                        <span className="text-rose-400">SL:{cloudStats.slHits}</span>
                      </span>
                    </div>
                  </div>
                )}

                <div className="space-y-2.5 max-h-[500px] overflow-y-auto pr-1">
                  {cloudHistory.length === 0 && (
                    <p className="py-6 text-center text-xs text-slate-400">
                      {isCloudWorkerConfigured()
                        ? 'Henüz yeni sinyal kaydı yok. Worker her dakika tarayıp yeni sinyalleri buraya ekleyecektir.'
                        : 'Bulut geçmişi için Worker bağlantısı yapılandırılmadı.'}
                    </p>
                  )}

                  {cloudHistory.map((item) => {
                    const st = item.status ?? 'OPEN';
                    const ret = item.return_pct ?? 0;
                    const pnl = item.pnl_usd ?? 0;
                    const pnlText = `${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)} (${formatPercent(ret)})`;

                    const statusBadge =
                      st === 'TP2_HIT'
                        ? { label: `TP2 ${pnlText}`, cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30' }
                        : st === 'TP1_HIT'
                        ? { label: `TP1 ${pnlText}`, cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25' }
                        : st === 'SL_HIT'
                        ? { label: `SL ${pnlText}`, cls: 'bg-rose-500/15 text-rose-300 border-rose-500/25' }
                        : st === 'EXPIRED'
                        ? { label: `Kapandı ${pnlText}`, cls: 'bg-slate-700/40 text-slate-300 border-slate-600/40' }
                        : {
                            label: `Açık ${pnlText}`,
                            cls:
                              pnl >= 0
                                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25'
                                : 'bg-rose-500/10 text-rose-300 border-rose-500/25',
                          };

                    return (
                      <button
                        key={item.id}
                        onClick={() =>
                          navigate(`/coin/${item.symbol}?tf=${item.timeframe}&mode=${strategyMode}`)
                        }
                        className="w-full text-left rounded-xl border border-slate-800/80 bg-slate-950/60 p-3 hover:border-sky-400/40 hover:bg-slate-900/90 transition-all"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-sm text-white">
                              {item.symbol.replace('USDT', '')}
                            </span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                              {item.timeframe}
                            </span>
                          </div>
                          <SignalBadge action={item.action} />
                        </div>

                        <div className="mt-1.5 flex items-center justify-between text-[11px] font-mono text-slate-400 tabular-nums">
                          <span>Giriş: ${formatPrice(item.price)}</span>
                          {(item.exit_price ?? item.current_price) ? (
                            <span>
                              {st === 'OPEN' ? 'Güncel' : 'Çıkış'}: $
                              {formatPrice((item.exit_price ?? item.current_price) as number)}
                            </span>
                          ) : null}
                        </div>

                        {(item.sl_price || item.tp1_price) && (
                          <div className="mt-1 flex items-center justify-between text-[10px] font-mono text-slate-500 tabular-nums">
                            {item.sl_price && <span>SL: ${formatPrice(item.sl_price)}</span>}
                            {item.tp1_price && <span>TP1: ${formatPrice(item.tp1_price)}</span>}
                          </div>
                        )}

                        <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${statusBadge.cls}`}>
                            {statusBadge.label}
                          </span>
                          <span className="text-[10px] text-slate-500">
                            {formatTimestamp(item.created_at)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {isCloudWorkerConfigured() && (
            <div className="flex items-center gap-2 rounded-xl border border-sky-500/20 bg-sky-500/5 px-3.5 py-2.5 text-[11px] text-sky-200">
              <Cloud size={14} className="text-sky-400 shrink-0" />
              <span>
                Takip listeniz D1 bulutuyla senkronize ve arka planda 15m/1h/4h taranıyor.
              </span>
            </div>
          )}

          <div className="rounded-2xl border border-slate-800/80 bg-slate-900/40 p-4 text-xs text-slate-400 space-y-2">
            <h3 className="font-semibold text-slate-200">Gelişmiş Sinyal Motoru</h3>
            <p className="leading-relaxed">
              Motor; <strong>ADX rejim uyumu</strong>, <strong>SuperTrend</strong>,{' '}
              <strong>RSI/MACD uyumsuzluğu</strong>, <strong>Taker alıcı baskısı (CVD)</strong>,{' '}
              <strong>VWAP/OBV</strong> ve <strong>Üst Zaman Dilimi (MTF)</strong> onaylarını
              kapanmış mumlar üzerinden Web Worker ile hesaplar.
            </p>
            <p className="text-[11px] text-slate-500 border-t border-slate-800/80 pt-2">
              Not: Üretilen sinyaller teknik analiz amaçlıdır, yatırım tavsiyesi değildir.
            </p>
          </div>
        </aside>
      </div>
    </main>
  );
}
