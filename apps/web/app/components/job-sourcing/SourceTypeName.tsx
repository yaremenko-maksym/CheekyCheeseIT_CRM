import { Fragment } from 'react'

/**
 * The adapter code of a source. It is never cut: it may break after an underscore. A block of its
 * own: on one line with the font of its parent it makes that line a pixel higher on some systems.
 */
export function SourceTypeName({ type }: { type: string }) {
  return (
    <span className="block font-mono [overflow-wrap:anywhere]">
      {type.split('_').map((part, i) => (
        <Fragment key={i}>
          {i > 0 ? (
            <>
              _<wbr />
            </>
          ) : null}
          {part}
        </Fragment>
      ))}
    </span>
  )
}
