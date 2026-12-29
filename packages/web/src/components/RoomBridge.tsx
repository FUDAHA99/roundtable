import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { PLATFORM_LABELS, type ChatBinding, type OutboxItem } from '../api/types'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import { companyPath } from '../stores/company'
import { emptyRoomBridge, useBridgeStore } from '../stores/bridge'
import { useRoomMessages } from '../stores/discussion'
import { useShell } from './shell/ShellContext'
import { BridgeHealth } from './BridgeHealth'
import { Button, Checkbox, Dialog, EmptyState, Field, InlineAlert, Input, Select, StatusBadge, Switch, Textarea } from './ui'
import styles from './RoomBridge.module.css'

const kinds: Record<OutboxItem['kind'], string> = {
  summary: '对外摘要',
  convergence: '收敛陈述',
  ack: '回执',
  notice: '绑定说明',
  live: '讨论直播',
}
const statuses: Record<OutboxItem['status'], string> = {
  pending_approval: '待确认',
  queued: '待发送',
  failed: '发送失败',
  sent: '已发送',
  discarded: '已丢弃',
}

function OutboxCard({ item }: { item: OutboxItem }) {
  const [text, setText] = useState(item.text)
  // 状态变了（例如发出后变成待发送）用最新正文；卡片按 id 复用，焦点不会丢
  useEffect(() => {
    setText(item.text)
  }, [item.status, item.text])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  async function act(action: 'approve' | 'discard' | 'retry') {
    if (busy) return
    setBusy(action)
    setError('')
    try {
      await useBridgeStore.getState().outboxAction(item, action, action === 'approve' ? text : undefined)
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy('')
    }
  }
  return (
    <article className={styles.box} aria-label={`${kinds[item.kind]} ${statuses[item.status]}`}>
      <div className={styles.row}>
        <strong>{kinds[item.kind]}</strong>
        <StatusBadge tone={item.status === 'failed' ? 'danger' : item.status === 'pending_approval' ? 'warning' : 'info'}>
          {statuses[item.status]}
        </StatusBadge>
      </div>
      <time className={styles.muted} dateTime={item.createdAt}>
        {new Date(item.createdAt).toLocaleString('zh-CN')}
      </time>
      {item.status === 'pending_approval' ? (
        <Field label="发给群里的正文">
          <Textarea
            name="outboxText"
            autoComplete="off"
            rows={5}
            maxLength={20000}
            value={text}
            onChange={(e) => setText(e.target.value)}
            disabled={!!busy}
          />
        </Field>
      ) : (
        <p className={styles.text}>{item.text}</p>
      )}
      {item.status === 'failed' && <InlineAlert tone="danger">{item.error || '发送失败，请检查连接后重试。'}</InlineAlert>}
      {error && <InlineAlert tone="danger">{error}</InlineAlert>}
      <div className={styles.row}>
        {item.status === 'pending_approval' && (
          <>
            <Button
              variant="primary"
              busy={busy === 'approve'}
              disabled={(!!busy && busy !== 'approve') || !text.trim()}
              onClick={() => void act('approve')}
            >
              发出
            </Button>
            <Button variant="danger" busy={busy === 'discard'} disabled={!!busy && busy !== 'discard'} onClick={() => void act('discard')}>
              丢弃
            </Button>
          </>
        )}
        {item.status === 'failed' && (
          <Button busy={busy === 'retry'} disabled={!!busy && busy !== 'retry'} onClick={() => void act('retry')}>
            重试
          </Button>
        )}
        {(item.status === 'queued' || item.status === 'failed') && (
          <Button variant="danger" busy={busy === 'discard'} disabled={!!busy && busy !== 'discard'} onClick={() => void act('discard')}>
            {item.status === 'queued' ? '不发了' : '丢弃'}
          </Button>
        )}
      </div>
    </article>
  )
}

