import { ApiError } from './client'

const messages: Record<string, string> = {
  confirm_mismatch: '输入的公司名称不一致',
  last_company: '至少保留一家公司',
  company_not_found: '公司不存在，请刷新列表',
  unauthorized: '请先登录',
  setup_required: '请先完成初始化',
  invalid_credentials: '密码不对',
  llm_unreachable: '连不上模型端点，请确认地址可访问、密钥正确',
  llm_base_url_required: '请先选择一家模型或填写端点地址',
  llm_invalid_url: '端点地址格式不正确，请填写以 http:// 或 https:// 开头的完整地址',
  llm_not_configured: '还没有配置讨论模型：到「设置 → 模型端点」选好默认模型并点「保存设置」',
  room_running: '讨论进行中，先结束再改',
  room_not_running: '房间没有在讨论',
  empty_roster: '阵容为空，先选几个岗位',
  workspace_not_found: '目录不存在，请检查路径',
  workspace_required: '先绑定工作区',
  task_running: '任务执行中',
  answer_failed: '任务当前不在等待回答状态，请确认最新状态后重试',
  plugin_managed: '该工具由插件管理，只能启停',
  not_reviewable: '任务当前状态不能审阅',
  workspace_dirty: '主工作目录有未提交改动，先提交或暂存',
  extracting: '正在提取，稍等',
  workflow_already_running: '该工作流已有运行正在进行或等待确认',
}
const networkMessage = '连不上后端，请确认应用在运行'

export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 0 || error.code === 'network_error') return networkMessage
    if (Object.hasOwn(messages, error.code)) return messages[error.code]
    if (error.code === 'llm_http_error' || error.code === 'llm_bad_response') return `模型端点返回异常：${error.message}`
    if (error.code === 'merge_conflict') return `合并有冲突：${error.message}`
    if (error.code === 'bridge_conflict') return `群聊配置冲突：${error.message}`
    if (error.code === 'bridge_invalid') return `群聊配置无效：${error.message}`
    return error.message
  }
  if (
    error instanceof TypeError &&
    /^(Failed to fetch|fetch failed|NetworkError when attempting to fetch resource\.?|Load failed|Network request failed)$/i.test(
      error.message,
    )
  )
    return networkMessage
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : '操作失败，请稍后重试'
}
