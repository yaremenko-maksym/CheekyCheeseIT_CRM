// Documents (Task 3.3) HTML prototypes on the foundation v2 tokens and helpers.
// Every name, file and size below is invented: no real people, companies or documents.
import {
  icon,
  page,
  safeBottom,
  snackbar,
  fabAboveSnack,
} from '../../../_foundation/assets/src/base.mjs'
import { DEST, GROUPS, TABS, allowed } from '../../../_foundation/assets/src/nav.mjs'
import { tabScreen, TABBAR_H } from '../../../_foundation/assets/src/mobile.mjs'
import { brandMark } from '../../../_foundation/assets/src/tablet.mjs'

// ---------- Strings (key -> [uk, en]); every visible screen string comes from here ----------
export const strings = {
  title: ['Документи', 'Documents'],
  add: ['Додати файл', 'Add file'],
  search: ['Пошук за назвою', 'Search by name'],
  catAll: ['Категорія: усі', 'Category: all'],
  catContracts: ['Категорія: договори', 'Category: contracts'],
  ownerAll: ['Власник: усі', 'Owner: all'],
  archive: ['Архів', 'Archive'],
  sortNew: ['Спочатку нові', 'Newest first'],
  sortLabel: ['Сортування', 'Sort'],
  secContract: ['Договори', 'Contracts'],
  secResume: ['Резюме', 'Résumés'],
  secScan: ['Скани', 'Scans'],
  secReceipt: ['Чеки', 'Receipts'],
  secInvoice: ['Рахунки', 'Invoices'],
  secAvatar: ['Аватари', 'Avatars'],
  catResume: ['Резюме', 'Résumé'],
  catScan: ['Скан', 'Scan'],
  catContract: ['Договір', 'Contract'],
  stDraft: ['Чернетка', 'Draft'],
  stReady: ['Очікує підпису', 'Awaiting signature'],
  stSigned: ['Підписано', 'Signed'],
  stPending: ['Очікує валідації', 'Awaiting validation'],
  stValidated: ['Валідовано', 'Validated'],
  stDeleted: ['Видалено', 'Deleted'],
  shown: ['Показано 50 з\u00a0620', 'Showing 50 of 620'],
  pageRange: ['З\u00a051 до 100 із 620', '51 to 100 of 620'],
  pageRangeEnd: ['З\u00a0601 до 620 із 620', '601 to 620 of 620'],
  shownPage: ['З\u00a01 до 50 із 620', '1 to 50 of 620'],
  prevPage: ['Попередня сторінка', 'Previous page'],
  nextPage: ['Наступна сторінка', 'Next page'],
  pageN: ['Сторінка', 'Page'],
  showMore: ['Показати ще 50', 'Show 50 more'],
  loadingMore: ['Завантаження ще документів', 'Loading more documents'],
  emptyTitle: ['Ще немає документів', 'No documents yet'],
  emptyText: [
    'Тут з’являться резюме, скани й договори, які ви додасте.',
    'Résumés, scans and contracts you add will appear here.',
  ],
  emptyReadText: [
    'Тут з’являться ваші договори й рахунки, щойно їх додасть адміністратор.',
    'Your contracts and invoices will appear here once an administrator adds them.',
  ],
  noMatchTitle: ['Нічого не знайдено', 'Nothing found'],
  noMatchText: ['Пошук «акт» у категорії «Договори»', 'Search «акт» in «Contracts»'],
  resetFilters: ['Скинути фільтри', 'Reset filters'],
  errorTitle: ['Не вдалося завантажити документи', 'Could not load documents'],
  errorText: [
    'Сервер не відповів. Нічого не змінено. Спробуйте ще раз.',
    'The server did not respond. Nothing changed. Try again.',
  ],
  retry: ['Повторити', 'Retry'],
  offline: [
    'Немає з’єднання. Показано останні завантажені документи. Додати чи видалити файл зараз не вдасться.',
    'No connection. Showing the documents loaded last. Adding or deleting a file is not possible now.',
  ],
  close: ['Закрити', 'Close'],
  download: ['Скачати', 'Download'],
  view: ['Переглянути', 'View'],
  openTab: ['Відкрити', 'Open'],
  delete: ['Видалити', 'Delete'],
  kCategory: ['Категорія', 'Category'],
  kOwner: ['Власник', 'Owner'],
  kUploader: ['Додав', 'Added by'],
  kDate: ['Дата', 'Date'],
  kSize: ['Розмір', 'Size'],
  kStatus: ['Статус', 'Status'],
  kProject: ['Проєкт', 'Project'],
  kFile: ['Файл', 'File'],
  kDeleted: ['Видалено', 'Deleted'],
  previewAlt: ['Попередній перегляд', 'Preview'],
  newDoc: ['Новий файл', 'New file'],
  cancel: ['Скасувати', 'Cancel'],
  replace: ['Замінити', 'Replace'],
  addSubmit: ['Додати', 'Add'],
  ownerHint: [
    'Резюме і скан можна додати іншій людині.',
    'A résumé or a scan can be added for another person.',
  ],
  uploading: ['Додається', 'Adding'],
  deletedToast: ['Документ видалено', 'Document deleted'],
  restore: ['Відновити', 'Restore'],
  hardDelete: ['Видалити назавжди', 'Delete forever'],
  hardDeleteTitle: ['Видалити файл назавжди?', 'Delete the file forever?'],
  hardDeleteText: [
    'Файл зникне зі сховища. Відновити його не вийде.',
    'The file leaves storage. It cannot be restored.',
  ],
  kProject: ['Проєкт', 'Project'],
  archiveTitle: ['Перенести в архів?', 'Move to the archive?'],
  archiveText: [
    'Документ піде в архів. Повернути його може адмін.',
    'The document goes to the archive. An admin can restore it.',
  ],
  archiveSubmit: ['Перенести в архів', 'Move to the archive'],
  colName: ['Назва', 'Name'],
  colOwner: ['Власник', 'Owner'],
  colDate: ['Дата', 'Date'],
  colSize: ['Розмір', 'Size'],
  colStatus: ['Статус', 'Status'],
  actions: ['Дії', 'Actions'],
}
const S = strings
// A mapped string: textContent equals the uk value exactly (strings.mjs checks it).
const c = (k, tag = 'span', attrs = '') => {
  if (!S[k]) throw new Error(`no string ${k}`)
  return `<${tag} data-copy="${k}" ${attrs}>${S[k][0]}</${tag}>`
}
const fx = (t, attrs = '') => `<span data-fixture ${attrs}>${t}</span>`

