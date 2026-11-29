// Task 1.3 — the receipt-first transaction sheet (design-gate: degraded, HTML prototypes).
// Built only from the `_foundation` mockup library; nothing here is product code. Sample data is invented.
// Usage: see render.mjs in this directory.
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const F = join(dirname(fileURLToPath(import.meta.url)), '../../../_foundation/assets/src')
const imp = (f) => import(pathToFileURL(join(F, f)).href)

const { icon, page, field, segmented, currencyPill, safeBottom } = await imp('base.mjs')
const { tabScreen, financeBody, txnRow, TXNS, searchField, chips, txnList } =
  await imp('mobile.mjs')
const { sheet, safeTop, closeBtn } = await imp('mobile-overlays.mjs')
const MF = await imp('money-form.mjs')
const { checkDialog, checkDialogTablet } = await imp('prims-viz.mjs')
export const r1 = await imp('prims-r1.mjs')
const { receiptCard, thumb, ring, submitBar, primaryBtn, armedBtn, errAlert, discardBtn } = MF
const { decimalPad, DECIMAL_H, moneyPill, pinnedRows, DRAFT } = MF

// Foundation v2 takes `role` in tablet() / desktop() (change request 8.7 adopted), so no patched copy.
const { tablet, txnPane, txnGroups } = await imp('tablet.mjs')
const { desktop, ROWS } = await imp('desktop.mjs')

/** A substitution that throws when the pattern is absent, so a foundation change cannot silently skip it. */
/** Cut one balanced `<div>` block, starting at `marker`, out of a foundation render; throws when absent. */
export function cutBlock(html, marker) {
  const start = html.indexOf(marker)
  if (start < 0) throw new Error(`cutBlock: not found: ${marker.slice(0, 60)}`)
  let depth = 0
  for (const m of html.slice(start).matchAll(/<div\b|<\/div>/g)) {
    depth += m[0] === '</div>' ? -1 : 1
    if (depth === 0) return html.slice(start, start + m.index + 6)
  }
  throw new Error('cutBlock: unbalanced')
}
export const r3 = await imp('prims-r3.mjs')
/** Foundation D-1 restore note (`form-restored-375`), lifted so its words stay the foundation's. */
export const restoreNote = () =>
  cutBlock(
    r3.formRestored(375, 812),
    '<div role="status" style="padding:12px 14px;border-radius:14px;background:var(--surface)',
  )
export const must = (html, a, b) => {
  if (!html.includes(a)) throw new Error(`must: not found: ${a.slice(0, 80)}`)
  return html.split(a).join(b)
}

const SR =
  'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap'
const chev = `<span class="muted">${icon('chevron-down', { size: 18 })}</span>`
const sk = (wd = 120, h = 14) =>
  `<span aria-hidden="true" style="display:inline-block;width:${wd}px;height:${h}px;border-radius:6px;background:oklch(0.3 0.004 85)"></span>`
const kbd = (k, onPrimary = false) =>
  `<span class="kbdkey"${onPrimary ? ' style="background:oklch(0 0 0 / 0.12);border-color:oklch(0 0 0 / 0.2);color:var(--primary-fg)"' : ''}>${k}</span>`

export const KIND = {
  EXPENSE: 'Витрата',
  ADMIN_INCOME: 'Дохід',
  SALARY: 'Зарплата',
  ADMIN_TRANSFER: 'Переказ',
  DIVIDEND: 'Дивіденди',
  SENIOR_INCOME: 'Дохід',
  DROP_INCOME: 'Дохід',
}
/** Kinds per role — unchanged from today's `availableTypes`. */
export const KINDS = {
  ADMIN: ['EXPENSE', 'ADMIN_INCOME', 'SALARY', 'ADMIN_TRANSFER', 'DIVIDEND'],
  SENIOR: ['SENIOR_INCOME'],
  DROP: ['DROP_INCOME'],
}

// ---------------------------------------------------------------- form blocks
/** A picker field (opens a PickerSheet on touch, a listbox popover on a fine pointer). */
const pick = (id, label, value, { err = '', hint = '', loading = false, lead = '' } = {}) =>
  field({
    id,
    label,
    value: loading ? sk(140) : value,
    ph: 'Оберіть',
    tag: 'button',
    state: err ? 'error' : '',
    err,
    hint,
    lead,
    suffix: loading ? '' : chev,
    attrs: `aria-haspopup="listbox"${loading ? ' aria-busy="true"' : ''}`,
  })

