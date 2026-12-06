// Home (Task 4.2) frames: one screen «Дашборд», one state per role. Built only from the foundation shell
// (tabScreen, tablet, desktop, sheet) and this screen's blocks. `node render.mjs [filter]` writes ../home/<frame>.png.
import { icon, page, safeBottom } from '../../../_foundation/assets/src/base.mjs'
import { tabScreen } from '../../../_foundation/assets/src/mobile.mjs'
import { tablet } from '../../../_foundation/assets/src/tablet.mjs'
import { desktop } from '../../../_foundation/assets/src/desktop.mjs'
import { allowed, TABS } from '../../../_foundation/assets/src/nav.mjs'
import { sheet, closeBtn } from '../../../_foundation/assets/src/mobile-overlays.mjs'
import { CHIP, CTA, FIT_END, money, srOnly, ADMIN_TX } from './data.mjs'
import {
  SKEL_CSS,
  KPI,
  kpis,
  ADMIN_LIST,
  SENIOR_LIST,
  DROP_LIST,
  approvals,
  DROP_APPROVALS_BLOCK,
  shareStrip,
  earnings,
  errorCard,
  offlineStrip,
  confirmedToast,
} from './blocks.mjs'

const TITLE = 'Дашборд'

/** Run `fn` while ADMIN's nav model is temporarily another role's (in memory; foundation files untouched). */
function withRole(role, fn) {
  if (role === 'ADMIN') return fn()
  const a = allowed('ADMIN')
  const t = TABS.ADMIN
  const sa = [...a]
  const st = [...t]
  a.splice(0, a.length, ...allowed(role))
  t.splice(0, t.length, ...TABS[role])
  try {
    return fn()
  } finally {
    a.splice(0, a.length, ...sa)
    t.splice(0, t.length, ...st)
  }
}

// ---------- Body per role: the same block order on every class (spec §2.1) ----------
// state: ok | empty | error | offline. cls: phone | tablet | desk. W: content width (for the sparkline).
function body(role, { state = 'ok', cls = 'phone', W = 343, split = false } = {}) {
  const phone = cls === 'phone'
  const touch = cls !== 'desk'
  // Tablet: 3 tiles stay one row (no hole); 4 tiles go 2 × 2.
  const cols = (n) => (cls === 'tablet' && n > 3 ? 2 : n)
  const strip = state === 'offline' ? offlineStrip() : ''
  if (state === 'error') return errorCard({ touch })
  const empty = state === 'empty'
  const K = (n) => kpis(KPI[role](), { phone, cols: cols(n) })
  let blocks
  if (role === 'ADMIN') blocks = [K(4), ADMIN_LIST({ empty })]
  if (role === 'HR') blocks = [K(3)]
  const done = state === 'confirmed'
  if (role === 'DROP')
    blocks = [
      K(4),
      empty || done ? '' : DROP_APPROVALS_BLOCK({ cls, cols: cols(4) }),
      DROP_LIST({ empty }),
    ]
  if (role === 'SENIOR') {
    const list = SENIOR_LIST({ empty })
    const earn = earnings({ W: split ? 400 : W })
    blocks = [
      empty ? '' : shareStrip(),
      empty ? '' : approvals(undefined, { cls, cols: cols(3) }),
      K(3),
      split
        ? `<div style="display:grid;grid-template-columns:minmax(0,1fr) 400px;gap:16px;align-items:start">${list}${earn}</div>`
        : `${list}${earn}`,
    ]
  }
  return [strip, ...blocks].filter(Boolean).join('')
}

const wrapPhone = (inner, m) =>
  `<div class="col" style="gap:20px;padding:4px ${m}px 0">${inner}${FIT_END}</div>`

export function phoneFrame(
  role,
  { w = 375, h = 812, state = 'ok', loading = false, overlay = '' } = {},
) {
  const m = w < 360 ? 12 : 16
  const inner = body(role, { state: loading ? 'ok' : state, W: w - 2 * m })
  return withRole(role, () =>
    tabScreen({
      w,
      h,
      role,
      active: '/',
      title: TITLE,
      overlay,
      // Owner R7: the empty state's own «Додати дохід» is the one add control; no FAB beside it.
      showFab: state !== 'empty',
      body: wrapPhone(loading ? skel(inner) : inner, m),
    }),
  )
}

