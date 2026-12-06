// Pending decisions (Task 5.3): `/pending`, every role, on the foundation v2 helpers.
// Every project, person, percent and title below is invented.
import { icon, page, safeBottom } from '../../../_foundation/assets/src/base.mjs'
import { DEST, GROUPS, TABS, allowed } from '../../../_foundation/assets/src/nav.mjs'
import { tabScreen, TABBAR_H } from '../../../_foundation/assets/src/mobile.mjs'
import { brandMark } from '../../../_foundation/assets/src/tablet.mjs'

export const strings = {
  title: ['Чекають рішення', 'Awaiting decision'],
  zoneMine: ['Очікують вашого рішення', 'Awaiting your decision'],
  zoneOthers: ['Очікують рішення інших', 'Awaiting others’ decision'],
  kProjects: ['Проєкти', 'Projects'],
  kShares: ['Частки', 'Shares'],
  kContracts: ['Контракти', 'Contracts'],
  kOther: ['Інше', 'Other'],
  proposes: ['Пропонує', 'Proposed by'],
  waitingFor: ['Чекаємо', 'Waiting for'],
  yourShare: ['Ваша частка', 'Your share'],
  was: ['Було', 'Was'],
  becomes: ['Стане', 'Becomes'],
  open: ['Відкрити', 'Open'],
  confirm: ['Підтвердити', 'Confirm'],
  reject: ['Відхилити', 'Reject'],
  cancelProposal: ['Скасувати пропозицію', 'Cancel the proposal'],
  actionRequest: ['Запит на дію', 'Action request'],
  emptyTitle: ['Нічого не чекає на ваше рішення', 'Nothing awaits your decision'],
  emptyText: [
    'Нові проєкти, частки та контракти з’являться тут.',
    'New projects, shares and contracts will appear here.',
  ],
  loading: ['Завантаження рішень', 'Loading decisions'],
  errorTitle: [
    'Не вдалося завантажити, що чекає на рішення',
    'Could not load what awaits a decision',
  ],
  errorText: [
    'Сервер не відповів. Нічого не змінено. Спробуйте ще раз.',
    'The server did not respond. Nothing changed. Try again.',
  ],
  retry: ['Повторити', 'Retry'],
  offline: [
    'Немає з’єднання. Показано останній список. Рішення зараз не збережуться.',
    'No connection. Showing the list loaded last. Decisions cannot be saved now.',
  ],
  // reject reason (share proposal)
  rejectTitle: ['Відхилити пропозицію щодо частки', 'Reject the share proposal'],
  rejectNote: [
    'Адмін побачить причину й зможе запропонувати інший відсоток.',
    'The admin sees the reason and can propose another percent.',
  ],
  reasonLabel: ['Причина відмови, обов’язково', 'Reason, required'],
  reasonPh: ['Наприклад, помилилися з розрахунком', 'For example, the calculation was wrong'],
  cancel: ['Скасувати', 'Cancel'],
  // cancel own proposal (money)
  cancelTitle: ['Скасувати пропозицію 35%?', 'Cancel the 35% proposal?'],
  current: ['Діюча', 'Current'],
  proposed: ['Пропозиція', 'Proposed'],
  cancelNote: ['Діюча частка не зміниться.', 'The current share does not change.'],
  keep: ['Залишити', 'Keep'],
  confirmedToast: ['Частку підтверджено', 'Share confirmed'],
  kShare: ['Частка', 'Share'],
}
const S = strings
const c = (k, tag = 'span', attrs = '') => {
  if (!S[k]) throw new Error(`no string ${k}`)
  return `<${tag} data-copy="${k}" ${attrs}>${S[k][0]}</${tag}>`
}
const fx = (t, attrs = '') => `<span data-fixture ${attrs}>${t}</span>`
const ACTIVE = '/pending'

