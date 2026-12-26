/**
 * `cancelShareProposalsInTx`: the one place that ends both kinds of pending share proposal of a
 * person. The real-DB proof is `projects/share-proposal-cancel.realdb.integration.spec.ts`; this file
 * is what the mutation gate can execute.
 */
import { describe, expect, it, vi } from 'vitest'
import { SeniorShareChangeService } from './senior-share-change.service'
import { UsersService } from './users.service'

const TX = { tx: true } as never

function makeSvc(status: 'PENDING' | 'NONE') {
  const log: string[] = []
  const getStatusInTx = vi.fn(async () => status)
  const cancelPendingOfSeniorInTx = vi.fn(async () => {
    log.push('projects')
  })
  const svc = new SeniorShareChangeService(
    {} as never,
    { getStatusInTx } as never,
    {} as never,
    {} as never,
    { cancelPendingOfSeniorInTx } as never,
  )
  const own = vi
    .spyOn(
      svc as unknown as { cancelSeniorShareChangeCore: () => Promise<void> },
      'cancelSeniorShareChangeCore',
    )
    .mockImplementation(async () => {
      log.push('own')
    })
  return { svc, log, own, getStatusInTx, cancelPendingOfSeniorInTx }
}

describe('SeniorShareChangeService.cancelShareProposalsInTx', () => {
  it('ends the own proposal, then those of the projects, with every argument handed over', async () => {
    const h = makeSvc('PENDING')
    const team = { id: 't1', strength: 'update' } as const
    await h.svc.cancelShareProposalsInTx(TX, 'u1', 'op-1', team, ['p1'])
    expect(h.log).toEqual(['own', 'projects'])
    expect(h.getStatusInTx).toHaveBeenCalledWith(TX, 'USER_SENIOR_SHARE', 'u1')
    expect(h.own).toHaveBeenCalledWith(TX, 'u1')
    expect(h.cancelPendingOfSeniorInTx).toHaveBeenCalledWith(TX, 'u1', 'op-1', team, ['p1'])
  })

  it('no own proposal: only the projects are asked', async () => {
    const h = makeSvc('NONE')
    await h.svc.cancelShareProposalsInTx(TX, 'u1', null)
    expect(h.log).toEqual(['projects'])
    expect(h.cancelPendingOfSeniorInTx).toHaveBeenCalledWith(TX, 'u1', null, undefined, undefined)
  })
})

describe('UsersService.cancelShareProposalsInTx', () => {
  it('hands the call to the sibling as it is', async () => {
    const cancel = vi.fn(async () => undefined)
    const svc = Object.create(UsersService.prototype) as UsersService
    Object.assign(svc, { _seniorShare: { cancelShareProposalsInTx: cancel } })
    await svc.cancelShareProposalsInTx(TX, 'u1', 'op-1', { id: 't1', strength: 'update' }, ['p1'])
    expect(cancel).toHaveBeenCalledWith(TX, 'u1', 'op-1', { id: 't1', strength: 'update' }, ['p1'])
  })
})
