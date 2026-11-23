// Renderer: draws the welcome screen or the conversation from what the main process sends
// (status, timeline items, toasts) and turns clicks into calls on window.circle.
'use strict'

const api = window.circle
const $ = selector => document.querySelector(selector)
const conversation = $('#conversation')
const scroller = $('#scroller')
const input = $('#input')
const nodes = new Map()
let status = { phase: 'setup' }
let binding = null
let defaults = {}
let tick
document.body.dataset.platform = api.platform

// ------------------------------------------------------------------ helpers

const el = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

DOMPurify.addHook('afterSanitizeAttributes', node => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noreferrer')
  }
})
const markdown = text => DOMPurify.sanitize(marked.parse(text ?? '', { gfm: true, breaks: true }))
const timeOf = ms => new Date(ms).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120
const toBottom = () => requestAnimationFrame(() => (scroller.scrollTop = scroller.scrollHeight))

const parseArgs = text => {
  try {
    const value = JSON.parse(text || '{}')
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

const toolLabel = name =>
  ({
    bash: '运行命令',
    read: '读取文件',
    write: '写入文件',
    edit: '编辑文件',
    str_replace_editor: '编辑文件',
    web_search: '搜索网页',
    web_fetch: '读取网页',
    ask_user_question: '向你提问',
    todo_write: '更新待办',
    gmail_search: '搜索邮件',
    gmail_read: '读取邮件',
    gmail_send: '发送邮件',
    gmail_draft: '写草稿',
    gmail_label: '整理邮件',
    gmail_trash: '删除邮件',
  })[name] ?? name

const EMAIL_TOOLS = new Set(['gmail_send', 'gmail_draft'])
const count = ids => (Array.isArray(ids) ? `${ids.length} 封邮件` : '')

const toolSummary = (name, args) => {
  if (name === 'bash' && args.command) return args.description || args.command
  if (name === 'ask_user_question') return args.questions?.[0]?.question ?? ''
  if (name === 'gmail_read') return args.whole_thread ? '整个会话' : ''
  if (EMAIL_TOOLS.has(name)) return [(args.to ?? []).length ? `给 ${args.to.join('、')}` : '', args.subject ?? ''].filter(Boolean).join('：')
  if (name === 'gmail_label' || name === 'gmail_trash') return count(args.message_ids)
  return args.description ?? args.path ?? args.file_path ?? args.query ?? args.url ?? ''
}

/** What a tool call does, for a <pre>: the command for bash, the email for gmail_send, else the arguments. */
const argsText = (name, args) => {
  if (name === 'bash' && args.command) return `$ ${args.command}`
  if (EMAIL_TOOLS.has(name)) return emailFields(args).map(([k, v]) => `${k}：${v}`).join('\n') + `\n\n${args.body ?? ''}`
  return JSON.stringify(args, null, 2)
}

const emailFields = args =>
  [
    ['收件人', (args.to ?? []).join('、')],
    ['抄送', (args.cc ?? []).join('、')],
    ['密送', (args.bcc ?? []).join('、')],
    ['主题', args.subject ?? (args.reply_to_message_id ? '（回复原邮件）' : '')],
  ].filter(([, v]) => v)

/** The email an approval card asks about, laid out like an email. */
function emailPreview(args) {
  const box = el('div', 'email-preview')
  const fields = el('dl')
  for (const [k, v] of emailFields(args)) fields.append(el('dt', '', k), el('dd', '', v))
  box.append(fields, el('pre', 'email-body', args.body || '（正文为空）'))
  return box
}

const deviceLabel = id => (id && binding && id === binding.device.id ? '这台设备' : '另一台设备')

// ------------------------------------------------------------------ attachments (shared bits)

/** Matches the gateway's ATTACHMENT_SIZE_LIMIT and ATTACHMENTS_PER_MESSAGE. */
const SIZE_LIMIT = 20 * 1024 * 1024
const MAX_FILES = 10
/** Types the agent sees as images; other images (HEIC, SVG…) go as files. */
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
/** Object URLs of attachment images by attachment id, from this device's uploads or downloads. */
const imageUrls = new Map()
const imageLoads = new Map()

const formatSize = bytes =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
const splitName = name => {
  const match = /^(.+?)(\.[^.\s]{1,8})?$/.exec(name)
  return { stem: match?.[1] ?? name, ext: match?.[2] ?? '' }
}

const DOC_ICON =
  '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M10 4.5h9.5L25.5 10.5V25a2.5 2.5 0 0 1-2.5 2.5H10A2.5 2.5 0 0 1 7.5 25V7A2.5 2.5 0 0 1 10 4.5Z"/><path d="M19.5 4.5v6h6"/></svg>'
const CLOSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 7.5l9 9M16.5 7.5l-9 9"/></svg>'

/** A document icon with the file's extension on it ("PDF"). */
function fileIcon(name) {
  const box = el('span', 'file-icon')
  box.innerHTML = DOC_ICON
  const ext = splitName(name).ext.slice(1, 5).toUpperCase()
  if (ext) box.append(el('span', 'file-icon-ext', ext))
  return box
}

/** "Quarterly report draft….pdf": the stem shortens, the extension stays. */
function fileLabel(name) {
  const { stem, ext } = splitName(name)
  const label = el('span', 'file-label')
  label.append(el('span', 'file-stem', stem), el('span', 'file-ext', ext))
  return label
}

/** The image's object URL, downloading it from the server the first time. */
function loadImage(id) {
  if (imageUrls.has(id)) return Promise.resolve(imageUrls.get(id))
  if (!imageLoads.has(id)) {
    imageLoads.set(
      id,
      api.attachment(id).then(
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
      ),
    )
  }
  return imageLoads.get(id)
}

/** Loads history thumbnails only when they scroll near the screen. */
const lazyImages = new IntersectionObserver(
  entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      lazyImages.unobserve(entry.target)
      entry.target.load?.()
    }
  },
  { root: scroller, rootMargin: '600px 0px' },
)

