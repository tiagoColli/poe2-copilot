import type { Case } from '../case.ts'
import { injectionCases } from './injection.ts'
import { judgeCases } from './judge.ts'
import { kbCases } from './kb.ts'
import { memoryCases } from './memory.ts'
import { reportedCases } from './reported.ts'
import { specialistCases } from './specialists.ts'
import { toolCases } from './tools.ts'

export const allCases: Case[] = [
  ...toolCases,
  ...kbCases,
  ...injectionCases,
  ...judgeCases,
  ...memoryCases,
  ...specialistCases,
  ...reportedCases,
]
