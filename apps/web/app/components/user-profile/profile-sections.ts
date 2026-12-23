import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import {
  Bell,
  FileText,
  FileUser,
  FolderKanban,
  Landmark,
  MessagesSquare,
  FilePenLine,
  User,
  UsersRound,
  Wallet,
  type LucideIcon,
} from 'lucide-react'
import type { Role, TabKey } from '@crm/shared'

/** `audit` is a key of the schema that no viewer is ever given. */
export type ProfileSection = Exclude<TabKey, 'audit'>

/** The parts of a profile. The API decides which of them a viewer gets; see `visibleSections`. */
export const PROFILE_SECTIONS: Record<
  ProfileSection,
  { label: MessageDescriptor; icon: LucideIcon }
> = {
  overview: { label: msg`Огляд`, icon: User },
  finance: { label: msg`Фінанси`, icon: Wallet },
  projects: { label: msg`Проєкти`, icon: FolderKanban },
  team: { label: msg`Команда`, icon: UsersRound },
  interviews: { label: msg`Співбесіди`, icon: MessagesSquare },
  requisites: { label: msg`Реквізити`, icon: Landmark },
  documents: { label: msg`Документи`, icon: FileText },
  contract: { label: msg`Контракт`, icon: FilePenLine },
  resume: { label: msg`Резюме`, icon: FileUser },
  notifications: { label: msg`Сповіщення`, icon: Bell },
}
const ONE_PROJECT = msg`Проєкт`

/** A JUNIOR has a single project, not a list of them. */
export const sectionLabel = (section: ProfileSection, target: Role): MessageDescriptor =>
  section === 'projects' && target === 'JUNIOR' ? ONE_PROJECT : PROFILE_SECTIONS[section].label

const OWN_SECTIONS: readonly ProfileSection[] = ['overview', 'requisites', 'contract', 'resume']

/**
 * What of the API's `permissions.tabs` the page offers. The notification settings are always those
 * of the signed-in person, so they stand on the own profile whatever the API lists and never on
 * someone else's. A MANAGER has no contract, whoever looks.
 */
export function visibleSections(
  tabs: readonly TabKey[],
  self: boolean,
  target: Role,
): ProfileSection[] {
  const known = tabs.filter((one) => one !== 'audit')
  const offered: ProfileSection[] = self
    ? [...known.filter((one) => OWN_SECTIONS.includes(one)), 'notifications']
    : known.filter((one) => one !== 'notifications')
  return target === 'MANAGER' ? offered.filter((one) => one !== 'contract') : offered
}
