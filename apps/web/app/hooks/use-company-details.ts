import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  companyDetailsResponseSchema,
  type CompanyDetailsResponse,
  type UpdateCompanyDetailsDto,
} from '@crm/shared'
import { api } from '@/lib/axios'

export const companyDetailsQueryKey = ['company-details'] as const

/** Company details printed in contracts. ADMIN only. */
export function useCompanyDetails() {
  return useQuery<CompanyDetailsResponse>({
    queryKey: companyDetailsQueryKey,
    queryFn: async () => {
      const { data } = await api.get<unknown>('/company-details')
      return companyDetailsResponseSchema.parse(data)
    },
    // The template editor opens the edit page in a new tab: show the saved values on return.
    refetchOnWindowFocus: 'always',
  })
}

export function useSaveCompanyDetails() {
  const queryClient = useQueryClient()
  return useMutation<CompanyDetailsResponse, unknown, UpdateCompanyDetailsDto>({
    mutationFn: async (dto) => {
      const { data } = await api.put<unknown>('/company-details', dto)
      return companyDetailsResponseSchema.parse(data)
    },
    onSuccess: async (saved) => {
      // A GET that started before the save must not overwrite the saved values.
      await queryClient.cancelQueries({ queryKey: companyDetailsQueryKey })
      queryClient.setQueryData(companyDetailsQueryKey, saved)
      void queryClient.invalidateQueries({ queryKey: ['contract-variables'] })
    },
  })
}
