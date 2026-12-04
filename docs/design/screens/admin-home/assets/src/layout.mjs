// Admin layout (Task 3.1, docs/design/screens/admin-layout/ on docs/design-w3-contracts): the section strip on
// tablet / desktop and the pushed stack screen on the phone. Copied from that generator with its geometry
// unchanged, so this screen draws inside that layout (never imported from another screen's directory).
import { phoneStack, tabletFrame, desktopFrame } from './kit.mjs'

export const LAYOUT_STRINGS = {
  adminTitle: ['Адмін', 'Admin'],
  navLabel: ['Розділи адміністратора', 'Admin sections'],
  tabContracts: ['Контракти', 'Contracts'],
  tabTos: ['Умови використання', 'Terms of use'],
  tabCompany: ['Компанія', 'Company'],
  tabLoginAs: ['Увійти як', 'Log in as'],
  tabIntegrations: ['Інтеграції', 'Integrations'],
  tabSources: ['Джерела', 'Sources'],
}
export const SECTIONS = [
  { key: 'contracts', label: 'tabContracts', ic: 'file-text' },
  { key: 'tos', label: 'tabTos', ic: 'scroll-text' },
  { key: 'wallet', label: 'tabCompany', ic: 'building-2' },
  { key: 'login-as', label: 'tabLoginAs', ic: 'log-in' },
  { key: 'integrations', label: 'tabIntegrations', ic: 'plug' },
  { key: 'sources', label: 'tabSources', ic: 'rss' },
]

export const strip = (c, active, touch, pad) =>
  `<nav data-screen data-atabs class="atabs" aria-label="${LAYOUT_STRINGS.navLabel[0]}" style="padding:0 ${pad}px">${SECTIONS.map(
    (s) =>
      `<a href="/admin/${s.key}" ${s.key === active ? 'aria-current="page"' : ''} style="height:${touch ? 48 : 40}px">${c(s.label)}</a>`,
  ).join('')}</nav>`

// One admin frame at any width. Phone: a pushed stack screen inside the «Адмін» tab, bar title = the section.
// Tablet / desktop: the page h1 «Адмін», the strip, then the section head row (h2 + trailing action) and the body.
// `banner` sits above everything (the impersonation banner); `phoneOverlay` lets a phone sheet differ from a dialog.
export function adminFrame(
  c,
  w,
  h,
  {
    active,
    title,
    phoneTitle,
    body,
    overlay = '',
    phoneOverlay = overlay,
    trailing = '',
    head = '',
    banner = '',
    tabs = true,
  },
) {
  if (w < 640)
    return phoneStack({
      w,
      h,
      title: phoneTitle,
      trailing,
      tabs,
      body: `${banner}<div class="col" style="gap:16px;padding:8px 16px 0">${body}</div>`,
      overlay: phoneOverlay,
    })
  const touch = w < 1024
  const top = `${banner}${strip(c, active, touch, touch ? 8 : 16)}`
  const inner = `<div class="row" data-panehead style="gap:12px;min-height:44px;width:100%;max-width:var(--content-max,none)">${head}</div>${body}`
  return touch
    ? tabletFrame(w, h, {
        title: LAYOUT_STRINGS.adminTitle[0],
        head: top,
        body: `<div class="col" style="gap:16px;padding:16px;min-height:0;width:100%;box-sizing:border-box">${inner}</div>`,
        overlay,
      })
    : desktopFrame(w, h, {
        title: LAYOUT_STRINGS.adminTitle[0],
        head: top,
        body: inner,
        overlay,
        maxW: 1080,
      })
}
