/** Backlog 576: the 404 page speaks the language of the address it was opened at. */
import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { getDictionary } from '@/i18n/dictionaries'
import { LOCALES } from '@/i18n/locale'
import { Route as RootRoute } from '@/routes/__root'

describe('404 page', () => {
  it.each(LOCALES)('is in the language of the first path segment: %s', async (locale) => {
    const router = createRouter({
      routeTree: RootRoute,
      history: createMemoryHistory({
        initialEntries: [locale === 'en' ? '/no-such-page' : `/${locale}/no-such-page`],
      }),
    })
    render(<RouterProvider router={router as never} />)

    const t = getDictionary(locale).notFound
    expect(await screen.findByRole('heading', { level: 1, name: t.h1 })).toBeTruthy()
    expect(screen.getByText(t.body)).toBeTruthy()
    expect(screen.getByRole('link', { name: t.backHome }).getAttribute('href')).toMatch(
      locale === 'en' ? /^\/$/ : new RegExp(`^/${locale}/?$`),
    )
    await waitFor(() => expect(document.title).toBe(t.seoTitle))
    expect(document.documentElement.lang).toBe(locale)
  })
})
