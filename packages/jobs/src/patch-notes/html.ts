import TurndownService from 'turndown'

const MAX_HEADING_LENGTH = 80

function isElement(node: Node | null, name: string): boolean {
  return node?.nodeName === name
}

function isBlank(node: Node): boolean {
  return node.nodeType === 3 && (node.textContent ?? '').trim() === ''
}

function textOf(node: Node): string {
  return (node.textContent ?? '').replace(/\s+/g, ' ').trim()
}

function isAnchorLink(node: Node): boolean {
  return (
    isElement(node, 'A') &&
    ((node as Element).getAttribute('href') ?? '').startsWith('#')
  )
}

const SAFE_SCHEMES = new Set(['http', 'https', 'mailto'])
const INLINE_WRAPPERS = new Set(['EM', 'I', 'U', 'SPAN', 'FONT', 'SMALL'])
const NO_HEADING_INSIDE = /^(LI|A|H[1-6]|TD|TH|PRE|CODE)$/

function isUnsafeLink(node: Node): boolean {
  if (!isElement(node, 'A')) return false
  const href = Array.from((node as Element).getAttribute('href') ?? '')
    .filter(char => char.charCodeAt(0) > 0x20)
    .join('')
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href)?.[1]
  return scheme !== undefined && !SAFE_SCHEMES.has(scheme.toLowerCase())
}

function hasAncestor(node: Node, pattern: RegExp): boolean {
  for (let at = node.parentNode; at !== null; at = at.parentNode) {
    if (pattern.test(at.nodeName)) return true
  }
  return false
}

function isBold(node: Node): boolean {
  return isElement(node, 'STRONG') || isElement(node, 'B')
}

function lineOf(node: Node): Node {
  let line = node
  for (;;) {
    const parent = line.parentNode
    if (parent === null || !INLINE_WRAPPERS.has(parent.nodeName)) return line
    const others = Array.from(parent.childNodes).filter(
      child => child !== line && !isBlank(child),
    )
    if (others.length > 0) return line
    line = parent
  }
}

function standsAlone(node: Node, step: (at: Node) => Node | null): boolean {
  let at = step(node)
  while (at !== null && isBlank(at)) at = step(at)
  return at === null || isElement(at, 'BR')
}

function isBoldLine(node: Node): boolean {
  if (!isBold(node) || hasAncestor(node, NO_HEADING_INSIDE)) return false
  const links = Array.from((node as Element).getElementsByTagName('a'))
  if (links.some(isAnchorLink)) return false
  const text = textOf(node)
  const line = lineOf(node)
  return (
    text.length >= 1 &&
    text.length <= MAX_HEADING_LENGTH &&
    !/[.!?]$/.test(text) &&
    standsAlone(line, at => at.previousSibling) &&
    standsAlone(line, at => at.nextSibling)
  )
}

function wrapsBoldLine(node: Node): boolean {
  if (!INLINE_WRAPPERS.has(node.nodeName)) return false
  const element = node as Element
  const bold = [
    ...Array.from(element.getElementsByTagName('strong')),
    ...Array.from(element.getElementsByTagName('b')),
  ]
  return bold.some(each => {
    if (!isBoldLine(each)) return false
    const line = lineOf(each)
    for (let at: Node | null = node; at !== null; at = at.parentNode) {
      if (at === line) return true
    }
    return false
  })
}

const itemIndexes = new WeakMap<Node, Map<Node, number>>()

function itemIndex(item: Node): number {
  const parent = item.parentNode as Element | null
  if (parent === null) return 0
  let indexes = itemIndexes.get(parent)
  if (indexes === undefined) {
    indexes = new Map(
      Array.from(parent.children).map((child, at) => [child, at]),
    )
    itemIndexes.set(parent, indexes)
  }
  return indexes.get(item) ?? 0
}

function listStart(list: Element | null): number {
  const start = Number.parseInt(list?.getAttribute('start') ?? '', 10)
  return Number.isFinite(start) ? start : 1
}

function tidyProse(markdown: string): string {
  return markdown
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
}

const FENCED_BLOCK = /(^```[^\n]*\n[\s\S]*?^```$)/m

function isTableOfContents(node: Node): boolean {
  if (/^H[1-6]$/.test(node.nodeName)) {
    return textOf(node).toLowerCase() === 'table of contents'
  }
  if (!isElement(node, 'UL')) return false
  const items = Array.from((node as Element).children)
  return (
    items.length > 0 &&
    items.every(item => {
      if (!isElement(item, 'LI')) return false
      const links = Array.from(item.getElementsByTagName('a'))
      const [link] = links
      return (
        links.length === 1 &&
        link !== undefined &&
        isAnchorLink(link) &&
        textOf(link) === textOf(item)
      )
    })
  )
}

function isSpoilerTitle(node: Node): boolean {
  return (
    node.nodeType === 1 &&
    ((node as Element).getAttribute('class') ?? '')
      .split(/\s+/)
      .includes('spoilerTitle')
  )
}

function heading(text: string): string {
  return `\n\n### ${text}\n\n`
}

function createConverter(): TurndownService {
  const service = new TurndownService({
    headingStyle: 'atx',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    br: '',
  })
  const escape = service.escape.bind(service)
  service.escape = text => escape(text).replace(/</g, '\\<')
  service.addRule('dropped', {
    filter: node =>
      ['STYLE', 'SCRIPT', 'IMG', 'INPUT'].includes(node.nodeName) ||
      isAnchorLink(node) ||
      isTableOfContents(node),
    replacement: () => '',
  })
  service.addRule('unsafeLink', {
    filter: isUnsafeLink,
    replacement: content => content,
  })
  service.addRule('boldLineWrapper', {
    filter: wrapsBoldLine,
    replacement: content => content,
  })
  service.addRule('boldInHeading', {
    filter: node => isBold(node) && hasAncestor(node, /^H[1-6]$/),
    replacement: content => content,
  })
  service.addRule('lineBreak', {
    filter: 'br',
    replacement: (_content, node) =>
      standsAlone(node, at => at.previousSibling) &&
      node.previousSibling !== null
        ? '\n\n'
        : '\n',
  })
  service.addRule('listItem', {
    filter: 'li',
    replacement: (content, node) => {
      const parent = node.parentNode as Element | null
      const index = itemIndex(node)
      const start = listStart(parent)
      const prefix = isElement(parent, 'OL')
        ? `${String(start + index)}. `
        : '- '
      const body = content
        .replace(/^\s+/, '')
        .replace(/\n+$/, '\n')
        .replace(/\n/g, `\n${' '.repeat(prefix.length)}`)
      const more = node.nextSibling !== null && !body.endsWith('\n')
      return `${prefix}${body}${more ? '\n' : ''}`
    },
  })
  service.addRule('spoilerTitle', {
    filter: isSpoilerTitle,
    replacement: (_content, node) => heading(textOf(node)),
  })
  service.addRule('boldLine', {
    filter: isBoldLine,
    replacement: (_content, node) => heading(textOf(node).replace(/:$/, '')),
  })
  return service
}

const converter = createConverter()

/** GGG forum HTML as Markdown, with GGG's bold section lines as `###` headings. */
export function htmlToMarkdown(html: string): string {
  if (html.trim() === '') return ''
  return converter
    .turndown(html)
    .split(FENCED_BLOCK)
    .map((piece, index) => (index % 2 === 0 ? tidyProse(piece) : piece))
    .join('')
    .trim()
}
