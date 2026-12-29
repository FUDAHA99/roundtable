import { Panel, Field, Button, Input } from './ui'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { api, ApiError } from '../api/client'
import { describeError } from '../api/errors'
import { useSessionStore } from '../stores/session'
import styles from './AuthForm.module.css'
import { BrandLockup } from './Brand'

export function PasswordForm({
  setup = false,
  onSuccess,
  onBusyChange,
}: {
  setup?: boolean
  onSuccess?: () => void | Promise<void>
  onBusyChange?: (busy: boolean) => void
}) {
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retryAt, setRetryAt] = useState(0)
  const [seconds, setSeconds] = useState(0)

  useEffect(() => {
    if (!retryAt) return
    const update = () => setSeconds(Math.max(0, Math.ceil((retryAt - Date.now()) / 1000)))
    update()
    const timer = window.setInterval(update, 1000)
    return () => window.clearInterval(timer)
  }, [retryAt])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || seconds > 0) return
    setBusy(true)
    onBusyChange?.(true)
    setError('')
    try {
      await api<{ ok: true }>(`/api/auth/${setup ? 'setup' : 'login'}`, {
        method: 'POST',
        body: JSON.stringify({ password }),
      })
      setPassword('')
      await useSessionStore.getState().refresh()
      if (onSuccess) await onSuccess()
      else await navigate('/', { replace: true })
    } catch (cause) {
      setError(describeError(cause))
      if (cause instanceof ApiError && cause.status === 429) {
        const wait = Number(cause.message.match(/(\d+)\s*秒/)?.[1] ?? 30)
        setSeconds(wait)
        setRetryAt(Date.now() + wait * 1000)
      }
    } finally {
      setBusy(false)
      onBusyChange?.(false)
    }
  }

  return (
    <form className={styles.form} onSubmit={submit}>
      <Field label={setup ? '设置访问密码' : '访问密码'} hint="密码至少 6 位" error={error || undefined}>
        <Input
          id="password"
          name="password"
          type="password"
          autoFocus
          autoComplete={setup ? 'new-password' : 'current-password'}
          required
          minLength={6}
          maxLength={200}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          disabled={busy}
        />
      </Field>
      <Button className={styles.submit} variant="primary" busy={busy} type="submit" disabled={busy || seconds > 0}>
        {seconds > 0 ? `${seconds} 秒后重试` : busy ? '正在提交…' : setup ? '设置密码并进入' : '登录'}
      </Button>
    </form>
  )
}

export function AuthForm({ setup = false }: { setup?: boolean }) {
  return (
    <main className={styles.page}>
      <div className={styles.brand}>
        <BrandLockup />
      </div>
      <Panel className={styles.card} aria-labelledby="auth-title">
        <h1 id="auth-title">{setup ? '初始化圆桌' : '欢迎回来'}</h1>
        <p className={styles.description}>{setup ? '设置访问密码，开始你的第一次圆桌协作。' : '输入访问密码，继续你的圆桌协作。'}</p>
        <PasswordForm setup={setup} />
        {setup && (
          <p className={styles.hint}>
            已经设置过密码？<Link to="/login">前往登录</Link>
          </p>
        )}
      </Panel>
      <p className={styles.footer}>让想法在同一张桌上相遇</p>
    </main>
  )
}
