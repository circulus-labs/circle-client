// The 动态 panel: news and notes the agent picked for the user (circle-plugins' @circle/dsh-feeds),
// as cards in a waterfall (masonry) grid, newest first across the top row, the way 小红书 shows
// notes: a head picture and a short caption. An item without a picture gets its title set as a
// text cover. The agent fills it on its own every few hours from the topics in USER.md; 刷新 asks
// for a round now. A card opens into the whole item, where it can be liked (more like it next
// time), hidden (fewer like it), or taken to the conversation (讨论).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api, cleanError, type FeedItem, type FeedsResponse, type FeedState } from '../bridge'
import { clockOf, dayKey, dayLabel } from '../format'
import { CloseIcon, DiscussIcon, HeartIcon, HideIcon, PanelIcons, RefreshIcon, SparkIcon } from '../icons'
import { useToast } from '../toasts'

const MIN_TILE = 232
const GAP = 14
const MAX_COLUMNS = 4
/** A refresh asked for this long ago that has not started: the agent is away or 动态 is off. */
const STUCK_MS = 3 * 60_000

/** When something happened, briefly: 14:05 today, 昨天 / 12月3日 otherwise. */
function whenLabel(ms: number, now = new Date()): string {
  const d = new Date(ms)
  const day = dayKey(d)
  // A source that gave only a day reads as midnight: say the day, not 00:00.
  const dayOnly = d.getHours() === 0 && d.getMinutes() === 0
  return day === dayKey(now) && !dayOnly ? clockOf(d) : dayLabel(day, now)
}

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return undefined
  }
}

/** Where the agent's work stands, in one line; `busy` while a round is under way or asked for. */
function stateLine(state: FeedState, now: number): { text: string; busy: boolean; stuck?: boolean } {
  if (state.refreshing) return { text: '正在找新内容…', busy: true }
  const asked = state.refreshRequestedAt && (!state.lastRefreshAt || state.refreshRequestedAt > state.lastRefreshAt) ? state.refreshRequestedAt : undefined
  if (asked && now - asked > STUCK_MS) return { text: 'Circle 还没开始刷新：可能不在线，或者在 设置 → 插件 里关掉了动态。', busy: false, stuck: true }
  if (asked) return { text: '马上开始找…', busy: true }
  // A failed round also sets lastRefreshAt (it spaces out retries), so say it was only a try.
  if (state.lastRefreshAt) return { text: `${state.lastError ? '上次尝试' : '更新于'} ${whenLabel(state.lastRefreshAt)}`, busy: false }
  return { text: '', busy: false }
}

/**
 * Covers for items without a picture: the title set in large type on a soft,
 * low-saturation wash (pink, green, blue, purple, yellow, peach), picked by topic
 * for news and by title for Circle's own notes, so neighbours differ.
 */
const COVERS: Array<{ bg: string; ink: string }> = [
  { bg: 'linear-gradient(155deg, #fdeef0 0%, #f8d9e0 100%)', ink: '#8a2846' },
  { bg: 'linear-gradient(155deg, #edf6ee 0%, #d5ebdb 100%)', ink: '#24603d' },
  { bg: 'linear-gradient(155deg, #ecf3fb 0%, #d6e5f5 100%)', ink: '#1f4f7a' },
  { bg: 'linear-gradient(155deg, #f1eefb 0%, #e0d9f4 100%)', ink: '#4f3a8c' },
  { bg: 'linear-gradient(155deg, #fdf7e4 0%, #f7eac2 100%)', ink: '#7a5410' },
  { bg: 'linear-gradient(155deg, #fdf1ea 0%, #f7dccd 100%)', ink: '#8a3f1f' },
]

function coverOf(item: FeedItem): { bg: string; ink: string } {
  const key = item.kind === 'note' ? item.title : (item.topic ?? item.source ?? item.title)
  let hash = 0
  for (const ch of key) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0
  return COVERS[hash % COVERS.length]!
}

/** Width / height of the cover: a picture's own shape within limits, else a 3:4 card. */
function coverRatio(item: FeedItem): number {
  // Short titles get a squarer card, so the columns do not line up like a grid.
  if (!item.image) return item.title.length <= 14 ? 4 / 5 : 3 / 4
  return item.image.width && item.image.height ? Math.max(3 / 4, Math.min(item.image.width / item.image.height, 4 / 3)) : 4 / 3
}

/** A rough height for placing a tile in the shortest column (the real height may differ a little). */
function estimate(item: FeedItem, width: number): number {
  return width / coverRatio(item) + 92
}

