import { Link } from 'react-router'
import { useWorkflowsStore } from '../stores/workflows'
import { companyPath, useCompanyStore } from '../stores/company'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import { personaColor, statusLabels, type Room, type TeamTemplate } from '../api/types'
import { DirectoryPickerButton } from './DirectoryPickerButton'
import { RosterFields, type RosterDraft } from './RosterFields'
import { useRoundtableStore } from '../stores/roundtable'
import type { connectWs } from '../api/ws'
import { emptyRoomTasks, useTasksStore } from '../stores/tasks'
import { ActionItemsPanel } from './ActionItemsPanel'
import { TasksPanel } from './TasksPanel'
import { ProgressPanel } from './ProgressPanel'
import { RoomBridge } from './RoomBridge'
import { useBridgeStore } from '../stores/bridge'
import { Button, Checkbox, Field, Input, InlineAlert, Tabs, type ToastTone } from './ui'
import styles from './RoomDetails.module.css'

export function RoomDetails({
  room,
  ws,
  onReview,
  taskSelection,
  onToast,
}: {
  room: Room
  ws: ReturnType<typeof connectWs> | null
  onReview: (taskId: string) => void
  onToast(message: unknown, tone?: ToastTone): void
  taskSelection?: { roomId: string; id: string }
}) {
  const workflowRun = useWorkflowsStore((store) =>
    store.runs.find((run) => run.roomId === room.id && (run.status === 'waiting_approval' || run.status === 'waiting_input')),
  )
  const [tab, setTab] = useState<'actions' | 'tasks' | 'progress' | 'bridge'>('actions')
  // 待你处理的外发：等确认的和发送失败的
  const pendingOutbox = useBridgeStore(
    (store) => store.rooms[room.id]?.outbox.filter((item) => item.status === 'pending_approval' || item.status === 'failed').length ?? 0,
  )
  const [selectedTask, setSelectedTask] = useState<{ id: string }>()
  const state = useTasksStore((store) => store.rooms[room.id] ?? emptyRoomTasks)
  const waiting = state.tasks.filter((task) => task.status === 'needs_input' || task.status === 'needs_review').length
  useEffect(() => {
    if (taskSelection?.roomId === room.id) {
      setTab('tasks')
      setSelectedTask(taskSelection)
    }
  }, [room.id, taskSelection])

  useEffect(() => {
    void useTasksStore.getState().loadRoom(room.id)
    return ws?.status$.subscribe(() => {
      if (ws.status$.getSnapshot() === 'connected') void useTasksStore.getState().loadRoom(room.id)
    })
  }, [room.id, ws])

  return (
    <div className={styles.details}>
      {workflowRun && (
        <InlineAlert tone="warning">
          这个房间由工作流「{workflowRun.workflowName}」驱动，正在等你{workflowRun.status === 'waiting_approval' ? '确认' : '回答'}；
          {workflowRun.status === 'waiting_approval' ? (
            <>
              处理完后回到<Link to="/workflows">工作流页</Link>点继续。
            </>
          ) : (
            <>
              请在任务面板回答，运行会自动恢复；可回到<Link to="/workflows">工作流页</Link>查看进度。
            </>
          )}
        </InlineAlert>
      )}
      <Tabs
        className={styles.tabs}
        panelId="room"
        label="房间面板"
        value={tab}
        onChange={setTab}
        tabs={[
          {
            id: 'actions',
            label: (
              <>
                行动项
                {Boolean(state.sessions[0]?.action_items.length) && (
                  <span className={styles.count}>{state.sessions[0].action_items.length}</span>
                )}
              </>
            ),
          },
          { id: 'tasks', label: <>任务{waiting > 0 && <span className={styles.count}>{waiting}</span>}</> },
          { id: 'progress', label: '进度' },
          { id: 'bridge', label: <>群聊{pendingOutbox > 0 && <span className={styles.count}>{pendingOutbox}</span>}</> },
        ]}
      />
      {waiting > 0 && (
        <p role="status">
          <Button size="sm" type="button" onClick={() => setTab('tasks')}>
            {waiting} 个任务需要你处理
          </Button>
        </p>
      )}
      <details className={styles.settings}>
        <summary>房间设置{!room.workspace && <span className={styles.status}> · 未绑定工作区</span>}</summary>
        <RoomSettings room={room} onToast={onToast} />
      </details>
      {state.loading && (
        <p className={styles.status} role="status">
          正在同步行动项与任务…
        </p>
      )}
      {state.error && (
        <InlineAlert tone="danger">
          {state.error}
          <Button size="sm" type="button" disabled={state.loading} onClick={() => void useTasksStore.getState().loadRoom(room.id)}>
            重新加载
          </Button>
        </InlineAlert>
      )}
      <div tabIndex={0} role="tabpanel" id="room-panel-actions" aria-labelledby="room-tab-actions" hidden={tab !== 'actions'}>
        <ActionItemsPanel room={room} onToast={onToast} onQueued={() => setTab('tasks')} />
      </div>
      <div tabIndex={0} role="tabpanel" id="room-panel-tasks" aria-labelledby="room-tab-tasks" hidden={tab !== 'tasks'}>
        {tab === 'tasks' && <TasksPanel room={room} onToast={onToast} onReview={onReview} selectedTask={selectedTask} />}
      </div>
      <div tabIndex={0} role="tabpanel" id="room-panel-progress" aria-labelledby="room-tab-progress" hidden={tab !== 'progress'}>
        {tab === 'progress' && (
          <ProgressPanel
            roomId={room.id}
            onToast={onToast}
            onSelectTask={(id) => {
              setSelectedTask({ id })
              setTab('tasks')
            }}
          />
        )}
      </div>
      <div tabIndex={0} role="tabpanel" id="room-panel-bridge" aria-labelledby="room-tab-bridge" hidden={tab !== 'bridge'}>
        {tab === 'bridge' && <RoomBridge key={room.id} roomId={room.id} />}
      </div>
    </div>
  )
}

