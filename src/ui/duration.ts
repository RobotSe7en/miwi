export function duration(ms: number) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—'

  const totalMs = Math.floor(ms)
  if (totalMs < 1000) return `${totalMs} 毫秒`

  const totalSec = Math.floor(totalMs / 1000)
  if (totalSec < 60) return `${totalSec} 秒`

  const totalMin = Math.floor(totalSec / 60)
  if (totalMin < 60) {
    const sec = totalSec % 60
    return sec === 0 ? `${totalMin} 分` : `${totalMin} 分 ${sec} 秒`
  }

  const hr = Math.floor(totalMin / 60)
  const min = totalMin % 60
  return min === 0 ? `${hr} 小时` : `${hr} 小时 ${min} 分`
}
