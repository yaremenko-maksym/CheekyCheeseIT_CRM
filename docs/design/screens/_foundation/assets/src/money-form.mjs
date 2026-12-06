// The canonical mobile money form (council R1, item A): one shape for quick-add, the pushed page,
// keyboard-open, edit and the failure frames. Chrome: «Скасувати» top-left, title centred, the
// primary in a bottom bar above the keyboard / home indicator. Never a top-right «Готово».
// The primary is always enabled (except while its own request is in flight): a tap validates,
// focuses the first invalid field and shows inline errors. Sample data is invented.
import {
  fileName,
  icon,
  phone,
  safeBottom,
  systemBar,
  segmented,
  currencyPill,
  field,
} from './base.mjs'
import { GUIDES } from './base.mjs'
import { tabScreen, financeBody, topBar, txnRow, TABBAR_H, FLOAT_RIGHT } from './mobile.mjs'
import { sheet, safeTop, closeBtn, quickAddRows, SCROLL_END } from './mobile-overlays.mjs'

export const AMOUNT = '1 250,50'
// A signed amount in running text never breaks across lines.
export const NB = (s) => s.replace(' ', '\u00a0')

export const thumb = (s = 44) =>
  `<div style="position:relative;width:${s}px;height:${s}px;flex:none;border-radius:10px;background:linear-gradient(160deg,oklch(0.86 0 0),oklch(0.7 0 0));outline:1px solid oklch(1 0 0 / 0.1);outline-offset:-1px;overflow:hidden"><div style="position:absolute;inset:7px 9px;display:grid;gap:4px">${'<i style="height:3px;background:oklch(0.45 0 0);border-radius:2px"></i>'.repeat(4)}</div></div>`

export function ring(pct, size = 28) {
  const c = 2 * Math.PI * 15
  return `<svg width="${size}" height="${size}" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" fill="none" stroke="oklch(1 0 0 / 0.25)" stroke-width="3"/><circle cx="18" cy="18" r="15" fill="none" stroke="var(--primary)" stroke-width="3" stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${(c * (1 - pct / 100)).toFixed(1)}" transform="rotate(-90 18 18)"/></svg>`
}

// The receipt is mandatory: exactly one of a file or a link. Effective currency USDT: an explorer link only.
const URL_ATTRS =
  'type="url" inputmode="url" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done"'
const receiptModes = (on) =>
  `<div role="group" aria-label="Чек" style="margin-bottom:8px">${segmented(['Файл', 'Посилання'], on)}</div>`
const USDT_ERR = 'Для USDT лише посилання з експлорера'
// R12-03: one USDT link field: its label and the one helper inside the 60 px slot in every state, a red border and
// the error under the slot when the value is wrong, so the slot never changes anatomy.
const usdtSlot = ({ value = '', err = '' } = {}) =>
  `<div class="col"><div class="row" role="group" aria-label="Чек" style="gap:8px;height:${RECEIPT_H}px;padding:0 12px;border-radius:14px;background:var(--surface);border:1px solid ${err ? 'var(--destructive)' : 'var(--input-border)'}"><span class="muted" style="flex:none">${icon('link', { size: 18 })}</span><label class="col grow" style="gap:0;min-width:0"><span class="t-cap muted">Посилання на транзакцію, лише для USDT</span>${value ? `<input class="t-sub" ${URL_ATTRS} value="${value}" aria-invalid="${err ? 'true' : 'false'}" aria-describedby="rf-e" style="border:0;background:none;color:var(--fg);padding:0;width:100%;font:inherit;font-size:16px;outline:none;height:44px;margin:-11px 0 -12px">` : '<span class="t-sub ph" style="color:var(--placeholder)">Вставте посилання з tronscan.org</span>'}</label></div>${err ? `<div class="hint err" id="rf-e" style="margin-top:6px">${icon('circle-alert', { size: 15 })}<span>${err}</span></div>` : ''}</div>`

/**
 * Receipt tile. Empty: «Файл» / «Посилання» (44 px segmented) over the picker or the link field.
 * A file in place replaces the switch (remove it to switch). USDT: the link field only, no file mode.
 * «Замінити» and «✕ Видалити чек» are both 44 px. A currency switch to USDT with a file (uploading or
 * done) keeps the file card with the USDT error and two exits; nothing is deleted silently.
 */
export function receiptCard(state = 'uploading', { narrow = false, cur = 'USD' } = {}) {
  const usdt = cur === 'USDT'
  // R10-02 / R10-21 (r10): USDT empty is the same 60 px row as a link, its label and helper INSIDE the slot, so a
  // currency switch never changes the slot's height and the sheet never moves; the placeholder is short and whole.
  if (usdt && state === 'empty') return usdtSlot()
  if (usdt && (state === 'uploading' || state === 'done'))
    return `<div role="group" aria-label="Чек" aria-describedby="rf-e" class="col" style="gap:10px;padding:6px 10px 12px;border-radius:14px;background:var(--card);border:1.5px solid var(--destructive)">
    <div class="row" style="gap:10px">${thumb()}<div class="grow col" style="gap:2px;min-width:0">${fileName('receipt-office-nov.jpg')}<div class="t-foot muted num">Файл · 220 КБ</div></div></div>
    <div class="hint err" id="rf-e">${icon('circle-alert', { size: 15 })}<span>${USDT_ERR}</span></div>
    <div class="row" style="gap:8px;flex-wrap:wrap"><button type="button" class="btn secondary" style="flex:1 1 auto">${icon('link', { size: 18 })}Замінити посиланням</button><button type="button" class="btn ghost" style="color:var(--destructive)">${icon('trash-2', { size: 18 })}Видалити чек</button></div></div>`
  // The upload failed: the card stays with its error and two exits. An armed draft becomes `failed`.
  if (state === 'failed')
    return `<div role="group" aria-label="Чек" aria-describedby="rf-f" class="col" style="gap:10px;padding:6px 10px 12px;border-radius:14px;background:var(--card);border:1.5px solid var(--destructive)">
    <div class="row" style="gap:10px">${thumb()}<div class="grow col" style="gap:2px;min-width:0">${fileName('receipt-office-nov.jpg')}<div class="t-foot muted num">Не завантажено · 220 КБ</div></div></div>
    <div class="hint err" id="rf-f">${icon('circle-alert', { size: 15 })}<span>Чек не завантажився: з’єднання перервалося</span></div>
    <div class="row" style="gap:8px;flex-wrap:wrap"><button type="button" class="btn secondary" style="flex:1 1 auto">${icon('rotate-cw', { size: 18 })}Повторити</button><button type="button" class="btn secondary" style="flex:1 1 auto">${icon('refresh-cw', { size: 18 })}Замінити</button></div></div>`
  // r10 (R9-12 + owner proximity): every normal receipt state is ONE 60 px row, so the slot never changes height:
  // empty = the picker row with «Посилання» as its trailing switch; link = the URL as an inline field with «Файл».
  if (state === 'empty')
    return `<div class="row" role="group" aria-label="Чек" style="gap:12px;height:${RECEIPT_H}px;padding:0 4px 0 8px;border-radius:14px;border:1.5px dashed var(--input-border)"><button type="button" class="row grow" style="appearance:none;border:0;background:none;font:inherit;color:inherit;gap:12px;text-align:left;min-width:0;height:100%;padding:0"><span style="width:44px;height:44px;flex:none;border-radius:12px;background:var(--surface);display:grid;place-items:center">${icon('camera', { size: 20 })}</span><span class="col" style="gap:2px;min-width:0"><span class="t-sub" style="font-weight:600">Додати чек</span><span class="t-foot muted">Камера, фото або файл</span></span></button><button type="button" class="btn ghost sm" style="color:var(--primary);flex:none">Посилання</button></div>`
  if (state === 'link')
    return `<div class="row" role="group" aria-label="Чек" style="gap:8px;height:${RECEIPT_H}px;padding:0 4px 0 12px;border-radius:14px;background:var(--surface);border:1px solid var(--input-border)"><span class="muted" style="flex:none">${icon('link', { size: 18 })}</span><label class="col grow" style="gap:0;min-width:0"><span class="t-cap muted">Посилання на чек</span><span class="t-sub" style="overflow-wrap:anywhere">docs.example.com/<wbr>receipts/<wbr>office-nov.pdf</span></label><button type="button" class="btn ghost sm" style="color:var(--primary);flex:none">Файл</button></div>`
  if (state === 'usdt-error')
    return usdtSlot({ value: 'https://drive.example.com/usdt-receipt.png', err: USDT_ERR })
  const up = state === 'uploading'
  const over = up
    ? `<div role="progressbar" aria-label="Завантаження чека" aria-valuemin="0" aria-valuemax="100" aria-valuenow="62" style="position:absolute;inset:0;background:var(--scrim);display:grid;place-items:center">${ring(62)}</div>`
    : ''
  // «Чек додано» only at 100%; while uploading the title is the file name and the status line the phase.
  // The percent is aria-hidden: the ring is the progressbar.
  const title = up ? 'receipt-office-nov.jpg' : 'Чек додано'
  const status = up ? (narrow ? '62%' : 'Завантаження · 62%') : '220 КБ'
  const replace = narrow
    ? `<button type="button" class="iconbtn" aria-label="Замінити чек">${icon('refresh-cw', { size: 18 })}</button>`
    : '<button type="button" class="btn sm secondary">Замінити</button>'
  return `<div class="row" style="gap:6px;height:${RECEIPT_H}px;box-sizing:border-box;padding:0 4px 0 8px;border-radius:14px;background:var(--card);border:1px solid var(--border)">
    <div style="position:relative;width:44px;height:44px;flex:none">${thumb()}${over}</div>
    <div class="grow col" style="gap:2px;min-width:0;margin-left:4px">${up ? fileName(title) : `<div class="t-sub trunc" style="font-weight:600">${title}</div>`}<div class="t-foot muted num" aria-hidden="${up}">${status}</div></div>
    ${replace}<button type="button" class="iconbtn" aria-label="Видалити чек" style="color:var(--muted-fg)">${icon('x', { size: 18 })}</button></div>`
}

// r10 (owner 2026-11-29: the phone money form is "unclear: the law of proximity is not respected"). The form is
// four groups in the order the decision is made, each group tight inside (8 px) and separated from the next by
// 24 px, at least twice the gap inside (foundation §4 proximity rule; geometry.mjs `proximity` asserts it):
//   1 Вид      Витрата / Дохід / Переказ, first: it decides what the rest means
//   2 Сума     the amount and its currency as ONE unit («1 250,50 USD ▾»), the currency trigger on the number's
//              baseline; centred on the phone sheet only (owner A1 #3), left-aligned in the page / panel
//   3 Чек      a fixed-height slot (RECEIPT_H) for every normal state (R9-12), so switching Файл / Посилання or an
//              upload finishing never moves the groups below
//   4 Деталі   Дата, Проєкт, Опис as labelled rows on the detail key track, each one tappable to change
// and then the «Зберегти» bar, directly under the content (no void).
export const RECEIPT_H = 60
const fgroup = (label, html, extra = '') =>
  `<section data-fgroup aria-label="${label}" class="col" style="gap:8px${extra}">${html}</section>`
