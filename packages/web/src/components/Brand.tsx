// 由 scripts/build-brand-assets.mjs 生成，几何与静态品牌资产保持一致。
import wordmark from '../../public/brand/wordmark.svg?raw'

export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="currentColor" aria-hidden="true" focusable="false">
      <path d="M6 8H18C18 20 28 26 40 26H42V38H40C28 38 18 44 18 56H6C6 45 11 37 20 32C11 27 6 19 6 8Z M48 26H60V38H48Z" />
    </svg>
  )
}

export function BrandLockup() {
  return (
    <span
      role="img"
      aria-label="圆桌 Roundtable"
      style={{ display: 'inline-flex', alignItems: 'center', gap: 10, width: 256, maxWidth: '100%', color: 'var(--accent)' }}
    >
      <BrandMark size={40} />
      <span
        aria-hidden="true"
        style={{ display: 'flex', flex: 1, minWidth: 0, color: 'var(--text)' }}
        dangerouslySetInnerHTML={{ __html: wordmark }}
      />
    </span>
  )
}