// ---------- Data (invented) ----------
// sec: the category section; st: status key or ''; own: owner; up: uploader; ic: file kind.
const D = (sec, name, own, date, size, st = '', ic = 'file-text', more = {}) => ({
  sec,
  name,
  own,
  date,
  size,
  st,
  ic,
  ...more,
})
const ADMIN_ROWS = [
  D('secContract', 'Договір підряду, Марта Демо.pdf', 'Марта Демо', '17.11', '240 КБ', 'stReady'),
  D('secContract', 'Договір підряду, Олег Демо.pdf', 'Олег Демо', '12.11', '236 КБ', 'stSigned'),
  D(
    'secContract',
    'Договір, Розробник 4, нова редакція.pdf',
    'Ігор Сидоренко',
    '10.11',
    '198 КБ',
    'stDraft',
  ),
  D('secResume', 'Резюме, Ірина Тест.pdf', 'Ірина Тест', '16.11', '1,2 МБ'),
  D(
    'secResume',
    'CV Андрій Приклад, Senior Frontend.docx',
    'Андрій Приклад',
    '15.11',
    '86 КБ',
    '',
    'file',
  ),
  D('secScan', 'Паспорт, сторінки 1 і 2.jpg', 'Марта Демо', '14.11', '2,4 МБ', '', 'image'),
  D(
    'secReceipt',
    'Чек, хмарний хостинг, листопад.png',
    'Олексій Коваленко',
    '13.11',
    '310 КБ',
    'stPending',
    'image',
  ),
  D(
    'secInvoice',
    'Рахунок 2026-041, Клієнт «Північ».pdf',
    'Олег Демо',
    '11.11',
    '120 КБ',
    'stReady',
  ),
]
// Full category totals (620 in all) shown on the section headers.
const TOTAL = { secContract: 128, secResume: 312, secScan: 97, secReceipt: 54, secInvoice: 29 }
const SENIOR_ROWS = [
  D(
    'secContract',
    'Договір підряду, Олексій Коваленко.pdf',
    'Олексій Коваленко',
    '12.11',
    '236 КБ',
    'stSigned',
  ),
  D('secResume', 'Резюме, Ірина Тест.pdf', 'Ірина Тест', '16.11', '1,2 МБ'),
  D('secScan', 'Диплом, скан.jpg', 'Олексій Коваленко', '09.11', '1,8 МБ', '', 'image'),
  D(
    'secReceipt',
    'Чек, хмарний хостинг, листопад.png',
    'Олексій Коваленко',
    '13.11',
    '310 КБ',
    'stPending',
    'image',
  ),
  D(
    'secInvoice',
    'Рахунок 2026-041, Клієнт «Північ».pdf',
    'Олексій Коваленко',
    '11.11',
    '120 КБ',
    'stSigned',
  ),
]
const JUNIOR_ROWS = [
  D(
    'secContract',
    'Договір підряду, Ігор Сидоренко.pdf',
    'Ігор Сидоренко',
    '03.11',
    '231 КБ',
    'stReady',
  ),
  D('secResume', 'Резюме, Ігор Сидоренко.pdf', 'Ігор Сидоренко', '28.10', '940 КБ'),
  D('secInvoice', 'Рахунок 2026-037, жовтень.pdf', 'Ігор Сидоренко', '01.11', '118 КБ', 'stSigned'),
]
const HR_ROWS = [
  D('secContract', 'Договір підряду, Марта Демо.pdf', 'Марта Демо', '17.11', '240 КБ', 'stReady'),
  D('secResume', 'Резюме, Ірина Тест.pdf', 'Ірина Тест', '16.11', '1,2 МБ'),
  D(
    'secResume',
    'CV Андрій Приклад, Senior Frontend.docx',
    'Андрій Приклад',
    '15.11',
    '86 КБ',
    '',
    'file',
  ),
  D('secScan', 'Паспорт, сторінки 1 і 2.jpg', 'Марта Демо', '14.11', '2,4 МБ', '', 'image'),
]
const DROP_ROWS = [
  D('secContract', 'Договір, Денис Мороз.pdf', 'Денис Мороз', '05.11', '210 КБ', 'stSigned'),
  D(
    'secReceipt',
    'Чек, переказ 4 листопада.png',
    'Денис Мороз',
    '04.11',
    '280 КБ',
    'stValidated',
    'image',
  ),
  D('secScan', 'Паспорт, Денис Мороз.jpg', 'Денис Мороз', '02.11', '2,1 МБ', '', 'image'),
]
const ARCHIVE_ROWS = [
  D('secResume', 'Резюме, старе, Ірина Тест.pdf', 'Ірина Тест', '18.11', '1,1 МБ', 'stDeleted'),
  D(
    'secScan',
    'Скан, нечіткий, Марта Демо.jpg',
    'Марта Демо',
    '16.11',
    '2,2 МБ',
    'stDeleted',
    'image',
  ),
]
const ROLE = {
  ADMIN: {
    rows: ADMIN_ROWS,
    owner: true,
    filterOwner: true,
    archive: true,
    add: true,
    del: () => true,
  },
  SENIOR: {
    rows: SENIOR_ROWS,
    owner: true,
    filterOwner: false,
    archive: false,
    add: true,
    del: (x) => x.own === 'Олексій Коваленко',
  },
  JUNIOR: {
    rows: JUNIOR_ROWS,
    owner: false,
    filterOwner: false,
    archive: false,
    add: true,
    del: (x) => x.own === 'Ігор Сидоренко',
  },
  HR: {
    rows: HR_ROWS,
    owner: true,
    filterOwner: true,
    archive: false,
    add: true,
    del: (x) => x.own === 'Оксана Бойко',
  },
  DROP: {
    rows: DROP_ROWS,
    owner: false,
    filterOwner: false,
    archive: false,
    add: true,
    del: (x) => x.own === 'Денис Мороз',
  },
}
// Keys a role must never see (asserts.mjs: masked keys never render).
const FORBID = {
  ADMIN: [],
  SENIOR: ['ownerAll', 'archive', 'restore', 'hardDelete'],
  JUNIOR: ['ownerAll', 'archive', 'restore', 'hardDelete', 'secReceipt', 'kOwner', 'colOwner'],
  HR: ['archive', 'restore', 'hardDelete', 'secReceipt', 'secInvoice'],
  DROP: ['ownerAll', 'archive', 'restore', 'hardDelete', 'kOwner', 'colOwner'],
}
const ORDER = ['secContract', 'secResume', 'secScan', 'secReceipt', 'secInvoice', 'secAvatar']
const TONE = {
  stReady: 'warn',
  stPending: 'warn',
  stSigned: 'ok',
  stValidated: 'ok',
  stDraft: '',
  stDeleted: 'err',
}

