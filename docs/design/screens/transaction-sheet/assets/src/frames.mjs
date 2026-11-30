// Frame list for the transaction sheet. Each frame = { name, w, h, dpr, html }.
// Phone frames: 375 × 812 (320 × 568 for the narrow check) at 2×; tablet / desktop at 1×.
import * as T from './transaction-sheet.mjs'

const { txSheet, FOOT, page, icon, errAlert, infoCard, txnRow, TXNS, searchField, chips, must } = T

const size = (w) =>
  w === 320
    ? [320, 568]
    : w === 375
      ? [375, 812]
      : w === 768
        ? [768, 1024]
        : w === 1024
          ? [1024, 768]
          : w === 1000
            ? [1000, 768]
            : [1440, 900]
// Use the same local system fallback in the PNG render and in all browser probes.
const offlinePage = (html, width) =>
  page(T.anon(html), { width }).replace(/<link[^>]+fonts\.(googleapis|gstatic)\.com[^>]*>/g, '')

const frame = (name, w, html) => {
  const [fw, fh] = size(w)
  return {
    name: `${name}-${w}`,
    w: fw,
    h: fh,
    dpr: w < 640 ? 2 : 1,
    html: offlinePage(html, fw),
  }
}
/** A state config → frames at the given widths. */
const at = (name, widths, cfg) =>
  widths.map((w) => {
    const [fw, fh] = size(w)
    return frame(
      name,
      w,
      txSheet({
        role: 'ADMIN',
        kind: 'EXPENSE',
        cur: 'USD',
        title: 'Нова транзакція',
        ...cfg,
        w: fw,
        h: fh,
      }),
    )
  })
// Round 3b: every class drawn; a 640–1023 cell no longer composes the 1440 body into the 400 px panel.
const ALL = [375, 768, 1440]
/** Drawn full length: a taller canvas than the device, so the whole scrolled sheet is in one image. */
const tall = (name, fh, cfg, w = 320) => {
  const html = txSheet({
    role: 'ADMIN',
    kind: 'EXPENSE',
    cur: 'USD',
    title: 'Нова транзакція',
    ...cfg,
    w,
    h: fh,
  })
  return { name: `${name}-${w}`, w, h: fh, dpr: 2, html: offlinePage(html, w) }
}

// ---------------------------------------------------------------- closed-sheet money lifecycle
// One model at every width (foundation §11): saving → saved | failed | unknown. The pill sits in the
// foundation slot (phone: above the tab bar, left of «+»; tablet / desktop: bottom-right, 24 px, 320 × 52);
// a failed / unknown draft is a pinned row at the top of the list and a dot on every «+». No toast.
// The saved row has no description, so its title is the EXPENSE category (rule: description → category → kind).
const OPT_ROW = {
  day: 'Сьогодні',
  t: 'Оплата послуги',
  s: 'Витрата',
  a: '−1 250,50 USD',
  time: '14:32',
  ic: 'receipt',
  neg: true,
  att: true,
}
// Foundation change request: amounts in the pill and the pinned row carry the sign of the kind.
const signed = (html) => html.replace(/(?<![−+])1 250,50 USD/g, '−1 250,50 USD')
// Status in --muted-fg (the meta line), never a dimmed row.
const optimisticRow = (x, opt = {}) =>
  txnRow({ ...x, tag: 'Зберігаємо…' }, opt).replace(
    'class="lrow two txn"',
    'class="lrow two txn" aria-busy="true"',
  )
const savedRow = (x, opt = {}) => txnRow(x, opt)
/** Insert before the first «Сьогодні» day header (phone `sechead ` or tablet `sechead`); throws when absent. */
const TODAY = /<div class="sechead\s*"><span class="t-over">Сьогодні<\/span><\/div>/
const beforeToday = (html, ins) => {
  if (!TODAY.test(html)) throw new Error('beforeToday: «Сьогодні» header not found')
  return html.replace(TODAY, (m) => ins + m)
}
function phoneList(rows, pinned = '') {
  // R4-25: the foundation Фінанси body (pinDrafts position): pinned rows right before the first day header,
  // a new optimistic row first in the first day group.
  const out = beforeToday(T.financeBody('ADMIN'), pinned)
  return rows
    ? out.replace(
        /(<div class="sechead\s*">[\s\S]*?<\/div>)(<div class="group"[^>]*>)/,
        `$1$2${rows}`,
      )
    : out
}
/** The phone pill restyled into the tablet / desktop slot. */
const toWide = (p) =>
  p
    .replace(
      /position:absolute;left:12px;right:\d+px;bottom:\d+px;z-index:44;height:56px;border-radius:16px/,
      'position:absolute;left:auto;right:104px;bottom:24px;z-index:80;width:320px;height:52px;border-radius:14px',
    )
    // R4-13: a sibling «Повторити» rides 8 px above the wide pill
    .replace(
      /position:absolute;left:12px;bottom:\d+px;z-index:44;height:44px/,
      'position:absolute;right:24px;bottom:84px;z-index:80;height:44px',
    )
const DOT =
  '<i aria-hidden="true" style="position:absolute;top:-4px;right:-4px;width:10px;height:10px;border-radius:50%;background:var(--destructive);box-shadow:0 0 0 2px var(--bg)"></i>'
const TONE = { failed: 'var(--destructive)', unknown: 'var(--warning)' }
const STATE = {
  failed: 'Не збережено · Витрата',
  unknown: 'Результат невідомий · Витрата',
  inflight: 'Зберігаємо… · Витрата',
}
// M15: the send time in the pinned row and the pill. Foundation v2 has the `{time}` slot in both and in
// their accessible names (change request 8.8 adopted), so the screen no longer patches them.
const SENT = '14:32'
const sentRows = (html) => html
const sentPill = (html) => html
/** The pill of a closed create; a pinned draft (failed / unknown) carries its send time. */
const pillFor = (w, step) => {
  const p = signed(T.moneyPill(w, STEP_PILL[step]))
  return draft(step) ? sentPill(p, step) : p
}
/** Desktop: the pinned draft is a 40 px full-width first row of the table (prims-viz draftsDesktop). */
/**
 * R5-02: a pinned draft row spans exactly the table's own columns (the `<th>` count, «…» included). A larger
 * colspan in a `table-layout:fixed` table adds phantom columns and squeezes «Опис» out.
 */
const pinTable = (html, k) => {
  const head = /<thead><tr>([\s\S]*?)<\/tr><\/thead>/.exec(html)
  if (!head) throw new Error('pinTable: no table header')
  const cols = (head[1].match(/<th\b/g) || []).length
  return must(html, '<tbody>', `<tbody>${pinnedTr(k, cols)}`)
}
const pinnedTr = (k, cols) => {
  // inflight (keyless create): no tone, the foundation's neutral edge and a spinner, as its phone row.
  const t = TONE[k] ?? 'var(--muted-fg)'
  const mix = (p) => (TONE[k] ? `color-mix(in oklch, ${t} ${p}%, transparent)` : 'transparent')
  const btn = TONE[k] ? `;background:${mix(18)};border-color:${mix(45)}` : ''
  return `<tr${TONE[k] ? '' : ' aria-busy="true"'}><td colspan="${cols}" style="padding:0;max-width:none;background:${mix(7)};box-shadow:inset 2px 0 0 ${t}"><div class="row" style="gap:10px;height:40px;padding:0 8px 0 12px"><span style="color:${t};display:grid">${icon(TONE[k] ? 'file-pen' : 'loader-circle', { size: 16 })}</span><span class="num" style="font-weight:600;white-space:nowrap">−1 250,50 USD${TONE[k] ? ` <span class="muted" style="font-weight:400">· ${SENT}</span>` : ''}</span><span class="grow muted trunc">${STATE[k]}</span><button type="button" class="btn sm secondary" aria-label="Відкрити чернетку −1 250,50 USD${TONE[k] ? `, надіслано о ${SENT}` : ''}" style="height:28px;font-size:13px;padding:0 12px${btn}">Відкрити</button></div></td></tr>`
}
const STEP_PILL = { saving: 'inflight', saved: 'saved', failed: 'failed', unknown: 'unknown' }
const draft = (step) => step === 'failed' || step === 'unknown'

