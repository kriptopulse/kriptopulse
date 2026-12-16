import type { Candle, FibonacciLevel, PriceLevel, TrendSegment } from '../types/crypto';

export function calculateSMA(values: number[], period: number): (number | null)[] {
  const result: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period) return result;

  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) {
      sum -= values[i - period];
    }
    if (i >= period - 1) {
      result[i] = sum / period;
    }
  }
  return result;
}

export function calculateEMA(values: number[], period: number): (number | null)[] {
  const result: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period) return result;

  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += values[i];
  }
  let prevEma = sum / period;
  result[period - 1] = prevEma;

  for (let i = period; i < values.length; i++) {
    prevEma = values[i] * k + prevEma * (1 - k);
    result[i] = prevEma;
  }
  return result;
}

export function calculateRSI(closes: number[], period = 14): (number | null)[] {
  const result: (number | null)[] = new Array(closes.length).fill(null);
  if (closes.length <= period) return result;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  result[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;

    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;

    if (avgLoss === 0) {
      result[i] = 100;
    } else {
      const rs = avgGain / avgLoss;
      result[i] = 100 - 100 / (1 + rs);
    }
  }

  return result;
}

export function calculateMACD(
  closes: number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9
): {
  macdLine: (number | null)[];
  signalLine: (number | null)[];
  histogram: (number | null)[];
} {
  const fastEma = calculateEMA(closes, fastPeriod);
  const slowEma = calculateEMA(closes, slowPeriod);

  const macdLine: (number | null)[] = closes.map((_, i) => {
    const f = fastEma[i];
    const s = slowEma[i];
    return f !== null && s !== null ? f - s : null;
  });

  const validMacdValues: number[] = [];
  const validIndices: number[] = [];
  macdLine.forEach((val, idx) => {
    if (val !== null) {
      validMacdValues.push(val);
      validIndices.push(idx);
    }
  });

  const rawSignal = calculateEMA(validMacdValues, signalPeriod);
  const signalLine: (number | null)[] = new Array(closes.length).fill(null);
  const histogram: (number | null)[] = new Array(closes.length).fill(null);

  validIndices.forEach((origIdx, vIdx) => {
    const sig = rawSignal[vIdx];
    const macd = macdLine[origIdx];
    if (sig !== null && macd !== null) {
      signalLine[origIdx] = sig;
      histogram[origIdx] = macd - sig;
    }
  });

  return { macdLine, signalLine, histogram };
}

export function calculateBollingerBands(
  closes: number[],
  period = 20,
  multiplier = 2
): {
  upper: (number | null)[];
  middle: (number | null)[];
  lower: (number | null)[];
} {
  const middle = calculateSMA(closes, period);
  const upper: (number | null)[] = new Array(closes.length).fill(null);
  const lower: (number | null)[] = new Array(closes.length).fill(null);

  for (let i = period - 1; i < closes.length; i++) {
    const mean = middle[i];
    if (mean === null) continue;
    let sqSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = closes[j] - mean;
      sqSum += diff * diff;
    }
    const stdDev = Math.sqrt(sqSum / period);
    upper[i] = mean + multiplier * stdDev;
    lower[i] = mean - multiplier * stdDev;
  }

  return { upper, middle, lower };
}

export function detectBollingerSqueeze(
  upper: (number | null)[],
  lower: (number | null)[],
  middle: (number | null)[],
  lookback = 60
): boolean {
  const widths: number[] = [];
  for (let i = Math.max(0, upper.length - lookback); i < upper.length; i++) {
    const u = upper[i];
    const l = lower[i];
    const m = middle[i];
    if (u !== null && l !== null && m !== null && m > 0) {
      widths.push((u - l) / m);
    }
  }
  if (widths.length < 20) return false;
  const current = widths[widths.length - 1];
  const minW = Math.min(...widths);
  const maxW = Math.max(...widths);
  const span = maxW - minW;
  if (span <= 0) return false;
  return (current - minW) / span <= 0.18;
}

export function calculateATR(candles: Candle[], period = 14): (number | null)[] {
  const result: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length <= period) return result;

  const tr: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const prevC = candles[i - 1].close;
    tr.push(Math.max(h - l, Math.abs(h - prevC), Math.abs(l - prevC)));
  }

  let atrSum = 0;
  for (let i = 0; i < period; i++) atrSum += tr[i];
  let prevAtr = atrSum / period;
  result[period - 1] = prevAtr;

  for (let i = period; i < candles.length; i++) {
    prevAtr = (prevAtr * (period - 1) + tr[i]) / period;
    result[i] = prevAtr;
  }

  return result;
}

