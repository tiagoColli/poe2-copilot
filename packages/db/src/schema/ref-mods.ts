// Example of the pattern; the real reference tables come with their importers.
import { versionedRefTable } from './versioned-ref-table.ts'

export const refMods = versionedRefTable('ref_mods', ['modId'])
