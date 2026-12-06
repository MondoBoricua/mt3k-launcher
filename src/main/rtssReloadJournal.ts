import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'

export interface RtssReloadDebt {
  rtssDir: string
  generation: string
}

/** Durable reload obligations, independent of the profile restore journal. */
export class RtssReloadJournal {
  private readonly file: string

  constructor(file: string) {
    this.file = file
  }

  read(): RtssReloadDebt[] {
    if (!existsSync(this.file)) return []
    const raw: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
    // R2 stored a single directory without a generation.
    const entries: unknown[] = Array.isArray(raw)
      ? raw
      : [{ ...(raw as object), generation: 'legacy' }]
    return entries.map((entry) => {
      const debt = entry as Partial<RtssReloadDebt> | null
      if (!debt || typeof debt.rtssDir !== 'string' || !debt.rtssDir.trim() ||
          typeof debt.generation !== 'string' || !debt.generation) {
        throw new Error('Invalid RTSS reload journal')
      }
      return { rtssDir: debt.rtssDir, generation: debt.generation }
    })
  }

  private write(entries: RtssReloadDebt[]): void {
    if (!entries.length) {
      if (existsSync(this.file)) unlinkSync(this.file)
      return
    }
    writeFileSync(`${this.file}.tmp`, JSON.stringify(entries), { mode: 0o600, flush: true })
    renameSync(`${this.file}.tmp`, this.file)
  }

  record(rtssDir: string): RtssReloadDebt {
    const debt = { rtssDir, generation: randomUUID() }
    this.write([...this.read().filter((entry) => entry.rtssDir !== rtssDir), debt])
    return debt
  }

  complete(debt: RtssReloadDebt): void {
    const entries = this.read()
    const remaining = entries.filter((entry) =>
      entry.rtssDir !== debt.rtssDir || entry.generation !== debt.generation
    )
    if (remaining.length !== entries.length) this.write(remaining)
  }
}