export function calculateADXSeries(candles: Candle[], period = 14): (number | null)[] {
  const result: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length < period * 2 + 2) return result;

  const plusDM: number[] = [];
  const minusDM: number[] = [];
  const tr: number[] = [];

  for (let i = 1; i < candles.length; i++) {
    const upMove = candles[i].high - candles[i - 1].high;
    const downMove = candles[i - 1].low - candles[i].low;
    plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);

    const h = candles[i].high;
    const l = candles[i].low;
    const prevC = candles[i - 1].close;
    tr.push(Math.max(h - l, Math.abs(h - prevC), Math.abs(l - prevC)));
  }

  let smoothTR = tr.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothPlusDM = plusDM.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothMinusDM = minusDM.slice(0, period).reduce((a, b) => a + b, 0);

  const dxValues: { candleIdx: number; dx: number }[] = [];
  for (let i = period; i < tr.length; i++) {
    smoothTR = smoothTR - smoothTR / period + tr[i];
    smoothPlusDM = smoothPlusDM - smoothPlusDM / period + plusDM[i];
    smoothMinusDM = smoothMinusDM - smoothMinusDM / period + minusDM[i];

    const plusDI = smoothTR === 0 ? 0 : (100 * smoothPlusDM) / smoothTR;
    const minusDI = smoothTR === 0 ? 0 : (100 * smoothMinusDM) / smoothTR;
    const diSum = plusDI + minusDI;
    const dx = diSum === 0 ? 0 : (100 * Math.abs(plusDI - minusDI)) / diSum;
    dxValues.push({ candleIdx: i + 1, dx });
  }

  if (dxValues.length < period) return result;

  let adx = dxValues.slice(0, period).reduce((a, b) => a + b.dx, 0) / period;
  result[dxValues[period - 1].candleIdx] = Math.min(100, Math.max(0, adx));

  for (let i = period; i < dxValues.length; i++) {
    adx = (adx * (period - 1) + dxValues[i].dx) / period;
    result[dxValues[i].candleIdx] = Math.min(100, Math.max(0, adx));
  }

  return result;
}

export function calculateADX(candles: Candle[], period = 14): number {
  const series = calculateADXSeries(candles, period);
  for (let i = series.length - 1; i >= 0; i--) {
    if (series[i] !== null) return series[i] as number;
  }
  return 20;
}

export function calculateSuperTrend(
  candles: Candle[],
  period = 10,
  multiplier = 3
): { line: (number | null)[]; direction: (1 | -1 | null)[] } {
  const n = candles.length;
  const line: (number | null)[] = new Array(n).fill(null);
  const direction: (1 | -1 | null)[] = new Array(n).fill(null);
  if (n <= period) return { line, direction };

  const atr = calculateATR(candles, period);
  const finalUpper: number[] = new Array(n).fill(0);
  const finalLower: number[] = new Array(n).fill(0);
  const trend: (1 | -1)[] = new Array(n).fill(1);

  for (let i = period; i < n; i++) {
    const a = atr[i];
    if (a === null) continue;
    const hl2 = (candles[i].high + candles[i].low) / 2;
    const basicUpper = hl2 + multiplier * a;
    const basicLower = hl2 - multiplier * a;

    if (i === period) {
      finalUpper[i] = basicUpper;
      finalLower[i] = basicLower;
      trend[i] = candles[i].close >= hl2 ? 1 : -1;
    } else {
      const prevClose = candles[i - 1].close;
      finalUpper[i] =
        basicUpper < finalUpper[i - 1] || prevClose > finalUpper[i - 1]
          ? basicUpper
          : finalUpper[i - 1];
      finalLower[i] =
        basicLower > finalLower[i - 1] || prevClose < finalLower[i - 1]
          ? basicLower
          : finalLower[i - 1];

      if (trend[i - 1] === 1) {
        trend[i] = candles[i].close < finalLower[i] ? -1 : 1;
      } else {
        trend[i] = candles[i].close > finalUpper[i] ? 1 : -1;
      }
    }

    direction[i] = trend[i];
    line[i] = trend[i] === 1 ? finalLower[i] : finalUpper[i];
  }

  return { line, direction };
}

