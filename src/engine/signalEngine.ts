import type {
  AnalysisContext,
  BacktestSummary,
  BtcMarketContext,
  Candle,
  CoinAnalysis,
  FormingSignal,
  HigherTimeframeContext,
  IndicatorStatus,
  MarketRegime,
  RiskLevels,
  SignalAction,
  SignalEvent,
  StrategyMode,
  Timeframe,
  TrendDirection,
} from '../types/crypto';
import {
  calculateADX,
  calculateADXSeries,
  calculateATR,
  calculateBollingerBands,
  calculateEMA,
  calculateFibonacciLevels,
  calculateMACD,
  calculateOBV,
  calculateRollingVWAP,
  calculateRSI,
  calculateSMA,
  calculateSuperTrend,
  detectBollingerSqueeze,
  detectDivergenceAtBar,
  detectSupportResistance,
  detectTrendLines,
} from './indicators';

interface ThresholdConfig {
  buy: number;
  strongBuy: number;
  sell: number;
  strongSell: number;
  cooldown: number;
}

const THRESHOLDS: Record<StrategyMode, ThresholdConfig> = {
  aggressive: { buy: 66, strongBuy: 77, sell: 34, strongSell: 23, cooldown: 5 },
  balanced: { buy: 71, strongBuy: 81, sell: 29, strongSell: 19, cooldown: 7 },
  conservative: { buy: 76, strongBuy: 85, sell: 24, strongSell: 15, cooldown: 10 },
};

function clampScore(val: number): number {
  return Math.max(0, Math.min(100, Math.round(val)));
}

function classifyScore(score: number, cfg: ThresholdConfig): SignalAction {
  if (score >= cfg.strongBuy) return 'STRONG_BUY';
  if (score >= cfg.buy) return 'BUY';
  if (score <= cfg.strongSell) return 'STRONG_SELL';
  if (score <= cfg.sell) return 'SELL';
  return 'NEUTRAL';
}

interface BarSeriesBundle {
  candles: Candle[];
  closes: number[];
  ema20: (number | null)[];
  ema50: (number | null)[];
  ema200: (number | null)[];
  rsi: (number | null)[];
  macdHist: (number | null)[];
  bbUpper: (number | null)[];
  bbLower: (number | null)[];
  avgVol20: (number | null)[];
  adxSeries: (number | null)[];
  superTrendDir: (1 | -1 | null)[];
  vwap: (number | null)[];
  obv: number[];
}

