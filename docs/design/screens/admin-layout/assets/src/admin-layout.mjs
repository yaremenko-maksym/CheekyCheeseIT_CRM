// Admin layout (Task 3.1): `admin/route.tsx` and its section navigation, every child route reachable.
import { tabScreen } from '../../../_foundation/assets/src/mobile.mjs'
import { SIZES, copy, fx, icon, sk, phoneStack, tabletFrame, desktopFrame, wrap } from './kit.mjs'

export const strings = {
  title: ['Адмін', 'Admin'],
  navLabel: ['Розділи адміністратора', 'Admin sections'],
  grpDocs: ['Документи', 'Documents'],
  grpSettings: ['Налаштування', 'Settings'],
  tabContracts: ['Контракти', 'Contracts'],
  tabTos: ['Умови використання', 'Terms of use'],
  tabCompany: ['Компанія', 'Company'],
  tabLoginAs: ['Увійти як', 'Log in as'],
  tabIntegrations: ['Інтеграції', 'Integrations'],
  tabSources: ['Джерела', 'Sources'],
  subContracts: ['Шаблони договорів за ролями', 'Contract templates by role'],
  subTos: ['Версії та публікація', 'Versions and publishing'],
  subCompany: ['Гаманець і реквізити', 'Wallet and company details'],
  subLoginAs: ['Перегляд CRM очима користувача', 'See the CRM as another user'],
  subIntegrations: ['Підключені сервіси', 'Connected services'],
  subSources: ['Джерела вакансій', 'Job sources'],
}
const S = strings
const c = copy(S)

// Every child route of `admin/route.tsx`, in the order of today's ADMIN_TABS.
// `/admin` (index) redirects to `/admin/contracts` on tablet and desktop; on the phone it is the hub.
export const SECTIONS = [
  { key: 'contracts', label: 'tabContracts', sub: 'subContracts', ic: 'file-text', grp: 'grpDocs' },
  { key: 'tos', label: 'tabTos', sub: 'subTos', ic: 'scroll-text', grp: 'grpDocs' },
  { key: 'wallet', label: 'tabCompany', sub: 'subCompany', ic: 'building-2', grp: 'grpSettings' },
  { key: 'login-as', label: 'tabLoginAs', sub: 'subLoginAs', ic: 'log-in', grp: 'grpSettings' },
  {
    key: 'integrations',
    label: 'tabIntegrations',
    sub: 'subIntegrations',
    ic: 'plug',
    grp: 'grpSettings',
  },
  { key: 'sources', label: 'tabSources', sub: 'subSources', ic: 'rss', grp: 'grpSettings' },
]
const byKey = Object.fromEntries(SECTIONS.map((s) => [s.key, s]))

// ---------- Phone hub: the «Адмін» tab root, a grouped list of sections ----------
const CSS = `
.hub .lrow{min-height:64px;text-decoration:none;color:inherit}
.hub .lrow .tt{font-size:16px;line-height:22px;font-weight:500}
.hub .lrow .sb{font-size:13px;line-height:18px;color:var(--muted-fg)}
.outlet{border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card);overflow:hidden}
.outlet .r{display:grid;grid-template-columns:36px minmax(0,1fr) 72px;column-gap:12px;align-items:center;min-height:56px;padding:8px 16px;border-bottom:1px solid var(--separator)}
.outlet .r:last-child{border-bottom:0}
.outlet .r>.col{min-width:0}
.outlet .sk{max-width:100%}
`
function hubBody() {
  const groups = ['grpDocs', 'grpSettings']
  return `<nav class="hub" aria-label="${S.navLabel[0]}">${groups
    .map(
      (g) =>
        `<div class="sechead">${c(g, 'h2', 'class="t-over" style="margin:0"')}</div><ul class="group" style="list-style:none;padding:0">${SECTIONS.filter(
          (s) => s.grp === g,
        )
          .map(
            (s) =>
              `<li><a class="lrow two" href="/admin/${s.key}" style="--inset:64px"><span class="lead" aria-hidden="true">${icon(s.ic, { size: 20 })}</span><span class="grow col" style="min-width:0">${c(s.label, 'span', 'class="tt"')}${c(s.sub, 'span', 'class="sb"')}</span><span class="chev" aria-hidden="true">${icon('chevron-right', { size: 18 })}</span></a></li>`,
          )
          .join('')}</ul>`,
    )
    .join('')}</nav>`
}

