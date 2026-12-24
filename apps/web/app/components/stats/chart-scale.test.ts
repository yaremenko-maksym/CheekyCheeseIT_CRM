import { describe, expect, it } from 'vitest'
import { chartScale, formatBarValue, formatTick, type ChartUnit } from './chart-scale'

const K = 1_000
const M = 1_000_000

describe('chartScale', () => {
  // The first is the frame of the design plus its negative tick, the second a frame; #1762 is the third.
  it.each<[string, number[], number[], number]>([
    ['profit with one loss', [7800, 3200, -1100], [-4 * K, 0, 4 * K, 8 * K], K],
    ['income', [21300, 12800], [0, 8 * K, 16 * K, 24 * K], K],
    ['losses of nearly the same size', [-M, -1005 * K, -1010 * K], [-800 * K, -400 * K, 0], M],
    ['a big loss beside a small gain', [83 * K, -67896724], [-60 * M, -40 * M, -20 * M, 0], M],
    ['a gain and a loss alike', [100, -100], [-100, -50, 0, 50, 100], 1],
    ['a loss a little bigger than the gain', [100, -101], [-80, 0, 80], 1],
    ['alike, off the round step: the gain still gets its tick', [70, -70], [-40, 0, 40, 80], 1],
    ['a step past the largest digit', [36], [0, 10, 20, 30, 40], 1],
    ['a few dollars', [52.5], [0, 20, 40, 60], 1],
    ['just under a thousand', [999], [0, 400, 800, 1200], 1],
    ['a thousand', [K], [0, 400, 800, 1200], K],
    ['just under a million', [M - 1], [0, 400 * K, 800 * K, 1200 * K], K],
    ['a loss of a million', [-M], [-800 * K, -400 * K, 0], M],
    ['a round maximum is the top tick', [8 * K], [0, 2 * K, 4 * K, 6 * K, 8 * K], K],
    ['cents: no tick finer than one', [0.02], [0, 0.01, 0.02], 1],
    ['a loss below a cent still gets a negative tick', [-0.009], [-0.01, 0], 1],
    ['a loss far smaller than the gain', [K, -1], [-400, 0, 400, 800, 1200], K],
    ['nothing but zeros', [0, 0], [0], 1],
    ['no months', [], [0], 1],
  ])('%s', (_name, values, ticks, unit) => {
    const scale = chartScale(values)
    expect(scale.ticks).toEqual(ticks)
    expect(scale.unit).toBe(unit)
    // `-0` would print as a negative zero.
    expect(scale.ticks.some((t) => Object.is(t, -0))).toBe(false)
  })

  it.each<[number, number[]]>([
    [-8 * K, [-8 * K, -6 * K, -4 * K, -2 * K, 0]],
    [8 * K, [0, 2 * K, 4 * K, 6 * K, 8 * K]],
  ])('%d alone: all four steps on its side', (value, ticks) => {
    expect(chartScale([value]).ticks).toEqual(ticks)
  })

  it.each<[string, number[], [number, number]]>([
    // 10 % of the range below the lowest bar holds its label.
    ['a small loss: down to its tick, so the label has room too', [7800, -1100], [-4000, 8000]],
    ['a loss past its tick leaves room for its label', [7800, -5000], [-6280, 8000]],
    ['gains stand on zero and reach the top tick', [21300], [0, 24000]],
    ['losses hang from zero', [-1000], [-1100, 0]],
    ['mostly a loss: the top is the gain itself', [100, -900], [-1000, 100]],
    ['nothing to draw', [0], [0, 1]],
  ])('domain: %s', (_name, values, domain) => {
    expect(chartScale(values).domain).toEqual(domain)
  })

  it('at any size: zero is a tick, every bar is inside, no two ticks share a label', () => {
    for (let power = -2; power <= 9; power++)
      for (const lead of [1, 1.7, 2.4, 3.3, 4.9, 7.8, 9.99])
        for (const [low, high] of [
          [0, 1],
          [-0.1, 1],
          [-1, 1],
          [-1, 0.1],
          [-1, -0.99],
        ] as const) {
          const size = lead * 10 ** power
          const { ticks, domain, unit } = chartScale([low * size, high * size])
          expect(ticks).toContain(0)
          expect(ticks.length).toBeGreaterThan(1)
          expect(ticks.length).toBeLessThan(8)
          expect(domain[0]).toBeLessThanOrEqual(low * size)
          expect(domain[0]).toBeLessThanOrEqual(ticks[0]!)
          expect(ticks[0]! < 0).toBe(low < 0)
          expect(domain[1]).toBeGreaterThanOrEqual(high * size)
          const labels = ticks.map((t) => formatTick(t, unit, 'uk'))
          expect(new Set(labels).size).toBe(labels.length)
        }
  })
})

const plain = (text: string) => text.replace(/\s/g, ' ')

describe('formatTick', () => {
  it.each<[number, ChartUnit, string]>([
    [0, K, '0'],
    [4 * K, K, '4'],
    [-400 * K, M, '−0,4'],
    [1200 * K, K, '1 200'],
    [0.01, 1, '0,01'],
    [1234, K, '1,23'],
  ])('%d in units of %d -> %s', (value, unit, text) => {
    expect(plain(formatTick(value, unit, 'uk'))).toBe(text)
  })

  it('follows the language', () => {
    expect(formatTick(-400 * K, M, 'en')).toBe('−0.4')
  })
})

describe('formatBarValue', () => {
  it.each<[number, ChartUnit, string]>([
    [7800, K, '+7,8'],
    [7000, K, '+7,0'],
    [-1100, K, '−1,1'],
    // Too small to show in the unit: no sign on a zero.
    [-4, K, '0,0'],
    [0, K, '0,0'],
    [52.5, 1, '+52,5'],
    [100, 1, '+100'],
    [0.02, 1, '+0,02'],
    [52.567, 1, '+52,57'],
  ])('%d in units of %d -> %s', (value, unit, text) => {
    expect(formatBarValue(value, unit, 'uk', true)).toBe(text)
  })

  it.each<[number, string]>([
    [7800, '7,8'],
    [-1100, '−1,1'],
    [-4, '0,0'],
  ])('unsigned, %d has no plus and keeps a minus -> %s', (value, text) => {
    expect(formatBarValue(value, K, 'uk', false)).toBe(text)
  })

  it('follows the language', () => {
    expect(formatBarValue(-1100, K, 'en', true)).toBe('−1.1')
  })
})
