import { basename } from 'node:path'
import { readSnapshotEntries } from '@poe2/core/http-snapshots'
import { parseSourceBody, trade2Data, trade2DataDatasets } from '@poe2/sources'
import { trade2DataFixtureFiles } from '@poe2/sources/testing'
import type { Trade2Data } from './trade2-rows.ts'

export type Trade2FixtureData = {
  [D in (typeof trade2DataDatasets)[number]]: Trade2Data<D>
}

/** The recorded trade2-data bodies, each parsed with its endpoint's schema. */
export async function trade2FixtureData(): Promise<Trade2FixtureData> {
  const entries = await readSnapshotEntries(trade2DataFixtureFiles())
  const parsed: Record<string, unknown> = {}
  for (const { file, snapshot } of entries) {
    const name = basename(file, '.json')
    const dataset = trade2DataDatasets.find(each => each === name)
    const [response] = snapshot.responses
    if (dataset === undefined || response === undefined) {
      throw new Error(`no trade2-data endpoint for ${file}`)
    }
    parsed[name] = parseSourceBody(trade2Data, dataset, {
      body: Buffer.from(response.body, 'base64'),
      fetchedAt: new Date(0),
      cache: 'bypass',
      url: snapshot.request.url,
    }).data
  }
  return parsed as Trade2FixtureData
}
