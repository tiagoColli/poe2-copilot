export type RepoeLabelResult =
  { ok: true; label: string } | { ok: false; reason: string }

const labelPattern = /PoE2 version ([0-9][^\s<"']*)/g

export function findRepoeLabel(html: string): RepoeLabelResult {
  const labels = [
    ...new Set(Array.from(html.matchAll(labelPattern), match => match[1])),
  ].filter(label => label !== undefined)
  const [label, ...others] = labels
  if (label === undefined) return { ok: false, reason: 'no version label' }
  if (others.length > 0) {
    return { ok: false, reason: `two version labels: ${labels.join(', ')}` }
  }
  return { ok: true, label }
}
