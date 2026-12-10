import type { Logger } from '@poe2/core'
import { ModelCallRefused } from './errors.ts'
import type { ModelCallRecord } from './model-guard.ts'
import { checkSpend, utcWindows } from './spend.ts'

export const USAGE_UNAVAILABLE_MESSAGE =
  'Your usage could not be checked right now, so this answer was not started. Try again in a moment.'

export type SpendCaps = { dailyCap: number; monthlyCap: number }

/**
 * The cap, as the two hooks of a chat turn. The user's spend today and this
 * month is read once, when the turn's first call is checked; after that the
 * cost of each finished call of this turn is added from its own record, so
 * the decision never depends on a database write having landed. A call
 * refused here ends the turn with the reset time. Only the chat loop takes
 * these hooks: summary, memory and title calls are never guarded.
 */
export function chatSpendGuard({
  spentSince,
  caps,
  now = () => new Date(),
  logger,
  userId,
}: {
  spentSince: (since: Date) => Promise<number>
  caps: SpendCaps
  now?: () => Date
  logger: Logger
  userId: string
}): {
  beforeModelCall: (call?: { attempt: number }) => Promise<void>
  afterModelCall: (record: ModelCallRecord) => void
} {
  let spent: { today: number; month: number } | undefined

  return {
    async beforeModelCall() {
      const at = now()
      if (spent === undefined) {
        const windows = utcWindows(at)
        try {
          const [today, month] = await Promise.all([
            spentSince(windows.dayStart),
            spentSince(windows.monthStart),
          ])
          spent = { today, month }
        } catch (err) {
          logger.error({ err, userId }, 'spend could not be read')
          throw new ModelCallRefused(
            USAGE_UNAVAILABLE_MESSAGE,
            'usage_unavailable',
          )
        }
      }
      const check = checkSpend({
        spentToday: spent.today,
        spentMonth: spent.month,
        ...caps,
        now: at,
      })
      if (!check.ok) {
        logger.info({ userId, scope: check.scope }, 'spend cap refused a call')
        throw new ModelCallRefused(check.message, 'spend_cap')
      }
    },

    afterModelCall(record) {
      if (spent === undefined) return
      const cost = record.costUsd ?? 0
      spent = { today: spent.today + cost, month: spent.month + cost }
    },
  }
}
