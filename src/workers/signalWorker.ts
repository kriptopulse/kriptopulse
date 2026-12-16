import type { AnalysisContext, Candle, CoinAnalysis, StrategyMode, Timeframe } from '../types/crypto';
import { analyzeCandles } from '../engine/signalEngine';

export interface WorkerAnalyzeRequest {
  id: number;
  symbol: string;
  candles: Candle[];
  timeframe: Timeframe;
  strategyMode: StrategyMode;
  context?: AnalysisContext;
  isLastCandleClosed?: boolean;
}

export interface WorkerAnalyzeResponse {
  id: number;
  analysis?: CoinAnalysis;
  error?: string;
}

self.onmessage = (event: MessageEvent<WorkerAnalyzeRequest>) => {
  const { id, symbol, candles, timeframe, strategyMode, context, isLastCandleClosed } =
    event.data;
  try {
    const analysis = analyzeCandles(
      symbol,
      candles,
      timeframe,
      strategyMode,
      context,
      isLastCandleClosed
    );
    const response: WorkerAnalyzeResponse = { id, analysis };
    self.postMessage(response);
  } catch (err) {
    const response: WorkerAnalyzeResponse = {
      id,
      error: err instanceof Error ? err.message : 'Worker analysis failed',
    };
    self.postMessage(response);
  }
};
