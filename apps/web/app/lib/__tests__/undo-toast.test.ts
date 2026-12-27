import { act, renderHook } from '@testing-library/react'
import { msg } from '@lingui/core/macro'
import { describe, expect, it, vi } from 'vitest'
import * as telemetry from '@/lib/telemetry/errors'

describe('undo-toast store', () => {
  it('pins the owner-approved durations: 4 s, 6 s with an action, 6 s undo window', async () => {
    const { FEEDBACK_TIMING } = await import('@/lib/undo-toast')
    expect(FEEDBACK_TIMING).toEqual({
      snackbarMs: 4000,
      snackbarWithActionMs: 6000,
      undoWindowMs: 6000,
    })
  })

  it('starts with nothing visible in a fresh module', async () => {
    vi.resetModules()
    const fresh = await import('@/lib/undo-toast')
    const { result } = renderHook(() => fresh.useVisibleFeedback())
    expect(result.current).toEqual([])
  })

  it('an unsubscribed listener hears nothing more', async () => {
    const store = await import('@/lib/undo-toast')
    const listener = vi.fn()
    const unsubscribe = store.subscribeFeedback(listener)
    unsubscribe()
    store.snackbar({ message: msg`Збережено` })
    expect(listener).not.toHaveBeenCalled()
    store.clearSnackbars()
  })

  it('the same words wait for their turn once; other words, values and actions wait too', async () => {
    const store = await import('@/lib/undo-toast')
    const { result } = renderHook(() => store.useVisibleFeedback())
    const text = (name: string) => ({ ...msg`Збережено {name}`, values: { name } })
    const run = () => {}
    act(() => {
      for (const name of ['А', 'А', 'А', 'Б', 'А']) store.snackbar({ message: text(name) })
      store.snackbar({ message: text('А'), action: { label: msg`Відкрити`, run } })
      store.snackbar({ message: msg`Готово` })
    })
    const told: unknown[] = []
    while (result.current[0]) {
      const { id, message, action } = result.current[0]
      told.push([message.values?.name, action !== undefined])
      act(() => store.dismissFeedback(id))
    }
    expect(told).toEqual([
      ['А', false],
      ['А', false],
      ['Б', false],
      ['А', true],
      [undefined, false],
    ])
  })

  it('different words without values all get their turn', async () => {
    const store = await import('@/lib/undo-toast')
    const { result } = renderHook(() => store.useVisibleFeedback())
    const words = [msg`Готово`, msg`Збережено`, msg`Видалено`]
    act(() => words.forEach((message) => store.snackbar({ message })))
    const told: string[] = []
    while (result.current[0]) {
      const { id, message } = result.current[0]
      told.push(message.id)
      act(() => store.dismissFeedback(id))
    }
    expect(told).toEqual(words.map(({ id }) => id))
  })

  it('with globalThis.reportError undefined, a rejected undo() without onError does not throw and reaches the telemetry funnel', async () => {
    const telemetry = await import('@/lib/telemetry/errors')
    const spy = vi.spyOn(telemetry, 'reportCaughtError').mockImplementation(() => {})
    const original = (globalThis as unknown as { reportError?: unknown }).reportError
    // @ts-expect-error test Safari <15.4 where reportError is undefined
    delete globalThis.reportError
    try {
      const store = await import('@/lib/undo-toast')
      const { result } = renderHook(() => store.useVisibleFeedback())
      const error = new Error('network down')
      act(() => {
        store.undoToast({
          message: msg`Архівовано: Тест`,
          undo: () => Promise.reject(error),
        })
      })
      const undoItem = result.current.find((item) => item.kind === 'undo')
      expect(undoItem).toBeDefined()
      expect(undoItem?.action).toBeDefined()

      // Running the action should not throw ReferenceError even with reportError absent
      await act(async () => {
        undoItem?.action?.run()
        await Promise.resolve()
      })

      expect(spy).toHaveBeenCalledWith(error)
      act(() => {
        store.clearSnackbars()
      })
    } finally {
      spy.mockRestore()
      if (original !== undefined) {
        ;(globalThis as unknown as { reportError: unknown }).reportError = original
      }
    }
  })

  it('a rejected undo() with Object.create(null) and no onError produces no unhandled rejection', async () => {
    const spy = vi.spyOn(telemetry, 'reportClientError').mockImplementation(() => {})
    try {
      const store = await import('@/lib/undo-toast')
      const { result } = renderHook(() => store.useVisibleFeedback())
      const unstringifyable = Object.create(null) as unknown
      act(() => {
        store.undoToast({
          message: msg`Архівовано: Тест`,
          undo: () => Promise.reject(unstringifyable),
        })
      })
      const undoItem = result.current.find((item) => item.kind === 'undo')
      expect(undoItem).toBeDefined()
      expect(undoItem?.action).toBeDefined()

      await act(async () => {
        undoItem?.action?.run()
        await Promise.resolve()
      })

      act(() => {
        store.clearSnackbars()
      })
    } finally {
      spy.mockRestore()
    }
  })

  it('a double press on «Скасувати» is one request; after its failure it can be pressed again', async () => {
    const store = await import('@/lib/undo-toast')
    const { result } = renderHook(() => store.useVisibleFeedback())
    let fail!: (why: Error) => void
    const undo = vi.fn(() => new Promise<void>((_done, refuse) => (fail = refuse)))
    const onError = vi.fn()
    act(() => store.undoToast({ message: msg`Архівовано: Тест`, undo, onError }))
    const press = () => result.current[0]!.action!.run()
    press()
    press()
    expect(undo).toHaveBeenCalledOnce()
    await act(async () => fail(new Error('network down')))
    expect(onError).toHaveBeenCalledOnce()
    press()
    expect(undo).toHaveBeenCalledTimes(2)
    act(() => store.clearSnackbars())
  })

  it('takes another action label, and «Скасувати» stays the default', async () => {
    const store = await import('@/lib/undo-toast')
    const { result } = renderHook(() => store.useVisibleFeedback())
    const undo = () => Promise.resolve()
    act(() => {
      store.undoToast({ message: msg`Архівовано: Тест`, undo, label: msg`Відновити` })
      store.undoToast({ message: msg`Архівовано: Інша`, undo })
    })
    expect(result.current.map((e) => e.action?.label.message)).toEqual(['Відновити', 'Скасувати'])
    act(() => store.clearSnackbars())
  })

  it('dismissUndoOf drops every undo of that subject and nothing else', async () => {
    const store = await import('@/lib/undo-toast')
    const { result } = renderHook(() => store.useVisibleFeedback())
    const undo = () => Promise.resolve()
    act(() => {
      store.undoToast({ message: msg`Архівовано: Тест`, undo, subject: 'u-1' })
      store.undoToast({ message: msg`Архівовано: Інша`, undo, subject: 'u-2' })
      store.undoToast({ message: msg`Архівовано: Без предмета`, undo })
      store.snackbar({ message: msg`Готово` })
    })
    act(() => store.dismissUndoOf('u-1'))
    expect(result.current.map((e) => e.message.message)).toEqual([
      'Архівовано: Інша',
      'Архівовано: Без предмета',
      'Готово',
    ])
    act(() => store.clearSnackbars())
  })
})
