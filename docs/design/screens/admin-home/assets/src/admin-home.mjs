// Admin home, integrations, wallet (Task 7.1): `admin/index.tsx`, `admin/integrations.index.tsx`,
// `admin/wallet.index.tsx` (+ `ChangeWalletAddressDialog.tsx`), drawn inside the admin layout (Task 3.1).
import { tabScreen } from '../../../_foundation/assets/src/mobile.mjs'
import {
  SIZES,
  copy,
  fx,
  icon,
  sk,
  kv,
  stateBlock,
  floatBox,
  phoneFloat,
  deskFloat,
  safeBottom,
  wrap,
} from './kit.mjs'
import { LAYOUT_STRINGS, SECTIONS, adminFrame } from './layout.mjs'

export const strings = {
  ...LAYOUT_STRINGS,
  // Home (phone hub)
  grpDocs: ['Документи', 'Documents'],
  grpSettings: ['Налаштування', 'Settings'],
  subContracts: ['Шаблони договорів за ролями', 'Contract templates by role'],
  subTos: ['Версії та публікація', 'Versions and publishing'],
  subCompany: ['Гаманець і реквізити', 'Wallet and company details'],
  subLoginAs: ['Перегляд CRM очима користувача', 'See the CRM as another user'],
  subIntegrations: ['Підключені сервіси', 'Connected services'],
  subSources: ['Джерела вакансій', 'Job sources'],
  // Integrations
  intIntro: [
    'Підключення приймають події Meeting Recorder та створюють записи для співбесід.',
    'Connections receive Meeting Recorder events and create interview records.',
  ],
  addConnection: ['Додати підключення', 'Add connection'],
  stOff: ['Вимкнено', 'Off'],
  stNeedSecret: ['Потрібен секрет', 'Secret needed'],
  stPending: ['Очікує перевірки', 'Awaiting check'],
  stOn: ['Підключено', 'Connected'],
  kWebhook: ['Webhook URL', 'Webhook URL'],
  kSecret: ['Секрет', 'Secret'],
  kLastCheck: ['Остання перевірка', 'Last check'],
  kLastEvent: ['Остання подія', 'Last event'],
  kMediaToken: ['Media token', 'Media token'],
  secretSet: ['Секрет налаштовано', 'Secret set'],
  secretUnset: ['Секрет не налаштовано', 'Secret not set'],
  tokenSet: ['Налаштовано', 'Set'],
  tokenUnset: ['Не налаштовано', 'Not set'],
  updated: ['Оновлено:', 'Updated:'],
  never: ['Ще не було', 'Not yet'],
  copyWebhook: ['Копіювати', 'Copy'],
  copied: ['Скопійовано', 'Copied'],
  actRename: ['Перейменувати', 'Rename'],
  actDisable: ['Вимкнути', 'Turn off'],
  actSecretReplace: ['Замінити секрет', 'Replace secret'],
  actTokenCreate: ['Створити media token', 'Create media token'],
  actReset: ["Скинути прив'язку", 'Reset binding'],
  intEmpty: ['Підключень Meeting Recorder поки немає', 'No Meeting Recorder connections yet'],
  intError: [
    'Не вдалося завантажити підключення Meeting Recorder.',
    'Could not load Meeting Recorder connections.',
  ],
  retry: ['Повторити', 'Retry'],
  tokenTitle: ['Media token для Meeting Recorder', 'Media token for Meeting Recorder'],
  tokenDesc: [
    'Цей token показується лише один раз. Скопіюйте його в налаштування CRM destination у розширенні. Після заміни попередній token одразу перестає працювати.',
    'This token is shown only once. Copy it into the CRM destination settings of the extension. After a replacement the previous token stops working at once.',
  ],
  done: ['Готово', 'Done'],
  resetTitle: ["Скинути прив'язку?", 'Reset the binding?'],
  resetDesc: [
    'Закріплену ідентичність рекордера буде очищено. Перед підключенням нового джерела потрібно буде налаштувати новий signing secret.',
    'The pinned recorder identity will be cleared. Before a new source connects, a new signing secret must be set.',
  ],
  cancel: ['Скасувати', 'Cancel'],
  // Wallet
  walletTitle: ['Гаманець компанії (USDT ERC-20)', 'Company wallet (USDT ERC-20)'],
  currentAddr: ['Поточна адреса', 'Current address'],
  network: ['Мережа: Ethereum ERC-20', 'Network: Ethereum ERC-20'],
  noAddr: ['Адресу не налаштовано', 'No address set'],
  changeAddr: ['Змінити адресу', 'Change address'],
  copyAddr: ['Копіювати адресу', 'Copy address'],
  reqTitle: ['Реквізити компанії', 'Company details'],
  reqHint: [
    'Markdown. Цей блок додається в кінець кожного нового контракту під заголовком «Реквізити компанії». Шаблони контрактів змінювати не потрібно. Зміни стосуються лише майбутніх підписань, уже підписані контракти не змінюються.',
    'Markdown. This block is added at the end of every new contract under the heading «Company details». Contract templates need no change. Changes apply only to future signings; contracts already signed do not change.',
  ],
  save: ['Зберегти', 'Save'],
  saving: ['Збереження', 'Saving'],
  saved: ['Реквізити збережено', 'Company details saved'],
  changeTitle: ['Змінити адресу гаманця компанії', 'Change the company wallet address'],
  changeDesc: [
    'Зміна ERC-20 адреси для отримання USDT-депозитів',
    'Change of the ERC-20 address that receives USDT deposits',
  ],
  newAddr: ['Нова адреса (ERC-20)', 'New address (ERC-20)'],
  newAddrHint: [
    'Ethereum ERC-20, починається з\u00a00x, 42 символи',
    'Ethereum ERC-20, starts with 0x, 42 characters',
  ],
  saveAddr: ['Зберегти адресу', 'Save address'],
  confirmTitle: ['Змінити адресу гаманця?', 'Change the wallet address?'],
  was: ['Було', 'Was'],
  next: ['Стане', 'Will be'],
  confirmSave: ['Зберегти зміну', 'Save the change'],
  backToForm: ['Повернутися до форми', 'Back to the form'],
}
const S = strings
const c = copy(S)

