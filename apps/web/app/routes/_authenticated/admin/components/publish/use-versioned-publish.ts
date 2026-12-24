import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { type QueryKey, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import { getApiErrorMessage, hasNoAnswer } from '@/lib/axios-utils'

/** Another version was published since the draft was started; nothing has been sent. */
class VersionMoved extends Error {}
/** Nothing has been sent; the message says why. */
class NotSent extends Error {}

interface Version {
  id: string
  version: number
}

/** What one kind of document brings: a contract template of a role, the terms of use. */
export interface PublishSource<Row extends Version, Content extends { body: string }> {
  /** The cache of the published version. */
  queryKey: QueryKey
  /** The same for every document of the kind: one publish at a time. */
  mutationKey: QueryKey
  read: () => Promise<Row | null>
  send: (content: Content) => Promise<Row>
  contentOf: (row: Row | null) => Content
  same: (a: Content, b: Content) => boolean
  /** Other caches that a new version makes old. */
  outdated: QueryKey[]
  announce: (row: Row) => void
  words: { blank: string; unread: string; failed: string }
}

interface Draft<Row, Content> {
  /** The version the change was made from; `null`: there was none yet. */
  base: Row | null
  content: Content
}

/** Text of spaces only is no document: it can be neither offered nor sent. */
export const isBlank = (content: { body: string }) => content.body.trim() === ''

/**
 * One published document, the admin's unpublished changes to it, and the publish.
 *
 * A publish makes a new version that people sign or accept, so it is one request per press, it never
 * covers a version that appeared meanwhile, and an answer that did not come is neither a success
 * nor a failure: the page asks the server what is published before it sends again.
 */
export function useVersionedPublish<Row extends Version, Content extends { body: string }>(
  source: PublishSource<Row, Content>,
) {
  const { t } = useLingui()
  const client = useQueryClient()
  const { queryKey, mutationKey, contentOf, same } = source
  const [edited, setEdited] = useState<Draft<Row, Content> | null>(null)
  /** Sent, and no answer came. */
  const [unanswered, setUnanswered] = useState<Draft<Row, Content> | null>(null)
  /** The own version that was published with nothing typed after it. */
  const [settled, setSettled] = useState<Row | null>(null)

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

  const query = useQuery<Row | null>({
    queryKey,
    queryFn: source.read,
    staleTime: 30_000,
    // Offline a read fails at once: a parked one would hold the publish that waits for it.
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    refetchOnReconnect: true,
  })
  const current = query.data ?? null
  const published = contentOf(current)

  // Text typed and then undone is no change: the page follows the published version again.
  const draft = edited && !same(edited.content, contentOf(edited.base)) ? edited : null
  const content = draft ? draft.content : published
  const dirty = draft !== null && !same(draft.content, published)

  /** The unanswered version is on the server after all. */
  const landed = (sent: Draft<Row, Content>, row: Row | null) =>
    row !== null && row.id !== sent.base?.id && same(contentOf(row), sent.content)
  const arrived = unanswered !== null && landed(unanswered, current)
  // The own version is no conflict for text typed after it.
  const conflict = dirty && draft.base?.id !== current?.id && !arrived
  // While the text is still the one that was sent, only `check` settles it: the publish must not be
  // offered again for the same text.
  const unknown = unanswered !== null && !conflict

  const done = (row: Row) => {
    for (const key of source.outdated) void client.invalidateQueries({ queryKey: key })
    if (!mounted.current) {
      // Left meanwhile, perhaps for another account: nothing of this answer is kept or shown.
      void client.invalidateQueries({ queryKey })
      return
    }
    client.setQueryData(queryKey, row)
    // Text typed after an unanswered publish is a change of the version that landed; the text that
    // was sent is no change of it.
    setEdited(draft && { ...draft, base: row })
    setUnanswered(null)
    if (same(content, contentOf(row))) setSettled(row)
    source.announce(row)
  }

  /** One read, now: a refresh under way or a second try could answer after the connection changed. */
  const readNow = async () => {
    await client.cancelQueries({ queryKey })
    return client.fetchQuery<Row | null>({
      queryKey,
      queryFn: source.read,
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
    mutationKey,
    // Offline a publish fails at once: a parked one would be sent by itself after a reconnect.
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    mutationFn: async (sent: Draft<Row, Content>) => {
      assertOnline()
      if (isBlank(sent.content)) throw new NotSent(source.words.blank)
      // The API has no expected version (API wish in the task notes), so the page looks first.
      const now = await readNow().catch(() => {
        throw new NotSent(source.words.unread)
      })
      if (now?.id !== sent.base?.id) throw new VersionMoved()
      assertOnline()
      return source.send(sent.content)
    },
    retry: false,
  })

  const publish = async (): Promise<boolean> => {
    if (publishing.isPending || client.isMutating({ mutationKey })) return false
    const sent = draft ?? { base: current, content: published }
    try {
      done(await publishing.mutateAsync(sent))
      return true
    } catch (error) {
      if (error instanceof VersionMoved) {
        // Nothing was changed here either: the page simply shows the newer version.
        if (!draft) toast.info(t`Уже опубліковано новішу версію`)
        return true
      }
      if (!(error instanceof NotSent) && hasNoAnswer(error)) setUnanswered(sent)
      return false
    }
  }

  const settle = (row: Row) => {
    publishing.reset()
    done(row)
  }
  const settleArrived = useEffectEvent(() => settle(current!))
  const outgrown = arrived && dirty
  useEffect(() => {
    if (outgrown) settleArrived()
  }, [outgrown])

  /** Asks the server what is published now, after a publish that got no answer. */
  const check = async (): Promise<boolean> => {
    let data: Row | null
    try {
      data = await readNow()
    } catch {
      toast.error(t`Не вдалося перевірити. Спробуйте ще раз`)
      return false
    }
    if (data && landed(unanswered!, data)) {
      settle(data)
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
    current,
    published,
    content,
    dirty,
    conflict,
    unknown,
    settled,
    pending: publishing.isPending,
    checking: query.isFetching,
    failure:
      error === null || error instanceof VersionMoved || unanswered
        ? null
        : error instanceof NotSent
          ? error.message
          : `${source.words.failed}. ${getApiErrorMessage(error)}`,
    edit: (change: Partial<Content>) =>
      setEdited({ content: { ...content, ...change }, base: draft ? draft.base : current }),
    /** The admin has seen that a newer version exists and keeps the own text. */
    keepMine: () => {
      setEdited({ content, base: current })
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

export type VersionedPublish<Row extends Version, Content extends { body: string }> = ReturnType<
  typeof useVersionedPublish<Row, Content>
>
