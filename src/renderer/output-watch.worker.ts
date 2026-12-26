// A fresh worker belongs to exactly one explicitly armed rule. Never return
// output, capture groups or error messages that could contain terminal text.
let expression: RegExp
let overlap = ''
let clipped = false

self.onmessage = ({ data }: MessageEvent<{ pattern: string } | { text: string }>) => {
  try {
    if ('pattern' in data) {
      expression = new RegExp(data.pattern, 'gmu')
      self.postMessage(expression.test('') ? 'invalid' : 'ready')
    } else {
      const text = overlap + data.text
      // One extra character keeps ^ and word boundaries anchored correctly
      // at the start of the 1024-character look-behind window.
      expression.lastIndex = clipped ? 1 : 0
      const matched = expression.test(text)
      clipped = text.length > 1025
      overlap = text.slice(-1025)
      self.postMessage(matched ? 'match' : 'miss')
    }
  } catch {
    self.postMessage('invalid')
  }
}

export {}