export function kindGroup() {
  return fgroup(
    'Вид',
    `<div role="radiogroup" aria-label="Вид">${segmented(['Витрата', 'Дохід', 'Переказ'], 0).replace('role="radiogroup"', 'role="presentation"')}</div>`,
  )
}
export function amountBlock({
  focus = false,
  amount = AMOUNT,
  cur = 'USD',
  align = 'center',
} = {}) {
  // The amount never truncates (OD-7): it steps down 44 → 34 px when it would not fit (long UAH sums at 320).
  const fs = amount.length > 9 ? 34 : 44
  const centre = align === 'center'
  // R10-02: the currency trigger is sized to the longest code («USDT ▾»), so the amount unit keeps one width and
  // the number one x when the currency changes.
  const curBtn = `<button type="button" aria-haspopup="dialog" aria-label="Валюта: ${cur}" class="row" style="appearance:none;border:0;background:none;font:inherit;color:var(--fg);gap:2px;height:44px;width:92px;justify-content:flex-start;padding:0 4px;font-size:22px;font-weight:600;flex:none">${cur}${icon('chevron-down', { size: 18 })}</button>`
  return fgroup(
    'Сума',
    `<label class="t-foot muted" for="amt" style="${centre ? 'text-align:center' : ''}">Сума</label>
    <div class="row" style="justify-content:${centre ? 'center' : 'flex-start'};align-items:baseline;gap:6px;min-width:0"><div id="amt" class="num" style="font-size:${fs}px;line-height:52px;font-weight:700;letter-spacing:-0.03em;white-space:nowrap">${focus ? '1 250,5<span class="caret" style="height:40px"></span>' : amount}</div>${curBtn}</div>`,
  )
}
/** Group 4, collapsed: the three detail rows as a <dl> on the key track, each a 48 px button that opens its field. */
// R11-04: Дата and Проєкт open their picker sheet directly from the row; Опис swaps in place to a 48 px input in the
// same value column and takes focus (`edit`), and returns to a row on blur.
export function detailsRows({ project = '', note = '', edit = false, narrow = false } = {}) {
  // R12-08: under 360 the date row reads «Сьогодні» alone (one line in its 48 px row); the full date is its name.
  const row = (k, v, empty = false, name = '') =>
    `<div role="button"${name ? ` aria-label="${name}"` : ''} data-row class="row" style="display:grid;grid-template-columns:96px minmax(0,1fr) 20px;column-gap:12px;align-items:center;min-height:48px;padding:0 12px 0 16px"><dt class="t-foot muted">${k}</dt><dd class="t-body${empty ? ' muted' : ''}" style="margin:0;min-width:0">${v}</dd><span class="chev" style="color:var(--chevron)">${icon('chevron-right', { size: 18 })}</span></div>`
  return `<div class="t-over">Деталі</div><dl class="group lrow-sep" style="margin:0">${narrow ? row('Дата', 'Сьогодні', false, 'Дата: сьогодні, 11.11.2026') : row('Дата', 'Сьогодні, 11.11.2026')}${row('Проєкт', project || 'Без проєкту', !project)}${edit ? noteEdit(note) : row('Опис', note || 'Не вказано', !note)}</dl>`
}
const noteEdit = (note) =>
  `<div data-row class="row" style="display:grid;grid-template-columns:96px minmax(0,1fr) 20px;column-gap:12px;align-items:center;min-height:48px;padding:4px 12px 4px 16px"><dt class="t-foot muted"><label for="nt">Опис</label></dt><dd style="margin:0;min-width:0;grid-column:2 / 4"><div class="input focus" id="nt" role="textbox" aria-label="Опис" style="height:48px"><span class="grow trunc${note ? '' : ' ph'}">${note ? note + '<span class="caret"></span>' : '<span class="caret"></span>Не вказано'}</span></div></dd></div>`
/** @deprecated r10: the dotted «Сьогодні · без проєкту · змінити» line is replaced by detailsRows(). */
export const defaultsRow = (project = '') => detailsRows({ project })

export function optionalFields({ focus = '', dateError = false, note = '', project = '' } = {}) {
  return [
    field({
      id: 'dt',
      label: 'Дата',
      value: dateError ? '28.10.2026' : '11.11.2026',
      state: dateError ? 'error focus' : '',
      err: dateError ? 'Жовтень закрито. Дата від 1.11' : '',
      suffix: `<button type="button" class="iconbtn muted" aria-label="Відкрити календар">${icon('calendar', { size: 18 })}</button>`,
    }),
    field({
      id: 'p',
      label: 'Проєкт',
      // R4-03: an edit prefills the record's own project; «Без проєкту» only when it has none.
      value: project || 'Без проєкту',
      suffix: `<span class="muted">${icon('chevron-down', { size: 18 })}</span>`,
    }),
    field({
      id: 'n',
      label: 'Опис',
      value: focus === 'note' ? 'Оренда офісу за лис' : note,
      ph: 'Коротко, для себе',
      optional: true, // R9-29: «(необов’язково)» on the label, never only in the placeholder
      state: focus === 'note' ? 'focus' : '',
    }),
  ].join('')
}

/** The canonical body (alert, receipt, amount + currency + type, defaults row or expanded fields). */
export const moneyBody = ({
  amount = AMOUNT,
  cur = 'USD',
  receipt = 'uploading',
  expanded = false,
  focus = '',
  dateError = false,
  alert = '',
  scroll = 0,
  pad = '8px 16px 16px',
  narrow = false,
  locked = false,
  project = '',
  note = '',
  align = 'center',
} = {}) => {
  const details = locked
    ? fgroup('Деталі', `<div class="t-over">Деталі</div>${sentFields()}`)
    : expanded
      ? fgroup(
          'Деталі',
          `<div class="t-over">Деталі</div><div class="col" style="gap:8px">${optionalFields({ focus, dateError, note, project })}</div>`,
        )
      : fgroup('Деталі', detailsRows({ project, note, edit: focus === 'note', narrow }))
  // The receipt slot keeps one height for empty / uploading / done / link (R9-12); a receipt ERROR (failed upload,
  // USDT conflict) is the one state that may grow it, because it is the thing the user must act on next.
  const err =
    receipt === 'failed' || receipt === 'usdt-error' || (cur === 'USDT' && receipt !== 'empty')
  const rc = fgroup(
    'Чек',
    receiptCard(receipt, { narrow, cur }),
    `;${err ? '' : `min-height:${RECEIPT_H}px`}`,
  )
  const fields = `${kindGroup()}${amountBlock({ focus: focus === 'amount', amount, cur, align })}${rc}${details}`
  // data-scrolled: a drawn scroll offset (a transform stands in for scrollTop); measure.mjs reads it.
  // R9-13 (r10): scroll 'auto' = the focused field's bottom sits 16 px above the riding bar, measured after the fonts
  // load (never a hand-typed offset that drifts when the form above changes).
  const auto = scroll === 'auto'
  const AUTO = `<script>document.fonts.ready.then(()=>{const f=document.querySelector('[data-autoscroll]');const i=f&&f.querySelector('.input.focus');const b=document.querySelector('[data-submitbar]');if(!i||!b)return;const d=Math.round(i.getBoundingClientRect().bottom-(b.getBoundingClientRect().top-16));if(d>0){f.style.transform='translateY(-'+d+'px)';f.dataset.scrolled=d}})</script>`
  return `<div class="col" data-form${auto ? ' data-autoscroll' : scroll ? ` data-scrolled="${scroll}"` : ''} style="gap:24px;padding:${pad};${auto ? '' : `transform:translateY(-${scroll}px)`}">${alert}${locked ? lockedFields(fields) : fields}</div>${auto ? AUTO : ''}`
}

/**
 * An unknown draft is read-only from send until it leaves that state: the sent values stay visible and
 * readable, every control is dimmed and aria-disabled (never hidden, never the `inert` attribute, which
 * would hide the values from a screen reader). To change a value the user discards the draft.
 */
const lockedFields = (html) =>
  `<style>.locked .btn,.locked .iconbtn,.locked [role=radiogroup],.locked .pill,.locked [aria-expanded]{opacity:.4}</style><div class="t-foot muted row num" style="gap:6px;justify-content:center">${icon('lock', { size: 14 })}Надіслано о\u00a014:32. Змінити не можна</div><div class="locked col" style="gap:24px">${html
    .replace(/<button type="button"/g, '<button type="button" aria-disabled="true"')
    .replace(/role="(button|radio)"/g, 'role="$1" aria-disabled="true"')}</div>`

/** A locked draft shows everything it sent: the optional fields as read-only text, no «змінити». */
const sentFields = () =>
  `<dl class="group" style="margin:0">${[
    ['Дата', '11.11.2026'],
    ['Проєкт', 'Без проєкту'],
    ['Опис', 'Без опису'],
  ]
    .map(
      ([k, v], i) =>
        `<div class="row" style="justify-content:space-between;gap:12px;min-height:44px;padding:0 14px;${i ? 'border-top:1px solid var(--separator)' : ''}"><dt class="t-foot muted">${k}</dt><dd class="t-body" style="margin:0">${v}</dd></div>`,
    )
    .join('')}</dl>`

/** Bottom submit bar: sits on the keyboard (tracks visualViewport) or above the home indicator. */
export function submitBar({ w = 375, kbdH = 0, inner }) {
  const pad = kbdH ? 8 : safeBottom(w) + 8
  return `<div data-submitbar style="position:absolute;left:0;right:0;bottom:${kbdH}px;z-index:80;padding:8px 16px ${pad}px;background:var(--popover);border-top:1px solid var(--border)">${inner}</div>`
}

export const primaryBtn = (label, ic = '') =>
  `<span class="btn primary" role="button" style="width:100%">${ic ? icon(ic, { size: 18 }) : ''}${label}</span>`

const SR =
  'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap'

/** The receipt percent: a progressbar, never a live region (only arm / disarm / result are announced). */
const progress = (inner, label = 'Завантаження чека') =>
  `<span role="progressbar" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="62" style="display:grid;flex:none">${inner}</span>`

/**
 * Armed save: the payload is frozen and the button names it. aria-disabled (never disabled), so it keeps
 * focus and its name; a tap only explains the wait. Disarm = «Не зберігати автоматично», any field edit,
 * or replacing / removing the receipt.
 */
