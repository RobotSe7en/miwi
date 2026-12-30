// Deliberately tiny local peers. They fail if the client overrides the agent's policy,
// replays resumed messages, or treats transport acks as model answers.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { call, firstRecipient, leadTurn, participantTurn } from './cooperation.mjs'

const [driver, mode] = process.argv.slice(2)

if (mode === 'review-project') {
  assert.equal(readFileSync('source.txt', 'utf8'), 'project')
  const denied = (err) => ['EPERM', 'EACCES', 'EROFS'].includes(err.code)
  assert.throws(() => writeFileSync('source.txt', 'edited'), denied)
  assert.throws(() => writeFileSync('new.txt', 'created'), denied)
  assert.throws(() => execFileSync(process.execPath,
    ['-e', "require('node:fs').unlinkSync('source.txt')"], {stdio:'ignore'}))
}
if (mode === 'review-pi') {
  assert.equal(process.argv[process.argv.indexOf('--tools') + 1], 'read,grep,find,ls')
  assert.ok(process.argv.includes('--no-extensions'))
  assert.ok(process.argv.includes('--no-mcp'))
}

// Let the browser inspect both live rows before either test peer completes.
async function holdReview() {
  for (let i = 0; i < 400 && !existsSync('.finish-' + driver); i++) await sleep(25)
}

function coordinate(text) {
  const {指定成员:members, 用户原话:question}=JSON.parse(text.split('\n\n').at(-1))
  return JSON.stringify({
    mode:members.length===1?'forward':question.includes('请分别回答')?'separate':'discuss',
    workspace:true,context:'只按用户给出的权限范围处理'
  })
}
const out = (data) => process.stdout.write(JSON.stringify(data) + '\n')
const sessionId = 'ea14148d-59fb-4ce0-86d1-98bbc7b644ca'
const first = mode === 'auto' ? '已收到权限矩阵。' : '第一行\u2028'
const last = mode === 'auto' ? '现在可以逐项检查角色范围。' : '第二行'
const markdown = [
  '# 版本摘要', '', '[验收](#验收) · [文档](https://example.org/docs) · [入口](./roles.ts)',
  '', '> 本次**已完成** *核对*，~~无效~~。', '>', '> - [x] 测试', '> - [ ] 发布',
  '', '## 验收', '', '9. **项目**', '   - 嵌套', '12. 复核[^1]',
  '', '检查项 | 数量', ':---|---:', 'a\\|b | 42', '', '~~~ts', 'const foo = "示例"', '~~~',
  '', '![截图](https://example.org/test.png) ![项目图片](./tiny.png)', '',
  '[^1]: 完整结果见下次记录。',
].join('\n')
let bridge
let resumed = false
let pendingPrompt
let access
let currentMode = 'default'
let initialized = false
let firstPrompt
let newSessions = 0
let turnNumber = 0
let codexTurn = 't'

