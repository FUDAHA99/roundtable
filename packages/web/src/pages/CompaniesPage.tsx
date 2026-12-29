import { PageHeader, Panel, Button, Field, Icon, InlineAlert, Input, StatusBadge } from '../components/ui'
import { useRef, useState, type ChangeEvent } from 'react'
import { Link } from 'react-router'
import { api } from '../api/client'
import type { Company } from '../api/types'
import { useShell } from '../components/shell/ShellContext'
import { useCompanyStore } from '../stores/company'
import styles from './CompaniesPage.module.css'

type ImportResult = {
  company: Company
  imported: {
    personas: number
    templates: number
    workflows: number
    mcpServers: number
    knowledgeSources: number
    rooms: number
  }
  requiredSecrets: string[]
}

export function CompaniesPage() {
  const { companies, currentId, load, create, rename, remove, select } = useCompanyStore()
  const [name, setName] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [deleting, setDeleting] = useState<string | null>(null)
  const [confirmName, setConfirmName] = useState('')
  const [busy, setBusy] = useState(false)
  const [importNotice, setImportNotice] = useState<{ companyName: string; requiredSecrets: string[] } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const { onToast: setToast } = useShell()

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    try {
      await action()
    } catch (error) {
      setToast(error)
    } finally {
      setBusy(false)
    }
  }

  async function exportCompany(id: string, fallbackName: string) {
    await run(async () => {
      const res = await api<{ filename: string; bundle: unknown }>(`/api/companies/${encodeURIComponent(id)}/export?includeRooms=1`)
      const filename = res.filename || `${fallbackName}.roundtable-company.json`
      const blob = new Blob([JSON.stringify(res.bundle, null, 2) + '\n'], {
        type: 'application/json;charset=utf-8',
      })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setToast(`已导出迁移包：${filename}`)
    })
  }

  async function onImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    await run(async () => {
      let parsed: unknown
      try {
        parsed = JSON.parse(await file.text())
      } catch {
        throw new Error('所选文件不是合法的 JSON 迁移包')
      }
      const res = await api<ImportResult>('/api/companies/import', {
        method: 'POST',
        body: JSON.stringify({ bundle: parsed }),
      })
      await load()
      select(res.company.id)
      if (res.requiredSecrets.length > 0) {
        setImportNotice({ companyName: res.company.name, requiredSecrets: res.requiredSecrets })
      } else {
        setImportNotice(null)
      }
      setToast(`已导入「${res.company.name}」（${res.imported.personas} 岗位 · ${res.imported.rooms} 房间）`)
    })
  }

  return (
    <section className={styles.page}>
      <PageHeader
        title="管理公司"
        description="切换工作空间，管理各家公司的资料与团队，或导出迁移包跨桌面与云端迁移。"
        actions={
          <>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className={styles.hiddenFile}
              aria-label="选择公司迁移包文件"
              onChange={(e) => void onImportFile(e)}
            />
            <Button
              type="button"
              variant="secondary"
              icon={<Icon name="upload" />}
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              导入迁移包
            </Button>
          </>
        }
      />
      {importNotice && (
        <InlineAlert tone="warning" actions={<Link to="/secrets">前往密钥页补填</Link>}>
          「{importNotice.companyName}」已导入并切换（出于安全保护，原实例密钥值不会随包导出）。请在当前实例补填以下密钥：
          <code>{importNotice.requiredSecrets.join('、')}</code>
        </InlineAlert>
      )}
      <Panel>
        <form
          className={styles.row}
          onSubmit={(event) => {
            event.preventDefault()
            if (name.trim())
              void run(async () => {
                await create(name.trim())
                setName('')
                setToast('公司已创建并切换')
              })
          }}
        >
          <Field label="公司名称">
            <Input
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
              placeholder="新公司名称"
              name="name"
              autoComplete="off"
            />
          </Field>
          <Button variant="primary" type="submit" disabled={busy || !name.trim()}>
            新建公司
          </Button>
        </form>
      </Panel>
      <Panel>
        <ul className={styles.list}>
          {companies.map((company) => (
            <li className={styles.company} key={company.id}>
              <div className={styles.row}>
                <strong>{company.name}</strong>
                {company.id === currentId && <StatusBadge tone="info">当前公司</StatusBadge>}
                <time className="tabular" dateTime={company.createdAt}>
                  创建于 {new Date(company.createdAt).toLocaleString('zh-CN')}
                </time>
                {company.id !== currentId && (
                  <Button variant="secondary" disabled={busy} onClick={() => select(company.id)}>
                    切换
                  </Button>
                )}
                <Button
                  variant="ghost"
                  type="button"
                  icon={<Icon name="download" />}
                  disabled={busy}
                  onClick={() => void exportCompany(company.id, company.name)}
                >
                  导出迁移包
                </Button>
                <Button
                  variant="ghost"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setEditing(company.id)
                    setEditName(company.name)
                    setDeleting(null)
                  }}
                >
                  重命名
                </Button>
                <Button
                  variant="danger"
                  type="button"
                  disabled={busy || companies.length <= 1}
                  title={companies.length <= 1 ? '至少保留一家公司' : undefined}
                  onClick={() => {
                    setDeleting(company.id)
                    setConfirmName('')
                    setEditing(null)
                  }}
                >
                  删除
                </Button>
                {companies.length <= 1 && <span className={styles.hint}>至少保留一家公司</span>}
              </div>
              {editing === company.id && (
                <form
                  className={styles.row}
                  onSubmit={(event) => {
                    event.preventDefault()
                    if (editName.trim())
                      void run(async () => {
                        await rename(company.id, editName.trim())
                        setEditing(null)
                        setToast('公司已重命名')
                      })
                  }}
                >
                  <Field label="新名称">
                    <Input
                      autoFocus
                      value={editName}
                      disabled={busy}
                      onChange={(event) => setEditName(event.target.value)}
                      name="editName"
                      autoComplete="off"
                    />
                  </Field>
                  <Button variant="secondary" type="submit" disabled={busy || !editName.trim()}>
                    保存
                  </Button>
                  <Button variant="ghost" type="button" disabled={busy} onClick={() => setEditing(null)}>
                    取消
                  </Button>
                </form>
              )}
              {deleting === company.id && (
                <form
                  className={styles.row}
                  onSubmit={(event) => {
                    event.preventDefault()
                    if (confirmName === company.name && companies.length > 1)
                      void run(async () => {
                        await remove(company.id, confirmName)
                        setDeleting(null)
                        setToast('公司已删除')
                      })
                  }}
                >
                  <Field label={<>输入“{company.name}”确认删除</>}>
                    <Input
                      autoFocus
                      value={confirmName}
                      disabled={busy}
                      onChange={(event) => setConfirmName(event.target.value)}
                      name="confirmName"
                      autoComplete="off"
                    />
                  </Field>
                  <Button variant="danger" type="submit" disabled={busy || confirmName !== company.name || companies.length <= 1}>
                    确认删除
                  </Button>
                  <Button variant="ghost" type="button" disabled={busy} onClick={() => setDeleting(null)}>
                    取消
                  </Button>
                </form>
              )}
            </li>
          ))}
        </ul>
      </Panel>
    </section>
  )
}
