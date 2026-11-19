// Renderer: draws the transcript items and cards the main process sends, and turns clicks into
// answers. All protocol work happens in the main process (see src/main.js).
'use strict'

const api = window.circle
const $ = selector => document.querySelector(selector)
const conversation = $('#conversation')
const scroller = $('#scroller')
const input = $('#input')
const nodes = new Map()
let status = { connection: 'idle', agent: 'idle' }
let settings = {}
let items = new Map()
document.body.dataset.platform = api.platform

// ---------- helpers ----------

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

const timeOf = ms => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120
const toBottom = () => requestAnimationFrame(() => (scroller.scrollTop = scroller.scrollHeight))

const toolSummary = item => {
  const args = item.args ?? {}
  if (item.name === 'bash' && args.command) return args.description ? `${args.description}` : args.command
  return args.description ?? args.path ?? args.file_path ?? args.query ?? args.url ?? ''
}

const toolLabel = name =>
  ({ bash: '运行命令', read: '读取文件', write: '写入文件', str_replace_editor: '编辑文件', web_search: '搜索网页', web_fetch: '读取网页' })[name] ?? name

// ---------- item renderers ----------

function renderUser(item) {
  const row = el('div', `row user${item.pending ? ' pending' : ''}`)
  const bubble = el('div', 'bubble')
  bubble.textContent = item.text
  row.append(bubble)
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
  if (item.text) {
    const body = el('div', 'markdown')
    body.innerHTML = markdown(item.text)
    row.append(body)
  }
  return row
}

function renderTool(item) {
  const row = el('div', `row tool ${item.status}${item.isError ? ' failed' : ''}`)
  const details = el('details')
  const summary = el('summary')
  const state = el('span', 'tool-state')
  state.textContent = item.status === 'running' ? '' : item.isError ? '✕' : item.status === 'stopped' ? '–' : '✓'
  summary.append(state, el('span', 'tool-name', toolLabel(item.name)), el('span', 'tool-summary', toolSummary(item)))
  details.append(summary)
  const args = item.args ?? {}
  if (item.name === 'bash' && args.command) details.append(el('pre', 'tool-args', `$ ${args.command}`))
  else details.append(el('pre', 'tool-args', JSON.stringify(args, null, 2)))
  if (item.result !== undefined) details.append(el('pre', 'tool-result', item.result || '(无输出)'))
  row.append(details)
  return row
}

function cardShell(item, title) {
  const card = el('div', `card ${item.status}`)
  const head = el('div', 'card-head')
  head.append(el('span', 'card-title', title))
  const badge = { answered: '已回答', declined: '已拒绝', expired: '已失效', withdrawn: 'agent 已撤回' }[item.status]
  if (badge) head.append(el('span', 'card-badge', badge))
  card.append(head)
  return card
}

function renderQuestion(item) {
  const row = el('div', 'row')
  const card = cardShell(item, '需要你选择')
  const live = item.status === 'pending'
  const picks = item.questions.map(() => new Set())
  const customs = item.questions.map(() => '')
  const answered = item.answer?.answers ?? []

  item.questions.forEach((question, index) => {
    const block = el('div', 'question')
    if (question.header) block.append(el('div', 'question-header', question.header))
    block.append(el('div', 'question-text', question.question ?? question.id))
    const previous = answered.find(answer => answer.id === question.id)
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
        if (question.multiSelect) {
          set.has(option.label) ? set.delete(option.label) : set.add(option.label)
        } else {
          set.clear()
          set.add(option.label)
        }
        for (const sibling of options.children) sibling.classList.toggle('selected', set.has(sibling.firstChild.textContent))
        submit.disabled = !ready()
        // A single single-choice question answers on click, like a native card.
        if (!question.multiSelect && item.questions.length === 1 && !customs[index]) send()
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
        if (event.key === 'Enter' && ready()) send()
      })
      block.append(custom)
    } else if (previous?.custom) {
      block.append(el('div', 'custom-answer', `回答：${previous.custom}`))
    }
    card.append(block)
  })

  const ready = () => item.questions.some((_, i) => picks[i].size > 0 || customs[i])
  const send = () => {
    const answers = item.questions.map((question, i) => {
      if (customs[i] && !question.multiSelect) return { id: question.id, selected: [], custom: customs[i] }
      return customs[i]
        ? { id: question.id, selected: [...picks[i]], custom: customs[i] }
        : { id: question.id, selected: [...picks[i]] }
    })
    void answer(item.key, { answers })
  }

  const actions = el('div', 'card-actions')
  const skip = el('button', 'ghost', '跳过')
  skip.type = 'button'
  skip.addEventListener('click', () => answer(item.key, { cancelled: true }))
  const submit = el('button', 'primary', '提交')
  submit.type = 'button'
  submit.disabled = true
  submit.addEventListener('click', send)
  if (live) {
    actions.append(skip, submit)
    card.append(actions)
  }
  row.append(card)
  return row
}

function renderApproval(item) {
  const row = el('div', 'row')
  const card = cardShell(item, '需要你批准')
  card.classList.add('approval')
  card.append(el('div', 'approval-tool', toolLabel(item.toolName)))
  if (item.reason) card.append(el('div', 'approval-reason', item.reason))
  if (item.status === 'pending') {
    const actions = el('div', 'card-actions')
    const reject = el('button', 'ghost', '拒绝')
    reject.type = 'button'
    reject.addEventListener('click', () => answer(item.key, { outcome: 'rejected' }))
    const allow = el('button', 'primary', '允许这一次')
    allow.type = 'button'
    allow.addEventListener('click', () => answer(item.key, { outcome: 'allowed-once' }))
    actions.append(reject, allow)
    card.append(actions)
  } else if (item.answer?.outcome === 'allowed-once') {
    card.querySelector('.card-badge').textContent = '已允许'
  }
  row.append(card)
  return row
}

