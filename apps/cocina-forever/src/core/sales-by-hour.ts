import { resolveId, type Libro } from './libro.js';

export interface HourSales { id: number; hours: number[]; weekdays: number[]; units: number; bestStart: number; bestEnd: number }
export function salesByHour(ventas: Libro['ventas'], tz = 'Europe/Madrid', now = Date.now()): HourSales[] {
  const cutoff = now / 1000 - 28 * 86400;
  const names = new Map<string, number>();
  const out = new Map<number, HourSales>();
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', weekday: 'short', hourCycle: 'h23' });
  for (const v of ventas) {
    const id = resolveId(v, {}, names);
    const time = v.tventa ?? v.t;
    if (!id || time < cutoff || time > now / 1000) continue;
    let s = out.get(id);
    if (!s) { s = { id, hours: Array(24).fill(0), weekdays: Array(7).fill(0), units: 0, bestStart: 0, bestEnd: 3 }; out.set(id, s); }
    const parts = formatter.formatToParts(new Date(time * 1000));
    const hour = Number(parts.find((p) => p.type === 'hour')?.value);
    const day = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(parts.find((p) => p.type === 'weekday')?.value ?? '');
    s.hours[hour] = (s.hours[hour] ?? 0) + v.cant; if (day >= 0) s.weekdays[day] = (s.weekdays[day] ?? 0) + v.cant; s.units += v.cant;
  }
  for (const s of out.values()) { let best = -1; for (let h = 0; h < 24; h++) { const n = [0,1,2].reduce((a, d) => a + (s.hours[(h+d)%24] ?? 0), 0); const firstHourSales = s.hours[h] ?? 0; const bestFirstHourSales = s.hours[s.bestStart] ?? 0; if (n > best || (n === best && firstHourSales > bestFirstHourSales)) { best = n; s.bestStart = h; s.bestEnd = (h+3)%24; } } }
  return [...out.values()].sort((a,b) => b.units-a.units);
}
