import { create } from 'zustand'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import type { Workflow, WorkflowRun } from '../api/types'
import type { ServerEvent } from '../api/ws'
import { companyPath, useCompanyStore } from './company'

export type WorkflowInput = Omit<Workflow, 'id' | 'companyId' | 'createdAt' | 'updatedAt'>
export type WorkflowPatch = Partial<WorkflowInput>
type WorkflowsState = {
  workflows: Workflow[]
  runs: WorkflowRun[]
  loading: boolean
  error: string
  load(): Promise<void>
  create(input: WorkflowInput): Promise<Workflow>
  createFromPreset(source: string, name: string): Promise<Workflow>
  update(id: string, patch: WorkflowPatch): Promise<Workflow>
  rotateWebhookToken(id: string): Promise<Workflow>
  remove(id: string): Promise<void>
  run(id: string, input?: string): Promise<WorkflowRun>
  continueRun(runId: string): Promise<WorkflowRun>
  cancelRun(runId: string): Promise<WorkflowRun>
  applyEvents(events: ServerEvent[]): void
  reset(): void
}
const sortRuns = (runs: WorkflowRun[]) => runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
export const useWorkflowsStore = create<WorkflowsState>((set, get) => {
  let generation = 0
  let request = 0
  // 保留加载期间的修改，避免轮询覆盖实时事件或恢复已删除的工作流。
  const workflowsChanged = new Map<string, Workflow | null>()
  const runsChanged = new Map<string, WorkflowRun>()
  function acceptWorkflow(id: string, workflow: Workflow | null) {
    workflowsChanged.set(id, workflow)
    set((state) => ({ workflows: [...state.workflows.filter((item) => item.id !== id), ...(workflow ? [workflow] : [])] }))
  }
  function acceptRun(run: WorkflowRun) {
    runsChanged.set(run.id, run)
    set((state) => ({ runs: sortRuns([...state.runs.filter((item) => item.id !== run.id), run]) }))
  }
  async function save(path: string, method: string, input: unknown) {
    const current = generation
    const result = await api<Workflow>(`${companyPath()}/workflows${path}`, { method, body: JSON.stringify(input) })
    if (current === generation) acceptWorkflow(result.id, result)
    return result
  }
  async function runAction(path: string, input?: { input?: string }) {
    const current = generation
    // 请求期间的新事件优先于可能较早生成的 HTTP 响应。
    const previous = new Map(get().runs.map((run) => [run.id, run]))
    const result = await api<WorkflowRun>(`${companyPath()}/workflows${path}`, {
      method: 'POST',
      ...(input ? { body: JSON.stringify(input) } : {}),
    })
    if (current === generation && get().runs.find((run) => run.id === result.id) === previous.get(result.id)) acceptRun(result)
    return result
  }
  return {
    workflows: [],
    runs: [],
    loading: false,
    error: '',
    reset() {
      ++generation
      ++request
      workflowsChanged.clear()
      runsChanged.clear()
      set({ workflows: [], runs: [], loading: false, error: '' })
    },
    async load() {
      if (get().loading) return
      const current = ++request
      workflowsChanged.clear()
      runsChanged.clear()
      set({ loading: true, error: '' })
      try {
        const path = `${companyPath()}/workflows`
        const [workflows, runs] = await Promise.all([api<{ workflows: Workflow[] }>(path), api<{ runs: WorkflowRun[] }>(`${path}/runs`)])
        if (current !== request) return
        const mergedWorkflows = new Map(workflows.workflows.map((item) => [item.id, item]))
        for (const [id, item] of workflowsChanged) {
          if (item) mergedWorkflows.set(id, item)
          else mergedWorkflows.delete(id)
        }
        const mergedRuns = new Map(runs.runs.map((item) => [item.id, item]))
        for (const [id, item] of runsChanged) mergedRuns.set(id, item)
        set({ workflows: [...mergedWorkflows.values()], runs: sortRuns([...mergedRuns.values()]) })
      } catch (cause) {
        if (current === request) set({ error: describeError(cause) })
      } finally {
        if (current === request) set({ loading: false })
      }
    },
    create: (input) => save('', 'POST', input),
    createFromPreset: (source, name) => save('/from-preset', 'POST', { source, name }),
    update: (id, patch) => save(`/${encodeURIComponent(id)}`, 'PUT', patch),
    rotateWebhookToken: (id) => save(`/${encodeURIComponent(id)}/rotate-token`, 'POST', {}),
    async remove(id) {
      const current = generation
      await api(`${companyPath()}/workflows/${encodeURIComponent(id)}`, { method: 'DELETE' })
      if (current === generation) acceptWorkflow(id, null)
    },
    run: (id, input) => runAction(`/${encodeURIComponent(id)}/run`, { input }),
    continueRun: (id) => runAction(`/runs/${encodeURIComponent(id)}/continue`),
    cancelRun: (id) => runAction(`/runs/${encodeURIComponent(id)}/cancel`),
    applyEvents(events) {
      for (const event of events) {
        if (event.type !== 'workflow:run' || event.companyId !== useCompanyStore.getState().currentId) continue
        const run = event.run as WorkflowRun | undefined
        if (run && typeof run.id === 'string' && typeof run.startedAt === 'string') acceptRun(run)
      }
    },
  }
})
