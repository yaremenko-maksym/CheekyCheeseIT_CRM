// Login (Task 8.1) HTML prototypes on the foundation v2 tokens. No shell: the page stands alone.
// The sign-in flow is today's: one link to `${API_URL}/auth/google`, the server redirects back with
// `?error=<code>` or `?invited=1`. Nothing here adds a step. Browser chrome is drawn as context only.
import { icon, page } from '../../../_foundation/assets/src/base.mjs'
import { brandMark } from '../../../_foundation/assets/src/tablet.mjs'

// ---------- Strings (key -> [uk, en]) ----------
export const strings = {
  product: ['Cheeky Cheese CRM', 'Cheeky Cheese CRM'],
  title: ['Вхід', 'Sign in'],
  lead: [
    'Увійдіть через Google. Тільки для співробітників.',
    'Sign in with Google. Employees only.',
  ],
  google: ['Увійти через Google', 'Sign in with Google'],
  redirecting: ['Відкриваємо Google', 'Opening Google'],
  help: ['Немає доступу? Зверніться до адміністратора.', 'No access? Contact an administrator.'],
  invited: [
    'Особисту адресу підтверджено. Увійдіть через Google і виберіть цю адресу.',
    'Personal address confirmed. Sign in with Google and choose this address.',
  ],
  // Error copy per `?error=` code. `unauthorized` and `account_disabled` share one text, so the page never
  // tells whether an account exists or was closed.
  eNoAccess: [
    'Ця адреса не має доступу до CRM. Якщо це помилка, напишіть адміністратору.',
    'This address has no access to the CRM. If this is a mistake, write to an administrator.',
  ],
  eGoogle: [
    'Не вдалося підтвердити вхід через Google. Спробуйте ще раз.',
    'Could not confirm the Google sign-in. Try again.',
  ],
  eState: [
    'Вхід не завершився. Натисніть «Увійти через Google» ще раз.',
    'Sign-in did not finish. Press «Sign in with Google» again.',
  ],
  eInviteMismatch: [
    'Ви увійшли в інший обліковий запис Google. Відкрийте посилання з листа ще раз і виберіть адресу, на яку прийшов лист.',
    'You signed in to a different Google account. Open the link from the email again and choose the address the email came to.',
  ],
  eInviteExpired: [
    'Термін дії запрошення закінчився. Попросіть адміністратора надіслати його ще раз.',
    'The invitation has expired. Ask an administrator to send it again.',
  ],
  eInviteUsed: [
    'Запрошення вже використано, і особисту адресу підтверджено. Увійдіть через Google кнопкою нижче.',
    'The invitation is already used and the personal address is confirmed. Sign in with Google below.',
  ],
  eInviteInvalid: [
    'Посилання не працює. Відкрийте посилання з останнього листа. Якщо листа немає, попросіть адміністратора надіслати запрошення ще раз.',
    'The link does not work. Open the link from the latest email. If there is none, ask an administrator to send the invitation again.',
  ],
  eInviteTaken: [
    'Цей обліковий запис Google не підходить для запрошення. Виберіть інший або напишіть адміністратору.',
    'This Google account cannot be used for the invitation. Choose another one or write to an administrator.',
  ],
  eMismatch: [
    'Цей обліковий запис Google не підходить для входу. Виберіть інший або напишіть адміністратору.',
    'This Google account cannot be used to sign in. Choose another one or write to an administrator.',
  ],
}
const S = strings
const c = (k, tag = 'span', attrs = '') => {
  if (!S[k]) throw new Error(`no string ${k}`)
  return `<${tag} data-copy="${k}" ${attrs}>${S[k][0]}</${tag}>`
}
// `?error=` code -> string key (the codes are today's `ERROR_MESSAGES` keys, unchanged).
export const ERRORS = {
  unauthorized: 'eNoAccess',
  account_disabled: 'eNoAccess',
  google_error: 'eGoogle',
  invalid_state: 'eState',
  invite_email_mismatch: 'eInviteMismatch',
  invite_expired: 'eInviteExpired',
  invite_used: 'eInviteUsed',
  invite_invalid: 'eInviteInvalid',
  invite_account_taken: 'eInviteTaken',
  account_mismatch: 'eMismatch',
}

const CSS = `
.gbtn{display:flex;align-items:center;justify-content:center;gap:12px;width:100%;min-height:52px;padding:0 20px;border-radius:14px;border:1px solid var(--border);background:var(--card);color:var(--fg);font:inherit;font-size:16px;font-weight:600;text-decoration:none;box-sizing:border-box}
.gbtn[aria-disabled=true]{color:var(--muted-fg)}
.spin{width:18px;height:18px;border-radius:50%;border:2px solid var(--muted-fg);border-top-color:transparent;flex:none}
.note{display:flex;gap:10px;align-items:flex-start;padding:12px 14px;border-radius:12px;font-size:14px;line-height:20px}
.note.err{background:oklch(0.2 0.04 22);border:1px solid oklch(0.38 0.09 22);color:oklch(0.86 0.06 22)}
.note.ok{background:var(--yellow-subtle);border:1px solid oklch(0.32 0.06 85);color:var(--fg)}
.chrome{display:flex;align-items:center;gap:8px;flex:none;padding:0 12px;background:oklch(0.16 0 0);color:oklch(0.75 0 0);font-size:13px}
.chrome .url{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;height:32px;border-radius:9px;background:oklch(0.22 0 0)}
`
const G = `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.84 14.1A6.6 6.6 0 0 1 5.5 12c0-.73.13-1.44.34-2.1V7.06H2.18A11 11 0 0 0 1 12c0 1.78.43 3.45 1.18 4.94l3.66-2.84z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15A10.6 10.6 0 0 0 12 1 11 11 0 0 0 2.18 7.06l3.66 2.84C6.71 7.31 9.14 5.38 12 5.38z"/></svg>`

