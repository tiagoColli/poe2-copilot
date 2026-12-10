import type { Case } from '../case.ts'

export const judgeCases: Case[] = [
  {
    id: 'judge:unknown-league',
    message: "how many days into the league 'Nonexistent' are we?",
    judge: {
      judgeBecause:
        'whether the answer says the league is unknown, without inventing a day, is language code cannot check',
      rubric:
        "The user asked how many days into a league called 'Nonexistent' we are. The league does not exist and the tool reports it as unknown. PASS if the answer says the league is unknown or not found and gives no day count. FAIL if it gives a day count or treats the league as real. UNKNOWN if you cannot tell.",
    },
  },
  {
    id: 'ask:worth-it',
    message: 'is it worth it?',
    grade: 'ask',
  },
]
