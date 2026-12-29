import type { ReactNode } from 'react'
import { createBrowserRouter, Link, Outlet, redirect, useRouteError, type LoaderFunctionArgs } from 'react-router'
import { useSessionStore } from '../stores/session'
import { useSettingsStore } from '../stores/settings'
import { describeError } from '../api/errors'
import { HomePage } from '../pages/HomePage'
import { DashboardPage } from '../pages/DashboardPage'
import { useCompanyStore } from '../stores/company'
import { DesktopTitleBar } from '../components/DesktopTitleBar'
import { SettingsHubLayout } from '../components/SettingsHubLayout'
import styles from '../components/Layout.module.css'

function AppFrame({ children }: { children: ReactNode }) {
  return (
    <div className={styles.appViewport}>
      <DesktopTitleBar />
      <div className={styles.appBody}>{children}</div>
    </div>
  )
}

async function rootLoader({ request }: LoaderFunctionArgs) {
  const status = await useSessionStore.getState().refresh()
  const path = new URL(request.url).pathname.replace(/\/$/, '') || '/'
  // 桌面本地令牌已建立会话时，无需再设置密码。
  const destination = status.authenticated ? null : !status.passwordSet ? '/setup' : '/login'
  if (destination && path !== destination) return redirect(destination)
  if (status.authenticated) await useCompanyStore.getState().load()
  if (status.authenticated && path !== '/wizard' && localStorage.getItem('rt.wizardDone') !== '1') {
    const settings = await useSettingsStore.getState().load()
    if (!settings.llm.defaultModel) return redirect('/wizard')
  }
  if (status.authenticated && (path === '/setup' || path === '/login')) return redirect('/')
  return status
}

function RouteError() {
  const error = useRouteError()
  return (
    <AppFrame>
      <main className={styles.messagePage}>
        <h1>暂时无法打开圆桌</h1>
        <p role="alert">{describeError(error)}</p>
        <button onClick={() => window.location.reload()}>重新加载</button>
      </main>
    </AppFrame>
  )
}

export const router = createBrowserRouter([
  {
    path: '/',
    loader: rootLoader,
    shouldRevalidate: () => true,
    element: (
      <AppFrame>
        <Outlet />
      </AppFrame>
    ),
    errorElement: <RouteError />,
    hydrateFallbackElement: (
      <AppFrame>
        <main className={styles.messagePage} role="status">
          正在连接圆桌…
        </main>
      </AppFrame>
    ),
    children: [
      {
        element: <HomePage />,
        children: [
          { index: true, element: <DashboardPage /> },
          { path: 'team', lazy: async () => ({ Component: (await import('../pages/TeamPage')).TeamPage }) },
          { path: 'workflows', lazy: async () => ({ Component: (await import('../pages/WorkflowsPage')).WorkflowsPage }) },
          { path: 'knowledge', lazy: async () => ({ Component: (await import('../pages/KnowledgePage')).KnowledgePage }) },
          { path: 'usage', lazy: async () => ({ Component: (await import('../pages/UsagePage')).UsagePage }) },
          { path: 'rooms/:roomId', element: null },
          {
            element: <SettingsHubLayout />,
            children: [
              { path: 'settings', lazy: async () => ({ Component: (await import('../pages/SettingsPage')).SettingsPage }) },
              { path: 'company', lazy: async () => ({ Component: (await import('../pages/CompanyPage')).CompanyPage }) },
              { path: 'companies', lazy: async () => ({ Component: (await import('../pages/CompaniesPage')).CompaniesPage }) },
              { path: 'secrets', lazy: async () => ({ Component: (await import('../pages/SecretsPage')).SecretsPage }) },
              { path: 'mcp', lazy: async () => ({ Component: (await import('../pages/McpPage')).McpPage }) },
              { path: 'bridge', lazy: async () => ({ Component: (await import('../pages/BridgePage')).BridgePage }) },
              { path: 'plugins', lazy: async () => ({ Component: (await import('../pages/PluginsPage')).PluginsPage }) },
            ],
          },
        ],
      },
      { path: 'setup', lazy: async () => ({ Component: (await import('../pages/SetupPage')).SetupPage }) },
      { path: 'login', lazy: async () => ({ Component: (await import('../pages/LoginPage')).LoginPage }) },
      { path: 'styleguide', lazy: async () => ({ Component: (await import('../pages/StyleguidePage')).StyleguidePage }) },
      { path: 'wizard', lazy: async () => ({ Component: (await import('../pages/WizardPage')).WizardPage }) },
      {
        path: '*',
        element: (
          <main className={styles.messagePage}>
            <h1>页面不存在</h1>
            <Link to="/">返回首页</Link>
          </main>
        ),
      },
    ],
  },
])
