import { useLayoutEffect, useMemo, useState } from 'react'
import { hasConfiguredChat, newProjectChat, projectKey, sameTeam, type Member, type Room, type Snapshot } from '../app/public'
import { useDrafts } from './useDrafts'

type Pending = { id: string; sourceId: string; project: string; createdAt: number }

// Only the editor and its draft list see a pending room. The first committed
// snapshot replaces it in place, keeping editor, draft and permission keys.
export function useChatRooms(snapshot: Snapshot, members: Member[], selected: string) {
  const [pending,setPending] = useState<Pending[]>([])
  const {rooms,sources} = useMemo(() => {
    const saved = snapshot.rooms
    const sources = new Map<string,Room>()
    if (!pending.length) return {rooms:saved,sources}
    const byId = new Map(saved.map(r=>[r.id,r]))
    const local = pending.flatMap(({id,sourceId,project,createdAt})=>{
      if (byId.has(id)) return []
      const source = byId.get(sourceId) ?? saved.find(r=>projectKey(r)===project)
      if (!source) return []
      sources.set(id,source)
      return [newProjectChat(source,id,createdAt)]
    })
    return {rooms:local.length ? [...saved,...local] : saved,sources}
  },[snapshot.rooms,pending])
  const composition = useDrafts(rooms,members)
  const {draftRooms} = composition
  useLayoutEffect(()=>{
    const keep = pending.filter(({id})=>sources.has(id) && (id===selected || draftRooms.includes(id)))
    if (keep.length !== pending.length) setPending(keep)
  },[pending,sources,selected,draftRooms])

  function start(room: Room) {
    const source = sources.get(room.id) ?? room
    const project = projectKey(source)
    // Older clients may already have saved an unused chat.
    const empty = rooms.find(r=>projectKey(r)===project && hasConfiguredChat(r) && !r.chat.participants &&
      r.chat.memberId===source.leadId && !r.title && !draftRooms.includes(r.id) && sameTeam(source,r) &&
      !snapshot.entries.some(e=>e.roomId===r.id))
    if (empty) {
      composition.focusMember(empty)
      return empty.id
    }
    const chat = {id:crypto.randomUUID(),sourceId:source.id,project,createdAt:Date.now()}
    setPending(previous=>[...previous,chat])
    return chat.id
  }
  return {...composition,rooms,sources,start}
}