export function tabletFrame(role, { w = 768, h = 1024, state = 'ok', loading = false } = {}) {
  const inner = body(role, { state: loading ? 'ok' : state, cls: 'tablet', W: w - 80 - 40 })
  const pane = `<section aria-label="${TITLE}" class="col" style="flex:1;min-width:0;overflow:hidden"><div class="row" style="height:56px;padding:0 8px 0 20px;flex:none"><h1 class="grow t-title" style="margin:0">${TITLE}</h1><span class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></span></div><div class="col" style="padding:4px 20px 24px;gap:20px">${loading ? skel(inner) : inner}${FIT_END}</div></section>`
  return withRole(role, () => tablet({ w, h, active: '/', list: pane, role }))
}

const contentWidth = (w) => Math.min(w - 248 - 48, 1280 - 48)
export function deskFrame(
  role,
  { w = 1440, h = 900, state = 'ok', loading = false, overlay = '' } = {},
) {
  const split = role === 'SENIOR' && w >= 1280
  const inner = body(role, {
    state: loading ? 'ok' : state,
    cls: 'desk',
    W: contentWidth(w),
    split,
  })
  const content = `<div class="col" style="gap:20px;overflow:hidden"><h1 style="${srOnly}">${TITLE}</h1>${loading ? skel(inner) : inner}${FIT_END}</div>`
  let html = withRole(role, () =>
    desktop({ w, h, role, active: '/', crumb: ['Огляд', TITLE], cta: CTA[role], content, overlay }),
  )
  html = html.replace('max-width:1280px', 'max-width:1280px;width:100%;margin:0 auto')
  const who = CHIP[role]
  html = html.replace(
    />ВК<\/div><div class="grow"><div style="font-size:13px;font-weight:600">Віктор Кравець<\/div><div class="t-cap muted">Адміністратор<\/div>/,
    `>${who.i}</div><div class="grow"><div style="font-size:13px;font-weight:600">${who.n}</div><div class="t-cap muted">${who.role}</div>`,
  )
  return html
}

const skel = (inner) =>
  `${SKEL_CSS}<div role="status" aria-label="Завантаження дашборда" style="${srOnly}"></div><div class="skel" aria-hidden="true" style="display:contents">${inner}</div>`

// ---------- Money confirm (foundation: a money move asks to confirm, label / value grid) ----------
// ADMIN «Виплатити» on a salary row. The dialog body is owned by the finance screens (PaySalaryDialog);
// home only opens it. Drawn so the hand-off and the confirm grid are fixed for this entry point.
const R = ADMIN_TX[2]
const grid = (rows) =>
  `<div data-kv style="display:grid;grid-template-columns:max-content minmax(0,1fr);column-gap:24px;row-gap:8px">${rows.map(([k, v, b]) => `<span class="t-body muted">${k}</span><span class="t-body ${b ? 'num' : ''}" style="text-align:right;${b ? 'font-size:20px;line-height:26px;font-weight:650' : ''}">${v}</span>`).join('')}</div>`
const confirmBody = `<div class="col" style="gap:32px;padding:8px 16px 16px"><div class="col" style="gap:2px"><div class="t-head">Зарплата</div><div class="t-foot muted">Нараховано ${R.day}</div></div>${grid(
  [
    ['Кому', R.t],
    ['Проєкт', R.proj],
    ['Сума', money(R.a), true],
  ],
)}</div>`
const confirmFooter = (w) =>
  `<div class="col" style="gap:8px;padding:12px 16px ${safeBottom(w) + 8}px"><button type="button" class="btn primary" style="width:100%">Виплатити ${money(R.a)}</button><button type="button" class="btn ghost" style="width:100%">Скасувати</button></div>`
export const confirmSheet = (w, h) =>
  sheet({
    w,
    h,
    title: 'Виплатити зарплату',
    trail: closeBtn,
    body: confirmBody,
    footer: confirmFooter(w),
  })
export const confirmDialog = () =>
  `<div class="scrim" style="position:absolute;inset:0;background:var(--scrim);z-index:60"></div><div role="dialog" aria-modal="true" aria-label="Виплатити зарплату" style="position:absolute;left:50%;top:160px;transform:translateX(-50%);width:440px;z-index:61;background:var(--popover);border:1px solid var(--border);border-radius:16px;box-shadow:0 20px 60px oklch(0 0 0 / 0.6)"><div class="row" style="padding:14px 12px 4px 20px"><div class="grow t-head">Виплатити зарплату</div><button type="button" class="iconbtn" aria-label="Закрити" style="width:36px;height:36px">${icon('x', { size: 18 })}</button></div>${confirmBody.replace('padding:8px 16px 16px', 'padding:8px 20px 20px')}<div class="row" style="gap:8px;justify-content:flex-end;padding:12px 20px 20px"><button type="button" class="btn ghost sm">Скасувати</button><button type="button" class="btn primary sm">Виплатити ${money(R.a)}</button></div></div>`

