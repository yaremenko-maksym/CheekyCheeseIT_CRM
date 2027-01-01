import { useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import { AlertTriangle } from 'lucide-react'
import { toast } from 'sonner'
import type { Locale, ReleaseOnChainHashDto } from '@crm/shared'
import { extractTypedTxHash, formatDate, namesTwoTransfers, ZOD_ERROR_MESSAGES } from '@crm/shared'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { useLocale } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { WriteButton, WriteDialogFooter } from '@/components/finance/WriteDialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/crm-dialog'
import {
  financeApi,
  type OnChainHashClaimed,
  type OnChainHashFree,
  type OnChainHashInspection,
} from '../../api'
import { STATUS_LABEL_MESSAGES, TYPE_LABEL_MESSAGES } from '../../constants'
import { ROW_WRITE_NETWORK_MODE } from '../../row-writes'

// Read by strings the API sends, so a value this build does not know yet has no label.
const typeLabels: Partial<Record<string, MessageDescriptor>> = TYPE_LABEL_MESSAGES
const statusLabels: Partial<Record<string, MessageDescriptor>> = STATUS_LABEL_MESSAGES

/** An instant as a day of the reader's local calendar. */
const formatDay = (instant: string, locale: Locale) =>
  // Stryker disable next-line StringLiteral: an unknown style falls back to the Intl defaults, which render the same 05.03.2026 today (see `shortYYYY` in format.ts)
  formatDate(instant, locale, 'shortYYYY')

function FreeHash({ hash }: { hash: OnChainHashFree }) {
  const { t } = useLingui()
  const locale = useLocale()
  const reason = hash.releasedReason
  const date = hash.releasedAt && formatDay(hash.releasedAt, locale)
  return (
    <div className="text-sm text-muted-foreground">
      <p>{t`Цей хеш вільний`}</p>
      {date && (
        <p className="[overflow-wrap:anywhere]">{t`Звільнено ${date}. Причина: ${reason}`}</p>
      )}
    </div>
  )
}

/** After a release the transfer went to another project income that names it. */
function HeldByOther() {
  const { t, i18n } = useLingui()
  const kind = i18n._(TYPE_LABEL_MESSAGES.ADMIN_INCOME)
  return (
    <p className="text-sm text-muted-foreground">
      {t`Тепер цей переказ закріплено за іншим записом: ${kind}`}
    </p>
  )
}

function ClaimedHash({ claim }: { claim: OnChainHashClaimed }) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const { referent } = claim
  const live = referent.exists && !referent.deletedAt
  const kind = (referent.type && typeLabels[referent.type]) || TYPE_LABEL_MESSAGES[claim.purpose]
  const status = referent.status && statusLabels[referent.status]
  const state = live ? (
    status && i18n._(status)
  ) : (
    <>
      <span className="inline-flex items-center rounded-full border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive whitespace-nowrap">
        {t`Видалено`}
      </span>{' '}
      {referent.deletedAt && formatDay(referent.deletedAt, locale)}
    </>
  )
  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">{t`Тип`}</dt>
        <dd>{i18n._(kind)}</dd>
        {state && (
          <>
            <dt className="text-muted-foreground">{t`Статус`}</dt>
            <dd>{state}</dd>
          </>
        )}
        <dt className="text-muted-foreground">{t`Хеш використано`}</dt>
        <dd>{formatDay(claim.consumedAt, locale)}</dd>
      </dl>
      <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-400">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" />
        <div className="space-y-1">
          <p>
            {live
              ? t`За цим переказом уже проведено платіж. Після звільнення той самий переказ можна буде зарахувати вдруге`
              : t`Запис видалено, хеш можна звільнити`}
          </p>
          <p>{t`Якщо цей переказ указано в іншому доході з проєкту, після звільнення він закріпиться за тим доходом`}</p>
        </div>
      </div>
    </>
  )
}

/**
 * Look a transaction hash up and release it (issue #1697). ADMIN-only: the page renders it
 * for ADMIN and the API refuses everyone else. Both calls are mutations, so hash data never
 * enters the query cache, which is persisted.
 */
