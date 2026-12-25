import type { Transcript } from '../types.js'

export interface TranscriptSource {
  load(): Promise<Transcript>
}
