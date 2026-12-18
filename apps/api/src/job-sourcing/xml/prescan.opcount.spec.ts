/**
 * Backlog 306 (second residual): the prescan's cost is LINEAR, proven by counting operations.
 *
 * The wall-clock growth spec (`growth.timing.spec.ts`) fits an exponent to stopwatch readings, and
 * its 2.0 ceiling has a false-negative range: a quadratic PI scan with a 64-character step fits
 * BELOW 2.0 while a linear share dominates the fit, so the assertion stays green on a real
 * regression. A step count has no such range and no load sensitivity — the same input always
 * counts the same steps — so the doubling ratio of two counts (linear = 2.0) discriminates where
 * the exponent cannot. No wall-clock assertion anywhere in this file.
 *
 * The seam is `prescanStructure`'s optional `onStep`, called once per main-loop pass and once per
 * inner-loop iteration (the per-character walks in `endOfStartTag` / `endOfMarkupDeclaration`).
 * Shapes are the corpus builders from `growth.spec.ts` / `growth.timing.spec.ts`, so the shape
 * that timed quadratically is the shape counted here.
 *
 * One honest limit: the unterminated-PI shape's prescan path is a single native `indexOf` search
 * (`skipPast`), which has no JS inner loop to count — its step count stays constant and that case
 * asserts only that the count does not grow with input. The per-character inner loops, where a
 * JS-level quadratic would live, are covered by the other two shapes, whose counts must double.
 */

import { describe, expect, it } from 'vitest'
import { GROWTH_SHAPES } from '../../test/xml-corpus'
import { prescanStructure } from './prescan'

const GENEROUS = { maxDepth: 10_000, maxElements: 1_000_000, maxItems: 1_000_000 }

/** Linear growth doubles the count; 2.2 leaves slack for the constant terminating pass. */
const MAX_DOUBLING_RATIO = 2.2

function shapeByName(name: string): (n: number) => string {
  const shape = GROWTH_SHAPES.find((candidate) => candidate.name === name)
  expect(shape, `${name} must stay in the corpus under this name`).toBeDefined()
  return shape?.build as (n: number) => string
}

function countSteps(build: (n: number) => string, n: number): number {
  let steps = 0
  prescanStructure(build(n), GENEROUS, () => {
    steps += 1
  })
  return steps
}

describe('prescan operation count grows linearly (backlog 306)', () => {
  it.each([
    'unterminated processing instruction',
    'unterminated attribute value',
    'many sibling elements',
  ])('%s: steps at 2n and 4n stay within 2.2x of the previous doubling', (name) => {
    const build = shapeByName(name)
    const base = 2_000
    const stepsN = countSteps(build, base)
    const steps2N = countSteps(build, base * 2)
    const steps4N = countSteps(build, base * 4)

    // Positive control: the scanner really walked the input — a count of zero would make every
    // ratio below a division by nothing dressed as a pass.
    expect(stepsN).toBeGreaterThan(0)
    expect(steps2N / stepsN).toBeLessThanOrEqual(MAX_DOUBLING_RATIO)
    expect(steps4N / steps2N).toBeLessThanOrEqual(MAX_DOUBLING_RATIO)
  })

  it('the hook changes nothing: the outcome is identical with and without it', () => {
    const text = '<r><i a="1"><![CDATA[<b>not markup</b>]]></i><!-- x --></r>'
    let steps = 0
    const instrumented = prescanStructure(text, GENEROUS, () => {
      steps += 1
    })
    expect(instrumented).toEqual(prescanStructure(text, GENEROUS))
    expect(steps).toBeGreaterThan(0)
  })
})