// Invented fixtures only. Addresses: the foundation's WALLETS example plus one more test-pattern value.
const ADDR = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD'
const ADDR_NEW = '0x8bC4e1D2f9A07b3C6E5d4F2a1B0c9D8e7F6a5B4c'
// Never a real webhook URL or token: a placeholder host and a masked tail.
const HOOK = 'https://api.example.test/hooks/mr/••••••••'
const TOKEN = 'mrt_••••••••••••••••••••••••'
const CONNS = [
  {
    name: 'Співбесіди, офіс',
    st: ['stOn', 'ok'],
    secret: 'secretSet',
    secretAt: '2 груд. 2026',
    check: '4 груд. 2026, 18:20',
    event: '4 груд. 2026, 18:21',
    token: 'tokenSet',
    tokenAt: '2 груд. 2026',
  },
  {
    name: 'Демо-кімната',
    st: ['stNeedSecret', 'warn'],
    secret: 'secretUnset',
    check: null,
    event: null,
    token: 'tokenUnset',
  },
]
const REQ = [
  '**ТОВ «Чіз Лаб»**',
  'Код ЄДРПОУ: 00000000',
  'IBAN: UA00 0000 0000 0000 0000 0000 000',
  'Банк: Тестовий банк',
  'Адреса: м. Київ, вул. Прикладна, 1',
  'Директор: Олена Прикладна',
]

const CSS = `
:root{--content-max:760px}
.card{border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card)}
.card>.ch{display:flex;align-items:flex-start;gap:12px;padding:14px 8px 4px 16px}
.card>.cb{padding:0 16px 8px}
.card .kv{border-top:1px solid var(--separator)}
.mono{font-family:ui-monospace,'SF Mono',Menlo,Consolas,monospace;font-size:14px;line-height:20px;word-break:break-all}
.area{border-radius:var(--r-lg);background:var(--surface);border:1px solid var(--input-border);padding:12px 14px;font-size:15px;line-height:22px;min-height:220px}
.menu{position:absolute;z-index:75;width:248px;background:var(--popover);border:1px solid var(--border);border-radius:12px;padding:4px;box-shadow:0 20px 50px oklch(0 0 0 / 0.6)}
.menu [role=menuitem]{display:flex;align-items:center;gap:10px;height:36px;padding:0 10px;border-radius:8px;font-size:14px}
.menu [role=menuitem].on{background:var(--raised)}
.msheet [role=menuitem]{display:flex;align-items:center;gap:14px;min-height:52px;padding:0 20px;font-size:17px;border-top:1px solid var(--separator)}
.dlg{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:440px;z-index:90;background:var(--popover);border:1px solid oklch(0.28 0.006 85);border-radius:16px;box-shadow:0 30px 80px oklch(0 0 0 / 0.7);padding:24px}
.cmp{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:baseline;column-gap:16px;row-gap:8px;margin:0}
.cmp dt{margin:0}
.cmp dd{margin:0}
`