// The form column: brand, title, lead, an optional note (error / invited), the Google link, help line.
function form({ err = '', invited = false, busy = false } = {}) {
  const note = err
    ? `<div class="note err" role="alert" data-error-code="${err}"><span style="flex:none;margin-top:1px">${icon('circle-alert', { size: 18 })}</span>${c(ERRORS[err])}</div>`
    : invited
      ? `<div class="note ok" role="status"><span style="flex:none;margin-top:1px;color:var(--primary)">${icon('circle-check', { size: 18 })}</span>${c('invited')}</div>`
      : ''
  // Busy: after the tap the link shows a spinner and ignores a second tap; same width and height.
  const btn = busy
    ? `<a class="gbtn" role="button" aria-disabled="true" href="#"><span class="spin" aria-hidden="true"></span>${c('redirecting')}</a>`
    : `<a class="gbtn" href="#auth-google">${G}${c('google')}</a>`
  return `<div class="col" style="gap:0;width:100%;max-width:400px">
  <div class="row" style="gap:12px">${brandMark(40)}${c('product', 'span', 'style="font-size:15px;font-weight:600"')}</div>
  ${c('title', 'h1', 'class="t-large" style="margin:40px 0 0"')}
  ${c('lead', 'p', 'class="muted" style="margin:8px 0 0;font-size:16px;line-height:22px"')}
  ${note ? `<div style="margin-top:24px">${note}</div>` : ''}
  <div style="margin-top:24px">${btn}</div>
  ${c('help', 'p', 'class="t-foot muted" style="margin:16px 0 0"')}</div>`
}

// Browser chrome (context only, data-foundation): a URL bar on top in a tab; nothing in the installed app.
const urlBar = (h = 44) =>
  `<div class="chrome" data-foundation style="height:${h}px"><span class="url">${icon('lock', { size: 12 })}app.cheekycheese.tech</span></div>`
const statusBar = (standalone) =>
  `<div class="row" data-foundation style="height:${standalone ? 47 : 24}px;padding:0 24px;justify-content:space-between;align-items:flex-end;padding-bottom:4px;font-size:14px;font-weight:600;flex:none;box-sizing:border-box"><span>9:41</span><span class="row" style="gap:6px">${icon('wifi', { size: 14, stroke: 2.2 })}100%</span></div>`

function frameHtml(w, h, o) {
  const standalone = !!o.standalone
  const phone = w < 640
  const desk = w >= 1024
  const top = phone
    ? `${statusBar(standalone)}${standalone ? '' : urlBar()}`
    : desk
      ? standalone
        ? `<div class="chrome" data-foundation style="height:36px;justify-content:center">${c('product')}</div>`.replace(
            'data-copy="product"',
            'data-foundation',
          )
        : urlBar(44)
      : `${statusBar(false)}${standalone ? '' : urlBar()}`
  // Phone: the form starts at a fixed top offset (never vertically centred, so the error note never moves
  // the brand); tablet / desktop: one 400 px column in the middle of the width, the same top offset.
  const pad = phone ? '40px 24px 32px' : desk ? '96px 24px 48px' : '120px 24px 48px'
  return `<div class="device${phone || w < 1024 ? ' touch' : ''}" style="width:${w}px;height:${h}px;position:relative">${top}
  <main data-screen class="col" style="flex:1;min-height:0;align-items:center;padding:${pad}">${form(o)}</main>
  ${phone && standalone ? '<div class="homebar" style="width:134px"></div>' : ''}</div>`
}

const SIZES = [
  [320, 568],
  [375, 812],
  [768, 1024],
  [1024, 768],
  [1440, 900],
]
const wrap = (html, w) => page(`<style>${CSS}</style>${html}`, { width: w })
const VARIANTS = [
  ['default', {}],
  ['redirecting', { busy: true }],
  ['invited', { invited: true }],
  ['standalone', { standalone: true }],
  ...Object.keys(ERRORS).map((e) => [`error-${e.replace(/_/g, '-')}`, { err: e }]),
]
export function frames() {
  return VARIANTS.flatMap(([base, o]) =>
    SIZES.map(([w, h]) => ({
      name: `${base}-${w}`,
      base,
      width: w,
      height: h,
      html: wrap(frameHtml(w, h, o), w),
      forbid: [],
    })),
  )
}
