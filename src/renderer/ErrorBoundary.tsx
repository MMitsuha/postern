import { Component, type ErrorInfo, type ReactNode } from 'react'

type State = { error: Error | null; stack: string }
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null, stack: '' }
  static getDerivedStateFromError(error: Error): Partial<State> { return { error } }
  componentDidCatch(error: Error, info: ErrorInfo): void {
    const stack = `${error.stack ?? error.message}\n${info.componentStack ?? ''}`
    this.setState({ stack })
    window.postern?.logError(`renderer crash: ${stack}`)
    console.error(error, info)
  }
  render() {
    if (!this.state.error) return this.props.children
    return <div className="boot-screen crash-screen" role="alert">
      <span className="brand">Postern</span>
      <p>界面遇到意外错误。已打开的 SSH 连接可能仍然存在，重新加载会先断开它们。</p>
      <pre className="code-block crash-detail">{this.state.error.message}</pre>
      <div className="crash-actions">
        <button className="btn btn-secondary" onClick={() => void navigator.clipboard.writeText(`${this.state.error?.stack ?? ''}\n${this.state.stack}`).catch(() => {})}>复制错误详情</button>
        <button className="btn btn-primary" onClick={() => window.location.reload()}>重新加载界面</button>
      </div>
      <small>错误已写入本地日志。日志不包含密码或私钥。</small>
    </div>
  }
}
