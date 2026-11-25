// The 文献 panel: the paper library the agent keeps (circle-plugins' @circle/dsh-papers),
// mirrored on the gateway. Read-only here: papers come in by giving the agent a PDF or an arXiv
// id, and the buttons on a paper (精读, 翻译, 找相关文献, 提问) hand the agent a request in the
// conversation, then switch to it. The reader shows the PDF with the webview's own viewer
// (a blob: frame; `#page=N` jumps), notes and translations render as Markdown.
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react'
import { api, cleanError, type Attachment, type Paper, type PaperDocumentInfo, type PapersResponse } from '../bridge'
import { markdown, timeOf } from '../format'
import { DocIcon, PanelIcons, UploadIcon } from '../icons'
import { useToast } from '../toasts'

type Selection = { type: 'paper'; id: string } | { type: 'doc'; kind: PaperDocumentInfo['kind']; name: string } | null

const PDF_LIMIT = 20 * 1024 * 1024

/** How a paper is named in a request, so the agent finds it in its library. */
const ref = (p: Paper) => `文献库里的 ${p.id}《${p.title}》`

const meta = (p: Paper): string =>
  [p.authors?.length ? p.authors.slice(0, 3).join(', ') + (p.authors.length > 3 ? ' 等' : '') : '', p.year ? String(p.year) : '', p.pages ? `${p.pages} 页` : '']
    .filter(Boolean)
    .join(' · ')

export function Papers({ library, connected, onAsk }: { library: PapersResponse; connected: boolean; onAsk: (text: string, attachments?: Attachment[]) => Promise<void> }) {
  const toast = useToast()
  const [selected, setSelected] = useState<Selection>(null)
  const [arxiv, setArxiv] = useState('')
  const [uploading, setUploading] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  const notes = useMemo(() => library.documents.filter(d => d.kind === 'note'), [library.documents])
  const translations = useMemo(() => library.documents.filter(d => d.kind === 'translation'), [library.documents])
  const paper = selected?.type === 'paper' ? library.papers.find(p => p.id === selected.id) : undefined
  const doc = selected?.type === 'doc' ? library.documents.find(d => d.kind === selected.kind && d.name === selected.name) : undefined

  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (file.size > PDF_LIMIT) return toast('error', `「${file.name}」超过 ${PDF_LIMIT / 1024 / 1024} MB。`)
    setUploading(true)
    try {
      const attachment = await api.upload(await file.arrayBuffer(), file.name, 'application/pdf')
      await onAsk('把这篇 PDF 加进文献库。', [attachment])
    } catch (error) {
      toast('error', `「${file.name}」没有传上去：${cleanError(error)}`)
    } finally {
      setUploading(false)
    }
  }

  const onArxiv = async (event: FormEvent) => {
    event.preventDefault()
    const value = arxiv.trim()
    if (!value) return
    await onAsk(`把 arXiv ${value} 加进文献库。`)
    setArxiv('')
  }

  return (
    <div className="panel papers">
      <aside className="papers-list" aria-label="文献库">
        <header className="panel-head">
          <h1>文献</h1>
          {library.papers.length > 0 && <span className="panel-count">{library.papers.length} 篇</span>}
        </header>

        <div className="papers-add">
          <button type="button" className="papers-upload" disabled={uploading} onClick={() => fileInput.current?.click()}>
            <UploadIcon />
            {uploading ? '正在上传…' : '上传 PDF'}
          </button>
          <input ref={fileInput} type="file" accept="application/pdf,.pdf" hidden onChange={e => void onFile(e)} />
          <form className="papers-arxiv" onSubmit={e => void onArxiv(e)}>
            <label htmlFor="papers-arxiv" className="visually-hidden">
              arXiv 编号或链接
            </label>
            <input id="papers-arxiv" value={arxiv} onChange={e => setArxiv(e.target.value)} placeholder="arXiv 编号或链接" autoComplete="off" spellCheck={false} />
            <button type="submit" className="ghost" disabled={!arxiv.trim()}>
              加载
            </button>
          </form>
          {!connected && <p className="papers-offline">没连上服务器：现在只能看已经同步过来的内容，加文献要等连上（会先排队）。</p>}
        </div>

        <Section title="论文" count={library.papers.length} empty="还没有文献。上传 PDF、输入 arXiv 编号，或者在对话里让 Circle 帮你找。">
          {library.papers.map(p => (
            <ListButton key={p.id} active={selected?.type === 'paper' && selected.id === p.id} onClick={() => setSelected({ type: 'paper', id: p.id })} icon={PanelIcons.papers}>
              <span className="papers-item-title">{p.title}</span>
              <span className="papers-item-meta">{meta(p) || p.source}</span>
            </ListButton>
          ))}
        </Section>
        <Section title="笔记" count={notes.length} empty="让 Circle 把精读或讨论“存为笔记”，就会出现在这里。">
          {notes.map(d => (
            <DocButton key={d.name} doc={d} selected={selected} onSelect={setSelected} />
          ))}
        </Section>
        <Section title="译文" count={translations.length} empty="让 Circle 翻译某一节或某几页，中英对照的译文会出现在这里。">
          {translations.map(d => (
            <DocButton key={d.name} doc={d} selected={selected} onSelect={setSelected} />
          ))}
        </Section>
      </aside>

      <section className="papers-view" aria-live="polite">
        {paper ? (
          <PaperView key={paper.id} paper={paper} onAsk={onAsk} />
        ) : doc ? (
          <DocView key={`${doc.kind}/${doc.name}/${doc.updatedAt}`} doc={doc} />
        ) : (
          <div className="papers-empty">
            <div className="papers-empty-icon">{PanelIcons.papers}</div>
            <h2>读论文</h2>
            <p className="muted">在左边选一篇文献打开原文，或者打开笔记和译文。</p>
            <p className="muted">回答里的页码（比如 [p.5]）对应 PDF 的第几页，在这里可以直接跳过去对照。</p>
          </div>
        )}
      </section>
    </div>
  )
}

