export type DatasetKey =
  | { kind: 'leagues' }
  | {
      kind: 'exchange-overview' | 'unique-overview'
      league: string
      type: string
    }
  | {
      kind: 'exchange-details' | 'unique-history'
      league: string
      type: string
      id: string | number
    }
  | { kind: 'items'; league: string }
  | {
      kind: 'daily-history'
      league: string
      category: string
      itemId: number
      before?: string
    }

const CONTROL = /\p{Cc}/u

function part(value: string | number): string {
  const text = String(value)
  if (text === '') throw new Error('backfill dataset: a part is empty')
  if (text.includes(':')) {
    throw new Error(
      `backfill dataset: a part holds ":" (${JSON.stringify(text)})`,
    )
  }
  if (CONTROL.test(text)) {
    throw new Error('backfill dataset: a part holds a control character')
  }
  return text
}

/** The raw store dataset of one backfill response: `kind:league:type:id`. */
export function datasetName(key: DatasetKey): string {
  switch (key.kind) {
    case 'leagues':
      return 'leagues'
    case 'exchange-overview':
    case 'unique-overview':
      return [key.kind, part(key.league), part(key.type)].join(':')
    case 'exchange-details':
    case 'unique-history':
      return [key.kind, part(key.league), part(key.type), part(key.id)].join(
        ':',
      )
    case 'items':
      return `items:${part(key.league)}`
    case 'daily-history': {
      const name = [
        key.kind,
        part(key.league),
        part(key.category),
        part(key.itemId),
      ].join(':')
      return key.before === undefined
        ? name
        : `${name}:${part(`before-${key.before}`)}`
    }
  }
}