// OD-7 controls (owner 2026-11-29): the label is one line at 320 in uk and en; the amount is already the form's
// own Сума group, so the button says only what will happen.
export const armedBtn = ({ amount = AMOUNT, cur = 'USD' } = {}) =>
  `<span class="btn" role="button" aria-disabled="true" aria-describedby="arm-st" style="width:100%;min-height:56px;height:auto;padding:8px 14px;flex-direction:column;gap:0;position:relative;overflow:hidden;background:oklch(0.84 0.183 85.3 / 0.12);color:var(--fg);box-shadow:inset 0 0 0 1px oklch(0.84 0.183 85.3 / 0.5)"><i aria-hidden="true" style="position:absolute;left:0;top:0;bottom:0;width:62%;background:oklch(0.84 0.183 85.3 / 0.24)"></i><span class="num" style="position:relative;font-size:15px;line-height:20px;white-space:nowrap">Збережеться автоматично</span>${progress(`<span class="num t-cap" style="position:relative;font-weight:500;color:oklch(0.86 0 0)">чек 62%</span>`)}</span><span id="arm-st" role="status" style="${SR}">Збереження заплановано</span>
  <span class="btn ghost" role="button" style="width:100%;height:44px;margin-top:4px;font-size:15px;font-weight:500;color:var(--muted-fg)">Не зберігати автоматично</span>`

export function decimalPad() {
  const k = (t, alt = '') => `<div class="k ${alt}">${t}</div>`
  return `<div class="kbd" data-h="${DECIMAL_H}" aria-hidden="true">${systemBar('margin:-8px -6px 0')}
  <div class="krow">${k('1')}${k('2')}${k('3')}</div><div class="krow">${k('4')}${k('5')}${k('6')}</div>
  <div class="krow">${k('7')}${k('8')}${k('9')}</div><div class="krow">${k(',', 'alt')}${k('0')}${k(icon('delete', { size: 22 }), 'alt')}</div><div style="height:30px"></div></div>`
}
export const DECIMAL_H = 44 + 4 * 46 + 4 * 8 + 30 + 8

// R6-15: the drawn return key comes from the focused field's `enterkeyhint`: «Далі» (next), «Готово» on the last field
// (done), and the return glyph in a textarea (enter), never «Далі» there.
const RETURN = {
  next: 'Далі',
  done: 'Готово',
  search: 'Пошук',
  enter: icon('corner-down-left', { size: 20 }),
}
export function textKeyboard(hint = 'next') {
  const key = (k) =>
    `<span style="flex:1;height:42px;border-radius:6px;background:oklch(0.36 0 0);display:grid;place-items:center;font-size:20px;color:#fff">${k}</span>`
  const row = (keys) =>
    `<div style="display:flex;gap:5px">${keys.split('').map(key).join('')}</div>`
  const mod = (t, wd = 42) =>
    `<span style="width:${wd}px;height:42px;border-radius:6px;background:oklch(0.28 0 0);display:grid;place-items:center;color:#fff;font-size:15px">${t}</span>`
  return `<div class="kbd" data-h="${TEXT_H}" aria-hidden="true" style="padding:0 3px;gap:11px">${systemBar('margin:0 -3px')}
  ${row('йцукенгшщзх')}${row('фівапролджє')}<div style="display:flex;gap:5px">${mod(icon('arrow-big-up', { size: 20 }))}<div class="grow">${row('ячсмитьбю')}</div>${mod(icon('delete', { size: 20 }))}</div>
  <div style="display:flex;gap:5px">${mod('123', 88)}<span class="grow" style="height:42px;border-radius:6px;background:oklch(0.36 0 0);display:grid;place-items:center;color:#fff;font-size:15px">пробіл</span>${mod(RETURN[hint], 88)}</div><div style="height:34px"></div></div>`
}
// R5-16: six children, five 11 px gaps — the bar sits exactly on the keyboard's top edge, never under it.
export const TEXT_H = 44 + 4 * 42 + 5 * 11 + 34

/**
 * One money form. variant 'sheet' (quick-add / edit, over the Finance tab) or 'page' (pushed screen).
 * keyboard '' | 'decimal' | 'text'; scroll lifts the body when a lower field is focused.
 */
export function moneyForm({
  w = 375,
  h = 812,
  variant = 'sheet',
  title = 'Нова транзакція',
  lead = 'Скасувати',
  amount = AMOUNT,
  cur = 'USD',
  keyboard = '',
  receipt = 'uploading',
  expanded = false,
  focus = '',
  dateError = false,
  alert = '',
  footer = primaryBtn('Зберегти'),
  scroll = 0,
  over = '',
  locked = false,
  project = '',
}) {
  const kbdH = keyboard === 'decimal' ? DECIMAL_H : keyboard === 'text' ? TEXT_H : 0
  const body = moneyBody({
    amount,
    cur,
    receipt,
    expanded,
    focus,
    dateError,
    alert,
    scroll,
    narrow: w < 360,
    locked,
    project,
  })
  const bar = submitBar({ w, kbdH, inner: footer })
  const kbd =
    keyboard === 'decimal'
      ? decimalPad()
      : keyboard === 'text'
        ? textKeyboard(focus === 'note' ? 'done' : 'next')
        : ''
  if (variant === 'page') {
    const inner = `${topBar({ back: true, title, bell: false, search: false })}<div class="content">${body}</div>${bar}${kbd}`
    return phone({ w, h, inner, overlay: over })
  }
  // R7-12: equal side slots (each as wide as «Скасувати» / «Згорнути»), so the title stays centred and ellipsizes
  // between them instead of crowding the leading control. Batch fix (quick-add-txn-armed-320): under 360 the slots
  // are only as wide as their own controls, so «Нова транзакція» fits whole instead of «Нова тра…».
  // r10 (owner: no void before «Зберегти»): without a keyboard the sheet is as tall as its content (capped) and the
  // save bar follows the last group directly; with a keyboard it is full height and the bar rides the keyboard.
  const flowBar = `<div style="flex:none;padding:8px 16px ${safeBottom(w) + 8}px;background:var(--popover);border-top:1px solid var(--border)">${footer}</div>`
  // R11-02: once open, the sheet keeps the top it has with a 60 px receipt slot. A receipt state that grows the
  // slot (file on USDT, invalid link, failed upload) pushes the groups below it into the body scroll instead of
  // lifting the sheet; ANCHOR runs before render and measure look.
  const ANCHOR = `<script>document.fonts.ready.then(()=>document.querySelectorAll('.sheet[data-anchor]').forEach((s)=>{const g=s.querySelector('[data-fgroup][aria-label="Чек"]');const d=g?Math.round(g.getBoundingClientRect().height-${RECEIPT_H}):0;if(d<=0)return;const t=Math.round(s.offsetTop+d);s.style.top=t+'px';s.style.maxHeight='none';s.children[2].style.overflow='hidden auto';s.dataset.anchored=t}))</script>`
  const overlay = `${sheet({
    w,
    h,
    top: kbdH ? safeTop(w) + 10 : null,
    title,
    lead: `<span style="font-size:17px">${lead}</span>`,
    body,
    footer: kbdH ? bar : flowBar,
  })
    .replace(
      '<div class="sheethead">',
      w < 360 ? '<div class="sheethead">' : '<div class="sheethead" style="--side:104px">',
    )
    .replace(
      'class="sheet"',
      kbdH ? 'class="sheet"' : 'class="sheet" data-anchor',
    )}${kbdH ? '' : ANCHOR}${kbd}${over}`
  return tabScreen({
    w,
    h,
    role: 'ADMIN',
    active: '/finance',
    title: 'Фінанси',
    body: financeBody(),
    overlay,
    showFab: false,
  })
}

// ---------- Failure states (spec §4.5b + Master ruling, fix round 2) ----------
export const errAlert = (title, text, tone = 22) =>
  `<div role="alert" style="padding:12px 14px;border-radius:14px;background:oklch(0.2 0.04 ${tone});border:1px solid oklch(0.38 0.09 ${tone})"><div class="row" style="gap:10px;align-items:flex-start"><span style="color:${tone === 22 ? 'var(--destructive)' : 'var(--warning)'};margin-top:1px">${icon(tone === 22 ? 'circle-alert' : 'circle-help', { size: 18 })}</span><div class="grow"><div style="font-size:15px;font-weight:600">${title}</div><div class="t-foot" style="margin-top:2px;color:oklch(0.88 0.02 ${tone})">${text}</div></div></div></div>`

/**
 * A failed or unknown draft is put away, never lost: the leading control reads «Згорнути» (a drag down
 * and a scrim tap do the same) and keeps the draft. Discard is its own 44 px control under the primary.
 */
export const discardBtn = `<button type="button" class="btn ghost" style="width:100%;height:44px;margin-top:4px;font-size:15px;font-weight:500;color:var(--destructive)">${icon('trash-2', { size: 18 })}Видалити чернетку</button>`
const draftForm = (opts) => moneyForm({ lead: 'Згорнути', ...opts })

/** 422: the values are wrong, not the network — inline error on the field, focus moved there, no retry button. */
export const failure422 = (w, h) =>
  draftForm({
    w,
    h,
    receipt: 'done',
    expanded: true,
    dateError: true,
    focus: 'date',
    footer: primaryBtn('Зберегти') + discardBtn,
  })

/** Definite failure that is not about a field (offline before send, app 500/503): alert + manual retry. */
export const failureOffline = (w, h) =>
  draftForm({
    w,
    h,
    receipt: 'done',
    alert: errAlert(
      'Транзакцію не надіслано',
      'Немає з’єднання. Нічого не збережено; сума й чек залишились у формі.',
    ),
    footer: primaryBtn('Повторити збереження', 'rotate-cw') + discardBtn,
  })

/** An armed draft whose receipt upload failed is `failed`: the error sits on the receipt card. */
export const failureReceipt = (w, h) =>
  draftForm({ w, h, receipt: 'failed', footer: primaryBtn('Зберегти') + discardBtn })

/**
 * Unknown outcome (502/504/524, drop after send, client timeout) on a keyless form: keep the draft, check
 * the list. The sent values are read-only; the check sheet and a recreate use exactly that payload.
 */
export const failureUnknown = (w, h) =>
  draftForm({
    w,
    h,
    receipt: 'done',
    locked: true,
    alert: errAlert(
      'Невідомо, чи транзакцію збережено',
      'Відповідь не надійшла. Форма й чек залишились. Перевірте список: якщо транзакції там немає, її можна створити ще раз.',
      85,
    ),
    // The form is inert, so «Перевірити список» is the one filled primary.
    footer: `<span class="btn primary" role="button" style="width:100%">${icon('list', { size: 18 })}Перевірити список</span>${discardBtn}`,
  })

/** The send time of the sample draft (invented). */
export const SENT_AT = '14:32'
/** The check sheet's bound: `t − 5 хв`, so a device clock that runs ahead cannot hide the committed row. */
export const FROM = '14:27'

