import type { Origin } from '@poe2/shapes'
import { isAllowedLink } from '../markdown/link-policy'
import { formatAge } from './format-age'

function OriginLine({ origin, now }: { origin: Origin; now: number }) {
  const time = origin.fetchedAt ?? origin.importedAt
  const verb = origin.fetchedAt === undefined ? 'imported' : 'fetched'
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
      <span className="font-medium">{origin.source}</span>
      {time !== undefined && (
        <time dateTime={time} title={time}>
          {verb} {formatAge(time, now)}
        </time>
      )}
      {origin.league !== undefined && <span>{origin.league}</span>}
      {origin.gameVersion !== undefined && (
        <span>game version {origin.gameVersion}</span>
      )}
      {origin.status !== undefined && (
        <span className="rounded border px-1">{origin.status}</span>
      )}
      {origin.url !== undefined &&
        (isAllowedLink(origin.url) ? (
          <a
            href={origin.url}
            target="_blank"
            rel="noreferrer noopener"
            className="underline"
          >
            {origin.url}
          </a>
        ) : (
          <span>{origin.url}</span>
        ))}
    </li>
  )
}

/** Where a result came from, one line per origin, relative to `now`. */
export function OriginList({
  origins,
  now,
}: {
  origins: readonly Origin[]
  now: number
}) {
  if (origins.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">No source information</p>
    )
  }
  return (
    <ul className="flex flex-col gap-0.5" aria-label="Sources">
      {origins.map((origin, index) => (
        <OriginLine key={index} origin={origin} now={now} />
      ))}
    </ul>
  )
}
