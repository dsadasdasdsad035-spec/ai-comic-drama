/**
 * 跨源码（server/index.mjs）与 esbuild 产物（server-build/app.mjs）共享的
 * Studio / Bots 用户会话令牌桥接器。
 *
 * 通过 globalThis[Symbol.for(...)] 挂接同一个 createSessionTokenStore 实例，
 * 使 /api/bots/* 在接收浏览器请求时能够把调用者的 sessionToken 按 sessionId 绑定，
 * 供 /v1/chat/completions 与 /api/studio/tools/execute 精确记账且防多用户串号。
 */

const BRIDGE_KEY = Symbol.for('storyboard.studioSessionStoreBridge')

export function registerStudioSessionStore(store) {
  globalThis[BRIDGE_KEY] = store && typeof store.remember === 'function' ? store : null
}

export function getStudioSessionStore() {
  const store = globalThis[BRIDGE_KEY]
  return store && typeof store.remember === 'function' ? store : null
}

export function rememberStudioSessionToken({ req = null, body = null, sessionId = '', sessionToken = '' } = {}) {
  const store = getStudioSessionStore()
  if (!store || !sessionToken) return false
  store.remember({ req, body, sessionId, sessionToken })
  return true
}

export function resolveStudioSessionToken({ req = null, body = null, sessionId = '' } = {}) {
  const store = getStudioSessionStore()
  if (!store) return ''
  return String(store.resolve({ req, body, sessionId }) || '')
}
