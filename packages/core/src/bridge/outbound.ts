// 外发策略里的纯函数：分片、对外摘要提示词、固定文案、客人显示名。
import type { ChatBinding, InboundMessage } from './types.js'

const encoder = new TextEncoder()

export function utf8Bytes(text: string): number {
  return encoder.encode(text).length
}

/** 按字符（码点）切，保证不切断中文或 emoji */
function splitByCodePoints(text: string, maxBytes: number): string[] {
  const out: string[] = []
  let current = ''
  let size = 0
  for (const ch of text) {
    const n = utf8Bytes(ch)
    if (size + n > maxBytes && current) {
      out.push(current)
      current = ''
      size = 0
    }
    current += ch
    size += n
  }
  if (current) out.push(current)
  return out
}

/**
 * 按 UTF-8 字节切成不超过 maxBytes 的若干段：优先在空行（段落）处切，其次在换行处，最后按字符硬切。
 * 多于一段时每段末尾标「（1/3）」，标记占用的字节已算进上限。
 */
export function splitForPlatform(text: string, maxBytes: number): string[] {
  const body = text.trim()
  if (!body) return []
  if (utf8Bytes(body) <= maxBytes) return [body]
  const budget = Math.max(16, maxBytes - utf8Bytes('\n（99/99）'))
  const pieces: string[] = []
  const pushUnit = (unit: string) => {
    const last = pieces[pieces.length - 1]
    if (last !== undefined && utf8Bytes(`${last}\n${unit}`) <= budget) pieces[pieces.length - 1] = `${last}\n${unit}`
    else if (utf8Bytes(unit) <= budget) pieces.push(unit)
    else pieces.push(...splitByCodePoints(unit, budget))
  }
  for (const paragraph of body.split(/\n{2,}/)) {
    const lines = paragraph.split('\n')
    const joinedParagraph = lines.join('\n')
    if (utf8Bytes(joinedParagraph) <= budget) {
      const last = pieces[pieces.length - 1]
      if (last !== undefined && utf8Bytes(`${last}\n\n${joinedParagraph}`) <= budget)
        pieces[pieces.length - 1] = `${last}\n\n${joinedParagraph}`
      else pieces.push(joinedParagraph)
    } else {
      for (const line of lines) pushUnit(line)
    }
  }
  return pieces.map((piece, i) => `${piece}\n（${i + 1}/${pieces.length}）`)
}

/** 绑定成功后发到群里的透明告知（D10） */
export function bindingNotice(input: {
  roomTitle: string
  approval: ChatBinding['approval']
  forward?: ChatBinding['forward']
  inboundMode?: 'mention' | 'all'
  updated?: boolean
}): string {
  const outbound =
    input.forward === 'live'
      ? '讨论过程会实时转发到群里，不经负责人逐条确认。'
      : input.approval === 'required'
        ? '讨论结论由负责人确认后再发到群里。'
        : '讨论结束后会把结论自动发到群里，不经负责人确认。'
  return [
    input.updated ? `「${input.roomTitle}」的群聊设置已更新。` : `已接入「${input.roomTitle}」的讨论。`,
    `${input.inboundMode === 'all' ? '群里的消息' : '在群里 @我 的消息'}会交给团队（包含 AI 助手）讨论，内容会发送给模型服务商处理。`,
    outbound,
  ].join('\n')
}

/** 收到客人发言后的回执（同一个绑定 10 分钟内最多一条，D12） */
export function ackText(state: 'joined' | 'queued' | 'started'): string {
  if (state === 'joined') return '收到，已转给正在讨论的团队。'
  if (state === 'started') return '收到，团队开始讨论了，结论稍后发到群里。'
  return '收到，已记下，团队稍后讨论后回复。'
}

export const ACK_INTERVAL_MS = 10 * 60 * 1000

/** 讨论结束但生成对外摘要失败时的兜底 */
export const FALLBACK_SUMMARY = '这一轮讨论已经结束，负责人整理后会回复大家。'

