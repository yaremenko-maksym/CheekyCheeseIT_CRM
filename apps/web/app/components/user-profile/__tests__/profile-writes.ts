/** Every write of the profile a button sends: one list for the offline and the double-press tests. */
import type { ResumeFacts, ResumeHeaderOverrides, ResumeLayoutOptions } from '@crm/shared'
import {
  useConfirmResume,
  useDeleteResume,
  useEditStagedField,
  useIngestResumeText,
  useRegenerateStagedField,
  useSaveResumeFacts,
  useSaveResumeHeader,
  useSaveResumeLayout,
  useSetResumeTemplate,
  useSubmitResume,
} from '@/hooks/use-senior-resume'
import {
  useArchiveUser,
  useChangePersonalEmail,
  useResendPersonalEmailInvite,
} from '@/hooks/use-user-profile'
import {
  useMarkContractReady,
  useResetContractToTemplate,
  useRevertContract,
  useSaveContractBody,
  useSaveContractCustomValues,
} from '../contract/useEmployeeContract'

/** A hook that gives the press of its button. */
type UsePress = () => () => void

export const PROFILE_WRITES: ReadonlyArray<readonly [string, UsePress]> = [
  ['the text of a contract', () => useSaveContractBody('u1').mutate.bind(null, 'Текст')],
  ['a contract that is ready', () => useMarkContractReady('u1').mutate.bind(null, undefined)],
  ['a contract back to a draft', () => useRevertContract('u1').mutate.bind(null, 'SIGNED')],
  [
    'a contract from its template',
    () => useResetContractToTemplate('u1').mutate.bind(null, undefined),
  ],
  [
    'the values of a contract',
    () => useSaveContractCustomValues('u1').mutate.bind(null, { a: 'b' }),
  ],
  ['the archive of a profile', () => useArchiveUser('u1').mutate.bind(null, undefined)],
  [
    'an invitation sent again',
    () => useResendPersonalEmailInvite('u1').mutate.bind(null, undefined),
  ],
  ['a personal email', () => useChangePersonalEmail('u1').mutate.bind(null, null)],
  [
    'the look of a resume',
    () => useSaveResumeLayout('u1').mutate.bind(null, {} as ResumeLayoutOptions),
  ],
  [
    'the header of a resume',
    () => useSaveResumeHeader('u1').mutate.bind(null, {} as ResumeHeaderOverrides),
  ],
  [
    'the facts of a resume',
    () => useSaveResumeFacts('u1').mutate.bind(null, { facts: {} as ResumeFacts }),
  ],
  ['a resume sent to the check', () => useSubmitResume('u1').mutate.bind(null, undefined)],
  [
    'a confirmed resume',
    () => useConfirmResume('u1').mutate.bind(null, { runId: 'r', version: 1 }),
  ],
  [
    'a text of a checked resume',
    () => useEditStagedField('u1').mutate.bind(null, { runId: 'r', path: 'p', text: 'x' }),
  ],
  [
    'a text written again',
    () => useRegenerateStagedField('u1').mutate.bind(null, { runId: 'r', path: 'p' }),
  ],
  ['the template of a resume', () => useSetResumeTemplate('u1').mutate.bind(null, 'classic')],
  ['the pasted text of a resume', () => useIngestResumeText('u1').mutate.bind(null, 'Текст')],
  ['a deleted resume', () => useDeleteResume('u1').mutate.bind(null, undefined)],
]
