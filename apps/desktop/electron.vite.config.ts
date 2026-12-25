// 主进程把 @roundtable/server（含 core、hono、ws、openai、zod）全部打进一个包，运行时只依赖 Electron 自带的 Node。
// electron-vite 4 里不加 externalizeDepsPlugin 就是全量打包；Electron 自身由 electron-vite 处理为外部。
// 没有 renderer：窗口加载的是内嵌后端托管的 @roundtable/web 静态文件。
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {
    // ws 会尝试 require 可选原生模块 bufferutil / utf-8-validate；rollup 打包后这两个 require 不会抛错，
    // 而是得到一个空对象，于是收到 ≥32 字节的消息时 ws 调用 unmask 直接崩主进程（0.2.1 真机复现）。
    // 把这两个环境变量在构建期替换成常量，让 ws 永远走纯 JS 实现。
    define: {
      'process.env.WS_NO_BUFFER_UTIL': '"1"',
      'process.env.WS_NO_UTF_8_VALIDATE': '"1"',
    },
    build: {
      rollupOptions: {
        output: { format: 'es' },
      },
    },
  },
  preload: {
    // BrowserWindow 开启了 sandbox: true，Electron 沙箱渲染器仅支持 CommonJS 预加载脚本（.cjs）
    build: {
      rollupOptions: {
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
})
