import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import type { CopilotSession, SessionOptionsBase } from '@microsoft/copilot-sdk'
import { leadActions } from '../shared/lead-tools.ts'
import type { Job } from '../../app/ports.ts'

export async function copilot(
  path: string,
  home: string | undefined,
  model: string | undefined,
  env: NodeJS.ProcessEnv,
  profile: { account?: string },
  job?: Job,
  signal?: AbortSignal,
) {
  const expected = profile.account
  profile.account = undefined
  const { CopilotClient, RuntimeConnection } = await import('@microsoft/copilot-sdk')
  signal?.throwIfAborted()
  // Keep native CLI authentication. An explicit path selects spawned stdio,
  // with the SDK's --no-auto-update flag, instead of the optional FFI runtime.
  const client = new CopilotClient({
    mode: 'coding-agent',
    observability: { logLevel: 'none' },
    runtime: RuntimeConnection.forSpawnedStdio({
      path,
      baseDirectory: home,
      workingDirectory: job?.cwd ?? tmpdir(),
      env: { ...env, COPILOT_TELEMETRY_DISABLED: 'true' },
    }),
  })
  let session: CopilotSession | undefined
  const cancel = () => {
    void (session?.abort() ?? client.forceStop()).catch(() => {})
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    await client.start()
    const auth = await client.getAuthStatus()
    if (!auth.isAuthenticated) throw new Error('请先在官方 Copilot CLI 登录')
    // Inspection and delivery start different CLI processes. Compare their
    // reported identity in memory before opening any conversation.
    const account = auth.login && [auth.host, auth.login].join('/')
    if (!job) {
      profile.account = account
      const identity = account
        ? ' · 账号 ' + createHash('sha256').update(account).digest('hex').slice(0, 16)
        : ''
      return 'Copilot SDK · 已连接且已登录，未发起推理' + identity
    }
    if (expected && expected !== account) throw new Error('Copilot 账号已变化，本轮尚未发送')
    signal?.throwIfAborted()
    const chat = job.kind === 'chat'
    const actions = chat && job.coordination ? leadActions(job.coordination) : []
    const config: SessionOptionsBase = {
      model,
      workingDirectory: job.cwd,
      enableConfigDiscovery: false,
      tools: {
        availableTools: actions.map((action) => 'custom:' + action.name),
        manageScheduleEnabled: false,
        definitions: actions.map((action) => ({
          name: action.name,
          description: action.description,
          parameters: action.input,
          defer: 'never',
          // These handlers can only suggest. They have no dispatch or file permissions.
          skipPermission: true,
          handler: (args, call) => {
            signal?.throwIfAborted()
            call?.signal?.throwIfAborted()
            if (call?.agentId) throw Error('仅主会话可协调任务')
            return action.run(args)
          },
        })),
      },
      permissions: {
        onRequest: () => ({ kind: 'denied-no-approval-rule-and-could-not-request-from-user' }),
      },
      github: { telemetryEnabled: false },
      git: { enableHostGitOperations: false },
      mcp: { servers: {} },
      extensions: { enabled: false },
      skills: { enabled: false },
      hooks: { enableRepositoryHooks: false, enableHostHooks: false },
      state: { enableCrossSessionStore: false, memory: { enabled: false } },
      instructions: { skipCustomInstructions: true, onDemandDiscovery: false },
      events: {
        streaming: true,
        onEvent(event) {
          if (signal?.aborted || event.agentId) return
          if (event.type === 'assistant.turn_start') job.onNative?.({ turnId: event.data.turnId })
          if (event.type === 'assistant.message_delta') job.onText?.(event.data.deltaContent)
        },
      },
    }
    session =
      chat && job.sessionId
        ? await client.resumeSession(job.sessionId, { ...config, continuePendingWork: false })
        : await client.createSession(config)
    signal?.throwIfAborted()
    job.onNative?.({ sessionId: session.sessionId, state: 'inProgress' })
    if (chat) job.onSession?.(session.sessionId)
    const message = await session.sendAndWait({ prompt: job.text }, 300000)
    signal?.throwIfAborted()
    if (!message) throw new Error('Copilot 未返回最终消息')
    job.onNative?.({ state: 'completed' })
    return message.data.content
  } finally {
    signal?.removeEventListener('abort', cancel)
    await client.stop()
  }
}
