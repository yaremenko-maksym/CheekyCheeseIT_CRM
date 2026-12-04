// Terms of use (Task 3.5): `admin/tos.index.tsx`, `admin/tos.new.tsx`.
// The ToS body is legal text: every line drawn here is a neutral placeholder, never real wording.
import {
  SIZES,
  copy,
  fx,
  icon,
  sk,
  kv,
  scrim,
  stateBlock,
  floatBox,
  deskFloat,
  phoneFloat,
  safeBottom,
  phoneStack,
  tabletFrame,
  desktopFrame,
  wrap,
} from './kit.mjs'

export const strings = {
  admin: ['Адмін', 'Admin'],
  navLabel: ['Розділи адміністратора', 'Admin sections'],
  tabContracts: ['Контракти', 'Contracts'],
  tabTos: ['Умови використання', 'Terms of use'],
  tabCompany: ['Компанія', 'Company'],
  tabLoginAs: ['Увійти як', 'Log in as'],
  tabIntegrations: ['Інтеграції', 'Integrations'],
  tabSources: ['Джерела', 'Sources'],
  version: ['Версія', 'Version'],
  stActive: ['Активна', 'Active'],
  stArchive: ['Архів', 'Archive'],
  published: ['Опубліковано', 'Published'],
  newVersion: ['Нова версія умов', 'New terms version'],
  history: ['Історія версій', 'Version history'],
  textLabel: ['Текст умов', 'Terms text'],
  archivedBanner: ['Ви переглядаєте архівну версію', 'You are viewing an archived version'],
  toActive: ['До активної версії', 'Back to the active version'],
  emptyTitle: ['Активної версії ще немає', 'No active version yet'],
  emptyText: [
    'Створіть першу версію умов використання.',
    'Create the first version of the terms of use.',
  ],
  firstVersion: ['Створити першу версію', 'Create the first version'],
  errorTitle: ['Не вдалося завантажити умови', 'Could not load the terms'],
  errorText: ['Перевірте з’єднання і спробуйте ще раз.', 'Check the connection and try again.'],
  retry: ['Спробувати ще', 'Try again'],
  loadingLabel: ['Завантаження', 'Loading'],
  back: ['Умови використання', 'Terms of use'],
  willBe: ['Нова версія', 'New version'],
  preview: ['Попередній перегляд', 'Preview'],
  publish: ['Опублікувати', 'Publish'],
  // today's confirm (tos.new.tsx), kept on every class: the version number and the re-accept warning
  confirmTitle: ['Опублікувати нову версію умов (v4)?', 'Publish new Terms version (v4)?'],
  confirmText: [
    'Поточна версія умов буде деактивована (збережеться в історії). Усі користувачі мають прийняти нову версію умов використання заново.',
    'The current Terms version will be deactivated (kept in history). All users will need to accept the new Terms of Service version again.',
  ],
  kWas: ['Було', 'Was'],
  kWillBe: ['Стане', 'Will be'],
  kChanges: ['Зміни', 'Changes'],
  showDiff: ['Показати зміни', 'Show changes'],
  cancel: ['Скасувати', 'Cancel'],
  close: ['Закрити', 'Close'],
  publishedToast: ['Нову версію умов опубліковано', 'New terms version published'],
}
const S = strings
const c = copy(S)

const VERS = [
  { v: 3, date: '12.11.2026', st: 'stActive' },
  { v: 2, date: '04.08.2026', st: 'stArchive' },
  { v: 1, date: '20.05.2026', st: 'stArchive' },
]

const CSS = `
.tbl td{vertical-align:middle}
.vrow{display:grid;grid-template-columns:minmax(0,1fr) max-content;column-gap:12px;align-items:center;min-height:56px;padding:8px 16px;position:relative;color:inherit;text-decoration:none}
.vrow + .vrow::before{content:'';position:absolute;top:0;left:16px;right:0;height:1px;background:var(--separator)}
.vrow[aria-current=true]{background:var(--raised)}
.vrow[aria-current=true]::after{content:'';position:absolute;left:0;top:8px;bottom:8px;width:2px;border-radius:2px;background:var(--primary)}
.vrow .tt{font-size:15px;line-height:20px;font-weight:500}
.vrow .sb{font-size:13px;line-height:18px;color:var(--muted-fg)}
.read p{font-size:15px;line-height:23px;margin:0 0 10px}
.read .hh{display:block;font-weight:600;font-size:15px;line-height:22px;margin:14px 0 4px}
.ed{display:grid;grid-template-columns:44px minmax(0,1fr);background:oklch(0.13 0.003 85)}
.ed .tx{white-space:pre-wrap;overflow-wrap:anywhere;padding-right:12px}
.ed .h{font-weight:700}
.ed .cur{background:oklch(0.19 0.004 85)}
.card{border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card)}
`

