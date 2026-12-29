// R3：qunica REST 登录、列群组、读消息、（可选）发消息。
// 登录成功会打印 access_token：README「配置」里的 token 路线就是把它设到环境变量 QUNICA_TOKEN；别把它贴进 probe-results.md。
const base = process.env.QUNICA_BASE ?? 'http://127.0.0.1:8765'
const email = process.env.QUNICA_EMAIL
const password = process.env.QUNICA_PASSWORD
const groupId = process.env.QUNICA_GROUP
const doPost = process.env.QUNICA_POST_TEST === '1'

async function api(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${base}/api/v2${path}`, {
    method,
    headers: {
      accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: res.status, json, text }
}

// 和 src/ 一样不 process.exit()：失败设 exitCode 后返回
async function main() {
  if (!email || !password) {
    console.error('请设置 QUNICA_EMAIL 和 QUNICA_PASSWORD（qunica 桌面版的本地账号）')
    process.exitCode = 1
    return
  }

  const login = await api('/auth/login', { method: 'POST', body: { email, password } })
  console.log('login:', login.status, Object.keys(login.json ?? {}))
  const token = login.json?.access_token
  if (!token) {
    console.error('登录没有返回 access_token，响应：', login.text.slice(0, 200))
    process.exitCode = 1
    return
  }
  console.log('access_token:', token)

  const me = await api('/auth/me', { token })
  console.log('me:', me.status, me.json?.name)

  const groups = await api('/groups', { token })
  console.log('groups:', groups.status)
  for (const g of groups.json ?? []) console.log('  ', g.id, g.name)

  if (groupId) {
    const msgs = await api(`/groups/${groupId}/messages?limit=5`, { token })
    console.log('messages:', msgs.status, '条数', msgs.json?.length)
    const first = msgs.json?.[0]
    if (first) console.log('  字段:', Object.keys(first).join(', '))
    if (first)
      console.log(
        '  样本:',
        JSON.stringify({
          sender_type: first.sender_type,
          message_type: first.message_type,
          created_at: first.created_at,
          content: String(first.content).slice(0, 60),
        }),
      )
    const members = await api(`/groups/${groupId}/members`, { token })
    console.log('members:', members.status, (members.json ?? []).map((m) => `${m.user_id}=${m.display_name}`).join(', '))
    if (doPost) {
      const post = await api(`/groups/${groupId}/messages`, {
        method: 'POST',
        token,
        body: { content: '[roundtable-bridge 探测消息，可忽略]', attachments: [] },
      })
      console.log('post:', post.status, Object.keys(post.json ?? {}))
    }
  }
}

await main()
