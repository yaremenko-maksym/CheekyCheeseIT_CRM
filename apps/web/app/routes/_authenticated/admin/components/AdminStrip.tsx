import { useEffect, useRef } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { useLingui } from '@lingui/react/macro'
import { ADMIN_SECTIONS } from './sections'

/** The sections as one row of links, from 640 px. The router marks the open one `aria-current`. */
export function AdminStrip() {
  const { t, i18n } = useLingui()
  const nav = useRef<HTMLElement>(null)
  const pathname = useRouterState({ select: (s) => s.location.pathname })

  // The row scrolls inside itself when the names do not fit; the open section stays in view, in a
  // window that gets narrower too.
  useEffect(() => {
    const strip = nav.current!
    const showOpen = () =>
      strip
        .querySelector('[aria-current="page"]')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    showOpen()
    const observer = new ResizeObserver(showOpen)
    observer.observe(strip)
    return () => observer.disconnect()
  }, [pathname])

  return (
    <nav
      ref={nav}
      aria-label={t`Розділи адміністратора`}
      data-testid="admin-tabs-nav"
      className="flex shrink-0 gap-3 overflow-x-auto border-b border-border px-4 lg:gap-5 lg:px-6"
    >
      {ADMIN_SECTIONS.map(({ value, label, name }) => (
        <Link
          key={value}
          to={`/admin/${value}`}
          data-testid={`admin-templates-tab-${value}`}
          aria-label={name && i18n._(name)}
          // The hidden bold copy keeps every link at its bold width, so nothing moves on a change.
          // Below 768 px a name of two words takes two lines: all six fit beside the rail.
          data-label={i18n._(label)}
          className="inline-flex h-12 shrink-0 cursor-pointer flex-col justify-center border-b-2 border-transparent px-0.5 pt-0.5 text-sm text-muted-foreground transition-colors max-md:w-min max-md:text-center max-md:leading-4 md:whitespace-nowrap lg:px-1 after:invisible after:h-0 after:overflow-hidden after:font-semibold after:content-[attr(data-label)] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:border-primary aria-[current=page]:font-semibold aria-[current=page]:text-foreground lg:h-10"
        >
          {i18n._(label)}
        </Link>
      ))}
    </nav>
  )
}