// ---------- Row (phone and tablet list): one grid, one track per column in every row ----------
const DOC_CSS = `
.doc{display:grid;grid-template-columns:40px minmax(0,1fr) max-content 44px;column-gap:12px;row-gap:2px;align-items:start;min-height:64px;padding:10px 4px 10px 16px;position:relative}
.doc::after{content:'';position:absolute;left:68px;right:0;bottom:0;height:1px;background:var(--separator)}
.doc>.th{grid-column:1;grid-row:1 / span 2;width:40px;height:40px;border-radius:10px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:var(--muted-fg)}
.doc>.tt{grid-column:2;grid-row:1;font-size:16px;line-height:22px;font-weight:500;overflow-wrap:anywhere;min-width:0}
.doc>.dt{grid-column:3;grid-row:1;font-size:14px;line-height:22px;color:var(--muted-fg);white-space:nowrap;font-variant-numeric:tabular-nums;text-align:right}
.doc>.l2{grid-column:2 / 4;grid-row:2;display:flex;gap:12px;align-items:flex-start;min-width:0;font-size:13px;line-height:18px;color:var(--muted-fg)}
.doc .meta{flex:1;display:flex;flex-wrap:wrap;column-gap:12px;min-width:0}
.doc .meta>*{overflow-wrap:anywhere}
.doc .st{flex:none;margin-left:auto;min-height:18px;height:18px;line-height:16px;padding:0 6px;font-size:11px;border-radius:6px}
.doc>.act{grid-column:4;grid-row:1 / span 2;align-self:center}
.doc.del>.tt,.doc.del>.th{color:var(--muted-fg)}
.narrow .doc{padding-left:12px;column-gap:10px;grid-template-columns:36px minmax(0,1fr) max-content 44px}
.narrow .doc>.th{width:36px;height:36px}
.narrow .doc::after{left:58px}
.sk{display:inline-block}
.chiprow{display:flex;flex-wrap:wrap;gap:8px;padding:0 16px 6px}
.chip{display:inline-flex;align-items:center;gap:4px;height:44px;padding:0 14px;border-radius:22px;font-size:15px;font-weight:500;white-space:nowrap;background:var(--surface);color:var(--fg);border:1px solid var(--border)}
.chip.on{background:var(--yellow-subtle);border-color:oklch(0.32 0.06 85)}
.srch{display:flex;align-items:center;gap:8px;height:44px;border-radius:12px;background:var(--surface);padding:0 12px;color:var(--muted-fg);font-size:16px}
.foot{display:flex;flex-direction:column;align-items:center;gap:8px;padding:16px}
.panelhead{display:flex;align-items:center;gap:8px;height:56px;padding:0 8px 0 20px;border-bottom:1px solid var(--border);flex:none}
dl[data-keytrack]{margin:0}
dl[data-keytrack]>.kv{display:grid;grid-template-columns:112px minmax(0,1fr);column-gap:16px;padding:12px 0;font-size:15px;line-height:20px}
dl[data-keytrack]>.kv>dt{color:var(--muted-fg)}
dl[data-keytrack]>.kv>dd{margin:0;overflow-wrap:anywhere}
.pv{border-radius:12px;background:oklch(0.93 0 0);display:flex;flex-direction:column;gap:8px;padding:20px 18px;flex:none}
.pv i{display:block;height:6px;border-radius:3px;background:oklch(0.78 0 0)}
.tbl th{position:sticky;top:0;background:var(--card);font-size:12px;font-weight:600;color:var(--muted-fg);height:36px;padding:0 12px;border-bottom:1px solid var(--border);white-space:nowrap;text-align:left}
.tbl td{height:40px;padding:8px 12px;border-bottom:1px solid var(--separator);overflow-wrap:anywhere;vertical-align:top;font-size:14px;line-height:22px}
.tbl tr.grp th{background:var(--bg);height:32px;padding:0 12px;text-transform:uppercase;letter-spacing:0.04em}
.tbl tr[aria-selected=true] td{background:var(--raised)}
.tbl tr[aria-selected=true] td:first-child{box-shadow:inset 2px 0 0 var(--primary)}
.tbl .st{min-height:20px;height:20px;line-height:18px;padding:0 6px;font-size:12px;border-radius:6px;white-space:nowrap}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
`

const thumb = (x, s = 18) => `<span class="th" aria-hidden="true">${icon(x.ic, { size: s })}</span>`
const pill = (st, cls = 'st') => (st ? `<span class="pill ${TONE[st]} ${cls}">${c(st)}</span>` : '')

function docRow(x, { role = 'ADMIN', sel = false } = {}) {
  const r = ROLE[role]
  const meta = `${r.owner ? fx(x.own) : ''}${fx(x.size)}`
  return `<div class="doc${x.st === 'stDeleted' ? ' del' : ''}" data-trow ${sel ? 'aria-current="true" style="background:var(--raised);box-shadow:inset 2px 0 0 var(--primary)"' : ''}>${thumb(x)}<span class="tt">${fx(x.name)}</span><span class="dt">${fx(x.date)}</span><span class="l2"><span class="meta">${meta}</span>${pill(x.st)}</span><button type="button" class="iconbtn act" aria-haspopup="menu" aria-label="${S.actions[0]}: ${x.name}">${icon('ellipsis', { size: 20 })}</button></div>`
}
const skRow = (i) =>
  `<div class="doc" data-trow aria-hidden="true"><span class="th sk" style="border:0"></span><span class="tt"><span class="sk" style="width:${[170, 130, 150][i % 3]}px;height:14px"></span></span><span class="dt"><span class="sk" style="width:36px;height:12px"></span></span><span class="l2"><span class="meta"><span class="sk" style="width:110px;height:10px"></span></span></span><span class="act" style="width:44px;height:44px"></span></div>`

const secHead = (sec, n) =>
  `<div class="sechead sticky" style="padding:8px 16px">${c(sec, 'span', 'class="t-over"')}${n == null ? '' : fx(n, 'class="t-foot muted num"')}</div>`

function docList(rows, { role = 'ADMIN', totals = true, sel = -1 } = {}) {
  return `<div data-list>${ORDER.filter((s) => rows.some((x) => x.sec === s))
    .map(
      (s) =>
        `${secHead(s, totals ? (role === 'ADMIN' ? TOTAL[s] : rows.filter((x) => x.sec === s).length) : null)}<div>${rows
          .filter((x) => x.sec === s)
          .map((x) => docRow(x, { role, sel: rows.indexOf(x) === sel }))
          .join('')}</div>`,
    )
    .join('')}</div>`
}

// ---------- Toolbar (phone and tablet) ----------
function toolbar({ role = 'ADMIN', q = '', cat = 'catAll', arch = false } = {}) {
  const r = ROLE[role]
  const search = `<div style="padding:4px 16px 10px"><div class="srch" role="searchbox" aria-label="${S.search[0]}">${icon('search', { size: 18 })}${q ? fx(q, 'style="color:var(--fg)"') : c('search')}</div></div>`
  const chip = (k, on = false, chev = true) =>
    `<span class="chip${on ? ' on' : ''}" role="button" ${chev ? 'aria-haspopup="listbox"' : `aria-pressed="${on}"`}>${c(k)}${chev ? icon('chevron-down', { size: 15 }) : ''}</span>`
  const sortChip = `<span class="chip" role="button" aria-haspopup="listbox" aria-label="${S.sortLabel[0]}: ${S.sortNew[0]}">${icon('arrow-down', { size: 15 })}${c('sortNew')}</span>`
  return `${search}<div class="chiprow">${chip(cat, cat !== 'catAll')}${r.filterOwner ? chip('ownerAll') : ''}${r.archive ? chip('archive', arch, false) : ''}${sortChip}</div>`
}

const stateBlock = ({ ic, tone = 'var(--muted-fg)', title, text, action = '', alert = false }) =>
  `<div ${alert ? 'role="alert"' : ''} class="col" style="align-items:center;text-align:center;gap:6px;padding:48px 32px 24px">
  <span style="width:52px;height:52px;border-radius:16px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:${tone}">${icon(ic, { size: 24 })}</span>
  ${c(title, 'div', 'class="t-head" style="margin-top:10px"')}${text ? c(text, 'div', 'class="t-foot muted" style="max-width:300px"') : ''}${action ? `<div style="margin-top:14px">${action}</div>` : ''}</div>`