// The check sheet lists only the user's rows created from `t − 5 хв`, newest created first, with no
// filters or date sections; each row carries its business date and its server creation time. A match
// (amount, currency, type) is highlighted.
export const NEW_ROWS = [
  {
    t: 'Оплата від клієнта',
    s: 'Дохід · 10.11.2026',
    a: '+1 250,50 USD',
    time: '14:33',
    ic: 'arrow-down-left',
    isNew: true,
  },
  {
    t: 'Хостинг серверів',
    s: 'Витрата · 11.11.2026',
    a: '−45,00 USD',
    time: '14:33',
    ic: 'receipt',
    neg: true,
    isNew: true,
  },
]
/**
 * R3-07: same type, currency and amount, but created before the send (14:29 < 14:32 − 5 s): the time test comes
 * first, so it reads «раніше», never «схожа» and never «збіг» (primitives-v2 §5, the one definition).
 */
export const SIMILAR_ROW = {
  t: 'Обладнання, ноутбук',
  s: 'Витрата · 11.11.2026',
  a: `−${AMOUNT} USD`,
  time: '14:29',
  ic: 'receipt',
  neg: true,
  tag: 'Раніше',
}

/** Equal amount, created after the send, but the payload differs (the server trimmed the description): a warning «схожа». */
// R10-22 (r10): what the check looks for is a <dl> on the detail key track (Сума, Тип, Опис, Надіслано), never one
// line joined by gaps; the confirm and the check sheet / dialog share it.
export const searchedDl = () =>
  `<div class="t-sub" style="font-weight:600">Шукаємо цю транзакцію</div><dl style="margin:4px 0 0;display:grid;grid-template-columns:96px minmax(0,1fr);column-gap:12px;row-gap:2px" class="t-foot">${[
    ['Сума', `<span class="num" style="white-space:nowrap">−${AMOUNT}\u00a0USD</span>`],
    ['Тип', 'Витрата'],
    ['Опис', '<span class="muted">Не вказано</span>'],
    ['Надіслано', `<span class="num">${SENT_AT}</span>`],
  ]
    .map(([k, v]) => `<dt class="muted">${k}</dt><dd style="margin:0">${v}</dd>`)
    .join('')}</dl>`
export const SIMILAR_AFTER = {
  t: 'Обладнання',
  // R10-22: the tag chip is one word; what differs rides in the secondary line
  s: 'Витрата · Інший опис, 11.11.2026',
  a: `−${AMOUNT} USD`,
  time: '14:33',
  ic: 'receipt',
  neg: true,
  tag: 'Схожа',
  warn: true,
}

export const MATCH_ROW = {
  t: 'Без опису',
  s: 'Витрата · 11.11.2026',
  a: `−${AMOUNT} USD`,
  time: '14:33',
  ic: 'receipt',
  neg: true,
  match: true,
}

/**
 * «Перевірити список»: the list opens as a sheet over the kept form, refetched on open. It lists only rows
 * created from `t − 5 хв`, newest created first, without the list's filters or date sections. Only a row
 * whose every sent field matches and whose created_at >= t + offset − 5 s (offset from the `Date` header)
 * is highlighted («збіг»); the same type, currency and amount with another field different is «схожа» (it
 * names the field); a different type or currency is «нова», whatever the amount.
 * «Немає: створити ще раз» stays aria-disabled until 60 s after the failure arrived; then one automatic
 * refetch runs and the status region announces the unlock once. The countdown is never in a live region.
 * rows: 'none' (new rows, no match), 'match', 'similar' (a warning «схожа» after the send), 'empty', 'failed' (the refetch failed: an alert with
 * «Повторити», never the empty text or «Збігів немає»; the recreate unlocks only after a successful
 * refetch at least 60 s after the failure arrived).
 */
export function failureUnknownList(w, h, { ready = false, rows = 'none' } = {}) {
  const failed = rows === 'failed'
  const hint = failed
    ? 'Список не оновився. Створити транзакцію ще раз можна лише після того, як він оновиться.'
    : rows === 'match'
      ? 'Схоже, це ваша транзакція: −1 250,50 USD, створена о\u00a014:33. Перевірте її, перш ніж створювати ще раз.'
      : rows === 'similar'
        ? 'У списку є схожа о\u00a014:33: та сама сума, інший опис. Перевірте її, перш ніж створювати ще раз.'
        : ready
          ? 'Список оновлено через хвилину після помилки. Якщо транзакції в ньому немає, її можна створити ще раз.'
          : 'Сервер міг зберегти транзакцію із запізненням. Через хвилину після помилки список оновиться сам, і тоді її можна буде створити ще раз.'
  // With a «збіг» the status never announces the unlock.
  const status = ready
    ? rows === 'match'
      ? 'Оновлено о\u00a014:34:01. Знайдено збіг'
      : rows === 'similar'
        ? 'Оновлено о\u00a014:34:01. Знайдено схожу'
        : 'Оновлено о\u00a014:34:01. Тепер можна створити ще раз'
    : 'Оновлено о\u00a014:33:18'
  const list = failed
    ? ''
    : rows === 'empty'
      ? `<div class="col" style="align-items:center;gap:6px;padding:28px 24px;text-align:center"><span class="muted">${icon('search', { size: 24 })}</span><div class="t-body num" style="font-weight:600">Нових записів з ${FROM} немає</div></div>`
      : `<div class="txnlist" data-list><div class="group" data-grid style="margin-top:4px">${(rows === 'match' ? [MATCH_ROW, ...NEW_ROWS, SIMILAR_ROW] : rows === 'similar' ? [SIMILAR_AFTER, ...NEW_ROWS] : NEW_ROWS).map((r) => txnRow(r)).join('')}</div></div>`
  const body = `<div class="col" style="gap:8px;padding:0 16px 8px">
  ${searchedDl()}
  <div class="t-foot muted num">Лише ваші записи з ${FROM}</div>
  ${
    failed
      ? `<div role="alert" class="row" style="gap:8px;padding:6px 6px 6px 12px;border-radius:12px;background:oklch(0.2 0.04 22);border:1px solid oklch(0.38 0.09 22)"><span style="color:var(--destructive)">${icon('circle-alert', { size: 16 })}</span><span class="grow t-foot" style="font-weight:600">Не вдалося оновити список</span><button type="button" class="btn sm secondary" style="height:44px">${icon('rotate-cw', { size: 16 })}Повторити</button></div>`
      : `<div class="row" style="gap:8px"><div role="status" class="grow t-foot muted row num" style="gap:6px">${icon('rotate-cw', { size: 14 })}${status}</div><span class="btn sm secondary" role="button" style="height:44px">${icon('refresh-cw', { size: 16 })}Оновити</span></div>`
  }
  <div id="rc-h" class="t-foot" style="padding:10px 12px;border-radius:12px;background:var(--surface);border:1px solid var(--border)">${hint}</div></div>${list}`
  const recreate =
    ready && !failed
      ? `<span class="btn secondary" role="button" style="width:100%">${icon('plus', { size: 18 })}Немає: створити ще раз</span>`
      : `<span class="btn secondary" role="button" aria-disabled="true" aria-describedby="rc-h" style="width:100%;min-height:52px;height:auto;padding:6px 14px;flex-direction:column;gap:0;color:var(--muted-fg);box-shadow:none;border:1px solid var(--border);background:transparent"><span class="row" style="gap:8px">${icon('plus', { size: 18 })}Немає: створити ще раз</span>${failed ? '' : '<span class="t-cap num" aria-hidden="true">Можна через 0:42</span>'}</span>`
  const noMatch =
    rows === 'none'
      ? `<div class="t-foot muted num" style="text-align:center">Збігів немає</div>`
      : ''
  const footer = `<div style="display:grid;gap:8px;padding:10px 16px ${safeBottom(w) + 8}px;border-top:1px solid var(--border);background:var(--popover)">${noMatch}<span class="btn ${rows === 'match' ? 'primary' : 'secondary'}" role="button"${rows === 'match' ? '' : ' aria-haspopup="dialog"'} style="width:100%">${icon('check', { size: 18 })}Є в списку: закрити чернетку</span>${recreate}</div>`
  const sh = sheet({
    w,
    h,
    top: safeTop(w) + 34,
    title: 'Нові записи',
    trail: closeBtn,
    body,
    footer,
  })
  // R1-05: «Перевірити список» CLOSES the form sheet and opens this one in its place (one sheet at a time, so with
  // a confirm the stack is two overlays, never three). The draft stays pinned on the Фінанси list underneath.
  const base = financeTab(w, h, '', pinDrafts([DRAFT.unknown]))
  return base.includes('<div class="homebar">')
    ? base.replace('<div class="homebar">', `${sh}<div class="homebar">`)
    : base.replace(/<\/div>\s*$/, `${sh}</div>`)
}

/**
 * Boot, phase `sent`: «Оновити список» on the alert opens the check sheet over the Фінанси list. No draft form
 * is behind it; the marker holds the signed amount (D-5), so the sheet names it with the time, flags a later row of
 * the same signed amount and currency as «схожа» (never «збіг»: the other fields are not stored) and offers no resubmit.
 * A failed refetch here reuses the «Не вдалося оновити список» alert with «Повторити». Drawn while the
 * device time is before `latest t + 160 s`: the hint names the app-owned background refetch (it runs at
 * `max(boot, latest sent t + 160 s)` whether this sheet is open or not; foundation §11), and «…створіть її
 * знову» appears only after it succeeds. Until then the footer reads «Закрити» and keeps the markers (like
 * ✕); «Зрозуміло» (acknowledge + remove the markers) appears only after that refetch.
 */
const BEFORE_ROW = {
  t: 'Таксі на зустріч',
  s: 'Витрата · 11.11.2026',
  a: '−18,20 USD',
  time: '14:29',
  ic: 'receipt',
  neg: true,
  tag: 'Раніше',
}
// R11-11: the boot check names the state as its title and the sent facts in a <dl>, as the check sheet does.
export function checkSheetBoot(w, h) {
  const body = `<div class="col" style="gap:8px;padding:0 16px 8px">
  <div class="t-sub" style="font-weight:600">Результат невідомий</div><dl class="t-foot" style="margin:0;display:grid;grid-template-columns:96px minmax(0,1fr);column-gap:12px;row-gap:2px"><dt class="muted">Сума</dt><dd class="num" style="margin:0;white-space:nowrap">−${AMOUNT}\u00a0USD</dd><dt class="muted">Надіслано</dt><dd class="num" style="margin:0">${SENT_AT}</dd></dl>
  <div class="t-foot muted num">Лише ваші записи з ${FROM}</div>
  <div class="row" style="gap:8px"><div role="status" class="grow t-foot muted row num" style="gap:6px">${icon('rotate-cw', { size: 14 })}Оновлено о\u00a014:33:40</div><span class="btn sm secondary" role="button" style="height:44px">${icon('refresh-cw', { size: 16 })}Оновити</span></div>
  <div class="t-foot" style="padding:10px 12px;border-radius:12px;background:var(--surface);border:1px solid var(--border)">Сервер міг зберегти транзакцію із запізненням. Список оновиться о\u00a014:35:12</div></div><div class="txnlist" data-list><div class="group" data-grid style="margin-top:4px">${[{ ...SIMILAR_AFTER, tag: 'Схожа', s: 'Витрата · Та сама сума, 11.11.2026' }, ...NEW_ROWS, BEFORE_ROW].map((r) => txnRow(r)).join('')}</div></div>`
  const footer = `<div style="padding:10px 16px ${safeBottom(w) + 8}px;border-top:1px solid var(--border);background:var(--popover)"><span class="btn secondary" role="button" style="width:100%">Закрити</span></div>`
  const sh = sheet({
    w,
    h,
    top: safeTop(w) + 34,
    title: 'Нові записи',
    trail: closeBtn,
    body,
    footer,
  })
  return overHome(financeTab(w, h, '', financeBody()), sh)
}