// JUNIOR has no home: `/` redirects to /project; until the onboarding status is in, a placeholder of the
// hub's first block shows (index.tsx `junior-hub-pending`). Drawn once so the coder keeps it.
const juniorPending = (w, h) =>
  withRole('JUNIOR', () =>
    tabScreen({
      w,
      h,
      role: 'JUNIOR',
      active: '/project',
      title: 'Мій проєкт',
      showFab: false,
      body: `<div role="status" aria-label="Завантаження" style="padding:4px 16px"><div class="sk" style="height:112px;border-radius:var(--r-xl)"></div></div>`,
    }),
  )

// ---------- Frame list ----------
// Home lists carry longer type labels («Виплата сеньйору»): from 552 px the type track is 128, one track for every row.
const HOME_CSS =
  '.txnlist .txn{grid-template-columns:var(--lead,36px) minmax(0,1fr) max-content 44px}.txn .rowact{grid-column:4;grid-row:1 / span 2;align-self:center;justify-self:end;display:grid}.txn .act-wide{display:none}' +
  '@container (min-width:552px){.txn .typ{width:128px}.txnlist .txn{grid-template-columns:var(--lead,36px) minmax(0,1fr) max-content 188px}.txn .act-wide{display:inline-flex}.txn .act-narrow{display:none}}'
const TALL = 3000
const F = (name, w, h, html, o = {}) => ({
  name,
  w,
  h,
  dpr: o.dpr ?? 2,
  fit: o.fit,
  html: page(html, { width: w, extraCss: HOME_CSS }),
})
const ROLES = ['ADMIN', 'SENIOR', 'HR', 'DROP']
const slug = (r) => r.toLowerCase()

export function frames() {
  const out = []
  for (const role of ROLES) {
    const s = slug(role)
    // Default: first viewport on every class + the full scroll on the phone and the desktop.
    out.push(F(`${s}-320`, 320, 568, phoneFrame(role, { w: 320, h: 568 })))
    out.push(F(`${s}-375`, 375, 812, phoneFrame(role)))
    out.push(F(`${s}-full-375`, 375, TALL, phoneFrame(role, { h: TALL }), { fit: 84 + 34 }))
    out.push(F(`${s}-768`, 768, 1024, tabletFrame(role)))
    out.push(F(`${s}-1024`, 1024, 768, deskFrame(role, { w: 1024, h: 768 }), { dpr: 1 }))
    out.push(F(`${s}-1440`, 1440, 900, deskFrame(role), { dpr: 1 }))
    out.push(F(`${s}-full-1440`, 1440, TALL, deskFrame(role, { h: TALL }), { dpr: 1, fit: 24 }))
    // States
    out.push(F(`${s}-loading-375`, 375, 812, phoneFrame(role, { loading: true })))
    out.push(F(`${s}-loading-1440`, 1440, 900, deskFrame(role, { loading: true }), { dpr: 1 }))
    out.push(F(`${s}-error-375`, 375, 812, phoneFrame(role, { state: 'error' })))
    out.push(F(`${s}-error-1440`, 1440, 900, deskFrame(role, { state: 'error' }), { dpr: 1 }))
    out.push(F(`${s}-offline-375`, 375, 812, phoneFrame(role, { state: 'offline' })))
    if (role !== 'HR') {
      out.push(F(`${s}-empty-375`, 375, 812, phoneFrame(role, { state: 'empty' })))
      out.push(F(`${s}-empty-1440`, 1440, 900, deskFrame(role, { state: 'empty' }), { dpr: 1 }))
    }
  }
  out.push(
    F('admin-confirm-375', 375, 812, phoneFrame('ADMIN', { overlay: confirmSheet(375, 812) })),
  )
  out.push(
    F('admin-confirm-1440', 1440, 900, deskFrame('ADMIN', { overlay: confirmDialog() }), {
      dpr: 1,
    }),
  )
  out.push(
    F(
      'drop-confirmed-375',
      375,
      812,
      phoneFrame('DROP', { state: 'confirmed', overlay: confirmedToast(true, 50 + 34 + 16) }),
    ),
  )
  out.push(
    F(
      'drop-confirmed-1440',
      1440,
      900,
      deskFrame('DROP', { state: 'confirmed', overlay: confirmedToast(false, 24) }),
      {
        dpr: 1,
      },
    ),
  )
  out.push(F('senior-1280', 1280, 800, deskFrame('SENIOR', { w: 1280, h: 800 }), { dpr: 1 }))
  out.push(F('junior-pending-375', 375, 812, juniorPending(375, 812)))
  return out
}
