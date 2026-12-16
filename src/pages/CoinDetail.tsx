import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  BookmarkPlus,
  Compass,
  Crosshair,
  Layers,
  ShieldAlert,
  Star,
  Target,
  Trash2,
  TrendingDown,
  TrendingUp,
  Zap,
} from 'lucide-react';
import type {
  BtcMarketContext,
  Candle,
  CoinAnalysis,
  HigherTimeframeContext,
  NoteKind,
  StrategyMode,
  Ticker24h,
  Timeframe,
} from '../types/crypto';
import {
  fetchKlines,
  fetchSingle24hTicker,
  getHigherTimeframe,
  subscribeKline,
} from '../services/binanceApi';
import {
  fetchCloudHistory,
  isCloudWorkerConfigured,
  type CloudHistoryItem,
} from '../services/workerApi';
import {
  extractBtcContext,
  extractHigherTimeframeContext,
} from '../engine/signalEngine';
import { analyzeCandlesAsync } from '../workers/workerClient';
import { useChartNotes } from '../hooks/useChartNotes';
import {
  TradingChart,
  type ChartOverlayToggles,
  type SubIndicatorMode,
} from '../components/TradingChart';
import { SignalBadge, TrendBadge } from '../components/SignalBadge';
import { formatCompactVolume, formatPercent, formatPrice, formatTimestamp } from '../utils/format';

interface CoinDetailProps {
  isWatched: (symbol: string) => boolean;
  toggleWatchlist: (symbol: string) => void;
}

const TIMEFRAMES: { value: Timeframe; label: string }[] = [
  { value: '5m', label: '5dk' },
  { value: '15m', label: '15dk' },
  { value: '1h', label: '1S' },
  { value: '4h', label: '4S' },
  { value: '1d', label: '1G' },
  { value: '1w', label: '1H' },
];

const STRATEGY_MODES: { value: StrategyMode; label: string }[] = [
  { value: 'aggressive', label: 'Agresif' },
  { value: 'balanced', label: 'Dengeli' },
  { value: 'conservative', label: 'Muhafazakar' },
];

