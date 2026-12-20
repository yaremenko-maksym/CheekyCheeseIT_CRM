// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isGitWorktree } from '../../vite.shared-root'

describe('isGitWorktree', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'git-worktree-'))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  // Backlog 384: the primary checkout's node_modules used to decide, so a worktree of a
  // checkout that was never installed ran without the worktree time limits.
  it('is true in a worktree whose primary checkout has no node_modules', () => {
    writeFileSync(path.join(root, '.git'), `gitdir: ${root}/primary/.git/worktrees/one\n`)
    expect(isGitWorktree(root)).toBe(true)
  })

  it('is false in the primary checkout, where .git is a directory', () => {
    mkdirSync(path.join(root, '.git'))
    expect(isGitWorktree(root)).toBe(false)
  })

  it('is false in a submodule, whose .git file points into modules', () => {
    writeFileSync(path.join(root, '.git'), 'gitdir: ../.git/modules/one\n')
    expect(isGitWorktree(root)).toBe(false)
  })

  it('is false without .git, as in the Docker build context', () => {
    expect(isGitWorktree(root)).toBe(false)
  })
})
