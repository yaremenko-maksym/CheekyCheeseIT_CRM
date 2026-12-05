// Onboarding contract flow (Task 3.4): `onboarding/route.tsx`, `onboarding/index.tsx`.
// No shell chrome on any class. Contract and ToS bodies are legal text: drawn only as neutral placeholders.
import { topBar } from '../../../_foundation/assets/src/mobile.mjs'
import { brandMark } from '../../../_foundation/assets/src/tablet.mjs'
import { SIZES, copy, fx, icon, sk, kv, stateBlock, phoneBare, safeBottom, wrap } from './kit.mjs'

export const strings = {
  signOut: ['Вийти', 'Sign out'],
  step1: ['Крок 1 з 2', 'Step 1 of 2'],
  step2: ['Крок 2 з 2', 'Step 2 of 2'],
  stepContract: ['Контракт', 'Contract'],
  stepTos: ['Умови використання', 'Terms of use'],
  stepDone: ['виконано', 'done'],
  stepsLabel: ['Кроки онбордингу', 'Onboarding steps'],
  welcome: ['Ласкаво просимо до CRM', 'Welcome to the CRM'],
  welcomeSub: ['Щоб почати роботу, виконайте кілька кроків', 'Complete a few steps to get started'],
  contractTitle: ['Підписання контракту', 'Sign your contract'],
  contractLead: ['Прочитайте контракт перед підписанням.', 'Read the contract before signing.'],
  yourContract: ['Ваш контракт', 'Your contract'],
  preview: ['Попередній перегляд', 'Preview'],
  kSigner: ['Підписант', 'Signer'],
  kSignature: ['Підпис', 'Signature'],
  signatureVal: ['Юридичне ПІБ з профілю', 'Legal full name from the profile'],
  ackContract: [
    'Умови персонального контракту прочитано, підтверджую',
    'I have read the terms of my personal contract and confirm them',
  ],
  sign: ['Підписати контракт', 'Sign the contract'],
  signing: ['Підписання', 'Signing'],
  signError: ['Не вдалося підписати контракт', 'Could not sign the contract'],
  signErrorText: [
    'Спробуйте ще раз. Якщо не вийде, зверніться до адміністратора.',
    'Try again. If it fails again, contact the administrator.',
  ],
  waitTitle: ['Контракт готується', 'Your contract is being prepared'],
  waitText: [
    'Сторінка оновиться сама, щойно контракт буде готовий',
    'This page updates by itself as soon as the contract is ready',
  ],
  tosTitle: ['Умови використання', 'Terms of use'],
  tosLead: ['Прочитайте умови до кінця, щоб продовжити.', 'Read the terms to the end to continue.'],
  version: ['Версія', 'Version'],
  ackTos: ['Приймаю Умови використання', 'I accept the Terms of use'],
  accept: ['Прийняти Умови використання', 'Accept the Terms of use'],
  tosMissingTitle: ['Умови використання не знайдено', 'Terms of use not found'],
  tosMissingText: ['Зверніться до адміністратора.', 'Contact the administrator.'],
  loading: ['Завантаження', 'Loading'],
  doneTitle: ['Онбординг завершено', 'Onboarding complete'],
  doneText: ['Відкриваємо дашборд', 'Opening the dashboard'],
  rights: ['Усі права захищено.', 'All rights reserved.'],
}
const S = strings
const c = copy(S)

const SIGNER = 'Олена Тестова'
const DATE = '05.12.2026'
const TOS_V = '3'

