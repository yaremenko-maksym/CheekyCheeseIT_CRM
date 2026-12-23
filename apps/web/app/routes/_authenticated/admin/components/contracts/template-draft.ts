import { diffLines } from 'diff'
import type { ContractTemplateRow, CustomVariable } from '@crm/shared'

/** What the admin has changed, and the published version the change was made from. */
export interface TemplateDraft {
  /** `null`: the role had no template yet. */
  base: ContractTemplateRow | null
  body: string
  variables: CustomVariable[]
}

export type TemplateContent = Pick<TemplateDraft, 'body' | 'variables'>

export function contentOf(template: ContractTemplateRow | null): TemplateContent {
  return { body: template?.bodyMarkdown ?? '', variables: template?.customVariables ?? [] }
}

const variableText = ({ key, label, defaultValue }: CustomVariable) =>
  JSON.stringify([key, label, defaultValue ?? ''])

export function sameContent(a: TemplateContent, b: TemplateContent): boolean {
  return a.body === b.body && variablesText(a) === variablesText(b)
}

const variablesText = ({ variables }: TemplateContent) => variables.map(variableText).join()

/** Lines added and removed, as the diff in the confirm draws them. */
export function countLines(was: string, now: string): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const part of diffLines(was.trim(), now.trim())) {
    if (part.added) added += part.count
    if (part.removed) removed += part.count
  }
  return { added, removed }
}

export interface VariableChange {
  key: string
  was: CustomVariable | undefined
  now: CustomVariable | undefined
}

export function changedVariables(was: CustomVariable[], now: CustomVariable[]): VariableChange[] {
  const keys = new Set([...was, ...now].map((variable) => variable.key))
  return [...keys]
    .map((key) => ({
      key,
      was: was.find((variable) => variable.key === key),
      now: now.find((variable) => variable.key === key),
    }))
    .filter((change) => {
      if (!change.was || !change.now) return true
      return variableText(change.was) !== variableText(change.now)
    })
}