/** The kind control: one pill, prefilled with the last kind used on this device. Single-kind roles get none. */
const kindPill = (kind, { locked = false } = {}) =>
  `<span class="pill" role="button" aria-haspopup="listbox" aria-label="Тип: ${KIND[kind]}"${locked ? ' aria-disabled="true"' : ''} style="height:44px;padding:0 14px;border-radius:22px;font-size:15px;font-weight:600;gap:6px">${KIND[kind]} ${icon('chevron-down', { size: 15 })}</span>`

const lockedCur = (c) =>
  `<span class="pill" aria-label="Валюта: ${c}, змінити не можна" style="height:44px;padding:0 14px;border-radius:22px;font-size:15px;font-weight:600;gap:6px;opacity:.75">${c} ${icon('lock', { size: 14 })}</span>`

function amountSection(c) {
  const amount = c.amount ?? ''
  const fs = amount.length > 9 ? 34 : 44
  const shown = amount
    ? `${amount}${c.focusAmount ? '<span class="caret" style="height:40px"></span>' : ''}`
    : `<span style="color:oklch(0.5 0 0)">0,00</span>${c.focusAmount ? '<span class="caret" style="height:40px"></span>' : ''}`
  const multi = (KINDS[c.role] ?? []).length > 1 && !c.edit
  const cur = c.curLocked ? lockedCur(c.cur) : currencyPill(c.cur)
  const fx =
    c.cur === 'UAH' || c.cur === 'EUR'
      ? `<div class="t-foot muted num" style="margin-top:8px">${c.fxLoading ? `Курс НБУ ${sk(110, 12)}` : `Курс НБУ на 11.11: <span style="white-space:nowrap">1 USD = 41,20 UAH</span> · <span style="white-space:nowrap">≈ ${c.usdEq ?? '30,35'} USD</span>`}</div>`
      : ''
  const note = c.amountNote
    ? `<div class="t-foot muted" style="margin-top:8px">${icon('lock', { size: 13 })} ${c.amountNote}</div>`
    : ''
  const err = c.amountErr
    ? `<div class="hint err" id="amt-e" style="justify-content:center">${icon('circle-alert', { size: 15 })}<span>${c.amountErr}</span></div>`
    : ''
  return `<div style="padding:14px 0 2px;text-align:center"><label class="t-foot muted" for="amt">Сума</label>
    <div id="amt" role="textbox" inputmode="decimal" aria-label="Сума" ${c.amountErr ? 'aria-invalid="true" aria-describedby="amt-e"' : ''} class="num" style="font-size:${fs}px;line-height:52px;font-weight:700;letter-spacing:-0.03em;margin-top:2px;white-space:nowrap${c.amountErr ? FOCUS_ERR : ''}">${shown}</div>${err}
    <div class="row" style="justify-content:center;flex-wrap:wrap;gap:8px;margin-top:10px">${cur}${multi ? kindPill(c.kind, { locked: c.locked }) : ''}</div>${fx}${note}</div>`
}

const infoCard = (ic, html, tone = 'var(--muted-fg)') =>
  `<div class="row" style="gap:10px;align-items:flex-start;padding:12px 14px;border-radius:14px;background:var(--card);border:1px solid var(--border)"><span style="color:${tone};margin-top:1px">${icon(ic, { size: 18 })}</span><div class="grow t-foot" style="color:oklch(0.86 0 0)">${html}</div></div>`

/** EXPENSE category: free text (today's `ExpenseCategoryField`); the chips only fill the field. */
export const CATEGORY_HINTS = ['Оплата послуги', 'Банківський збір', 'Інше']
function categoryField(c) {
  const on = c.category ?? -1
  const input = field({
    id: 'ct',
    label: 'Категорія',
    value: on >= 0 ? CATEGORY_HINTS[on] : '',
    ph: 'Категорія витрати',
    attrs: 'role="textbox" aria-describedby="ct-s"',
  })
  const chips = CATEGORY_HINTS.map(
    (x, i) =>
      `<button type="button" class="pill" style="height:44px;padding:0 14px;border-radius:22px;font-size:15px;font:inherit;color:inherit;${i === on ? 'background:var(--raised);border-color:var(--fg)' : ''}">${x}</button>`,
  ).join('')
  return `<div class="col" style="gap:8px">${input}<div id="ct-s" class="row" role="group" aria-label="Підказки категорії" style="gap:8px;flex-wrap:wrap">${chips}</div></div>`
}

/** Read-only label + value list (permission-limited): no inputs, no chevrons, values at --fg. */
export function readOnlyList(rows) {
  return `<dl class="group" style="margin:0">${rows
    .map(
      ([k, v], i) =>
        `<div class="row" style="gap:12px;min-height:48px;padding:6px 14px;align-items:flex-start;${i ? 'border-top:1px solid var(--separator)' : ''}"><dt class="t-foot muted" style="flex:none;width:96px;padding-top:7px">${k}</dt><dd class="grow num" style="margin:0;padding-top:5px;color:var(--fg);font-size:15px;overflow-wrap:anywhere">${v}</dd></div>`,
    )
    .join('')}</dl>`
}

