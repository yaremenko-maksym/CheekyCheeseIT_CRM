# Manager share read and the journal's "before" picture: two decisions

**Date:** 2026-12-27
**Status:** accepted
**Closes:** issue #1990 (CD-1 and CD-2 of PR #1578)

## CD-1: the manager share is read without a lock. Keep it.

`resolveManagerShareSnapshot` reads the manager's row and their teams on the income's own transaction and takes no lock. When an ADMIN changes the percentage at the same moment, the income uses either the old committed value or the new one, never a mix.

The result is always one that a valid order of the two actions gives: "income, then the change" or "the change, then income". No row is rewritten and nothing is lost. A lock would make every income wait for edits of the user row and add one more step to the lock order, and the stored amounts would still be the same as today.

**Reconsider when** the percentage has to apply from an exact moment, for example from a date written in a contract. Then the income needs the percentage valid at that moment, and a lock does not give that either.

## CD-2: the admin edit read the row before its transaction. Lock it.

The admin edit of an income used to take the re-snapshot trigger and the journal's `before` from a read made ahead of its transaction. Two ADMIN edits at the same moment could therefore record a `before` that was already out of date.

PR #2003 changed this. An edit of the date, the label or the salary month reads the row again `FOR UPDATE`, after the obligation and IOU locks and right before the UPDATE. The period, the manager share trigger and the journal's `before` come from that locked row. When only the locked row calls for a new manager share on an income, the edit is refused with `FINANCE_ROW_STATE_CHANGED_WHILE_EDITING` and nothing is written, because locking the IOUs at that point would reverse the lock order.

Integration specs of the admin edit run two edits against a real database and pin this behaviour.

## Consequences

- The lock order of the finance module does not change.
- An ADMIN who loses such a race sees the refusal, reloads the row and edits it again.
