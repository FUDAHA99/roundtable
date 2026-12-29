// 基础契约总览：仅供人工与截图验收，示例操作不写入业务数据。
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Link } from 'react-router'
import {
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  Field,
  Icon,
  IconButton,
  iconNames,
  InlineAlert,
  Input,
  PageHeader,
  Panel,
  Select,
  StatusBadge,
  Switch,
  Tabs,
  Textarea,
  Toast,
  type StatusTone,
  type ToastTone,
} from '../components/ui'
import { setTheme, useThemeStore, type Theme } from '../stores/theme'
import styles from './StyleguidePage.module.css'
import { BrandMark, BrandLockup } from '../components/Brand'

const colors = [
  'bg',
  'surface',
  'surface-raised',
  'surface-inset',
  'text',
  'muted',
  'disabled-text',
  'border',
  'control-border',
  'hover',
  'pressed',
  'accent',
  'accent-hover',
  'accent-pressed',
  'on-accent',
  'accent-soft',
  'focus',
  'info',
  'info-soft',
  'warning',
  'warning-soft',
  'success',
  'success-soft',
  'danger',
  'danger-soft',
  'danger-hover',
  'danger-pressed',
  'overlay',
  'diff-add',
  'diff-remove',
]
const typeScale = ['caption', 'meta', 'ui', 'body', 'section', 'title', 'display', 'code'] as const
const tones: StatusTone[] = ['neutral', 'info', 'warning', 'success', 'danger']
const toneLabels = { neutral: '未派发', info: '执行中', warning: '等待审阅', success: '已完成', danger: '执行失败' }
const variants = ['primary', 'secondary', 'danger', 'ghost'] as const
const variantLabels = { primary: '保存设置', secondary: '查看详情', danger: '删除来源', ghost: '取消编辑' }
const themeOptions: { value: Theme; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
]

