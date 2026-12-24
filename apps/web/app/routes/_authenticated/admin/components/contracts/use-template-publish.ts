import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { ContractTargetRole, ContractTemplateRow } from '@crm/shared'
import { api } from '@/lib/axios'
import { getApiErrorMessage, hasNoAnswer } from '@/lib/axios-utils'
import { contentOf, sameContent, type TemplateContent, type TemplateDraft } from './template-draft'

/** Another version was published since the draft was started; nothing has been sent. */
class TemplateMoved extends Error {}
/** Nothing has been sent; the message says why. */
class NotSent extends Error {}

const templateKey = (role: ContractTargetRole) => ['contract-template', role]

const fetchTemplate = async (role: ContractTargetRole) => {
  const res = await api.get<ContractTemplateRow | null>(`/contracts/templates/current/${role}`)
  return res.data || null
}

/** Text of spaces only is no template: it can be neither offered nor sent. */
export const isBlank = (content: TemplateContent) => content.body.trim() === ''

/**
 * The template of one role, the admin's unpublished changes to it, and the publish.
 *
 * A publish makes a new version that the next people sign, so it is one request per press, it never
 * covers a version that appeared meanwhile, and an answer that did not come is neither a success
 * nor a failure: the page asks the server what is published before it sends again.
 */