for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line)
  const reply = (result) => out({ id: m.id, result })
  const p = m.params
  if (m.method === 'initialize') {
    assert.equal(p.clientInfo.name, 'wim')
    assert.equal(initialized, false)
    initialized = true
  }
  if (mode.startsWith('live')) {
    if (['thread/start','session/new','thread/resume','session/resume','session/load'].includes(m.method))
      assert.equal(++newSessions, 1)
    if (m.method === 'turn/start' || m.method === 'session/prompt') {
      const text = p.input?.[0]?.text ?? p.prompt?.[0]?.text
      if (firstPrompt === undefined) {
        assert.equal(text, '首问')
        firstPrompt = m.id
      } else {
        assert.equal(text, '追加')
        assert.notEqual(m.id, firstPrompt)
        assert.equal(p.sessionId ?? p.threadId, sessionId)
        // An old response and an old turn must not finish the follow-up.
        out({id:firstPrompt,result:driver==='acp'?{stopReason:'end_turn'}:{turn:{id:'t'}}})
        if (driver === 'codex') {
          reply({turn:{id:'next',status:'inProgress'}})
          out({method:'item/agentMessage/delta',params:{threadId:sessionId,turnId:'t',delta:'旧答'}})
          out({method:'turn/completed',params:{threadId:sessionId,turn:{id:'t',status:'completed'}}})
          out({method:'item/agentMessage/delta',params:{threadId:sessionId,turnId:'next',delta:'续答'}})
          if(mode==='live-stop')continue
          out({method:'turn/completed',params:{threadId:sessionId,turn:{id:'next',status:'completed'}}})
        } else {
          pendingPrompt=m.id
          out({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'续答'}}}})
          if(mode==='live-stop')continue
          reply({stopReason:'end_turn'})
        }
        continue
      }
    }
  }
  if (driver === 'codex') {
    const notify = (method, extra) =>
      out({ method, params: { threadId: sessionId, turnId: codexTurn, ...extra } })
    if (m.method === 'turn/interrupt') {
      const turnId = mode==='live-stop' ? 'next' : codexTurn
      assert.deepEqual(p, { threadId: sessionId, turnId })
      reply({})
      notify('item/agentMessage/delta', { delta: 'late' })
      notify('turn/completed', { turn: { id: 'old', status: 'completed' } })
      if (mode === 'no-ack') process.exit(0)
      await new Promise((resolve) => setTimeout(resolve, 60))
      notify('turn/completed', { turn: { id: turnId, status: 'interrupted' } })
      continue
    }
    if (m.method === 'initialize') reply({ userAgent: 'codex/0.1' })
    if (m.method === 'configRequirements/read') reply({ requirements: null })
    if (m.method === 'permissionProfile/list')
      reply({data:[{id:':workspace',allowed:true},{id:':danger-full-access',allowed:true}]})
    if (m.method === 'model/list')
      reply({
        data: [
          {
            model: 'fixture',
            displayName: 'Fixture',
            isDefault: true,
            defaultReasoningEffort: 'low',
            supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
          },
          {
            model: 'compact',
            displayName: 'Compact',
            supportedReasoningEfforts: [{ reasoningEffort: 'low' }],
          },
        ],
      })
    if (m.method === 'account/read')
      reply({ requiresOpenaiAuth: true, account: { type: 'chatgpt' }, userId: 'fixture-account' })
    if (m.method === 'thread/turns/list') reply({ data: [] })
    if (m.method === 'thread/start' || m.method === 'thread/resume') {
      bridge = p.config?.mcp_servers?.wim
      resumed = m.method === 'thread/resume'
      if (mode !== 'auto') assert.equal(m.method === 'thread/resume', mode === 'resume')
      if (p.approvalPolicy) {
        const full=p.approvalPolicy==='never'
        assert.ok(full || p.approvalPolicy==='on-request')
        if(p.sandbox!=='read-only') assert.equal(p.sandbox,full?'danger-full-access':'workspace-write')
        assert.ok(full ? !p.approvalsReviewer : ['user','auto_review'].includes(p.approvalsReviewer))
        access={approvalPolicy:p.approvalPolicy,approvalsReviewer:p.approvalsReviewer,
          sandbox:{type:p.sandbox==='read-only'?'readOnly':full?'dangerFullAccess':'workspaceWrite'}}
      } else if(p.sandbox==='read-only')access={sandbox:{type:'readOnly'}}
      else for (const key of ['sandbox', 'approvalPolicy', 'approvalsReviewer']) assert.ok(!(key in p))
      if (mode === 'auto') assert.equal(p.cwd, process.cwd())
      if (mode === 'mcp') assert.equal(p.config.mcp_servers.wim.command, '/tool')
      reply({
        thread: { id: sessionId },
        ...(mode === 'auto' && {
          model: p.model === 'compact' ? 'compact' : 'fixture',
          approvalsReviewer: 'auto_review',
        }),
        ...access,
      })
    }
    if (m.method === 'turn/start') {
      codexTurn = ++turnNumber === 1 ? 't' : 't-' + turnNumber
      assert.equal(p.threadId, sessionId)
      assert.ok(!('sandboxPolicy' in p))
      for (const key of ['approvalPolicy', 'approvalsReviewer']) assert.equal(p[key],access?.[key])
      if (p.input[0].text.includes('请核对这个方案。')) assert.equal(access?.sandbox.type,'dangerFullAccess')
      if (!p.input[0].text.startsWith('你是群负责人。现在只负责交接') && p.input[0].text.includes('请分别回答')) {
        assert.equal(access?.approvalsReviewer,p.input[0].text.includes('按群聊设置') ? 'user' : 'auto_review')
        assert.equal(access?.sandbox.type,'workspaceWrite')
      }
      if (mode === 'auto') {
        if (p.input[0].text.includes('按方案实施'))
          assert.match(p.input[0].text, /引用的原文[\s\S]*权限矩阵/)
        if (p.input[0].text.startsWith('你的角色是「开发」')) assert.equal(p.effort, 'high')
        if (p.input[0].text.startsWith('你的角色是「评审」')) assert.equal(p.effort, 'low')
      }
      reply({ turn: { id: codexTurn, status: 'inProgress' } })
      if (mode === 'tool-only') {
        notify('turn/completed', { turn: { id: codexTurn, status: 'completed' } })
        continue
      }
      if (mode === 'auto' && p.input[0].text.includes('先讨论 Markdown 预览')) {
        notify('item/completed', { item: { type: 'agentMessage', text: markdown, id: 'answer' } })
        notify('turn/completed', { turn: { id: codexTurn, status: 'completed' } })
        continue
      }
      if (mode === 'auto' && p.input[0].text.includes('发布清单由我整理')) {
        notify('item/completed', { item: { type: 'agentMessage', text:'好，我会提前准备验收环境。', id: 'answer' } })
        notify('turn/completed', { turn: { id: codexTurn, status: 'completed' } })
        continue
      }
      if (mode === 'auto' && p.input[0].text.startsWith('你是群负责人。现在只负责交接')) {
        assert.ok(bridge)
        const text = coordinate(p.input[0].text)
        notify('item/completed', { item: { type: 'agentMessage', text, id: 'answer' } })
        notify('turn/completed', { turn: { id: codexTurn, status: 'completed' } })
        continue
      }
      if (mode === 'auto' && p.input[0].text.includes('跨项目恢复'))
        call(bridge, 'send_to_project', { projectId: firstRecipient(bridge, 'send_to_project'), text: '等待中止' })
      if (mode === 'auto' && p.input[0].text.includes('跨项目回传验证'))
        call(bridge, 'send_to_project', { projectId: firstRecipient(bridge, 'send_to_project'), memberId: 'installed-codex', text: '执行后回传' })
      if (mode === 'dispatch' || (mode === 'auto' && p.input[0].text.includes('跨项目验证')))
        call(bridge, 'send_to_project', { projectId: firstRecipient(bridge, 'send_to_project'), text: '检查项目' })
      if (mode === 'auto' && p.input[0].text.includes('协作回归')) {
        const text = participantTurn(p.input[0].text, bridge, resumed)
        if (text === '执行过程私有。') {
          for (const tool of ['update_plan', 'publish_progress', 'read_delivery', 'request_help'])
            notify('item/completed', {
              item: { type: 'mcpToolCall', status: 'completed', id: tool, tool },
            })
        }
        notify('item/completed', { item: { type: 'agentMessage', text, id: 'answer' } })
        notify('turn/completed', { turn: { id: codexTurn, status: 'completed' } })
        continue
      }
      if (mode === 'auto') {
        const item = (method, fields) => notify('item/' + method, { item: fields })
        if (p.input[0].text.includes('先讨论完整方案')) {
          assert.equal(p.summary,'detailed')
          for (const delta of ['比较','权限边界'])
            notify('item/reasoning/summaryTextDelta', { itemId:'s', summaryIndex:0, delta })
          item('completed', {type:'reasoning',id:'s',summary:['比较权限边界'],content:['PRIVATE_BLOCK']})
          const lookup={type:'mcpToolCall',id:'lookup',server:'roles',tool:'lookup',
            arguments:{query:'查看权限',token:'PRIVATE_BLOCK'}}
          item('started',lookup)
          notify('item/mcpToolCall/progress',{itemId:'lookup',message:'找到记录'})
          if (p.input[0].text.includes('核对并行进度')) await holdReview()
          item('completed',{...lookup,result:{content:[{type:'text',text:'匹配一项'}]}})
        }
        item('started', {
          id: 'read1',
          type: 'commandExecution',
          command: 'cat roles.ts',
          commandActions: [{ type: 'read', path: 'roles.ts' }],
        })
        item('completed', {
          id: 'read1',
          type: 'commandExecution',
          status: 'completed',
          durationMs: 120,
          exitCode: 0,
        })
        item('completed', {
          id: 'file1',
          type: 'fileChange',
          status: 'completed',
          changes: [{ path: 'roles.ts', kind: { type: 'update' } }],
        })
        item('started', { id: 'test', type: 'commandExecution', command: 'node --test' })
        if (p.input[0].text.includes('检查这个范围')) {
          assert.equal(JSON.parse(p.input[0].text.split('\n').at(-1)).用户附带的引用, '查看、编辑')
          assert.doesNotMatch(p.input[0].text,/区分查看|和管理权限/)
          notify('item/commandExecution/outputDelta',{itemId:'test',delta:'准备检查'})
          notify('item/commandExecution/outputDelta',{itemId:'test',delta:'权限\n'})
        }
        if (p.input[0].text.includes('长步骤')) {
          notify('item/commandExecution/outputDelta',{itemId:'test',
            delta:Array.from({ length:36 },(_,i)=>'检查项目设置 '+i+'\n').join('')})
          const more = (start, end) => {
            for (let i = start; i < end; i++)
              item('completed', {
                type: 'agentMessage',
                id: 'comment-' + i,
                phase: 'commentary',
                text: '检查第 ' + i + ' 项 `roles.ts`',
              })
          }
          more(0, 18)
          const long = 'git diff -- ' + Array.from({ length: 16 }, (_,i) => 'src/settings/form-' + i + '.ts').join(' ')
          item('completed', {
            id: 'example', type: 'commandExecution', command: long, status: 'completed',
            durationMs: 193, exitCode: 0,
            aggregatedOutput:['检查结果保留在此处',...Array.from({ length:24 },(_,i)=>'src/settings/field-'+i+'.ts')].join('\n'),
          })
          setTimeout(() => more(18, 21), 1250)
          setTimeout(() => more(21, 25), 2450)
        }
        if (!p.input[0].text.includes('等待中止')) {
          item('completed', {
            id: 'test',
            type: 'commandExecution',
            status: 'completed',
            command: 'node --test',
            exitCode: 0,
            durationMs: 1050,
            aggregatedOutput: 'SECRET\n# pass 6\n# fail 0',
          })
        }
      }
      notify('item/agentMessage/delta', { delta: first, itemId: 'answer' })
      if (
        mode === 'wait' ||
        mode === 'no-ack' ||
        (mode === 'auto' && p.input[0].text.includes('等待中止'))
      )
        continue
      if (mode === 'drop') process.exit(1)
      if (mode === 'write') {
        out({
          id: 91,
          method: 'item/fileChange/requestApproval',
          params: { threadId: sessionId, turnId: codexTurn, grantRoot: '/other' },
        })
        notify('item/started', {
          item: {
            type: 'fileChange',
            id: 'outside',
            changes: [{ path: '../outside.js', kind: { type: 'add' } }],
          },
        })
        for (const itemId of ['missing', 'outside'])
          out({
            id: itemId,
            method: 'item/fileChange/requestApproval',
            params: { threadId: sessionId, turnId: codexTurn, itemId },
          })
        notify('item/started', {
          item: {
            type: 'fileChange',
            id: 'file',
            changes: [{ path: 'export.mjs', kind: { type: 'add' } }],
          },
        })
        out({
          id: 92,
          method: 'item/fileChange/requestApproval',
          params: { threadId: sessionId, turnId: codexTurn, itemId: 'file' },
        })
        continue
      }
    } else if ([91, 'missing', 'outside'].includes(m.id)) {
      assert.equal(m.result.decision, 'decline')
      continue
    } else if (m.id === 92) {
      assert.equal(m.result.decision, 'accept')
    } else continue
    notify('item/agentMessage/delta', { delta: last, itemId: 'answer' })
    notify('item/completed', { item: { type: 'agentMessage', text: first + last, id: 'answer' } })
    notify('turn/completed', { turn: { id: codexTurn, status: 'completed' } })
  } else if (driver === 'acp') {
    const chunk = (text) =>
      out({
        method: 'session/update',
        params: {
          sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
        },
      })
    if (m.method === 'initialize')
      reply({
        protocolVersion: 1,
        agentInfo: mode === 'team'
          ? { name: 'Antigravity ACP Server', version: '1.6.4' }
          : { name: 'test-acp', version: '1' },
        agentCapabilities: mode === 'fast-resume'
          ? { sessionCapabilities: { resume: {} } }
          : mode === 'both' ? { loadSession:true, sessionCapabilities:{resume:{}} }
          : mode === 'no-session' || mode === 'live-only' ? {} : { loadSession: true },
      })
    if (['session/new', 'session/load', 'session/resume'].includes(m.method)) {
      if (mode === 'fast-resume' || mode === 'both') {
        assert.equal(m.method, 'session/resume')
        assert.equal(p.sessionId, sessionId)
      }
      if (mode==='no-session') assert.equal(m.method, 'session/new')
      if (mode === 'team' || mode === 'dispatch') bridge = p.mcpServers[0]
      if (mode !== 'team') assert.equal(m.method === 'session/load', mode === 'resume' || mode === 'mismatch')
      if (mode === 'resume') chunk('不要转发的历史')
      if (mode === 'mcp') {
        assert.equal(p.mcpServers[0].name, 'wim')
        assert.equal(p.mcpServers[0].command, '/tool')
      }
      reply({ sessionId:mode==='mismatch'?'another':sessionId, configOptions: [{ id: 'model', category: 'model' },
        {id:'mode',category:'mode',currentValue:currentMode,
          options:['default','auto','accept-edits','plan'].map(value=>({value,name:value}))}] })
    }
    if (m.method === 'session/set_config_option') {
      if (p.configId==='mode'){
        assert.ok(['default','auto'].includes(p.value))
        currentMode=p.value
        reply({configOptions:[{id:'mode',category:'mode',currentValue:p.value}]})
        continue
      }
      assert.equal(p.value, 'local/model')
      reply({configOptions:[{id:'model',category:'model',currentValue:p.value}]})
    }
    if (m.method === 'session/cancel') {
      assert.equal(p.sessionId, sessionId)
      chunk('late')
      if (mode === 'no-ack') process.exit(0)
      await new Promise((resolve) => setTimeout(resolve, 60))
      out({ id: pendingPrompt, result: { stopReason: 'cancelled' } })
      continue
    }
    if (m.method === 'session/prompt') {
      pendingPrompt = m.id
      if (mode === 'dispatch')
        call(bridge, 'send_to_project', { projectId: firstRecipient(bridge, 'send_to_project'), text: '检查项目' })
      const prompt = p.prompt[0].text
      if (mode === 'team' && prompt.startsWith('你是群负责人。现在只负责交接')) {
        assert.ok(bridge)
        chunk(coordinate(prompt))
        reply({stopReason:'end_turn'})
        continue
      }
      // A prior request in the owner's inbox must not drive this turn.
      const text = prompt.includes('本群已完成的交流，') ? prompt.split('\n\n').at(-1) : prompt
      const permissionTest = mode === 'team' && text.includes('离线授权检查')
      if (mode === 'team' && !permissionTest) {
        if (/请分别回答，先讨论权限范围|先讨论完整方案/.test(text)) {
          for (const content of [
            { type: 'text', text: '核对' },
            { type: 'text', text: 'PRIVATE_BLOCK', annotations: { audience: ['assistant'] } },
            { type: 'text', text: '权限范围' },
          ]) out({ method: 'session/update', params: {
            sessionId, update: { sessionUpdate: 'agent_thought_chunk', messageId: 'one', content },
          } })
          if (text.includes('核对并行进度') && text.includes('这是讨论的第一轮')) await holdReview()
        }
        if (text.includes('先讨论 Markdown 预览')) {
          chunk(markdown)
          reply({stopReason:'end_turn'})
          continue
        }
        if (text.includes('找出提到验收时间的聊天')) {
          const matches=JSON.parse(call(bridge,'search_project_messages',{query:'验收'}))
          assert.ok(matches.hits.length>=2)
          chunk('我找到了提及验收时间的几条消息。')
          reply({stopReason:'end_turn'})
          continue
        }
        if (text.includes('之前和 Codex 商量过的验收时间')) {
          const list = JSON.parse(call(bridge, 'list_project_chats', {}))
          const source = list.chats.find(c => c.kind === '单聊' && c.participants.includes('Codex'))
          assert.ok(source)
          const { hits } = JSON.parse(call(bridge, 'search_project_messages', { query: '周五上午' }))
          assert.equal(hits.length, 1)
          const { chatId, at } = hits[0]
          assert.equal(chatId, source.chatId)
          const original = JSON.parse(call(bridge, 'read_project_chat', { chatId, at }))
          assert.ok(original.lines.some(line => line.text.includes('周五上午十点')))
          chunk('你和 Codex 确认的验收时间是周五上午十点。')
          reply({stopReason:'end_turn'})
          continue
        }
        if (text.includes('你是本次讨论的群负责人')) {
          assert.match(text,/查看、编辑和管理权限/)
          assert.match(text,/逐项检查/)
          chunk('先明确查看权限，再核对编辑权限。')
          reply({stopReason:'end_turn'})
          continue
        }
        if (text.includes('协作回归')) {
          const result = leadTurn(text, bridge)
          if (result === '标题保留版本号。') {
            out({
              method: 'session/update',
              params: {
                sessionId,
                update: {
                  sessionUpdate: 'tool_call',
                  toolCallId: 'reply',
                  title: 'MCP Tool answer_help',
                  status: 'completed',
                },
              },
            })
          }
          chunk(result)
          reply({ stopReason: 'end_turn' })
          continue
        }
        for (const status of ['in_progress', 'completed'])
          out({
            method: 'session/update',
            params: {
              sessionId,
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'read',
                kind: 'read',
                locations: [{ path: 'roles.ts' }],
                status,
              },
            },
          })
        if (text.includes('等待中止')) {
          chunk('正在核对角色。')
          continue
        }
        if (text.includes('请让执行成员') || text.includes('单独确认冻结日期')) {
          const clarify = text.includes('单独确认冻结日期')
          const program = process.argv[4]
          assert.equal(bridge.args[0], program)
          const input = [
            { id: 1, method: 'tools/list' },
            {
              id: 2,
              method: 'tools/call',
              params: clarify ? {
                name: 'ask_user',
                arguments: { question: '周五是否冻结？' },
              } : {
                name: 'send_to_agent',
                arguments: { text: '核对角色矩阵', memberId: 'Codex' },
              },
            },
          ]
            .map((v) => JSON.stringify({ ...v, jsonrpc: '2.0' }) + '\n')
            .join('')
          const [list, call] = execFileSync(process.execPath, [program, bridge.args[1]], {
            input,
            encoding: 'utf8',
          })
            .trim()
            .split('\n')
            .map((v) => JSON.parse(v).result)
          assert.match(list.tools[0].description, /Codex/)
          assert.ok(!call.isError)
          chunk(clarify ? '等待确认。' : '已请 Codex 核对角色。')
        } else if (text.includes('按群聊设置，请分别回答')) {
          assert.equal(currentMode,'auto')
          chunk('收到群聊问题。')
        } else if (text.includes('先检查文件，再给出修改建议。') ||
          text.includes('按本次设置，请分别回答')) {
          assert.equal(currentMode,'default')
          assert.ok(process.argv.includes('--sandbox'))
          assert.ok(!process.argv.includes('--dangerously-skip-permissions'))
          chunk('建议将查看和编辑权限分开。')
        } else if (text.includes('请分别回答')) {
          assert.equal(currentMode, 'auto')
          chunk('建议先明确权限范围。')
        } else if (text.includes('汇总进展')) {
          assert.equal(bridge, undefined)
          assert.match(text, /逐项检查/)
          chunk('已汇总 Codex 的核对结果。')
        } else {
          assert.match(text, /先讨论/)
          chunk('按角色建立权限矩阵，区分查看、编辑和管理权限。')
        }
        reply({ stopReason: 'end_turn' })
        continue
      }
      chunk(first)
      if (mode === 'drop') process.exit(1)
      if (mode === 'wait' || mode === 'no-ack') continue
      chunk(last)
      if (mode === 'mcp' || permissionTest) {
        pendingPrompt = m.id
        out({
          id: 51,
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: { title: 'test' },
            options: [{ kind: 'allow_once', optionId: 'allow' }],
          },
        })
        continue
      }
      reply({ stopReason: 'end_turn' })
    }
    if (m.id === 51) {
      assert.equal(m.result.outcome.outcome, 'cancelled')
      out({ id: pendingPrompt, result: { stopReason: 'end_turn' } })
    }
  } else {
    if (m.type === 'prompt') assert(!process.argv.includes('--no-tools'))
    if (mode === 'resume') assert(process.argv.includes(sessionId))
    const result = (data) =>
      out({ id: m.id, type: 'response', command: m.type, success: true, data })
    if (m.type === 'get_state') result({ sessionId })
    if (m.type === 'abort') {
      out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'late' } })
      if (mode === 'no-ack') process.exit(0)
      await new Promise((resolve) => setTimeout(resolve, 60))
      out({ type: 'agent_settled', aborted: true })
      continue
    }
    if (m.type !== 'prompt') continue
    if (mode === 'handled') {
      result({ disposition: 'handled' })
      continue
    }
    result({ disposition: 'started' })
    const chunk = (delta) =>
      out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } })
    chunk(first)
    if (mode === 'wait' || mode === 'no-ack') continue
    if (mode === 'drop') process.exit(1)
    out({ type: 'agent_end', willRetry: true })
    chunk(last)
    out({ type: 'agent_settled', aborted: false })
  }
}