export function calculateOBV(candles: Candle[]): number[] {
  const obv: number[] = [];
  let running = 0;
  for (let i = 0; i < candles.length; i++) {
    if (i > 0) {
      if (candles[i].close > candles[i - 1].close) running += candles[i].volume;
      else if (candles[i].close < candles[i - 1].close) running -= candles[i].volume;
    }
    obv.push(running);
  }
  return obv;
}

export function calculateRollingVWAP(candles: Candle[], period = 24): (number | null)[] {
  const result: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length < period) return result;

  for (let i = period - 1; i < candles.length; i++) {
    let pvSum = 0;
    let volSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const typical = (candles[j].high + candles[j].low + candles[j].close) / 3;
      pvSum += typical * candles[j].volume;
      volSum += candles[j].volume;
    }
    result[i] = volSum > 0 ? pvSum / volSum : candles[i].close;
  }

  return result;
}

export function detectDivergenceAtBar(
  i: number,
  candles: Candle[],
  rsi: (number | null)[],
  macdHist: (number | null)[],
  lookback = 32
): { bullish: boolean; bearish: boolean } {
  if (i < 16) return { bullish: false, bearish: false };
  const start = Math.max(4, i - lookback);
  const currRsi = rsi[i];
  const currHist = macdHist[i];
  if (currRsi === null) return { bullish: false, bearish: false };

  // Check if current bar is near a local trough or peak
  const isLocalLow =
    candles[i].low <= candles[i - 1].low && candles[i].low <= candles[i - 2].low;
  const isLocalHigh =
    candles[i].high >= candles[i - 1].high && candles[i].high >= candles[i - 2].high;

  let bullish = false;
  let bearish = false;

  if (isLocalLow && currRsi < 46) {
    // Find prior pivot low in [start, i - 5]
    for (let j = i - 5; j >= start + 2; j--) {
      if (
        candles[j].low <= candles[j - 1].low &&
        candles[j].low <= candles[j - 2].low &&
        candles[j].low <= candles[j + 1].low &&
        candles[j].low <= candles[j + 2].low
      ) {
        const prevRsi = rsi[j];
        const prevHist = macdHist[j];
        const priceLowerLow = candles[i].low < candles[j].low * 0.999;
        const rsiHigherLow = prevRsi !== null && currRsi > prevRsi + 2.5;
        const macdHigherLow =
          currHist !== null && prevHist !== null && currHist > prevHist;
        if (priceLowerLow && (rsiHigherLow || (macdHigherLow && prevRsi !== null && currRsi >= prevRsi))) {
          bullish = true;
          break;
        }
      }
    }
  }

  if (isLocalHigh && currRsi > 54) {
    for (let j = i - 5; j >= start + 2; j--) {
      if (
        candles[j].high >= candles[j - 1].high &&
        candles[j].high >= candles[j - 2].high &&
        candles[j].high >= candles[j + 1].high &&
        candles[j].high >= candles[j + 2].high
      ) {
        const prevRsi = rsi[j];
        const prevHist = macdHist[j];
        const priceHigherHigh = candles[i].high > candles[j].high * 1.001;
        const rsiLowerHigh = prevRsi !== null && currRsi < prevRsi - 2.5;
        const macdLowerHigh =
          currHist !== null && prevHist !== null && currHist < prevHist;
        if (priceHigherHigh && (rsiLowerHigh || (macdLowerHigh && prevRsi !== null && currRsi <= prevRsi))) {
          bearish = true;
          break;
        }
      }
    }
  }

  return { bullish, bearish };
}

export function calculateFibonacciLevels(
  candles: Candle[],
  lookback = 120
): FibonacciLevel[] {
  if (candles.length < 20) return [];
  const slice = candles.slice(-lookback);
  let highIdx = 0;
  let lowIdx = 0;
  for (let i = 1; i < slice.length; i++) {
    if (slice[i].high > slice[highIdx].high) highIdx = i;
    if (slice[i].low < slice[lowIdx].low) lowIdx = i;
  }

  const maxHigh = slice[highIdx].high;
  const minLow = slice[lowIdx].low;
  const diff = maxHigh - minLow;
  if (diff <= 0) return [];

  // If swing low came before swing high -> upswing retracement from high down; else downswing retracement from low up
  const isUpswing = lowIdx < highIdx;
  const ratios = [0.236, 0.382, 0.5, 0.618, 0.786];

  return ratios.map((r) => ({
    ratio: r,
    label: `Fib ${r}`,
    price: isUpswing ? maxHigh - diff * r : minLow + diff * r,
  }));
}

