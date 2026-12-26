import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetThrottleForTests, boundedFetchBytes, boundedFetchText } from './bounded-fetch'

// Backlog 341f: bounded-fetch resolves each hop's host before fetch; fetch is stubbed here, so is DNS.
vi.mock('./egress-lookup', () => ({ assertEgressAllowed: async () => undefined }))

const hosts = ['api.example.test']
const url = 'https://api.example.test/feed'
// "Привіт" in windows-1251: bytes a UTF-8 read cannot represent.
const CP1251 = Uint8Array.of(0xcf, 0xf0, 0xe8, 0xe2, 0xb3, 0xf2)

const respond = (
  body: ConstructorParameters<typeof Response>[0],
  headers: Record<string, string> = {},
) => {
  const response = new Response(body, { status: 200, headers })
  Object.defineProperty(response, 'url', { value: url })
  return response
}

beforeEach(() => __resetThrottleForTests())
afterEach(() => vi.unstubAllGlobals())

describe('boundedFetchBytes (backlog 295)', () => {
  it('returns the body bytes untouched and the raw Content-Type', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(respond(CP1251, { 'content-type': 'text/xml; charset=windows-1251' })),
    )
    const fetched = await boundedFetchBytes(url, { allowedHosts: hosts, minGapMs: 0 })
    expect([...fetched.bytes]).toEqual([...CP1251])
    expect(fetched.contentType).toBe('text/xml; charset=windows-1251')
  })

  it('answers an empty body with zero bytes and a null Content-Type when none was sent', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respond(null)))
    const fetched = await boundedFetchBytes(url, { allowedHosts: hosts, minGapMs: 0 })
    expect(fetched.bytes.byteLength).toBe(0)
    expect(fetched.contentType).toBeNull()
  })

  it('keeps the shared limits: a body over the cap is refused', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respond(new Uint8Array(64))))
    await expect(
      boundedFetchBytes(url, { allowedHosts: hosts, minGapMs: 0, maxBytes: 16 }),
    ).rejects.toThrow(/too large/)
  })

  it('keeps host pinning: a foreign host is refused before any request', async () => {
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    await expect(boundedFetchBytes('https://evil.test/x', { allowedHosts: hosts })).rejects.toThrow(
      /not allowed/,
    )
    expect(f).not.toHaveBeenCalled()
  })

  it('leaves boundedFetchText a lossy UTF-8 read of the same bytes, as before', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respond(CP1251)))
    const text = await boundedFetchText(url, { allowedHosts: hosts, minGapMs: 0 })
    expect(text).toBe(new TextDecoder('utf-8').decode(CP1251))
    expect(text).toContain('�')
    expect(text).not.toContain('П')
  })
})