export const PILL_H = 56
const PILL_BOTTOM = (w, lift = 0) => TABBAR_H + safeBottom(w) + 16 + lift
const PILL_POS = (w, { lift = 0, right = FLOAT_RIGHT } = {}) =>
  `position:absolute;left:12px;right:${right}px;bottom:${PILL_BOTTOM(w, lift)}px;z-index:44;height:${PILL_H}px;border-radius:16px;background:oklch(0.2 0.006 85);box-shadow:0 10px 30px oklch(0 0 0 / 0.5)`
const pillBox = (w, inner, label, tone = '0.34 0.05 85', close = false, pos = {}) =>
  close
    ? `<div class="row" data-float style="${PILL_POS(w, pos)};border:1px solid oklch(${tone});padding:0 4px 0 0"><div role="button" aria-label="${label}" class="row grow" style="gap:10px;height:100%;padding:0 4px 0 10px;min-width:0">${inner}</div><span class="iconbtn" role="button" aria-label="Закрити" style="color:var(--muted-fg)">${icon('x', { size: 18 })}</span></div>`
    : `<div role="button" aria-label="${label}" class="row" data-float style="${PILL_POS(w, pos)};gap:10px;padding:0 12px 0 10px;border:1px solid oklch(${tone})">${inner}</div>`
// R4-15: the whole pill is ONE button; its trailing «Відкрити…» is the button's label, drawn in accent ink
// (never muted meta), so the meta before it («62% ·», the time) stays muted and reads as status.
const pillText = (a, b) => {
  const parts = b.split(' · ')
  const open = /^Відкрити/.test(parts.at(-1))
  const meta = (open ? parts.slice(0, -1) : parts).join(' · ')
  return `<span class="grow col" style="gap:1px;min-width:0"><span class="num" style="font-size:13px;font-weight:600;white-space:nowrap">${a}</span><span class="t-cap">${meta ? `<span class="muted">${meta}${open ? ' · ' : ''}</span>` : ''}${open ? `<span style="color:var(--primary);font-weight:600">${parts.at(-1)}</span>` : ''}</span></span>`
}

/**
 * One pill slot for every draft; it shows the highest state: unknown > failed > in flight > armed >
 * saved (foundation §11). The amount for one draft, a count for more. armed: the save rides the upload.
 * saved: a 44 px ✕ and a swipe dismiss it, the body opens the transaction. failed / unknown: wait for a
 * tap. multi: two armed drafts, a count and never a merged percentage (each pinned row has its own).
 * inflight: the create has left. drafts: two or more failed / unknown drafts; a tap opens Фінанси at the
 * pinned rows.
 */
// R6-02 + r10 (transaction-sheet r5) + R9-09: earlier unresolved results (failures, unknown outcomes) queue by
// write ID behind one «Ще {n}» control, a SIBLING of the active pill of any state, never inside it. ONE placement at
// every width: a reserved QUEUE_W slot right of the pill, so the pill keeps one width whether «Ще {n}» shows or not
// (✕ and «Відкрити» never move) and the chip never sits over another control.
export const QUEUE_W = 72
const queueBtn = (w, n, lift) =>
  `<button type="button" data-float aria-haspopup="dialog" aria-label="Ще ${n}: усі результати збереження" class="row" style="position:absolute;right:${FLOAT_RIGHT}px;bottom:${PILL_BOTTOM(w, lift)}px;z-index:44;width:${QUEUE_W}px;height:${PILL_H}px;justify-content:center;border-radius:16px;border:1px solid oklch(0.34 0.05 85);background:oklch(0.2 0.006 85);box-shadow:0 10px 30px oklch(0 0 0 / 0.5);color:var(--fg);font:inherit;font-size:14px;font-weight:600;white-space:nowrap">Ще ${n}</button>`
export function moneyPill(w, kind = 'armed', { amount = AMOUNT, more = 0, lift = 0 } = {}) {
  const pos = { lift, right: FLOAT_RIGHT + QUEUE_W + 8 }
  return pillOf(w, kind, amount, pos) + (more ? queueBtn(w, more, lift) : '')
}
function pillOf(w, kind, amount, pos) {
  if (kind === 'unknown')
    return pillBox(
      w,
      `<span style="color:var(--primary)">${icon('circle-help', { size: 24 })}</span>${pillText('Результат невідомий', `−${AMOUNT} USD · ${SENT_AT} · Відкрити`)}<span role="status" style="${SR}">Невідомо, чи транзакцію збережено</span>`,
      `Результат невідомий: −${AMOUNT} USD, надіслано о\u00a0${SENT_AT}. Відкрити`,
      '0.42 0.09 85',
      false,
      pos,
    )
  if (kind === 'drafts')
    return pillBox(
      w,
      `<span style="color:var(--destructive)">${icon('file-pen', { size: 24 })}</span>${pillText('2 потребують перевірки', 'Відкрити')}`,
      '2 чернетки потребують перевірки. Відкрити',
      '0.42 0.12 22',
      false,
      pos,
    )
  // R9-24, owner 2026-11-29 (snackbar best practice): a SUCCESS is a snackbar, never a queued pill. It dismisses
  // itself (4 s, 6 s with an action), pauses on hover, keyboard focus and a hidden tab, is a polite live region,
  // and its action is optional: the saved row is in the list. It floats in the pill slot's layer, so it never covers
  // the dock or pushes content. Failures and unknown outcomes stay pills in the queue until acknowledged.
  if (kind === 'saved')
    // R10-04 (r10): the snackbar has its own width (the pill's AND the «Ще {n}» slot's), so «Збережено −320,00 USD»
    // never breaks; the amount and its code are one unbreakable run.
    return `<div class="toast" role="status" data-float data-snackbar="6000" style="${PILL_POS(w, { ...pos, right: FLOAT_RIGHT })};gap:12px;padding:0 8px 0 14px"><span style="color:var(--positive);display:grid">${icon('circle-check', { size: 22 })}</span><span class="grow num" style="font-size:15px;font-weight:600;min-width:0">Збережено <span style="white-space:nowrap">−${amount}\u00a0USD</span></span><button type="button" class="btn ghost sm" style="color:var(--primary);flex:none">Відкрити</button></div>`
  if (kind === 'multi')
    return pillBox(
      w,
      `<span style="color:var(--primary)">${icon('clock', { size: 24 })}</span>${pillText('Збережуться 2 транзакції', 'Після завантаження чеків · Відкрити')}`,
      'Збережуться 2 транзакції після завантаження чеків. Відкрити',
      undefined,
      false,
      pos,
    )
  if (kind === 'inflight')
    return pillBox(
      w,
      `<span style="color:var(--primary);display:grid">${icon('loader-circle', { size: 24 })}</span>${pillText(`Зберігаємо −${AMOUNT} USD…`, 'Відкрити')}`,
      `Зберігаємо −${AMOUNT} USD. Відкрити`,
      undefined,
      false,
      pos,
    )
  if (kind === 'failed')
    return pillBox(
      w,
      `<span style="color:var(--destructive)">${icon('circle-alert', { size: 24 })}</span>${pillText(`Не збережено −${AMOUNT} USD`, `${SENT_AT} · Відкрити`)}<span role="status" style="${SR}">Транзакцію не збережено</span>`,
      `Не збережено −${AMOUNT} USD о\u00a0${SENT_AT}. Відкрити`,
      '0.42 0.12 22',
      false,
      pos,
    )
  return pillBox(
    w,
    // The percentage rides the second line, so it is never truncated (F0-32).
    `${progress(ring(62, 28))}${pillText(`Збережеться −${AMOUNT} USD`, '62% · Відкрити чернетку')}`,
    `Збережеться −${AMOUNT} USD після завантаження чека, 62%. Відкрити чернетку`,
    undefined,
    false,
    pos,
  )
}

const financeTab = (w, h, overlay, body = financeBody()) =>
  tabScreen({ w, h, role: 'ADMIN', active: '/finance', title: 'Фінанси', body, overlay })

/**
 * R5-06: scrolling never hides an unacknowledged money result. Фінанси scrolled down: the pinned failed row has
 * left the viewport, the bar collapsed, and the failed pill stays in its slot (the FAB, where a tab has one,
 * still slides out; the dock never does).
 */
export const pillScrolled = (w, h) =>
  tabScreen({
    w,
    h,
    role: 'ADMIN',
    active: '/finance',
    title: 'Фінанси',
    body: pinDrafts([DRAFT.failed]),
    overlay: moneyPill(w, 'failed'),
    scrolled: 190,
  })

/** Sheet dismissed while armed: the global upload pill carries the save; a tap reopens the draft. */
export const uploadPillArmed = (w, h) =>
  financeTab(w, h, moneyPill(w, 'armed'), pinDrafts([DRAFT.armed2]))
export const uploadPillSaved = (w, h) => financeTab(w, h, moneyPill(w, 'saved'))
export const uploadPillMulti = (w, h) =>
  financeTab(w, h, moneyPill(w, 'multi'), pinDrafts([DRAFT.armed2, DRAFT.armed]))
export const uploadPillInflight = (w, h) =>
  financeTab(w, h, moneyPill(w, 'inflight'), pinDrafts([DRAFT.inflight]))

/**
 * Failed / unknown drafts exist: «+» never blocks. On Фінанси the FAB opens a new form directly; on the
 * other tabs it opens the quick-add sheet with the draft rows on top. A red dot (carrying the count when
 * more than one) and the accessible name say how many drafts need attention.
 */
// On Фінанси the create entry is the docked button (D-8): it carries the same dot or count and the same name.
const draftAddButton = (html, count, label) =>
  html.replace(
    new RegExp(
      `<div class="btn primary" role="button" aria-label="${label}" style="([^"]*)">([\\s\\S]*?)</div>`,
    ),
    (_, st, inner) =>
      `<div class="btn primary" role="button" aria-label="${label}, ${count > 1 ? `${count} чернетки потребують уваги` : '1 чернетка потребує уваги'}" style="${st}">${inner}${
        count > 1
          ? `<i aria-hidden="true" class="num" style="position:absolute;top:15px;right:16px;min-width:18px;height:18px;border-radius:9px;background:var(--destructive-solid);color:#fff;font:700 12px/18px var(--font);font-style:normal;text-align:center;box-shadow:0 0 0 2px var(--primary)">${count}</i>`
          : '<i aria-hidden="true" style="position:absolute;top:19px;right:20px;width:10px;height:10px;border-radius:50%;background:var(--destructive-solid);box-shadow:0 0 0 2px var(--primary)"></i>'
      }</div>`,
  )
