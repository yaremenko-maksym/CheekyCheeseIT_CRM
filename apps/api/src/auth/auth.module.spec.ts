import '../test/__test-helpers__/stub-heavy-packages'
import 'reflect-metadata'
import { MODULE_METADATA } from '@nestjs/common/constants'
import { describe, expect, it } from 'vitest'
import { UsersModule } from '../users/users.module'
import { AuthModule } from './auth.module'

/** Every module class reachable from `root`, following `forwardRef` and dynamic modules. */
function reachableModules(root: unknown): Set<unknown> {
  const seen = new Set<unknown>()
  const visit = (entry: unknown): void => {
    if (entry && typeof entry === 'object') {
      if ('forwardRef' in entry) visit((entry as { forwardRef: () => unknown }).forwardRef())
      if ('module' in entry) visit((entry as { module: unknown }).module)
      return
    }
    if (typeof entry !== 'function' || seen.has(entry)) return
    seen.add(entry)
    for (const i of (Reflect.getMetadata(MODULE_METADATA.IMPORTS, entry) ?? []) as unknown[])
      visit(i)
  }
  visit(root)
  return seen
}

describe('AuthModule stays out of the UsersModule import graph', () => {
  it('imports UsersModule directly, not through forwardRef', () => {
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AuthModule)).toContain(UsersModule)
  })

  it('no module UsersModule reaches imports AuthModule back', () => {
    const reached = reachableModules(UsersModule)
    // The walk really descended: UsersModule alone would make the next line vacuous.
    expect(reached.size).toBeGreaterThan(5)
    expect(reached).not.toContain(AuthModule)
  })
})
