import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Markdown } from '../src/components/Markdown'
import { defaultBudget, type Message, type Room, type Turn } from '../src/api/types'
import { applyDiscussionEvents, confirmedSequence, emptyDiscussion, mergeHistory, mergeRoomSnapshot } from '../src/stores/discussion'

const roomId = 'room-a'
test('前情提要 Markdown 渲染两节标题，空标题仍按普通文本处理', () => {
  const html = renderToStaticMarkup(createElement(Markdown, { text: '## 已定\n- 方案\n## 未定\n待讨论\n## ' }))
  assert.match(html, /<h2>已定<\/h2>/)
  assert.match(html, /<h2>未定<\/h2>/)
  assert.match(html, /## /)
})
const message = (id: string, seq: number, extra: Partial<Message> = {}): Message => ({
  id,
  roomId,
  seq,
  senderType: 'persona',
  senderName: '小林',
  senderId: 'persona-a',
  content: `发言 ${seq}`,
  createdAt: '2026-09-30T08:00:00.000Z',
  ...extra,
})
const delta = (id: string, text: string) => ({
  type: 'engine:delta',
  roomId,
  messageId: id,
  senderId: 'persona-a',
  senderName: '小林',
  text,
})

test('增量累计、插话保留草稿、落盘替换草稿，迟到增量不会重新创建它', () => {
  let state = applyDiscussionEvents(emptyDiscussion(), [delta('draft', '第一'), delta('draft', '句话')], roomId)
  assert.equal(state.draft?.content, '第一句话')
  state = applyDiscussionEvents(state, [{ type: 'engine:message', roomId, message: message('user', 1, { senderType: 'user' }) }], roomId)
  assert.equal(state.draft?.id, 'draft')
  state = applyDiscussionEvents(
    state,
    [{ type: 'engine:message', roomId, message: message('draft', 2) }, delta('draft', '迟到片段')],
    roomId,
  )
  assert.equal(state.draft, null)
  assert.deepEqual(
    state.messages.map((entry) => entry.id),
    ['user', 'draft'],
  )
})

test('历史快照与并发 WS 消息合并、按 seq 排序、重复消息只保留一次', () => {
  let state = applyDiscussionEvents(
    emptyDiscussion(),
    [{ type: 'engine:message', roomId, message: message('third', 3) }, delta('fourth', '草稿')],
    roomId,
  )
  state = mergeHistory(state, [message('second', 2), message('first', 1), message('third', 3)], [])
  assert.deepEqual(
    state.messages.map((entry) => entry.seq),
    [1, 2, 3],
  )
  assert.equal(state.draft?.id, 'fourth')
  state = mergeHistory(state, [message('fourth', 4)], [])
  assert.equal(state.draft, null)
})

test('失败重试和本轮结束清理草稿，其他房间事件不串入', () => {
  let state = applyDiscussionEvents(emptyDiscussion(), [delta('failed', '失败片段')], roomId)
  state = applyDiscussionEvents(state, [{ type: 'engine:error', roomId, error: '重试' }], roomId)
  assert.equal(state.draft, null)
  state = applyDiscussionEvents(state, [delta('retry', '新的发言'), { ...delta('foreign', '别的房间'), roomId: 'room-b' }], roomId)
  assert.equal(state.draft?.content, '新的发言')
  state = applyDiscussionEvents(state, [{ type: 'engine:status', roomId, status: 'ended' }], roomId)
  assert.equal(state.draft, null)
})

test('重连返回的旧轮次不会覆盖 WS 已收到的结束记录', () => {
  const turn: Turn = { id: 'turn-a', roomId, startedAt: '2026-09-30T08:00:00.000Z', steps: 0, moderatorCalls: 0, tokens: 0 }
  const finished = { ...turn, steps: 3, tokens: 1200, endedAt: '2026-09-30T08:02:00.000Z', endReason: 'budget' as const }
  let state = applyDiscussionEvents(emptyDiscussion(), [{ type: 'engine:turn_end', roomId, turn: finished }], roomId)
  state = mergeHistory(state, [], [turn])
  assert.deepEqual(state.turns, [finished])
})

test('重连先收到高序号消息时，补拉游标仍停在离线缺口前', () => {
  let state = mergeHistory(emptyDiscussion(), [message('first', 1), message('second', 2)], [])
  state = applyDiscussionEvents(state, [{ type: 'engine:message', roomId, message: message('fifth', 5) }], roomId)
  assert.equal(confirmedSequence(state.messages), 2)
  state = mergeHistory(state, [message('third', 3), message('fourth', 4)], [])
  assert.equal(confirmedSequence(state.messages), 5)
  assert.deepEqual(
    state.messages.map((entry) => entry.seq),
    [1, 2, 3, 4, 5],
  )
})

test('HTTP 房间旧快照保留请求期间的编辑和更新的 WS 状态', () => {
  const before: Room = {
    id: roomId,
    title: '旧标题',
    topic: '',
    personaIds: [],
    mode: 'moderator',
    budget: defaultBudget,
    status: 'idle',
    createdAt: '2026-09-30',
    updatedAt: '2026-09-30',
  }
  const edited = { ...before, title: '新标题', status: 'running' as const }
  const merged = mergeRoomSnapshot(before, before, edited, 'paused')
  assert.equal(merged.title, '新标题')
  assert.equal(merged.status, 'paused')
  assert.equal(mergeRoomSnapshot(before, undefined, undefined, 'running').status, 'running')
  assert.equal(mergeRoomSnapshot({ ...before, status: 'ended' }, before, before).status, 'ended')
})

test('极简 Markdown 支持段落、列表、粗体、代码，并转义 HTML', () => {
  const html = renderToStaticMarkup(
    createElement(Markdown, { text: '**结论**与`代码`\n下一行\n\n- 第一项\n- \n\n2. 第二项\n\n<script>alert(1)</script>' }),
  )
  assert.match(html, /<strong>结论<\/strong>/)
  assert.match(html, /<code[^>]*>代码<\/code>/)
  assert.match(html, /<br\/>/)
  assert.match(html, /<ul><li>第一项<\/li><li><\/li><\/ul>/)
  assert.match(html, /<ol start="2"><li>第二项<\/li><\/ol>/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.doesNotMatch(html, /<script>/)
})

test('Markdown 围栏代码保持空白、转义 HTML 并支持未闭合的流式代码块', () => {
  for (const ending of ['', '\n```']) {
    const html = renderToStaticMarkup(createElement(Markdown, { text: '说明\n```ts\n  const x = "<script>"\n- 不是列表' + ending }))
    assert.match(html, /<pre[^>]*tabindex="0"/)
    assert.match(html, /<code> {2}const x = &quot;&lt;script&gt;&quot;\n- 不是列表<\/code>/)
    assert.doesNotMatch(html, /<ul>|<script>/)
  }
})
