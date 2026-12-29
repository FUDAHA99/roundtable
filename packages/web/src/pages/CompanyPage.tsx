import { PageHeader, Panel, Button, Field, InlineAlert, Textarea } from '../components/ui'
import { useShell } from '../components/shell/ShellContext'
import { companyPath } from '../stores/company'
import { useEffect, useState, type FormEvent } from 'react'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import styles from './CompanyPage.module.css'

export function CompanyPage() {
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const { onToast } = useShell()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    api<{ text: string }>(`${companyPath()}/profile`, { signal: controller.signal })
      .then((company) => {
        setText(company.text)
        setLoaded(true)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(describeError(cause))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [attempt])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    onToast('')
    try {
      const company = await api<{ text: string }>(`${companyPath()}/profile`, { method: 'PUT', body: JSON.stringify({ text }) })
      setText(company.text)
      onToast('公司档案已保存')
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className={styles.page}>
      <PageHeader
        title="公司档案"
        description="每场会议所有岗位都会读到这页。"
        actions={
          <Button variant="primary" type="submit" form="company-profile" busy={saving} disabled={loading || !loaded}>
            保存公司档案
          </Button>
        }
      />
      {loading ? (
        <p role="status">正在加载公司档案…</p>
      ) : (
        loaded && (
          <Panel>
            <form id="company-profile" onSubmit={(event) => void save(event)}>
              <Field label="公司介绍与共同背景" hint="profile.md · 支持 Markdown，最多 20 万字">
                <Textarea
                  rows={18}
                  maxLength={200000}
                  value={text}
                  disabled={saving}
                  placeholder="用 Markdown 记录公司的目标、产品、客户与当前约束…"
                  onChange={(event) => {
                    setText(event.target.value)
                    onToast('')
                  }}
                  name="text"
                  autoComplete="off"
                />
              </Field>
            </form>
          </Panel>
        )
      )}
      {error && (
        <InlineAlert tone="danger">
          {error}
          <Button variant="secondary" type="button" disabled={saving || loading} onClick={() => setAttempt((value) => value + 1)}>
            重新加载
          </Button>
        </InlineAlert>
      )}
    </section>
  )
}
