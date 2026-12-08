type Unit = 'g' | 's' | 'c';

interface Money {
  negative: boolean;
  parts: { unit: Unit; value: number }[];
}

const LETTER: Record<Unit, string> = { g: 'o', s: 'p', c: 'c' };
const NAME: Record<Unit, string> = { g: 'oro', s: 'plata', c: 'cobre' };
const MINUS = '−';

/** Splits copper into gold/silver/copper, hiding leading zero units. Null when there is no value. */
function split(copper: number | null | undefined): Money | null {
  if (copper === null || copper === undefined || !Number.isFinite(copper)) return null;
  let c = Math.round(Math.abs(copper));
  const gold = Math.floor(c / 10000);
  c -= gold * 10000;
  const silver = Math.floor(c / 100);
  const cop = c - silver * 100;
  const parts: Money['parts'] = [];
  if (gold) parts.push({ unit: 'g', value: gold });
  if (silver || (gold && cop)) parts.push({ unit: 's', value: silver });
  if (cop || parts.length === 0) parts.push({ unit: 'c', value: cop });
  return { negative: copper < 0 && Math.round(Math.abs(copper)) > 0, parts };
}

function amount(value: number, unit: Unit): string {
  return unit === 'g' ? value.toLocaleString('es-ES') : String(value);
}

function join(m: Money, part: (value: string, unit: Unit) => string): string {
  return (m.negative ? MINUS : '') + m.parts.map((p) => part(amount(p.value, p.unit), p.unit)).join(' ');
}

/** Plain-text WoW money: `12o 34p 56c` (oro, plata, cobre). For exports, copies and SVG tooltips. */
export function formatMoney(copper: number | null | undefined): string {
  const m = split(copper);
  return m ? join(m, (v, u) => `${v}${LETTER[u]}`) : '—';
}

/** Spoken form for screen readers and tooltips: `9 oro 11 plata`. */
export function moneyLabel(copper: number | null | undefined): string {
  const m = split(copper);
  return m ? join(m, (v, u) => `${v} ${NAME[u]}`) : '—';
}

/** HTML money with gold/silver/copper coin icons, like the in-game money frame. */
export function moneyHtml(copper: number | null | undefined): string {
  const m = split(copper);
  if (!m) return '—';
  const label = moneyLabel(copper);
  const visible = join(m, (v, u) => `${v}<i class="coin coin-${u}"></i>`);
  return `<span class="money" title="${label}"><span aria-hidden="true">${visible}</span><span class="sr-only">${label}</span></span>`;
}

/** SVG `<text>` content with coloured coin glyphs (HTML cannot live inside SVG text). */
export function moneySvg(copper: number | null | undefined): string {
  const m = split(copper);
  return m ? join(m, (v, u) => `${v}<tspan class="coin-${u}">●</tspan>`) : '—';
}