const retryBtn = `<button type="button" class="btn secondary">${icon('rotate-cw', { size: 18 })}${c('retry')}</button>`
const resetBtn = `<button type="button" class="btn secondary">${c('resetFilters')}</button>`
const offlineBanner = `<div role="status" class="row" style="gap:8px;margin:0 12px 8px;padding:8px 12px;border-radius:12px;background:var(--surface);border:1px solid var(--border);font-size:14px;line-height:18px;align-items:flex-start"><span style="color:var(--warning);flex:none">${icon('wifi-off', { size: 16 })}</span>${c('offline')}</div>`
const footer = (loading = false) =>
  `<div class="foot">${loading ? `<div role="status" aria-label="${S.loadingMore[0]}" style="align-self:stretch">${[0, 1, 2].map(skRow).join('')}</div>` : ''}${c('shown', 'div', 'class="t-foot muted num" role="status"')}${loading ? '' : `<button type="button" class="btn secondary">${c('showMore')}</button>`}</div>`

// The body of the list area for one state; the same toolbar stays on top in every state (nothing jumps).
function body(state, role = 'ADMIN') {
  const r = ROLE[role]
  const rows = state === 'archive' ? ARCHIVE_ROWS : r.rows
  switch (state) {
    case 'loading':
      return `${toolbar({ role })}<div role="status" aria-label="${S.loadingMore[0]}"><div class="sechead" style="padding:8px 16px"><span class="sk" style="width:80px;height:12px"></span></div>${[0, 1, 2, 3, 4, 5].map(skRow).join('')}</div>`
    case 'empty':
      return `${toolbar({ role })}${stateBlock({ ic: 'folder-open', title: 'emptyTitle', text: role === 'JUNIOR' ? 'emptyReadText' : 'emptyText' })}`
    case 'filtered':
      return `${toolbar({ role, q: 'акт', cat: 'catContracts' })}${stateBlock({ ic: 'search-x', title: 'noMatchTitle', text: 'noMatchText', action: resetBtn })}`
    case 'error':
      return `${toolbar({ role })}${stateBlock({ ic: 'cloud-alert', tone: 'var(--destructive)', title: 'errorTitle', text: 'errorText', action: retryBtn, alert: true })}`
    case 'offline':
      return `${offlineBanner}${toolbar({ role })}${docList(rows, { role })}`
    case 'long':
      return `${toolbar({ role })}${docList(rows.slice(3, 6), { role })}${footer(true)}`
    case 'long-end':
      return `${toolbar({ role })}${docList(rows.slice(5), { role })}${footer(false)}`
    case 'archive':
      return `${toolbar({ role, arch: true })}${docList(rows, { role, totals: false })}`
    default:
      return `${toolbar({ role })}${docList(rows, { role })}`
  }
}

// ---------- Overlays ----------
const PREVIEW = ADMIN_ROWS[0]
// SOL-D-3 / R15: SENIOR previews another person's scan (any résumé and scan is visible), never another
// person's contract; it is not theirs, so the footer has no «Видалити».
const SENIOR_PREVIEW = ADMIN_ROWS.find((x) => x.sec === 'secScan')
const previewOf = (role) => (role === 'SENIOR' ? SENIOR_PREVIEW : PREVIEW)
const catOf = (x) => x.sec.replace('sec', 'cat')
const kv = (k, v) => `<div class="kv">${c(k, 'dt')}<dd>${v}</dd></div>`
function previewBody(x = PREVIEW, role = 'ADMIN', w = 375) {
  const r = ROLE[role]
  const pvH = w < 640 ? (w <= 320 ? 200 : 260) : 300
  return `<div style="padding:16px 20px">
  <div class="pv" role="img" aria-label="${S.previewAlt[0]}: ${x.name}" style="height:${pvH}px">${[90, 70, 84, 60, 88, 76, 40].map((p) => `<i style="width:${p}%"></i>`).join('')}</div>
  <dl data-keytrack style="margin-top:8px">${kv('kCategory', c(catOf(x)))}${r.owner ? kv('kOwner', fx(x.own)) : ''}${kv('kUploader', fx('Віктор Кравець'))}${kv('kDate', fx(`${x.date}.2026`))}${kv('kSize', fx(x.size))}${x.st ? kv('kStatus', pill(x.st, '')) : ''}${x.sec === 'secContract' ? kv('kProject', fx('Альфа')) : ''}</dl></div>`
}
const previewFooter = (role = 'ADMIN', touch = true, phone = false) => {
  const h = touch ? 44 : 36
  const del = ROLE[role].del(previewOf(role))
  // Every size: the two file actions share one row (equal widths); «Видалити» gets its own row under them,
  // so no action is ever pushed off the 400 px panel or the 320 phone.
  return `<div class="col" style="gap:4px;padding:12px 20px ${phone ? 4 : 12}px;border-top:1px solid var(--border);flex:none"><div class="row" style="gap:8px"><button type="button" class="btn primary grow" style="padding:0 8px;min-height:${h}px">${icon('download', { size: 18 })}${c('download')}</button><button type="button" class="btn secondary grow" style="padding:0 8px;min-height:${h}px">${icon('external-link', { size: 18 })}${c('openTab')}</button></div>${del ? `<button type="button" class="btn ghost" style="color:var(--destructive);min-height:${h}px">${c('delete')}</button>` : ''}</div>`
}
// Phone: the large ResponsiveSheet. «Закрити» sits in the leading slot; the bar title is the category and the
// file name is the body heading, so a long name wraps freely and is never clipped by the 52 px bar.
const previewSheet = (w, role = 'ADMIN', P = previewOf(role)) =>
  `<div class="scrim"></div><div class="sheet" data-ov role="dialog" aria-modal="true" aria-label="${P.name}" style="top:${w <= 320 ? 20 : 54}px;display:flex;flex-direction:column">
  <div class="grabber" aria-hidden="true"></div>
  <div class="sheethead" style="--side:96px"><div class="a"><button type="button" class="btn ghost" style="padding:0 8px;font-weight:400">${c('close')}</button></div>${c(catOf(P), 'div', 'class="t"')}<div class="a r"></div></div>
  <div style="flex:1;min-height:0;overflow:hidden">${fx(P.name, 'role="heading" aria-level="2" class="t-head" style="display:block;padding:4px 20px 0;overflow-wrap:anywhere"')}${previewBody(P, role, w)}</div>
  <div style="padding-bottom:${safeBottom(w)}px">${previewFooter(role, true, true)}</div></div>`
// Tablet / desktop: the side panel (400 at 640-1023, 420 at 1024-1439 modal, 480 at >= 1440 non-modal).
const panelW = (w) => (w < 1024 ? 400 : w < 1440 ? 420 : 480)
const previewPanel = (w, role = 'ADMIN') => {
  const modal = w < 1440
  const touch = w < 1024
  const P = previewOf(role)
  return `<aside data-ov role="dialog" ${modal ? 'aria-modal="true"' : ''} aria-label="${P.name}" class="col" style="${modal ? 'position:absolute;right:0;top:0;bottom:0;z-index:75;box-shadow:-20px 0 60px oklch(0 0 0 / 0.5);' : 'flex:none;'}width:${panelW(w)}px;background:var(--popover);border-left:1px solid var(--border)">
  <div class="panelhead" data-panehead><div class="grow t-head">${fx(P.name)}</div><button type="button" class="iconbtn" aria-label="${S.close[0]}" style="width:${touch ? 44 : 36}px;height:${touch ? 44 : 36}px">${icon('x', { size: 18 })}</button></div>
  <div style="flex:1;min-height:0;overflow:hidden">${previewBody(P, role, w)}</div>${previewFooter(role, touch)}</aside>`
}
const scrim = '<div class="scrim" style="z-index:70"></div>'

