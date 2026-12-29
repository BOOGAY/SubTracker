import http from 'node:http'
import https from 'node:https'

export const NOTIFICATION_TIMEOUT_MS = 15_000
const MAX_PREVIEW_BYTES = 64 * 1024

function responsePreview() {
  let remaining = MAX_PREVIEW_BYTES
  const chunks: Uint8Array[] = []
  return {
    append(chunk: Uint8Array) {
      if (remaining > 0) chunks.push(chunk.subarray(0, remaining))
      remaining -= chunk.length
    },
    text() {
      return Buffer.concat(chunks).toString('utf8') + (remaining < 0 ? '\n[truncated]' : '')
    }
  }
}

// Some providers require a complete JSON acknowledgement to establish
// success. Status-only providers and error pages only need a diagnostic.
export async function readNotificationText(response: Response, statusOnly = false) {
  if (response.ok && !statusOnly) return response.text()
  if (!response.body) return ''
  const reader = response.body.getReader()
  const preview = responsePreview()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return preview.text()
      preview.append(value)
    }
  } finally {
    reader.releaseLock()
  }
}

type Request = {
  method: string
  headers: Record<string, string>
  body?: string
  ignoreSsl?: boolean
}

// The caller validates the target and interprets provider-specific status codes.
// The signal covers connection setup and the body, including a trickling reply.
export function requestNotificationText(target: URL, options: Request) {
  const secure = target.protocol === 'https:'
  const transport = secure ? https : http
  const headers = { ...options.headers }
  if (options.body !== undefined) headers['Content-Length'] = String(Buffer.byteLength(options.body))
  return new Promise<{ statusCode: number; responseBody: string }>((resolve, reject) => {
    const req = transport.request(target, {
      method: options.method,
      headers,
      signal: AbortSignal.timeout(NOTIFICATION_TIMEOUT_MS),
      ...(secure ? { agent: new https.Agent({ rejectUnauthorized: !options.ignoreSsl }) } : {})
    }, res => {
      const preview = responsePreview()
      res.on('error', reject)
      res.on('aborted', () => reject(new Error('Notification response interrupted')))
      // Keep draining the response. The status still matters even if the
      // diagnostic body is too large to keep for every reminder in a batch.
      res.on('data', preview.append)
      res.on('end', () => resolve({
        statusCode: res.statusCode ?? 0,
        responseBody: preview.text()
      }))
    })
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}
