import { rm } from 'node:fs/promises'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { removeScratchDir } from './resume-typst.service'

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  rm: vi.fn(),
}))

const DIR = '/scratch/crm-resume-SECRET'

async function warningFor(code: unknown): Promise<unknown[][]> {
  vi.mocked(rm).mockRejectedValueOnce(
    Object.assign(new Error(`EACCES: permission denied, rmdir '${DIR}'`), { code }),
  )
  const warn = vi.fn()
  await removeScratchDir(DIR, { warn })
  return warn.mock.calls
}

const line = (errno: string) => [[`Failed to remove a resume scratch directory: Error (${errno})`]]

describe('removeScratchDir: the errno in the warning', () => {
  beforeEach(() => {
    vi.mocked(rm).mockReset()
  })

  it.each(['EACCES', 'EBUSY', 'E2BIG', 'ERR_FS_EISDIR', 'E'.repeat(25)])(
    'logs %s',
    async (code) => {
      expect(await warningFor(code)).toEqual(line(code))
    },
  )

  it.each([
    ['a path', '/tmp/cv-ivan'],
    ['a code with a message after it', 'EACCES: secret'],
    ['a code with text before it', 'secret EACCES'],
    ['a code with a second line', 'EACCES\nsecret'],
    ['lower case', 'eacces'],
    ['a leading digit', '2BIG'],
    ['one letter', 'E'],
    ['more than 25 characters', 'E'.repeat(26)],
    ['an array that prints like a code', ['EACCES']],
    ['a number', 13],
    ['no code', undefined],
  ])('never logs %s', async (_what, code) => {
    expect(await warningFor(code)).toEqual(line('no errno'))
  })

  it.each([null, undefined])('a removal that rejects with %s does not throw', async (reason) => {
    vi.mocked(rm).mockRejectedValueOnce(reason)
    const warn = vi.fn()

    await removeScratchDir(DIR, { warn })

    expect(warn.mock.calls).toEqual([
      ['Failed to remove a resume scratch directory: unknown error (no errno)'],
    ])
  })
})