function evaluateBar(
  i: number,
  bundle: BarSeriesBundle
): {
  score: number;
  buyReasons: string[];
  sellReasons: string[];
  hasBuyTrigger: boolean;
  hasSellTrigger: boolean;
  lowVolume: boolean;
} {
  let score = 50;
  const buyReasons: string[] = [];
  const sellReasons: string[] = [];
  let hasBuyTrigger = false;
  let hasSellTrigger = false;

  const {
    candles,
    closes,
    ema20,
    ema50,
    ema200,
    rsi,
    macdHist,
    bbUpper,
    bbLower,
    avgVol20,
    adxSeries,
    superTrendDir,
    vwap,
    obv,
  } = bundle;

  const price = closes[i];
  const e20 = ema20[i];
  const e50 = ema50[i];
  const prevE20 = i > 0 ? ema20[i - 1] : null;
  const prevE50 = i > 0 ? ema50[i - 1] : null;
  const e200 = ema200[i];
  const r = rsi[i];
  const prevR = i > 0 ? rsi[i - 1] : null;
  const hist = macdHist[i];
  const prevHist = i > 0 ? macdHist[i - 1] : null;
  const upper = bbUpper[i];
  const lower = bbLower[i];
  const volAvg = avgVol20[i];
  const candle = candles[i];
  const adx = adxSeries[i] ?? 20;
  const isTrending = adx >= 26;
  const isRanging = adx < 18;

  // 1. EMA Trend & Crossovers (Stronger in trending markets, dampened in ranging chop)
  const emaWeightMult = isTrending ? 1.25 : isRanging ? 0.65 : 1.0;
  if (e20 !== null && e50 !== null) {
    if (prevE20 !== null && prevE50 !== null) {
      if (prevE20 <= prevE50 && e20 > e50) {
        score += Math.round(14 * emaWeightMult);
        hasBuyTrigger = true;
        buyReasons.push('EMA20 / EMA50 Altın Kesişim');
      } else if (prevE20 >= prevE50 && e20 < e50) {
        score -= Math.round(14 * emaWeightMult);
        hasSellTrigger = true;
        sellReasons.push('EMA20 / EMA50 Ölüm Kesişimi');
      }
    }

    if (e20 > e50 && price > e20) {
      score += Math.round(7 * emaWeightMult);
      buyReasons.push('Fiyat EMA20 & EMA50 üzerinde');
    } else if (e20 < e50 && price < e20) {
      score -= Math.round(7 * emaWeightMult);
      sellReasons.push('Fiyat EMA20 & EMA50 altında');
    }
  }

  if (e200 !== null) {
    if (price > e200) score += 4;
    else score -= 4;
  }

  // 2. SuperTrend (ATR trend confirmation)
  const stDir = superTrendDir[i];
  const prevStDir = i > 0 ? superTrendDir[i - 1] : null;
  if (stDir !== null) {
    if (prevStDir !== null && prevStDir === -1 && stDir === 1) {
      score += 13;
      hasBuyTrigger = true;
      buyReasons.push('SuperTrend Yükselişe Döndü');
    } else if (prevStDir !== null && prevStDir === 1 && stDir === -1) {
      score -= 13;
      hasSellTrigger = true;
      sellReasons.push('SuperTrend Düşüşe Döndü');
    } else if (stDir === 1) {
      score += 3;
    } else {
      score -= 3;
    }
  }

  // 3. RSI Momentum (Regime-aware: soften counter-trend overbought/oversold penalties in strong trends)
  const rsiWeightMult = isRanging ? 1.2 : 1.0;
  const inStrongUptrend = isTrending && e20 !== null && e50 !== null && e20 > e50;
  const inStrongDowntrend = isTrending && e20 !== null && e50 !== null && e20 < e50;

  if (r !== null) {
    if (r <= 28) {
      const pts = inStrongDowntrend ? 9 : Math.round(16 * rsiWeightMult);
      score += pts;
      hasBuyTrigger = true;
      buyReasons.push(`RSI aşırı satım (${r.toFixed(1)})`);
    } else if (r <= 36) {
      score += inStrongDowntrend ? 4 : Math.round(8 * rsiWeightMult);
      buyReasons.push(`RSI düşük bölge (${r.toFixed(1)})`);
    } else if (r >= 76 || (r >= 71 && !inStrongUptrend)) {
      const pts = inStrongUptrend ? 8 : Math.round(16 * rsiWeightMult);
      score -= pts;
      hasSellTrigger = true;
      sellReasons.push(`RSI aşırı alım (${r.toFixed(1)})`);
    } else if (r >= 64 && !inStrongUptrend) {
      score -= Math.round(8 * rsiWeightMult);
      sellReasons.push(`RSI yüksek bölge (${r.toFixed(1)})`);
    }

    if (prevR !== null) {
      if (prevR < 36 && r > prevR + 1.8) {
        score += 9;
        hasBuyTrigger = true;
        buyReasons.push('RSI dipten yukarı dönüş');
      } else if (prevR > 64 && r < prevR - 1.8) {
        score -= 9;
        hasSellTrigger = true;
        sellReasons.push('RSI zirveden aşağı dönüş');
      }
    }
  }

  // 4. RSI / MACD Divergence
  const div = detectDivergenceAtBar(i, candles, rsi, macdHist);
  if (div.bullish) {
    score += 14;
    hasBuyTrigger = true;
    buyReasons.push('Pozitif RSI/MACD Uyumsuzluğu');
  }
  if (div.bearish) {
    score -= 14;
    hasSellTrigger = true;
    sellReasons.push('Negatif RSI/MACD Uyumsuzluğu');
  }

  // 5. MACD Crossover & Momentum
  if (hist !== null && prevHist !== null) {
    if (prevHist <= 0 && hist > 0) {
      score += 16;
      hasBuyTrigger = true;
      buyReasons.push('MACD pozitif kesişim');
    } else if (prevHist >= 0 && hist < 0) {
      score -= 16;
      hasSellTrigger = true;
      sellReasons.push('MACD negatif kesişim');
    } else if (hist > 0 && hist > prevHist) {
      score += 3;
    } else if (hist < 0 && hist < prevHist) {
      score -= 3;
    }
  }

  // 6. Bollinger Bands (stronger in ranging markets)
  const bbMult = isRanging ? 1.25 : isTrending ? 0.7 : 1.0;
  if (lower !== null && upper !== null) {
    if (price <= lower * 1.003) {
      score += Math.round(11 * bbMult);
      hasBuyTrigger = true;
      buyReasons.push('Bollinger alt bandına temas');
    } else if (price >= upper * 0.997) {
      score -= Math.round(11 * bbMult);
      hasSellTrigger = true;
      sellReasons.push('Bollinger üst bandına temas');
    }
  }

  // 7. Rolling VWAP & OBV Slope
  const v = vwap[i];
  if (v !== null) {
    if (price > v * 1.002) score += 3;
    else if (price < v * 0.998) score -= 3;
  }

  if (i >= 5) {
    const obvSlope = obv[i] - obv[i - 5];
    if (obvSlope > 0 && candle.close > candles[i - 5].close) score += 3;
    else if (obvSlope < 0 && candle.close < candles[i - 5].close) score -= 3;
  }

  // 8. Volume & Taker Buy/Sell Order Flow Confirmation
  const takerVol = candle.takerBuyVolume ?? 0;
  const takerRatio = candle.volume > 0 && takerVol > 0 ? takerVol / candle.volume : null;
  if (volAvg !== null && volAvg > 0 && candle.volume > volAvg * 1.3) {
    if (candle.close > candle.open) {
      score += 6;
      buyReasons.push('Yüksek hacimli yükseliş mumu');
    } else if (candle.close < candle.open) {
      score -= 6;
      sellReasons.push('Yüksek hacimli düşüş mumu');
    }
  }

  if (takerRatio !== null && volAvg !== null && candle.volume >= volAvg * 0.9) {
    if (takerRatio >= 0.58) {
      score += 6;
      buyReasons.push(`Güçlü Taker Alım Baskısı (%${Math.round(takerRatio * 100)})`);
    } else if (takerRatio <= 0.42) {
      score -= 6;
      sellReasons.push(`Güçlü Taker Satış Baskısı (%${Math.round((1 - takerRatio) * 100)})`);
    }
  }

  const lowVolume = volAvg !== null && volAvg > 0 && candle.volume < volAvg * 0.65;

  return {
    score: clampScore(score),
    buyReasons,
    sellReasons,
    hasBuyTrigger,
    hasSellTrigger,
    lowVolume,
  };
}

