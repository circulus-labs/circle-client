// The message box: text, attachments (+ button, drag and drop anywhere, paste), stop, send.
// Files upload as soon as they are added; sending waits until every one is on the server.
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import { api, cleanError, type Attachment } from '../bridge'
import { FileIcon, FileLabel, forgetImage, IMAGE_TYPES, MAX_FILES, rememberImage, SIZE_LIMIT } from '../attachments'
import { formatSize } from '../format'
import { ArrowUpIcon, PlusIcon, SmallCloseIcon, StopIcon, UploadIcon } from '../icons'
import { useToast } from '../toasts'
import { imeEnter } from '../ime'
import { markLaunch } from '../launch'
import { setReply, useReply, withQuote } from '../messages'
import type { Pane } from '../settings/Settings'
import { ModelMenu } from './ModelMenu'

/** Slash commands: typed `/` opens the menu; each runs here instead of being sent to the agent. */
interface SlashCommand {
  name: string
  description: string
  /** Shown only while the agent is working. */
  whileRunning?: boolean
}
const COMMANDS: SlashCommand[] = [
  { name: 'compact', description: '压缩对话：较早的部分总结成摘要' },
  { name: 'context', description: '查看上下文：提示词、工具、对话各占多少' },
  { name: 'status', description: '当前模型和上一次请求的 token' },
  { name: 'stop', description: '停止 agent 当前的工作', whileRunning: true },
]

/** The commands matching what is typed, or null when the text is not a command. */
export function slashMatches(text: string, running: boolean): SlashCommand[] | null {
  const m = /^\/([a-z]*)$/i.exec(text.trim())
  if (!m || text.includes('\n')) return null
  const q = m[1]!.toLowerCase()
  return COMMANDS.filter(c => c.name.startsWith(q) && (!c.whileRunning || running))
}

interface Draft {
  key: number
  file: File
  name: string
  size: number
  type: string
  isImage: boolean
  /** Object URL for an image preview. */
  url?: string
  status: 'uploading' | 'ready' | 'failed'
  attachment?: Attachment
  error?: string
}

let nextKey = 1

