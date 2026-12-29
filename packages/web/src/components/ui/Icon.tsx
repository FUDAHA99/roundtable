// 统一装饰图标：16 / 20px、1.5px 描边；名称由旁边文字或 IconButton 提供。
import type { SVGProps } from 'react'
import styles from './Icon.module.css'

const paths = {
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  x: 'm6 6 12 12M18 6 6 18',
  check: 'm5 12 4 4L19 6',
  'chevron-down': 'm6 9 6 6 6-6',
  'chevron-right': 'm9 6 6 6-6 6',
  'chevron-left': 'm15 6-6 6 6 6',
  'arrow-right': 'M4 12h16m-6-6 6 6-6 6',
  external: 'M14 3h7v7m0-7L10 14M10 3H4v17h17v-6',
  search: 'M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  settings: 'm10 3-1 3-3 1-3 3 2 2-2 2 3 3 3 1 1 3h4l1-3 3-1 3-3-2-2 2-2-3-3-3-1-1-3zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  refresh: 'M20 8a8 8 0 0 0-14-3L3 8m0-5v5h5M4 16a8 8 0 0 0 14 3l3-3m0 5v-5h-5',
  play: 'm7 3 14 9-14 9z',
  pause: 'M8 4v16M16 4v16',
  stop: 'M5 5h14v14H5z',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
  edit: 'm14 5 5 5M4 20l5-1L21 7l-4-4L5 15z',
  copy: 'M9 9h12v12H9zM15 5V2H2v13h3',
  menu: 'M4 6h16M4 12h16M4 18h16',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  info: 'M12 16v-4m0-4h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  alert: 'm12 3 10 18H2zM12 9v5m0 3h.01',
  loader: 'M21 12a9 9 0 1 1-9-9',
  folder: 'M3 5h7l2 3h9v12H3z',
  link: 'm10 13 4-4M8 16l-2 2a4 4 0 0 1-5-5l5-5a4 4 0 0 1 6 0m0 8a4 4 0 0 0 6 0l5-5a4 4 0 0 0-5-5l-2 2',
  key: 'M14 7a5 5 0 1 1-10 0 5 5 0 0 1 10 0m-1 4 8 8v2h-4v-3h-3l-4-4',
  plug: 'M8 2v5M16 2v5M5 7h14v4a7 7 0 0 1-14 0zM12 18v4',
  puzzle: 'M3 3h6a3 3 0 1 1 6 0h6v6a3 3 0 1 0 0 6v6h-6a3 3 0 1 0-6 0H3v-6a3 3 0 1 0 0-6z',
  calendar: 'M3 5h18v16H3zM7 2v6M17 2v6M3 10h18M7 14h2m3 0h2m3 0h1M7 18h2m3 0h2',
  users: 'M16 21v-3a5 5 0 0 0-10 0v3M15 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M18 3a4 4 0 0 1 0 8m1 3a5 5 0 0 1 3 5v2',
  user: 'M20 21v-2a8 8 0 0 0-16 0v2M16 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  book: 'M12 5v16M12 5Q7 1 2 4v16q5-3 10 1 5-4 10-1V4q-5-3-10 1',
  home: 'm2 10 10-8 10 8M5 8v13h5v-7h4v7h5V8',
  download: 'M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2',
  upload: 'M12 15V3m0 0-4 4m4-4 4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2',
  paperclip: 'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  fork: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6m12-12a9 9 0 0 1-9 9',
  sidebar: 'M3 4h18v16H3zM9 4v16',
  columns: 'M3 4h18v16H3zM12 4v16',
} as const

export type IconName = keyof typeof paths
export const iconNames = Object.keys(paths) as IconName[]
export type IconProps = Omit<SVGProps<SVGSVGElement>, 'name'> & { name: IconName; size?: 16 | 20 }

export function Icon({ name, size = 16, className = '', ...props }: IconProps) {
  return (
    <svg
      {...props}
      className={`${styles.icon} ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <g className={name === 'loader' ? styles.spin : undefined}>
        <path d={paths[name]} />
      </g>
    </svg>
  )
}
