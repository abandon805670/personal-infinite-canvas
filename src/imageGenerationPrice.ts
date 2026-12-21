export function imageGenerationPrice(unitPrice: string | undefined, count: string): string | undefined {
  const amount = unitPrice?.trim() ?? ''
  const quantity = Number(count)
  const decimal = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(amount)
  if (!decimal || !Number.isFinite(Number(amount)) || !Number.isSafeInteger(quantity) || quantity <= 0) return

  const [, sign, whole, fraction = '', exponent = '0'] = decimal
  if (!whole && !fraction) return

  const total = BigInt(whole + fraction) * BigInt(quantity)
  if (total === 0n) return '0'
  if (sign === '-') return

  const digits = total.toString()
  const decimalPoint = digits.length + Number(exponent) - fraction.length
  if (!Number.isSafeInteger(decimalPoint)) return

  // Decimal arithmetic keeps configured sub-cent prices exact.
  const scientific = decimalPoint < -5 || decimalPoint > 21
  const point = scientific ? 1 : decimalPoint
  const integer = point > 0 ? digits.slice(0, point).padEnd(point, '0') : '0'
  const decimalDigits = (point > 0 ? digits.slice(point) : '0'.repeat(-point) + digits).replace(/0+$/, '')
  return integer + (decimalDigits ? '.' + decimalDigits : '') + (scientific ? `e${decimalPoint - 1}` : '')
}
