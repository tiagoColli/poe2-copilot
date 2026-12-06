import { Lexer, type Token } from 'marked'

export type MarkdownSection = { headingPath: string; text: string }

function plainText(tokens: readonly Token[]): string {
  return tokens
    .map(token => {
      if ('tokens' in token) return plainText(token.tokens)
      if (token.type === 'br') return ' '
      if (token.type === 'html') return ''
      return 'text' in token && typeof token.text === 'string' ? token.text : ''
    })
    .join('')
}

export function splitMarkdown(markdown: string): MarkdownSection[] {
  const sections: MarkdownSection[] = []
  const stack: { depth: number; title: string }[] = []
  let headingPath = ''
  let raws: string[] = []

  const flush = () => {
    const text = raws.join('').trim()
    if (text !== '') sections.push({ headingPath, text })
    raws = []
  }

  for (const token of Lexer.lex(markdown)) {
    if (token.type !== 'heading') {
      raws.push(token.raw)
      continue
    }
    flush()
    const depth = (token as { depth: number }).depth
    while (stack.length > 0 && (stack.at(-1)?.depth ?? 0) >= depth) {
      stack.pop()
    }
    const title = plainText(token.tokens ?? [])
      .replace(/\s+/g, ' ')
      .trim()
    stack.push({ depth, title })
    headingPath = stack.map(heading => heading.title).join(' > ')
  }
  flush()
  return sections
}