// Upload: «Додати файл» opens the system picker; the chosen file lands in this short form.
const field = (k, inner, hint = '') =>
  `<div style="padding:0 20px 4px">${c(k, 'div', 'class="t-foot muted" style="margin-bottom:6px"')}${inner}<div class="t-foot muted" style="min-height:18px;margin-top:4px">${hint ? c(hint) : ''}</div></div>`
const seg = (keys, on) =>
  `<div role="radiogroup" aria-label="${S.kCategory[0]}" class="row" style="gap:4px;padding:3px;border-radius:12px;background:var(--surface);border:1px solid var(--border)">${keys
    .map(
      (k) =>
        `<span role="radio" aria-checked="${k === on}" class="grow" style="height:44px;display:grid;place-items:center;border-radius:9px;font-size:15px;font-weight:500;${k === on ? 'background:var(--raised);color:var(--fg)' : 'color:var(--muted-fg)'}">${c(k)}</span>`,
    )
    .join('')}</div>`
const pick = (v) =>
  `<div role="button" aria-haspopup="dialog" class="row" style="height:48px;padding:0 12px;border-radius:12px;background:var(--surface);border:1px solid var(--input-border);font-size:16px">${fx(v, 'class="grow"')}${icon('chevron-down', { size: 18 })}</div>`
function uploadBody(role = 'ADMIN', cat = 'catResume') {
  const cats =
    role === 'JUNIOR' || role === 'HR'
      ? ['catResume', 'catScan']
      : ['catResume', 'catScan', 'catContract']
  const self = role === 'JUNIOR' || role === 'DROP'
  return `<div class="row" style="gap:12px;margin:8px 20px 16px;padding:10px 4px 10px 12px;border-radius:12px;border:1px solid var(--border)">${thumb({ ic: 'file-text' })}<div class="grow col" style="min-width:0">${fx(cat === 'catContract' ? 'Договір, Ірина Тест.pdf' : 'Резюме, Ірина Тест.pdf', 'style="font-size:16px;line-height:22px;overflow-wrap:anywhere"')}${fx('1,2 МБ', 'class="t-foot muted"')}</div><button type="button" class="btn ghost" style="color:var(--primary);padding:0 10px">${c('replace')}</button></div>
  ${field('kCategory', seg(cats, cat))}${cat === 'catContract' ? field('kProject', pick('Платформа курсів')) : ''}${self ? '' : field('kOwner', pick('Ірина Тест'), cat === 'catContract' ? '' : 'ownerHint')}`
}
const uploadSheet = (w, role = 'ADMIN', cat) =>
  `<div class="scrim"></div><div class="sheet" data-ov role="dialog" aria-modal="true" aria-label="${S.newDoc[0]}" style="display:flex;flex-direction:column">
  <div class="grabber" aria-hidden="true"></div>
  <div class="sheethead" style="--side:100px"><div class="a"><button type="button" class="btn ghost" style="padding:0 8px;font-weight:400">${c('cancel')}</button></div>${c('newDoc', 'div', 'class="t"')}<div class="a r"></div></div>
  ${uploadBody(role, cat)}<div style="padding:8px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn primary" style="width:100%">${c('addSubmit')}</button></div></div>`
const uploadPanel = (w, role = 'ADMIN', cat) => {
  const touch = w < 1024
  return `<aside data-ov role="dialog" ${w < 1440 ? 'aria-modal="true"' : ''} aria-label="${S.newDoc[0]}" class="col" style="${w < 1440 ? 'position:absolute;right:0;top:0;bottom:0;z-index:75;box-shadow:-20px 0 60px oklch(0 0 0 / 0.5);' : 'flex:none;'}width:${panelW(w)}px;background:var(--popover);border-left:1px solid var(--border)">
  <div class="panelhead" data-panehead>${c('newDoc', 'div', 'class="grow t-head"')}<button type="button" class="iconbtn" aria-label="${S.close[0]}" style="width:${touch ? 44 : 36}px;height:${touch ? 44 : 36}px">${icon('x', { size: 18 })}</button></div>
  <div style="flex:1;min-height:0;padding-top:8px">${uploadBody(role, cat)}</div>
  <div class="row" style="gap:8px;padding:12px 20px;border-top:1px solid var(--border);justify-content:flex-end"><button type="button" class="btn secondary" style="min-height:${touch ? 44 : 36}px">${c('cancel')}</button><button type="button" class="btn primary" style="min-height:${touch ? 44 : 36}px">${c('addSubmit')}</button></div></aside>`
}

// The shell's upload pill (enqueueUpload): progress ring, file, percent; a tap opens the queue.
const ring = (pct, size = 26) => {
  const len = 2 * Math.PI * 15
  return `<svg width="${size}" height="${size}" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" fill="none" stroke="oklch(1 0 0 / 0.14)" stroke-width="3"/><circle cx="18" cy="18" r="15" fill="none" stroke="var(--primary)" stroke-width="3" stroke-linecap="round" stroke-dasharray="${len.toFixed(1)}" stroke-dashoffset="${(len * 0.38).toFixed(1)}" transform="rotate(-90 18 18)"/></svg>`
}
const floatBox = (pos, inner, h = 52) =>
  `<div data-ov data-float class="row" style="position:absolute;z-index:80;gap:10px;min-height:${h}px;padding:4px 4px 4px 12px;border-radius:14px;background:oklch(0.2 0.006 85);border:1px solid oklch(0.28 0.006 85);box-shadow:0 10px 30px oklch(0 0 0 / 0.5);font-size:14px;line-height:18px;${pos}">${inner}</div>`
const uploadPill = (pos, btn = 44) =>
  floatBox(
    pos,
    `<span role="progressbar" aria-label="${S.uploading[0]}: Резюме, Ірина Тест.pdf" aria-valuemin="0" aria-valuemax="100" aria-valuenow="62" style="display:grid;flex:none">${ring(62)}</span><span class="grow col" style="min-width:0">${c('uploading', 'span', 'class="muted t-foot"')}${fx('Резюме, Ірина Тест.pdf', 'style="overflow-wrap:anywhere"')}</span>${fx('62%', 'class="num" style="flex:none"')}<button type="button" class="iconbtn" style="width:${btn}px;height:${btn}px" aria-label="${S.uploading[0]}">${icon('chevron-up', { size: 18 })}</button>`,
  )
// Owner R1: the foundation snackbar, bottom centre on every width; the file name is dropped (one line).
const snackBottom = (w) => (w < 640 ? TABBAR_H + safeBottom(w) + 8 : 24)
const undoToast = (w, btn = 44) =>
  snackbar(c('deletedToast'), c('cancel'), { bottom: snackBottom(w), btn })
const phoneFloat = (w) =>
  w < 360
    ? `left:12px;right:12px;bottom:${TABBAR_H + safeBottom(w) + 16 + 56 + 8}px`
    : `left:12px;right:80px;bottom:${TABBAR_H + safeBottom(w) + 16}px`

