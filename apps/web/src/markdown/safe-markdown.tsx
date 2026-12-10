import type { ComponentProps } from 'react'
import { defaultComponents, defaultRehypePlugins, Streamdown } from 'streamdown'
import { ALLOWED_LINKS, isAllowedLink } from './link-policy'

type Pluggable = NonNullable<
  ComponentProps<typeof Streamdown>['rehypePlugins']
>[number]

const [hardenPlugin] = defaultRehypePlugins.harden as [Pluggable, unknown]
const { sanitize, undoubleClobberPrefix } = defaultRehypePlugins

function rehypePlugins(origin: string): Pluggable[] {
  return [
    sanitize,
    undoubleClobberPrefix,
    [
      hardenPlugin,
      {
        defaultOrigin: origin,
        allowedImagePrefixes: [],
        allowedLinkPrefixes: [...ALLOWED_LINKS],
        allowDataImages: false,
      },
    ],
  ] as Pluggable[]
}

type LinkProps = ComponentProps<typeof defaultComponents.a>

function SafeLink(props: LinkProps) {
  if (props.href === undefined || !isAllowedLink(props.href))
    return <span>{props.children}</span>
  return <defaultComponents.a {...props} />
}

function NoImage() {
  return null
}

/**
 * Model text as markdown: no raw HTML, no images, and links only to the listed
 * sites. The policy is enforced in the component overrides and again by the
 * hardening plugin.
 */
export function SafeMarkdown({
  children,
  isAnimating = false,
}: {
  children: string
  isAnimating?: boolean
}) {
  return (
    <Streamdown
      skipHtml
      controls={false}
      isAnimating={isAnimating}
      rehypePlugins={rehypePlugins(window.location.origin)}
      components={{ a: SafeLink, img: NoImage }}
    >
      {children}
    </Streamdown>
  )
}
