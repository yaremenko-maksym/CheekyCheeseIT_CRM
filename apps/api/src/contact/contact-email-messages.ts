import type { MessageDescriptor } from '@lingui/core'

/** The contact-form letter to the ADMIN users, rendered in the recipient's locale. `uk` is the source. */
export const CONTACT_EMAIL_MESSAGES = {
  subject: /* i18n */ {
    id: 'email.contact.subject',
    message: 'Заявка з сайту — {name}',
  },
  subjectWithCompany: /* i18n */ {
    id: 'email.contact.subject.with-company',
    message: 'Заявка з сайту — {name}, {company}',
  },
  nameLabel: /* i18n */ {
    id: 'email.contact.label.name',
    message: 'Ім’я',
  },
  companyLabel: /* i18n */ {
    id: 'email.contact.label.company',
    message: 'Компанія',
  },
  messageLabel: /* i18n */ {
    id: 'email.contact.label.message',
    message: 'Повідомлення',
  },
} satisfies Record<string, MessageDescriptor>
