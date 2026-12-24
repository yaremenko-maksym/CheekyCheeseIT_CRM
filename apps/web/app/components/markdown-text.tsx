import { Children, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

const TOKEN = /(\{\{[a-zA-Z0-9_]+\}\})/

/** `{{key}}` in a text node becomes a mark; nested elements bring their own text. */
function withTokens(children: ReactNode): ReactNode {
  return Children.map(children, (child) =>
    typeof child === 'string'
      ? child.split(TOKEN).map((part, i) =>
          TOKEN.test(part) ? (
            <mark
              key={i}
              className="rounded bg-primary/15 px-1 text-primary [overflow-wrap:anywhere]"
            >
              {part}
            </mark>
          ) : (
            part
          ),
        )
      : child,
  )
}

const COMPONENTS: Components = {
  p: ({ children }) => <p>{withTokens(children)}</p>,
  li: ({ children }) => <li>{withTokens(children)}</li>,
  strong: ({ children }) => <strong>{withTokens(children)}</strong>,
  em: ({ children }) => <em>{withTokens(children)}</em>,
  td: ({ children }) => <td>{withTokens(children)}</td>,
  th: ({ children }) => <th>{withTokens(children)}</th>,
  // The page's own heading is the h2 above the text.
  h1: ({ children }) => <h3 className="text-lg">{withTokens(children)}</h3>,
  h2: ({ children }) => <h4 className="text-base">{withTokens(children)}</h4>,
  h3: ({ children }) => <h5>{withTokens(children)}</h5>,
  // A wide table scrolls inside itself, never the page.
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table>{children}</table>
    </div>
  ),
}

/** The document as a reader sees it, with every template variable marked. */
export function MarkdownText({
  body,
  label,
  testId,
}: {
  body: string
  /** Not needed inside a region that has a name. */
  label?: string
  testId: string
}) {
  return (
    <article
      aria-label={label}
      data-testid={testId}
      className="prose prose-sm dark:prose-invert max-w-none [overflow-wrap:anywhere] text-base"
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
        {body}
      </ReactMarkdown>
    </article>
  )
}
