import { rebuildStatBridge } from '@poe2/db'
import type { JobContext } from './define.ts'

export const STAT_BRIDGE_DATASET = 'stat_bridge'

/**
 * Rebuilds the stat bridge as a child run of the import that just ran,
 * labelled like that import, with its counts and the match report per
 * trade2 group in the run's event.
 */
export async function runStatBridge(
  ctx: JobContext,
  label: string,
): Promise<void> {
  await ctx.run.dataset(STAT_BRIDGE_DATASET, async child => {
    child.setLabel(label)
    const result = await rebuildStatBridge(ctx.db)
    if (result.status === 'skipped') {
      await child.event(
        'warn',
        'stat-bridge',
        `stat bridge not rebuilt: ${result.reason}`,
        { reason: result.reason },
      )
      return
    }
    const { rows, inserted, deleted, report } = result
    child.count({ fetched: rows, upserted: inserted, deleted, skipped: 0 })
    const unmatchedTrade = Object.values(report.trade).reduce(
      (sum, group) => sum + group.unmatched,
      0,
    )
    const links = rows - unmatchedTrade - report.repoe.unmatched
    const rates = Object.entries(report.trade)
      .map(([group, counts]) => `${group} ${(counts.rate * 100).toFixed(1)}%`)
      .join(', ')
    await child.event(
      'info',
      'stat-bridge',
      `stat_bridge: ${String(links)} links, ${String(unmatchedTrade)} trade ids and ${String(report.repoe.unmatched)} RePoE stats unmatched; ${String(inserted)} inserted, ${String(deleted)} deleted; matched per trade2 group: ${rates}`,
      { report },
    )
  })
}
