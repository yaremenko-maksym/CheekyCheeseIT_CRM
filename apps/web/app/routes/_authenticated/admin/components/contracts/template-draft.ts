import type { ContractTemplateRow, CustomVariable } from '@crm/shared'

/** What an admin edits and a publish sends. */
export interface TemplateContent {
  body: string
  variables: CustomVariable[]
}

export function contentOf(template: ContractTemplateRow | null): TemplateContent {
  return { body: template?.bodyMarkdown ?? '', variables: template?.customVariables ?? [] }
}

const variableText = ({ key, label, defaultValue }: CustomVariable) =>
  JSON.stringify([key, label, defaultValue ?? ''])

export function sameContent(a: TemplateContent, b: TemplateContent): boolean {
  return a.body === b.body && variablesText(a) === variablesText(b)
}

const variablesText = ({ variables }: TemplateContent) => variables.map(variableText).join()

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
