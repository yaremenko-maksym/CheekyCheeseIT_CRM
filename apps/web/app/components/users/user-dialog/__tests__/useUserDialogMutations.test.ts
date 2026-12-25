import { createElement, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { AxiosError } from 'axios'
import type { UserProfileDto } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { postMock, patchMock, toastSuccess, toastError, navigateMock } = vi.hoisted(() => ({
  postMock: vi.fn(),
  patchMock: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  navigateMock: vi.fn(),
}))
vi.mock('@/lib/axios', () => ({ api: { post: postMock, patch: patchMock } }))
vi.mock('sonner', () => ({ toast: { success: toastSuccess, error: toastError } }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigateMock }))

import { useUserDialogMutations } from '../useUserDialogMutations'

const CREATE_FALLBACK =
  'Не вдалося створити користувача — дані залишилися у формі, спробуйте ще раз'
const DROP_FALLBACK = 'Не вдалося створити дропа — дані залишилися у формі, спробуйте ще раз'
const SAVE_FALLBACK = 'Не вдалося зберегти зміни — дані залишилися у формі, спробуйте ще раз'
const READY_FALLBACK = 'Не вдалося позначити контракт готовим до підписання'

function setup(over: Partial<Parameters<typeof useUserDialogMutations>[0]> = {}) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const args = {
    queryClient: client,
    createdUserId: 'created-1' as string | null,
    setCreatedUserId: vi.fn(),
    setCurrentStep: vi.fn(),
    setHasContract: vi.fn(),
    editingUser: { id: 'edit-1' } as unknown as UserProfileDto,
    onClose: vi.fn(),
    ...over,
  }
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(I18nProvider, { i18n }, createElement(QueryClientProvider, { client }, children))
  const hook = renderHook(() => useUserDialogMutations(args), { wrapper })
  return { args, invalidate, ...hook }
}

const keys = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map((c) => (c[0] as { queryKey: unknown[] }).queryKey)

const axiosErr = (data?: unknown) =>
  ({ response: data === undefined ? undefined : { status: 409, data } }) as AxiosError<{
    message?: string
  }>

