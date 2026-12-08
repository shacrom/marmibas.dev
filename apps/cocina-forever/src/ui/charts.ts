/**
 * Small dependency-free charts for the «📈 Gráficos» tab. Bar charts are HTML (text stays
 * readable on a phone); the time and scatter charts are inline SVG. All functions return markup.
 */
import { moneyHtml, moneyLabel, moneySvg } from '../core/money.js';
import type { DailySeries } from '../core/stats.js';

const SERIES_COLORS = ['#f8b700', '#6fb3ff', '#3fd16b', '#ff8f4e', '#c792ea', '#7d7060'];

export function esc(text: string | number): string {
  return String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function emptyChart(message: string): string {
  return `<p class="chart-empty">${esc(message)}</p>`;
}

export interface Bar {
  label: string;
  value: number;
  /** Optional second value drawn as a thin bar under the first (e.g. the app's estimate). */
  compare?: number | null;
  note?: string;
}

/** Horizontal bars, in the given order. Negative values grow left from a zero line. */
export function barChart(bars: Bar[], opts: { compareLabel?: string; valueLabel?: string } = {}): string {
  if (bars.length === 0) return emptyChart('Sin datos todavía.');
  const values = bars.flatMap((b) => [b.value, b.compare ?? 0]);
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const span = max - min || 1;
  const zero = (-min / span) * 100;
  const bar = (v: number, cls: string) => {
    const w = (Math.abs(v) / span) * 100;
    const left = v >= 0 ? zero : zero - w;
    return `<span class="hbar ${cls} ${v < 0 ? 'neg' : ''}" style="left:${left.toFixed(2)}%;width:${Math.max(w, 0.4).toFixed(2)}%"></span>`;
  };
  const legend =
    opts.compareLabel && bars.some((b) => b.compare !== undefined)
      ? `<p class="chart-legend"><span class="key key-main"></span>${esc(opts.valueLabel ?? 'Real')} <span class="key key-cmp"></span>${esc(opts.compareLabel)}</p>`
      : '';
  return `${legend}<ul class="hbars">${bars
    .map(
      (b) => `<li>
      <span class="hbar-label">${esc(b.label)}</span>
      <span class="hbar-track">${min < 0 ? `<span class="hbar-zero" style="left:${zero.toFixed(2)}%"></span>` : ''}${bar(b.value, 'main')}${
        b.compare !== undefined && b.compare !== null ? bar(b.compare, 'cmp') : ''
      }</span>
      <span class="hbar-value ${b.value < 0 ? 'neg' : ''}">${moneyHtml(b.value)}${
        b.compare !== undefined ? `<small>${b.compare === null ? 'sin estimación' : moneyHtml(b.compare)}</small>` : ''
      }</span>
    </li>`
    )
    .join('')}</ul>`;
}

/** Stacked columns of profit per day; losses stack below the zero line. */
export function dailyChart(daily: DailySeries): string {
  if (daily.days.length === 0) return emptyChart('Sin ventas en este periodo.');
  const W = 360;
  const H = 200;
  const pad = { l: 8, r: 8, t: 10, b: 24 };
  const n = daily.days.length;
  let top = 0;
  let bottom = 0;
  for (let i = 0; i < n; i++) {
    let pos = 0;
    let neg = 0;
    for (const s of daily.series) {
      const v = s.values[i] ?? 0;
      if (v >= 0) pos += v;
      else neg += v;
    }
    top = Math.max(top, pos);
    bottom = Math.min(bottom, neg);
  }
  const span = top - bottom || 1;
  const plotH = H - pad.t - pad.b;
  const y = (v: number) => pad.t + ((top - v) / span) * plotH;
  const slot = (W - pad.l - pad.r) / n;
  const bw = Math.max(2, Math.min(28, slot * 0.7));
  const rects: string[] = [];
  daily.days.forEach((day, i) => {
    let pos = 0;
    let neg = 0;
    const x = pad.l + i * slot + (slot - bw) / 2;
    daily.series.forEach((s, si) => {
      const v = s.values[i] ?? 0;
      if (v === 0) return;
      const from = v >= 0 ? pos : neg;
      const to = from + v;
      if (v >= 0) pos = to;
      else neg = to;
      const y1 = y(Math.max(from, to));
      const h = Math.max(0.5, Math.abs(y(from) - y(to)));
      rects.push(
        `<rect x="${x.toFixed(1)}" y="${y1.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="${color(si, s.key)}"><title>${esc(
          `${day} · ${s.name}: ${moneyLabel(v)}`
        )}</title></rect>`
      );
    });
  });
  const labelEvery = Math.ceil(n / 6);
  const labels = daily.days
    .map((d, i) =>
      i % labelEvery === 0 || i === n - 1
        ? `<text x="${(pad.l + i * slot + slot / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(shortDay(d))}</text>`
        : ''
    )
    .join('');
  const zeroY = y(0).toFixed(1);
  const legend = daily.series
    .map((s, si) => `<span><span class="key" style="background:${color(si, s.key)}"></span>${esc(s.name)}</span>`)
    .join('');
  return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Beneficio por día">
    <line x1="${pad.l}" x2="${W - pad.r}" y1="${zeroY}" y2="${zeroY}" class="axis"/>
    ${rects.join('')}${labels}
    <text x="${W - pad.r}" y="${pad.t + 2}" text-anchor="end" class="max">${moneySvg(top)}</text>
  </svg><p class="chart-legend series">${legend}</p>`;
}

function color(index: number, key: string): string {
  if (key === 'otros') return SERIES_COLORS[SERIES_COLORS.length - 1] as string;
  return SERIES_COLORS[index % (SERIES_COLORS.length - 1)] as string;
}

function shortDay(day: string): string {
  const [, m, d] = day.split('-');
  return `${Number(d)}/${Number(m)}`;
}

export interface ScatterPoint {
  label: string;
  /** Units sold. */
  x: number;
  /** Profit per dish. */
  y: number;
  /** Total profit, sets the bubble size. */
  size: number;
}

/** Profit per dish (y) vs units sold (x); bubble area follows total profit. */
export function scatterChart(points: ScatterPoint[]): string {
  if (points.length === 0) return emptyChart('Sin ventas en este periodo.');
  const W = 360;
  const H = 220;
  const pad = { l: 22, r: 22, t: 30, b: 26 };
  const maxX = Math.max(1, ...points.map((p) => p.x));
  const maxY = Math.max(0, ...points.map((p) => p.y));
  const minY = Math.min(0, ...points.map((p) => p.y));
  const spanY = maxY - minY || 1;
  const maxSize = Math.max(1, ...points.map((p) => Math.abs(p.size)));
  const px = (x: number) => pad.l + (x / maxX) * (W - pad.l - pad.r);
  const py = (v: number) => pad.t + ((maxY - v) / spanY) * (H - pad.t - pad.b);
  const dots = points
    .map((p) => {
      const r = 3 + 11 * Math.sqrt(Math.abs(p.size) / maxSize);
      const cx = px(p.x);
      const cy = py(p.y);
      // Keep labels inside the chart: anchor them to the side away from the nearest edge.
      const anchor = cx < W * 0.25 ? 'start' : cx > W * 0.75 ? 'end' : 'middle';
      const tx = anchor === 'start' ? cx - r : anchor === 'end' ? cx + r : cx;
      const ty = cy - r - 3 < 12 ? cy + r + 11 : cy - r - 3;
      return `<g><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" class="${p.y < 0 ? 'neg' : 'pos'}"><title>${esc(
        `${p.label}: ${p.x} vendidos · ${moneyLabel(p.y)}/u · ${moneyLabel(p.size)} en total`
      )}</title></circle><text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="${anchor}">${esc(trim(p.label, 22))}</text></g>`;
    })
    .join('');
  return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Beneficio por plato frente a unidades vendidas">
    <line x1="${pad.l}" x2="${W - pad.r}" y1="${py(0).toFixed(1)}" y2="${py(0).toFixed(1)}" class="axis"/>
    <line x1="${pad.l}" x2="${pad.l}" y1="${pad.t}" y2="${H - pad.b}" class="axis"/>
    ${dots}
    <text x="${W - pad.r}" y="${H - 8}" text-anchor="end">${esc(`${maxX} vendidos →`)}</text>
    <text x="${pad.l}" y="12">↑ ${moneySvg(maxY)}/plato</text>
  </svg>`;
}

function trim(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
