# T4b：把执行者检测的测试改到新的 PATH 查找方式

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/T4b`）。先在仓库根目录 `npm install`。

## 背景

`packages/core/src/executor/detect.ts` 原来用 `where.exe` / `which` 找可执行文件。本机实测发现：`where.exe` 的输出按控制台代码页（中文 Windows 是 GBK）编码，按 UTF-8 解码后含中文的用户目录变成乱码，拿去 spawn 直接 ENOENT。现在已经改成**进程内按 PATH / PATHEXT 查找**（新增导出 `locateOnPath(name, deps)` 和 `DetectDeps.fileExists`），不再 spawn 任何查找命令。源码已经改好并提交，**不要改 `detect.ts`**。

`packages/core/test/executor-detect.test.ts` 里的 25 个测试还按 `where.exe` / `which` 的假 spawn 剧本写，现在会失败。你的任务是把它们改到新方式，并补 `locateOnPath` 自己的测试。

## 新的查找语义（照此写测试）

- `overridePath[id]` 优先，有则不查 PATH。
- 否则读 `deps.env.PATH`（Windows 也接受 `Path` / `path`），按分隔符（Windows `;`，其他 `:`）切成目录，按顺序遍历。
- Windows：对每个目录按 `deps.env.PATHEXT`（缺省 `.COM;.EXE;.BAT;.CMD`）的顺序拼 `name + ext`，用 `deps.fileExists(candidate)` 判断；**不检查无扩展名的文件**。路径用 `path.win32.join`。
- 非 Windows：只检查 `posix.join(dir, name)`。
- 第一个存在的即返回；都不存在返回 undefined，此时 `detectExecutor` 记 `error: 'PATH 上没有 <id>'`、`found: false`，不再 spawn。
- 找到 `.cmd` 后仍按原逻辑读文件解析垫片（`readFile` 注入）。因为现在不会再出现"无扩展名命中"，原来"where 返回无扩展名文件时读取同目录的 .cmd"那条测试改成：PATHEXT 顺序下 `.cmd` 被命中并解析。

## 要做的

1. 重写假 spawn 剧本：去掉所有 `bin === 'where.exe'` / `bin === 'which'` 分支，改为在 `detectExecutor(s)` 的 `deps` 里传 `env: { PATH: ..., PATHEXT?: ... }`、`platform`、`fileExists`。保留原有测试覆盖的每个行为（版本解析、登录探测参数、超时、错误原文、垫片解析、并行互不影响等）。
2. 断言里"前三次调用是 which"之类的期望删掉；改为断言**没有**任何 spawn 调用的 `bin` 是 `where.exe` 或 `which`。
3. 新增 `locateOnPath` 的测试：
   - Windows：PATH 两个目录，第二个目录里才有 `codex.EXE`（大小写随意），返回第二个目录的完整路径；PATHEXT 顺序：同目录同时有 `x.cmd` 和 `x.exe` 时先返回 `.exe`（默认顺序 `.COM;.EXE;.BAT;.CMD`）；自定义 `PATHEXT` 生效；无扩展名文件不被命中。
   - 非 Windows：直接 `dir/name`；`:` 分隔；找不到返回 undefined。
   - 空 PATH 返回 undefined，`fileExists` 一次都没被调用。
   - 中文目录（如 `C:\Users\张明\.local\bin`）能原样拼进结果，不出现乱码——这就是这次修复的动机。
4. 目标：`npm run typecheck` 与 `npm test` 全部通过（现在核心包应为 238 + 你的测试数，后端包 16）。

## 约束

- 只改 `packages/core/test/executor-detect.test.ts`（可以新增 `packages/core/test/executor-locate.test.ts` 放 `locateOnPath` 的测试）。不要改 `src/`。
- 不要 `git commit`。
- 注释中文。最后三到五句总结：改了什么、测试数、有什么没把握。