// ---------- Shell: tablet rail and desktop sidebar ----------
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
  <div style="height:62px"></div>
  ${shown.map((d) => item(d, d === ACTIVE, DEST[d].label, DEST[d].icon)).join('')}${item('more', false, 'Ще', 'ellipsis')}
  <div style="flex:1"></div></nav>`
}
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
            const on = d === ACTIVE
            return `<div class="row" ${on ? 'aria-current="page"' : ''} style="gap:10px;height:36px;padding:0 10px;border-radius:8px;font-size:14px;font-weight:${on ? 600 : 500};${on ? 'background:var(--raised);color:var(--fg);box-shadow:inset 2px 0 0 var(--primary)' : 'color:var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(DEST[d].icon, { size: 17 })}</span><span class="grow">${DEST[d].label}</span></div>`
          })
          .join('')}`,
    )
    .join('')}<div style="flex:1"></div></nav>`
}
// ---------- CSS ----------
const CSS = `
.zone{display:flex;align-items:baseline;gap:8px;padding:16px 16px 4px}
.sechead{display:flex;align-items:center;gap:8px;padding:10px 16px 4px}
.pd{display:grid;grid-template-columns:36px minmax(0,1fr);column-gap:12px;row-gap:10px;align-items:start;padding:12px 16px;position:relative}
.pd::after{content:'';position:absolute;left:64px;right:0;bottom:0;height:1px;background:var(--separator)}
.pd>.ic{grid-column:1;grid-row:1 / span 2;width:36px;height:36px;border-radius:10px;display:grid;place-items:center;background:var(--surface);border:1px solid var(--border);color:var(--muted-fg)}
.pd>.mn{grid-column:2;grid-row:1;display:flex;flex-direction:column;gap:2px;min-width:0}
.pd>.ac{grid-column:2;grid-row:2;display:flex;gap:8px;flex-wrap:wrap;min-height:0}
.pd>.ac:empty{height:0;margin-top:-10px}
.pd .tt{font-size:16px;line-height:22px;font-weight:500;overflow-wrap:anywhere}
.pd .meta{display:flex;flex-wrap:wrap;column-gap:12px;font-size:13px;line-height:18px;color:var(--muted-fg)}
.pd .meta>*{white-space:nowrap}
.desk .pd{grid-template-columns:32px minmax(0,1fr) 260px;padding:12px 16px;align-items:start}
.desk .pd>.ic{width:32px;height:32px;grid-row:1}
.desk .pd>.ac{grid-column:3;grid-row:1;justify-content:flex-end;flex-wrap:nowrap}
.desk .pd>.ac:empty{height:auto;margin-top:0}
.desk .pd::after{left:60px}
.chg{display:grid;grid-template-columns:minmax(0,1fr) 56px 56px;max-width:248px;column-gap:12px;font-size:14px;line-height:20px;margin-top:6px}
.chg>:nth-child(n+2){text-align:right;font-variant-numeric:tabular-nums}
.chg.h{font-size:12px;line-height:16px;color:var(--muted-fg);margin-top:6px}
.chg.h+.chg{margin-top:0}
.btn.sm{min-height:32px;font-size:13px;padding:0 12px;border-radius:8px}
.sk{display:inline-block}
.panelhead{display:flex;align-items:center;gap:8px;height:56px;padding:0 8px 0 20px;border-bottom:1px solid var(--border);flex:none}
.g3{display:grid;grid-template-columns:minmax(0,1fr) 96px 96px;column-gap:16px;padding:10px 0;font-size:15px;line-height:20px;border-bottom:1px solid var(--separator)}
.g3:last-child{border-bottom:0}
.g3>:nth-child(n+2){text-align:right;font-variant-numeric:tabular-nums}
`
const KIND_ICON = {
  kProjects: 'briefcase',
  kShares: 'percent',
  kContracts: 'file-signature',
  kOther: 'circle-help',
}
// A row: kind tile | title + meta (+ the share change grid) | actions. One template per class, so every
// row's tile, text and action slot sit on the same tracks.
const I = (kind, title, meta, { chg = null, acts = [], share = null } = {}) => ({
  kind,
  title,
  meta,
  chg,
  acts,
  share,
})
const MINE = {
  ADMIN: [
    I(
      'kProjects',
      'Новий проєкт: Дельта Фуд, доставка обідів',
      [
        ['proposes', 'Ганна Шевчук'],
        [null, '2 год тому'],
      ],
      { acts: ['open'] },
    ),
    I('kContracts', 'Договір підряду, Ірина Тест, на підпис', [[null, 'вчора']], {
      acts: ['open'],
    }),
  ],
  SENIOR: [
    I(
      'kShares',
      'Ваша частка в проєкті Бета Маркет',
      [
        ['proposes', 'Тарас Левченко'],
        [null, '20 хв тому'],
      ],
      { chg: ['30%', '35%'], acts: ['confirm', 'reject'] },
    ),
    I(
      'kProjects',
      'Новий проєкт: Дельта Фуд, доставка обідів',
      [
        ['proposes', 'Ганна Шевчук'],
        [null, '2 год тому'],
      ],
      { share: '30%', acts: ['open'] },
    ),
  ],
  JUNIOR: [
    I('kContracts', 'Договір підряду, Ігор Сидоренко, на підпис', [[null, 'сьогодні']], {
      acts: ['open'],
    }),
    I('kOther', null, [[null, '3 дні тому']], { acts: ['open'] }),
  ],
}
const OTHERS = {
  ADMIN: [
    I(
      'kShares',
      'Частка сеньйора, Бета Маркет',
      [
        ['waitingFor', 'Андрій Приклад'],
        [null, '20 хв тому'],
      ],
      { chg: ['30%', '35%'], acts: ['cancelProposal'] },
    ),
    I('kProjects', 'Новий проєкт: Ехо Медіа, аналітика публікацій', [
      ['waitingFor', 'Олексій Коваленко'],
      [null, 'вчора'],
    ]),
  ],
  SENIOR: [],
  JUNIOR: [],
}
const FORBID = {
  ADMIN: [],
  SENIOR: ['cancelProposal', 'zoneOthers'],
  JUNIOR: [
    'kShares',
    'kProjects',
    'confirm',
    'reject',
    'cancelProposal',
    'zoneOthers',
    'yourShare',
  ],
}
const ORDER = ['kProjects', 'kShares', 'kContracts', 'kOther']

