import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Circle,
  GitBranch,
  Loader2,
  MessageSquare,
  Plug,
  QrCode,
  RefreshCw,
  Send,
  Settings,
  ShieldCheck,
  Unplug,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react'
import { FeishuQrModal } from './FeishuQrModal'
import { listBotGroupsApi } from './botP1Api'
import type { BotGroup } from './botP1Types'
import {
  deleteBotConnectorApi,
  listBotConnectorsApi,
  reconnectFeishuWsApi,
  testBotConnectorApi,
  upsertBotConnectorApi,
} from './botP2Api'
import type {
  BotConnector,
  ConnectorAuthMode,
  ConnectorProviderId,
  ConnectorTestResult,
  FeishuWsStatus,
} from './botP2Types'
import './botP2.css'

export interface ConnectorManagerPanelProps {
  className?: string
  onChanged?: (connectors: BotConnector[]) => void
}

interface ProviderMeta {
  id: ConnectorProviderId
  name: string
  capabilities: string[]
  workspacePlaceholder: string
  tokenLabel: string
  secretLabel: string
}

const BUILTIN_PROVIDERS: ProviderMeta[] = [
  {
    id: 'github',
    name: 'GitHub',
    capabilities: ['事件入站', 'PR/Issue 联动', '远程审批'],
    workspacePlaceholder: '例如：org/ai-comic-drama',
    tokenLabel: 'Personal Access Token',
    secretLabel: 'Webhook Secret',
  },
  {
    id: 'feishu',
    name: '飞书（Feishu）',
    capabilities: ['事件入站', '消息通知', '远程审批'],
    workspacePlaceholder: '例如：漫剧创作群 / tenant_key',
    tokenLabel: 'Bot Webhook / Access Token',
    secretLabel: 'App Secret / Signing Secret',
  },
  {
    id: 'slack',
    name: 'Slack',
    capabilities: ['事件入站', '消息通知', '远程审批'],
    workspacePlaceholder: '例如：#comic-drama-ops',
    tokenLabel: 'Bot User OAuth Token',
    secretLabel: 'Signing Secret',
  },
]

function renderProviderIcon(provider: ConnectorProviderId) {
  switch (provider) {
    case 'github':
      return <GitBranch size={16} />
    case 'feishu':
      return <Send size={16} />
    case 'slack':
      return <MessageSquare size={16} />
    default:
      return <Plug size={16} />
  }
}

function resolveStatus(conn?: BotConnector): 'connected' | 'disconnected' | 'error' {
  if (!conn || !conn.enabled || conn.status === 'disabled' || conn.status === 'unconfigured') {
    return 'disconnected'
  }
  if (conn.status === 'error' || conn.lastTestOk === false) return 'error'
  if (conn.status === 'connected' || conn.status === 'configured' || conn.hasCredentials) return 'connected'
  return 'disconnected'
}

function getConnectorWorkspaceLabel(conn?: BotConnector): string {
  if (!conn) return ''
  const cfg = conn.config || {}
  return String(conn.workspace || conn.account || cfg.workspace || cfg.repo || '').trim()
}

function getFeishuWsStatus(conn?: BotConnector): FeishuWsStatus {
  const raw = conn?.wsStatus ?? conn?.config?.wsStatus
  if (raw === 'connected' || raw === 'connecting' || raw === 'disconnected' || raw === 'error') {
    return raw
  }
  return 'disconnected'
}

function getFeishuWsLastError(conn?: BotConnector): string {
  const raw = conn?.wsLastError ?? conn?.config?.wsLastError
  return typeof raw === 'string' ? raw.trim() : ''
}

function getFeishuWsReceivedCount(conn?: BotConnector): number {
  const raw = conn?.wsReceivedCount ?? conn?.config?.wsReceivedCount
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : 0
}

function getConnectorTargetGroupId(conn?: BotConnector): string {
  const raw = conn?.targetGroupId ?? conn?.config?.targetGroupId
  return typeof raw === 'string' ? raw.trim() : ''
}

