import { describe, expect, it, vi } from 'vitest'

describe('assertTypstAvailable', () => {
  it('names the missing sandbox where the platform cannot start one', async () => {
    vi.doMock('./real-sandbox', () => ({ REAL_SANDBOX: false }))
    const { assertTypstAvailable } = await import('./typst-availability')
    expect(() => assertTypstAvailable()).toThrow(/cannot start the resume sandbox/)
  })
})
