import { useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { ContractTargetRole, ContractTemplateRow } from '@crm/shared'
import { api } from '@/lib/axios'
import { useVersionedPublish, type VersionedPublish } from '../publish/use-versioned-publish'
import { contentOf, sameContent, type TemplateContent } from './template-draft'

/** The template of one role; the next people of the role sign what is published here. */
export function useTemplatePublish(role: ContractTargetRole): TemplatePublish {
  const { t } = useLingui()
  return useVersionedPublish<ContractTemplateRow, TemplateContent>({
    queryKey: ['contract-template', role],
    mutationKey: ['publish-contract-template'],
    read: async () => {
      const res = await api.get<ContractTemplateRow | null>(`/contracts/templates/current/${role}`)
      return res.data || null
    },
    send: async (content) => {
      const res = await api.post<ContractTemplateRow>('/contracts/templates', {
        targetRole: role,
        bodyMarkdown: content.body,
        customVariables: content.variables,
      })
      return res.data
    },
    contentOf,
    same: sameContent,
    outdated: [['contract-templates-all']],
    announce: () => toast.success(t`Шаблон опубліковано`),
    words: {
      blank: t`Шаблон порожній, тож його не надіслано`,
      unread: t`Не вдалося перевірити поточну версію, тож шаблон не надіслано`,
      failed: t`Не вдалося опублікувати шаблон`,
    },
  })
}

export type TemplatePublish = VersionedPublish<ContractTemplateRow, TemplateContent>