// The child route stays legacy in this wave: its own page draws inside the outlet. Shown as skeleton rows.
const outlet = (rows = 5) =>
  `<div class="outlet" aria-hidden="true">${Array.from({ length: rows }, (_, i) => `<div class="r"><span class="sk" style="width:36px;height:36px;border-radius:10px"></span><span class="col" style="gap:6px">${sk([180, 140, 200, 120, 160][i % 5])}${sk([110, 90, 130, 80, 100][i % 5], 10)}</span>${sk(56)}</div>`).join('')}</div>`

// ---------- Tablet / desktop: the section strip under the page header ----------
function strip(active, touch, pad) {
  return `<nav data-screen data-atabs class="atabs" aria-label="${S.navLabel[0]}" style="padding:0 ${pad}px">${SECTIONS.map(
    (s) =>
      `<a href="/admin/${s.key}" ${s.key === active ? 'aria-current="page"' : ''} style="height:${touch ? 48 : 40}px">${c(s.label)}</a>`,
  ).join('')}</nav>`
}
// A detail child (sources/$sourceId) opens inside the same strip with a back link to its list.
const backLink = (touch) =>
  `<a href="/admin/sources" class="row" style="gap:4px;align-self:flex-start;min-height:${touch ? 44 : 32}px;padding:0 8px 0 2px;margin-left:-2px;border-radius:8px;color:var(--muted-fg);text-decoration:none;font-size:14px">${icon('chevron-left', { size: 16 })}${c('tabSources')}</a>`
const SOURCE = 'Робота Плюс'

function wideBody(active, detail, touch) {
  const head = detail
    ? `${backLink(touch)}${fx(SOURCE, 'role="heading" aria-level="2" class="t-title" style="display:block"')}`
    : c(byKey[active].label, 'h2', 'class="t-title" style="margin:0"')
  return `${head}${outlet(detail ? 4 : 6)}`
}

function frameFor(base, w, h, { active = 'contracts', detail = false } = {}) {
  let html
  if (w < 640) {
    if (base === 'hub') {
      html = tabScreen({
        w,
        h,
        role: 'ADMIN',
        active: '/admin',
        title: S.title[0],
        body: `<div data-screen>${hubBody()}</div>`,
        showFab: false,
        search: false,
      }).replace(
        /<div class="t-large">([^<]*)<\/div>/,
        '<h1 class="t-large" style="margin:0">$1</h1>',
      )
    } else {
      const title = detail ? fx(SOURCE) : c(byKey[active].label)
      html = phoneStack({
        w,
        h,
        title,
        body: `<div style="padding:8px 16px">${outlet(detail ? 4 : 7)}</div>`,
      })
    }
  } else if (w < 1024) {
    html = tabletFrame(w, h, {
      title: S.title[0],
      head: strip(active, true, 8),
      body: `<div class="col" style="gap:14px;padding:16px">${wideBody(active, detail, true)}</div>`,
    })
  } else {
    html = desktopFrame(w, h, {
      title: S.title[0],
      head: strip(active, false, 16),
      body: wideBody(active, detail, false),
    })
  }
  return { name: `${base}-${w}`, base, width: w, height: h, html: wrap(CSS, html, w), forbid: [] }
}

const VARIANTS = [
  ['hub', {}],
  ['section', { active: 'login-as' }],
  ['integrations', { active: 'integrations' }],
  ['detail', { active: 'sources', detail: true }],
]
export function frames() {
  return VARIANTS.flatMap(([base, o]) => SIZES.map(([w, h]) => frameFor(base, w, h, o)))
}
