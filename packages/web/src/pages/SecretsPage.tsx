import { PageHeader, Panel, EmptyState, Icon, Button, Field, InlineAlert, Input } from '../components/ui'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { describeError } from '../api/errors'
import { useSecretsStore } from '../stores/secrets'
import styles from './SecretsPage.module.css'

function SecretEditor({ name: existingName, onClose }: { name?: string; onClose: () => void }) {
  const [name, setName] = useState(existingName ?? '')
  const [value, setValue] = useState('')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const validName = /^[A-Z][A-Z0-9_]{0,63}$/.test(name)
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || !validName || !value.length || value.length > 10000) return
    setBusy(true)
    setError('')
    try {
      await useSecretsStore.getState().set(name, value)
      setValue('')
      if (active.current) onClose()
    } catch (cause) {
      if (active.current) setError(describeError(cause))
    } finally {
      if (active.current) setBusy(false)
    }
  }
  return (
    <Panel className={styles.editor}>
      <form onSubmit={(event) => void save(event)}>
        <h2>{existingName ? `更新 ${existingName}` : '新建密钥'}</h2>
        <fieldset disabled={busy}>
          {!existingName && (
            <Field
              label="名称"
              hint="大写字母开头，仅大写字母、数字和下划线，最多 64 字符。"
              error={name && !validName ? '请检查密钥名称格式。' : undefined}
            >
              <Input
                required
                value={name}
                aria-invalid={!!name && !validName}
                onChange={(event) => setName(event.target.value.toUpperCase())}
                name="name"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
          )}
          <Field label="值" hint="保存后值不会再显示；需要更换时请覆盖。">
            <Input
              type={visible ? 'text' : 'password'}
              autoComplete="off"
              required
              maxLength={10000}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              name="value"
            />
          </Field>
          <Button variant="secondary" type="button" aria-pressed={visible} onClick={() => setVisible(!visible)}>
            {visible ? '隐藏值' : '显示值'}
          </Button>
          {error && <InlineAlert tone="danger">{error}</InlineAlert>}
          <div className={styles.actions}>
            <Button variant="primary" type="submit" disabled={!validName || !value.length || value.length > 10000}>
              {busy ? '正在保存…' : '保存'}
            </Button>
            <Button variant="ghost" type="button" onClick={onClose}>
              取消
            </Button>
          </div>
        </fieldset>
      </form>
    </Panel>
  )
}

export function SecretsPage() {
  const { secrets, loading, error, load } = useSecretsStore()
  const [editing, setEditing] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  useEffect(() => {
    void load()
  }, [load])
  async function remove(name: string) {
    if (busy || !window.confirm(`删除密钥“${name}”？`)) return
    setBusy(true)
    setActionError('')
    try {
      await useSecretsStore.getState().remove(name)
    } catch (cause) {
      setActionError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className={styles.page}>
      <PageHeader
        title="密钥"
        description="密钥只写不读；任务运行时按名字以环境变量注入，提示词里只出现名字。"
        actions={
          <>
            <Button
              variant={editing !== null ? 'secondary' : 'primary'}
              icon={<Icon name="plus" />}
              type="button"
              disabled={busy || editing !== null}
              onClick={() => setEditing('')}
            >
              新建密钥
            </Button>
          </>
        }
      />
      {error && (
        <InlineAlert tone="danger">
          {error}
          <Button variant="secondary" type="button" disabled={loading} onClick={() => void load()}>
            重新加载
          </Button>
        </InlineAlert>
      )}
      {actionError && <InlineAlert tone="danger">{actionError}</InlineAlert>}
      {loading && (
        <p className={styles.muted} role="status">
          正在加载密钥…
        </p>
      )}
      <div className={styles.content}>
        <Panel className={styles.list}>
          {!loading && !error && !secrets.length && (
            <EmptyState title="暂无密钥" description="新建密钥供任务按名称引用，保存后值不会再显示。" />
          )}
          {secrets.map((secret) => (
            <article key={secret.name} className={styles.card}>
              <strong className={styles.mono}>{secret.name}</strong>
              <p className={styles.muted}>
                更新时间：
                <time className="tabular" dateTime={secret.updatedAt}>
                  {new Date(secret.updatedAt).toLocaleString('zh-CN')}
                </time>
              </p>
              <div className={styles.actions}>
                <Button variant="secondary" type="button" disabled={busy || editing !== null} onClick={() => setEditing(secret.name)}>
                  更新值
                </Button>
                <Button variant="danger" type="button" disabled={busy || editing !== null} onClick={() => void remove(secret.name)}>
                  删除
                </Button>
              </div>
              {editing === secret.name && <SecretEditor name={secret.name} onClose={() => setEditing(null)} />}
            </article>
          ))}
        </Panel>
        {editing === '' && <SecretEditor onClose={() => setEditing(null)} />}
      </div>
    </section>
  )
}