export function Composer({ running, canDrop, onStop, onOpenSettings }: { running: boolean; canDrop: boolean; onStop: () => void; onOpenSettings?: (pane: Pane) => void }) {
  const toast = useToast()
  const [text, setText] = useState('')
  const [picked, setPicked] = useState(0)
  const [drafts, setDrafts] = useState<Draft[]>([])
  const matches = drafts.length === 0 ? slashMatches(text, running) : null
  const menuOpen = matches !== null && matches.length > 0
  useEffect(() => setPicked(0), [text])
  const reply = useReply()
  const input = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  // Uploads finish after renders; they check the latest list, not the one they started with.
  const live = useRef<Draft[]>([])
  live.current = drafts

  const update = (key: number, patch: Partial<Draft>) => setDrafts(list => list.map(d => (d.key === key ? { ...d, ...patch } : d)))

  const upload = useCallback(
    async (draft: Draft) => {
      update(draft.key, { status: 'uploading', error: undefined })
      try {
        const attachment = await api.upload(await draft.file.arrayBuffer(), draft.name, draft.type)
        if (!live.current.some(d => d.key === draft.key)) return // removed while uploading
        if (draft.url && attachment.kind === 'image') rememberImage(attachment.id, draft.url)
        update(draft.key, { status: 'ready', attachment })
      } catch (error) {
        if (!live.current.some(d => d.key === draft.key)) return
        const message = cleanError(error)
        update(draft.key, { status: 'failed', error: message })
        toast('error', `「${draft.name}」没有传上去：${message}`)
      }
    },
    [toast],
  )

  const addFiles = useCallback(
    (files: File[]) => {
      const added: Draft[] = []
      let count = live.current.length
      for (const file of files) {
        if (count >= MAX_FILES) {
          toast('warning', `一条消息最多带 ${MAX_FILES} 个附件。`)
          break
        }
        if (file.size > SIZE_LIMIT) {
          toast('error', `「${file.name}」超过 ${SIZE_LIMIT / 1024 / 1024} MB，没有添加。`)
          continue
        }
        if (file.size === 0) {
          toast('error', `「${file.name}」是空的（文件夹不能直接添加）。`)
          continue
        }
        const isImage = IMAGE_TYPES.has(file.type)
        added.push({ key: nextKey++, file, name: file.name || 'file', size: file.size, type: file.type, isImage, ...(isImage ? { url: URL.createObjectURL(file) } : {}), status: 'uploading' })
        count += 1
      }
      if (added.length === 0) return
      live.current = [...live.current, ...added]
      setDrafts(list => [...list, ...added])
      for (const draft of added) void upload(draft)
    },
    [toast, upload],
  )

  const remove = (draft: Draft) => {
    setDrafts(list => list.filter(d => d.key !== draft.key))
    if (draft.url) URL.revokeObjectURL(draft.url)
    if (draft.attachment) forgetImage(draft.attachment.id)
    input.current?.focus()
  }

  const uploading = drafts.some(d => d.status === 'uploading')
  const failed = drafts.some(d => d.status === 'failed')
  const canSend = !uploading && !failed && (text.trim() !== '' || drafts.length > 0)

  const runCommand = async (command: SlashCommand) => {
    setText('')
    switch (command.name) {
      case 'stop':
        return onStop()
      case 'context':
        return onOpenSettings?.('context')
      case 'compact':
        try {
          // The conversation shows it from here: a "compacting" line, then "compacted".
          await api.compact()
        } catch (error) {
          toast('error', `没有压缩：${cleanError(error)}`)
        }
        return
      case 'status':
        try {
          const [settings, report] = await Promise.all([api.settings(), api.contextReport()])
          const last = report.lastRequest
          toast('info', `模型 ${settings.model}${last ? ` · 上一次请求 ${last.promptTokens.toLocaleString()} token（缓存 ${last.cachedTokens.toLocaleString()}）` : ''}`)
        } catch (error) {
          toast('error', cleanError(error))
        }
        return
    }
  }

  const submit = async () => {
    if (menuOpen) {
      // A complete command runs; a partial one runs the highlighted match.
      return runCommand(matches![Math.min(picked, matches!.length - 1)]!)
    }
    if (!canSend) return
    const body = text.trim()
    const sending = drafts
    const replyingTo = reply
    // The flight matches the message by its text, which carries the quote.
    if (input.current) markLaunch(input.current, withQuote(body, replyingTo))
    setText('')
    setDrafts([])
    setReply(null)
    try {
      await api.send(withQuote(body, replyingTo), sending.map(d => d.attachment!))
    } catch (error) {
      setText(body)
      setDrafts(sending)
      setReply(replyingTo)
      toast('error', `发送失败：${cleanError(error)}`)
    }
  }

  // Grow with the text up to 220px.
  useEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [text])

  // Drag files anywhere onto the window. Always swallow file drops: Chromium would open the file.
  const [dragging, setDragging] = useState(false)
  const canDropRef = useRef(canDrop)
  canDropRef.current = canDrop
  useEffect(() => {
    let depth = 0
    const carriesFiles = (event: DragEvent) => [...(event.dataTransfer?.types ?? [])].includes('Files')
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      depth += 1
      setDragging(canDropRef.current)
    }
    const over = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      event.dataTransfer!.dropEffect = canDropRef.current ? 'copy' : 'none'
    }
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragging(false)
    }
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      depth = 0
      setDragging(false)
      if (!canDropRef.current) return
      addFiles([...event.dataTransfer!.files])
      input.current?.focus()
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [addFiles])

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const n = matches!.length
        setPicked(p => (p + (event.key === 'ArrowDown' ? 1 : n - 1)) % n)
        return
      }
      if (event.key === 'Tab') {
        event.preventDefault()
        setText(`/${matches![Math.min(picked, matches!.length - 1)]!.name}`)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setText('')
        return
      }
    }
    if (event.key === 'Escape' && reply) {
      event.preventDefault()
      setReply(null)
      return
    }
    if (event.key === 'Enter' && !event.shiftKey && !imeEnter(event.nativeEvent)) {
      event.preventDefault()
      void submit()
    }
  }
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files]
    if (files.length === 0) return
    event.preventDefault()
    addFiles(files)
  }

  return (
    <>
      <form
        className="composer"
        onSubmit={event => {
          event.preventDefault()
          void submit()
        }}
      >
        {menuOpen && (
          <div className="slash-menu" role="listbox" aria-label="命令">
            {matches!.map((c, i) => (
              <button
                key={c.name}
                type="button"
                role="option"
                aria-selected={i === picked}
                className={`slash-item${i === picked ? ' picked' : ''}`}
                onMouseEnter={() => setPicked(i)}
                onMouseDown={event => event.preventDefault()}
                onClick={() => void runCommand(c)}
              >
                <span className="slash-name">/{c.name}</span>
                <span className="slash-desc">{c.description}</span>
              </button>
            ))}
          </div>
        )}
        {reply && (
          <div className="reply-preview">
            <div className="reply-preview-text">
              <span className="reply-preview-label">正在回复{reply.author === '我' ? '自己' : reply.author}</span>
              <span className="reply-preview-body">{reply.text}</span>
            </div>
            <button type="button" className="reply-preview-close" aria-label="取消回复" title="取消回复（Esc）" onClick={() => setReply(null)}>
              <SmallCloseIcon />
            </button>
          </div>
        )}
        {drafts.length > 0 && (
          <div className="tray">
            {drafts.map(draft => (
              <div
                key={draft.key}
                className={`tile ${draft.isImage ? 'image' : 'file'} ${draft.status}`}
                title={draft.status === 'failed' ? `${draft.name}：${draft.error}\n点一下重试` : `${draft.name} · ${formatSize(draft.size)}`}
                onClick={draft.status === 'failed' ? () => void upload(draft) : undefined}
              >
                {draft.isImage ? (
                  <img src={draft.url} alt={draft.name} />
                ) : (
                  <>
                    <FileIcon name={draft.name} />
                    <FileLabel name={draft.name} />
                  </>
                )}
                {draft.status === 'uploading' && <span className="tile-spinner" />}
                {draft.status === 'failed' && <span className="tile-failed">重试</span>}
                <button
                  type="button"
                  className="tile-remove"
                  title="移除"
                  aria-label={`移除 ${draft.name}`}
                  onClick={event => {
                    event.stopPropagation()
                    remove(draft)
                  }}
                >
                  <SmallCloseIcon />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="composer-row">
          <button type="button" className="attach" aria-label="添加图片或文件" title="添加图片或文件" onClick={() => fileInput.current?.click()}>
            <PlusIcon />
          </button>
          <textarea ref={input} id="input" rows={1} placeholder="给 Circle 发消息" autoComplete="off" autoFocus value={text} onChange={e => setText(e.target.value)} onKeyDown={onKeyDown} onPaste={onPaste} />
          <ModelMenu onManage={onOpenSettings ? () => onOpenSettings('models') : undefined} />
          {running && (
            <button type="button" className="stop" aria-label="停止" title="停止 agent 当前的工作" onClick={onStop}>
              <StopIcon />
            </button>
          )}
          <button type="submit" className="send" aria-label="发送" title={uploading ? '附件还在上传' : failed ? '有附件没传上去：重试或移除它' : '发送'} disabled={!canSend}>
            <ArrowUpIcon />
          </button>
        </div>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={event => {
            addFiles([...(event.target.files ?? [])])
            event.target.value = ''
            input.current?.focus()
          }}
        />
      </form>
      <div className="hint">Enter 发送 · Shift+Enter 换行 · 输入 / 看命令 · 可以拖入或粘贴图片和文件 · 断网时消息会先排队</div>
      {dragging && (
        <div className="drop-overlay">
          <div className="drop-card">
            <UploadIcon />
            <span>松开，添加到消息里</span>
          </div>
        </div>
      )}
    </>
  )
}