// Hard delete (ADMIN, from the archive): a label/value grid, never a wall of text.
// soft: a non-ADMIN owner's delete (soft delete; only ADMIN can restore, so no undo): today's confirm.
const CONFIRM = {
  hard: { t: 'hardDeleteTitle', x: 'hardDeleteText', b: 'hardDelete' },
  soft: { t: 'archiveTitle', x: 'archiveText', b: 'archiveSubmit' },
}
const confirmBody = (k = 'hard') =>
  `${c(CONFIRM[k].t, 'div', 'class="t-head" style="padding:0 20px"')}${c(CONFIRM[k].x, 'div', 'class="t-foot muted" style="padding:4px 20px 0"')}<dl data-keytrack style="padding:8px 20px">${k === 'hard' ? `${kv('kFile', fx(ARCHIVE_ROWS[0].name))}${kv('kOwner', fx(ARCHIVE_ROWS[0].own))}${kv('kDeleted', fx('18.11.2026'))}` : `${kv('kFile', fx('Резюме, Ірина Тест.pdf'))}${kv('kCategory', c('catResume'))}`}</dl>`
const confirmSheet = (w, k = 'hard') =>
  `<div class="scrim"></div><div class="sheet" data-ov role="alertdialog" aria-modal="true" aria-label="${S[CONFIRM[k].t][0]}" style="display:flex;flex-direction:column;padding-top:20px">${confirmBody(k)}<div class="col" style="gap:8px;padding:8px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn secondary" style="color:var(--destructive)">${c(CONFIRM[k].b)}</button><button type="button" class="btn secondary" style="font-weight:700">${c('cancel')}</button></div></div>`
const confirmDialog = (touch, k = 'hard') =>
  `${scrim}<div data-ov role="alertdialog" aria-modal="true" aria-label="${S[CONFIRM[k].t][0]}" style="position:absolute;z-index:80;left:50%;top:50%;transform:translate(-50%,-50%);width:480px;padding:20px 0 16px;border-radius:16px;background:var(--popover);border:1px solid var(--border)">${confirmBody(k)}<div class="row" style="gap:8px;padding:8px 20px 0;justify-content:flex-end"><button type="button" class="btn secondary" style="min-height:${touch ? 44 : 36}px">${c('cancel')}</button><button type="button" class="btn secondary" style="min-height:${touch ? 44 : 36}px;color:var(--destructive)">${c(CONFIRM[k].b)}</button></div></div>`

// ---------- Phone (< 640): the foundation tab screen ----------
const addFab = (w, snack = false) =>
  `<button type="button" class="fab" aria-label="${S.add[0]}" style="bottom:${snack ? fabAboveSnack(snackBottom(w)) : TABBAR_H + safeBottom(w) + 16}px">${icon('plus', { size: 26, stroke: 2.4 })}</button>`
function phoneFrame(w, h, { role = 'ADMIN', state = 'list', overlay = '', snack = false }) {
  const html = tabScreen({
    w,
    h,
    role,
    active: '/documents',
    title: S.title[0],
    body: `<div data-screen>${body(state, role)}</div>`,
    overlay: overlay + (ROLE[role].add ? addFab(w, snack) : ''),
    showFab: false,
    // The end-of-batch states are drawn scrolled to the list end: the bar shows the inline title.
    scrolled: state.startsWith('long') ? (w <= 320 ? 300 : 250) : false,
    search: false,
  })
  // The large title is the page h1 (one per frame).
  return html.replace(
    /<div class="t-large">([^<]*)<\/div>/,
    '<h1 class="t-large" style="margin:0">$1</h1>',
  )
}

// ---------- Tablet (640-1023): rail + one pane ----------
function railItems(role) {
  const rest = GROUPS.flatMap((g) => g.items).filter(
    (d) => allowed(role).includes(d) && !TABS[role].includes(d),
  )
  return [...TABS[role], ...rest]
}
function rail(role, h) {
  const budget = h - 24 - 120 - 64 - 20
  const itemH = (d) => 16 + 24 + 4 + 13 * Math.ceil(DEST[d].label.length / 10) + 2
  const shown = []
  for (const d of railItems(role))
    if (shown.reduce((a, x) => a + itemH(x), 0) + itemH(d) + 58 <= budget) shown.push(d)
  const item = (d, on, label, ic) =>
    `<div class="col" ${on ? 'aria-current="page"' : ''} style="align-items:center;gap:4px;width:68px;padding:8px 0;border-radius:14px;${on ? 'background:var(--raised)' : ''};color:${on ? 'var(--fg)' : 'var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(ic, { size: 24, stroke: on ? 2.1 : 1.75 })}</span><span style="font-size:11px;line-height:13px;font-weight:500;text-align:center;max-width:66px">${label}</span></div>`
  return `<nav aria-label="Основна навігація" class="col" style="width:80px;flex:none;align-items:center;gap:2px;padding:12px 0 20px;border-right:1px solid var(--border);background:oklch(0.095 0.002 85)">
  ${brandMark(36)}<div style="height:10px"></div>
  <div aria-label="${S.add[0]}" role="button" style="width:52px;height:52px;border-radius:16px;background:var(--primary);color:var(--primary-fg);display:grid;place-items:center;margin-bottom:10px">${icon('plus', { size: 24, stroke: 2.4 })}</div>
  ${shown.map((d) => item(d, d === '/documents', DEST[d].label, DEST[d].icon)).join('')}${item('more', false, 'Ще', 'ellipsis')}
  <div style="flex:1"></div></nav>`
}
function tabletFrame(w, h, { role = 'ADMIN', state = 'list', overlay = '' }) {
  return `<div class="device touch" style="width:${w}px;height:${h}px;position:relative">
  <div class="row" style="height:24px;padding:0 20px;justify-content:space-between;font-size:13px;font-weight:600;flex:none"><span>9:41 вт 17 лист.</span><span class="row" style="gap:6px">${icon('wifi', { size: 14, stroke: 2.2 })}100%</span></div>
  <div class="row grow" style="align-items:stretch;min-height:0;position:relative">${rail(role, h)}
  <section aria-label="${S.title[0]}" class="col grow" style="min-width:0">
  <div class="row" style="height:56px;padding:0 8px 0 16px;flex:none"><h1 class="grow t-title" style="margin:0">${S.title[0]}</h1><span class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></span></div>
  <div data-screen style="flex:1;min-height:0;overflow:hidden;max-width:640px">${body(state, role)}</div></section>${overlay}</div>
  <div class="homebar" style="width:180px"></div></div>`
}

