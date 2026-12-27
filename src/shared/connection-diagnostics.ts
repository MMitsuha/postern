// The renderer receives only timings and a position in the route. Host names,
// proxy settings, authentication prompts and raw transport errors stay out.
export type ConnectionStage = {
  phase: 'prepare' | 'http' | 'socks5' | 'connect' | 'verify' | 'authenticate' | 'forward' | 'terminal' | 'native'
  gateway?: number
} & (
  | { state: 'active'; startedAt: number }
  | { state: 'done' | 'failed' | 'cancelled'; durationMs: number }
)