function Section({ title, count, empty, children }: { title: string; count: number; empty: string; children: ReactNode }) {
  return (
    <section className="papers-section">
      <h2>
        {title} {count > 0 && <span className="muted">{count}</span>}
      </h2>
      {count === 0 ? <p className="papers-section-empty muted">{empty}</p> : <ul>{children}</ul>}
    </section>
  )
}

function ListButton({ active, onClick, icon, children }: { active: boolean; onClick: () => void; icon: ReactNode; children: ReactNode }) {
  return (
    <li>
      <button type="button" className="papers-item" aria-current={active || undefined} onClick={onClick}>
        <span className="papers-item-icon">{icon}</span>
        <span className="papers-item-text">{children}</span>
      </button>
    </li>
  )
}

function DocButton({ doc, selected, onSelect }: { doc: PaperDocumentInfo; selected: Selection; onSelect: (s: Selection) => void }) {
  const active = selected?.type === 'doc' && selected.kind === doc.kind && selected.name === doc.name
  return (
    <ListButton active={active} onClick={() => onSelect({ type: 'doc', kind: doc.kind, name: doc.name })} icon={<DocIcon />}>
      <span className="papers-item-title">{doc.title}</span>
      <span className="papers-item-meta">{timeOf(doc.updatedAt)}</span>
    </ListButton>
  )
}