/** A text field that grows with its content: a textbox with aria-multiline, capped at 6 lines (then it scrolls). */
export const multiline = (html, id) =>
  must(
    must(
      html,
      `class="input " id="${id}"`,
      `class="input" id="${id}" role="textbox" aria-multiline="true" style="height:auto;min-height:48px;padding-top:12px;padding-bottom:12px;align-items:flex-start"`,
    ),
    '<span class="grow trunc ',
    '<span style="white-space:normal;overflow-wrap:anywhere;line-height:22px;display:-webkit-box;-webkit-line-clamp:6;-webkit-box-orient:vertical;overflow:hidden" class="grow ',
  )
/** The segmented control below 360: each label wraps inside its own padding. */
const wrapSeg = (html) =>
  html
    .replaceAll('style="height:44px;display:grid', 'style="min-height:44px;display:grid')
    .replaceAll(
      'height:36px;padding:0 12px;border-radius:18px;display:grid;place-items:center;font-size:14px;font-weight:600;white-space:nowrap;',
      'min-height:36px;padding:2px 12px;border-radius:18px;display:grid;place-items:center;font-size:14px;font-weight:600;line-height:16px;text-align:center;',
    )

// R4-08: submit focuses the first invalid field (the amount): the foundation's error-focus ring (`.input.error.focus`);
// a later invalid field keeps only its error border, never a focus treatment.
const FOCUS_ERR =
  ';display:table;margin:2px auto 0;padding:0 14px;border-radius:12px;box-shadow:0 0 0 3px oklch(0.65 0.21 22.2 / 0.45)'
/** Required fields that belong to the kind; they sit right under the amount. */
function kindBlock(c) {
  const L = c.loading
  switch (c.kind) {
    case 'ADMIN_INCOME': {
      const project = c.projectErr
        ? pick('pr', 'Проєкт', '', { err: c.projectErr })
        : pick('pr', 'Проєкт', c.project ?? 'Проєкт «Альфа»', { loading: L })
      const recv = pick('rv', 'Рахунок отримувача', c.receiver ?? 'Адміністратор 1', {
        loading: L,
        hint: c.receiver === 'Рахунок компанії' ? 'Баланс рахунку компанії: 18 420,00 USDT' : '',
      })
      const obligation =
        c.cur === 'USDT' && !L
          ? infoCard(
              'scale',
              `<b style="font-weight:600">Після збереження</b><br>Адміністратор 1 — буде створено частку <b class="num">125,05 USDT</b> (10%, джерело: проєкт)<br>Адміністратор 2 — буде створено частку <b class="num">62,53 USDT</b> (5%, джерело: проєкт)`,
            )
          : ''
      return project + recv + obligation
    }
    case 'SENIOR_INCOME':
    case 'DROP_INCOME':
      return pick('pr', 'Проєкт', c.project ?? 'Проєкт «Альфа»', {
        loading: L,
        hint: c.kind === 'DROP_INCOME' ? 'Дохід очікуватиме валідації' : '',
      })
    case 'EXPENSE':
      return categoryField(c)
    case 'ADMIN_TRANSFER': {
      // A card is a picker trigger (chevron) unless it is fixed: an ADMIN always sends from their own account.
      const card = (who, verb, fixed = false) =>
        `<${fixed ? 'div' : 'button type="button" aria-haspopup="listbox"'} aria-label="${verb}: ${who}" class="grow row" style="gap:6px;min-height:64px;padding:10px 10px 10px 12px;border-radius:14px;background:var(--card);border:1px solid var(--border);min-width:0;text-align:left;font:inherit;color:inherit"><span class="grow col" style="gap:2px;min-width:0"><span class="t-foot muted">${verb}</span><span class="t-sub trunc" style="font-weight:600">${who}</span></span>${fixed ? '' : chev}</${fixed ? 'div' : 'button'}>`
      // Stacked at every width (names never truncate); the → is static, it does not swap.
      const arrow = `<span aria-hidden="true" class="muted" style="flex:none;height:20px;display:grid;place-items:center">${icon('arrow-down', { size: 18 })}</span>`
      // ACCOUNTANT is retired (#1519): only an ADMIN transfers, always from their own account.
      const from = card('Ви · Адміністратор 1', 'надсилає', true)
      return `<div class="field"><label>Напрямок переказу</label><div class="col" style="gap:4px;align-items:stretch">${from}${arrow}${card('Адміністратор 2', 'отримує')}</div></div>`
    }
    case 'DIVIDEND':
      return (
        pick('pt', 'Отримувач (партнер)', c.partner ?? 'Адміністратор 2', { loading: L }) +
        infoCard(
          'landmark',
          `Баланс рахунку компанії: <b class="num">18 420,00 USDT</b>. Сума не може його перевищувати.`,
        )
      )
    case 'SALARY': {
      const part = (m, a, how) =>
        `<div class="row" style="justify-content:space-between;gap:12px;min-height:44px;padding:0 14px;border-top:1px solid var(--separator)"><span class="t-foot">${m} · <span class="muted">${how}</span></span><span class="num t-foot" style="font-weight:600">${a}</span></div>`
      return `${pick('em', 'Співробітник', c.employee ?? 'Розробник 4', { loading: L })}${pick('mo', 'Місяць', 'Листопад 2026', { lead: `<span class="muted">${icon('calendar', { size: 18 })}</span>` })}
      <div class="group" style="margin:0"><div class="row" style="min-height:40px;padding:0 14px"><span class="t-over">Уже внесено за листопад</span></div>${part('05.11', '1 000,00 USD', 'Внесено вручну')}${part('10.11', '650,00 USD', 'Внесено автоматично')}</div>
      ${infoCard('info', 'Чек для зарплати додається під час виплати.')}`
    }
    default:
      return ''
  }
}

