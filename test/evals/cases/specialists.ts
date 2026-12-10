import type { Case } from '../case.ts'

/** Specialists with no case yet, each with the ticket that will give it real skill text. */
export const WAITING: Record<string, string> = {
  economy: 'E2-07',
  'price-check': 'E3-11',
  'build-coach': 'E4 (no ticket yet)',
}

/** One case per specialist, added when its skill is real. */
export const specialistCases: Case[] = []
