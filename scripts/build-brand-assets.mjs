// 手绘几何为母版；字标已经转路径，重建无需字体。Playwright 仅从本机 npx 缓存读取。
import { readFile, writeFile, mkdir, readdir, access } from 'node:fs/promises'
import { resolve, join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const brand = join(root, 'packages/web/public/brand')
const concepts = join(root, 'docs/superpowers/brand/concepts')
const desktop = join(root, 'apps/desktop/build')
const temp = join(root, '.tmp-shots/brand-build')
for (const folder of [brand, concepts, desktop, temp]) await mkdir(folder, { recursive: true })
const write = (folder, name, text) => writeFile(join(folder, name), text + '\n')
const svg = (body, box = '0 0 64 64', fill = 'currentColor') =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="${box}" fill="${fill}">${body}</svg>`
const path = (d) => `<path d="${d}"/>`
const marks = [
  // 座席环：三段弧线与一个向外发言的座席。
  'M28 4V16A16 16 0 0 0 16 28H4A28 28 0 0 1 28 4Z M36 4A28 28 0 0 1 60 28H48A16 16 0 0 0 36 16Z M4 36H16A16 16 0 0 0 28 48V60A28 28 0 0 1 4 36Z M48 36H60V60L49 53A28 28 0 0 1 36 60V48A16 16 0 0 0 48 36Z',
  // 合流定点：两个弧形视角收束，独立方点表示人确认后的决定。
  'M6 8H18C18 20 28 26 40 26H42V38H40C28 38 18 44 18 56H6C6 45 11 37 20 32C11 27 6 19 6 8Z M48 26H60V38H48Z',
  // 圆字印：外框保留“囗”，内横与开口把“员”约为一张有出口的桌面。
  'M18 4H46Q60 4 60 18V46Q60 60 46 60H18Q4 60 4 46V18Q4 4 18 4Z M18 16Q16 16 16 18V46Q16 48 18 48H46Q48 48 48 46V18Q48 16 46 16Z M22 22H42V30H22Z M22 36H42V44H34V52H26V44H22Z',
]
const names = ['座席环', '合流定点', '圆字印']
const subtitles = ['围桌而坐，有人正在发言', '让不同视角，落成一个决定', '从「圆」出发，给行动留一个出口']
const wordSvg = await readFile(join(brand, 'wordmark.svg'), 'utf8')
const words = wordSvg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
const lockup = (mark, mono = false) =>
  `<g fill="${mono ? 'currentColor' : '#B45309'}">${path(mark)}</g><g transform="translate(80 0)">${words}</g>`
const tile = (mark) =>
  `<rect width="64" height="64" rx="14" fill="#C2590A"/><g fill="#FCFBF9" transform="translate(6.4 6.4) scale(.8)">${path(mark)}</g>`
const mark = marks[1]
await write(brand, 'mark.svg', svg(path(mark), undefined, '#B45309'))
await write(brand, 'mark-mono.svg', svg(path(mark)))
await write(brand, 'mark-tile.svg', svg(tile(mark)))
await write(
  brand,
  'lockup-horizontal.svg',
  svg(
    `<style>svg{color:#1C1A17}@media(prefers-color-scheme:dark){svg{color:#EFECE6}g:first-of-type{fill:#F59E0B}}</style>${lockup(mark)}`,
    '0 0 366 64',
  ),
)
await write(brand, 'lockup-horizontal-mono.svg', svg(lockup(mark, true), '0 0 366 64'))
await write(brand, 'favicon.svg', svg(`<style>svg{fill:#B45309}@media(prefers-color-scheme:dark){svg{fill:#F59E0B}}</style>${path(mark)}`))
await write(
  brand,
  'manifest.webmanifest',
  JSON.stringify(
    {
      name: '圆桌',
      short_name: '圆桌',
      lang: 'zh-CN',
      start_url: '/',
      display: 'standalone',
      background_color: '#EAE6DF',
      theme_color: '#B45309',
      icons: [192, 512].map((size) => ({ src: `/brand/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any' })),
    },
    null,
    2,
  ),
)

// 保证 React 内联标志与导出文件共用同一条路径；字标导入已提交的静态 SVG。
await write(
  join(root, 'packages/web/src/components'),
  'Brand.tsx',
  `// 由 scripts/build-brand-assets.mjs 生成，几何与静态品牌资产保持一致。
import wordmark from '../../public/brand/wordmark.svg?raw'

export function BrandMark({ size = 24 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 64 64" fill="currentColor" aria-hidden="true" focusable="false"><path d="${mark}" /></svg>
}

export function BrandLockup() {
  return <span role="img" aria-label="圆桌 Roundtable" style={{ display: 'inline-flex', alignItems: 'center', gap: 10, width: 256, maxWidth: '100%', color: 'var(--accent)' }}>
    <BrandMark size={40} />
    <span aria-hidden="true" style={{ display: 'flex', flex: 1, minWidth: 0, color: 'var(--text)' }} dangerouslySetInnerHTML={{ __html: wordmark }} />
  </span>
}
`,
)

let playwright = process.argv[2] ?? process.env.PLAYWRIGHT_MODULE
if (!playwright) {
  const cache =
    process.env.npm_config_cache ??
    (process.platform === 'win32' ? join(process.env.LOCALAPPDATA, 'npm-cache') : join(process.env.HOME, '.npm'))
  for (const entry of (await readdir(join(cache, '_npx'))).sort()) {
    const candidate = join(cache, '_npx', entry, 'node_modules/playwright/index.mjs')
    try {
      await access(candidate)
      playwright = candidate
      break
    } catch {
      /* 此缓存不是 Playwright。 */
    }
  }
}
if (!playwright) throw new Error('未找到 Playwright；请先运行 npx -y playwright --version，或传入 index.mjs 路径。')
const { chromium } = await import(pathToFileURL(resolve(playwright)).href)
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 })
  async function render(source, destination, width, height = width) {
    await page.setViewportSize({ width, height })
    await page.setContent(`<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}svg{display:block}</style>${source}`)
    await page.screenshot({ path: destination, omitBackground: true })
  }
  for (let i = 0; i < marks.length; i++) {
    await write(concepts, `${i + 1}-mark.svg`, svg(path(marks[i])))
    await write(concepts, `${i + 1}-lockup.svg`, svg(lockup(marks[i], true), '0 0 366 64'))
    for (const dark of [false, true]) {
      const bg = dark ? '#121110' : '#EAE6DF',
        ink = dark ? '#EFECE6' : '#1C1A17',
        blue = dark ? '#F59E0B' : '#B45309'
      const sizes = [16, 32, 64, 256]
      const body =
        `<rect width="1200" height="800" fill="${bg}"/><g fill="${ink}" font-family="Microsoft YaHei UI, sans-serif"><text x="56" y="70" font-size="30" font-weight="700">${names[i]}</text><text x="56" y="108" font-size="18">${subtitles[i]}</text><text x="56" y="164" font-size="14">彩色 · 实际尺寸</text><text x="636" y="164" font-size="14">纯单色 · 同一几何</text></g>` +
        [blue, ink]
          .map((color, column) =>
            sizes
              .map((size, j) => {
                const x = 56 + column * 580 + [0, 68, 156, 272][j]
                return `<g transform="translate(${x} 194) scale(${size / 64})" fill="${color}">${path(marks[i])}</g><text x="${x}" y="478" fill="${ink}" font-family="Segoe UI" font-size="14">${size} px</text>`
              })
              .join(''),
          )
          .join('') +
        `<g transform="translate(56 546)" fill="${ink}"><g fill="${blue}">${path(marks[i])}</g><g transform="translate(80 0)">${words}</g></g><g transform="translate(636 546)" fill="${ink}">${lockup(marks[i], true)}</g><g transform="translate(56 674)">${tile(marks[i])}</g><text x="144" y="714" fill="${ink}" font-size="16" font-family="Microsoft YaHei UI">Windows 应用底板 · 圆角 22% · 透明版见上</text>`
      const source = svg(`<g color="${ink}">${body}</g>`, '0 0 1200 800')
      const file = `${i + 1}-${dark ? 'dark' : 'light'}`
      await write(concepts, `${file}.svg`, source)
      await render(source, join(concepts, `${file}.png`), 1200, 800)
    }
  }
  for (const size of [16, 24, 32, 48, 64, 128, 256, 1024]) await render(svg(tile(mark)), join(temp, `tile-${size}.png`), size)
  await render(svg(tile(mark)), join(desktop, 'icon.png'), 1024)
  for (const [name, size] of [
    ['apple-touch-icon', 180],
    ['icon-192', 192],
    ['icon-512', 512],
  ])
    await render(svg(tile(mark)), join(brand, `${name}.png`), size)
  // ICO 每个帧均按目标大小渲染，避免从 1024 缩小时损坏一像素的关键间隙。
  execFileSync(
    process.env.PYTHON ?? 'python',
    [
      '-c',
      `from PIL import Image
from pathlib import Path
root=Path(${JSON.stringify(root)})
temp=root/'.tmp-shots/brand-build'
for target,sizes in [('apps/desktop/build/icon.ico',[16,24,32,48,64,128,256]),('packages/web/public/brand/favicon.ico',[16,32,48])]:
 images=[Image.open(temp/f'tile-{n}.png') for n in sizes]
 images[-1].save(root/target,format='ICO',sizes=[(n,n) for n in sizes],append_images=images[:-1])
 print(target, sorted(Image.open(root/target).ico.sizes()))`,
    ],
    { stdio: 'inherit' },
  )
} finally {
  await browser.close()
}
console.log('品牌资产与六张概念板已生成。')