function openViewer(attachment) {
  const viewer = $('#viewer')
  const img = $('#viewer-image')
  img.removeAttribute('src')
  img.alt = attachment.name
  loadImage(attachment.id).then(
    url => {
      img.src = url
      if (!viewer.open) viewer.showModal()
    },
    error => toast('error', `打不开这张图片：${cleanError(error)}`),
  )
}

async function saveAttachment(attachment) {
  try {
    if (await api.saveAttachment(attachment.id, attachment.name)) toast('info', `已保存「${attachment.name}」`)
  } catch (error) {
    toast('error', `保存失败：${cleanError(error)}`)
  }
}

/** The files a sent message carries: image thumbnails (click to view) and file tiles (click to save). */
function sentAttachments(list) {
  const strip = el('div', 'sent-attachments')
  for (const attachment of list) {
    if (attachment.kind === 'image') {
      const button = el('button', 'tile image')
      button.type = 'button'
      button.title = attachment.name
      button.setAttribute('aria-label', `查看图片：${attachment.name}`)
      const img = el('img')
      img.alt = attachment.name
      button.append(img)
      const show = url => (img.src = url)
      if (imageUrls.has(attachment.id)) show(imageUrls.get(attachment.id))
      else {
        button.load = () => loadImage(attachment.id).then(show, () => button.classList.add('broken'))
        lazyImages.observe(button)
      }
      button.addEventListener('click', () => openViewer(attachment))
      strip.append(button)
    } else {
      const button = el('button', 'tile file')
      button.type = 'button'
      button.title = `${attachment.name} · ${formatSize(attachment.size)}\n点一下保存到电脑`
      button.setAttribute('aria-label', `保存文件：${attachment.name}`)
      button.append(fileIcon(attachment.name), fileLabel(attachment.name))
      button.addEventListener('click', () => saveAttachment(attachment))
      strip.append(button)
    }
  }
  return strip
}

// ------------------------------------------------------------------ item renderers

function renderUser(item) {
  const row = el('div', `row user${item.pending ? ' pending' : ''}`)
  if (item.attachments?.length) row.append(sentAttachments(item.attachments))
  if (item.text) {
    const bubble = el('div', 'bubble')
    bubble.textContent = item.text
    row.append(bubble)
  }
  if (item.pending) row.append(el('div', 'meta', status.phase === 'connected' ? '发送中…' : '等连上后发送'))
  else if (item.deviceId && binding && item.deviceId !== binding.device.id) row.append(el('div', 'meta', '来自另一台设备'))
  return row
}

function renderAssistant(item) {
  const row = el('div', 'row assistant')
  if (item.reasoning) {
    const details = el('details', 'reasoning')
    details.append(el('summary', '', '思考过程'))
    details.append(el('div', 'reasoning-text', item.reasoning))
    row.append(details)
  }
  const body = el('div', 'markdown')
  body.innerHTML = markdown(item.text)
  row.append(body)
  return row
}

function renderTool(item) {
  const failed = item.status === 'failed'
  const row = el('div', `row tool ${item.status === 'running' ? 'running' : 'done'}${failed ? ' failed' : ''}`)
  const details = el('details')
  const summary = el('summary')
  const args = parseArgs(item.args)
  summary.append(
    el('span', 'tool-state', { running: '', done: '✓', failed: '✕', stopped: '–' }[item.status]),
    el('span', 'tool-name', toolLabel(item.name)),
    el('span', 'tool-summary', toolSummary(item.name, args)),
  )
  details.append(summary)
  details.append(el('pre', 'tool-args', argsText(item.name, args)))
  if (item.output !== undefined) details.append(el('pre', 'tool-result', (item.output || '(无输出)') + (item.truncated ? '\n…（输出过长，已截断）' : '')))
  row.append(details)
  return row
}

function cardShell(item, title) {
  const card = el('div', `card ${item.status === 'open' ? 'pending' : item.status}`)
  const head = el('div', 'card-head')
  head.append(el('span', 'card-title', title))
  let badge
  if (item.status === 'answered') {
    const r = item.response?.action
    badge = r === 'cancel' ? '已跳过' : r === 'reject' ? '已拒绝' : r === 'allow' ? '已允许' : '已回答'
    if (item.answeredBy && binding && item.answeredBy !== binding.device.id) badge += '（另一台设备）'
  } else if (item.status === 'canceled') badge = 'agent 不再等待'
  else if (item.status === 'aborted') badge = '已失效'
  if (badge) head.append(el('span', 'card-badge', badge))
  card.append(head)
  return card
}

