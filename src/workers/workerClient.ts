import type { AnalysisContext, Candle, CoinAnalysis, StrategyMode, Timeframe } from '../types/crypto';
import { analyzeCandles } from '../engine/signalEngine';
import type { WorkerAnalyzeRequest, WorkerAnalyzeResponse } from './signalWorker';

let workerInstance: Worker | null = null;
let workerFailed = false;
let requestSeq = 1;
const pending = new Map<
  number,
  { resolve: (res: CoinAnalysis) => void; reject: (err: Error) => void }
>();

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined') return null;
  if (!workerInstance) {
    try {
      workerInstance = new Worker(new URL('./signalWorker.ts', import.meta.url), {
        type: 'module',
      });
      workerInstance.onmessage = (e: MessageEvent<WorkerAnalyzeResponse>) => {
        const { id, analysis, error } = e.data;
        const entry = pending.get(id);
        if (!entry) return;
        pending.delete(id);
        if (analysis) entry.resolve(analysis);
        else entry.reject(new Error(error ?? 'Analysis error'));
      };
      workerInstance.onerror = () => {
        workerFailed = true;
        for (const [, entry] of pending) {
          entry.reject(new Error('Worker execution error'));
        }
        pending.clear();
        workerInstance?.terminate();
        workerInstance = null;
      };
    } catch {
      workerFailed = true;
      return null;
    }
  }
  return workerInstance;
}

export async function analyzeCandlesAsync(
  symbol: string,
  candles: Candle[],
  timeframe: Timeframe,
  strategyMode: StrategyMode = 'balanced',
  context?: AnalysisContext,
  isLastCandleClosed = false
): Promise<CoinAnalysis> {
  const w = getWorker();
  if (!w) {
    return analyzeCandles(symbol, candles, timeframe, strategyMode, context, isLastCandleClosed);
  }

  const id = requestSeq++;
  return new Promise<CoinAnalysis>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    const req: WorkerAnalyzeRequest = {
      id,
      symbol,
      candles,
      timeframe,
      strategyMode,
      context,
      isLastCandleClosed,
    };
    w.postMessage(req);
  }).catch(() =>
    // Graceful fallback to main thread if worker errored mid-flight
    analyzeCandles(symbol, candles, timeframe, strategyMode, context, isLastCandleClosed)
  );
}