function renderItem(item) {
  if (item.hidden) return null
  switch (item.kind) {
    case 'user':
      return renderUser(item)
    case 'assistant':
      return renderAssistant(item)
    case 'tool':
      return renderTool(item)
    case 'question':
      return renderQuestion(item)
    case 'approval':
      return renderApproval(item)
    case 'error':
      return el('div', 'row error', item.text)
    case 'notice':
      return el('div', `row notice ${item.level ?? ''}`, item.text)
    default:
      return null
  }
}

// ---------- list management ----------

function place(item) {
  const stick = nearBottom()
  const previous = nodes.get(item.key)
  const node = renderItem(item)
  if (node) {
    node.dataset.key = item.key
    node.title = timeOf(item.time)
    // Keep an open <details> open across re-renders.
    if (previous?.querySelector('details[open]') && node.querySelector('details')) node.querySelector('details').open = true
  }
  if (previous && node) previous.replaceWith(node)
  else if (previous) previous.remove()
  else if (node) conversation.append(node)
  if (node) nodes.set(item.key, node)
  else nodes.delete(item.key)
  $('#empty').hidden = nodes.size > 0
  if (stick || item.kind === 'user' || item.kind === 'question' || item.kind === 'approval') toBottom()
}

function reset(next) {
  settings = next.settings
  items = new Map(next.items.map(item => [item.key, item]))
  for (const node of nodes.values()) node.remove()
  nodes.clear()
  for (const item of next.items) place(item)
  updateStatus(next.status)
  scroller.scrollTop = scroller.scrollHeight
}

// ---------- status ----------

function updateStatus(next) {
  status = next
  const box = $('#status')
  const label = {
    idle: '未连接',
    connecting: '连接中…',
    connected: '已连接',
    disconnected: '已断开，正在重试…',
    replaced: '已被顶替',
    error: '连接失败',
  }[status.connection]
  const route = status.route ? `${status.route.provider} / ${status.route.model}` : settings.model
  box.dataset.state = status.connection
  box.querySelector('.status-text').textContent = status.connection === 'connected' ? `${route} · ${settings.session}` : label
  box.title = status.detail || settings.url || ''
  const broken = status.connection === 'error' || status.connection === 'replaced'
  $('#reconnect').hidden = !broken && status.connection !== 'disconnected'
  const banner = $('#banner')
  banner.hidden = !broken
  banner.querySelector('.banner-text').textContent = status.detail || label
  $('#working').hidden = status.agent !== 'running'
  if (status.agent === 'running') toBottom()
  $('#send').disabled = status.connection !== 'connected'
}

// ---------- actions ----------

async function answer(key, result) {
  try {
    await api.answer(key, result)
  } catch (error) {
    flash(error.message)
  }
}

function flash(text) {
  const node = el('div', 'row notice warn', text)
  conversation.append(node)
  toBottom()
  setTimeout(() => node.remove(), 6000)
}

async function submitPrompt() {
  const text = input.value.trim()
  if (!text) return
  if (status.connection !== 'connected') return flash('还没连上 agent。')
  input.value = ''
  autosize()
  try {
    await api.send(text)
  } catch (error) {
    input.value = text
    autosize()
    flash(`发送失败：${error.message}`)
  }
}

function autosize() {
  input.style.height = 'auto'
  input.style.height = `${Math.min(input.scrollHeight, 220)}px`
}

$('#composer').addEventListener('submit', event => {
  event.preventDefault()
  void submitPrompt()
})
input.addEventListener('input', autosize)
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    void submitPrompt()
  }
})

$('#reconnect').addEventListener('click', () => api.reconnect())
$('#banner-action').addEventListener('click', () => api.reconnect())

const dialog = $('#settings')
const form = $('#settings-form')
$('#open-settings').addEventListener('click', () => {
  form.url.value = settings.url
  form.model.value = settings.model
  form.session.value = settings.session
  form.token.value = ''
  form.clearToken.checked = false
  form.clearToken.parentElement.hidden = settings.tokenSource !== 'saved'
  form.token.placeholder = { saved: '已保存（留空则不变）', env: '使用 .env 里的 token（留空则不变）', none: '未设置' }[settings.tokenSource]
  $('#token-hint').textContent = `.env：${settings.envFile}`
  dialog.showModal()
})
$('#settings-cancel').addEventListener('click', () => dialog.close())
form.addEventListener('submit', async event => {
  event.preventDefault()
  const next = await api.saveSettings({
    url: form.url.value,
    model: form.model.value,
    session: form.session.value,
    token: form.token.value,
    clearToken: form.clearToken.checked,
  })
  dialog.close()
  reset(next)
})
$('#clear-history').addEventListener('click', async () => {
  if (!confirm('只清空这台电脑上的显示记录，agent 里的会话不受影响。继续？')) return
  await api.clear()
  dialog.close()
})

// ---------- wiring ----------

api.onItems(changed => {
  for (const item of changed) {
    items.set(item.key, item)
    place(item)
  }
})
api.onStatus(updateStatus)
api.onReset(reset)
api.state().then(reset)
input.focus()
