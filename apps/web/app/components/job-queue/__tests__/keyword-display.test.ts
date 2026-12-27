import { describe, expect, it } from 'vitest'
import { displayKeyword } from '../keyword-display'

describe('displayKeyword (backlog 415)', () => {
  it.each([
    ['typescript', 'TypeScript'],
    ['postgresql', 'PostgreSQL'],
    ['graphql', 'GraphQL'],
    ['node.js', 'Node.js'],
    ['nodejs', 'Node.js'],
    ['next.js', 'Next.js'],
    ['nestjs', 'NestJS'],
    ['ios', 'iOS'],
    ['aws', 'AWS'],
    ['ci/cd', 'CI/CD'],
    ['.net', '.NET'],
    ['c#', 'C#'],
    ['c++', 'C++'],
    ['REACT', 'React'],
    ['csharp', 'C#'],
    ['cplusplus', 'C++'],
    ['dotnet', '.NET'],
    ['k8s', 'Kubernetes'],
    ['golang', 'Go'],
  ])('maps the known keyword %s to %s', (raw, shown) => {
    expect(displayKeyword(raw)).toBe(shown)
  })

  it('leaves an unknown token exactly as stored', () => {
    expect(displayKeyword('someinhousetool')).toBe('someinhousetool')
    expect(displayKeyword('MiXeD-Unknown')).toBe('MiXeD-Unknown')
  })
})
