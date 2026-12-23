import { renderHook } from '@testing-library/react'
import type { UserProfileDto } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { useUserMock } = vi.hoisted(() => ({ useUserMock: vi.fn() }))
vi.mock('@/hooks/use-user-profile', () => ({ useUser: useUserMock }))

import { useEditingUser } from '../useEditingUser'

function dto(over: Record<string, unknown>): UserProfileDto {
  return {
    id: 'u-1',
    email: 'slim@x.io',
    displayName: 'Slim',
    ...over,
  } as unknown as UserProfileDto
}

/** What this opening itself asked for and got. */
const landed = (over: Record<string, unknown>) => ({
  data: { user: dto(over) },
  isFetchedAfterMount: true,
  isError: false,
})

describe('useEditingUser', () => {
  beforeEach(() => {
    useUserMock.mockReset()
    useUserMock.mockReturnValue({ data: undefined })
  })

  it('returns null in create mode even when a user is passed', () => {
    const { result } = renderHook(() =>
      useEditingUser({ isEdit: false, open: true, listUser: dto({}) }),
    )
    expect(result.current.editingUser).toBeNull()
    expect(result.current.fullProfileLoadedId).toBeNull()
  })

  it('returns null in edit mode without a list user', () => {
    const { result } = renderHook(() =>
      useEditingUser({ isEdit: true, open: true, listUser: null }),
    )
    expect(result.current.editingUser).toBeNull()
    expect(useUserMock).toHaveBeenCalledWith(undefined, false, 'always')
  })

  it('stays null with no list user even if a stale full profile is cached', () => {
    useUserMock.mockReturnValue(landed({}))
    const { result } = renderHook(() =>
      useEditingUser({ isEdit: true, open: true, listUser: null }),
    )
    expect(result.current.editingUser).toBeNull()
    expect(result.current.fullProfileLoadedId).toBeNull()
  })

  it('recomputes when the list user or the full profile changes', () => {
    const first = dto({})
    const second = dto({ id: 'u-3', displayName: 'Third' })
    const { result, rerender } = renderHook(
      (p: { listUser: UserProfileDto }) =>
        useEditingUser({ isEdit: true, open: true, listUser: p.listUser }),
      { initialProps: { listUser: first } },
    )
    expect(result.current.editingUser).toBe(first)
    rerender({ listUser: second })
    expect(result.current.editingUser).toBe(second)
    useUserMock.mockReturnValue(landed({ id: 'u-3', displayName: 'Full3' }))
    rerender({ listUser: second })
    expect(result.current.editingUser?.displayName).toBe('Full3')
    expect(result.current.fullProfileLoadedId).toBe('u-3')
  })

  it('falls back to the slim list user until the full profile loads', () => {
    const slim = dto({})
    const { result } = renderHook(() =>
      useEditingUser({ isEdit: true, open: true, listUser: slim }),
    )
    expect(result.current.editingUser).toBe(slim)
    expect(result.current.fullProfileLoadedId).toBeNull()
  })

  it('merges the full profile over the slim user (full wins, slim-only keys kept)', () => {
    const slim = dto({ slimOnly: 'keep', displayName: 'Slim' })
    useUserMock.mockReturnValue(landed({ displayName: 'Full', walletUsdtErc20: '0xabc' }))
    const { result } = renderHook(() =>
      useEditingUser({ isEdit: true, open: true, listUser: slim }),
    )
    expect(result.current.editingUser).toEqual({
      id: 'u-1',
      email: 'slim@x.io',
      displayName: 'Full',
      slimOnly: 'keep',
      walletUsdtErc20: '0xabc',
    })
    expect(result.current.fullProfileLoadedId).toBe('u-1')
  })

  it('ignores a full profile that belongs to a different user', () => {
    const slim = dto({})
    useUserMock.mockReturnValue(landed({ id: 'u-2', displayName: 'Other' }))
    const { result } = renderHook(() =>
      useEditingUser({ isEdit: true, open: true, listUser: slim }),
    )
    expect(result.current.editingUser).toBe(slim)
    expect(result.current.fullProfileLoadedId).toBeNull()
  })

  it('enables the fetch only for an open edit dialog with a list user', () => {
    const slim = dto({})
    renderHook(() => useEditingUser({ isEdit: true, open: true, listUser: slim }))
    expect(useUserMock).toHaveBeenLastCalledWith('u-1', true, 'always')
    renderHook(() => useEditingUser({ isEdit: true, open: false, listUser: slim }))
    expect(useUserMock).toHaveBeenLastCalledWith('u-1', false, 'always')
    renderHook(() => useEditingUser({ isEdit: false, open: true, listUser: slim }))
    expect(useUserMock).toHaveBeenLastCalledWith('u-1', false, 'always')
  })

  it('has failed only when nobody is asking and the profile is not there', () => {
    const state = (over: object, isEdit = true) => {
      useUserMock.mockReturnValue({ data: undefined, isError: true, isFetching: false, ...over })
      return renderHook(() =>
        useEditingUser({ isEdit, open: true, listUser: isEdit ? dto({}) : null }),
      ).result.current.loadFailed
    }
    expect(state({})).toBe(true)
    expect(state({ isError: false })).toBe(false)
    expect(state({ isFetching: true })).toBe(false)
    // The cached profile may be older than the last save, so it does not count.
    expect(state({ data: { user: dto({}) }, isFetchedAfterMount: true })).toBe(true)
  })

  it('a cached profile waits for the answer; once there, a failed refetch takes nothing', () => {
    const answers = (over: object) => useUserMock.mockReturnValue({ ...landed({}), ...over })
    answers({ isFetchedAfterMount: false })
    const slim = dto({})
    const { result, rerender } = renderHook(() =>
      useEditingUser({ isEdit: true, open: true, listUser: slim }),
    )
    expect(result.current.fullProfileLoadedId).toBeNull()
    answers({})
    rerender()
    expect(result.current.fullProfileLoadedId).toBe('u-1')
    answers({ isError: true, isFetching: false })
    rerender()
    expect(result.current.fullProfileLoadedId).toBe('u-1')
    expect(result.current.loadFailed).toBe(false)
  })
})