/** 对外摘要：只写给客户看的结论，不写内部分歧、岗位名、成本（D8） */
export function buildExternalSummaryPrompt(input: {
  roomTitle: string
  summary: string
  decisions: string[]
  openQuestions: string[]
  guestLines: string[]
}): { system: string; user: string } {
  const system = [
    '你在替一家公司在客户群里发一条讨论结论。读完内部会议的提取结果，写一段发给客户的中文消息，不超过 600 字。',
    '要求：',
    '- 只写客户需要知道的：结论、需要客户补充或确认的信息、下一步和大致时间（讨论里明确说过的才写）。',
    '- 不写内部分歧、岗位名称或人名、成本、报价、内部系统和代码细节；不承诺讨论里没定下来的事。',
    '- 以「我们」的口吻，语气礼貌直接；纯文本，可以用简单的分行和「1. 2.」编号，不用 Markdown 标题和表格。',
    '- 只输出这条消息本身。',
  ].join('\n')
  const user = [
    `会议：${input.roomTitle}`,
    `内部摘要：${input.summary || '（无）'}`,
    `已定的事：\n${input.decisions.length ? input.decisions.map((d) => `- ${d}`).join('\n') : '（无）'}`,
    `待确认：\n${input.openQuestions.length ? input.openQuestions.map((q) => `- ${q}`).join('\n') : '（无）'}`,
    `客户在群里说过的话：\n${input.guestLines.length ? input.guestLines.map((l) => `- ${l}`).join('\n') : '（无）'}`,
  ].join('\n\n')
  return { system, user }
}

