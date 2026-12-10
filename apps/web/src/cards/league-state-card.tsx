import type { LeagueStateResult } from '@poe2/shapes'
import { OriginList } from './origin-list'
import type { CardProps } from './registry'

const dateFormat = new Intl.DateTimeFormat('en', {
  dateStyle: 'medium',
  timeZone: 'UTC',
})

/** A stored result may hold a date that does not parse; the card still draws. */
function startedText(startsAt: string | null): string {
  if (startsAt === null) return 'Start date unknown'
  const at = new Date(startsAt)
  return Number.isNaN(at.getTime())
    ? 'Start date unreadable'
    : `Started ${dateFormat.format(at)}`
}

export function LeagueStateCard({ output, now }: CardProps<LeagueStateResult>) {
  return (
    <div className="flex flex-col gap-1" data-testid="league-state-card">
      <p className="text-sm font-medium">
        {output.league}{' '}
        <span className="font-normal text-muted-foreground">
          {output.realm}
        </span>
      </p>
      <p className="text-sm">{output.active ? 'Active' : 'Not active'}</p>
      {output.day !== null && <p className="text-sm">Day {output.day}</p>}
      <p className="text-sm">
        {startedText(output.startsAt)}
        {output.startsAtEstimated === true && (
          <span className="ml-2 rounded border px-1 text-xs">estimated</span>
        )}
      </p>
      {output.gameVersion !== null && (
        <p className="text-sm">Game version {output.gameVersion}</p>
      )}
      <OriginList origins={output.origins} now={now} />
    </div>
  )
}