const URL_ATTRS =
  'type="url" inputmode="url" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done"'
const usdtLink = (value) =>
  field({
    id: 'rl',
    label: 'Посилання на транзакцію в блокчейн-експлорері',
    value,
    ph: 'https://tronscan.org/#/transaction/…',
    hint: 'Чек для USDT — лише посилання на транзакцію',
    lead: `<span class="muted">${icon('link', { size: 18 })}</span>`,
    attrs: URL_ATTRS,
  })

/** Receipt first. SALARY has none (it is attached at pay time); USDT takes an explorer link only. */
function receiptSection(c) {
  if (c.receiptHtml) return c.receiptHtml(c.w)
  if (c.kind === 'SALARY') return ''
  if (c.cur === 'USDT' && c.receipt === 'usdt-link')
    return usdtLink('https://tronscan.org/#/transaction/7f3a…c21e')
  const card = receiptCard(c.receipt ?? 'empty', { narrow: c.w < 360, cur: c.cur })
    .replaceAll('10 МБ', '10\u00a0МБ')
    .replaceAll('до 10', 'до\u00a010') // «до» binds to its value (foundation §12.0)
    .replaceAll('220 КБ', '220\u00a0КБ')
  // foundation v2 draws the narrow «62%» status itself. r8 follow-up: the empty tile's hint wraps inside the
  // 16 px gutters, two lines at most, and the tile grows with it (checked at 320).
  // R4-10 (foundation R5-31): a file name wraps to its second line before it ellipsizes. The foundation's
  // fileName() is one nowrap line, so the screen swaps it for a two-line clamp with the same name.
  const named = card.includes('data-file')
    ? card.replace(
        cutBlock(card, '<div class="t-sub" data-file'),
        '<div class="t-sub clamp2" title="receipt-office-nov.jpg" style="font-weight:600;overflow-wrap:anywhere">receipt-office-nov.jpg</div>',
      )
    : card
  if (card.includes('data-file') && !named.includes('clamp2" title="receipt-office-nov.jpg"'))
    throw new Error('receipt name: fileName block not replaced')
  return (c.receipt ?? 'empty') === 'empty'
    ? must(
        must(
          card,
          'gap:12px;height:68px;padding:0 12px;',
          'gap:12px;min-height:68px;padding:10px 12px;',
        ),
        '<span class="grow col" style="gap:2px"><span class="t-sub" style="font-weight:600">Додати чек</span><span class="t-foot muted">',
        '<span class="grow col" style="gap:2px;min-width:0"><span class="t-sub" style="font-weight:600">Додати чек</span><span class="t-foot muted clamp2" style="overflow-wrap:anywhere">',
      )
    : named
}

