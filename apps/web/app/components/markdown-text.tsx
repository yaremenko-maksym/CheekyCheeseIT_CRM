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
  li: ({ children, value }) => <li value={value}>{withTokens(children)}</li>,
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
  position?: { start: { line: number; offset: number } }
  ordered?: boolean
  align?: unknown[]
  data?: { hProperties: { value: number } }
}

/**
 * The parts of Markdown that take words off the page or move them: a link hides its address, a
 * definition and the word after a code fence are not drawn, a footnote goes to the end. Switched off
 * in the parser, they stay the characters the author wrote, as the PDF prints them. A bracket that
 * opens nothing has no end to switch off, and a note that is not defined is not called.
 */
const TAKES_WORDS = [
  'definition',
  'labelStartLink',
  'labelStartImage',
  'characterReference',
  'codeFenced',
  'setextUnderline',
  'gfmFootnoteDefinition',
  'tasklistCheck',
  'strikethrough',
]

function keepWords(this: { data: () => object }) {
  const data = this.data() as { micromarkExtensions: object[] }
  data.micromarkExtensions.push({ disable: { null: TAKES_WORDS } })
}

/** A cell beyond the head of its table is drawn too, and a step keeps the number it was given. */
function keepCellsAndNumbers(text: string) {
  const visit = (node: TextNode): void => {
    if (node.type === 'table')
      while (node.align!.length < Math.max(...node.children!.map((row) => row.children!.length)))
        node.align!.push(null)
    if (node.ordered)
      for (const step of node.children!)
        step.data = { hProperties: { value: parseInt(text.slice(step.position!.start.offset)) } }
    node.children?.forEach(visit)
  }
  return visit
}

/**
 * The PDF reads a text line by line. On these lines (a quote, a point, a row of a table in a contract,
 * a numbered step in the terms) it prints a `<br>` as the characters it is; on any other it breaks.
 */
const PRINTS_BREAK = {
  contract: /^(>|[-*] |\s*\|.*\|\s*$)/,
  terms: /^(>|[-*] |\d+\.\s)/,
}

/** Markdown takes the text right under a lone `<br>` for HTML too; an empty line ends that. */
const LONE_BREAK = /^([ \t]*<br\s*\/?>[ \t\r]*)\n(?=.)/gim

/**
 * Of all HTML only a line break is drawn, where the PDF has one. A tag with more text in its node
 * stays the characters it is: a reader must never miss a word of what is signed.
 */
function drawLineBreaks(lines: string[], printsBreak: RegExp) {
  const visit = (node: TextNode): void => {
    if (
      node.type === 'html' &&
      /^\s*<br\s*\/?>\s*$/i.test(node.value!) &&
      !printsBreak.test(lines[node.position!.start.line - 1]!)
    )
      node.type = 'break'
    node.children?.forEach(visit)
  }
  return visit
}

/** The document as a reader sees it, with every template variable marked. */
export function MarkdownText({
  body,
  kind,
  label,
  testId,
}: {
  body: string
  /** Whose PDF the text is printed in: the two break lines in different places. */
  kind: keyof typeof PRINTS_BREAK
  /** Not needed inside a region that has a name. */
  label?: string
  testId: string
}) {
  const text = body.replace(LONE_BREAK, '$1\n\n')
  return (
    <article aria-label={label} data-testid={testId} className={TYPOGRAPHY}>
      <ReactMarkdown
        remarkPlugins={[
          remarkGfm,
          keepWords,
          () => keepCellsAndNumbers(text),
          () => drawLineBreaks(text.split('\n'), PRINTS_BREAK[kind]),
        ]}
        components={COMPONENTS}
      >
        {text}
      </ReactMarkdown>
    </article>
  )
}