export function detectSupportResistance(
  candles: Candle[],
  atrSeries?: (number | null)[],
  lookback = 160
): PriceLevel[] {
  if (candles.length < 20) return [];
  const slice = candles.slice(-lookback);
  const currentPrice = slice[slice.length - 1].close;
  const lastAtr = atrSeries ? atrSeries[atrSeries.length - 1] : null;
  const tolerance = Math.max(
    currentPrice * 0.003,
    lastAtr ? lastAtr * 0.65 : currentPrice * 0.007
  );

  const pivots: { price: number; weight: number }[] = [];
  const window = 3;

  for (let i = window; i < slice.length - window; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - window; j <= i + window; j++) {
      if (j === i) continue;
      if (slice[j].high >= slice[i].high) isHigh = false;
      if (slice[j].low <= slice[i].low) isLow = false;
    }
    const recencyWeight = 0.7 + (i / slice.length) * 0.6;
    if (isHigh) pivots.push({ price: slice[i].high, weight: recencyWeight });
    if (isLow) pivots.push({ price: slice[i].low, weight: recencyWeight });
  }

  const clusters: { sum: number; count: number; score: number; avg: number }[] = [];
  for (const p of pivots) {
    const existing = clusters.find((c) => Math.abs(c.avg - p.price) <= tolerance);
    if (existing) {
      existing.sum += p.price;
      existing.count += 1;
      existing.score += p.weight;
      existing.avg = existing.sum / existing.count;
    } else {
      clusters.push({ sum: p.price, count: 1, score: p.weight, avg: p.price });
    }
  }

  const supports = clusters
    .filter((c) => c.avg < currentPrice * 0.997)
    .sort((a, b) => b.score - a.score || b.avg - a.avg)
    .slice(0, 3)
    .map((c) => ({
      price: c.avg,
      type: 'SUPPORT' as const,
      strength: c.count,
    }));

  const resistances = clusters
    .filter((c) => c.avg > currentPrice * 1.003)
    .sort((a, b) => b.score - a.score || a.avg - b.avg)
    .slice(0, 3)
    .map((c) => ({
      price: c.avg,
      type: 'RESISTANCE' as const,
      strength: c.count,
    }));

  return [...supports, ...resistances];
}