function PaperView({ paper, onAsk }: { paper: Paper; onAsk: (text: string) => Promise<void> }) {
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [pageInput, setPageInput] = useState('1')
  const [range, setRange] = useState('')
  const [question, setQuestion] = useState('')

  useEffect(() => {
    if (paper.size === 0) return
    let created: string | null = null
    let alive = true
    api
      .paperPdf(paper.id)
      .then(data => {
        if (!alive) return
        created = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }))
        setUrl(created)
      })
      .catch(e => alive && setError(cleanError(e)))
    return () => {
      alive = false
      if (created) URL.revokeObjectURL(created)
    }
  }, [paper.id, paper.size])

  const go = (n: number) => {
    const next = Math.min(Math.max(1, n), paper.pages || 1)
    setPage(next)
    setPageInput(String(next))
  }

  return (
    <div className="paper-view">
      <header className="paper-head">
        <div className="paper-title">
          <h2>{paper.title}</h2>
          <p className="muted">
            {[meta(paper), paper.source].filter(Boolean).join(' · ')} · {paper.id}
          </p>
        </div>
        <div className="paper-actions">
          <button type="button" className="primary" onClick={() => void onAsk(`精读${ref(paper)}：按“一句话概括 / 研究问题与动机 / 核心方法 / 实验与主要结果 / 局限与可以追问的点”来讲，每个结论后面标页码。`)}>
            精读全文
          </button>
          <button type="button" className="ghost" onClick={() => void onAsk(`找几篇和${ref(paper)}相关的文献，说清楚每篇和它是什么关系，有开放获取 PDF 的标出来。`)}>
            找相关文献
          </button>
          <button type="button" className="ghost" onClick={() => void onAsk(`把我们关于${ref(paper)}的讨论整理成一条阅读笔记存起来，保留页码。`)}>
            存为笔记
          </button>
        </div>
        <form
          className="paper-ask"
          onSubmit={e => {
            e.preventDefault()
            if (range.trim()) void onAsk(`把${ref(paper)}的「${range.trim()}」翻译成中英对照存起来。`)
          }}
        >
          <label htmlFor="paper-range" className="visually-hidden">
            翻译范围
          </label>
          <input id="paper-range" value={range} onChange={e => setRange(e.target.value)} placeholder="翻译哪部分：摘要、3.2 节、第 5 页…" />
          <button type="submit" className="ghost" disabled={!range.trim()}>
            翻译
          </button>
        </form>
        <form
          className="paper-ask"
          onSubmit={e => {
            e.preventDefault()
            if (question.trim()) void onAsk(`关于${ref(paper)}：${question.trim()}（回答带页码）`)
          }}
        >
          <label htmlFor="paper-question" className="visually-hidden">
            向这篇提问
          </label>
          <input id="paper-question" value={question} onChange={e => setQuestion(e.target.value)} placeholder="向这篇论文提问…" />
          <button type="submit" className="ghost" disabled={!question.trim()}>
            提问
          </button>
        </form>
      </header>

      <div className="paper-pager" role="group" aria-label="翻页">
        <button type="button" className="ghost" aria-label="上一页" disabled={page <= 1} onClick={() => go(page - 1)}>
          ‹
        </button>
        <form
          onSubmit={e => {
            e.preventDefault()
            go(Number.parseInt(pageInput, 10) || 1)
          }}
        >
          <label htmlFor="paper-page">第</label>
          <input id="paper-page" inputMode="numeric" value={pageInput} onChange={e => setPageInput(e.target.value.replace(/\D/g, ''))} />
          <span>/ {paper.pages || '?'} 页</span>
        </form>
        <button type="button" className="ghost" aria-label="下一页" disabled={!!paper.pages && page >= paper.pages} onClick={() => go(page + 1)}>
          ›
        </button>
      </div>

      <div className="paper-pdf">
        {paper.size === 0 ? (
          <p className="papers-wait muted">PDF 还在从 Circle 同步过来，稍等一下。</p>
        ) : error ? (
          <p className="papers-wait">{error}</p>
        ) : url ? (
          <iframe key={page} title={`${paper.title} 原文`} src={`${url}#page=${page}`} />
        ) : (
          <p className="papers-wait muted">正在打开…</p>
        )}
      </div>
    </div>
  )
}

function DocView({ doc }: { doc: PaperDocumentInfo }) {
  const [content, setContent] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    api
      .paperDocument(doc.kind, doc.name)
      .then(d => alive && setContent(d.content))
      .catch(e => alive && setError(cleanError(e)))
    return () => {
      alive = false
    }
  }, [doc.kind, doc.name])
  return (
    <div className="doc-view">
      <p className="doc-kind muted">
        {doc.kind === 'note' ? '笔记' : '中英对照译文'} · {doc.name} · {timeOf(doc.updatedAt)}
      </p>
      {error ? <p className="papers-wait">{error}</p> : content === null ? <p className="papers-wait muted">正在打开…</p> : <div className="markdown doc-markdown" dangerouslySetInnerHTML={{ __html: markdown(content) }} />}
    </div>
  )
}