// ---------- shared pieces ----------
const touchOf = (w) => w < 1024
const btn = (k, w, cls = 'primary', attrs = '') =>
  `<button type="button" class="btn ${cls} ${touchOf(w) ? '' : 'sm'}" ${attrs} style="${touchOf(w) ? '' : 'min-height:32px'}">${c(k)}</button>`
const iconBtn = (ic, label, w) =>
  `<button type="button" class="iconbtn" aria-label="${label}" style="${touchOf(w) ? '' : 'width:32px;height:32px;border-radius:8px'}">${icon(ic, { size: touchOf(w) ? 20 : 16 })}</button>`
const h2 = (k) => c(k, 'h2', 'class="t-title grow" style="margin:0"')
const ov = (html) => `<div data-ov style="display:contents">${html}</div>`

// Phone: a bottom sheet (foundation .sheet + .sheethead); ≥ 640: a centred dialog.
function modal(w, { id, title, body, actions }) {
  if (w < 640)
    return ov(
      `<div class="scrim" style="z-index:70"></div><div class="sheet" role="dialog" aria-modal="true" aria-labelledby="${id}" style="padding:0 16px ${safeBottom(w) + 16}px"><div class="grabber"></div><div class="sheethead" style="--side:44px"><span></span>${c(title, 'div', `class="t" id="${id}"`)}<span></span></div><div class="col" style="gap:16px;padding-top:8px">${body}<div class="col" style="gap:8px">${actions
        .map(
          ([k, cls, st = '']) =>
            `<button type="button" class="btn ${cls}" style="${st};width:100%;min-height:50px">${c(k)}</button>`,
        )
        .join('')}</div></div></div>`,
    )
  const touch = touchOf(w)
  return ov(
    `<div class="scrim" style="z-index:80"></div><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="${id}"><div class="col" style="gap:20px">${c(title, 'div', `class="t-head" id="${id}"`)}${body}<div class="row" style="gap:8px;justify-content:flex-end">${actions
      .slice()
      .reverse()
      .map(
        ([k, cls, st = '']) =>
          `<button type="button" class="btn ${cls}" style="${st};${touch ? 'min-height:44px' : 'min-height:36px;font-size:14px'}">${c(k)}</button>`,
      )
      .join('')}</div></div></div>`,
  )
}
// Irreversible action confirm: phone = the foundation action sheet (two 56 px rows); ≥ 640 = a dialog.
function actionConfirm(w, { id, title, desc, action }) {
  if (w >= 640)
    return modal(w, {
      id,
      title,
      body: c(desc, 'div', 'class="t-foot muted"'),
      actions: [
        [action, 'secondary', 'color:var(--destructive)'],
        ['cancel', 'secondary'],
      ],
    })
  const row = (k, style) =>
    `<button type="button" style="appearance:none;margin:0;border:0;background:none;font:inherit;color:inherit;width:100%;height:56px;display:grid;place-items:center;font-size:17px;font-weight:600;${style}">${c(k)}</button>`
  return ov(
    `<div class="scrim" style="z-index:70"></div><div role="alertdialog" aria-modal="true" aria-labelledby="${id}" style="position:absolute;left:8px;right:8px;bottom:${safeBottom(w) + 8}px;z-index:75;display:grid;gap:8px"><div style="background:var(--popover);border-radius:14px;border:1px solid var(--border);overflow:hidden;text-align:center"><div style="padding:16px 20px 14px">${c(title, 'div', `class="t-sub" id="${id}" style="font-weight:600"`)}${c(desc, 'div', 'class="t-foot muted" style="margin-top:4px"')}</div>${row(action, 'border-top:1px solid var(--separator);color:var(--destructive)')}</div>${row('cancel', 'background:var(--popover);border-radius:14px;border:1px solid var(--border)')}</div>`,
  )
}
const snack = (w, k) =>
  ov(
    floatBox(
      w < 640 ? phoneFloat(w) : deskFloat(w),
      `${icon('check', { size: 18 })}${c(k, 'span', 'class="grow"')}`,
    ),
  )

