export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error ?? 'The request could not be completed.')
    this.status = status
    this.body = body
  }
}

export async function reviewerApi(path, { method = 'GET', body, signal } = {}) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) controller.abort()
  const timeout = setTimeout(cancel, 15000)
  try {
    const response = await fetch(`/api/reviewer${path}`, {
      method, credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    })
    let result
    try { result = await response.json() } catch {
      throw new ApiError(503, { error: 'The server response could not be read.' })
    }
    if (!response.ok) throw new ApiError(response.status, result)
    return result
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
  }
}
