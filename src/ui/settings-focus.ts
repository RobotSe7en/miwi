export function focusAfterChange(
  visibleIds: readonly string[],
  previousId: string,
  previousIndex: number,
): string | undefined {
  if (!visibleIds.length) return undefined
  if (visibleIds.includes(previousId)) return previousId

  const index = Number.isFinite(previousIndex) ? Math.trunc(previousIndex) : 0
  return visibleIds[Math.max(0, Math.min(index, visibleIds.length - 1))]
}