// ---------- Home ----------
const HUB = [
  ['grpDocs', ['contracts', 'tos']],
  ['grpSettings', ['wallet', 'login-as', 'integrations', 'sources']],
]
const SUB = {
  contracts: 'subContracts',
  tos: 'subTos',
  wallet: 'subCompany',
  'login-as': 'subLoginAs',
  integrations: 'subIntegrations',
  sources: 'subSources',
}
function hubBody() {
  const sec = Object.fromEntries(SECTIONS.map((s) => [s.key, s]))
  return `<nav class="hub" aria-label="${S.navLabel[0]}">${HUB.map(
    ([g, keys]) =>
      `<div class="sechead">${c(g, 'h2', 'class="t-over" style="margin:0"')}</div><ul class="group" style="list-style:none;padding:0">${keys
        .map(
          (k) =>
            `<li><a class="lrow two" href="/admin/${k}" style="--inset:64px;min-height:64px;text-decoration:none;color:inherit"><span class="lead" aria-hidden="true">${icon(sec[k].ic, { size: 20 })}</span><span class="grow col" style="min-width:0">${c(sec[k].label, 'span', 'style="font-size:16px;line-height:22px;font-weight:500"')}${c(SUB[k], 'span', 'style="font-size:13px;line-height:18px;color:var(--muted-fg)"')}</span><span class="chev" aria-hidden="true">${icon('chevron-right', { size: 18 })}</span></a></li>`,
        )
        .join('')}</ul>`,
  ).join('')}</nav>`
}
// ≥ 640 `/admin` redirects to the first section (Контракти, legacy in this wave): its outlet as skeleton rows.
const outlet = () =>
  `<div class="card" aria-hidden="true">${[180, 140, 200, 120, 160]
    .map(
      (x, i) =>
        `<div class="row" style="gap:12px;min-height:56px;padding:8px 16px;${i ? 'border-top:1px solid var(--separator)' : ''}"><span class="sk" style="width:36px;height:36px;border-radius:10px"></span><span class="col grow" style="gap:6px">${sk(x)}${sk(x - 60, 10)}</span>${sk(56)}</div>`,
    )
    .join('')}</div>`

function homeFrame(w, h) {
  if (w < 640)
    return tabScreen({
      w,
      h,
      role: 'ADMIN',
      active: '/admin',
      title: S.adminTitle[0],
      body: `<div data-screen>${hubBody()}</div>`,
      showFab: false,
      search: false,
    }).replace(
      /<div class="t-large">([^<]*)<\/div>/,
      '<h1 class="t-large" style="margin:0">$1</h1>',
    )
  return adminFrame(c, w, h, { active: 'contracts', head: h2('tabContracts'), body: outlet() })
}

// Owner R12: a read-only field with the copy icon button inside it (input group). After a copy the icon turns
// to a check and the line under the field says «Скопійовано»; the line keeps its height, so nothing moves.
function copyField(w, value, { copied = false, label = 'copyWebhook', attrs = '' } = {}) {
  const t = touchOf(w)
  return `<div class="col" style="gap:4px;min-width:0;align-self:stretch"><div class="row" style="gap:4px;align-items:flex-start;padding:2px 2px 2px 12px;border-radius:var(--r-lg);border:1px solid var(--border);background:var(--surface);min-width:0"><code ${attrs} class="mono grow" style="display:block;min-width:0;padding:${t ? 12 : 8}px 0;overflow-wrap:anywhere">${fx(value)}</code><button type="button" class="iconbtn" aria-label="${S[copied ? 'copied' : label][0]}" style="flex:none;width:${t ? 44 : 32}px;height:${t ? 44 : 32}px;color:${copied ? 'var(--positive)' : 'var(--muted-fg)'}">${icon(copied ? 'check' : 'copy', { size: 16 })}</button></div>${c('copied', 'span', `role="status" class="t-foot" style="color:var(--positive);${copied ? '' : 'visibility:hidden'}"`)}</div>`
}

