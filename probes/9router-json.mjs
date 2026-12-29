// R1：9router 是否透传 response_format
const base = process.env.ROUNDTABLE_LLM_BASE ?? 'http://localhost:20128/v1'
const model = process.env.ROUNDTABLE_LLM_MODEL ?? 'ocg/glm-5.3'
const key = process.env.ROUNDTABLE_LLM_KEY ?? 'local'

async function ask(withFormat) {
  const body = {
    model,
    // 9router 0.5.91：不显式传 stream:false 会返回 text/event-stream，JSON 后拖 `data: [DONE]`，JSON.parse 会失败（R4）
    stream: false,
    messages: [
      { role: 'system', content: '只输出 JSON。' },
      { role: 'user', content: '返回 {"ok": true, "n": 1}' },
    ],
    ...(withFormat ? { response_format: { type: 'json_object' } } : {}),
  }
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let content
  try {
    content = JSON.parse(text).choices?.[0]?.message?.content ?? null
  } catch {
    content = null
  }
  let parses
  try {
    parses = content !== null && typeof JSON.parse(content) === 'object'
  } catch {
    parses = false
  }
  console.log(`response_format=${withFormat}: HTTP ${res.status}, content 可解析为 JSON=${parses}`)
  if (!res.ok) console.log('  body:', text.slice(0, 300))
  else console.log('  content:', String(content).slice(0, 120))
}

await ask(true)
await ask(false)
