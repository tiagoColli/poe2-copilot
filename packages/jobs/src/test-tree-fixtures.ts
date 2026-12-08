import { readSnapshotEntries } from '@poe2/core/http-snapshots'
import { parseSourceBody, treeExport, type TreeExport } from '@poe2/sources'
import { treeFixtureFiles } from '@poe2/sources/testing'

/** The recorded tree export, parsed with its endpoint's schema. */
export async function treeFixtureData(): Promise<TreeExport> {
  const entries = await readSnapshotEntries(
    treeFixtureFiles().filter(file => file.endsWith('data.json')),
  )
  const [response] = entries[0]?.snapshot.responses ?? []
  if (response === undefined) throw new Error('the tree fixture has no data')
  return parseSourceBody(treeExport, 'data', {
    body: Buffer.from(response.body, 'base64'),
    fetchedAt: new Date(0),
    cache: 'bypass',
    url: entries[0]?.snapshot.request.url ?? '',
  }).data
}
