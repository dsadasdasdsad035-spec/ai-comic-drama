export const SCULTA_GENERATE_TIMEOUT_MS = 180_000

export function createScultaTimeoutSignal(timeoutMs = SCULTA_GENERATE_TIMEOUT_MS): AbortSignal | undefined {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(timeoutMs)
  }
  return undefined
}

const TIMEOUT_PATTERN =
  /aborted due to timeout|TimeoutError|AbortError|headers timeout|body timeout|timed?\s*out|signal is aborted/i

const NETWORK_PATTERN =
  /failed to fetch|networkerror|network request failed|load failed|err_connection|econnreset|socket hang up/i

export function formatScultaError(err: unknown, fallback = 'Sculta 生成 3D 场景失败'): string {
  const name = typeof err === 'object' && err !== null && 'name' in err ? String((err as { name?: unknown }).name || '') : ''
  const raw =
    typeof err === 'string'
      ? err
      : typeof err === 'object' && err !== null && 'message' in err
        ? String((err as { message?: unknown }).message || '')
        : String(err || '')
  const trimmed = raw.trim()

  if (name === 'TimeoutError' || name === 'AbortError' || TIMEOUT_PATTERN.test(trimmed)) {
    return '3D 场景生成超时，建议切换更快的模型如 Flash 重试'
  }
  if (NETWORK_PATTERN.test(trimmed)) {
    return '3D 场景生成网络中断，请检查网络或切换更快的模型如 Flash 重试'
  }
  return trimmed || fallback
}
