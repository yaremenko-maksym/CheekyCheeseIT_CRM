import { CSS, icon } from '../../../_foundation/assets/src/base.mjs'

export const widths = [320, 375, 768, 1024, 1440]
export const themes = ['dark', 'light']
export const states = [
  'valid',
  'pending',
  'loading',
  'unavailable',
  'network',
  'share-copied',
  'share-error',
  'service-error',
]
export const strings = {
  title: ['Перевірка рахунку', 'Invoice verification'],
  brand: ['CheekyCheeseIT', 'CheekyCheeseIT'],
  status: ['Підписано повністю', 'Fully signed'],
  statusPending: ['Очікує підпису контрагента', 'Awaiting the counterparty’s signature'],
  amount: ['Сума', 'Amount'],
  details: ['Деталі рахунку', 'Invoice details'],
  type: ['Тип', 'Type'],
  act: ['Акт виконаних робіт (дохід сеньйора)', 'Work completion act (senior income)'],
  salary: ['Виплата зарплати', 'Salary payout'],
  id: ['ID транзакції', 'Transaction ID'],
  signatures: ['Підписи ({count} з 2)', 'Signatures ({count} of 2)'],
  party: ['Сторона', 'Party'],
  signer: ['Підписант', 'Signer'],
  signed: ['Дата підпису', 'Signed on'],
  hash: ['Хеш PDF', 'PDF hash'],
  company: ['Компанія', 'Company'],
  counterparty: ['Контрагент', 'Counterparty'],
  checked: ['Перевірено системою CheekyCheeseIT CRM', 'Verified by CheekyCheeseIT CRM'],
  // Owner 2026-12-05: while a signature is still awaited the footer reads this line (+ the time stamp), `pending-*`.
  checkedPending: ['Дані з CheekyCheeseIT CRM', 'Data from CheekyCheeseIT CRM'],
  share: ['Поділитися', 'Share'],
  print: ['Друк', 'Print'],
  loading: ['Перевіряємо рахунок', 'Verifying invoice'],
  unavailable: ['Рахунок недоступний', 'Invoice unavailable'],
  unavailableHelp: [
    'Перевірте посилання або QR-код. За потреби попросіть відправника надіслати актуальне посилання.',
    'Check the link or QR code. If needed, ask the sender for a current link.',
  ],
  network: ['Немає з’єднання', 'No connection'],
  networkHelp: [
    'Перевірте інтернет-з’єднання та спробуйте ще раз.',
    'Check your internet connection and try again.',
  ],
  serviceError: [
    'Сервіс перевірки тимчасово недоступний',
    'The verification service is temporarily unavailable',
  ],
  serviceHelp: ['Спробуйте ще раз пізніше.', 'Try again later.'],
  retry: ['Повторити', 'Try again'],
  copied: ['Посилання скопійовано', 'Link copied'],
  shareError: [
    'Не вдалося поділитися. Скопіюйте посилання з адресного рядка.',
    'Could not share. Copy the link from the address bar.',
  ],
}

// Only fields projected by the public verification route. One company and one counterparty.
export const invoice = {
  amount: 2480,
  currency: 'USD',
  transactionId: '00000000-0000-4000-8000-000000000104',
  signatures: [
    {
      role: 'company',
      name: ['CheekyCheeseIT', 'CheekyCheeseIT'],
      date: '2026-11-27T08:24:00Z',
      hash: 'f1a0c2b3',
    },
    {
      role: 'counterparty',
      name: ['Марта Левчеська', 'Marta Levcheska'],
      date: '2026-11-27T10:08:00Z',
      hash: 'a9f12c0d',
    },
  ],
  checked: '2026-11-30T09:42:00Z',
}

