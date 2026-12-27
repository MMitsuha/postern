import { useEffect, useRef, useState } from 'react'
import type { RemoteFile } from '../../shared/api'
import { trashFolder, type RemoteTrashItem, type TrashReview } from '../../shared/remote-trash'
import { api, errorMessage } from '../api'
import { Button, formatBytes, Modal } from '../components/ui'
import { usePresent } from '../motion'
import './remote-trash.css'

type Props = {
  sessionId: string; directory: string; items?: RemoteFile[]
  onClose: () => void; onChanged: () => void
}

export function RemoteTrashDialog(props: Props) {
  return <TrashDialog key={JSON.stringify([props.sessionId, props.directory, props.items])} {...props} />
}

function TrashDialog({ sessionId, directory, items, onClose, onChanged }: Props) {
  const present = usePresent()
  const live = useRef(false)
  const [selection] = useState(items)
  const [review, setReview] = useState<TrashReview>()
  const [pages, setPages] = useState<string[]>([])
  const before = pages.at(-1)
  const [restore, setRestore] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    if (!present) return
    let current = true
    live.current = true
    void api.listRemoteTrash(sessionId, directory, selection, before).then(result => {
      if (current && live.current) setReview(result)
    }).catch(e => { if (current && live.current) setError(errorMessage(e)) })
    return () => { current = live.current = false }
  }, [sessionId, directory, selection, before, reload, present])

  useEffect(() => api.onLock(state => {
    if (state.locked) {
      live.current = false
      setReview(undefined)
      onClose()
    }
  }), [onClose])

  function refresh(nextPage?: string[]) {
    if (nextPage) { setPages(nextPage); setNotice('') }
    setReview(undefined)
    setRestore(undefined)
    setError('')
    setReload(value => value + 1)
  }

  async function confirm(item?: RemoteTrashItem) {
    if (!review || !live.current || busy) return
    setBusy(true)
    setNotice('')
    try {
      if (item) await api.restoreRemoteTrash(sessionId, directory, review.reviewId, item.id)
      else await api.moveToRemoteTrash(sessionId, directory, review.reviewId)
      if (!live.current) return
      if (!item) onClose()
      else {
        setNotice('已恢复“' + item.name + '”。')
        refresh()
      }
    } catch (e) {
      if (!live.current) return
      setError(errorMessage(e))
      setReview(undefined)
      setRestore(undefined)
    } finally {
      if (live.current) {
        setBusy(false)
        // A failed move can still leave an earlier item in the trash.
        onChanged()
      }
    }
  }

  return <Modal title={selection ? '移到远程回收站？' : '远程回收站'} subtitle={directory} onClose={() => { if (!busy) onClose() }}>
    <div className="form-body remote-trash">
      <p className="field-hint">{selection
        ? '所选项目将移到当前目录下的 ' + trashFolder + '，仍占用远程空间。可从“目录工具”恢复。'
        : '恢复到当前目录，遇到同名项目会停止。'}</p>
      {selection && <ul aria-label="待移入项目">
        {selection.map(file => <li key={file.name}>
          <strong>{file.name}</strong><span>{file.isDirectory ? '文件夹及全部内容' : formatBytes(file.size)}</span>
        </li>)}
      </ul>}
      {error && <p role="alert" className="form-error">{error}</p>}
      {notice && <p role="status" className="field-hint">{notice}</p>}
      {!review && !error && <p role="status" className="field-hint">{selection ? '正在检查目录和所选项目…' : '正在读取回收站…'}</p>}
      {!selection && review && <>
        {review.skipped > 0 && <p className="field-hint">已跳过 {review.skipped} 个链接或无法识别的项目。</p>}
        {review.entries.length === 0 ? <p className="field-hint">暂无可恢复的项目。</p> :
          <ul aria-label="可恢复项目">{review.entries.map(item => <li key={item.id}>
            <div>
              <strong>{item.name}</strong>
              <span>{item.isDirectory ? '文件夹' : formatBytes(item.size)} · {new Date(item.movedAt).toLocaleString('zh-CN')}</span>
            </div>
            {restore === item.id ? <>
              <Button disabled={busy} onClick={() => setRestore(undefined)}>取消</Button>
              <Button variant="primary" busy={busy} onClick={() => void confirm(item)}>确认恢复</Button>
            </> : <Button disabled={busy} aria-label={'恢复 ' + item.name} onClick={() => setRestore(item.id)}>恢复</Button>}
          </li>)}</ul>}
      </>}
      <div className="modal-actions">
        {(!!pages.length || review?.earlier) && <>
          <Button disabled={busy || !pages.length} onClick={() => refresh(pages.slice(0, -1))}>上一页</Button>
          <Button disabled={busy || !review?.earlier} onClick={() => { if (review?.earlier) refresh([...pages, review.earlier]) }}>下一页</Button>
        </>}
        <Button disabled={busy} onClick={onClose}>{selection ? '取消' : '关闭'}</Button>
        {selection && review && <Button variant="primary" busy={busy} onClick={() => void confirm()}>确认移入</Button>}
        {error && <Button onClick={() => refresh()}>重新检查</Button>}
      </div>
    </div>
  </Modal>
}