function closedState(step, w, extra = null) {
  // `extra`: another write's saved row (R5-03), first in its day group; never selected.
  if (w < 640) {
    const row =
      step === 'saving'
        ? optimisticRow(OPT_ROW)
        : step === 'saved'
          ? savedRow(OPT_ROW)
          : extra
            ? savedRow(extra)
            : ''
    const pinned = draft(step) ? sentRows(signed(T.pinnedRows([T.DRAFT[step]]))) : ''
    const html = T.tabScreen({
      w,
      h: size(w)[1], // 320 × 568, not 812 (R5-04)
      role: 'ADMIN',
      active: '/finance',
      title: 'Фінанси',
      body: phoneList(row, pinned),
      overlay: pillFor(w, step).replace(
        /right:\d+px/,
        step === 'saved' ? 'right:12px' : 'right:92px',
      ),
    })
    return draft(step) ? T.MF.draftFab(html) : html
  }
  if (w < 1024) {
    // Tablet 640–1023: one list pane; the pinned row sits above «Сьогодні», the dot on the rail «+».
    // R5-10: tablet rows carry the «…» slot (foundation R2-30), the injected one too
    const M = { menu: true }
    const row =
      step === 'saving'
        ? optimisticRow(OPT_ROW, M)
        : step === 'saved'
          ? savedRow(OPT_ROW, M)
          : extra
            ? savedRow(extra, M)
            : ''
    const pinned = draft(step)
      ? sentRows(signed(T.pinnedRows([T.DRAFT[step]], { menu: true })))
      : ''
    let html = T.tablet({ w, h: 1024, role: 'ADMIN', overlay: toWide(pillFor(375, step)) })
      .replace('overflow:hidden;margin-bottom:20px', 'overflow:hidden;margin-bottom:92px')
      .replace(TODAY, (m) => pinned + m)
      .replace('<div class="group" style="margin:0 12px">', `$&${row}`)
    if (draft(step)) {
      // foundation v2 rail «+» (tablet.mjs createBtn): role="button", label «Створити»
      const re =
        /<div role="button" aria-label="Створити" (aria-haspopup="dialog" )?style="(width:52px;height:52px;border-radius:16px;[^"]*)">([\s\S]*?)<\/div>/
      if (!re.test(html)) throw new Error('rail «+» not found')
      html = html.replace(
        re,
        `<div role="button" aria-label="Створити, 1 чернетка потребує уваги" $1style="position:relative;$2">$3${DOT}</div>`,
      )
    }
    return html
  }
  // R4-21: the optimistic / saved row is a foundation table row (`rows`), so it has the reserved «…» slot and
  // its amount lines up with the column; a draft is the full-width pinned row above the table rows.
  const opt = step === 'saving' || step === 'saved'
  const rows = opt
    ? [
        [
          '11.11',
          'Оплата послуги',
          'Витрата',
          'Альфа',
          true,
          '−1 250,50 USD',
          false,
          step === 'saving' ? 'Зберігаємо…' : undefined,
        ],
        ...T.ROWS,
      ]
    : extra
      ? [['11.11', extra.t, 'Витрата', 'Альфа', true, extra.a, false], ...T.ROWS]
      : T.ROWS
  let html = must(
    must(
      T.desktop({ w, h: 900, role: 'ADMIN', rows, overlay: toWide(pillFor(375, step)) }),
      'padding:20px 24px 24px;',
      'padding:20px 24px 100px;',
    ),
    '<tr data-row aria-selected="true" style="background:var(--raised)">',
    step === 'saving' ? '<tr data-row aria-busy="true">' : '<tr data-row>',
  )
  if (!opt) html = pinTable(html, step)
  if (draft(step))
    html = html
      .replace(
        '<span class="btn primary" style="height:36px',
        '<span class="btn primary" aria-label="Нова транзакція, 1 чернетка потребує уваги" style="position:relative;height:36px',
      )
      .replace('C</span></span></header>', `C</span>${DOT}</span></header>`)
  return html
}

/** Another write's saved create (R5-03): −320,00 USD «Хостинг», in today's group. */
const SAVED_320 = { ...OPT_ROW, t: 'Хостинг', a: '−320,00 USD', time: '14:35' }
/** A timed success floats above the persistent draft and leaves an ordinary saved row. */
function savedOverUnresolved(w) {
  const html = closedState('failed', w, SAVED_320)
  const receipt = T.moneyPill(w < 640 ? w : 375, 'saved', { amount: '320,00', lift: 64 })
  const padded =
    w < 640
      ? html
      : html
          .replace('overflow:hidden;margin-bottom:92px', 'overflow:hidden;margin-bottom:156px')
          .replace('padding:20px 24px 100px;', 'padding:20px 24px 172px;')
  return append(
    padded,
    w < 640
      ? receipt.replace(/right:\d+px/, 'right:12px')
      : toWide(receipt).replace('bottom:24px', 'bottom:84px'),
  )
}

/** The queue control is a sibling of the active result and counts the hidden write. */
function queueUnresolved(w) {
  const html = closedState('failed', w)
  const button = T.moneyPill(w < 640 ? w : 375, 'failed', { more: 1 }).match(
    /<button type="button" data-float aria-haspopup="dialog"[^>]*>Ще 1<\/button>/,
  )?.[0]
  if (!button) throw new Error('Queue control missing')
  return append(
    html,
    w < 640
      ? button.replace(/right:\d+px/, 'right:12px')
      : button
          .replace(/right:\d+px;bottom:\d+px;z-index:44/, 'right:24px;bottom:24px;z-index:80')
          .replace('height:56px', 'height:52px'),
  )
}
function listFrames() {
  const W3 = [375, 768, 1440]
  const name = {
    saving: 'optimistic-row',
    saved: 'saved',
    failed: 'rollback',
    unknown: 'unknown-closed',
  }
  return Object.keys(name).flatMap((step) =>
    W3.map((w) => frame(name[step], w, closedState(step, w))),
  )
}

// ---------------------------------------------------------------- confirm (dirty close)
function dirtyClose(w, h) {
  const base = txSheet({
    role: 'ADMIN',
    kind: 'EXPENSE',
    cur: 'USD',
    title: 'Нова транзакція',
    amount: '1 250,50',
    receipt: 'done',
    category: 0,
    w,
    h,
  })
  const DC = {
    id: 'dc',
    title: 'Вийти без збереження?',
    desc: 'Сума −1 250,50 USD і чек не збережуться.',
    keep: 'Залишитися',
    action: 'Вийти',
  }
  // Phone: the foundation action sheet, bottom at the safe-area inset + 8 (under the home indicator).
  if (w < 640)
    return append(base, T.MF.actionConfirm(w, { ...DC, cancel: DC.keep, overSheet: true }))
  return append(base, dialog(w, DC))
}
/**
 * Puts an overlay last inside the device, but under the home indicator when the device has one, so
 * an action sheet never covers it (the foundation's overHome).
 */
const append = (html, over) =>
  html.includes('<div class="homebar">')
    ? html.replace('<div class="homebar">', `${over}<div class="homebar">`)
    : html.replace(/<\/div>\s*$/, `${over}</div>`)
/**
 * Tablet / desktop confirm: the foundation's 440 px alert dialog (R3-02, R3-10), `--scrim` over everything; 44 px buttons under `(pointer: coarse)`, 36 px under a
 * fine pointer (foundation.md: density follows the pointer, not the width). The width test below only stands
 * in for the pointer in a static drawing: 768 is drawn as a touch tablet, 1440 as a mouse desktop.
 */
function dialog(w, { id, title, desc, keep, action }) {
  const bh = w < 1024 ? 44 : 36
  return `<div style="position:absolute;inset:0;background:var(--scrim);z-index:95"></div><div role="alertdialog" aria-modal="true" aria-labelledby="${id}-t" aria-describedby="${id}-d" style="position:absolute;z-index:96;left:50%;top:50%;transform:translate(-50%,-50%);width:440px;padding:24px;border-radius:var(--r-xl);background:var(--popover);border:1px solid var(--border)"><div id="${id}-t" class="t-head num">${title}</div><div id="${id}-d" class="t-sub muted num" style="margin-top:6px">${desc}</div><div class="row" style="gap:8px;justify-content:flex-end;margin-top:20px;flex-wrap:wrap"><span class="btn sm secondary" role="button" data-initial-focus style="height:${bh}px;box-shadow:0 0 0 2px var(--bg),0 0 0 4px var(--primary)">${keep}</span><span class="btn sm" role="button" style="height:${bh}px;background:var(--destructive-solid);color:#fff">${action}</span></div></div>`
}

// ---------------------------------------------------------------- discard a kept draft (asks first)
const DISCARD = {
  id: 'dd',
  title: 'Видалити чернетку −1 250,50 USD?',
  desc: 'Сума, поля й чек зникнуть. Цю дію не можна скасувати.',
  keep: 'Залишити',
  action: 'Видалити',
}
function confirmDiscard(w, h) {
  const base = txSheet({
    ...definite(),
    role: 'ADMIN',
    kind: 'EXPENSE',
    cur: 'USD',
    title: 'Нова транзакція',
    w,
    h,
  })
  const over =
    w < 640
      ? T.MF.actionConfirm(w, {
          ...DISCARD,
          cancel: DISCARD.keep,
          overSheet: true,
          focusCancel: true,
        })
      : dialog(w, DISCARD)
  return append(base, over)
}

// ---------------------------------------------------------------- kind picker
/** Position a picker in the overlay layer after the real anchor and fonts have laid out. */
function anchoredPicker(html, anchor, selector) {
  return append(
    html,
    `<script>
    document.fonts.ready.then(() => {
      const picker = document.querySelector('${selector}')
      const field = document.getElementById('${anchor}')
      const frame = picker.offsetParent.getBoundingClientRect()
      const box = field.getBoundingClientRect()
      const below = frame.bottom - box.bottom - 16
      const above = box.top - frame.top - 16
      const placeBelow = picker.scrollHeight <= below || below >= above
      picker.style.maxHeight = Math.min(360, Math.max(0, placeBelow ? below : above)) + 'px'
      picker.style.overflowY = 'auto'
      picker.style.top = (placeBelow ? box.bottom - frame.top + 8 : box.top - frame.top - 8 - picker.offsetHeight) + 'px'
      picker.style.left = Math.max(8, Math.min(box.left - frame.left, frame.width - picker.offsetWidth - 8)) + 'px'
      picker.dataset.placed = placeBelow ? 'below' : 'above'
    })
  </script>`,
  )
}