interface SecretInputProps {
  id: string
  label: string
  value: string
  placeholder: string
  hasSaved?: boolean
  onChange: (val: string) => void
}

const SecretInput: React.FC<SecretInputProps> = ({ id, label, value, placeholder, hasSaved, onChange }) => {
  const [visible, setVisible] = useState(false)
  return (
    <div className="bp2-field">
      <label className="bp2-field-label" htmlFor={id}>
        {label}
        {hasSaved && (
          <span style={{ marginLeft: 6, color: 'var(--muted)', fontWeight: 400 }}>
            （已保存，留空表示不修改）
          </span>
        )}
      </label>
      <div className="bp2-secret-wrap">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          className="bp2-input bp2-mono"
          value={value}
          placeholder={hasSaved ? '••••••••' : placeholder}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          className="bp2-secret-toggle"
          onClick={() => setVisible((v) => !v)}
        >
          {visible ? '隐藏' : '显示'}
        </button>
      </div>
    </div>
  )
}

interface ConnectorConfigModalProps {
  meta: ProviderMeta
  existing?: BotConnector
  botGroups: BotGroup[]
  onClose: () => void
  onSaved: (conn: BotConnector) => void
  onTested?: (connId: string, result: ConnectorTestResult) => void
  onOpenFeishuQr?: (conn?: BotConnector) => void
}