let DESK = false
const btn = (k) => {
  const cls = k === 'confirm' ? 'primary' : 'secondary'
  return `<button type="button" class="btn ${cls}${DESK ? ' sm' : ''}">${c(k)}</button>`
}
function row(x) {
  const meta = `<span class="meta">${x.meta.map(([k, v]) => (k ? `<span>${c(k)} ${fx(v)}</span>` : fx(v, 'class="num"'))).join('')}${x.share ? `<span>${c('yourShare')} ${fx(x.share, 'class="num"')}</span>` : ''}</span>`
  const chg = x.chg
    ? `<div class="chg h" data-trow><span></span>${c('was')}${c('becomes')}</div><div class="chg" data-trow>${c('kShare', 'span', 'class="muted"')}${fx(x.chg[0])}${fx(x.chg[1], 'style="font-weight:600"')}</div>`
    : ''
  const title = x.title ? fx(x.title, 'class="tt"') : c('actionRequest', 'span', 'class="tt"')
  return `<div class="pd" data-trow><span class="ic" aria-hidden="true">${icon(KIND_ICON[x.kind], { size: 18 })}</span><div class="mn">${title}${meta}${chg ? `<div>${chg}</div>` : ''}</div><div class="ac">${x.acts.map(btn).join('')}</div></div>`
}
const skRow = (i) =>
  `<div class="pd" data-trow aria-hidden="true"><span class="ic sk" style="border:0"></span><div class="mn"><span class="sk" style="width:${[220, 170, 200][i % 3]}px;max-width:100%;height:14px"></span><span class="sk" style="width:120px;height:10px;margin-top:6px"></span></div><div class="ac"><span class="sk" style="width:110px;height:${DESK ? 32 : 44}px;border-radius:12px"></span></div></div>`
