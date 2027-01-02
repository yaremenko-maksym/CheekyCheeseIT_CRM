import type { ArchiveImpact } from '@crm/shared'
import { select } from '@lingui/core/macro'
import { Plural, Trans } from '@lingui/react/macro'
import { DetachedSeniors } from './DetachedSeniors'

type UserImpact = Extract<ArchiveImpact, { type: 'user' }>

const TESTID_BY_ROLE: Record<UserImpact['role'], string> = {
  SENIOR: 'archive-warning-senior',
  DROP: 'archive-warning-senior',
  HR: 'archive-warning-hr',
  JUNIOR: 'archive-warning-junior',
  ADMIN: 'archive-warning-admin',
  MANAGER: 'archive-warning-manager',
}

/** Single source of the "what archiving this person changes" copy — rendered by
 *  `components/archive/ArchiveConfirmDialog` (entityType='user') and
 *  `components/users/ArchiveUserConfirmDialog`. Gender-neutral by construction
 *  (the subject is «профіль», COPY-L-32). */
export function UserArchiveImpact({
  entityName,
  impact,
}: {
  entityName: string
  impact: UserImpact
}) {
  return <div data-testid={TESTID_BY_ROLE[impact.role]}>{renderBody(entityName, impact)}</div>
}

/** Inside <Trans> this becomes a numbered component slot (<0>…</0>), so the name keeps
 *  its markup and testid in every locale without being glued outside the sentence. */
function Name({ children }: { children: React.ReactNode }) {
  return (
    <strong className="text-foreground" data-testid="archive-confirm-user-name">
      {children}
    </strong>
  )
}

function renderBody(entityName: string, impact: UserImpact): React.ReactNode {
  const projectNames = impact.projectNames ?? []
  const namesSuffix = projectNames.length > 0 ? `: ${projectNames.join(', ')}` : ''

  if (impact.role === 'SENIOR' || impact.role === 'DROP') {
    if (!impact.teamName) {
      return (
        <>
          <Trans>
            В архів піде профіль <Name>{entityName}</Name> разом з усіма проєктами (
            <Plural
              value={impact.projectsCount ?? 0}
              one="# проєкт"
              few="# проєкти"
              many="# проєктів"
              other="# проєкту"
            />
            {namesSuffix}). Вхід у CRM для цього облікового запису буде закрито.
          </Trans>{' '}
          <Trans>Відновлення можливе: профіль повернеться, але проєкти відновлювати окремо.</Trans>
        </>
      )
    }
    // Stryker disable next-line ObjectLiteral,StringLiteral: Lingui's select() macro must read this options object as a literal at compile time (the `{}` mutant makes the transform throw before any test runs); `other` is unreachable inside the SENIOR|DROP guard
    const roleGenitive = select(impact.role, {
      SENIOR: 'сеньйора',
      DROP: 'дропа',
      // Stryker disable next-line StringLiteral: `other` is unreachable inside the SENIOR|DROP guard above — see the ObjectLiteral disable comment two lines up (a multi-line object literal needs its own per-line disable; "next-line" does not cascade past the opening `{`)
      other: 'співробітника',
    })
    const { detachedSeniorName } = impact
    const totalAffected = (impact.hrAccountantsOnTeam ?? 0) + (impact.juniorsAffected ?? 0)
    return (
      <>
        <Trans>
          <Name>{entityName}</Name> та «<strong>{impact.teamName}</strong>»: це пов’язана пара,
          архівувати окремо не можна. В архів підуть: профіль {roleGenitive}, команда і всі її
          проєкти (
          <Plural
            value={impact.projectsCount ?? 0}
            one="# проєкт"
            few="# проєкти"
            many="# проєктів"
            other="# проєкту"
          />
          {namesSuffix}). Вхід у CRM для цього облікового запису буде закрито.
        </Trans>{' '}
        {totalAffected > 0 && (
          <>
            <Trans>
              У команді {impact.hrAccountantsOnTeam ?? 0} HR, на проєктах:{' '}
              <Plural
                value={impact.juniorsAffected ?? 0}
                one="# джуніор"
                few="# джуніори"
                many="# джуніорів"
                other="# джуніора"
              />
              :{' '}
              <Plural
                value={totalAffected}
                _1="профіль залишається активним, оплата надходить як і раніше"
                one="їхні профілі залишаються активними, оплату вони отримують як і раніше"
                few="їхні профілі залишаються активними, оплату вони отримують як і раніше"
                many="їхні профілі залишаються активними, оплату вони отримують як і раніше"
                other="їхні профілі залишаються активними, оплату вони отримують як і раніше"
              />
              . HR лишаються у складі команди.
            </Trans>{' '}
          </>
        )}
        {detachedSeniorName ? (
          <>
            <DetachedSeniors names={detachedSeniorName} />{' '}
          </>
        ) : null}
        <Trans>Профіль і команду можна відновити з архіву, а проєкти відновлюються окремо.</Trans>
      </>
    )
  }

  if (impact.role === 'HR') {
    return (
      <>
        <Trans>
          В архів піде профіль <Name>{entityName}</Name>; його буде прибрано з{' '}
          <strong>
            <Plural
              value={impact.teamsCount ?? 0}
              one="# команди"
              few="# команд"
              many="# команд"
              other="# команди"
            />
          </strong>{' '}
          (роль HR). Самі команди залишаться активними. Вхід у CRM для цього облікового запису буде
          закрито.
        </Trans>{' '}
        <Trans>Профіль можна відновити з архіву.</Trans>
      </>
    )
  }

  if (impact.role === 'MANAGER') {
    return (
      <>
        <Trans>
          В архів піде профіль <Name>{entityName}</Name>; його буде прибрано з{' '}
          <strong>
            <Plural
              value={impact.teamsCount ?? 0}
              one="# команди"
              few="# команд"
              many="# команд"
              other="# команди"
            />
          </strong>{' '}
          (роль менеджера). Самі команди залишаться активними. Вхід у CRM для цього облікового
          запису буде закрито.
        </Trans>{' '}
        <Trans>Профіль можна відновити з архіву.</Trans>
      </>
    )
  }

  if (impact.role === 'JUNIOR') {
    return (
      <>
        <Trans>
          В архів піде профіль <Name>{entityName}</Name>; його буде прибрано з{' '}
          <strong>
            <Plural
              value={impact.projectsCount ?? 0}
              one="# активного проєкту"
              few="# активних проєктів"
              many="# активних проєктів"
              other="# активного проєкту"
            />
          </strong>
          . Самі проєкти залишаться активними. Вхід у CRM для цього облікового запису буде закрито.
        </Trans>{' '}
        <Trans>Профіль можна відновити з архіву.</Trans>
      </>
    )
  }

  // ADMIN (and a stored retired role, which holds no team or project after PR 1b).
  return (
    <>
      <Trans>
        В архів піде профіль <Name>{entityName}</Name>. Нічого пов’язаного архівувати не треба. Вхід
        у CRM для цього облікового запису буде закрито.
      </Trans>{' '}
      <Trans>Профіль можна відновити з архіву.</Trans>
    </>
  )
}

