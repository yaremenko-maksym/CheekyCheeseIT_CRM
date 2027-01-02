import { useState } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { SectionEditPanel } from '@/components/user-profile/SectionEditPanel'
import { SectionFailed } from '@/components/user-profile/ProfileStates'
import { Field } from '@/components/users/section'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { api } from '@/lib/axios'
import type { UserOption } from '../api'

/**
 * «Змінити сеньйора» of a drop team. SECURITY-SENSITIVE: it takes the team from one senior and
 * gives it to another. The list it is handed has only seniors without an active team; the API
 * checks that again. Mounted while it is open.
 */
export function RotateSeniorDialog({
  teamId,
  activeSenior,
  vacantSeniors,
  query,
  onClose,
}: {
  teamId: string
  activeSenior: { displayName: string } | null
  /** `undefined`: the users or the teams did not come yet. */
  vacantSeniors: readonly UserOption[] | undefined
  /** What to ask again when they did not come. */
  query: { isError: boolean; refetch: () => Promise<unknown> }
  onClose: () => void
}) {
  const { t } = useLingui()
  // Who was there when it opened: a reload under it must not rewrite «Було».
  const [before] = useState(activeSenior?.displayName ?? null)
  const [newSeniorId, setNewSeniorId] = useState('')
  const [listed, setListed] = useState(false)
  const ready = !!vacantSeniors?.length
  const next = vacantSeniors?.find((senior) => senior.id === newSeniorId)
  const title = before ? t`Змінити сеньйора` : t`Призначити сеньйора`

  return (
    <SectionEditPanel
      title={title}
      name={title}
      dialog={{
        description: before ? (
          <Trans>Поточного сеньйора буде знято з команди. Дроп та інші учасники залишаються.</Trans>
        ) : (
          <Trans>Дроп та інші учасники команди залишаються.</Trans>
        ),
        testId: 'team-rotate-senior',
        save: before ? t`Змінити` : t`Призначити`,
      }}
      dirty={next !== undefined}
      issues={{ senior: next ? undefined : t`Оберіть нового сеньйора` }}
      prepare={() => ({
        target: `team ${teamId}`,
        send: () => api.post(`/teams/${teamId}/rotate-senior`, { newSeniorId }),
        saved: before ? msg`Сеньйора змінено` : msg`Сеньйора призначено`,
        refresh: [['team', teamId], ['teams'], ['users'], ['users-admin']],
      })}
      onClose={onClose}
    >
      <div data-testid="team-rotate-senior-dialog">
        {!vacantSeniors && query.isError ? (
          <SectionFailed query={query} />
        ) : (
          // Drawn before the seniors are there: what stands under it does not move.
          <Field
            label={t`Новий сеньйор`}
            name="senior"
            hint={vacantSeniors?.length === 0 ? t`Немає сеньйорів без активної команди` : undefined}
          >
            {(control) => (
              <Select
                value={newSeniorId}
                onValueChange={setNewSeniorId}
                open={listed}
                onOpenChange={(open) => setListed(open && ready)}
              >
                <SelectTrigger
                  {...control}
                  className="h-11 w-full aria-disabled:cursor-default aria-disabled:opacity-50 lg:pointer-fine:h-9"
                  data-testid="team-rotate-senior-select"
                  // Not `disabled`: the dialog opens with the focus on it, before the seniors come.
                  aria-disabled={!ready || undefined}
                  aria-busy={!vacantSeniors || undefined}
                >
                  <SelectValue placeholder={t`Оберіть сеньйора`} />
                </SelectTrigger>
                <SelectContent>
                  {vacantSeniors?.map(({ id, displayName, email }) => (
                    <SelectItem key={id} value={id} textValue={displayName}>
                      {displayName}
                      {/* Two people may have one name. */}
                      <span className="ml-2 text-xs text-muted-foreground">{email}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
        )}
        <dl className="mt-2 grid grid-cols-[96px_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 rounded-lg border border-border p-4 text-[15px] leading-5 [&>dd]:[overflow-wrap:anywhere] [&>dt]:text-[13px] [&>dt]:text-muted-foreground">
          <dt>
            <Trans>Було</Trans>
          </dt>
          <dd data-testid="rotate-before">{before ?? <Trans>Сеньйора не призначено</Trans>}</dd>
          <dt>
            <Trans>Стане</Trans>
          </dt>
          <dd data-testid="rotate-after" className="font-semibold">
            {next ? (
              <>
                <span className="block">{next.displayName}</span>
                {/* Two people may have one name, and the select cuts a long line. */}
                <span className="block text-[13px] leading-[18px] font-normal text-muted-foreground">
                  {next.email}
                </span>
              </>
            ) : (
              <span className="font-normal text-muted-foreground">
                <Trans>Ще не обрано</Trans>
              </span>
            )}
          </dd>
        </dl>
      </div>
    </SectionEditPanel>
  )
}