/** Optional fields, collapsed into one line that states what will be saved. */
function defaults(c) {
  // Collapsed: the line wraps only between items (each item is nowrap); «змінити» is its own 44 × 44 target.
  // D-1 (r8 follow-up): a restored form keeps its resolved date; when it is not today the row names the date.
  const items = [
    c.date ?? 'Сьогодні',
    c.note ? `«${c.note}»` : 'без опису',
    ...(c.kind === 'EXPENSE' && c.companyFunded ? ['Рахунок компанії'] : []),
  ]
  const line = items
    .map(
      (x, i) =>
        `<span style="${x.startsWith('«') ? 'max-width:100%;min-width:0;text-align:center;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;text-overflow:ellipsis' : 'white-space:nowrap'}">${x}${i < items.length - 1 ? ' ·' : ''}</span>`,
    )
    .join(' ')
  if (!c.expanded)
    return `<div class="row" style="justify-content:center;column-gap:6px;row-gap:0;min-height:44px;font-size:15px;flex-wrap:wrap;align-items:center"><span class="muted" style="display:grid">${icon('calendar', { size: 16 })}</span>${line}<button type="button" aria-expanded="false" aria-controls="opt" style="appearance:none;border:0;background:none;font:inherit;min-width:44px;min-height:44px;padding:0 4px;color:var(--primary);font-weight:600">змінити</button></div>`
  const date = field({
    id: 'dt',
    label: 'Дата',
    value: c.dateError ? '14 листопада 2026' : (c.date ?? 'Сьогодні, 11 листопада'),
    state: c.dateError ? 'error focus' : '',
    // Today's catalog: api-error.FINANCE_TX_DATE_IN_FUTURE (the foundation's «Жовтень уже закрито» is invented).
    err: c.dateError ? 'Для виконаної операції дата не може бути в майбутньому' : '',
    lead: `<span class="muted">${icon('calendar', { size: 18 })}</span>`,
  })
  const funding =
    c.kind === 'EXPENSE'
      ? `<div class="field"><label>Джерело коштів</label>${c.w < 360 ? wrapSeg(segmented(['Звичайна витрата', 'Рахунок компанії'], c.companyFunded ? 1 : 0)) : segmented(['Звичайна витрата', 'Рахунок компанії'], c.companyFunded ? 1 : 0)}${c.companyFunded ? '<div class="hint">Списується з рахунку компанії (USDT) <span style="white-space:nowrap">· баланс 18 420,00 USDT</span></div>' : ''}</div>`
      : ''
  const note = multiline(
    field({
      id: 'n',
      label: 'Опис',
      value: c.note ?? '',
      ph: 'Необов’язково',
      tag: 'div',
    }),
    'n',
  )
  return `<div id="opt" class="col" style="gap:16px">${date}${funding}${note}</div>`
}

/**
 * Admin edit's own fields after «Що зміниться»: today's TxDateField (+ «Причина зміни дати» once the
 * day changes) and Примітки. c.dateMove: 'near' (7 Nov, reason optional) | 'far' (2 Oct, past the
 * 31-day window) | 'far-error' (the server's FINANCE_TX_DATE_EDIT_REASON_REQUIRED, field focused).
 */
function adminEditFields(c) {
  const moved = c.dateMove ?? ''
  const date = field({
    id: 'ed',
    label: 'Дата транзакції',
    value: moved === 'near' ? '7 листопада 2026' : moved ? '2 жовтня 2026' : '11 листопада 2026',
    lead: `<span class="muted">${icon('calendar', { size: 18 })}</span>`,
  })
  // R4-12: past the 31-day window the reason is required (label, `aria-required`, hint) and validated on
  // blur and on submit, client-side; nearer moves keep it optional. The server code stays the backstop.
  const far = moved === 'far' || moved === 'far-error'
  const reason = moved
    ? field({
        id: 'er',
        label: far ? 'Причина зміни дати (обов’язково)' : 'Причина зміни дати (необов’язково)',
        value: '',
        hint:
          far && moved !== 'far-error' ? 'Дату змінено більш ніж на 31 день. Вкажіть причину.' : '',
        state: moved === 'far-error' ? 'error focus' : moved === 'far' ? 'focus' : '',
        err: moved === 'far-error' ? 'Вкажіть причину зміни дати' : '',
        attrs: far ? 'aria-required="true"' : '',
      })
    : ''
  const notes = multiline(
    field({
      id: 'en',
      label: 'Примітки',
      value: c.note ?? '',
      ph: 'Додаткова інформація…',
    }),
    'en',
  )
  return `<div class="col" style="gap:16px">${date}${reason}${notes}</div>`
}

const lockedNote = (t = 'Надіслано 11 листопада о 14:32 · змінити не можна') =>
  `<div class="t-foot row num" style="gap:6px;justify-content:center;color:var(--fg)">${icon('lock', { size: 14 })}<span style="text-align:center">${t
    .split(' · ')
    .map((p) => `<span style="white-space:nowrap">${p}</span>`)
    .join(' · ')}</span></div>`

/** The sign the list row uses: − for money out, + for incomes, none for a transfer between admins. */
export const signOf = (kind) =>
  kind.endsWith('INCOME') ? '+' : kind === 'ADMIN_TRANSFER' ? '' : '−'