/** 收拾模型输出：去掉代码围栏和首尾空白，过长截断 */
export function clampExternalSummary(text: string, maxChars = 1200): string {
  const cleaned = text.replace(/^```[a-z]*\n?|```$/gim, '').trim()
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

/**
 * 客人显示名：主人设的别名 > 平台给的名字 > 按 id 稳定分配的字母（客户A、客户B…）。
 * 同租户成员称「同事」，其他称「客户」。返回 letters 变化时调用方要落盘。
 */
export function guestDisplayName(
  binding: ChatBinding,
  sender: InboundMessage['sender'],
): { name: string; letters?: Record<string, string> } {
  const prefix = sender.internal ? '同事' : '客户'
  const alias = binding.aliases[sender.id]?.trim()
  if (alias) return { name: `${prefix}·${alias}` }
  const existing = binding.letters[sender.id]
  if (existing) return { name: `${prefix}${existing}` }
  const given = sender.name?.trim()
  if (given) return { name: `${prefix}·${given}` }
  const used = new Set(Object.values(binding.letters))
  let letter = ''
  for (let i = 0; !letter; i++) {
    const candidate = i < LETTERS.length ? LETTERS[i]! : `${LETTERS[i % LETTERS.length]}${Math.floor(i / LETTERS.length)}`
    if (!used.has(candidate)) letter = candidate
  }
  return { name: `${prefix}${letter}`, letters: { ...binding.letters, [sender.id]: letter } }
}

/**
 * 「绑定 123456」「bind 123456」。也认手打时常见的写法：全角数字、前后的标点和 @某人（名字里可以带 . - _ 和括号）、
 * 「绑定码：123456」、关键词打重了（「@贾维斯，绑定绑定 601442」）；夹在句子里的不算。
 * 网页 packages/web/src/lib/bridgeBinding.ts 用同一段扫描代码，提醒「这条要发在群里」。
 * 不要换回带嵌套重复的正则：「@a@a@a…」这类输入会让它指数回溯，一条群消息就能卡死整个进程。
 */
export function parseBindCommand(text: string, opts: { gluedMention?: boolean } = {}): string | undefined {
  return bindCode(text, opts.gluedMention)
}

/** 绑定指令都很短，长文本直接不认 */
const BIND_MAX_LENGTH = 120
/** @ 后面的名字到这些字符为止（还有空白和下一个 @ / ＠）；名字里可以有 . - _ ·（）() 等 */
const MENTION_STOP = new Set(['，', '、', '：', ':', ',', ';', '；', '。', '!', '！', '?', '？'])
const isMentionStart = (c: string) => c === '@' || c === '＠'
/** 指令前后可以跳过的：空白、标点、符号，以及表情的变体符 / 零宽连接符 / 组合符号这类看不见的字符 */
const SKIPPABLE = /[\s\p{P}\p{S}\p{M}\p{Cf}]/u
const BIND_KEYWORD = /^(?:绑定|bind)/i
/** 关键词（可以打重，兼容 Telegram `/bind@BotName 123456`）+ 分隔 + 恰好开头的 6 位数字；无嵌套回溯 */
const BIND_CORE = /^(?:(?:绑定码?|bind(?:@[A-Za-z0-9_]{3,64})?)[\s:：,，、]*)+(\d{6})/i

/**
 * 从 from 开始跳过「@某人」和空白 / 标点 / 符号，返回停下的位置。逐个字符往前走，不回头，任何输入都是线性的。
 * splitAtKeyword：@ 后面的名字遇到「绑定 / bind」就停（「@贾维斯绑定 601442」名字和关键词连着写）。
 */
function skipMentionsAndPunctuation(chars: string[], from: number, splitAtKeyword: boolean): number {
  let i = from
  // 只有第一个 @（机器人自己）可以和关键词连写；「@贾维斯 @张三已绑定 123456」里的 @张三 不拆
  let firstMention = true
  while (i < chars.length) {
    const c = chars[i]!
    if (isMentionStart(c)) {
      const split = splitAtKeyword && firstMention
      firstMention = false
      let j = i + 1
      while (j < chars.length && !isMentionStart(chars[j]!) && !/\s/u.test(chars[j]!) && !MENTION_STOP.has(chars[j]!)) {
        if (split && j > i + 1 && BIND_KEYWORD.test(chars.slice(j, j + 4).join(''))) break
        j++
      }
      i = j
    } else if (SKIPPABLE.test(c)) i++
    else break
  }
  return i
}

function matchBindCommand(chars: string[], splitAtKeyword: boolean): string | undefined {
  const rest = chars.slice(skipMentionsAndPunctuation(chars, 0, splitAtKeyword)).join('')
  const m = rest.match(BIND_CORE)
  if (!m) return undefined
  const tail = Array.from(rest.slice(m[0].length))
  return skipMentionsAndPunctuation(tail, 0, false) === tail.length ? m[1] : undefined
}

/**
 * 认出绑定指令，返回 6 位码。@ 后面的名字到空白 / 分隔符为止（@Robinder 绑定 …）。
 * gluedMention：再试名字和关键词连写（@贾维斯绑定 …）。只用在确定开头是 @机器人 的地方（企业微信原文、圆桌输入框的提醒）：
 * 群里「@张三已绑定 123456」这种普通消息不能被当成绑定指令吞掉。
 */
function bindCode(text: string, gluedMention = false): string | undefined {
  if (text.length > BIND_MAX_LENGTH) return undefined
  const chars = Array.from(text.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)))
  return matchBindCommand(chars, false) ?? (gluedMention ? matchBindCommand(chars, true) : undefined)
}

/** 没绑定房间的聊天里有人找机器人时的提示（私聊、群里 @机器人） */
export function unboundChatHint(chatType: 'group' | 'p2p'): string {
  return chatType === 'p2p'
    ? '这里还没有接入圆桌的房间。请在圆桌房间右侧「群聊」里生成绑定码，然后在这里发送「绑定 六位码」。'
    : '这个群还没有接入圆桌的房间。请在圆桌房间右侧「群聊」里生成绑定码，然后在群里 @我 发送「绑定 六位码」。'
}
