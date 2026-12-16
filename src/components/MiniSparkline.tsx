interface MiniSparklineProps {
  values: number[];
  width?: number;
  height?: number;
}

export function MiniSparkline({ values, width = 96, height = 28 }: MiniSparklineProps) {
  if (values.length < 2) {
    return <div style={{ width, height }} className="bg-slate-800/40 rounded" />;
  }

  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const pad = 2;

  const points = values.map((v, idx) => {
    const x = (idx / (values.length - 1)) * (width - pad * 2) + pad;
    const y = height - pad - ((v - min) / range) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const isUp = values[values.length - 1] >= values[0];
  const strokeColor = isUp ? '#34d399' : '#fb7185';
  const fillColor = isUp ? 'rgba(52, 211, 153, 0.12)' : 'rgba(251, 113, 133, 0.12)';

  const areaPoints = `${pad},${height - pad} ${points.join(' ')} ${width - pad},${height - pad}`;

  return (
    <svg width={width} height={height} className="overflow-visible">
      <polygon points={areaPoints} fill={fillColor} />
      <polyline
        fill="none"
        stroke={strokeColor}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points.join(' ')}
      />
    </svg>
  );
}