function renderQuestionCard(item) {
  const row = el('div', 'row')
  const card = cardShell(item, '需要你选择')
  const live = item.status === 'open'
  const questions = item.card.questions
  const picks = questions.map(() => new Set())
  const customs = questions.map(() => '')
  const given = item.response?.action === 'answer' ? item.response.answers : []

  questions.forEach((question, index) => {
    const block = el('div', 'question')
    if (question.header) block.append(el('div', 'question-header', question.header))
    block.append(el('div', 'question-text', question.question))
    if (question.detail) block.append(el('div', 'question-detail', question.detail))
    const previous = given.find(a => a.id === question.id)
    const options = el('div', 'options')
    for (const option of question.options ?? []) {
      const button = el('button', 'option')
      button.type = 'button'
      button.append(el('span', 'option-label', option.label))
      if (option.description) button.append(el('span', 'option-description', option.description))
      if (previous?.selected?.includes(option.label)) button.classList.add('selected')
      button.disabled = !live
      button.addEventListener('click', () => {
        const set = picks[index]
        if (question.multiSelect) set.has(option.label) ? set.delete(option.label) : set.add(option.label)
        else {
          set.clear()
          set.add(option.label)
        }
        for (const sibling of options.children) sibling.classList.toggle('selected', set.has(sibling.firstChild.textContent))
        submit.disabled = !ready()
        // A single single-choice question answers on click.
        if (!question.multiSelect && questions.length === 1 && !customs[index]) send()
      })
      options.append(button)
    }
    block.append(options)
    if (live) {
      const custom = el('input', 'custom')
      custom.placeholder = question.options?.length ? '或者输入别的回答…' : '输入你的回答…'
      custom.addEventListener('input', () => {
        customs[index] = custom.value.trim()
        submit.disabled = !ready()
      })
      custom.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing && ready()) send()
      })
      block.append(custom)
    } else if (previous?.custom) {
      block.append(el('div', 'custom-answer', `回答：${previous.custom}`))
    }
    card.append(block)
  })

  const ready = () => questions.every((_, i) => picks[i].size > 0 || customs[i])
  const send = () =>
    answer(item.card.id, {
      action: 'answer',
      answers: questions.map((q, i) => (customs[i] ? { id: q.id, selected: [...picks[i]], custom: customs[i] } : { id: q.id, selected: [...picks[i]] })),
    })

  const submit = el('button', 'primary', '提交')
  submit.type = 'button'
  submit.disabled = true
  submit.addEventListener('click', send)
  if (live) {
    const actions = el('div', 'card-actions')
    const skip = el('button', 'ghost', '跳过')
    skip.type = 'button'
    skip.addEventListener('click', () => answer(item.card.id, { action: 'cancel' }))
    actions.append(skip, submit)
    card.append(actions)
  }
  row.append(card)
  return row
}

function renderApprovalCard(item) {
  const row = el('div', 'row')
  const card = cardShell(item, '需要你批准')
  card.classList.add('approval')
  const tool = item.card.toolName
  const isEmail = EMAIL_TOOLS.has(tool)
  // Circle's connector tools ask in plain words ("移到垃圾箱：「…」"); Auto review's reasons are English.
  const ownReason = tool?.startsWith('gmail_') && item.card.reason && !item.card.reason.startsWith('Auto review')
  card.append(el('div', 'approval-tool', toolLabel(tool)))
  if (isEmail && item.card.args) card.append(emailPreview(parseArgs(item.card.args)))
  else if (ownReason) card.append(el('div', 'approval-summary', item.card.reason))
  else if (item.card.args) card.append(el('pre', 'tool-args approval-args', argsText(tool, parseArgs(item.card.args))))
  if (item.card.reason && !ownReason) card.append(el('div', 'approval-reason', item.card.reason))
  if (item.status === 'open') {
    const actions = el('div', 'card-actions')
    const reject = el('button', 'ghost', '拒绝')
    reject.type = 'button'
    reject.addEventListener('click', () => answer(item.card.id, { action: 'reject' }))
    const allow = el('button', 'primary', { gmail_send: '发送', gmail_draft: '存草稿', gmail_trash: '删除' }[tool] ?? '允许这一次')
    allow.type = 'button'
    allow.addEventListener('click', () => answer(item.card.id, { action: 'allow' }))
    actions.append(reject, allow)
    card.append(actions)
  }
  row.append(card)
  return row
}

function noticeText(item) {
  switch (item.code) {
    case 'turn_aborted':
      return '已停止。'
    case 'turn_failed':
      return `这一轮失败了 [${item.data?.code ?? ''}]：${item.data?.message ?? item.text}`
    case 'turn_max_tokens':
      return '回复太长，被截断了。'
    case 'backlog_dropped':
      return `服务器断开期间丢了 ${item.data?.count ?? '一些'} 条 agent 更新。`
    case 'delivery_failed':
      return `有一条消息没能送到 agent：${item.data?.reason ?? ''}`
    default:
      return item.text
  }
}

function renderItem(item) {
  switch (item.kind) {
    case 'user':
      return renderUser(item)
    case 'assistant':
      return renderAssistant(item)
    case 'tool':
      // The question card right after it is the visible form of this call.
      return item.name === 'ask_user_question' ? null : renderTool(item)
    case 'card':
      return item.card.kind === 'approval' ? renderApprovalCard(item) : renderQuestionCard(item)
    case 'notice':
      return el('div', `row notice ${item.level === 'info' ? '' : item.level === 'error' ? 'error' : 'warn'}`, noticeText(item))
    default:
      return null
  }
}

// ------------------------------------------------------------------ list management

function place(item, { scroll = true } = {}) {
  const stick = nearBottom()
  const previous = nodes.get(item.key)
  const node = renderItem(item)
  if (node) {
    node.dataset.key = item.key
    node.title = timeOf(item.time)
    if (previous?.querySelector('details[open]') && node.querySelector('details')) node.querySelector('details').open = true
  }
  if (previous && node) previous.replaceWith(node)
  else if (previous) previous.remove()
  else if (node) conversation.append(node)
  if (node) nodes.set(item.key, node)
  else nodes.delete(item.key)
  $('#empty').hidden = nodes.size > 0
  if (scroll && (stick || (item.kind === 'user' && item.pending) || (item.kind === 'card' && item.status === 'open'))) toBottom()
}

function resetItems(items) {
  for (const node of nodes.values()) node.remove()
  nodes.clear()
  for (const item of items) place(item, { scroll: false })
  $('#empty').hidden = nodes.size > 0
  scroller.scrollTop = scroller.scrollHeight
}

// ------------------------------------------------------------------ views and status

function showView() {
  const setup = !binding
  $('#welcome').hidden = !setup
  for (const id of ['#scroller', '#composer', '#hint']) $(id).hidden = setup
  $('#open-settings').hidden = setup
  $('#status').hidden = setup
  if (setup) {
    const form = $('#setup-form')
    if (!form.address.value) form.address.value = defaults.address ?? ''
    if (!form.name.value) form.name.value = defaults.deviceName ?? ''
    void probe(true)
  }
}