function datePicker(w) {
  const [width, height] = size(w)
  const html = w < 1024 ? T.r1.datepickerTablet(w, height) : T.r1.datepickerDesktop(w, height)
  const pop = T.cutBlock(html, '<div role="dialog" data-datepop').replace(
    /position:absolute;[^;]+;[^;]+;z-index:75/,
    'position:absolute;z-index:80',
  )
  return anchoredPicker(
    txSheet({
      w: width,
      h: height,
      role: 'ADMIN',
      kind: 'EXPENSE',
      cur: 'USD',
      title: 'Нова транзакція',
      amount: '1 250,50',
      receipt: 'done',
      over: pop,
    }),
    'tx-date',
    '[data-datepop]',
  )
}

function moneyConfirm(w) {
  const base = {
    role: 'ADMIN',
    kind: 'EXPENSE',
    adminEdit: true,
    edit: true,
    cur: 'USD',
    title: 'Редагування',
    amount: '1 250,00',
    note: 'Оренда офісу',
    receipt: 'done',
  }
  const desc =
    '<div>Оренда офісу, 11.11.2026</div><dl style="display:inline-grid;grid-template-columns:auto auto;gap:4px 12px;margin:8px 0 0;text-align:left"><dt class="muted">Було</dt><dd class="num" style="margin:0;white-space:nowrap"><s>−1 200,00 USD</s></dd><dt class="muted">Стане</dt><dd class="num" style="margin:0;white-space:nowrap;color:var(--fg);font-weight:600">−1 250,00 USD</dd></dl>'
  const title = 'Змінити суму?'
  const action = 'Зберегти зміну'
  const cancel = 'Повернутися до форми'
  const over =
    w < 640
      ? T.MF.actionConfirm(w, {
          id: 'me',
          title,
          desc,
          action,
          cancel,
          ink: 'var(--primary)',
          overSheet: true,
          focusCancel: true,
        })
      : `<div class="scrim" style="z-index:95"></div><div role="alertdialog" aria-modal="true" aria-labelledby="me-t" aria-describedby="me-d" style="position:absolute;z-index:96;inset:50% auto auto 50%;transform:translate(-50%,-50%);width:440px;max-width:calc(100% - 32px);padding:24px;border-radius:var(--r-xl);background:var(--popover);border:1px solid var(--border)"><div id="me-t" class="t-head">${title}</div><div id="me-d" class="t-sub muted" style="margin-top:8px">${desc}</div><div class="row" style="justify-content:flex-end;gap:8px;margin-top:24px"><button type="button" class="btn secondary" data-initial-focus>${cancel}</button><button type="button" class="btn primary">${action}</button></div></div>`
  return at('edit-confirm-money', [w], { ...base, over })[0]
}

function kindPicker(w, h) {
  const opts = [
    ['EXPENSE', 'Витрата', 'arrow-up-right', 'Оренда, сервіси, збори'],
    ['ADMIN_INCOME', 'Дохід', 'arrow-down-left', 'Оплата від клієнта за проєкт'],
    ['SALARY', 'Зарплата', 'wallet', 'Частина зарплати співробітника'],
    ['ADMIN_TRANSFER', 'Переказ', 'arrow-left-right', 'Між адміністраторами'],
    ['DIVIDEND', 'Дивіденди', 'landmark', 'Дивіденд адміністратору з рахунку компанії'],
  ]
  const row = ([, l, ic, sub], i) =>
    `<div class="lrow" role="option" aria-selected="${i === 0}" style="--inset:60px;min-height:56px"><div class="lead" style="width:32px;height:32px;border-radius:9px">${icon(ic, { size: 18 })}</div><div class="grow col" style="gap:1px;min-width:0"><div class="t-body trunc" style="${i === 0 ? 'font-weight:600' : ''}">${l}</div><div class="t-foot muted">${sub}</div></div>${i === 0 ? `<span style="color:var(--primary)">${icon('check', { size: 20, stroke: 2.6 })}</span>` : ''}</div>`
  const base = {
    role: 'ADMIN',
    kind: 'EXPENSE',
    cur: 'USD',
    title: 'Нова транзакція',
    amount: '1 250,50',
    receipt: 'done',
    category: 0,
    w,
    h,
  }
  if (w < 640) {
    const body = `<div role="listbox" aria-label="Тип"><div class="group">${opts.map(row).join('')}</div></div>`
    const over = T.sheet({ w, h, top: Math.round(h * 0.42), title: 'Тип', trail: T.closeBtn, body })
    return txSheet({ ...base, over })
  }
  const box = (inner) =>
    `<div role="listbox" aria-label="Тип" data-kindpop style="position:absolute;z-index:80;width:300px;padding:6px;border-radius:12px;background:oklch(0.22 0.004 85);border:1px solid var(--border);box-shadow:0 16px 40px oklch(0 0 0 / 0.5)">${inner}</div>`
  // Coarse pointer (tablet): the same popover, 56 px rows with the subtitle, no key hints.
  if (w < 1024)
    return anchoredPicker(
      txSheet({
        ...base,
        over: box(
          `<div class="group" style="margin:0;background:none;border:0">${opts.map(row).join('')}</div>`,
        ),
      }),
      'tx-kind',
      '[data-kindpop]',
    )
  const fine = opts
    .map(
      ([, l, ic], i) =>
        `<div role="option" aria-selected="${i === 0}" class="row" style="gap:10px;height:36px;padding:0 10px;border-radius:8px;font-size:14px;${i === 0 ? 'background:var(--raised)' : ''}"><span class="muted">${icon(ic, { size: 16 })}</span><span class="grow">${l}</span>${T.kbd(String(i + 1))}</div>`,
    )
    .join('')
  return anchoredPicker(txSheet({ ...base, over: box(fine) }), 'tx-kind', '[data-kindpop]')
}

// ---------------------------------------------------------------- cascade (admin edit)
// The first row is this transaction; every value is «<amount> <CODE>», never a bare «—».
function cascade({ blocked = false, mode = '' } = {}) {
  const head = `<div class="row" style="min-height:40px;padding:0 14px"><span class="t-over">Що зміниться</span></div>`
  if (mode === 'loading')
    return `<div class="group" style="margin:0" aria-busy="true">${head}<div role="status" class="row t-foot muted" style="gap:8px;padding:10px 14px;border-top:1px solid var(--separator)">${icon('loader-circle', { size: 16 })}Перераховуємо пов’язані виплати…</div>${[0, 1, 2].map(() => `<div class="col" style="gap:6px;padding:10px 14px;border-top:1px solid var(--separator)">${T.sk(180, 12)}${T.sk(140, 12)}</div>`).join('')}</div>`
  if (mode === 'error')
    return `<div class="group" style="margin:0">${head}<div role="alert" id="pv-e" class="row" style="gap:8px;padding:8px 8px 8px 14px;border-top:1px solid var(--separator)"><span style="color:var(--destructive);display:grid">${icon('circle-alert', { size: 16 })}</span><span class="grow t-foot">Перегляд недоступний. Спробуйте ще раз</span><span class="btn sm secondary" role="button" style="height:44px">${icon('rotate-cw', { size: 16 })}Повторити</span></div></div>`
  const stale =
    mode === 'stale'
      ? `<div role="alert" id="st-e" class="col" style="gap:8px;padding:10px 14px;border-top:1px solid var(--separator);background:oklch(0.2 0.04 85)"><span class="row t-foot" style="gap:8px;align-items:flex-start"><span style="color:var(--warning);display:grid;margin-top:1px">${icon('circle-alert', { size: 16 })}</span>Дані змінилися після попереднього перегляду. Оновіть його і збережіть ще раз</span><span class="btn sm secondary" role="button" style="height:44px;align-self:flex-start">${icon('refresh-cw', { size: 16 })}Оновити перегляд</span></div>`
      : ''
  const rows = [
    ['Ця транзакція · Дохід', '1 200,00 USD', '1 250,50 USD'],
    blocked
      ? [
          'Частка · Адміністратор 1 (10%)',
          '120,00 USD',
          null,
          'err',
          'Входить у заявку на виплату, суму не можна змінити',
        ]
      : ['Частка · Адміністратор 1 (10%)', '120,00 USD', '125,05 USD'],
    ['Частка · Адміністратор 2 (5%)', '60,00 USD', '62,53 USD'],
    ['Рахунок · клієнт проєкту «Альфа»', '1 200,00 USD', null, 'warn', 'Потрібна ручна звірка'],
  ]
  const item = ([t, from, to, tone, why]) => {
    const val = to
      ? `<span class="muted">${from} →</span> <b${mode === 'stale' ? ' style="font-weight:500"' : ''}>${to}</b>`
      : `<b>${from}</b> <span class="muted">Залишиться без змін</span>`
    const cap = why
      ? `<span class="t-cap" style="color:var(--${tone === 'err' ? 'destructive' : 'warning'})">${why}</span>`
      : ''
    // R4-23: a stale preview's rows are muted until «Оновити перегляд» refreshes them (they may be wrong)
    return `<div class="col" style="gap:2px;padding:10px 14px;border-top:1px solid var(--separator)${mode === 'stale' ? ';color:var(--muted-fg)' : ''}"><span class="t-foot" style="font-weight:500">${t}</span><span class="num t-foot">${val}</span>${cap}</div>`
  }
  return `<div class="group" style="margin:0">${head}${stale}${rows.map(item).join('')}</div>`
}
const ADMIN_EDIT = {
  title: 'Редагування',
  subtitle: 'Дохід · було +1 200,00 USD',
  edit: true,
  adminEdit: true,
  kind: 'ADMIN_INCOME',
  amount: '1 250,50',
  receipt: 'done',
  extra: cascade(),
  footer: (fine) => FOOT.save(fine, 'Зберегти зміни'),
}
const definite = () => ({
  amount: '1 250,50',
  receipt: 'done',
  category: 0,
  lead: 'Згорнути',
  alert: errAlert(
    'Транзакцію не надіслано',
    'Немає з’єднання. Нічого не збережено; сума й чек залишились у формі.',
  ),
  footer: FOOT.retry(),
})
/** Save unavailable (blocked, stale or loading preview): a flat muted fill, never a dimmed primary. */
const blockedSave = (fine, by = 'ab-e') =>
  `<span class="btn" role="button" aria-disabled="true" aria-describedby="${by}" style="width:100%;background:var(--secondary);color:var(--muted-fg);box-shadow:none">Зберегти зміни${fine ? T.kbd('⌘↵') : ''}</span>`

