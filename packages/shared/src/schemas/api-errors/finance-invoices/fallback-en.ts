import type { FinanceInvoicesErrorCode } from './codes'

export const FINANCE_INVOICES_ERROR_FALLBACK_EN: Record<FinanceInvoicesErrorCode, string> = {
  FINANCE_TRANSACTION_NOT_FOUND: 'Transaction not found',
  FINANCE_TRANSACTION_DELETED_RESTORE_FIRST: 'The transaction is deleted. Restore it first',
  FINANCE_TRANSACTION_ALREADY_DELETED: 'The transaction is already deleted',
  FINANCE_TRANSACTION_NOT_DELETED: "The transaction isn't deleted. There's nothing to restore",
  FINANCE_TRANSACTION_NOT_PENDING: "The transaction isn't pending",
  FINANCE_TRANSACTION_DELETE_REASON_REQUIRED:
    'Give a reason for deleting the transaction. It goes into the audit log',
  FINANCE_TRANSACTION_RESTORE_REASON_REQUIRED:
    'Give a reason for restoring the transaction. It goes into the audit log',
  FINANCE_REJECTION_REASON_REQUIRED: 'Give a reason for the rejection',
  FINANCE_ROW_AMOUNT_MISMATCH:
    "One of the shares doesn't match what was already paid. The edit is blocked until a manual reconciliation",
  FINANCE_ROW_STATE_CHANGED_WHILE_EDITING:
    'The record changed while you were working with it: reload the page and try again',
  FINANCE_PAID_ROW_AMOUNT_EDIT_NEEDS_PREVIEW:
    "Changing a paid transaction's amount recalculates shares and obligations, so open the preview first",
  FINANCE_PAYMENT_FACT_AMOUNT_LOCKED:
    "This payment's amount is recorded together with the transfer rate. It can't be changed here, correct it with a reversing transaction",
  FINANCE_SALARY_OBLIGATION_OUT_OF_RANGE:
    'At the recorded transfer rate this amount gives a salary obligation outside the allowed range. Check the amount',
  FINANCE_PAID_ROW_CURRENCY_LOCKED:
    "The currency of a paid row can't be changed. The payment already went through in this currency, correct it with a reversing transaction",
  FINANCE_PAID_ROW_SALARY_MONTH_LOCKED:
    "The salary month of a paid row can't be changed. Monthly totals are already calculated for it, correct it with a reversing transaction",
  FINANCE_SETTLED_AMOUNT_LOCKED:
    'Payouts have already been made on this row. Its amount is backed by what was actually transferred, correct it with a reversing transaction',
  FINANCE_CLOSING_ROW_AMOUNT_LOCKED:
    'This row closed an obligation. Its amount is fixed in the settlement, correct it with a reversing transaction',
  FINANCE_ONCHAIN_DEPOSIT_AMOUNT_LOCKED:
    "The deposit amount has been matched against the blockchain. It can't be changed, record any discrepancy as a separate transaction",
  FINANCE_CASCADE_PREVIEW_STALE: 'The data changed after the preview. Refresh it and save again',
  FINANCE_SHARE_LEFT_PENDING_DURING_SAVE:
    'One of the shares changed status while saving, nothing was saved. Refresh the page and try again',
  FINANCE_TX_HASH_INVALID:
    'Invalid transaction hash. Paste the link to the transaction or its full hash',
  FINANCE_ETHEREUM_TX_HASH_INVALID:
    'Invalid transaction hash. Paste an Etherscan link or 0x followed by 64 hex characters',
  FINANCE_TX_LINK_TWO_TRANSFERS: 'The link names two transfers. Paste a link that names only one',
  FINANCE_TX_HASH_ALREADY_CONSUMED:
    'This transaction hash is already recorded for another payout or income. Check the hash or use the transfer that belongs to this payout',
  FINANCE_TX_HASH_RELEASE_REASON_REQUIRED:
    'Give a reason for releasing the hash. It goes into the audit log',
  FINANCE_TX_HASH_NOT_CONSUMED: "This hash isn't marked as used",
  FINANCE_TX_HASH_REQUIRED: 'Enter the transaction hash',
  FINANCE_TX_HASH_USED_FOR_OTHER_PAYOUT:
    'This transaction hash has already been used for another payout',
  FINANCE_TX_RECIPIENT_MISMATCH_COMPANY_WALLET:
    "The transfer's recipient doesn't match the admin's wallet on the payout request",
  FINANCE_TX_NOT_CONFIRMED_ONCHAIN: "The transaction isn't confirmed on-chain yet. Try again later",
  FINANCE_ONCHAIN_AMOUNT_MISMATCH:
    'The on-chain transaction amount must exactly match the payout amount',
  FINANCE_CRYPTO_TX_HASH_TOO_SHORT:
    'For a crypto payout, enter a transaction hash of at least 10 characters',
  FINANCE_SIMULATION_TX_NOT_CONFIRMED: "Simulation: the transaction isn't confirmed",
  FINANCE_TX_HASH_PARAM_REQUIRED: 'Provide one Etherscan link or one transaction hash',
  FINANCE_TX_NOT_FOUND_ONCHAIN:
    'No transaction with this hash was found on the network. Check the hash or try again in a few minutes',
  FINANCE_TX_PENDING_ONCHAIN: 'The transaction is not in a block yet. Try again in a few minutes',
  FINANCE_TX_REVERTED_ONCHAIN:
    'The network reverted this transaction, so no funds were transferred. A new transfer is needed',
  FINANCE_TX_VERIFIER_UNAVAILABLE:
    'The transaction verification service is temporarily unavailable. Try again later',
  FINANCE_TX_HASH_HELD_BY_DELETED:
    'This hash belongs to a deleted record. You can release it in the “Check a hash” window',
  FINANCE_RESTORE_TX_HASH_ALREADY_CONSUMED:
    "This record can't be restored: its transaction hash is already recorded for another payout or income",
  FINANCE_RESTORE_DOCUMENT_ARCHIVED:
    "This transaction can't be restored: its receipt or invoice is in the archive. Restore that document first",
  FINANCE_USDT_CONVERSION_CURRENCY_UNSUPPORTED: "{currency} can't be converted to USDT",
  FINANCE_SHARES_SUM_EXCEEDS_100: "The senior's and drop's shares add up to more than 100%",
  FINANCE_INCOME_OWN_PROJECTS_ONLY: 'You can only declare income for your own project',
  FINANCE_ADMIN_INCOME_PROJECT_MUST_BE_ADMIN_OWNED:
    "Project income can only be declared for an admin's project",
  FINANCE_ADMIN_INCOME_RECEIVER_FIXED_FOR_ACCOUNTANT: 'This section is not available for your role',
  FINANCE_INCOME_RECEIVER_MUST_BE_ACTIVE_ADMIN:
    "The recipient must be an active admin or this project's manager",
  FINANCE_INCOME_RECEIVER_NOT_ALLOWED:
    "Only an active admin or this project's manager can receive the income",
  FINANCE_DROP_PROJECT_ADMIN_INCOME_FORBIDDEN:
    'Income on a project with a drop is entered by the drop, so their share is booked with it. Ask the drop to add it',
  FINANCE_PAYOUT_MIXED_SHARE_CURRENCIES:
    "Incomes with different share settings and in different currencies can't be paid out together. Split the payout by currency",
  FINANCE_PAYOUT_MIXED_CUTOFF_PERIODS:
    "Income from November 2026 or earlier can't be paid out together with income from December 2026 or later. Split the payout",
  FINANCE_EDIT_INCOME_CASH_SETTLED:
    "Settlements have already been made against the admin's obligations for this income. The income date can't be moved across the November / December 2026 boundary",
  FINANCE_MANAGER_CASH_OUT_OF_SCOPE:
    'This entry is outside your scope: the project is archived, unknown or not yours, the period is before December 2026, or this action is not available to a manager for this entry. As a manager you can record only entries on your own active projects and salaries of active juniors and HR, from December 2026.',
  FINANCE_MANAGER_CASH_PARTY_NOT_SELF:
    'As a manager you can record only money you pay or receive yourself.',
  FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED:
    'The payer or recipient must be you or an active administrator partner.',
  FINANCE_EXPENSE_PAYER_MUST_BE_SELF:
    'A partner records only expenses paid from their own account.',
  FINANCE_MANAGER_CASH_ADMIN_ONLY: 'Only an admin can record this kind of entry.',
  FINANCE_MANAGER_PAYOUT_RECIPIENT_NOT_MANAGER: 'The recipient must be a manager.',
  FINANCE_MANAGER_PAYOUT_LEGACY_PERIOD: 'A settlement can only be dated from December 2026 onward.',
  FINANCE_MANAGER_ATTRIBUTION_NOT_EDITABLE:
    "You can change the manager only on an unpaid junior salary from December 2026 onward or on an expense shared with a manager. A shared expense can't be left without a manager.",
  FINANCE_MANAGER_RECEIPT_CHANGED:
    "This entry's receipt doesn't allow this action. Refresh the page to see the entry's current state.",
  FINANCE_HANDOVER_NOT_PENDING: 'This handover is not waiting for your confirmation.',
  FINANCE_USDT_PROJECT_WRONG_INCOME_ROUTE:
    "Declare income on a USDT project as USDT income so the senior's and drop's shares are booked with it",
  FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH: 'USDT income can only be declared for a USDT project',
  FINANCE_USDT_PROJECT_INCOME_ADMIN_ONLY: 'Only an admin declares income on a USDT project',
  FINANCE_INCOME_RECEIVER_ARCHIVED: "The recipient is archived. Income can't be declared",
  FINANCE_NOT_YOUR_DROP_PROJECT: "You aren't the drop on this project",
  FINANCE_EDIT_SENIOR_INCOME_ONLY: 'Only senior income can be edited',
  FINANCE_EDIT_REJECTED_ONLY: 'Only rejected transactions can be edited',
  FINANCE_EDIT_DROP_INCOME_ONLY: 'Only drop income can be edited',
  FINANCE_VALIDATE_WRONG_TYPE: 'Only senior or drop income can be validated',
  FINANCE_ADMIN_NO_SALARY: "An admin doesn't get a salary. Admin income comes through shares",
  FINANCE_RECEIPT_ATTACH_FORBIDDEN:
    "You don't have permission to attach a receipt to this transaction",
  FINANCE_RECEIPT_REPLACE_AFTER_PAID_FORBIDDEN: 'Only an admin can replace a receipt after payment',
  FINANCE_RECEIPT_DOCUMENT_NOT_FOUND: 'Receipt document not found',
  FINANCE_RECEIPT_DOCUMENT_WRONG_CATEGORY:
    'Only a document in the Receipt category can be attached to a transaction',
  FINANCE_RECEIPT_DOCUMENT_NOT_OWNED: "You don't have permission to attach this receipt document",
  FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND:
    'This receipt is already attached to another transaction. Nothing was saved. Attach a different receipt.',
  FINANCE_EDIT_PAYOUT_FORBIDDEN: "A payout can't be edited",
  FINANCE_EDIT_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN:
    "A transaction linked to a payout request can't be edited",
  FINANCE_DELETE_PAYOUT_FORBIDDEN: "A payout can't be deleted",
  FINANCE_DELETE_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN:
    "A transaction linked to a payout request can't be deleted",
  FINANCE_DELETE_SOURCE_OF_OBLIGATION_FORBIDDEN:
    "A transaction that is the source of an admin obligation can't be deleted",
  FINANCE_PAY_SALARY_ONLY: 'Only a salary can be paid',
  FINANCE_DERIVATIVE_ROW_NO_SHARE_SNAPSHOT:
    'One of the shares has no saved percentage. It can only be recalculated manually',
  FINANCE_DERIVATIVE_ROW_OBLIGATION_CURRENCY_MISMATCH:
    "The obligation for one of the shares is in another currency. It can't be recalculated",
  FINANCE_DERIVATIVE_ROW_SETTLED_AMOUNT_UNKNOWN:
    "How much was already paid on one of the shares isn't recorded, so a manual reconciliation is needed",
  FINANCE_DERIVATIVE_ROW_CURRENCY_PAIR_UNRESOLVABLE:
    'One of the shares was already paid in {settledCurrency} and its new amount is in {currency}, so a manual reconciliation is needed',
  FINANCE_DERIVATIVE_ROW_TYPE_MISMATCH_FOR_REOPEN:
    "One of the shares was closed by an unusual transaction type. It can't return to pending payout",
  FINANCE_SALARY_ROLE_NOT_ELIGIBLE:
    'Salary can only be created for a junior, HR, a senior, or a drop',
  FINANCE_SALARY_RECEIVER_ARCHIVED: "The recipient is archived. A salary can't be created",
  FINANCE_SALARY_PAYOUT_RECEIVER_ARCHIVED: "The recipient is archived. The salary can't be paid",
  FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN:
    'The personal account the payment comes from must belong to an admin',
  FINANCE_TRANSFER_SENDER_ID_REQUIRED:
    'Specify a sender. A transfer is only possible between two admins',
  FINANCE_TRANSFER_SENDER_MUST_BE_ADMIN: 'The sender must be an admin',
  FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN:
    "You can't transfer to this person. A manager transfers to an admin; an admin transfers to another admin or a manager",
  FINANCE_TRANSFER_RECEIVER_ARCHIVED: "The recipient is archived. The transfer can't be made",
  FINANCE_PAYOUT_TRANSACTIONS_UNAVAILABLE:
    'Some transactions are already in a payout or unavailable. Refresh the list',
  FINANCE_PAYOUT_DATE_BEFORE_INCOME:
    "The payout date can't be earlier than the selected income date",
  FINANCE_TX_DATE_INVALID: "The transaction date isn't a valid date",
  FINANCE_TX_DATE_IN_FUTURE: "A completed operation can't have a future date",
  FINANCE_TX_DATE_TOO_OLD: 'This date is too far in the past. Ask an admin to record it',
  FINANCE_TX_DATE_BACKDATE_REASON_REQUIRED:
    'This date is too far back and needs a documented reason. Use a later date or contact an admin',
  FINANCE_TX_DATE_LOCKED_ROW:
    "The date can't be changed: the payment is tied to an on-chain transfer, was paid from the former company account, or already has settlements",
  FINANCE_TX_DATE_EDIT_REASON_REQUIRED:
    'This date is too far back. Enter a reason in the “Reason for changing the date” field',
  FINANCE_PAYOUT_SINGLE_PROJECT_ONLY: 'A payout must cover only one project',
  FINANCE_NBU_RATE_UNAVAILABLE: 'The NBU exchange rate is unavailable. Try again later',
  FINANCE_PAYOUT_REQUEST_NOT_FOUND: 'Payout request not found',
  FINANCE_PAYOUT_REQUEST_ALREADY_PAID: 'The payout request is already paid',
  FINANCE_SOLE_ADMIN_REQUIRED: 'Exactly one active admin is required for this operation',
  FINANCE_PAYOUT_WALLET_NOT_CURRENT:
    "The payout request was issued to a wallet that is no longer the admin's current wallet. Ask the admin to confirm the payout manually",
  FINANCE_PAYOUT_TX_BEFORE_REQUEST:
    'The transfer was made before the payout request was created. If it is the right transfer, ask the admin to confirm the payout manually; otherwise enter the hash of a transfer sent after the request was created',
  FINANCE_ADMIN_WALLET_NOT_SET:
    'The admin has not set a USDT (ERC-20) wallet, so payouts are unavailable until it is set',
  FINANCE_ADMIN_WALLET_LOCKED_PENDING_PAYOUT:
    "The admin's USDT wallet cannot be changed while a payout request is pending. Pay or confirm every pending payout request first",
  FINANCE_RECIPIENT_ADMIN_NOT_FOUND: 'Recipient admin not found',
  FINANCE_RECIPIENT_MUST_BE_ADMIN: 'The recipient must be an admin',
  FINANCE_RECIPIENT_ADMIN_ARCHIVED: 'The recipient admin is archived. Choose another one',
  FINANCE_PAYER_ADMIN_ARCHIVED: 'The paying admin is archived. Choose another one',
  FINANCE_PAYOUT_NOT_PENDING_PAYMENT:
    "The payout isn't pending payment. It may already be confirmed",
  FINANCE_CONFIRM_PAYOUT_ONLY: 'Only a payout can be confirmed',
  FINANCE_PAYOUT_TRANSACTION_NOT_FOUND_FOR_REQUEST: 'No payout transaction found for this request',
  FINANCE_SENIOR_NOT_FOUND_ON_DROP_PROJECT: 'No senior found on this project',
  FINANCE_DROP_SUMMARY_FORBIDDEN: 'Only a drop can see the drop summary',
  FINANCE_DROP_INCOMES_FORBIDDEN: 'Only a drop can see drop income',
  FINANCE_DROP_PAYMENTS_FORBIDDEN: 'Only a drop can see drop payouts',
  FINANCE_SUMMARY_FORBIDDEN: 'Only an admin can see the finance summary',
  PARTNER_ACCOUNT_NOT_FOUND: 'This user has no partner account',
  PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS:
    "Can't compute the earlier balance: there must be exactly one other partner",
  FINANCE_ACCOUNTANT_SUMMARY_FORBIDDEN: 'This section is not available for your role',
  FINANCE_SENIOR_SUMMARY_FORBIDDEN: 'Only an admin or a senior can see the senior summary',
  FINANCE_INCOME_COMPLIANCE_FORBIDDEN: 'Only an admin can see income tracking',
  FINANCE_SALARY_MONTH_GAP_FORBIDDEN: 'Only an admin can see the missed salary months report',
  FINANCE_SALARY_MONTH_BACKFILL_FORBIDDEN: 'Only an admin can fill in missed salary months',
  FINANCE_SALARY_MONTH_NOT_FINISHED:
    'Salaries can only be accrued for a month that is already over',
  FINANCE_ADMIN_BALANCE_FORBIDDEN: "Only that admin can see an admin's balance",
  FINANCE_SENIOR_BALANCE_FORBIDDEN: "Only an admin or the senior can see a senior's balance",
  FINANCE_TOTAL_EARNED_FORBIDDEN: 'Only an admin can see the “total earned” figure',
  FINANCE_PENDING_OBLIGATIONS_FORBIDDEN: 'Only an admin or a senior can see pending obligations',
  FINANCE_USDT_OBLIGATION_CLOSE_CURRENCY_UNSUPPORTED:
    "A USDT obligation can't be closed in {currency}. Choose USD or USDT",
  FINANCE_PENDING_ACCRUALS_LIST_FORBIDDEN: 'Only an admin or a senior can see pending obligations',
  FINANCE_COMPANY_OBLIGATIONS_LIST_FORBIDDEN: 'Only an admin can see these obligations',
  FINANCE_COMPANY_OBLIGATION_CLOSE_FORBIDDEN: 'Only an admin can close an admin obligation',
  FINANCE_OBLIGATION_NOT_COMPANY_TYPE: "This isn't an admin obligation",
  FINANCE_OBLIGATION_ALREADY_CLOSED: 'The obligation is already closed or cancelled',
  FINANCE_OBLIGATION_RETAINED_SHARE_NOT_PAYABLE:
    'The drop or senior who made this payout already kept this share. Nothing to pay: the obligation is closed.',
  FINANCE_DROP_OBLIGATION_CORRUPTED_CURRENCY:
    "The drop's obligation isn't recorded in USDT. It can't be closed with conversion and needs a manual reconciliation",
  FINANCE_SETTLEMENT_CURRENCY_MISMATCH_MANUAL_ONLY:
    'The rest of this obligation can only be paid in {obligationCurrency}. The earlier payout fixed the rate',
  FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION:
    "The payout date can't be earlier than the obligation's creation date",
  FINANCE_SALARY_IDEMPOTENCY_CONFLICT:
    'This salary was not saved: a record with different details already exists for this employee and month. The existing record is unchanged.',
  FINANCE_CREATE_IDEMPOTENCY_CONFLICT:
    '{reason, select, DELETED {The earlier record of this transaction was deleted. No new record was created. Check the list and submit again only if the transaction must be recorded again.} other {This transaction is already recorded with different details. No new record was created. Check the existing record. If its details are wrong, ask an administrator to review it.}}',
  FINANCE_ROUNDED_PAYOUT_AMOUNT_ZERO:
    "After rounding, the payout amount became zero even though the obligation isn't zero. Choose a different payout currency",
  FINANCE_OBLIGATION_OVERPAID:
    'More has been paid on this obligation than was owed. The overpayment needs a manual review',
  FINANCE_SETTLEMENT_ALREADY_IN_OTHER_CURRENCY:
    'The rest of this obligation can only be paid in {sourceSettledCurrency}, the currency of the earlier payout',
  FINANCE_SETTLEMENT_FUNDING_SOURCE_MUST_MATCH:
    'Pay the rest from the same source as the earlier payout on this obligation',
  FINANCE_OBLIGATION_AMOUNT_CHANGED:
    'The obligation amount changed after loading. Refresh the page and try closing it again',
  FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING:
    'The transaction behind this obligation is no longer awaiting payout. Refresh the page',
  FINANCE_OPEN_OBLIGATION_NOT_FOUND_FOR_TRANSACTION:
    'No open obligation found for this transaction',
  FINANCE_OBLIGATION_NOT_FOUND: 'Obligation not found',
  FINANCE_SETTLED_AMOUNT_NOT_NUMBER: 'The payout amount must be a number',
  FINANCE_SETTLED_AMOUNT_NEGATIVE: "The payout amount can't be negative",
  FINANCE_SETTLED_AMOUNT_OVER_LIMIT: "The amount can't exceed {maxAmount, number}",
  INVOICE_NOT_APPLICABLE_FOR_TX_TYPE: "An invoice isn't issued for this transaction type",
  INVOICE_NOT_GENERATED_YET: "The invoice hasn't been generated yet. Try again later",
  INVOICE_NOT_COUNTERPARTY: "You aren't the counterparty of this transaction",
  INVOICE_ALREADY_SIGNED: 'The invoice is already signed',
  INVOICE_COMPANY_SIGNATURE_MISSING: "The company hasn't signed the invoice yet. Contact an admin",
  INVOICE_DOCUMENT_NOT_FOUND: 'Invoice document not found',
  INVOICE_PDF_MODIFIED_AFTER_SIGNATURE:
    'The PDF was modified after the first signature. Contact an admin',
  INVOICE_USER_DATA_FETCH_FAILED: 'Could not load user data. Try again',
  INVOICE_AMOUNT_VERIFICATION_FAILED: 'Could not verify this invoice’s amount. Contact an admin',
  INVOICE_VOIDED: 'The invoice was voided. Refresh the page',
  INVOICE_NOT_FOUND: 'Invoice not found',
  INVOICE_ACCESS_DENIED: "You don't have access to this invoice",
  FINANCE_DATE_FORMAT_INVALID: 'The date must be in YYYYMMDD format',
}