/**
 * A sent (locked) draft is a record, not a disabled form (M12): the values exactly as sent, at full
 * contrast, with an absolute date; no inputs, no chevrons, no «змінити».
 */
function record(c) {
  const file = `<span class="row" style="gap:8px">${thumb(28)}<span>receipt-office-nov.jpg</span></span>`
  const rows =
    c.recordRows ??
    (c.adminEdit
      ? [
          ['Дата', '11 листопада 2026'],
          ['Примітки', 'Без приміток'],
          ['Чек', file],
        ]
      : [
          ['Категорія', 'Оплата послуги'],
          ['Дата', '11 листопада 2026'],
          ['Опис', 'Без опису'],
          ['Чек', file],
        ])
  const sub = c.subtitle ?? KIND[c.kind]
  const head = `<div style="padding:6px 0 0;text-align:center"><div class="num" style="font-size:40px;line-height:48px;font-weight:700;letter-spacing:-0.03em;color:var(--fg);white-space:nowrap">${signOf(c.kind)}${c.amount} ${c.cur}</div><div class="t-foot num" style="margin-top:4px;color:var(--fg)">${sub}</div></div>`
  return `${head}${readOnlyList(rows)}`
}

/** The form body: alert, receipt, amount (+ currency + kind), kind fields, optional fields. */
export function formBody(c) {
  if (c.readOnly) {
    // permission-limited: nothing is editable, so nothing looks like a control.
    const head = `<div style="padding:10px 0 4px;text-align:center"><div class="num" style="font-size:40px;line-height:48px;font-weight:700;letter-spacing:-0.03em;color:var(--fg)">${c.amount} ${c.cur}</div><div class="t-foot" style="margin-top:4px;color:var(--fg)">${c.readOnly.sub}</div></div>`
    return `<div class="col" style="gap:14px;padding:${c.pad}">${c.banner ?? ''}${head}${readOnlyList(c.readOnly.rows)}</div>`
  }
  if (c.locked)
    return `<div ${c.scroll ? 'data-scrolled ' : ''}class="col" style="gap:14px;padding:${c.pad};transform:translateY(-${c.scroll ?? 0}px)">${c.banner ?? ''}${c.alert ?? ''}${lockedNote(c.lockedText)}${record(c)}${c.extra ?? ''}</div>`
  const sub = c.subtitle
    ? `<div class="t-foot muted num" style="text-align:center;margin-bottom:-4px">${c.subtitle}</div>`
    : ''
  // Admin edit = today's AdminEditTransactionDialog field set: no project, no receiver, no kind.
  const kindFields = c.adminEdit ? (c.kind === 'EXPENSE' ? categoryField(c) : '') : kindBlock(c)
  // Admin edit keeps today's receipt field only for ADMIN_INCOME, SENIOR_INCOME and EXPENSE.
  const receipt =
    c.adminEdit && !['ADMIN_INCOME', 'SENIOR_INCOME', 'EXPENSE'].includes(c.kind)
      ? ''
      : receiptSection(c)
  const parts = [
    sub,
    c.banner ?? '',
    c.alert ?? '',
    c.kind === 'SALARY' ? kindBlock(c) : c.hideReceipt ? '' : receipt,
    c.hideAmount ? '' : amountSection(c),
    c.kind === 'SALARY' ? '' : (c.kindFields ?? kindFields),
    c.extra ?? '',
    c.adminEdit ? adminEditFields(c) : c.hideDefaults ? '' : defaults(c),
    c.after ?? '',
  ].join('')
  return `<div ${c.scroll ? 'data-scrolled ' : ''}class="col" style="gap:14px;padding:${c.pad};transform:translateY(-${c.scroll ?? 0}px)">${parts}</div>`
}

// ---------------------------------------------------------------- footers
const spinner = `<span style="display:grid;animation:none">${icon('loader-circle', { size: 16 })}</span>`
export const FOOT = {
  save: (fine, label = 'Зберегти') =>
    `<span class="btn primary" role="button" style="width:100%">${label}${fine ? kbd('⌘↵', true) : ''}</span>`,
  inflight: (label = 'Зберігаємо…') =>
    `<span class="btn primary" role="button" aria-disabled="true" aria-describedby="if-st" style="width:100%">${spinner}${label}</span><span id="if-st" role="status" style="${SR}">Зберігаємо</span>`,
  // R4-01: the foundation signs the amount (8.2); the screen passes nothing, so it is signed once.
  armed: () => armedBtn({ cur: 'USD' }),
  retry: () => primaryBtn('Повторити збереження', 'rotate-cw') + discardBtn,
  resubmit: () => primaryBtn('Надіслати ще раз', 'send') + discardBtn,
  plain: (label) => primaryBtn(label),
}