const SECTIONS = [
  ['contracts', 'tabContracts'],
  ['tos', 'tabTos'],
  ['wallet', 'tabCompany'],
  ['login-as', 'tabLoginAs'],
  ['integrations', 'tabIntegrations'],
  ['sources', 'tabSources'],
]
const strip = (touch, pad) =>
  `<nav data-screen data-atabs class="atabs" aria-label="${S.navLabel[0]}" style="padding:0 ${pad}px">${SECTIONS.map(
    ([k, l]) =>
      `<a href="/admin/${k}" ${k === 'tos' ? 'aria-current="page"' : ''} style="height:${touch ? 48 : 40}px">${c(l)}</a>`,
  ).join('')}</nav>`

const vpill = (st) => `<span class="pill ${st === 'stActive' ? 'ok' : ''}">${c(st)}</span>`
const verLabel = (v) => `${c('version')} ${fx(String(v))}`
const retryBtn = `<button type="button" class="btn secondary">${icon('rotate-cw', { size: 18 })}${c('retry')}</button>`

// ---------- Read view of one version ----------
function readText(v, n) {
  return `<article class="read" aria-label="${S.textLabel[0]}">${Array.from(
    { length: n },
    (_, i) =>
      `${fx(`Розділ ${i + 1}`, 'class="hh"')}<p>${fx(`Текст розділу ${i + 1} версії ${v}. Нейтральний абзац-заповнювач на місці юридичного тексту.`)}</p>`,
  ).join('')}</article>`
}
const metaRow = (x) =>
  `<div class="row" style="gap:10px;flex-wrap:wrap"><span class="pill y">${verLabel(x.v)}</span>${vpill(x.st)}<span class="t-foot muted">${c('published')} ${fx(x.date, 'class="num"')}</span></div>`
const banner = (touch) =>
  `<div role="status" class="row" style="gap:10px;padding:8px 8px 8px 14px;border-radius:12px;background:var(--surface);border:1px solid var(--border);font-size:14px;line-height:18px"><span style="color:var(--warning);display:grid;flex:none">${icon('archive', { size: 16 })}</span><span class="grow">${c('archivedBanner')}</span><button type="button" class="btn ghost" style="color:var(--primary);min-height:${touch ? 44 : 32}px;padding:0 10px;font-size:14px">${c('toActive')}</button></div>`
function history(sel, touch) {
  return `<nav aria-label="${S.history[0]}">${c('history', 'h3', 'class="t-over" style="margin:0 0 8px"')}<div class="card" style="overflow:hidden">${VERS.map(
    (x) =>
      `<a class="vrow" href="#v${x.v}" ${x.v === sel ? 'aria-current="true"' : ''} style="min-height:${touch ? 56 : 48}px"><span class="col" style="min-width:0"><span class="tt">${verLabel(x.v)}</span><span class="sb">${fx(x.date, 'class="num"')}</span></span>${vpill(x.st)}</a>`,
  ).join('')}</div></nav>`
}
const loadingBlock = () =>
  `<div role="status" aria-label="${S.loadingLabel[0]}" class="col" style="gap:12px">${sk(220, 20)}${[300, 260, 280, 200, 290, 240].map((x) => sk(x)).join('')}</div>`

// ---------- Phone ----------
function phoneBody(state) {
  const x = state === 'archived' ? VERS[1] : VERS[0]
  switch (state) {
    case 'loading':
      return `<div style="padding:8px 20px">${loadingBlock()}</div>`
    case 'empty':
      return stateBlock(c, {
        ic: 'scroll-text',
        title: 'emptyTitle',
        text: 'emptyText',
        action: btn('firstVersion', 'primary', true, 'plus'),
      })
    case 'error':
      return stateBlock(c, {
        ic: 'cloud-alert',
        tone: 'var(--destructive)',
        title: 'errorTitle',
        text: 'errorText',
        action: retryBtn,
        alert: true,
      })
    case 'new':
      // Same editor as on wide classes; preview and publish sit under it, publish asks to confirm.
      return `<div class="col" style="gap:12px;padding:8px 20px 0"><div class="col" style="gap:2px">${c('willBe', 'span', 'class="t-foot muted"')}<span class="pill y" style="align-self:flex-start">${verLabel(4)}</span></div><div class="col" style="height:340px">${editor()}</div><div class="col" style="gap:8px">${btn('publish', 'primary', true)}${btn('preview', 'secondary', true, 'eye')}</div></div>`
    default:
      return `<div class="col" style="gap:14px;padding:4px 20px 0">${state === 'archived' ? banner(true) : ''}${metaRow(x)}${readText(x.v, 3)}${history(x.v, true)}</div>`
  }
}

