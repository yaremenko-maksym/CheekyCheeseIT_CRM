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

// `@tailwindcss/typography` is not a dependency, so `prose` would style nothing.
const TYPOGRAPHY =
  // Stryker disable next-line StringLiteral: presentational classes, measured by admin-templates.spec
  'text-base leading-relaxed [overflow-wrap:anywhere] [&>:first-child]:mt-0 [&>:last-child]:mb-0 [&_p]:my-3 [&_ul]:my-3 [&_ul]:pl-6 [&_ol]:my-3 [&_ol]:pl-6 [&_li]:my-1 [&_li>*]:my-1 [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-4 [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_hr]:my-6 [&_hr]:border-border [&_code]:font-mono [&_pre]:my-3 [&_pre]:overflow-x-auto [&_table]:my-3 [&_table]:border-collapse [&_:is(th,td)]:border [&_:is(th,td)]:border-border [&_:is(th,td)]:px-2 [&_:is(th,td)]:py-1 [&_:is(th,td)]:text-left'
const MINOR: Components['h6'] = ({ children }) => (
  <h6 className="mt-4 mb-1 font-semibold">{withTokens(children)}</h6>
)

const COMPONENTS: Components = {
  p: ({ children }) => <p>{withTokens(children)}</p>,
  li: ({ children }) => <li>{withTokens(children)}</li>,
  strong: ({ children }) => <strong>{withTokens(children)}</strong>,
  em: ({ children }) => <em>{withTokens(children)}</em>,
  td: ({ children }) => <td>{withTokens(children)}</td>,
  th: ({ children }) => <th>{withTokens(children)}</th>,
  // The page's own heading is the h2 above the text.
  h1: ({ children }) => (
    <h3 className="mt-8 mb-3 text-xl leading-7 font-semibold">{withTokens(children)}</h3>
  ),
  h2: ({ children }) => (
    <h4 className="mt-6 mb-2 text-lg leading-7 font-semibold">{withTokens(children)}</h4>
  ),
  h3: ({ children }) => <h5 className="mt-5 mb-1 font-semibold">{withTokens(children)}</h5>,
  h4: MINOR,
  h5: MINOR,
  h6: MINOR,
  ul: ({ children }) => <ul className="list-disc">{children}</ul>,
  ol: ({ children, start }) => (
    <ol start={start} className="list-decimal">
      {children}
    </ol>
  ),
  // A wide table scrolls inside itself, never the page.
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table>{children}</table>
    </div>
  ),
}

interface TextNode {
  type: string
  value?: string
  children?: TextNode[]
}

/** Of all HTML only a line break is drawn, and none inside a list: the PDF prints one there as text. */
function drawLineBreaks(node: TextNode): void {
  if (node.type === 'html' && /^<br\s*\/?>$/i.test(node.value!)) node.type = 'break'
  if (node.type !== 'list') node.children?.forEach(drawLineBreaks)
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
    <article aria-label={label} data-testid={testId} className={TYPOGRAPHY}>
      <ReactMarkdown remarkPlugins={[remarkGfm, () => drawLineBreaks]} components={COMPONENTS}>
        {body}
      </ReactMarkdown>
    </article>
  )
}