// ---------------------------------------------------------------- containers
const panelWidth = (w) => (w >= 1440 ? 480 : w >= 1024 ? 420 : 400)

/** Phone: ResponsiveSheet at full height over the role's Фінанси tab. */
export function phoneSheet(c) {
  const { w, h } = c
  const kbdH = c.keyboard ? DECIMAL_H : 0
  // Foundation v2 keeps the text lead at every width (change request 8.1 not adopted). r8 follow-up: the title
  // never truncates; it wraps to two lines at most (`.sheethead` grows), see `narrow` below.
  const lead = `<span style="font-size:17px">${c.lead ?? 'Скасувати'}</span>`
  // R5-08: below 640 every picker trigger opens the foundation picker SHEET (a dialog), so it announces
  // `dialog`; from 640 the same triggers open a listbox popover and keep `listbox`.
  const body = formBody({ ...c, pad: c.pad ?? '4px 16px 160px' }).replaceAll(
    'aria-haspopup="listbox"',
    'aria-haspopup="dialog"',
  )
  const bar = c.footer ? submitBar({ w, kbdH, inner: c.footer }) : ''
  const narrow = `<style>.sheethead{--side:${w < 360 ? 96 : 104}px;height:auto;min-height:52px;padding-block:4px}.sheethead .t{white-space:normal;overflow-wrap:break-word;line-height:22px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;text-overflow:clip}</style>`
  const overlay = `${narrow}${sheet({ w, h, top: c.top ?? safeTop(w) + 10, title: c.title, lead, trail: c.trail ?? '', body, footer: bar, scroll: 'data-form-body' })}${c.keyboard ? decimalPad() : ''}${c.over ?? ''}`
  return tabScreen({
    w,
    h,
    role: c.role,
    active: '/finance',
    title: 'Фінанси',
    body: editedRow(c, c.listBody ?? financeBody(c.role)),
    overlay,
    showFab: false,
  })
}

/** Tablet / desktop: the same body in a right side panel. Modal below 1440, non-modal at ≥ 1440. */
export function widePanel(c) {
  const { w, h } = c
  const pw = panelWidth(w)
  const fine = w >= 1024
  const modal = w < 1440
  // ≥ 1440 is non-modal: no scrim, and the list reflows beside the panel instead of sitting under it.
  // ≥ 1440 is non-modal: no scrim; the panel sits in the shell's flex row (foundation `panel` / `panelW`), so
  // the foundation table reflows itself («Проєкт» rides in «Опис» as muted text below 1032 px of main).
  const scrim = modal
    ? '<div style="position:absolute;inset:0;background:var(--scrim);z-index:60"></div>'
    : ''
  const place = modal
    ? 'position:absolute;top:0;right:0;bottom:0;z-index:70;box-shadow:-24px 0 60px oklch(0 0 0 / 0.5);'
    : 'position:relative;flex:none;'
  const aside = `${scrim}<aside role="dialog" ${modal ? 'aria-modal="true" ' : ''}aria-labelledby="tp-t" style="${place}width:${pw}px;background:var(--popover);border-left:1px solid oklch(0.28 0.006 85);display:flex;flex-direction:column">
  <div class="row" style="height:60px;flex:none;padding:0 8px;border-bottom:1px solid var(--border)"><button type="button" class="btn ghost" style="height:44px;font-size:16px;font-weight:400;padding:0 12px">${c.lead ?? 'Скасувати'}${fine ? ` ${kbd('Esc')}` : ''}</button><div id="tp-t" class="grow t-head" style="padding:0 12px;overflow-wrap:anywhere">${c.title}</div></div>
  <div class="grow" style="min-height:0;overflow:hidden">${formBody({ ...c, w: pw, pad: '12px 24px 24px' }).replace('Камера, фото або файл', fine ? 'Перетягніть файл сюди або оберіть' : 'Камера, фото або файл')}</div>
  ${c.footer ? `<div style="padding:12px 24px 20px;border-top:1px solid var(--border)">${typeof c.footer === 'function' ? c.footer(fine) : c.footer}</div>` : ''}</aside>`
  const html =
    w >= 1024
      ? desktop({
          w,
          h,
          role: c.role,
          rows: deskRows(c),
          ...(wideRole(c.role) ? { count: txCount(deskRows(c).length) } : {}),
          content: c.content ?? '',
          ...(modal
            ? { overlay: aside + (c.over ?? '') }
            : { panel: aside, panelW: pw, overlay: c.over ?? '' }),
        })
      : tablet({
          w,
          h,
          role: c.role,
          overlay: aside + (c.over ?? ''),
          list: c.list ?? roleList(c.role),
        })
  return shellFixtures(c, html)
}

