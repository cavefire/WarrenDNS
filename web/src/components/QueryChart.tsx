import { useMemo, useRef, useState } from 'react';
import { fmtNumber, type Bucket } from '../api';

type Bin = { start: number; allowed: number; blocked: number };

// per-minute buckets -> max ~96 bars
function binify(series: Bucket[], hours: number): { bins: Bin[]; minutes: number } {
  const minutes = hours <= 1 ? 1 : hours <= 6 ? 5 : 15;
  const bins: Bin[] = [];
  for (const b of series) {
    const start = Math.floor(b.minute / minutes) * minutes;
    let bin = bins[bins.length - 1];
    if (!bin || bin.start !== start) {
      bin = { start, allowed: 0, blocked: 0 };
      bins.push(bin);
    }
    bin.allowed += b.total - b.blocked;
    bin.blocked += b.blocked;
  }
  return { bins, minutes };
}

function niceMax(v: number) {
  if (v <= 4) return 4;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

const time = (minute: number) => new Date(minute * 60_000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// only round the top corners
function topRounded(x: number, y: number, w: number, h: number, r: number) {
  r = Math.min(r, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

export default function QueryChart({ series, hours }: { series: Bucket[]; hours: number }) {
  const { bins, minutes } = useMemo(() => binify(series, hours), [series, hours]);
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const W = 1000,
    H = 220,
    L = 44,
    B = 22,
    T = 8;
  const max = niceMax(Math.max(1, ...bins.map((b) => b.allowed + b.blocked)));
  const plotW = W - L,
    plotH = H - B - T;
  const slot = plotW / Math.max(bins.length, 1);
  const barW = Math.max(1, slot - 2);
  const y = (v: number) => T + plotH - (v / max) * plotH;
  const totalAllowed = bins.reduce((s, b) => s + b.allowed, 0);
  const totalBlocked = bins.reduce((s, b) => s + b.blocked, 0);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => max * f);
  const labelEvery = Math.ceil(bins.length / 6);
  const h = hover !== null ? bins[hover] : null;

  return (
    <div className='flex flex-col gap-2.5'>
      <div className='flex flex-wrap items-center gap-2.5 justify-between'>
        <div className='flex flex-wrap gap-[18px] text-[13px] text-muted [&_b]:text-fg [&_b]:tabular-nums' aria-label='Legend'>
          <span>
            <span className='mr-1.5 inline-block size-2.5 rounded-[2px] align-[-1px] bg-series-allowed' />
            Allowed <b>{fmtNumber(totalAllowed)}</b>
          </span>
          <span>
            <span className='mr-1.5 inline-block size-2.5 rounded-[2px] align-[-1px] bg-series-blocked' />
            Blocked <b>{fmtNumber(totalBlocked)}</b>
          </span>
          <span className='text-muted text-small'>per {minutes === 1 ? 'minute' : `${minutes} minutes`}</span>
        </div>
        <button className='btn btn-ghost btn-sm' onClick={() => setTable(!table)}>
          {table ? 'Show chart' : 'Show table'}
        </button>
      </div>
      {table ? (
        <div className='overflow-x-auto max-h-[260px] overflow-y-auto'>
          <table className='tbl'>
            <thead>
              <tr>
                <th>Time</th>
                <th className='text-right tabular-nums'>Allowed</th>
                <th className='text-right tabular-nums'>Blocked</th>
              </tr>
            </thead>
            <tbody>
              {[...bins]
                .reverse()
                .filter((b) => b.allowed + b.blocked > 0)
                .map((b) => (
                  <tr key={b.start}>
                    <td>{time(b.start)}</td>
                    <td className='text-right tabular-nums'>{b.allowed}</td>
                    <td className='text-right tabular-nums'>{b.blocked}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className='relative' ref={ref} onMouseLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} className='block w-full overflow-visible' role='img' aria-label={`Queries over the last ${hours} hours: ${totalAllowed} allowed, ${totalBlocked} blocked`}>
            {ticks.map((t) => (
              <g key={t}>
                <line className='stroke-[#ececee]' x1={L} x2={W} y1={y(t)} y2={y(t)} />
                <text className='fill-faint text-[11px] tabular-nums' x={L - 8} y={y(t) + 4} textAnchor='end'>
                  {fmtNumber(Math.round(t))}
                </text>
              </g>
            ))}
            {bins.map((b, i) => {
              const x = L + i * slot + 1;
              const a = b.allowed,
                bl = b.blocked;
              const yA = y(a),
                yB = y(a + bl);
              const dim = hover !== null && hover !== i ? 0.45 : 1;
              return (
                <g key={b.start} opacity={dim}>
                  {a > 0 && <path d={bl > 0 ? `M${x},${y(0)}V${yA}H${x + barW}V${y(0)}Z` : topRounded(x, yA, barW, y(0) - yA, 4)} fill='var(--color-series-allowed)' />}
                  {bl > 0 && <path d={topRounded(x, yB, barW, Math.max(1, yA - yB - (a > 0 ? 2 : 0)), 4)} fill='var(--color-series-blocked)' />}
                  {i % labelEvery === 0 && (
                    <text className='fill-faint text-[11px] tabular-nums' x={x + barW / 2} y={H - 4} textAnchor='middle'>
                      {time(b.start)}
                    </text>
                  )}
                  <rect x={L + i * slot} y={T} width={slot} height={plotH} fill='transparent' onMouseEnter={() => setHover(i)} />
                </g>
              );
            })}
          </svg>
          {h && hover !== null && ref.current && (
            <div
              className='pointer-events-none absolute z-5 min-w-[150px] rounded-md border border-line bg-surface px-2.5 py-2 text-small shadow-[0_4px_14px_rgba(0,0,0,.12)]'
              style={{ left: Math.min(((L + hover * slot) / W) * ref.current.clientWidth + 12, ref.current.clientWidth - 170), top: 8 }}
            >
              <div className='mb-1 font-semibold'>
                {time(h.start)}
                {minutes > 1 && ` - ${time(h.start + minutes)}`}
              </div>
              <div className='flex items-center justify-between gap-2'>
                <span>
                  <span className='mr-1.5 inline-block size-2.5 rounded-[2px] align-[-1px] bg-series-allowed' />
                  Allowed
                </span>
                <b>{h.allowed.toLocaleString()}</b>
              </div>
              <div className='flex items-center justify-between gap-2'>
                <span>
                  <span className='mr-1.5 inline-block size-2.5 rounded-[2px] align-[-1px] bg-series-blocked' />
                  Blocked
                </span>
                <b>{h.blocked.toLocaleString()}</b>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