function BindingSettings({ binding }: { binding: ChatBinding }) {
  const messages = useRoomMessages(binding.roomId)
  const members = new Map<string, string>()
  for (const m of messages) {
    if (m.senderType === 'guest' && m.origin?.bindingId === binding.id && m.origin.externalUserId) {
      members.set(m.origin.externalUserId, m.senderName)
    }
  }
  for (const id of binding.ownerUserIds) if (!members.has(id)) members.set(id, binding.aliases[id] || id)
  const [forward, setForward] = useState(binding.forward)
  const [approval, setApproval] = useState(binding.approval)
  const [idle, setIdle] = useState(binding.idle)
  const [limit, setLimit] = useState(binding.autoStartPerDay)
  const [aliases, setAliases] = useState(binding.aliases)
  const [owners, setOwners] = useState(binding.ownerUserIds)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { onToast } = useShell()
  async function save(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    // 每天上限只在自动开会时发，而且必须是 0–20 的整数（输入框清空时是 NaN）
    const autoStartPerDay = idle === 'auto_start' && Number.isInteger(limit) ? limit : undefined
    if (idle === 'auto_start' && autoStartPerDay === undefined) {
      setBusy(false)
      setError('每天最多几轮请填 0 到 20 的整数')
      return
    }
    try {
      await useBridgeStore
        .getState()
        .updateBinding(binding.roomId, { forward, approval, idle, autoStartPerDay, aliases, ownerUserIds: owners })
      onToast('群聊设置已保存')
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <details className={styles.settings}>
      <summary>群聊策略与发言人</summary>
      <form className={styles.form} onSubmit={(e) => void save(e)}>
        <fieldset disabled={busy}>
          <Field label="往群里发什么">
            <Select name="forward" value={forward} onChange={(e) => setForward(e.target.value as typeof forward)}>
              <option value="digest">对外摘要（推荐）</option>
              <option value="convergence">收敛陈述原文</option>
              <option value="live">讨论直播</option>
            </Select>
          </Field>
          {forward === 'live' && (
            <InlineAlert tone="warning">岗位发言会合并转发，内部讨论会被客户看到。直播自动发送，无法逐条确认。</InlineAlert>
          )}
          {forward === 'convergence' && <p className={styles.muted}>收敛陈述原文可能包含内部信息，请确认后发出。</p>}
          <Switch
            label="发出前要我确认"
            checked={forward !== 'live' && approval === 'required'}
            disabled={forward === 'live'}
            onChange={(e) => setApproval(e.target.checked ? 'required' : 'auto')}
          />
          <Field label="房间空闲时收到消息">
            <Select name="idle" value={idle} onChange={(e) => setIdle(e.target.value as typeof idle)}>
              <option value="queue">记为留言，开始讨论时带上</option>
              <option value="auto_start">自动开一轮讨论</option>
            </Select>
          </Field>
          {idle === 'auto_start' && (
            <>
              <Field label="每天最多几轮" hint="0–20 轮；自动讨论会使用模型额度。">
                <Input
                  name="autoStartPerDay"
                  type="number"
                  min={0}
                  max={20}
                  step={1}
                  required
                  value={limit}
                  onChange={(e) => setLimit(e.target.valueAsNumber)}
                />
              </Field>
              {binding.autoStarts && (
                <p className={styles.muted}>
                  {binding.autoStarts.day} 已自动开始 {binding.autoStarts.count} 轮
                </p>
              )}
            </>
          )}
          <h3>群里的人</h3>
          {!members.size && <p className={styles.muted}>群成员发言后会出现在这里，可设别名或标记为你本人。</p>}
          {[...members].map(([id, name]) => (
            <div className={styles.member} key={id}>
              <strong>{name}</strong>
              <span className={styles.muted}>{id}</span>
              <Field label={`${name}的别名`}>
                <Input
                  name={`alias-${id}`}
                  autoComplete="off"
                  maxLength={30}
                  value={aliases[id] ?? ''}
                  onChange={(e) => setAliases({ ...aliases, [id]: e.target.value })}
                />
              </Field>
              <Checkbox
                label="这是我本人"
                checked={owners.includes(id)}
                disabled={!owners.includes(id) && owners.length >= 20}
                onChange={(e) => setOwners(e.target.checked ? [...owners, id] : owners.filter((x) => x !== id))}
              />
            </div>
          ))}
        </fieldset>
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        <Button type="submit" variant="primary" busy={busy}>
          保存群聊设置
        </Button>
      </form>
    </details>
  )
}

export function RoomBridge({ roomId }: { roomId: string }) {
  const state = useBridgeStore((s) => s.rooms[roomId] ?? emptyRoomBridge)
  const connections = useBridgeStore((s) => s.connections)
  const connectionError = useBridgeStore((s) => s.error)
  const [connectionId, setConnectionId] = useState('')
  const [now, setNow] = useState(Date.now())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [unbinding, setUnbinding] = useState(false)
  const [starting, setStarting] = useState(false)
  const { onToast } = useShell()
  const unboundHeading = useRef<HTMLHeadingElement>(null)
  const wasBound = useRef(!!state.binding)
  // 解绑后焦点落到「把这个房间接到群里」标题上，而不是丢到页面顶部
  useEffect(() => {
    if (wasBound.current && !state.binding) unboundHeading.current?.focus()
    wasBound.current = !!state.binding
  }, [state.binding])
  const messages = useRoomMessages(roomId)
  // 待讨论的群留言：没挂轮次、并且在最后一条带轮次的消息之后
  const lastTurnSeq = messages.reduce((max, m) => (m.turnId && m.seq > max ? m.seq : max), 0)
  const waitingGuests = messages.filter((m) => m.senderType === 'guest' && !m.turnId && m.seq > lastTurnSeq).length
  useEffect(() => {
    void useBridgeStore.getState().load()
  }, [])
  useEffect(() => {
    if (!state.code) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [state.code])
  const enabled = connections.filter((c) => c.enabled)
  const selectedConnection = enabled.find((c) => c.id === connectionId) ?? enabled[0]
  const selected = selectedConnection?.id ?? ''
  // 绑定码只对生成它的那条连接有效
  const code = state.code && (!state.code.connectionId || state.code.connectionId === selected) ? state.code : undefined
  const seconds = code ? Math.min(600, Math.max(0, Math.ceil((Date.parse(code.expiresAt) - now) / 1000))) : 0
  const pending = state.outbox.filter((x) => !['sent', 'discarded'].includes(x.status))
  const history = state.outbox.filter((x) => ['sent', 'discarded'].includes(x.status))
  async function act(operation: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await operation()
      setUnbinding(false)
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={styles.stack}>
      {state.loading && (
        <p className={styles.muted} role="status">
          正在同步群聊…
        </p>
      )}
      {state.error && (
        <InlineAlert tone="danger" actions={<Button onClick={() => void useBridgeStore.getState().loadRoom(roomId)}>重新加载</Button>}>
          {state.error}
        </InlineAlert>
      )}
      {error && !unbinding && <InlineAlert tone="danger">{error}</InlineAlert>}
      {!state.binding && !state.loading && !state.error && (
        <>
          <h2 ref={unboundHeading} tabIndex={-1}>
            把这个房间接到群里
          </h2>
          {connectionError && (
            <InlineAlert tone="danger" actions={<Button onClick={() => void useBridgeStore.getState().load()}>重试连接列表</Button>}>
              {connectionError}
            </InlineAlert>
          )}
          {!enabled.length ? (
            <EmptyState
              title="没有已启用的连接"
              description="先新建并启用一条群聊连接，再回来绑定。"
              action={<Link to="/bridge">去群聊连接</Link>}
            />
          ) : (
            <>
              <Field label="选择连接">
                <Select name="connectionId" value={selected} disabled={busy} onChange={(e) => setConnectionId(e.target.value)}>
                  {enabled.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {PLATFORM_LABELS[c.platform]}
                    </option>
                  ))}
                </Select>
              </Field>
              {selectedConnection && (
                <div className={styles.row}>
                  <BridgeHealth health={selectedConnection.health} />
                </div>
              )}
              {selectedConnection && selectedConnection.health.state !== 'connected' && (
                <InlineAlert tone="warning" actions={<Link to="/bridge">去群聊连接</Link>}>
                  这条连接现在没有连上，群里发的绑定指令收不到。先到群聊连接页把它连上。
                </InlineAlert>
              )}
              <Button variant="primary" busy={busy} onClick={() => void act(() => useBridgeStore.getState().bindCode(roomId, selected))}>
                {code ? '重新生成绑定码' : '生成绑定码'}
              </Button>
              {code && selectedConnection && (
                <div className={styles.box}>
                  <span className={styles.code}>{code.code}</span>
                  <p>
                    在<strong>{PLATFORM_LABELS[selectedConnection.platform]}</strong>群里 @机器人 发送：绑定 {code.code}
                  </p>
                  <p className={styles.muted}>
                    {selectedConnection.platform === 'feishu' &&
                      '也可以在飞书里私聊机器人发送（应用要开通单聊消息权限），适合先自己试一遍。'}
                    不要发在圆桌的输入框里。
                  </p>
                  <p className={styles.muted}>
                    {seconds ? `剩余 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒（有效期 10 分钟）` : '绑定码已过期，请重新生成。'}
                  </p>
                  <Button
                    disabled={!seconds}
                    onClick={() =>
                      void navigator.clipboard
                        .writeText(`绑定 ${code.code}`)
                        .then(() => onToast(`已复制，到${PLATFORM_LABELS[selectedConnection.platform]}群里 @机器人 后粘贴发送`))
                        .catch((cause: unknown) => onToast(describeError(cause), 'error'))
                    }
                  >
                    复制绑定指令
                  </Button>
                </div>
              )}
              <p className={styles.muted}>一个群只能绑定一个房间。绑定成功后会自动显示在这里。</p>
            </>
          )}
        </>
      )}
      {state.binding && (
        <>
          <div className={styles.row}>
            <h2>{state.connection ? PLATFORM_LABELS[state.connection.platform] : '群聊'}</h2>
            <BridgeHealth health={state.connection?.health} />
            <StatusBadge tone={state.binding.status === 'broken' ? 'warning' : 'neutral'}>
              {state.binding.status === 'broken' ? '绑定异常' : '已绑定'}
            </StatusBadge>
          </div>
          {state.binding.chatName && <strong>{state.binding.chatName}</strong>}
          <p className={styles.muted}>群 ID：{state.binding.chatId}</p>
          {state.connection?.health.detail && <p className={styles.muted}>{state.connection.health.detail}</p>}
          {waitingGuests > 0 && (
            <InlineAlert
              tone="info"
              actions={
                <Button
                  size="sm"
                  busy={starting}
                  onClick={() => {
                    if (starting) return
                    setStarting(true)
                    void api(`${companyPath()}/rooms/${encodeURIComponent(roomId)}/engine/start`, { method: 'POST' })
                      .then(() => onToast('已用群里的留言开了一轮讨论'))
                      .catch((cause: unknown) => onToast(describeError(cause), 'error'))
                      .finally(() => setStarting(false))
                  }}
                >
                  用留言开一轮
                </Button>
              }
            >
              群里有 {waitingGuests} 条留言还没讨论，开始下一轮时会带上。
            </InlineAlert>
          )}
          {state.binding.status === 'broken' && (
            <InlineAlert
              tone="warning"
              actions={
                <Button busy={busy} onClick={() => void act(() => useBridgeStore.getState().restore(roomId))}>
                  已处理，恢复
                </Button>
              }
            >
              {state.binding.lastError || '群绑定异常，请检查机器人权限与群成员状态。'}
            </InlineAlert>
          )}
        </>
      )}
      <h2>外发消息</h2>
      {!pending.length && <p className={styles.muted}>暂无待确认或待发送的消息。讨论结束后，对外摘要会显示在这里。</p>}
      {pending.map((item) => (
        <OutboxCard key={item.id} item={item} />
      ))}
      <details className={styles.history}>
        <summary>发送历史（{history.length}）</summary>
        {!history.length && <p className={styles.muted}>暂无历史。回执和绑定说明会自动发送，并保存在这里。</p>}
        {history.map((item) => (
          <article key={item.id}>
            <div className={styles.row}>
              <strong>{kinds[item.kind]}</strong>
              <StatusBadge tone={item.status === 'sent' ? 'success' : 'neutral'}>{statuses[item.status]}</StatusBadge>
            </div>
            <time className={styles.muted} dateTime={item.createdAt}>
              {new Date(item.createdAt).toLocaleString('zh-CN')}
            </time>
            <p className={styles.text}>{item.text}</p>
          </article>
        ))}
      </details>
      {state.binding && (
        <>
          <BindingSettings key={state.binding.id} binding={state.binding} />
          <Button
            variant="danger"
            onClick={() => {
              setError('')
              setUnbinding(true)
            }}
          >
            解绑群聊
          </Button>
        </>
      )}
      <Dialog
        open={unbinding}
        title="解绑群聊"
        description="解绑后，群里的新消息不再进入这个房间，待确认、待发送和发送失败的消息都会作废。"
        onClose={() => {
          if (!busy) setUnbinding(false)
        }}
      >
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        <div className={styles.row}>
          <Button variant="danger" busy={busy} onClick={() => void act(() => useBridgeStore.getState().unbind(roomId))}>
            确认解绑
          </Button>
          <Button disabled={busy} onClick={() => setUnbinding(false)}>
            取消
          </Button>
        </div>
      </Dialog>
    </div>
  )
}
