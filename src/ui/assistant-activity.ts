import type { Thread } from './workspace-view.ts'

type Summary = Pick<Thread, 'active' | 'needsReply' | 'needsCheck'> & { room: { id: string } }

type Delivery = { masterRoomId: string; status: string }

const priority = { 排队中: 1, 正在停止: 2, 运行中: 3, 待核对: 4, 待回复: 5, 待授权: 6 }
type Activity = keyof typeof priority

const deliveryActivity = new Map<string, Activity>([
  ['permission', '待授权'],
  ['userInput', '待回复'],
  ['unknown', '待核对'],
  ['running', '运行中'],
  ['stopping', '正在停止'],
  ['queued', '排队中'],
])

export function assistantActivity(
  threads: readonly Summary[],
  deliveries: Iterable<Delivery>,
  permissions: ReadonlySet<string>,
): Map<string, string> {
  const rooms = new Map<string, Activity | undefined>()

  function update(id: string, activity: Activity) {
    const current = rooms.get(id)
    if (!current || priority[activity] > priority[current]) {
      rooms.set(id, activity)
    }
  }

  for (const {
    room: { id },
    active,
    needsReply,
    needsCheck,
  } of threads) {
    if (!rooms.has(id)) rooms.set(id, undefined)
    if (permissions.has(id)) update(id, '待授权')
    else if (needsReply) update(id, '待回复')
    else if (needsCheck) update(id, '待核对')
    else if (active) update(id, deliveryActivity.get(active)!)
  }

  for (const { masterRoomId, status } of deliveries) {
    const activity = deliveryActivity.get(status)
    if (activity && rooms.has(masterRoomId)) update(masterRoomId, activity)
  }

  const result = new Map<string, string>()
  for (const [id, activity] of rooms) {
    if (activity) result.set(id, activity)
  }
  return result
}
