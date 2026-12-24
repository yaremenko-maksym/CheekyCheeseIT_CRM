import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { ApiErrorCode, OnboardingStatusDto, SessionUser } from '@crm/shared'
import {
  confirmOnboardingStep,
  fetchOnboardingStatus,
  ONBOARDING_STATUS_TIMEOUT_MS,
} from '@/context/onboarding'
import { getApiErrorCode, getApiErrorMessage, hasNoAnswer } from '@/lib/axios-utils'

/** Nothing has been sent; the message says why, an empty one leaves the word to the page. */
export class NotSent extends Error {}

/** All tabs share the session: another account is signed in by now, and the API refused it. */
const ACCOUNT_CHANGED: ApiErrorCode[] = [
  'CONTRACT_SIGN_ACCOUNT_CHANGED',
  'TOS_ACCEPT_ACCOUNT_CHANGED',
]

export const ONBOARDING_STATUS = ['onboarding-status']
export const AUTH_ME = ['auth', 'me']

/** The read of the account has no limit of its own, and a check that hangs could not be repeated. */
const inTime = <T>(work: Promise<T>) =>
  Promise.race([
    work,
    new Promise<never>((_, reject) => setTimeout(reject, ONBOARDING_STATUS_TIMEOUT_MS)),
  ])

/**
 * Signing the contract, or accepting the terms: a legal act that cannot be taken back.
 *
 * One request per press. `send` names the account that read the text, and the API refuses another
 * one. Offline nothing is sent, now or later. When no answer comes the page does not send again, it
 * asks the status whether the step is done.
 */
export function useStepWrite<Agreed extends { userId: string }, Result>({
  userId,
  step,
  prepare,
  send,
  onDone,
  onAskedAgain,
}: {
  /** The account that has the text open. */
  userId: string
  step: 'requiresContract' | 'requiresTos'
  /** The last look at the text before it is agreed to; throws `NotSent` when it has changed. */
  prepare?: (agreed: Agreed) => Promise<void>
  send: (agreed: Agreed) => Promise<Result>
  /** `null`: the step is done, but the answer to the request was lost. */
  onDone: (result: Result | null) => void
  /** The step is done, and the status asks for it once more: for another text. */
  onAskedAgain: () => void
}) {
  const { t } = useLingui()
  const client = useQueryClient()
  /** Clicks faster than a render would each send the form; a refusal opens it again, or a step asked for once more. */
  const sent = useRef(false)
  const [unknown, setUnknown] = useState(false)
  const [checking, setChecking] = useState(false)

  const assertOnline = () => {
    if (!navigator.onLine)
      throw new NotSent(
        t`Немає з’єднання, тож нічого не надіслано. Спробуйте ще раз, коли воно з’явиться`,
      )
  }

  const writing = useMutation({
    // Offline a write fails at once: a parked one would be sent by itself after a reconnect.
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    retry: false,
    // What was on the screen at the press, whatever the page shows by now.
    mutationFn: async (agreed: Agreed) => {
      assertOnline()
      try {
        await prepare?.(agreed)
      } catch (error) {
        if (error instanceof NotSent) throw error
        throw new NotSent(t`Не вдалося зв’язатися із сервером, тож нічого не надіслано`)
      }
      assertOnline()
      return send(agreed)
    },
    onSuccess: async (result, agreed) => {
      onDone(result)
      // Awaited: the button stays busy until the wizard has moved on.
      await confirmOnboardingStep(client, agreed.userId, { [step]: false })
      // Not when the step is done: it stays on the page while it fades out, and could be sent twice.
      if (!client.getQueryData<OnboardingStatusDto>(ONBOARDING_STATUS)?.[step]) return
      sent.current = false
      onAskedAgain()
    },
  })

  /** Asks the server whether the step is done, after a write whose answer is not known. */
  const check = async () => {
    setChecking(true)
    try {
      // Whose status it is comes first: that of another account says nothing about this step.
      await inTime(client.refetchQueries({ queryKey: AUTH_ME }, { throwOnError: true }))
      // Stryker disable next-line OptionalChaining: equivalent, signed out takes this page away and a throw here ends in the same place
      if (client.getQueryData<SessionUser | null>(AUTH_ME)?.id !== userId) return
      await client.cancelQueries({ queryKey: ONBOARDING_STATUS })
      const status = await client.fetchQuery<OnboardingStatusDto>({
        queryKey: ONBOARDING_STATUS,
        queryFn: fetchOnboardingStatus,
        staleTime: 0,
        retry: false,
        // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
        networkMode: 'always',
      })
      setUnknown(false)
      if (status[step]) {
        sent.current = false
      } else {
        // The lost answer is no failure any more; the step stays on the page while it fades out.
        writing.reset()
        onDone(null)
      }
    } catch {
      setUnknown(true)
    } finally {
      setChecking(false)
    }
  }

  /** Resolves with the code of a refusal. */
  const press = async (agreed: Agreed): Promise<ApiErrorCode | null> => {
    if (sent.current) return null
    sent.current = true
    try {
      await writing.mutateAsync(agreed)
      return null
    } catch (error) {
      const code = getApiErrorCode(error)
      if (!(error instanceof NotSent) && (hasNoAnswer(error) || code === 'CONTRACT_NOT_READY')) {
        await check()
        return code
      }
      sent.current = false
      if (code && ACCOUNT_CHANGED.includes(code)) {
        // A toast outlives this page, which goes away once the new account is known.
        // It asks to check who is signed in: the header with that name stays in view.
        toast.error(getApiErrorMessage(error), { position: 'bottom-center' })
        void client.invalidateQueries({ queryKey: AUTH_ME })
      }
      return code
    }
  }

  const { error } = writing
  const pending = writing.isPending || checking
  return {
    press,
    check,
    pending,
    /** No answer came, and the status could not be read either. */
    unknown,
    code: getApiErrorCode(error),
    failed:
      error !== null && !pending && !unknown && !(error instanceof NotSent && error.message === ''),
    /** Why, when that is known. */
    reason:
      error instanceof NotSent
        ? error.message
        : getApiErrorCode(error)
          ? getApiErrorMessage(error)
          : null,
  }
}