const CSS = `
.prog{display:flex;gap:6px;padding:0 16px 8px}
.prog i{flex:1;height:4px;border-radius:2px;background:var(--surface)}
.prog i.on{background:var(--primary)}
.ack{display:flex;gap:12px;align-items:flex-start;min-height:44px;padding:12px 14px;border-radius:12px;border:1px solid var(--border);background:var(--card);font-size:15px;line-height:20px}
.ack .cbx{margin-top:-1px}
.doc{display:grid;grid-template-columns:72px minmax(0,1fr);column-gap:14px;align-items:center;padding:12px;border-radius:14px;border:1px solid var(--border);background:var(--card)}
.thumb{width:72px;height:92px;border-radius:6px;background:oklch(0.93 0 0);display:flex;flex-direction:column;gap:5px;padding:10px 8px}
.thumb i{display:block;height:4px;border-radius:2px;background:oklch(0.78 0 0)}
.tos{border:1px solid var(--border);border-radius:14px;background:var(--card);padding:4px 16px 12px;overflow:hidden}
.tos p{margin:0 0 10px;font-size:15px;line-height:22px}
.tos .hh{display:block;font-weight:600;font-size:15px;line-height:22px;margin:12px 0 4px}
.stp{display:flex;gap:10px;align-items:center;min-height:40px;font-size:15px;line-height:20px}
.stp .n{width:28px;height:28px;border-radius:14px;flex:none;display:grid;place-items:center;font-size:13px;font-weight:600;border:1px solid var(--border);color:var(--muted-fg)}
.stp.on .n{border-color:var(--primary);color:var(--primary)}
.stp.ok .n{background:oklch(0.2 0.03 160);border-color:oklch(0.35 0.06 160);color:var(--positive)}
.stp.on{font-weight:600}
.stp.off{color:var(--muted-fg)}
`

// ---------- Content (one block per state; the action lives in the fixed bottom slot) ----------
const STEP = {
  contract: 1,
  ready: 1,
  signing: 1,
  error: 1,
  wait: 1,
  tos: 2,
  missing: 2,
  loading: 1,
  done: 2,
}
const titleKey = (st) =>
  ({ tos: 'tosTitle', missing: 'tosTitle', done: 'doneTitle', wait: 'contractTitle' })[st] ??
  'contractTitle'
const h1 = (st) => c(titleKey(st), 'h1', 'class="t-title" style="margin:0"')
const box = (on) =>
  `<span class="cbx ${on ? 'on' : ''}" aria-hidden="true">${on ? icon('check', { size: 16, stroke: 3 }) : ''}</span>`
const ack = (k, on) =>
  `<label class="ack" role="checkbox" aria-checked="${on}">${box(on)}${c(k)}</label>`
const contractCard = (touch) =>
  `<div class="doc"><span class="thumb" aria-hidden="true">${[90, 70, 84, 60, 88, 76, 40].map((p) => `<i style="width:${p}%"></i>`).join('')}</span><div class="col" style="gap:8px;min-width:0;align-items:flex-start">${c('yourContract', 'span', 'class="t-foot muted"')}${fx('Контракт, Олена Тестова.pdf', 'style="font-size:16px;line-height:22px;font-weight:500;overflow-wrap:anywhere"')}<button type="button" class="btn secondary" style="min-height:${touch ? 44 : 36}px;font-size:14px;padding:0 12px">${icon('eye', { size: 16 })}${c('preview')}</button></div></div>`
const signer = () =>
  `<dl data-keytrack>${kv(c, 'kSigner', fx(SIGNER))}${kv(c, 'kSignature', c('signatureVal'))}</dl>`
const tosText = (n) =>
  `<div class="tos" role="region" aria-label="${S.tosTitle[0]}" tabindex="0"><span class="pill y" style="margin-top:12px">${c('version')} ${fx(TOS_V)}</span>${Array.from(
    { length: n },
    (_, i) =>
      `${fx(`Розділ ${i + 1}`, 'class="hh"')}${fx(`Текст розділу ${i + 1}. Нейтральний абзац-заповнювач на місці юридичного тексту.`, 'style="display:block;margin:0 0 10px;font-size:15px;line-height:22px"')}`,
  ).join('')}</div>`
const errorBanner = () =>
  `<div role="alert" class="row" style="gap:10px;align-items:flex-start;padding:12px 14px;border-radius:12px;border:1px solid oklch(0.38 0.09 22);background:oklch(0.2 0.04 22)"><span style="color:var(--destructive);flex:none;display:grid">${icon('circle-alert', { size: 18 })}</span><span class="col" style="gap:2px">${c('signError', 'span', 'style="font-weight:600;color:var(--fg)"')}${c('signErrorText', 'span', 'class="t-foot" style="color:var(--fg)"')}</span></div>`

