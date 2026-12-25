import { NavLink, Outlet } from 'react-router'
import { Icon, type IconName } from './ui'
import styles from './SettingsHubLayout.module.css'

export const SETTINGS_HUB_ITEMS: Array<{ to: string; label: string; icon: IconName }> = [
  { to: '/settings', label: '通用与模型', icon: 'settings' },
  { to: '/company', label: '公司档案', icon: 'folder' },
  { to: '/companies', label: '公司空间', icon: 'home' },
  { to: '/secrets', label: '密钥库', icon: 'key' },
  { to: '/mcp', label: 'MCP 工具', icon: 'plug' },
  { to: '/bridge', label: '群聊连接', icon: 'users' },
  { to: '/plugins', label: '扩展插件', icon: 'puzzle' },
]

export function SettingsHubLayout() {
  return (
    <div className={styles.hub}>
      <div className={styles.subnavWrap}>
        <nav className={styles.subnav} aria-label="设置与连接导航">
          {SETTINGS_HUB_ITEMS.map((item) => (
            <NavLink key={item.to} to={item.to} end className={styles.tabLink}>
              <Icon name={item.icon} />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>
      </div>
      <div className={styles.content}>
        <Outlet />
      </div>
    </div>
  )
}
