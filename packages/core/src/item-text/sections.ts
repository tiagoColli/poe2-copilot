export const SEPARATOR = '--------'

export interface SourceLine {
  readonly line: number
  readonly text: string
}

export interface Section {
  readonly index: number
  readonly lines: readonly SourceLine[]
}

export interface SplitText {
  readonly sections: readonly Section[]
  readonly separators: readonly number[]
  readonly blanks: readonly number[]
}

export function splitSections(lines: readonly string[]): SplitText {
  const sections: Section[] = []
  const separators: number[] = []
  const blanks: number[] = []
  let current: SourceLine[] = []
  const close = (): void => {
    sections.push({ index: sections.length, lines: current })
    current = []
  }
  lines.forEach((text, line) => {
    if (text === SEPARATOR) {
      separators.push(line)
      close()
    } else if (text === '') {
      blanks.push(line)
    } else {
      current.push({ line, text })
    }
  })
  close()
  return { sections, separators, blanks }
}
