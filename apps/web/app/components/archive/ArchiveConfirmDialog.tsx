import { useId, useRef, useState } from 'react'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Plural, Trans, useLingui } from '@lingui/react/macro'
import {
  CrmDialogBody,
  CrmDialogContent,
  CrmDialogFooter,
  CrmDialogHeader,
  Dialog,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useQuestionGuard } from '@/hooks/use-double-press'
import { useArchiveImpact, useArchiveEntity, type EntityType } from '@/hooks/use-archive'
import type { ArchiveImpact } from '@crm/shared'
import { extractBackendMessage } from '@/lib/axios-utils'
import { ArchivePendingTransactionsList } from '@/components/archive/ArchivePendingTransactionsList'
import { DetachedSeniors } from '@/components/archive/DetachedSeniors'
import { UserArchiveImpact } from '@/components/archive/UserArchiveImpact'

/**
 * Per-entity dialog titles. The team variant has a drop-team sibling that
 * uses a different title — see `getTeamTitle` below.
 */
const TITLE_MESSAGES: Record<EntityType, MessageDescriptor> = {
  user: msg`Архівувати користувача`,
  team: msg`Архівувати команду`,
  project: msg`Архівувати проєкт`,
}

/**
 * Builds the role-aware warning text shown above the confirmation input.
 * Numbers (N, M, K) come from `GET /<entity>s/:id/archive-impact`.
 */
function renderImpactText(
  entityType: EntityType,
  entityName: string,
  impact: ArchiveImpact | undefined,
  /** Stands where a name is missing. */
  nameless: string,
): React.ReactNode {
  if (!impact)
    return (
      <span className="text-muted-foreground">
        <Trans>Рахуємо, що зміниться</Trans>
      </span>
    )

  if (entityType === 'user' && impact.type === 'user') {
    return <UserArchiveImpact entityName={entityName} impact={impact} />
  }

  // task-archive-pending-modal (AC9): archiving a team means archiving the
  // paired senior/drop — third parties (HR on the team) keep
  // their membership and keep earning; the copy below says so explicitly
  // instead of the old "будут отвязаны".
  if (entityType === 'team' && impact.type === 'team') {
    const projectNames = impact.projectNames ?? []
    const projectNamesSuffix = projectNames.length > 0 ? `: ${projectNames.join(', ')}` : ''
    // Drop-archive round 2 (B3): branch by `teamType`. Drop-teams have a
    // *drop* as the paired entity (not a senior) — the senior, if any,
    // is detached without being archived. The legacy SENIOR copy renders
    // 1:1 when `teamType` is absent or 'SENIOR'.
    if (impact.teamType === 'DROP') {
      const others = (
        <>
          <Trans>
            <Plural
              value={impact.membersAffected}
              one="# HR у команді залишається активним учасником і продовжує отримувати оплату. Архівація його не стосується."
              few="# HR у команді залишаються активними учасниками і продовжують отримувати оплату. Архівація їх не стосується."
              many="# HR у команді залишаються активними учасниками і продовжують отримувати оплату. Архівація їх не стосується."
              other="# HR у команді залишаються активними учасниками і продовжують отримувати оплату. Архівація їх не стосується."
            />
          </Trans>{' '}
          {impact.seniorWillBeDetached ? (
            <DetachedSeniors names={impact.seniorName || nameless} />
          ) : (
            <Trans>Активного сеньйора в команді немає.</Trans>
          )}
        </>
      )
      const dropName = impact.dropName?.trim()
      if (!dropName) {
        return (
          <>
            {/* prettier-ignore */}
            <Trans>В архів піде тільки <strong className="text-foreground">{impact.teamName}</strong>: активного дропа в команді немає. Без дропа відновити команду з архіву не можна.</Trans>{' '}
            {others}
          </>
        )
      }
      return (
        <>
          <Trans>
            <strong className="text-foreground">{impact.teamName}</strong> і її дроп{' '}
            <strong>{dropName}</strong>: це пов’язана пара, прибрати по одному не можна. В архів
            підуть: профіль <strong>дропа</strong>, команда і всі її проєкти з дропом (
            <Plural
              value={impact.projectsCount}
              one="# проєкт"
              few="# проєкти"
              many="# проєктів"
              other="# проєктів"
            />
            {projectNamesSuffix}).
          </Trans>{' '}
          <Trans>Профіль і команду можна відновити з архіву, а проєкти відновлюються окремо.</Trans>{' '}
          {others}
        </>
      )
    }
    return (
      <>
        <Trans>
          <strong className="text-foreground">{impact.teamName}</strong> і її сеньйор{' '}
          <strong>{impact.seniorName || nameless}</strong>: це пов’язана пара, прибрати по одному не
          можна. В архів підуть: профіль сеньйора, команда і всі його проєкти (
          <Plural
            value={impact.projectsCount}
            one="# проєкт"
            few="# проєкти"
            many="# проєктів"
            other="# проєктів"
          />
          {projectNamesSuffix}).
        </Trans>{' '}
        <Trans>
          <Plural
            value={impact.membersAffected}
            one="# HR у команді залишається активним учасником і продовжує отримувати оплату. Архівація його не стосується."
            few="# HR у команді залишаються активними учасниками і продовжують отримувати оплату. Архівація їх не стосується."
            many="# HR у команді залишаються активними учасниками і продовжують отримувати оплату. Архівація їх не стосується."
            other="# HR у команді залишаються активними учасниками і продовжують отримувати оплату. Архівація їх не стосується."
          />{' '}
          Це еквівалентно архівації сеньйора <strong>{impact.seniorName || nameless}</strong>.
        </Trans>
      </>
    )
  }

  if (entityType === 'project' && impact.type === 'project') {
    return (
      <Trans>
        Проєкт <strong className="text-foreground">{entityName}</strong> піде в архів, від нього
        буде відв’язано{' '}
        <strong>
          <Plural
            value={impact.activeMembersCount}
            one="# активного джуніора"
            few="# активних джуніорів"
            many="# активних джуніорів"
            other="# активного джуніора"
          />
        </strong>
        . Сеньйор і команда в архів <strong>не</strong> підуть. Фінансова історія (транзакції,
        рахунки) залишається доступною.
      </Trans>
    )
  }

  return null
}

