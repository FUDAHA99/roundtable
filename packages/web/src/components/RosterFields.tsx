import { Button, Checkbox, Field, Input, Select } from './ui'
import { personaColor, type Budget, type Persona, type RoomMode } from '../api/types'
import styles from './RosterFields.module.css'

export type RosterDraft = {
  personaIds: string[]
  moderatorPersonaId?: string
  deciderPersonaId?: string
  mode: RoomMode
  budget: Budget
}

export function RosterFields({
  value,
  onChange,
  personas,
}: {
  value: RosterDraft
  onChange: (value: RosterDraft) => void
  personas: Persona[]
}) {
  const selected = value.personaIds.map((id) => ({ id, persona: personas.find((persona) => persona.id === id) }))

  function toggle(id: string) {
    const personaIds = value.personaIds.includes(id) ? value.personaIds.filter((item) => item !== id) : [...value.personaIds, id]
    onChange({
      ...value,
      personaIds,
      moderatorPersonaId: personaIds.includes(value.moderatorPersonaId ?? '') ? value.moderatorPersonaId : undefined,
      deciderPersonaId: personaIds.includes(value.deciderPersonaId ?? '') ? value.deciderPersonaId : undefined,
    })
  }

  function move(index: number, direction: -1 | 1) {
    const personaIds = [...value.personaIds]
    ;[personaIds[index], personaIds[index + direction]] = [personaIds[index + direction], personaIds[index]]
    onChange({ ...value, personaIds })
  }

  function setBudget(field: keyof Budget, number: number | undefined) {
    onChange({ ...value, budget: { ...value.budget, [field]: number } })
  }

  return (
    <div className={styles.fields}>
      <div>
        <p className={styles.label}>
          阵容 <span className={styles.hint}>已选 {selected.length} 位</span>
        </p>
        <div className={styles.choices}>
          {personas.map((persona) => (
            <Checkbox
              className={styles.choice}
              checked={value.personaIds.includes(persona.id)}
              onChange={() => toggle(persona.id)}
              key={persona.id}
              label={
                <>
                  <span>
                    <strong>{persona.name}</strong>
                    <small>{persona.title}</small>
                  </span>
                </>
              }
            />
          ))}
          {!personas.length && <p className={styles.hint}>还没有岗位，请先在团队页新增岗位。</p>}
        </div>
        {selected.length > 0 && (
          <ol className={styles.order} aria-label="阵容顺序">
            {selected.map(({ id, persona }, index) => (
              <li key={id}>
                <span className={styles.avatar} style={{ backgroundColor: personaColor(id) }} aria-hidden="true">
                  {persona?.name.slice(0, 1) ?? '?'}
                </span>
                <span className={styles.personName}>{persona?.name ?? '已删除岗位'}</span>
                <Button
                  variant="secondary"
                  type="button"
                  disabled={index === 0}
                  aria-label={`上移${persona?.name ?? '岗位'}`}
                  onClick={() => move(index, -1)}
                >
                  上移
                </Button>
                <Button
                  variant="secondary"
                  type="button"
                  disabled={index === selected.length - 1}
                  aria-label={`下移${persona?.name ?? '岗位'}`}
                  onClick={() => move(index, 1)}
                >
                  下移
                </Button>
                {!persona && (
                  <Button variant="danger" type="button" onClick={() => toggle(id)}>
                    移除
                  </Button>
                )}
              </li>
            ))}
          </ol>
        )}
        <p className={styles.hint}>上下移动调整顺序，固定轮转时将依次发言。</p>
      </div>
      <div className={styles.grid}>
        <Field label="主持人">
          <Select
            value={value.moderatorPersonaId ?? ''}
            onChange={(event) => onChange({ ...value, moderatorPersonaId: event.target.value || undefined })}
            name="valuemoderatorPersonaId"
            autoComplete="off"
          >
            <option value="">未指定</option>
            {selected
              .filter((item) => item.persona)
              .map(({ id, persona }) => (
                <option key={id} value={id}>
                  {persona!.name} · {persona!.title}
                </option>
              ))}
          </Select>
        </Field>
        <Field label="拍板人">
          <Select
            value={value.deciderPersonaId ?? ''}
            onChange={(event) => onChange({ ...value, deciderPersonaId: event.target.value || undefined })}
            name="valuedeciderPersonaId"
            autoComplete="off"
          >
            <option value="">未指定</option>
            {selected
              .filter((item) => item.persona)
              .map(({ id, persona }) => (
                <option key={id} value={id}>
                  {persona!.name} · {persona!.title}
                </option>
              ))}
          </Select>
        </Field>
      </div>
      <Field label="讨论模式">
        <Select
          value={value.mode}
          onChange={(event) => onChange({ ...value, mode: event.target.value as RoomMode })}
          name="valuemode"
          autoComplete="off"
        >
          <option value="moderator">主持人调度</option>
          <option value="round_robin">固定轮转</option>
        </Select>
      </Field>
      <details className={styles.budget}>
        <summary>
          预算{' '}
          <span className={styles.hint}>
            {value.mode === 'round_robin' ? `${value.budget.rounds || '—'} 轮` : `最多 ${value.budget.maxSteps || '—'} 步`}
          </span>
        </summary>
        <div className={styles.grid}>
          <Field label="最多步数">
            <Input
              type="number"
              required
              min="1"
              max="500"
              step="1"
              value={Number.isNaN(value.budget.maxSteps) ? '' : value.budget.maxSteps}
              onChange={(event) => setBudget('maxSteps', event.target.valueAsNumber)}
              name="maxSteps"
              autoComplete="off"
            />
          </Field>
          <Field label="每个岗位最多发言次数">
            <Input
              type="number"
              required
              min="1"
              max="100"
              step="1"
              value={Number.isNaN(value.budget.maxStepsPerPersona) ? '' : value.budget.maxStepsPerPersona}
              onChange={(event) => setBudget('maxStepsPerPersona', event.target.valueAsNumber)}
              name="maxStepsPerPersona"
              autoComplete="off"
            />
          </Field>
          <Field label="轮数">
            <Input
              type="number"
              required
              min="1"
              max="20"
              step="1"
              value={Number.isNaN(value.budget.rounds) ? '' : value.budget.rounds}
              onChange={(event) => setBudget('rounds', event.target.valueAsNumber)}
              name="rounds"
              autoComplete="off"
            />
          </Field>
          <Field label="词元上限（可空）">
            <Input
              type="number"
              min="1000"
              step="1"
              placeholder="不限"
              value={value.budget.maxTokens ?? ''}
              onChange={(event) => setBudget('maxTokens', event.target.value === '' ? undefined : event.target.valueAsNumber)}
              name="valuebudgetmaxTokens"
              autoComplete="off"
            />
          </Field>
          <Field label="历史上下文字数">
            <Input
              type="number"
              required
              min="2000"
              max="400000"
              step="1"
              value={Number.isNaN(value.budget.contextChars) ? '' : value.budget.contextChars}
              onChange={(event) => setBudget('contextChars', event.target.valueAsNumber)}
              name="contextChars"
              autoComplete="off"
            />
          </Field>
        </div>
      </details>
    </div>
  )
}