const agentLabel = agent =>
  ({
    offline: 'agent 离线',
    starting: 'agent 启动中…',
    idle: '在线',
    running: '正在处理',
    restarting: 'agent 重启中…',
    unavailable: 'agent 不可用',
  })[agent.state] ?? agent.state

function updateStatus(next) {
  status = next
  clearInterval(tick)
  const box = $('#status')
  const text = box.querySelector('.status-text')
  let state = 'connecting'
  let label = '连接中…'
  let banner = ''
  let bannerLevel = 'warn'
  switch (status.phase) {
    case 'connected':
      state = status.agent.state === 'idle' || status.agent.state === 'running' ? 'connected' : 'degraded'
      label = agentLabel(status.agent)
      if (status.agent.state === 'offline') banner = 'agent 容器没有连上服务器。消息会先排队，等它回来再处理。'
      if (status.agent.state === 'unavailable') {
        banner = `agent 不可用：${status.agent.detail ?? ''}`
        bannerLevel = 'error'
      }
      break
    case 'reconnecting': {
      state = 'disconnected'
      const render = () => {
        const left = Math.max(0, Math.ceil((status.nextRetryAt - Date.now()) / 1000))
        text.textContent = left > 0 ? `${status.detail ?? '连接断开'}，${left} 秒后重试` : '正在重连…'
      }
      tick = setInterval(render, 1000)
      label = ''
      render()
      break
    }
    case 'needs-attention':
      state = 'error'
      label = '需要处理'
      break
  }
  box.dataset.state = state
  if (label) text.textContent = label
  box.title = binding ? `${binding.baseUrl} · ${status.phase === 'connected' ? (status.agent.model ?? '') : ''}` : ''
  $('#reconnect').hidden = status.phase !== 'reconnecting'
  $('#banner').hidden = !banner
  $('#banner').dataset.level = bannerLevel
  $('#banner .banner-text').textContent = banner

  const running = status.phase === 'connected' && status.agent.state === 'running'
  $('#working').hidden = !running
  $('#stop').hidden = !running
  if (running) toBottom()

  const attention = $('#attention')
  attention.hidden = status.phase !== 'needs-attention'
  attention.textContent = status.phase === 'needs-attention' ? (status.detail ?? '需要重新配对。') : ''
  // Pending bubbles say "sending" vs "waiting for connection".
  for (const node of nodes.values()) {
    if (node.classList.contains('pending')) node.querySelector('.meta').textContent = status.phase === 'connected' ? '发送中…' : '等连上后发送'
  }
}

function toast(level, text) {
  const node = el('div', `toast ${level}`, text)
  $('#toasts').append(node)
  setTimeout(() => node.classList.add('leaving'), 5000)
  setTimeout(() => node.remove(), 5600)
}

// ------------------------------------------------------------------ setup

async function probe(quiet) {
  const form = $('#setup-form')
  const result = $('#probe-result')
  const address = form.address.value.trim()
  if (!address) return
  result.className = 'field-hint'
  result.textContent = '检查中…'
  try {
    const { baseUrl, info, insecure } = await api.probe(address)
    result.className = `field-hint ${insecure ? 'warn' : 'ok'}`
    result.textContent =
      `✓ 找到 Circle 服务器（${info.mode === 'single-user' ? '自部署' : '云'}，版本 ${info.version}）` +
      (insecure ? `。注意：${baseUrl} 用的是未加密的 http，配对码和对话会明文传输。` : '')
  } catch (error) {
    result.className = `field-hint ${quiet ? '' : 'bad'}`
    result.textContent = quiet ? '' : cleanError(error)
  }
}

const cleanError = error => String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

$('#probe').addEventListener('click', () => probe(false))
$('#setup-form').address.addEventListener('change', () => probe(false))
$('#setup-form').addEventListener('submit', async event => {
  event.preventDefault()
  const form = event.target
  const button = $('#pair-button')
  const errorBox = $('#setup-error')
  errorBox.hidden = true
  button.disabled = true
  button.textContent = '连接中…'
  try {
    const next = await api.pair(form.address.value, form.code.value, form.name.value)
    form.code.value = ''
    binding = next.binding
    resetItems(next.items)
    showView()
    updateStatus(next.status)
    input.focus()
  } catch (error) {
    errorBox.textContent = cleanError(error)
    errorBox.hidden = false
  } finally {
    button.disabled = false
    button.textContent = '连接'
  }
})

// ------------------------------------------------------------------ conversation actions

async function answer(cardId, response) {
  try {
    await api.answer(cardId, response)
  } catch (error) {
    toast('error', cleanError(error))
  }
}

/**
 * Files added to the message being written. Each uploads right away:
 * { file, name, size, type, isImage, url?, status: 'uploading' | 'ready' | 'failed', attachment?, error? }
 */
let drafts = []

