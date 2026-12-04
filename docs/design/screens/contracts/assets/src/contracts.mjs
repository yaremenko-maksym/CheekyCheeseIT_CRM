// Contract templates and editor (Task 3.2): `admin/contracts.index.tsx`, `admin/contracts.$role.tsx`.
// The template body is legal text: every line drawn here is a neutral placeholder, never real wording.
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
  phoneFloat,
  deskFloat,
  phoneStack,
  tabletFrame,
  desktopFrame,
  safeBottom,
  TABBAR_H,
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
  listTitle: ['Шаблони договорів', 'Contract templates'],
  listHint: [
    'Один активний шаблон на роль. Нова версія діє для нових підписань.',
    'One active template per role. A new version applies to new signings.',
  ],
  colRole: ['Роль', 'Role'],
  colVersion: ['Версія', 'Version'],
  colUpdated: ['Оновлено', 'Updated'],
  colStatus: ['Статус', 'Status'],
  actions: ['Дії', 'Actions'],
  version: ['Версія', 'Version'],
  stActive: ['Активний', 'Active'],
  stMissing: ['Не налаштовано', 'Not set up'],
  open: ['Відкрити', 'Open'],
  setUp: ['Налаштувати', 'Set up'],
  errorTitle: ['Не вдалося завантажити шаблони', 'Could not load the templates'],
  errorText: ['Перевірте з’єднання і спробуйте ще раз.', 'Check the connection and try again.'],
  retry: ['Спробувати ще', 'Try again'],
  editorKicker: ['Шаблон договору', 'Contract template'],
  preview: ['Попередній перегляд', 'Preview'],
  publish: ['Опублікувати', 'Publish'],
  variables: ['Змінні', 'Variables'],
  varsTitle: ['Змінні шаблону', 'Template variables'],
  varsHint: ['Натисніть, щоб вставити в місце курсора.', 'Tap to insert at the cursor.'],
  varsSystem: ['Із профілю', 'From the profile'],
  varsCustom: ['Власні змінні', 'Custom variables'],
  addVar: ['Додати змінну', 'Add variable'],
  vEmployeeName: ['ПІБ співробітника (юридичне ім’я)', 'Employee full legal name'],
  vRole: ['Роль співробітника', 'Employee role'],
  vOnboardingDate: ['Дата підписання', 'Signing date'],
  vCompanyName: ['Назва компанії', 'Company name'],
  vSharePercent: ['Частка співробітника, %', 'Employee share, %'],
  editorLabel: ['Текст шаблону', 'Template text'],
  readOnlyNote: [
    'Текст редагується на планшеті або комп’ютері. Тут можна змінити власні змінні.',
    'Edit the text on a tablet or computer. Here you can change custom variables.',
  ],
  vKey: ['Ключ', 'Key'],
  vLabel: ['Назва', 'Label'],
  vDefault: ['Значення за замовчуванням', 'Default value'],
  optional: ['(необов’язково)', '(optional)'],
  keyHint: [
    'Латиниця, цифри і _ ; починається з літери',
    'Latin letters, digits and _ ; starts with a letter',
  ],
  newVar: ['Нова змінна', 'New variable'],
  cancel: ['Скасувати', 'Cancel'],
  add: ['Додати', 'Add'],
  done: ['Готово', 'Done'],
  close: ['Закрити', 'Close'],
  confirmTitle: ['Опублікувати нову версію?', 'Publish a new version?'],
  confirmText: [
    'Підписані договори не зміняться. Нова версія діє для наступних підписань.',
    'Signed contracts stay as they are. The new version applies to the next signings.',
  ],
  kRole: ['Роль', 'Role'],
  kWas: ['Було', 'Was'],
  kWillBe: ['Стане', 'Will be'],
  kChanges: ['Зміни', 'Changes'],
  showDiff: ['Показати зміни', 'Show changes'],
  publishedToast: ['Шаблон опубліковано', 'Template published'],
  back: ['Контракти', 'Contracts'],
  loadingLabel: ['Завантаження', 'Loading'],
}
const S = strings
const c = copy(S)

