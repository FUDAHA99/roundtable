import { findLlmPreset, llmPresets, type LlmPreset } from '../llm-presets'
import styles from './LlmPresetPicker.module.css'

export function LlmPresetPicker({
  baseUrl,
  disabled,
  onPick,
}: {
  baseUrl: string
  disabled?: boolean
  onPick: (preset: LlmPreset) => void
}) {
  const picked = findLlmPreset(baseUrl)
  return (
    <div>
      <div className={styles.grid} role="group" aria-label="国产模型预置">
        {llmPresets.map((preset) => {
          const active = picked?.id === preset.id
          const meta = preset.models.length ? `预置 ${preset.models.join(' · ')}` : '填密钥后点「发现模型」拉取'
          return (
            <button
              key={preset.id}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              className={`${styles.card} ${active ? styles.picked : ''}`}
              onClick={() => onPick(preset)}
            >
              <strong className={styles.title}>{preset.name}</strong>
              <span className={styles.meta}>{meta}</span>
            </button>
          )
        })}
      </div>
      <p className={styles.hint}>{picked ? picked.hint : '点击上方厂商卡片自动填入，或直接在下方输入兼容 OpenAI 的地址。'}</p>
    </div>
  )
}
