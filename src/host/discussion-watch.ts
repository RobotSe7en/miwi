// Native tools can remain busy without emitting text. Count all progress events.
export function discussionWatch(warn: () => void, expire: () => void) {
  let reminder: ReturnType<typeof setTimeout>
  let deadline: ReturnType<typeof setTimeout>
  let waiting = 0
  function close() {
    clearTimeout(reminder)
    clearTimeout(deadline)
  }
  function touch() {
    if (waiting) return
    close()
    reminder = setTimeout(warn, 180_000)
    deadline = setTimeout(expire, 600_000)
  }
  touch()
  return {
    touch,
    close,
    pause() {
      waiting++
      close()
    },
    resume() {
      waiting--
      touch()
    },
  }
}
