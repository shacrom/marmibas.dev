/** Formats copper as WoW money: `12o 34p 56c` (oro, plata, cobre). */
export function formatMoney(copper: number | null | undefined): string {
  if (copper === null || copper === undefined || !Number.isFinite(copper)) return '—';
  const negative = copper < 0;
  let c = Math.round(Math.abs(copper));
  const gold = Math.floor(c / 10000);
  c -= gold * 10000;
  const silver = Math.floor(c / 100);
  const cop = c - silver * 100;
  const parts: string[] = [];
  if (gold) parts.push(`${gold.toLocaleString('es-ES')}o`);
  if (silver || (gold && cop)) parts.push(`${silver}p`);
  if (cop || parts.length === 0) parts.push(`${cop}c`);
  return (negative ? '−' : '') + parts.join(' ');
}