function RoomSettings({ room, onToast }: { room: Room; onToast: (message: unknown, tone?: ToastTone) => void }) {
  const personas = useRoundtableStore((state) => state.personas)
  const [editingRoster, setEditingRoster] = useState(false)
  const [roster, setRoster] = useState<RosterDraft>({
    personaIds: room.personaIds,
    moderatorPersonaId: room.moderatorPersonaId,
    deciderPersonaId: room.deciderPersonaId,
    mode: room.mode,
    budget: { ...room.budget },
  })
  const [rosterBusy, setRosterBusy] = useState(false)
  const [rosterError, setRosterError] = useState('')
  const [tplName, setTplName] = useState('')
  const [path, setPath] = useState(room.workspace?.path ?? '')
  const [verifyCmd, setVerifyCmd] = useState(room.workspace?.verifyCommand ?? '')
  const [autoVerify, setAutoVerify] = useState(room.workspace?.autoVerify ?? true)
  const [verifyPresets, setVerifyPresets] = useState<string[]>([])
  const [action, setAction] = useState<'' | 'save' | 'init'>('')
  const busy = action !== ''
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const isRoomRunning = room.status === 'running' || room.status === 'converging' || room.status === 'extracting'

  const latestRoomRef = useRef(room)
  latestRoomRef.current = room
  useEffect(() => {
    const cur = latestRoomRef.current
    setRoster({
      personaIds: cur.personaIds,
      moderatorPersonaId: cur.moderatorPersonaId,
      deciderPersonaId: cur.deciderPersonaId,
      mode: cur.mode,
      budget: { ...cur.budget },
    })
    setPath(cur.workspace?.path ?? '')
    setVerifyCmd(cur.workspace?.verifyCommand ?? '')
    setAutoVerify(cur.workspace?.autoVerify ?? true)
  }, [room.id, room.updatedAt])

  useEffect(() => {
    if (!room.workspace?.path) {
      setVerifyPresets([])
      return
    }
    let alive = true
    void api<{ commands: string[] }>(`${companyPath()}/rooms/${encodeURIComponent(room.id)}/workspace/verify-presets`)
      .then((res) => {
        if (alive) setVerifyPresets(res.commands)
      })
      .catch(() => {
        if (alive) setVerifyPresets([])
      })
    return () => {
      alive = false
    }
  }, [room.id, room.workspace?.path])

  async function saveRoster() {
    if (rosterBusy || !roster.personaIds.length) return
    setRosterBusy(true)
    setRosterError('')
    const companyId = useCompanyStore.getState().currentId
    try {
      const updated = await api<Room>(`${companyPath()}/rooms/${encodeURIComponent(room.id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          personaIds: roster.personaIds,
          moderatorPersonaId: roster.moderatorPersonaId ?? null,
          deciderPersonaId: roster.deciderPersonaId ?? null,
          mode: roster.mode,
          budget: roster.budget,
        }),
      })
      if (companyId !== useCompanyStore.getState().currentId) return
      useRoundtableStore.getState().upsertRoom(updated)
      setEditingRoster(false)
      onToast('本场参会阵容已更新')
    } catch (cause) {
      setRosterError(describeError(cause))
    } finally {
      setRosterBusy(false)
    }
  }

  async function saveRoomAsTemplate() {
    const name = tplName.trim()
    if (!name || rosterBusy || !roster.personaIds.length) return
    setRosterBusy(true)
    setRosterError('')
    const companyId = useCompanyStore.getState().currentId
    try {
      const createdTpl = await api<TeamTemplate>(`${companyPath()}/templates`, {
        method: 'POST',
        body: JSON.stringify({
          name,
          description: `源自房间：${room.title}`,
          ...roster,
        }),
      })
      if (companyId !== useCompanyStore.getState().currentId) return
      useRoundtableStore.getState().upsertTemplate(createdTpl)
      setTplName('')
      onToast(`已另存为团队模板「${createdTpl.name}」`)
    } catch (cause) {
      setRosterError(describeError(cause))
    } finally {
      setRosterBusy(false)
    }
  }

  async function bind(event?: FormEvent<HTMLFormElement>, init = false) {
    event?.preventDefault()
    if (busy) return
    setAction(init ? 'init' : 'save')
    setError('')
    setSaved('')
    const companyId = useCompanyStore.getState().currentId
    const target = init ? (room.workspace?.path ?? '') : path.trim()
    try {
      const result = await api<{ workspace: Room['workspace'] | null }>(`${companyPath()}/rooms/${room.id}/workspace`, {
        method: 'POST',
        body: JSON.stringify(
          init
            ? { path: target, init: true, verifyCommand: verifyCmd.trim() || null, autoVerify }
            : target
              ? { path: target, verifyCommand: verifyCmd.trim() || null, autoVerify }
              : { path: null },
        ),
      })
      if (companyId !== useCompanyStore.getState().currentId) return
      const current = useRoundtableStore.getState().rooms.find((item) => item.id === room.id)
      if (current)
        useRoundtableStore
          .getState()
          .upsertRoom({ ...current, workspace: result.workspace ?? undefined, updatedAt: new Date().toISOString() })
      if (init) setPath(result.workspace?.path ?? target)
      setSaved(init ? '已初始化为 Git 仓库' : '工作区已更新')
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setAction('')
    }
  }
  return (
    <>
      <h2>房间详情</h2>
      <p className={styles.status}>
        {statusLabels[room.status]} · {room.personaIds.length} 个岗位
      </p>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <h3 className={styles.heading} style={{ margin: 0 }}>
          本场阵容
        </h3>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {!isRoomRunning && (
            <Button
              size="sm"
              variant="ghost"
              type="button"
              onClick={() => {
                setEditingRoster((v) => !v)
                setRosterError('')
              }}
            >
              {editingRoster ? '取消调整' : '调整阵容'}
            </Button>
          )}
          <Link to="/team" style={{ fontSize: 'var(--type-caption)' }}>
            管理角色 →
          </Link>
        </div>
      </div>
      {editingRoster ? (
        <div style={{ display: 'grid', gap: 10 }}>
          <RosterFields value={roster} onChange={setRoster} personas={personas} />
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 6 }}>
            <Input
              value={tplName}
              onChange={(e) => setTplName(e.target.value)}
              placeholder="可选：将该阵容另存为新模板…"
              aria-label="另存为模板名称"
            />
            <Button
              size="sm"
              variant="secondary"
              type="button"
              disabled={!tplName.trim() || rosterBusy || !roster.personaIds.length}
              onClick={() => void saveRoomAsTemplate()}
            >
              另存模板
            </Button>
          </div>
          {rosterError && <InlineAlert tone="danger">{rosterError}</InlineAlert>}
          <Button
            size="sm"
            variant="primary"
            type="button"
            disabled={rosterBusy || !roster.personaIds.length}
            onClick={() => void saveRoster()}
          >
            {rosterBusy ? '保存中…' : '保存本场阵容'}
          </Button>
        </div>
      ) : (
        <ul className={styles.roster}>
          {room.personaIds.map((id) => {
            const persona = personas.find((item) => item.id === id)
            return (
              <li key={id}>
                <span className={styles.avatar} style={{ background: personaColor(id) }}>
                  {persona?.name.slice(0, 1) ?? '?'}
                </span>
                <div>
                  <strong>{persona?.name ?? '已删除岗位'}</strong>
                  <small>{persona?.title}</small>
                  {(id === room.moderatorPersonaId || id === room.deciderPersonaId) && (
                    <small className={styles.role}>
                      {[id === room.moderatorPersonaId && '主持', id === room.deciderPersonaId && '拍板'].filter(Boolean).join(' · ')}
                    </small>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      <h3 className={styles.heading}>工作区</h3>
      <p className={styles.path}>
        {room.workspace ? `${room.workspace.path} · ${room.workspace.isGit ? 'Git 仓库' : '普通目录'}` : '未绑定工作区'}
      </p>
      {room.workspace && !room.workspace.isGit && (
        <InlineAlert
          tone="warning"
          actions={
            <Button
              size="sm"
              type="button"
              busy={action === 'init'}
              disabled={action === 'save'}
              onClick={() => void bind(undefined, true)}
            >
              {action === 'init' ? '正在初始化…' : '初始化为 Git 仓库'}
            </Button>
          }
        >
          这是普通目录：任务会直接改里面的文件，做完没法审阅、合并或丢弃，多个任务还会互相覆盖。空目录可以直接初始化为 Git
          仓库，之后每个任务在自己的分支里做，由你审阅后再合并；已有项目请先自己在目录里 git init 并提交一次。
        </InlineAlert>
      )}
      <form className={styles.form} onSubmit={(event) => void bind(event)}>
        <Field label="工作区路径">
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <Input
              name="workspace"
              pathLike
              spellCheck={false}
              value={path}
              disabled={busy}
              onChange={(event) => {
                setPath(event.target.value)
                setSaved('')
              }}
              placeholder="目录完整路径，留空解绑"
            />
            <DirectoryPickerButton
              currentPath={path}
              disabled={busy}
              onPick={(picked) => {
                setPath(picked)
                setSaved('')
              }}
            />
          </div>
        </Field>
        {path.trim() && (
          <>
            <Field label="完工自动质检命令（可选）">
              <Input
                name="verifyCommand"
                pathLike
                spellCheck={false}
                value={verifyCmd}
                disabled={busy}
                onChange={(event) => {
                  setVerifyCmd(event.target.value)
                  setSaved('')
                }}
                placeholder="如 npm run typecheck && npm test，留空则不自动跑质检"
              />
            </Field>
            {verifyPresets.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                <small style={{ color: 'var(--muted)', fontSize: 'var(--type-caption)' }}>探测推荐：</small>
                {verifyPresets.map((cmd) => (
                  <Button
                    key={cmd}
                    size="sm"
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      setVerifyCmd(cmd)
                      setAutoVerify(true)
                      setSaved('')
                    }}
                  >
                    {cmd}
                  </Button>
                ))}
              </div>
            )}
            <Checkbox
              checked={autoVerify}
              disabled={busy}
              onChange={(event) => {
                setAutoVerify(event.target.checked)
                setSaved('')
              }}
              label="编码工位完成后自动运行该质检命令，失败时自动喂回报错自愈修复"
            />
          </>
        )}
        <Button size="sm" type="submit" disabled={busy}>
          {action === 'save' ? '正在保存…' : '保存'}
        </Button>
        {saved && <span role="status">{saved}</span>}
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
      </form>
    </>
  )
}