// ---------- Integrations ----------
function connCard(conn, w, { copied = false } = {}) {
  const dateOr = (d) => (d ? fx(d, 'class="num"') : c('never', 'span', 'class="muted"'))
  const withDate = (k, d) =>
    `<span class="col" style="gap:2px">${c(k)}${d ? `<span class="t-foot muted">${c('updated')} ${fx(d, 'class="num"')}</span>` : ''}</span>`
  const hook = copyField(w, HOOK, { copied })
  return `<article class="card" aria-label="${conn.name}"><div class="ch"><div class="col grow" style="gap:6px;min-width:0;padding-top:${touchOf(w) ? 10 : 4}px">${fx(conn.name, 'role="heading" aria-level="3" class="t-head" style="display:block"')}${c(conn.st[0], 'span', `class="pill ${conn.st[1]}" style="align-self:flex-start"`)}</div>${iconBtn('ellipsis', 'Дії з підключенням', w)}</div>
  <div class="cb"><dl data-keytrack>${kv(c, 'kWebhook', hook)}${kv(c, 'kSecret', withDate(conn.secret, conn.secretAt))}${kv(c, 'kLastCheck', dateOr(conn.check))}${kv(c, 'kLastEvent', dateOr(conn.event))}${kv(c, 'kMediaToken', withDate(conn.token, conn.tokenAt))}</dl></div></article>`
}
// Owner R11: the header «Додати підключення» shows only when the list has items; empty keeps its own button.
const intHead = (w, state) =>
  `${h2('tabIntegrations')}${w >= 640 && state === 'ready' ? btn('addConnection', w) : ''}`
const intro = c('intIntro', 'p', 'class="t-foot muted" style="margin:0;max-width:560px"')
const addTrailing = `<button type="button" class="iconbtn" aria-label="${S.addConnection[0]}">${icon('plus', { size: 22 })}</button>`
const skCard = () =>
  `<div class="card" aria-hidden="true"><div class="ch"><span class="col grow" style="gap:8px;padding-top:6px">${sk(180, 16)}${sk(96, 20)}</span></div><div class="cb">${[
    0, 1, 2, 3, 4,
  ]
    .map(
      (i) =>
        `<div class="kv" style="display:grid;grid-template-columns:112px minmax(0,1fr);column-gap:16px;padding:12px 0;border-top:1px solid var(--separator)">${sk(80)}${sk([200, 120, 140, 140, 110][i])}</div>`,
    )
    .join('')}</div></div>`

function intBody(state, w, opts = {}) {
  const cards =
    state === 'loading'
      ? `${skCard()}${skCard()}`
      : state === 'empty'
        ? `<div class="card">${stateBlock(c, { ic: 'plug', title: 'intEmpty', action: btn('addConnection', w) })}</div>`
        : state === 'error'
          ? `<div class="card">${stateBlock(c, { ic: 'circle-alert', tone: 'var(--destructive)', title: 'intError', action: btn('retry', w, 'secondary'), alert: true })}</div>`
          : CONNS.map((x, i) => connCard(x, w, i === 0 ? opts : {})).join('')
  return `${intro}<div class="col" style="gap:12px;max-width:760px">${cards}</div>`
}
function menu(w) {
  const items = ['actRename', 'actDisable', 'actSecretReplace', 'actTokenCreate']
  if (w < 640)
    return ov(
      `<div class="scrim" style="z-index:70"></div><div class="sheet msheet" role="menu" aria-label="Дії з підключенням" style="padding-bottom:${safeBottom(w) + 8}px"><div class="grabber"></div>${fx(CONNS[0].name, 'class="t-foot muted" style="display:block;text-align:center;padding:4px 20px 12px"')}${items
        .map((k) => `<div role="menuitem">${c(k)}</div>`)
        .join(
          '',
        )}<div role="menuitem" style="color:var(--destructive)">${c('actReset')}</div></div>`,
    )
  // Anchored under the first card's «…» button, trailing edge.
  const right = w < 1024 ? 16 + 16 + 8 : Math.max(24, w - 248 - 24 - 760) + 8
  return ov(
    `<div class="menu" role="menu" style="right:${right}px;top:${w < 1024 ? 266 : 252}px">${items
      .map((k, i) => `<div role="menuitem" class="${i === 0 ? 'on' : ''}">${c(k)}</div>`)
      .join(
        '',
      )}<div style="height:1px;background:var(--separator);margin:4px 0"></div><div role="menuitem" style="color:var(--destructive)">${c('actReset')}</div></div>`,
  )
}
function tokenDialog(w, copied = false) {
  const body = `${c('tokenDesc', 'div', 'class="t-foot muted"')}<div class="col" style="gap:8px">${fx(CONNS[0].name, 'class="t-sub" style="font-weight:600"')}${copyField(w, TOKEN, { copied })}</div>`
  return modal(w, { id: 'tk', title: 'tokenTitle', body, actions: [['done', 'primary']] })
}
function intFrame(w, h, state = 'ready', overlay = '') {
  return adminFrame(c, w, h, {
    active: 'integrations',
    head: intHead(w, state),
    phoneTitle: c('tabIntegrations'),
    trailing: state === 'empty' ? '' : addTrailing,
    body: intBody(state, w, { copied: overlay === 'copied' }),
    overlay: overlay === 'copied' ? '' : overlay,
  })
}

