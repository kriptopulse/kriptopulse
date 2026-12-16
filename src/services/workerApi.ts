import type {
  MarketRegime,
  SignalAction,
  Timeframe,
  TrendDirection,
  UserPriceNote,
} from '../types/crypto';

export interface CloudSignalItem {
  symbol: string;
  timeframe: Timeframe;
  action: SignalAction;
  score: number;
  confidence: number;
  trend: TrendDirection;
  regime: MarketRegime;
  trend_strength: number;
  price: number;
  summary_reasons: string[];
  mtf_trend: TrendDirection | null;
  mtf_timeframe: Timeframe | null;
  squeeze_active: boolean;
  breakout_alert: string | null;
  sparkline?: number[];
  updated_at: number;
}

export type SignalOutcomeStatus = 'OPEN' | 'TP1_HIT' | 'TP2_HIT' | 'SL_HIT' | 'EXPIRED';

export interface CloudHistoryItem {
  id: number;
  symbol: string;
  timeframe: Timeframe;
  action: SignalAction;
  score: number;
  price: number;
  reasons: string[];
  sl_price?: number | null;
  tp1_price?: number | null;
  tp2_price?: number | null;
  position_size_usd?: number | null;
  current_price?: number | null;
  status?: SignalOutcomeStatus;
  exit_price?: number | null;
  return_pct?: number | null;
  pnl_usd?: number | null;
  resolved_at?: number | null;
  created_at: number;
}

export interface CloudSignalStats {
  total: number;
  openCount: number;
  resolvedCount: number;
  wins: number;
  losses: number;
  winRate: number;
  avgReturnPct: number;
  tp1Hits: number;
  tp2Hits: number;
  slHits: number;
  startingCapitalUsd: number;
  positionSizeUsd: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  totalPnlUsd: number;
  equityUsd: number;
  byTimeframe: Record<
    string,
    { total: number; winRate: number; avgReturnPct: number; pnlUsd: number }
  >;
}

export interface CloudScanHealth {
  ok: boolean;
  authRequired: boolean;
  lastScanAt: number | null;
  lastCandleTime: number | null;
  totalRows: number;
  latestRun: {
    status: 'success' | 'partial' | 'failed';
    source: string;
    startedAt: number;
    finishedAt: number;
    universeCount: number;
    scannedCount: number;
    failedCount: number;
    errorSummary: string | null;
  } | null;
}

function resolveWorkerBase(): string {
  const envUrl = (import.meta.env.VITE_WORKER_API_URL as string | undefined)?.replace(/\/+$/, '');
  if (envUrl) return envUrl;
  if (typeof window !== 'undefined' && window.location.hostname.endsWith('.workers.dev')) {
    return window.location.origin;
  }
  return '';
}

const WORKER_BASE = resolveWorkerBase();
const ADMIN_TOKEN_KEY = 'kriptopulse_admin_token_v1';

