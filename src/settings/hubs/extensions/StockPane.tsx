import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import type { StockProviderId } from '../../../stock/types'
import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import { STOCK_PROVIDERS } from '../../settingsStockMeta'
import { SecretInput, SettingRow, SettingsSectionCard, SettingToggle } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

export function StockPane({ wb }: Props) {
  const [providersOpen, setProvidersOpen] = useState(false)
  const ytdlp = wb.creative.ingest?.ytdlp
  const dtk = wb.creative.ingest?.dtk

  useEffect(() => {
    if (wb.highlightedId === 'row-stock-providers') {
      setProvidersOpen(true)
    }
  }, [wb.highlightedId])

  const enabledStockLabels = useMemo(() => {
    const out: string[] = []
    for (const p of STOCK_PROVIDERS) {
      const id = p.id as StockProviderId
      const cfg = wb.stock.providers[id]
      if (p.kind === 'link' || cfg?.enabled) out.push(p.label)
    }
    return out
  }, [wb.stock.providers])

  return (
    <SettingsSectionCard
      id="stock"
      dataPane="stock"
      dataAttrs={{ 'data-settings-stock': true }}
      title="素材库接入"
      subtitle="配置平台链接下载器（yt-dlp / DTK）与公开在线图库来源；Key 仅存本地设置库或环境变量。"
      action={
        <button
          type="button"
          className="st-btn st-btn--secondary"
          data-stock-test
          disabled={wb.stockTesting}
          onClick={() => {
            setProvidersOpen(true)
            void wb.testStock()
          }}
        >
          {wb.stockTesting ? '检测中…' : '检测图库可用性'}
        </button>
      }
      highlighted={wb.highlightedId === 'stock'}
    >
      {/* 平台链接下载（yt-dlp / DTK） */}
      <div data-settings-media-ingest>
        <div className="st-subband">
          <div className="st-subband-title">平台链接下载（素材页 → 链接下载）</div>
          <p className="st-subband-hint">
            配置 yt-dlp / DTK 后，可将抖音、B 站、TikTok 等链接直接落成项目视频素材。
          </p>
        </div>

        <SettingRow
          id="row-stock-ytdlp"
          highlighted={wb.highlightedId === 'row-stock-ytdlp'}
          title="启用 yt-dlp"
          subtitle="用于抖音 / B 站 / TikTok 链接；失败不会静默切换其他适配器。"
          control={
            <SettingToggle
              label="启用 yt-dlp"
              checked={Boolean(ytdlp?.enabled)}
              dataAttrs={{ 'data-creative-ytdlp-enabled': true }}
              onChange={(on) => {
                if (on && !String(ytdlp?.bin || '').trim()) {
                  wb.toast('先填写 yt-dlp 可执行文件路径，再启用')
                  return
                }
                wb.setIngest({ ytdlp: { enabled: on } })
              }}
            />
          }
        />

        <SettingRow
          title="yt-dlp 可执行文件"
          subtitle="未安装可执行文件时该适配器显示为不可用。"
          control={
            <input
              className="st-input st-control-w"
              data-creative-ytdlp-bin
              value={ytdlp?.bin || ''}
              placeholder="/opt/homebrew/bin/yt-dlp"
              onChange={(e) => wb.setIngest({ ytdlp: { bin: e.target.value } })}
            />
          }
        />

        <SettingRow
          title="读取浏览器 Cookies"
          subtitle="抖音 / TikTok 需要新鲜 cookies；仅本机读取，不上传不落盘。"
          control={
            <select
              className="st-select st-control-w"
              data-creative-ytdlp-cookies
              value={ytdlp?.cookiesFromBrowser || ''}
              onChange={(e) => wb.setIngest({ ytdlp: { cookiesFromBrowser: e.target.value } })}
            >
              <option value="">不读取</option>
              <option value="chrome">Chrome</option>
              <option value="safari">Safari</option>
              <option value="edge">Edge</option>
              <option value="firefox">Firefox</option>
            </select>
          }
        />

        <SettingRow
          title="Cookies 文件（可选）"
          subtitle="导出的 Netscape cookies.txt 路径；已选浏览器来源时以浏览器为准。"
          control={
            <input
              className="st-input st-control-w"
              data-creative-ytdlp-cookies-file
              value={ytdlp?.cookiesFile || ''}
              placeholder="/path/to/cookies.txt"
              onChange={(e) => wb.setIngest({ ytdlp: { cookiesFile: e.target.value } })}
            />
          }
        />

        <SettingRow
          id="row-stock-dtk"
          highlighted={wb.highlightedId === 'row-stock-dtk'}
          title="启用 DTK 独立解析服务"
          subtitle={
            wb.creativeFromEnv?.dtk
              ? '当前地址与 Key 由 .env 提供，运行时已生效。'
              : '自建独立下载服务（仅使用 parse_url 与 download_media）。'
          }
          control={
            <SettingToggle
              label="启用 DTK"
              checked={Boolean(dtk?.enabled)}
              dataAttrs={{ 'data-creative-dtk-enabled': true }}
              onChange={(on) => wb.setIngest({ dtk: { enabled: on } })}
            />
          }
        />

        <SettingRow
          title="DTK 服务地址"
          subtitle="例如 http://127.0.0.1:8000。"
          control={
            <input
              className="st-input st-control-w"
              data-creative-dtk-url
              value={dtk?.baseUrl || ''}
              placeholder="http://127.0.0.1:8000"
              onChange={(e) => wb.setIngest({ dtk: { baseUrl: e.target.value } })}
            />
          }
        />

        <SettingRow
          title="DTK API Key"
          subtitle="仅存本地设置库，不写入聊天消息与日志。"
          control={
            <SecretInput
              className="st-control-w"
              data-creative-dtk-key
              value={dtk?.apiKey || ''}
              placeholder={(dtk as { hasApiKey?: boolean })?.hasApiKey ? '已保存（留空保持不变）' : '可留空'}
              onCopied={() => wb.toast('已复制 DTK API Key')}
              onChange={(e) => wb.setIngest({ dtk: { apiKey: e.target.value } })}
            />
          }
        />

        <SettingRow
          title="链接下载适配器状态"
          subtitle={wb.adapterError || '检测仅读取本地配置，不发起实际下载。'}
          control={
            <div className="st-inline-actions" data-creative-adapters>
              {(wb.adapters || []).map((a) => (
                <span
                  key={a.id}
                  className={`st-status-chip ${a.ok ? 'ok' : 'warn'}`}
                  title={a.reason || '可用'}
                >
                  {a.label}
                  {a.ok ? '' : ' · 不可用'}
                </span>
              ))}
              <button
                type="button"
                className="st-btn st-btn--compact st-btn--secondary"
                onClick={() => void wb.refreshAdapters()}
                data-creative-test-adapters
              >
                检测可用性
              </button>
            </div>
          }
        />
      </div>

      {/* 在线图库：默认折叠收起，展示计数徽标 + 按需展开 */}
      <SettingRow
        id="row-stock-providers"
        highlighted={wb.highlightedId === 'row-stock-providers'}
        className={providersOpen ? 'st-collapse-summary-row is-open' : 'st-collapse-summary-row'}
        title={
          <span className="st-row-title-inline">
            <span>公开在线图库</span>
            <span className="st-count-badge" data-stock-providers-count>
              {STOCK_PROVIDERS.length}
            </span>
          </span>
        }
        subtitle={
          enabledStockLabels.length > 0
            ? `已启用 ${enabledStockLabels.length} / ${STOCK_PROVIDERS.length}（${enabledStockLabels.slice(0, 3).join('、')}${enabledStockLabels.length > 3 ? ' 等' : ''}）；默认收起，点击展开配置开关与 API Key。`
            : `共 ${STOCK_PROVIDERS.length} 个图库来源（Pexels、Pixabay、Unsplash 等）；默认收起，点击展开配置。`
        }
        control={
          <button
            type="button"
            className="st-btn st-btn--compact st-btn--secondary"
            data-stock-providers-toggle
            aria-expanded={providersOpen}
            onClick={() => setProvidersOpen((v) => !v)}
          >
            {providersOpen ? (
              <>
                <ChevronUp size={13} aria-hidden />
                <span>收起</span>
              </>
            ) : (
              <>
                <ChevronDown size={13} aria-hidden />
                <span>展开查看</span>
              </>
            )}
          </button>
        }
      />

      {providersOpen ? (
        <div className="st-card-pad st-collapse-body">
          <div className="st-collapse-viewport">
            <div className="st-stock-list">
              {STOCK_PROVIDERS.map((p) => {
                const id = p.id as StockProviderId
                const cfg = wb.stock.providers[id] || { enabled: false, baseUrl: '', hasApiKey: false }
                const status = wb.stockStatus[id]
                return (
                  <div
                    key={p.id}
                    className="st-stock-card"
                    data-stock-provider-card={p.id}
                    data-stock-kind={p.kind}
                  >
                    <div className="st-stock-card-head">
                      <div className="st-stock-card-title">
                        <b>{p.label}</b>
                        <span className="st-hint">{p.hint}</span>
                      </div>
                      <div className="st-stock-card-right">
                        {p.kind === 'link' ? (
                          <span className="st-status-chip ok">固定开启（仅外链）</span>
                        ) : (
                          <SettingToggle
                            label={`启用 ${p.label}`}
                            checked={Boolean(cfg.enabled)}
                            dataAttrs={{ 'data-stock-enabled': p.id }}
                            onChange={(on) => wb.patchStock(id, { enabled: on })}
                          />
                        )}
                      </div>
                    </div>

                    <div className="st-stock-fields">
                      {p.kind === 'api' ? (
                        <label className="st-field">
                          <span>API Key</span>
                          <SecretInput
                            data-stock-key={p.id}
                            value={cfg.apiKey ?? ''}
                            placeholder={
                              cfg.hasApiKey
                                ? '已保存（留空保持不变）'
                                : p.requiresKey
                                  ? `可留空沿用 ${p.envKey}`
                                  : `可选；留空沿用 ${p.envKey}`
                            }
                            onCopied={() => wb.toast(`已复制 ${p.label} API Key`)}
                            onChange={(e) => wb.patchStock(id, { apiKey: e.target.value, hasApiKey: false })}
                          />
                        </label>
                      ) : (
                        <div className="st-field">
                          <span>API Key</span>
                          <span className="st-hint">无需 Key</span>
                        </div>
                      )}

                      <label className="st-field">
                        <span>Base URL</span>
                        <input
                          className="st-input"
                          data-stock-base={p.id}
                          value={cfg.baseUrl || ''}
                          placeholder={p.baseUrl}
                          onChange={(e) => wb.patchStock(id, { baseUrl: e.target.value })}
                        />
                      </label>
                    </div>

                    <div className="st-status-row">
                      {cfg.hasApiKey ? <span className="st-status-chip ok">已保存 Key</span> : null}
                      {cfg.keyFromEnv ? <span className="st-status-chip ok">来自环境变量</span> : null}
                      {p.kind === 'html' ? <span className="st-status-chip">页面解析</span> : null}
                      {p.kind === 'link' ? <span className="st-status-chip">仅外链</span> : null}
                      {status ? (
                        <span className={`st-status-chip ${status.ok ? 'ok' : 'warn'}`} title={status.reason || '可用'}>
                          {status.ok ? '可用' : `不可用：${status.reason || '未配置'}`}
                        </span>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      ) : null}
    </SettingsSectionCard>
  )
}