export const draftFab = (html, count = 1, label = 'Нова транзакція') =>
  draftAddButton(html, count, label).replace(
    /<div class="fab" role="button" aria-label="[^"]*"\s*(aria-haspopup="dialog")?\s*style="([^"]*)">[\s\S]*?<\/div>/,
    (_, hp, st) => {
      const dot =
        count > 1
          ? `<i aria-hidden="true" class="num" style="position:absolute;top:5px;right:5px;min-width:18px;height:18px;border-radius:9px;background:var(--destructive-solid);color:#fff;font:700 12px/18px var(--font);font-style:normal;text-align:center;box-shadow:0 0 0 2px var(--primary)">${count}</i>`
          : '<i aria-hidden="true" style="position:absolute;top:9px;right:9px;width:10px;height:10px;border-radius:50%;background:var(--destructive-solid);box-shadow:0 0 0 2px var(--primary)"></i>'
      const name =
        count > 1
          ? `${label}, ${count} чернетки потребують уваги`
          : `${label}, 1 чернетка потребує уваги`
      return `<div class="fab" role="button" aria-label="${name}"${hp ? ' aria-haspopup="dialog"' : ''} style="${st}">${icon('plus', { size: 26, stroke: 2.4 })}${dot}</div>`
    },
  )
export const uploadPillFailed = (w, h) =>
  draftFab(financeTab(w, h, moneyPill(w, 'failed'), pinDrafts([DRAFT.failed])))
export const uploadPillUnknown = (w, h) =>
  draftFab(financeTab(w, h, moneyPill(w, 'unknown'), pinDrafts([DRAFT.unknown])))

/** R4-10, R5-07: a create success while ANY draft pill owns the slot (failed, unknown, armed, in flight) never
 * becomes a timed toast: it stacks as a second pill 8 px above, with the saved pill's own rule (stays until tapped
 * or dismissed by its ✕ / a swipe). Stack order: the slot keeps the draft (precedence), the newest result sits
 * above it. R5-08: the saved result is another transaction, so its amount differs from the draft's. */
export const SAVED_OTHER = '320,00'
export function savedOverPill(w, h, under = 'failed') {
  const saved = moneyPill(w, 'saved', { amount: SAVED_OTHER, lift: PILL_H + 8 })
  const draft = under === 'armed' ? DRAFT.armed2 : DRAFT.failed
  const shell = financeTab(w, h, moneyPill(w, under) + saved, pinDrafts([draft]))
  return under === 'armed' ? shell : draftFab(shell)
}
export const savedOverFailedPill = (w, h) => savedOverPill(w, h, 'failed')
/** R6-02 as amended by R9-24 (owner 2026-11-29): only failures and unknown outcomes queue. Two unresolved drafts
 * (unknown active, failed hidden behind «Ще 1») while a create succeeds: the success is a snackbar 8 px above the
 * pill, never a queued result; a second success would wait for the first snackbar to leave (one at a time). */
export const SAVED_EARLIER = '75,00'
export function savedQueuePill(w, h, extra = '') {
  const saved = moneyPill(w, 'saved', { amount: SAVED_OTHER, lift: PILL_H + 8 })
  return draftFab(
    financeTab(
      w,
      h,
      moneyPill(w, 'unknown', { more: 1 }) + saved + extra,
      pinDrafts([DRAFT.unknown, DRAFT.failed]),
    ),
  )
}
/** r10 (transaction-sheet r5): only unresolved writes remain (an unknown and a failed draft, no saved pill). The
 * active pill is the unknown one (precedence unknown > failed) and its sibling «Ще 1» keeps the queue reachable. */
export const queueUnresolved = (w, h) =>
  draftFab(
    financeTab(
      w,
      h,
      moneyPill(w, 'unknown', { more: 1 }),
      pinDrafts([DRAFT.unknown, DRAFT.failed]),
    ),
  )
/** R7-01 (foundation §11 «Results chooser», the one rule): «Ще {n}» opens «Результати збереження», one row per
 * unacknowledged write ID, newest first: the two successes (−320,00 USD the shown pill, −75,00 USD queued) and the
 * failed draft. A saved row: «Відкрити» + a 44 px ✕ that dismisses that result only. A draft row: «Відкрити» only
 * (a draft is discarded inside the draft). Phone: a content-sized modal sheet; >= 640: a non-modal popover anchored
 * above the pill stack (chooserPopover in prims-r3.mjs). */
export const SAVED_AT = '14:41'
export const EARLIER_AT = '14:38'
const RESULTS = [
  { amount: SAVED_OTHER, at: SAVED_AT, state: 'Збережено', ok: true },
  { amount: SAVED_EARLIER, at: EARLIER_AT, state: 'Збережено', ok: true },
  { amount: AMOUNT, at: SENT_AT, state: 'Не збережено', ok: false },
]
export function chooserRows({ touch = true } = {}) {
  const b = touch ? 44 : 32
  return RESULTS.map((r) => {
    const ic = r.ok
      ? `<span style="color:var(--positive);display:grid">${icon('circle-check', { size: 22 })}</span>`
      : `<span style="color:var(--destructive);display:grid">${icon('circle-alert', { size: 22 })}</span>`
    const meta = `${r.state} · ${r.at}`
    // the failed draft's «Відкрити» takes the pinned row's destructive tint (foundation §11 Pinned rows)
    const tint = r.ok
      ? ''
      : 'background:color-mix(in oklch, var(--destructive) 18%, transparent);border-color:color-mix(in oklch, var(--destructive) 45%, transparent);'
    const x = r.ok
      ? `<button type="button" class="iconbtn" aria-label="Прибрати результат −${r.amount} USD" style="flex:none;width:${b}px;height:${b}px;color:var(--muted-fg)">${icon('x', { size: 16 })}</button>`
      : `<span aria-hidden="true" style="flex:none;width:${b}px"></span>`
    return `<li class="row" style="gap:10px;min-height:${touch ? 60 : 52}px;padding:0 8px 0 16px;border-top:1px solid var(--border)">${ic}<span class="grow col" style="gap:2px;min-width:0"><span class="num" style="font-size:15px;font-weight:600;white-space:nowrap">−${NB(r.amount)} USD</span><span class="t-cap muted num">${meta}</span></span><button type="button" class="btn sm secondary" aria-label="Відкрити: −${r.amount} USD, ${r.at}" style="flex:none;height:${b}px;padding:0 12px;${tint}">Відкрити</button>${x}</li>`
  }).join('')
}
export function resultsChooser(w, h) {
  const body = `<ul role="list" aria-label="Результати збереження" style="list-style:none;margin:0;padding:0 0 ${8 + safeBottom(w)}px">${chooserRows()}</ul>`
  const ch = sheet({
    w,
    h,
    title: 'Результати збереження',
    trail: closeBtn,
    body,
  })
  return savedQueuePill(w, h, ch).replace(
    'aria-haspopup="dialog" aria-label="Ще 1',
    'aria-haspopup="dialog" aria-expanded="true" aria-label="Ще 1',
  )
}

/** Toast + pill: the pill keeps the base slot, at most one toast stacks 8 px above it. */
export function toastPillStack(w, h) {
  const toast = `<div class="toast" role="status" style="left:12px;right:${FLOAT_RIGHT}px;bottom:${TABBAR_H + safeBottom(w) + 16 + PILL_H + 8}px;min-height:52px"><span style="color:var(--positive)">${icon('circle-check', { size: 18 })}</span><span class="grow">Транзакцію «Оренда офісу» оновлено</span><span class="btn ghost" role="button" style="color:var(--primary);height:44px;padding:0 10px;font-size:15px">Відкрити</span></div>`
  // R2-15: the armed pill always has its pinned row (foundation §11).
  return financeTab(w, h, `${moneyPill(w, 'armed')}${toast}`, pinDrafts([DRAFT.armed2]))
}

// Boot after a page kill. The marker is { t, phase: 'armed' | 'sent' | 'failed', amount, currency } (D-5, local only): the
// signed amount and the currency, never a payload or a receipt, so every dialog names the amount and the time.
//   armed: the create never left, so the alert says it was not saved.
//   failed: a definite failure (or a failed receipt upload) the user never saw; nothing was saved.
//   sent: the create left and may have committed. «Оновити список» opens the «Нові записи» check sheet
//   (the user's rows created after the earliest t); the dated list is never scrolled. No resubmit.
// R2-01: one container on every class, a role="alertdialog" (primitives-v2 §12 «Page kill dialog»); never an inline alert.
export const KILL = {
  // F0-40 / D-5: the time and the signed amount come from the marker; «Створити ще раз» opens a form with only that amount and currency filled.
  armed: {
    text: `Транзакцію −${NB(AMOUNT)}\u00a0USD не збережено: о\u00a0${SENT_AT} застосунок закрився під час завантаження чека.`,
    action: 'Створити ще раз',
    answer: 'Зрозуміло',
  },
  failed: {
    text: `Транзакцію −${NB(AMOUNT)}\u00a0USD не збережено: о\u00a0${SENT_AT} збереження не вдалося.`,
    action: 'Створити ще раз',
    answer: 'Зрозуміло',
  },
  sent: {
    text: `Результат збереження транзакції −${NB(AMOUNT)}\u00a0USD о\u00a0${SENT_AT} невідомий. Вона могла зберегтися: перевірте нові записи, перш ніж створювати її знову.`,
    // Drawn inside the late-commit window: «Закрити» keeps the markers until the guard's refetch succeeds.
    action: 'Оновити список',
    answer: 'Закрити',
  },
}
// Phone: the action sheet of §2 (two 56 px rows, the action first, the answer apart, focus on the answer).
export function pageKillAlert(w, h, phase = 'armed') {
  const k = KILL[phase]
  return overHome(
    financeTab(w, h, '', financeBody()),
    actionConfirm(w, {
      id: 'pk',
      title: k.text,
      desc: '',
      action: k.action,
      cancel: k.answer,
      ink: 'var(--primary)',
      focusCancel: true,
    }),
  )
}

/**
 * Irreversible or money-moving action, mobile: an action sheet (alertdialog) with two 56 px rows,
 * the action first and the cancel apart. Over a sheet it stacks above the sheet (z 76 / 77).
 */
export function actionConfirm(
  w,
  {
    id,
    title,
    desc,
    action,
    cancel = 'Скасувати',
    ink = 'var(--destructive)',
    overSheet = false,
    focusCancel = false,
  },
) {
  const z = overSheet ? [76, 77] : [70, 75]
  const row = (label, style, focus = false) =>
    `<button type="button"${focus ? ' data-initial-focus' : ''} style="appearance:none;margin:0;border:0;background:none;font:inherit;color:inherit;width:100%;cursor:pointer;height:56px;display:grid;place-items:center;font-size:17px;font-weight:600;${style}">${label}</button>`
  return `<div class="scrim" style="z-index:${z[0]}"></div><div role="alertdialog" aria-modal="true" aria-labelledby="${id}-t"${desc ? ` aria-describedby="${id}-d"` : ''} style="position:absolute;left:8px;right:8px;bottom:${safeBottom(w) + 8}px;z-index:${z[1]};display:grid;gap:8px">
  <div style="background:var(--popover);border-radius:14px;border:1px solid var(--border);overflow:hidden;text-align:center">
    <div style="padding:16px 20px 14px"><div id="${id}-t" class="t-sub num" style="font-weight:600">${title}</div>${desc ? `<div id="${id}-d" class="t-foot muted" style="margin-top:4px">${desc}</div>` : ''}</div>
    ${row(action, `border-top:1px solid var(--separator);color:${ink}`)}</div>
  ${row(cancel, 'background:var(--popover);border-radius:14px;border:1px solid var(--border)', focusCancel)}</div>`
}
/**
 * Owner look 2026-11-30 (item 3): the money-edit confirm is structured, not stacked lines. Three proximity groups
 * (OD-3): the record (title, the date as a muted caption), the comparison grid (muted label left, amount right,
 * tabular; «Було» muted and struck through, «Стане» larger and bold, optional signed «Різниця»), then the actions.
 * Inside a group the rows are 8 apart (the baseline-aligned grid measures 13 between boxes); between groups 32. Left-aligned on every class (OD-5). Phone: a bottom card
 * over the edit sheet, actions stacked full width; ≥ 640: a 520 px centred dialog (the footer halves fit «Повернутися до форми» at touch size), actions on the trailing edge.
 */
export function moneyEditConfirm(
  w,
  {
    title = 'Оренда офісу',
    date = '11 листопада 2026',
    was = '−1 200,00 USD',
    next = '−1 250,00 USD',
    diff = '−50,00 USD',
    wide = false,
    touch = true,
  } = {},
) {
  const dd = (v, st) =>
    `<dd class="num" style="margin:0;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;${st}">${v}</dd>`
  const dt = (l) => `<dt class="t-foot muted" style="margin:0">${l}</dt>`
  const grid = `<dl data-fgroup data-compare style="display:grid;grid-template-columns:auto minmax(0,1fr);align-items:baseline;column-gap:16px;row-gap:8px;margin:0">${dt('Було')}${dd(`<s>${was}</s>`, 'font-size:15px;line-height:20px;color:var(--muted-fg)')}${dt('Стане')}${dd(next, 'font-size:20px;line-height:24px;font-weight:600;color:var(--fg)')}${diff ? `${dt('Різниця')}${dd(diff, 'font-size:13px;line-height:18px;color:var(--muted-fg)')}` : ''}</dl>`
  const record = `<div data-fgroup class="col" style="gap:2px"><div id="me-t" class="t-head">${title}</div><div class="t-foot muted num">${date}</div></div>`
  const bh = touch ? 'min-height:44px' : 'min-height:36px;font-size:14px'
  const actions = wide
    ? // Owner 2026-12-06: the footer splits into two equal halves (base.mjs Carbon split-footer rule).
      `<div data-fgroup class="row" style="gap:8px;justify-content:flex-end"><button type="button" class="btn secondary" style="${bh}">Повернутися до форми</button><button type="button" class="btn primary" style="${bh}">Зберегти зміну</button></div>`
    : `<div data-fgroup class="col" style="gap:8px"><button type="button" class="btn primary" style="width:100%;min-height:50px">Зберегти зміну</button><button type="button" class="btn secondary" style="width:100%;min-height:50px">Повернутися до форми</button></div>`
  const body = `<div data-form class="col" style="gap:32px">${record}${grid}${actions}</div>`
  const label = `aria-labelledby="me-t" aria-describedby="me-d"`
  const sr = `<span id="me-d" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap">Змінити суму?</span>`
  return wide
    ? `<div class="scrim" style="z-index:80"></div><div role="alertdialog" aria-modal="true" ${label} style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(520px, calc(100% - 48px));box-sizing:border-box;z-index:90;background:var(--popover);border:1px solid oklch(0.28 0.006 85);border-radius:16px;box-shadow:0 30px 80px oklch(0 0 0 / 0.7);padding:24px">${sr}${body}</div>`
    : `<div class="scrim" style="z-index:76"></div><div role="alertdialog" aria-modal="true" ${label} style="position:absolute;left:8px;right:8px;bottom:${safeBottom(w) + 8}px;z-index:77;background:var(--popover);border:1px solid var(--border);border-radius:16px;padding:20px 16px 16px">${sr}${body}</div>`
}
// A 320 (SE) device has no home bar: the overlay then goes last inside the device.
// A modal layer takes the docked create button out, as it does the FAB (shell-v2 §2), so no band peeks between sheet groups.
export const overHome = (screen, overlay) => {
  const base = /class="scrim"|role="(alert)?dialog"/.test(overlay)
    ? screen.replace(/<div class="dock"[^>]*>[\s\S]*?<\/div><\/div>/, '')
    : screen
  return base.includes('<div class="homebar">')
    ? base.replace('<div class="homebar">', `${overlay}<div class="homebar">`)
    : base.replace(/<\/div>\s*$/, `${overlay}</div>`)
}

/**
 * A 401 with a dirty money form and an unknown draft: its own state, never a save failure. The body names each
 * loss, so the initial focus is on «Не зараз» (no ring on touch) and Enter does not sign in; the markers stay.
 */
export const sessionExpired = (w, h) =>
  overHome(
    moneyForm({ w, h, receipt: 'done' }),
    actionConfirm(w, {
      id: 'se',
      title: 'Сесія завершилася. Увійдіть знову, щоб продовжити.',
      desc: `<span style="display:block">Дані форми та вибраний чек збережуться на цьому пристрої й повернуться після входу.</span><span style="display:block;margin-top:4px">Інша чернетка −${NB(AMOUNT)} USD, надіслана о\u00a0${SENT_AT}: після входу перевірте список, перш ніж створювати її знову.</span>`,
      action: 'Увійти знову',
      cancel: 'Не зараз',
      ink: 'var(--primary)',
      overSheet: true,
      focusCancel: true,
    }),
  )

/** Unknown outcome, «Немає: створити ще раз»: the one money-moving step after an unknown result asks first. */
export const confirmRecreate = (w, h) =>
  overHome(
    failureUnknownList(w, h, { ready: true, rows: 'similar' }),
    actionConfirm(w, {
      id: 'cr',
      title: `Створити −${AMOUNT} USD ще раз?`,
      desc: 'У списку є схожа о\u00a014:33. Буде створено одну нову транзакцію: витрата, сьогодні, без проєкту.',
      action: 'Створити ще раз',
      // R6-01: a «схожа» row is in the list, so the money-moving step is neutral and «Скасувати» takes focus.
      ink: 'var(--foreground)',
      overSheet: true,
      focusCancel: true,
    }),
  )

/** R5-01: a warning «схожа» and no «збіг»: both exits stay neutral (secondary); «Є в списку: закрити чернетку» keeps its named confirm. */
export const failureUnknownSimilar = (w, h) =>
  failureUnknownList(w, h, { ready: true, rows: 'similar' })

/** Empty list, «Є в списку: закрити чернетку» without a «збіг»: closing drops the frozen payload, so it asks. */
export const failureUnknownEmpty = (w, h) =>
  overHome(
    failureUnknownList(w, h, { ready: true, rows: 'empty' }),
    actionConfirm(w, {
      id: 'cc',
      title: `Закрити чернетку −${AMOUNT} USD?`,
      desc: 'У списку її не знайдено',
      action: 'Закрити чернетку',
      cancel: 'Залишити',
      overSheet: true,
    }),
  )

/** «Видалити чернетку» on a failed or unknown draft: discarding asks and names the amount. */
export const confirmDiscardDraft = (w, h) =>
  overHome(
    failureOffline(w, h),
    actionConfirm(w, {
      id: 'dd',
      title: `Видалити чернетку −${AMOUNT} USD?`,
      desc: 'Сума, поля й чек зникнуть. Цю дію не можна скасувати.',
      action: 'Видалити',
      cancel: 'Залишити',
      overSheet: true,
    }),
  )

// Pinned draft rows: one per unsaved draft (armed, in flight, failed, unknown), newest first.
// Meta reads status · {time} · type (the one row rule, primitives-v2 §12.0): the status first, the send time next, the type last; it wraps (2 lines), time never truncates.
export const DRAFT = {
  failed: { kind: 'failed', amount: AMOUNT, state: `Не збережено · ${SENT_AT} · Витрата` },
  // R12-01: «Невідомо» is the one draft row title (every list, menu and table), so a row stays one line.
  unknown: { kind: 'unknown', amount: AMOUNT, state: `Невідомо · ${SENT_AT} · Витрата` },
  armed: {
    kind: 'armed',
    amount: '320,00',
    state: 'Збережеться після завантаження чека · Витрата',
  },
  armed2: { kind: 'armed', amount: AMOUNT, state: 'Збережеться після завантаження чека · Витрата' },
  inflight: {
    kind: 'inflight',
    amount: AMOUNT,
    state: 'Зберігаємо… · Витрата',
    ic: 'loader-circle',
  },
  failed2: { kind: 'failed', amount: '86,40', state: 'Не збережено · 14:05 · Витрата' },
}
// A pinned row is never a primary (foundation §7.5): a tonal «Відкрити»; the tone marks failed / unknown.
const TONE = { failed: 'var(--destructive)', unknown: 'var(--warning)' }
// R9-03 (r10): a pinned draft row IS a txnRow: the state is the title, the signed amount sits in the trailing
// track, line 2 is the type and the send time, and the tonal «Відкрити» takes line 3 of the trailing track, so the
// pinned block and the list below share every track.
const ICON = {
  failed: 'circle-alert',
  unknown: 'circle-help',
  inflight: 'loader-circle',
  armed: 'clock',
}
// R11-10: a delete confirm names the record's facts in a <dl> (Сума, Дата) and the warning as its own sentences.
export const DELETE_FACTS = `<dl style="display:grid;grid-template-columns:auto minmax(0,1fr);gap:2px 12px;margin:0"><dt class="muted">Сума</dt><dd class="num" style="margin:0;color:var(--fg);white-space:nowrap">−1 200,00 USD</dd><dt class="muted">Дата</dt><dd class="num" style="margin:0;color:var(--fg)">11.11.2026</dd></dl><p style="margin:8px 0 0">Цю дію не можна скасувати. Чек теж буде видалено.</p>`
const draftRow = ({ kind, amount, state }, { menu = false } = {}) => {
  const t = TONE[kind]
  const parts = state.split(' · ')
  const time = parts.find((x) => /^\d{1,2}:\d{2}$/.test(x)) || ''
  const type = parts.at(-1)
  // R12-12 (R6-19): «Відкрити» is accent text with a 44 px target, never a boxed button; the row's bar carries the tone.
  const open = `<button type="button" class="btn sm" style="font-size:15px;min-height:44px;padding:0 12px;margin-right:-12px;background:none;border:0;color:var(--primary)">Відкрити</button>`
  return txnRow(
    {
      t: parts[0],
      s: `${type} · Без проєкту`,
      a: `−${amount} USD`,
      time,
      ic: ICON[kind],
      neg: true,
    },
    { action: open, tone: t, menu },
  )
}
// The slot precedence (unknown > failed > in flight > armed) orders the rows; at most two show.
const RANK = { unknown: 0, failed: 1, inflight: 2, armed: 3 }
const byRank = (drafts) => [...drafts].sort((a, b) => RANK[a.kind] - RANK[b.kind])
const chernetok = (n) => (n === 1 ? 'чернетка' : n < 5 ? 'чернетки' : 'чернеток')
/** The pinned rows block: up to three rows, unresolved first; from four on, two plus «Ще N чернеток · Показати» (N ≥ 2). */
// R9-08 (r10): only UNRESOLVED drafts (failed, unknown) are pinned rows; an armed or in-flight write lives in the
// pill only, so the list never moves when a write goes armed > in flight > saved.
// `menu`: at ≥ 640 every list row carries the «…» track (R2-30), so the pinned rows reserve it too (R9-01).
export const pinnedRows = (all, { menu = false } = {}) => {
  const drafts = all.filter((d) => /^(failed|unknown)/.test(d.kind))
  const sorted = byRank(drafts)
  const shown = sorted.length > 3 ? 2 : sorted.length
  const more = sorted.length - shown
  const moreRow =
    more > 0
      ? `<div style="padding:0 16px 8px"><button type="button" class="row" aria-expanded="false" style="width:100%;justify-content:space-between;min-height:44px;padding:0 14px;border-radius:12px;background:var(--surface);border:1px solid var(--border);font:inherit;font-size:15px;color:var(--fg);cursor:pointer"><span class="num">Ще ${more} ${chernetok(more)}</span><span style="color:var(--primary);font-weight:600">Показати</span></button></div>`
      : ''
  return sorted.length
    ? `<div class="sechead"><span class="t-over">Чернетки</span></div><div class="group" data-grid>${sorted
        .slice(0, shown)
        .map((d) => draftRow(d, { menu }))
        .join('')}</div>${moreRow}`
    : ''
}
const pinDrafts = (drafts) => {
  const body = financeBody()
  const rows = pinnedRows(drafts)
  const k = body.indexOf('<div class="sechead"')
  return k < 0 ? rows + body : body.slice(0, k) + rows + body.slice(k)
}

/** The kept draft, pinned at the top of the Фінанси list when reached another way. */
// R7-17: the same state as upload-pill-failed-375, so the same pill: a failed draft always has its pill and its row.
// OD-1 / OD-3 (r10): this frame also draws the track guides, so the pinned draft row is shown on the same tracks
// as the list rows under it (the dupes check had found it byte-identical to upload-pill-failed-375).
export const listrowDraft = (w, h) =>
  draftFab(
    financeTab(
      w,
      h,
      moneyPill(w, 'failed'),
      pinDrafts([DRAFT.failed]).replaceAll('class="group"', 'class="group" data-grid'),
    ),
  ) + GUIDES

/** One failed + one armed draft: the failed one wins the pill (unknown > failed > in flight > armed > saved); both are pinned. */
export const draftsTwo = (w, h) => {
  // r10 (R9-08): an armed draft is no longer a pinned row; the frame shows one failed draft beside an armed WRITE
  // that lives in the pill stack only: the failed pill holds the slot, the armed one is counted by «Ще 1».
  const drafts = [DRAFT.armed, DRAFT.failed]
  return draftFab(
    financeTab(w, h, moneyPill(w, 'failed', { more: 1 }), pinDrafts(drafts)),
    needsAttention(drafts),
  )
}

/**
 * Two unresolved drafts and an armed one: the pill names the count and opens Фінанси at the pinned rows;
 * the FAB dot carries it. Up to three rows show, so all three are here (unresolved first).
 */
export const draftsTwoUnresolved = (w, h) => {
  const drafts = [DRAFT.failed2, DRAFT.unknown, DRAFT.armed]
  return draftFab(
    financeTab(w, h, moneyPill(w, 'drafts'), pinDrafts(drafts)),
    needsAttention(drafts),
  )
}

/** Four drafts: two rows (unresolved first) and «Ще 2 чернетки · Показати», collapsed. */
export const draftsFourCollapsed = (w, h) => {
  // r10 (R9-08): four UNRESOLVED drafts, so two show and the rest collapse into «Ще 2 чернетки»
  const drafts = [DRAFT.failed, DRAFT.failed2, DRAFT.unknown, { ...DRAFT.unknown, amount: '42,15' }]
  return draftFab(
    financeTab(w, h, moneyPill(w, 'drafts'), pinDrafts(drafts)),
    needsAttention(drafts),
  )
}

const needsAttention = (drafts) =>
  drafts.filter((d) => d.kind === 'failed' || d.kind === 'unknown').length

/** Any «+» menu shows at most 2 draft rows (unresolved first). */
// In a menu the draft row IS the menu item (it opens the draft): no separate «Відкрити», no project line, two lines.
const menuDraftRow = ({ kind, amount, state }) => {
  const parts = state.split(' · ')
  const time = parts.find((x) => /^\d{1,2}:\d{2}$/.test(x)) || ''
  return txnRow(
    { t: parts[0], s: parts.at(-1), a: `−${amount} USD`, time, ic: ICON[kind], neg: true },
    { tone: TONE[kind] },
  ).replace('class="lrow two txn"', 'role="menuitem" class="lrow two txn"')
}
const menuDraftRows = (drafts, max = 2) => byRank(drafts).slice(0, max).map(menuDraftRow).join('')
/**
 * The «Чернетки» header; from 3 drafts it gains a trailing text button «Усі чернетки (N)» (opens Фінанси at the
 * pinned rows). Its 44 px hit area comes from padding cancelled by a negative margin, so it adds no height.
 */
const menuDraftHead = (drafts) => {
  const open = drafts.filter((d) => d.kind === 'failed' || d.kind === 'unknown').length
  const all =
    drafts.length > 2
      ? `<a href="#" class="num" style="padding:14px 8px;margin:-14px -8px;font-size:13px;font-weight:600;color:var(--primary);text-decoration:none;white-space:nowrap">Усі чернетки (${drafts.length})</a>`
      : ''
  // R9-27 (r10): the header is «Чернетки» plus a count chip (its own slot), never one sentence that splits at 320.
  const chip = `<span class="pill err" style="min-height:20px;padding:0 6px;font-size:11px;border-radius:6px">${open} до перевірки</span>` // R10-18: the count says what it counts
  return `<div class="row" style="justify-content:space-between;align-items:center;gap:12px;padding:${all ? '14px' : '0'} 16px 8px"><span class="row" style="gap:8px"><span class="t-over">Чернетки</span>${chip}</span>${all}</div>`
}

/**
 * «+» with unresolved drafts off Фінанси (a quick-add FAB): the quick-add sheet keeps the role's actions; the
 * «Чернетки» section sits on top. A draft never hides other actions.
 * On Фінанси the FAB opens a new form directly. `base`: the tab screen behind the sheet.
 */
export function quickAddDrafts(
  w,
  h,
  base,
  drafts = [DRAFT.failed2, DRAFT.unknown],
  { end = false } = {},
) {
  // R6-10: from 3 drafts the phone sheet shows ONE draft row (the highest rank) + «Усі чернетки (N)», so the
  // new-action entries stay above the fold even at 320.
  const n = drafts.length > 2 ? 1 : 2
  const rows = menuDraftRows(drafts, n)
  // R7-03: every create row is above the fold at the initial detent (measure.mjs `reach`, `[data-detent-row]`).
  const acts = `<div class="group" role="group" aria-label="Дії" style="margin:8px 0 16px">${quickAddRows('ADMIN').replaceAll('<div class="lrow two"', '<div data-detent-row class="lrow two"')}</div>`
  const body = `${menuDraftHead(drafts)}${rows}${acts}`
  // R7-03: the initial detent holds the header (two lines at 320), the draft rows and all four create rows.
  const headH = drafts.length > 2 ? (w <= 320 ? 70 : 50) : 26
  const rowH = w <= 320 ? 92 : 80
  const listH = 52 + headH + n * rowH + 8 + 4 * 64 + safeBottom(w) + 24
  // R5-02: the body scrolls when the content is taller than the space under the status bar (320 × 568), and its
  // scrollport ends above the bottom safe area; measure.mjs `reach` checks every row of every sheet.
  const overlay = sheet({
    w,
    h,
    // r10: content-sized (capped under the status bar), never a hand-summed detent that drifts with the rows
    top: listH > h - safeTop(w) - 10 ? safeTop(w) + 10 : null,
    title: 'Створити',
    trail: closeBtn,
    body,
    scroll: `data-scroll-body${end ? ' data-scroll-end' : ''}`,
  })
  return draftFab(overHome(base, overlay + (end ? SCROLL_END : '')), 2, 'Створити')
}

/** R7-08 (shell-v2 Top bar «focus the search in place», the one rule): Фінанси scrolled to «Вчора»; the bar's
 * magnifier dropped the field in under the bar over the list, focused, keyboard up. The list did not move: its rows
 * are where they were before the tap. Results replace the list only once a query is typed; «Скасувати» or Esc puts
 * the field back and leaves the position as it was. */
export function searchInPlace(w, h) {
  const top = safeTop(w) + 44
  const field = `<div role="search" class="row" style="position:absolute;left:0;right:0;top:${top}px;z-index:30;gap:8px;padding:8px 8px 10px 16px;background:var(--bg);border-bottom:1px solid var(--separator)"><div class="row grow" role="searchbox" aria-label="Пошук транзакцій" style="gap:8px;height:44px;border-radius:12px;background:var(--surface);padding:0 12px;color:var(--placeholder);font-size:16px;box-shadow:0 0 0 2px var(--primary)">${icon('search', { size: 18 })}<span style="width:2px;height:22px;background:var(--primary);margin-left:-2px"></span><span>Пошук транзакцій</span></div><button type="button" class="btn ghost" style="flex:none;height:44px;padding:0 8px;font-size:17px;color:var(--primary)">Скасувати</button></div>`
  return tabScreen({
    w,
    h,
    role: 'ADMIN',
    active: '/finance',
    title: 'Фінанси',
    body: financeBody(),
    overlay: field + textKeyboard('search'),
    scrolled: 380,
  })
}
