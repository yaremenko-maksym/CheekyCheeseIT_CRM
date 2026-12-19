# Design spec: "Check a hash" window (ADMIN, `/finance`)

> **Design tier:** 2 (a new dialog on an existing screen, built only from existing components).
> **design-gate:** degraded. The work ran in a headless session without the owner, so this is a text
> spec and there is no mockup. The fidelity audit compares the result with this spec and with
> `RestoreTransactionDialog`.
> **Task:** `.claude/tasks/task-finance-s2-followups.md`, criteria 6 and 7. Issue #1697.

## Purpose

A transaction hash stays claimed after its record is deleted or its receipt is edited. An ADMIN then
cannot enter the same transfer again. This window shows who holds a hash and frees it.

## Entry points

1. Finance page header, left of "New transaction": an outline `Button` with a `Hash` icon and the
   label "Перевірити хеш" / "Check a hash". Icon only below `sm`, with the same `aria-label`, as
   "New transaction" does. ADMIN only. Nothing is rendered for any other role.
2. No second entry point. The refusal text for a hash of a deleted record names this window.

## Structure

`Dialog` with `CrmDialogContent maxWidth="sm:max-w-md"`, header, body, footer, as in
`RestoreTransactionDialog`.

1. **Lookup.** A labelled input "Хеш транзакції або посилання" / "Transaction hash or link" and an
   outline button "Знайти" / "Find". Enter submits. A malformed value shows the existing hash format
   message under the field and sends nothing.
2. **Result.** One of:
   - Not claimed: one muted line "Цей хеш вільний" / "This hash is free".
   - Released before: the same line, with the release date and the reason.
   - Claimed: a compact definition list with the kind of record, its state, the date of the claim.
     A deleted record shows a "Видалено" / "Deleted" badge and the deletion date.
3. **Consequence.** For a claimed hash only, one sentence in the existing warning style:
   - record is live and settled: "За цим переказом уже проведено платіж. Після звільнення той самий
     переказ можна буде зарахувати вдруге" / "A payment is already recorded for this transfer. After
     the release the same transfer can be credited a second time".
   - record is deleted or missing: "Запис видалено, хеш можна звільнити" / "The record is deleted, so
     the hash can be released".
4. **Reason.** The same textarea, minimum length and hint as in `RestoreTransactionDialog`. It appears
   only for a claimed hash.
5. **Footer.** "Закрити" / "Close" and the destructive button "Звільнити хеш" / "Release the hash".
   The second one exists only for a claimed hash and is disabled until the reason is valid or while
   the request runs.

## States

- Loading: the find button is disabled and shows its progress label. The previous result is removed.
- Editing the hash field removes the result and the reason, so a release always concerns the hash on
  screen.
- Refusal: `toast.error(getApiErrorMessage(...))`. The dialog and the typed text stay.
- Success: a success toast, then the window shows the hash as free. No list is refreshed, because a
  release changes no transaction.
- Closing resets everything.

## Layout and accessibility

- 320, 768, 1024, 1440 px: no horizontal scroll. The hash is monospaced and breaks anywhere.
- Result changes are announced (`role="status"`), the field error is tied with `aria-describedby`.
- Touch targets are at least 44 px on mobile, through the existing button sizes of the page.
- No personal data in the window: the API returns user ids only, and the window does not show them.