/** The same consequences in one line, for the phone while the keyboard covers half the screen
 *  (users.md §2.1 N2). The full text above is what the reader confirms; this only keeps it in mind. */
export function UserArchiveImpactSummary({
  entityName,
  impact,
}: {
  entityName: string
  impact: UserImpact
}) {
  const openPayments = impact.pendingTransactions?.length ?? 0
  return (
    <p data-testid="archive-impact-summary">
      {renderSummary(entityName, impact)}
      {openPayments > 0 ? (
        <>
          {' '}
          <Plural
            value={openPayments}
            one="# незакрита транзакція залишиться й підлягатиме виплаті."
            few="# незакриті транзакції залишаться й підлягатимуть виплаті."
            many="# незакритих транзакцій залишаться й підлягатимуть виплаті."
            other="# незакритої транзакції залишаться й підлягатимуть виплаті."
          />
        </>
      ) : null}
    </p>
  )
}

function renderSummary(entityName: string, impact: UserImpact): React.ReactNode {
  const { role } = impact
  const projects = impact.projectsCount ?? 0
  const leadsTeam = role === 'SENIOR' || role === 'DROP'
  const assignsTeams = role === 'HR' || role === 'MANAGER'
  const worksOnProjects = role === 'JUNIOR'

  if (leadsTeam) {
    if (impact.teamName && projects > 0) {
      // The spaces stay in the text: Lingui's macro must read them, and an instrumented {' '} it cannot.
      // prettier-ignore
      return (
        <Trans>
          <Name>{entityName}</Name>, команда «{impact.teamName}» і <Plural
            value={projects}
            one="# проєкт"
            few="# проєкти"
            many="# проєктів"
            other="# проєкту"
          /> підуть в архів.
        </Trans>
      )
    }
    if (impact.teamName) {
      return (
        <Trans>
          <Name>{entityName}</Name> і команда «{impact.teamName}» підуть в архів.
        </Trans>
      )
    }
    if (projects > 0) {
      // The spaces stay in the text: Lingui's macro must read them, and an instrumented {' '} it cannot.
      // prettier-ignore
      return (
        <Trans>
          <Name>{entityName}</Name> і <Plural
            value={projects}
            one="# проєкт"
            few="# проєкти"
            many="# проєктів"
            other="# проєкту"
          /> підуть в архів.
        </Trans>
      )
    }
  }
  if (assignsTeams) {
    // The spaces stay in the text: Lingui's macro must read them, and an instrumented {' '} it cannot.
    // prettier-ignore
    return (
      <Trans>
        Профіль <Name>{entityName}</Name> піде в архів, його буде прибрано з <Plural
          value={impact.teamsCount ?? 0}
          one="# команди"
          few="# команд"
          many="# команд"
          other="# команди"
        />
        .
      </Trans>
    )
  }
  if (worksOnProjects) {
    // The spaces stay in the text: Lingui's macro must read them, and an instrumented {' '} it cannot.
    // prettier-ignore
    return (
      <Trans>
        Профіль <Name>{entityName}</Name> піде в архів, його буде прибрано з <Plural
          value={projects}
          one="# активного проєкту"
          few="# активних проєктів"
          many="# активних проєктів"
          other="# активного проєкту"
        />
        .
      </Trans>
    )
  }
  return (
    <Trans>
      Профіль <Name>{entityName}</Name> піде в архів.
    </Trans>
  )
}
