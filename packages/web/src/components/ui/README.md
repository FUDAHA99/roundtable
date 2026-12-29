# 圆桌基础组件（方向 A）

本目录是后续主壳、资源页、讨论与审阅任务共用的契约。统一从 `components/ui` 导入；React 19 原生 ref 可直接传给 Button / IconButton / Input / Textarea / Select / Checkbox / Switch。无新依赖，无在线字体。样式预览在 `/styleguide`，不加入侧栏，需要已登录并完成或跳过首启向导。

## 令牌与主题

- `--bg` 是工作台底，`--surface` 是普通面板，`--surface-inset` 是输入或日志底，`--surface-raised` 是浮层。面板没有阴影；只为浮层使用 `--shadow-popover/dialog`。
- 分隔线用 `--border`，需要辨认的控件边界用 `--control-border`；焦点环用 `--ring` / `--focus` / `--ring-offset`。不要用装饰分隔线色画输入轮廓。
- 主动作是 `--accent` / `--on-accent`；危险动作是 danger 前景与轮廓、danger-soft 底。状态文本使用五种语义色，不以角色头像颜色表示任务状态。
- 新页面使用 `--type-*` 与 `--leading-*` 成对令牌，元信息 13/20，操作 14/22，讨论正文 15/26，节标题 16/24，页标题 20/28。display 24/32 仅用于首启；正文最大宽度建议 52em。代码使用 `--font-mono`，比较数字使用 `.tabular`。
- 旧 `--color-*`、`--space-1…6`、`--font-sm/md/lg/xl` 和圆角名继续有效。旧字号保留 12/14/18/26 和全局 40px 控件几何尺寸，避免未迁移页面布局回归；新组件使用 32/36px。勿把旧 font-xl 当成新页标题。
- 布局令牌为 sidebar 224、details 340、page-gutter 24、panel-padding 16；本工作包不改变旧页面的栏宽，后续迁移时显式消费。
- 色值在 `tokens.css` 中用 `light-dark()` 定义一次（面向支持该函数的现代 Chrome / Electron，本次实测 Chrome 154）。两处 color-scheme 选择器支持系统深色和显式深色；`data-theme="light"` 覆盖系统深色。
- `useThemeStore(s => s.theme)` 读取偏好；`setTheme('system' | 'light' | 'dark')` 或 store 内同名动作同步应用并写入 `rt.theme`。system 移除 data-theme，实时跟随 OS。HTML 头部先恢复主题，main 再同步 store；两处 theme-color 随偏好更新。设置页入口留给资源任务。
- z-index：sticky 10、drawer 20、popover 30、dialog 40、toast 50。原生模态 dialog 属于浏览器 top layer，普通全局 Toast 不会盖过它；对话框内失败请用 InlineAlert，成功关闭后再发 Toast。

## Props 与使用场景