function addFiles(files) {
  if (!binding) return
  for (const file of files) {
    if (drafts.length >= MAX_FILES) {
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
    const draft = { file, name: file.name || 'file', size: file.size, type: file.type, isImage: IMAGE_TYPES.has(file.type), status: 'uploading' }
    if (draft.isImage) draft.url = URL.createObjectURL(file)
    drafts.push(draft)
    void upload(draft)
  }
  renderTray()
}

async function upload(draft) {
  draft.status = 'uploading'
  renderTray()
  try {
    const attachment = await api.upload(await draft.file.arrayBuffer(), draft.name, draft.type)
    if (!drafts.includes(draft)) return // removed while uploading
    draft.attachment = attachment
    draft.status = 'ready'
    if (draft.url && attachment.kind === 'image') imageUrls.set(attachment.id, draft.url)
  } catch (error) {
    if (!drafts.includes(draft)) return
    draft.status = 'failed'
    draft.error = cleanError(error)
    toast('error', `「${draft.name}」没有传上去：${draft.error}`)
  }
  renderTray()
}

function removeDraft(draft) {
  drafts = drafts.filter(d => d !== draft)
  if (draft.url) URL.revokeObjectURL(draft.url)
  if (draft.attachment) imageUrls.delete(draft.attachment.id)
  renderTray()
  input.focus()
}

function renderTray() {
  const tray = $('#tray')
  tray.hidden = drafts.length === 0
  tray.replaceChildren(...drafts.map(draftTile))
  syncSend()
}

function draftTile(draft) {
  const tile = el('div', `tile ${draft.isImage ? 'image' : 'file'} ${draft.status}`)
  tile.title = draft.status === 'failed' ? `${draft.name}：${draft.error}\n点一下重试` : `${draft.name} · ${formatSize(draft.size)}`
  if (draft.isImage) {
    const img = el('img')
    img.src = draft.url
    img.alt = draft.name
    tile.append(img)
  } else {
    tile.append(fileIcon(draft.name), fileLabel(draft.name))
  }
  if (draft.status === 'uploading') tile.append(el('span', 'tile-spinner'))
  if (draft.status === 'failed') {
    tile.append(el('span', 'tile-failed', '重试'))
    tile.addEventListener('click', () => void upload(draft))
  }
  const remove = el('button', 'tile-remove')
  remove.type = 'button'
  remove.innerHTML = CLOSE_ICON
  remove.title = '移除'
  remove.setAttribute('aria-label', `移除 ${draft.name}`)
  remove.addEventListener('click', event => {
    event.stopPropagation()
    removeDraft(draft)
  })
  tile.append(remove)
  return tile
}

/** The send button is live when there is something to send and every file is uploaded. */
function syncSend() {
  const send = $('#send')
  const uploading = drafts.some(d => d.status === 'uploading')
  const failed = drafts.some(d => d.status === 'failed')
  send.disabled = uploading || failed || (!input.value.trim() && drafts.length === 0)
  send.title = uploading ? '附件还在上传' : failed ? '有附件没传上去：重试或移除它' : '发送'
}

async function submitPrompt() {
  const text = input.value.trim()
  if (drafts.some(d => d.status !== 'ready')) return
  if (!text && drafts.length === 0) return
  const sending = drafts
  input.value = ''
  drafts = []
  renderTray()
  autosize()
  try {
    await api.send(text, sending.map(d => d.attachment))
  } catch (error) {
    input.value = text
    drafts = sending
    renderTray()
    autosize()
    toast('error', `发送失败：${cleanError(error)}`)
  }
}

function autosize() {
  input.style.height = 'auto'
  input.style.height = `${Math.min(input.scrollHeight, 220)}px`
  syncSend()
}

$('#composer').addEventListener('submit', event => {
  event.preventDefault()
  void submitPrompt()
})
input.addEventListener('input', autosize)
input.addEventListener('paste', event => {
  const files = [...(event.clipboardData?.files ?? [])]
  if (files.length === 0) return
  event.preventDefault()
  addFiles(files)
})
$('#attach').addEventListener('click', () => $('#file-input').click())
$('#file-input').addEventListener('change', event => {
  addFiles([...event.target.files])
  event.target.value = ''
  input.focus()
})

// Drag files anywhere onto the window. Always swallow file drops: Chromium would open the file.
let dragDepth = 0
const carriesFiles = event => [...(event.dataTransfer?.types ?? [])].includes('Files')
const canDrop = () => Boolean(binding) && !dialog.open
window.addEventListener('dragenter', event => {
  if (!carriesFiles(event)) return
  event.preventDefault()
  dragDepth += 1
  $('#drop-overlay').hidden = !canDrop()
})
window.addEventListener('dragover', event => {
  if (!carriesFiles(event)) return
  event.preventDefault()
  event.dataTransfer.dropEffect = canDrop() ? 'copy' : 'none'
})
window.addEventListener('dragleave', event => {
  if (!carriesFiles(event)) return
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) $('#drop-overlay').hidden = true
})
window.addEventListener('drop', event => {
  if (!carriesFiles(event)) return
  event.preventDefault()
  dragDepth = 0
  $('#drop-overlay').hidden = true
  if (!canDrop()) return
  addFiles([...event.dataTransfer.files])
  input.focus()
})

$('#viewer-close').addEventListener('click', () => $('#viewer').close())
// A click outside the picture (on the backdrop) closes the viewer.
$('#viewer').addEventListener('click', event => {
  if (event.target === event.currentTarget) event.currentTarget.close()
})
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    void submitPrompt()
  }
})
$('#stop').addEventListener('click', async () => {
  try {
    await api.abort()
  } catch (error) {
    toast('error', cleanError(error))
  }
})
$('#reconnect').addEventListener('click', () => api.reconnect())

// ------------------------------------------------------------------ settings

const dialog = $('#settings')
const panes = [...dialog.querySelectorAll('.pane')]
const navItems = [...dialog.querySelectorAll('.nav-item[data-pane]')]
let currentPane = 'general'
/** Last fetched catalog (null while loading, an Error when it failed). */
let connectorList = null
/** An authorization waiting in the browser: { id, previous, until, timer }. */
let connecting = null
/** The connector whose page is open (its id), or null for the list. */
let connectorDetail = null

const platformLabel = platform =>
  ({ macos: 'macOS', darwin: 'macOS', windows: 'Windows', win32: 'Windows', linux: 'Linux', ios: 'iOS', android: 'Android', cli: '终端' })[platform] ?? platform

