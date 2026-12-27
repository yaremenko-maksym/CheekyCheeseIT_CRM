import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, ExternalLink, FileText, Info } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { toast } from 'sonner'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { getApiErrorCode, getApiErrorMessage } from '@/lib/axios-utils'
import { useRoleLabel } from '@/components/ui/role-select'
import {
  useEmployeeContract,
  useMarkContractReady,
  useResetContractToTemplate,
  useRevertContract,
  useSaveContractBody,
} from './useEmployeeContract'
import { ContractActionBar } from './ContractActionBar'
import { ContractEditor } from './ContractEditor'
import { ContractFillForm } from './ContractFillForm'
import { ContractPdfPreview } from './ContractPdfPreview'
import type { EmployeeContractStatus, Role } from '@crm/shared'

// ─── Status badge ─────────────────────────────────────────────────────────────

const STATUS_LABELS: Record<EmployeeContractStatus, MessageDescriptor> = {
  DRAFT: msg`Чернетка`,
  READY_TO_SIGN: msg`Готовий до підписання`,
  SIGNED: msg`Підписаний`,
  CANCELLED: msg`Скасований`,
} satisfies Record<EmployeeContractStatus, MessageDescriptor>

const STATUS_VARIANTS: Record<
  EmployeeContractStatus,
  'default' | 'secondary' | 'destructive' | 'outline'
> = {
  DRAFT: 'secondary',
  READY_TO_SIGN: 'default',
  SIGNED: 'outline',
  CANCELLED: 'destructive',
}

// ─── Frozen banner messages ───────────────────────────────────────────────────

const FROZEN_BANNERS: Partial<Record<EmployeeContractStatus, MessageDescriptor>> = {
  READY_TO_SIGN: msg`Контракт надіслано на підпис, редагування заблоковано. Щоб внести правки, поверніть його в чернетку`,
  SIGNED: msg`Контракт підписано, тому редагування заблоковано. Повернення в чернетку скине підпис і онбординг`,
} satisfies Partial<Record<EmployeeContractStatus, MessageDescriptor>>

/** The neutral dashed state of the tab: no template, or no contract yet. */
function ContractEmptyState({
  testId,
  title,
  hint,
  children,
}: {
  testId: string
  title: ReactNode
  hint: ReactNode
  children?: ReactNode
}) {
  return (
    <div
      className="flex flex-col items-center justify-center gap-4 rounded-xl border border-dashed border-border py-16 text-center"
      data-testid={testId}
    >
      <FileText className="h-10 w-10 text-muted-foreground/40" />
      <div className="space-y-1">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      {children}
    </div>
  )
}

const DISCARDED_EDIT_MESSAGE = msg`Статус контракту змінився. Ваші незбережені зміни скасовано`

// ─── Props ────────────────────────────────────────────────────────────────────

export interface ContractTabProps {
  userId: string
  targetRole: string
  /**
   * Whether the current viewer can edit the contract. Only ADMIN can edit.
   * Non-ADMIN viewers (e.g. DROP self-view) see read-only PDF preview only.
   * Defaults to false for safety — callers must explicitly pass true for ADMIN.
   */
  canEdit?: boolean
  /** Whether the viewer may open the template admin (/admin/contracts). ADMIN only; off by default. */
  canManageTemplates?: boolean
  /**
   * Whether the viewer may load a SIGNED contract's PDF. The API refuses a MANAGER another user's
   * signed snapshot (403 CONTRACT_VIEW_SELF_ONLY), so the shell turns this off for him.
   */
  canViewSignedPdf?: boolean
  /** Called whenever the editor dirty state changes — used by parent for tab-change guard. */
  onDirtyChange?: (dirty: boolean) => void
}

// ─── Component ───────────────────────────────────────────────────────────────