// ---------------------------------------------------------------- edit lifecycle (M2, M3)
// An edit is never a pinned draft and never puts a dot on «+»: its outcome sits on the edited row (the
// finance list's row marker) and in the pill, named by kind and the signed new amount. While unknown the
// row still shows the server's last known value (+1 200,00); the pill names what was sent (+1 250,50).
const EDIT_ROW = { ...TXNS[1], s: 'Дохід · Проєкт «Альфа»', a: '+1 200,00 USD', att: true }
// The row marker per edit step (M24): busy while a request or a refetch runs; the amount stays the server's
// last known value until the outcome is known.
const MARK = {
  saving: ['Зберігається…', false, true],
  unknown: ['Перевіряємо…', true, true],
  failed: ['Зміни не збережено', true, false],
  check: ['Перевірте транзакцію', true, false],
  'refetch-failed': ['Перевірте транзакцію', true, false],
}
const markedRow = (step, opt = {}) => {
  if (step === 'resolved') return txnRow({ ...EDIT_ROW, a: '+1 250,50 USD' }, opt)
  if (step === 'attached' || step === 'details-saved') return txnRow(EDIT_ROW, opt)
  const [tag, warn, busy] = MARK[step]
  const row = txnRow({ ...EDIT_ROW, tag, warn }, opt)
  // R4-24: a busy marker carries the spinner on every class (the desktop one already does)
  return busy
    ? must(
        must(row, 'class="lrow two txn"', 'class="lrow two txn" aria-busy="true"'),
        `>${tag}`,
        `><span aria-hidden="true" style="display:inline-grid;vertical-align:-2px;margin-right:4px">${icon('loader-circle', { size: 13 })}</span>${tag}`,
      )
    : row
}
// Edit pills that are not the foundation's two (saved, unknown): the foundation pill, retitled.
const EDIT_PILL = {
  saving: ['inflight', 'Зберігаємо зміни…', 'Зберігаємо зміни'],
  failed: ['failed', 'Зміни не збережено', 'Зміни не збережено'],
  check: ['unknown', 'Перевірте транзакцію', 'Перевірте транзакцію'],
  'refetch-failed': ['unknown', 'Не вдалося перевірити', 'Не вдалося перевірити зміни'],
}
const SUB = 'Дохід +1 250,50 USD'
// Foundation v2 pill anatomy (money-form `pillText`): a bold title, then a caption of muted meta and a tinted
// «Відкрити». The edit pills keep that anatomy and change only the words; a miss throws.
const PILL_TEXT =
  /(<span class="num" style="font-size:13px;font-weight:600;white-space:nowrap">)[^<]*<\/span><span class="t-cap">(?:<span[^>]*>[^<]*<\/span>)*<\/span>/
const setText = (p, title, meta, status = '') => {
  if (!PILL_TEXT.test(p)) throw new Error('setText: pill text not found')
  return p.replace(
    PILL_TEXT,
    `$1${title}</span><span class="t-cap"><span class="muted num" style="white-space:nowrap">${meta} · </span><span style="color:var(--primary);font-weight:600">Відкрити</span></span>${status ? `<span role="status" style="${T.SR}">${status}</span>` : ''}`,
  )
}
const setName = (p, name) => {
  if (!/aria-label="[^"]*"/.test(p)) throw new Error('setName: aria-label not found')
  return p.replace(/aria-label="[^"]*"/, `aria-label="${name}"`)
}
const retitle = (w, step) => {
  const [kind, title, status] = EDIT_PILL[step]
  // R5-06: the send time only on a sent edit whose outcome is open (not saved, check); never while saving.
  const timed = step !== 'saving'
  const amount = w < 360 ? '+1 250,50 USD' : SUB
  const sub = timed ? `${amount} · 14:32` : amount
  let p = setText(
    T.moneyPill(w, kind).replace(/<span role="status" style="[^"]*">[^<]*<\/span>/, ''),
    title,
    sub,
    status,
  )
  p = setName(
    p,
    `${status}: дохід +1 250,50 USD${timed ? ', надіслано о\u00a014:32' : ''}. Відкрити`,
  )
  // R4-13: the whole pill stays ONE button (foundation pill); «Повторити» is a sibling 44 px control in the same
  // slot, 8 px above the pill, never inside its box. The pill opens the row; «Повторити» reruns the refetch.
  if (step === 'refetch-failed') {
    const m = /bottom:(\d+)px/.exec(p)
    const l = /left:(\d+)px;right:(\d+)px/.exec(p)
    if (!m || !l) throw new Error('retitle: pill slot not found')
    p += `<span class="btn sm secondary" role="button" style="position:absolute;left:${l[1]}px;bottom:${+m[1] + 56 + 8}px;z-index:44;height:44px;gap:6px">${icon('rotate-cw', { size: 16 })}Повторити</span>`
  }
  return p
}
const editPill = (w, step) => {
  if (EDIT_PILL[step]) return retitle(w, step)
  // R4-16: attach / replace closes on a saved PATCH; its result is the saved pill «Чек прикріплено».
  if (step === 'details-saved') return editSnackbar(w, 'Зміни збережено', true)
  if (step === 'attached') return editSnackbar(w, 'Чек прикріплено')
  if (step === 'resolved') return editSnackbar(w, 'Зміни збережено')

  const p = T.moneyPill(w, 'unknown')
  // R3-35: one line each, at 320 too. Below 360 the ✕ leaves ~130 px: the amount alone.
  const strip = (h) => h.replace(/<span role="status" style="[^"]*">[^<]*<\/span>/, '')
  return setName(
    setText(
      strip(p),
      'Невідомо, чи збережено зміни',
      `${SUB} · 14:32`,
      'Невідомо, чи збережено зміни',
    ),
    'Невідомо, чи збережено зміни: дохід +1 250,50 USD, надіслано о\u00a014:32. Відкрити',
  )
}

function editSnackbar(w, message, undo = false) {
  return T.moneyPill(w, 'saved')
    .replace(/Збережено <span style="white-space:nowrap">[^<]*<\/span>/, message)
    .replace('>Відкрити</button>', undo ? '>Скасувати</button>' : '>Відкрити</button>')
}
/** The detail pane for the edited income (tablet 900–1023), in the foundation pane's anatomy. */
const editDetail = (x) =>
  `<section aria-label="Деталі транзакції" class="grow col" style="background:var(--bg);min-width:0"><div class="row" style="height:56px;padding:0 8px 0 20px;border-bottom:1px solid var(--border);flex:none"><div class="grow t-head">Транзакція</div></div><div class="col" style="gap:10px;padding:20px"><div class="t-sub" style="font-weight:600">${x.t}</div><div class="num" style="font-size:28px;font-weight:700">${x.a}</div>${x.tag ? `<span class="pill${x.warn ? ' warn' : ''}" style="align-self:flex-start">${x.tag}</span>` : ''}<div class="t-foot muted">Дохід · Проєкт «Альфа» · 11 листопада · 11:05</div></div></section>`
