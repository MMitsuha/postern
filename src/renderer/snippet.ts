export function normalizeSnippet(command: string): string {
  return command.replace(/[\r\n]+$/, '')
}

export function requiresMultilineConfirmation(command: string): boolean {
  return /[\r\n]/.test(normalizeSnippet(command))
}