export function useTemplatePublish(role: ContractTargetRole) {
  const { t } = useLingui()
  const client = useQueryClient()
  const [edited, setEdited] = useState<TemplateDraft | null>(null)
  /** Sent, and no answer came. */
  const [unanswered, setUnanswered] = useState<TemplateDraft | null>(null)

  // Stryker disable next-line BooleanLiteral: the effect sets it before anything reads it
  const mounted = useRef(true)
  useEffect(
    () => {
      mounted.current = true
      return () => {
        mounted.current = false
      }
    },
    // Stryker disable next-line ArrayDeclaration: any constant list runs once
    [],
  )

  const query = useQuery<ContractTemplateRow | null>({
    queryKey: templateKey(role),
    queryFn: () => fetchTemplate(role),
    staleTime: 30_000,
    // Offline a read fails at once: a parked one would hold the publish that waits for it.
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    refetchOnReconnect: true,
  })
  const template = query.data ?? null
  const published = contentOf(template)

  // Text typed and then undone is no change: the page follows the published version again.
  const draft = edited && !sameContent(edited, contentOf(edited.base)) ? edited : null
  const content: TemplateContent = draft ?? published
  const dirty = draft !== null && !sameContent(draft, published)

  /** The unanswered version is on the server after all. */
  const landed = (sent: TemplateDraft, row: ContractTemplateRow | null) =>
    row !== null && row.id !== sent.base?.id && sameContent(contentOf(row), sent)
  const arrived = unanswered !== null && landed(unanswered, template)
  // The own version is no conflict for text typed after it.
  const conflict = dirty && draft.base?.id !== template?.id && !arrived
  // While the text is still the one that was sent, only `check` settles it: the publish must not be
  // offered again for the same text.
  const unknown = unanswered !== null && !conflict

  const done = (row: ContractTemplateRow, sent: TemplateContent) => {
    void client.invalidateQueries({ queryKey: ['contract-templates-all'] })
    if (!mounted.current) {
      // Left meanwhile, perhaps for another account: nothing of this answer is kept or shown.
      void client.invalidateQueries({ queryKey: templateKey(role) })
      return
    }
    client.setQueryData(templateKey(role), row)
    // Text typed after an unanswered publish is a change of the version that landed.
    setEdited(draft && !sameContent(draft, sent) ? { ...draft, base: row } : null)
    setUnanswered(null)
    toast.success(t`Шаблон опубліковано`)
  }

  /** One read, now: a refresh under way or a second try could answer after the connection changed. */
  const readNow = async () => {
    await client.cancelQueries({ queryKey: templateKey(role) })
    return client.fetchQuery<ContractTemplateRow | null>({
      queryKey: templateKey(role),
      queryFn: () => fetchTemplate(role),
      staleTime: 0,
      retry: false,
      // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
      networkMode: 'always',
    })
  }
  const assertOnline = () => {
    if (!navigator.onLine)
      throw new NotSent(
        t`Немає з’єднання, тож нічого не надіслано. Спробуйте ще раз, коли воно з’явиться`,
      )
  }

  const publishing = useMutation({
    mutationKey: ['publish-contract-template', role],
    // Offline a publish fails at once: a parked one would be sent by itself after a reconnect.
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    mutationFn: async (sent: TemplateDraft) => {
      assertOnline()
      if (isBlank(sent)) throw new NotSent(t`Шаблон порожній, тож його не надіслано`)
      // The API has no expected version (API wish in the task notes), so the page looks first.
      const now = await readNow().catch(() => {
        throw new NotSent(t`Не вдалося перевірити поточну версію, тож шаблон не надіслано`)
      })
      if (now?.id !== sent.base?.id) throw new TemplateMoved()
      assertOnline()
      const res = await api.post<ContractTemplateRow>('/contracts/templates', {
        targetRole: role,
        bodyMarkdown: sent.body,
        customVariables: sent.variables,
      })
      return res.data
    },
    retry: false,
  })

  const publish = async (): Promise<boolean> => {
    if (publishing.isPending || client.isMutating({ mutationKey: ['publish-contract-template'] }))
      return false
    const sent = draft ?? { base: template, ...published }
    try {
      done(await publishing.mutateAsync(sent), sent)
      return true
    } catch (error) {
      if (error instanceof TemplateMoved) {
        // Nothing was changed here either: the page simply shows the newer version.
        if (!draft) toast.info(t`Уже опубліковано новішу версію`)
        return true
      }
      if (!(error instanceof NotSent) && hasNoAnswer(error)) setUnanswered(sent)
      return false
    }
  }

  // The check and a refresh may find the same version; it is told once.
  const settled = useRef<TemplateDraft | null>(null)
  const settle = (row: ContractTemplateRow, sent: TemplateDraft) => {
    if (settled.current === sent) return
    settled.current = sent
    publishing.reset()
    done(row, sent)
  }
  const settleArrived = useEffectEvent(() => settle(template!, unanswered!))
  const outgrown = arrived && dirty
  useEffect(() => {
    if (outgrown) settleArrived()
  }, [outgrown])

  /** Asks the server what is published now, after a publish that got no answer. */
  const check = async (): Promise<boolean> => {
    let data: ContractTemplateRow | null
    try {
      data = await readNow()
    } catch {
      toast.error(t`Не вдалося перевірити. Спробуйте ще раз`)
      return false
    }
    if (data && landed(unanswered!, data)) {
      settle(data, unanswered!)
      return true
    }
    setUnanswered(null)
    publishing.reset()
    // Someone else's version: the page shows the conflict.
    if (data?.id !== unanswered!.base?.id) return true
    toast.info(t`Нова версія не з’явилася. Можна опублікувати ще раз`)
    return false
  }

  const { error } = publishing
  return {
    query,
    template,
    content,
    dirty,
    conflict,
    unknown,
    pending: publishing.isPending,
    checking: query.isFetching,
    failure:
      error === null || error instanceof TemplateMoved || unanswered
        ? null
        : error instanceof NotSent
          ? error.message
          : `${t`Не вдалося опублікувати шаблон`}. ${getApiErrorMessage(error)}`,
    edit: (change: Partial<TemplateContent>) =>
      setEdited({ ...content, ...change, base: draft ? draft.base : template }),
    /** The admin has seen that a newer version exists and keeps the own text. */
    keepMine: () => {
      setEdited({ ...content, base: template })
      setUnanswered(null)
    },
    takeTheirs: () => {
      setEdited(null)
      setUnanswered(null)
    },
    forgetFailure: () => publishing.reset(),
    publish,
    check,
  }
}

export type TemplatePublish = ReturnType<typeof useTemplatePublish>
