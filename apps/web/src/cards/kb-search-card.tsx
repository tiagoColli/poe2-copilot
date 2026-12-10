import type { KbSearchResults } from '@poe2/shapes'
import { clip } from '../chat/clip'
import { isAllowedLink } from '../markdown/link-policy'
import { OriginList } from './origin-list'
import type { CardProps } from './registry'

export const KB_ROWS = 5
export const SNIPPET_CLIP = 300

function Title({ title, url }: { title: string; url: string | null }) {
  if (url !== null && isAllowedLink(url)) {
    return (
      <a
        href={url}
        target="_blank"
        rel="noreferrer noopener"
        className="underline"
      >
        {title}
      </a>
    )
  }
  return <span>{title}</span>
}

export function KbSearchCard({ output, now }: CardProps<KbSearchResults>) {
  const shown = output.results.slice(0, KB_ROWS)
  const more = output.results.length - shown.length
  return (
    <div className="flex flex-col gap-2" data-testid="kb-search-card">
      {output.results.length === 0 && (
        <p className="text-sm">No documents matched</p>
      )}
      <ul className="flex flex-col gap-2">
        {shown.map((result, index) => (
          <li
            key={index}
            className="flex flex-col text-sm"
            data-testid="kb-row"
          >
            <span className="font-medium">
              <Title title={result.title} url={result.url} />
            </span>
            <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
              <span>{result.kind}</span>
              {result.gameVersion !== null && (
                <span>game version {result.gameVersion}</span>
              )}
              {result.versionAge === 'older' && <span>older game version</span>}
              <span>{result.status}</span>
            </span>
            {result.statusNote !== undefined && (
              <span className="text-xs">{result.statusNote}</span>
            )}
            {result.snippet !== null && (
              <span className="text-xs">
                {clip(result.snippet, SNIPPET_CLIP)}
              </span>
            )}
          </li>
        ))}
      </ul>
      {more > 0 && <p className="text-xs">{more} more</p>}
      <OriginList origins={output.origins} now={now} />
    </div>
  )
}
