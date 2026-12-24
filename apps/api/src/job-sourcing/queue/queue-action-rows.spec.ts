import { HttpException } from '@nestjs/common'
import { describe, expect, it } from 'vitest'
import type { SqlExecutor } from '../scheduling/host-state'
import {
  dismissalAnswer,
  earlierAction,
  existingDismissal,
  existingSubmission,
  lockDuplicateSet,
  lockTarget,
  nameOf,
  writtenSubmission,
} from './queue-action-rows'
import type { WriteScope } from './queue-actions'

/** How each statement's rows are read; the order of the writes is in `queue-actions.service.spec.ts`. */

const ID = 'd1000000-0000-4000-aa00-000000000001'
const OTHER = 'd1000000-0000-4000-aa00-000000000002'
const AT = '2026-11-01T10:00:00.000Z'
const TEAM: WriteScope = {
  kind: 'TEAM',
  teamId: OTHER,
  seniorIds: [],
  versions: [],
  inputsVersion: 'v1',
  previousInputsVersion: 'v0',
}

const answering = (...rows: Record<string, unknown>[]): SqlExecutor => ({
  execute: async () => ({ rows }),
})

async function refusal(run: () => unknown): Promise<{ status: number; code: unknown }> {
  try {
    await run()
  } catch (error) {
    if (!(error instanceof HttpException)) throw error
    return {
      status: error.getStatus(),
      code: (error.getResponse() as Record<string, unknown>)['code'],
    }
  }
  throw new Error('expected a refusal')
}

describe('the rows of the queue writes', () => {
  it('writtenSubmission reads the row a write returned', () => {
    expect(writtenSubmission({ id: ID, version: '3', taken_at: new Date(AT) })).toEqual({
      id: ID,
      version: 3,
      takenAt: AT,
    })
  })

  it('writtenSubmission: a write that returned no row is the version conflict', async () => {
    expect(await refusal(() => writtenSubmission(undefined))).toEqual({
      status: 409,
      code: 'JOB_QUEUE_VERSION_CONFLICT',
    })
  })

  it('dismissalAnswer takes reason and version from the earlier action', () => {
    const earlier = {
      opportunity: OTHER,
      subscription: null,
      replay: { fp: 'f', dismissReason: 'SPAM' },
      version: 2,
      createdAt: AT,
    }
    expect(dismissalAnswer(ID, TEAM, earlier, true)).toEqual({
      opportunityId: ID,
      scope: 'TEAM',
      reason: 'SPAM',
      hidden: true,
      version: 2,
    })
  })

  it('lockDuplicateSet keeps the row order and a missing employer as null', async () => {
    const tx = answering(
      { id: ID, revision: '4', title: 'Developer', employer_name: null },
      { id: OTHER, revision: 1, title: 'Developer', employer_name: 'Acme' },
    )
    expect(await lockDuplicateSet(tx, ID)).toEqual([
      { id: ID, revision: 4, title: 'Developer', employerName: null },
      { id: OTHER, revision: 1, title: 'Developer', employerName: 'Acme' },
    ])
  })

  it('lockTarget passes on a row and is a 404 without one', async () => {
    await expect(lockTarget(answering({ id: ID }), ID)).resolves.toBeUndefined()
    expect((await refusal(() => lockTarget(answering(), ID))).status).toBe(404)
  })

  it('earlierAction: a new key is null, the same request is its logged answer', async () => {
    expect(await earlierAction(answering(), ID, 'key', 'f')).toBeNull()
    const row = {
      reason: '{"fp":"f"}',
      after_version: '2',
      created_at: AT,
      opportunity_id: ID,
      subscription_id: null,
    }
    expect(await earlierAction(answering(row), ID, 'key', 'f')).toEqual({
      opportunity: ID,
      subscription: null,
      replay: { fp: 'f' },
      version: 2,
      createdAt: AT,
    })
    const subscribed = await earlierAction(
      answering({ ...row, subscription_id: OTHER }),
      ID,
      'key',
      'f',
    )
    expect(subscribed?.subscription).toBe(OTHER)
  })

  it.each(['{"fp":"other"}', 'not json'])(
    'earlierAction: the key with the reason %s is the idempotency conflict',
    async (reason) => {
      expect(await refusal(() => earlierAction(answering({ reason }), ID, 'key', 'f'))).toEqual({
        status: 409,
        code: 'JOB_QUEUE_IDEMPOTENCY_CONFLICT',
      })
    },
  )

  it('existingSubmission reads the row, with a STUDIO row carrying no team', async () => {
    expect(await existingSubmission(answering(), ID, OTHER)).toBeNull()
    const row = { id: ID, state: 'TAKEN', team_id: null, version: '1' }
    const read = { id: ID, state: 'TAKEN', teamId: null, version: 1 }
    expect(await existingSubmission(answering(row), ID, OTHER)).toEqual(read)
    expect(await existingSubmission(answering({ ...row, team_id: OTHER }), ID, OTHER)).toEqual({
      ...read,
      teamId: OTHER,
    })
  })

  it('existingDismissal reads an undone and a standing dismissal', async () => {
    expect(await existingDismissal(answering(), ID, TEAM)).toBeNull()
    const row = { version: '2', reason: 'SPAM', undone_at: null }
    expect(await existingDismissal(answering(row), ID, TEAM)).toEqual({
      version: 2,
      reason: 'SPAM',
      undone: false,
    })
    expect(
      await existingDismissal(answering({ ...row, undone_at: new Date(AT) }), ID, TEAM),
    ).toMatchObject({ undone: true })
  })

  it('nameOf is null for a user that does not exist', async () => {
    expect(await nameOf(answering({ display_name: 'Someone' }), ID)).toBe('Someone')
    expect(await nameOf(answering(), ID)).toBeNull()
  })
})
