import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, within } from '@testing-library/react'
import { loadCatalog } from '@/test/i18n'
import { CommandPalette } from '../CommandPalette'
import { installMatchMedia, renderInRouter, testUser } from './shell-test-utils'

// The palette's own Apple branch: ⌘ caps and Meta+K. The key handler keeps its real platform.
vi.mock('@/lib/shortcuts', async (orig) => ({
  ...(await orig<typeof import('@/lib/shortcuts')>()),
  IS_APPLE: true,
}))
vi.mock('@/hooks/use-active-team', () => ({
  useActiveTeam: () => ({ team: null, isTeamless: false, isLoading: false }),
}))
vi.mock('@/hooks/use-pending-items', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-pending-items')>()),
  usePendingItems: () => ({ mine: [] }),
}))

beforeAll(async () => {
  await loadCatalog('uk')
})

function renderAt(width: number) {
  installMatchMedia(width)
  return renderInRouter(
    (outlet) => (
      <>
        <CommandPalette user={testUser} />
        {outlet}
      </>
    ),
    { paths: ['/finance'], entries: ['/finance'], page: () => <p>page</p> },
  )
}

// eslint-disable-next-line testing-library/no-node-access -- key caps are <kbd>, which have no role
const caps = (el: Element) => [...el.querySelectorAll('kbd')].map((k) => k.textContent)

describe('CommandPalette on Apple platforms', () => {
  it('desktop: Meta+K and the ⌘K cap; the footer shows ⌘', async () => {
    renderAt(1440)
    const trigger = await screen.findByRole('button', { name: 'Пошук або команда' })
    expect(trigger).toHaveAttribute('aria-keyshortcuts', 'Meta+K')
    expect(caps(trigger)).toEqual(['⌘K'])
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: 'Палітра команд' })
    expect(caps(within(dialog).getByRole('button', { name: /усі скорочення/ }))).toEqual(['⌘', '/'])
  })

  it('tablet: the icon button announces Meta+K', async () => {
    renderAt(768)
    const trigger = await screen.findByRole('button', { name: 'Пошук або команда' })
    expect(trigger).toHaveAttribute('aria-keyshortcuts', 'Meta+K')
  })
})
