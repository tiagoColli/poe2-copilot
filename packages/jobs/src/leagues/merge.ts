import { isHardcoreLeague, POE2_REALM } from '@poe2/core'

export type ListedLeague = {
  name: string
  hardcore: boolean
  fromNinja: boolean
  seenAt: Date
}

export type MergeInput = {
  ninja: readonly { name: string }[]
  ninjaAt: Date
  trade2: readonly { id: string; realm: string }[] | null
  trade2At: Date
}

function earlier(a: Date, b: Date): Date {
  return a.getTime() <= b.getTime() ? a : b
}

export function mergeListed(input: MergeInput): ListedLeague[] {
  const byName = new Map<string, ListedLeague>()
  const add = (name: string, fromNinja: boolean, seenAt: Date): void => {
    const known = byName.get(name)
    byName.set(name, {
      name,
      hardcore: isHardcoreLeague(name),
      fromNinja: fromNinja || (known?.fromNinja ?? false),
      seenAt: known === undefined ? seenAt : earlier(known.seenAt, seenAt),
    })
  }
  for (const league of input.ninja) {
    add(league.name, true, input.ninjaAt)
  }
  for (const league of input.trade2 ?? []) {
    if (league.realm === POE2_REALM) {
      add(league.id, false, input.trade2At)
    }
  }
  return [...byName.values()].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )
}
