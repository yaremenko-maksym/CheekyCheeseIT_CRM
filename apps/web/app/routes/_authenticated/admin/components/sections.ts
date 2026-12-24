import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Building2, FileText, LogIn, type LucideIcon, Plug, Rss, ScrollText } from 'lucide-react'

export interface AdminSection {
  value: 'contracts' | 'company' | 'tos' | 'login-as' | 'integrations' | 'sources'
  group: 'documents' | 'settings'
  label: MessageDescriptor
  /** The full name, where the label is short for it. */
  name?: MessageDescriptor
  /** What is inside; the phone list only. */
  hint: MessageDescriptor
  icon: LucideIcon
  /** The page draws its own h2. */
  namesItself?: boolean
}

export const ADMIN_SECTIONS: AdminSection[] = [
  {
    value: 'contracts',
    group: 'documents',
    label: msg`Контракти`,
    hint: msg`Шаблони договорів за ролями`,
    icon: FileText,
    namesItself: true,
  },
  {
    value: 'company',
    group: 'settings',
    label: msg`Реквізити компанії`,
    hint: msg`Назва, адреса й дані для контрактів`,
    icon: Building2,
    namesItself: true,
  },
  {
    value: 'tos',
    group: 'documents',
    label: msg`Умови використання`,
    hint: msg`Версії та публікація`,
    icon: ScrollText,
    namesItself: true,
  },
  {
    value: 'login-as',
    group: 'settings',
    label: msg`Увійти як`,
    hint: msg`Перегляд CRM очима користувача`,
    icon: LogIn,
  },
  {
    value: 'integrations',
    group: 'settings',
    label: msg`Інтеграції`,
    hint: msg`Підключені сервіси`,
    icon: Plug,
    namesItself: true,
  },
  {
    value: 'sources',
    group: 'settings',
    label: msg`Джерела`,
    name: msg`Джерела вакансій`,
    hint: msg`Джерела вакансій`,
    icon: Rss,
  },
]
