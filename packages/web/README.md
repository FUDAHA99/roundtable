# 圆桌前端

React 19、React Router 7、Zustand、Vite 7 与 CSS Modules。所有请求和 WebSocket 都使用当前站点的 Cookie 会话。

## 开发与构建

在仓库根目录安装依赖，并分别在两个终端启动后端和前端：

```sh
npm install
npx tsx packages/server/bin/roundtable-server.ts --mode server --port 8787 --data-dir .tmp-data
npm -w @roundtable/web run dev
```

Vite 将 `/api` 和 `/ws` 代理到 `http://127.0.0.1:8787`。

```sh
npm run typecheck
npm -w @roundtable/web test
npm test
npm -w @roundtable/web run build
npx tsx packages/server/bin/roundtable-server.ts --mode server --port 8787 --data-dir .tmp-data --web-dist packages/web/dist
```

构建产物使用站内 `/assets/` 路径，后端提供单页路由回退。验证后停止服务并删除本次创建的 `.tmp-data`。

## 页面与接口

- `/`：房间列表、新建房间、连接状态；已通过桌面本地令牌认证的会话可直接进入。
- `/company`：公司 Markdown 档案，供所有会议岗位读取。
- `/team`：岗位按部门分组，右侧编辑；团队模板支持阵容顺序、主持与拍板、模式和预算。
- `/rooms/:roomId`：讨论工具条、流式消息、插话与轮次结果；右栏显示阵容并绑定或解绑工作区。
- `/setup`、`/login`：密码表单，显示后端错误原文及 429 重试倒计时。
- `/settings`：模型发现、执行者检测与执行设置。密钥留空不修改，勾选清除后保存才会删除；发现的模型进入草稿，点击保存后持久化。
- `connectWs()`：提供房间订阅、批量事件回调及 `status$.getSnapshot()/subscribe()`；返回的 `close()` 必须在使用者卸载时调用。失败后按 1、2、4、8、16、30 秒重连，成功后恢复订阅。
- 主题默认跟随系统，也可通过根元素 `data-theme="light"` 或 `data-theme="dark"` 指定。

消息历史首次不传 `limit` 全量读取，WebSocket 草稿按消息 ID 累积并在落盘时替换。重连从断线时的已确认序号补拉；如果先收到了更高序号的新消息，仍保留缺口前的游标。Markdown 仅渲染段落、列表、粗体和行内代码，原始 HTML 作为文字显示。

当前后端的岗位、模板 PUT 不支持 `null` 清除可选字段：已保存的模型、温度、执行者、系统提示词，以及模板主持人与拍板人可以改值但不能撤销；表单会明确提示，避免保存后静默保留旧值。新建时这些字段可以留空，模板预算的词元上限可以清空；房间工作区支持解绑。

## T5 骨架验证记录（2026-09-30，历史）

- 根目录 `npm run typecheck` 通过，覆盖所有工作区。
- 接口与 WebSocket 的隔离检查通过：Cookie、错误跳转、退避及重订阅、心跳、关闭清理；设置加载和保存的交错响应不会覆盖较新的状态。
- `npm test`、前端构建和后端 `tsx` 启动均被当前 Windows 运行环境的 `spawn EPERM` 阻断。尝试原生配置加载仍无法完成构建，未生成 `dist/index.html`。
- 真实浏览器打开 Vite 地址后看到了 `spawn EPERM` 错误遮罩，`/src/main.tsx` 返回 500；未进入初始化页面，因此初始化、设置保存、9router 模型发现、退出和错误密码流程尚未验证。
- `.tmp-data` 未创建；未提交 Git。

## T13 验证记录（2026-09-30）

实现范围仅 `packages/web/**`，没有新增运行时依赖，没有提交 Git；保留了任务开始前已有的后端工作区改动。

### 检查与环境