function computeBacktest(
  candles: Candle[],
  signals: SignalEvent[],
  atrSeries: (number | null)[],
  feePercent = 0.2
): BacktestSummary {
  const buyCount = signals.filter((s) => s.type === 'BUY').length;
  const sellCount = signals.filter((s) => s.type === 'SELL').length;

  const candleIndexByTime = new Map<number, number>();
  candles.forEach((c, idx) => candleIndexByTime.set(c.time, idx));

  const signalsByTime = new Map<number, SignalEvent>();
  signals.forEach((s) => signalsByTime.set(s.time, s));

  let wins = 0;
  let completedTrades = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let netReturnSum = 0;
  let equity = 100;
  let peakEquity = 100;
  let maxDrawdown = 0;
  let slHits = 0;
  let tpHits = 0;
  let signalExits = 0;

  let i = 0;
  while (i < candles.length - 1) {
    const sig = signalsByTime.get(candles[i].time);
    if (!sig || sig.type !== 'BUY') {
      i += 1;
      continue;
    }

    const entryPrice = candles[i].close;
    const atr = atrSeries[i] ?? entryPrice * 0.02;
    const stopLoss = Math.max(0, entryPrice - atr * 2.2);
    const takeProfit = entryPrice + atr * 2.5;

    let exitPrice = candles[candles.length - 1].close;
    let exitBar = candles.length - 1;
    let exitReason: 'SL' | 'TP' | 'SIGNAL' | 'EOD' = 'EOD';

    for (let j = i + 1; j < candles.length; j++) {
      const bar = candles[j];
      if (bar.low <= stopLoss) {
        exitPrice = stopLoss;
        exitBar = j;
        exitReason = 'SL';
        break;
      }
      if (bar.high >= takeProfit) {
        exitPrice = takeProfit;
        exitBar = j;
        exitReason = 'TP';
        break;
      }
      const nextSig = signalsByTime.get(bar.time);
      if (nextSig && nextSig.type === 'SELL') {
        exitPrice = bar.close;
        exitBar = j;
        exitReason = 'SIGNAL';
        break;
      }
    }

    const rawPct = ((exitPrice - entryPrice) / entryPrice) * 100;
    const netPct = rawPct - feePercent;
    netReturnSum += netPct;

    if (netPct > 0) {
      wins += 1;
      grossProfit += netPct;
    } else {
      grossLoss += Math.abs(netPct);
    }

    if (exitReason === 'SL') slHits += 1;
    else if (exitReason === 'TP') tpHits += 1;
    else if (exitReason === 'SIGNAL') signalExits += 1;

    equity *= 1 + netPct / 100;
    if (equity > peakEquity) peakEquity = equity;
    const dd = ((peakEquity - equity) / peakEquity) * 100;
    if (dd > maxDrawdown) maxDrawdown = dd;

    completedTrades += 1;
    i = exitBar + 1;
  }

  const profitFactor =
    grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99 : 0;

  return {
    totalSignals: signals.length,
    buyCount,
    sellCount,
    completedTrades,
    winRate: completedTrades > 0 ? Math.round((wins / completedTrades) * 100) : 0,
    avgReturnPercent:
      completedTrades > 0 ? Number((netReturnSum / completedTrades).toFixed(2)) : 0,
    netReturnPercent: Number((equity - 100).toFixed(2)),
    maxDrawdownPercent: Number(maxDrawdown.toFixed(2)),
    profitFactor,
    slHits,
    tpHits,
    signalExits,
    feePercent,
  };
}

