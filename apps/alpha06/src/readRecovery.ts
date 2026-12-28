// Public reads on supported testnets only. Never use this transport to sign or submit.
export function proxyFor(id: number) {
  if (id === 84532 || id === 421614 || id === 97) return 'https://rpc.vaipakam.com/rpc/' + id
}

function unavailable(status: number) {
  return status === 502 || status === 503 || status === 504
}

export function transportFailure(error: unknown) {
  // Contract refusals, unsupported prices and chain mismatches must stay visible.
  for (let depth = 0; depth < 6 && error instanceof Error; depth++) {
    if (error.name === 'TimeoutError') return true
    if (error.name === 'HttpRequestError') {
      const status = (error as Error & { status?: number }).status
      return status === undefined || unavailable(status) || status === 429
    }
    error = error.cause
  }
  return false
}

export class IndexUnavailable extends Error {
  readonly status: number
  constructor(status: number) {
    super('Index status unavailable.')
    this.status = status
  }
}

export async function activityBody(response: Response) {
  if (!response.ok) throw new IndexUnavailable(response.status)
  return response.json()
}

export async function firstActivityPage(read: () => Promise<Response>, signal: AbortSignal) {
  try {
    return await activityBody(await read())
  } catch (error) {
    if (!(
      error instanceof TypeError ||
      (error instanceof Error && error.name === 'TimeoutError') ||
      (error instanceof IndexUnavailable && unavailable(error.status))
    ))
      throw error
  }
  signal.throwIfAborted()
  // Outlive the shared five-second ingest check and validate deployment agreement again.
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, 5100)
    function cancel() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
  })
  signal.throwIfAborted()
  return activityBody(await read())
}
