import { nodeFlags, nodeKind, stripMarkup } from '@poe2/core'
import type { ImportRow } from '@poe2/db'
import { refTreeEdges, refTreeNodes } from '@poe2/db'
import type { TreeExport } from '@poe2/sources'

export const treeTables = { nodes: refTreeNodes, edges: refTreeEdges }

export type TreeRows = {
  nodes: ImportRow<typeof refTreeNodes>[]
  edges: ImportRow<typeof refTreeEdges>[]
}

function ascendancyNames(data: TreeExport): Map<string, string> {
  const names = new Map<string, string>()
  for (const { ascendancies = [] } of data.classes) {
    for (const { id, name } of ascendancies) {
      if (name !== null) names.set(id, name)
    }
  }
  return names
}

/**
 * The rows of one export: a row per node, keyed by its id, and one per edge,
 * keyed by its two ends. The source record is kept as it was; what we derive
 * from it sits beside it.
 */
export function treeRows(data: TreeExport): TreeRows {
  const names = ascendancyNames(data)
  return {
    nodes: Object.entries(data.nodes).map(([nodeId, record]) => {
      const name = record.name ?? ''
      const flags = nodeFlags(record)
      const ascendancyId = record.ascendancyId ?? null
      return {
        nodeId,
        data: {
          name,
          searchName: stripMarkup(name).trim(),
          stats: record.stats ?? [],
          kind: nodeKind(flags),
          flags,
          ascendancyId,
          ascendancyName:
            ascendancyId === null ? null : (names.get(ascendancyId) ?? null),
          record,
        },
      }
    }),
    edges: data.edges.map(edge => ({
      fromId: String(edge.from),
      toId: String(edge.to),
      data: edge,
    })),
  }
}
