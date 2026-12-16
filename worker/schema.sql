CREATE TABLE IF NOT EXISTS signals_latest (
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  action TEXT NOT NULL,
  score INTEGER NOT NULL,
  confidence INTEGER NOT NULL,
  trend TEXT NOT NULL,
  regime TEXT NOT NULL,
  trend_strength INTEGER NOT NULL,
  price REAL NOT NULL,
  summary_reasons TEXT NOT NULL,
  mtf_trend TEXT,
  mtf_timeframe TEXT,
  squeeze_active INTEGER NOT NULL DEFAULT 0,
  breakout_alert TEXT,
  sparkline TEXT,
  updated_at INTEGER NOT NULL,
  candle_time INTEGER,
  PRIMARY KEY (symbol, timeframe)
);

CREATE INDEX IF NOT EXISTS idx_signals_latest_tf_updated
  ON signals_latest (timeframe, updated_at DESC);

CREATE TABLE IF NOT EXISTS signal_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  action TEXT NOT NULL,
  score INTEGER NOT NULL,
  price REAL NOT NULL,
  reasons TEXT NOT NULL,
  sl_price REAL,
  tp1_price REAL,
  tp2_price REAL,
  position_size_usd REAL NOT NULL DEFAULT 1000,
  current_price REAL,
  status TEXT NOT NULL DEFAULT 'OPEN',
  exit_price REAL,
  return_pct REAL,
  pnl_usd REAL,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_signal_history_created
  ON signal_history (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_signal_history_open
  ON signal_history (status, symbol, timeframe);

CREATE TABLE IF NOT EXISTS scan_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scan_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  status TEXT NOT NULL,
  source TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  universe_count INTEGER NOT NULL DEFAULT 0,
  scanned_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT
);

CREATE INDEX IF NOT EXISTS idx_scan_runs_finished
  ON scan_runs (finished_at DESC);

CREATE TABLE IF NOT EXISTS watchlist (
  symbol TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS scan_pool (
  symbol TEXT PRIMARY KEY,
  added_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chart_notes (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  price REAL NOT NULL,
  label TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chart_notes_symbol
  ON chart_notes (symbol, created_at DESC);
