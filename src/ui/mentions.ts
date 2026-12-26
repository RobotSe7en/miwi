import type { Member, Room } from '../app/public'

// Only the user editing the composer may change the structured recipient.
export function mentions(text: string, room: Room, members: Member[]) {
  const bindings = {
    主控: room.leadId,
    设计: room.designerId || room.leadId,
    执行: room.executorId,
    复核: room.reviewerId || room.leadId,
  }
  const options = members.map((member) => {
    const roles = Object.entries(bindings)
      .filter(([, id]) => id === member.id)
      .map(([role]) => role)
    const aliases = [member.name, ...roles, member.model || ''].filter(Boolean)
    return { member, roles, aliases }
  })
  if (!text.startsWith('@'))
    return { matches: options, body: text, ambiguous: false, prefix: false }
  const rest = text.slice(1)
  const query = rest.toLowerCase()
  const aliases = options.flatMap((item) => item.aliases)
  const matched = aliases.filter(
    (name) => query.startsWith(name.toLowerCase()) && /\s/.test(rest[name.length] ?? ''),
  )
  const match = matched.sort((a, b) => b.length - a.length)[0]
  const prefix = !match && !/\s/.test(rest)
  const matches = options.filter(({ aliases }) =>
    aliases.some((name) =>
      match
        ? name.toLowerCase() === match.toLowerCase()
        : !prefix || name.toLowerCase().includes(query),
    ),
  )
  return {
    prefix,
    matches,
    unknown: !prefix && !match,
    ambiguous: matches.length !== 1 || (!prefix && !match),
    body: match ? rest.slice(match.length + 1) : prefix ? '' : rest.replace(/^\S*\s+/, ''),
    pick: match && matches.length === 1 ? matches[0]!.member.id : undefined,
  }
}