export function detectTrendLines(candles: Candle[], lookback = 90): TrendSegment[] {
  if (candles.length < 30) return [];
  const startIdx = Math.max(0, candles.length - lookback);
  const slice = candles.slice(startIdx);
  const n = slice.length;

  const swingHighs: { idx: number; time: number; price: number }[] = [];
  const swingLows: { idx: number; time: number; price: number }[] = [];
  const w = 3;

  for (let i = w; i < n - w; i++) {
    let isH = true;
    let isL = true;
    for (let j = i - w; j <= i + w; j++) {
      if (j === i) continue;
      if (slice[j].high >= slice[i].high) isH = false;
      if (slice[j].low <= slice[i].low) isL = false;
    }
    if (isH) swingHighs.push({ idx: i, time: slice[i].time, price: slice[i].high });
    if (isL) swingLows.push({ idx: i, time: slice[i].time, price: slice[i].low });
  }

  const segments: TrendSegment[] = [];
  const endCandle = slice[n - 1];
  const prevCandle = slice[n - 2];

  // Linear regression trend channel
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < n; i++) {
    const y = slice[i].close;
    sumX += i;
    sumY += y;
    sumXY += i * y;
    sumXX += i * i;
  }
  const slope = (n * sumXY - sumX * sumY) / Math.max(1, n * sumXX - sumX * sumX);
  const intercept = (sumY - slope * sumX) / n;

  const pctChange = ((slope * n) / Math.max(1e-9, slice[0].close)) * 100;
  const slopeDir: 'UP' | 'DOWN' | 'FLAT' =
    pctChange > 1.2 ? 'UP' : pctChange < -1.2 ? 'DOWN' : 'FLAT';

  segments.push({
    label: 'Ana Trend Ekseni',
    kind: 'REGRESSION_MID',
    startTime: slice[0].time,
    startValue: intercept,
    endTime: endCandle.time,
    endValue: intercept + slope * (n - 1),
    slopeDirection: slopeDir,
  });

  // Validated Upper Resistance Trendline (prefer pairs with fewest candle close violations between them)
  if (swingHighs.length >= 2) {
    let bestPair: { p1: typeof swingHighs[0]; p2: typeof swingHighs[0]; violations: number; span: number } | null = null;
    for (let a = 0; a < swingHighs.length - 1; a++) {
      for (let b = a + 1; b < swingHighs.length; b++) {
        const p1 = swingHighs[a];
        const p2 = swingHighs[b];
        if (p2.idx - p1.idx < 6) continue;
        const m = (p2.price - p1.price) / (p2.idx - p1.idx);
        let violations = 0;
        for (let k = p1.idx + 1; k < p2.idx; k++) {
          const lineY = p1.price + m * (k - p1.idx);
          if (slice[k].close > lineY * 1.003) violations += 1;
        }
        const span = p2.idx - p1.idx;
        if (
          !bestPair ||
          violations < bestPair.violations ||
          (violations === bestPair.violations && span > bestPair.span)
        ) {
          bestPair = { p1, p2, violations, span };
        }
      }
    }

    if (bestPair && bestPair.violations <= 2) {
      const { p1, p2 } = bestPair;
      const m = (p2.price - p1.price) / (p2.idx - p1.idx);
      const projectedEnd = p1.price + m * (n - 1 - p1.idx);
      const projectedPrev = p1.price + m * (n - 2 - p1.idx);
      if (projectedEnd > 0) {
        const dir = m > 0 ? 'UP' : m < 0 ? 'DOWN' : 'FLAT';
        const breakout =
          dir === 'DOWN' &&
          prevCandle.close <= projectedPrev &&
          endCandle.close > projectedEnd * 1.001
            ? 'BULLISH_BREAKOUT'
            : null;
        segments.push({
          label: 'Üst Direnç Trendi',
          kind: 'RESISTANCE_TREND',
          startTime: p1.time,
          startValue: p1.price,
          endTime: endCandle.time,
          endValue: projectedEnd,
          slopeDirection: dir,
          breakout,
        });
      }
    }
  }

  // Validated Lower Support Trendline
  if (swingLows.length >= 2) {
    let bestPair: { p1: typeof swingLows[0]; p2: typeof swingLows[0]; violations: number; span: number } | null = null;
    for (let a = 0; a < swingLows.length - 1; a++) {
      for (let b = a + 1; b < swingLows.length; b++) {
        const p1 = swingLows[a];
        const p2 = swingLows[b];
        if (p2.idx - p1.idx < 6) continue;
        const m = (p2.price - p1.price) / (p2.idx - p1.idx);
        let violations = 0;
        for (let k = p1.idx + 1; k < p2.idx; k++) {
          const lineY = p1.price + m * (k - p1.idx);
          if (slice[k].close < lineY * 0.997) violations += 1;
        }
        const span = p2.idx - p1.idx;
        if (
          !bestPair ||
          violations < bestPair.violations ||
          (violations === bestPair.violations && span > bestPair.span)
        ) {
          bestPair = { p1, p2, violations, span };
        }
      }
    }

    if (bestPair && bestPair.violations <= 2) {
      const { p1, p2 } = bestPair;
      const m = (p2.price - p1.price) / (p2.idx - p1.idx);
      const projectedEnd = p1.price + m * (n - 1 - p1.idx);
      const projectedPrev = p1.price + m * (n - 2 - p1.idx);
      if (projectedEnd > 0) {
        const dir = m > 0 ? 'UP' : m < 0 ? 'DOWN' : 'FLAT';
        const breakout =
          dir === 'UP' &&
          prevCandle.close >= projectedPrev &&
          endCandle.close < projectedEnd * 0.999
            ? 'BEARISH_BREAKDOWN'
            : null;
        segments.push({
          label: 'Alt Destek Trendi',
          kind: 'SUPPORT_TREND',
          startTime: p1.time,
          startValue: p1.price,
          endTime: endCandle.time,
          endValue: projectedEnd,
          slopeDirection: dir,
          breakout,
        });
      }
    }
  }

  return segments;
}
