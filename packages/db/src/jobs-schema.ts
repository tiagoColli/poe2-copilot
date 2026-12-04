import { setTimeout } from 'node:timers/promises'
import { PgBoss } from 'pg-boss'

export const JOB_SCHEMA = 'pgboss'

async function waitForBackgroundMigrations(boss: PgBoss): Promise<void> {
  for (;;) {
    const open = (await boss.getBamStatus()).some(
      ({ status, count }) =>
        count > 0 && (status === 'pending' || status === 'in_progress'),
    )
    if (!open && !boss.isBamWorking()) return
    await setTimeout(100)
  }
}

export async function installJobSchema(
  url: string,
  schema: string = JOB_SCHEMA,
): Promise<{ version: number | null }> {
  const boss = new PgBoss({
    connectionString: url,
    schema,
    migrate: true,
    supervise: false,
    schedule: false,
  })
  try {
    await boss.start()
    await waitForBackgroundMigrations(boss)
    return { version: await boss.schemaVersion() }
  } finally {
    await boss.stop({ graceful: true })
  }
}
