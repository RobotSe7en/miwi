import { isAbsolute, relative, resolve, sep } from 'node:path'

export const hidden = '[已隐藏]'
export const osc = /(?:\x1b\]|\x9d)[\s\S]*?(\x07|\x1b\\|\x9c|$)/g
export const privateKey = /-----BEGIN [\w -]*?PRIVATE KEY-----[\s\S]*?(-----END [\w -]*?PRIVATE KEY-----|$)/gi

export function clean(value: string, cwd?: string) {
  const text = value
    .replace(osc, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*(?:[@-~]|$)/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/^.*\r/gm, '')
    .replace(privateKey, hidden)
    .replace(/(\b[\w.-]{0,80}(?:token|password|secret|api[_-]?key|passphrase|credential|signature)["']?[ \t]*[:=][ \t]*)(?:"(?:[^"\\]|\\.)*(?:"|$)|'[^'\n]*(?:'|$)|[^\s&,;}]+)/gim, hidden)
    .replace(/(https?:\/\/[^\s?"']+)\?[^\s"']+/gi, '$1?[已隐藏]')
    .replace(/(['"])(?:authorization|(?:set-)?cookie)\s*[:=].*?\1/gi, hidden)
    .replace(/\b(?:authorization|(?:set-)?cookie)\b["']?\s*[:=][^\n]*/gi, hidden)
    .replace(/\b(?:bearer|basic)\s+[^\s'"]+/gi, hidden)
    .replace(/(?:(?:--?|\b)(?:[\w.-]+[_-])?(?:api[_-]?key|access[_-]?key(?:[_-]?id)?|key|token|password|passwd|secret|cookie|authorization|accessToken|clientSecret)["']?[ \t]*[:=][ \t]*|--?(?:[\w.-]+[_-])?(?:api[_-]?key|access[_-]?key|key|token|password|passwd|secret|cookie|authorization|accessToken|clientSecret)[ \t]+)(?:"[^"\n]*(?:"|$)|'[^'\n]*(?:'|$)|[^\s;&|]+)/gim, hidden)
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[a-z]*-|AKIA|ASIA(?=[A-Z0-9])|AIza|eyJ)[\w./+=-]+|\bsecret\b/gi, hidden)
    .replace(/\b[a-z][\w+.-]*:\/\/[^\s/'"]*(?:@[^\s/'"]*|:[^\s/'"]*)/gi, hidden)
  const local = cwd ? text.replaceAll('file://' + cwd + sep, '').replaceAll(cwd + sep, '') : text
  return local
    .replace(/(["'])(?:file:\/\/)?\/(?:Users|home|private|tmp|var|root)\/[^\n]*?(?:\1|$)/gm, '[本机路径]')
    .replace(/(?:file:\/\/)?\/(?:Users|home|private|tmp|var|root)(?:\/[^\s'")\]，。]*)?(?=$|[\s'")\]，。])/g, '[本机路径]')
    .replace(/(^|[\s/\\'"=:])(?:\.env[\w.-]*|\.ssh|\.aws|\.npmrc)(?:[\\/][^\s'"]*)?/gi, '$1' + hidden)
}

export function clip(text: string, length: number) {
  return text.length > length ? text.slice(0, length - 1) + '…' : text
}

export function fileFor(cwd: string, value: unknown, directory = false) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 1024 ||
    /[\u0000-\u001f]|:\/\//.test(value)
  )
    return
  const path = relative(cwd, resolve(cwd, value))
  if (!path) return directory ? '.' : undefined
  if (path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) return
  if (protectedFile.test(path) || clean(path) !== path) return
  return path
}


// Display only provider-selected parameters and results. Do not serialize whole
// protocol frames, private model blocks, attachments or authentication state.
const privateField = /(?:password|passwd|passphrase|credential|cookie|authorization|apiKey|privateKey|accessKey|secret|token|signature|encrypted|^auth$|^key$|^headers?$|^env(?:ironment|vars)?$|^meta(?:data)?$|^raw(?:input|output|response)?$|^reasoning|^thinking|^thought|^systemprompt|^base64$|^binary$)/i
const protectedFile = /(?:^|[\\/\s'"=:])(?:\.git|\.env[^\\/\s]*|\.ssh|\.aws|\.npmrc|\.netrc|\.gnupg|\.kube|\.codex|\.claude|\.config\/gcloud|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.json)?|auth\.json|[^\s/\\]*\.(?:pem|p12|pfx|key|keystore))(?=$|[\\/\s'";|&])/i
const pathField = /^(?:path|file_?path|absolute_?path|target_?file|directory_?path|search_?path|cwd|working_?directory|workdir|root_?dir|source_?path|destination_?path|file|filename)$/i
export function unsafeTarget(value: unknown, cwd?: string) {
  if (typeof value !== 'string' || !value) return false
  return protectedFile.test(value) || !cwd || !fileFor(cwd, value, true)
}
export function unsafeCommand(value: string, cwd?: string) {
  const local = cwd ? value.replaceAll(cwd + sep, '') : value
  return protectedFile.test(value) || /(?:^|[\s=:'"])(?:\.\.[\\/]|~[\\/]|\/(?:Users|home|tmp|private|var|etc|root)\/)/.test(local)
}

// Bound the walk before formatting. Structured results may include huge arrays,
// nested JSON strings, or image bytes. Only text ever reaches the renderer.
export function displayData(value: unknown, cwd?: string, command?: string) {
  let remaining = 16384
  let items = 256
  let shortened = false
  function visit(v: unknown, depth: number, key = ''): unknown {
    if (--items < 0 || depth > 8 || remaining < 0) {
      shortened = true
      return '…'
    }
    if (privateField.test(key.replace(/[^a-z0-9]/gi, ''))) return hidden
    if (typeof v === 'string') {
      if (pathField.test(key)) return cwd && fileFor(cwd, v, true) || '[本机路径]'
      if (/^(?:command|commandLine|cmd|script)$/i.test(key)) return command || hidden
      if (/^data:[^,]*;base64,|^[\w+/]{512,}={0,2}$/.test(v)) return '[二进制内容]'
      const part = v.slice(0, remaining)
      remaining -= part.length
      if (part.length < v.length) shortened = true
      if (/^\s*[{[]/.test(part) && /[}\]]\s*$/.test(part)) {
        try { return visit(JSON.parse(part), depth + 1) } catch { /* ordinary text */ }
      }
      return clean(part, cwd)
    }
    if (Array.isArray(v)) {
      const result = []
      for (const item of v) {
        if (items <= 0 || remaining <= 0) { shortened = true; break }
        result.push(visit(item, depth + 1))
      }
      return result
    }
    if (!v || typeof v !== 'object') return v
    const record = v as Record<string, unknown>
    if (typeof record.type === 'string' &&
        /^(?:reasoning|thinking|redacted_thinking|thought|encrypted_content|signature|input_?(?:image|audio)|image|audio|blob|resource)$/i.test(record.type))
      return hidden
    const result: Record<string, unknown> = Object.create(null)
    for (const k in record) {
      if (!Object.hasOwn(record, k) || record[k] === undefined) continue
      if (items <= 0 || remaining <= 0) { shortened = true; break }
      remaining -= k.length
      const label = clean(k.slice(0, 128), cwd)
      result[label] = visit(record[k], depth + 1, k)
    }
    return result
  }
  if (value == null) return
  const view = visit(value, 0)
  const text = typeof view === 'string' ? view : JSON.stringify(view, null, 2)
  if (!text) return
  return shortened || text.length > 16384 ? text.slice(0, 16384) + '\n…（已截断）' : text
}