export const extraCss = `
/* Light aliases reuse the existing globals.css root palette. Dark comes from foundation base. */
:root{--focus:var(--primary);--mark:var(--primary);--state-ink:var(--positive)}
:root.light{
  --bg:oklch(0.98 0 0);--card:oklch(1 0 0);--fg:oklch(0.12 0 0);--muted-fg:oklch(0.5 0 0);
  --surface:oklch(0.95 0.008 85);--secondary:oklch(0.94 0 0);--border:oklch(0.9 0 0);
  --separator:var(--border);--primary:oklch(0.8 0.183 85.3);--primary-fg:oklch(0.09 0 0);
  --destructive:oklch(0.58 0.245 27.3);--focus:var(--fg);--mark:var(--fg);--state-ink:var(--fg);
}
.frame-grid{width:min(100% - 32px,800px);margin-inline:auto}
.public-top{border-bottom:1px solid var(--separator);background:var(--card)}
.top-inner{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;min-height:56px}
.top-title{grid-column:2;text-align:center}
.brand-mark{color:var(--mark);width:28px;height:28px}
.brand-name{display:none}
.top-brand{display:flex;align-items:center;gap:8px}
.top-spacer{width:28px}
main{padding-block:24px 32px}
.actions{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px;margin-bottom:16px}
.actions .btn,.notice .btn{min-height:44px;white-space:normal;padding:8px 10px}
.btn:focus-visible{outline:2px solid var(--focus);outline-offset:3px}
.action-placeholder{visibility:hidden}
.document{background:var(--card);border:1px solid var(--border);border-radius:var(--r-lg)}
.summary,.section,.verified{padding:16px}
.summary{display:grid;gap:12px;min-height:108px;align-content:center}
.status-chip{display:inline-flex;align-items:center;gap:6px;justify-self:start;border-radius:999px;padding:4px 8px;background:var(--surface)}
.status-chip svg{color:var(--state-ink)}
.status-chip .wait svg{color:var(--muted-fg)}
.amount-line{display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-height:34px}
.money{white-space:nowrap;text-align:end}
.section,.verified{border-top:1px solid var(--separator)}
.section>h2{margin-bottom:8px}
.detail-row,.sig-cell{display:grid;grid-template-columns:100px minmax(0,1fr);gap:12px}
.detail-row{padding-block:8px;min-height:38px}
.detail-row+.detail-row,.signature+.signature{border-top:1px solid var(--separator)}
.key{color:var(--muted-fg)}
dd,.sig-value{min-width:0;overflow-wrap:anywhere}
.signature-head{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.signature{display:grid;gap:6px;padding-block:12px}
.sig-cell{align-items:baseline}
.sig-cell time{font-variant-numeric:tabular-nums;font-size:13px}
code{font-family:ui-monospace,monospace;font-size:12px;overflow-wrap:anywhere}
.verified{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 16px;color:var(--muted-fg);min-height:52px}
.notice{display:grid;grid-template-columns:20px minmax(0,1fr);gap:12px;padding:16px}
.notice p{margin-top:4px}
.notice .btn{margin-top:12px}
.notice>svg{margin-top:1px}
.sk{display:block;width:var(--sk-width,100%);max-width:100%;height:var(--sk-height,12px);margin-block:3px}
.light .sk{background:var(--secondary)}
/* Reserve the rendered reference's line boxes with neutral placeholders. */
.loading .section>h2{display:flex;align-items:center;min-height:22px}
.loading .signature{min-height:123px}
.loading .signature+.signature{min-height:124px}
.loading .detail-row:last-child{min-height:59px}
@media(max-width:351px){
  .loading .detail-row:first-child{min-height:76px}
  .loading .signature{min-height:143px}
  .loading .signature+.signature{min-height:144px}
  .loading .verified{min-height:89px;align-content:start}
}
.surface-toast{position:fixed;left:auto;right:max(16px,calc((100vw - 800px)/2));bottom:max(16px,env(safe-area-inset-bottom));width:min(100vw - 32px,368px);background:var(--card);border:1px solid var(--border);box-shadow:none}
.surface-toast svg{color:var(--state-ink)}
@media(min-width:640px){
  .frame-grid{width:min(100% - 64px,800px)}
  .top-inner{min-height:64px}
  .top-title{text-align:end;grid-column:3}
  .top-spacer{display:none}
  .brand-name{display:inline}
  main{padding-block:32px}
  .actions{grid-template-columns:156px 120px;justify-content:end}
  .summary,.section,.verified,.notice{padding-inline:24px}
  .summary{padding-block:24px}
  .detail-row{grid-template-columns:148px minmax(0,1fr)}
  .signature,.signature-head{display:grid;grid-template-columns:112px minmax(0,1fr) 156px 100px;gap:12px}
  .signature-head{position:static;width:auto;height:auto;overflow:visible;clip-path:none;white-space:normal;padding-block:8px;border-bottom:1px solid var(--separator)}
  .loading .signature{min-height:45px}
  .loading .signature+.signature{min-height:46px}
  .loading .detail-row:last-child{min-height:38px}
  .loading .signature-head{min-height:35px;align-items:center}
  .sig-cell{display:block}
  .sig-cell>.key{display:none}
}
@page{size:A4;margin:16mm}
:root.paper,.paper body{background:var(--card);color:var(--fg)}
.paper body{padding:16mm}
.paper .frame-grid{width:100%}
.paper .public-top{border:0}
.paper main{padding-block:16px 0}
.paper .document{border:0;border-radius:0}
.paper .summary,.paper .section,.paper .verified{padding-inline:0}
.paper .verified,.paper .section{break-before:auto}
.paper .signature,.paper .summary,.paper .detail-row{break-inside:avoid}
.paper .status-chip{background:none;padding-inline:0}
.paper .actions,.paper .surface-toast{display:none}
@media print{.paper body{padding:0}}
`