function zone(key, items) {
  if (!items.length) return ''
  const groups = ORDER.filter((k) => items.some((x) => x.kind === k))
    .map(
      (k) =>
        `<div class="sechead">${c(k, 'h3', 'class="t-over" style="margin:0"')}${fx(String(items.filter((x) => x.kind === k).length), 'class="t-foot muted num"')}</div><div>${items
          .filter((x) => x.kind === k)
          .map(row)
          .join('')}</div>`,
    )
    .join('')
  return `<section aria-label="${S[key][0]}"><div class="zone">${c(key, 'h2', 'class="t-head" style="margin:0"')}${fx(String(items.length), 'class="t-foot muted num"')}</div>${groups}</section>`
}
const stateBlock = ({ ic, tone = 'var(--muted-fg)', title, text, action = '', alert = false }) =>
  `<div ${alert ? 'role="alert"' : ''} class="col" style="align-items:center;text-align:center;gap:6px;padding:48px 32px 24px">
  <span style="width:52px;height:52px;border-radius:16px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:${tone}">${icon(ic, { size: 24 })}</span>
  ${c(title, 'div', 'class="t-head" style="margin-top:10px"')}${text ? c(text, 'div', 'class="t-foot muted" style="max-width:300px"') : ''}${action ? `<div style="margin-top:14px">${action}</div>` : ''}</div>`
const offlineBanner = `<div role="status" class="row" style="gap:8px;margin:4px 12px 0;padding:8px 12px;border-radius:12px;background:var(--surface);border:1px solid var(--border);font-size:14px;line-height:18px;align-items:flex-start"><span style="color:var(--warning);flex:none">${icon('wifi-off', { size: 16 })}</span>${c('offline')}</div>`
function body(state, role) {
  if (state === 'loading')
    return `<div role="status" aria-label="${S.loading[0]}"><div class="zone"><span class="sk" style="width:180px;height:16px"></span></div>${[0, 1, 2].map(skRow).join('')}</div>`
  if (state === 'empty')
    return stateBlock({ ic: 'circle-check', title: 'emptyTitle', text: 'emptyText' })
  if (state === 'error')
    return stateBlock({
      ic: 'cloud-alert',
      tone: 'var(--destructive)',
      title: 'errorTitle',
      text: 'errorText',
      alert: true,
      action: `<button type="button" class="btn secondary" aria-label="${S.retry[0]}">${icon('rotate-cw', { size: 18 })}${c('retry')}</button>`,
    })
  return `${state === 'offline' ? offlineBanner : ''}${zone('zoneMine', MINE[role])}${zone('zoneOthers', OTHERS[role])}`
}

// ---------- Overlays ----------
const panelW = (w) => (w < 1024 ? 400 : w < 1440 ? 420 : 480)
const scrim = '<div class="scrim" style="z-index:70"></div>'
const rejectBody = () =>
  `<div style="padding:12px 20px 0">${c('rejectNote', 'div', 'class="t-foot muted" style="margin-bottom:14px"')}${c('reasonLabel', 'div', 'class="t-foot muted" style="margin-bottom:6px"')}<div role="textbox" aria-multiline="true" style="min-height:112px;padding:12px;border-radius:12px;background:var(--surface);border:1px solid var(--input-border);font-size:16px;line-height:22px">${c('reasonPh', 'span', 'class="muted"')}</div></div>`
const rejectSheet = (w) =>
  `<div class="scrim"></div><div class="sheet" data-ov role="dialog" aria-modal="true" aria-label="${S.rejectTitle[0]}" style="display:flex;flex-direction:column">
  <div class="grabber" aria-hidden="true"></div>
  <div class="sheethead" style="--side:100px"><div class="a"><button type="button" class="btn ghost" style="padding:0 8px;font-weight:400">${c('cancel')}</button></div>${c('reject', 'div', 'class="t"')}<div class="a r"></div></div>
  ${c('rejectTitle', 'div', 'class="t-head" style="padding:4px 20px 0"')}${rejectBody()}<div style="padding:16px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn primary" style="width:100%">${c('reject')}</button></div></div>`