export function extractHigherTimeframeContext(
  candles: Candle[],
  timeframe: Timeframe
): HigherTimeframeContext | null {
  if (candles.length < 55) return null;
  const closes = candles.map((c) => c.close);
  const ema20 = calculateEMA(closes, 20);
  const ema50 = calculateEMA(closes, 50);
  const rsi = calculateRSI(closes, 14);
  const adx = calculateADX(candles, 14);
  const idx = candles.length - 2; // closed candle
  const c = closes[idx];
  const e20 = ema20[idx];
  const e50 = ema50[idx];
  const r = rsi[idx];

  let trend: TrendDirection = 'SIDEWAYS';
  let score = 50;
  if (e20 !== null && e50 !== null) {
    const spreadPct = Math.abs(e20 - e50) / Math.max(1e-9, c);
    if (e20 > e50 && c >= e50 && (adx >= 18 || spreadPct > 0.005)) {
      trend = 'UPTREND';
      score += 18;
    } else if (e20 < e50 && c <= e50 && (adx >= 18 || spreadPct > 0.005)) {
      trend = 'DOWNTREND';
      score -= 18;
    }
  }
  if (r !== null) {
    if (r > 55) score += 7;
    else if (r < 45) score -= 7;
  }

  return {
    timeframe,
    trend,
    score: clampScore(score),
    adx: Math.round(adx),
  };
}

export function extractBtcContext(btcCandles: Candle[]): BtcMarketContext | null {
  if (btcCandles.length < 55) return null;
  const closes = btcCandles.map((c) => c.close);
  const ema20 = calculateEMA(closes, 20);
  const ema50 = calculateEMA(closes, 50);
  const adx = calculateADX(btcCandles, 14);
  const lastIdx = btcCandles.length - 1;
  const refIdx = Math.max(0, lastIdx - 4);
  const recentChangePercent =
    ((closes[lastIdx] - closes[refIdx]) / Math.max(1e-9, closes[refIdx])) * 100;

  const e20 = ema20[lastIdx];
  const e50 = ema50[lastIdx];
  let trend: TrendDirection = 'SIDEWAYS';
  if (e20 !== null && e50 !== null) {
    if (e20 > e50 && closes[lastIdx] >= e50) trend = 'UPTREND';
    else if (e20 < e50 && closes[lastIdx] <= e50) trend = 'DOWNTREND';
  }

  const isHighRiskDump =
    recentChangePercent <= -2.2 || (trend === 'DOWNTREND' && adx >= 26 && recentChangePercent <= -0.8);

  return {
    trend,
    adx: Math.round(adx),
    recentChangePercent: Number(recentChangePercent.toFixed(2)),
    isHighRiskDump,
  };
}

