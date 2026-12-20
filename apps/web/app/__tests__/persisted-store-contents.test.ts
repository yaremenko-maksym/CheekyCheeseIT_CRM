/**
 * Backlog 141 / 210: what the persisted query cache holds in IndexedDB, checked on the bytes
 * written, not on the allow-list. Real query client, real predicates from `__root.tsx`, real
 * library and persister; only `idb-keyval` (IndexedDB) is replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import {
  persistQueryClientRestore,
  persistQueryClientSave,
} from '@tanstack/react-query-persist-client'
import { PERSIST_KEY, persister } from '../lib/persister'
import { CACHE_BUSTER, shouldDehydrateMutation, shouldDehydrateQuery } from '../routes/__root'
import { PROJECTS_DEFAULT_QUERY_KEY } from '../hooks/use-project-approvals'
import { BOARD_SENIORS_QUERY_KEY } from '../routes/_authenticated/interviews/use-board-seniors'

const store = vi.hoisted(() => new Map<string, string>())

vi.mock('idb-keyval', () => ({
  get: (k: string) => Promise.resolve(store.get(k)),
  set: (k: string, v: string) => Promise.resolve(void store.set(k, v)),
  del: (k: string) => Promise.resolve(void store.delete(k)),
}))

// Every value below is unique, so finding one in the blob proves the field was written.
const EMAIL = 'member@example.test'
const NOTE = 'free-text note'
const RATE = 987_651
const SHARE = 43.21

const project = {
  id: 'p1',
  name: 'Project one',
  rate: RATE,
  seniorSharePercentOverride: SHARE,
  effectiveSeniorSharePercent: SHARE,
  dropSharePercent: SHARE,
  notesGeneral: NOTE,
  members: [{ userId: 'u1', email: EMAIL }],
}

/** The cache of a SENIOR who opened the project list, a project, a profile and the board. */
function seniorSession(): QueryClient {
  const qc = new QueryClient()
  qc.setQueryData(PROJECTS_DEFAULT_QUERY_KEY, [project])
  qc.setQueryData(['projects'], [project])
  qc.setQueryData(['projects', project.id], {
    ...project,
    effectiveTeam: { senior: { id: 'u1', email: EMAIL } },
  })
  qc.setQueryData(['user-projects', 'u1'], [project])
  qc.setQueryData(
    ['interviews', 'u1'],
    [{ id: 'i1', seniorName: 'Senior Name', notesGeneral: NOTE, notesSalaryReview: NOTE }],
  )
  qc.setQueryData(BOARD_SENIORS_QUERY_KEY, [{ id: 'u1', displayName: 'Senior Name' }])
  qc.setQueryData(['tos-current'], { id: 't1', bodyMarkdown: 'public terms' })
  return qc
}

const save = (queryClient: QueryClient) =>
  persistQueryClientSave({
    queryClient,
    persister,
    buster: CACHE_BUSTER,
    dehydrateOptions: { shouldDehydrateQuery, shouldDehydrateMutation },
  })

beforeEach(() => store.clear())

describe('persisted query cache: store contents', () => {
  it('a SENIOR session with projects loaded leaves no e-mail, rate, share or note in IndexedDB', async () => {
    await save(seniorSession())

    await vi.waitFor(() => expect(store.has(PERSIST_KEY)).toBe(true))
    const blob = store.get(PERSIST_KEY) ?? ''
    // control: the write happened and reference data is in it
    expect(blob).toContain('public terms')

    const sensitive = [EMAIL, NOTE, String(RATE), String(SHARE), 'effectiveTeam', 'Senior Name']
    expect(sensitive.filter((value) => blob.includes(value))).toEqual([])
  })

  // The previous version wrote the bare build version as the buster. A build without the version
  // argument (`ARG VITE_BUILD_VERSION=`) wrote '', the same string for every such build.
  it.each([import.meta.env.VITE_BUILD_VERSION ?? import.meta.env.MODE, '', 'b-previous'])(
    'a copy written by the previous version (buster "%s") is deleted on the first load, never restored',
    async (buster) => {
      const queries = [
        {
          queryKey: ['projects'],
          queryHash: '["projects"]',
          state: { status: 'success', data: [project], dataUpdatedAt: Date.now() },
        },
      ]
      store.set(
        PERSIST_KEY,
        JSON.stringify({ buster, timestamp: Date.now(), clientState: { mutations: [], queries } }),
      )
      const queryClient = new QueryClient()

      await persistQueryClientRestore({ queryClient, persister, buster: CACHE_BUSTER })

      expect(store.has(PERSIST_KEY)).toBe(false)
      expect(queryClient.getQueryCache().getAll()).toEqual([])
    },
  )
})

describe('CACHE_BUSTER', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it.each([
    ['b-abc123', 'b-abc123:2'],
    [undefined, `${import.meta.env.MODE}:2`],
  ])('build version %s gives the buster %s', async (version, expected) => {
    vi.stubEnv('VITE_BUILD_VERSION', version)
    vi.resetModules()

    const root = await import('../routes/__root')

    expect(root.CACHE_BUSTER).toBe(expected)
  })
})