const rejectPanel = (w) => {
  const touch = w < 1024
  return `<aside data-ov role="dialog" ${w < 1440 ? 'aria-modal="true"' : ''} aria-label="${S.rejectTitle[0]}" class="col" style="${w < 1440 ? 'position:absolute;right:0;top:0;bottom:0;z-index:75;box-shadow:-20px 0 60px oklch(0 0 0 / 0.5);' : 'flex:none;'}width:${panelW(w)}px;background:var(--popover);border-left:1px solid var(--border)">
  <div class="panelhead" data-panehead>${c('rejectTitle', 'div', 'class="grow t-head"')}<button type="button" class="iconbtn" aria-label="${S.cancel[0]}" style="width:${touch ? 44 : 36}px;height:${touch ? 44 : 36}px">${icon('x', { size: 18 })}</button></div>
  <div style="flex:1;min-height:0">${rejectBody()}</div>
  <div class="row" style="gap:8px;padding:12px 20px;border-top:1px solid var(--border);justify-content:flex-end"><button type="button" class="btn secondary" style="min-height:${touch ? 44 : 36}px">${c('cancel')}</button><button type="button" class="btn primary" style="min-height:${touch ? 44 : 36}px">${c('reject')}</button></div></aside>`
}
const cancelBody = () =>
  `${c('cancelTitle', 'div', 'class="t-head" style="padding:0 20px"')}<div style="padding:8px 20px"><div class="g3" data-trow style="font-size:13px;color:var(--muted-fg)"><span></span>${c('current')}${c('proposed')}</div><div class="g3" data-trow>${fx('Частка сеньйора, Бета Маркет')}${fx('30%')}${fx('35%', 'style="font-weight:600"')}</div></div>${c('cancelNote', 'div', 'class="t-foot muted" style="padding:0 20px 4px"')}`
const cancelSheet = (w) =>
  `<div class="scrim"></div><div class="sheet" data-ov role="alertdialog" aria-modal="true" aria-label="${S.cancelTitle[0]}" style="display:flex;flex-direction:column;padding-top:20px">${cancelBody()}<div class="col" style="gap:8px;padding:8px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn secondary" style="color:var(--destructive)">${c('cancelProposal')}</button><button type="button" class="btn secondary" style="font-weight:700">${c('keep')}</button></div></div>`
const cancelDialog = (touch) =>
  `${scrim}<div data-ov role="alertdialog" aria-modal="true" aria-label="${S.cancelTitle[0]}" style="position:absolute;z-index:80;left:50%;top:50%;transform:translate(-50%,-50%);width:520px;padding:20px 0 16px;border-radius:16px;background:var(--popover);border:1px solid var(--border)">${cancelBody()}<div class="row" style="gap:8px;padding:12px 20px 0;justify-content:flex-end"><button type="button" class="btn secondary" style="min-height:${touch ? 44 : 36}px">${c('keep')}</button><button type="button" class="btn secondary" style="min-height:${touch ? 44 : 36}px;color:var(--destructive)">${c('cancelProposal')}</button></div></div>`
const toast = (pos) =>
  `<div data-ov data-float class="row" role="status" style="position:absolute;z-index:80;gap:10px;min-height:52px;padding:4px 16px 4px 12px;border-radius:14px;background:oklch(0.2 0.006 85);border:1px solid oklch(0.28 0.006 85);box-shadow:0 10px 30px oklch(0 0 0 / 0.5);font-size:14px;line-height:18px;${pos}"><span style="color:var(--positive);flex:none">${icon('check', { size: 18 })}</span><span class="grow col">${c('confirmedToast')}${fx('Бета Маркет, 35%', 'class="t-foot muted"')}</span></div>`

// ---------- Frames ----------
const h1Large = (html) =>
  html.replace(
    /<div class="t-large">([^<]*)<\/div>/,
    '<h1 class="t-large" style="margin:0">$1</h1>',
  )
