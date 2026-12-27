import type { ConnectionStage } from '../src/shared/connection-diagnostics'

export class ConnectionTrace {
  private stages: ConnectionStage[] = []
  private started = 0
  private finished = false

  constructor(private publish: (stages: ConnectionStage[]) => void) {}

  begin(phase: ConnectionStage['phase'], gateway?: number) {
    if (this.finished) return
    const now = performance.now()
    this.complete('done', now)
    this.started = now
    this.stages.push({ phase, gateway, state: 'active', startedAt: Date.now() })
    this.publish(this.stages.slice())
  }

  finish(state: Exclude<ConnectionStage['state'], 'active'>) {
    if (this.finished) return
    this.finished = true
    this.complete(state, performance.now())
    this.publish(this.stages)
    this.stages = []
  }

  private complete(state: Exclude<ConnectionStage['state'], 'active'>, now: number) {
    const stage = this.stages.at(-1)
    // A wall clock is needed only for a live counter across processes.
    if (stage?.state === 'active') this.stages[this.stages.length - 1] = {
      phase: stage.phase, gateway: stage.gateway, state, durationMs: Math.round(now - this.started)
    }
  }
}