// ---------- Data (invented): ContractTargetRole options in schema order ----------
const ROWS = [
  { role: 'HR', v: 2, date: '03.10.2026' },
  { role: 'Сеньйор', v: 4, date: '12.11.2026' },
  { role: 'Джуніор', v: 3, date: '28.10.2026' },
  { role: 'Дроп', v: 1, date: '15.09.2026' },
  { role: 'Менеджер', v: 0, date: '' },
]
const ROLE = 'Сеньйор'
const V = 4

const CSS = `
.tbl td{vertical-align:middle}
.trow{display:grid;grid-template-columns:36px minmax(0,1fr) max-content 20px;column-gap:12px;align-items:center;min-height:64px;padding:8px 12px 8px 16px;position:relative;color:inherit;text-decoration:none}
.trow + .trow::before{content:'';position:absolute;top:0;left:64px;right:0;height:1px;background:var(--separator)}
.trow .tt{font-size:16px;line-height:22px;font-weight:500}
.trow .sb{font-size:13px;line-height:18px;color:var(--muted-fg)}
.trow .lead{width:36px;height:36px;border-radius:10px;display:grid;place-items:center;background:var(--surface)}
.trow .chev{color:var(--chevron)}
.ed{display:grid;grid-template-columns:44px minmax(0,1fr);background:oklch(0.13 0.003 85)}
.ed .ln{padding-left:8px}
.ed .tx{white-space:pre-wrap;overflow-wrap:anywhere;padding-right:12px}
.ed .h{font-weight:700;color:var(--fg)}
.ed .cur{background:oklch(0.19 0.004 85)}
.vrow{appearance:none;border:0;background:none;color:inherit;font:inherit;cursor:pointer;display:grid;grid-template-columns:minmax(0,1fr);row-gap:2px;padding:8px 12px;border-radius:10px;text-align:left;width:100%}
.vrow .k{font-family:'JetBrains Mono',ui-monospace,Menlo,monospace;font-size:12px;line-height:18px;color:var(--primary)}
.vrow .d{font-size:13px;line-height:18px;color:var(--muted-fg)}
.read h3{font-size:17px;line-height:24px;margin:20px 0 6px}
.read p{font-size:16px;line-height:24px;margin:0 0 10px;color:var(--fg)}
.inp{display:flex;align-items:center;height:48px;padding:0 12px;border-radius:12px;background:var(--surface);border:1px solid var(--input-border);font-size:16px}
.desk .inp{height:36px;font-size:14px;border-radius:9px}
`

