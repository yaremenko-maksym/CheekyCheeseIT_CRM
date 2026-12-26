import { onlineManager } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { createQueryClient } from './query-client'

afterEach(() => {
  onlineManager.setOnline(true)
})

it('a write pressed offline fails at once and is not sent when the connection is back', async () => {
  const send = vi.fn().mockRejectedValue(new Error('Network Error'))
  const client = createQueryClient()
  client.mount()
  onlineManager.setOnline(false)

  const press = client.getMutationCache().build(client, { mutationFn: send })
  await expect(press.execute(undefined)).rejects.toThrow('Network Error')
  expect(press.state).toMatchObject({ status: 'error', isPaused: false })
  // The library also lets an unknown mode through here; only this one is never held.
  expect(client.getDefaultOptions().mutations?.networkMode).toBe('always')

  onlineManager.setOnline(true)
  await client.resumePausedMutations()
  expect(send).toHaveBeenCalledTimes(1)
  client.unmount()
})
