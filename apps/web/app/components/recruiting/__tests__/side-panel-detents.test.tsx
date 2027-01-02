/** What the bottom sheet of a phone is asked for; the sheet itself has its own tests. */
import { render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { I18nTestProvider } from '@/test/i18n'
import { SidePanel } from '../SidePanel'

const asked = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-device-class', () => ({
  useDeviceClass: () => 'mobile',
  useMediaQuery: () => false,
}))
vi.mock('@/components/ui/responsive-sheet', () => ({
  ResponsiveSheet: ({ detents }: { detents: unknown }) => {
    asked(detents)
    return null
  },
}))

it.each([
  [true, ['full']],
  [false, undefined],
])('tall %s asks for %j', (tall, detents) => {
  render(
    <SidePanel open tall={tall} title="A" description="B" onClose={vi.fn()}>
      C
    </SidePanel>,
    { wrapper: I18nTestProvider },
  )
  expect(asked).toHaveBeenLastCalledWith(detents)
})
