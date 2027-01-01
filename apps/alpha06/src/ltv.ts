// Alpha06's configured market tokens use 18 decimals. Oracle feeds have
// independent scales. Mirror LibRiskMath's debt-up and collateral-down rounding.
export const scale = 10n ** 18n
export type Price = readonly [bigint, number]
export type Prices = { debt: Price; pledge: Price }
const ceil = (a: bigint, b: bigint) => (a + b - 1n) / b
const unit = (p: Price) => 10n ** BigInt(p[1])
export function priced(p: Price) {
  return p[0] > 0n && Number.isInteger(p[1]) && p[1] >= 0 && p[1] <= 77
}
export function openingRange(cap: bigint, line: number, tiered: boolean, minimumHealth: bigint) {
  const required = tiered ? scale : minimumHealth
  if (required <= 0n || cap < 0n || cap > 10000n || line <= 0 || line > 10000) return
  const byHealth = (BigInt(line) * scale) / required
  return { required, upper: cap < byHealth ? cap : byHealth }
}
export function draftMetrics(p: Prices, a: bigint, c: bigint, line: number) {
  if (a <= 0n || c <= 0n || !priced(p.debt) || !priced(p.pledge) || line <= 0 || line > 10000) return
  const debt = ceil(a * p.debt[0], unit(p.debt))
  const value = (c * p.pledge[0]) / unit(p.pledge)
  if (!value) return
  const adjusted = (value * BigInt(line)) / 10000n
  return {
    // LibRiskMath.ltvBps rounds up. Use one ratio for display and cap checks.
    target: ceil(debt * 10000n, value),
    hf: (adjusted * scale) / debt,
    debt,
    value,
  }
}
export function draftLtvLabel(bps: bigint) {
  return String(bps / 100n) + '.' + String(bps % 100n).padStart(2, '0') + '%'
}

export function healthLabel(hf: bigint) {
  const hundredths = (hf * 100n) / scale
  return hundredths === 0n && hf > 0n
    ? '<0.01'
    : String(hundredths / 100n) + '.' + String(hundredths % 100n).padStart(2, '0')
}

// Apply both rounding steps in the health check as well as the LTV target.
// Even at the same nominal percentage they can differ by a smallest unit.
export function targetAmount(
  p: Prices,
  fixedLoan: boolean,
  fixed: bigint,
  bps: bigint,
  bounds?: { required: bigint; line: number },
) {
  if (!priced(p.debt) || !priced(p.pledge) || fixed <= 0n || bps < 1n || bps > 10000n) return
  if (bounds && (!bounds.required || !bounds.line)) return
  let n: bigint
  if (fixedLoan) {
    const debt = ceil(fixed * p.debt[0], unit(p.debt))
    let needed = ceil(debt * 10000n, bps)
    if (bounds) {
      const floor = ceil(ceil(debt * bounds.required, scale) * 10000n, BigInt(bounds.line))
      if (needed < floor) needed = floor
    }
    n = ceil(needed * unit(p.pledge), p.pledge[0])
  } else {
    const value = (fixed * p.pledge[0]) / unit(p.pledge)
    let allowed = (value * bps) / 10000n
    if (bounds) {
      const maximum = (((value * BigInt(bounds.line)) / 10000n) * scale) / bounds.required
      if (allowed > maximum) allowed = maximum
    }
    n = (allowed * unit(p.debt)) / p.debt[0]
  }
  if (n > 0n && n < 10n ** 54n) return n
}
export function orderLower(p: Prices, minimum: bigint, c: bigint) {
  const m = draftMetrics(p, minimum, c, 10000)
  return m ? ceil(m.debt * 10000n, m.value) : 1n
}

export async function openingHealth(
  read: (name: string, ...args: unknown[]) => Promise<unknown>,
  loan: string,
  a: bigint,
  pledge: string,
  c: bigint,
  line?: number,
) {
  if (!line || line < 0 || line > 10000) return
  try {
    const [debt, value] = (await Promise.all([
      read('getNumeraireValue', loan, a, true),
      read('getNumeraireValue', pledge, c, false),
    ])) as bigint[]
    if (debt > 0n && value > 0n) return (((value * BigInt(line)) / 10000n) * scale) / debt
  } catch {
    /* The optional estimate never substitutes for opening checks. */
  }
}
export const healthTextAtOpen = (hf?: bigint) => (hf === undefined ? 'Unavailable' : healthLabel(hf))

export function thresholdPrice(a: bigint, c: bigint, line: number) {
  if (a > 0n && c > 0n && line > 0 && line <= 10000) return ceil(a * 10000n * scale, c * BigInt(line))
}
export function afterFall(p: Prices, a: bigint, c: bigint, line: number, percent: number) {
  if (!Number.isInteger(percent) || percent <= 0 || percent >= 100) return
  return draftMetrics({ ...p, pledge: [(p.pledge[0] * BigInt(100 - percent)) / 100n, p.pledge[1]] }, a, c, line)
}

// Partial repayment settles accrued interest and starts a new interest period.
// Its base is the health of the principal alone, using the loan's stored line.
export function positionAmount(adding: boolean, base: bigint, size: bigint, target: bigint) {
  if (!base || target <= base || size <= 0n) return
  const n = adding ? ceil(size * (target - base), base) : size - (size * base) / target
  if (n > 0n && (adding || n < size) && n < 10n ** 54n) return n
}
export function positionEstimate(adding: boolean, base: bigint, size: bigint, n: bigint) {
  if (base > 0n && size > 0n && n > 0n && (adding || n < size))
    return adding ? (base * (size + n)) / size : (base * size) / (size - n)
}

export function riskBand(value: number | undefined, upper: number) {
  if (value === undefined) return 'empty'
  if (value > upper) return 'over'
  return value >= upper - 1000 ? 'near' : 'below'
}

// Space quick choices below the current ceiling. Never select one on the user's behalf.
export function ltvChoices(upper: number) {
  if (!Number.isSafeInteger(upper) || upper < 2 || upper > 10000) return []
  return [...new Set([50, 75, 90].map(part => Math.floor(upper * part / 100)))].filter(x => x > 0)
}
