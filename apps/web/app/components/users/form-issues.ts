import { createContext, useContext } from 'react'
import type { MessageDescriptor } from '@lingui/core'

/** What blocks a form, by field name; a field without a problem has no key. */
export type FormIssues = Record<string, string | undefined>

/** The issues a pressed «Далі» or «Зберегти» found. They follow every change until they are fixed. */
export const FormIssuesContext = createContext<FormIssues>({})

export function useFieldIssue(name: string | undefined): string | undefined {
  const issues = useContext(FormIssuesContext)
  // Stryker disable next-line ConditionalExpression: equivalent, no issue is stored under `undefined`; it narrows the type
  return name === undefined ? undefined : issues[name]
}

/** What the person typed where the server now has something else, by field name. */
export type FieldNotes = Record<string, readonly (string | MessageDescriptor)[]>

export const FieldNotesContext = createContext<FieldNotes>({})