// ---------- Desktop (>= 1024): sidebar + header + grouped table ----------
function sidebar(role) {
  const ok = new Set(allowed(role))
  const groups = GROUPS.map((g) => ({ ...g, items: g.items.filter((d) => ok.has(d)) })).filter(
    (g) => g.items.length,
  )
  return `<nav aria-label="Основна навігація" class="col" style="width:248px;flex:none;border-right:1px solid var(--border);background:oklch(0.095 0.002 85);padding:12px 10px">
  <div class="row" style="gap:10px;height:40px;padding:0 6px">${brandMark(28)}<div class="grow"><div style="font-size:14px;font-weight:600;line-height:17px">Cheeky Cheese</div><div class="t-cap muted">CRM</div></div></div>
  <div class="row" style="gap:8px;height:36px;margin:12px 0 6px;padding:0 10px;border-radius:9px;background:var(--surface);border:1px solid var(--border);color:var(--muted-fg);font-size:13px">${icon('search', { size: 15 })}<span class="grow">Пошук або команда</span><span class="kbdkey">⌘K</span></div>
  ${groups
    .map(
      (g) =>
        `<div class="row" style="height:28px;margin-top:10px;padding:0 10px"><span class="t-over" style="font-size:11px">${g.title}</span></div>${g.items
          .map((d) => {
            const on = d === '/documents'
            return `<div class="row" ${on ? 'aria-current="page"' : ''} style="gap:10px;height:36px;padding:0 10px;border-radius:8px;font-size:14px;font-weight:${on ? 600 : 500};${on ? 'background:var(--raised);color:var(--fg);box-shadow:inset 2px 0 0 var(--primary)' : 'color:var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(DEST[d].icon, { size: 17 })}</span><span class="grow">${DEST[d].label}</span></div>`
          })
          .join('')}`,
    )
    .join('')}<div style="flex:1"></div></nav>`
}
function deskToolbar({ role = 'ADMIN', q = '', cat = 'catAll', arch = false, count = true }) {
  const r = ROLE[role]
  const dd = (k, on = false) =>
    `<button type="button" class="row" aria-haspopup="listbox" style="gap:4px;height:32px;padding:0 10px;border-radius:8px;font-size:13px;white-space:nowrap;${on ? 'background:var(--yellow-subtle);border:1px solid oklch(0.32 0.06 85);color:var(--fg)' : 'background:none;border:1px solid var(--input-border);color:var(--muted-fg)'}">${c(k)}${icon('chevron-down', { size: 13 })}</button>`
  const tog = `<button type="button" aria-pressed="${arch}" class="row" style="gap:6px;height:32px;padding:0 10px;border-radius:8px;font-size:13px;${arch ? 'background:var(--yellow-subtle);border:1px solid oklch(0.32 0.06 85);color:var(--fg)' : 'background:none;border:1px solid var(--input-border);color:var(--muted-fg)'}">${icon('archive', { size: 14 })}${c('archive')}</button>`
  return `<div class="row" style="gap:8px;flex:none;flex-wrap:wrap"><span class="row" role="searchbox" aria-label="${S.search[0]}" style="gap:8px;height:32px;width:260px;padding:0 10px;border-radius:8px;background:var(--surface);border:1px solid var(--input-border);color:var(--muted-fg);font-size:13px">${icon('search', { size: 14 })}${q ? fx(q, 'class="grow" style="color:var(--fg)"') : c('search', 'span', 'class="grow"')}<span class="kbdkey" data-foundation aria-hidden="true">/</span></span>${dd(cat, cat !== 'catAll')}${r.filterOwner ? dd('ownerAll') : ''}${r.archive ? tog : ''}<button type="button" class="row" aria-haspopup="listbox" aria-label="${S.sortLabel[0]}: ${S.sortNew[0]}" style="gap:4px;height:32px;padding:0 10px;border-radius:8px;font-size:13px;white-space:nowrap;background:none;border:1px solid var(--input-border);color:var(--muted-fg)">${icon('arrow-down', { size: 13 })}${c('sortNew')}</button><span class="grow"></span>${count ? c('shown', 'span', 'class="t-foot muted num" style="white-space:nowrap"') : ''}</div>`
}
function deskTable(rows, { role = 'ADMIN', w, panel = false, sel = -1, skeleton = false }) {
  const r = ROLE[role]
  const wide = w - (panel ? panelW(w) : 0) >= 1180
  const cols = [
    ['colName', 'auto'],
    ...(r.owner ? [['colOwner', 170]] : []),
    ['colDate', 76],
    ...(wide ? [['colSize', 84]] : []),
    ['colStatus', 164],
  ]
  const head = `<tr>${cols.map(([k]) => `<th scope="col">${c(k)}</th>`).join('')}<th scope="col" style="width:48px">${c('actions', 'span', 'class="sr"')}</th></tr>`
  const colg = `<colgroup>${cols.map(([, cw]) => `<col${cw === 'auto' ? '' : ` style="width:${cw}px"`}>`).join('')}<col style="width:48px"></colgroup>`
  const n = cols.length + 1
  const sk = (wd) =>
    `<span class="sk" style="width:${wd}px;height:12px;vertical-align:middle"></span>`
  const tr = (x, i) =>
    skeleton
      ? `<tr data-trow aria-hidden="true"><td>${sk([220, 160, 190][i % 3])}</td>${r.owner ? `<td>${sk(110)}</td>` : ''}<td>${sk(40)}</td>${wide ? `<td>${sk(50)}</td>` : ''}<td>${sk(90)}</td><td></td></tr>`
      : `<tr data-trow ${i === sel ? 'aria-selected="true"' : ''}><td><div class="row" style="gap:10px;align-items:flex-start"><span aria-hidden="true" style="flex:none;color:var(--muted-fg);display:grid;height:22px;place-items:center">${icon(x.ic, { size: 16 })}</span><a href="#preview" style="color:inherit;text-decoration:none;display:block;min-height:24px;overflow-wrap:anywhere">${fx(x.name)}</a></div></td>${r.owner ? `<td class="muted">${fx(x.own)}</td>` : ''}<td class="muted num" style="white-space:nowrap">${fx(x.date)}</td>${wide ? `<td class="muted num" style="white-space:nowrap">${fx(x.size)}</td>` : ''}<td>${pill(x.st)}</td><td style="padding:2px 6px;text-align:center"><button type="button" class="iconbtn" aria-haspopup="menu" aria-label="${S.actions[0]}: ${x.name}" style="width:36px;height:36px">${icon('ellipsis', { size: 16 })}</button></td></tr>`
  const groups = skeleton
    ? `<tbody>${[0, 1, 2, 3, 4, 5].map((i) => tr(null, i)).join('')}</tbody>`
    : ORDER.filter((s) => rows.some((x) => x.sec === s))
        .map(
          (s) =>
            `<tbody><tr class="grp"><th colspan="${n}" scope="colgroup"><span class="row" style="gap:8px">${c(s, 'span', 'class="t-over"')}${fx(role === 'ADMIN' && rows !== ARCHIVE_ROWS ? TOTAL[s] : rows.filter((x) => x.sec === s).length, 'class="t-foot muted num"')}</span></th></tr>${rows
              .map((x, i) => [x, i])
              .filter(([x]) => x.sec === s)
              .map(([x, i]) => tr(x, i))
              .join('')}</tbody>`,
        )
        .join('')
  return `<table class="tbl" aria-label="${S.title[0]}" style="width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0">${colg}<thead>${head}</thead>${groups}</table>`
}
// Owner R3: desktop pages, 50 rows each, as the finance list: range, prev, page numbers, next.
const pager = (on, rangeKey) => {
  const pb = (n) =>
    `<button type="button" class="btn ${n === on ? 'primary' : 'secondary'} sm num" ${n === on ? 'aria-current="page"' : ''} aria-label="${S.pageN[0]} ${n}" style="min-width:32px;padding:0 8px">${fx(n)}</button>`
  const nav = (k, ic, dis) =>
    `<button type="button" class="btn secondary sm${dis ? ' dis' : ''}" ${dis ? 'aria-disabled="true"' : ''} aria-label="${S[k][0]}" style="width:32px;padding:0">${icon(ic, { size: 15 })}</button>`
  const pages = on === 13 ? [1, 2, 3, 11, 12, 13] : [1, 2, 3, 4, 5, 13]
  return `<nav aria-label="${S.pageN[0]}" class="row" data-pager style="gap:6px;justify-content:flex-end;flex:none;font-size:13px">${c(rangeKey, 'span', 'class="muted num" role="status" style="margin-right:6px;white-space:nowrap"')}${nav('prevPage', 'chevron-left', on === 1)}${pages.map((n, i) => (i && n - pages[i - 1] > 1 ? '<span aria-hidden="true" style="width:8px"></span>' : '') + pb(n)).join('')}${nav('nextPage', 'chevron-right', on === 13)}</nav>`
}
const card = (inner) =>
  `<div class="grow" style="min-height:0;overflow:hidden;border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card)">${inner}</div>`