function content(st, touch, phone) {
  const lead = (k) => c(k, 'p', 'class="t-foot muted" style="margin:-8px 0 0"')
  switch (st) {
    case 'loading':
      return `<div role="status" aria-label="${S.loading[0]}" class="col" style="gap:16px">${h1(st)}${sk(220)}<span class="sk" style="height:118px;border-radius:14px;width:100%"></span>${sk(260)}${sk(200)}</div>`
    case 'wait':
      return `${h1(st)}<div class="card" style="border:1px solid var(--border);border-radius:14px;background:var(--card)">${stateBlock(c, { ic: 'hourglass', title: 'waitTitle', text: 'waitText' })}</div>`
    case 'tos':
      return `${h1(st)}${lead('tosLead')}${tosText(phone ? 4 : 6)}${ack('ackTos', true)}`
    case 'missing':
      return `${h1(st)}<div style="border:1px solid var(--border);border-radius:14px;background:var(--card)">${stateBlock(c, { ic: 'file-question', tone: 'var(--warning)', title: 'tosMissingTitle', text: 'tosMissingText', alert: true })}</div>`
    case 'done':
      return `<div role="status" class="col" style="gap:12px;align-items:flex-start;padding-top:24px"><span style="width:52px;height:52px;border-radius:16px;display:grid;place-items:center;background:oklch(0.2 0.03 160);color:var(--positive)">${icon('circle-check', { size: 26 })}</span>${h1(st)}${c('doneText', 'p', 'class="t-foot muted" style="margin:0"')}</div>`
    default:
      return `${h1(st)}${lead('contractLead')}${st === 'error' ? errorBanner() : ''}${contractCard(touch)}${signer()}${ack('ackContract', st !== 'contract')}`
  }
}
// The one primary action, always in the same slot and the same width.
function action(st, touch) {
  const h = touch ? 48 : 40
  const base = `class="btn primary" style="min-height:${h}px;${touch ? 'width:100%' : 'min-width:260px'}"`
  switch (st) {
    case 'contract':
      return `<button type="button" ${base.replace('btn primary', 'btn primary dis')} aria-disabled="true">${c('sign')}</button>`
    case 'ready':
    case 'error':
      return `<button type="button" ${base}>${c('sign')}</button>`
    case 'signing':
      return `<button type="button" ${base} aria-busy="true"><span style="display:grid;animation:none">${icon('loader-circle', { size: 18 })}</span>${c('signing')}</button>`
    case 'tos':
      return `<button type="button" ${base}>${c('accept')}</button>`
    default:
      return ''
  }
}

// ---------- Stepper ----------
function stepper(st, vertical) {
  const n = STEP[st]
  const done2 = st === 'done'
  const item = (i, k) => {
    const cls = i < n || done2 ? 'ok' : i === n ? 'on' : 'off'
    return `<li class="stp ${cls}" ${i === n && !done2 ? 'aria-current="step"' : ''}><span class="n">${cls === 'ok' ? icon('check', { size: 15, stroke: 2.6 }) : fx(String(i))}</span>${c(k)}${cls === 'ok' ? c('stepDone', 'span', 'class="sr"') : ''}</li>`
  }
  return `<ol aria-label="${S.stepsLabel[0]}" style="list-style:none;margin:0;padding:0;display:flex;${vertical ? 'flex-direction:column;gap:6px' : 'gap:24px'}">${item(1, 'stepContract')}${item(2, 'stepTos')}</ol>`
}
const signOutBtn = (touch) =>
  `<button type="button" class="btn ghost" style="min-height:${touch ? 44 : 36}px;padding:0 10px;font-size:15px;color:var(--muted-fg);align-self:flex-start">${icon('log-out', { size: 16 })}${c('signOut')}</button>`
const rights = () =>
  `<p class="t-cap muted" style="margin:0">${fx('© 2026 Cheeky Cheese IT.')} ${c('rights')}</p>`