| 组件           | Props（默认值）                                                                                                                                  | 何时使用 / 状态约定                                                                                                                                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Button         | 原生 button 属性；variant=`secondary`（primary/secondary/danger/ghost）；size=`md`（sm/md）；busy=false；busyLabel=`正在处理…`；icon?: ReactNode | 提交与动作；默认 type=button，表单提交显式 type=submit。icon 用 16px Icon。busy 时按钮保持可聚焦（不加 disabled，而是 aria-disabled + 拦截点击），原内容占位不变、居中 spinner 和可访问进行中文案，键盘焦点与 aria-busy 播报都不丢；disabled 使用专用前景，无整体透明度。 |
| IconButton     | Button 属性（无 icon/aria-label/title）；必填 label；children 放 Icon                                                                            | 复制、关闭等纯图标动作；label 同时产生 aria-label/title，别只靠图形。                                                                                                                                                                                                     |
| Field          | label；hint?；error?；required?；htmlFor?；children 单个控件                                                                                     | 子控件必须透传 id/required/aria-*。id 优先 htmlFor、子控件 id、自动 useId；保留原 aria-describedby 并追加 hint/error，错误产生 aria-invalid 和 danger 边界。不要把多个控件或 Fragment 塞进去。                                                                            |
| Input          | 全部原生 input 属性；pathLike=false；type=`text`                                                                                                 | text/url/email 等单行输入；type=path 会渲染原生 text，或用 pathLike。url/email/path 默认 spellCheck=false，可显式覆盖；业务方提供 name、autoComplete、label。                                                                                                             |
| Textarea       | 全部原生 textarea 属性；rows=3                                                                                                                   | 中文长内容，15/26 行高，可垂直调整；不会拦截粘贴或 IME。                                                                                                                                                                                                                  |
| Select         | 全部原生 select 属性；children 放 option/optgroup                                                                                                | 简单选项用原生弹出菜单；箭头是内联 SVG 背景，深色可读；multiple/size 列表和强制颜色模式回退原生外观。                                                                                                                                                                     |
| Checkbox       | 原生 input 属性（不含 type/children）；必填 label                                                                                                | 多选、确认项；整条 label 可点击，支持原生受控与 defaultChecked。                                                                                                                                                                                                          |
| Switch         | 原生 input 属性（不含 type/role/children/aria-checked）；必填 label                                                                              | 即时开关；role=switch 的 checkbox，Space 切换；支持 checked/onChange 或 defaultChecked；aria-checked 随选中态更新。                                                                                                                                                       |
| StatusBadge    | 原生 span 属性；tone=`neutral`；dot=false；children                                                                                              | 13/20、4px 圆角，必须有状态文字；neutral/info/warning/success/danger。                                                                                                                                                                                                    |
| taskStatusTone | (status: string) → StatusTone                                                                                                                    | queued/running→info；needs_input/needs_review→warning；merged/done→success；failed→danger；discarded/cancelled/todo/未知→neutral，覆盖 core 状态表。显示中文文案仍由页面提供。                                                                                            |
| Panel          | 原生 section 属性（title 改为 ReactNode）；title?；actions?；children                                                                            | 分组而非每一行套卡片；title 渲染 h2，actions 右对齐可折行，普通表面、1px 分隔、6px 圆角、16px 内边距。                                                                                                                                                                    |
| PageHeader     | 原生 header 属性（title 改为 ReactNode）；title；description?；actions?                                                                          | 页面唯一 h1、13px 说明、右侧动作；窄屏折行保留完整标题。不要在同页嵌套多个 PageHeader。                                                                                                                                                                                   |
| EmptyState     | size=`panel`（page/panel）；title；description；action?                                                                                          | 页级居中宽松（h2），面板级紧凑（h3）；原因与下一步写具体，不显示大插画。                                                                                                                                                                                                  |
| InlineAlert    | tone=`info`；children；actions?                                                                                                                  | 靠近操作的加载/错误/结果说明；danger 使用 role=alert，其余 role=status；操作区可以放重试按钮。                                                                                                                                                                            |
| Tabs           | tabs: readonly {id,label}[]；value；onChange；panelId；label；className?                                                                         | 受控横向自动激活标签；选中项 tabindex=0，其余 -1；左右循环、Home/End 跳转。panelId 是本组唯一前缀，详见下方示例；空数组不渲染按钮，value 必须是有效 id。                                                                                                                  |
| Toast          | message: unknown；onClose；tone?: success/error/info                                                                                             | 仍保留原 `components/Toast` 导入地址及 CSS，通过 ui 同时导出。Error 默认 error，普通字符串默认 success；已经转成字符串的错误须显式 tone=error。错误常驻；其余 3500ms；鼠标/焦点停留时暂停，离开后重新给足 3500ms。应用一次显示一个。                                      |
| Dialog         | open；onClose；title；description?；initialFocusRef?；children                                                                                   | 原生 showModal 隔离背景与约束焦点；默认聚焦关闭按钮，可传稳定 ref 指定首个字段；Escape 调用 onClose，父组件必须设 open=false；关闭/卸载归还触发元素焦点。点击遮罩不隐式取消。内容区域可滚动。                                                                             |
| Icon           | name: IconName；size=16（16/20）；其余 SVG 属性                                                                                                  | 内联 1.5px currentColor 描边、固定 aria-hidden；loader 旋转，减少动态偏好下停止。导出 iconNames 可遍历。不要给装饰图标重复 aria-label。                                                                                                                                   |

