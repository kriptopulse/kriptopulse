import { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Navbar } from './components/Navbar';
import { MarketDashboard } from './pages/MarketDashboard';
import { MarketProvider } from './context/MarketContext';
import { useWatchlist } from './hooks/useWatchlist';

const CoinDetail = lazy(() =>
  import('./pages/CoinDetail').then((mod) => ({ default: mod.CoinDetail }))
);

function AppRoutes() {
  const { watchlist, toggleWatchlist, isWatched } = useWatchlist();

  return (
    <div className="min-h-screen bg-[#090d16] text-slate-100 flex flex-col">
      <Navbar />
      <div className="flex-1">
        <Suspense
          fallback={
            <div className="mx-auto max-w-[1440px] px-4 py-12 text-center text-sm text-slate-400">
              Sayfa yükleniyor...
            </div>
          }
        >
          <Routes>
            <Route
              path="/"
              element={
                <MarketDashboard
                  watchlist={watchlist}
                  toggleWatchlist={toggleWatchlist}
                  isWatched={isWatched}
                />
              }
            />
            <Route
              path="/coin/:symbol"
              element={
                <CoinDetail
                  isWatched={isWatched}
                  toggleWatchlist={toggleWatchlist}
                />
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </div>

      <footer className="border-t border-slate-800/70 bg-[#070a12] py-4 px-4 sm:px-6 text-xs text-slate-500">
        <div className="mx-auto max-w-[1440px] flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong className="text-slate-300">KriptoPulse</strong> • Canlı Binance WebSocket &
            Cloudflare D1 Sinyal Motoru
          </span>
          <span>
            Teknik analiz ve bilgilendirme amaçlıdır; yatırım tavsiyesi değildir.
          </span>
        </div>
      </footer>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <MarketProvider>
        <AppRoutes />
      </MarketProvider>
    </BrowserRouter>
  );
}

export default App;