function editClosed(step, w) {
  const [, h] = size(w)
  if (w < 640)
    return T.tabScreen({
      w,
      h,
      role: 'ADMIN',
      active: '/finance',
      title: 'Фінанси',
      body: T.financeBody('ADMIN').replace(txnRow(TXNS[1]), markedRow(step)),
      overlay: editPill(w, step).replace(
        /right:\d+px/,
        /^(attached|resolved|details-saved)$/.test(step) ? 'right:12px' : 'right:92px',
      ),
    })
  // R5-01: every tablet branch sits inside `w < 1024`; desktop falls through to the sidebar shell below.
  if (w < 1024) {
    // R4-14: at 900–1023 (two panes) the edited row is the selected one (R2-03: the selected row IS the detail
    // record) and the detail pane shows that income with the same marker; the pill stays in its slot.
    if (w >= 900) {
      const [tag, warn] = MARK[step] ?? []
      const x =
        step === 'resolved' ? { ...EDIT_ROW, a: '+1 250,50 USD' } : { ...EDIT_ROW, tag, warn }
      const rows = T.TXNS.map((r, i) => (i === 1 ? x : r))
      return T.tablet({
        w,
        h,
        role: 'ADMIN',
        overlay: toWide(editPill(375, step)),
        list: T.txnPane(T.txnGroups(true, { rows, selected: 1 })),
        detail: editDetail(x),
      })
    }
    // tablet rows carry the «…» slot (foundation R2-30)
    return must(
      T.tablet({ w, h, role: 'ADMIN', overlay: toWide(editPill(375, step)) }),
      txnRow(TXNS[1], { menu: true }),
      markedRow(step, { menu: true }),
    )
  }
  // The same marker as the phone row (MARK), inline after the title.
  const [tag, warn, busy] = MARK[step] ?? []
  const mark = tag
    ? `<span class="pill${warn ? ' warn' : ''}" style="height:20px;font-size:11px;gap:4px${warn ? '' : ';color:var(--muted-fg)'}">${busy ? icon('loader-circle', { size: 11 }) : ''}${tag}</span>`
    : ''
  // the list's end clears the pill; the refetch-failed pill is two rows tall
  const pad = step === 'refetch-failed' ? 148 : 100
  // The edited income leads the foundation table (`rows`; the first row is the selected one).
  const rows = [
    [
      '11.11',
      'Оплата від клієнта',
      'Дохід',
      'Альфа',
      true,
      step === 'resolved' ? '+1 250,50 USD' : '+1 200,00 USD',
      true,
    ],
    ...T.ROWS.filter((r) => r !== T.ROWS[1]),
  ]
  const html = must(
    T.desktop({ w, h, role: 'ADMIN', rows, overlay: toWide(editPill(375, step)) }),
    'padding:20px 24px 24px;',
    `padding:20px 24px ${pad}px;`,
  )
  const out = html
    .replace(/(<span class="slot-status"[^>]*>)/, `$1${mark}`)
    .replace(
      '<tr data-row aria-selected="true" style="background:var(--raised)">',
      `<tr data-row aria-selected="true"${busy ? ' aria-busy="true"' : ''} style="background:var(--raised)">`,
    )
  if (mark && !out.includes(mark)) throw new Error('editClosed: desktop row title not found')
  return out
}

// ---------------------------------------------------------------- keyless create (before Task 1.1)
const KEYLESS = {
  amount: '1 250,50',
  receipt: 'done',
  lead: 'Згорнути',
  locked: true,
  alert: errAlert(
    'Невідомо, чи транзакцію збережено',
    'Відповідь не надійшла. Форма й чек залишились. Перевірте список: якщо транзакції там немає, її можна створити ще раз.',
    85,
  ),
  footer: `<span class="btn primary" role="button" aria-haspopup="dialog" style="width:100%">${icon('list', { size: 18 })}Перевірити список</span>${T.discardBtn}`,
}
/** Keyless create in flight, sheet closed (M24): the in-flight pill and a pinned «Зберігаємо…» row; no list row. */
function keylessSaving(w) {
  const pinned = sentRows(signed(T.pinnedRows([T.DRAFT.inflight])))
  // Foundation v2 in-flight pill as drawn: «Зберігаємо −1 250,50 USD…» · «Відкрити» (no send time while in flight).
  const pill = T.moneyPill(w < 640 ? w : 375, 'inflight')
  // Tablet: the pinned row above «Сьогодні»; desktop: a 40 px first table row (as closedState). No dot:
  // a write in flight needs no attention.
  if (w >= 1024)
    return pinTable(
      must(
        must(
          T.desktop({ w, h: 900, role: 'ADMIN', overlay: toWide(pill) }),
          'padding:20px 24px 24px;',
          'padding:20px 24px 100px;',
        ),
        '<tr data-row aria-selected="true" style="background:var(--raised)">',
        '<tr data-row>',
      ),
      'inflight',
    )
  if (w >= 640)
    return beforeToday(T.tablet({ w, h: 1024, role: 'ADMIN', overlay: toWide(pill) }), pinned)
  return T.tabScreen({
    w,
    h: 812,
    role: 'ADMIN',
    active: '/finance',
    title: 'Фінанси',
    body: phoneList('', pinned),
    overlay: pill,
  })
}
/**
 * Tablet / desktop: the foundation's 560 px dialog «Нові записи» (shell-v2 §4: "a centred 560 px dialog
 * «Нові записи» over the side panel; the panel stays mounted and keeps the draft"), lifted from
 * prims-viz checkDialog. Under a coarse pointer (768) its buttons are 44 px and the Esc hint is dropped.
 */
function checkDialogWide(w) {
  // Foundation v2 draws both widths itself (checkDialogTablet: 600 px, 44 px controls, no key hints).
  const html = w >= 1024 ? T.checkDialog(1440, 900) : T.checkDialogTablet(768, 1024)
  const start = '<div style="position:absolute;inset:0;background:var(--scrim);z-index:80"></div>'
  const end = 'Є в списку: закрити чернетку</button></div></div>'
  const a = html.indexOf(start)
  const b = html.indexOf(end, a)
  if (a < 0 || b < 0) throw new Error('checkDialogWide: foundation dialog not found')
  return html.slice(a, b + end.length)
}
/** The blocking payout request, read-only (invented fixture). Phone: sheet; ≥ 640: 560 px dialog, 44 / 36 px. */
function payoutRequest(w) {
  const phone = w < 640
  const bh = w < 1024 ? 44 : 36
  const row = (k, v) =>
    `<div class="row" style="justify-content:space-between;gap:12px;min-height:44px;border-bottom:1px solid var(--border)"><span class="muted">${k}</span><span class="num" style="font-weight:600;text-align:right">${v}</span></div>`
  const body = `${row('Отримувач', 'Адміністратор 1')}${row('Сума', '120,00 USD')}${row('Статус', 'Очікує на виплату')}${row('Створено', '10 листопада')}<div class="t-foot muted" style="margin-top:10px">Поки заявка не виплачена або не скасована, суму цієї транзакції не можна змінити.</div>`
  const head = `<div class="row" style="height:56px;padding:0 6px 0 20px;border-bottom:1px solid var(--border)"><div id="pr-t" class="grow t-head">Заявка на виплату</div><span class="iconbtn" role="button" aria-label="Закрити" style="width:44px;height:44px">${icon('x', { size: 18 })}</span></div>`
  const foot = `<div class="row" style="justify-content:flex-end;padding:14px 20px;border-top:1px solid var(--border)"><span class="btn sm secondary" role="button" data-initial-focus style="height:${bh}px;box-shadow:0 0 0 2px var(--bg),0 0 0 4px var(--primary)">Закрити</span></div>`
  return phone
    ? `<div style="position:absolute;inset:0;background:var(--scrim);z-index:90"></div><div role="dialog" aria-modal="true" aria-labelledby="pr-t" style="position:absolute;left:0;right:0;bottom:0;z-index:91;background:var(--popover);border-radius:16px 16px 0 0;padding-bottom:34px">${head}<div style="padding:8px 20px 4px">${body}</div>${foot}</div>`
    : `<div style="position:absolute;inset:0;background:var(--scrim);z-index:90"></div><div role="dialog" aria-modal="true" aria-labelledby="pr-t" style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:560px;z-index:91;background:var(--popover);border:1px solid oklch(0.28 0.006 85);border-radius:16px">${head}<div style="padding:8px 20px 4px">${body}</div>${foot}</div>`
}