export function Feeds({ feed, connected, onAsk }: { feed: FeedsResponse; connected: boolean; onAsk: (text: string) => Promise<void> }) {
  const toast = useToast()
  const grid = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [openId, setOpenId] = useState<string | null>(null)
  const opened = openId ? feed.items.find(i => i.id === openId) : undefined

  // Columns follow the panel's width.
  useLayoutEffect(() => {
    const el = grid.current
    if (!el) return
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    setWidth(el.clientWidth)
    return () => observer.disconnect()
  }, [])
  // "更新于" and the stuck check move on by themselves.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])

  const gap = width && width < 520 ? 8 : GAP
  const columns = useMemo(() => {
    // Two columns even on a phone, as 小红书 does; more as the panel widens.
    const count = Math.max(width >= 300 ? 2 : 1, Math.min(MAX_COLUMNS, Math.floor((width + gap) / (MIN_TILE + gap))))
    const tileWidth = width ? (width - gap * (count - 1)) / count : MIN_TILE
    const out: FeedItem[][] = Array.from({ length: count }, () => [])
    const heights = new Array<number>(count).fill(0)
    for (const item of feed.items) {
      const shortest = heights.indexOf(Math.min(...heights))
      out[shortest]!.push(item)
      heights[shortest]! += estimate(item, tileWidth) + gap
    }
    return out
  }, [feed.items, width, gap])

  const line = stateLine(feed.state, now)
  const error = feed.state.lastError
  const noProfile = error?.code === 'no_profile'

  const refresh = async () => {
    try {
      await api.refreshFeeds()
      setNow(Date.now())
    } catch (e) {
      toast('error', `没能请求刷新：${cleanError(e)}`)
    }
  }
  const loadMore = async () => {
    setLoadingMore(true)
    try {
      await api.loadMoreFeeds()
    } catch (e) {
      toast('error', cleanError(e))
    } finally {
      setLoadingMore(false)
    }
  }
  const patch = async (item: FeedItem, change: { liked?: boolean; hidden?: boolean }) => {
    try {
      await api.patchFeedItem(item.id, change)
    } catch (e) {
      toast('error', cleanError(e))
    }
  }
  const discuss = (item: FeedItem) =>
    onAsk(
      item.kind === 'note'
        ? `说说动态里的这条：「${item.title}」\n\n${item.summary}`
        : `聊聊动态里的这条：「${item.title}」${item.url ? `\n${item.url}` : ''}\n\n${item.summary}`,
    )

  return (
    <div className="panel feeds">
      <div className="panel-scroll">
        <div className="feeds-body">
          <header className="panel-head feeds-head">
            <h1>动态</h1>
            <span className="panel-count" data-stuck={line.stuck || undefined} aria-live="polite">
              {line.text}
            </span>
            <button type="button" className="feeds-refresh" data-busy={line.busy || undefined} disabled={!connected || line.busy} onClick={() => void refresh()}>
              <RefreshIcon />
              {line.busy ? '刷新中' : '刷新'}
            </button>
          </header>

          {!connected && <p className="rem-offline">没连上服务器：现在看的是上次同步的内容。</p>}
          {error && !noProfile && feed.items.length > 0 && <p className="feeds-error">上次刷新没成功：{error.message}</p>}

          <div ref={grid} className="feeds-area">
            {feed.items.length === 0 ? (
              <div className="feeds-empty">
                <div className="papers-empty-icon">{PanelIcons.feeds}</div>
                <h2>{noProfile ? '还不知道你关注什么' : error ? '这次没找到内容' : '这里会有为你挑的新闻'}</h2>
                <p className="muted">
                  {error
                    ? error.message
                    : 'Circle 会根据你们的对话了解你关注的话题，每隔几个小时挑一些新闻和值得一看的东西放在这里。你也可以现在就让它找一轮。'}
                </p>
                <p className="muted">点赞的内容会让下次多推类似的，隐藏的会少推。画像保存在工作区的 USER.md 里，可以直接改。</p>
                {connected && !line.busy && (
                  <button type="button" className="feeds-start" onClick={() => void refresh()}>
                    现在找一轮
                  </button>
                )}
              </div>
            ) : (
              <div className="feeds-grid" style={{ gap }}>
                {columns.map((column, i) => (
                  <div className="feeds-column" key={i} style={{ gap: gap + 6 }}>
                    {column.map(item => (
                      <Tile
                        key={item.id}
                        item={item}
                        onOpen={() => {
                          setOpenId(item.id)
                          api.markFeedOpened(item.id)
                        }}
                        onLike={() => void patch(item, { liked: !item.liked })}
                      />
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>

          {opened && (
            <FeedDetail
              key={opened.id}
              item={opened}
              onClose={() => setOpenId(null)}
              onLike={() => void patch(opened, { liked: !opened.liked })}
              onHide={() => {
                setOpenId(null)
                void patch(opened, { hidden: true })
              }}
              onDiscuss={() => {
                setOpenId(null)
                void discuss(opened)
              }}
            />
          )}

          {feed.more && (
            <div className="feeds-more">
              <button type="button" className="ghost" disabled={loadingMore || !connected} onClick={() => void loadMore()}>
                {loadingMore ? '正在加载…' : '更早的动态'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function Tile({ item, onOpen, onLike }: { item: FeedItem; onOpen: () => void; onLike: () => void }) {
  const source = item.source ?? hostOf(item.url)
  // A picture says what it is about, so the title goes under it; a text cover already shows the title.
  const caption = item.image ? item.title : item.summary
  return (
    <article className="feed-card" data-kind={item.kind}>
      <button type="button" className="feed-card-open" onClick={onOpen} aria-label={`查看：${item.title}`}>
        <Cover item={item} />
        <p className="feed-caption">{caption}</p>
      </button>
      <footer className="feed-card-foot">
        <span className="feed-source">
          <span className="feed-avatar" style={{ background: coverOf(item).bg, color: coverOf(item).ink }} aria-hidden="true">
            {(source ?? '·').slice(0, 1).toUpperCase()}
          </span>
          <span className="feed-source-name">{source ?? whenLabel(item.publishedAt ?? item.createdAt)}</span>
        </span>
        <button type="button" className="feed-like" data-on={item.liked || undefined} aria-pressed={item.liked} aria-label={item.liked ? '取消赞' : '赞'} title={item.liked ? '取消赞' : '赞：以后多推类似的'} onClick={onLike}>
          <HeartIcon filled={item.liked} />
        </button>
      </footer>
    </article>
  )
}

/** The item's head picture: its preview image from the server, or its title set as a text cover. */
function Cover({ item, large }: { item: FeedItem; large?: boolean }) {
  const [src, setSrc] = useState<string>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!item.image) return
    let url: string | undefined
    let alive = true
    api
      .feedImage(item.id)
      .then(({ data, mimeType }) => {
        if (!alive) return
        url = URL.createObjectURL(new Blob([data], { type: mimeType }))
        setSrc(url)
      })
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [item.id, item.image])
  const ratio = coverRatio(item)
  if (item.image && !failed)
    return (
      <div className="feed-cover" data-large={large || undefined} style={{ aspectRatio: ratio }}>
        {src && <img src={src} alt="" loading="lazy" />}
      </div>
    )
  const { bg, ink } = coverOf(item)
  return (
    <div className="feed-cover feed-text-cover" data-large={large || undefined} style={{ aspectRatio: large ? 4 / 3 : ratio, background: bg, color: ink }}>
      <span className="feed-quote" aria-hidden="true">
        “
      </span>
      <span className="feed-cover-title">{item.title}</span>
      {item.topic && <span className="feed-cover-topic">#{item.topic}</span>}
    </div>
  )
}

/** One item, opened: the whole summary, why it was picked, and what to do with it. */
function FeedDetail({ item, onClose, onLike, onHide, onDiscuss }: { item: FeedItem; onClose: () => void; onLike: () => void; onHide: () => void; onDiscuss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current
    if (el && !el.open) {
      el.showModal()
      // showModal focuses the first button, the close X, and draws a ring on it; start on the dialog itself.
      el.focus()
    }
  }, [])
  const source = item.source ?? hostOf(item.url)
  return (
    <dialog
      ref={dialog}
      tabIndex={-1}
      className="feed-detail"
      onClose={onClose}
      onClick={event => {
        if (event.target === dialog.current) dialog.current?.close()
      }}
    >
      <div className="feed-detail-media">
        <Cover item={item} large />
      </div>
      <div className="feed-detail-side">
        <header className="feed-detail-head">
          <span className="feed-avatar" style={{ background: coverOf(item).bg, color: coverOf(item).ink }} aria-hidden="true">
            {(source ?? '·').slice(0, 1).toUpperCase()}
          </span>
          <span className="feed-detail-source">{source ?? 'Circle'}</span>
          <button type="button" className="icon feed-detail-close" aria-label="关闭" onClick={() => dialog.current?.close()}>
            <CloseIcon />
          </button>
        </header>
        <div className="feed-detail-body">
          <h2>{item.title}</h2>
          <p className="feed-summary">{item.summary}</p>
          {item.reason && (
            <p className="feed-reason">
              <SparkIcon />
              {item.reason}
            </p>
          )}
          <p className="feed-meta">
            {[item.topic && `#${item.topic}`, whenLabel(item.publishedAt ?? item.createdAt)].filter(Boolean).join('  ')}
          </p>
        </div>
        <footer className="feed-detail-bar">
          <button type="button" className="feed-discuss" onClick={onDiscuss}>
            <DiscussIcon />
            和 Circle 聊聊这条…
          </button>
          {item.url && (
            <a className="feed-read" href={item.url} target="_blank" rel="noreferrer">
              阅读原文
            </a>
          )}
          <button type="button" className="icon feed-like" data-on={item.liked || undefined} aria-pressed={item.liked} aria-label={item.liked ? '取消赞' : '赞'} title={item.liked ? '取消赞' : '赞：以后多推类似的'} onClick={onLike}>
            <HeartIcon filled={item.liked} />
          </button>
          <button type="button" className="icon" aria-label="隐藏" title="隐藏：以后少推类似的" onClick={onHide}>
            <HideIcon />
          </button>
        </footer>
      </div>
    </dialog>
  )
}
