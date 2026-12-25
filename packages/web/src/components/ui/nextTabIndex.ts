// 横向标签的自动激活键盘规则；不识别的按键返回 null，不阻止浏览器默认行为。
export function nextTabIndex(current: number, key: string, count: number): number | null {
  if (count <= 0) return null
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (key === 'ArrowRight') return (current + 1) % count
  if (key === 'ArrowLeft') return (current + count - 1) % count
  return null
}