function showPane(name) {
  currentPane = name
  connectorDetail = null
  for (const item of navItems) {
    if (item.dataset.pane === name) item.setAttribute('aria-current', 'page')
    else item.removeAttribute('aria-current')
  }
  for (const pane of panes) pane.hidden = pane.dataset.pane !== name
  syncHead()
  if (name === 'general') void loadGeneral()
  if (name === 'connectors') void loadConnectors()
  if (name === 'devices') void loadDevices()
}
for (const item of navItems) item.addEventListener('click', () => showPane(item.dataset.pane))

/** Pane title, or the open connector's name with a back button. */
function syncHead() {
  const detail = currentPane === 'connectors' && connectorDetail !== null
  const c = detail && Array.isArray(connectorList) ? connectorList.find(x => x.id === connectorDetail) : undefined
  $('#pane-back').hidden = !detail
  $('#pane-title').textContent = detail ? (c?.name ?? '') : (panes.find(pane => pane.dataset.pane === currentPane)?.dataset.title ?? '')
}
$('#pane-back').addEventListener('click', () => {
  connectorDetail = null
  renderConnectors()
  $('#connector-search').focus()
})

async function loadGeneral() {
  if (!binding) return
  $('#s-address').textContent = binding.baseUrl
  $('#s-server').textContent = binding.serverId
  $('#s-device').textContent = binding.device.name
  try {
    const { info } = await api.probe(binding.baseUrl)
    $('#s-version').textContent = `circle-gateway ${info.version} · 协议 v${info.protocol}`
  } catch {
    $('#s-version').textContent = '暂时读不到'
  }
}

// ---- connectors

const CONNECTOR_ICONS = {
  gmail:
    '<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="3" y="6.5" width="26" height="19" rx="3.5" fill="#dbe7fb"/><path d="M4.8 9.2 16 17.4 27.2 9.2" fill="none" stroke="#c5221f" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><rect x="3" y="6.5" width="26" height="19" rx="3.5" fill="none" stroke="#5f6368" stroke-width="1.5"/></svg>',
  default:
    '<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="6" y="6" width="20" height="20" rx="5" fill="none" stroke="#80868b" stroke-width="2"/></svg>',
}
const PROVIDERS = { google: 'Google' }
const MORE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>'
let openMenu = null

function connectorIcon(id) {
  const icon = el('span', 'conn-icon')
  icon.innerHTML = CONNECTOR_ICONS[id] ?? CONNECTOR_ICONS.default
  return icon
}

async function loadConnectors() {
  if (connectorList === null || connectorList instanceof Error) renderConnectors()
  try {
    connectorList = await api.connectors()
  } catch (error) {
    connectorList = error instanceof Error ? error : new Error(String(error))
  }
  renderConnectors()
}
$('#connector-search').addEventListener('input', () => renderConnectors())

function renderConnectors() {
  closeMenu()
  const body = $('#connectors-body')
  const opened = Array.isArray(connectorList) ? connectorList.find(c => c.id === connectorDetail) : undefined
  if (Array.isArray(connectorList) && !opened) connectorDetail = null
  dialog.querySelector('.pane[data-pane="connectors"] .search').hidden = connectorDetail !== null
  syncHead()
  if (connectorList === null) return body.replaceChildren(el('div', 'empty', '加载中…'))
  if (connectorList instanceof Error) return body.replaceChildren(el('div', 'empty', `读取失败：${cleanError(connectorList)}`))
  if (opened) return renderConnectorDetail(opened)
  const query = $('#connector-search').value.trim().toLowerCase()
  const matches = c => !query || `${c.id} ${c.name} ${c.description} ${c.account ?? ''}`.toLowerCase().includes(query)
  const mine = connectorList.filter(c => c.status !== 'disconnected' && matches(c))
  const rest = connectorList.filter(c => c.status === 'disconnected' && matches(c))

  const parts = [el('h4', 'conn-section', '你的连接器')]
  if (mine.length) {
    const list = el('ul', 'conn-list')
    list.append(...mine.map(connectedRow))
    parts.push(list)
  } else {
    parts.push(el('p', 'conn-empty', query ? '没有匹配的连接器。' : '还没有连接任何服务。'))
  }
  parts.push(el('h4', 'conn-section', '可以连接'))
  if (rest.length) {
    const grid = el('ul', 'conn-list conn-grid')
    grid.append(...rest.map(availableRow))
    parts.push(grid)
  } else {
    parts.push(el('p', 'conn-empty', query ? '没有匹配的连接器。' : '能连的都连上了。'))
  }
  if (connecting) parts.push(pendingHint())
  parts.push(el('p', 'muted small conn-note', '连接后，授权留在服务器上；agent 用到时才拿一个短期令牌。更多连接器会陆续加入。'))
  body.replaceChildren(...parts)
}

/** A row: icon, then name / lines, then actions on the right; the divider starts at the text. Opens the connector's page. */
function connRow(c, lines, actions) {
  const li = el('li', 'conn-row clickable')
  const main = el('div', 'conn-main')
  const info = el('div', 'conn-info')
  const name = el('button', 'conn-name', c.name)
  name.type = 'button'
  name.setAttribute('aria-label', `${c.name}：权限和设置`)
  info.append(name, ...lines)
  li.addEventListener('click', event => {
    if (event.target.closest('.conn-actions')) return
    openConnector(c.id)
  })
  const side = el('div', 'conn-actions')
  side.append(...actions)
  main.append(info, side)
  li.append(connectorIcon(c.id), main)
  return li
}

const metaLine = (...bits) => el('div', 'conn-meta', bits.filter(Boolean).join(' · '))

function waitingBadge() {
  const badge = el('span', 'conn-waiting')
  badge.append(el('span', 'mini-spinner'), el('span', '', '等待授权…'))
  return badge
}

