/** 和后端 parseBindCommand 同一套规则（下面的扫描代码和 packages/core/src/bridge/outbound.ts 完全相同） */
export function normalizeBindingCommand(input: string): string | null {
  // 只是提醒「发错地方了」，宽一点没关系：连「@贾维斯绑定 601442」这种连写也认
  const code = bindCode(input, true)
  return code ? `绑定 ${code}` : null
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
