export function normalizeSnippet(command: string): string {
  return command.replace(/[\r\n]+$/, '')
}

export function requiresMultilineConfirmation(command: string): boolean {
  return /[\r\n]/.test(normalizeSnippet(command))
}

export type SnippetVariable = { name: string; defaultValue: string }

// Termius-style placeholders: {{name}} or {{name:default value}}.
const placeholder = () => /\{\{\s*([a-zA-Z0-9_.-]+)(?::([^}]*))?\s*\}\}/g

export function extractSnippetVariables(command: string): SnippetVariable[] {
  const seen = new Map<string, SnippetVariable>()
  for (const match of command.matchAll(placeholder())) {
    const name = match[1]
    if (!seen.has(name)) seen.set(name, { name, defaultValue: (match[2] ?? '').trim() })
  }
  return [...seen.values()]
}

export function hasSnippetVariables(command: string): boolean {
  return placeholder().test(command)
}

export function renderSnippetTemplate(command: string, values: Record<string, string>): string {
  const defaults = new Map(extractSnippetVariables(command).map(item => [item.name, item.defaultValue]))
  return command.replace(placeholder(), (_match, name: string) => {
    const value = values[name]
    return value !== undefined && value !== '' ? value : defaults.get(name) ?? ''
  })
}
