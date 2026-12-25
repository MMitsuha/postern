// Included only on the read-only overview and history pages.
const status = document.querySelector('[data-live-status]')
let region = document.querySelector('[data-live-revision]')
let source
let head
let refreshing = false
let retryTimer
let retryDelay = 1000

function setStatus(text, state) {
  if (!status) return
  status.textContent = text
  if (state) status.dataset.liveState = state
  else delete status.dataset.liveState
}

async function refresh(force = false) {
  if (!region || refreshing || (!force && Number(region.dataset.liveRevision) === head)) return
  refreshing = true
  const requested = head
  try {
    const response = await fetch(location.href, { cache: 'no-store', redirect: 'error' })
    if (!response.ok) throw new Error()
    const page = new DOMParser().parseFromString(await response.text(), 'text/html')
    const next = page.querySelector('[data-live-revision]')
    if (!next) { location.reload(); return }
    region.replaceWith(next)
    region = next
    if (source?.readyState === EventSource.OPEN) setStatus('已开启实时更新', 'connected')
  } catch {
    setStatus('实时更新暂时失败，正在重试', 'error')
  } finally {
    refreshing = false
    // A notification may arrive while the page is being fetched. The next
    // heartbeat also retries a failed refresh without a tight retry loop.
    if (source && head !== requested) void refresh()
  }
}

function connect() {
  if (source || !region || !window.EventSource) return
  clearTimeout(retryTimer)
  retryTimer = undefined
  source = new EventSource('?events=1')
  source.onopen = () => {
    retryDelay = 1000
    setStatus('已开启实时更新', 'connected')
  }
  source.onmessage = event => {
    let data
    try { data = JSON.parse(event.data) } catch { return }
    if (!data || typeof data !== 'object') return
    if (data.revoked) { disconnect(); location.reload(); return }
    if (Number.isSafeInteger(data.revision) && data.revision >= 0) {
      head = data.revision
      void refresh()
    }
  }
  source.onerror = () => {
    setStatus('实时连接中断，正在重连', 'reconnecting')
    if (source?.readyState === EventSource.CLOSED) {
      // Some proxy errors stop native EventSource retries. Re-check the page
      // session too, in case it expired while this browser was offline.
      disconnect()
      void refresh(true)
      retryTimer = setTimeout(connect, retryDelay)
      retryDelay = Math.min(retryDelay * 2, 30_000)
    }
  }
}

function disconnect() {
  clearTimeout(retryTimer)
  retryTimer = undefined
  source?.close()
  source = undefined
}

window.addEventListener('pagehide', disconnect)
window.addEventListener('pageshow', connect)
connect()