function connectedRow(c) {
  const lines = []
  if (c.status === 'expired') {
    const meta = el('div', 'conn-meta')
    meta.append(el('span', 'tag warn', '授权已失效'), ` ${c.account ?? ''} · 需要重新连接`)
    lines.push(meta)
  } else if (c.outdated) {
    const meta = el('div', 'conn-meta')
    meta.append(el('span', 'tag warn', '需要重新授权'), ` ${c.account ?? ''} · 才能用新功能`)
    lines.push(meta)
  } else {
    lines.push(metaLine(c.account, c.connectedAt ? `连接于 ${timeOf(c.connectedAt)}` : ''))
  }
  const actions = connecting?.id === c.id ? [waitingBadge()] : [moreButton(c)]
  return connRow(c, lines, actions)
}

function availableRow(c) {
  const lines = [el('div', 'conn-desc', c.description), metaLine('连接器', PROVIDERS[c.provider] ?? c.provider)]
  let action
  if (connecting?.id === c.id) {
    action = waitingBadge()
  } else if (!c.available) {
    action = el('span', 'tag', '未配置')
    action.title = '服务器还没配置 Google OAuth 客户端（见 circle-gateway 的 README）'
  } else {
    action = el('button', 'link', '连接')
    action.type = 'button'
    action.disabled = Boolean(connecting)
    action.addEventListener('click', () => startConnect(c))
  }
  return connRow(c, lines, [action])
}

function moreButton(c) {
  const wrap = el('span', 'menu-anchor')
  const button = el('button', 'icon more')
  button.type = 'button'
  button.innerHTML = MORE_ICON
  button.setAttribute('aria-label', `${c.name} 的更多操作`)
  button.setAttribute('aria-haspopup', 'menu')
  button.addEventListener('click', event => {
    event.stopPropagation()
    if (openMenu?.anchor === wrap) return closeMenu()
    closeMenu()
    const menu = el('div', 'menu')
    menu.setAttribute('role', 'menu')
    const item = (label, cls, run) => {
      const b = el('button', cls, label)
      b.type = 'button'
      b.setAttribute('role', 'menuitem')
      b.addEventListener('click', () => {
        closeMenu()
        run()
      })
      menu.append(b)
    }
    item('权限和设置', '', () => openConnector(c.id))
    if (c.available) item(c.status === 'expired' || c.outdated ? '重新连接' : '换个账号连接', '', () => startConnect(c))
    item('断开', 'danger', () => disconnect(c))
    wrap.append(menu)
    openMenu = { anchor: wrap, menu }
    menu.querySelector('button')?.focus()
  })
  wrap.append(button)
  return wrap
}

function openConnector(id) {
  connectorDetail = id
  renderConnectors()
  $('#pane-back').focus()
}

const POLICY_LABELS = { allow: '允许', ask: '先问我', deny: '不允许' }

function actionButton(label, cls, run) {
  const button = el('button', cls, label)
  button.type = 'button'
  button.disabled = Boolean(connecting)
  button.addEventListener('click', run)
  return button
}

/** One connector's page: account, then every tool with its permission, reads first. */
function renderConnectorDetail(c) {
  const parts = []
  const head = el('div', 'conn-head')
  const info = el('div', 'conn-info')
  info.append(el('div', 'conn-name', c.name), el('div', 'conn-desc', c.description))
  const status = el('div', 'conn-meta')
  if (c.status === 'expired') status.append(el('span', 'tag warn', '授权已失效'), ` ${c.account ?? ''}`)
  else if (c.status === 'connected') status.textContent = [c.account, c.connectedAt ? `连接于 ${timeOf(c.connectedAt)}` : ''].filter(Boolean).join(' · ')
  else status.textContent = c.available ? '还没连接' : '服务器还没配置 OAuth 客户端（见 circle-gateway 的 README）'
  info.append(status)
  const actions = el('div', 'conn-actions')
  if (connecting?.id === c.id) {
    actions.append(waitingBadge())
  } else {
    if (c.available && c.status === 'disconnected') actions.append(actionButton('连接', 'primary small', () => startConnect(c)))
    // An outdated grant gets its own "重新授权" notice below instead.
    if (c.available && c.status !== 'disconnected' && !c.outdated) actions.append(actionButton('重新连接', 'ghost small', () => startConnect(c)))
    if (c.status !== 'disconnected') actions.append(actionButton('断开', 'ghost small danger', () => disconnect(c)))
  }
  head.append(connectorIcon(c.id), info, actions)
  parts.push(head)

  if (c.outdated && connecting?.id !== c.id) {
    const notice = el('div', 'conn-notice')
    notice.append(el('span', '', `${c.name} 加了新功能（比如写草稿、整理和删除邮件），需要重新授权一次才能用。没授权的功能 agent 暂时看不到。`))
    notice.append(actionButton('重新授权', 'primary small', () => startConnect(c)))
    parts.push(notice)
  }
  if (connecting) parts.push(pendingHint())

  for (const [title, pick] of [
    ['读取权限', tool => tool.access === 'read'],
    ['写入和删除权限', tool => tool.access !== 'read'],
  ]) {
    const tools = (c.tools ?? []).filter(pick)
    if (!tools.length) continue
    parts.push(el('h4', 'conn-section', title))
    const list = el('ul', 'perm-list')
    list.append(...tools.map(tool => policyRow(c, tool)))
    parts.push(list)
  }
  parts.push(el('p', 'muted small conn-note', '设为「允许」的写入和删除，仍会先经过自动审查，看起来可疑的操作还是会问你。设为「不允许」的功能，agent 看不到。'))
  $('#connectors-body').replaceChildren(...parts)
}