export function frames() {
  const f = []
  // ---- main state: open, prefilled, receipt first (all five widths; 320 drawn full length)
  const widths = [320, 375, 768, 1024, 1440]
  const money = { amount: '1 250,50', category: 0 }
  f.push(...widths.map(moneyConfirm))
  f.push(...widths.map((w) => frame('edit-details-saved', w, editClosed('details-saved', w))))
  f.push(...[768, 1024, 1440].map((w) => frame('date-picker', w, datePicker(w))))
  for (const [name, fields] of [
    ['receipt-usd', { cur: 'USD', receipt: 'empty' }],
    ['receipt-attached', { cur: 'USD', receipt: 'done' }],
    ['receipt-usdt-empty', { cur: 'USDT', receipt: 'empty' }],
    ['receipt-usdt-file', { cur: 'USDT', receipt: 'done' }],
    ['receipt-usdt-invalid', { cur: 'USDT', receipt: 'usdt-error' }],
    ['receipt-upload-failed', { cur: 'USD', receipt: 'failed' }],
    ['description-inline', { cur: 'USD', receipt: 'done', focusNote: true, note: 'Оренда офісу' }],
  ])
    f.push(...at(name, widths, { ...money, ...fields }))
  const main = { amount: '', focusAmount: false, receipt: 'empty' }
  f.push(tall('default', 1010, main))
  f.push(...at('default', [375, 768, 1000, 1024, 1440], main))
  // Round 3b (C9 phone): the ordinary entry path with the decimal pad up; the primary stays above it.
  f.push(
    ...at('default-keyboard', [375], {
      amount: '1 250,5',
      focusAmount: true,
      receipt: 'done',
      keyboard: true,
      footer: T.primaryBtn('Зберегти'),
    }),
  )

  // ---- key states
  f.push(
    ...at('receipt-uploading', ALL, {
      amount: '1 250,50',
      receipt: 'uploading',
      category: 0,
      footer: (fine) => FOOT.save(fine, 'Зберегти після завантаження чека'),
    }),
  )
  f.push(
    ...at('armed', [320, 375, 768, 1440], {
      amount: '1 250,50',
      receipt: 'uploading',
      category: 0,
      lead: 'Згорнути',
      footer: FOOT.armed(),
    }),
  )
  // The draft reopened from the in-flight pill: locked, lead «Згорнути», the spinner primary.
  f.push(
    ...at('inflight', [375, 768, 1440], {
      amount: '1 250,50',
      receipt: 'done',
      lead: 'Згорнути',
      locked: true,
      footer: FOOT.inflight(),
    }),
  )
  f.push(...listFrames())
  // R4-03: foundation §11 «Money results queue». A save that completes under a failed draft: the failed pill
  // keeps the base slot, this save's own result is the saved pill above it, and the earlier unacknowledged
  // result is counted by the persistent «Ще 1» (opens «Результати збереження»). No toast; nothing is lost.
  f.push(
    ...[320, 375, 768, 1440].map((w) => frame('saved-over-unresolved', w, savedOverUnresolved(w))),
    ...[320, 375, 768, 1440].map((w) => frame('queue-unresolved', w, queueUnresolved(w))),
  )
  // The list scrolled to its end with an unknown draft open: the last row clears the pill and «+».
  f.push(
    frame(
      'unknown-closed-long',
      375,
      T.MF.draftFab(
        T.tabScreen({
          w: 375,
          h: 812,
          role: 'ADMIN',
          active: '/finance',
          title: 'Фінанси',
          scrolled: true,
          body: beforeToday(
            T.financeBody('ADMIN'),
            sentRows(signed(T.pinnedRows([T.DRAFT.unknown]))),
          ),
          overlay: pillFor(375, 'unknown'),
        }),
      ).replace(
        '<div class="content">',
        // R4-20 (foundation R7-13): the list's bottom padding is the dock + the floating stack + 16, so the last
        // row scrolls clear of the pill.
        '<div class="content" style="display:flex;flex-direction:column;justify-content:flex-end;padding-bottom:152px"><style>.content>*{flex:none}</style>',
      ),
    ),
  )
  // 422: the server named a field; reopening turns the draft back into an ordinary (dirty) form, so the
  // lead is «Скасувати» (it asks «Вийти без збереження?») and there is no «Видалити чернетку».
  f.push(
    ...at('error-422', [375, 768, 1440], {
      amount: '1 250,50',
      receipt: 'done',
      expanded: true,
      dateError: true,
      category: 0,
      lead: 'Скасувати',
      scroll: 120,
    }),
  )
  // R4-09: the 320 × 568 initial viewport (what the user sees first), plus the 800 px scroll inventory.
  f.push(tall('error-definite-inventory', 800, definite()))
  f.push(...at('error-definite', [320, 375, 768, 1440], definite()))
  // The keyboard is up when the failure arrives: the alert stays above it, the primary stays reachable.
  // R3-05: «Видалити чернетку» is hidden while the keyboard is open; it returns when the keyboard closes.
  f.push(
    ...at('error-definite-keyboard', [375], {
      ...definite(),
      keyboard: true,
      footer: T.primaryBtn('Повторити збереження', 'rotate-cw'),
    }),
  )
  f.push(
    frame('confirm-discard', 375, confirmDiscard(375, 812)),
    frame('confirm-discard', 768, confirmDiscard(768, 1024)),
    frame('confirm-discard', 1440, confirmDiscard(1440, 900)),
  )
  f.push(
    ...at('unknown-resubmit', [375, 768, 1440], {
      amount: '1 250,50',
      receipt: 'done',
      lead: 'Згорнути',
      locked: true,
      alert: errAlert(
        'Невідомо, чи транзакцію збережено',
        'Відповідь не надійшла. Надішліть ще раз: якщо транзакцію вже збережено, друга не з’явиться.',
        85,
      ),
      footer: FOOT.resubmit(),
    }),
  )
  f.push(
    ...at('loading', ALL, {
      kind: 'ADMIN_INCOME',
      cur: 'UAH',
      amount: '52 000,00',
      receipt: 'done',
      loading: true,
      fxLoading: true,
    }),
  )
  const long = {
    cur: 'UAH',
    amount: '1 234 567,89',
    usdEq: '29 965,24',
    receipt: 'done',
    expanded: true,
    category: 0,
    note: 'Оренда офісу за листопад, включно з паркуванням, прибиранням і перепустками для двох нових співробітників платформи онлайн-навчання',
  }
  f.push(tall('long-content', 1180, long))
  f.push(...at('long-content', [375, 768, 1440], { ...long, scroll: 40 }))
  f.push(...at('long-content-collapsed', [375], { ...long, expanded: false }))
  f.push(
    ...at('permission-limited', ALL, {
      title: 'Транзакція',
      amount: '+1 800,00',
      kind: 'PAYOUT',
      readOnly: {
        sub: 'Виплата · сеньйор → компанія',
        rows: [
          ['Від', 'Сеньйор 1'],
          ['Кому', 'CheekyCheeseIT'],
          ['Дата', '10 листопада 2026'],
          ['Проєкт', 'Проєкт «Альфа»'],
          ['Опис', 'Частка компанії за жовтень'],
        ],
      },
      // Today's api-error copy for the PAYOUT family (finance constants), not an invented line.
      banner: infoCard(
        'lock',
        'Суму виплати підтверджено виконаним переказом. Для виправлення створіть сторнувальну транзакцію.',
        'var(--warning)',
      ),
      lead: 'Закрити',
      footer: '',
    }),
  )
  f.push(...[375, 768, 1440].map((w) => frame('dirty-close', w, dirtyClose(...size(w)))))

  // ---- kind and role variants
  f.push(...[375, 768, 1440].map((w) => frame('kind-picker', w, kindPicker(...size(w)))))
  f.push(
    ...at('admin-income-usdt', ALL, {
      kind: 'ADMIN_INCOME',
      cur: 'USDT',
      curLocked: true,
      amount: '1 250,50',
      receipt: 'usdt-link',
    }),
  )
  // Round 3b (C4): client-side inline validation. A touched field validates on blur; submit focuses the
  // first invalid field in reading order. The amount was left at 0, the project was never picked.
  f.push(
    ...at('field-error', ALL, {
      kind: 'ADMIN_INCOME',
      amount: '0',
      amountErr: 'Сума має бути більшою за нуль',
      projectErr: 'Виберіть проєкт',
      receipt: 'done',
    }),
  )
  // D-1 restore (r8 follow-up): the form comes back after sign-in with the foundation restore note; its resolved
  // date was 10 November, so the defaults row names it instead of «Сьогодні» (and the expanded field shows it).
  f.push(
    ...at('restored', [320, 375, 768, 1024, 1440], {
      kind: 'EXPENSE',
      amount: '1 250,50',
      receipt: 'done',
      category: 0,
      date: '10 листопада',
      alert: T.restoreNote(),
    }),
    ...at('restored-expanded', [375], {
      kind: 'EXPENSE',
      amount: '1 250,50',
      receipt: 'done',
      category: 0,
      date: '10 листопада 2026',
      expanded: true,
      alert: T.restoreNote(),
      scroll: 200,
    }),
  )
  f.push(
    ...at('expense-company', ALL, {
      cur: 'USDT',
      amount: '86,40',
      receipt: 'usdt-link',
      curLocked: true,
      category: 0,
      expanded: true,
      companyFunded: true,
      scroll: 260,
    }),
  )
  f.push(
    ...at('expense-company-top', [375], {
      cur: 'USDT',
      curLocked: true,
      amount: '86,40',
      receipt: 'usdt-link',
      category: 0,
      expanded: true,
      companyFunded: true,
    }),
  )
  f.push(
    ...at('salary-part', ALL, {
      kind: 'SALARY',
      title: 'Частина зарплати',
      amount: '500,00',
    }),
  )
  // ADMIN sends only from their own account (API rule): the sender is fixed, only the receiver picks.
  f.push(
    ...at('transfer-admin', [375, 768, 1440], {
      kind: 'ADMIN_TRANSFER',
      amount: '3 000,00',
      receipt: 'link',
    }),
  )
  f.push(
    ...at('dividend', [375, 768, 1440], {
      kind: 'DIVIDEND',
      cur: 'USDT',
      curLocked: true,
      amount: '5 000,00',
      receipt: 'usdt-link',
    }),
  )
  f.push(
    ...at('senior-income', ALL, {
      role: 'SENIOR',
      kind: 'SENIOR_INCOME',
      title: 'Новий дохід',
      amount: '2 400,00',
      receipt: 'uploading',
      footer: (fine) => FOOT.save(fine, 'Зберегти після завантаження чека'),
    }),
  )
  f.push(
    ...at('drop-income', ALL, {
      role: 'DROP',
      kind: 'DROP_INCOME',
      title: 'Новий дохід',
      cur: 'USDT',
      amount: '900,00',
      receipt: 'usdt-link',
    }),
  )
  f.push(tall('admin-edit-cascade', 1560, ADMIN_EDIT, 375))
  f.push(...at('admin-edit-cascade', [768, 1440], ADMIN_EDIT))
  const blocked = {
    ...ADMIN_EDIT,
    extra: cascade({ blocked: true }),
    alert:
      errAlert(
        'Зберегти не можна',
        'Суму в позначених рядках не можна перерахувати. Потрібне ручне рішення. Поверніть попередню суму, щоб зберегти інші зміни, або спершу вирішіть заявку на виплату.',
      ).replace('role="alert"', 'role="alert" id="ab-e"') +
      // Owner decision 2026-11-18 (open point 16): both next steps. «Повернути» first and filled (it
      // resolves the block inside the sheet); «Відкрити заявку» second, ghost, opens a dialog over the sheet.
      `<div class="row" style="gap:8px;flex-wrap:wrap;align-items:center"><span class="btn sm secondary num" role="button" style="height:44px">${icon('undo-2', { size: 16 })}Повернути +1 200,00 USD</span><span class="btn sm ghost" role="button" aria-haspopup="dialog" style="height:44px">${icon('file-text', { size: 16 })}Відкрити заявку</span></div>`,
    footer: blockedSave,
  }
  f.push(tall('admin-edit-blocked', 1720, blocked, 375))
  f.push(...at('admin-edit-blocked', [768, 1440], blocked))
  // R4-17: «Відкрити заявку» opens the blocking payout request read-only over the kept edit (phone: a sheet
  // over the sheet; ≥ 640: the 560 px dialog over the panel). Esc / system back / ✕ / «Закрити» close it and
  // return focus to «Відкрити заявку»; the edit draft is untouched. Hidden when the preview has no request id (OP 22).
  f.push(
    ...[375, 768, 1440].map((w) => {
      const [fw, fh] = size(w)
      return frame(
        'admin-edit-request',
        w,
        append(
          txSheet({ ...blocked, role: 'ADMIN', kind: 'ADMIN_INCOME', cur: 'USD', w: fw, h: fh }),
          payoutRequest(w),
        ),
      )
    }),
  )
  // Admin edit always waits for the server (it recomputes the derivatives): locked, lead «Згорнути».
  f.push(
    ...at('admin-edit-saving', [375, 768, 1440], {
      ...ADMIN_EDIT,
      lead: 'Згорнути',
      locked: true,
      footer: FOOT.inflight(),
    }),
  )
  // Senior edit = today's EditSeniorIncomeDialog: the rejection panel, the project as text, amount +
  // currency, receipt, Примітки. No date, no defaults row.
  const seniorEdit = {
    role: 'SENIOR',
    kind: 'SENIOR_INCOME',
    title: 'Виправити дохід',
    edit: true,
    rowAmount: '+2 400,00 USD',
    amount: '2 400,00',
    receipt: 'done',
    banner: infoCard(
      'circle-x',
      '<b style="font-weight:600">Дохід відхилено.</b> Після збереження він знову піде на валідацію. <br><span style="color:var(--destructive);font-weight:600">Причина відмови:</span> у чеку інша сума: <span class="num" style="white-space:nowrap">2 040,00 USD</span>.',
      'var(--destructive)',
    ),
    kindFields: `<div class="col" style="gap:4px"><span class="t-foot muted">Проєкт</span><span style="font-size:15px;font-weight:500">Проєкт «Альфа»</span></div>`,
    hideDefaults: true,
    after: T.field({ id: 'sn', label: 'Примітки', value: '', ph: 'Додаткова інформація…' }),
    footer: (fine) => FOOT.save(fine, 'Зберегти й надіслати'),
  }
  f.push(...at('senior-edit-rejected', [375, 768, 1440], seniorEdit))
  // Definite failure of an edit (offline before send): the sheet stays open with the values.
  f.push(
    ...at('edit-failed', ALL, {
      ...seniorEdit,
      banner: '',
      alert: errAlert(
        'Зміни не збережено',
        'Немає з’єднання. Нічого не змінено, дані у формі залишились.',
      ),
    }),
  )
  // Attach / replace receipt = today's AttachReceiptSheet: no project field, the replace wording.
  const attach = {
    role: 'SENIOR',
    kind: 'SENIOR_INCOME',
    title: 'Прикріпити чек',
    edit: true,
    rowAmount: '+2 400,00 USD',
    hideAmount: true,
    hideDefaults: true,
    kindFields: '',
    receipt: 'uploading',
    banner: infoCard(
      'receipt',
      '<b class="num" style="font-weight:600">+2 400,00 USD</b> · Дохід · Проєкт «Альфа» · <span style="white-space:nowrap">9 листопада</span>',
    ),
    footer: (fine) => FOOT.save(fine, 'Прикріпити після завантаження чека'),
  }
  f.push(...at('attach-receipt', ALL, attach))
  const replace = {
    ...attach,
    title: 'Замінити чек',
    receipt: 'done',
    footer: (fine) => FOOT.save(fine, 'Замінити'),
  }
  // R4-11: the current receipt is named «Поточний чек» and cannot be deleted here (no ✕); «Замінити» picks the
  // new one. After the pick both show: the current one muted «буде замінено», the new one «Новий чек» with a ✕
  // that drops only the new pick and returns to the current receipt.
  const cur = (w) =>
    must(
      must(
        T.MF.receiptCard('done', { narrow: w < 360 }),
        '<div class="t-sub trunc" style="font-weight:600">Чек додано</div><div class="t-foot muted num" aria-hidden="false">220 КБ</div>',
        '<div class="t-sub trunc" style="font-weight:600">Поточний чек</div><div class="t-foot muted num" aria-hidden="false">220\u00a0КБ · 9 листопада</div>',
      ),
      /<button type="button" class="iconbtn" aria-label="Видалити чек"[\s\S]*<\/button><\/div>$/.exec(
        T.MF.receiptCard('done', { narrow: w < 360 }),
      )[0],
      '</div>',
    )
  const picked = (w) =>
    `<div class="col" style="gap:8px">${must(
      must(
        cur(w),
        'Поточний чек</div><div class="t-foot muted num" aria-hidden="false">220\u00a0КБ · 9 листопада',
        'Поточний чек</div><div class="t-foot muted num" aria-hidden="false">буде замінено',
      ),
      /<button type="button" class="(btn sm secondary|iconbtn)"[^>]*>(Замінити|<svg[\s\S]*?<\/svg>)<\/button>/.exec(
        cur(w),
      )[0],
      '',
    ).replace('background:var(--card)', 'background:var(--card);opacity:.72')}${must(
      T.MF.receiptCard('done', { narrow: w < 360 }),
      '<div class="t-sub trunc" style="font-weight:600">Чек додано</div>',
      '<div class="t-sub trunc" style="font-weight:600">Новий чек</div>',
    )
      .replace(
        /<button type="button" class="(btn sm secondary|iconbtn)"[^>]*>(Замінити|<svg[\s\S]*?<\/svg>)<\/button>(?=<button)/,
        '',
      )
      .replace('aria-label="Видалити чек"', 'aria-label="Скасувати новий чек"')}</div>`
  f.push(...at('attach-replace', ALL, { ...replace, receiptHtml: cur }))
  f.push(...at('attach-replace-picked', ALL, { ...replace, receiptHtml: picked }))
  f.push(
    frame(
      'attach-replace-confirm',
      375,
      append(
        txSheet({
          ...replace,
          receiptHtml: picked,
          cur: 'USD',
          footer: FOOT.save(false, 'Замінити'),
          w: 375,
          h: 812,
        }),
        T.MF.actionConfirm(375, {
          id: 'rp',
          title: 'Замінити наявний чек?',
          desc: 'Старий файл або посилання буде видалено без можливості відновлення.',
          action: 'Замінити',
          overSheet: true,
          focusCancel: true,
        }),
      ),
    ),
  )

  // ---- edit lifecycle, closed sheet: unknown (row marker + pill) and its resolution
  f.push(...[375, 768, 1000, 1440].map((w) => frame('edit-unknown', w, editClosed('unknown', w))))
  f.push(...ALL.map((w) => frame('attach-saved-closed', w, editClosed('attached', w))))
  f.push(...[320, ...ALL].map((w) => frame('edit-unknown-resolved', w, editClosed('resolved', w))))
  // M24 and round 3b: the other closed-sheet edit outcomes and the keyless create in flight, every class.
  for (const [name, step] of [
    ['edit-saving-closed', 'saving'],
    ['edit-failed-closed', 'failed'],
    ['edit-check', 'check'],
    ['edit-refetch-failed', 'refetch-failed'],
  ])
    f.push(...ALL.map((w) => frame(name, w, editClosed(step, w))))
  f.push(...ALL.map((w) => frame('keyless-saving', w, keylessSaving(w))))

  // ---- admin edit: date reason, stale preview, preview loading / error, definite failure
  f.push(
    ...at('admin-edit-date-reason', [375, 768, 1440], {
      ...ADMIN_EDIT,
      dateMove: 'far',
      scroll: 420,
    }),
  )
  // R5-11: a move inside the 31-day window, the reason optional (its label had a Strings row and no frame).
  f.push(
    ...at('admin-edit-date-near', [375, 768, 1440], {
      ...ADMIN_EDIT,
      dateMove: 'near',
      scroll: 420,
    }),
  )
  f.push(
    ...at('admin-edit-reason-error', ALL, {
      ...ADMIN_EDIT,
      dateMove: 'far-error',
      scroll: 420,
    }),
  )
  f.push(
    ...at('admin-edit-stale', ALL, {
      ...ADMIN_EDIT,
      extra: cascade({ mode: 'stale' }),
      footer: (fine) => blockedSave(fine, 'st-e'),
      scroll: 260,
    }),
  )
  f.push(
    ...at('admin-edit-preview-loading', ALL, {
      ...ADMIN_EDIT,
      extra: cascade({ mode: 'loading' }),
      footer: (fine) => blockedSave(fine, 'pv-s'),
      scroll: 260,
    }),
  )
  f.push(
    ...at('admin-edit-preview-error', ALL, {
      ...ADMIN_EDIT,
      extra: cascade({ mode: 'error' }),
      footer: (fine) => blockedSave(fine, 'pv-e'),
      scroll: 260,
    }),
  )
  f.push(
    ...at('admin-edit-error', ALL, {
      ...ADMIN_EDIT,
      alert: errAlert(
        'Зміни не збережено',
        'Нічого не змінено. Дані у формі залишились. Спробуйте ще раз.',
      ),
    }),
  )

  // ---- keyless create: unknown outcome without a resend; the check sheet over the kept draft
  f.push(...at('unknown-keyless', ALL, KEYLESS))
  // R4-02: on the phone the check sheet «Нові записи» REPLACES the form sheet (foundation §11; shell-v2 §8
  // «Перевірити список»): the form stays in memory and returns when the check sheet closes, focus back on
  // «Перевірити список». Drawn as the foundation draws it, at 375 and at 320 × 568.
  f.push(
    frame('unknown-check', 375, T.MF.failureUnknownList(375, 812, { rows: 'none' })),
    frame('unknown-check', 320, T.MF.failureUnknownList(320, 568, { rows: 'none' })),
  )
  // M25: the same check on tablet and desktop is the foundation's 560 px dialog over the kept panel.
  f.push(
    ...[768, 1440].map((w) => {
      const [fw, fh] = size(w)
      const base = txSheet({
        role: 'ADMIN',
        kind: 'EXPENSE',
        cur: 'USD',
        title: 'Нова транзакція',
        ...KEYLESS,
        w: fw,
        h: fh,
      })
      return frame('unknown-check', w, append(base, checkDialogWide(w)))
    }),
  )
  // Discarding an unknown draft says the transaction may already exist.
  f.push(
    frame(
      'confirm-discard-unknown',
      375,
      append(
        txSheet({
          role: 'ADMIN',
          kind: 'EXPENSE',
          cur: 'USD',
          title: 'Нова транзакція',
          ...KEYLESS,
          w: 375,
          h: 812,
        }),
        T.MF.actionConfirm(375, {
          ...DISCARD,
          desc: 'Сума, поля й чек зникнуть із пристрою. Якщо транзакцію вже збережено, вона залишиться в списку.',
          cancel: DISCARD.keep,
          overSheet: true,
          focusCancel: true,
        }),
      ),
    ),
  )
  // A reload or tab kill while saving: the foundation boot alert, phase `sent`.
  f.push(frame('reload-while-saving', 375, T.MF.pageKillAlert(375, 812, 'sent')))
  // Tablet / desktop: foundation v2 R2-01 — at >= 640 the page-kill alert is a centred 440 px alertdialog
  // (phase `sent`); the tablet takes the touch sizes. Replaces the screen's inline alert (M21).
  f.push(
    frame(
      'reload-while-saving',
      768,
      T.tablet({ w: 768, h: 1024, role: 'ADMIN', overlay: killDialog(true) }),
    ),
    frame('reload-while-saving', 1440, T.r1.pageKillDesktop(1440, 900)),
  )
  // R5-01 guard: every desktop frame is the sidebar shell (flex row), never the tablet rail; a closed edit at
  // ≥ 1024 selects the edited income.
  const DESK = /class="device[^"]*" style="[^"]*flex-direction:row/
  const notDesk = f.filter(
    (x) => x.w >= 1024 && !DESK.test(x.html) && !/^unknown-check-|^reload-while/.test(x.name),
  )
  if (notDesk.length)
    throw new Error(`not the desktop shell: ${notDesk.map((x) => x.name).join(', ')}`)
  const editDesk = f.filter(
    (x) =>
      x.w >= 1024 &&
      /^(edit-(unknown|unknown-resolved|saving-closed|failed-closed|check|refetch-failed)|attach-saved-closed)-/.test(
        x.name,
      ),
  )
  const wrongRow = editDesk.filter(
    (x) =>
      !/<tr data-row aria-selected="true"[^>]*>(?:(?!<\/tr>)[\s\S])*Оплата від клієнта/.test(
        x.html,
      ),
  )
  if (editDesk.length !== 7 || wrongRow.length)
    throw new Error(
      `desktop edit cells: ${editDesk.length}/7, wrong row: ${wrongRow.map((x) => x.name).join(', ')}`,
    )
  // R5-02 guard: every body row of a desktop table spans exactly the header's columns, and a closed-list
  // 1440 header equals the foundation list's (`desktop()` with no panel).
  const ths = (h) =>
    [
      ...(/<thead><tr>([\s\S]*?)<\/tr><\/thead>/.exec(h)?.[1] ?? '').matchAll(
        /<th\b[^>]*>([\s\S]*?)<\/th>/g,
      ),
    ].map((m) => m[1].replace(/<[^>]*>/g, '').trim())
  const REF = ths(T.desktop({ w: 1440, h: 900 })).join('|')
  for (const x of f.filter((y) => y.w >= 1024 && /<thead>/.test(y.html))) {
    const n = ths(x.html).length
    const body = /<tbody>([\s\S]*?)<\/tbody>/.exec(x.html)[1]
    for (const tr of body.split('</tr>').filter((r) => /<td\b/.test(r))) {
      const span = [...tr.matchAll(/<td\b([^>]*)>/g)].reduce(
        (a, m) => a + +(/colspan="(\d+)"/.exec(m[1])?.[1] ?? 1),
        0,
      )
      if (span !== n) throw new Error(`${x.name}: a body row spans ${span} of ${n} columns`)
    }
    if (x.w === 1440 && !/<aside role="dialog"/.test(x.html) && ths(x.html).join('|') !== REF)
      throw new Error(`${x.name}: header ${ths(x.html).join('|')} ≠ foundation ${REF}`)
  }
  // R4-01 guard: an amount is signed exactly once (a second sign reads "minus minus").
  const twice = f.filter((x) => /[−+]\s*[−+]\s*\d/.test(x.html.replace(/<[^>]*>/g, '')))
  if (twice.length) throw new Error(`double sign in: ${twice.map((x) => x.name).join(', ')}`)
  // R4-06 guard: a white label never sits on --destructive (3.58:1); it takes --destructive-solid (6.12:1).
  const weak = f.filter((x) =>
    /background:var\(--destructive\);[^"]*color:(#fff|white|var\(--destructive-fg\))/.test(x.html),
  )
  if (weak.length)
    throw new Error(`white on --destructive in: ${weak.map((x) => x.name).join(', ')}`)
  return f
}
/** The foundation page-kill dialog (phase `sent`), cut from its desktop render; `touch` restores R2-01's touch sizes. */
function killDialog(touch) {
  const s = T.r1.pageKillDesktop(1440, 900)
  const start = s.indexOf('<div class="scrim-layer"')
  const dlg = s.indexOf('<div role="alertdialog" aria-modal="true" aria-labelledby="pk-t"', start)
  if (start < 0 || dlg < 0) throw new Error('killDialog: dialog not found')
  let depth = 0
  for (const m of s.slice(dlg).matchAll(/<div\b|<\/div>/g)) {
    depth += m[0] === '</div>' ? -1 : 1
    if (depth === 0) {
      const d = s.slice(start, dlg + m.index + 6)
      return touch
        ? d
            .replaceAll('height:36px', 'height:44px')
            .replace('font-size:15px;line-height:21px', 'font-size:17px;line-height:24px')
        : d
    }
  }
  throw new Error('killDialog: unbalanced')
}