function deskBody(state, role, w, panel) {
  const r = ROLE[role]
  const t = (rows, o = {}) => card(deskTable(rows, { role, w, panel, ...o }))
  const inCard = (x) => card(x)
  switch (state) {
    case 'loading':
      return `${deskToolbar({ role, count: false })}<div role="status" aria-label="${S.loadingMore[0]}" class="grow col" style="min-height:0">${t([], { skeleton: true })}</div>`
    case 'empty':
      return `${deskToolbar({ role, count: false })}${inCard(stateBlock({ ic: 'folder-open', title: 'emptyTitle', text: role === 'JUNIOR' ? 'emptyReadText' : 'emptyText' }))}`
    case 'filtered':
      return `${deskToolbar({ role, q: 'акт', cat: 'catContracts', count: false })}${inCard(stateBlock({ ic: 'search-x', title: 'noMatchTitle', text: 'noMatchText', action: resetBtn }))}`
    case 'error':
      return `${deskToolbar({ role, count: false })}${inCard(stateBlock({ ic: 'cloud-alert', tone: 'var(--destructive)', title: 'errorTitle', text: 'errorText', action: retryBtn, alert: true }))}`
    case 'offline':
      return `${offlineBanner.replace('margin:0 12px 8px', 'margin:0')}${deskToolbar({ role })}${t(r.rows)}`
    case 'long':
      return `${deskToolbar({ role, count: false })}${card(deskTable(r.rows.slice(3, 6), { role, w, panel }))}${pager(2, 'pageRange')}`
    case 'long-end':
      return `${deskToolbar({ role, count: false })}${card(deskTable(r.rows.slice(5), { role, w, panel }))}${pager(13, 'pageRangeEnd')}`
    case 'archive':
      return `${deskToolbar({ role, arch: true, count: false })}${t(ARCHIVE_ROWS)}`
    default:
      return `${deskToolbar({ role, count: false })}${t(r.rows, {
        sel: panel
          ? Math.max(
              0,
              r.rows.findIndex((x) => x.name === previewOf(role).name),
            )
          : -1,
      })}${role === 'ADMIN' ? pager(1, 'shownPage') : ''}`
  }
}
function desktopFrame(w, h, { role = 'ADMIN', state = 'list', overlay = '', panel = '' }) {
  return `<div class="device" style="width:${w}px;height:${h}px;flex-direction:row;position:relative">${sidebar(role)}
  <main class="grow col" style="min-width:0">
  <header class="row" style="height:56px;flex:none;padding:0 20px 0 24px;gap:12px;border-bottom:1px solid var(--border)">
    <div class="grow row" style="gap:8px;font-size:14px"><span class="muted">Робота</span><span class="muted">${icon('chevron-right', { size: 14 })}</span><h1 style="font-size:14px;font-weight:600;margin:0">${S.title[0]}</h1></div>
    <button type="button" class="iconbtn" style="width:36px;height:36px" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 18 })}<i class="dot" style="top:7px;right:7px"></i></button>
    ${ROLE[role].add ? `<button type="button" class="btn primary" style="min-height:36px;font-size:14px;padding:0 14px;border-radius:9px">${icon('plus', { size: 16, stroke: 2.4 })}${c('add')}</button>` : ''}</header>
  <div class="row grow" style="min-height:0;align-items:stretch"><div class="col grow" data-screen style="min-width:0;min-height:0;padding:20px 24px 24px;gap:14px;${w >= 1440 ? 'max-width:1320px' : ''}">${deskBody(state, role, w, !!panel)}</div>${panel}</div></main>${overlay}</div>`
}

// ---------- Frame matrix ----------
const SIZES = [
  [320, 568],
  [375, 812],
  [768, 1024],
  [1024, 768],
  [1440, 900],
]
const wrap = (html, w) => page(`<style>${DOC_CSS}</style>${html}`, { width: w })
function frameFor(base, w, h, { role = 'ADMIN', state = 'list', ov = '', cat, ck } = {}) {
  let html
  if (w < 640) {
    const overlay =
      ov === 'preview'
        ? previewSheet(w, role)
        : ov === 'upload'
          ? uploadSheet(w, role, cat)
          : ov === 'pill'
            ? uploadPill(phoneFloat(w))
            : ov === 'undo'
              ? undoToast(w)
              : ov === 'confirm'
                ? confirmSheet(w, ck)
                : ''
    html = phoneFrame(w, h, { role, state, overlay, snack: ov === 'undo' })
  } else if (w < 1024) {
    const overlay =
      ov === 'preview'
        ? scrim + previewPanel(w, role)
        : ov === 'upload'
          ? scrim + uploadPanel(w, role, cat)
          : ov === 'pill'
            ? uploadPill('right:24px;bottom:24px;width:320px')
            : ov === 'undo'
              ? undoToast(w)
              : ov === 'confirm'
                ? confirmDialog(true, ck)
                : ''
    html = tabletFrame(w, h, { role, state, overlay })
  } else {
    const modal = w < 1440
    const side =
      ov === 'preview' ? previewPanel(w, role) : ov === 'upload' ? uploadPanel(w, role, cat) : ''
    const overlay =
      (side && modal ? scrim + side : '') +
      (ov === 'pill'
        ? uploadPill('right:24px;bottom:24px;width:320px', 32)
        : ov === 'undo'
          ? undoToast(w, 32)
          : ov === 'confirm'
            ? confirmDialog(false, ck)
            : '')
    html = desktopFrame(w, h, { role, state, overlay, panel: side && !modal ? side : '' })
  }
  return {
    name: `${base}-${w}`,
    base,
    width: w,
    height: h,
    html: wrap(html, w),
    forbid: FORBID[role],
  }
}
const VARIANTS = [
  ['list', {}],
  ['loading', { state: 'loading' }],
  ['empty', { state: 'empty' }],
  ['filtered-empty', { state: 'filtered' }],
  ['error', { state: 'error' }],
  ['offline', { state: 'offline' }],
  ['long-loading', { state: 'long' }],
  ['long-more', { state: 'long-end' }],
  ['preview', { ov: 'preview' }],
  ['upload', { ov: 'upload' }],
  ['upload-contract', { ov: 'upload', cat: 'catContract' }],
  ['upload-pill', { ov: 'pill' }],
  ['delete-undo', { ov: 'undo' }],
  ['archive', { state: 'archive' }],
  ['hard-delete', { state: 'archive', ov: 'confirm' }],
  ['senior', { role: 'SENIOR' }],
  ['senior-preview', { role: 'SENIOR', ov: 'preview' }],
  ['senior-delete', { role: 'SENIOR', ov: 'confirm', ck: 'soft' }],
  ['junior', { role: 'JUNIOR' }],
  ['junior-empty', { role: 'JUNIOR', state: 'empty' }],
  ['junior-upload', { role: 'JUNIOR', ov: 'upload' }],
  ['hr', { role: 'HR' }],
  ['drop', { role: 'DROP' }],
]
export function frames() {
  return VARIANTS.flatMap(([base, o]) => SIZES.map(([w, h]) => frameFor(base, w, h, o)))
}
