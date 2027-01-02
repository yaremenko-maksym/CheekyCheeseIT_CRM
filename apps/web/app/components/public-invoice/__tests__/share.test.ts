import { describe, expect, it, vi } from 'vitest'
import { canonicalVerifyUrl, shareVerifyUrl } from '../share'

const URL_ = 'https://app.example.test/invoice/v/00000000-0000-4000-8000-000000000104'

describe('canonicalVerifyUrl', () => {
  it('builds the route URL from the origin and the transaction id only', () => {
    expect(
      canonicalVerifyUrl('https://app.example.test', '00000000-0000-4000-8000-000000000104'),
    ).toBe(URL_)
  })

  it('encodes the id so it cannot add a path, query or fragment', () => {
    expect(canonicalVerifyUrl('https://a.test', 'x/../y?z#w')).toBe(
      'https://a.test/invoice/v/x%2F..%2Fy%3Fz%23w',
    )
  })
})

describe('shareVerifyUrl', () => {
  it('passes only the url to the native picker', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    const writeText = vi.fn()
    await expect(shareVerifyUrl(URL_, { share, clipboard: { writeText } })).resolves.toBe('shared')
    expect(share).toHaveBeenCalledWith({ url: URL_ })
    expect(writeText).not.toHaveBeenCalled()
  })

  it('is silent when the picker is dismissed', async () => {
    const share = vi.fn().mockRejectedValue(new DOMException('cancel', 'AbortError'))
    const writeText = vi.fn()
    await expect(shareVerifyUrl(URL_, { share, clipboard: { writeText } })).resolves.toBe(
      'cancelled',
    )
    expect(writeText).not.toHaveBeenCalled()
  })

  it('copies the same url when the picker is unavailable', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    await expect(shareVerifyUrl(URL_, { clipboard: { writeText } })).resolves.toBe('copied')
    expect(writeText).toHaveBeenCalledWith(URL_)
  })

  it('falls back to copy when the picker fails for another reason', async () => {
    const share = vi.fn().mockRejectedValue(new DOMException('denied', 'NotAllowedError'))
    const writeText = vi.fn().mockResolvedValue(undefined)
    await expect(shareVerifyUrl(URL_, { share, clipboard: { writeText } })).resolves.toBe('copied')
  })

  it('reports failure when the clipboard rejects', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    await expect(shareVerifyUrl(URL_, { clipboard: { writeText } })).resolves.toBe('failed')
  })

  it('reports failure when neither picker nor clipboard exists', async () => {
    await expect(shareVerifyUrl(URL_, {})).resolves.toBe('failed')
  })
})