function phoneFrame(w, h, { role, state, overlay }) {
  return h1Large(
    tabScreen({
      w,
      h,
      role,
      active: ACTIVE,
      title: S.title[0],
      body: `<div data-screen>${body(state, role)}</div>`,
      overlay,
      showFab: false,
      search: false,
    }),
  )
}
function tabletFrame(w, h, { role, state, overlay }) {
  return `<div class="device touch" style="width:${w}px;height:${h}px;position:relative">
  <div class="row" style="height:24px;padding:0 20px;justify-content:space-between;font-size:13px;font-weight:600;flex:none"><span>9:41 вт 17 лист.</span><span class="row" style="gap:6px">${icon('wifi', { size: 14, stroke: 2.2 })}100%</span></div>
  <div class="row grow" style="align-items:stretch;min-height:0;position:relative">${rail(role, h)}
  <section aria-label="${S.title[0]}" class="col grow" style="min-width:0">
  <div class="row" style="height:56px;padding:0 8px 0 16px;flex:none"><h1 class="grow t-title" style="margin:0">${S.title[0]}</h1><span class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></span></div>
  <div data-screen style="flex:1;min-height:0;overflow:hidden;max-width:680px">${body(state, role)}</div></section>${overlay}</div>
  <div class="homebar" style="width:180px"></div></div>`
}
function desktopFrame(w, h, { role, state, overlay, panel }) {
  return `<div class="device" style="width:${w}px;height:${h}px;flex-direction:row;position:relative">${sidebar(role)}
  <main class="grow col" style="min-width:0">
  <header class="row" style="height:56px;flex:none;padding:0 20px 0 24px;gap:12px;border-bottom:1px solid var(--border)">
    <div class="grow row" style="gap:8px;font-size:14px"><span class="muted">Огляд</span><span class="muted">${icon('chevron-right', { size: 14 })}</span><h1 style="font-size:14px;font-weight:600;margin:0">${S.title[0]}</h1></div>
    <button type="button" class="iconbtn" style="width:36px;height:36px" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 18 })}<i class="dot" style="top:7px;right:7px"></i></button></header>
  <div class="row grow" style="min-height:0;align-items:stretch"><div class="col grow" style="min-width:0;min-height:0;padding:12px 24px 24px"><div class="desk" data-screen style="max-width:960px;border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card);padding-bottom:8px">${body(state, role)}</div></div>${panel}</div></main>${overlay}</div>`
}
const SIZES = [
  [320, 568],
  [375, 812],
  [768, 1024],
  [1024, 768],
  [1440, 900],
]
const wrap = (html, w) => page(`<style>${CSS}</style>${html}`, { width: w })
function frameFor(base, w, h, { role = 'ADMIN', state = 'ok', ov = '' }) {
  DESK = w >= 1024
  let html
  if (w < 640) {
    const overlay =
      ov === 'reject'
        ? rejectSheet(w)
        : ov === 'cancel'
          ? cancelSheet(w)
          : ov === 'toast'
            ? toast(`left:12px;right:12px;bottom:${TABBAR_H + safeBottom(w) + 16}px`)
            : ''
    html = phoneFrame(w, h, { role, state, overlay })
  } else if (w < 1024) {
    const overlay =
      ov === 'reject'
        ? scrim + rejectPanel(w)
        : ov === 'cancel'
          ? cancelDialog(true)
          : ov === 'toast'
            ? toast('right:24px;bottom:24px;width:320px')
            : ''
    html = tabletFrame(w, h, { role, state, overlay })
  } else {
    const modal = w < 1440
    const side = ov === 'reject' ? rejectPanel(w) : ''
    const overlay =
      (side && modal ? scrim + side : '') +
      (ov === 'cancel'
        ? cancelDialog(false)
        : ov === 'toast'
          ? toast('right:24px;bottom:24px;width:340px')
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
  ['error', { state: 'error' }],
  ['offline', { state: 'offline' }],
  ['cancel-proposal', { ov: 'cancel' }],
  ['senior', { role: 'SENIOR' }],
  ['senior-reject', { role: 'SENIOR', ov: 'reject' }],
  ['senior-confirmed', { role: 'SENIOR', ov: 'toast' }],
  ['junior', { role: 'JUNIOR' }],
]
export function frames() {
  return VARIANTS.flatMap(([base, o]) => SIZES.map(([w, h]) => frameFor(base, w, h, o)))
}
