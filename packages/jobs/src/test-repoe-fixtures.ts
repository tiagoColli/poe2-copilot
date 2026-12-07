import { basename } from 'node:path'
import { readSnapshotEntries } from '@poe2/core/http-snapshots'
import { parseSourceBody, repoe, repoeDatasets } from '@poe2/sources'
import { repoeFixtureFiles } from '@poe2/sources/testing'
import type { RepoeData } from './repoe-rows.ts'

export type RepoeFixtureData = {
  [D in (typeof repoeDatasets)[number]]: RepoeData<D>
} & {
  index: string
}

/** The recorded RePoE export, each file parsed with its endpoint's schema. */
export async function repoeFixtureData(): Promise<RepoeFixtureData> {
  const entries = await readSnapshotEntries(repoeFixtureFiles())
  const parsed: Record<string, unknown> = {}
  for (const { file, snapshot } of entries) {
    const name = basename(file, '.json')
    const endpoint =
      name === 'index' ? 'index' : repoeDatasets.find(each => each === name)
    const [response] = snapshot.responses
    if (endpoint === undefined || response === undefined) {
      throw new Error(`no RePoE endpoint for ${file}`)
    }
    parsed[name] = parseSourceBody(repoe, endpoint, {
      body: Buffer.from(response.body, 'base64'),
      fetchedAt: new Date(0),
      cache: 'bypass',
      url: snapshot.request.url,
    }).data
  }
  return parsed as RepoeFixtureData
}
