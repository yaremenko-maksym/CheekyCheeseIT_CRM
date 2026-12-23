/** The phone widget writes its country prefix by itself; the self-edit form must not autosave it. */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import type { UserProfileDto } from '@crm/shared'

const mutate = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-user-profile', () => ({
  useUpdateMe: () => ({ mutate, isPending: false }),
}))

import { ProfileEditFields } from '../ProfileEditFields'

async function open(phone: string | null) {
  const user = {
    id: 'u1',
    displayName: 'Test',
    role: 'JUNIOR',
    email: 'a@b.c',
    telegram: null,
    phone,
    techStack: [],
    technicalRoles: [],
  }
  render(<ProfileEditFields user={user as unknown as UserProfileDto} />, {
    wrapper: I18nTestProvider,
  })
  await act(() => vi.advanceTimersByTimeAsync(1000))
}

const phoneInput = () => screen.getByLabelText<HTMLInputElement>('Телефон')
async function type(value: string) {
  fireEvent.change(phoneInput(), { target: { value } })
  await act(() => vi.advanceTimersByTimeAsync(1000))
}

beforeEach(async () => {
  vi.useFakeTimers()
  mutate.mockReset()
  await loadCatalog('uk')
})
afterEach(() => void vi.useRealTimers())

it('opening a profile without a phone saves nothing', async () => {
  await open(null)
  expect(phoneInput()).toHaveValue('+380')
  expect(mutate).not.toHaveBeenCalled()
})

it('a typed phone is saved', async () => {
  await open(null)
  await type('+380671234567')
  expect(mutate).toHaveBeenCalledExactlyOnceWith({ phone: '+380671234567' })
})

it('a phone cut down to its prefix is saved as no phone', async () => {
  await open('+380671234567')
  expect(mutate).not.toHaveBeenCalled()
  await type('+380')
  expect(mutate).toHaveBeenCalledExactlyOnceWith({ phone: null })
})
