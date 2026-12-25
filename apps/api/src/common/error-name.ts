/** What a log may say about a caught value: its message can quote row data, its name cannot. */
export function errorName(err: unknown): string {
  return err instanceof Error ? err.name : 'unknown'
}
