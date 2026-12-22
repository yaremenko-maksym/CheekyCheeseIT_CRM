import { createContext, useContext } from 'react'

/** What blocks a form, by field name; a field without a problem has no key. */
export type FormIssues = Record<string, string | undefined>

/** The issues a pressed «Далі» or «Зберегти» found. They follow every change until they are fixed. */
export const FormIssuesContext = createContext<FormIssues>({})

export function useFieldIssue(name: string | undefined): string | undefined {
  const issues = useContext(FormIssuesContext)
  // Stryker disable next-line ConditionalExpression: equivalent, no issue is stored under `undefined`; it narrows the type
  return name === undefined ? undefined : issues[name]
}
