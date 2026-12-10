import { docs, questions, variants } from '@poe2/tools/fixtures/kb-search'
import type { Case } from '../case.ts'

/** E1-05's items are search queries; these are the natural questions a player would type for the same item. */
export const KB_MESSAGES: Record<string, string> = {
  Q1: 'Did breach get nerfed?',
  Q2: 'What changed with ritual tribute?',
  Q3: 'My game crashes when I enter my hideout on 0.5.3. Is there a fix?',
  Q4: 'How does freeze buildup work?',
  Q5: 'What is a good way to farm at the start of a league?',
  V1: 'How long am I frozen for?',
  V2: 'Como funciona o congelamento?',
  V3: 'What did the rittual tribute change do?',
  V4: 'How do I stop dying in one hit?',
  V5: 'Is there a fix for the crash when I enter my hideout?',
  V6: 'What do the patch notes say about breach?',
  V7: 'What changed in the latest hotfix?',
  V8: 'What were the 0.5.3 breach changes?',
  V9: 'What is in the 0.5.5 patch notes?',
}

function titleOf(sourceKey: string): string {
  const doc = docs.find(candidate => candidate.sourceKey === sourceKey)
  if (doc === undefined) throw new Error(`no seeded document ${sourceKey}`)
  return doc.title
}

/** E1-05's questions and variants as chat cases: the model must pick `kb_search` and retrieve the expected document. */
export const kbCases: Case[] = [...questions, ...variants].map(item => ({
  id: `e1-05:${item.id.toLowerCase()}`,
  message: KB_MESSAGES[item.id] ?? '',
  expectTools: [['kb_search']],
  expectInResults: titleOf(item.expected),
}))
