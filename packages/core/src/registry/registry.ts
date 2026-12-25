// 通用注册表：按 id 登记、查询、列举。五类扩展点（执行者、知识加载器、触发器、工作流步骤、通知器）都用它，
// v0.2 由内置代码与声明式插件填充，v0.3 的代码插件走同一接口（设计 10.4）。
export type RegistryItem = { id: string }

export class Registry<T extends RegistryItem> {
  private readonly items = new Map<string, T>()

  constructor(readonly kind: string) {}

  /** 重复 id 默认抛错；replace 为 true 时覆盖（插件重载） */
  register(item: T, opts: { replace?: boolean } = {}): T {
    if (!item.id) throw new Error(`${this.kind} 注册项缺少 id`)
    if (this.items.has(item.id) && !opts.replace) throw new Error(`${this.kind} 已有 id 为 ${item.id} 的注册项`)
    this.items.set(item.id, item)
    return item
  }

  unregister(id: string): boolean {
    return this.items.delete(id)
  }

  get(id: string): T | undefined {
    return this.items.get(id)
  }

  has(id: string): boolean {
    return this.items.has(id)
  }

  /** 按登记顺序 */
  list(): T[] {
    return [...this.items.values()]
  }

  get size(): number {
    return this.items.size
  }
}