function policyRow(c, tool) {
  const li = el('li', 'perm-row')
  const text = el('div', 'perm-text')
  text.append(el('div', 'perm-title', tool.title), el('div', 'perm-desc', tool.description))
  const select = el('select', 'policy')
  select.setAttribute('aria-label', `${tool.title}：权限`)
  for (const [value, label] of Object.entries(POLICY_LABELS)) {
    const option = el('option', '', label)
    option.value = value
    select.append(option)
  }
  select.value = tool.policy
  select.addEventListener('change', async () => {
    select.disabled = true
    try {
      const updated = await api.setToolPolicy(c.id, tool.name, select.value)
      connectorList = connectorList.map(x => (x.id === updated.id ? updated : x))
      renderConnectors()
      dialog.querySelector(`select.policy[data-tool="${tool.name}"]`)?.focus()
    } catch (error) {
      select.value = tool.policy
      select.disabled = false
      toast('error', cleanError(error))
    }
  })
  select.dataset.tool = tool.name
  li.append(text, select)
  return li
}

function closeMenu() {
  openMenu?.menu.remove()
  openMenu = null
}
dialog.addEventListener('click', () => closeMenu())
dialog.addEventListener('keydown', event => {
  if (event.key === 'Escape' && openMenu) {
    event.preventDefault()
    closeMenu()
  }
})

async function disconnect(c) {
  if (!confirm(`断开 ${c.name}？服务器会撤销授权，agent 之后就用不了它了。`)) return
  try {
    await api.disconnect(c.id)
    toast('info', `${c.name} 已断开`)
  } catch (error) {
    toast('error', cleanError(error))
  }
  await loadConnectors()
}

function pendingHint() {
  const hint = el('div', 'pending-hint')
  hint.append(el('span', '', '已经在浏览器里打开了授权页面。授权完成后这里会自动更新。'))
  const cancel = el('button', 'ghost small', '取消')
  cancel.type = 'button'
  cancel.addEventListener('click', () => stopConnecting())
  hint.append(cancel)
  return hint
}

async function startConnect(c) {
  if (connecting) return
  try {
    const started = await api.connect(c.id)
    connecting = { id: c.id, name: c.name, previous: c.connectedAt ?? 0, until: Date.now() + Math.max(started.expiresAt - Date.now(), 60_000) }
    renderConnectors()
    pollConnect()
  } catch (error) {
    toast('error', cleanError(error))
  }
}

function stopConnecting() {
  clearTimeout(connecting?.timer)
  connecting = null
  renderConnectors()
}

/** Polls the catalog until the grant shows up (the browser finishes it on the server). */
function pollConnect() {
  if (!connecting) return
  connecting.timer = setTimeout(async () => {
    const waiting = connecting
    if (!waiting) return
    try {
      connectorList = await api.connectors()
      const c = connectorList.find(x => x.id === waiting.id)
      if (c?.status === 'connected' && (c.connectedAt ?? 0) !== waiting.previous) {
        connecting = null
        toast('info', `${c.name} 已连接${c.account ? `（${c.account}）` : ''}`)
        renderConnectors()
        return
      }
    } catch {
      // keep waiting; the server may be restarting
    }
    if (connecting !== waiting) return
    if (Date.now() > waiting.until) {
      connecting = null
      toast('warning', `${waiting.name} 的授权超时了，需要的话再点一次连接。`)
      renderConnectors()
      return
    }
    if (openMenu === null) renderConnectors()
    pollConnect()
  }, 2000)
}

// ---- devices

async function loadDevices() {
  const list = $('#devices')
  list.replaceChildren(el('li', 'muted', '加载中…'))
  try {
    const devices = await api.devices()
    list.replaceChildren(
      ...devices.map(device => {
        const li = el('li', `device${device.current ? ' current' : ''}`)
        const info = el('div', 'device-info')
        const name = el('div', 'device-name')
        name.append(el('span', 'device-label', device.name))
        if (device.current) name.append(el('span', 'chip', '这台设备'))
        info.append(name)
        info.append(
          el(
            'span',
            'device-meta',
            [platformLabel(device.platform), device.lastSeenAt ? `最近在线 ${timeOf(device.lastSeenAt)}` : `添加于 ${timeOf(device.createdAt)}`]
              .filter(Boolean)
              .join(' · '),
          ),
        )
        li.append(info)
        if (!device.current) {
          const revoke = el('button', 'ghost danger small', '移除')
          revoke.type = 'button'
          revoke.addEventListener('click', async () => {
            if (!confirm(`移除「${device.name}」？它会立刻断开，需要重新配对才能再用。`)) return
            try {
              await api.revoke(device.id)
              await loadDevices()
            } catch (error) {
              toast('error', cleanError(error))
            }
          })
          li.append(revoke)
        }
        return li
      }),
    )
  } catch (error) {
    list.replaceChildren(el('li', 'muted', `读取失败：${cleanError(error)}`))
  }
}

$('#open-settings').addEventListener('click', () => {
  if (!binding) return
  dialog.showModal()
  // showModal focuses the first menu item and Chromium draws its focus ring; start on the dialog instead.
  dialog.focus()
  showPane(currentPane)
})
$('#settings-close').addEventListener('click', () => dialog.close())
$('#sign-out').addEventListener('click', async () => {
  if (!confirm('退出这台设备？服务器上会移除它，本机的对话缓存也会清掉。agent 里的对话不受影响。')) return
  stopConnecting()
  const next = await api.signOut()
  dialog.close()
  for (const draft of drafts) if (draft.url) URL.revokeObjectURL(draft.url)
  drafts = []
  renderTray()
  binding = next.binding
  connectorList = null
  resetItems([])
  showView()
  updateStatus(next.status)
})

// ------------------------------------------------------------------ wiring

api.onItems(changed => {
  for (const item of changed) place(item)
})
api.onReset(items => resetItems(items))
api.onStatus(updateStatus)
api.onToast(t => toast(t.level, t.text))
api.onBinding(next => {
  binding = next
  showView()
})

api.state().then(initial => {
  binding = initial.binding
  defaults = initial.defaults
  resetItems(initial.items)
  showView()
  updateStatus(initial.status)
  if (binding) input.focus()
})