export function ArchiveConfirmDialog({
  entityType,
  entityId,
  entityName,
  // For team — confirmation phrase is the senior's (or drop's) name, not the team name.
  confirmName,
  onClose,
}: {
  entityType: EntityType
  entityId: string
  entityName: string
  confirmName?: string
  onClose: () => void
}) {
  const { t, i18n } = useLingui()
  const { data: impact, isLoading, isError, error } = useArchiveImpact(entityType, entityId)
  const [typed, setTyped] = useState('')
  const askId = useId()

  // Drop-archive round 2 (B3): team archive expects different confirm
  // names per team type — SENIOR teams ask for the senior name, DROP
  // teams ask for the drop name, or for the team name when no active drop
  // is left. Nothing to confirm until the impact is known.
  const isDropTeam = entityType === 'team' && impact?.type === 'team' && impact.teamType === 'DROP'
  const dropName = isDropTeam ? impact.dropName?.trim() : undefined
  const mutation = useArchiveEntity(
    entityType,
    entityId,
    isDropTeam ? (dropName ? 'DROP' : null) : 'SENIOR',
  )
  const inFlight = useRef(false)
  const guard = useQuestionGuard(true)
  // Whoever typed the name has read the question.
  const early = typed === '' ? guard : undefined
  const expected =
    impact &&
    (confirmName ??
      (impact.type === 'team'
        ? isDropTeam
          ? dropName || impact.teamName
          : impact.seniorName
        : entityName))

  const matches = typed.trim() === (expected ?? '').trim() && (expected ?? '').length > 0

  // Title for team archive — drop variant uses a tailored copy.
  // `isDropTeam` already implies `entityType === 'team'` (see its own
  // definition above) — the redundant conjunct here was an equivalent
  // mutant magnet (Stryker's `entityType === 'team'` -> `true` mutation
  // changed nothing observable, since `isDropTeam` gates on it already).
  const title = isDropTeam ? t`Архівувати команду дропа` : i18n._(TITLE_MESSAGES[entityType])

  // Confirm-input prompt label — different by entity type + team variant.
  const confirmInputLabel =
    entityType === 'team'
      ? isDropTeam
        ? dropName
          ? t`ім’я дропа`
          : t`назву команди`
        : t`ім’я сеньйора`
      : entityType === 'project'
        ? t`назву проєкту`
        : t`ім’я`

  // `isPending` reaches the button with the next render; a second click can come before it.
  const submit = () => {
    if (inFlight.current) return
    inFlight.current = true
    mutation.mutate(undefined, {
      onSuccess: onClose,
      onSettled: () => {
        inFlight.current = false
      },
    })
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      {/* task-archive-pending-modal (round 2, design fidelity BLOCK): the
          original bare DialogContent had no max-height/overflow-y-auto, so
          on 320/375 with a real PENDING+cascade payload the dialog grew
          taller than the viewport with nothing to scroll it — header, close
          button, and (worst case) both footer buttons went off-screen.
          maxWidth="sm:max-w-lg" keeps this dialog's ORIGINAL width (the
          generic DialogContent's unconditional max-w-lg) — only the
          height/scroll behaviour changes here. */}
      <CrmDialogContent maxWidth="sm:max-w-lg" {...early}>
        <CrmDialogHeader>
          <DialogTitle className="text-destructive">{title}</DialogTitle>
          <DialogDescription className="sr-only">
            {isError ? (
              <Trans>Підтвердження архівації.</Trans>
            ) : (
              <Trans>Підтвердження архівації. Введіть ім’я для підтвердження дії.</Trans>
            )}
          </DialogDescription>
        </CrmDialogHeader>
        <CrmDialogBody className="pb-2">
          <div className="space-y-3 text-sm break-words">
            {isLoading ? (
              <Skeleton className="h-16 w-full" />
            ) : isError ? (
              <p data-testid="archive-impact-error" role="alert" className="text-destructive">
                {extractBackendMessage(error) ?? t`Не вдалося порахувати наслідки архівації`}
              </p>
            ) : (
              <>
                {/* SR-L-1 (fix-round B): a plain <div>, not <p> — the
                    entityType='user' branch delegates to UserArchiveImpact,
                    which renders its OWN <div> wrapper (testid
                    archive-warning-*); a <div> inside a <p> is invalid HTML
                    and React warns about it. Text/testids unchanged. */}
                <div className="text-muted-foreground">
                  {renderImpactText(entityType, entityName, impact, t`(ім’я не вказано)`)}
                </div>
                {(impact?.type === 'user' || impact?.type === 'team') && (
                  <ArchivePendingTransactionsList transactions={impact.pendingTransactions} />
                )}
              </>
            )}
            {!isError && expected && (
              <p id={askId}>
                <Trans>Для підтвердження введіть {confirmInputLabel}:</Trans>{' '}
                <strong className="text-foreground">{expected}</strong>
              </p>
            )}
            {!isError && (
              <Input
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={expected}
                aria-labelledby={expected ? askId : undefined}
                className="pointer-coarse:h-11"
                data-testid="archive-confirm-input"
              />
            )}
          </div>
        </CrmDialogBody>
        <CrmDialogFooter>
          <Button variant="ghost" className="pointer-coarse:h-11" onClick={onClose}>
            <Trans>Скасувати</Trans>
          </Button>
          {/* `aria-disabled` while the request runs: a disabled button drops focus to <body> */}
          {!isError && (
            <Button
              variant="destructive"
              className="aria-disabled:pointer-events-none aria-disabled:opacity-50 pointer-coarse:h-11"
              disabled={!matches}
              aria-disabled={mutation.isPending || undefined}
              onClick={submit}
              data-testid="archive-confirm-submit"
            >
              <Trans>Архівувати</Trans>
            </Button>
          )}
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