// ---------- Wallet ----------
function walletCard(state, w, copied = false) {
  let addr
  if (state === 'loading') addr = `<span aria-hidden="true">${sk(320, 20)}</span>`
  else if (state === 'empty')
    addr = c('noAddr', 'p', 'class="t-sub" style="margin:0;color:var(--warning)"')
  else addr = copyField(w, ADDR, { label: 'copyAddr', attrs: 'data-wallet', copied })
  return `<section class="card" aria-labelledby="wt"><div class="col" style="gap:16px;padding:16px">${c('walletTitle', 'h3', 'id="wt" class="t-head" style="margin:0"')}<div class="col" style="gap:6px">${c('currentAddr', 'div', 'class="t-foot muted"')}${addr}</div>${c('network', 'div', 'class="t-foot muted"')}<div>${btn('changeAddr', w, 'secondary', state === 'loading' ? 'aria-disabled="true"' : '')}</div></div></section>`
}
function reqCard(state, w) {
  const area =
    state === 'loading'
      ? `<span class="sk" aria-hidden="true" style="display:block;width:100%;height:220px;border-radius:var(--r-lg)"></span>`
      : `<div class="area" role="textbox" aria-multiline="true" aria-labelledby="rt">${REQ.map((l) => `<div>${fx(l)}</div>`).join('')}</div>`
  const count = `${REQ.join('\n').length} / 10000`
  return `<section class="card" aria-labelledby="rt"><div class="col" style="gap:12px;padding:16px">${c('reqTitle', 'h3', 'id="rt" class="t-head" style="margin:0"')}${c('reqHint', 'p', 'class="t-foot muted" style="margin:0;max-width:640px"')}${area}<div class="row" style="gap:12px;justify-content:space-between">${fx(count, 'class="t-foot muted num"')}<span class="btn primary ${touchOf(w) ? '' : 'sm'} dis" role="button" aria-disabled="true" style="${touchOf(w) ? '' : 'min-height:32px'}"><span style="display:grid">${c('save', 'span', 'style="grid-area:1/1"')}${c('saving', 'span', 'style="grid-area:1/1;visibility:hidden" aria-hidden="true"')}</span></span></div></div></section>`
}
function walletFrame(w, h, state = 'ready', overlay = '', copied = false) {
  return adminFrame(c, w, h, {
    active: 'wallet',
    head: h2('tabCompany'),
    phoneTitle: c('tabCompany'),
    body: `<div class="col" style="gap:12px;max-width:760px">${walletCard(state, w, copied)}${reqCard(state, w)}</div>`,
    overlay,
  })
}
function changeForm(w) {
  const body = `${c('changeDesc', 'div', 'class="t-foot muted"')}<div class="col" style="gap:6px">${c('currentAddr', 'div', 'class="t-foot muted" style="font-weight:500"')}<code class="mono">${fx(ADDR)}</code></div><div class="field" data-field>${c('newAddr', 'label', 'for="na"')}<div class="input focus" id="na" role="textbox" style="height:auto;min-height:48px;padding:12px 14px">${fx(ADDR_NEW, 'class="mono grow"')}</div>${c('newAddrHint', 'div', 'id="na-h" class="t-foot muted"')}</div>`
  return modal(w, {
    id: 'cw',
    title: 'changeTitle',
    body,
    actions: [
      ['saveAddr', 'primary'],
      ['cancel', 'secondary'],
    ],
  })
}
// Owner rule: a money destination change confirms with the «Було / Стане» grid (foundation moneyEditConfirm
// geometry: record group, comparison grid, actions; groups 32 apart). Addresses in full, monospace, never cut.
function compareConfirm(w) {
  const dd = (v, st) => `<dd><code class="mono" style="display:block;${st}">${v}</code></dd>`
  const grid = `<dl class="cmp" data-compare>${c('was', 'dt', 'class="t-foot muted"')}${dd(`<s>${fx(ADDR)}</s>`, 'color:var(--muted-fg)')}${c('next', 'dt', 'class="t-foot muted"')}${dd(fx(ADDR_NEW), 'font-size:15px;line-height:22px;font-weight:600;color:var(--fg)')}</dl>`
  const record = `<div class="col" style="gap:2px">${c('confirmTitle', 'div', 'class="t-head" id="me-t"')}${c('walletTitle', 'div', 'class="t-foot muted"')}</div>`
  const wide = w >= 640
  const bh = touchOf(w) ? 'min-height:44px' : 'min-height:36px;font-size:14px'
  const actions = wide
    ? `<div class="row" style="gap:8px;justify-content:flex-end"><button type="button" class="btn secondary" style="${bh}">${c('backToForm')}</button><button type="button" class="btn primary" style="${bh}">${c('confirmSave')}</button></div>`
    : `<div class="col" style="gap:8px"><button type="button" class="btn primary" style="width:100%;min-height:50px">${c('confirmSave')}</button><button type="button" class="btn secondary" style="width:100%;min-height:50px">${c('backToForm')}</button></div>`
  const body = `<div class="col" style="gap:32px">${record}${grid}${actions}</div>`
  return ov(
    wide
      ? `<div class="scrim" style="z-index:80"></div><div role="alertdialog" aria-modal="true" aria-labelledby="me-t" class="dlg" style="width:min(520px, calc(100% - 48px))">${body}</div>`
      : `<div class="scrim" style="z-index:76"></div><div role="alertdialog" aria-modal="true" aria-labelledby="me-t" style="position:absolute;left:8px;right:8px;bottom:${safeBottom(w) + 8}px;z-index:77;background:var(--popover);border:1px solid var(--border);border-radius:16px;padding:20px 16px 16px">${body}</div>`,
  )
}

