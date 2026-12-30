import js from '@eslint/js'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

const coreRuntimeImportRestriction = {
  group: ['@roundtable/core/**', '!@roundtable/core/constants', '../../core/**', '../../../core/**'],
  allowTypeImports: true,
  message:
    '前端代码禁止值导入含 Node 运行时或 Zod 的 @roundtable/core 子模块；运行时常量请从 @roundtable/core/constants 导入，契约类型请对 @roundtable/core/contracts 使用 import type。',
}

const uiBarrelImportRestriction = {
  group: ['**/components/ui/*', '**/components/ui/**', './ui/*', './ui/**', '../ui/*', '../ui/**', '../../ui/*', '../../ui/**'],
  message: '请统一从 components/ui 桶入口导入基础组件与辅助函数（见 packages/web/src/components/ui/README.md）。',
}

const nodeGlobals = {
  AbortController: 'readonly',
  AbortSignal: 'readonly',
  Buffer: 'readonly',
  TextDecoder: 'readonly',
  TextEncoder: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  clearImmediate: 'readonly',
  clearInterval: 'readonly',
  clearTimeout: 'readonly',
  console: 'readonly',
  fetch: 'readonly',
  process: 'readonly',
  queueMicrotask: 'readonly',
  setImmediate: 'readonly',
  setInterval: 'readonly',
  setTimeout: 'readonly',
  structuredClone: 'readonly',
}

const browserEvaluateGlobals = {
  CSS: 'readonly',
  Element: 'readonly',
  HTMLElement: 'readonly',
  HTMLInputElement: 'readonly',
  Node: 'readonly',
  document: 'readonly',
  getComputedStyle: 'readonly',
  innerHeight: 'readonly',
  innerWidth: 'readonly',
  localStorage: 'readonly',
  location: 'readonly',
  navigator: 'readonly',
  requestAnimationFrame: 'readonly',
  window: 'readonly',
}

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/out/**',
      '**/release/**',
      '**/.tmp-data/**',
      '**/.tmp-shots/**',
      '**/.playwright-cli/**',
      '**/.claude/**',
      '**/.cursor/**',
      '**/output/**',
      '**/sessions/**',
      '**/.roundtable/**',
      'docs/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mts,cts,js,mjs,cjs}'],
    rules: {
      'no-control-regex': 'off',
      'no-empty': ['error', { allowEmptyCatch: false }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-ignore': true,
          'ts-nocheck': true,
          'ts-expect-error': 'allow-with-description',
        },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "CallExpression[callee.property.name='catch'] > ArrowFunctionExpression[body.type='BlockStatement'][body.body.length=0]",
          message: '禁止使用空 .catch(() => {}) 静默吞错；请记录日志、向用户展示错误，或对预期可忽略的清理/探测使用显式辅助函数。',
        },
        {
          selector: "CallExpression[callee.property.name='catch'] > FunctionExpression[body.body.length=0]",
          message: '禁止使用空 .catch(function() {}) 静默吞错。',
        },
        {
          selector: "CallExpression[callee.property.name='catch'] > ArrowFunctionExpression[body.type='Identifier'][body.name='undefined']",
          message: '禁止使用 .catch(() => undefined) 无差别吞错；请记录日志，或改用窄化判断（如 ENOENT）/显式辅助函数表明意图。',
        },
        {
          selector:
            "CallExpression[callee.property.name='catch'] > ArrowFunctionExpression[body.type='UnaryExpression'][body.operator='void']",
          message: '禁止使用 .catch(() => void 0) 静默吞错。',
        },
        {
          selector:
            "CallExpression[callee.property.name='then'][arguments.1.type='ArrowFunctionExpression'][arguments.1.body.type='BlockStatement'][arguments.1.body.body.length=0]",
          message: '禁止使用 .then(..., () => {}) 变相静默吞错。',
        },
        {
          selector:
            "CallExpression[callee.property.name='then'][arguments.1.type='ArrowFunctionExpression'][arguments.1.body.type='Identifier'][arguments.1.body.name='undefined']:not([arguments.0.type='ArrowFunctionExpression'][arguments.0.params.length=0][arguments.0.body.type='Identifier'][arguments.0.body.name='undefined'])",
          message: '禁止使用 .then(onFulfilled, () => undefined) 变相静默吞错；请在 catch 中记录日志或明确窄化错误原因。',
        },
      ],
    },
  },
  {
    // TS 文件的未定义标识符由 tsc 严格把关；纯 JS/MJS/CJS 脚本保持 no-undef 开启
    files: ['**/*.{ts,tsx,mts,cts}'],
    rules: {
      'no-undef': 'off',
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: {
      globals: nodeGlobals,
    },
    rules: {
      'no-undef': 'error',
    },
  },
  {
    files: ['packages/web/tests/*-browser-check.mjs'],
    languageOptions: {
      globals: {
        ...nodeGlobals,
        ...browserEvaluateGlobals,
      },
    },
  },
  {
    files: ['packages/web/src/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'no-restricted-imports': [
        'error',
        {
          patterns: [coreRuntimeImportRestriction],
        },
      ],
    },
  },
  {
    // components/ui 内部与被 components/ui/index.ts 重导出的 Toast.tsx 属于桶内部实现，其余业务组件/页面一律走桶入口
    files: ['packages/web/src/**/*.{ts,tsx}'],
    ignores: ['packages/web/src/components/ui/**', 'packages/web/src/components/Toast.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [uiBarrelImportRestriction, coreRuntimeImportRestriction],
        },
      ],
    },
  },
)