const ConnectorConfigModal: React.FC<ConnectorConfigModalProps> = ({
  meta,
  existing,
  botGroups,
  onClose,
  onSaved,
  onTested,
  onOpenFeishuQr,
}) => {
  const initialAuthMode: ConnectorAuthMode = existing?.authMode || 'token'
  const initialName = existing?.name || meta.name
  const initialWorkspace = getConnectorWorkspaceLabel(existing)
  const initialWebhookUrl = String(existing?.config?.webhookUrl || '')
  const initialTargetGroupId = getConnectorTargetGroupId(existing)
  const initialClientId = String(
    existing?.config?.appId || existing?.config?.oauthClientId || existing?.config?.clientId || '',
  )
  const initialRedirectUri = String(existing?.config?.oauthRedirectUri || existing?.config?.redirectUri || '')

  const [persistedId, setPersistedId] = useState<string | undefined>(existing?.id)
  const [authMode, setAuthMode] = useState<ConnectorAuthMode>(initialAuthMode)
  const [name, setName] = useState(initialName)
  const [workspace, setWorkspace] = useState(initialWorkspace)
  const [webhookUrl, setWebhookUrl] = useState(initialWebhookUrl)
  const [targetGroupId, setTargetGroupId] = useState(initialTargetGroupId)
  const [token, setToken] = useState('')
  const [secret, setSecret] = useState('')
  const [clientId, setClientId] = useState(initialClientId)
  const [clientSecret, setClientSecret] = useState('')
  const [redirectUri, setRedirectUri] = useState(initialRedirectUri)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testFeedback, setTestFeedback] = useState<ConnectorTestResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  const hasUnsavedChanges = useMemo(() => {
    return (
      authMode !== initialAuthMode ||
      name !== initialName ||
      workspace !== initialWorkspace ||
      (meta.id === 'feishu' && webhookUrl !== initialWebhookUrl) ||
      (meta.id === 'feishu' && targetGroupId !== initialTargetGroupId) ||
      clientId !== initialClientId ||
      redirectUri !== initialRedirectUri ||
      token.trim().length > 0 ||
      secret.trim().length > 0 ||
      clientSecret.trim().length > 0
    )
  }, [
    authMode,
    initialAuthMode,
    name,
    initialName,
    workspace,
    initialWorkspace,
    meta.id,
    webhookUrl,
    initialWebhookUrl,
    targetGroupId,
    initialTargetGroupId,
    clientId,
    initialClientId,
    redirectUri,
    initialRedirectUri,
    token,
    secret,
    clientSecret,
  ])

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

  const buildPayload = () => {
    const credentials: Record<string, string> = {}
    if (authMode === 'token') {
      if (token.trim()) credentials.token = token.trim()
      if (secret.trim()) credentials.webhookSecret = secret.trim()
    } else {
      if (clientSecret.trim()) {
        credentials.clientSecret = clientSecret.trim()
        if (meta.id === 'feishu') credentials.appSecret = clientSecret.trim()
      }
      if (secret.trim()) credentials.signingSecret = secret.trim()
    }
    const normalizedTargetGroupId = targetGroupId.trim() || null
    const baseConfig: Record<string, unknown> = {
      ...(existing?.config || {}),
      workspace: workspace.trim(),
      ...(meta.id === 'github' && workspace.trim() ? { repo: workspace.trim() } : {}),
      ...(meta.id === 'feishu'
        ? { webhookUrl: webhookUrl.trim(), targetGroupId: normalizedTargetGroupId }
        : {}),
    }
    if (authMode === 'oauth') {
      baseConfig.oauthClientId = clientId.trim()
      if (meta.id === 'feishu') baseConfig.appId = clientId.trim()
      baseConfig.oauthRedirectUri = redirectUri.trim()
    }
    return {
      id: persistedId,
      provider: meta.id,
      name: name.trim() || meta.name,
      authMode,
      enabled: true,
      ...(meta.id === 'feishu' ? { targetGroupId: normalizedTargetGroupId } : {}),
      config: baseConfig,
      credentials: Object.keys(credentials).length > 0 ? credentials : undefined,
    }
  }

  const handleSave = async () => {
    setSaving(true)
    setError(null)
    try {
      const saved = await upsertBotConnectorApi(buildPayload())
      setPersistedId(saved.id)
      onSaved(saved)
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存连接器配置失败')
    } finally {
      setSaving(false)
    }
  }

  const handlePreTest = async () => {
    setTesting(true)
    setError(null)
    setTestFeedback(null)
    try {
      let targetId = persistedId
      if (!targetId || hasUnsavedChanges) {
        const saved = await upsertBotConnectorApi(buildPayload())
        targetId = saved.id
        setPersistedId(saved.id)
      }
      const res = await testBotConnectorApi(targetId)
      setTestFeedback(res)
      onTested?.(targetId, res)
    } catch (err) {
      setTestFeedback({
        ok: false,
        error: err instanceof Error ? err.message : '连通性预检失败',
      })
    } finally {
      setTesting(false)
    }
  }

  return (
    <div
      className="bp2-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`配置 ${meta.name} 连接器`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="bp2-modal">
        <div className="bp2-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="bp2-conn-icon">{renderProviderIcon(meta.id)}</span>
            <strong style={{ fontSize: 14.5 }}>配置 {meta.name}</strong>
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

        <div className="bp2-modal-body">
          <div className="bp2-seg" role="tablist" aria-label="认证模式" style={{ width: 'fit-content' }}>
            <button
              type="button"
              role="tab"
              aria-selected={authMode === 'token'}
              className={`bp2-seg-btn ${authMode === 'token' ? 'is-active' : ''}`}
              onClick={() => setAuthMode('token')}
            >
              Token / Webhook 密钥
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={authMode === 'oauth'}
              className={`bp2-seg-btn ${authMode === 'oauth' ? 'is-active' : ''}`}
              onClick={() => setAuthMode('oauth')}
            >
              OAuth 应用配置
            </button>
          </div>

          <div className="bp2-field">
            <label className="bp2-field-label" htmlFor="bp2-conn-name">
              连接名称
            </label>
            <input
              id="bp2-conn-name"
              type="text"
              className="bp2-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="bp2-field">
            <label className="bp2-field-label" htmlFor="bp2-conn-ws">
              工作区 / 仓库摘要
            </label>
            <input
              id="bp2-conn-ws"
              type="text"
              className="bp2-input"
              value={workspace}
              placeholder={meta.workspacePlaceholder}
              onChange={(e) => setWorkspace(e.target.value)}
            />
          </div>

          {meta.id === 'feishu' && (
            <>
              <div className="bp2-field">
                <label className="bp2-field-label" htmlFor="bp2-conn-feishu-webhook">
                  机器人 Webhook URL
                </label>
                <input
                  id="bp2-conn-feishu-webhook"
                  type="url"
                  className="bp2-input bp2-mono"
                  value={webhookUrl}
                  placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                  onChange={(e) => setWebhookUrl(e.target.value)}
                />
              </div>
              <div className="bp2-field">
                <label className="bp2-field-label" htmlFor="bp2-conn-feishu-group">
                  绑定目标 Bots 群聊（targetGroupId）
                </label>
                <select
                  id="bp2-conn-feishu-group"
                  className="bp2-input"
                  value={targetGroupId}
                  onChange={(e) => setTargetGroupId(e.target.value)}
                >
                  <option value="">默认路由到首个活跃群聊</option>
                  {botGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                  {targetGroupId && !botGroups.some((g) => g.id === targetGroupId) && (
                    <option value={targetGroupId}>{targetGroupId}（当前绑定）</option>
                  )}
                </select>
              </div>
            </>
          )}

          {authMode === 'token' ? (
            <>
              <SecretInput
                id="bp2-conn-token"
                label={meta.tokenLabel}
                value={token}
                placeholder="输入访问令牌"
                hasSaved={Boolean(existing?.hasCredentials)}
                onChange={setToken}
              />
              <SecretInput
                id="bp2-conn-secret"
                label={meta.secretLabel}
                value={secret}
                placeholder="输入签名校验密钥（可选）"
                hasSaved={Boolean(existing?.credentialsMasked?.webhookSecret || existing?.credentialsMasked?.signingSecret)}
                onChange={setSecret}
              />
            </>
          ) : (
            <>
              <div className="bp2-field">
                <label className="bp2-field-label" htmlFor="bp2-conn-cid">
                  Client ID / App ID
                </label>
                <input
                  id="bp2-conn-cid"
                  type="text"
                  className="bp2-input bp2-mono"
                  value={clientId}
                  placeholder="输入 OAuth Client ID"
                  onChange={(e) => setClientId(e.target.value)}
                />
              </div>
              <SecretInput
                id="bp2-conn-csecret"
                label="Client Secret / App Secret"
                value={clientSecret}
                placeholder="输入 OAuth Client Secret"
                hasSaved={Boolean(existing?.credentialsMasked?.clientSecret || existing?.hasCredentials)}
                onChange={setClientSecret}
              />
              <div className="bp2-field">
                <label className="bp2-field-label" htmlFor="bp2-conn-redirect">
                  回调地址（Redirect URI）
                </label>
                <input
                  id="bp2-conn-redirect"
                  type="url"
                  className="bp2-input bp2-mono"
                  value={redirectUri}
                  placeholder="https://localhost/api/bots/connectors/oauth/callback"
                  onChange={(e) => setRedirectUri(e.target.value)}
                />
              </div>
            </>
          )}

          {error && <div className="bp2-conn-test-feedback is-danger">{error}</div>}
          {testFeedback && (
            <div className={`bp2-conn-test-feedback ${testFeedback.ok ? 'is-ok' : 'is-danger'}`}>
              {testFeedback.ok ? (
                <>
                  <Check size={14} />
                  <span>
                    连通正常
                    {testFeedback.latencyMs != null && (
                      <span className="bp2-mono"> ({testFeedback.latencyMs}ms)</span>
                    )}
                    {testFeedback.account && (
                      <span className="bp2-mono"> · {testFeedback.account}</span>
                    )}
                    {!testFeedback.account && typeof testFeedback.detail?.mode === 'string' && (
                      <span className="bp2-mono"> · {testFeedback.detail.mode}</span>
                    )}
                    {testFeedback.message && <span> · {testFeedback.message}</span>}
                  </span>
                </>
              ) : (
                <>
                  <AlertCircle size={14} />
                  <span>
                    {testFeedback.error || '鉴权失败'}
                    {testFeedback.latencyMs != null && (
                      <span className="bp2-mono"> ({testFeedback.latencyMs}ms)</span>
                    )}
                  </span>
                </>
              )}
            </div>
          )}
        </div>

        <div className="bp2-modal-footer">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="bp2-btn"
              onClick={() => void handlePreTest()}
              disabled={testing || saving}
            >
              {testing ? <Loader2 size={13} className="bp2-spin" /> : <RefreshCw size={13} />}
              <span>{testing ? '测试中…' : '测试连通'}</span>
            </button>
            {meta.id === 'feishu' && onOpenFeishuQr && (
              <button
                type="button"
                className="bp2-btn"
                disabled={saving || testing}
                onClick={async () => {
                  if (hasUnsavedChanges) {
                    setSaving(true)
                    setError(null)
                    try {
                      const saved = await upsertBotConnectorApi(buildPayload())
                      setPersistedId(saved.id)
                      onOpenFeishuQr(saved)
                    } catch (err) {
                      setError(err instanceof Error ? err.message : '保存连接器配置失败')
                    } finally {
                      setSaving(false)
                    }
                  } else {
                    onOpenFeishuQr(existing)
                  }
                }}
              >
                <QrCode size={13} />
                <span>飞书扫码连接</span>
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="bp2-btn bp2-btn-ghost" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="bp2-btn bp2-btn-primary"
              onClick={() => void handleSave()}
              disabled={saving}
            >
              {saving ? '保存中…' : '保存配置'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

export const ConnectorManagerPanel: React.FC<ConnectorManagerPanelProps> = ({
  className = '',
  onChanged,
}) => {
  const [connectors, setConnectors] = useState<BotConnector[]>([])
  const [botGroups, setBotGroups] = useState<BotGroup[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editingMeta, setEditingMeta] = useState<{ meta: ProviderMeta; existing?: BotConnector } | null>(null)
  const [feishuQrModal, setFeishuQrModal] = useState<{ open: boolean; connector?: BotConnector }>({ open: false })
  const [testingIds, setTestingIds] = useState<Record<string, boolean>>({})
  const [reconnectingIds, setReconnectingIds] = useState<Record<string, boolean>>({})
  const [wsFeedbacks, setWsFeedbacks] = useState<Record<string, { ok: boolean; text: string }>>({})
  const [testResults, setTestResults] = useState<Record<string, ConnectorTestResult>>({})
  const [confirmDisconnectId, setConfirmDisconnectId] = useState<string | null>(null)

  const loadConnectors = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [list, groups] = await Promise.all([
        listBotConnectorsApi(),
        listBotGroupsApi().catch(() => [] as BotGroup[]),
      ])
      setConnectors(list)
      setBotGroups(groups)
      onChanged?.(list)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载连接器列表失败')
    } finally {
      setLoading(false)
    }
  }, [onChanged])

  useEffect(() => {
    void loadConnectors()
  }, [loadConnectors])

  const groupNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const g of botGroups) {
      map.set(g.id, g.name)
    }
    return map
  }, [botGroups])

  const cards = useMemo(() => {
    const byProvider = new Map<string, BotConnector>()
    for (const conn of connectors) {
      byProvider.set(conn.provider, conn)
    }
    return BUILTIN_PROVIDERS.map((meta) => ({
      meta,
      connector: byProvider.get(meta.id),
    }))
  }, [connectors])

  const handleTest = async (conn: BotConnector) => {
    setTestingIds((prev) => ({ ...prev, [conn.id]: true }))
    try {
      const result = await testBotConnectorApi(conn.id)
      setTestResults((prev) => ({ ...prev, [conn.id]: result }))
      await loadConnectors()
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [conn.id]: { ok: false, error: err instanceof Error ? err.message : '测试失败' },
      }))
    } finally {
      setTestingIds((prev) => ({ ...prev, [conn.id]: false }))
    }
  }

  const handleReconnectWs = async (conn: BotConnector) => {
    if (reconnectingIds[conn.id]) return
    setReconnectingIds((prev) => ({ ...prev, [conn.id]: true }))
    try {
      const result = await reconnectFeishuWsApi(conn.id)
      setWsFeedbacks((prev) => ({
        ...prev,
        [conn.id]: {
          ok: true,
          text: result.message || '已触发飞书长连接重连',
        },
      }))
      await loadConnectors()
    } catch (err) {
      setWsFeedbacks((prev) => ({
        ...prev,
        [conn.id]: {
          ok: false,
          text: err instanceof Error ? err.message : '重连飞书长连接失败',
        },
      }))
    } finally {
      setReconnectingIds((prev) => ({ ...prev, [conn.id]: false }))
    }
  }

  const handleDisconnect = async (conn: BotConnector) => {
    try {
      await deleteBotConnectorApi(conn.id)
      setConfirmDisconnectId(null)
      setTestResults((prev) => {
        const next = { ...prev }
        delete next[conn.id]
        return next
      })
      await loadConnectors()
    } catch (err) {
      setError(err instanceof Error ? err.message : '断开连接失败')
    }
  }

  return (
    <section className={`bp2-conn-panel ${className}`.trim()} aria-label="外部连接器管理">
      <div className="bp2-conn-header">
        <div>
          <strong style={{ fontSize: 16 }}>外部连接器（Connectors）</strong>
          <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--muted)' }}>
            接入 GitHub / 飞书 / Slack，驱动事件入站与远程审批
          </span>
        </div>
        <button
          type="button"
          className="bp2-btn bp2-btn-sm"
          onClick={() => void loadConnectors()}
          disabled={loading}
        >
          <RefreshCw size={12} className={loading ? 'bp2-spin' : ''} />
          <span>刷新</span>
        </button>
      </div>

      {error && <div className="bp2-conn-test-feedback is-danger">{error}</div>}

      <div className="bp2-conn-grid">
        {cards.map(({ meta, connector }) => {
          const status = resolveStatus(connector)
          const isTesting = connector ? Boolean(testingIds[connector.id]) : false
          const isReconnecting = connector ? Boolean(reconnectingIds[connector.id]) : false
          const feedback = connector ? testResults[connector.id] : undefined
          const wsFeedback = connector ? wsFeedbacks[connector.id] : undefined
          const isConfirming = connector ? confirmDisconnectId === connector.id : false
          const wsStatus = meta.id === 'feishu' ? getFeishuWsStatus(connector) : 'disconnected'
          const wsLastError = meta.id === 'feishu' ? getFeishuWsLastError(connector) : ''
          const wsReceivedCount = meta.id === 'feishu' ? getFeishuWsReceivedCount(connector) : 0
          const boundGroupId = meta.id === 'feishu' ? getConnectorTargetGroupId(connector) : ''
          const boundGroupLabel = boundGroupId
            ? groupNameById.get(boundGroupId) || boundGroupId
            : '默认（首个活跃群聊）'

          return (
            <article
              key={meta.id}
              className={`bp2-conn-card ${
                status === 'connected' ? 'is-connected' : status === 'error' ? 'is-error' : ''
              }`}
            >
              <div className="bp2-conn-head">
                <div className="bp2-conn-identity">
                  <span className="bp2-conn-icon">{renderProviderIcon(meta.id)}</span>
                  <span className="bp2-conn-name">{connector?.name || meta.name}</span>
                </div>
                {status === 'connected' && (
                  <span className="bp2-status-pill is-ok">
                    <CheckCircle2 size={12} />
                    <span>已连接</span>
                  </span>
                )}
                {status === 'disconnected' && (
                  <span className="bp2-status-pill is-muted">
                    <Circle size={12} />
                    <span>未连接</span>
                  </span>
                )}
                {status === 'error' && (
                  <span className="bp2-status-pill is-danger">
                    <AlertCircle size={12} />
                    <span>连接异常</span>
                  </span>
                )}
              </div>

              <div className="bp2-cap-list">
                {(connector?.capabilities?.length ? connector.capabilities : meta.capabilities).map((cap) => (
                  <span key={cap} className="bp2-cap-tag">
                    {cap}
                  </span>
                ))}
              </div>

              <div className="bp2-conn-workspace" title={getConnectorWorkspaceLabel(connector) || '未绑定'}>
                工作区：{getConnectorWorkspaceLabel(connector) || '未绑定'}
              </div>

              {meta.id === 'feishu' && connector?.oauthConnected && (
                <div className="bp2-feishu-oauth-row">
                  <span className="bp2-oauth-badge">
                    <ShieldCheck size={11} />
                    <span>OAuth 已授权</span>
                  </span>
                  <span
                    className="bp2-feishu-oauth-user bp2-mono"
                    title={connector.authorizedUserName || connector.authorizedOpenId || ''}
                  >
                    {connector.authorizedUserName || connector.authorizedOpenId || '已绑定飞书账号'}
                  </span>
                </div>
              )}

              {meta.id === 'feishu' && connector && (
                <div className="bp2-feishu-ws-box">
                  <div className="bp2-feishu-ws-row">
                    {wsStatus === 'connected' && (
                      <span className="bp2-status-pill is-ok">
                        <Wifi size={11} />
                        <span>长连接在线</span>
                      </span>
                    )}
                    {wsStatus === 'connecting' && (
                      <span className="bp2-status-pill is-accent">
                        <Loader2 size={11} className="bp2-spin" />
                        <span>连接中</span>
                      </span>
                    )}
                    {wsStatus === 'disconnected' && (
                      <span className="bp2-status-pill is-muted">
                        <WifiOff size={11} />
                        <span>未连接</span>
                      </span>
                    )}
                    {wsStatus === 'error' && (
                      <span className="bp2-status-pill is-danger" title={wsLastError || '长连接异常'}>
                        <AlertCircle size={11} />
                        <span>长连接异常</span>
                      </span>
                    )}
                    <span className="bp2-feishu-ws-count bp2-mono">已处理 {wsReceivedCount} 条</span>
                  </div>
                  <div className="bp2-feishu-ws-group" title={boundGroupLabel}>
                    目标群聊：{boundGroupLabel}
                  </div>
                  {wsStatus === 'error' && wsLastError && (
                    <div className="bp2-feishu-ws-error" title={wsLastError}>
                      <AlertCircle size={12} />
                      <span>{wsLastError}</span>
                    </div>
                  )}
                </div>
              )}

              {wsFeedback && (
                <div className={`bp2-conn-test-feedback ${wsFeedback.ok ? 'is-ok' : 'is-danger'}`}>
                  {wsFeedback.ok ? <Check size={13} /> : <AlertCircle size={13} />}
                  <span>{wsFeedback.text}</span>
                </div>
              )}

              {feedback && (
                <div className={`bp2-conn-test-feedback ${feedback.ok ? 'is-ok' : 'is-danger'}`}>
                  {feedback.ok ? (
                    <>
                      <Check size={13} />
                      <span>
                        连通正常
                        {feedback.latencyMs != null && (
                          <span className="bp2-mono"> ({feedback.latencyMs}ms)</span>
                        )}
                      </span>
                    </>
                  ) : (
                    <>
                      <AlertCircle size={13} />
                      <span>{feedback.error || '鉴权失败'}</span>
                    </>
                  )}
                </div>
              )}

              <div className="bp2-conn-footer">
                {status === 'disconnected' || !connector ? (
                  <>
                    <button
                      type="button"
                      className="bp2-btn bp2-btn-primary"
                      onClick={() => setEditingMeta({ meta, existing: connector })}
                    >
                      <Plug size={13} />
                      <span>配置连接</span>
                    </button>
                    {meta.id === 'feishu' && (
                      <button
                        type="button"
                        className="bp2-btn"
                        onClick={() => setFeishuQrModal({ open: true, connector })}
                      >
                        <QrCode size={13} />
                        <span>飞书扫码连接</span>
                      </button>
                    )}
                  </>
                ) : isConfirming ? (
                  <>
                    <span style={{ fontSize: 12, color: 'var(--danger)' }}>确认断开并清除凭据？</span>
                    <button
                      type="button"
                      className="bp2-btn bp2-btn-sm bp2-btn-danger"
                      onClick={() => void handleDisconnect(connector)}
                    >
                      确认断开
                    </button>
                    <button
                      type="button"
                      className="bp2-btn bp2-btn-sm bp2-btn-ghost"
                      onClick={() => setConfirmDisconnectId(null)}
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="bp2-btn bp2-btn-sm"
                      disabled={isTesting}
                      onClick={() => void handleTest(connector)}
                    >
                      {isTesting ? <Loader2 size={12} className="bp2-spin" /> : <RefreshCw size={12} />}
                      <span>{isTesting ? '测试中…' : '测试连通'}</span>
                    </button>
                    <button
                      type="button"
                      className="bp2-btn bp2-btn-sm bp2-btn-ghost"
                      onClick={() => setEditingMeta({ meta, existing: connector })}
                    >
                      <Settings size={12} />
                      <span>配置</span>
                    </button>
                    {meta.id === 'feishu' && (
                      <>
                        <button
                          type="button"
                          className="bp2-btn bp2-btn-sm"
                          disabled={isReconnecting}
                          onClick={() => void handleReconnectWs(connector)}
                        >
                          {isReconnecting ? <Loader2 size={12} className="bp2-spin" /> : <Wifi size={12} />}
                          <span>{isReconnecting ? '重连中…' : '重连长连接'}</span>
                        </button>
                        <button
                          type="button"
                          className="bp2-btn bp2-btn-sm"
                          onClick={() => setFeishuQrModal({ open: true, connector })}
                        >
                          <QrCode size={12} />
                          <span>飞书扫码连接</span>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="bp2-btn bp2-btn-sm bp2-btn-ghost"
                      style={{ marginLeft: 'auto', color: 'var(--danger)' }}
                      onClick={() => setConfirmDisconnectId(connector.id)}
                    >
                      <Unplug size={12} />
                      <span>断开</span>
                    </button>
                  </>
                )}
              </div>
            </article>
          )
        })}
      </div>

      {editingMeta && (
        <ConnectorConfigModal
          meta={editingMeta.meta}
          existing={editingMeta.existing}
          botGroups={botGroups}
          onClose={() => setEditingMeta(null)}
          onSaved={() => {
            setEditingMeta(null)
            void loadConnectors()
          }}
          onTested={(connId, result) => {
            setTestResults((prev) => ({ ...prev, [connId]: result }))
            void loadConnectors()
          }}
          onOpenFeishuQr={(savedConn) => {
            setEditingMeta(null)
            void loadConnectors()
            setFeishuQrModal({ open: true, connector: savedConn })
          }}
        />
      )}

      {feishuQrModal.open && (
        <FeishuQrModal
          connector={feishuQrModal.connector}
          onClose={() => setFeishuQrModal({ open: false })}
          onConnectorSaved={() => {
            void loadConnectors()
          }}
          onBound={() => {
            void loadConnectors()
          }}
        />
      )}
    </section>
  )
}

export default ConnectorManagerPanel