const checkedDate = (value, lang) => {
  const formatter = new Intl.DateTimeFormat(lang === 'uk' ? 'uk-UA' : 'en-GB', {
    timeZone: 'Europe/Kyiv',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
  return formatter.format(new Date(value))
}

const sk = (width, height = 12) =>
  `<span class="sk" aria-hidden="true" style="--sk-width:${width}px;--sk-height:${height}px"></span>`

export function mockup({
  width,
  lang = 'uk',
  theme = 'dark',
  state = 'valid',
  paper = false,
  salary = false,
}) {
  const index = lang === 'uk' ? 0 : 1
  const t = (key) =>
    `<span data-copy="${key}">${strings[key][index].replace('{count}', sigs.length)}</span>`
  const loading = state === 'loading'
  // Owner 2026-12-05: a company-signed invoice still awaiting the counterparty (needs an API change, see spec).
  const pending = state === 'pending'
  const sigs = pending ? invoice.signatures.slice(0, 1) : invoice.signatures
  const success = ['valid', 'pending', 'share-copied', 'share-error'].includes(state)
  const variant = paper ? ' paper' : ''
  const name = `${paper ? 'print-a4' : salary ? 'valid-salary' : state}-${theme}-${lang}-${width}`
  const button = (key, glyph, kind) =>
    `<button type="button" class="btn ${kind}">${icon(glyph, { size: 16 })}${t(key)}</button>`
  const mark = `<svg class="brand-mark" viewBox="0 0 512 512" aria-hidden="true"><path fill="currentColor" d="M112 112 422 215A18 18 0 0 1 432 233V402A18 18 0 0 1 414 416H110A18 18 0 0 1 96 398V124A18 18 0 0 1 112 112Z"/><g fill="var(--card)"><circle cx="190" cy="216" r="25"/><circle cx="244" cy="274" r="34"/><circle cx="190" cy="332" r="25"/><rect x="302" y="258" width="84" height="32" rx="13"/></g></svg>`
  const amount = new Intl.NumberFormat(lang === 'uk' ? 'uk-UA' : 'en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(invoice.amount)
  const detail = (key, value, placeholder) =>
    `<div class="detail-row"><dt class="key">${loading ? sk(66) : t(key)}</dt><dd>${loading ? placeholder : value}</dd></div>`
  const signCell = (key, value, placeholder) =>
    `<div class="sig-cell" role="cell"><span class="key t-foot" aria-hidden="true">${loading ? sk(64) : t(key)}</span><span class="sig-value">${loading ? placeholder : value}</span></div>`
  const records = sigs
    .map(
      ({ role, name, date, hash }) =>
        `<div class="signature" role="row">${signCell('party', t(role), sk(76))}${signCell('signer', `<span data-fixture>${name[index]}</span>`, sk(132))}${signCell('signed', `<time data-fixture datetime="${date}">${checkedDate(date, lang)}</time>`, sk(118))}${signCell('hash', `<code data-fixture>${hash}</code>`, sk(58))}</div>`,
    )
    .join('')
  const document = `<article class="document${loading ? ' loading' : ''}" ${loading ? 'aria-hidden="true"' : ''}>
    <div class="summary">
      <div class="status-chip t-foot">${loading ? sk(136) : pending ? `<span class="wait" style="display:grid">${icon('clock', { size: 16 })}</span>` + t('statusPending') : icon('circle-check', { size: 16 }) + t('status')}</div>
      <div class="amount-line"><span class="t-sub key">${loading ? sk(44) : t('amount')}</span><strong class="t-large num money">${loading ? sk(156, 24) : `<span data-fixture>${amount} ${invoice.currency}</span>`}</strong></div>
    </div>
    <section class="section"><h2 class="t-head">${loading ? sk(126, 16) : t('details')}</h2>
      <dl class="t-sub">${detail('type', t(salary ? 'salary' : 'act'), sk(272, width < 640 ? 34 : 12))}${detail('id', `<code data-fixture>${invoice.transactionId}</code>`, sk(262, width < 640 ? 28 : 12))}</dl>
    </section>
    <section class="section"><h2 class="t-head" id="signatures">${loading ? sk(122, 16) : t('signatures')}</h2>
      <div class="t-sub" role="table" aria-labelledby="signatures"><div class="signature-head key t-foot" role="row">${['party', 'signer', 'signed', 'hash'].map((key) => `<span role="columnheader">${loading ? sk(62) : t(key)}</span>`).join('')}</div>${records}</div>
    </section>
    <footer class="verified t-foot">${loading ? sk(210) + sk(126) : t(pending ? 'checkedPending' : 'checked') + `<time data-fixture datetime="${invoice.checked}">${checkedDate(invoice.checked, lang)}</time>`}</footer>
  </article>`
  const errorKey = state === 'service-error' ? 'serviceError' : state
  const notice = (key, help, glyph) => `<section class="notice document" role="status">
    ${icon(glyph)}<div><h2 class="t-title">${t(key)}</h2><p class="t-sub key">${t(help)}</p>
    ${state === 'unavailable' ? '' : button('retry', 'rotate-cw', 'primary')}</div></section>`
  const toc = state === 'share-copied' || state === 'share-error'
  return {
    name,
    width,
    lang,
    theme,
    state,
    paper,
    salary,
    html: `<!doctype html>
  <html lang="${lang}" class="${theme}${variant}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${strings.title[index]}</title><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,400..700&amp;display=swap"><style>${CSS}${extraCss}</style></head>
  <body><header class="public-top"><div class="frame-grid top-inner"><div class="top-brand">${mark}<strong class="brand-name t-sub">${t('brand')}</strong></div><h1 class="top-title t-head">${t('title')}</h1><span class="top-spacer"></span></div></header>
    ${loading ? `<div class="sr" role="status">${t('loading')}</div>` : ''}
  <main class="frame-grid" ${loading ? 'aria-busy="true"' : ''}>
    <div class="actions ${success ? '' : 'action-placeholder'}" ${success ? '' : 'aria-hidden="true" inert'}>${button('share', 'share-2', 'primary')}${button('print', 'printer', 'secondary')}</div>
    ${success || loading ? document : notice(errorKey, state === 'service-error' ? 'serviceHelp' : `${state}Help`, state === 'unavailable' ? 'file-x' : state === 'network' ? 'wifi-off' : 'circle-alert')}
    ${toc ? `<div class="toast surface-toast" role="status">${icon(state === 'share-copied' ? 'circle-check' : 'circle-alert', { size: 18 })}${t(state === 'share-copied' ? 'copied' : 'shareError')}</div>` : ''}
  </main></body></html>`,
  }
}