describe('useUserDialogMutations', () => {
  beforeEach(() => {
    postMock.mockReset()
    patchMock.mockReset()
    toastSuccess.mockReset()
    toastError.mockReset()
    navigateMock.mockReset()
  })

  describe('createMutation', () => {
    // task-manager-share-slider AC 8: a MANAGER create is one step (no contract), see below.
    it.each(['JUNIOR'])(
      'POSTs /users for %s, stores the id, advances to step 2, no toast for non-drop',
      async (role) => {
        postMock.mockResolvedValue({ data: { id: 'new-1' } })
        const { result, args } = setup()
        const payload = { role, email: 'a@b.c', teamMode: 'JOIN_DROP_TEAM' } as never
        await act(() => result.current.createMutation.mutateAsync(payload))
        expect(postMock).toHaveBeenCalledExactlyOnceWith('/users', payload)
        expect(args.setCreatedUserId).toHaveBeenCalledExactlyOnceWith('new-1')
        expect(args.setCurrentStep).toHaveBeenCalledExactlyOnceWith(2)
        expect(toastSuccess).not.toHaveBeenCalled()
        expect(args.onClose).not.toHaveBeenCalled()
      },
    )

    // task-manager-share-slider AC 8: a MANAGER signs no contract, so creating one ends at step 1.
    it('an ADMIN creating a MANAGER closes on success and never opens the contract step', async () => {
      postMock.mockResolvedValue({ data: { id: 'new-1' } })
      const { result, args } = setup()
      await act(() =>
        result.current.createMutation.mutateAsync({ role: 'MANAGER', email: 'a@b.c' } as never),
      )
      expect(postMock).toHaveBeenCalledOnce()
      expect(toastSuccess).toHaveBeenCalledExactlyOnceWith('Користувача створено', {
        duration: 4500,
      })
      expect(args.onClose).toHaveBeenCalledOnce()
      expect(args.setCreatedUserId).not.toHaveBeenCalled()
      expect(args.setCurrentStep).not.toHaveBeenCalled()
    })

    // manager-role plan PR 3 part 2b: a MANAGER create is one step — refresh the lists, toast, close.
    describe('closeOnCreate (a MANAGER create)', () => {
      it('refreshes users, teams and projects, toasts, closes, and never opens step 2', async () => {
        postMock.mockResolvedValue({ data: { id: 'new-1' } })
        const { result, args, invalidate } = setup({ closeOnCreate: true })
        await act(() =>
          result.current.createMutation.mutateAsync({ role: 'JUNIOR', email: 'a@b.c' } as never),
        )
        expect(keys(invalidate)).toEqual([['users-admin'], ['users'], ['teams'], ['projects']])
        expect(toastSuccess).toHaveBeenCalledExactlyOnceWith('Користувача створено', {
          duration: 4500,
        })
        expect(args.onClose).toHaveBeenCalledOnce()
        expect(args.setCreatedUserId).not.toHaveBeenCalled()
        expect(args.setCurrentStep).not.toHaveBeenCalled()
      })

      it('a senior joining a drop team gets the drop-team toast', async () => {
        postMock.mockResolvedValue({ data: { id: 'new-1' } })
        const { result, args } = setup({ closeOnCreate: true })
        await act(() =>
          result.current.createMutation.mutateAsync({
            role: 'SENIOR',
            teamMode: 'JOIN_DROP_TEAM',
          } as never),
        )
        expect(toastSuccess).toHaveBeenCalledExactlyOnceWith('Сеньйора додано до команди дропа', {
          duration: 4500,
        })
        expect(args.onClose).toHaveBeenCalledOnce()
      })
    })

    it('shows the 4500ms toast only for SENIOR + JOIN_DROP_TEAM', async () => {
      postMock.mockResolvedValue({ data: { id: 'new-1' } })
      const { result } = setup()
      await act(() =>
        result.current.createMutation.mutateAsync({
          role: 'SENIOR',
          teamMode: 'JOIN_DROP_TEAM',
        } as never),
      )
      expect(toastSuccess).toHaveBeenCalledExactlyOnceWith('Сеньйора додано до команди дропа', {
        duration: 4500,
      })
      toastSuccess.mockReset()
      await act(() =>
        result.current.createMutation.mutateAsync({ role: 'SENIOR', teamMode: 'NEW' } as never),
      )
      await act(() =>
        result.current.createMutation.mutateAsync({
          role: 'JUNIOR',
          teamMode: 'JOIN_DROP_TEAM',
        } as never),
      )
      expect(toastSuccess).not.toHaveBeenCalled()
    })

    it('on error toasts the explained message and does not advance', async () => {
      postMock.mockRejectedValue(axiosErr())
      const { result, args } = setup()
      await act(() => result.current.createMutation.mutateAsync({} as never).catch(() => {}))
      expect(toastError).toHaveBeenCalledExactlyOnceWith(CREATE_FALLBACK)
      expect(args.setCurrentStep).not.toHaveBeenCalled()
      expect(args.setCreatedUserId).not.toHaveBeenCalled()
    })
  })

  describe('createDropMutation', () => {
    it('POSTs /users/drops, invalidates 4 caches, toasts, closes, navigates to the team', async () => {
      // Audit hardening §K: the real answer is `createDropResponseSchema` — `{ user, teamId }`.
      postMock.mockResolvedValue({ data: { user: {}, teamId: 'team-9' } })
      const { result, args, invalidate } = setup()
      const payload = { email: 'd@d.d' } as never
      await act(() => result.current.createDropMutation.mutateAsync(payload))
      expect(postMock).toHaveBeenCalledExactlyOnceWith('/users/drops', payload)
      expect(keys(invalidate)).toEqual([['users-admin'], ['users'], ['teams'], ['projects']])
      expect(toastSuccess).toHaveBeenCalledExactlyOnceWith('Дропа створено', { duration: 4500 })
      expect(args.onClose).toHaveBeenCalledOnce()
      expect(navigateMock).toHaveBeenCalledExactlyOnceWith({
        to: '/team/$teamId',
        params: { teamId: 'team-9' },
      })
    })

    it('on error toasts the drop fallback and keeps the dialog open', async () => {
      postMock.mockRejectedValue(axiosErr())
      const { result, args } = setup()
      await act(() => result.current.createDropMutation.mutateAsync({} as never).catch(() => {}))
      expect(toastError).toHaveBeenCalledExactlyOnceWith(DROP_FALLBACK)
      expect(args.onClose).not.toHaveBeenCalled()
      expect(navigateMock).not.toHaveBeenCalled()
    })
  })

  describe('wizardUpdateMutation', () => {
    it('PATCHes /users/:createdUserId and advances to step 2', async () => {
      patchMock.mockResolvedValue({ data: {} })
      const { result, args } = setup()
      const payload = { displayName: 'X' } as never
      await act(() => result.current.wizardUpdateMutation.mutateAsync(payload))
      expect(patchMock).toHaveBeenCalledExactlyOnceWith('/users/created-1', payload)
      expect(args.setCurrentStep).toHaveBeenCalledExactlyOnceWith(2)
      expect(args.onClose).not.toHaveBeenCalled()
    })

    it('on error toasts the save fallback and does not advance', async () => {
      patchMock.mockRejectedValue(axiosErr())
      const { result, args } = setup()
      await act(() => result.current.wizardUpdateMutation.mutateAsync({} as never).catch(() => {}))
      expect(toastError).toHaveBeenCalledExactlyOnceWith(SAVE_FALLBACK)
      expect(args.setCurrentStep).not.toHaveBeenCalled()
    })
  })

  describe('markReadyMutation', () => {
    it('POSTs /users/:id/contract/ready (no body), resets the wizard and closes', async () => {
      postMock.mockResolvedValue({ data: {} })
      const { result, args, invalidate } = setup()
      await act(() => result.current.markReadyMutation.mutateAsync())
      expect(postMock).toHaveBeenCalledExactlyOnceWith('/users/created-1/contract/ready')
      expect(keys(invalidate)).toEqual([['users-admin'], ['users']])
      expect(toastSuccess).toHaveBeenCalledExactlyOnceWith(
        'Користувача створено, контракт готовий до підписання',
        { duration: 4500 },
      )
      expect(args.setCurrentStep).toHaveBeenCalledExactlyOnceWith(1)
      expect(args.setCreatedUserId).toHaveBeenCalledExactlyOnceWith(null)
      expect(args.setHasContract).toHaveBeenCalledExactlyOnceWith(false)
      expect(args.onClose).toHaveBeenCalledOnce()
    })

    it('on error toasts the ready fallback and leaves state untouched', async () => {
      postMock.mockRejectedValue(axiosErr())
      const { result, args } = setup()
      await act(() => result.current.markReadyMutation.mutateAsync().catch(() => {}))
      expect(toastError).toHaveBeenCalledExactlyOnceWith(READY_FALLBACK)
      expect(args.setCurrentStep).not.toHaveBeenCalled()
      expect(args.setCreatedUserId).not.toHaveBeenCalled()
      expect(args.setHasContract).not.toHaveBeenCalled()
      expect(args.onClose).not.toHaveBeenCalled()
    })
  })

  describe('updateMutation', () => {
    it('PATCHes /users/:editingUser.id, invalidates 4 caches, plain toast, closes', async () => {
      patchMock.mockResolvedValue({ data: {} })
      const { result, args, invalidate } = setup()
      const payload = { displayName: 'Y' } as never
      await act(() => result.current.updateMutation.mutateAsync(payload))
      expect(patchMock).toHaveBeenCalledExactlyOnceWith('/users/edit-1', payload)
      expect(keys(invalidate)).toEqual([
        ['users-admin'],
        ['users'],
        ['teams'],
        ['user-profile', 'edit-1'],
      ])
      expect(toastSuccess).toHaveBeenCalledExactlyOnceWith('Зміни збережено')
      expect(args.onClose).toHaveBeenCalledOnce()
    })

    // task-manager-share-slider AC 3: a changed manager share goes through the existing setter.
    it('a changed manager share is sent to PATCH /users/:id/manager-share after the profile', async () => {
      patchMock.mockResolvedValue({ data: {} })
      const { result } = setup()
      await act(() =>
        result.current.updateMutation.mutateAsync({
          displayName: 'Y',
          managerSharePercent: 45,
        } as never),
      )
      expect(patchMock.mock.calls).toEqual([
        ['/users/edit-1', { displayName: 'Y' }],
        ['/users/edit-1/manager-share', { managerSharePercent: 45 }],
      ])
    })

    it('without a manager share change only the profile PATCH runs', async () => {
      patchMock.mockResolvedValue({ data: {} })
      const { result } = setup()
      await act(() => result.current.updateMutation.mutateAsync({ displayName: 'Y' } as never))
      expect(patchMock).toHaveBeenCalledExactlyOnceWith('/users/edit-1', { displayName: 'Y' })
    })

    it.each([
      ['closed', null, undefined],
      ['opened for another user', { id: 'edit-2' }, 'edit-2'],
    ] as const)(
      'survives the dialog being %s mid-PATCH: an unrelated edit gets the plain toast',
      async (_state, nextUser, profileKey) => {
        let resolvePatch: (v: { data: object }) => void = () => {}
        patchMock.mockReturnValue(new Promise((r) => (resolvePatch = r)))
        const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
        const invalidate = vi.spyOn(client, 'invalidateQueries')
        const base = {
          queryClient: client,
          createdUserId: null as string | null,
          setCreatedUserId: vi.fn(),
          setCurrentStep: vi.fn(),
          setHasContract: vi.fn(),
          onClose: vi.fn(),
        }
        const wrapper = ({ children }: { children: ReactNode }) =>
          createElement(
            I18nProvider,
            { i18n },
            createElement(QueryClientProvider, { client }, children),
          )
        const { result, rerender } = renderHook(
          (editingUser: UserProfileDto | null) => useUserDialogMutations({ ...base, editingUser }),
          { wrapper, initialProps: { id: 'edit-1' } as unknown as UserProfileDto | null },
        )
        let pending: Promise<unknown> = Promise.resolve()
        act(() => {
          pending = result.current.updateMutation.mutateAsync({ displayName: 'Y' } as never)
        })
        await waitFor(() =>
          expect(patchMock).toHaveBeenCalledExactlyOnceWith('/users/edit-1', expect.anything()),
        )
        rerender(nextUser as unknown as UserProfileDto | null)
        await act(async () => {
          // an older proposal is open, but this save did not send the share
          resolvePatch({ data: { pendingSeniorShare: { percent: 40 }, seniorSharePercent: 30 } })
          await pending
        })
        expect(keys(invalidate)).toContainEqual(['user-profile', profileKey])
        expect(toastSuccess).toHaveBeenCalledExactlyOnceWith('Зміни збережено')
        expect(base.onClose).toHaveBeenCalledOnce()
      },
    )

    it('announces a pending senior-share proposal instead of the plain toast', async () => {
      patchMock.mockResolvedValue({
        data: { pendingSeniorShare: { percent: 40 }, seniorSharePercent: 30 },
      })
      const { result, args } = setup()
      await act(() =>
        result.current.updateMutation.mutateAsync({ seniorSharePercent: 40 } as never),
      )
      expect(toastSuccess).toHaveBeenCalledExactlyOnceWith(
        'Збережено. Сеньйору запропоновано 40% замість чинних 30%',
      )
      expect(args.onClose).toHaveBeenCalledOnce()
    })

    it('an unrelated edit while an older proposal is open gets the plain toast', async () => {
      patchMock.mockResolvedValue({
        data: { pendingSeniorShare: { percent: 40 }, seniorSharePercent: 30 },
      })
      const { result } = setup({
        editingUser: {
          id: 'edit-1',
          pendingSeniorShare: { percent: 40 },
        } as unknown as UserProfileDto,
      })
      await act(() => result.current.updateMutation.mutateAsync({} as never))
      expect(toastSuccess).toHaveBeenCalledExactlyOnceWith('Зміни збережено')
    })

    it('an edit that changes the open proposal announces the new percent', async () => {
      patchMock.mockResolvedValue({
        data: { pendingSeniorShare: { percent: 45 }, seniorSharePercent: 30 },
      })
      const { result } = setup({
        editingUser: {
          id: 'edit-1',
          pendingSeniorShare: { percent: 40 },
        } as unknown as UserProfileDto,
      })
      await act(() =>
        result.current.updateMutation.mutateAsync({ seniorSharePercent: 45 } as never),
      )
      expect(toastSuccess).toHaveBeenCalledExactlyOnceWith(
        'Збережено. Сеньйору запропоновано 45% замість чинних 30%',
      )
    })

    it('the share sent with the same percent as the open proposal announces it', async () => {
      patchMock.mockResolvedValue({
        data: { pendingSeniorShare: { percent: 40 }, seniorSharePercent: 30 },
      })
      const { result } = setup({
        editingUser: {
          id: 'edit-1',
          pendingSeniorShare: { percent: 40 },
        } as unknown as UserProfileDto,
      })
      await act(() =>
        result.current.updateMutation.mutateAsync({ seniorSharePercent: 40 } as never),
      )
      expect(toastSuccess).toHaveBeenCalledExactlyOnceWith(
        'Збережено. Сеньйору запропоновано 40% замість чинних 30%',
      )
    })

    it('on error toasts the save fallback and keeps the dialog open', async () => {
      patchMock.mockRejectedValue(axiosErr())
      const { result, args } = setup()
      await act(() => result.current.updateMutation.mutateAsync({} as never).catch(() => {}))
      expect(toastError).toHaveBeenCalledExactlyOnceWith(SAVE_FALLBACK)
      expect(args.onClose).not.toHaveBeenCalled()
    })

    // PR #1611 round 1 (SO-4, CR-M-2): the profile PATCH saved, the share PATCH after it failed.
    it('a failed share PATCH after a saved profile refreshes the lists and says only the share was not saved', async () => {
      patchMock
        .mockResolvedValueOnce({ data: {} })
        .mockRejectedValueOnce(
          axiosErr({ statusCode: 409, code: 'USER_NOT_FOUND', message: 'boom' }),
        )
      const { result, args, invalidate } = setup()
      await act(() =>
        result.current.updateMutation
          .mutateAsync({ displayName: 'Y', managerSharePercent: 45 } as never)
          .catch(() => {}),
      )
      expect(keys(invalidate)).toEqual([
        ['users-admin'],
        ['users'],
        ['teams'],
        ['user-profile', 'edit-1'],
      ])
      expect(toastError).toHaveBeenCalledExactlyOnceWith(
        'Профіль збережено, але частку менеджера не збережено',
        { description: 'Користувача не знайдено' },
      )
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(args.onClose).not.toHaveBeenCalled()
    })

    it('a failed share PATCH without a backend message falls back to a retry hint', async () => {
      patchMock.mockResolvedValueOnce({ data: {} }).mockRejectedValueOnce(axiosErr())
      const { result } = setup()
      await act(() =>
        result.current.updateMutation
          .mutateAsync({ displayName: 'Y', managerSharePercent: 45 } as never)
          .catch(() => {}),
      )
      expect(toastError).toHaveBeenCalledExactlyOnceWith(
        'Профіль збережено, але частку менеджера не збережено',
        { description: 'Спробуйте зберегти частку ще раз' },
      )
    })

    it('a failed profile PATCH still refreshes the lists', async () => {
      patchMock.mockRejectedValue(axiosErr())
      const { result, invalidate } = setup()
      await act(() => result.current.updateMutation.mutateAsync({} as never).catch(() => {}))
      expect(keys(invalidate)).toEqual([
        ['users-admin'],
        ['users'],
        ['teams'],
        ['user-profile', 'edit-1'],
      ])
    })
  })

  // Issue: #1872 QA-LOW-1. A second press before the next render sent the form twice.
  it.each([
    ['createMutation', postMock, '/users'],
    ['createDropMutation', postMock, '/users/drops'],
    ['wizardUpdateMutation', patchMock, '/users/created-1'],
    ['markReadyMutation', postMock, '/users/created-1/contract/ready'],
    ['updateMutation', patchMock, '/users/edit-1'],
  ] as const)('two fast presses of %s send one request', async (name, mock, url) => {
    mock.mockResolvedValue({ data: { id: 'new-1' } })
    const { result } = setup()
    const press = result.current[name].mutate as (data: unknown) => void
    act(() => {
      press({ role: 'JUNIOR' })
      press({ role: 'JUNIOR' })
    })
    await waitFor(() => expect(result.current[name].isSuccess).toBe(true))
    expect(mock.mock.calls.map((c) => c[0])).toEqual([url])
  })

  describe('explainUserMutationError', () => {
    it('prefers the text of a backend error code, else the fallback', async () => {
      const { result } = setup()
      await waitFor(() => expect(result.current.explainUserMutationError).toBeTypeOf('function'))
      expect(
        result.current.explainUserMutationError(
          axiosErr({ statusCode: 409, code: 'USER_EMAIL_EXISTS', message: 'Email already used' }),
          'fb',
        ),
      ).toBe('Ця електронна адреса вже зайнята. Введіть іншу')
      expect(
        result.current.explainUserMutationError(axiosErr({ message: 'Email already used' }), 'fb'),
      ).toBe('fb')
      expect(result.current.explainUserMutationError(axiosErr(), 'fb')).toBe('fb')
    })
  })
})