export function CoinDetail({
  isWatched,
  toggleWatchlist,
}: CoinDetailProps) {
  const { symbol: rawSymbol } = useParams<{ symbol: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const symbol = (rawSymbol ?? 'BTCUSDT').toUpperCase();
  const baseAsset = symbol.endsWith('USDT') ? symbol.slice(0, -4) : symbol;

  const initialTf = (searchParams.get('tf') as Timeframe) || '1h';
  const initialMode = (searchParams.get('mode') as StrategyMode) || 'balanced';

  const [timeframe, setTimeframe] = useState<Timeframe>(
    TIMEFRAMES.some((t) => t.value === initialTf) ? initialTf : '1h'
  );
  const [strategyMode, setStrategyMode] = useState<StrategyMode>(
    STRATEGY_MODES.some((m) => m.value === initialMode) ? initialMode : 'balanced'
  );

  const [ticker, setTicker] = useState<Ticker24h | null>(null);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [candleLimit, setCandleLimit] = useState<400 | 1000>(1000);
  const [isLastClosed, setIsLastClosed] = useState(false);
  const [mtfContext, setMtfContext] = useState<HigherTimeframeContext | null>(null);
  const [btcContext, setBtcContext] = useState<BtcMarketContext | null>(null);
  const [analysis, setAnalysis] = useState<CoinAnalysis | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [overlays, setOverlays] = useState<ChartOverlayToggles>({
    signals: true,
    cloudSignals: true,
    ema: true,
    superTrend: false,
    vwap: false,
    bollinger: false,
    trendLines: true,
    supportResistance: true,
    fibonacci: false,
    riskBox: false,
    userNotes: true,
  });
  const [subIndicator, setSubIndicatorMode] = useState<SubIndicatorMode>('RSI');
  const [focusSignalTime, setFocusSignalTime] = useState<number | null>(null);
  const [coinCloudHistory, setCoinCloudHistory] = useState<CloudHistoryItem[]>([]);

  // Personal chart notes / drawings
  const { notes: userNotes, addNote, removeNote } = useChartNotes(symbol);
  const [pickPriceMode, setPickPriceMode] = useState(false);
  const [notePriceInput, setNotePriceInput] = useState('');
  const [noteLabelInput, setNoteLabelInput] = useState('');
  const [noteKindInput, setNoteKindInput] = useState<NoteKind>('NOTE');

  const handleTimeframeChange = (tf: Timeframe) => {
    setTimeframe(tf);
    setFocusSignalTime(null);
    setSearchParams({ tf, mode: strategyMode }, { replace: true });
  };

  const handleStrategyChange = (mode: StrategyMode) => {
    setStrategyMode(mode);
    setSearchParams({ tf: timeframe, mode }, { replace: true });
  };

  // Load 24h ticker + 400 klines + MTF klines + BTC context
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setFocusSignalTime(null);
    setIsLastClosed(false);

    const htf = getHigherTimeframe(timeframe);

    Promise.all([
      fetchSingle24hTicker(symbol, controller.signal),
      fetchKlines(symbol, timeframe, candleLimit, controller.signal),
      htf !== timeframe
        ? fetchKlines(symbol, htf, 140, controller.signal).catch(() => [])
        : Promise.resolve([]),
      symbol !== 'BTCUSDT'
        ? fetchKlines('BTCUSDT', timeframe, 120, controller.signal).catch(() => [])
        : Promise.resolve([]),
      isCloudWorkerConfigured()
        ? fetchCloudHistory(symbol, 15, controller.signal).catch(() => [])
        : Promise.resolve([]),
    ])
      .then(([tickerData, klinesData, htfData, btcData, cloudHist]) => {
        setTicker(tickerData);
        setCandles(klinesData);
        setCoinCloudHistory(cloudHist);
        setMtfContext(
          htf !== timeframe && htfData.length >= 55
            ? extractHigherTimeframeContext(htfData, htf)
            : null
        );
        setBtcContext(
          symbol !== 'BTCUSDT' && btcData.length >= 55
            ? extractBtcContext(btcData)
            : null
        );
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof Error
            ? `${symbol} verisi yüklenemedi: ${err.message}`
            : `${symbol} verisi yüklenemedi`
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [symbol, timeframe, candleLimit]);

  // Live WebSocket kline stream (do not override global Navbar connectionState)
  useEffect(() => {
    const unsubscribe = subscribeKline(
      symbol,
      timeframe,
      (liveCandle, isClosed) => {
        setIsLastClosed(isClosed);
        setCandles((prev) => {
          if (prev.length === 0) return prev;
          const last = prev[prev.length - 1];
          if (liveCandle.time === last.time) {
            const copy = [...prev];
            copy[copy.length - 1] = liveCandle;
            return copy;
          }
          if (liveCandle.time > last.time) {
            return [...prev.slice(-(candleLimit - 1)), liveCandle];
          }
          return prev;
        });

        setTicker((prev) => (prev ? { ...prev, lastPrice: liveCandle.close } : prev));
      }
    );

    return unsubscribe;
  }, [symbol, timeframe]);

  // Run technical analysis inside Web Worker whenever candles/mode/context change
  useEffect(() => {
    if (candles.length < 30) {
      setAnalysis(null);
      return;
    }
    let cancelled = false;
    analyzeCandlesAsync(
      symbol,
      candles,
      timeframe,
      strategyMode,
      { higherTimeframe: mtfContext, btcContext },
      isLastClosed
    ).then((res) => {
      if (!cancelled) setAnalysis(res);
    });
    return () => {
      cancelled = true;
    };
  }, [symbol, candles, timeframe, strategyMode, mtfContext, btcContext, isLastClosed]);

  const watched = isWatched(symbol);
  const currentPrice = ticker?.lastPrice ?? candles[candles.length - 1]?.close ?? 0;
  const isUp = (ticker?.priceChangePercent ?? 0) >= 0;

  const toggleOverlay = (key: keyof ChartOverlayToggles) => {
    setOverlays((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 space-y-6">
      {/* Top Coin Header */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 sm:px-6">
        <div className="flex items-center gap-4">
          <button
            onClick={() => navigate('/')}
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-800 bg-slate-950/80 text-slate-300 hover:border-slate-700 hover:text-white transition-colors"
            title="Piyasa listesine dön"
          >
            <ArrowLeft size={17} />
          </button>

          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400/20 to-orange-500/20 border border-amber-400/30 text-sm font-bold text-amber-300">
              {baseAsset.slice(0, 4)}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-bold text-white tracking-tight">
                  {baseAsset}
                  <span className="text-sm font-normal text-slate-400">/USDT</span>
                </h1>
                <button
                  onClick={() => toggleWatchlist(symbol)}
                  className="rounded-lg p-1 hover:bg-slate-800 transition-colors"
                  title={watched ? 'Takip listesinden çıkar' : 'Takip listesine ekle'}
                >
                  <Star
                    size={17}
                    className={
                      watched ? 'fill-amber-400 text-amber-400' : 'text-slate-500 hover:text-slate-300'
                    }
                  />
                </button>
                {analysis && <SignalBadge action={analysis.action} size="md" />}
                {analysis?.squeezeActive && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-violet-400/30 bg-violet-500/15 px-2 py-0.5 text-[11px] font-semibold text-violet-300">
                    <Zap size={12} /> Bollinger Sıkışması
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400">
                Binance Spot • Kapanış Onaylı MTF Sinyal & Trend Analizi
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-6">
          <div>
            <div className="text-[11px] uppercase tracking-wider text-slate-500">Anlık Fiyat</div>
            {loading && currentPrice <= 0 ? (
              <div className="mt-1 h-7 w-28 animate-pulse rounded bg-slate-800" />
            ) : (
              <div className="flex items-baseline gap-2.5">
                <span className="font-mono text-2xl font-bold text-white tabular-nums">
                  {currentPrice > 0 ? `$${formatPrice(currentPrice)}` : '—'}
                </span>
                {ticker && (
                  <span
                    className={`rounded-md px-2 py-0.5 font-mono text-xs font-semibold tabular-nums ${
                      isUp ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'
                    }`}
                  >
                    {formatPercent(ticker.priceChangePercent)}
                  </span>
                )}
              </div>
            )}
          </div>

          {ticker && (
            <div className="hidden md:flex items-center gap-6 border-l border-slate-800 pl-6 text-xs">
              <div>
                <div className="text-slate-500">24s Yüksek</div>
                <div className="font-mono font-semibold text-emerald-300 tabular-nums mt-0.5">
                  ${formatPrice(ticker.highPrice)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">24s Düşük</div>
                <div className="font-mono font-semibold text-rose-300 tabular-nums mt-0.5">
                  ${formatPrice(ticker.lowPrice)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">24s Hacim</div>
                <div className="font-mono font-semibold text-slate-200 tabular-nums mt-0.5">
                  {formatCompactVolume(ticker.quoteVolume)}
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Alert Banners: Breakout / BTC Warning / Forming Signal */}
      {analysis && (analysis.breakoutAlert || analysis.btcWarning || analysis.formingSignal) && (
        <div className="flex flex-wrap gap-3">
          {analysis.breakoutAlert && (
            <div className="inline-flex items-center gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-emerald-200">
              <Zap size={14} className="text-emerald-400" />
              <span>{analysis.breakoutAlert}</span>
            </div>
          )}
          {analysis.formingSignal && (
            <div className="inline-flex items-center gap-2 rounded-xl border border-sky-400/35 bg-sky-500/10 px-3.5 py-2 text-xs font-medium text-sky-200">
              <Activity size={14} className="text-sky-400 animate-pulse" />
              <span>
                Canlı mumda <strong>{analysis.formingSignal.action}</strong> adayı oluşuyor (Skor:{' '}
                {analysis.formingSignal.score}) — kesinleşmesi için mum kapanışı bekleniyor.
              </span>
            </div>
          )}
          {analysis.btcWarning && (
            <div className="inline-flex items-center gap-2 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-2 text-xs font-medium text-amber-200">
              <AlertTriangle size={14} className="text-amber-400" />
              <span>{analysis.btcWarning}</span>
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
          {error}
        </div>
      )}

      {/* Chart Controls Bar */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800/90 bg-slate-900/50 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950/80 p-0.5">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf.value}
                onClick={() => handleTimeframeChange(tf.value)}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                  timeframe === tf.value
                    ? 'bg-amber-400 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tf.label}
              </button>
            ))}
          </div>

          <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950/80 p-0.5">
            {STRATEGY_MODES.map((m) => (
              <button
                key={m.value}
                onClick={() => handleStrategyChange(m.value)}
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

          <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950/80 p-0.5">
            {([400, 1000] as const).map((lim) => (
              <button
                key={lim}
                onClick={() => setCandleLimit(lim)}
                title={`Son ${lim} mumu yükle`}
                className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
                  candleLimit === lim
                    ? 'bg-slate-800 text-amber-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {lim} Mum
              </button>
            ))}
          </div>
        </div>

        {/* Overlay Toggles */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 mr-1">
            <Layers size={13} /> Katmanlar:
          </span>

          {(
            [
              { key: 'signals', label: 'Al/Sat Sinyalleri', dot: 'bg-emerald-400' },
              { key: 'cloudSignals', label: 'D1 Sinyalleri', dot: 'bg-sky-400' },
              { key: 'superTrend', label: 'SuperTrend', dot: 'bg-green-400' },
              { key: 'trendLines', label: 'Trend Kanalı', dot: 'bg-yellow-400' },
              { key: 'supportResistance', label: 'Destek & Direnç', dot: 'bg-rose-400' },
              { key: 'ema', label: 'EMA 20/50/200', dot: 'bg-sky-400' },
              { key: 'vwap', label: 'VWAP', dot: 'bg-fuchsia-400' },
              { key: 'fibonacci', label: 'Fibonacci', dot: 'bg-amber-300' },
              { key: 'riskBox', label: 'SL / Hedefler', dot: 'bg-teal-400' },
              { key: 'userNotes', label: `Notlarım (${userNotes.length})`, dot: 'bg-sky-300' },
              { key: 'bollinger', label: 'Bollinger', dot: 'bg-slate-400' },
            ] as { key: keyof ChartOverlayToggles; label: string; dot: string }[]
          ).map((item) => {
            const active = overlays[item.key];
            return (
              <button
                key={item.key}
                onClick={() => toggleOverlay(item.key)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium transition-all ${
                  active
                    ? 'border-slate-600 bg-slate-800 text-white'
                    : 'border-slate-800/80 bg-slate-950/50 text-slate-500 hover:text-slate-300'
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${active ? item.dot : 'bg-slate-600'}`} />
                {item.label}
              </button>
            );
          })}

          <div className="ml-1 inline-flex rounded-lg border border-slate-800 bg-slate-950/80 p-0.5">
            {(['RSI', 'MACD', 'NONE'] as SubIndicatorMode[]).map((sub) => (
              <button
                key={sub}
                onClick={() => setSubIndicatorMode(sub)}
                className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
                  subIndicator === sub
                    ? 'bg-violet-500/20 text-violet-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {sub === 'NONE' ? 'Alt Yok' : sub}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Main Chart + Right Signal & Trend Sidebar */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-8 xl:col-span-9 space-y-6">
          {loading || !analysis ? (
            <div className="flex h-[540px] items-center justify-center rounded-2xl border border-slate-800/90 bg-[#0b111e] text-sm text-slate-400">
              {symbol} grafiği ve çoklu zaman dilimi sinyalleri hesaplanıyor...
            </div>
          ) : (
            <>
              <TradingChart
                candles={candles}
                analysis={analysis}
                overlays={overlays}
                subIndicator={subIndicator}
                focusSignalTime={focusSignalTime}
                userNotes={userNotes}
                cloudSignals={coinCloudHistory.filter((h) => h.timeframe === timeframe)}
                pickPriceMode={pickPriceMode}
                onPickPrice={(p) => {
                  setNotePriceInput(String(p));
                  setPickPriceMode(false);
                }}
              />

              {/* Interactive Personal Price Note / Drawing Toolbar */}
              <div className="rounded-2xl border border-slate-800/90 bg-slate-900/55 p-3.5 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setPickPriceMode((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    pickPriceMode
                      ? 'border-sky-400 bg-sky-500/20 text-sky-200 animate-pulse'
                      : 'border-slate-700 bg-slate-800 text-slate-200 hover:border-sky-400/50'
                  }`}
                >
                  <Crosshair size={14} />
                  {pickPriceMode ? 'Grafiğe Tıklayın...' : 'Grafikten Seviye Seç'}
                </button>

                <input
                  type="number"
                  step="any"
                  value={notePriceInput}
                  onChange={(e) => setNotePriceInput(e.target.value)}
                  placeholder="Fiyat girin"
                  className="h-8 w-40 rounded-lg border border-slate-800 bg-slate-950/80 px-2.5 font-mono text-xs text-white placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none"
                />

                <select
                  value={noteKindInput}
                  onChange={(e) => setNoteKindInput(e.target.value as NoteKind)}
                  className="h-8 rounded-lg border border-slate-800 bg-slate-950/80 px-2 text-xs text-slate-200 focus:border-sky-400/60 focus:outline-none"
                >
                  <option value="NOTE">Not</option>
                  <option value="SUPPORT">Destek</option>
                  <option value="RESISTANCE">Direnç</option>
                  <option value="ALERT">Hedef / Alarm</option>
                </select>

                <input
                  type="text"
                  maxLength={48}
                  value={noteLabelInput}
                  onChange={(e) => setNoteLabelInput(e.target.value)}
                  placeholder="Not etiketi (ör. Alım Bölgesi)"
                  className="h-8 flex-1 min-w-[160px] rounded-lg border border-slate-800 bg-slate-950/80 px-2.5 text-xs text-white placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none"
                />

                <button
                  type="button"
                  onClick={() => {
                    const p = Number(notePriceInput);
                    if (!Number.isFinite(p) || p <= 0) return;
                    addNote(p, noteLabelInput || 'Seviye Notu', noteKindInput);
                    setNotePriceInput('');
                    setNoteLabelInput('');
                    if (!overlays.userNotes) toggleOverlay('userNotes');
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-sky-500 px-3 text-xs font-semibold text-slate-950 hover:bg-sky-400 transition-colors"
                >
                  <BookmarkPlus size={14} />
                  Kaydet
                </button>
              </div>
            </>
          )}

          {analysis && (
            <section className="rounded-2xl border border-slate-800/90 bg-slate-900/55 p-5">
              <h2 className="text-sm font-bold text-white mb-4">
                Teknik İndikatör Kırılımı ({timeframe} • Kapanmış Mum)
              </h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
                {analysis.indicators.map((ind) => {
                  const badgeCls =
                    ind.signal === 'BUY'
                      ? 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30'
                      : ind.signal === 'SELL'
                      ? 'text-rose-300 bg-rose-500/15 border-rose-500/30'
                      : 'text-slate-300 bg-slate-800 border-slate-700';
                  const label =
                    ind.signal === 'BUY' ? 'AL' : ind.signal === 'SELL' ? 'SAT' : 'NÖTR';

                  return (
                    <div
                      key={ind.name}
                      className="rounded-xl border border-slate-800/80 bg-slate-950/60 p-3.5 flex flex-col justify-between"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-300">{ind.name}</span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold border ${badgeCls}`}
                        >
                          {label}
                        </span>
                      </div>
                      <div className="mt-2 font-mono text-base font-bold text-white tabular-nums">
                        {ind.value}
                      </div>
                      <p className="mt-1.5 text-[11px] leading-snug text-slate-400">{ind.detail}</p>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Coin-Specific D1 Paper Trading Signal History (balances left & right columns) */}
          {isCloudWorkerConfigured() && (
            <section className="rounded-2xl border border-slate-800/90 bg-slate-900/55 p-5">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-bold text-white">
                  {baseAsset} Bulut Sinyal Geçmişi (D1 Paper Trading)
                </h2>
                <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 tabular-nums">
                  {coinCloudHistory.length} kayıt
                </span>
              </div>
              {coinCloudHistory.length === 0 ? (
                <p className="text-xs text-slate-400 py-2">
                  Bu parite için henüz D1 bulut kaydı oluşmadı.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {coinCloudHistory.map((item) => {
                    const pnl = item.pnl_usd ?? 0;
                    const ret = item.return_pct ?? 0;
                    return (
                      <div
                        key={item.id}
                        className="rounded-xl border border-slate-800/80 bg-slate-950/60 p-3 text-xs space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                            {item.timeframe}
                          </span>
                          <SignalBadge action={item.action} />
                        </div>
                        <div className="flex items-center justify-between font-mono text-[11px] text-slate-300 tabular-nums">
                          <span>Giriş: ${formatPrice(item.price)}</span>
                          <span className={pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                            {pnl >= 0 ? '+' : '-'}${Math.abs(pnl).toFixed(2)} ({formatPercent(ret)})
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[10px] text-slate-500">
                          <span>{item.status ?? 'OPEN'}</span>
                          <span>{formatTimestamp(item.created_at)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </div>

        {/* Right Analytical Column */}
        {analysis && (
          <aside className="lg:col-span-4 xl:col-span-3 space-y-4">
            {/* Overall Recommendation & Trend & MTF */}
            <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-white">Sinyal & Trend Özeti</h2>
                <SignalBadge action={analysis.action} size="md" />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-slate-400">Kompozit Sinyal Skoru</span>
                  <span className="font-mono font-bold text-white tabular-nums">
                    {analysis.score} / 100
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800 relative">
                  <div
                    className={`h-full transition-all duration-500 ${
                      analysis.score >= 60
                        ? 'bg-gradient-to-r from-emerald-500 to-emerald-300'
                        : analysis.score <= 40
                        ? 'bg-gradient-to-r from-rose-500 to-rose-300'
                        : 'bg-amber-400'
                    }`}
                    style={{ width: `${analysis.score}%` }}
                  />
                </div>
                <div className="mt-1 flex justify-between text-[10px] text-slate-500">
                  <span>Güçlü Sat</span>
                  <span>Nötr</span>
                  <span>Güçlü Al</span>
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400 inline-flex items-center gap-1.5">
                    <Compass size={14} className="text-sky-400" />
                    Piyasa Trendi
                  </span>
                  <TrendBadge trend={analysis.trend} label={analysis.trendLabel} />
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">Piyasa Rejimi (ADX)</span>
                  <span className="font-mono font-semibold text-slate-200 tabular-nums">
                    {analysis.regime === 'TRENDING' ? 'Trend' : 'Yatay'} ({analysis.trendStrength})
                  </span>
                </div>
                {analysis.mtfContext && (
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400">
                      Üst TF ({analysis.mtfContext.timeframe})
                    </span>
                    <TrendBadge trend={analysis.mtfContext.trend} />
                  </div>
                )}
                <div className="flex items-center justify-between text-xs">
                  <span
                    className="text-slate-400"
                    title="İstatistiksel başarı olasılığı değildir; skorun nötr 50 seviyesinden uzaklığını gösterir."
                  >
                    Sinyal Puanı
                  </span>
                  <span className="font-mono font-semibold text-amber-300 tabular-nums">
                    {analysis.score}/100
                  </span>
                </div>
              </div>

              <div>
                <h3 className="text-xs font-semibold text-slate-300 mb-2">Tetikleyen Unsurlar</h3>
                <ul className="space-y-1.5">
                  {analysis.summaryReasons.map((reason, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2 text-xs text-slate-300 bg-slate-950/50 rounded-lg px-2.5 py-1.5 border border-slate-800/60"
                    >
                      <span className="mt-1 h-1.5 w-1.5 rounded-full bg-amber-400 shrink-0" />
                      <span>{reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {/* Key Levels: S/R, Trendlines & Risk Levels */}
            <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 space-y-4">
              <div className="flex items-center gap-2">
                <Target size={16} className="text-amber-400" />
                <h2 className="text-sm font-bold text-white">Önemli Seviyeler & Trendler</h2>
              </div>

              {analysis.levels.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    ATR Duyarlı Destek & Direnç
                  </div>
                  {analysis.levels.map((lvl, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2 text-xs"
                    >
                      <span
                        className={`font-semibold ${
                          lvl.type === 'SUPPORT' ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {lvl.type === 'SUPPORT' ? 'Destek' : 'Direnç'} ({lvl.strength}x temas)
                      </span>
                      <span className="font-mono font-semibold text-white tabular-nums">
                        ${formatPrice(lvl.price)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {analysis.trendLines.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Doğrulanmış Trend Çizgileri
                  </div>
                  {analysis.trendLines.map((tl, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2 text-xs"
                    >
                      <span className="text-slate-300">{tl.label}</span>
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          tl.slopeDirection === 'UP'
                            ? 'text-emerald-400'
                            : tl.slopeDirection === 'DOWN'
                            ? 'text-rose-400'
                            : 'text-amber-300'
                        }`}
                      >
                        {tl.slopeDirection === 'UP' && <TrendingUp size={13} />}
                        {tl.slopeDirection === 'DOWN' && <TrendingDown size={13} />}
                        {tl.slopeDirection === 'UP'
                          ? 'Yükselen'
                          : tl.slopeDirection === 'DOWN'
                          ? 'Düşen'
                          : 'Yatay'}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {analysis.riskLevels && (
                <div className="space-y-1.5 border-t border-slate-800/80 pt-3">
                  <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <span>ATR Risk Referansları</span>
                    <span className="text-slate-400">R/R 1:{analysis.riskLevels.riskRewardRatio}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-lg border border-rose-500/20 bg-rose-500/5 p-2">
                      <div className="text-[10px] text-rose-300">Stop-Loss</div>
                      <div className="mt-0.5 font-mono text-xs font-bold text-rose-200 tabular-nums">
                        ${formatPrice(analysis.riskLevels.stopLoss)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-2">
                      <div className="text-[10px] text-emerald-300">Hedef 1</div>
                      <div className="mt-0.5 font-mono text-xs font-bold text-emerald-200 tabular-nums">
                        ${formatPrice(analysis.riskLevels.takeProfit1)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2">
                      <div className="text-[10px] text-emerald-300">Hedef 2</div>
                      <div className="mt-0.5 font-mono text-xs font-bold text-emerald-200 tabular-nums">
                        ${formatPrice(analysis.riskLevels.takeProfit2)}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Personal Chart Notes List */}
            {userNotes.length > 0 && (
              <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-white">Kişisel Çizimler & Notlar</h2>
                  <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 tabular-nums">
                    {userNotes.length}
                  </span>
                </div>
                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                  {userNotes.map((note) => (
                    <div
                      key={note.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-950/60 px-2.5 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-200 truncate">{note.label}</div>
                        <div className="font-mono text-[11px] text-sky-300 tabular-nums">
                          ${formatPrice(note.price)} • {note.kind}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeNote(note.id)}
                        title="Notu sil"
                        className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400 transition-colors"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Historical signal simulation */}
            <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-white">Geçmiş Sinyal Simülasyonu</h2>
                <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 tabular-nums">
                  {analysis.signals.length} sinyal
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs">
                <div>
                  <span className="text-[10px] text-slate-500 block">Başarı Oranı</span>
                  <span className="font-mono font-bold text-white tabular-nums">
                    %{analysis.backtest.winRate}
                  </span>
                  <span className="text-[10px] text-slate-400 ml-1">
                    ({analysis.backtest.completedTrades} işlem)
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 block">Net Kümülatif Kâr</span>
                  <span
                    className={`font-mono font-bold tabular-nums ${
                      analysis.backtest.netReturnPercent >= 0
                        ? 'text-emerald-400'
                        : 'text-rose-400'
                    }`}
                  >
                    {formatPercent(analysis.backtest.netReturnPercent)}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 block">Profit Factor</span>
                  <span className="font-mono font-semibold text-sky-300 tabular-nums">
                    {analysis.backtest.profitFactor}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 block">Max Drawdown</span>
                  <span className="font-mono font-semibold text-rose-300 tabular-nums">
                    -{analysis.backtest.maxDrawdownPercent}%
                  </span>
                </div>
                <div className="col-span-2 pt-1.5 border-t border-slate-800/80 flex items-center justify-between text-[10px] text-slate-400">
                  <span>
                    TP: {analysis.backtest.tpHits} • SL: {analysis.backtest.slHits} • Sinyal:{' '}
                    {analysis.backtest.signalExits}
                  </span>
                  <span>Komisyon: %{analysis.backtest.feePercent}</span>
                </div>
              </div>

              <p className="text-[10px] leading-relaxed text-amber-200/70">
                Bu geriye dönük simülasyon yalnızca AL işlemlerini değerlendirir; SAT sinyalleri short işlem olarak modellenmez. Sonuçlar gerçek işlem performansı veya gelecek başarı olasılığı değildir.
              </p>

              <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
                {analysis.signals.length === 0 && (
                  <p className="py-4 text-center text-xs text-slate-400">
                    Bu aralıkta sinyal tetiklenmedi. Stratejiyi "Agresif" yapmayı deneyebilirsiniz.
                  </p>
                )}

                {[...analysis.signals].reverse().map((sig) => {
                  const isSelected = focusSignalTime === sig.time;
                  return (
                    <button
                      key={sig.id}
                      onClick={() => setFocusSignalTime(sig.time)}
                      className={`w-full text-left rounded-xl border p-2.5 transition-all ${
                        isSelected
                          ? 'border-amber-400/60 bg-amber-400/10'
                          : 'border-slate-800/80 bg-slate-950/60 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`rounded px-2 py-0.5 text-[11px] font-bold ${
                            sig.type === 'BUY'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-rose-500/20 text-rose-300'
                          }`}
                        >
                          {sig.type === 'BUY'
                            ? sig.strength === 'STRONG'
                              ? 'GÜÇLÜ AL'
                              : 'AL'
                            : sig.strength === 'STRONG'
                            ? 'GÜÇLÜ SAT'
                            : 'SAT'}
                        </span>
                        <span className="font-mono text-xs font-semibold text-white tabular-nums">
                          ${formatPrice(sig.price)}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-slate-300 line-clamp-1">
                        {sig.reasons.join(' • ')}
                      </p>
                      <div className="mt-1 flex items-center justify-between text-[10px] text-slate-500">
                        <span>{formatTimestamp(sig.time)}</span>
                        <span>Skor: {sig.score}</span>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-start gap-2 rounded-lg border border-slate-800/60 bg-slate-950/40 p-2.5 text-[11px] text-slate-400">
                <ShieldAlert size={14} className="text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Geçmiş sinyallerin üzerine tıklayarak grafikte o muma odaklanabilirsiniz. Yatırım
                  tavsiyesi değildir.
                </span>
              </div>
            </div>
          </aside>
        )}
      </div>
    </main>
  );
}
