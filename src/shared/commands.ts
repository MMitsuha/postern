// Read only echoed shell lines. Never reconstruct commands from keystrokes.
export function safeCommand(value: string) {
  return value.length <= 1024 && /^[\p{L}./~][^\p{Cc}]*$/u.test(value)
    && !/(?:pass(?:word|wd|phrase)?|token|secret|authorization|api[_-]?key|private[_-]?key|credential|bearer|cookie|sshpass|login|otp|--?p\s|:\/\/[^/\s]+@|[^\s=]+=[^\s]|[a-z0-9_+/=-]{32,})/i.test(value)
}

export function echoedCommand(line: string) {
  const command = /^(?:.{0,160}?[$#%❯➜]|PS [^>]+>) (.+)$/u.exec(line)?.[1] ?? ''
  return safeCommand(command) ? command : ''
}

export function suggestions(text: string, history: string[], snippets: string[], search = false) {
  const query = text.toLowerCase()
  return [...new Set([...history, ...snippets.filter(s => s && !/\p{Cc}/u.test(s))])]
    .filter(s => search ? s.toLowerCase().includes(query) : !!text && s.startsWith(text) && s !== text)
    .slice(0, search ? 80 : 6)
}
