/** CP cron definitions live only in daemon memory and are re-converged on reconnect. */
import type { CronUpsert } from '@agentconnect.md/protocol'
import type { CronDef } from '../agents/agent-schema.js'
import { toCronDef, type WriteCronDeps } from '../agents/write-cron.js'

interface Entry {
  agentId: string
  cron: CronDef
  /** The console user its runs read as (assistant-mode.md §5.5). */
  askerUserId?: string
  /** Its creator's email, whose own model sign-in its runs use when they saved one. */
  ownerEmail?: string
  /** Qai fork only: the Slack person an agent saved it for. */
  ownerSlackUserId?: string
}

const entryOf = (cron: CronUpsert): Entry => ({
  agentId: cron.agentId,
  cron: toCronDef(cron),
  ...(cron.askerUserId ? { askerUserId: cron.askerUserId } : {}),
  ...(cron.ownerEmail ? { ownerEmail: cron.ownerEmail } : {}),
  ...(cron.ownerSlackUserId ? { ownerSlackUserId: cron.ownerSlackUserId } : {})
})

export class CpCronRegistry {
  private readonly entries = new Map<string, Entry>()

  constructor(
    _agentsDir: string,
    _deps: WriteCronDeps,
    private readonly onChange: () => void
  ) {}

  upsert(cron: CronUpsert): void {
    this.entries.set(cron.cronId, entryOf(cron))
    this.onChange()
  }

  remove(cronId: string): void {
    if (this.entries.delete(cronId)) this.onChange()
  }

  converge(crons: CronUpsert[]): void {
    for (const cron of crons ?? []) this.entries.set(cron.cronId, entryOf(cron))
    this.onChange()
  }

  agentForCron(cronId: string): string | undefined {
    return this.entries.get(cronId)?.agentId
  }

  /** The console user a schedule's runs read as; undefined when its row records no person. */
  askerOf(cronId: string): string | undefined {
    return this.entries.get(cronId)?.askerUserId
  }

  /** Who a schedule's runs are for: its creator's email, and where it posts; undefined for a schedule not held. */
  ownerOf(cronId: string): { email?: string; slackUserId?: string; target?: CronDef['target'] } | undefined {
    const entry = this.entries.get(cronId)
    if (!entry) return undefined
    return {
      ...(entry.ownerEmail ? { email: entry.ownerEmail } : {}),
      ...(entry.ownerSlackUserId ? { slackUserId: entry.ownerSlackUserId } : {}),
      ...(entry.cron.target ? { target: entry.cron.target } : {})
    }
  }

  forAgent(agentId: string): CronDef[] {
    return [...this.entries.values()].filter((entry) => entry.agentId === agentId).map((entry) => entry.cron)
  }

  retainForAgent(agentId: string, desiredIds: ReadonlySet<string>): boolean {
    let changed = false
    for (const [id, entry] of this.entries) {
      if (entry.agentId === agentId && !desiredIds.has(id)) {
        this.entries.delete(id)
        changed = true
      }
    }
    if (changed) this.onChange()
    return changed
  }
}
