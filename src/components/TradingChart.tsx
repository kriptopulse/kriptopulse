import { useEffect, useRef, useState } from 'react';
import {
  ColorType,
  CrosshairMode,
  LineStyle,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type LogicalRange,
  type SeriesMarker,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { Candle, CoinAnalysis, SignalEvent, UserPriceNote } from '../types/crypto';
import type { CloudHistoryItem } from '../services/workerApi';
import { formatPrice } from '../utils/format';

export type SubIndicatorMode = 'RSI' | 'MACD' | 'NONE';

export interface ChartOverlayToggles {
  signals: boolean;
  cloudSignals: boolean;
  ema: boolean;
  superTrend: boolean;
  vwap: boolean;
  bollinger: boolean;
  trendLines: boolean;
  supportResistance: boolean;
  fibonacci: boolean;
  riskBox: boolean;
  userNotes: boolean;
}

interface TradingChartProps {
  candles: Candle[];
  analysis: CoinAnalysis;
  overlays: ChartOverlayToggles;
  subIndicator: SubIndicatorMode;
  focusSignalTime?: number | null;
  userNotes?: UserPriceNote[];
  cloudSignals?: CloudHistoryItem[];
  pickPriceMode?: boolean;
  onPickPrice?: (price: number) => void;
}

interface HoverSnapshot {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  ema20: number | null;
  ema50: number | null;
  rsi: number | null;
  superTrend: number | null;
  vwap: number | null;
  signal: SignalEvent | null;
}

function toUtc(sec: number): UTCTimestamp {
  return sec as UTCTimestamp;
}

export function TradingChart({
  candles,
  analysis,
  overlays,
  subIndicator,
  focusSignalTime,
  userNotes = [],
  cloudSignals = [],
  pickPriceMode = false,
  onPickPrice,
}: TradingChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick', Time> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram', Time> | null>(null);
  const markersApiRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const overlaySeriesRef = useRef<ISeriesApi<SeriesType, Time>[]>([]);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const savedLogicalRangeRef = useRef<LogicalRange | null>(null);
  const prevDatasetKeyRef = useRef<string>('');

  const [hoverInfo, setHoverInfo] = useState<HoverSnapshot | null>(null);

  const dataIndexRef = useRef<Map<number, number>>(new Map());
  const latestAnalysisRef = useRef<CoinAnalysis>(analysis);
  const latestCandlesRef = useRef<Candle[]>(candles);
  const pickPriceModeRef = useRef(pickPriceMode);
  const onPickPriceRef = useRef(onPickPrice);
  latestAnalysisRef.current = analysis;
  latestCandlesRef.current = candles;
  pickPriceModeRef.current = pickPriceMode;
  onPickPriceRef.current = onPickPrice;

  useEffect(() => {
    const map = new Map<number, number>();
    candles.forEach((c, idx) => map.set(c.time, idx));
    dataIndexRef.current = map;

    if (candles.length > 0) {
      // Default to confirmed closed bar so header RSI matches indicator breakdown card
      const defaultIdx = candles.length >= 2 ? candles.length - 2 : candles.length - 1;
      const bar = candles[defaultIdx];
      const sig = analysis.signals.find((s) => s.time === bar.time) ?? null;
      setHoverInfo({
        time: bar.time,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
        ema20: analysis.series.ema20[defaultIdx] ?? null,
        ema50: analysis.series.ema50[defaultIdx] ?? null,
        rsi: analysis.series.rsi[defaultIdx] ?? null,
        superTrend: analysis.series.superTrend[defaultIdx] ?? null,
        vwap: analysis.series.vwap[defaultIdx] ?? null,
        signal: sig,
      });
    }
  }, [candles, analysis]);

  const datasetKey = `${analysis.symbol}-${analysis.timeframe}-${candles.length > 0 ? candles[0].time : 0}`;

  // Effect 1: Build core chart instance + candlesticks + volume + subIndicator pane
  useEffect(() => {
    const el = containerRef.current;
    const currentCandles = latestCandlesRef.current;
    const currentAnalysis = latestAnalysisRef.current;
    if (!el || currentCandles.length === 0) return;

    const isSameDataset = prevDatasetKeyRef.current === datasetKey;
    prevDatasetKeyRef.current = datasetKey;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#0b111e' },
        textColor: '#94a3b8',
        fontFamily: "'Inter', sans-serif",
      },
      grid: {
        vertLines: { color: '#131d31' },
        horzLines: { color: '#131d31' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#475569', labelBackgroundColor: '#1e293b' },
        horzLine: { color: '#475569', labelBackgroundColor: '#1e293b' },
      },
      rightPriceScale: {
        borderColor: '#1e293b',
        scaleMargins: { top: 0.08, bottom: 0.2 },
      },
      timeScale: {
        borderColor: '#1e293b',
        timeVisible: true,
        secondsVisible: false,
      },
      width: el.clientWidth,
      height: subIndicator === 'NONE' ? 480 : 580,
    });

    chartRef.current = chart;

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#10b981',
      downColor: '#f43f5e',
      borderUpColor: '#10b981',
      borderDownColor: '#f43f5e',
      wickUpColor: '#10b981',
      wickDownColor: '#f43f5e',
      priceFormat: {
        type: 'price',
        precision: currentCandles[currentCandles.length - 1].close < 1 ? 5 : 2,
        minMove: currentCandles[currentCandles.length - 1].close < 1 ? 0.00001 : 0.01,
      },
    });
    candleSeriesRef.current = candleSeries;

    candleSeries.setData(
      currentCandles.map((c) => ({
        time: toUtc(c.time),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
    });
    volumeSeriesRef.current = volumeSeries;
    chart.priceScale('volume').applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });
    volumeSeries.setData(
      currentCandles.map((c) => ({
        time: toUtc(c.time),
        value: c.volume,
        color: c.close >= c.open ? 'rgba(16, 185, 129, 0.25)' : 'rgba(244, 63, 94, 0.25)',
      }))
    );

    markersApiRef.current = createSeriesMarkers(candleSeries, []);

    // Sub-Indicator Pane (Pane 1)
    if (subIndicator === 'RSI') {
      const rsiSeries = chart.addSeries(
        LineSeries,
        {
          color: '#a78bfa',
          lineWidth: 2,
          title: 'RSI (14)',
          priceLineVisible: false,
        },
        1
      );
      rsiSeries.setData(
        currentCandles
          .map((c, idx) =>
            currentAnalysis.series.rsi[idx] !== null
              ? { time: toUtc(c.time), value: currentAnalysis.series.rsi[idx] as number }
              : null
          )
          .filter((p): p is { time: UTCTimestamp; value: number } => p !== null)
      );

      rsiSeries.createPriceLine({
        price: 70,
        color: 'rgba(244, 63, 94, 0.5)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: '70',
      });
      rsiSeries.createPriceLine({
        price: 30,
        color: 'rgba(16, 185, 129, 0.5)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: '30',
      });

      const panes = chart.panes();
      if (panes.length >= 2) {
        panes[0].setStretchFactor(0.74);
        panes[1].setStretchFactor(0.26);
      }
    } else if (subIndicator === 'MACD') {
      const histSeries = chart.addSeries(
        HistogramSeries,
        {
          title: 'MACD Hist',
          priceLineVisible: false,
          lastValueVisible: false,
        },
        1
      );
      histSeries.setData(
        currentCandles
          .map((c, idx) => {
            const h = currentAnalysis.series.macdHistogram[idx];
            if (h === null) return null;
            return {
              time: toUtc(c.time),
              value: h,
              color: h >= 0 ? 'rgba(16, 185, 129, 0.65)' : 'rgba(244, 63, 94, 0.65)',
            };
          })
          .filter((p): p is { time: UTCTimestamp; value: number; color: string } => p !== null)
      );

      const macdLineSeries = chart.addSeries(
        LineSeries,
        { color: '#38bdf8', lineWidth: 2, title: 'MACD', priceLineVisible: false },
        1
      );
      macdLineSeries.setData(
        currentCandles
          .map((c, idx) =>
            currentAnalysis.series.macdLine[idx] !== null
              ? { time: toUtc(c.time), value: currentAnalysis.series.macdLine[idx] as number }
              : null
          )
          .filter((p): p is { time: UTCTimestamp; value: number } => p !== null)
      );

      const sigLineSeries = chart.addSeries(
        LineSeries,
        { color: '#f59e0b', lineWidth: 1, title: 'Sinyal', priceLineVisible: false },
        1
      );
      sigLineSeries.setData(
        currentCandles
          .map((c, idx) =>
            currentAnalysis.series.macdSignal[idx] !== null
              ? { time: toUtc(c.time), value: currentAnalysis.series.macdSignal[idx] as number }
              : null
          )
          .filter((p): p is { time: UTCTimestamp; value: number } => p !== null)
      );

      const panes = chart.panes();
      if (panes.length >= 2) {
        panes[0].setStretchFactor(0.74);
        panes[1].setStretchFactor(0.26);
      }
    }

    // Restore zoom/scroll range if switching subIndicator on same dataset
    if (isSameDataset && savedLogicalRangeRef.current) {
      chart.timeScale().setVisibleLogicalRange(savedLogicalRangeRef.current);
    } else if (currentCandles.length > 120) {
      chart.timeScale().setVisibleLogicalRange({
        from: currentCandles.length - 120,
        to: currentCandles.length + 5,
      });
    } else {
      chart.timeScale().fitContent();
    }

    chart.subscribeCrosshairMove((param) => {
      if (!param.time) return;
      const tSec = Number(param.time);
      const idx = dataIndexRef.current.get(tSec);
      if (idx === undefined) return;
      const c = latestCandlesRef.current[idx];
      const a = latestAnalysisRef.current;
      if (!c) return;
      const sig = a.signals.find((s) => s.time === c.time) ?? null;
      setHoverInfo({
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        ema20: a.series.ema20[idx] ?? null,
        ema50: a.series.ema50[idx] ?? null,
        rsi: a.series.rsi[idx] ?? null,
        superTrend: a.series.superTrend[idx] ?? null,
        vwap: a.series.vwap[idx] ?? null,
        signal: sig,
      });
    });

    chart.subscribeClick((param) => {
      if (!pickPriceModeRef.current || !onPickPriceRef.current || !param.point) return;
      const rawPrice = candleSeries.coordinateToPrice(param.point.y);
      if (rawPrice === null || !Number.isFinite(rawPrice) || rawPrice <= 0) return;
      const decimals = rawPrice < 1 ? 5 : rawPrice < 100 ? 4 : 2;
      onPickPriceRef.current(Number(rawPrice.toFixed(decimals)));
    });

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        chart.applyOptions({ width: entry.contentRect.width });
      }
    });
    observer.observe(el);

    return () => {
      savedLogicalRangeRef.current = chart.timeScale().getVisibleLogicalRange();
      observer.disconnect();
      overlaySeriesRef.current = [];
      priceLinesRef.current = [];
      markersApiRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      chart.remove();
      chartRef.current = null;
    };
  }, [datasetKey, subIndicator]);

  // Effect 2: Dynamically manage overlays, markers & price lines WITHOUT resetting chart/zoom
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const markersApi = markersApiRef.current;
    if (!chart || !candleSeries || !markersApi || candles.length === 0) return;

    // Clear previous overlay series & price lines cleanly
    for (const s of overlaySeriesRef.current) {
      try {
        chart.removeSeries(s);
      } catch {
        // Ignore if already removed
      }
    }
    overlaySeriesRef.current = [];

    for (const pl of priceLinesRef.current) {
      try {
        candleSeries.removePriceLine(pl);
      } catch {
        // Ignore
      }
    }
    priceLinesRef.current = [];

    // 1. EMA 20 / 50 / 200
    if (overlays.ema) {
      const addEmaLine = (
        values: (number | null)[],
        color: string,
        title: string,
        lineWidth: 1 | 2 = 2
      ) => {
        const line = chart.addSeries(LineSeries, {
          color,
          lineWidth,
          title,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        const pts = candles
          .map((c, idx) =>
            values[idx] !== null ? { time: toUtc(c.time), value: values[idx] as number } : null
          )
          .filter((p): p is { time: UTCTimestamp; value: number } => p !== null);
        line.setData(pts);
        overlaySeriesRef.current.push(line);
      };

      addEmaLine(analysis.series.ema20, '#38bdf8', 'EMA 20', 2);
      addEmaLine(analysis.series.ema50, '#f59e0b', 'EMA 50', 2);
      addEmaLine(analysis.series.ema200, '#c084fc', 'EMA 200', 1);
    }

    // 2. SuperTrend (per-point color switching emerald / rose)
    if (overlays.superTrend) {
      const stSeries = chart.addSeries(LineSeries, {
        lineWidth: 2,
        title: 'SuperTrend',
        priceLineVisible: false,
        lastValueVisible: false,
      });
      const pts = candles
        .map((c, idx) => {
          const val = analysis.series.superTrend[idx];
          const dir = analysis.series.superTrendDirection[idx];
          if (val === null || dir === null) return null;
          return {
            time: toUtc(c.time),
            value: val,
            color: dir === 1 ? '#22c55e' : '#f43f5e',
          };
        })
        .filter((p): p is { time: UTCTimestamp; value: number; color: string } => p !== null);
      stSeries.setData(pts);
      overlaySeriesRef.current.push(stSeries);
    }

    // 3. Rolling VWAP
    if (overlays.vwap) {
      const vwapSeries = chart.addSeries(LineSeries, {
        color: '#e879f9',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        title: 'VWAP',
        priceLineVisible: false,
        lastValueVisible: false,
      });
      const pts = candles
        .map((c, idx) =>
          analysis.series.vwap[idx] !== null
            ? { time: toUtc(c.time), value: analysis.series.vwap[idx] as number }
            : null
        )
        .filter((p): p is { time: UTCTimestamp; value: number } => p !== null);
      vwapSeries.setData(pts);
      overlaySeriesRef.current.push(vwapSeries);
    }

    // 4. Bollinger Bands
    if (overlays.bollinger) {
      const addBbLine = (values: (number | null)[], color: string, style: LineStyle) => {
        const line = chart.addSeries(LineSeries, {
          color,
          lineWidth: 1,
          lineStyle: style,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        const pts = candles
          .map((c, idx) =>
            values[idx] !== null ? { time: toUtc(c.time), value: values[idx] as number } : null
          )
          .filter((p): p is { time: UTCTimestamp; value: number } => p !== null);
        line.setData(pts);
        overlaySeriesRef.current.push(line);
      };
      addBbLine(analysis.series.bbUpper, 'rgba(148, 163, 184, 0.65)', LineStyle.Dashed);
      addBbLine(analysis.series.bbMiddle, 'rgba(148, 163, 184, 0.35)', LineStyle.Dotted);
      addBbLine(analysis.series.bbLower, 'rgba(148, 163, 184, 0.65)', LineStyle.Dashed);
    }

    // 5. Trend Lines
    if (overlays.trendLines) {
      for (const seg of analysis.trendLines) {
        if (seg.startTime >= seg.endTime) continue;
        const color =
          seg.kind === 'RESISTANCE_TREND'
            ? '#fb7185'
            : seg.kind === 'SUPPORT_TREND'
            ? '#34d399'
            : '#facc15';
        const line = chart.addSeries(LineSeries, {
          color,
          lineWidth: seg.kind === 'REGRESSION_MID' ? 2 : 1,
          lineStyle: seg.kind === 'REGRESSION_MID' ? LineStyle.Solid : LineStyle.LargeDashed,
          title: seg.label,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        line.setData([
          { time: toUtc(seg.startTime), value: seg.startValue },
          { time: toUtc(seg.endTime), value: seg.endValue },
        ]);
        overlaySeriesRef.current.push(line);
      }
    }

    // 6. Support & Resistance Horizontal Lines (show axis label only for primary nearest support & resistance)
    if (overlays.supportResistance) {
      let primarySupportShown = false;
      let primaryResistanceShown = false;
      for (const lvl of analysis.levels) {
        const showAxisLabel =
          lvl.type === 'SUPPORT'
            ? !primarySupportShown && (primarySupportShown = true)
            : !primaryResistanceShown && (primaryResistanceShown = true);

        const pl = candleSeries.createPriceLine({
          price: lvl.price,
          color: lvl.type === 'SUPPORT' ? 'rgba(52, 211, 153, 0.7)' : 'rgba(251, 113, 133, 0.7)',
          lineWidth: showAxisLabel ? 1 : 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: showAxisLabel,
          title: lvl.type === 'SUPPORT' ? 'Destek' : 'Direnç',
        });
        priceLinesRef.current.push(pl);
      }
    }

    // 7. Auto Fibonacci Retracement Levels (hide axis labels to keep right price scale readable)
    if (overlays.fibonacci) {
      for (const fib of analysis.fibonacciLevels) {
        const pl = candleSeries.createPriceLine({
          price: fib.price,
          color: fib.ratio === 0.618 || fib.ratio === 0.5 ? 'rgba(250, 204, 21, 0.75)' : 'rgba(148, 163, 184, 0.45)',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: false,
          title: fib.label,
        });
        priceLinesRef.current.push(pl);
      }
    }

    // 8. ATR Risk / Reward Lines (SL, TP1, TP2)
    if (overlays.riskBox && analysis.riskLevels) {
      const rl = analysis.riskLevels;
      priceLinesRef.current.push(
        candleSeries.createPriceLine({
          price: rl.stopLoss,
          color: 'rgba(244, 63, 94, 0.85)',
          lineWidth: 1,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: 'ATR SL',
        }),
        candleSeries.createPriceLine({
          price: rl.takeProfit1,
          color: 'rgba(52, 211, 153, 0.85)',
          lineWidth: 1,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: 'Hedef 1',
        }),
        candleSeries.createPriceLine({
          price: rl.takeProfit2,
          color: 'rgba(16, 185, 129, 0.85)',
          lineWidth: 1,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: 'Hedef 2',
        })
      );
    }

    // 9. Personal User Price Notes / Horizontal Drawings
    if (overlays.userNotes && userNotes.length > 0) {
      for (const note of userNotes) {
        const color =
          note.kind === 'SUPPORT'
            ? '#34d399'
            : note.kind === 'RESISTANCE'
            ? '#fb7185'
            : note.kind === 'ALERT'
            ? '#fbbf24'
            : '#38bdf8';
        priceLinesRef.current.push(
          candleSeries.createPriceLine({
            price: note.price,
            color,
            lineWidth: 2,
            lineStyle: LineStyle.Solid,
            axisLabelVisible: true,
            title: `📌 ${note.label}`,
          })
        );
      }
    }

    // 10. Buy / Sell Signal Markers (Local Binance + Official D1 Paper Trading markers)
    const combinedMarkers: SeriesMarker<Time>[] = [];

    if (overlays.signals) {
      for (const sig of analysis.signals) {
        combinedMarkers.push({
          time: toUtc(sig.time),
          position: sig.type === 'BUY' ? 'belowBar' : 'aboveBar',
          color: sig.type === 'BUY' ? '#10b981' : '#f43f5e',
          shape: sig.type === 'BUY' ? 'arrowUp' : 'arrowDown',
          text:
            sig.type === 'BUY'
              ? sig.strength === 'STRONG'
                ? 'GÜÇLÜ AL'
                : 'AL'
              : sig.strength === 'STRONG'
              ? 'GÜÇLÜ SAT'
              : 'SAT',
        });
      }
    }

    if (overlays.cloudSignals && cloudSignals.length > 0 && candles.length > 0) {
      const minTime = candles[0].time;
      for (const cs of cloudSignals) {
        if (cs.created_at < minTime) continue;
        // Snap created_at to nearest candle <= created_at
        let matchedTime = candles[0].time;
        for (let k = candles.length - 1; k >= 0; k--) {
          if (candles[k].time <= cs.created_at) {
            matchedTime = candles[k].time;
            break;
          }
        }
        const isBuy = cs.action === 'BUY' || cs.action === 'STRONG_BUY';
        combinedMarkers.push({
          time: toUtc(matchedTime),
          position: isBuy ? 'belowBar' : 'aboveBar',
          color: isBuy ? '#38bdf8' : '#fb923c',
          shape: 'circle',
          text: isBuy ? 'D1 AL' : 'D1 SAT',
        });
      }
    }

    // lightweight-charts requires markers sorted ascending by time
    combinedMarkers.sort((a, b) => Number(a.time) - Number(b.time));
    markersApi.setMarkers(combinedMarkers);
  }, [datasetKey, subIndicator, overlays, analysis, candles, userNotes, cloudSignals]);

  // Effect 3: Live update latest candle & volume bar smoothly
  useEffect(() => {
    const series = candleSeriesRef.current;
    const volSeries = volumeSeriesRef.current;
    if (!series || candles.length === 0) return;
    const last = candles[candles.length - 1];
    series.update({
      time: toUtc(last.time),
      open: last.open,
      high: last.high,
      low: last.low,
      close: last.close,
    });
    volSeries?.update({
      time: toUtc(last.time),
      value: last.volume,
      color: last.close >= last.open ? 'rgba(16, 185, 129, 0.25)' : 'rgba(244, 63, 94, 0.25)',
    });
  }, [candles]);

  // Effect 4: Scroll to clicked signal on chart
  useEffect(() => {
    if (!focusSignalTime || !chartRef.current) return;
    const idx = dataIndexRef.current.get(focusSignalTime);
    if (idx === undefined) return;
    chartRef.current.timeScale().setVisibleLogicalRange({
      from: Math.max(0, idx - 35),
      to: Math.min(candles.length + 4, idx + 35),
    });
  }, [focusSignalTime, candles.length]);

  return (
    <div
      className={`relative rounded-2xl border bg-[#0b111e] overflow-hidden transition-colors ${
        pickPriceMode ? 'border-sky-400/70 cursor-crosshair' : 'border-slate-800/90'
      }`}
    >
      {hoverInfo && (
        <div className="pointer-events-none flex flex-wrap items-center gap-x-3.5 gap-y-1 border-b border-slate-800/70 bg-slate-950/70 px-4 py-2 text-xs">
          <span className="font-mono text-slate-300 tabular-nums">
            A: <strong className="text-white">{formatPrice(hoverInfo.open)}</strong>
          </span>
          <span className="font-mono text-slate-300 tabular-nums">
            Y: <strong className="text-emerald-300">{formatPrice(hoverInfo.high)}</strong>
          </span>
          <span className="font-mono text-slate-300 tabular-nums">
            D: <strong className="text-rose-300">{formatPrice(hoverInfo.low)}</strong>
          </span>
          <span className="font-mono text-slate-300 tabular-nums">
            K: <strong className="text-white">{formatPrice(hoverInfo.close)}</strong>
          </span>
          {overlays.ema && hoverInfo.ema20 !== null && (
            <span className="font-mono text-sky-400 tabular-nums">
              EMA20: {formatPrice(hoverInfo.ema20)}
            </span>
          )}
          {overlays.ema && hoverInfo.ema50 !== null && (
            <span className="font-mono text-amber-400 tabular-nums">
              EMA50: {formatPrice(hoverInfo.ema50)}
            </span>
          )}
          {overlays.superTrend && hoverInfo.superTrend !== null && (
            <span className="font-mono text-emerald-400 tabular-nums">
              ST: {formatPrice(hoverInfo.superTrend)}
            </span>
          )}
          {overlays.vwap && hoverInfo.vwap !== null && (
            <span className="font-mono text-fuchsia-400 tabular-nums">
              VWAP: {formatPrice(hoverInfo.vwap)}
            </span>
          )}
          {hoverInfo.rsi !== null && (
            <span className="font-mono text-violet-400 tabular-nums">
              RSI: {hoverInfo.rsi.toFixed(1)}
            </span>
          )}
          {hoverInfo.signal && (
            <span
              className={`rounded px-2 py-0.5 font-semibold ${
                hoverInfo.signal.type === 'BUY'
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : 'bg-rose-500/20 text-rose-300'
              }`}
            >
              {hoverInfo.signal.type === 'BUY' ? 'AL SİNYALİ' : 'SAT SİNYALİ'}:{' '}
              {hoverInfo.signal.reasons[0]}
            </span>
          )}
        </div>
      )}

      <div ref={containerRef} className="w-full" />
    </div>
  );
}
