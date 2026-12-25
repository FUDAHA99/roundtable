// 知识库检索分词：中文使用相邻二元组，拉丁字母与数字保留词频，供索引和查询共用。
/** 保留顺序和重复词；单字中文保留，单字拉丁词丢弃，单个数字保留。 */
export function tokenize(text: string): string[] {
  const tokens: string[] = []
  for (const match of text.matchAll(/[一-鿿㐀-䶿豈-﫿]+|[\p{Script=Latin}\p{N}]+/gu)) {
    const word = match[0]
    if (/^[一-鿿㐀-䶿豈-﫿]/u.test(word)) {
      const chars = [...word]
      if (chars.length === 1) tokens.push(word)
      else for (let i = 1; i < chars.length; i++) tokens.push(chars[i - 1] + chars[i])
    } else if ([...word].length > 1 || /\p{N}/u.test(word)) {
      tokens.push(word.toLowerCase())
    }
  }
  return tokens
}
