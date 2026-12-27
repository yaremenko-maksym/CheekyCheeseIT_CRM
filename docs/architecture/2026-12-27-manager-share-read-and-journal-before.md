# Manager share read and the journal's "before" picture: two decisions

**Date:** 2026-12-27
**Status:** accepted
**Closes:** issue #1990 (CD-1 and CD-2 of PR #1578)

## CD-1: `resolveManagerShareSnapshot` takes no lock of its own. Keep it.

The function reads the project, the manager's row and the teams on the income's own transaction, one statement after another. The database runs at READ COMMITTED, so each statement sees the latest committed data, and there is no single snapshot across the reads.

What the callers already hold when it runs:

- Every new income holds its project row `FOR SHARE`. The assigned manager and the project's own percentage cannot change until the income commits.
- `createAdminIncome` and the USDT income of `AdminIncomeService` also hold, `FOR SHARE`, the user row of the manager they found just ahead of the transaction, so that manager's personal percentage cannot change either.
- Senior and drop incomes read the manager's personal percentage without a lock.
- None of these callers locks the team rows or the team memberships. Some team edits lock their own team row, which does not stop an income from reading it.
- A project expense, and an admin edit that moves a row across the cutoff month, read all of these without a lock.

One percentage changed at the same moment as an income is safe: the income gets the old value or the new one, and both match a valid order of the two actions. Two different percentages changed one after the other during those reads can give an income the earlier value of the first and the later state of the second. The stored percentage is still one that an ADMIN had committed, and the row keeps it with its source. No stored row is rewritten.

We accept that. Closing it needs locks on every row the percentage can come from: the project, the manager's user row, and every team of the senior and the drop with its memberships. Each caller above would have to take the ones it does not hold today, project expenses and admin edits included, and the lock order would grow. The window is a few milliseconds, and an ADMIN sets these percentages by hand.

**Reconsider when** the percentage has to apply from an exact moment, for example from a date written in a contract. Then the income needs the percentage valid at that moment, and a lock does not give that either.

## CD-2: the admin edit read the row before its transaction. Lock it.

The admin edit of an income used to take the re-snapshot trigger and the journal's `before` from a read made ahead of its transaction. Two ADMIN edits at the same moment could therefore record a `before` that was already out of date.

PR #2003 changed this. An edit of the date, the label or the salary month reads the row again `FOR UPDATE`, after the obligation and IOU locks and right before the UPDATE. The manager share trigger and the journal's `before` for these three fields come from that locked row.

The amount and the currency still take their `before` from the earlier read. The UPDATE matches only while the stored amount and currency equal that read, so an edit that lost the race is refused, writes nothing and leaves no journal entry.

When only the locked row calls for a new manager share on an income, the edit is refused with `FINANCE_ROW_STATE_CHANGED_WHILE_EDITING` and nothing is written, because locking the IOUs at that point would reverse the lock order.

Integration specs of the admin edit run two edits against a real database and pin the journal's `before` and the refusals.

## Consequences

- The lock order of the finance module does not change.
- An ADMIN who loses such a race sees the refusal, reloads the row and edits it again.
