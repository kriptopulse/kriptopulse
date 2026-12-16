export type Timeframe = '5m' | '15m' | '1h' | '4h' | '1d' | '1w';

export type StrategyMode = 'conservative' | 'balanced' | 'aggressive';

export type SignalAction = 'STRONG_BUY' | 'BUY' | 'NEUTRAL' | 'SELL' | 'STRONG_SELL';

export type TrendDirection = 'UPTREND' | 'DOWNTREND' | 'SIDEWAYS';

export type MarketRegime = 'TRENDING' | 'RANGING';

export interface Candle {
  time: number; // Unix timestamp in seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyVolume?: number;
  trades?: number;
}

export interface Ticker24h {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  lastPrice: number;
  priceChange: number;
  priceChangePercent: number;
  highPrice: number;
  lowPrice: number;
  volume: number;
  quoteVolume: number;
}

export interface SignalEvent {
  id: string;
  time: number;
  price: number;
  type: 'BUY' | 'SELL';
  strength: 'STRONG' | 'NORMAL';
  score: number;
  reasons: string[];
  rsi: number | null;
  macdHistogram: number | null;
}

export interface FormingSignal {
  action: SignalAction;
  score: number;
  reasons: string[];
  isConfirmed: false;
}

export interface IndicatorStatus {
  name: string;
  value: string;
  signal: 'BUY' | 'SELL' | 'NEUTRAL';
  detail: string;
}

export interface PriceLevel {
  price: number;
  type: 'SUPPORT' | 'RESISTANCE';
  strength: number;
}

export type NoteKind = 'SUPPORT' | 'RESISTANCE' | 'ALERT' | 'NOTE';

export interface UserPriceNote {
  id: string;
  symbol: string;
  price: number;
  label: string;
  kind: NoteKind;
  createdAt: number;
}

export interface FibonacciLevel {
  ratio: number;
  label: string;
  price: number;
}

export interface TrendSegment {
  label: string;
  kind: 'SUPPORT_TREND' | 'RESISTANCE_TREND' | 'REGRESSION_MID';
  startTime: number;
  startValue: number;
  endTime: number;
  endValue: number;
  slopeDirection: 'UP' | 'DOWN' | 'FLAT';
  breakout?: 'BULLISH_BREAKOUT' | 'BEARISH_BREAKDOWN' | null;
}

export interface BacktestSummary {
  totalSignals: number;
  buyCount: number;
  sellCount: number;
  completedTrades: number;
  winRate: number;
  avgReturnPercent: number;
  netReturnPercent: number;
  maxDrawdownPercent: number;
  profitFactor: number;
  slHits: number;
  tpHits: number;
  signalExits: number;
  feePercent: number;
}

export interface RiskLevels {
  atr: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  riskRewardRatio: number;
}

export interface HigherTimeframeContext {
  timeframe: Timeframe;
  trend: TrendDirection;
  score: number;
  adx: number;
}

export interface BtcMarketContext {
  trend: TrendDirection;
  adx: number;
  recentChangePercent: number;
  isHighRiskDump: boolean;
}

export interface AnalysisContext {
  higherTimeframe?: HigherTimeframeContext | null;
  btcContext?: BtcMarketContext | null;
  skipBacktest?: boolean;
}

export interface CoinAnalysis {
  symbol: string;
  timeframe: Timeframe;
  strategyMode: StrategyMode;
  action: SignalAction;
  score: number; // 0 (Strong Sell) to 100 (Strong Buy)
  confidence: number; // 0 - 100
  trend: TrendDirection;
  regime: MarketRegime;
  trendStrength: number; // ADX 0-100
  trendLabel: string;
  summaryReasons: string[];
  indicators: IndicatorStatus[];
  signals: SignalEvent[];
  latestSignal: SignalEvent | null;
  formingSignal: FormingSignal | null;
  levels: PriceLevel[];
  fibonacciLevels: FibonacciLevel[];
  trendLines: TrendSegment[];
  breakoutAlert: string | null;
  squeezeActive: boolean;
  takerBuyRatio: number | null;
  mtfContext: HigherTimeframeContext | null;
  btcWarning: string | null;
  riskLevels: RiskLevels | null;
  backtest: BacktestSummary;
  series: {
    ema20: (number | null)[];
    ema50: (number | null)[];
    ema200: (number | null)[];
    bbUpper: (number | null)[];
    bbMiddle: (number | null)[];
    bbLower: (number | null)[];
    superTrend: (number | null)[];
    superTrendDirection: (1 | -1 | null)[];
    vwap: (number | null)[];
    rsi: (number | null)[];
    macdLine: (number | null)[];
    macdSignal: (number | null)[];
    macdHistogram: (number | null)[];
  };
}
