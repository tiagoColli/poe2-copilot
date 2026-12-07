export type LineOwner =
  | 'separator'
  | 'blank'
  | 'namePlate'
  | 'cannotUse'
  | 'property'
  | 'requirement'
  | 'itemLevel'
  | 'sockets'
  | 'stack'
  | 'flag'
  | 'note'
  | 'grantedSkill'
  | 'gem'
  | 'description'
  | 'flavour'
  | 'modHeader'
  | 'mod'
  | 'reminder'
  | 'unparsed'

export interface TraceEntry {
  readonly line: number
  readonly text: string
  readonly owner: LineOwner
  readonly path?: string
}

export class LineClaims {
  readonly #lines: readonly string[]
  readonly #entries = new Map<number, TraceEntry>()

  constructor(lines: readonly string[]) {
    this.#lines = lines
  }

  claim(line: number, owner: LineOwner, path?: string): void {
    const text = this.#lines[line]
    if (text === undefined) {
      throw new Error(`line ${String(line)} is not in the text`)
    }
    const earlier = this.#entries.get(line)
    if (earlier !== undefined) {
      throw new Error(
        `line ${String(line)} claimed by ${owner} after ${earlier.owner}`,
      )
    }
    this.#entries.set(
      line,
      path === undefined ? { line, text, owner } : { line, text, owner, path },
    )
  }

  isClaimed(line: number): boolean {
    return this.#entries.has(line)
  }

  entries(): TraceEntry[] {
    return [...this.#entries.values()].sort((a, b) => a.line - b.line)
  }
}