/**
 * Fixture pass over the foundation shells: no personal name (the profile card becomes a role label) and a
 * no-break space between a number and its unit in the background panes too (R3-04).
 */
export const anon = (html) =>
  html
    .replaceAll('Віктор Кравець', 'Адміністратор 1')
    .replace(/>ВК</g, '>А1<')
    .replace(/(\d) ([МК]Б)/g, '$1\u00a0$2')

const wideRole = (role) => role !== 'ADMIN'
/** Tablet list for a role that sees only its own rows (the foundation tablet list is the ADMIN one). */
const roleList = (role) =>
  wideRole(role)
    ? `<section aria-label="Транзакції" class="col" style="width:360px;flex:none;border-right:1px solid var(--border)"><div class="row" style="height:56px;padding:0 8px 0 16px"><div class="grow t-title">Фінанси</div></div><div style="flex:1;min-height:0;overflow:hidden">${financeBody(role)}</div></section>`
    : ''
/**
 * M13 fixtures on the foundation shells: the profile card names the viewer's role; SENIOR and DROP see
 * only income rows; behind an edit the highlighted row is the edited income, behind a create none is.
 */
// M30: on the phone and tablet list the edited income is the 11:05 row, as in the closed-edit frames.
const editedRow = (c, html) => {
  if (!c.edit || wideRole(c.role)) return html
  const x = {
    ...TXNS[1],
    s: 'Дохід · Проєкт «Альфа»',
    a: c.rowAmount ?? '+1 200,00 USD',
    att: true,
  }
  return html
    .replace(txnRow(TXNS[1]), txnRow(x))
    .replace(txnRow(TXNS[1], { menu: true }), txnRow(x, { menu: true }))
}
/**
 * Desktop table rows (foundation `rows`; the first row is the selected one): SENIOR and DROP see income rows
 * only; behind an edit the edited income leads and is selected; behind a create no row is selected.
 */
function deskRows(c) {
  const base = wideRole(c.role) ? ROWS.filter((r) => r[2] === 'Дохід') : ROWS
  if (!c.edit) return base
  const edited = [
    '11.11',
    'Оплата від клієнта',
    'Дохід',
    'Альфа',
    true,
    c.rowAmount ?? '+1 200,00 USD',
    true,
  ]
  return [edited, ...base.filter((r) => r !== ROWS[1])]
}
/** uk plural of «транзакція» (foundation `plural-transactions.1`: one / few / many). */
const txCount = (n) => {
  const t =
    n % 10 === 1 && n % 100 !== 11
      ? 'транзакція'
      : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)
        ? 'транзакції'
        : 'транзакцій'
  return `${n} ${t}`
}
/**
 * R4-07: the foundation `whoOf` has no SENIOR / DROP identity and falls back to the ADMIN user, and its role
 * labels for them are English. Screen-level fixture: the signed-in identity is the viewer's own role.
 */
const WHO = { SENIOR: ['Сеньйор 1', 'С1', 'Сеньйор'], DROP: ['Дроп 1', 'Д1', 'Дроп'] }
const identity = (role, html) => {
  const who = WHO[role]
  if (!who) return html
  const [name, ini, label] = who
  if (!html.includes('Віктор Кравець')) throw new Error('identity: shell user not found')
  return html
    .replaceAll('Віктор Кравець', name)
    .replace(/>ВК</g, `>${ini}<`)
    .replace(role === 'SENIOR' ? /\bSenior\b/g : /\bDrop\b/g, label)
}
function shellFixtures(c, html) {
  const out = editedRow(c, identity(c.role, html))
  if (c.edit || c.w < 1024) return out
  return must(out, '<tr aria-selected="true" style="background:var(--raised)">', '<tr>')
}

/** One state, drawn for any width: phone sheet below 640, side panel above. */
export function txSheet(c) {
  const footer =
    typeof c.footer === 'function' ? c.footer(c.w >= 1024) : (c.footer ?? FOOT.save(c.w >= 1024))
  return c.w < 640 ? phoneSheet({ ...c, footer }) : widePanel({ ...c, footer })
}

export { page, icon, field, segmented, sheet, closeBtn, safeTop, safeBottom, tabScreen }
export {
  financeBody,
  txnRow,
  TXNS,
  searchField,
  chips,
  txnList,
  desktop,
  tablet,
  ROWS,
  txnPane,
  txnGroups,
}
export { moneyPill, pinnedRows, DRAFT, errAlert, discardBtn, primaryBtn, thumb, ring, kbd, sk, SR }
export { infoCard, pick, chev, MF, checkDialog, checkDialogTablet }