- 根目录 `npm install`、`npm run typecheck` 通过，类型检查覆盖全部工作区。
- `npm -w @roundtable/web run build` 在 Vite 加载配置时因 esbuild 的 `spawn EPERM` 失败；原生配置加载也遇到 Node 子进程管道限制。标准 `tsx` 后端启动和 Vite dev 同样受阻，不能记为标准构建通过。
- 直接调用仓库已有的 `esbuild.exe`，将前后端打包到系统临时目录后，真实后端在 `http://127.0.0.1:8787` 提供同源页面、API 与 WebSocket。没有为验证更改后端、Vite 配置或安装依赖。
- 9 项前端聚焦测试通过：消息排序去重、增量替换与失败清理、房间隔离、轮次快照、重连缺口游标、HTTP/WS 房间竞态、安全 Markdown、房间列表并发更新和旧列表响应。当前环境的 Node 测试子进程也受限，实际通过方式为直接编译测试到临时 CJS 后由 Node 同进程运行；常规环境可执行 `npm -w @roundtable/web test`。
- 浏览器只读访问确认 `/setup` 标题为“圆桌 · 协作空间”，密码表单正常渲染，没有空白页或框架错误遮罩，控制台没有错误或警告，并保存了初始化页截图。Browser 插件未提供，使用现有 Playwright；其填写、点击调用被审批策略 `never` 拦截，独立测试 Chrome 则因 Mojo/Crashpad 通道拒绝访问退出。未复用用户浏览器会话或降低浏览器安全设置。

### 按验收步骤记录

下面的业务结果来自真实 HTTP + WebSocket + `ocg/glm-5.3`，**不是浏览器交互通过**；所有表单点击、视觉分组、光标、滚动、快捷键、移动端及错误提示消失时间仍待交互验收。

| 步骤                     | 实际结果                                                                                                         |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| 设置访问密码             | `/api/auth/setup` 返回 200，Cookie 会话已认证；浏览器停在初始化页，未能填写。                                    |
| 设置端点、发现及保存模型 | `http://localhost:20128/v1` 可用，发现 149 个模型，保存默认模型 `ocg/glm-5.3` 后读取一致。                       |
| 写公司档案               | 保存 93 字测试 Markdown 后重新读取一致。                                                                         |
| 岗位分组与风格           | 返回 14 个岗位、9 个部门；修改 `qa` 风格并重新读取一致。部门分组的实际视觉展示未验证。                           |
| 从“上线前检查”创建房间   | 5 个预置模板存在；创建后阵容为 `pm / qa / devops`，主持与拍板均为 `pm`，固定轮转、`rounds=1`，返回 201。         |
| 工作区                   | 绑定当前 Git worktree，返回 `isGit=true`。                                                                       |
| 开始与流式发言           | 开始返回 202；收到 100 个真实 delta，三条模型消息分别有 22 / 22 / 56 段增量。界面逐字显示未能交互验证。          |
| 插话                     | 首个发言增量到达后插话返回 201，用户消息保存为 seq 1，两条岗位发言为 seq 2、3。                                  |
| 自然收敛与结束           | 约 103 秒后保存 seq 4、`kind=convergence`，最终 `converged / 2 步 / 7658 token`，状态 ended，没有 engine:error。 |
| 断线补拉                 | 第二个 WS 客户端在 seq 1 断线，重连后 `afterSeq=1` 准确返回 seq 2、3、4，包含收敛陈述。                          |

捕获真实收敛阶段的 56 批事件后，使用前端实际 `applyDiscussionEvents` 重放：草稿内容从 6 字增长至 599 字，落盘后草稿清空，历史恰为 seq 1–4，收敛标签和结束记录与后端一致；再次合并全量历史没有重复。该重放只覆盖后加入观察者收到的收敛尾段，没有声称捕获全轮所有原始事件。

验收证据（API 步骤日志、尾段真实事件、初始化页截图）留在本机系统临时目录 `roundtable-T13-a98efb1f42d14d5d8e50b1dde5149222`，不纳入仓库。测试结束后停止本次后端并删除 `.tmp-data`；完整浏览器验收与标准 Vite 构建仍需在允许子进程和浏览器交互的环境复跑。
