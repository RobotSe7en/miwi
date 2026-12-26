import { leadActions } from '../shared/lead-tools.ts'
import type { Job } from '../../app/ports.ts'

// Only the lead receives the three local coordination tools.
export async function claude(
  path: string,
  home: string | undefined,
  model: string | undefined,
  env: NodeJS.ProcessEnv,
  job: Job,
  signal: AbortSignal,
) {
  const { createSdkMcpServer, query, tool } = await import('@anthropic-ai/claude-agent-sdk/core')
  signal.throwIfAborted()
  const chat = job.kind === 'chat'
  const actions = chat && job.coordination ? leadActions(job.coordination) : []
  const servers = actions.length
    ? {
        room: createSdkMcpServer({
          name: 'room',
          tools: actions.map((action) =>
            tool(
              action.name,
              action.description,
              action.input.shape,
              async (args) => {
                signal.throwIfAborted()
                const text = await action.run(args)
                return { content: [{ type: 'text', text }] }
              },
              { alwaysLoad: true },
            ),
          ),
        }),
      }
    : undefined
  const abortController = new AbortController()
  const cancel = () => abortController.abort()
  const stream = query({
    prompt: job.text,
    options: {
      pathToClaudeCodeExecutable: path,
      cwd: job.cwd,
      model,
      abortController,
      env: {
        ...env,
        CLAUDE_CONFIG_DIR: home,
        ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
        ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_AUTOUPDATER: '1',
      },
      resume: chat ? job.sessionId : undefined,
      persistSession: chat,
      includePartialMessages: true,
      tools: [],
      permissionMode: 'dontAsk',
      settingSources: [],
      skills: [],
      plugins: [],
      settings: { disableAllHooks: true },
      settingsDelivery: 'initialize',
      strictMcpConfig: true,
      mcpServers: servers,
      allowedTools: actions.map((action) => 'mcp__room__' + action.name),
    },
  })
  signal.addEventListener('abort', cancel, { once: true })
  try {
    for await (const message of stream) {
      signal.throwIfAborted()
      if (message.type === 'system' && message.subtype === 'init') {
        job.onNative?.({ sessionId: message.session_id, state: 'inProgress' })
        if (chat) job.onSession?.(message.session_id)
      }
      if (message.type === 'stream_event') {
        const event = message.event
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta')
          job.onText?.(event.delta.text)
      }
      if (message.type === 'result') {
        const failed =
          message.subtype !== 'success' || message.is_error || message.stop_reason === 'max_tokens'
        job.onNative?.({ state: failed ? 'failed' : 'completed' })
        if (failed) throw new Error('Claude 请求失败，请核对 API Key、模型与账户额度')
        return message.result
      }
    }
    throw new Error('Claude 提前退出，未收到最终结果')
  } finally {
    signal.removeEventListener('abort', cancel)
    stream.close()
  }
}
