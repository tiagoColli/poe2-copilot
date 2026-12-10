import { useEffect, useRef, type ReactNode } from 'react'

const NEAR_BOTTOM_PX = 80

/** Follows the newest content until the reader scrolls away from the bottom. */
export function MessageList({
  children,
  followKey,
}: {
  children: ReactNode
  /** Changes whenever the content grows. */
  followKey: unknown
}) {
  const box = useRef<HTMLDivElement>(null)
  const following = useRef(true)

  useEffect(() => {
    const el = box.current
    if (el && following.current) el.scrollTop = el.scrollHeight
  }, [followKey])

  return (
    <div
      ref={box}
      data-testid="message-list"
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
      onScroll={event => {
        const el = event.currentTarget
        following.current =
          el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX
      }}
    >
      {children}
    </div>
  )
}
