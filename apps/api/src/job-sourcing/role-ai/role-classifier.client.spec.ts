import { describe, expect, it } from 'vitest'
import {
  classifyRolesBodySchema,
  classifyRolesInput,
  MAX_CLASSIFY_TITLE_CHARS,
} from '../../extraction-worker/link-contract'
import { MAX_WORKER_INPUT_CHARS } from '../../extraction-worker/schema'
import { classifyRolesRequest } from './role-classifier.client'

const INPUT = { title: 'Wizard of Things', description: 'Builds things.', categories: ['misc'] }

describe('classifyRolesRequest — the body always passes the worker schema', () => {
  it('cuts description to fit the cap', () => {
    const body = classifyRolesRequest({ ...INPUT, description: 'x'.repeat(MAX_WORKER_INPUT_CHARS) })
    if (body === null) throw new Error('expected a body')
    expect(classifyRolesInput(body)).toHaveLength(MAX_WORKER_INPUT_CHARS)
    expect(body.description).toMatch(/^x+$/)
    expect(classifyRolesBodySchema.safeParse(body).success).toBe(true)
  })

  it('cuts by the serialised length: escaped characters count as JSON writes them', () => {
    const body = classifyRolesRequest({ ...INPUT, description: '"'.repeat(MAX_WORKER_INPUT_CHARS) })
    if (body === null) throw new Error('expected a body')
    expect(classifyRolesInput(body).length).toBeLessThanOrEqual(MAX_WORKER_INPUT_CHARS)
    expect(classifyRolesInput(body).length).toBeGreaterThan(MAX_WORKER_INPUT_CHARS - 2)
  })

  it('a body that fits is sent whole', () => {
    expect(classifyRolesRequest(INPUT)).toEqual(INPUT)
  })

  it('clamps the title and the categories to the worker limits', () => {
    const body = classifyRolesRequest({
      title: 't'.repeat(MAX_CLASSIFY_TITLE_CHARS + 50),
      description: '',
      categories: Array.from({ length: 30 }, () => 'c'.repeat(150)),
    })
    if (body === null) throw new Error('expected a body')
    expect(body.title).toHaveLength(MAX_CLASSIFY_TITLE_CHARS)
    expect(body.categories).toHaveLength(20)
    expect(body.categories.every((c) => c.length === 100)).toBe(true)
    expect(classifyRolesBodySchema.safeParse(body).success).toBe(true)
  })

  it('strips contacts from every field before sending (no personal data)', () => {
    const body = classifyRolesRequest({
      title: 'Engineer, write to hr.person@example.com',
      description: 'Call +380 67 123 4567 or hr.person@example.com',
      categories: ['hr.person@example.com'],
    })
    expect(JSON.stringify(body)).not.toContain('hr.person@example.com')
    expect(JSON.stringify(body)).not.toContain('123 4567')
  })

  it('cuts the description to the ceiling it is given', () => {
    const body = classifyRolesRequest({ ...INPUT, description: 'x'.repeat(20_000) }, 1000)
    if (body === null) throw new Error('expected a body')
    expect(classifyRolesInput(body)).toHaveLength(1000)
  })

  it('an empty title is no body', () => {
    expect(classifyRolesRequest({ ...INPUT, title: '' })).toBeNull()
  })
})