// ---------- Tablet / desktop ----------
const ED_LINES = [
  ['h', '# Умови використання'],
  ['', ''],
  ['h', '## Розділ 1'],
  ['', 'Текст розділу 1. Нейтральний абзац-заповнювач.'],
  ['', ''],
  ['h', '## Розділ 2'],
  ['cur', 'Текст розділу 2. Нейтральний абзац-заповнювач.'],
  ['', ''],
  ['h', '## Розділ 3'],
  ['', 'Текст розділу 3. Нейтральний абзац-заповнювач.'],
  ['', ''],
  ['h', '## Розділ 4'],
  ['', 'Текст розділу 4. Нейтральний абзац-заповнювач.'],
]
const editor = () =>
  `<div class="ed code" role="textbox" aria-multiline="true" aria-label="${S.textLabel[0]}" data-fixture style="border:1px solid var(--border);border-radius:var(--r-xl);overflow:hidden;padding:10px 0;flex:1;min-height:0;align-content:start">${ED_LINES.map(([k, t], i) => `<span class="ln ${k === 'cur' ? 'cur' : ''}">${i + 1}</span><span class="tx ${k}">${t || ' '}</span>`).join('')}</div>`
const btn = (k, cls, touch, ic = '') =>
  `<button type="button" class="btn ${cls}" style="min-height:${touch ? 44 : 36}px;font-size:14px;padding:0 14px;border-radius:${touch ? 12 : 9}px">${ic ? icon(ic, { size: 16 }) : ''}${c(k)}</button>`
const backLink = (touch) =>
  `<a href="/admin/tos" class="row" style="gap:4px;align-self:flex-start;min-height:${touch ? 44 : 32}px;padding:0 8px 0 2px;margin-left:-2px;color:var(--muted-fg);text-decoration:none;font-size:14px">${icon('chevron-left', { size: 16 })}${c('back')}</a>`

function wideBody(state, w, touch) {
  const head = (acts) =>
    `<div class="row" style="gap:16px;align-items:center;flex-wrap:wrap">${c('tabTos', 'h2', 'class="t-title" style="margin:0"')}<span class="grow"></span>${acts}</div>`
  const newBtn = btn('newVersion', 'primary', touch, 'plus')
  if (state === 'new') {
    const acts = `<div class="row" style="gap:8px;margin-left:auto">${btn('preview', 'secondary', touch, 'eye')}${btn('publish', 'primary', touch)}</div>`
    return `${backLink(touch)}<div class="row" style="gap:16px;align-items:flex-end;flex-wrap:wrap"><div class="col" style="gap:2px">${c('willBe', 'span', 'class="t-foot muted"')}<span class="row" style="gap:10px">${c('newVersion', 'h2', 'class="t-title" style="margin:0"')}<span class="pill y">${verLabel(4)}</span></span></div>${acts}</div>${editor()}`
  }
  if (state === 'loading')
    return `${head(newBtn)}<div class="card" style="padding:20px">${loadingBlock()}</div>`
  if (state === 'error')
    return `${head(newBtn)}<div class="card">${stateBlock(c, { ic: 'cloud-alert', tone: 'var(--destructive)', title: 'errorTitle', text: 'errorText', action: retryBtn, alert: true })}</div>`
  if (state === 'empty')
    return `${head('')}<div class="card">${stateBlock(c, { ic: 'scroll-text', title: 'emptyTitle', text: 'emptyText', action: btn('firstVersion', 'primary', touch, 'plus') })}</div>`
  const x = state === 'archived' ? VERS[1] : VERS[0]
  const text = `<div class="card col" style="padding:16px 20px;gap:12px;flex:1;min-width:0;min-height:0;overflow:hidden">${metaRow(x)}${readText(x.v, w >= 1024 ? 6 : 4)}</div>`
  const side = `<div style="width:${w >= 1440 ? 320 : 280}px;flex:none">${history(x.v, touch)}</div>`
  const bn = state === 'archived' ? banner(touch) : ''
  return w >= 1024
    ? `${head(newBtn)}${bn}<div class="row grow" style="gap:16px;min-height:0;align-items:flex-start">${text}${side}</div>`
    : `${head(newBtn)}${bn}${history(x.v, touch)}${text}`
}