export function ContractTab({
  userId,
  targetRole,
  canEdit = false,
  canManageTemplates = false,
  canViewSignedPdf = true,
  onDirtyChange,
}: ContractTabProps) {
  const { t, i18n } = useLingui()
  const roleLabel = useRoleLabel(targetRole as Role)
  const { data: contract, isLoading, error } = useEmployeeContract(userId)

  // Local editor state — tracks unsaved body changes.
  const [localBody, setLocalBody] = useState<string | null>(null)

  const saveMutation = useSaveContractBody(userId)
  const markReadyMutation = useMarkContractReady(userId)
  const revertMutation = useRevertContract(userId)
  const resetMutation = useResetContractToTemplate(userId)

  // Sync local body when contract loads (or reloads after save/reset).
  // We only initialise localBody once — subsequent invalidations re-fetch and
  // we reset localBody to null so the editor shows the server value.
  const serverBody = contract?.bodyMarkdown ?? ''
  const editorBody = localBody ?? serverBody
  const isDirty = localBody !== null && localBody !== serverBody

  const isSaving =
    saveMutation.isPending ||
    markReadyMutation.isPending ||
    revertMutation.isPending ||
    resetMutation.isPending
  // QA-L-4: `isSaving` disables the toolbar only on the next render, so two clicks a few ms apart
  // both got through (201 + 409). This ref is set synchronously before `mutate` and blocks the second.
  const inFlight = useRef(false)
  const once = (start: (onSettled: () => void) => void) => {
    if (inFlight.current) return
    inFlight.current = true
    try {
      start(() => {
        inFlight.current = false
      })
    } catch (e) {
      // CR6-L-1: a synchronous throw never reaches onSettled — release the guard or every
      // later click is swallowed.
      inFlight.current = false
      throw e
    }
  }

  // Notify parent when dirty state changes (tab-change guard in UserProfileShell).
  useEffect(() => {
    onDirtyChange?.(isDirty)
  }, [isDirty, onDirtyChange])

  // Screen 2: called by ContractFillForm after successful save + markReady.
  // Must be declared before early returns (Rules of Hooks).
  const handleFillFormReady = useCallback(() => {
    setLocalBody(null)
  }, [])

  // SO7-L-1: a save that loses the race answers 409 and the hook refetches, so the page can go
  // read-only while a local edit is still in state. That edit can never be saved now — drop it,
  // or the "unsaved changes" badge and UserProfileShell's tab-change guard keep prompting with
  // no save or discard path, and the read-only editor keeps showing text the server no longer has.
  // Adjusted during render (React "adjust state when a prop changes"), not in an effect.
  const contractStatus = contract?.status
  const [prevStatus, setPrevStatus] = useState(contractStatus)
  // CR8-M-3 / SO8-M-1: the drop must not be silent. Each drop of a real local edit bumps this
  // counter; the effect below turns the bump into one info toast (a side effect, not render work).
  const [discardCount, setDiscardCount] = useState(0)
  if (contractStatus !== prevStatus) {
    setPrevStatus(contractStatus)
    if (contractStatus && contractStatus !== 'DRAFT') {
      // CR9-L-1: a local body equal to the server body is not an unsaved change — no toast for it.
      if (isDirty) setDiscardCount((n) => n + 1)
      setLocalBody(null)
    }
  }
  useEffect(() => {
    if (discardCount > 0) toast.info(i18n._(DISCARDED_EDIT_MESSAGE))
  }, [discardCount, i18n])

  // ── Loading ────────────────────────────────────────────────────────────────

  if (isLoading) {
    return (
      <div className="space-y-4" data-testid="contract-tab-loading">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }

  // ── No-template 404 empty state ────────────────────────────────────────────
  // Backend returns 404 with message "No active contract template for role X"
  // when the ADMIN hasn't created a template for this role yet.

  // task-i18n-stage2-task5: the backend's 404 now carries a stable `code`
  // (`CONTRACT_TEMPLATE_MISSING`) instead of English prose to substring-match
  // — the old `.includes('no active contract template')` broke the moment
  // that prose became translatable (it no longer arrives in English at all
  // once the client translates by code, see `getApiErrorMessage`).
  const isNoTemplate = getApiErrorCode(error) === 'CONTRACT_TEMPLATE_MISSING'

  if (isNoTemplate) {
    return (
      <ContractEmptyState
        testId="contract-tab-no-template"
        title={<Trans>Немає шаблону договору для ролі «{roleLabel}»</Trans>}
        hint={
          canManageTemplates ? (
            <Trans>Створіть шаблон договору для цієї ролі, щоб сформувати контракт</Trans>
          ) : (
            <Trans>Попросіть адміністратора створити шаблон договору для цієї ролі</Trans>
          )
        }
      >
        {canManageTemplates && (
          <Button size="sm" variant="outline" asChild>
            <Link to="/admin/contracts" data-testid="contract-tab-template-link">
              <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
              <Trans>Перейти до шаблонів</Trans>
            </Link>
          </Button>
        )}
      </ContractEmptyState>
    )
  }

  // QA-LOW-2 (#1593): no contract yet is a normal state for a viewer the API does not lazy-create it
  // for (a MANAGER on his own or a shared person's profile) — neutral, not the red panel below.
  if (getApiErrorCode(error) === 'EMPLOYEE_CONTRACT_NOT_FOUND') {
    return (
      <ContractEmptyState
        testId="contract-tab-not-created"
        title={<Trans>Контракту ще немає</Trans>}
        hint={<Trans>Він з’явиться тут, щойно його сформують</Trans>}
      />
    )
  }

  // ── Generic error ──────────────────────────────────────────────────────────

  if (error || !contract) {
    // SR-L-1 (PR #694 round 1): computed HERE, not eagerly above the
    // no-template branch — `getApiErrorMessage` tries the envelope→catalog
    // translation FIRST (task-i18n-stage2-task5 — a migrated 4xx here carries
    // `code`/`params` and the Ukrainian text lives in the catalog, not in the
    // HTTP body's `message`, which is only the English server-log fallback),
    // then falls through to the exact same axios `response.data.message` →
    // plain `Error.message` chain this block used to read directly (reading
    // `response.data.message` unconditionally showed that English fallback
    // verbatim for every one of the seven migrated codes). Kept lazy: for the
    // `isNoTemplate` branch above, `error` IS set but this text is never
    // shown, so there is no reason to pay for (or risk) a translation call
    // whose result is thrown away.
    const errorMessage = getApiErrorMessage(error, t`Не вдалося завантажити контракт`)
    return (
      <div
        className="flex flex-col items-center justify-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 py-16 text-center"
        data-testid="contract-tab-error"
      >
        <AlertCircle className="h-8 w-8 text-destructive/60" />
        <p className="text-sm text-muted-foreground">{errorMessage}</p>
      </div>
    )
  }

  const signedPdfWithheld = contract.status === 'SIGNED' && !canViewSignedPdf
  const withheldNotice = (
    <div
      className="flex items-center justify-center rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground"
      data-testid="contract-signed-pdf-withheld"
    >
      <Trans>
        Підписаний контракт може переглядати лише співробітник, з яким його укладено, або
        адміністратор
      </Trans>
    </div>
  )

  // ── Read-only view (non-ADMIN: DROP self-view and other viewers) ─────────────
  // Non-ADMIN callers see status header + PDF preview only.
  // ContractEditor / ContractActionBar / ContractFillForm are hidden to avoid
  // exposing mutation controls when backend already returns 403 for those ops.

  if (!canEdit) {
    return (
      <div className="space-y-6" data-testid="contract-tab-readonly">
        {/* Status header */}
        <div className="flex items-center gap-3">
          <h3 className="text-sm font-medium text-muted-foreground">
            <Trans>Статус контракту:</Trans>
          </h3>
          <Badge variant={STATUS_VARIANTS[contract.status]} data-testid="contract-status-badge">
            {i18n._(STATUS_LABELS[contract.status])}
          </Badge>
        </div>

        {/* PDF preview — the only affordance available to non-ADMIN viewers */}
        {signedPdfWithheld ? (
          withheldNotice
        ) : (
          <ContractPdfPreview userId={userId} isDirty={false} data-testid="contract-pdf-preview" />
        )}
      </div>
    )
  }

  // ── Actions (ADMIN-only) ───────────────────────────────────────────────────

  const handleSave = () => {
    if (!isDirty) return
    once((onSettled) =>
      saveMutation.mutate(editorBody, {
        onSuccess: () => {
          setLocalBody(null)
        },
        onSettled,
      }),
    )
  }

  const handleMarkReady = () => {
    once((onSettled) =>
      markReadyMutation.mutate(undefined, { onSuccess: () => setLocalBody(null), onSettled }),
    )
  }

  const handleRevert = () => {
    // QA-M-1: send the status the page shows (the one the dialog's warning was chosen from);
    // the API refuses with 409 if the contract moved meanwhile (e.g. got signed).
    const shownStatus = contract.status
    if (shownStatus !== 'READY_TO_SIGN' && shownStatus !== 'SIGNED') return
    once((onSettled) =>
      revertMutation.mutate(shownStatus, { onSuccess: () => setLocalBody(null), onSettled }),
    )
  }

  const handleReset = () => {
    once((onSettled) =>
      resetMutation.mutate(undefined, { onSuccess: () => setLocalBody(null), onSettled }),
    )
  }

  // ── Render (ADMIN full editor) ────────────────────────────────────────────

  const readOnly = contract.status !== 'DRAFT'
  const frozenBannerMessage = FROZEN_BANNERS[contract.status]
  const frozenBanner = frozenBannerMessage ? i18n._(frozenBannerMessage) : undefined

  return (
    <div className="space-y-6" data-testid="contract-tab">
      {/* Status header */}
      <div className="flex items-center gap-3">
        <h3 className="text-sm font-medium text-muted-foreground">
          <Trans>Статус контракту:</Trans>
        </h3>
        <Badge variant={STATUS_VARIANTS[contract.status]} data-testid="contract-status-badge">
          {i18n._(STATUS_LABELS[contract.status])}
        </Badge>
        {isDirty && (
          <span className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
            <Info className="h-3 w-3" />
            <Trans>Є незбережені зміни</Trans>
          </span>
        )}
      </div>

      {/* Editor and PDF side by side where the section is wide enough for both */}
      <div className="grid grid-cols-1 gap-6 @min-[700px]:grid-cols-2">
        {/* Left: Markdown editor */}
        <ContractEditor
          value={editorBody}
          onChange={(val) => setLocalBody(val)}
          readOnly={readOnly}
          {...(frozenBanner !== undefined ? { frozenBanner } : {})}
        />

        {/* Right: PDF preview */}
        {signedPdfWithheld ? (
          withheldNotice
        ) : (
          <ContractPdfPreview userId={userId} isDirty={isDirty} />
        )}
      </div>

      {/* Action bar */}
      <ContractActionBar
        status={contract.status}
        isDirty={isDirty}
        isSaving={isSaving}
        onSave={handleSave}
        onMarkReady={handleMarkReady}
        onReset={handleReset}
        onRevert={handleRevert}
      />

      {/* Screen 2: variable fill form — shown only in DRAFT when body is saved */}
      {contract.status === 'DRAFT' && !isDirty && (
        <div className="border-t border-border pt-5">
          <h4 className="mb-3 text-sm font-semibold">
            <Trans>Підготувати до підписання</Trans>
          </h4>
          <ContractFillForm
            userId={userId}
            savedCustomValues={(contract.customValues ?? {}) as Record<string, string>}
            onReady={handleFillFormReady}
          />
        </div>
      )}
    </div>
  )
}
