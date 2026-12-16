import type { SignalAction, TrendDirection } from '../types/crypto';
import { ArrowDownRight, ArrowUpRight, Minus, TrendingDown, TrendingUp } from 'lucide-react';

interface SignalBadgeProps {
  action: SignalAction;
  size?: 'sm' | 'md' | 'lg';
}

const ACTION_CONFIG: Record<
  SignalAction,
  { label: string; classes: string; icon: 'up' | 'down' | 'flat' }
> = {
  STRONG_BUY: {
    label: 'GÜÇLÜ AL',
    classes:
      'bg-emerald-500/20 text-emerald-300 border-emerald-400/40 shadow-[0_0_12px_rgba(16,185,129,0.18)]',
    icon: 'up',
  },
  BUY: {
    label: 'AL',
    classes: 'bg-emerald-500/12 text-emerald-400 border-emerald-500/30',
    icon: 'up',
  },
  NEUTRAL: {
    label: 'NÖTR',
    classes: 'bg-slate-700/40 text-slate-300 border-slate-600/50',
    icon: 'flat',
  },
  SELL: {
    label: 'SAT',
    classes: 'bg-rose-500/12 text-rose-400 border-rose-500/30',
    icon: 'down',
  },
  STRONG_SELL: {
    label: 'GÜÇLÜ SAT',
    classes:
      'bg-rose-500/20 text-rose-300 border-rose-400/40 shadow-[0_0_12px_rgba(244,63,94,0.18)]',
    icon: 'down',
  },
};

export function SignalBadge({ action, size = 'sm' }: SignalBadgeProps) {
  const cfg = ACTION_CONFIG[action];
  const sizeClass =
    size === 'lg'
      ? 'px-3.5 py-1.5 text-sm font-bold gap-1.5'
      : size === 'md'
      ? 'px-2.5 py-1 text-xs font-semibold gap-1'
      : 'px-2 py-0.5 text-[11px] font-semibold gap-1';

  const iconSize = size === 'lg' ? 16 : size === 'md' ? 14 : 12;

  return (
    <span
      className={`inline-flex items-center rounded-md border tracking-wide whitespace-nowrap ${cfg.classes} ${sizeClass}`}
    >
      {cfg.icon === 'up' && <ArrowUpRight size={iconSize} />}
      {cfg.icon === 'down' && <ArrowDownRight size={iconSize} />}
      {cfg.icon === 'flat' && <Minus size={iconSize} />}
      {cfg.label}
    </span>
  );
}

interface TrendBadgeProps {
  trend: TrendDirection;
  label?: string;
}

export function TrendBadge({ trend, label }: TrendBadgeProps) {
  if (trend === 'UPTREND') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300 whitespace-nowrap">
        <TrendingUp size={12} />
        {label ?? 'Yükseliş'}
      </span>
    );
  }
  if (trend === 'DOWNTREND') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/25 bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-300 whitespace-nowrap">
        <TrendingDown size={12} />
        {label ?? 'Düşüş'}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300 whitespace-nowrap">
      <Minus size={12} />
      {label ?? 'Yatay'}
    </span>
  );
}
