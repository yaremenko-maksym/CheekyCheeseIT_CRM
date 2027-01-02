import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { ADMIN_SECTIONS } from './sections'

/** `/admin` on the phone: every section as a row, instead of a strip that would not fit. */
export function AdminHub() {
  const { t, i18n } = useLingui()
  const groups = [
    { id: 'documents', title: t`Документи` },
    { id: 'settings', title: t`Налаштування` },
  ] as const

  return (
    <nav
      aria-label={t`Розділи адміністратора`}
      data-testid="admin-hub"
      className="flex flex-col gap-4 px-4 pt-1 pb-6"
    >
      <h1 className="text-[28px] leading-9 font-bold outline-none">
        <Trans>Адмін</Trans>
      </h1>
      {groups.map(({ id, title }) => (
        <section key={id} aria-labelledby={`admin-group-${id}`}>
          <h2
            id={`admin-group-${id}`}
            className="px-1 pb-2 text-xs leading-4 font-medium tracking-wide text-muted-foreground uppercase"
          >
            {title}
          </h2>
          <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
            {ADMIN_SECTIONS.filter((section) => section.group === id).map(
              ({ value, label, hint, icon: Icon }) => (
                <li key={value}>
                  <Link
                    to={`/admin/${value}`}
                    className="flex min-h-16 items-center gap-3 px-4 py-2.5 transition-colors active:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent">
                      <Icon aria-hidden className="h-5 w-5" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-base leading-[22px] font-medium">{i18n._(label)}</span>
                      <span className="text-[13px] leading-[18px] text-muted-foreground">
                        {i18n._(hint)}
                      </span>
                    </span>
                    <ChevronRight aria-hidden className="h-5 w-5 shrink-0 text-muted-foreground" />
                  </Link>
                </li>
              ),
            )}
          </ul>
        </section>
      ))}
    </nav>
  )
}