// ---------- Frames ----------
function frameFor(base, w, h, { st = 'contract' } = {}) {
  let html
  const n = STEP[st]
  if (w < 640) {
    const bar = `<div data-screen>${topBar({ title: c(st === 'done' ? 'step2' : n === 1 ? 'step1' : 'step2'), bell: false, search: false, trailing: signOutBtn(true) })}<div class="prog" aria-hidden="true"><i class="on"></i><i class="${n === 2 ? 'on' : ''}"></i></div></div>`
    const act = action(st, true)
    const bottom = act
      ? `<div data-ov style="flex:none;padding:10px 16px ${safeBottom(w) + 10}px;border-top:1px solid var(--border);background:var(--bg)">${act}</div>`
      : ''
    html = phoneBare({
      w,
      h,
      bar,
      body: `<div class="col" style="gap:16px;padding:12px 16px 24px">${content(st, true, true)}</div>`,
      bottom,
    })
  } else if (w < 1024) {
    const act = action(st, true)
    html = `<div class="device touch" style="width:${w}px;height:${h}px;position:relative">
    <div class="row" style="height:24px;padding:0 20px;justify-content:space-between;font-size:13px;font-weight:600;flex:none"><span>9:41 вт 17 лист.</span><span class="row" style="gap:6px">${icon('wifi', { size: 14, stroke: 2.2 })}100%</span></div>
    <header data-screen class="row" style="height:64px;flex:none;padding:0 24px 0 32px;gap:12px">${brandMark(32)}<span class="grow"></span>${signOutBtn(true)}</header>
    <div data-screen class="col" style="flex:1;min-height:0;overflow:hidden;padding:8px 32px 24px;gap:20px;max-width:640px">${stepper(st, false)}${content(st, true, false)}</div>
    ${act ? `<div data-ov style="flex:none;padding:12px 32px 28px;border-top:1px solid var(--border)"><div style="max-width:576px">${act}</div></div>` : ''}
    <div class="homebar" style="width:180px"></div></div>`
  } else {
    const act = action(st, false)
    html = `<div class="device" style="width:${w}px;height:${h}px;flex-direction:row;position:relative">
    <aside data-screen class="col" style="width:${w >= 1440 ? 360 : 300}px;flex:none;padding:28px 28px 24px;gap:24px;border-right:1px solid var(--border);background:oklch(0.095 0.002 85)">
      <div class="row" style="gap:10px">${brandMark(32)}<div style="font-size:15px;font-weight:600">${fx('Cheeky Cheese')}</div></div>
      <div class="col" style="gap:6px">${c('welcome', 'p', 'class="t-head" style="margin:0"')}${c('welcomeSub', 'p', 'class="t-foot muted" style="margin:0"')}</div>
      ${stepper(st, true)}<span class="grow"></span>${signOutBtn(false)}${rights()}</aside>
    <main class="col grow" style="min-width:0">
      <div data-screen class="col" style="flex:1;min-height:0;overflow:hidden;padding:48px 48px 24px;gap:20px;max-width:${w >= 1440 ? 760 : 640}px">${content(st, false, false)}</div>
      ${act ? `<div data-ov style="flex:none;padding:16px 48px;border-top:1px solid var(--border)">${act}</div>` : ''}
    </main></div>`
  }
  return { name: `${base}-${w}`, base, width: w, height: h, html: wrap(CSS, html, w), forbid: [] }
}

const VARIANTS = [
  ['loading', { st: 'loading' }],
  ['contract', { st: 'contract' }],
  ['contract-ready', { st: 'ready' }],
  ['signing', { st: 'signing' }],
  ['sign-error', { st: 'error' }],
  ['contract-wait', { st: 'wait' }],
  ['tos', { st: 'tos' }],
  ['tos-missing', { st: 'missing' }],
  ['done', { st: 'done' }],
]
export function frames() {
  return VARIANTS.flatMap(([base, o]) => SIZES.map(([w, h]) => frameFor(base, w, h, o)))
}