export function CheckHashDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, i18n } = useLingui()
  const [text, setText] = useState('')
  const [malformed, setMalformed] = useState(false)
  // Stryker disable next-line StringLiteral: the field first shows after a lookup, and every lookup clears it, so this value is never seen
  const [reason, setReason] = useState('')

  // Two clicks in one tick never see the disabled button.
  // Stryker disable next-line BooleanLiteral: the release button first shows after a lookup, and every lookup clears the ref, so this value is never read
  const releasingRef = useRef(false)

  const lookup = useMutation({ mutationFn: (hash: string) => financeApi.inspectOnChainHash(hash) })
  const release = useMutation({
    networkMode: ROW_WRITE_NETWORK_MODE,
    mutationFn: (data: ReleaseOnChainHashDto) => financeApi.releaseOnChainHash(data),
    // On the mutation itself, so the outcome is reported even if the window was closed.
    onSuccess: ({ heldBy }) =>
      toast.success(
        heldBy
          ? t`Хеш звільнено. Тепер цей переказ закріплено за іншим доходом, у якому його вказано`
          : t`Хеш звільнено`,
      ),
    onError: (err) => {
      releasingRef.current = false
      toast.error(getApiErrorMessage(err, t`Не вдалося звільнити хеш`))
    },
  })

  const clearResult = () => {
    setMalformed(false)
    setReason('')
    lookup.reset()
    release.reset()
    releasingRef.current = false
  }
  const changeText = (value: string) => {
    setText(value)
    clearResult()
  }
  const handleClose = () => {
    onClose()
    changeText('')
  }
  const find = () => {
    clearResult()
    const hash = extractTypedTxHash(text)
    if (!hash) {
      setMalformed(true)
      return
    }
    // Per call, so a lookup abandoned by an edit or a close says nothing.
    lookup.mutate(hash, {
      onError: (err) => toast.error(getApiErrorMessage(err, t`Не вдалося перевірити хеш`)),
    })
  }

  const result: OnChainHashInspection | undefined = release.isSuccess
    ? { txHash: release.variables.txHash, claimed: false }
    : lookup.data
  const claim = result?.claimed ? result : null
  const heldByOther = Boolean(release.data?.heldBy)
  const reasonTooShort = reason.trim().length < 3
  const showReasonHint = reason.length > 0 && reasonTooShort

  return (
    // Without a trigger the dialog only ever asks to close.
    <Dialog open={open} onOpenChange={handleClose}>
      <CrmDialogContent maxWidth="sm:max-w-md">
        <CrmDialogHeader>
          <DialogTitle className="text-base">
            <Trans>Перевірити хеш</Trans>
          </DialogTitle>
          <DialogDescription className="sr-only">
            <Trans>Пошук запису, за яким закріплено хеш транзакції, і звільнення цього хешу.</Trans>
          </DialogDescription>
        </CrmDialogHeader>
        <CrmDialogBody className="pb-2 space-y-3">
          <form
            className="space-y-1"
            onSubmit={(e) => {
              e.preventDefault()
              find()
            }}
          >
            <label htmlFor="check-hash" className="text-xs font-medium text-foreground">
              {t`Хеш транзакції або посилання`}
            </label>
            <div className="flex items-center gap-2">
              <Input
                id="check-hash"
                value={text}
                onChange={(e) => changeText(e.target.value)}
                disabled={release.isPending}
                placeholder="0x..."
                autoCapitalize="off"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={malformed}
                aria-describedby={malformed ? 'check-hash-error' : undefined}
                className="font-mono max-lg:min-h-11"
                data-testid="check-hash-input"
              />
              <WriteButton
                type="submit"
                variant="outline"
                isPending={lookup.isPending}
                pendingText={t`Шукаємо`}
                disabled={release.isPending}
                className="shrink-0 max-lg:min-h-11"
                data-testid="check-hash-find-button"
              >
                {t`Знайти`}
              </WriteButton>
            </div>
            {malformed && (
              <p id="check-hash-error" className="text-xs text-destructive">
                {i18n._(
                  namesTwoTransfers(text)
                    ? ZOD_ERROR_MESSAGES.TX_LINK_TWO_TRANSFERS
                    : ZOD_ERROR_MESSAGES.TX_HASH_FORMAT,
                )}
              </p>
            )}
          </form>

          <div role="status" className="space-y-3">
            {result && (
              <>
                <p className="font-mono text-xs break-all">{result.txHash}</p>
                {result.claimed ? (
                  <ClaimedHash claim={result} />
                ) : heldByOther ? (
                  <HeldByOther />
                ) : (
                  <FreeHash hash={result} />
                )}
              </>
            )}
          </div>

          {claim && (
            <div className="space-y-1">
              <label htmlFor="release-hash-reason" className="text-xs font-medium text-foreground">
                {t`Причина звільнення (обов’язково)`}
              </label>
              <Textarea
                id="release-hash-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={t`Наприклад: запис видалено помилково`}
                maxLength={500}
                aria-describedby={showReasonHint ? 'release-hash-reason-hint' : undefined}
                className="min-h-16 text-sm"
                data-testid="release-hash-reason-input"
              />
              {showReasonHint && (
                <p
                  id="release-hash-reason-hint"
                  className="text-xs text-destructive"
                  data-testid="release-hash-reason-hint"
                >
                  {t`Вкажіть щонайменше 3 символи причини`}
                </p>
              )}
            </div>
          )}
        </CrmDialogBody>
        <WriteDialogFooter>
          <Button
            variant="outline"
            size="sm"
            onClick={handleClose}
            className="max-lg:min-h-11"
            data-testid="check-hash-close-button"
          >
            {t`Закрити`}
          </Button>
          {claim && (
            <WriteButton
              variant="destructive"
              size="sm"
              onClick={() => {
                if (releasingRef.current) return
                releasingRef.current = true
                release.mutate({ txHash: claim.txHash, reason: reason.trim() })
              }}
              isPending={release.isPending}
              disabled={reasonTooShort}
              className="max-lg:min-h-11"
              data-testid="release-hash-confirm-button"
            >
              {t`Звільнити хеш`}
            </WriteButton>
          )}
        </WriteDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
