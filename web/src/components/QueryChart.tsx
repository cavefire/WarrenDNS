import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button, Table } from '@cloudflare/kumo';
import { ChartBarIcon, TableIcon } from '@phosphor-icons/react';
import { fmtNumber, type Bucket } from '../api';

type Bin = { start: number; allowed: number; blocked: number };

// both >= 3:1 on the card in light and dark (allowed 3.7/5.2, blocked 4.7/4.0)
// blocked is hatched so it's not just hue
export const SERIES = {
  allowed: 'oklch(0.62 0.17 255)',
  blocked: 'oklch(0.58 0.2 25)',
} as const;

// safe inside url(#…)
const usePatternId = () => `hatch${useId().replace(/[^\w-]/g, '')}`;

function Hatch({ id }: { id: string }) {
  return (
    <pattern id={id} patternUnits='userSpaceOnUse' width='6' height='6' patternTransform='rotate(45)'>
      <rect width='6' height='6' fill={SERIES.blocked} />
      <rect width='2' height='6' fill='var(--color-kumo-base)' opacity='0.55' />
    </pattern>
  );
}

function Swatch({ series }: { series: keyof typeof SERIES }) {
  const id = usePatternId();
  return (
    <svg className='mr-1.5 inline-block size-2.5 rounded-xs align-[-1px]' viewBox='0 0 10 10' aria-hidden>
      {series === 'blocked' && (
        <defs>
          <Hatch id={id} />
        </defs>
      )}
      <rect width='10' height='10' fill={series === 'blocked' ? `url(#${id})` : SERIES.allowed} />
    </svg>
  );
}

// per-minute buckets -> ~96 bars max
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

function topRounded(x: number, y: number, w: number, h: number, r: number) {
  r = Math.min(r, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

export default function QueryChart({ series, hours }: { series: Bucket[]; hours: number }) {
  const { bins, minutes } = useMemo(() => binify(series, hours), [series, hours]);
  const [hover, setHover] = useState<number | null>(null);
  const hatch = usePatternId();
  const [table, setTable] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // real pixels so axis text stays 11px
  const [W, setW] = useState(1000);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(300, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [table]);
  const H = 220,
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
  const labelEvery = Math.ceil(bins.length / Math.max(2, Math.min(6, Math.floor(W / 110))));
  const h = hover !== null ? bins[hover] : null;

  return (
    <div className='flex flex-col gap-2.5'>
      <div className='flex flex-wrap items-center justify-between gap-2.5'>
        <div className='flex flex-wrap items-center gap-4.5 text-kumo-subtle [&_b]:font-medium [&_b]:text-kumo-default [&_b]:tabular-nums' aria-label='Legend'>
          <span>
            <Swatch series='allowed' />
            Allowed <b>{fmtNumber(totalAllowed)}</b>
          </span>
          <span>
            <Swatch series='blocked' />
            Blocked <b>{fmtNumber(totalBlocked)}</b>
          </span>
          <span className='text-sm'>per {minutes === 1 ? 'minute' : `${minutes} minutes`}</span>
        </div>
        <Button variant='ghost' size='sm' icon={table ? <ChartBarIcon /> : <TableIcon />} onClick={() => setTable(!table)}>
          {table ? 'Show chart' : 'Show table'}
        </Button>
      </div>
      {table ? (
        <div className='max-h-65 overflow-auto rounded-lg ring ring-kumo-line'>
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.Head>Time</Table.Head>
                <Table.Head className='text-right'>Allowed</Table.Head>
                <Table.Head className='text-right'>Blocked</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {[...bins]
                .reverse()
                .filter((b) => b.allowed + b.blocked > 0)
                .map((b) => (
                  <Table.Row key={b.start}>
                    <Table.Cell>{time(b.start)}</Table.Cell>
                    <Table.Cell className='text-right tabular-nums'>{fmtNumber(b.allowed)}</Table.Cell>
                    <Table.Cell className='text-right tabular-nums'>{fmtNumber(b.blocked)}</Table.Cell>
                  </Table.Row>
                ))}
            </Table.Body>
          </Table>
        </div>
      ) : (
        <div className='relative' ref={ref} onMouseLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} className='block w-full overflow-visible' role='img' aria-label={`Queries over the last ${hours} hours: ${totalAllowed} allowed, ${totalBlocked} blocked`}>
            <defs>
              <Hatch id={hatch} />
            </defs>
            {ticks.map((t) => (
              <g key={t}>
                <line stroke={t === 0 ? 'var(--color-kumo-line)' : 'var(--color-kumo-hairline)'} x1={L} x2={W} y1={y(t)} y2={y(t)} />
                <text fill='var(--text-color-kumo-subtle)' className='text-[11px] tabular-nums' x={L - 8} y={y(t) + 4} textAnchor='end'>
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
                  {a > 0 && <path d={bl > 0 ? `M${x},${y(0)}V${yA}H${x + barW}V${y(0)}Z` : topRounded(x, yA, barW, y(0) - yA, 4)} fill={SERIES.allowed} />}
                  {bl > 0 && <path d={topRounded(x, yB, barW, Math.max(1, yA - yB - (a > 0 ? 2 : 0)), 4)} fill={`url(#${hatch})`} />}
                  {i % labelEvery === 0 && (
                    <text fill='var(--text-color-kumo-subtle)' className='text-[11px] tabular-nums' x={x + barW / 2} y={H - 4} textAnchor='middle'>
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
              className='pointer-events-none absolute z-5 min-w-37.5 rounded-lg bg-kumo-base px-3 py-2 text-sm shadow-lg ring ring-kumo-line'
              style={{ left: Math.min(((L + hover * slot) / W) * ref.current.clientWidth + 12, ref.current.clientWidth - 170), top: 8 }}
            >
              <div className='mb-1 font-medium'>
                {time(h.start)}
                {minutes > 1 && ` – ${time(h.start + minutes)}`}
              </div>
              <div className='flex items-center justify-between gap-2'>
                <span>
                  <Swatch series='allowed' />
                  Allowed
                </span>
                <b className='font-medium tabular-nums'>{h.allowed.toLocaleString()}</b>
              </div>
              <div className='flex items-center justify-between gap-2'>
                <span>
                  <Swatch series='blocked' />
                  Blocked
                </span>
                <b className='font-medium tabular-nums'>{h.blocked.toLocaleString()}</b>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
