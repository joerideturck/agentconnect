/** A key acting for someone without a console account (daemon-api-key-auth.md, Acting as a member), over the real app and database. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { prisma } from '../setup.db.js'
import { seedAgent, seedDaemon, seedSessionMeta } from '../fixtures/seed.js'
import { buildApp, type App } from '../../src/app.js'
import { AppConfigSchema } from '../../src/config/env.js'
import { systemClock } from '../../src/domain/clock.js'
import { MemorySecretsProvider } from '../../src/secrets/providers/memory.js'
import { ApiKeyCodec } from '../../src/registry/apiKey.js'
import { PgUserRepo } from '../../src/persistence/repositories/user.repo.js'
import { DEFAULT_ORG_ID } from '../../prisma/seed.js'

const API_KEY_PEPPER = 'act-as-guest-pepper-0123456789abcdef'
const AGENT = 'a9a9a9a9-aaaa-4aaa-8aaa-a9a9a9a9a9a9'
const DAEMON = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const TEAM = 'T_TEAM'
const ANN = 'ann@example.com'
const BOB = 'bob@example.com'
const USERS: Record<string, string> = { [ANN]: 'U_ANN', [BOB]: 'U_BOB' }
/** Ann alone is in the private channel. */
const MEMBERS = ['U_ANN']

let app: App
let key: string
let serviceAccount: string

const slackFetch = vi.fn(async (raw: string) => {
  const url = new URL(raw)
  const answer = (body: unknown) => new Response(JSON.stringify(body))
  if (url.pathname.endsWith('/users.lookupByEmail')) {
    const id = USERS[url.searchParams.get('email')!]
    return answer(id ? { ok: true, user: { id, team_id: TEAM } } : { ok: false, error: 'users_not_found' })
  }
  if (url.pathname.endsWith('/users.info')) return answer({ ok: true, user: { team_id: TEAM } })
  if (url.pathname.endsWith('/conversations.members')) return answer({ ok: true, members: MEMBERS })
  return answer({ ok: true, channel: { is_private: url.searchParams.get('channel') === 'C_PRIVATE' } })
})

const as = (email: string, method: 'GET' | 'POST', path: string) =>
  app.http.inject({
    method,
    url: `/api/v1/orgs/${DEFAULT_ORG_ID}${path}`,
    headers: { authorization: `Bearer ${key}`, 'x-ac-act-as': email },
    ...(method === 'POST' ? { payload: {} } : {})
  })

async function channelSession(id: string, channel: string, botId: string): Promise<void> {
  const scope = await prisma.externalScope.create({
    data: {
      orgId: DEFAULT_ORG_ID,
      provider: 'slack',
      realmKey: TEAM,
      resourceKind: 'conversation',
      resourceKey: channel,
      credentialKind: 'bot',
      credentialId: botId
    }
  })
  await seedSessionMeta(prisma, id, AGENT, { daemonId: DAEMON, channel })
  await prisma.sessionMeta.update({
    where: { id },
    data: {
      visibility: 'external',
      externalProvider: 'slack',
      externalScopeId: scope.id,
      externalResolution: 'settled',
      classifiedPolicyRev: 1n
    }
  })
}

beforeEach(async () => {
  slackFetch.mockClear()
  app = buildApp({
    prisma,
    config: AppConfigSchema.parse({
      DATABASE_URL: 'postgresql://ignored',
      API_KEY_PEPPER,
      SECRETS_PROVIDER: 'memory',
      PUBLIC_RELAY_URL: 'https://relay.example.com',
      ACT_AS_SERVICE_ACCOUNTS: 'chat-widget'
    }),
    clock: systemClock,
    secretsProvider: new MemorySecretsProvider(),
    slackFetch
  })
  await app.http.ready()
  serviceAccount = (
    await new PgUserRepo(prisma).createServiceAccount(DEFAULT_ORG_ID, { name: 'chat-widget', role: 'collaborator' })
  ).userId
  const minted = new ApiKeyCodec({ API_KEY_PEPPER }).mint()
  await prisma.apiKey.create({
    data: {
      principalType: 'user',
      orgId: DEFAULT_ORG_ID,
      userId: serviceAccount,
      hash: minted.hash,
      displayTail: minted.displayTail
    }
  })
  key = minted.token
  await seedDaemon(prisma, DAEMON)
  await seedAgent(prisma, AGENT, { daemonId: DAEMON })
  const botId = randomUUID()
  await prisma.bot.create({
    data: { id: botId, orgId: DEFAULT_ORG_ID, platform: 'slack', name: 'bot', workspaceId: TEAM, teamId: TEAM }
  })
  await prisma.botSecret.create({ data: { botId, botToken: 'xoxb-x' } })
  await prisma.sessionExternalAccessPolicy.create({
    data: { orgId: DEFAULT_ORG_ID, provider: 'slack', state: 'enabled', currentRev: 1n }
  })
  await channelSession('public-session', 'C_PUBLIC', botId)
  await channelSession('private-session', 'C_PRIVATE', botId)
  await seedSessionMeta(prisma, 'ann-dm', AGENT, {
    daemonId: DAEMON,
    channel: 'D_ANN',
    visibility: 'private',
    ownerIdentity: `slack:${TEAM}:U_ANN`
  })
  await seedSessionMeta(prisma, 'console-session', AGENT, { daemonId: DAEMON, platform: 'webchat', visibility: 'org' })
  await seedSessionMeta(prisma, 'account-session', AGENT, {
    daemonId: DAEMON,
    visibility: 'private',
    ownerIdentity: `user:${serviceAccount}`,
    sharedWith: [serviceAccount]
  })
  await seedSessionMeta(prisma, 'editors-session', AGENT, { daemonId: DAEMON, visibility: 'editors' })
})

afterEach(async () => {
  await app.shutdown()
})

describe('acting for someone without a console account', () => {
  it.each([
    [ANN, ['public-session', 'private-session', 'ann-dm']],
    [BOB, ['public-session']],
    ['stranger@example.com', []]
  ])('shows %s what their Slack user may see, and nothing of the service account', async (email, visible) => {
    const seen: string[] = []
    for (const id of [
      'public-session',
      'private-session',
      'ann-dm',
      'console-session',
      'account-session',
      'editors-session'
    ]) {
      const response = await as(email, 'GET', `/sessions/${id}`)
      expect([200, 404]).toContain(response.statusCode)
      if (response.statusCode === 200) seen.push(id)
    }
    expect(seen).toEqual(visible)
  })

  it('opens no other route, and creates no account', async () => {
    const users = await prisma.user.count()
    for (const path of ['/sessions', '/agents', `/agents/${AGENT}`]) {
      expect((await as(ANN, 'GET', path)).statusCode).toBe(403)
    }
    expect((await as(ANN, 'POST', `/agents/${AGENT}/webchat/token`)).statusCode).toBe(403)
    expect(await prisma.user.count()).toBe(users)
  })
})
