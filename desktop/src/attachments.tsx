// Attachment pieces shared by the composer and sent messages: limits, the image cache,
// file icons and labels, sent-message tiles, and the image viewer.
import { useEffect, useRef, useState } from 'react'
import { api, cleanError, type Attachment } from './bridge'
import { formatSize, splitName } from './format'
import { CloseIcon, DocIcon } from './icons'
import { useToast } from './toasts'

/** Match the gateway's ATTACHMENT_SIZE_LIMIT and ATTACHMENTS_PER_MESSAGE. */
export const SIZE_LIMIT = 20 * 1024 * 1024
export const MAX_FILES = 10
/** Types the agent sees as images; other images (HEIC, SVG…) go as files. */
export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

// Object URLs of attachment images by attachment id, from this device's uploads or downloads.
const imageUrls = new Map<string, string>()
const imageLoads = new Map<string, Promise<string>>()

export const cachedImage = (id: string): string | undefined => imageUrls.get(id)
export const rememberImage = (id: string, url: string): void => void imageUrls.set(id, url)
export const forgetImage = (id: string): void => void imageUrls.delete(id)

/** The image's object URL, downloading it from the server the first time. */
export function loadImage(id: string): Promise<string> {
  const cached = imageUrls.get(id)
  if (cached) return Promise.resolve(cached)
  let load = imageLoads.get(id)
  if (!load) {
    load = api.attachment(id).then(
      ({ data, mimeType }) => {
        const url = URL.createObjectURL(new Blob([data], { type: mimeType }))
        imageUrls.set(id, url)
        imageLoads.delete(id)
        return url
      },
      error => {
        imageLoads.delete(id)
        throw error
      },
    )
    imageLoads.set(id, load)
  }
  return load
}

/** A document icon with the file's extension on it ("PDF"). */
export function FileIcon({ name }: { name: string }) {
  const ext = splitName(name).ext.slice(1, 5).toUpperCase()
  return (
    <span className="file-icon">
      <DocIcon />
      {ext && <span className="file-icon-ext">{ext}</span>}
    </span>
  )
}

/** "Quarterly report draft….pdf": the stem shortens, the extension stays. */
export function FileLabel({ name }: { name: string }) {
  const { stem, ext } = splitName(name)
  return (
    <span className="file-label">
      <span className="file-stem">{stem}</span>
      <span className="file-ext">{ext}</span>
    </span>
  )
}

/** A thumbnail that loads from the server only when it scrolls near the screen. */
function SentImage({ attachment, onOpen }: { attachment: Attachment; onOpen: () => void }) {
  const [url, setUrl] = useState(() => cachedImage(attachment.id))
  const [broken, setBroken] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (url || !ref.current) return
    const observer = new IntersectionObserver(
      entries => {
        if (!entries.some(e => e.isIntersecting)) return
        observer.disconnect()
        loadImage(attachment.id).then(setUrl, () => setBroken(true))
      },
      { rootMargin: '600px 0px' },
    )
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [attachment.id, url])
  return (
    <button ref={ref} type="button" className={`tile image${broken ? ' broken' : ''}`} title={attachment.name} aria-label={`查看图片：${attachment.name}`} onClick={onOpen}>
      {url && <img src={url} alt={attachment.name} />}
    </button>
  )
}

/** The files a sent message carries: image thumbnails (click to view) and file tiles (click to save). */
export function SentAttachments({ list, onView }: { list: Attachment[]; onView: (a: Attachment) => void }) {
  const toast = useToast()
  const save = async (a: Attachment) => {
    try {
      if (await api.saveAttachment(a.id, a.name)) toast('info', `已保存「${a.name}」`)
    } catch (error) {
      toast('error', `保存失败：${cleanError(error)}`)
    }
  }
  return (
    <div className="sent-attachments">
      {list.map(a =>
        a.kind === 'image' ? (
          <SentImage key={a.id} attachment={a} onOpen={() => onView(a)} />
        ) : (
          <button key={a.id} type="button" className="tile file" title={`${a.name} · ${formatSize(a.size)}\n点一下保存到电脑`} aria-label={`保存文件：${a.name}`} onClick={() => save(a)}>
            <FileIcon name={a.name} />
            <FileLabel name={a.name} />
          </button>
        ),
      )}
    </div>
  )
}

/** Full-size image over a dark backdrop; click outside or press Escape to close. */
export function ImageViewer({ attachment, onClose }: { attachment: Attachment | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [url, setUrl] = useState<string>()
  const toast = useToast()
  useEffect(() => {
    const dialog = ref.current!
    if (!attachment) {
      if (dialog.open) dialog.close()
      return
    }
    let live = true
    setUrl(undefined)
    loadImage(attachment.id).then(
      next => {
        if (!live) return
        setUrl(next)
        if (!dialog.open) dialog.showModal()
      },
      error => {
        toast('error', `打不开这张图片：${cleanError(error)}`)
        onClose()
      },
    )
    return () => {
      live = false
    }
  }, [attachment, onClose, toast])
  return (
    <dialog ref={ref} className="viewer" aria-label="查看图片" onClose={onClose} onClick={event => event.target === event.currentTarget && onClose()}>
      {url && <img src={url} alt={attachment?.name ?? ''} />}
      <button type="button" className="icon viewer-close" aria-label="关闭" title="关闭" onClick={onClose}>
        <CloseIcon size={18} />
      </button>
    </dialog>
  )
}