// ---------- Overlays ----------
const confirmBody = () =>
  `${c('confirmText', 'div', 'class="t-foot muted" style="padding:0 20px"')}<dl data-keytrack style="padding:8px 20px">${kv(c, 'kWas', verLabel(3))}${kv(c, 'kWillBe', verLabel(4))}${kv(c, 'kChanges', fx('+4 рядки, −2 рядки', 'class="num"'))}</dl>`
const confirmDialog = (touch) => {
  const h = touch ? 44 : 36
  return `${scrim}<div data-ov role="alertdialog" aria-modal="true" aria-label="${S.confirmTitle[0]}" style="position:absolute;z-index:80;left:50%;top:50%;transform:translate(-50%,-50%);width:460px;padding:20px 0 16px;border-radius:16px;background:var(--popover);border:1px solid var(--border)">${c('confirmTitle', 'div', 'class="t-head" style="padding:0 20px 8px"')}${confirmBody()}<div class="row" style="gap:8px;padding:8px 20px 0;justify-content:flex-end"><button type="button" class="btn ghost" style="min-height:${h}px;color:var(--primary);margin-right:auto;padding:0 8px">${c('showDiff')}</button><button type="button" class="btn secondary" style="min-height:${h}px">${c('cancel')}</button><button type="button" class="btn primary" style="min-height:${h}px">${c('publish')}</button></div></div>`
}
const confirmSheet = (w) =>
  `<div class="scrim"></div><div class="sheet" data-ov role="alertdialog" aria-modal="true" aria-label="${S.confirmTitle[0]}" style="display:flex;flex-direction:column;padding-top:20px">${c('confirmTitle', 'div', 'class="t-head" style="padding:0 20px 8px"')}${confirmBody()}<div class="col" style="gap:8px;padding:8px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn primary">${c('publish')}</button><button type="button" class="btn secondary">${c('cancel')}</button><button type="button" class="btn ghost" style="color:var(--primary)">${c('showDiff')}</button></div></div>`
const toast = (pos, b = 44) =>
  floatBox(
    pos,
    `<span style="color:var(--positive);flex:none;display:grid">${icon('circle-check', { size: 18 })}</span><span class="grow col" role="status" style="min-width:0">${c('publishedToast')}<span class="t-foot muted">${verLabel(4)}</span></span><button type="button" class="iconbtn" aria-label="${S.close[0]}" style="width:${b}px;height:${b}px">${icon('x', { size: 16 })}</button>`,
  )

// ---------- Frames ----------
function frameFor(base, w, h, { state = 'list', ov = '' } = {}) {
  let html
  if (w < 640) {
    // Publishing works on the phone as on every class today: «Нова версія» in the bar, the editor, the confirm.
    const isNew = state === 'new'
    const trailing =
      state === 'list' || state === 'archived'
        ? `<button type="button" class="iconbtn" aria-label="${S.newVersion[0]}" style="width:44px;height:44px;color:var(--primary)">${icon('plus', { size: 22 })}</button>`
        : ''
    const overlay =
      ov === 'confirm' ? confirmSheet(w) : ov === 'toast' ? toast(phoneFloat(w), 44) : ''
    html = phoneStack({
      w,
      h,
      title: c(isNew ? 'newVersion' : 'tabTos'),
      body: phoneBody(state),
      trailing,
      tabs: !isNew,
      overlay,
    })
  } else {
    const touch = w < 1024
    const body = wideBody(state, w, touch)
    const overlay =
      ov === 'confirm'
        ? confirmDialog(touch)
        : ov === 'toast'
          ? toast(deskFloat(w), touch ? 44 : 32)
          : ''
    html = touch
      ? tabletFrame(w, h, {
          title: S.admin[0],
          head: strip(true, 8),
          body: `<div class="col grow" style="gap:14px;padding:16px;min-height:0">${body}</div>`,
          overlay,
        })
      : desktopFrame(w, h, { title: S.admin[0], head: strip(false, 16), body, overlay })
  }
  return { name: `${base}-${w}`, base, width: w, height: h, html: wrap(CSS, html, w), forbid: [] }
}

const VARIANTS = [
  ['list', {}],
  ['loading', { state: 'loading' }],
  ['empty', { state: 'empty' }],
  ['error', { state: 'error' }],
  ['archived', { state: 'archived' }],
  ['new', { state: 'new' }],
  ['publish-confirm', { state: 'new', ov: 'confirm' }],
  ['published', { state: 'list', ov: 'toast' }],
]
export function frames() {
  return VARIANTS.flatMap(([base, o]) => SIZES.map(([w, h]) => frameFor(base, w, h, o)))
}
