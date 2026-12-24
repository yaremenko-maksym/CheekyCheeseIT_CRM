import { Fragment } from 'react'

/** The adapter code of a source. It is never cut: it may break after an underscore. */
export function SourceTypeName({ type }: { type: string }) {
  return (
    <span className="font-mono [overflow-wrap:anywhere]">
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