export function analyzeCandles(
  symbol: string,
  candles: Candle[],
  timeframe: Timeframe,
  strategyMode: StrategyMode = 'balanced',
  context?: AnalysisContext,
  isLastCandleClosed = false
): CoinAnalysis {
  const closes = candles.map((c) => c.close);
  const volumes = candles.map((c) => c.volume);

  const ema20 = calculateEMA(closes, 20);
  const ema50 = calculateEMA(closes, 50);
  const ema200 = calculateEMA(closes, 200);
  const rsi = calculateRSI(closes, 14);
  const macd = calculateMACD(closes, 12, 26, 9);
  const bb = calculateBollingerBands(closes, 20, 2);
  const atr = calculateATR(candles, 14);
  const adxSeries = calculateADXSeries(candles, 14);
  const avgVol20 = calculateSMA(volumes, 20);
  const superTrend = calculateSuperTrend(candles, 10, 3);
  const vwap = calculateRollingVWAP(candles, 24);
  const obv = calculateOBV(candles);

  const bundle: BarSeriesBundle = {
    candles,
    closes,
    ema20,
    ema50,
    ema200,
    rsi,
    macdHist: macd.histogram,
    bbUpper: bb.upper,
    bbLower: bb.lower,
    avgVol20,
    adxSeries,
    superTrendDir: superTrend.direction,
    vwap,
    obv,
  };

  const cfg = THRESHOLDS[strategyMode];
  const signals: SignalEvent[] = [];

  let lastSignalBar = -999;
  let lastSignalType: 'BUY' | 'SELL' | null = null;

  // Anti-repainting: finalized markers only on closed bars
  const confirmedEndIdx = isLastCandleClosed
    ? candles.length - 1
    : Math.max(0, candles.length - 2);
  const startBar = Math.min(confirmedEndIdx, 30);

  for (let i = startBar; i <= confirmedEndIdx; i++) {
    const { score, buyReasons, sellReasons, hasBuyTrigger, hasSellTrigger, lowVolume } =
      evaluateBar(i, bundle);

    // Suppress signals in dead/illiquid bars
    if (lowVolume) continue;

    let candidateType: 'BUY' | 'SELL' | null = null;
    let isStrong = false;

    if (score >= cfg.strongBuy && hasBuyTrigger) {
      candidateType = 'BUY';
      isStrong = true;
    } else if (score >= cfg.buy && hasBuyTrigger) {
      candidateType = 'BUY';
    } else if (score <= cfg.strongSell && hasSellTrigger) {
      candidateType = 'SELL';
      isStrong = true;
    } else if (score <= cfg.sell && hasSellTrigger) {
      candidateType = 'SELL';
    }

    if (!candidateType) continue;

    const barsSinceLast = i - lastSignalBar;
    const isFlip = lastSignalType !== null && lastSignalType !== candidateType;

    if (barsSinceLast < cfg.cooldown && !(isFlip && isStrong)) {
      continue;
    }
    // Prevent consecutive same-direction signal spam unless long reset passed
    if (lastSignalType === candidateType && barsSinceLast < cfg.cooldown * 3) {
      continue;
    }

    const reasons = candidateType === 'BUY' ? buyReasons : sellReasons;
    signals.push({
      id: `${symbol}-${candles[i].time}-${candidateType}`,
      time: candles[i].time,
      price: candles[i].close,
      type: candidateType,
      strength: isStrong ? 'STRONG' : 'NORMAL',
      score,
      reasons: reasons.length > 0 ? reasons : ['Çoklu indikatör uyumu'],
      rsi: rsi[i],
      macdHistogram: macd.histogram[i],
    });

    lastSignalBar = i;
    lastSignalType = candidateType;
  }

  // Confirmed current bar evaluation (closed bar) + Live forming candle check
  const evalIdx = confirmedEndIdx;
  const baseEval =
    evalIdx >= 0
      ? evaluateBar(evalIdx, bundle)
      : {
          score: 50,
          buyReasons: [],
          sellReasons: [],
          hasBuyTrigger: false,
          hasSellTrigger: false,
          lowVolume: false,
        };

  let adjustedScore = baseEval.score;
  const extraBuyReasons = [...baseEval.buyReasons];
  const extraSellReasons = [...baseEval.sellReasons];
  let hasCurrentBuyTrigger = baseEval.hasBuyTrigger;
  let hasCurrentSellTrigger = baseEval.hasSellTrigger;

  // Trendlines & Breakout detection
  const trendLines = detectTrendLines(candles);
  const breakoutLine = trendLines.find((tl) => tl.breakout);
  let breakoutAlert: string | null = null;
  if (breakoutLine?.breakout === 'BULLISH_BREAKOUT') {
    adjustedScore += 9;
    hasCurrentBuyTrigger = true;
    breakoutAlert = 'Düşen Trend Yukarı Kırılımı';
    extraBuyReasons.unshift(breakoutAlert);
  } else if (breakoutLine?.breakout === 'BEARISH_BREAKDOWN') {
    adjustedScore -= 9;
    hasCurrentSellTrigger = true;
    breakoutAlert = 'Yükselen Trend Aşağı Kırılımı';
    extraSellReasons.unshift(breakoutAlert);
  }

  // Multi-Timeframe (MTF) adjustment
  const mtf = context?.higherTimeframe ?? null;
  if (mtf) {
    if (mtf.trend === 'UPTREND') {
      if (adjustedScore >= 55) {
        adjustedScore += 8;
        extraBuyReasons.push(`Üst zaman dilimi (${mtf.timeframe}) yükseliş trendi uyumlu`);
      } else if (adjustedScore <= 42) {
        adjustedScore += 6; // soften counter-trend sell
        extraSellReasons.push(`Uyarı: Üst zaman dilimi (${mtf.timeframe}) hâlâ yükselişte`);
      }
    } else if (mtf.trend === 'DOWNTREND') {
      if (adjustedScore <= 45) {
        adjustedScore -= 8;
        extraSellReasons.push(`Üst zaman dilimi (${mtf.timeframe}) düşüş trendi uyumlu`);
      } else if (adjustedScore >= 58) {
        adjustedScore -= 7; // penalize counter-trend buy
        extraBuyReasons.push(`Uyarı: Üst zaman dilimi (${mtf.timeframe}) düşüşte (Karşı Trend)`);
      }
    }
  }

  // BTC Regime Filter on Altcoins
  let btcWarning: string | null = null;
  const btcCtx = context?.btcContext ?? null;
  if (btcCtx && symbol !== 'BTCUSDT' && btcCtx.isHighRiskDump) {
    btcWarning = `BTC son 4 mumda %${btcCtx.recentChangePercent} hareketle baskı altında`;
    if (adjustedScore >= 55) {
      adjustedScore -= 7;
      extraBuyReasons.push(`BTC Baskı Uyarısı (${btcCtx.recentChangePercent}%)`);
    }
  }

  adjustedScore = clampScore(adjustedScore);
  let action = classifyScore(adjustedScore, cfg);
  if (baseEval.lowVolume) {
    action = 'NEUTRAL';
  } else if ((action === 'BUY' || action === 'STRONG_BUY') && !hasCurrentBuyTrigger) {
    action = 'NEUTRAL';
  } else if ((action === 'SELL' || action === 'STRONG_SELL') && !hasCurrentSellTrigger) {
    action = 'NEUTRAL';
  }

  // Enforce unified signal quality rule (same across Live, CoinDetail and Paper Trading):
  // 1) Require ADX >= 20 (avoid sideways chop)
  // 2) Require higher-timeframe (MTF) non-opposing trend
  const lastIdx = candles.length - 1;
  const currentAdx = adxSeries[lastIdx] ?? calculateADX(candles, 14);
  if (currentAdx < 20) {
    action = 'NEUTRAL';
  } else if (mtf) {
    if ((action === 'BUY' || action === 'STRONG_BUY') && mtf.trend === 'DOWNTREND') {
      action = 'NEUTRAL';
    } else if ((action === 'SELL' || action === 'STRONG_SELL') && mtf.trend === 'UPTREND') {
      action = 'NEUTRAL';
    }
  }

  // Check if live unclosed bar is forming a new signal
  let formingSignal: FormingSignal | null = null;
  const liveIdx = candles.length - 1;
  if (!isLastCandleClosed && liveIdx > confirmedEndIdx) {
    const liveEval = evaluateBar(liveIdx, bundle);
    let liveAction = classifyScore(liveEval.score, cfg);
    if (liveEval.lowVolume) liveAction = 'NEUTRAL';
    else if ((liveAction === 'BUY' || liveAction === 'STRONG_BUY') && !liveEval.hasBuyTrigger) {
      liveAction = 'NEUTRAL';
    } else if ((liveAction === 'SELL' || liveAction === 'STRONG_SELL') && !liveEval.hasSellTrigger) {
      liveAction = 'NEUTRAL';
    }
    if (liveAction !== 'NEUTRAL' && liveAction !== action) {
      formingSignal = {
        action: liveAction,
        score: liveEval.score,
        reasons:
          liveAction === 'BUY' || liveAction === 'STRONG_BUY'
            ? liveEval.buyReasons
            : liveEval.sellReasons,
        isConfirmed: false,
      };
    }
  }

  const confidence = Math.min(98, Math.max(20, Math.round(Math.abs(adjustedScore - 50) * 2)));

  // Trend & Market Regime Classification
  const lastClose = closes[lastIdx] ?? 0;
  const lastE20 = ema20[lastIdx];
  const lastE50 = ema50[lastIdx];
  const adx = adxSeries[lastIdx] ?? calculateADX(candles, 14);
  const regime: MarketRegime = adx >= 23 ? 'TRENDING' : 'RANGING';

  let trend: TrendDirection = 'SIDEWAYS';
  if (lastE20 !== null && lastE50 !== null) {
    const spreadPct = Math.abs(lastE20 - lastE50) / Math.max(1e-9, lastClose);
    if (lastE20 > lastE50 && lastClose >= lastE50 && (adx >= 18 || spreadPct > 0.005)) {
      trend = 'UPTREND';
    } else if (lastE20 < lastE50 && lastClose <= lastE50 && (adx >= 18 || spreadPct > 0.005)) {
      trend = 'DOWNTREND';
    }
  }

  const trendLabel =
    trend === 'UPTREND'
      ? adx >= 28
        ? 'Güçlü Yükseliş Trendi'
        : 'Yükseliş Trendi'
      : trend === 'DOWNTREND'
      ? adx >= 28
        ? 'Güçlü Düşüş Trendi'
        : 'Düşüş Trendi'
      : 'Yatay / Konsolidasyon';

  // Indicator Status Breakdown
  const lastRsi = rsi[evalIdx];
  const lastMacd = macd.macdLine[evalIdx];
  const lastMacdSig = macd.signalLine[evalIdx];
  const lastMacdHist = macd.histogram[evalIdx];
  const lastUpper = bb.upper[evalIdx];
  const lastLower = bb.lower[evalIdx];
  const lastStDir = superTrend.direction[evalIdx];
  const lastVwap = vwap[evalIdx];
  const lastCandle = candles[evalIdx] ?? candles[lastIdx];
  const lastTakerRatio =
    lastCandle && lastCandle.volume > 0 && (lastCandle.takerBuyVolume ?? 0) > 0
      ? Number((((lastCandle.takerBuyVolume ?? 0) / lastCandle.volume) * 100).toFixed(1))
      : null;

  const squeezeActive = detectBollingerSqueeze(bb.upper, bb.lower, bb.middle);

  const indicators: IndicatorStatus[] = [
    {
      name: 'RSI (14)',
      value: lastRsi !== null ? lastRsi.toFixed(1) : '-',
      signal:
        lastRsi !== null
          ? lastRsi <= 37
            ? 'BUY'
            : lastRsi >= 63
            ? 'SELL'
            : 'NEUTRAL'
          : 'NEUTRAL',
      detail:
        lastRsi === null
          ? 'Yetersiz veri'
          : lastRsi <= 30
          ? 'Aşırı satım bölgesinde (Tepki potansiyeli)'
          : lastRsi >= 70
          ? 'Aşırı alım bölgesinde (Kâr realizasyonu riski)'
          : lastRsi > 50
          ? 'Pozitif momentum bölgesinde'
          : 'Zayıf momentum bölgesinde',
    },
    {
      name: 'MACD (12,26,9)',
      value: lastMacdHist !== null ? lastMacdHist.toPrecision(3) : '-',
      signal:
        lastMacd !== null && lastMacdSig !== null
          ? lastMacd > lastMacdSig
            ? 'BUY'
            : 'SELL'
          : 'NEUTRAL',
      detail:
        lastMacd !== null && lastMacdSig !== null
          ? lastMacd > lastMacdSig
            ? 'MACD çizgisi sinyal üzerinde (Pozitif)'
            : 'MACD çizgisi sinyal altında (Negatif)'
          : 'Yetersiz veri',
    },
    {
      name: 'EMA & SuperTrend',
      value: lastStDir === 1 ? 'Boğa Trendi' : lastStDir === -1 ? 'Ayı Trendi' : '-',
      signal:
        lastE20 !== null && lastE50 !== null && lastStDir !== null
          ? lastE20 > lastE50 && lastStDir === 1
            ? 'BUY'
            : lastE20 < lastE50 && lastStDir === -1
            ? 'SELL'
            : 'NEUTRAL'
          : 'NEUTRAL',
      detail:
        lastVwap !== null
          ? `VWAP ${lastClose >= lastVwap ? 'üzerinde' : 'altında'} • ${
              regime === 'TRENDING' ? 'Trend Rejimi' : 'Yatay Rejim'
            }`
          : 'Ortalama trend dizilimi',
    },
    {
      name: 'Bollinger (20,2)',
      value: squeezeActive
        ? 'Sıkışma!'
        : lastUpper !== null && lastLower !== null && lastUpper !== lastLower
        ? `%${Math.round(((lastClose - lastLower) / (lastUpper - lastLower)) * 100)} Konum`
        : '-',
      signal:
        lastUpper !== null && lastLower !== null
          ? lastClose <= lastLower * 1.006
            ? 'BUY'
            : lastClose >= lastUpper * 0.994
            ? 'SELL'
            : 'NEUTRAL'
          : 'NEUTRAL',
      detail: squeezeActive
        ? 'Bantlar daraldı: Yaklaşan sert kırılım sinyali'
        : lastUpper !== null && lastLower !== null
        ? lastClose <= lastLower * 1.006
          ? 'Alt banda yakın (Destek arayışı)'
          : lastClose >= lastUpper * 0.994
          ? 'Üst banda yakın (Direnç bölgesi)'
          : 'Bant içi normal dalgalanma'
        : 'Yetersiz veri',
    },
    {
      name: 'Alıcı Baskısı (CVD)',
      value: lastTakerRatio !== null ? `%${lastTakerRatio} Alış` : `ADX ${Math.round(adx)}`,
      signal:
        lastTakerRatio !== null
          ? lastTakerRatio >= 56
            ? 'BUY'
            : lastTakerRatio <= 44
            ? 'SELL'
            : 'NEUTRAL'
          : 'NEUTRAL',
      detail:
        lastTakerRatio !== null
          ? lastTakerRatio >= 56
            ? 'Piyasada agresif taker alıcı ağırlığı var'
            : lastTakerRatio <= 44
            ? 'Piyasada agresif taker satıcı ağırlığı var'
            : 'Alıcı ve satıcı hacmi dengede'
          : `Trend gücü ADX ${Math.round(adx)}`,
    },
  ];

  // ATR-based Risk Levels (computed from signal bar with 2.2x ATR SL to survive normal crypto wicks)
  const refIdx = evalIdx >= 0 ? evalIdx : lastIdx;
  const refClose = closes[refIdx] ?? lastClose;
  const lastAtr = atr[refIdx] ?? atr[lastIdx];
  let riskLevels: RiskLevels | null = null;
  if (lastAtr !== null && refClose > 0) {
    const isBearish = action === 'SELL' || action === 'STRONG_SELL';
    const stopLoss = isBearish ? refClose + lastAtr * 2.2 : Math.max(0, refClose - lastAtr * 2.2);
    const takeProfit1 = isBearish ? Math.max(0, refClose - lastAtr * 2.0) : refClose + lastAtr * 2.0;
    const takeProfit2 = isBearish ? Math.max(0, refClose - lastAtr * 3.5) : refClose + lastAtr * 3.5;
    riskLevels = {
      atr: lastAtr,
      stopLoss,
      takeProfit1,
      takeProfit2,
      riskRewardRatio: Number((2.0 / 2.2).toFixed(2)),
    };
  }

  const levels = detectSupportResistance(candles, atr);
  const fibonacciLevels = calculateFibonacciLevels(candles);
  const backtest = context?.skipBacktest
    ? {
        totalSignals: signals.length,
        buyCount: signals.filter((s) => s.type === 'BUY').length,
        sellCount: signals.filter((s) => s.type === 'SELL').length,
        completedTrades: 0,
        winRate: 0,
        avgReturnPercent: 0,
        netReturnPercent: 0,
        maxDrawdownPercent: 0,
        profitFactor: 0,
        slHits: 0,
        tpHits: 0,
        signalExits: 0,
        feePercent: 0.2,
      }
    : computeBacktest(candles, signals, atr, 0.2);

  const summaryReasons =
    action === 'BUY' || action === 'STRONG_BUY'
      ? extraBuyReasons
      : action === 'SELL' || action === 'STRONG_SELL'
      ? extraSellReasons
      : breakoutAlert
      ? [breakoutAlert]
      : ['Piyasa kararsız / beklemede'];

  return {
    symbol,
    timeframe,
    strategyMode,
    action,
    score: adjustedScore,
    confidence,
    trend,
    regime,
    trendStrength: Math.round(adx),
    trendLabel,
    summaryReasons: summaryReasons.length ? summaryReasons : ['Teknik göstergeler dengede'],
    indicators,
    signals,
    latestSignal: signals.length > 0 ? signals[signals.length - 1] : null,
    formingSignal,
    levels,
    fibonacciLevels,
    trendLines,
    breakoutAlert,
    squeezeActive,
    takerBuyRatio: lastTakerRatio,
    mtfContext: mtf,
    btcWarning,
    riskLevels,
    backtest,
    series: {
      ema20,
      ema50,
      ema200,
      bbUpper: bb.upper,
      bbMiddle: bb.middle,
      bbLower: bb.lower,
      superTrend: superTrend.line,
      superTrendDirection: superTrend.direction,
      vwap,
      rsi,
      macdLine: macd.macdLine,
      macdSignal: macd.signalLine,
      macdHistogram: macd.histogram,
    },
  };
}