export function StyleguidePage() {
  const theme = useThemeStore((state) => state.theme)
  const palette = useRef<HTMLDivElement>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [tab, setTab] = useState('discussion')
  const [toast, setToast] = useState<{ message: unknown; tone?: ToastTone } | null>(null)
  const [dialog, setDialog] = useState(false)
  const dialogInput = useRef<HTMLInputElement>(null)
  const [enabled, setEnabled] = useState(true)

  useEffect(() => {
    document.title = '样式总览 · 圆桌'
    return () => {
      document.title = '圆桌 · 协作空间'
    }
  }, [])
  useEffect(() => {
    function update() {
      const next: Record<string, string> = {}
      palette.current?.querySelectorAll<HTMLElement>('[data-token]').forEach((node) => {
        const color = getComputedStyle(node).backgroundColor
        const rgb = color.match(/^rgb\((\d+), (\d+), (\d+)\)$/)
        next[node.dataset.token!] = rgb
          ? `#${rgb
              .slice(1)
              .map((n) => Number(n).toString(16).padStart(2, '0'))
              .join('')
              .toUpperCase()}`
          : color
      })
      setValues(next)
    }
    update()
    const media = matchMedia('(prefers-color-scheme: dark)')
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [theme])

  const notify = () => setToast({ message: '示例操作已完成；业务数据未更改。', tone: 'info' })
  return (
    <main className={styles.page}>
      <Link to="/">返回圆桌</Link>
      <PageHeader
        title="样式总览"
        description="冷静协作台：讨论、派发与审阅共用的基础契约。"
        actions={
          <fieldset className={styles.themes}>
            <legend>界面主题</legend>
            {themeOptions.map(({ value, label }) => (
              <label key={value}>
                <input type="radio" name="theme" value={value} checked={theme === value} onChange={() => setTheme(value)} />
                <span>{label}</span>
              </label>
            ))}
          </fieldset>
        }
      />

      <section id="brand" aria-label="品牌">
        <Panel title="品牌">
          <p className={styles.note}>
            合流定点：不同视角汇成一个决定；保留标志四周至少 1/8 边长的留白，最小 16px，不拉伸、不旋转、不加效果。
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
            {(['light', 'dark'] as const).map((scheme) => (
              <div
                key={scheme}
                data-theme={scheme}
                style={{
                  colorScheme: scheme,
                  flex: '1 1 440px',
                  minWidth: 0,
                  padding: 16,
                  background: 'var(--bg)',
                  color: 'var(--text)',
                  borderRadius: 6,
                }}
              >
                <p style={{ marginTop: 0 }}>{scheme === 'light' ? '浅色底' : '深色底'} · 彩色标志</p>
                <div style={{ display: 'flex', alignItems: 'end', flexWrap: 'wrap', gap: 16, color: 'var(--accent)' }}>
                  {[16, 32, 64, 256].map((size) => (
                    <div key={size}>
                      <BrandMark size={size} />
                      <div style={{ fontSize: 12 }}>{size}px</div>
                    </div>
                  ))}
                </div>
                <div style={{ marginTop: 24 }}>
                  <BrandLockup />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginTop: 16 }}>
                  <BrandMark size={32} />
                  <span>纯单色 · currentColor</span>
                </div>
              </div>
            ))}
          </div>
          <div className={styles.row} style={{ marginTop: 24 }}>
            <img
              src="/brand/mark.svg"
              alt="透明彩色标志（浅底专用）"
              width="48"
              height="48"
              data-theme="light"
              style={{ colorScheme: 'light', background: 'var(--bg)', borderRadius: 6 }}
            />
            <img src="/brand/mark-tile.svg" alt="应用图标矢量版" width="64" height="64" />
            <img src="/brand/icon-192.png" alt="应用图标栅格版" width="96" height="96" />
            <a href="/brand/lockup-horizontal.svg">横排组合</a>
            <a href="/brand/lockup-horizontal-mono.svg">单色横排</a>
            <a href="/brand/wordmark.svg">路径字标</a>
            <a href="/brand/mark-mono.svg">单色标志</a>
          </div>
        </Panel>
      </section>

      <Panel title="表面与语义色">
        <p className={styles.note}>主面板承载内容，内嵌表面承载输入，浮层承载临时决策；控件边界比装饰分隔线更清晰。</p>
        <div className={styles.palette} ref={palette}>
          {colors.map((name) => (
            <div className={styles.swatch} key={name}>
              <div data-token={name} className={styles.color} style={{ background: `var(--${name})` }} />
              <code>--{name}</code>
              <span>{values[name] ?? '读取中…'}</span>
            </div>
          ))}
        </div>
      </Panel>

      <Panel title="中文排版">
        <div className={styles.typeList}>
          {typeScale.map((name) => (
            <div key={name} className={styles.typeRow}>
              <code>type-{name}</code>
              <p
                style={
                  {
                    fontSize: `var(--type-${name})`,
                    lineHeight: `var(--leading-${name})`,
                    fontFamily: name === 'code' ? 'var(--font-mono)' : undefined,
                  } as CSSProperties
                }
              >
                本轮讨论已完成，等待审阅 12 项变更。<code translate="no">src/task.ts</code>
              </p>
            </div>
          ))}
        </div>
      </Panel>

      <Panel title="按钮与交互状态">
        <p className={styles.note}>悬停第二列查看反馈，按住查看 pressed；用 Tab 检查焦点环。busy 保持原按钮宽度。</p>
        <div className={styles.tableWrap}>
          <table className={styles.matrix}>
            <caption>四种变体，两档高度</caption>
            <thead>
              <tr>
                <th scope="col">变体 / 高度</th>
                <th scope="col">默认</th>
                <th scope="col">悬停提示</th>
                <th scope="col">禁用</th>
                <th scope="col">进行中</th>
              </tr>
            </thead>
            <tbody>
              {variants.flatMap((variant) =>
                (['sm', 'md'] as const).map((size) => (
                  <tr key={`${variant}-${size}`}>
                    <th scope="row">
                      {variant} / {size === 'sm' ? '32' : '36'}
                    </th>
                    <td>
                      <Button variant={variant} size={size} onClick={notify}>
                        {variantLabels[variant]}
                      </Button>
                    </td>
                    <td>
                      <Button variant={variant} size={size} title="悬停改变背景，按住查看按下态" onClick={notify}>
                        {variantLabels[variant]}
                      </Button>
                    </td>
                    <td>
                      <Button variant={variant} size={size} disabled>
                        {variantLabels[variant]}
                      </Button>
                    </td>
                    <td>
                      <Button variant={variant} size={size} busy busyLabel="正在保存…">
                        {variantLabels[variant]}
                      </Button>
                    </td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
        <div className={styles.row}>
          <Button icon={<Icon name="plus" />} onClick={notify}>
            新建来源
          </Button>
          <IconButton label="复制链接" size="sm" onClick={notify}>
            <Icon name="copy" />
          </IconButton>
          <IconButton label="打开设置" onClick={notify}>
            <Icon name="settings" />
          </IconButton>
        </div>
      </Panel>

      <Panel title="表单与字段反馈">
        <div className={styles.forms}>
          <Field label="来源名称" hint="用于在讨论中引用这份资料。" required>
            <Input name="sourceName" autoComplete="off" placeholder="例如：团队交付规范…" />
          </Field>
          <Field label="来源网址" hint="仅接受完整网址。" error="网址缺少域名，请补全后重试。" required>
            <Input name="sourceUrl" type="url" autoComplete="off" defaultValue="https://" />
          </Field>
          <Field label="工作区路径" hint="路径输入不会触发拼写检查。">
            <Input name="workspace" type="path" autoComplete="off" defaultValue="F:\roundtable\packages\web" />
          </Field>
          <Field label="执行者">
            <Select name="executor" defaultValue="codex">
              <option value="codex">Codex</option>
              <option value="claude">Claude</option>
              <option value="human">人工处理</option>
            </Select>
          </Field>
          <Field label="补充说明" hint="保留上下文，帮助岗位理解目标。">
            <Textarea name="notes" autoComplete="off" placeholder="例如：请先核对验收标准…" />
          </Field>
          <Field label="归档路径" hint="来源已归档，当前不可编辑。">
            <Input name="archive" disabled defaultValue="docs/archive" />
          </Field>
          <Field label="已锁定执行者">
            <Select name="lockedExecutor" disabled>
              <option>人工处理</option>
            </Select>
          </Field>
          <Field label="已归档说明">
            <Textarea name="archivedNotes" disabled defaultValue="本轮已结束，内容保持只读。" />
          </Field>
        </div>
        <div className={styles.row}>
          <Checkbox label="会后提炼岗位备忘" name="memo" defaultChecked />
          <Checkbox label="归档后不可修改" disabled defaultChecked />
          <Switch
            label="自动提取行动项"
            name="autoExtract"
            checked={enabled}
            onChange={(event) => setEnabled(event.currentTarget.checked)}
          />
          <Switch label="连接后启用" disabled />
        </div>
      </Panel>

      <Panel title="状态与就地反馈">
        <div className={styles.row}>
          {tones.map((tone) => (
            <StatusBadge key={tone} tone={tone} dot>
              {toneLabels[tone]}
            </StatusBadge>
          ))}
        </div>
        <div className={styles.stack}>
          {tones.map((tone) => (
            <InlineAlert
              key={tone}
              tone={tone}
              actions={
                tone === 'danger' ? (
                  <Button size="sm" onClick={notify}>
                    重试连接
                  </Button>
                ) : undefined
              }
            >
              {tone === 'danger' ? '连接中断，请检查本地服务后重试。' : `${toneLabels[tone]}：本轮任务的进展会保留在房间里。`}
            </InlineAlert>
          ))}
        </div>
      </Panel>

      <Panel
        title="空态与下一步"
        actions={
          <Button size="sm" onClick={notify}>
            刷新来源
          </Button>
        }
      >
        <div className={styles.emptyGrid}>
          <EmptyState
            size="page"
            title="还没有会议房间"
            description="创建一个议题，邀请岗位一起讨论。"
            action={
              <Button variant="primary" icon={<Icon name="plus" />} onClick={notify}>
                新建房间
              </Button>
            }
          />
          <EmptyState
            size="panel"
            title="暂无行动项"
            description="完成一轮讨论后，可以从结论中提取行动项。"
            action={<Button onClick={notify}>查看讨论</Button>}
          />
        </div>
      </Panel>

      <Panel title="标签页与键盘操作">
        <Tabs
          panelId="guide"
          label="工作阶段示例"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'discussion', label: '讨论' },
            { id: 'tasks', label: '任务' },
            { id: 'review', label: '审阅' },
          ]}
        />
        {[
          ['discussion', '先明确议题与验收标准。'],
          ['tasks', '将行动项交给合适的执行者。'],
          ['review', '核对变更，再决定是否合并。'],
        ].map(([id, content]) => (
          <div
            className={styles.tabPanel}
            key={id}
            id={`guide-panel-${id}`}
            role="tabpanel"
            aria-labelledby={`guide-tab-${id}`}
            tabIndex={0}
            hidden={id !== tab}
          >
            {content}
          </div>
        ))}
      </Panel>

      <Panel title="提示与模态对话框">
        <div className={styles.row}>
          <Button onClick={() => setToast({ message: '设置已保存。', tone: 'success' })}>成功提示</Button>
          <Button onClick={() => setToast({ message: new Error('连接失败，请检查端点地址后重试。') })}>错误提示（自动推断）</Button>
          <Button onClick={() => setToast({ message: '任务已进入队列，可以继续讨论。', tone: 'info' })}>信息提示</Button>
          <Button onClick={() => setDialog(true)}>打开对话框</Button>
        </div>
        <p className={styles.note}>错误常驻；其余提示在鼠标或焦点离开后重新计时。对话框可用 Escape 关闭并返回触发按钮。</p>
      </Panel>

      <Panel title="图标">
        <div className={styles.icons}>
          {iconNames.map((name) => (
            <div key={name}>
              <span>
                <Icon name={name} />
                <Icon name={name} size={20} />
              </span>
              <code>{name}</code>
            </div>
          ))}
        </div>
      </Panel>
      <Panel title="数字对齐">
        <div className={styles.tableWrap}>
          <table className={`${styles.data} tabular`}>
            <caption>三项示例任务的耗时与变更量</caption>
            <thead>
              <tr>
                <th scope="col">任务</th>
                <th scope="col">耗时（秒）</th>
                <th scope="col">新增行</th>
                <th scope="col">删除行</th>
              </tr>
            </thead>
            <tbody>
              {[
                ['统一令牌', 12, 128, 36],
                ['校对文案', 108, 24, 8],
                ['检查键盘操作', 36, 9, 2],
              ].map(([label, ...nums]) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  {nums.map((n, i) => (
                    <td key={i}>{n}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      {toast && <Toast key={`${toast.tone}-${String(toast.message)}`} {...toast} onClose={() => setToast(null)} />}
      <Dialog
        open={dialog}
        onClose={() => setDialog(false)}
        title="为本轮讨论命名"
        description="这是组件示例，保存不会创建真实房间。"
        initialFocusRef={dialogInput}
      >
        <div className={styles.stack}>
          <Field label="议题名称" required>
            <Input ref={dialogInput} name="topic" autoComplete="off" defaultValue="统一讨论与审阅的验收标准" />
          </Field>
          <div className={styles.row}>
            <Button
              variant="primary"
              onClick={() => {
                setDialog(false)
                setToast({ message: '示例名称已保存。' })
              }}
            >
              保存名称
            </Button>
            <Button onClick={() => setDialog(false)}>取消</Button>
          </div>
        </div>
      </Dialog>
    </main>
  )
}
