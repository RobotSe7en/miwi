import { useState } from 'react'
import {
  boardSections,
  canAnswerPeer,
  cleanupStatus,
  latestTasks,
  taskLabels,
  taskStatus,
  type BoardItem,
  type BoardSection,
  type Entry,
  type GroupBoard,
  type Member,
  type PublishedPlan,
  type References,
  type Room,
} from '../app/public'
import { CopyAction, Failure, useAction, type Dispatch } from './controls'
import { Check, PencilLine, Plus } from './icons'
import { Reply } from './Reply'

export type GroupTab = 'board' | 'plan' | 'tasks'
type Editor = { section: BoardSection | 'goal'; item?: BoardItem; value: string; version: number }
type Props = {
  room: Room
  entries: Entry[]
  members: Member[]
  tab: GroupTab
  change: (tab: GroupTab) => void
  cite: (refs: References) => void
  open: (id: string) => void
  dispatch: Dispatch
}
export function GroupPanel({ room, entries, members, tab, change, cite, open, dispatch }: Props) {
  const { pending, run, error } = useAction()
  const [answer, setAnswer] = useState<{ id: string; text: string }>()
  const [editor, edit] = useState<Editor>()
  const [past, look] = useState<GroupBoard | PublishedPlan>()
  const mobile = window.room.mobile
  const board = past && 'items' in past ? past : room.board
  const plan = past && 'body' in past ? past : room.publication
  const version = board?.version ?? 0
  const latest = tab === 'plan' ? room.publication?.version : room.board?.version
  const canEdit = !mobile && !past
  const tasks = tab === 'tasks' ? latestTasks(entries) : []
  const author = (id: string) =>
    id === 'user' ? '你' : (members.find((m) => m.id === id)?.name ?? '群成员')
  function begin(section: Editor['section'], item?: BoardItem) {
    edit({
      section,
      item,
      version,
      value: section === 'goal' ? (board?.goal ?? '') : (item?.text ?? ''),
    })
  }
  function save() {
    if (!editor) return
    const { section, item, value, version } = editor
    void run(async () => {
      await dispatch({
        type: 'editBoard',
        roomId: room.id,
        baseVersion: version,
        ...(section === 'goal'
          ? { goal: value }
          : {
              items: [
                {
                  section,
                  id: item?.id,
                  text: value,
                  confirmed: item?.confirmed,
                  sources: item?.sources,
                },
              ],
            }),
      })
      edit(undefined)
    })
  }
  const form = editor && (
    <div className="board-editor">
      <textarea
        autoFocus
        value={editor.value}
        maxLength={editor.section === 'goal' ? 1500 : 600}
        aria-label={editor.section === 'goal' ? '群目标' : '条目内容'}
        onChange={(e) => edit({ ...editor, value: e.target.value })}
      />
      <div className="row">
        {editor.item && (
          <button
            className="warning"
            disabled={pending}
            onClick={() =>
              void run(async () => {
                await dispatch({
                  type: 'editBoard',
                  roomId: room.id,
                  baseVersion: editor.version,
                  remove: [editor.item!.id],
                })
                edit(undefined)
              })
            }
          >
            删除
          </button>
        )}
        <button onClick={() => edit(undefined)}>取消</button>
        <button className="btn primary" disabled={pending || !editor.value.trim()} onClick={save}>
          保存
        </button>
      </div>
    </div>
  )
  const writing = entries.some(
    (e) =>
      (e.task || e.post?.implementation) &&
      ['running', 'queued', 'stopping', 'unknown'].includes(e.status),
  )
  function start() {
    if (!plan) return
    void run(async () => {
      await dispatch({
        type: 'chat',
        roomId: room.id,
        memberId: room.chat!.memberId,
        groupVersion: room.chat!.version,
        planVersion: plan.version,
        implement: true,
        text: '开始实施方案 v' + plan.version + '《' + plan.title + '》',
      })
      change('tasks')
    })
  }
  const state = tab === 'board' ? board : plan
  return (
    <div
      className="group-panel"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing || (!editor && !answer)) return
        event.stopPropagation()
        if (editor) edit(undefined)
        else setAnswer(undefined)
      }}
    >
      <Failure error={error} />
      <div className="group-scroll">
        {tab !== 'tasks' && (
          <div className="group-version">
            {latest && latest > 1 && window.room.groupVersion ? (
              <select
                value={state?.version}
                aria-label="查看历史版本"
                disabled={pending}
                onChange={(event) => {
                  const v = Number(event.target.value)
                  void run(async () => {
                    const selected =
                      v === latest ? undefined : await window.room.groupVersion!(room.id, tab, v)
                    look(selected)
                    edit(undefined)
                  })
                }}
              >
                {Array.from({ length: latest }, (_, i) => (
                  <option key={i} value={latest - i}>
                    v{latest - i}
                    {i === 0 ? ' · 最新' : ''}
                  </option>
                ))}
              </select>
            ) : state ? (
              <span>v{state.version}</span>
            ) : (
              <span>本群共享</span>
            )}
            {state && (
              <span className="truncate">
                {author(state.author)} ·{' '}
                {new Date(state.at).toLocaleString('zh-CN', {
                  month: 'numeric',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            )}
            {past && <button onClick={() => look(undefined)}>返回最新</button>}
          </div>
        )}
        {tab === 'board' && (
          <>
            <div className="board-goal">
              <h3>
                目标
                {canEdit && (
                  <button aria-label="编辑目标" className="icon" onClick={() => begin('goal')}>
                    <PencilLine size={14} />
                  </button>
                )}
              </h3>
              {editor?.section === 'goal' ? form : <p>{board?.goal || '还没有填写本群目标'}</p>}
            </div>
            {(Object.keys(boardSections) as BoardSection[]).map((section) => {
              const rows = board?.items.filter((i) => i.section === section) ?? []
              return (
                <div key={section} className="board-section">
                  <h3>
                    {boardSections[section]}
                    {!!rows.length && <small>{rows.length}</small>}
                    {canEdit && (
                      <button
                        className="icon"
                        aria-label={'添加' + boardSections[section]}
                        onClick={() => begin(section)}
                      >
                        <Plus size={15} />
                      </button>
                    )}
                  </h3>
                  {rows.map((item) => {
                    if (editor?.item?.id === item.id) return <div key={item.id}>{form}</div>
                    return (
                      <div key={item.id} className="board-item">
                        <p>
                          <span className="board-key">{item.id}</span>
                          {item.text}
                        </p>
                        <div className="board-links">
                          {item.confirmed && (
                            <span className="confirmed">
                              <Check size={12} />
                              已确认
                            </span>
                          )}
                          {item.sources?.map((id) => {
                            const source = entries.find(
                              (e) => e.messageId === id || e.questionId === id,
                            )
                            return (
                              source && (
                                <button
                                  key={id}
                                  title={'查看原文 ' + id}
                                  onClick={() => open(source.id)}
                                >
                                  {id} ↗
                                </button>
                              )
                            )
                          })}
                          {!past && (
                            <button
                              aria-label={'引用 ' + item.id}
                              onClick={() => cite({ boardRefs: [item.id], boardVersion: version })}
                            >
                              引用
                            </button>
                          )}
                          {canEdit && (
                            <>
                              <button
                                aria-label={'编辑 ' + item.id}
                                onClick={() => begin(section, item)}
                              >
                                编辑
                              </button>
                              {!item.confirmed && (
                                <button
                                  disabled={pending}
                                  aria-label={'确认 ' + item.id}
                                  onClick={() =>
                                    void run(async () => {
                                      await dispatch({
                                        type: 'editBoard',
                                        roomId: room.id,
                                        baseVersion: version,
                                        items: [
                                          {
                                            id: item.id,
                                            section,
                                            text: item.text,
                                            sources: item.sources,
                                            confirmed: true,
                                          },
                                        ],
                                      })
                                    })
                                  }
                                >
                                  确认
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    )
                  })}
                  {editor?.section === section && !editor.item && form}
                </div>
              )
            })}
          </>
        )}
        {tab === 'plan' &&
          (plan ? (
            <div className="board-plan">
              <h2>
                {plan.title}
                <CopyAction text={plan.body} />
              </h2>
              <div className="body-text">
                <Reply text={plan.body} />
              </div>
            </div>
          ) : (
            <div className="group-empty">
              <strong>还没有发布方案</strong>
              <p>请群负责人在讨论收敛后发布实施方案。</p>
            </div>
          ))}
        {tab === 'tasks' &&
          (!tasks.length ? (
            <div className="group-empty">
              <strong>还没有实施任务</strong>
              <p>发起实施后，这里会列出分工、依赖和交付。</p>
            </div>
          ) : (
            tasks.map((row, index) => {
              const t = row.task!
              const status = taskStatus(row, entries)
              const cleanup = cleanupStatus(row, entries)
              return (
                <div key={t.workId} className="task-group">
                  {tasks[index - 1]?.task?.batchId !== t.batchId && (
                    <button className="task-batch" onClick={() => open(t.batchId)}>
                      {t.planVersion ? '方案 v' + t.planVersion : '群实施'} ·{' '}
                      {new Date(row.createdAt).toLocaleString('zh-CN', {
                        month: 'numeric',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}{' '}
                      ↗
                    </button>
                  )}
                  <div className="board-task">
                    <h3>
                      <button onClick={() => open(row.id)}>{t.title}</button>
                      <small data-state={status}>{taskLabels[status]}</small>
                    </h3>
                    <span>
                      {t.key} · {author(row.memberId)}
                      {t.dependsOn?.length ? ' · 依赖 ' + t.dependsOn.join('、') : ''}
                    </span>
                    <p>
                      {t.waitingPeer
                        ? t.waitingPeer.toTaskKey + ' · ' + t.waitingPeer.title
                        : t.help || t.delivery?.summary || t.progress || t.instruction}
                    </p>
                    {t.checks?.length && (
                      <p>
                        实测{' '}
                        {t.checks.map((c) => c.passed + ' 通过，' + c.failed + ' 失败').join(' → ')}
                      </p>
                    )}
                    {(t.workspace || t.delivery) && (
                      <details>
                        <summary>
                          {t.delivery?.commit
                            ? '提交 ' + t.delivery.commit.slice(0, 10) + ' · '
                            : ''}
                          {cleanup && cleanup !== 'none'
                            ? { pending: '待清理', done: '已清理', retained: '已保留' }[cleanup]
                            : t.workspace?.mode === 'isolated'
                              ? '已隔离'
                              : '工作区与交付'}
                        </summary>
                        {t.workspace && (
                          <p>
                            {t.workspace.mode === 'isolated' ? '隔离工作区' : '当前目录'}{' '}
                            {t.workspace.branch} {t.workspace.description}
                          </p>
                        )}
                        {t.delivery?.commit && (
                          <p>
                            提交 <code>{t.delivery.commit}</code>
                          </p>
                        )}
                        {t.delivery?.notes && <p>交付时备注 · {t.delivery.notes}</p>}
                      </details>
                    )}
                    <div className="board-links">
                      <button onClick={() => open(row.id)}>查看执行 ↗</button>
                      {canAnswerPeer(row, entries) && (
                        <button onClick={() => setAnswer({ id: row.id, text: '' })}>
                          回复解除阻塞
                        </button>
                      )}
                      {status === 'blocked' &&
                        !entries.some(
                          (e) =>
                            e.task?.workId === t.workId &&
                            e.task.phase === 'help' &&
                            ['running', 'queued', 'stopping'].includes(e.status),
                        ) && (
                          <button onClick={() => setAnswer({ id: row.id, text: '' })}>
                            回复求助
                          </button>
                        )}
                    </div>
                    {answer?.id === row.id && (
                      <div className="board-editor">
                        <textarea
                          autoFocus
                          aria-label="回复任务求助"
                          value={answer.text}
                          maxLength={4000}
                          onChange={(e) => setAnswer({ ...answer, text: e.target.value })}
                        />
                        <div className="row">
                          <button onClick={() => setAnswer(undefined)}>取消</button>
                          <button
                            className="btn primary"
                            disabled={pending || !answer.text.trim()}
                            onClick={() =>
                              void run(async () => {
                                await dispatch({
                                  type: 'answerTask',
                                  roomId: room.id,
                                  entryId: row.id,
                                  version: row.version,
                                  text: answer.text,
                                })
                                setAnswer(undefined)
                              })
                            }
                          >
                            继续实施
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )
            })
          ))}
      </div>
      {tab === 'plan' && plan && !past && (
        <div className="group-bottom">
          <button className="btn secondary" onClick={() => cite({ planVersion: plan.version })}>
            引用方案
          </button>
          {room.project ? (
            <button className="btn primary" disabled={pending || writing} onClick={start}>
              {writing ? '实施中' : '开始实施'}
            </button>
          ) : (
            <small>关联项目目录后可实施</small>
          )}
        </div>
      )}
    </div>
  )
}
