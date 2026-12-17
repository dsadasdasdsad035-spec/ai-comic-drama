import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react'
import {
  getBotConnectorApi,
  getBotConnectorOAuthUrlApi,
  upsertBotConnectorApi,
} from './botP2Api'
import type { BotConnector, BotConnectorOAuthUrlResponse } from './botP2Types'
import { renderQrDataUrl } from './qrSvg'

export interface FeishuQrModalProps {
  connector?: BotConnector
  onClose: () => void
  onBound: (connector?: BotConnector) => void
  onConnectorSaved?: (connector: BotConnector) => void
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (!text) return false
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // fall through to execCommand
    }
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    ta.style.pointerEvents = 'none'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

export const FeishuQrModal: React.FC<FeishuQrModalProps> = ({
  connector,
  onClose,
  onBound,
  onConnectorSaved,
}) => {
  const initialAppId = String(
    connector?.config?.appId || connector?.config?.oauthClientId || connector?.config?.clientId || '',
  )

  const [activeConnector, setActiveConnector] = useState<BotConnector | undefined>(connector)
  const [loading, setLoading] = useState<boolean>(Boolean(connector?.id))
  const [savingCreds, setSavingCreds] = useState(false)
  const [oauthData, setOauthData] = useState<BotConnectorOAuthUrlResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  // 快速凭据表单
  const [appId, setAppId] = useState(initialAppId)
  const [appSecret, setAppSecret] = useState('')
  const [secretVisible, setSecretVisible] = useState(false)

  // 绑定成功态
  const [boundConnector, setBoundConnector] = useState<BotConnector | null>(null)

  const copiedTimerRef = useRef<number | null>(null)
  const boundNotifiedRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
    }
  }, [])

  // Esc 关闭
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const fetchOAuthUrl = useCallback(async (connectorId: string) => {
    setLoading(true)
    setError(null)
    try {
      const res = await getBotConnectorOAuthUrlApi(connectorId)
      if (!mountedRef.current) return
      setOauthData(res)
      if (res.appId) {
        setAppId((prev) => prev || res.appId || '')
      }
    } catch (err) {
      if (!mountedRef.current) return
      setError(err instanceof Error ? err.message : '获取飞书扫码授权链接失败')
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (connector?.id) {
      void fetchOAuthUrl(connector.id)
    } else {
      setLoading(false)
    }
  }, [connector?.id, fetchOAuthUrl])

  const hasValidQr = Boolean(oauthData?.hasCredentials && oauthData?.oauthUrl)

  const isLocalRedirectUri = useMemo(() => {
    const uri = (oauthData?.redirectUri || '').toLowerCase()
    return uri.includes('127.0.0.1') || uri.includes('localhost')
  }, [oauthData?.redirectUri])

  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null)
  const [qrRenderError, setQrRenderError] = useState(false)

  useEffect(() => {
    if (!hasValidQr || !oauthData?.oauthUrl) {
      setQrDataUrl(null)
      setQrRenderError(false)
      return
    }
    let cancelled = false
    setQrRenderError(false)
    void renderQrDataUrl(oauthData.oauthUrl, {
      errorCorrectionLevel: 'M',
      margin: 4,
      scale: 6,
      dark: '#000000',
      light: '#ffffff',
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url)
      })
      .catch(() => {
        if (!cancelled) {
          setQrDataUrl(null)
          setQrRenderError(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [hasValidQr, oauthData?.oauthUrl])

  const checkBindingStatus = useCallback(async () => {
    const targetId = activeConnector?.id
    if (!targetId || boundNotifiedRef.current) return
    try {
      const latest = await getBotConnectorApi(targetId)
      if (!mountedRef.current) return
      if (latest?.oauthConnected) {
        boundNotifiedRef.current = true
        setActiveConnector(latest)
        setBoundConnector(latest)
        onBound(latest)
      }
    } catch {
      // 轮询期间静默忽略瞬时网络错误
    }
  }, [activeConnector?.id, onBound])

  // 二维码展示期间：每 2 秒轮询 + 监听 window message 事件
  useEffect(() => {
    if (!hasValidQr || boundConnector || !activeConnector?.id) return

    const timer = window.setInterval(() => {
      void checkBindingStatus()
    }, 2000)

    const onMessage = (ev: MessageEvent) => {
      const data = ev.data
      if (!data) return
      const matched =
        (typeof data === 'string' && /feishu.*oauth|oauth.*success/i.test(data)) ||
        (typeof data === 'object' &&
          data !== null &&
          ('type' in data &&
            typeof (data as { type?: unknown }).type === 'string' &&
            /feishu.*oauth|oauth.*success/i.test((data as { type: string }).type)))
      if (matched) {
        void checkBindingStatus()
      }
    }

    window.addEventListener('message', onMessage)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('message', onMessage)
    }
  }, [hasValidQr, boundConnector, activeConnector?.id, checkBindingStatus])

  const handleSaveAndGenerate = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmedAppId = appId.trim()
    const trimmedSecret = appSecret.trim()
    if (!trimmedAppId) {
      setError('请填写飞书应用的 App ID')
      return
    }
    if (!trimmedSecret && !activeConnector?.hasCredentials) {
      setError('请填写飞书应用的 App Secret')
      return
    }

    setSavingCreds(true)
    setError(null)
    try {
      const baseConfig: Record<string, unknown> = {
        ...(activeConnector?.config || {}),
        appId: trimmedAppId,
        oauthClientId: trimmedAppId,
      }
      const credentials: Record<string, string> = {}
      if (trimmedSecret) {
        credentials.appSecret = trimmedSecret
        credentials.clientSecret = trimmedSecret
      }
      const saved = await upsertBotConnectorApi({
        id: activeConnector?.id,
        provider: 'feishu',
        name: activeConnector?.name || '飞书（Feishu）',
        authMode: 'oauth',
        enabled: true,
        config: baseConfig,
        credentials: Object.keys(credentials).length > 0 ? credentials : undefined,
      })
      if (!mountedRef.current) return
      setActiveConnector(saved)
      setAppSecret('')
      onConnectorSaved?.(saved)
      await fetchOAuthUrl(saved.id)
    } catch (err) {
      if (!mountedRef.current) return
      setError(err instanceof Error ? err.message : '保存飞书应用凭据失败')
    } finally {
      if (mountedRef.current) setSavingCreds(false)
    }
  }

  const handleCopyRedirect = async () => {
    const uri = oauthData?.redirectUri || ''
    if (!uri) return
    const ok = await copyTextWithFallback(uri)
    if (!ok) return
    setCopied(true)
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current)
    }
    copiedTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setCopied(false)
    }, 2000)
  }

  const handleOpenInBrowser = () => {
    if (!oauthData?.oauthUrl) return
    window.open(oauthData.oauthUrl, '_blank', 'noopener,noreferrer')
  }

  const displayBoundName =
    boundConnector?.authorizedUserName ||
    boundConnector?.account ||
    boundConnector?.authorizedOpenId ||
    '飞书账号'

  return (
    <div
      className="bp2-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="飞书扫码连接"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="bp2-modal bp2-feishu-qr-modal">
        <div className="bp2-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="bp2-conn-icon">
              <QrCode size={16} />
            </span>
            <strong style={{ fontSize: 14.5 }}>飞书扫码连接</strong>
          </div>
          <button
            type="button"
            className="bp2-btn bp2-btn-sm bp2-btn-ghost"
            onClick={onClose}
            title="关闭 (Esc)"
          >
            <X size={15} />
          </button>
        </div>

        <div className="bp2-modal-body bp2-feishu-qr-body">
          {boundConnector ? (
            <div className="bp2-feishu-qr-success">
              <div className="bp2-feishu-qr-success-icon">
                <CheckCircle2 size={32} />
              </div>
              <div className="bp2-feishu-qr-success-title">飞书账号绑定成功</div>
              <div className="bp2-feishu-qr-success-desc">
                已授权账号：<strong className="bp2-mono">{displayBoundName}</strong>
              </div>
              <span className="bp2-oauth-badge">
                <ShieldCheck size={12} />
                <span>OAuth 已授权</span>
              </span>
            </div>
          ) : loading ? (
            <div className="bp2-feishu-qr-loading">
              <Loader2 size={24} className="bp2-spin" />
              <span>正在生成飞书授权二维码…</span>
            </div>
          ) : !hasValidQr ? (
            <form className="bp2-feishu-qr-form" onSubmit={(e) => void handleSaveAndGenerate(e)}>
              <div className="bp2-feishu-qr-hint">
                请先填写飞书开放平台自建应用的 <strong>App ID</strong> 与 <strong>App Secret</strong>
                ，保存后将立即生成可扫码的 OAuth 授权二维码。
              </div>

              <div className="bp2-field">
                <label className="bp2-field-label" htmlFor="bp2-feishu-qr-appid">
                  App ID
                </label>
                <input
                  id="bp2-feishu-qr-appid"
                  type="text"
                  className="bp2-input bp2-mono"
                  value={appId}
                  placeholder="cli_xxxxxxxxxxxxxxxx"
                  autoComplete="off"
                  onChange={(e) => setAppId(e.target.value)}
                />
              </div>

              <div className="bp2-field">
                <label className="bp2-field-label" htmlFor="bp2-feishu-qr-secret">
                  App Secret
                  {activeConnector?.hasCredentials && (
                    <span style={{ marginLeft: 6, color: 'var(--muted)', fontWeight: 400 }}>
                      （已保存，留空表示不修改）
                    </span>
                  )}
                </label>
                <div className="bp2-secret-wrap">
                  <input
                    id="bp2-feishu-qr-secret"
                    type={secretVisible ? 'text' : 'password'}
                    className="bp2-input bp2-mono"
                    value={appSecret}
                    placeholder={activeConnector?.hasCredentials ? '••••••••' : '输入飞书应用 App Secret'}
                    autoComplete="off"
                    onChange={(e) => setAppSecret(e.target.value)}
                  />
                  <button
                    type="button"
                    className="bp2-secret-toggle"
                    onClick={() => setSecretVisible((v) => !v)}
                  >
                    {secretVisible ? '隐藏' : '显示'}
                  </button>
                </div>
              </div>

              {oauthData?.redirectUri && (
                <div className="bp2-field">
                  <label className="bp2-field-label" htmlFor="bp2-feishu-qr-redirect-init">
                    重定向 URL（请配置到飞书应用「安全设置」）
                  </label>
                  <div className="bp2-feishu-qr-copy-row">
                    <input
                      id="bp2-feishu-qr-redirect-init"
                      type="text"
                      readOnly
                      className="bp2-input bp2-mono"
                      value={oauthData.redirectUri}
                    />
                    <button
                      type="button"
                      className="bp2-btn bp2-btn-sm"
                      onClick={() => void handleCopyRedirect()}
                    >
                      {copied ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copied ? '已复制' : '复制'}</span>
                    </button>
                  </div>
                </div>
              )}

              {error && (
                <div className="bp2-conn-test-feedback is-danger">
                  <AlertCircle size={14} />
                  <span>{error}</span>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                <button type="button" className="bp2-btn bp2-btn-ghost" onClick={onClose}>
                  取消
                </button>
                <button type="submit" className="bp2-btn bp2-btn-primary" disabled={savingCreds}>
                  {savingCreds ? <Loader2 size={13} className="bp2-spin" /> : <QrCode size={13} />}
                  <span>{savingCreds ? '保存中…' : '保存并生成二维码'}</span>
                </button>
              </div>
            </form>
          ) : (
            <>
              {isLocalRedirectUri && (
                <div className="bp2-feishu-qr-local-notice" role="status">
                  <AlertCircle size={15} className="bp2-feishu-qr-local-notice-icon" />
                  <span>
                    当前回调地址为本机 127.0.0.1，手机扫码确认后无法直接回调到电脑本机；建议直接点击下方「在浏览器打开授权」在电脑端扫码完成绑定，或在配置公网回调地址后使用手机扫码。
                  </span>
                </div>
              )}

              <div className="bp2-feishu-qr-stage">
                <div className="bp2-feishu-qr-box" aria-label="飞书 OAuth 授权二维码">
                  {qrDataUrl ? (
                    <img
                      className="bp2-feishu-qr-svg"
                      src={qrDataUrl}
                      width={240}
                      height={240}
                      alt="使用手机飞书扫描此二维码完成授权"
                    />
                  ) : qrRenderError ? (
                    <div className="bp2-feishu-qr-fallback">二维码生成失败，请点击下方在浏览器打开授权</div>
                  ) : (
                    <Loader2 size={22} className="bp2-spin" />
                  )}
                </div>

                <div className="bp2-feishu-qr-caption">
                  <Loader2 size={12} className="bp2-spin" />
                  <span>
                    {isLocalRedirectUri
                      ? '推荐点击下方按钮在电脑浏览器中打开并扫码授权，授权后将自动完成绑定'
                      : '请使用手机飞书扫一扫，授权后将自动完成绑定'}
                  </span>
                </div>

                <div className={`bp2-feishu-qr-actions${isLocalRedirectUri ? ' is-local-primary' : ''}`}>
                  <button
                    type="button"
                    className={`bp2-btn bp2-btn-primary${isLocalRedirectUri ? ' bp2-feishu-qr-primary-cta' : ''}`}
                    onClick={handleOpenInBrowser}
                  >
                    <ExternalLink size={14} />
                    <span>在浏览器打开授权</span>
                  </button>
                  <button
                    type="button"
                    className="bp2-btn"
                    onClick={() => {
                      if (activeConnector?.id) void fetchOAuthUrl(activeConnector.id)
                    }}
                    disabled={loading}
                  >
                    <RefreshCw size={13} className={loading ? 'bp2-spin' : ''} />
                    <span>刷新二维码</span>
                  </button>
                </div>
              </div>

              {oauthData?.redirectUri && (
                <div className="bp2-field">
                  <label className="bp2-field-label" htmlFor="bp2-feishu-qr-redirect">
                    重定向 URL（Redirect URI）
                  </label>
                  <div className="bp2-feishu-qr-copy-row">
                    <input
                      id="bp2-feishu-qr-redirect"
                      type="text"
                      readOnly
                      className="bp2-input bp2-mono"
                      value={oauthData.redirectUri}
                    />
                    <button
                      type="button"
                      className="bp2-btn bp2-btn-sm"
                      onClick={() => void handleCopyRedirect()}
                    >
                      {copied ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copied ? '已复制' : '复制'}</span>
                    </button>
                  </div>
                </div>
              )}

              {error && (
                <div className="bp2-conn-test-feedback is-danger">
                  <AlertCircle size={14} />
                  <span>{error}</span>
                </div>
              )}
            </>
          )}
        </div>

        {(boundConnector || hasValidQr) && (
          <div className="bp2-modal-footer">
            <span className="bp2-feishu-qr-foot-note">
              {boundConnector ? '连接器状态已同步刷新' : '每 2 秒自动检测授权状态'}
            </span>
            <button type="button" className="bp2-btn bp2-btn-primary" onClick={onClose}>
              {boundConnector ? '完成' : '关闭'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

export default FeishuQrModal
