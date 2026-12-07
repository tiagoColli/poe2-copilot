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

function insideListItem(node: Node): boolean {
  for (let at = node.parentNode; at !== null; at = at.parentNode) {
    if (isElement(at, 'LI')) return true
  }
  return false
}

function standsAlone(node: Node, step: (at: Node) => Node | null): boolean {
  let at = step(node)
  while (at !== null && isBlank(at)) at = step(at)
  return at === null || isElement(at, 'BR')
}

function isBoldLine(node: Node): boolean {
  if (!isElement(node, 'STRONG') && !isElement(node, 'B')) return false
  if (insideListItem(node)) return false
  const text = textOf(node)
  return (
    text.length >= 1 &&
    text.length <= MAX_HEADING_LENGTH &&
    !/[.!?]$/.test(text) &&
    standsAlone(node, at => at.previousSibling) &&
    standsAlone(node, at => at.nextSibling)
  )
}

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
    br: '',
  })
  service.addRule('dropped', {
    filter: node =>
      ['STYLE', 'SCRIPT', 'IMG', 'INPUT'].includes(node.nodeName) ||
      isAnchorLink(node) ||
      isTableOfContents(node),
    replacement: () => '',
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
      const index = Array.from(parent?.children ?? []).indexOf(node)
      const start = Number(parent?.getAttribute('start') ?? 1)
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
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
