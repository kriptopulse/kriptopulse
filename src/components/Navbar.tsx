import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Activity, KeyRound, Lock, Menu, Search, ShieldCheck, Wifi, WifiOff, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useMarket } from '../context/MarketContext';
import {
  fetchAuthStatus,
  getAdminToken,
  isCloudWorkerConfigured,
  setAdminToken,
} from '../services/workerApi';

export function Navbar() {
  const { connectionState, availableSymbols } = useMarket();
  const [quickQuery, setQuickQuery] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [tokenInput, setTokenInput] = useState(() => getAdminToken());
  const [authStatus, setAuthStatus] = useState<{ protected: boolean; authorized: boolean }>({
    protected: false,
    authorized: true,
  });
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (!isCloudWorkerConfigured()) return;
    fetchAuthStatus().then(setAuthStatus);
  }, []);

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = quickQuery.trim().toUpperCase();
    if (!cleaned) return;
    const target = cleaned.endsWith('USDT') ? cleaned : `${cleaned}USDT`;
    const match =
      availableSymbols.find((s) => s === target) ??
      availableSymbols.find((s) => s.startsWith(cleaned)) ??
      target;
    setQuickQuery('');
    setMobileMenuOpen(false);
    navigate(`/coin/${match}`);
  };

  const statusMeta = {
    connected: {
      label: 'Binance Canlı',
      dot: 'bg-emerald-400',
      text: 'text-emerald-400',
      Icon: Wifi,
    },
    connecting: {
      label: 'Bağlanıyor...',
      dot: 'bg-amber-400 animate-pulse',
      text: 'text-amber-400',
      Icon: Wifi,
    },
    reconnecting: {
      label: 'Yeniden Bağlanıyor',
      dot: 'bg-amber-400 animate-pulse',
      text: 'text-amber-400',
      Icon: Wifi,
    },
    disconnected: {
      label: 'Çevrimdışı',
      dot: 'bg-rose-400',
      text: 'text-rose-400',
      Icon: WifiOff,
    },
  }[connectionState];

  const StatusIcon = statusMeta.Icon;

  return (
    <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-[#090d16]/95 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex items-center gap-6">
          <Link to="/" className="flex items-center gap-2.5 group">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400 to-orange-500 text-slate-950 shadow-lg shadow-amber-500/20">
              <Activity size={20} strokeWidth={2.5} />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-base font-bold tracking-tight text-white group-hover:text-amber-300 transition-colors">
                  KriptoPulse
                </span>
                <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-300 border border-amber-400/20">
                  Binance
                </span>
              </div>
              <p className="hidden text-[11px] text-slate-400 sm:block">
                Canlı Piyasa & Al/Sat Sinyal Motoru
              </p>
            </div>
          </Link>

          <nav className="hidden md:flex items-center gap-1 text-sm">
            <Link
              to="/"
              className={`rounded-lg px-3 py-1.5 font-medium transition-colors ${
                location.pathname === '/'
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
              }`}
            >
              Piyasa & Sinyaller
            </Link>
            <Link
              to="/coin/BTCUSDT"
              className={`rounded-lg px-3 py-1.5 font-medium transition-colors ${
                location.pathname.startsWith('/coin/')
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
              }`}
            >
              Grafik Analizi
            </Link>
          </nav>
        </div>

        <div className="flex items-center gap-2.5">
          <form onSubmit={handleSearchSubmit} className="relative hidden sm:block">
            <Search
              size={15}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
            />
            <input
              type="text"
              value={quickQuery}
              onChange={(e) => setQuickQuery(e.target.value)}
              placeholder="Hızlı coin git (ör. BTC, SOL)"
              className="h-9 w-56 rounded-lg border border-slate-800 bg-slate-900/90 pl-9 pr-3 text-xs text-slate-200 placeholder:text-slate-500 focus:border-amber-400/60 focus:outline-none focus:ring-1 focus:ring-amber-400/30 transition-all"
            />
          </form>

          <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1.5 text-xs">
            <span className={`h-2 w-2 rounded-full ${statusMeta.dot}`} />
            <StatusIcon size={13} className={statusMeta.text} />
            <span className={`hidden sm:inline font-medium ${statusMeta.text}`}>
              {statusMeta.label}
            </span>
          </div>

          {isCloudWorkerConfigured() && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setAuthOpen((v) => !v)}
                title={
                  authStatus.protected
                    ? authStatus.authorized
                      ? 'Yönetici yetkisi aktif'
                      : 'Yönetici anahtarı gerekli'
                    : 'Yönetici anahtarı (opsiyonel)'
                }
                className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                  authStatus.protected && !authStatus.authorized
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                    : authStatus.protected && authStatus.authorized
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-slate-800 bg-slate-900/90 text-slate-400 hover:text-white'
                }`}
              >
                {authStatus.protected && !authStatus.authorized ? (
                  <Lock size={13} />
                ) : authStatus.protected && authStatus.authorized ? (
                  <ShieldCheck size={13} />
                ) : (
                  <KeyRound size={13} />
                )}
              </button>

              {authOpen && (
                <div className="absolute right-0 top-11 z-50 w-72 rounded-xl border border-slate-700 bg-slate-950 p-3.5 shadow-2xl space-y-2.5">
                  <div className="text-xs font-bold text-white">Yönetici Anahtarı (ADMIN_TOKEN)</div>
                  <p className="text-[11px] text-slate-400 leading-snug">
                    {authStatus.protected
                      ? 'Bu sunucuda yazma işlemleri korumalıdır. Değişiklik yapmak için token girin.'
                      : 'Sunucuda ADMIN_TOKEN aktif değil. Koruma eklendiğinde buradan giriş yapabilirsiniz.'}
                  </p>
                  <input
                    type="password"
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder="Admin token..."
                    className="h-8 w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 text-xs text-white placeholder:text-slate-500 focus:border-amber-400/60 focus:outline-none"
                  />
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        setAdminToken('');
                        setTokenInput('');
                        setAuthStatus(await fetchAuthStatus());
                        setAuthOpen(false);
                      }}
                      className="rounded-lg border border-slate-800 px-2.5 py-1 text-[11px] text-slate-400 hover:text-white"
                    >
                      Temizle
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        setAdminToken(tokenInput);
                        const st = await fetchAuthStatus();
                        setAuthStatus(st);
                        if (st.authorized || !st.protected) setAuthOpen(false);
                      }}
                      className="rounded-lg bg-amber-400 px-3 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-300"
                    >
                      Kaydet
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-label="Menüyü aç/kapat"
            className="inline-flex md:hidden h-9 w-9 items-center justify-center rounded-lg border border-slate-800 bg-slate-900/90 text-slate-300 hover:text-white"
          >
            {mobileMenuOpen ? <X size={18} /> : <Menu size={18} />}
          </button>
        </div>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="md:hidden border-t border-slate-800/80 bg-[#090d16] px-4 py-3 space-y-3">
          <form onSubmit={handleSearchSubmit} className="relative sm:hidden">
            <Search
              size={15}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
            />
            <input
              type="text"
              value={quickQuery}
              onChange={(e) => setQuickQuery(e.target.value)}
              placeholder="Hızlı coin git (ör. BTC, SOL)"
              className="h-9 w-full rounded-lg border border-slate-800 bg-slate-900/90 pl-9 pr-3 text-xs text-slate-200 placeholder:text-slate-500 focus:border-amber-400/60 focus:outline-none"
            />
          </form>
          <nav className="flex flex-col gap-1 text-sm">
            <Link
              to="/"
              onClick={() => setMobileMenuOpen(false)}
              className={`rounded-lg px-3 py-2 font-medium transition-colors ${
                location.pathname === '/'
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-300 hover:bg-slate-800/60'
              }`}
            >
              Piyasa & Sinyaller
            </Link>
            <Link
              to="/coin/BTCUSDT"
              onClick={() => setMobileMenuOpen(false)}
              className={`rounded-lg px-3 py-2 font-medium transition-colors ${
                location.pathname.startsWith('/coin/')
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-300 hover:bg-slate-800/60'
              }`}
            >
              Grafik Analizi
            </Link>
          </nav>
        </div>
      )}
    </header>
  );
}
