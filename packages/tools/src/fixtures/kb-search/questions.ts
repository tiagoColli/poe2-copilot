export type Question = {
  id: string
  query: string
  gameVersion?: string
  expected: string
}

export const questions: Question[] = [
  { id: 'Q1', query: 'Did breach get nerfed?', expected: 'pn-0.5.3' },
  { id: 'Q2', query: 'ritual tribute changes', expected: 'pn-0.5.5' },
  {
    id: 'Q3',
    query: 'crash entering hideout',
    gameVersion: '0.5.3',
    expected: 'hf-0.5.3-2',
  },
  { id: 'Q4', query: 'how does freeze buildup work', expected: 'note-freeze' },
  {
    id: 'Q5',
    query: 'league start farming strategy',
    expected: 'video-league-start',
  },
]

export const variants: Question[] = [
  { id: 'V1', query: 'how long am I frozen', expected: 'note-freeze' },
  {
    id: 'V2',
    query: 'como funciona o congelamento',
    expected: 'note-freeze',
  },
  { id: 'V3', query: 'rittual tribute', expected: 'pn-0.5.5' },
  {
    id: 'V4',
    query: 'how do I stop dying in one hit',
    expected: 'note-armour',
  },
  {
    id: 'V5',
    query: 'is there a fix for the crash when I enter my hideout',
    expected: 'hf-0.5.3-2',
  },
  {
    id: 'V6',
    query: 'what do the patch notes say about breach',
    expected: 'pn-0.5.0',
  },
  {
    id: 'V7',
    query: 'what changed in the latest hotfix',
    expected: 'hf-0.5.5-2',
  },
  { id: 'V8', query: '0.5.3 breach changes', expected: 'pn-0.5.3' },
  { id: 'V9', query: '0.5.5 patch notes', expected: 'pn-0.5.5' },
]
