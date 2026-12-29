// Both the renderer and the desktop window use the same allowlist. Never hand
// a local path, a custom protocol or an embedded password to the system.
export function externalLink(target: string) {
  if (/^mailto:[\w.+-]+@[\w.-]+\.[\w-]+$/i.test(target)) return target
  if (!/^https?:\/\/[^/\\]/i.test(target) || /[\u0000-\u001f\\]/.test(target)) return
  try {
    const url = new URL(target)
    if (!url.username && !url.password) return url.href
  } catch {
    return
  }
}