export function getAdminToken(): string {
  try {
    return localStorage.getItem(ADMIN_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setAdminToken(token: string): void {
  try {
    const trimmed = token.trim();
    if (trimmed) localStorage.setItem(ADMIN_TOKEN_KEY, trimmed);
    else localStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    // Ignore storage error
  }
}

function authHeaders(extra?: Record<string, string>): HeadersInit {
  const token = getAdminToken();
  return {
    ...(extra ?? {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export async function fetchAuthStatus(): Promise<{ protected: boolean; authorized: boolean }> {
  if (!WORKER_BASE) return { protected: false, authorized: true };
  try {
    const res = await fetch(`${WORKER_BASE}/api/auth-status`, {
      headers: authHeaders(),
    });
    if (!res.ok) return { protected: false, authorized: true };
    return (await res.json()) as { protected: boolean; authorized: boolean };
  } catch {
    return { protected: false, authorized: true };
  }
}

export function isCloudWorkerConfigured(): boolean {
  return WORKER_BASE.length > 0;
}

export async function fetchCloudScanHealth(signal?: AbortSignal): Promise<CloudScanHealth | null> {
  if (!WORKER_BASE) return null;
  try {
    const res = await fetch(`${WORKER_BASE}/api/health`, { signal });
    if (!res.ok) return null;
    return (await res.json()) as CloudScanHealth;
  } catch {
    return null;
  }
}

export async function fetchCloudSignals(
  timeframe: Timeframe | 'all',
  signal?: AbortSignal
): Promise<CloudSignalItem[]> {
  if (!WORKER_BASE) return [];
  const res = await fetch(
    `${WORKER_BASE}/api/signals?timeframe=${encodeURIComponent(timeframe)}`,
    { signal }
  );
  if (!res.ok) return [];
  const data = (await res.json()) as { items?: CloudSignalItem[] };
  return Array.isArray(data.items) ? data.items : [];
}

export async function fetchCloudHistory(
  symbol?: string,
  limit = 35,
  signal?: AbortSignal
): Promise<CloudHistoryItem[]> {
  if (!WORKER_BASE) return [];
  const qs = new URLSearchParams({ limit: String(limit) });
  if (symbol) qs.set('symbol', symbol.toUpperCase());
  const res = await fetch(`${WORKER_BASE}/api/history?${qs.toString()}`, { signal });
  if (!res.ok) return [];
  const data = (await res.json()) as { items?: CloudHistoryItem[] };
  return Array.isArray(data.items) ? data.items : [];
}

export async function fetchCloudStats(signal?: AbortSignal): Promise<CloudSignalStats | null> {
  if (!WORKER_BASE) return null;
  const res = await fetch(`${WORKER_BASE}/api/stats`, { signal });
  if (!res.ok) return null;
  return (await res.json()) as CloudSignalStats;
}

export async function resetCloudHistory(): Promise<boolean> {
  if (!WORKER_BASE) return false;
  const res = await fetch(`${WORKER_BASE}/api/reset-history`, {
    method: 'POST',
    headers: authHeaders(),
  });
  return res.ok;
}

export async function fetchCloudWatchlist(signal?: AbortSignal): Promise<string[] | null> {
  if (!WORKER_BASE) return null;
  const res = await fetch(`${WORKER_BASE}/api/watchlist`, { signal });
  if (!res.ok) return null;
  const data = (await res.json()) as { symbols?: string[] };
  return Array.isArray(data.symbols) ? data.symbols : null;
}

export async function syncCloudWatchlist(symbols: string[]): Promise<void> {
  if (!WORKER_BASE) return;
  await fetch(`${WORKER_BASE}/api/watchlist`, {
    method: 'PUT',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ symbols }),
  }).catch(() => undefined);
}

export async function toggleCloudWatchlist(symbol: string): Promise<string[] | null> {
  if (!WORKER_BASE) return null;
  try {
    const res = await fetch(`${WORKER_BASE}/api/watchlist/toggle`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ symbol }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { symbols?: string[] };
    return Array.isArray(data.symbols) ? data.symbols : null;
  } catch {
    return null;
  }
}

export async function fetchCloudPool(signal?: AbortSignal): Promise<string[] | null> {
  if (!WORKER_BASE) return null;
  const res = await fetch(`${WORKER_BASE}/api/pool`, { signal });
  if (!res.ok) return null;
  const data = (await res.json()) as { symbols?: string[] };
  return Array.isArray(data.symbols) ? data.symbols : null;
}

export async function addCloudPoolSymbol(symbol: string): Promise<string[] | null> {
  if (!WORKER_BASE) return null;
  const res = await fetch(`${WORKER_BASE}/api/pool`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ symbol }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { symbols?: string[] };
  return Array.isArray(data.symbols) ? data.symbols : null;
}

export async function removeCloudPoolSymbol(symbol: string): Promise<string[] | null> {
  if (!WORKER_BASE) return null;
  const res = await fetch(
    `${WORKER_BASE}/api/pool?symbol=${encodeURIComponent(symbol)}`,
    { method: 'DELETE', headers: authHeaders() }
  );
  if (!res.ok) return null;
  const data = (await res.json()) as { symbols?: string[] };
  return Array.isArray(data.symbols) ? data.symbols : null;
}

export async function fetchCloudNotes(
  symbol: string,
  signal?: AbortSignal
): Promise<UserPriceNote[] | null> {
  if (!WORKER_BASE) return null;
  const res = await fetch(
    `${WORKER_BASE}/api/notes?symbol=${encodeURIComponent(symbol.toUpperCase())}`,
    { signal }
  );
  if (!res.ok) return null;
  const data = (await res.json()) as { items?: UserPriceNote[] };
  return Array.isArray(data.items) ? data.items : null;
}

export async function saveCloudNote(note: UserPriceNote): Promise<void> {
  if (!WORKER_BASE) return;
  await fetch(`${WORKER_BASE}/api/notes`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(note),
  }).catch(() => undefined);
}

export async function deleteCloudNote(id: string): Promise<void> {
  if (!WORKER_BASE) return;
  await fetch(`${WORKER_BASE}/api/notes?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders(),
  }).catch(() => undefined);
}
