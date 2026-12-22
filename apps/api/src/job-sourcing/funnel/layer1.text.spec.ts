import { describe, expect, it } from 'vitest'
import { textSources } from './layer1.text'

const input = {
  title: 'Backend Developer',
  location: null,
  descriptionMd: 'Body',
  remote: null,
  employmentType: null,
  seniorityHint: null,
  dates: [],
}

describe('textSources', () => {
  it('reads the title and the body alone when the posting has no hints and no tags field', () => {
    expect(textSources(input)).toEqual([
      { source: 'TITLE', field: 'title', text: 'Backend Developer' },
      { source: 'BODY', field: 'descriptionMd', text: 'Body' },
    ])
  })

  it('puts the structured hints between the title and the body, one entry per tag', () => {
    const sources = textSources({
      ...input,
      location: 'Kyiv',
      employmentType: 'Full-time',
      seniorityHint: 'Senior',
      tags: ['node', 'remote'],
    })
    expect(sources.map((s) => [s.source, s.field, s.text])).toEqual([
      ['TITLE', 'title', 'Backend Developer'],
      ['STRUCTURED', 'location', 'Kyiv'],
      ['STRUCTURED', 'employmentType', 'Full-time'],
      ['STRUCTURED', 'seniorityHint', 'Senior'],
      ['STRUCTURED', 'tags', 'node'],
      ['STRUCTURED', 'tags', 'remote'],
      ['BODY', 'descriptionMd', 'Body'],
    ])
  })
})