// ---------- frames ----------
const VARIANTS = {
  home: (w, h) => homeFrame(w, h),
  integrations: (w, h) => intFrame(w, h),
  'integrations-loading': (w, h) => intFrame(w, h, 'loading'),
  'integrations-empty': (w, h) => intFrame(w, h, 'empty'),
  'integrations-error': (w, h) => intFrame(w, h, 'error'),
  'integrations-copied': (w, h) => intFrame(w, h, 'ready', 'copied'),
  'integrations-menu': (w, h) => intFrame(w, h, 'ready', menu(w)),
  'integrations-token': (w, h) => intFrame(w, h, 'ready', tokenDialog(w)),
  'integrations-token-copied': (w, h) => intFrame(w, h, 'ready', tokenDialog(w, true)),
  'integrations-reset': (w, h) =>
    intFrame(
      w,
      h,
      'ready',
      actionConfirm(w, { id: 'rs', title: 'resetTitle', desc: 'resetDesc', action: 'actReset' }),
    ),
  wallet: (w, h) => walletFrame(w, h),
  'wallet-copied': (w, h) => walletFrame(w, h, 'ready', '', true),
  'wallet-loading': (w, h) => walletFrame(w, h, 'loading'),
  'wallet-empty': (w, h) => walletFrame(w, h, 'empty'),
  'wallet-change': (w, h) => walletFrame(w, h, 'ready', changeForm(w)),
  'wallet-confirm': (w, h) => walletFrame(w, h, 'ready', compareConfirm(w)),
  'wallet-saved': (w, h) => walletFrame(w, h, 'ready', snack(w, 'saved')),
}
export function frames() {
  return Object.entries(VARIANTS).flatMap(([base, f]) =>
    SIZES.map(([w, h]) => ({
      name: `${base}-${w}`,
      base,
      width: w,
      height: h,
      html: wrap(CSS, f(w, h), w),
      forbid: [],
    })),
  )
}
