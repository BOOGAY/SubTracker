// Apprise uses a mutable server-side key. Keep a saved-key add, notify and
// optional resync in the same turn, including adds triggered by settings saves.
// Temporary test keys are independent. A failure must not stall later requests.
let tail = Promise.resolve()

export function queueSavedApprise(operation: () => Promise<void>) {
  const pending = tail.then(operation)
  tail = pending.catch(() => {})
  return pending
}
