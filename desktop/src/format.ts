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

const PLATFORMS: Record<string, string> = { macos: 'macOS', darwin: 'macOS', windows: 'Windows', win32: 'Windows', linux: 'Linux', ios: 'iOS', android: 'Android', cli: '终端' }
export const platformLabel = (platform: string | undefined): string => (platform ? (PLATFORMS[platform] ?? platform) : '')
