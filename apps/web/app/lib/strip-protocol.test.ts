import { describe, expect, it } from 'vitest'
import { stripProtocol } from './strip-protocol'

describe('stripProtocol', () => {
  it('strips http:// and https:// prefixes', () => {
    expect(stripProtocol('https://example.com')).toBe('example.com')
    expect(stripProtocol('http://example.com')).toBe('example.com')
  })

  it('strips the scheme case-insensitively', () => {
    expect(stripProtocol('HTTPS://example.com')).toBe('example.com')
    expect(stripProtocol('Http://example.com')).toBe('example.com')
    expect(stripProtocol('hTtPs://example.com')).toBe('example.com')
  })

  it('leaves protocol-relative and non-http urls untouched', () => {
    expect(stripProtocol('//example.com/path')).toBe('//example.com/path')
    expect(stripProtocol('mailto:a@b.c')).toBe('mailto:a@b.c')
    expect(stripProtocol('example.com')).toBe('example.com')
    expect(stripProtocol('')).toBe('')
    expect(stripProtocol('example.com/?next=https://other.com')).toBe(
      'example.com/?next=https://other.com',
    )
  })
})
