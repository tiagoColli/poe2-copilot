export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0
  const scaled = value * 100
  if (!Number.isFinite(scaled)) return value
  return Math.round(scaled) / 100 + 0
}

export function finite(value: number): number {
  return Number.isFinite(value) ? value : 0
}
