# V2-T3a：知识库检索核心（分词、切块、BM25、RRF）

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-T3a`），依赖已经装好（如 `node_modules` 缺失就在仓库根目录 `npm install`）。核心库 `packages/core`（TypeScript，ESM，`.js` 后缀导入，`node:test`，zod v4）。

## 背景

v0.2 要给每家公司挂知识库（设计文档 `docs/superpowers/specs/2026-09-30-roundtable-v0.2-design.md` 第 7 节）。本机没有 embedding 模型，所以**默认检索是零依赖的 BM25**，中文按二元组、英文数字按词。你只做纯算法层：不碰文件系统、不碰接口、不碰 LLM。来源管理与索引器由另一个任务接上。

**先读**：`packages/core/src/executor/adapter.ts`（看代码风格与注释习惯）、`packages/core/test/prompt.test.ts`（测试写法）。

## 要产出（全部在 `packages/core/src/knowledge/`）

### `tokenize.ts`

```ts
/** 把文本切成检索词：CJK 连续段落出二元组（长度 1 的段落出单字），拉丁字母与数字按空白和标点切词并小写，丢弃长度 1 的拉丁词；保留顺序、不去重（BM25 需要词频） */
export function tokenize(text: string): string[]
```
- CJK 范围至少覆盖 `一-鿿`、`㐀-䶿`、`豈-﫿`；全角标点当分隔符。
- 例：`tokenize('登录接口超时')` → `['登录','录接','接口','口超','超时']`；`tokenize('使用 React19 做前端')` → `['使用','react19','做前','前端']`（"做前端"是一个 CJK 段落 → 二元组 `做前`、`前端`）；`tokenize('a 中')` → `['中']`。

### `chunk.ts`

```ts
export type Chunk = {
  /** 稳定 id：`${sourceId}#${序号}`，序号从 0 起 */
  id: string
  sourceId: string
  /** Markdown 标题路径，例如 ['安装','Windows'] */
  headingPath: string[]
  /** 1 起的起止行（含） */
  startLine: number
  endLine: number
  text: string
}
export type ChunkOptions = { sourceId: string; targetChars?: number /* 600 */; maxChars?: number /* 800 */; minChars?: number /* 400 */ }
/** 按 Markdown 标题与空行切块：同一标题下的段落依次累加，达到 targetChars 就封块；单段超过 maxChars 按 maxChars 硬切（尽量在句号/换行处）；结尾不足 minChars 的小块并入上一块（跨标题不并）。纯文本没有标题时只按空行切。 */
export function chunkMarkdown(text: string, opts: ChunkOptions): Chunk[]
```
- 标题行 `#`–`######` 更新 headingPath（深度对应层级，深层被浅层重置）；标题行本身**包含在紧随其后的块的 text 开头**（检索时标题词很有用），但不单独成块。
- 代码围栏（三个反引号）内的内容视为一个段落，不在围栏中间硬切（超长时允许例外并在注释里说明）。
- 字符数按码点计（`[...s].length`）。
- CRLF 归一为 LF 再处理；行号按归一后的行。

### `bm25.ts`

```ts
export type SearchHit = { id: string; score: number }
export type SerializedIndex = { version: 1; k1: number; b: number; docs: Array<{ id: string; len: number }>; postings: Record<string, Array<[docIndex: number, tf: number]>> }
export class Bm25Index {
  constructor(opts?: { k1?: number /* 1.2 */; b?: number /* 0.75 */ })
  /** 同 id 重复 add 视为替换 */
  add(doc: { id: string; text: string }): void
  remove(id: string): boolean
  /** 批量删除，返回删掉的数量（索引器按来源重建时用） */
  removeWhere(pred: (id: string) => boolean): number
  has(id: string): boolean
  get size(): number
  /** 标准 BM25，IDF 取 ln((N - n + 0.5)/(n + 0.5) + 1)；按分数降序，分数为 0 的不返回 */
  search(query: string, limit?: number /* 10 */): SearchHit[]
  toJSON(): SerializedIndex
  static fromJSON(json: SerializedIndex): Bm25Index
}
```
- 内部用 `Map`；删除后 docs 数组允许留空洞（标记 deleted），序列化时压实并重编号。
- `fromJSON` 校验 `version === 1`，否则抛错。
- 查询同样过 `tokenize`；查询词去重后逐词累加。

### `fuse.ts`

```ts
/** 倒数排名融合：score = Σ 1 / (k + rank)，rank 从 1 起；输入若干条已排序命中列表，输出按融合分降序 */
export function rrf(lists: SearchHit[][], k = 60): SearchHit[]
```

### `index.ts`

统一导出上述四个文件的公开成员。

## 测试（`packages/core/test/knowledge-*.test.ts`，四个文件）

- `knowledge-tokenize.test.ts`：上面三个例子；全角标点与英文标点都分隔；连续空白；空串返回 `[]`；大小写归一。
- `knowledge-chunk.test.ts`：三级标题的 headingPath 正确并在返回浅层时重置；块 text 以标题行开头；行号与原文对得上（用 `text.split('\n').slice(startLine-1, endLine).join('\n')` 与块 text 比较，允许块 text 去掉首尾空行）；超过 maxChars 的长段被硬切成多块且每块不超过 maxChars 太多；末尾小块合并；代码围栏不在中间被切；CRLF 输入与 LF 输入结果一致；id 序号连续。
- `knowledge-bm25.test.ts`：三篇中文短文，查询"登录超时"命中含该词的文档排第一；同一词出现次数多的排前；所有文档都有的词贡献很小（比较分差）；`remove` 后不再命中且 `size` 减一；`add` 同 id 替换；`toJSON → fromJSON` 后同一查询结果的 id 顺序与分数（误差 1e-9）一致；空查询返回 `[]`；`limit` 生效。
- `knowledge-fuse.test.ts`：两列表交集项排最前；只在一个列表出现的按其名次；k 影响分数但不改变单列表顺序。

## 验收

仓库根目录 `npm run typecheck` 无输出、`npm test` 全绿（现有测试不能坏）。

## 约束

- 只新建 `packages/core/src/knowledge/{tokenize,chunk,bm25,fuse,index}.ts` 与上述测试文件。不改其他文件、不引任何依赖。
- 不要 `git commit`。注释中文，风格照现有文件（文件头一段说明用途）。
- 结束时用三到五句总结：做了什么、测试数、哪些边界（例如代码围栏超长）做了取舍。
