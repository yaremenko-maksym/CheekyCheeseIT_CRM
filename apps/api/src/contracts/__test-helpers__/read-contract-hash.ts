import type { FastifyReply } from 'fastify'
import { CONTRACT_TEXT_HASH_HEADER, type SessionUser } from '@crm/shared'
import type { OnboardingContractController } from '../onboarding-contract.controller'

/** The text hash the sign page gets with the preview, from the real preview route. */
export async function readContractHash(
  controller: OnboardingContractController,
  signer: SessionUser,
): Promise<string> {
  const headers = new Map<string, unknown>()
  const reply = {
    header(name: string, value: unknown) {
      headers.set(name, value)
      return reply
    },
    send: async () => undefined,
  }
  await controller.getOwnPdf(signer, reply as unknown as FastifyReply, { userId: signer.id })
  return headers.get(CONTRACT_TEXT_HASH_HEADER) as string
}