// ---------- Admin section strip (same as the admin-layout screen) ----------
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
      `<a href="/admin/${k}" ${k === 'contracts' ? 'aria-current="page"' : ''} style="height:${touch ? 48 : 40}px">${c(l)}</a>`,
  ).join('')}</nav>`

const pill = (r) =>
  r.v
    ? `<span class="pill ok">${c('stActive')}</span>`
    : `<span class="pill warn">${c('stMissing')}</span>`
const retryBtn = `<button type="button" class="btn secondary">${icon('rotate-cw', { size: 18 })}${c('retry')}</button>`

// ---------- Index ----------
function phoneList(state) {
  if (state === 'error')
    return stateBlock(c, {
      ic: 'cloud-alert',
      tone: 'var(--destructive)',
      title: 'errorTitle',
      text: 'errorText',
      action: retryBtn,
      alert: true,
    })
  const rows =
    state === 'loading'
      ? ROWS.map(
          () =>
            `<div class="trow" aria-hidden="true"><span class="sk" style="width:36px;height:36px;border-radius:10px"></span><span class="col" style="gap:6px;min-width:0">${sk(110)}${sk(150, 10)}</span>${sk(72, 18)}<span></span></div>`,
        ).join('')
      : ROWS.map(
          (r) =>
            `<a class="trow" href="#editor"><span class="lead" aria-hidden="true">${icon('user-round', { size: 20 })}</span><span class="col" style="min-width:0">${fx(r.role, 'class="tt"')}${r.v ? `<span class="sb">${c('version')} ${fx(`${r.v}, ${r.date}`)}</span>` : c('setUp', 'span', 'class="sb"')}</span>${pill(r)}<span class="chev" aria-hidden="true">${icon('chevron-right', { size: 18 })}</span></a>`,
        ).join('')
  return `${c('listHint', 'p', 'class="t-foot muted" style="margin:4px 20px 12px"')}<div class="group" ${state === 'loading' ? `role="status" aria-label="${S.loadingLabel[0]}"` : ''}>${rows}</div>`
}
function wideList(state, touch) {
  const head = `${c('listTitle', 'h2', 'class="t-title" style="margin:0"')}${c('listHint', 'p', 'class="t-foot muted" style="margin:-6px 0 0"')}`
  if (state === 'error')
    return `${head}<div class="card" style="border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card)">${stateBlock(c, { ic: 'cloud-alert', tone: 'var(--destructive)', title: 'errorTitle', text: 'errorText', action: retryBtn, alert: true })}</div>`
  const h = touch ? 44 : 32
  const tr = (r) =>
    state === 'loading'
      ? `<tr data-trow aria-hidden="true"><td>${sk(90)}</td><td>${sk(24)}</td><td>${sk(72)}</td><td>${sk(80, 18)}</td><td></td></tr>`
      : `<tr data-trow><td>${fx(r.role, 'style="font-weight:500"')}</td><td class="num muted">${r.v ? fx(String(r.v)) : ''}</td><td class="num muted">${r.v ? fx(r.date) : ''}</td><td>${pill(r)}</td><td style="padding:4px 8px;text-align:right"><a href="#editor" class="btn secondary sm" style="min-height:${h}px;min-width:${touch ? 132 : 112}px">${c(r.v ? 'open' : 'setUp')}</a></td></tr>`
  return `${head}<div style="border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card);overflow:hidden" ${state === 'loading' ? `role="status" aria-label="${S.loadingLabel[0]}"` : ''}><table class="tbl" aria-label="${S.listTitle[0]}" style="width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0"><colgroup><col><col style="width:84px"><col style="width:120px"><col style="width:${touch ? 150 : 160}px"><col style="width:${touch ? 152 : 132}px"></colgroup><thead><tr>${['colRole', 'colVersion', 'colUpdated', 'colStatus'].map((k) => `<th scope="col">${c(k)}</th>`).join('')}<th scope="col">${c('actions', 'span', 'class="sr"')}</th></tr></thead><tbody>${ROWS.map(tr).join('')}</tbody></table></div>`
}

// ---------- Editor ----------
const LINES = [
  ['h', '# Заголовок документа'],
  ['', ''],
  ['', 'Вступний абзац із полями {{companyName}} і {{employeeName}}.'],
  ['', ''],
  ['h', '## Розділ 1'],
  ['', 'Текст пункту 1.1 з полем {{role}}.'],
  ['cur', 'Текст пункту 1.2 з полем {{sharePercent}}.'],
  ['', ''],
  ['h', '## Розділ 2'],
  ['', 'Текст пункту 2.1 з полем {{probationEnd}}.'],
  ['', 'Текст пункту 2.2.'],
  ['', ''],
  ['h', '## Розділ 3'],
  ['', 'Текст пункту 3.1 з полем {{onboardingDate}}.'],
  ['', 'Текст пункту 3.2.'],
]
const hl = (t) => t.replace(/(\{\{\w+\}\})/g, '<span class="var">$1</span>')
function editor(n = LINES.length) {
  return `<div class="ed code" role="textbox" aria-multiline="true" aria-label="${S.editorLabel[0]}" data-fixture style="border:1px solid var(--border);border-radius:var(--r-xl);overflow:hidden;padding:10px 0;flex:1;min-height:0;align-content:start">${LINES.slice(
    0,
    n,
  )
    .map(
      ([k, t], i) =>
        `<span class="ln ${k === 'cur' ? 'cur' : ''}">${i + 1}</span><span class="tx ${k}">${hl(t) || ' '}</span>`,
    )
    .join('')}</div>`
}
const SYS = [
  ['employeeName', 'vEmployeeName'],
  ['role', 'vRole'],
  ['onboardingDate', 'vOnboardingDate'],
  ['companyName', 'vCompanyName'],
  ['sharePercent', 'vSharePercent'],
]
const CUSTOM = [{ key: 'probationEnd', label: 'Кінець випробувального строку', val: '3 місяці' }]
function varsPanel(touch) {
  const row = (k, d) =>
    `<button type="button" class="vrow" style="min-height:${touch ? 52 : 44}px">${fx(`{{${k}}}`, 'class="k"')}${d}</button>`
  return `<div class="col" style="gap:2px">${c('varsHint', 'p', 'class="t-foot muted" style="margin:0 12px 8px"')}${c('varsSystem', 'h3', 'class="t-over" style="margin:4px 12px"')}${SYS.map(([k, l]) => row(k, c(l, 'span', 'class="d"'))).join('')}${c('varsCustom', 'h3', 'class="t-over" style="margin:12px 12px 4px"')}${CUSTOM.map((v) => row(v.key, fx(v.label, 'class="d"'))).join('')}<button type="button" class="btn ghost" style="justify-content:flex-start;color:var(--primary);min-height:${touch ? 44 : 32}px;padding:0 12px;font-size:14px">${icon('plus', { size: 16 })}${c('addVar')}</button></div>`
}
const titleBlock = (touch) =>
  `<div class="col" style="min-width:0;gap:2px">${c('editorKicker', 'span', 'class="t-foot muted"')}<span class="row" style="gap:10px;flex-wrap:wrap">${fx(ROLE, 'role="heading" aria-level="2" class="t-title"')}<span class="pill y">${c('version')} ${fx(String(V))}</span></span></div>`
const backLink = (touch) =>
  `<a href="/admin/contracts" class="row" style="gap:4px;align-self:flex-start;min-height:${touch ? 44 : 32}px;padding:0 8px 0 2px;margin-left:-2px;color:var(--muted-fg);text-decoration:none;font-size:14px">${icon('chevron-left', { size: 16 })}${c('back')}</a>`
function wideEditor(state, w, touch) {
  const h = touch ? 44 : 36
  const btn = (k, cls, ic = '') =>
    `<button type="button" class="btn ${cls}" style="min-height:${h}px;font-size:14px;padding:0 14px;border-radius:${touch ? 12 : 9}px">${ic ? icon(ic, { size: 16 }) : ''}${c(k)}</button>`
  const acts = `<div class="row" style="gap:8px;flex:none;margin-left:auto">${w < 1024 ? btn('variables', 'secondary', 'braces') : ''}${btn('preview', 'secondary', 'eye')}${btn('publish', 'primary')}</div>`
  const head = `${backLink(touch)}<div class="row" style="gap:16px;align-items:flex-end;flex-wrap:wrap">${titleBlock(touch)}${acts}</div>`
  if (state === 'loading')
    return `${head}<div role="status" aria-label="${S.loadingLabel[0]}" class="row grow" style="gap:16px;min-height:0;align-items:stretch"><div class="grow" style="border:1px solid var(--border);border-radius:var(--r-xl);padding:16px;display:flex;flex-direction:column;gap:12px">${[220, 0, 420, 0, 140, 360, 300].map((x) => (x ? sk(x) : '<span style="height:12px"></span>')).join('')}</div>${w >= 1024 ? `<div style="width:300px;flex:none;border:1px solid var(--border);border-radius:var(--r-xl)"></div>` : ''}</div>`
  const side =
    w >= 1024
      ? `<aside aria-label="${S.varsTitle[0]}" class="col" style="width:${w >= 1440 ? 340 : 300}px;flex:none;border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card);padding:12px 4px;overflow:hidden">${c('varsTitle', 'h3', 'class="t-head" style="margin:0 12px 6px"')}${varsPanel(false)}</aside>`
      : ''
  return `${head}<div class="row grow" style="gap:16px;min-height:0;align-items:stretch">${editor()}${side}</div>`
}
function phoneRead() {
  const p = (t) => `<p>${fx(t).replace(/(\{\{\w+\}\})/g, '<span class="var">$1</span>')}</p>`
  return `<div style="padding:4px 20px 0">${titleBlock(true)}</div>
  <div role="note" class="row" style="gap:8px;margin:14px 16px 0;padding:10px 12px;border-radius:12px;background:var(--surface);border:1px solid var(--border);align-items:flex-start"><span style="color:var(--muted-fg);flex:none;display:grid">${icon('monitor', { size: 16 })}</span>${c('readOnlyNote', 'span', 'class="t-foot"')}</div>
  <article class="read" aria-label="${S.editorLabel[0]}" style="padding:4px 20px">${fx('Заголовок документа', 'role="heading" aria-level="3" style="display:block;font-size:20px;line-height:26px;font-weight:700;margin:18px 0 8px"')}${p('Вступний абзац із полями {{companyName}} і {{employeeName}}.')}<h3>${fx('Розділ 1')}</h3>${p('Текст пункту 1.1 з полем {{role}}.')}${p('Текст пункту 1.2 з полем {{sharePercent}}.')}<h3>${fx('Розділ 2')}</h3>${p('Текст пункту 2.1 з полем {{probationEnd}}.')}</article>`
}
const phoneBar = (w) =>
  `<div data-ov class="row" style="position:absolute;left:0;right:0;bottom:${TABBAR_H + safeBottom(w)}px;z-index:40;gap:8px;padding:8px 16px;background:var(--bg);border-top:1px solid var(--border)"><button type="button" class="btn secondary grow" style="padding:0 8px">${icon('braces', { size: 18 })}${c('variables')}</button><button type="button" class="iconbtn" aria-label="${S.preview[0]}" style="border:1px solid var(--border);background:var(--secondary)">${icon('eye', { size: 20 })}</button></div>`

// ---------- Overlays ----------
const field = (k, inner, hint = '', opt = false) =>
  `<div style="padding:0 20px 4px">${c(k, 'label', 'class="t-foot muted" style="display:block;margin-bottom:6px"')}${opt ? ` ${c('optional', 'span', 'class="t-foot muted"')}` : ''}${inner}<div class="t-foot muted" style="min-height:18px;margin-top:4px">${hint ? c(hint) : ''}</div></div>`
// Phone / tablet: safe edits = custom variable label and default value. Keys and the text stay read-only.
const customEdit = () =>
  `${c('varsCustom', 'h3', 'class="t-over" style="margin:4px 20px 10px"')}${fx('{{probationEnd}}', 'class="k" style="display:block;margin:0 20px 8px;font-family:ui-monospace,Menlo,monospace;font-size:13px;color:var(--primary)"')}${field('vLabel', `<div class="inp">${fx(CUSTOM[0].label)}</div>`)}${field('vDefault', `<div class="inp">${fx(CUSTOM[0].val)}</div>`, '', true)}`
const sheet = (w, titleKey, body, foot) =>
  `<div class="scrim"></div><div class="sheet" data-ov role="dialog" aria-modal="true" aria-label="${S[titleKey][0]}" style="display:flex;flex-direction:column;padding-top:8px">
  <div class="grabber" aria-hidden="true"></div>
  <div class="sheethead" style="--side:100px"><div class="a"><button type="button" class="btn ghost" style="padding:0 8px;font-weight:400">${c('cancel')}</button></div>${c(titleKey, 'div', 'class="t"')}<div class="a r"></div></div>
  <div style="padding-top:8px">${body}</div><div style="padding:8px 20px ${safeBottom(w) + 8}px">${foot}</div></div>`
const sidePanel = (titleKey, body, foot, w) => {
  const touch = w < 1024
  return `${scrim}<aside data-ov role="dialog" aria-modal="true" aria-label="${S[titleKey][0]}" class="col" style="position:absolute;right:0;top:0;bottom:0;z-index:75;box-shadow:-20px 0 60px oklch(0 0 0 / 0.5);width:${touch ? 400 : 420}px;background:var(--popover);border-left:1px solid var(--border)">
  <div class="panelhead" data-panehead>${c(titleKey, 'div', 'class="grow t-head"')}<button type="button" class="iconbtn" aria-label="${S.close[0]}" style="width:${touch ? 44 : 36}px;height:${touch ? 44 : 36}px">${icon('x', { size: 18 })}</button></div>
  <div style="flex:1;min-height:0;padding-top:12px;overflow:hidden">${body}</div>${foot ? `<div class="row" style="gap:8px;padding:12px 20px;border-top:1px solid var(--border);justify-content:flex-end">${foot}</div>` : ''}</aside>`
}
const dialog = (titleKey, body, foot, touch) =>
  `${scrim}<div data-ov role="${titleKey === 'confirmTitle' ? 'alertdialog' : 'dialog'}" aria-modal="true" aria-label="${S[titleKey][0]}" class="desk" style="position:absolute;z-index:80;left:50%;top:50%;transform:translate(-50%,-50%);width:460px;padding:20px 0 16px;border-radius:16px;background:var(--popover);border:1px solid var(--border)">${c(titleKey, 'div', 'class="t-head" style="padding:0 20px 8px"')}${body}<div class="row" style="gap:8px;padding:8px 20px 0;justify-content:flex-end">${foot(touch)}</div></div>`
const newVarBody = () =>
  `${field('vKey', `<div class="inp">${fx('probationEnd')}</div>`, 'keyHint')}${field('vLabel', `<div class="inp">${fx(CUSTOM[0].label)}</div>`)}${field('vDefault', `<div class="inp">${fx(CUSTOM[0].val)}</div>`, '', true)}`

// The publish confirm: a label/value grid («Було / Стане»), never a wall of text.
const confirmBody = () =>
  `${c('confirmText', 'div', 'class="t-foot muted" style="padding:0 20px"')}<dl data-keytrack style="padding:8px 20px">${kv(c, 'kRole', fx(ROLE))}${kv(c, 'kWas', `${c('version')} ${fx(String(V))}`)}${kv(c, 'kWillBe', `${c('version')} ${fx(String(V + 1))}`)}${kv(c, 'kChanges', fx('+2 рядки, −1 рядок', 'class="num"'))}</dl>`
const btnH = (touch) => (touch ? 44 : 36)
const confirmFoot = (touch) =>
  `<button type="button" class="btn ghost" style="min-height:${btnH(touch)}px;color:var(--primary);margin-right:auto;padding:0 8px">${c('showDiff')}</button><button type="button" class="btn secondary" style="min-height:${btnH(touch)}px">${c('cancel')}</button><button type="button" class="btn primary" style="min-height:${btnH(touch)}px">${c('publish')}</button>`
const toast = (pos, btn = 44) =>
  floatBox(
    pos,
    `<span style="color:var(--positive);flex:none;display:grid">${icon('circle-check', { size: 18 })}</span><span class="grow col" role="status" style="min-width:0">${c('publishedToast')}<span class="t-foot muted">${fx(`${ROLE},`)} ${c('version')} ${fx(String(V + 1))}</span></span><button type="button" class="iconbtn" aria-label="${S.close[0]}" style="width:${btn}px;height:${btn}px">${icon('x', { size: 16 })}</button>`,
  )

// ---------- Frames ----------
function frameFor(base, w, h, { view = 'list', state = 'ok', ov = '' } = {}) {
  let html
  if (w < 640) {
    if (view === 'list') {
      html = phoneStack({ w, h, title: c('tabContracts'), body: phoneList(state) })
    } else {
      let overlay = state === 'loading' ? '' : phoneBar(w)
      if (ov === 'vars')
        overlay = sheet(
          w,
          'varsCustom',
          customEdit(),
          `<button type="button" class="btn primary" style="width:100%">${c('publish')}</button>`,
        )
      if (ov === 'confirm')
        overlay = `<div class="scrim"></div><div class="sheet" data-ov role="alertdialog" aria-modal="true" aria-label="${S.confirmTitle[0]}" style="padding-top:20px">${c('confirmTitle', 'div', 'class="t-head" style="padding:0 20px 8px"')}${confirmBody()}<div class="col" style="gap:8px;padding:8px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn primary">${c('publish')}</button><button type="button" class="btn secondary">${c('showDiff')}</button><button type="button" class="btn ghost">${c('cancel')}</button></div></div>`
      if (ov === 'toast')
        overlay += toast(
          phoneFloat(w).replace(/bottom:(\d+)px/, (m, b) => `bottom:${Number(b) + 60}px`),
        )
      const body =
        state === 'loading'
          ? `<div role="status" aria-label="${S.loadingLabel[0]}" class="col" style="gap:12px;padding:8px 20px">${sk(90, 10)}${sk(140, 20)}<span style="height:12px"></span>${[260, 220, 240, 180, 230].map((x) => sk(x)).join('')}</div>`
          : phoneRead()
      html = phoneStack({ w, h, title: c('tabContracts'), body, overlay })
    }
  } else {
    const touch = w < 1024
    const body = view === 'list' ? wideList(state, touch) : wideEditor(state, w, touch)
    let overlay = ''
    if (ov === 'vars')
      overlay = touch
        ? sidePanel(
            'varsTitle',
            `<div style="padding:0 8px">${varsPanel(true)}</div><div style="height:12px"></div>${customEdit()}`,
            `<button type="button" class="btn primary" style="min-height:44px">${c('done')}</button>`,
            w,
          )
        : dialog(
            'newVar',
            newVarBody(),
            (t) =>
              `<button type="button" class="btn secondary" style="min-height:${btnH(t)}px">${c('cancel')}</button><button type="button" class="btn primary" style="min-height:${btnH(t)}px">${c('add')}</button>`,
            touch,
          )
    if (ov === 'confirm') overlay = dialog('confirmTitle', confirmBody(), confirmFoot, touch)
    if (ov === 'toast') overlay = toast(deskFloat(w), touch ? 44 : 32)
    const pad = touch ? 16 : 0
    html = touch
      ? tabletFrame(w, h, {
          title: S.admin[0],
          head: strip(true, 8),
          body: `<div class="col grow" style="gap:14px;padding:${pad}px;min-height:0">${body}</div>`,
          overlay,
        })
      : desktopFrame(w, h, { title: S.admin[0], head: strip(false, 16), body, overlay })
  }
  return { name: `${base}-${w}`, base, width: w, height: h, html: wrap(CSS, html, w), forbid: [] }
}

const VARIANTS = [
  ['list', {}],
  ['list-loading', { state: 'loading' }],
  ['list-error', { state: 'error' }],
  ['editor', { view: 'editor' }],
  ['editor-loading', { view: 'editor', state: 'loading' }],
  ['variables', { view: 'editor', ov: 'vars' }],
  ['publish-confirm', { view: 'editor', ov: 'confirm' }],
  ['published', { view: 'editor', ov: 'toast' }],
]
export function frames() {
  return VARIANTS.flatMap(([base, o]) => SIZES.map(([w, h]) => frameFor(base, w, h, o)))
}