## 接线示例

```tsx
import { Button, Field, Input, StatusBadge, taskStatusTone, Tabs } from '../components/ui'

<Field label="工作区路径" required hint="选择任务可以访问的目录。" error={pathError}>
  <Input name="workspace" pathLike autoComplete="off" value={path} onChange={e => setPath(e.target.value)} />
</Field>
<Button type="submit" variant="primary" busy={saving} busyLabel="正在保存…">保存设置</Button>
<StatusBadge tone={taskStatusTone(task.status)} dot>{statusLabels[task.status]}</StatusBadge>

<Tabs panelId="resources" label="来源视图" tabs={tabs} value={tab} onChange={setTab} />
{tabs.map(({ id }) => <div key={id} role="tabpanel" id={`resources-panel-${id}`}
  aria-labelledby={`resources-tab-${id}`} hidden={tab !== id} tabIndex={0}>
  {/* 内容较重时可按 tab 条件挂载；确保 aria-controls 指向的容器始终存在。 */}
</div>)}
```

Tabs 只拥有 tablist，不接管业务内容、数据请求和路由。RoomDetails 保留 `room-tab-*` / `room-panel-*` 原 ID，className 只负责 sticky 定位，不重写 tab 按钮。

## 页面迁移时的替换对照

| 现有写法                                            | 替换方式                                                                                         |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `button className={styles.primary}` / `.saveButton` | `<Button variant="primary">`，去掉旧 class 的背景、前景与尺寸；不要继续用 surface 当主按钮前景。 |
| 普通编辑/取消按钮 / 危险删除按钮                    | `<Button>` / `<Button variant="danger">`；危险确认逻辑仍属于业务页，不在 Button 内隐式加入。     |
| 关闭符号、菜单字符、emoji 动作图标                  | `<IconButton label="关闭面板"><Icon name="x" /></IconButton>`；有文字动作可用 Button icon。      |
| 各页自写 `.badge`、硬编码浅黄待审阅                 | StatusBadge + taskStatusTone；删除冲突的局部背景色，状态中文标签保留。                           |
| `label + input + .hint/.error`                      | Field + Input/Textarea/Select，error 放进 Field；不要复制 aria 关联逻辑。                        |
| `.muted` 的元信息                                   | 保留文本，用 muted、type-meta/leading-meta；不能所有辅助段落都变成 alert。                       |
| `.muted` 的操作结果 / `.error` 加重试               | InlineAlert，danger + actions 重试；长期表单错误优先 Field。                                     |
| `.empty` 的无内容提示                               | EmptyState（面板 panel / 整页 page），明确原因和下一步 action。                                  |
| 资源页重复 h1+说明+按钮                             | PageHeader；列表区按信息分组用 Panel，不逐项套面板。                                             |
| Team 自写 tablist                                   | Tabs；补齐 panelId 命名、tabpanel、hidden 和 aria-labelledby。                                   |
| 自写固定浮层与遮罩                                  | 真正模态决策用 Dialog；侧栏抽屉仍由主壳任务实现，不拿 Dialog 假装非模态导航。                    |

主壳负责人消费布局令牌；资源负责人迁移表单和页头；讨论/审阅负责人保留 IME 保护、状态中文文案和 diff 的 +/-，diff 背景使用 diff-add/remove，代码文本仍用 text。共享契约缺口集中反馈，避免三个任务各自复制变体。

## 检查入口

`npm run lint`、`npm run format:check`、`npm run typecheck`、`npm -w @roundtable/web test`、`npm -w @roundtable/web run build`。ESLint 通过 `no-restricted-imports` 强制业务代码统一从 `components/ui` 桶入口导入并拦截空 `.catch()` 静默吞错；测试扫描所有 CSS Module 变量、验证标签键盘函数、core 状态表、共享契约单源性与 Toast 推断。浏览器验收脚本与报告保存在本包 `tests/ui-browser-check.mjs`、`UI-VERIFICATION.md`，截图及登录态在本包 `.tmp-shots/`（已忽略）；不要提交登录令牌。
