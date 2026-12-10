// Pure text helpers: tool names and summaries, email fields, notices, sizes, times.
import DOMPurify from 'dompurify'
import { marked } from 'marked'
import type { TimelineItem } from './bridge'

DOMPurify.addHook('afterSanitizeAttributes', node => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noreferrer')
  }
})

export const markdown = (text: string | undefined): string => DOMPurify.sanitize(marked.parse(text ?? '', { gfm: true, breaks: true, async: false }))

export const timeOf = (ms: number): string => new Date(ms).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

export type Args = Record<string, any>

export const parseArgs = (text: string | undefined): Args => {
  try {
    const value = JSON.parse(text || '{}')
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

const TOOL_LABELS: Record<string, string> = {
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
  reminders_list: '查看目标和定时任务',
  reminders_add: '添加目标或定时任务',
  reminders_update: '修改目标或定时任务',
  reminders_delete: '删除目标或定时任务',
  subagent: '派出后台任务',
  subagent_fork: '派出后台任务',
  feeds_list: '查看动态',
  feeds_post: '发到动态',
  feeds_refresh: '刷新动态',
  papers_search: '搜索论文',
  papers_read: '阅读论文',
  papers_library: '查看文献库',
  papers_load: '收入文献库',
  papers_save_note: '存阅读笔记',
  papers_save_translation: '存译文',
  browser_open: '打开网页',
  browser_snapshot: '查看页面',
  browser_click: '点击',
  browser_type: '输入',
  browser_select: '选择',
  browser_press: '按键',
  browser_tabs: '切换标签页',
  browser_back: '后退',
  browser_scroll: '滚动页面',
  browser_screenshot: '截图',
  browser_upload: '上传文件',
  secrets_list: '查找已保存的登录',
  secrets_request: '请求登录信息',
  browser_fill_secret: '填入登录信息',
}
export const toolLabel = (name: string): string => TOOL_LABELS[name] ?? name

export const EMAIL_TOOLS = new Set(['gmail_send', 'gmail_draft'])
const count = (ids: unknown) => (Array.isArray(ids) ? `${ids.length} 封邮件` : '')

export const toolSummary = (name: string, args: Args): string => {
  if (name === 'bash' && args.command) return args.description || args.command
  if (name === 'ask_user_question') return args.questions?.[0]?.question ?? ''
  if (name === 'gmail_read') return args.whole_thread ? '整个会话' : ''
  if (EMAIL_TOOLS.has(name)) return [(args.to ?? []).length ? `给 ${args.to.join('、')}` : '', args.subject ?? ''].filter(Boolean).join('：')
  if (name === 'gmail_label' || name === 'gmail_trash') return count(args.message_ids)
  if (name === 'reminders_add' && Array.isArray(args.items)) return args.items.map((i: Args) => i?.title).filter(Boolean).join('、')
  if (name === 'reminders_update') return [args.title, args.completed === true ? '标为完成' : args.completed === false ? '标为未完成' : '', args.due !== undefined ? '改时间' : ''].filter(Boolean).join('，')
  if (name === 'reminders_delete') return Array.isArray(args.ids) ? `${args.ids.length} 条` : ''
  if (name === 'feeds_post' && Array.isArray(args.items)) return args.items.map((i: Args) => i?.title).filter(Boolean).join('、')
  if (name === 'browser_fill_secret') return [args.secret, { username: '账号', password: '密码', totp: '验证码' }[args.field as string] ?? ''].filter(Boolean).join(' · ')
  if (name === 'secrets_request') return args.name ?? args.site ?? ''
  if (name === 'secrets_list') return typeof args.site === 'string' ? args.site.replace(/^https:\/\//, '').replace(/\/.*$/, '') : '当前网页'
  return args.description ?? args.path ?? args.file_path ?? args.query ?? args.url ?? ''
}

export const emailFields = (args: Args): Array<[string, string]> =>
  (
    [
      ['收件人', (args.to ?? []).join('、')],
      ['抄送', (args.cc ?? []).join('、')],
      ['密送', (args.bcc ?? []).join('、')],
      ['主题', args.subject ?? (args.reply_to_message_id ? '（回复原邮件）' : '')],
    ] as Array<[string, string]>
  ).filter(([, v]) => v)

/** What a tool call does, for a <pre>: the command for bash, the email for gmail_send, else the arguments. */
export const argsText = (name: string, args: Args): string => {
  if (name === 'bash' && args.command) return `$ ${args.command}`
  if (EMAIL_TOOLS.has(name)) return emailFields(args).map(([k, v]) => `${k}：${v}`).join('\n') + `\n\n${args.body ?? ''}`
  return JSON.stringify(args, null, 2)
}

export function noticeText(item: Extract<TimelineItem, { kind: 'notice' }>): string {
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
    case 'compact_failed':
      return '压缩对话没有成功，对话保持原样。'
    default:
      return item.text
  }
}

export const formatSize = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

export const splitName = (name: string): { stem: string; ext: string } => {
  const match = /^(.+?)(\.[^.\s]{1,8})?$/.exec(name)
  return { stem: match?.[1] ?? name, ext: match?.[2] ?? '' }
}

const PLATFORMS: Record<string, string> = { macos: 'macOS', darwin: 'macOS', windows: 'Windows', win32: 'Windows', linux: 'Linux', ios: 'iOS', android: 'Android', web: '网页', cli: '终端' }
export const platformLabel = (platform: string | undefined): string => (platform ? (PLATFORMS[platform] ?? platform) : '')

// ---------- reminders

const pad = (n: number) => String(n).padStart(2, '0')
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/** A local calendar day as YYYY-MM-DD. */
export const dayKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const clockOf = (d: Date): string => `${pad(d.getHours())}:${pad(d.getMinutes())}`

/** Whole days from today to `day` (YYYY-MM-DD), in local time. */
export function daysFromToday(day: string, now = new Date()): number {
  const [y, m, d] = day.split('-').map(Number)
  const target = new Date(y!, m! - 1, d!)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((target.getTime() - today.getTime()) / 86_400_000)
}

/** 今天 / 明天 / 昨天 / 周三 (this week) / 11月25日 / 2027年1月3日. */
export function dayLabel(day: string, now = new Date()): string {
  const diff = daysFromToday(day, now)
  if (diff === 0) return '今天'
  if (diff === 1) return '明天'
  if (diff === -1) return '昨天'
  const [y, m, d] = day.split('-').map(Number)
  const date = new Date(y!, m! - 1, d!)
  if (diff > 1 && diff < 7) return WEEKDAYS[date.getDay()]!
  return y === now.getFullYear() ? `${m}月${d}日` : `${y}年${m}月${d}日`
}

/** How a reminder's due shows: "今天 14:00", "明天", "11月25日 周三 09:30". Empty when undated. */
export function dueLabel(reminder: { dueDate?: string; dueAt?: number }, now = new Date()): string {
  if (reminder.dueAt !== undefined) {
    const at = new Date(reminder.dueAt)
    const day = dayKey(at)
    const label = dayLabel(day, now)
    const withWeekday = /月/.test(label) ? `${label} ${WEEKDAYS[at.getDay()]}` : label
    return `${withWeekday} ${clockOf(at)}`
  }
  if (reminder.dueDate) {
    const label = dayLabel(reminder.dueDate, now)
    if (!/月/.test(label)) return label
    const [y, m, d] = reminder.dueDate.split('-').map(Number)
    return `${label} ${WEEKDAYS[new Date(y!, m! - 1, d!).getDay()]}`
  }
  return ''
}

/** Past due: a time that has passed, or a day before today. */
export function isOverdue(reminder: { dueDate?: string; dueAt?: number; completed: boolean }, now = new Date()): boolean {
  if (reminder.completed) return false
  if (reminder.dueAt !== undefined) return reminder.dueAt < now.getTime()
  if (reminder.dueDate) return daysFromToday(reminder.dueDate, now) < 0
  return false
}
