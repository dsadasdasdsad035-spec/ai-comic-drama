/**
 * 应用服务端实现：静态媒体分发 + 全部 /api/* 接口。
 *
 * 为什么从 vite.config.ts 搬出来：
 * 1. 生产环境不该跑 vite dev（Dockerfile 里欠了很久的债）；
 * 2. 桌面端需要一个可 fork 的普通 Node 进程；
 * 3. 开发模式仍复用同一份实现，避免两份路由各自漂移。
 *
 * 编译方式见 package.json 的 build:server（esbuild 打包成 server-build/app.mjs），
 * 因为本模块 import 了 src/ 下的 TS 模块（vite 别名、无扩展名），
 * 直接交给 node 的类型剥离跑不通，必须先打包。
 */

import type { DialogueDelivery } from '../src/types'
import { normalizeAgentLimits, type AgentLimitSettings } from '../src/agent/agentLimits'
import { normalizeAgentHostMode, type AgentHostMode } from '../src/agent/agentHostMode'
import {
  entryOf,
  mergeCustomVoices,
  miniMaxVoicesFromResponse,
  normalizeCustomVoices,
  voiceCapabilitiesForKind,
  type CustomVoice,
} from '../src/voiceCatalog'
import { toolThinkingMode } from '../src/agent/toolCapabilities'
import { validateContract as validateSkillContract } from '../src/skills/contracts'
import fs from 'node:fs'
import {
  cancelHotspotQrLogin,
  deleteHotspotCookie,
  hotspotStatus,
  pollHotspotQrLogin,
  proxyHotspotCover,
  runDtkHotspotSearch,
  runHotspotSearch,
  startHotspotQrLogin,
} from './hotspot.mjs'
import {
  normalizeImageQuality,
  parseImageResolutionInput,
  resolveImageRequestSpec,
} from './image-resolution.mjs'
import {
  applyGridSlicesToProject,
  buildStoryboardGridPrompt,
  detectAndSliceGridImage,
  normalizeGridAspect,
  normalizeGridLayout,
  resliceGridImage,
} from './storyboard-grid.mjs'
import {
  buildGridPanelRefinePrompt,
  compositePanelIntoGridImage,
  syncRefinedPanelToShot,
  validateGridPanelRefineInput,
} from './storyboard-grid-refine.mjs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { execFile, spawn } from 'node:child_process'
import { mediaPath, mediaPathFromUrl, resolveMediaRoot, resolveStaticRoot } from './paths.mjs'
import { routeIdForProvider } from './studio-profile.mjs'
import { openBundle, getBundle, readBundleFile, cleanupBundle, cleanupAllBundles } from './bundle.mjs'
import {
  createProject,
  listProjects,
  readProject,
  writeProject,
  mergeShots,
  normalizeShotsMode,
  deleteShots,
  pruneDanglingTransitions,
  findDuplicateShotNos,
  resolveRoot,
  getSetting,
  setSetting,
  dbPath,
  openDatabase,
  safeProjectName,
  listSkillOverrides,
  getSkillOverride,
  setSkillOverride,
  deleteSkillOverride,
  listSkillInstalls,
  getSkillInstall,
  getSkillInstallBySource,
  upsertSkillInstall,
  deleteSkillInstall,
  getChatThread,
  saveChatThread,
  deleteChatThread,
  listKnowledgeBases,
  listGridPlans,
  getGridPlan,
  createGridPlan,
  updateGridPlan,
  deleteGridPlan,
  saveGridJob,
  getGridJob,
  updateGridJobSlices,
  buildEpisodeBgmMap,
  listProjectAudioAssets,
  getProjectAudioAsset,
  createProjectAudioAsset,
  deleteProjectAudioAsset,
  setEpisodeBgmAudioAsset,
  bindAudioAssetToShot,
  getKnowledgeBase,
  getKnowledgeBaseByName,
  createKnowledgeBase,
  renameKnowledgeBase,
  deleteKnowledgeBase,
  setSessionKnowledgeBase,
  getSessionKnowledgeBase,
  getSessionKnowledgeSelection,
} from './db.mjs'
import {
  deleteProjects,
  previewProjectDelete,
  previewProjectDeletes,
  writeShotsSnapshot,
} from './project-lifecycle.mjs'
import {
  MAX_SKILL_BYTES,
  ensureInstalledSkillsDir,
  hasInstalledSkillDir,
  listSkillAttachments,
  listSkillFiles,
  mergeSkillCatalog,
  readSkillFile,
  readSkillSubFile,
  safeSkillId,
  splitSkillText,
  withBuiltinFrontmatter,
} from './skills.mjs'
import { removeInstalledSkill, writeInstalledSkill } from './skillStore.mjs'
import { skillhubCategories, skillhubDetail, skillhubDownloadZip, skillhubHomepage, skillhubList } from './skillhub.mjs'
import {
  creativeMcpServers,
  installMcpFromMarket,
  listConfiguredMcpServers,
  mcpMarketSearch,
  removeMcpServer,
  saveMcpServerPatch,
  getMcpServerWithSecret,
} from './mcpStore.mjs'
import { callMcpTool, listCreativeMcpToolDescriptors, parseMcpToolExternalName } from './mcpHttp.mjs'
// @ts-ignore
import { listBotPlatformTools } from './bot-tools-catalog.mjs'
import { manifestNameFromSkillText, parseSkillPackage } from './skillZip.mjs'
import { classifySkillProfile } from '../src/skills/agentPack'
import { parseSkillText } from '../src/skills/parse'
/** 压缩包上传上限：7.4MB 的真实资料包留足余量，同时挡住误传大文件 */
const MAX_BUNDLE_BYTES = 200 * 1024 * 1024

import {
  MAX_REF_BYTES,
  copyIntoProjectMedia,
  listProjectImages,
  migrateProjectMedia,
  parseProjectMediaUrl,
  projectMediaUrl,
  locateProjectMediaFile,
  localFileForRef,
  resolveProjectMediaPath,
  resolveRef,
  saveProjectImage,
  saveProjectMedia,
} from './media.mjs'
import { handleCanvasThumb } from './canvas-thumb.mjs'
import {
  handleBuildEpisodeWhiteboxAnimatic,
  handleGenerateShotWhiteboxPrevis,
  handleRerenderShotWhiteboxPrevis,
} from './whitebox-previs.mjs'
import {
  cc0PropsVendorReady,
  ensurePolyHavenModel,
  importCc0PropToProject,
  parseCc0PropUrl,
  readCc0PropsManifest,
  resolveCc0PropFile,
} from './cc0-props.mjs'
import { readMergedCc0PropsManifest } from './m3d-characters.mjs'
import {
  buildTimedMixFilter,
  computeTimelineOverflow,
  normalizeTimedCues,
  synthesizeTimedCues,
  timelineTotalSec,
} from './voice-timeline.mjs'
import {
  itchPropsVendorReady,
  importItchPropToProject,
  parseItchPropUrl,
  readItchPropsManifest,
  resolveItchPropFile,
} from './itch-props.mjs'
import {
  mergeStockSettings,
  normalizeStockSettings,
  redactStockSettings,
} from './stock-settings.mjs'
import {
  mergeKbSettings,
  normalizeKbSettings,
  redactKbSettings,
} from './knowledge-settings.mjs'
import {
  MAX_KB_UPLOAD_BYTES,
  baseSlugOf,
  translateKbError,
} from './knowledge.mjs'
import { createEmbeddedKnowledgeClient } from './knowledge-embedded.mjs'
import {
  StockError,
  describeProviders as describeStockProviders,
  importStockItem,
  searchStock as searchStockItems,
  stockMetaForUrl,
} from './stock.mjs'
import {
  VideoParamError,
  buildVideoPayload,
  downloadVideoArtifacts,
  fetchVideoTask,
  pollVideoTask,
  submitVideoTask,
} from './video.mjs'
import {
  ApimartError,
  DEFAULT_APIMART_BASE_URL,
  APIMART_DEFAULT_VOICE,
  APIMART_VOICES,
  defaultApimartBaseUrl,
  resolveBaseUrl as resolveApimartBaseUrl,
  buildImagePayload as buildApimartImagePayload,
  buildVideoPayload as buildApimartVideoPayload,
  downloadResult as downloadApimartResult,
  errorFromResponse,
  imageUrlsFromTask,
  isSupportedVideoModel,
  parseChatBody,
  apimartUsesResponsesForTools,
  buildApimartResponsesBody,
  parseApimartResponsesRaw,
  getTask as getApimartTask,
  pollTask as pollApimartTask,
  pollMusicTask as pollApimartMusicTask,
  musicEngineFor,
  buildFlowMusicPayload,
  buildSunoMusicPayload,
  buildSunoSoundsPayload,
  buildSunoLyricsPayload,
  musicTracksFromTask,
  musicUrlFromTask,
  lyricsFromTask,
  submitImage as submitApimartImage,
  submitMusic as submitApimartMusic,
  submitSunoSounds as submitApimartSunoSounds,
  submitSunoLyrics as submitApimartSunoLyrics,
  submitVideo as submitApimartVideo,
  synthesizeSpeech as synthesizeApimartSpeech,
  uploadImage as uploadApimartImage,
  uploadVideo as uploadApimartVideo,
  probeApimartReachable,
  resolveApimartHttpsProxy,
  videoFamilyFor,
  videoUrlFromTask,
} from './apimart.mjs'
import { getApimartFetch, getExternalFetch } from './apimart-network.mjs'
import { ensureBillingInit, handleBillingHttp, initBilling } from './billing/http.mjs'
import {
  startApibPricingSyncScheduler,
  stopApibPricingSyncScheduler,
} from './billing/apib-pricing-sync.mjs'
// @ts-ignore 学院模块 .mjs
import { ensureAcademySeeded, exportChapterZip, exportCourseZip, handleAcademyHttp, sendAcademyZipResponse } from './academy.mjs'
import { handleCaseMediaHttp, handlePromptCasesHttp } from './prompt-cases.mjs'
// @ts-ignore 复用静态层协商编码与 ETag 匹配工具
import { matchesIfNoneMatch, pickEncoding } from './static-serve.mjs'
import { handleDownloadsHttp } from './downloads.mjs'
import {
  extractSessionToken,
  getSessionFromRequest,
  isAdminUser,
  parseBearer,
  parseSessionCookie,
  requireAdmin,
  sessionFromToken,
  type BillingSession,
} from './billing/auth.mjs'
import {
  billingModeInfo,
  proxyRemoteBilling,
  proxyRemoteMedia,
  remoteBillingAuthHeader,
  remoteBillingBase,
  shouldProxyRemoteBilling,
  shouldProxyRemoteMedia,
} from './remote-billing.mjs'
import * as billingGuard from './billing/guard.mjs'
import {
  billingDecision,
  isPlatformManagedProvider,
  sessionFromRequest,
  guardApimartText,
  finalizeApimartText,
  guardApimartVision,
  finalizeApimartVision,
  releaseApimartHold,
  guardApimartImage,
  finalizeApimartImage,
  guardApimartVideo,
  finalizeApimartVideo,
  guardApimartLipsync,
  finalizeApimartLipsync,
  prepareRecoverVideoBilling,
  settleRecoverVideoBilling,
  recordAsyncBillingJob,
  markAsyncBillingJobStatus,
  recordPendingAsyncTask,
  isRecoverablePollingError,
  upstreamApimartBillingMessage,
} from './billing/guard.mjs'
import {
  handleAsyncTaskRoutes,
  startAsyncTaskReconciler,
} from './async-task-recovery.mjs'
import {
  envKeyFiles,
  readEnvKey,
  providerEnvNames,
  resolveProviderCredential,
  registerLegacyArkKeyReader,
} from './billing/credentials.mjs'
import { rememberStudioSessionToken } from './billing/session-bridge.mjs'
import {
  buildStandardModelMeta,
  stripDerivedModelMeta,
  type StandardModelMeta,
} from './model-meta.mjs'
import {
  createProviderCatalogCache,
  fetchProviderCatalogEntries,
  mergePersistedAndCatalogModels,
} from './provider-catalog-cache.mjs'
import { FileError, ensureUploadedVideo } from './files.mjs'
import { runSyncLabs } from './lipsync.mjs'
import { analyzeLipSync } from './lipsyncQa.mjs'
import { ChatStreamParser } from './text-stream.mjs'
import { explainTextFetchError, isMockTextProvider, mockAssistantReply } from './mock-text.mjs'
import { isRunnableModel, modelHasCap } from '../src/modelCaps'
import {
  normalizeChatMessages,
  normalizeToolCalls,
  normalizeToolSchemas,
  assertChatToolsObjectParameters,
} from './text-tools.mjs'
import { convertChatMessages } from './chat-image-payload.mjs'
import {
  appendDraft,
  beginDraft,
  commitDraft,
  discardAllDrafts,
  discardDraft,
  draftText,
  patchDraft,
  readDraft,
  sweepStaleDrafts,
} from './scene-draft.mjs'
import {
  DEFAULT_VOLC_TTS_VOICE,
  VOLC_TTS_VOICES,
  synthesizeVolcTts,
} from './volc-tts.mjs'
import {
  blenderHealth,
  cancelRenderJob,
  cleanupStaleJobs,
  getRenderJob,
  listRenderJobs,
  shutdownRenderJobs,
  submitRenderJob,
} from './blender.mjs'
// @ts-ignore 宿主导块 .mjs
import { buildScultaCompileErrorHint, compileScultaModel, extractScultaCodeBlock, getScultaSpecText, getScultaStatus, SCULTA_CHARACTER_FEW_SHOT_EXAMPLE, SCULTA_FEW_SHOT_EXAMPLE } from './sculta.mjs'
// @ts-ignore 宿主导块 .mjs
import { createDepthCaptureJob, deleteDepthCaptureJob, getDepthCaptureConfig, getDepthCaptureJob, getDepthModelsStatus, getDwposeModelsStatus, listDepthCaptureJobs, parseMultipartFormData, saveDepthCaptureJobToProjectLibrary, startDepthModelDownload, startDwposeModelDownload } from './depth-capture.mjs'
import {
  VFX_CATEGORIES,
  MARTIAL_STYLE_OPTIONS,
  listVfxActionAssets,
  getVfxActionAsset,
  createVfxActionAsset,
  updateVfxActionAsset,
  deleteVfxActionAsset,
  getProjectMartialStyles,
  setProjectMartialStyles,
  importCaseToVfxAction,
  importDepthCaptureToAction,
  importWhiteboxToAction,
  listImportableActionSources,
  saveUploadedVfxActionMedia,
  listPublicVfxActionPacks,
  importPackItemToVfxAction,
} from './vfx-action-assets.mjs'
// @ts-ignore 宿主导块 .mjs
import { ingestShot3dReference } from './shot3d-ingest.mjs'
import {
  ensureAgentJob,
  agentShell,
  agentReadFile,
  agentWriteFile,
  agentListDir,
  cancelAgentJob,
} from './agentHost.mjs'
import {
  MAX_CREATIVE_THREAD_BYTES,
  createSession as createCreativeSession,
  deleteSession as deleteCreativeSession,
  getArtifact as getCreativeArtifact,
  getSession as getCreativeSessionRecord,
  getSource as getCreativeSource,
  getThread as getCreativeThread,
  insertSource as insertCreativeSource,
  listArtifacts as listCreativeArtifacts,
  listSessions as listCreativeSessions,
  listShots as listCreativeShots,
  listSources as listCreativeSources,
  patchSource as patchCreativeSource,
  patchShot as patchCreativeShot,
  LEGACY_SESSION_NOTICE,
  replaceShots as replaceCreativeShots,
  resolveCreativeFile,
  saveArtifact as saveCreativeArtifact,
  saveThread as saveCreativeThread,
  sessionDir as creativeSessionDir,
  sessionSummary as creativeSessionSummary,
  touchSession as touchCreativeSession,
} from './creative.mjs'
import { promoteReversePack, reversePackToText } from './creative-promote.mjs'
import {
  cancelReverseJob,
  createReverseJob,
  adoptReverseJob,
  getReverseJob,
  listReverseTiers,
  reaHealth,
  vlmEnvFrom,
} from './rea-video.mjs'
import {
  extractCover as extractCreativeCover,
  extractFrame as extractCreativeFrame,
  ffmpegStatus,
  probeMedia,
  splitScenes,
} from './video-analyze.mjs'
import {
  ingestSource as ingestCreativeSource,
  listAdapters as listIngestAdapters,
} from './ingest.mjs'
// @ts-ignore 宿主 .mjs
import { createCustomExpert, deleteCustomExpert, deriveBotFromTemplate, getExpert, listAllExperts, listBuiltinExperts, mergeCustomExperts, reconcileStoredExpertSkillRefs, saveCustomExperts, serveBuiltinExpertIcon, updateCustomExpert } from './experts.mjs'
// @ts-ignore 宿主 .mjs
import { getSessionBotId, setSessionBotId } from './bot-sessions.mjs'
import {
  FaceRefineParamError,
  buildFaceRefinePrompt,
  collectFaceRefineReferenceImages,
  formatMaskRegionHint,
  sanitizeCharacterPrefix,
  validateFaceRefineInput,
} from './face-refine.mjs'
import { registerAssetRefineRoutes } from './asset-refine.mjs'
import { registerCostumeAssetRoutes } from './costume-assets.mjs'
import {
  blendFaceRefineInpaint,
  inferNearestRatio,
  inspectMaskDataUrl,
  parseImageDataUrl,
  probeImageSize,
} from './face-refine-blend.mjs'
// @ts-ignore 宿主 .mjs
import { deleteMcpServer, listMcpServers, saveMcpServers, testMcpServer, upsertMcpServer } from './mcp-hub.mjs'
// @ts-ignore 宿主 .mjs
import { appendBotJournal, appendBotMemory, clearBotMemory, forgetBotMemory, getBotMemoryOverview, readBotJournal, readBotMemory, readBotMemoryTopic, searchBotMemory, writeBotMemory, writeBotMemoryTopic } from './bot-memory.mjs'
// @ts-ignore 宿主 .mjs
import { deleteBotTrigger, getBotTrigger, listBotTriggerRuns, listBotTriggers, runBotTriggerNow, setBotTriggerEnabled, upsertBotTrigger } from './bot-triggers.mjs'
// @ts-ignore 宿主 .mjs
import { handleBotWebhook, startBotScheduler } from './bot-scheduler.mjs'
// @ts-ignore 宿主 .mjs
import { clearBotGroupMessages, createBotGroup, deleteBotGroup, getBotGroup, listBotGroupMessages, listBotGroups, pauseGroupMember, promoteGroupMessageToArtifact, promoteGroupMessageToItem, removeGroupMember, resolveBotGroupAttachmentFile, resumeGroupMember, retryBotGroupMessage, saveBotGroupAttachment, sendBotGroupMessage, stopBotGroup, stopGroupMember, updateBotGroupMembers } from './bot-group-chat.mjs'
// @ts-ignore 宿主 .mjs
import { clearAllBotSessions, deleteBotSession, listBotSessionMessages, listBotSessions, sendBotHomeMessage, startNewBotHomeChat } from './bot-direct-chat.mjs'
// @ts-ignore 宿主 .mjs
// @ts-ignore
import { cancelBotJob, getBotJob, getBotJobDetail, initBotOrchestrator, listBotJobs, replyToDelegatedTask, resumeOrchRun, resumePendingOrchRuns, retryAndDispatchOrchTask, retryBotJob, startBotJob, startOrchPatrol, stopOrchPatrol } from './bot-orchestrator.mjs'
// @ts-ignore 宿主 .mjs
import { getOrchRunDetail, listOrchRuns, resolveOrchGate } from './orch-engine.mjs'
// @ts-ignore 宿主 .mjs
import { addBotItemComment, createBotItem, getBotItem, listBotDelegations, listBotItemComments, listBotItems, markBotItemSeen, reassignBotItem, updateBotItem, upsertBotItemLinks } from './bot-db.mjs'
// @ts-ignore 宿主 .mjs
import { formatSseFrame, publishBotEvent, replayBotEvents, subscribeBotEvents } from './bot-event-bus.mjs'
// @ts-ignore 宿主 .mjs
import { clearBotArtifacts, createBotArtifact, deleteBotArtifact, ensureBotArtifactFile, getBotArtifact, getBotArtifactPreview, getBotArtifactsRoot, listBotArtifacts, updateBotArtifact } from './bot-artifacts.mjs'
// @ts-ignore 宿主 .mjs
import { createConnectorOAuthUrl, deleteBotConnector, getBotConnector, handleBotConnectorEvent, handleFeishuOAuthCallback, listBotConnectors, listConnectorProviders, renderOAuthCallbackHtml, sendBotConnectorNotification, testBotConnectorConnection, upsertBotConnector } from './bot-connectors.mjs'
// @ts-ignore 宿主 .mjs
import { bootstrapFeishuWsBridges, reconnectFeishuWsBridge, stopAllFeishuWsBridges, stopFeishuWsBridge } from './feishu-ws-bridge.mjs'
// @ts-ignore 宿主 .mjs
import { acceptLookAroundSuggestion, dismissLookAroundSuggestion, getLookAroundConfig, listLookAroundSuggestions, runLookAroundNow, startLookAroundScheduler, updateLookAroundConfig } from './bot-look-around.mjs'
// @ts-ignore 宿主 .mjs
import { expertToZipBuffer, expertsFromZipBuffer } from './expertZip.mjs'
import {
  applyCreativeEnvDefaults,
  normalizeCreativeSettings,
  redactCreativeSettings,
  type CreativeSettings,
} from '../src/creative/settings'
const ARK_URL = 'https://ark.cn-beijing.volces.com/api/v3/images/generations'
const ARK_CHAT = 'https://ark.cn-beijing.volces.com/api/v3/chat/completions'
const MODEL = 'doubao-seedream-4-5-251128'
/** 文本档位：拆镜 / 提示词这种长输出用 pro，其余用 lite */
const TEXT_MODELS = {
  lite: process.env.ARK_TEXT_MODEL || 'doubao-seed-2-0-lite-260428',
  pro: process.env.ARK_TEXT_MODEL_PRO || 'doubao-seed-2-1-pro-260915',
} as const

/** 账户已开通的图生视频模型（2.0 / 2.5 系列需在方舟控制台单独开通） */
const VIDEO_MODEL = 'doubao-seedance-1-0-pro-250528'
/** 多参考图（reference_image，1~4 张）走 Lite I2V；已开通 1.5 pro 可在设置页换模型 */
const VIDEO_REF_MODEL = 'doubao-seedance-1-0-lite-i2v-250428'

/** 画幅 → Seedream 合规像素（4.5 要求总像素 ≥ 3,686,400） */
/** Seedream 单候选 / 下载超时；测试可用环境变量缩短 */
const SEEDREAM_TIMEOUT_MS = Math.max(1000, Number(process.env.SEEDREAM_TIMEOUT_MS) || 180_000)
const SEEDREAM_DOWNLOAD_TIMEOUT_MS = Math.max(1000, Number(process.env.SEEDREAM_DOWNLOAD_TIMEOUT_MS) || 60_000)

function linkedTimeout(parent: AbortSignal | undefined, ms: number) {
  const ctrl = new AbortController()
  let timedOut = false
  const onParent = () => ctrl.abort()
  if (parent?.aborted) ctrl.abort()
  else parent?.addEventListener('abort', onParent, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    ctrl.abort()
  }, ms)
  return {
    signal: ctrl.signal,
    timedOut: () => timedOut,
    dispose: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onParent)
    },
  }
}

/** 上下文长度类报错：各家措辞不同，统一按关键字识别 */
const CONTEXT_OVERFLOW_PATTERNS = [
  'context_length_exceeded',
  'maximum context length',
  'context length',
  'too many tokens',
  'prompt is too long',
  'input is too long',
  'exceeds the maximum',
  '上下文长度',
  '超过最大',
  '输入过长',
]

/** 上游报文是否属于「上下文超限」 */
function isContextOverflowText(text: unknown): boolean {
  const s = String(text ?? '').toLowerCase()
  if (!s) return false
  return CONTEXT_OVERFLOW_PATTERNS.some((p) => s.includes(p))
}

/** 超限时给用户的可操作出路；线程历史仍在侧栏，可新建会话接着做 */
const CONTEXT_OVERFLOW_HINT = '本次会话上下文已满，建议新建会话（历史仍保留在侧栏）。'

function readApiKey(): string | null {
  // 统一走单一凭据解析器（provider.apiKey > .canghe-skills/.env > ./.env > process.env > 旧全局 settings.apiKey）
  const cred = resolveProviderCredential(
    { id: 'ark', kind: 'ark', apiKey: '' },
    { legacyArkApiKey: String(getPersistedAppSettings().apiKey || '').trim() },
  )
  return cred.apiKey || null
}

// 注册旧全局 settings.apiKey 读取器给 guard.mjs，确保与 app.ts 的托管 Key 判断完全同源
registerLegacyArkKeyReader(() => String(getPersistedAppSettings().apiKey || '').trim())

/**
 * 缺 Key 的报错文案：设置页与 `.env` 都是合法来源，两条都要说清。
 * 顺带报出该渠道认的变量名，避免写成 `APIB_API_KEY` 却查 `APIMART_API_KEY` 这种错位。
 */
function missingKeyMessage(p?: Provider): string {
  const label = p?.label || p?.kind || 'ark'
  const names = providerEnvNames(p)
  const paths = envKeyFiles()
  return names.length
    ? `渠道「${label}」没有 API Key：设置页填一次，或写进 ${paths.join(' / ')} 里的 ${names.join(' 或 ')}`
    : `渠道「${label}」没有 API Key，去设置页填一下`
}

// ---------------------------------------------------------------- 设置（存 SQLite settings 表）

type RulePack = { enabled: boolean; text: string }

/** 能力：文本两档 / 图像 / 三视图 / 视频两档 / 音频 */
type Cap = 'text' | 'textPro' | 'vision' | 'videoVision' | 'image' | 'view' | 'video' | 'videoRef' | 'audio' | 'music'
const CAP_VALUES: Cap[] = [
  'text',
  'textPro',
  'vision',
  'videoVision',
  'image',
  'view',
  'video',
  'videoRef',
  'audio',
  'music',
]

/**
 * 生成环节：环节默认值只引用模型表里的键，不携带模型 ID。
 * `creative` 是创意会话的模型回退位 —— 它与前端 `Stage` 必须保持同一份清单，
 * 否则设置页保存的值会在 normalize 阶段被静默丢弃。
 */
type Stage = 'character' | 'asset' | 'shot' | 'prompt' | 'sceneCode' | 'vision' | 'videoVision' | 'creative'
const STAGES: Stage[] = ['character', 'asset', 'shot', 'prompt', 'sceneCode', 'vision', 'videoVision', 'creative']

/** 输出上限可配置的环节：与环节默认同源，避免两处清单各自漂移 */
type BudgetStage = Stage
const BUDGET_STAGES: BudgetStage[] = STAGES

/** 渠道协议：决定请求怎么发 */
type ProviderKind = 'ark' | 'ark-plan' | 'apimart' | 'openai' | 'minimax' | 'elevenlabs' | 'volc-tts'

type Provider = {
  id: string
  label: string
  kind: ProviderKind
  baseUrl: string
  /** 留空则 ARK 回落到 .env / 环境变量 */
  apiKey?: string
  note?: string
  /** 这个渠道能做哪几类活：文本 / 图片 / 视频 / 音频 */
  caps?: ProviderCap[]
  /** 只读：该渠道当前是否解析到 Key；不落库 */
  keyAvailable?: boolean
}
type ProviderCap = 'text' | 'image' | 'video' | 'audio'

type ModelFeatureSet = {
  vision?: boolean
  videoInput?: boolean
  imageRef?: 'none' | 'single' | 'multi'
  videoRef?: boolean
  firstFrame?: boolean
  lastFrame?: boolean
  /** 支持只给提示词生成（文生视频） */
  textToVideo?: boolean
  audioOut?: boolean
  /** 文生音乐（Flow Music） */
  music?: boolean
  tools?: boolean
}

type ModelEntry = {
  /** 唯一键，生成时按它选模型 */
  key: string
  label: string
  cap: Cap
  /** 一个模型可服务多个能力；缺省时按 cap 的旧语义路由 */
  caps?: Cap[]
  /** Provider.id */
  provider: string
  /** 真实模型 ID */
  model: string
  note?: string
  /** 这个模型能否把视频作为 reference_video（Seedance 2.0/2.5） */
  supportsVideoRef?: boolean
  /** 2.5 需要显式指定 reference；2.0 留空 */
  videoRefTaskType?: 'reference'
  /**
   * DeepSeek Flash 混合推理开关：
   * auto（默认）= 普通文本开思考、JSON/工具协议关思考；enabled/disabled = 强制。
   */
  thinking?: 'auto' | 'enabled' | 'disabled'
  /** 目录/预设来源 */
  source?: 'preset' | 'catalog' | 'manual'
  /** 目录已登记但运行时尚未接入时不可选 */
  runtime?: 'ready' | 'catalog-only'
  /** 能力细节，供 UI 与服务端判定 */
  features?: ModelFeatureSet
  /** 只读派生标记：由渠道目录缓存动态同步而来，不落库 */
  catalogSynced?: boolean
}

/** 计价（设置页可改；默认值为估算，对不上账单时按实际单价校准） */
type Pricing = { image?: number; video480?: number; video720?: number; audio?: number }

type AppSettings = {
  providers: Provider[]
  models: ModelEntry[]
  defaults: Partial<Record<Cap, string>>
  /** 每个生成环节的默认模型键；空 = 沿用 defaults.text */
  stageModels?: Partial<Record<Stage, string>>
  /** 每个环节的输出上限（tokens）；未配置 = 不带 max_tokens，交给渠道默认 */
  stageMaxTokens?: Partial<Record<BudgetStage, number>>
  pricing?: Pricing
  /** 3D agent 的运行上限；缺省使用默认值 */
  agentLimits?: AgentLimitSettings
  /** 3D agent 宿主权限：restricted | full_host */
  agentHostMode?: AgentHostMode
  /** 设置库里的自定义音色条目 */
  customVoices?: CustomVoice[]
  /** 创意会话：摄取、能力绑定、分析档位与成本闸门；缺省用默认值 */
  creative?: CreativeSettings
  /** 在线素材来源：每个来源的启用、Key 与可选 Base URL；缺省全部关闭 */
  stock?: ReturnType<typeof normalizeStockSettings>
  /** 知识库伴生服务（AnythingLLM）：地址与 Key；缺省未配置，其它功能不受影响 */
  knowledge?: ReturnType<typeof normalizeKbSettings>
  /** 口型 provider；默认关闭 */
  lipSync?: {
    provider: 'off' | 'sync-labs'
    baseUrl?: string
    apiKey?: string
    pricePerSecond?: number
  }
  /** 旧的单 Key 字段，保留给 ARK 兜底与老数据 */
  apiKey: string
  rules: Record<string, RulePack>
  /** 旧规则包已迁移为技能覆盖；避免重复迁移 */
  skillsMigrated?: boolean
  /** 预设迁移版本：只在升级时合并一次新渠道/模型 */
  presetsVersion?: number
}

/** 环节绑定只接受已知环节与合法模型键 */
function normalizeStageModels(raw: unknown): Partial<Record<Stage, string>> {
  const out: Partial<Record<Stage, string>> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const stage of STAGES) {
    const value = (raw as Record<string, unknown>)[stage]
    if (typeof value === 'string' && value.trim()) out[stage] = value.trim()
  }
  return out
}

/** 环节输出上限：只收正整数；非法值直接丢掉（等于回到「渠道默认」） */
function normalizeStageMaxTokens(raw: unknown): Partial<Record<BudgetStage, number>> {
  const out: Partial<Record<BudgetStage, number>> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const stage of BUDGET_STAGES) {
    const value = Number((raw as Record<string, unknown>)[stage])
    if (!Number.isFinite(value) || value < 1 || value > 200_000) continue
    out[stage] = Math.floor(value)
  }
  return out
}

/** 预置渠道：用户不用配也能跑（Key 留空时 ARK 走 .env） */
const DEFAULT_PROVIDERS: Provider[] = [
  {
    id: 'ark',
    label: '字节 · 火山方舟',
    kind: 'ark',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    note: '文本 / Seedream 生图 / Seedance 视频，Key 可留空沿用 .env',
    caps: ['text', 'image', 'video'],
  },
  {
    id: 'ark-plan',
    label: '字节 · Agent Plan',
    kind: 'ark-plan',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
    note: 'Agent Plan 专属 Key（可留空沿用 .env 的 ARK_AGENT_PLAN_API_KEY）；文本/图片可用，视频不在本套餐，按 AFP 计费',
    caps: ['text', 'image'],
  },
  {
    id: 'apimart',
    label: 'APIMart（APIB）',
    kind: 'apimart',
    baseUrl: DEFAULT_APIMART_BASE_URL,
    note: '文本 / 图像 / 视频 / 配音；Key 可留空沿用 .env 的 APIB_API_KEY / APIMART_API_KEY；余额不足时网关返回 402',
    caps: ['text', 'image', 'video', 'audio'],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    kind: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    note: 'OpenAI 兼容，填 Key 即用',
    caps: ['text'],
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    kind: 'minimax',
    baseUrl: 'https://api.minimaxi.com/v1',
    note: '文本 chat/completions / 语音 t2a_v2',
    caps: ['text', 'audio'],
  },
  {
    id: 'elevenlabs',
    label: 'ElevenLabs',
    kind: 'elevenlabs',
    baseUrl: 'https://api.elevenlabs.io',
    note: '配音，多角色音色',
    caps: ['audio'],
  },
  {
    id: 'volc-tts',
    label: '火山语音 · Seed TTS',
    kind: 'volc-tts',
    baseUrl: 'https://openspeech.bytedance.com/api/v3/plan',
    note: 'Agent Plan 语音（可留空沿用 .env 的 ARK_AGENT_PLAN_API_KEY）；需在控制台开启扣减，按 AFP 计费',
    caps: ['audio'],
  },
  {
    id: 'openai',
    label: '第三方 · OpenAI 兼容',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    note: '中转站 / 自建服务，改 baseUrl 即可',
    caps: ['text', 'image'],
  },
]

/**
 * 默认模型清单已移除：不再硬编码预置/兜底模型，完全按已配置有效 Key 的渠道动态拉取真实全量模型，
 * 并与用户手动自定义模型合并去重输出；未配置任何 Key 时安全返回空列表。
 */
const DEFAULT_DEFAULTS: Partial<Record<Cap, string>> = {}

/** 老渠道没有 caps 字段时按协议推一个默认用途 */
function capsOfKind(kind: ProviderKind): ProviderCap[] {
  if (kind === 'ark') return ['text', 'image', 'video']
  if (kind === 'ark-plan') return ['text', 'image']
  if (kind === 'apimart') return ['text', 'image', 'video', 'audio']
  if (kind === 'openai') return ['text', 'image']
  if (kind === 'minimax') return ['text', 'audio']
  if (kind === 'volc-tts') return ['audio']
  return ['audio']
}

/** 预设迁移版本：只在升级时合并一次新增的渠道定义并清理历史硬编码预设模型 */
const CURRENT_PRESETS_VERSION = 13
const V2_PRESET_PROVIDER_IDS = new Set(['ark-plan', 'volc-tts'])
/** 历史 DEFAULT_MODELS 中无 source 标记的旧硬编码预置键，仅用于 v13 一次性迁移清理 */
const LEGACY_PRESET_MODEL_KEYS = new Set([
  'ark-text-lite',
  'ark-text-pro',
  'ark-plan-text-lite',
  'ark-plan-text-pro',
  'ark-plan-text-evolving',
  'ark-plan-text-deepseek',
  'ark-plan-text-deepseek-flash',
  'ark-plan-vision-deepseek-flash',
  'ark-plan-text-kimi',
  'ark-plan-text-glm',
  'deepseek-chat',
  'deepseek-reasoner',
  'minimax-text',
  'minimax-text-pro',
  'ark-image',
  'ark-view',
  'ark-plan-image',
  'ark-plan-view',
  'openai-image',
  'apimart-text-gpt-5-1',
  'apimart-text-claude-sonnet-4-6',
  'apimart-text-gemini-3-5-flash',
  'apimart-text-deepseek-v4-flash',
  'apimart-image-seedream-5-0-pro',
  'apimart-video-seedance-2-5',
  'apimart-video-kling-v3',
  'apimart-tts-gpt-4o-mini-tts',
  'apimart-music-flowmusic',
  'ark-video',
  'ark-video-ref',
  'ark-video-2-0',
  'ark-video-2-5',
  'eleven-tts',
  'volc-tts',
  'minimax-tts',
])
/**
 * v10：Agent Plan 的 /api/plan/v3 网关不解析 image_url —— 它把 dataURL 当普通文本
 * 塞进 prompt（模型回答「图片数据被截断」）。该条目因此只剩文本能力。
 */
const V10_BROKEN_VISION_KEY = 'ark-plan-vision-deepseek-flash'

function normalizeApimartProviderBaseUrl(rawBase: string): string {
  const trimmed = String(rawBase || '').trim()
  const envBase = String(process.env.APIB_BASE_URL || process.env.APIMART_BASE_URL || '')
    .trim()
    .replace(/\/+$/, '')
  const fallback = envBase || defaultApimartBaseUrl()
  if (!trimmed) return fallback
  // APIMart 旧默认网关（api.apimart.ai）迁移到 api.apib.ai（兼容环境变量覆盖）；用户自定义的其他地址不动
  if (/^https:\/\/api\.apimart\.ai(?:\/v1)?\/?$/i.test(trimmed)) return fallback
  if (envBase && /^https:\/\/api\.apib\.ai(?:\/v1)?\/?$/i.test(trimmed)) return envBase
  return trimmed
}

/** v6-v8：仅补齐 APIMart 渠道定义，不再注入任何硬编码预置模型 */
function mergeApimartPresets(providers: Provider[], models: ModelEntry[]) {
  const providerIds = new Set(providers.map((p) => p.id))
  const addProviders = DEFAULT_PROVIDERS.filter((p) => p.id === 'apimart' && !providerIds.has(p.id)).map((p) => ({
    ...p,
    baseUrl: normalizeApimartProviderBaseUrl(p.baseUrl),
  }))
  return {
    providers: [...providers, ...addProviders],
    models,
  }
}

function mergePresets(cur: AppSettings, version: number): AppSettings {
  if (version >= CURRENT_PRESETS_VERSION) return { ...cur, presetsVersion: version }
  let providers = cur.providers
  let models = cur.models
  let defaults = cur.defaults
  let stageModels: Partial<Record<Stage, string>> = { ...cur.stageModels }
  if (version < 2) {
    const providerIds = new Set(providers.map((p) => p.id))
    providers = [
      ...providers,
      ...DEFAULT_PROVIDERS.filter((p) => V2_PRESET_PROVIDER_IDS.has(p.id) && !providerIds.has(p.id)),
    ]
  }
  if (version < 9) {
    const merged = mergeApimartPresets(providers, models)
    providers = merged.providers
    models = merged.models
  }
  if (version < 10) {
    // 该条目仍是可用的文本模型，但不能再当视觉模型用。
    models = models.map((m) =>
      m.key === V10_BROKEN_VISION_KEY
        ? { ...m, cap: 'text' as const, caps: ['text' as Cap] }
        : m,
    )
  }
  if (version < 12) {
    models = models.map((m) =>
      /^flowmusic$/i.test(String(m.model || ''))
        ? {
            ...m,
            runtime: 'ready' as const,
            cap: 'audio' as const,
            caps: ['audio' as Cap],
            features: { ...m.features, music: true },
          }
        : m,
    )
  }
  if (version < 13) {
    // v13：清理历史硬编码 DEFAULT_MODELS 写入的预设假模型（含早期无 source 字段的预置键），
    // 保留用户手工添加/显式保存的自定义模型，并清理指向已删预置键的悬空默认路由。
    const removedKeys = new Set<string>()
    models = models.filter((m) => {
      const isLegacyPreset =
        m.source === 'preset' ||
        (m.source !== 'manual' && m.source !== 'catalog' && LEGACY_PRESET_MODEL_KEYS.has(m.key))
      if (isLegacyPreset) {
        removedKeys.add(m.key)
        return false
      }
      return true
    })
    if (removedKeys.size > 0) {
      const nextDefaults: Partial<Record<Cap, string>> = { ...defaults }
      for (const [cap, val] of Object.entries(nextDefaults) as Array<[Cap, string | undefined]>) {
        if (val && removedKeys.has(val)) delete nextDefaults[cap]
      }
      defaults = nextDefaults
      for (const [stage, val] of Object.entries(stageModels) as Array<[Stage, string | undefined]>) {
        if (val && removedKeys.has(val)) delete stageModels[stage]
      }
    }
  }
  return { ...cur, providers, models, defaults, stageModels, presetsVersion: CURRENT_PRESETS_VERSION }
}

/**
 * 视觉绑定自愈：历史数据里可能绑着已经不能读图的模型
 * （Agent Plan 的 /api/plan/v3 不解析 image_url，实测把 dataURL 当文本喂给模型）。
 * 在每次读取设置时兜一次，不依赖预设版本号——否则已经写坏一次的库永远修不回来。
 * 同时把坏条目本身降级成文本模型，避免它继续出现在视觉候选里。
 */
function repairVisionBinding(s: AppSettings): AppSettings {
  let changed = false
  const models = s.models.map((m) => {
    if (m.key !== V10_BROKEN_VISION_KEY) return m
    if (!modelHasCap(m, 'vision')) return m
    changed = true
    return { ...m, cap: 'text' as const, caps: ['text' as Cap] }
  })
  const usable = (key: string | undefined) => {
    if (!key) return false
    const m = models.find((x) => x.key === key)
    return Boolean(m && modelHasCap(m, 'vision') && isRunnableModel(m))
  }
  let defaults = s.defaults
  let stageModels = { ...s.stageModels }
  if (defaults.vision === V10_BROKEN_VISION_KEY && !usable(defaults.vision)) {
    defaults = { ...defaults }
    const fallback = models.find((x) => modelHasCap(x, 'vision') && isRunnableModel(x))
    if (fallback) {
      defaults.vision = fallback.key
    } else {
      delete defaults.vision
    }
    changed = true
  }
  for (const stage of ['vision', 'videoVision'] as const) {
    if (stageModels[stage] === V10_BROKEN_VISION_KEY && !usable(stageModels[stage])) {
      delete stageModels[stage]
      changed = true
    }
  }
  return changed ? { ...s, models, defaults, stageModels } : s
}

/** 目录/手工条目可能带未知能力值；只保留已知能力并去重 */
function normalizeModelCaps(raw: unknown): Cap[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const list = raw.filter((c): c is Cap => CAP_VALUES.includes(c as Cap))
  return list.length ? [...new Set(list)] : undefined
}

function normalizeFeatures(raw: any): ModelFeatureSet | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: ModelFeatureSet = {}
  for (const key of ['vision', 'videoInput', 'videoRef', 'firstFrame', 'lastFrame', 'textToVideo', 'audioOut', 'music', 'tools'] as const) {
    if (typeof raw[key] === 'boolean') out[key] = raw[key]
  }
  if (raw.imageRef === 'none' || raw.imageRef === 'single' || raw.imageRef === 'multi') {
    out.imageRef = raw.imageRef
  }
  return Object.keys(out).length ? out : undefined
}

function normalizeProviderCaps(raw: unknown, kind: ProviderKind, def?: Provider): ProviderCap[] {
  const allowed: ProviderCap[] = ['text', 'image', 'video', 'audio']
  const list = Array.isArray(raw) ? raw.filter((c): c is ProviderCap => allowed.includes(c as ProviderCap)) : []
  return list.length ? [...new Set(list)] : (def?.caps ?? capsOfKind(kind))
}

/** 老结构（models.lite/pro/image/video/videoRef）→ 新结构，只做读时转换 */
function normalizeSettings(raw: any): AppSettings {
  const rules = (raw?.rules || {}) as Record<string, RulePack>
  const apiKey = String(raw?.apiKey || '')
  if (Array.isArray(raw?.providers) && Array.isArray(raw?.models)) {
    const providers = (raw.providers as Provider[]).map((p) => {
      // 老数据可能缺 caps / baseUrl：按同 id 的预置渠道兜底，再退到协议推断
      const def = DEFAULT_PROVIDERS.find((d) => d.id === p.id)
      const { keyAvailable: _keyAvailable, ...rest } = p
      const rawBase = String(p.baseUrl || def?.baseUrl || '')
      const baseUrl = p.id === 'apimart' || p.kind === 'apimart' ? normalizeApimartProviderBaseUrl(rawBase) : rawBase
      return {
        ...rest,
        baseUrl,
        caps: normalizeProviderCaps(p.caps, p.kind, def),
      }
    })
    const version = Number(raw.presetsVersion) || 1
    const models = (raw.models as ModelEntry[]).map((m) => {
      const next: ModelEntry = { ...m, supportsVideoRef: Boolean(m.supportsVideoRef) }
      const caps = normalizeModelCaps(m.caps)
      if (caps) next.caps = caps
      else delete next.caps
      const features = normalizeFeatures(m.features)
      if (features) next.features = features
      else delete next.features
      if (m.source === 'preset' || m.source === 'catalog' || m.source === 'manual') next.source = m.source
      else delete next.source
      if (m.runtime === 'ready' || m.runtime === 'catalog-only') next.runtime = m.runtime
      else delete next.runtime
      if (m.videoRefTaskType === 'reference') next.videoRefTaskType = 'reference'
      else delete next.videoRefTaskType
      if (m.thinking === 'auto' || m.thinking === 'enabled' || m.thinking === 'disabled') next.thinking = m.thinking
      else delete next.thinking
      return next
    })
    return mergePresets(
      {
        providers,
        models,
        defaults: { ...DEFAULT_DEFAULTS, ...(raw.defaults || {}) },
        stageModels: normalizeStageModels(raw.stageModels),
        stageMaxTokens: normalizeStageMaxTokens(raw.stageMaxTokens),
        pricing: raw.pricing || {},
        agentLimits: normalizeAgentLimits(raw.agentLimits),
        agentHostMode: normalizeAgentHostMode(raw.agentHostMode),
        lipSync: normalizeLipSyncSettings(raw.lipSync),
        customVoices: normalizeCustomVoices(raw.customVoices),
        creative: normalizeCreativeSettings(raw.creative),
        stock: normalizeStockSettings(raw.stock),
        knowledge: normalizeKbSettings(raw.knowledge),
        apiKey,
        rules,
        skillsMigrated: Boolean(raw.skillsMigrated),
        presetsVersion: version,
      },
      version,
    )
  }
  const providers = DEFAULT_PROVIDERS.map((p) => {
    if (p.id === 'ark') return { ...p, apiKey }
    if (p.id === 'apimart') return { ...p, baseUrl: normalizeApimartProviderBaseUrl(p.baseUrl) }
    return { ...p }
  })
  // 不再填充 DEFAULT_MODELS 硬编码默认模型；真实可用模型完全由已配置 Key 的渠道动态同步 + 用户手动添加决定
  const models: ModelEntry[] = []
  return {
    providers,
    models,
    defaults: { ...DEFAULT_DEFAULTS },
    stageModels: {},
    stageMaxTokens: normalizeStageMaxTokens(raw?.stageMaxTokens),
    pricing: {},
    agentLimits: normalizeAgentLimits(undefined),
    agentHostMode: 'full_host',
    lipSync: normalizeLipSyncSettings(raw?.lipSync),
    customVoices: normalizeCustomVoices(raw?.customVoices),
    creative: normalizeCreativeSettings(raw?.creative),
    stock: normalizeStockSettings(raw?.stock),
    knowledge: normalizeKbSettings(raw?.knowledge),
    apiKey,
    rules,
    skillsMigrated: Boolean(raw?.skillsMigrated),
    presetsVersion: CURRENT_PRESETS_VERSION,
  }
}

let settingsReady = false
/** 插件启动时赋值（server.config.root），供设置层定位 DB */
let appRoot = ''

/**
 * 知识库客户端：按请求读取设置，不在进程里缓存。
 *
 * 理由与 `listStudioModels` 一致：设置页改完地址或 Key，下一次请求就该生效，
 * 不该要求重启。出网走 `getExternalFetch()`（可能带系统代理），
 * 但客户端内部对回环地址会强制直连 —— 本机服务经代理必然失败。
 *
 * 必须经 `applyKbEnvDefaults` 而不是直接读设置库：容器部署用环境变量给地址与 Key，
 * 设置库是空的。只做读时兜底（设置页显示）会让「页面说已配置、请求说没配置」
 * 两边打架 —— 这是验收里实际抓到的缺陷。
 */
const kbClient = createEmbeddedKnowledgeClient({
  getDataDir: () => {
    const fromEnv = String(process.env.SB_KNOWLEDGE_DATA_DIR || '').trim()
    if (fromEnv) return fromEnv
    const stateRoot = String(process.env.SB_STATE_ROOT || '').trim()
    if (stateRoot) return path.join(stateRoot, 'knowledge')
    return path.join(resolveRoot(appRoot || process.cwd()), '.knowledge')
  },
  log: (line: string) => console.log(line),
})

/**
 * 知识库路由的公共前置：库必须**真的存在于本地表**里，且它的上游标识可用。
 *
 * 两条校验都不能省：
 * - 本地查表：库是独立资源，id 来自我们自己生成的主键；不存在的 id 直接 404，
 *   而不是拿它去拼上游 URL（那会得到一个看不出根因的 400/404）。
 * - 上游标识校验：历史脏数据（如 `../etc`）不该被拼进 URL（`baseSlugOf` 把关）。
 *
 * @returns 本地库记录与可用的上游 slug
 */
function requireKnowledgeBase(raw: unknown, root: string): {
  base: { id: string; name: string; upstreamSlug: string; createdAt: string }
  slug: string
} {
  const kbId = String(raw || '').trim()
  if (!kbId) throw new Error('缺少知识库标识')
  const db = openDatabase(resolveRoot(root))
  const base = getKnowledgeBase(db, kbId)
  if (!base) {
    const err: any = new Error(`知识库不存在：${kbId}`)
    err.status = 404
    throw err
  }
  const slug = baseSlugOf(base)
  if (!slug) {
    const err: any = new Error(`知识库「${base.name}」的上游标识不可用：请删除后重建`)
    err.status = 400
    throw err
  }
  return { base, slug }
}

/**
 * 按 workspace slug（或兼容本地 kbId）定位知识库。
 * 供 `/api/knowledge/workspaces/:slug/docs/:docId` 系列路由使用。
 */
function requireKnowledgeWorkspace(raw: unknown, root: string): {
  base: { id: string; name: string; upstreamSlug: string; createdAt: string }
  slug: string
} {
  const key = String(raw || '').trim()
  if (!key) {
    const err: any = new Error('缺少知识库标识')
    err.status = 400
    throw err
  }
  const db = openDatabase(resolveRoot(root))
  const byId = getKnowledgeBase(db, key)
  const base =
    byId || listKnowledgeBases(db).find((item) => baseSlugOf(item) === key) || null
  if (!base) {
    const err: any = new Error(`知识库不存在：${key}`)
    err.status = 404
    err.code = 'kb_not_found'
    throw err
  }
  const slug = baseSlugOf(base)
  if (!slug) {
    const err: any = new Error(`知识库「${base.name}」的上游标识不可用：请删除后重建`)
    err.status = 400
    throw err
  }
  return { base, slug }
}

function safeDecodeKnowledgeParam(raw: string, label: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    const err: any = new Error(`${label}编码无效`)
    err.status = 400
    throw err
  }
}

/**
 * 检索类路由的作用域解析：优先显式 kbId（人在界面上选的），
 * 其次 sessionId（Agent 工具带的会话标识 → 查会话选定的库）。
 *
 * 为什么 Agent 工具走 sessionId 而不是 kbId：工具 schema 里不能暴露库标识，
 * 否则模型就有了指向其它库的入口（规格「工具参数无法指向其它库」）。
 * 会话标识只是「哪个对话在问」，不构成越权——它由宿主注入，模型看不到也改不了。
 */
function resolveKnowledgeScope(
  input: { kbId?: unknown; sessionId?: unknown },
  root: string,
): { base: { id: string; name: string; upstreamSlug: string; createdAt: string }; slug: string } {
  const kbId = String(input?.kbId || '').trim()
  if (kbId) return requireKnowledgeBase(kbId, root)

  const sessionId = String(input?.sessionId || '').trim()
  if (!sessionId) {
    const err: any = new Error('缺少知识库标识：本次会话还没有选择知识库')
    err.status = 400
    err.code = 'kb_session_unset'
    throw err
  }
  const db = openDatabase(resolveRoot(root))
  const picked = getSessionKnowledgeSelection(db, sessionId)
  if (!picked) {
    const err: any = new Error('本次会话还没有选择知识库：请在会话头部选择，或告诉助手用哪个库')
    err.status = 400
    err.code = 'kb_session_unset'
    throw err
  }
  if (!picked.base) {
    /*
     * 选过但库被删了。必须与「还没选」分开：两种情况的下一步动作不同，
     * 而且用户界面上明明选过，说「你还没选」会让人以为自己点错了。
     */
    const err: any = new Error('本次会话选定的知识库已被删除：请在会话头部重新选择知识库')
    err.status = 400
    err.code = 'kb_session_gone'
    throw err
  }
  return requireKnowledgeBase(picked.kbId, root)
}

/** 知识库默认使用的上游对话模型。可在设置页改成别的 MiniMax 型号。 */
const KB_DEFAULT_LLM_MODEL = 'MiniMax-M3.1-Flash'

/**
 * 解析「推给上游的对话模型配置」：直接复用本应用已配好的 MiniMax 渠道。
 *
 * 为什么复用而不是让用户另填：用户在设置页只维护一套 MiniMax Key，
 * 知识库再要一份等于把同一个秘密存两处、且两处可能不同步。
 *
 * 返回 null 表示本应用还没有可用的 MiniMax 渠道 —— 此时不做代配，
 * 由界面提示用户去上游手工配置（spec：未配置即不存在感）。
 *
 * @returns {{ basePath: string, model: string, apiKey: string, tokenLimit: number, source: string } | null}
 */
function knowledgeLlmConfig(): {
  basePath: string
  model: string
  apiKey: string
  tokenLimit: number
  source: string
} | null {
  const s = getAppSettings()
  const provider = s.providers.find((p) => p.kind === 'minimax')
  if (!provider) return null
  const key = providerKey(provider)
  if (!key) return null
  const basePath = String(provider.baseUrl || 'https://api.minimaxi.com/v1').replace(/\/+$/, '')
  // 模型名可由知识库设置覆盖；缺省用验证过输出干净的那个型号
  const model = String(s.knowledge?.llmModel || '').trim() || KB_DEFAULT_LLM_MODEL
  return {
    basePath,
    model,
    apiKey: key,
    tokenLimit: 245760,
    source: provider.id,
  }
}
/** 多渠道全量模型动态缓存（内存 + 磁盘 TTL + SWR 后台刷新） */
const providerCatalogCache = createProviderCatalogCache({
  getRootDir: () => resolveRoot(appRoot || process.cwd()),
  resolveApiKey: (p) => providerKey(p as Provider),
})

/** 读取 SQLite 持久化设置（不含渠道动态同步模型；供保存与 Key 解析使用） */
function getPersistedAppSettings(): AppSettings {
  try {
    if (!settingsReady) {
      dbPath(resolveRoot(appRoot || process.cwd()))
      settingsReady = true
    }
    const raw = getSetting('app')
    const base = normalizeSettings(raw)
    const normalized = repairVisionBinding(base)
    // 预设迁移只落盘一次；之后用户删掉的预设不会被反复加回来。
    // 自愈修掉坏绑定时也顺手落盘，避免每次启动都重算。
    const migrated = (Number(raw?.presetsVersion) || 1) < CURRENT_PRESETS_VERSION
    if (migrated || normalized !== base) {
      try {
        setSetting('app', normalized)
      } catch {
        /* 只读环境忽略，内存里仍可用 */
      }
    }
    return normalized
  } catch {
    return repairVisionBinding(normalizeSettings(null))
  }
}

function mergeCatalogModelsIntoSettings(base: AppSettings, catalogModels: ModelEntry[]): AppSettings {
  if (!catalogModels.length) return base
  const merged = mergePersistedAndCatalogModels(base.models || [], catalogModels) as ModelEntry[]
  return { ...base, models: merged }
}

/** 同步版有效设置：持久化模型 + 内存/磁盘缓存中的渠道全量模型（0 网络阻塞） */
function getAppSettings(): AppSettings {
  const base = getPersistedAppSettings()
  const cached = providerCatalogCache.getCachedModelsSync(base.providers || []) as ModelEntry[]
  return mergeCatalogModelsIntoSettings(base, cached)
}

/** 异步版有效设置：触发多渠道 TTL 缓存/后台异步刷新并与用户自定义模型合并去重 */
async function getAppSettingsWithCatalog(
  opts: { forceRefresh?: boolean; waitMs?: number } = {},
): Promise<AppSettings> {
  const base = getPersistedAppSettings()
  const synced = (await providerCatalogCache.syncProviders(base.providers || [], {
    force: Boolean(opts.forceRefresh),
    waitMs: opts.waitMs,
  })) as ModelEntry[]
  return mergeCatalogModelsIntoSettings(base, synced)
}

/** keyAvailable 是响应期派生字段，不能写回设置库 */
function stripKeyState(p: Provider): Provider {
  const next = { ...p }
  delete next.keyAvailable
  return next
}

type EnrichedModelEntry = Omit<ModelEntry, 'caps'> & StandardModelMeta

/** 计算单条模型的标准化元数据字段（只读派生，零明文密钥） */
function enrichModelEntry(m: ModelEntry, providers: Provider[]): EnrichedModelEntry {
  const provider = providers.find((p) => p.id === m.provider)
  const hasOwnKey = Boolean(String(provider?.apiKey || '').trim())
  const hasCredential = Boolean(provider && (providerKey(provider) || isPlatformManagedProvider(provider)))
  const isRemoteHosted = Boolean(provider && remoteBillingBase() && provider.kind === 'apimart')
  const isLocalFree = Boolean(
    provider &&
      ((provider as any).local === true ||
        (provider as any).isFree === true ||
        (provider as any).free === true ||
        isMockTextProvider(provider, m)),
  )
  const billingMode = isLocalFree ? 'free' : hasOwnKey ? 'byok' : 'platform'
  return {
    ...m,
    ...buildStandardModelMeta(m, provider, {
      isRunnable: isRunnableModel(m),
      hasCredential,
      isRemoteHosted,
      isLocalFree,
      isByok: hasOwnKey,
      billingMode,
    }),
  }
}

/** 设置页状态条只需要“有没有 Key”，不回传 Key 本身；同时补齐模型统一标准化元数据 */
function withKeyStatus(s: AppSettings): AppSettings & { models: EnrichedModelEntry[] } {
  // 先算一遍环境兜底：设置页据此提示「这一项由 .env 提供」，
  // 否则表单显示「关闭」而运行时却可用，用户无从判断该改哪一边。
  const envApplied = applyCreativeEnvDefaults(normalizeCreativeSettings(s.creative), process.env)
  const providers = s.providers || []
  return {
    ...s,
    providers: providers.map((p) => ({
      ...p,
      keyAvailable: Boolean(providerKey(p) || isPlatformManagedProvider(p)),
    })),
    models: (s.models || []).map((m) => enrichModelEntry(m, providers)),
    // 创意配置里的 DTK Key 同样只回「有没有」
    creative: redactCreativeSettings(normalizeCreativeSettings(s.creative)) as AppSettings['creative'],
    // 环境兜底来源作为独立字段回传，不混进 creative（它会被整体回写进设置库）
    creativeFromEnv: envApplied.fromEnv,
    // 在线素材来源的 Key 也不回传原文
    stock: redactStockSettings(s.stock) as AppSettings['stock'],
    // 知识库 Key 同理；环境兜底的来源单独标出，避免用户分不清该改哪边
    knowledge: redactKbSettings(s.knowledge, process.env) as unknown as AppSettings['knowledge'],
  } as AppSettings & { models: EnrichedModelEntry[] }
}

/**
 * 普通会员（非管理员）创作画布只读设置视图：
 * 保留模型目录、默认路由、环节预算、定价和自定义音色等创作必需元数据，
 * 彻底清除所有明文 apiKey、渠道密钥、上游地址和服务器磁盘路径。
 */
function redactSettingsForMember(s: AppSettings): AppSettings & { models: EnrichedModelEntry[] } {
  const safe = withKeyStatus(s) as any
  const stockRaw = safe.stock && typeof safe.stock === 'object' ? safe.stock : {}
  const stockSanitized: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(stockRaw)) {
    if (v && typeof v === 'object') {
      stockSanitized[k] = {
        ...(v as Record<string, unknown>),
        apiKey: '',
        baseUrl: '',
      }
    } else {
      stockSanitized[k] = v
    }
  }
  const creativeRaw = safe.creative && typeof safe.creative === 'object' ? safe.creative : undefined
  const creativeSanitized = creativeRaw
    ? {
        ...creativeRaw,
        ingest: creativeRaw.ingest
          ? {
              ...creativeRaw.ingest,
              dtk: creativeRaw.ingest.dtk
                ? {
                    ...creativeRaw.ingest.dtk,
                    baseUrl: '',
                    apiKey: '',
                  }
                : undefined,
            }
          : undefined,
      }
    : undefined
  const kbSanitized =
    safe.knowledge && typeof safe.knowledge === 'object'
      ? {
          ...safe.knowledge,
          baseUrl: '',
          apiKey: '',
        }
      : undefined
  return {
    providers: safe.providers.map((p: Provider) => ({
      id: p.id,
      label: p.label,
      kind: p.kind,
      baseUrl: '',
      apiKey: '',
      ...(p.caps ? { caps: p.caps } : {}),
      ...((p as any).enabled === false ? { enabled: false } : {}),
      keyAvailable: Boolean(p.keyAvailable),
    })),
    models: safe.models,
    defaults: safe.defaults,
    stageModels: safe.stageModels,
    stageMaxTokens: safe.stageMaxTokens,
    pricing: safe.pricing,
    agentLimits: safe.agentLimits,
    agentHostMode: safe.agentHostMode,
    customVoices: safe.customVoices,
    creative: creativeSanitized,
    stock: stockSanitized as AppSettings['stock'],
    knowledge: kbSanitized as AppSettings['knowledge'],
    lipSync: safe.lipSync
      ? {
          provider: safe.lipSync.provider || 'off',
          ...(safe.lipSync.pricePerSecond !== undefined ? { pricePerSecond: safe.lipSync.pricePerSecond } : {}),
        }
      : undefined,
    apiKey: '',
    rules: safe.rules,
    skillsMigrated: safe.skillsMigrated,
    presetsVersion: safe.presetsVersion,
  }
}

/**
 * 设置变更的原因。
 *
 * 消费者据此决定要不要重启宿主：模型表与专家 preset 都是启动期读入的，
 * 而技能包正文由宿主的文件监听热生效——技能集合变化只需重建专家技能根，
 * 重启一次纯属浪费（还会打断进行中的会话）。
 */
export type SettingsChangeReason = 'settings' | 'experts' | 'skills'

/** 设置保存后的通知钩子：创意会话要在模型表/专家/技能变化时重写宿主配置 */
let settingsChangedHook: ((info: { reason: SettingsChangeReason }) => void) | null = null

/** 注册设置变更钩子（进程内只有一个消费者，后注册覆盖） */
export function onSettingsChanged(hook: ((info: { reason: SettingsChangeReason }) => void) | null) {
  settingsChangedHook = hook
}

/**
 * 通知一次设置变更。
 *
 * 统一入口而不是在每个路由里直接调用钩子：钩子的 null 判断与异常吞掉
 * 都要一致，否则某条路径上「保存成功但没同步」会变成静默失效。
 */
function notifySettingsChanged(reason: SettingsChangeReason) {
  try {
    settingsChangedHook?.({ reason })
  } catch {
    /* 钩子失败不影响保存本身 */
  }
}

function saveAppSettings(patch: Partial<AppSettings>): AppSettings {
  dbPath(resolveRoot(appRoot || process.cwd()))
  settingsReady = true
  const cur = getPersistedAppSettings()
  const persistedKeys = new Set((cur.models || []).map((m) => m.key))
  const sanitizeModelsForPersist = (list: ModelEntry[]) =>
    list
      .filter((m) => {
        if (!m || typeof m !== 'object') return false
        // 前端从 GET /api/settings 回传的未修改动态缓存条目不固化进 SQLite，
        // 避免清空某渠道 Key 后僵尸模型残留；若用户编辑过该条目或本来就是手工模型则保留。
        if (m.catalogSynced === true && !persistedKeys.has(m.key) && providerCatalogCache.isUnmodifiedDynamicModel(m)) {
          return false
        }
        return true
      })
      .map((m) => stripDerivedModelMeta(m))
  const next: AppSettings = {
    providers: Array.isArray(patch.providers) ? patch.providers.map(stripKeyState) : cur.providers,
    models: Array.isArray(patch.models)
      ? sanitizeModelsForPersist(patch.models)
      : cur.models.map((m) => stripDerivedModelMeta(m)),
    defaults: { ...cur.defaults, ...(patch.defaults || {}) },
    // 设置页提交完整映射：整体替换才能清空某个环节；patch 省略时保留原值
    stageModels:
      patch.stageModels !== undefined
        ? normalizeStageModels(patch.stageModels)
        : normalizeStageModels(cur.stageModels),
    // 输出上限同样整体替换：设置页清空某个环节就回到「渠道默认」
    stageMaxTokens:
      patch.stageMaxTokens !== undefined
        ? normalizeStageMaxTokens(patch.stageMaxTokens)
        : normalizeStageMaxTokens(cur.stageMaxTokens),
    pricing: { ...(cur.pricing || {}), ...(patch.pricing || {}) },
    agentLimits: normalizeAgentLimits({ ...(cur.agentLimits || {}), ...(patch.agentLimits || {}) }),
    agentHostMode:
      patch.agentHostMode !== undefined
        ? normalizeAgentHostMode(patch.agentHostMode)
        : normalizeAgentHostMode(cur.agentHostMode),
    lipSync: patch.lipSync !== undefined ? normalizeLipSyncSettings(patch.lipSync) : normalizeLipSyncSettings(cur.lipSync),
    customVoices: patch.customVoices !== undefined ? normalizeCustomVoices(patch.customVoices) : normalizeCustomVoices(cur.customVoices),
    // 创意配置：请求里带了就以请求为准（可整体覆盖），没带就保留原值。
    // DTK Key 回读时被脱敏成空串，保存时不能因此把它清掉。
    creative:
      patch.creative !== undefined
        ? normalizeCreativeSettings({
            ...patch.creative,
            ingest: {
              ...(patch.creative as CreativeSettings)?.ingest,
              dtk: {
                ...(patch.creative as CreativeSettings)?.ingest?.dtk,
                apiKey:
                  String((patch.creative as CreativeSettings)?.ingest?.dtk?.apiKey || '').trim() ||
                  String(cur.creative?.ingest?.dtk?.apiKey || ''),
              },
            },
          })
        : normalizeCreativeSettings(cur.creative),
    // 在线素材：请求里没带就保留原值；Key 回读被脱敏成空串，合并时保留旧 Key
    stock:
      patch.stock !== undefined
        ? mergeStockSettings(cur.stock, patch.stock)
        : normalizeStockSettings(cur.stock),
    // 知识库同理：脱敏后的空 Key 不能把已保存的 Key 清掉
    knowledge:
      patch.knowledge !== undefined
        ? mergeKbSettings(cur.knowledge, patch.knowledge)
        : normalizeKbSettings(cur.knowledge),
    apiKey: typeof patch.apiKey === 'string' ? patch.apiKey : cur.apiKey,
    rules: { ...cur.rules, ...(patch.rules || {}) },
    skillsMigrated:
      typeof patch.skillsMigrated === 'boolean' ? patch.skillsMigrated : cur.skillsMigrated,
    presetsVersion: CURRENT_PRESETS_VERSION,
  }
  setSetting('app', next)
  voiceCache.clear()
  // 模型表变了要同步给创意会话宿主，否则它的模型选择器还停在旧列表
  notifySettingsChanged('settings')
  return next
}

/** 保存设置并立即刷新变更/新增渠道的模型目录缓存，返回合并后的最新设置 */
async function saveAppSettingsAndRefresh(patch: Partial<AppSettings>): Promise<AppSettings> {
  const prevProviders = getPersistedAppSettings().providers || []
  const saved = saveAppSettings(patch)
  const synced = (await providerCatalogCache.refreshAfterSettingsSave(
    prevProviders,
    saved.providers || [],
  )) as ModelEntry[]
  notifySettingsChanged('settings')
  return mergeCatalogModelsIntoSettings(saved, synced)
}

/** 按能力取模型条目：显式 key > 显式上游模型名 > 该能力默认 > 该能力第一条 */
const LEGACY_NO_REF_IMAGE_MODEL_RE = /^dall-e-[23](?:\b|[-_]|$)/i
const MODERN_REF_IMAGE_MODEL_RE = /(?:gpt-image|seedream|nano-banana|flux|qwen-image)/i

function sortImageRefFallbackModels(models: ModelEntry[]): ModelEntry[] {
  return [...models].sort((a, b) => {
    const aName = String(a.model || '')
    const bName = String(b.model || '')
    const score = (name: string) => {
      if (LEGACY_NO_REF_IMAGE_MODEL_RE.test(name)) return 2
      if (MODERN_REF_IMAGE_MODEL_RE.test(name)) return 0
      return 1
    }
    return score(aName) - score(bName)
  })
}

function pickModel(cap: Cap, keyOverride?: string): { entry?: ModelEntry; provider?: Provider } {
  const s = getAppSettings()
  const key = String(keyOverride || '').trim()
  // 生图族由 modelHasCap 统一：image / view 任一声明都算数，
  // 所以主声明为另一个生图能力的 key 在这里也能精确命中，不会回落默认位。
  const usable = (m: ModelEntry) => modelHasCap(m, cap) && isRunnableModel(m)
  let byUpstream: ModelEntry | undefined
  if (key) {
    const matches = s.models.filter((m) => String(m.model || '') === key && usable(m))
    if (matches.length) {
      byUpstream = matches.find((m) => m.key === s.defaults[cap]) || matches[0]
    }
  }
  const fallbackPool =
    cap === 'image' || cap === 'view' ? sortImageRefFallbackModels(s.models.filter(usable)) : s.models.filter(usable)
  const entry =
    (key && s.models.find((m) => m.key === key && usable(m))) ||
    byUpstream ||
    s.models.find((m) => m.key === s.defaults[cap] && usable(m)) ||
    fallbackPool[0]
  const provider = entry ? s.providers.find((p) => p.id === entry.provider) : undefined
  return { entry, provider }
}

/** 音频/配音模型解析：支持显式 modelKey / voiceKey / 上游模型名，未传优雅回落全局默认 */
function pickAudioModel(keyOrModel?: string): { entry?: ModelEntry; provider?: Provider } {
  return pickModel('audio', keyOrModel)
}

/** 角色面部微调模型选择：必须可运行且支持参考图编辑 */
function pickFaceRefineModel(keyOverride?: string): {
  entry?: ModelEntry
  provider?: Provider
  error?: { status: number; kind: string; message: string }
} {
  const s = getAppSettings()
  const key = String(keyOverride || '').trim()
  const providerOf = (m?: ModelEntry) => (m ? s.providers.find((p) => p.id === m.provider) : undefined)
  const acceptsRef = (m: ModelEntry, p?: Provider) => {
    if (LEGACY_NO_REF_IMAGE_MODEL_RE.test(String(m.model || ''))) return false
    const kind = p?.kind || 'ark'
    return kind === 'apimart' ? m.features?.imageRef !== 'none' : kind === 'ark' || kind === 'ark-plan'
  }

  if (key) {
    const imageModels = s.models.filter((m) => modelHasCap(m, 'image'))
    const byUpstream = imageModels.filter((m) => String(m.model || '') === key)
    const entry =
      imageModels.find((m) => m.key === key) ||
      byUpstream.find((m) => m.key === s.defaults.view || m.key === s.defaults.image) ||
      byUpstream[0]
    if (!entry) {
      return {
        error: {
          status: 400,
          kind: 'model-not-found',
          message: `未找到指定的图像模型「${key}」，请到设置页检查模型配置`,
        },
      }
    }
    const provider = providerOf(entry)
    if (!isRunnableModel(entry)) {
      return {
        entry,
        provider,
        error: {
          status: 400,
          kind: 'unsupported',
          message: `模型「${entry.label}」尚未接入运行时`,
        },
      }
    }
    if (!acceptsRef(entry, provider)) {
      return {
        entry,
        provider,
        error: {
          status: 400,
          kind: 'unsupported',
          message: `模型「${entry.label}」不支持参考图编辑，请换一个支持图生图/参考图的模型`,
        },
      }
    }
    return { entry, provider }
  }

  const usable = sortImageRefFallbackModels(s.models.filter((m) => modelHasCap(m, 'image') && isRunnableModel(m)))
  const candidates: (ModelEntry | undefined)[] = [
    usable.find((m) => m.key === s.defaults.view),
    usable.find((m) => m.key === s.defaults.image),
    ...usable,
  ]
  for (const m of candidates) {
    if (!m) continue
    const p = providerOf(m)
    if (acceptsRef(m, p)) return { entry: m, provider: p }
  }
  const fallback = usable[0]
  if (!fallback) {
    return {
      error: {
        status: 400,
        kind: 'no-image-model',
        message: '没有可用的图像模型，请到设置页配置支持参考图的生图模型',
      },
    }
  }
  return {
    entry: fallback,
    provider: providerOf(fallback),
    error: {
      status: 400,
      kind: 'unsupported',
      message: `模型「${fallback.label}」不支持参考图编辑，请换一个支持图生图/参考图的模型`,
    },
  }
}

/** 读取面部微调底图字节（支持站内项目媒体 / generated / creative / dataURL / http(s)） */
async function loadFaceRefineSourceImage(
  sourceImageUrl: string,
  root: string,
  signal?: AbortSignal,
): Promise<{ bytes: Buffer; mime: string; ext: string; dataUrl: string }> {
  const s = String(sourceImageUrl || '').trim()
  if (s.startsWith('data:')) {
    const parsed = parseImageDataUrl(s)
    if (parsed.bytes.length > MAX_REF_BYTES) {
      throw new FaceRefineParamError('原图超过 30MB 上限')
    }
    return { ...parsed, dataUrl: s }
  }
  if (/^https?:\/\//i.test(s)) {
    const lt = linkedTimeout(signal, SEEDREAM_DOWNLOAD_TIMEOUT_MS)
    try {
      const r = await fetch(s, { signal: lt.signal })
      if (!r.ok) {
        throw new FaceRefineParamError(`无法读取原图（HTTP ${r.status}）`)
      }
      const bytes = Buffer.from(await r.arrayBuffer())
      if (!bytes.length) throw new FaceRefineParamError('原图内容为空')
      if (bytes.length > MAX_REF_BYTES) throw new FaceRefineParamError('原图超过 30MB 上限')
      const ct = String(r.headers.get('content-type') || '').toLowerCase()
      const probed = probeImageSize(bytes)
      const ext =
        probed?.format === 'jpeg' || /jpe?g/.test(ct)
          ? 'jpg'
          : probed?.format === 'webp' || /webp/.test(ct)
            ? 'webp'
            : 'png'
      const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`
      return { bytes, mime, ext, dataUrl: `data:${mime};base64,${bytes.toString('base64')}` }
    } catch (e) {
      if (e instanceof FaceRefineParamError) throw e
      throw new FaceRefineParamError(`下载原图失败：${(e as Error)?.message || String(e)}`)
    } finally {
      lt.dispose()
    }
  }

  let localFile = localFileForRef(s, root)
  if (!localFile && s.startsWith('/creative/')) {
    try {
      const candidate = resolveCreativeFile(root, decodeURIComponent(s.split('?')[0]))
      if (fs.existsSync(candidate)) localFile = candidate
    } catch {
      /* 非法或越界路径 */
    }
  }
  if (!localFile || !fs.existsSync(localFile)) {
    throw new FaceRefineParamError(`原图不存在：${s}`)
  }
  const st = fs.statSync(localFile)
  if (st.size <= 0) throw new FaceRefineParamError('原图文件为空')
  if (st.size > MAX_REF_BYTES) throw new FaceRefineParamError('原图超过 30MB 上限')
  const bytes = fs.readFileSync(localFile)
  const probed = probeImageSize(bytes)
  const fileExt = path.extname(localFile).slice(1).toLowerCase()
  const ext =
    probed?.format === 'jpeg' || fileExt === 'jpg' || fileExt === 'jpeg'
      ? 'jpg'
      : probed?.format === 'webp' || fileExt === 'webp'
        ? 'webp'
        : 'png'
  const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`
  return { bytes, mime, ext, dataUrl: `data:${mime};base64,${bytes.toString('base64')}` }
}

type VideoPick = {
  entry?: ModelEntry
  provider?: Provider
  error?: 'model-key-not-found' | 'video-ref-unsupported'
}

/**
 * 视频族解析：显式 key 或上游模型名在 video / videoRef 两族里精确命中，找不到就报错，
 * 不静默换成另一档。视频参考还必须由条目显式声明 supportsVideoRef。
 */
function pickVideoModel(
  keyOverride?: string,
  opts: { needVideoRef?: boolean; refMode?: boolean } = {},
): VideoPick {
  const s = getAppSettings()
  const key = String(keyOverride || '').trim()
  const family = s.models.filter(
    (m) =>
      (modelHasCap(m, 'video') || modelHasCap(m, 'videoRef')) &&
      isRunnableModel(m),
  )
  const withProvider = (entry: ModelEntry): VideoPick => ({
    entry,
    provider: s.providers.find((p) => p.id === entry.provider),
  })
  if (key) {
    const defCap: Cap = opts.refMode ? 'videoRef' : 'video'
    const byModel = family.filter((m) => String(m.model || '') === key)
    const entry =
      family.find((m) => m.key === key) ||
      byModel.find((m) => m.key === s.defaults[defCap]) ||
      byModel[0]
    if (!entry) return { error: 'model-key-not-found' }
    if (opts.needVideoRef && !modelHasCap(entry, 'videoRef')) {
      return { ...withProvider(entry), error: 'video-ref-unsupported' }
    }
    return withProvider(entry)
  }
  const cap: Cap = opts.refMode ? 'videoRef' : 'video'
  const entry =
    family.find((m) => m.key === s.defaults[cap] && modelHasCap(m, cap)) ||
    family.find((m) => modelHasCap(m, cap)) ||
    (opts.refMode ? family.find((m) => modelHasCap(m, 'video')) : undefined)
  if (!entry) return { error: 'model-key-not-found' }
  if (opts.needVideoRef && !modelHasCap(entry, 'videoRef')) {
    return { ...withProvider(entry), error: 'video-ref-unsupported' }
  }
  return withProvider(entry)
}

function providerBaseUrl(provider?: Provider): string {
  if (provider?.kind === 'apimart') {
    return resolveApimartBaseUrl(provider.baseUrl)
  }
  return String(provider?.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/+$/, '')
}

/** 文本族：text / textPro 只是档位，手选时两族都算合法 */
const isTextCap = (cap: Cap) => cap === 'text' || cap === 'textPro'
const hasTextCap = (m: ModelEntry) => modelHasCap(m, 'text') || modelHasCap(m, 'textPro')

/** 非对话旧补全模型（如 babbage-002 / davinci-002 / text-davinci-* / curie / ada），绝不作为文本对话兜底 */
const LEGACY_COMPLETION_MODEL_RE =
  /(?:^|[/:])(?:text-(?:davinci|curie|babbage|ada)(?:[-_.]\w+)?|(?:babbage|davinci|curie|ada)(?:-\d{3})?)$/i

function isLegacyCompletionModel(m: ModelEntry): boolean {
  const name = String(m.model || '').trim()
  if (name && LEGACY_COMPLETION_MODEL_RE.test(name)) return true
  const key = String(m.key || '').trim()
  if (!name && key && LEGACY_COMPLETION_MODEL_RE.test(key)) return true
  return false
}

const isUsableChatTextModel = (m: ModelEntry) =>
  hasTextCap(m) && isRunnableModel(m) && !isLegacyCompletionModel(m)

const PREFERRED_TEXT_FALLBACK_PATTERNS: RegExp[] = [
  /gemini[-_.]?2\.5[-_.]?flash/i,
  /gemini[-_.]?2(?:\.\d+)?/i,
  /gemini/i,
  /gpt[-_.]?4o[-_.]?mini/i,
  /gpt[-_.]?4o/i,
  /gpt[-_.]?5/i,
  /gpt[-_.]?4/i,
  /claude/i,
  /deepseek/i,
  /qwen/i,
  /doubao/i,
]

function preferredTextFallbackRank(m: ModelEntry): number {
  const name = String(m.model || m.key || '').trim()
  for (let i = 0; i < PREFERRED_TEXT_FALLBACK_PATTERNS.length; i++) {
    if (PREFERRED_TEXT_FALLBACK_PATTERNS[i].test(name)) return i
  }
  return PREFERRED_TEXT_FALLBACK_PATTERNS.length
}

function pickPreferredFallbackTextModel(models: ModelEntry[], preferredCap?: Cap): ModelEntry | undefined {
  const pool = models.filter((m) => isUsableChatTextModel(m) && (!preferredCap || modelHasCap(m, preferredCap)))
  if (!pool.length) return undefined
  let best = pool[0]
  let bestRank = preferredTextFallbackRank(best)
  for (let i = 1; i < pool.length; i++) {
    const r = preferredTextFallbackRank(pool[i])
    if (r < bestRank) {
      best = pool[i]
      bestRank = r
    }
  }
  return best
}

type TextPick = {
  entry?: ModelEntry
  provider?: Provider
  error?: 'model-key-not-found' | 'no-text-model'
}

/**
 * 文本模型解析。
 * 显式 modelKey 必须是 text/textPro 里真实存在的可用对话模型键，找不到就报错 —— 不静默换成别的模型。
 * 不带 modelKey 时保留旧档位：defaults.text / defaults.textPro，再按现代对话模型优先级安全回落。
 */
function pickTextModel(keyOverride?: string, tier: 'lite' | 'pro' = 'lite'): TextPick {
  const s = getAppSettings()
  const key = String(keyOverride || '').trim()
  const usable = isUsableChatTextModel
  if (key) {
    const normalizedKey = key.startsWith('sb/') ? key.slice(3) : key
    const entry = s.models.find((m) => (m.key === key || m.key === normalizedKey) && usable(m))
    if (!entry) return { error: 'model-key-not-found' }
    return { entry, provider: s.providers.find((p) => p.id === entry.provider) }
  }
  const cap: Cap = tier === 'pro' ? 'textPro' : 'text'
  const entry =
    s.models.find((m) => m.key === s.defaults[cap] && usable(m)) ||
    pickPreferredFallbackTextModel(s.models, cap) ||
    pickPreferredFallbackTextModel(s.models)
  if (!entry) return { error: 'no-text-model' }
  return { entry, provider: s.providers.find((p) => p.id === entry.provider) }
}

/**
 * 统一文本请求模型覆盖解析：
 * 1) 显式 modelKey（应用内键，兼容 sb/<key>）
 * 2) 显式 model（非 lite/pro 时按应用内键或上游模型名精确匹配，找不到报错）
 * 3) 未指定具体模型时，按 model/tier 档位（lite/pro）优雅回落全局默认
 */
function pickTextModelByRequest(modelKey?: unknown, model?: unknown, tierHint?: unknown): TextPick {
  const key = String(modelKey || '').trim()
  if (key) return pickTextModel(key, 'lite')
  const rawModel = String(model || '').trim()
  if (rawModel && rawModel !== 'lite' && rawModel !== 'pro') {
    const s = getAppSettings()
    const usable = isUsableChatTextModel
    const stripped = rawModel.startsWith('sb/') ? rawModel.slice(3) : rawModel
    const byKey = s.models.find((m) => (m.key === rawModel || m.key === stripped) && usable(m))
    if (byKey) return { entry: byKey, provider: s.providers.find((p) => p.id === byKey.provider) }
    const byUpstream = s.models.filter((m) => String(m.model || '') === rawModel && usable(m))
    if (byUpstream.length) {
      const defText = String(s.defaults.text || '')
      const defPro = String(s.defaults.textPro || '')
      const entry =
        byUpstream.find((m) => m.key === defText) ||
        byUpstream.find((m) => m.key === defPro) ||
        byUpstream[0]
      return { entry, provider: s.providers.find((p) => p.id === entry.provider) }
    }
    return { error: 'model-key-not-found' }
  }
  const tier: 'lite' | 'pro' = rawModel === 'pro' || String(tierHint || '').trim() === 'pro' ? 'pro' : 'lite'
  return pickTextModel('', tier)
}

type VisionPick = {
  entry?: ModelEntry
  provider?: Provider
  error?: 'model-key-not-found' | 'no-vision-model' | 'no-video-vision-model'
}

/** 视觉模型解析：只认 cap=vision，显式 key 找不到就报错，不静默换文本模型 */
/**
 * 按「上游模型名」解析视觉模型。
 *
 * 外部 CLI 只知道自己配置里写的模型名（如 `gpt-5.1`），拿不到应用内的模型键。
 * 这里按 `entry.model` 精确匹配，同一模型名出现在多个渠道时优先默认视觉渠道，
 * 其次第一个可用的。匹配不到再退到键匹配，避免兼容性问题。
 */
function pickVisionModelByUpstreamName(name: string): VisionPick {
  const wanted = String(name || '').trim()
  if (!wanted) return { error: 'model-key-not-found' }
  const s = getAppSettings()
  const usable = (m: ModelEntry) => modelHasCap(m, 'vision') && isRunnableModel(m)
  const candidates = s.models.filter((m) => usable(m) && String(m.model || '') === wanted)
  if (!candidates.length) {
    // 也可能传的就是应用内键
    return pickVisionModel(wanted)
  }
  const defaultKey = String(s.defaults.vision || '')
  const entry = candidates.find((m) => m.key === defaultKey) || candidates[0]
  return { entry, provider: s.providers.find((p) => p.id === entry.provider) }
}

/**
 * 反推面板的候选视觉模型。
 *
 * 只列声明了 vision 且 runnable 的模型，标出是否等于默认路由的选择。
 * 不回传 Key、不回传渠道凭据，补齐统一标准化渠道与能力元数据。
 */
function listVisionModelOptions() {
  const s = getAppSettings()
  const usable = (m: ModelEntry) => modelHasCap(m, 'vision') && isRunnableModel(m)
  const def = String(s.defaults.vision || '')
  return s.models.filter(usable).map((m) => {
    const enriched = enrichModelEntry(m, s.providers || [])
    return {
      key: m.key,
      label: m.label || m.model,
      model: m.model,
      provider: enriched.providerLabel,
      providerId: enriched.providerId,
      providerLabel: enriched.providerLabel,
      providerKind: enriched.providerKind,
      caps: enriched.caps,
      isAvailable: enriched.isAvailable,
      ...(enriched.pricing ? { pricing: enriched.pricing } : {}),
      ...(enriched.pricingByCap ? { pricingByCap: enriched.pricingByCap } : {}),
      isDefault: m.key === def,
    }
  })
}

function pickVisionModel(keyOverride?: string): VisionPick {
  const s = getAppSettings()
  const key = String(keyOverride || '').trim()
  const usable = (m: ModelEntry) => modelHasCap(m, 'vision') && isRunnableModel(m)
  if (key) {
    const entry = s.models.find((m) => m.key === key && usable(m))
    if (!entry) return { error: 'model-key-not-found' }
    return { entry, provider: s.providers.find((p) => p.id === entry.provider) }
  }
  const entry =
    s.models.find((m) => m.key === s.defaults.vision && usable(m)) || s.models.find(usable)
  if (!entry) return { error: 'no-vision-model' }
  return { entry, provider: s.providers.find((p) => p.id === entry.provider) }
}

/** 按上游模型名或应用键解析视频理解模型 */
function pickVideoVisionModelByUpstreamName(name: string): VisionPick {
  const wanted = String(name || '').trim()
  if (!wanted) return { error: 'model-key-not-found' }
  const s = getAppSettings()
  const usable = (m: ModelEntry) => modelHasCap(m, 'videoVision') && isRunnableModel(m)
  const candidates = s.models.filter((m) => usable(m) && String(m.model || '') === wanted)
  if (!candidates.length) {
    return pickVideoVisionModel(wanted)
  }
  const defaultKey = String(s.defaults.videoVision || '')
  const entry = candidates.find((m) => m.key === defaultKey) || candidates[0]
  return { entry, provider: s.providers.find((p) => p.id === entry.provider) }
}

/** 视频理解只认 cap=videoVision；本地文件不能直接交给远端模型，由调用方回退关键帧。 */
function pickVideoVisionModel(keyOverride?: string): VisionPick {
  const s = getAppSettings()
  const key = String(keyOverride || '').trim()
  const usable = (m: ModelEntry) => modelHasCap(m, 'videoVision') && isRunnableModel(m)
  if (key) {
    const entry = s.models.find((m) => m.key === key && usable(m))
    if (!entry) return { error: 'model-key-not-found' }
    return { entry, provider: s.providers.find((p) => p.id === entry.provider) }
  }
  const entry =
    s.models.find((m) => m.key === s.defaults.videoVision && usable(m)) || s.models.find(usable)
  if (!entry) return { error: 'no-video-vision-model' }
  return { entry, provider: s.providers.find((p) => p.id === entry.provider) }
}

/**
 * /api/video/analyze 模型解析：
 * - 显式传入 modelKey / model 时，在 videoVision / vision / text / textPro 可运行模型中精确命中，
 *   找不到即报 model-key-not-found，避免显式覆盖被默许回退吞掉；
 * - 未传时优雅回落默认顺序：videoVision -> vision -> text。
 */
function pickVideoAnalyzeModel(modelKey?: unknown, model?: unknown): {
  entry?: ModelEntry
  provider?: Provider
  error?: 'model-key-not-found' | 'no-model'
} {
  const s = getAppSettings()
  const eligible = (m: ModelEntry) =>
    isRunnableModel(m) && (modelHasCap(m, 'videoVision') || modelHasCap(m, 'vision') || hasTextCap(m))
  const key = String(modelKey || '').trim()
  const rawModel = String(model || '').trim()
  if (key) {
    const entry = s.models.find((m) => m.key === key && eligible(m))
    if (!entry) return { error: 'model-key-not-found' }
    return { entry, provider: s.providers.find((p) => p.id === entry.provider) }
  }
  if (rawModel) {
    const byKey = s.models.find((m) => m.key === rawModel && eligible(m))
    if (byKey) return { entry: byKey, provider: s.providers.find((p) => p.id === byKey.provider) }
    const candidates = s.models.filter((m) => String(m.model || '') === rawModel && eligible(m))
    if (!candidates.length) return { error: 'model-key-not-found' }
    const rank = (m: ModelEntry) => {
      if (m.key === s.defaults.videoVision) return 0
      if (modelHasCap(m, 'videoVision')) return 1
      if (m.key === s.defaults.vision) return 2
      if (modelHasCap(m, 'vision')) return 3
      if (m.key === s.defaults.text) return 4
      return 5
    }
    candidates.sort((a, b) => rank(a) - rank(b))
    const entry = candidates[0]
    return { entry, provider: s.providers.find((p) => p.id === entry.provider) }
  }
  let picked = pickModel('videoVision')
  if (!picked.provider || !picked.entry) picked = pickModel('vision')
  if (!picked.provider || !picked.entry) picked = pickModel('text')
  if (!picked.provider || !picked.entry) return { error: 'no-model' }
  return picked
}

/** 渠道 Key：与 guard.mjs 共享唯一 resolveProviderCredential，彻底消除口径分裂 */
function providerKey(p?: Provider): string {
  const target: Provider = p || { id: 'ark', label: 'ark', kind: 'ark', baseUrl: '' }
  return resolveProviderCredential(target, {
    blockRemoteApimartEnv: Boolean(remoteBillingBase()),
    legacyArkApiKey: target.kind === 'ark' ? String(getPersistedAppSettings().apiKey || '').trim() : undefined,
  }).apiKey
}

/** DeepSeek Flash 的模型 ID 在官方渠道是 deepseek-flash，在 Agent Plan 是 deepseek-v4-flash */
function isDeepSeekFlash(provider: Provider | undefined, model: string): boolean {
  if (!/^deepseek-(?:v[\d.]+-)?flash(?:$|[-.])/i.test(String(model || '').trim())) return false
  return (
    provider?.id === 'ark-plan' ||
    provider?.id === 'deepseek' ||
    /deepseek\.com/i.test(String(provider?.baseUrl || ''))
  )
}

/**
 * DeepSeek Flash 混合推理：普通文本默认开思考，JSON / 工具协议默认关思考，
 * 避免 reasoning 吃掉结构化输出的 token 预算。模型条目可显式覆盖。
 */
function deepSeekThinking(
  entry: ModelEntry,
  provider: Provider | undefined,
  model: string,
  wantJson: boolean,
): 'enabled' | 'disabled' | undefined {
  if (!isDeepSeekFlash(provider, model)) return undefined
  if (entry.thinking === 'enabled' || entry.thinking === 'disabled') return entry.thinking
  return wantJson ? 'disabled' : 'enabled'
}

function effImageModel(cap: 'image' | 'view' = 'image'): string {
  return pickModel(cap).entry?.model || MODEL
}
function effVideoModel(): string {
  return pickModel('video').entry?.model || VIDEO_MODEL
}

/** 多参考图（reference_image）模式用的模型：默认 Lite I2V，可在设置页覆盖 */
function effVideoRefModel(): string {
  return pickModel('videoRef').entry?.model || VIDEO_REF_MODEL
}

function readBody(req: any, maxBytes = 40 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > maxBytes) {
        reject(new Error(`请求体超过 ${maxBytes} 字节`))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

/** 默认 JSON 请求体上限；0 表示不限制（仅用于视频摄取等路由） */
const JSON_BODY_DEFAULT_MAX = 40 * 1024 * 1024

function readJson(req: any, maxBytes = JSON_BODY_DEFAULT_MAX): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (maxBytes > 0 && size > maxBytes) {
        reject(new Error(`请求体超过 ${Math.round(maxBytes / 1024 / 1024)}MB`))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

/** 模型常把 JSON 包在 ```json 代码块里，或前后带解释文字，这里剥出来 */
function extractJson(text: string): any {
  const s = String(text || '').trim()
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = (fence ? fence[1] : s).trim()
  try {
    return JSON.parse(body)
  } catch {
    /* 降级到截取首个 {...} */
  }
  const a = body.indexOf('{')
  const b = body.lastIndexOf('}')
  if (a >= 0 && b > a) {
    try {
      return JSON.parse(body.slice(a, b + 1))
    } catch {
      /* ignore */
    }
  }
  throw new Error(`模型返回的不是合法 JSON：${body.slice(0, 120)}`)
}

/**
 * 参考视频：asset:// / http(s) 原样用；站内路径解析到磁盘文件。
 *
 * 站内路径有两个根，不能一律拼媒体根：
 * - `/project-assets/<项目>/<文件>` → `<projects>/<项目>/assets/`（素材库视频、镜头参考）
 * - 其余 `/videos/...` 等 → 媒体根（`public/` 或 SB_MEDIA_ROOT）
 *
 * 少掉第一个分支时，从素材库连线或桌面端探测生成的视频会被判「不存在」，
 * 与图片解析（`resolveRef` 里同样有 project-assets 分支）的行为不一致。
 */
function resolveVideoRef(ref: string, root: string): { local: string; external: string } {
  const s = String(ref || '').trim()
  if (!s) throw new Error('参考视频为空')
  if (s.startsWith('asset://') || /^https?:\/\//i.test(s)) return { local: '', external: s }
  const file = localFileForRef(s, root)
  if (!file) throw new Error(`参考视频不存在：${ref}`)
  return { local: file, external: '' }
}

/** Files API 只收 mp4/mov；调度视频偶尔是 webm 兜底，先转成 mp4 */
async function ensureMp4Video(file: string): Promise<{ file: string; temp: boolean }> {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.mp4' || ext === '.mov') return { file, temp: false }
  if (ext !== '.webm') throw new Error(`参考视频只支持 mp4 / mov，当前是 ${ext || '未知格式'}`)
  const out = file.replace(/\.webm$/i, '') + `-ref-${Date.now()}.mp4`
  await runFfmpeg(['-y', '-i', file, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out])
  if (!fs.existsSync(out) || fs.statSync(out).size < 1024) throw new Error('调度视频转 mp4 失败')
  return { file: out, temp: true }
}

// ---------- 视频任务 ----------

type VideoJob = {
  status: 'running' | 'succeeded' | 'failed'
  url?: string
  message?: string
  startedAt: number
  elapsed?: number
  /** 方舟任务 id，便于排查与后续恢复 */
  taskId?: string
  /** 本次实际提交给模型服务商的正文（含服务端补充的范围约束） */
  prompt?: string
}

const videoJobs = new Map<string, VideoJob>()

/** 出片落盘后直接写 project.json clip，避免仅依赖前端 patch（失败/切页会丢） */
function persistShotClipFromVideoJob(
  appRoot: string,
  projectName: string,
  shotId: string,
  clipUrl: string,
  videoMeta?: Record<string, unknown>,
) {
  const name = String(projectName || '').trim()
  const sid = String(shotId || '').trim()
  const clip = String(clipUrl || '').trim()
  if (!name || !sid || !clip) return
  try {
    const rootDir = resolveRoot(appRoot)
    const p = readProject(rootDir, name)
    const cur = p.shots.find((s: { id?: string; video_meta?: Record<string, unknown> }) => String(s.id) === sid)
    if (!cur) {
      console.warn('[seedance] 分镜 clip 写回：找不到 shotId', sid, 'in', name)
      return
    }
    const merged = mergeShots(p.shots, [{ id: sid, clip, video_meta: { ...(cur.video_meta || {}), ...videoMeta, url: clip } }], 'partial')
    writeProject(rootDir, name, { shots: merged })
  } catch (e) {
    console.warn('[seedance] 分镜 clip 写回失败', name, sid, (e as Error).message)
  }
}

/** APIMart 轮询/下载因网络瞬断失败时，后台续拉成片，前端继续 GET job 即可拿到 succeeded */
function resumeApimartVideoJob(opts: {
  jobId: string
  taskId: string
  baseUrl: string
  apiKey: string
  startedAt: number
  finalPrompt: string
  outDir: string
  apimartVidBill?: ReturnType<typeof guardApimartVideo>
  attach?: { projectName: string; shotId: string; modelKey: string }
  appRoot: string
}) {
  const { jobId, taskId, baseUrl, apiKey, startedAt, finalPrompt, outDir, apimartVidBill, attach, appRoot } = opts
  const cur = videoJobs.get(jobId)
  if (cur) {
    cur.status = 'running'
    cur.taskId = taskId
    cur.message = '网络波动，后台继续拉取 APIMart 成片…'
  }
  ;(async () => {
    try {
      let data = (await getApimartTask({ baseUrl, apiKey, taskId })) as Record<string, unknown>
      const st = String(data?.status || '')
      if (st !== 'completed') {
        data = (await pollApimartTask({
          baseUrl,
          apiKey,
          taskId,
          timeoutMs: 12 * 60_000,
        })) as Record<string, unknown>
      }
      const videoUrl = videoUrlFromTask(data)
      if (!videoUrl) throw new ApimartError('任务未返回视频地址', { kind: 'api', taskId })
      const dl = await downloadApimartResult({ url: videoUrl })
      const name = `shot-vid-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.mp4`
      const clipUrl = `/videos/${name}`
      // 先结算记账、再落盘与写回分镜，杜绝「成片已交付但未记账/坏账」
      if (apimartVidBill && !apimartVidBill.skipBilling) {
        finalizeApimartVideo(apimartVidBill, { taskData: data })
        markAsyncBillingJobStatus(taskId, 'settled')
      }
      fs.writeFileSync(path.join(outDir, name), dl.bytes)
      videoJobs.set(jobId, {
        status: 'succeeded',
        url: clipUrl,
        startedAt,
        elapsed: Date.now() - startedAt,
        taskId,
        prompt: finalPrompt,
      })
      if (attach) {
        persistShotClipFromVideoJob(appRoot, attach.projectName, attach.shotId, clipUrl, {
          url: clipUrl,
          prompt: finalPrompt,
          modelKey: attach.modelKey,
          upstreamTaskId: taskId,
          createdAt: new Date().toISOString(),
        })
      }
    } catch (e) {
      releaseApimartHold(apimartVidBill || undefined, 'video_resume_failed')
      if (taskId) markAsyncBillingJobStatus(taskId, 'released')
      const err = e as ApimartError & { taskId?: string }
      let message = String(err?.message || e)
      const upstreamId = String(taskId || err?.taskId || '').trim()
      if (upstreamId && !message.includes(upstreamId)) {
        message = `${message}\nAPIMart task_id：${upstreamId}`
      }
      videoJobs.set(jobId, {
        status: 'failed',
        message,
        startedAt,
        elapsed: Date.now() - startedAt,
        ...(upstreamId ? { taskId: upstreamId } : {}),
        prompt: finalPrompt,
      })
    }
  })()
}

/** 静态文件直出：绕开 vite 启动时建立的 public 索引 + 支持 Range（视频拖动进度条需要） */
export function serveFile(res: any, req: any, file: string, mime: string) {
  if (!fs.existsSync(file)) {
    res.statusCode = 404
    res.end()
    return
  }
  const size = fs.statSync(file).size
  const isHead = (req?.method || 'GET') === 'HEAD'
  const range = String(req.headers?.range || '')
  res.setHeader('Content-Type', mime)
  res.setHeader('Accept-Ranges', 'bytes')
  res.setHeader('Cache-Control', 'no-cache')
  const m = range.match(/bytes=(\d*)-(\d*)/)
  if (m) {
    const start = m[1] ? Number(m[1]) : 0
    const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
    if (start >= size || start > end) {
      res.statusCode = 416
      res.setHeader('Content-Range', `bytes */${size}`)
      res.end()
      return
    }
    res.statusCode = 206
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
    res.setHeader('Content-Length', String(end - start + 1))
    if (isHead) {
      res.end()
      return
    }
    fs.createReadStream(file, { start, end }).pipe(res)
    return
  }
  res.setHeader('Content-Length', String(size))
  if (isHead) {
    res.end()
    return
  }
  fs.createReadStream(file).pipe(res)
}

export function mimeOf(ext: string): string {
  const e = ext.toLowerCase()
  if (e === 'glb' || e === 'vrm') return 'model/gltf-binary'
  if (e === 'gltf') return 'model/gltf+json'
  if (e === 'bin') return 'application/octet-stream'
  if (e === 'jpg' || e === 'jpeg') return 'image/jpeg'
  if (e === 'webp') return 'image/webp'
  if (e === 'gif') return 'image/gif'
  if (e === 'mp4') return 'video/mp4'
  if (e === 'mov') return 'video/quicktime'
  if (e === 'm4a') return 'audio/mp4'
  if (e === 'aac') return 'audio/aac'
  if (e === 'mp3') return 'audio/mpeg'
  if (e === 'wav') return 'audio/wav'
  if (e === 'ogg' || e === 'opus') return 'audio/ogg'
  if (e === 'flac') return 'audio/flac'
  // 拆解报告用到：html 当图片返回会让浏览器把整页当 img 处理（白屏 + 标题为空）
  if (e === 'html' || e === 'htm') return 'text/html; charset=utf-8'
  if (e === 'css') return 'text/css; charset=utf-8'
  if (e === 'js' || e === 'mjs') return 'text/javascript; charset=utf-8'
  if (e === 'json') return 'application/json; charset=utf-8'
  if (e === 'svg') return 'image/svg+xml'
  if (e === 'txt' || e === 'md') return 'text/plain; charset=utf-8'
  return 'image/png'
}

/** 缓存的可用音色列表：按渠道 id 分开，切换配音模型时不会串音色 */
type VoiceCacheEntry = {
  provider: string
  providerKind?: string
  modelKey?: string
  voices: any[]
  capabilities?: any
  error?: string
  at: number
}
const voiceCache = new Map<string, VoiceCacheEntry>()

/** MiniMax 没有稳定的音色列表接口，先用常用音色 */
const MINIMAX_VOICES = [
  { id: 'male-qn-qingse', label: 'MiniMax · 青涩男声' },
  { id: 'female-shaonv', label: 'MiniMax · 少女音' },
  { id: 'male-qn-jingying', label: 'MiniMax · 精英男声' },
  { id: 'female-yujie', label: 'MiniMax · 御姐音' },
]

/** say 的 zh 发音人里有一堆"列表里有但没下载"的，会静默输出 15ms 空音频，必须实测 */
async function probeSayVoices(): Promise<{ id: string; label: string }[]> {
  const labels: Record<string, string> = {
    Tingting: 'Tingting · 普通话 · 女',
    Meijia: 'Meijia · 台湾国语 · 女',
    Sinji: 'Sinji · 粤语 · 男',
  }
  const ids = Object.keys(labels)
  const tmp = path.join(os.tmpdir(), 'storyboard-canvas')
  fs.mkdirSync(tmp, { recursive: true })

  const results = await Promise.all(
    ids.map(async (id) => {
      const f = path.join(tmp, `probe-${id}.aiff`)
      try {
        await new Promise<void>((resolve, reject) => {
          execFile(
            SAY,
            ['-v', id, '-r', '180', '-o', f, '--data-format=BEI16@22050', '测试'],
            { timeout: 20000 },
            (err) => (err ? reject(err) : resolve()),
          )
        })
        const d = await probeDuration(f)
        return d > 0.4 ? { id, label: labels[id] } : null
      } catch {
        return null
      } finally {
        try {
          fs.unlinkSync(f)
        } catch {
          /* ignore */
        }
      }
    }),
  )
  return results.filter((v): v is { id: string; label: string } => Boolean(v))
}

async function listVoices(modelKey?: string, refresh = false): Promise<VoiceCacheEntry> {
  const { provider, entry } = pickAudioModel(modelKey)
  const kind = provider?.kind || 'macos-say'
  const providerId = provider?.id || kind
  const resolvedModelKey = modelKey || entry?.key || ''
  const key = providerKey(provider)
  const keyFingerprint = key ? crypto.createHash('sha1').update(key).digest('hex').slice(0, 10) : 'nokey'
  const cacheKey = `${providerId}|${resolvedModelKey}|${keyFingerprint}`
  if (!refresh) {
    const cached = voiceCache.get(cacheKey)
    if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached
  }

  const capabilities = voiceCapabilitiesForKind(kind)
  let voices: any[] = []
  let error = ''

  if (kind === 'apimart') {
    voices = APIMART_VOICES.map((v) => entryOf({
      id: v.id, label: v.label, provider: providerId, providerKind: kind, modelKey: resolvedModelKey, source: 'preset',
    }))
    if (!key) error = 'APIMart 渠道没有配置 Key'
  } else if (kind === 'volc-tts') {
    voices = VOLC_TTS_VOICES.map((v) => entryOf({
      id: v.id, label: v.label, provider: providerId, providerKind: kind, modelKey: resolvedModelKey, source: 'preset',
    }))
    if (!key) error = '火山 TTS 渠道没有配置 Key'
  } else if (kind === 'minimax') {
    if (key) {
      try {
        const base = String(provider?.baseUrl || 'https://api.minimaxi.com/v1').replace(/\/+$/, '')
        const r = await fetch(`${base}/get_voice`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ voice_type: 'all' }),
          signal: AbortSignal.timeout(20_000),
        })
        if (!r.ok) {
          error = r.status === 401 || r.status === 403 ? 'MiniMax 鉴权失败' : `MiniMax 音色列表 ${r.status}`
        } else {
          const j: any = await r.json()
          voices = miniMaxVoicesFromResponse(j, { provider: providerId, providerKind: kind, modelKey: resolvedModelKey })
          if (voices.length === 0) error = 'MiniMax 账号没有返回音色'
        }
      } catch (e) {
        error = `MiniMax 音色列表失败：${(e as Error).message}`
      }
    } else {
      error = 'MiniMax 渠道没有配置 Key'
    }
    if (voices.length === 0) {
      voices = MINIMAX_VOICES.map((v) => entryOf({
        id: v.id, label: v.label, provider: providerId, providerKind: kind, modelKey: resolvedModelKey, source: 'preset',
      }))
    }
  } else if (kind === 'elevenlabs') {
    if (key) {
      try {
        const r = await fetch(ELEVEN_VOICES, { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(20_000) })
        if (!r.ok) {
          error = r.status === 401 || r.status === 403 ? 'ElevenLabs 鉴权失败' : `ElevenLabs 音色列表 ${r.status}`
        } else {
          const j: any = await r.json()
          voices = (j?.voices ?? []).map((v: any) => entryOf({
            id: String(v.voice_id),
            label: `${v.name || v.voice_id}${v.labels?.accent ? ` · ${v.labels.accent}` : ''}${v.labels?.gender ? ` · ${v.labels.gender}` : ''}`,
            provider: providerId,
            providerKind: kind,
            modelKey: resolvedModelKey,
            source: 'account',
          }))
          if (voices.length === 0) error = 'ElevenLabs 账号没有返回音色'
        }
      } catch (e) {
        error = `ElevenLabs 音色列表失败：${(e as Error).message}`
      }
    } else {
      error = 'ElevenLabs 渠道没有配置 Key'
    }
  } else {
    voices = (await probeSayVoices()).map((v) => entryOf({
      id: v.id, label: v.label, provider: providerId, providerKind: 'macos-say', modelKey: resolvedModelKey, source: 'system',
    }))
  }

  try {
    const settings = getAppSettings()
    voices = mergeCustomVoices(voices, settings.customVoices, {
      provider: providerId,
      providerKind: kind,
      modelKey: resolvedModelKey,
      capabilities,
    })
  } catch {
    /* 设置读取失败不阻塞预置音色 */
  }

  const result: VoiceCacheEntry = {
    provider: kind,
    providerKind: kind,
    modelKey: resolvedModelKey,
    voices,
    capabilities,
    ...(error ? { error } : {}),
    at: Date.now(),
  }
  voiceCache.set(cacheKey, result)
  return result
}

// ---------- animatic 合成（ffmpeg） ----------

const FFMPEG = process.env.FFMPEG_PATH || '/opt/homebrew/bin/ffmpeg'
const FFPROBE = process.env.FFPROBE_PATH || '/opt/homebrew/bin/ffprobe'
/** 带 libass 的完整版优先（keg-only，不会顶掉系统 ffmpeg）；部署环境用环境变量覆盖 */
const FFMPEG_CANDIDATES = [
  process.env.FFMPEG_PATH,
  '/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg',
  '/opt/homebrew/bin/ffmpeg',
  '/usr/local/bin/ffmpeg',
  '/usr/bin/ffmpeg',
].filter((x): x is string => Boolean(x))

/** 运行时探测结果：哪条二进制、支不支持 subtitles 滤镜、有没有可用 CJK 字体 */
let FF: { bin: string; probe: string; ass: boolean; font?: string } | null = null

function siblingProbe(bin: string) {
  const p = bin.replace(/ffmpeg$/, 'ffprobe')
  return fs.existsSync(p) ? p : FFPROBE
}

async function hasSubtitlesFilter(bin: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!fs.existsSync(bin) && bin !== 'ffmpeg') return resolve(false)
    execFile(bin, ['-hide_banner', '-h', 'filter=subtitles'], { timeout: 10000 }, (err, stdout, stderr) => {
      if (err) return resolve(false)
      resolve(!/Unknown filter/i.test(`${stdout}${stderr}`))
    })
  })
}

/** ASS/SRT 需要真实存在的 CJK 字体，否则宁可用 PNG 兜底，不输出方框 */
async function findCjkFont(): Promise<string> {
  if (process.platform === 'darwin') {
    if (fs.existsSync('/System/Library/Fonts/PingFang.ttc')) return 'PingFang SC'
    if (fs.existsSync('/System/Library/Fonts/STHeiti Light.ttc')) return 'Heiti SC'
    if (fs.existsSync('/Library/Fonts/NotoSansCJK-Regular.ttc')) return 'Noto Sans CJK SC'
    return ''
  }
  if (process.platform === 'win32') {
    if (fs.existsSync('C:/Windows/Fonts/msyh.ttc')) return 'Microsoft YaHei'
    return ''
  }
  return new Promise((resolve) => {
    execFile('fc-list', [':lang=zh', 'family'], { timeout: 5000 }, (err, stdout) => {
      if (err) return resolve('')
      const families = String(stdout)
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => s.split(':')[0].split(',')[0].trim())
        .filter(Boolean)
      // fc-list 默认把 Noto CJK 的 JP 字面排前面；简体中文用 JP 字面会出现
      // 异体字（直/骨/关 等），所以优先挑 SC 字面，且 Sans 比 Serif/Mono 更清楚。
      const sc = families.find((f) => /\bSC\b/.test(f) && !/Mono/i.test(f) && /Sans/i.test(f))
      const anySc = families.find((f) => /\bSC\b/.test(f) && !/Mono/i.test(f))
      resolve(sc || anySc || families[0] || '')
    })
  })
}

async function ensureFf() {
  if (FF) return FF
  const font = await findCjkFont()
  for (const bin of FFMPEG_CANDIDATES) {
    if (await hasSubtitlesFilter(bin)) {
      FF = { bin, probe: siblingProbe(bin), ass: Boolean(font), ...(font ? { font } : {}) }
      return FF
    }
  }
  const bin = FFMPEG_CANDIDATES.find((b) => fs.existsSync(b)) || FFMPEG
  FF = { bin, probe: siblingProbe(bin), ass: false, ...(font ? { font } : {}) }
  return FF
}

const ffBin = () => FF?.bin ?? FFMPEG
const ffProbe = () => FF?.probe ?? FFPROBE
const SAY = '/usr/bin/say'
const ELEVEN_TTS = 'https://api.elevenlabs.io/v1/text-to-speech'
const ELEVEN_VOICES = 'https://api.elevenlabs.io/v1/voices'
const ELEVEN_MODEL = 'eleven_multilingual_v2'
const EXPORT_SIZE: Record<string, [number, number]> = {
  '480p': [854, 480],
  '720p': [1280, 720],
  '1080p': [1920, 1080],
}

type ExportJob = {
  status: 'running' | 'succeeded' | 'failed'
  url?: string
  message?: string
  shots?: number
  transitions?: number
  seconds?: number
  voiced?: number
  subbed?: number
  captions?: number
  srtUrl?: string
  captionWarnings?: string[]
  overflows?: { shot: number; voice: number; shotLen: number }[]
  startedAt: number
  elapsed?: number
}

const exportJobs = new Map<string, ExportJob>()

function runFfmpeg(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      ffBin(),
      args,
      { timeout: 8 * 60 * 1000, maxBuffer: 32 * 1024 * 1024 },
      (err, _stdout, stderr) => {
        if (err) {
          const tail = String(stderr || '')
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(-3)
            .join(' · ')
          reject(new Error(tail || err.message))
          return
        }
        resolve('')
      },
    )
  })
}

/** 站内路径 / http / dataURL → 本地绝对路径（ffmpeg 只吃文件） */
function materialize(ref: string, root: string, tmpDir: string, tag: string): string {
  if (ref.startsWith('http')) return ref
  if (ref.startsWith('data:')) {
    const b64 = ref.split(',')[1] || ''
    const ext = /image\/png/.test(ref) ? 'png' : 'jpg'
    const file = path.join(tmpDir, `${tag}.${ext}`)
    fs.writeFileSync(file, Buffer.from(b64, 'base64'))
    return file
  }
  // 项目媒体在 <projects>/<项目>/assets/，不在 public 下；
  // 少了这一支，从素材库选的图会在导出时被当成不存在而静默丢镜。
  const pm = parseProjectMediaUrl(ref)
  if (pm) {
    try {
      return resolveProjectMediaPath(root, pm.name, pm.file)
    } catch {
      return path.join(tmpDir, `${tag}-missing`)
    }
  }
  return mediaPathFromUrl(root, ref)
}

function normalizeLipSyncSettings(raw: any) {
  const provider: 'off' | 'sync-labs' = raw?.provider === 'sync-labs' ? 'sync-labs' : 'off'
  return {
    provider,
    baseUrl: String(raw?.baseUrl || 'https://api.sync.so').trim(),
    apiKey: String(raw?.apiKey || ''),
    pricePerSecond: Math.max(0, Number(raw?.pricePerSecond) || 0),
  }
}

/** 只允许媒体根或 /project-assets/<项目>/<文件> 的本地媒体。 */
function localMediaFile(appRoot: string, ref: string): string {
  const value = String(ref || '').trim()
  if (!value) throw new Error('缺少媒体路径')
  if (value.startsWith('http') || value.startsWith('data:')) throw new Error('口型只接受本地媒体')
  if (value.startsWith('/project-assets/')) {
    const parts = value.split('?')[0].split('/').filter(Boolean)
    if (parts.length < 3) throw new Error('项目媒体路径不完整')
    return resolveProjectMediaPath(appRoot, decodeURIComponent(parts[1]), decodeURIComponent(parts[2]))
  }
  if (!value.startsWith('/')) throw new Error('媒体路径必须是站内路径')
  const mediaDir = resolveMediaRoot(appRoot)
  const file = path.join(mediaDir, value.replace(/^\//, '').split('?')[0])
  const rel = path.relative(mediaDir, file)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('媒体路径越界')
  if (!fs.existsSync(file)) throw new Error(`媒体文件不存在：${value}`)
  return file
}


/** APIMart Seedance 2.5 音色参考：URL 直传；本地音频转 data URL。 */
async function resolveApimartAudioRef(appRoot: string, ref: string): Promise<string> {
  const value = String(ref || '').trim()
  if (!value) throw new Error('缺少音色参考音频')
  if (/^https?:\/\//i.test(value)) return value
  if (/^data:audio\//i.test(value)) return value
  const file = localMediaFile(appRoot, value)
  const bytes = fs.readFileSync(file)
  if (bytes.length > 15 * 1024 * 1024) throw new Error('音色参考音频超过 15MB')
  const seconds = await probeDuration(file)
  if (seconds < 2 || seconds > 30) throw new Error(`音色参考需 2-30 秒，当前 ${seconds.toFixed(1)} 秒`)
  const ext = path.extname(file).slice(1).toLowerCase()
  const mime = mimeOf(ext)
  return `data:${mime};base64,${bytes.toString('base64')}`
}

type VoicePerformance = DialogueDelivery
type VoiceSynthResult = {
  url: string
  engine: string
  seconds: number
  applied?: string[]
  unsupported?: string[]
}

const VOICE_EMOTIONS = new Set(['neutral', 'happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm'])
const PACE_SPEED = { slow: 0.9, normal: 1, fast: 1.1 } as const
const VOLUME_VOL = { whisper: 0.5, soft: 0.75, normal: 1, loud: 1.35, shout: 1.6 } as const

function normalizedPerformance(input?: VoicePerformance): VoicePerformance {
  const p = input || {}
  const out: VoicePerformance = {}
  if (p.emotion && VOICE_EMOTIONS.has(p.emotion)) out.emotion = p.emotion
  if (typeof p.intensity === 'number' && Number.isFinite(p.intensity)) {
    out.intensity = Math.max(0, Math.min(5, Math.round(p.intensity)))
  }
  if (p.pace && p.pace in PACE_SPEED) out.pace = p.pace
  if (p.volume && p.volume in VOLUME_VOL) out.volume = p.volume
  if (p.emphasis?.trim()) out.emphasis = p.emphasis.trim()
  return out
}

function unsupportedVoice(p: VoicePerformance, applied: string[]): string[] {
  const requested: string[] = []
  if (p.emotion && p.emotion !== 'neutral') requested.push('emotion')
  if (typeof p.intensity === 'number') requested.push('intensity')
  if (p.pace && p.pace !== 'normal') requested.push('pace')
  if (p.volume && p.volume !== 'normal') requested.push('volume')
  if (p.emphasis) requested.push('emphasis')
  return requested.filter((key) => !applied.includes(key))
}

function voiceInstructions(p: VoicePerformance): string {
  const parts: string[] = []
  if (p.emotion && p.emotion !== 'neutral') {
    parts.push(`情绪 ${p.emotion}${typeof p.intensity === 'number' ? `，强度 ${p.intensity}/5` : ''}`)
  }
  if (p.pace && p.pace !== 'normal') parts.push(`语速 ${p.pace}`)
  if (p.volume && p.volume !== 'normal') parts.push(`音量 ${p.volume}`)
  if (p.emphasis) parts.push(`重读「${p.emphasis}」`)
  return parts.length ? `表演要求：${parts.join('；')}。台词保持原文。` : ''
}

function elevenTags(p: VoicePerformance): string {
  const tags: string[] = []
  if (p.emotion && p.emotion !== 'neutral') tags.push(`[${p.emotion}]`)
  if (p.pace === 'slow') tags.push('[drawn out]')
  if (p.pace === 'fast') tags.push('[rushed]')
  if (p.volume === 'whisper') tags.push('[whispers]')
  if (p.volume === 'shout') tags.push('[shouts]')
  return tags.join('')
}

/**
 * 配音 provider 分发：
 *   1. 有 ELEVENLABS_API_KEY → ElevenLabs REST（多角色，中文走 multilingual_v2）
 *   2. 否则 → macOS say（单机兜底，普通话实际只有 Tingting 可用）
 * 换引擎只改这一个函数。
 */
async function synthesize(
  text: string,
  voice: string,
  rate: number,
  outDir: string,
  stamp: string,
  modelKey?: string,
  inputPerformance?: VoicePerformance,
  allowCustomVoice = false,
): Promise<VoiceSynthResult> {
  const performance = normalizedPerformance(inputPerformance)
  // 设置页选了哪个音频模型，就走对应渠道；没配 Key 再回落旧行为
  const { provider, entry } = pickAudioModel(modelKey)
  const kind = provider?.kind
  const ownKey = providerKey(provider)
  if (kind === 'apimart') {
    if (!ownKey) throw new Error('APIMart 渠道没有填 API Key，去设置页填一下')
    const base = resolveApimartBaseUrl(provider?.baseUrl)
    const model = entry?.model || 'gpt-4o-mini-tts'
    const supportsInstructions = /gpt-4o-mini-tts/i.test(model)
    const applied = ['pace']
    const instructions = supportsInstructions ? voiceInstructions(performance) : ''
    if (instructions) {
      applied.push('emotion', 'intensity', 'volume')
      if (performance.emphasis) applied.push('emphasis')
    }
    const out = await synthesizeApimartSpeech({
      baseUrl: base,
      apiKey: ownKey,
      text,
      voice,
      model,
      speed: PACE_SPEED[performance.pace ?? 'normal'],
      instructions: instructions || undefined,
      strictVoice: allowCustomVoice,
    })
    const file = path.join(outDir, `voice-${stamp}.mp3`)
    fs.writeFileSync(file, out.audio)
    const seconds = await probeDuration(file)
    return {
      url: `/voices/voice-${stamp}.mp3`,
      engine: `apimart:${out.voice}`,
      seconds,
      applied,
      unsupported: unsupportedVoice(performance, applied),
    }
  }
  if (kind === 'volc-tts') {
    if (!ownKey) throw new Error('火山 TTS 渠道没有填 API Key，去设置页填一下')
    const base = String(provider?.baseUrl || 'https://openspeech.bytedance.com/api/v3/plan').replace(
      /\/+$/,
      '',
    )
    const speaker = VOLC_TTS_VOICES.some((v) => v.id === voice) ? voice : DEFAULT_VOLC_TTS_VOICE
    const out = await synthesizeVolcTts({ baseUrl: base, apiKey: ownKey, text, speaker, performance, allowCustomSpeaker: allowCustomVoice })
    const file = path.join(outDir, `voice-${stamp}.mp3`)
    fs.writeFileSync(file, out.audio)
    const seconds = await probeDuration(file)
    return {
      url: `/voices/voice-${stamp}.mp3`,
      engine: out.engine,
      seconds,
      applied: out.applied,
      unsupported: out.unsupported,
    }
  }
  if (kind === 'minimax' && ownKey) {
    return synthesizeMinimax(text, voice, ownKey, outDir, stamp, provider!, entry?.model, performance, allowCustomVoice)
  }
  if (kind === 'elevenlabs' && ownKey) {
    return synthesizeEleven(text, voice, ownKey, outDir, stamp, entry?.model, performance)
  }
  // 严禁在此隐式读取 ELEVENLABS_API_KEY 兜底直调外部付费 TTS（会绕过路由层 guardApimartAudio）
  const applied: string[] = []
  return {
    ...(await synthesizeSay(text, voice, rate, outDir, stamp)),
    applied,
    unsupported: unsupportedVoice(performance, applied),
  }
}

/** MiniMax 语音合成：t2a_v2 返回 hex 音频 */
async function synthesizeMinimax(
  text: string,
  voiceId: string,
  key: string,
  outDir: string,
  stamp: string,
  provider: Provider,
  model?: string,
  inputPerformance?: VoicePerformance,
  allowCustomVoice = false,
): Promise<VoiceSynthResult> {
  const base = String(provider.baseUrl || 'https://api.minimaxi.com/v1').replace(/\/+$/, '')
  const vid = allowCustomVoice && voiceId
    ? voiceId
    : MINIMAX_VOICES.some((v) => v.id === voiceId)
      ? voiceId
      : 'male-qn-qingse'
  const performance = normalizedPerformance(inputPerformance)
  const applied: string[] = []
  const voiceSetting: Record<string, unknown> = {
    voice_id: vid,
    speed: PACE_SPEED[performance.pace ?? 'normal'],
    vol: VOLUME_VOL[performance.volume ?? 'normal'],
    pitch: 0,
  }
  if (performance.pace) applied.push('pace')
  if (performance.volume) applied.push('volume')
  if (performance.emotion && performance.emotion !== 'neutral') {
    const emotion = performance.emotion === 'fearful' ? 'fearful' : performance.emotion
    if (['happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm'].includes(emotion)) {
      voiceSetting.emotion = emotion
      applied.push('emotion')
    }
  }
  const r = await fetch(`${base}/t2a_v2`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: model || 'speech-02-hd',
      text,
      stream: false,
      voice_setting: voiceSetting,
      audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3' },
    }),
  })
  const raw = await r.text()
  if (!r.ok) throw new Error(`MiniMax ${r.status} — ${raw.slice(0, 240)}`)
  let j: any
  try {
    j = JSON.parse(raw)
  } catch {
    throw new Error(`MiniMax 返回非 JSON：${raw.slice(0, 160)}`)
  }
  const code = j?.base_resp?.status_code
  if (code !== undefined && code !== 0) {
    throw new Error(`MiniMax ${code} — ${j?.base_resp?.status_msg || '合成失败'}`)
  }
  const hex = String(j?.data?.audio || '')
  if (!hex) throw new Error('MiniMax 未返回音频数据')
  const buf = Buffer.from(hex, 'hex')
  if (buf.length < 1024) throw new Error('MiniMax 返回的音频为空')
  const file = path.join(outDir, `voice-${stamp}.mp3`)
  fs.writeFileSync(file, buf)
  const seconds = await probeDuration(file)
  return {
    url: `/voices/voice-${stamp}.mp3`,
    engine: `minimax:${vid}`,
    seconds,
    applied,
    unsupported: unsupportedVoice(performance, applied),
  }
}

async function synthesizeEleven(
  text: string,
  voiceId: string,
  key: string,
  outDir: string,
  stamp: string,
  model?: string,
  inputPerformance?: VoicePerformance,
  allowCustomVoice = false,
): Promise<VoiceSynthResult> {
  const id = voiceId || '21m00Tcm4TlvDq8ikWAM'
  const performance = normalizedPerformance(inputPerformance)
  const applied = new Set<string>()
  const tags = elevenTags(performance)
  const isV3 = /v3/i.test(model || '')
  const ttsText = isV3 && tags ? `${tags} ${text}` : text
  if (isV3 && tags) {
    if (performance.emotion && performance.emotion !== 'neutral') applied.add('emotion')
    if (performance.pace && performance.pace !== 'normal') applied.add('pace')
    if (performance.volume && performance.volume !== 'normal') applied.add('volume')
  }
  const style = Math.max(
    0.1,
    Math.min(1, 0.15 + (typeof performance.intensity === 'number' ? performance.intensity * 0.08 : 0)),
  )
  if (performance.emotion && performance.emotion !== 'neutral' && !applied.has('emotion')) {
    applied.add('emotion')
  }
  if (typeof performance.intensity === 'number') applied.add('intensity')
  const r = await fetch(`${ELEVEN_TTS}/${encodeURIComponent(id)}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: ttsText,
      model_id: model || ELEVEN_MODEL,
      voice_settings: {
        stability: performance.emotion && performance.emotion !== 'neutral' ? 0.35 : 0.45,
        similarity_boost: 0.8,
        style,
      },
    }),
  })
  if (!r.ok) {
    const msg = (await r.text()).slice(0, 240)
    throw new Error(`ElevenLabs ${r.status} — ${msg}`)
  }
  const buf = Buffer.from(await r.arrayBuffer())
  if (buf.length < 1024) throw new Error('ElevenLabs 返回的音频为空')
  const file = path.join(outDir, `voice-${stamp}.mp3`)
  fs.writeFileSync(file, buf)
  const seconds = await probeDuration(file)
  const appliedList = [...applied]
  return {
    url: `/voices/voice-${stamp}.mp3`,
    engine: `elevenlabs:${id.slice(0, 6)}`,
    seconds,
    applied: appliedList,
    unsupported: unsupportedVoice(performance, appliedList),
  }
}

/** macOS say → aiff → m4a（Chrome 不认 aiff，必须转码） */
async function synthesizeSay(
  text: string,
  voice: string,
  rate: number,
  outDir: string,
  stamp: string,
): Promise<{ url: string; engine: string; seconds: number }> {
  if (!fs.existsSync(SAY)) throw new Error('未找到 /usr/bin/say（非 macOS 环境请改用其他 TTS 引擎）')

  const aiff = path.join(outDir, `tmp-${stamp}.aiff`)
  const m4a = path.join(outDir, `voice-${stamp}.m4a`)

  await new Promise<void>((resolve, reject) => {
    execFile(
      SAY,
      ['-v', voice, '-r', String(rate), '-o', aiff, '--data-format=BEI16@22050', text],
      { timeout: 120000 },
      (err, _o, stderr) => {
        if (err) reject(new Error(String(stderr || '').trim() || err.message))
        else resolve()
      },
    )
  })

  try {
    await runFfmpeg(['-y', '-i', aiff, '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', m4a])
  } finally {
    try {
      fs.unlinkSync(aiff)
    } catch {
      /* 临时文件删不掉无所谓 */
    }
  }

  const seconds = await probeDuration(m4a)
  return { url: `/voices/voice-${stamp}.m4a`, engine: `say:${voice}`, seconds }
}

/** 读媒体真实时长，失败返回 0 */
/** 近黑判定阈值：YAVG 低于此值（约 7% 亮度）视为黑场，用于边界帧提示 */
const DARK_FRAME_YAVG = 18

/**
 * 单帧平均亮度（YAVG，0–255）。
 * 抽帧本身已经成功才调用；探测失败只返回 undefined，不让整次抽帧失败。
 */
async function frameLuma(file: string): Promise<number | undefined> {
  try {
    const out = await new Promise<string>((resolve, reject) => {
      execFile(
        ffProbe(),
        [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          `movie=${file},signalstats`,
          '-show_entries',
          'frame_tags=lavfi.signalstats.YAVG',
          '-of',
          'default=nw=1:nk=1',
        ],
        { timeout: 15000 },
        (err, stdout) => (err ? reject(err) : resolve(stdout)),
      )
    })
    const first = String(out)
      .split('\n')
      .map((s) => s.trim())
      .find(Boolean)
    const n = Number(first)
    return Number.isFinite(n) ? n : undefined
  } catch {
    return undefined
  }
}

async function probeDuration(file: string): Promise<number> {
  try {
    const out = await new Promise<string>((resolve, reject) => {
      execFile(
        ffProbe(),
        ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
        (err, stdout) => (err ? reject(err) : resolve(stdout)),
      )
    })
    const d = Number(String(out).trim())
    return Number.isFinite(d) && d > 0 ? d : 0
  } catch {
    return 0
  }
}

function srtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000))
  const h = Math.floor(ms / 3600000)
  const m = Math.floor((ms % 3600000) / 60000)
  const s2 = Math.floor((ms % 60000) / 1000)
  const r = ms % 1000
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s2).padStart(2, '0')},${String(r).padStart(3, '0')}`
}

/** 单引号包裹 + 反斜杠转义，给 filter_complex 用 */
function filtQuote(v: string): string {
  return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "'\\''")}'`
}

/** CSS 颜色 → ASS &HAABBGGRR（AA 在前） */
function assColor(input: string, fallback: string): string {
  const raw = String(input || '').trim()
  const rgba = /^rgba?\(([^)]+)\)$/i.exec(raw)
  if (rgba) {
    const parts = rgba[1].split(',').map((part) => Number(part.trim()))
    if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n))) {
      const [r, g, b] = parts
      const a = parts.length >= 4 && Number.isFinite(parts[3]) ? parts[3] : 1
      const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0').toUpperCase()
      const alpha = hex((1 - Math.max(0, Math.min(1, a))) * 255)
      return `&H${alpha}${hex(b)}${hex(g)}${hex(r)}`
    }
  }
  const hex6 = /^#([0-9a-f]{6})$/i.exec(raw)
  if (hex6) {
    const v = hex6[1].toUpperCase()
    return `&H00${v.slice(4, 6)}${v.slice(2, 4)}${v.slice(0, 2)}`
  }
  return fallback
}

type CaptionCueInput = {
  startOffsetMs: number
  endOffsetMs: number
  text: string
  /** 无 libass 时该 cue 的整帧透明 PNG */
  sub?: string
}

type CaptionStyleInput = {
  fontRatio?: number
  bottomRatio?: number
  maxWidthRatio?: number
  lineHeight?: number
  maxLines?: number
  background?: string
  textColor?: string
}

type ResolvedSeg = {
  kind: 'shot' | 'transition'
  file: string
  isVideo: boolean
  dur: number
  /** 生成转场只取前 N 秒（仅首帧模型） */
  trim?: number
  voice?: string
  voiceDur?: number
  audioMode?: 'tts' | 'native' | 'none'
  voiceOffset: number
  captions: CaptionCueInput[]
}

type ExportJoinInput =
  | { mode: 'cut' }
  | { mode: 'effect'; seconds?: number; xfade?: string }

type EffectiveJoin =
  | { mode: 'cut' }
  | { mode: 'effect'; seconds: number; xfade: string }

/**
 * 一条 ffmpeg 命令把静帧 + 视频混编成片：
 *   每段统一 分辨率/帧率/SAR（letterbox 补边，不裁切）
 *   → 有字幕的段先 overlay 一张整帧透明 PNG（本机 ffmpeg 没有 libass，不能用 subtitles 滤镜）
 *   → 按接缝折叠：cut 走 concat，effect 走 xfade（重叠 T 秒）
 *   → 台词配音按镜头起点 adelay 后 amix 到音轨
 */
async function buildAnimatic(
  segments: {
    kind?: 'shot' | 'transition'
    seconds: number
    video?: string
    image?: string
    /** 生成转场只取前 N 秒 */
    trim?: number
    audioMode?: 'tts' | 'native' | 'none'
    voice?: string
    /** 配音相对镜头起点的偏移（秒，可负＝提前），由时间线拖动产生 */
    voiceOffset?: number
    /** 字幕相对镜头起点的偏移（秒）；旧调用兼容，新客户端用 captions */
    subOffset?: number
    /** 无 libass 时的兜底：整帧透明 PNG；旧调用兼容 */
    sub?: string
    /** 有 libass 时走真字幕（SRT + subtitles 滤镜）；旧调用兼容 */
    dialogue?: string
    /** 相对镜头起点的字幕 cue；新客户端使用 */
    captions?: CaptionCueInput[]
  }[],
  resolution: '480p' | '720p' | '1080p',
  root: string,
  outFile: string,
  joins: ExportJoinInput[] = [],
  captionStyle: CaptionStyleInput = {},
  captionMode: 'auto' | 'png' = 'auto',
): Promise<{
  shots: number
  transitions: number
  seconds: number
  voiced: number
  subbed: number
  captions: number
  captionWarnings: string[]
  srtFile?: string
  overflows: { shot: number; voice: number; shotLen: number }[]
}> {
  const [W, H] = EXPORT_SIZE[resolution] || EXPORT_SIZE['720p']
  const tmpDir = path.join(os.tmpdir(), 'storyboard-canvas')
  fs.mkdirSync(tmpDir, { recursive: true })

  // 先解析每段并拿到真实时长 —— 字幕/配音都要按真实起点对齐
  const resolved: ResolvedSeg[] = []
  const captionWarnings: string[] = []
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    const nominal = Math.min(30, Math.max(0.5, Number(seg.seconds) || 2))
    let file = ''
    let isVideo = false
    if (seg.video) {
      file = materialize(seg.video, root, tmpDir, `exp-${i}`)
      isVideo = true
    } else if (seg.image) {
      file = materialize(seg.image, root, tmpDir, `exp-${i}`)
    }
    if (!file || !fs.existsSync(file)) continue

    const probed = isVideo ? (await probeDuration(file)) || nominal : nominal
    // 只有显式给了 trim 才裁；缺省 0 表示保留整段（首尾帧模型的成片不能裁尾）
    const rawTrim = Number(seg.trim)
    const trimTo = Number.isFinite(rawTrim) && rawTrim > 0 ? Math.min(30, Math.max(0.4, rawTrim)) : 0
    const dur = isVideo && trimTo ? Math.min(probed, trimTo) : probed

    let voice: string | undefined
    let voiceDur: number | undefined
    if (seg.voice && seg.audioMode !== 'native') {
      const vf = materialize(seg.voice, root, tmpDir, `exp-a-${i}`)
      if (fs.existsSync(vf)) {
        voice = vf
        voiceDur = await probeDuration(vf)
      }
    }

    const captions: CaptionCueInput[] = []
    if (Array.isArray(seg.captions)) {
      for (const cue of seg.captions) {
        const text = String(cue?.text ?? '').trim()
        if (!text) continue
        const rawStart = Number(cue.startOffsetMs) || 0
        const rawEnd = Number(cue.endOffsetMs) || 0
        if (rawEnd > dur * 1000 + 1) {
          captionWarnings.push(`第 ${i + 1} 段字幕超出真实时长，已夹紧`)
        }
        const start = Math.max(0, Math.min(dur * 1000, rawStart))
        const end = Math.max(start, Math.min(dur * 1000, rawEnd))
        if (end <= start + 20) continue
        captions.push({
          startOffsetMs: start,
          endOffsetMs: end,
          text,
          ...(cue.sub ? { sub: String(cue.sub) } : {}),
        })
      }
    }

    // 偏移只在镜头时长内有效，夹紧避免拖出荒唐值
    const vo = Math.max(-dur, Math.min(dur, Number(seg.voiceOffset) || 0))
    resolved.push({
      kind: seg.kind === 'transition' ? 'transition' : 'shot',
      file,
      isVideo,
      dur,
      ...(isVideo && trimTo ? { trim: trimTo } : {}),
      voice,
      voiceDur,
      audioMode: seg.audioMode || (seg.voice ? 'tts' : 'none'),
      voiceOffset: vo,
      captions,
    })
  }

  if (resolved.length === 0) throw new Error('没有任何可用的画面或视频，先出图/出片再导出')

  // 接缝在真实片长上再夹一次：短镜最多让出 80%，低于 0.2s 退回硬切
  const effective: EffectiveJoin[] = resolved.map((r, i) => {
    if (i === 0) return { mode: 'cut' }
    const raw = joins[i]
    if (!raw || raw.mode !== 'effect') return { mode: 'cut' }
    const want = Math.max(0, Number(raw.seconds) || 0)
    const max = Math.min(1.5, Math.min(resolved[i - 1].dur, r.dur) * 0.8)
    const seconds = Math.min(want, max)
    if (seconds < 0.2) return { mode: 'cut' }
    return { mode: 'effect', seconds: Math.round(seconds * 100) / 100, xfade: String(raw.xfade || 'fade') }
  })

  const starts: number[] = []
  let total = 0
  for (let i = 0; i < resolved.length; i++) {
    const j = effective[i]
    const start = i === 0 ? 0 : total - (j.mode === 'effect' ? j.seconds : 0)
    starts.push(Math.max(0, start))
    total = starts[i] + resolved[i].dur
  }

  /** 配音比镜头长 → 会被截断，回传给前端告警 */
  const overflows = resolved
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => {
      const avail = Math.max(0.3, r.dur - Math.max(0, r.voiceOffset))
      return !!r.voiceDur && r.voiceDur > avail + 0.2
    })
    .map(({ r, i }) => ({
      shot: i + 1,
      voice: Math.round((r.voiceDur as number) * 10) / 10,
      shotLen: Math.round(r.dur * 10) / 10,
    }))

  const args: string[] = ['-y']
  const vFilters: string[] = []
  const aFilters: string[] = []
  const vIdx: number[] = []
  const cueInputs: { seg: number; start: number; end: number; idx: number }[] = []
  const aInputs: { idx: number; startMs: number; keep: number; cut: boolean; volume?: number }[] = []
  let inputIdx = 0

  // 输入顺序：画面 → 字幕 PNG → 配音（索引必须按这个顺序记）
  resolved.forEach((r) => {
    if (r.isVideo) {
      // 生成转场只取前 N 秒；输入 -t 比在滤镜里 trim 更省解码
      if (r.trim) args.push('-t', r.trim.toFixed(3))
      args.push('-i', r.file)
    } else {
      args.push('-loop', '1', '-t', r.dur.toFixed(3), '-i', r.file)
    }
    vIdx.push(inputIdx++)
  })

  resolved.forEach((r, i) => {
    r.captions.forEach((cue, j) => {
      if (!cue.sub) return
      const sf = materialize(cue.sub, root, tmpDir, `exp-c-${i}-${j}`)
      if (!fs.existsSync(sf)) {
        captionWarnings.push(`第 ${i + 1} 段字幕 PNG 缺失，已跳过`)
        return
      }
      args.push('-i', sf)
      cueInputs.push({
        seg: i,
        start: cue.startOffsetMs / 1000,
        end: cue.endOffsetMs / 1000,
        idx: inputIdx++,
      })
    })
  })

  resolved.forEach((r, i) => {
    if (!r.voice) return
    args.push('-i', r.voice)
    // 配音比镜头长：在镜头末尾收掉（0.12s 淡出），否则会盖住后面几镜的声音，
    // 也会跟字幕的截断点对不上。
    // 起点 = 镜头起点 + 用户拖出来的偏移（不能为负时刻）
    const absStart = Math.max(0, starts[i] + r.voiceOffset)
    // 延后多少就少多少可用时长；提前的话可用时长仍是整镜
    const available = Math.max(0.3, r.dur - Math.max(0, r.voiceOffset))
    const cut = !!r.voiceDur && r.voiceDur > available + 0.2
    aInputs.push({
      idx: inputIdx,
      startMs: Math.round(absStart * 1000),
      keep: cut ? available : 0,
      cut,
    })
    inputIdx++
  })

  // native 镜头直接取视频输入的音轨；与 TTS 镜头一起参与 mix。
  resolved.forEach((r, i) => {
    if (r.audioMode !== 'native' || !r.isVideo) return
    aInputs.push({ idx: vIdx[i], startMs: Math.round(starts[i] * 1000), keep: 0, cut: false, volume: 1 })
  })

  const vTails = resolved.map((r, i) => {
    vFilters.push(
      `[${vIdx[i]}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease:in_range=auto:out_range=tv,` +
        `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0x000000,` +
        `fps=24,setsar=1,format=yuv420p[v${i}]`,
    )
    const cues = cueInputs.filter((cue) => cue.seg === i)
    if (cues.length === 0) return `[v${i}]`
    // 每条 cue 一张整帧透明 PNG，按自己的相对镜头时间窗口叠加
    let cur = `[v${i}]`
    cues.forEach((cue, j) => {
      const tag = `[vw${i}_${j}]`
      vFilters.push(
        `${cur}[${cue.idx}:v]overlay=0:0:format=auto:enable='between(t,${cue.start.toFixed(
          3,
        )},${cue.end.toFixed(3)})'${tag}`,
      )
      cur = tag
    })
    vFilters.push(`${cur}format=yuv420p[vw${i}]`)
    return `[vw${i}]`
  })

  // 折叠：cut 直接拼；effect 用 xfade 重叠（offset 正好等于当前段的起点）
  let vOut = vTails[0]
  for (let i = 1; i < vTails.length; i++) {
    const j = effective[i]
    if (j.mode === 'effect') {
      const tag = `[vx${i}]`
      vFilters.push(
        `${vOut}${vTails[i]}xfade=transition=${j.xfade}:duration=${j.seconds.toFixed(3)}:offset=${starts[i].toFixed(3)}${tag}`,
      )
      vOut = tag
    } else {
      const tag = `[vc${i}]`
      vFilters.push(`${vOut}${vTails[i]}concat=n=2:v=1:a=0${tag}`)
      vOut = tag
    }
  }

  // 字幕 cue 由客户端提供，服务端只加真实段起点；SRT 同时作为烧录源和 sidecar
  const captionCues = resolved
    .flatMap((r, i) =>
      r.captions.map((cue) => ({
        start: starts[i] + cue.startOffsetMs / 1000,
        end: starts[i] + cue.endOffsetMs / 1000,
        text: cue.text,
      })),
    )
    .filter((cue) => cue.end > cue.start + 0.03)
    .sort((a, b) => a.start - b.start)

  let srtFile = ''
  if (captionCues.length > 0) {
    srtFile = outFile.replace(/\.mp4$/i, '.srt')
    const body = captionCues
      .map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`)
      .join('\n')
    fs.writeFileSync(srtFile, body, 'utf8')
  }

  // 有 libass + CJK 字体：用真字幕；否则走 cue PNG overlay
  if (FF?.ass && captionMode !== 'png' && captionCues.length > 0) {
    const fontRatio = Math.min(0.1, Math.max(0.02, Number(captionStyle.fontRatio) || 0.044))
    const bottomRatio = Math.min(0.2, Math.max(0, Number(captionStyle.bottomRatio) || 0.06))
    const maxWidthRatio = Math.min(0.95, Math.max(0.4, Number(captionStyle.maxWidthRatio) || 0.78))
    const fontSize = Math.round(H * fontRatio)
    const marginV = Math.round(H * bottomRatio)
    const marginLR = Math.round((W * (1 - maxWidthRatio)) / 2)
    const bg = assColor(String(captionStyle.background || 'rgba(4,8,14,0.58)'), '&H6604080E')
    const fg = assColor(String(captionStyle.textColor || '#f4f8fc'), '&H00FCF8F4')
    const fontName = FF.font || 'PingFang SC'
    const style =
      `FontName=${fontName},FontSize=${fontSize},` +
      `PrimaryColour=${fg},OutlineColour=${bg},BackColour=${bg},` +
      `BorderStyle=3,Outline=${Math.max(2, Math.round(fontSize * 0.12))},Shadow=0,Spacing=1,` +
      `Alignment=2,MarginV=${marginV},MarginL=${marginLR},MarginR=${marginLR}`
    vFilters.push(
      `${vOut}subtitles=filename=${filtQuote(srtFile)}:` +
        `original_size=${W}x${H}:force_style=${filtQuote(style)}[vsub]`,
    )
    vOut = '[vsub]'
  } else if (captionCues.length > 0) {
    resolved.forEach((r, i) => {
      r.captions.forEach((cue) => {
        if (!cue.sub) captionWarnings.push(`第 ${i + 1} 段字幕缺少 PNG，无法烧录`)
      })
    })
  }

  if (aInputs.length > 0) {
    aInputs.forEach((a, i) => {
      let chain =
        `[${a.idx}:a]aresample=48000,` +
        `aformat=sample_fmts=fltp:channel_layouts=stereo`
      if (a.cut) {
        const fade = 0.12
        const st = Math.max(0, a.keep - fade)
        chain += `,atrim=0:${a.keep.toFixed(3)},asetpts=PTS-STARTPTS`
        if (st > 0) chain += `,afade=t=out:st=${st.toFixed(3)}:d=${fade}`
      }
      chain += `,volume=${a.volume ?? 1.6},adelay=${a.startMs}:all=1[a${i}]`
      aFilters.push(chain)
    })
    aFilters.push(
      `${aInputs.map((_, i) => `[a${i}]`).join('')}` +
        `amix=inputs=${aInputs.length}:normalize=0:dropout_transition=0,` +
        `apad=whole_dur=${total.toFixed(3)},atrim=0:${total.toFixed(3)}[aout]`,
    )
  }

  args.push('-filter_complex', [...vFilters, ...aFilters].join(';'), '-map', vOut)

  if (aInputs.length > 0) {
    args.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000')
  } else {
    args.push('-an')
  }

  args.push(
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '20',
    '-pix_fmt', 'yuv420p',
    '-color_range', 'tv',
    '-r', '24',
    '-movflags', '+faststart',
    '-shortest',
    outFile,
  )

  await runFfmpeg(args)

  // 上报真实片长（静帧段按名义时长、视频段按实际长度，拼完以探测结果为准）
  let real = total
  try {
    const out = await new Promise<string>((resolve, reject) => {
      execFile(
        ffProbe(),
        ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', outFile],
        (err, stdout) => (err ? reject(err) : resolve(stdout)),
      )
    })
    const d = Number(String(out).trim())
    if (Number.isFinite(d) && d > 0) real = d
  } catch {
    /* 探测失败就用估算值 */
  }

  return {
    shots: resolved.filter((r) => r.kind === 'shot').length,
    transitions: resolved.filter((r) => r.kind === 'transition').length,
    seconds: Math.round(real * 10) / 10,
    voiced: aInputs.length,
    subbed: resolved.filter((r) => r.captions.length > 0).length,
    captions: captionCues.length,
    captionWarnings: [...new Set(captionWarnings)],
    ...(srtFile ? { srtFile } : {}),
    overflows,
  }
}


/** 启动期清理：dev server 与独立入口共用，避免上一次的残留作业目录干扰 */
/**
 * 创意会话模型门面用：当前可用的文本模型。
 * 宿主侧看到的 id 是 `sb/<模型键>`，避免与应用内的上游模型名混淆。
 */
export function listStudioModels(): Array<{ id: string; key: string; label: string; vision: boolean }> {
  return listStudioRoutes().flatMap((route) => route.models)
}

/** 一条渠道路由：宿主里一个 provider，对应设置页的一个渠道 */
export type StudioRoute = {
  /** 路由 id（`sb-<渠道 id>`）：宿主配置键与选择器分组标识 */
  id: string
  /** 应用侧渠道 id */
  provider: string
  /** 渠道显示名，作为宿主 provider 的 displayName */
  label: string
  models: Array<{ id: string; key: string; label: string; vision: boolean }>
}

/**
 * 把可用文本模型按应用渠道分组，供创意会话宿主按渠道呈现。
 *
 * 顺序沿用设置页 `providers` 的顺序：用户在设置页把渠道排成什么样，宿主分组就什么样。
 * 只保留有可用文本模型的渠道 —— 空分组在选择器里只是一个点不开的标题。
 * 渠道已被删除（模型仍引用它）的条目丢弃并记日志，不让宿主出现无名分组。
 */
export function listStudioRoutes(): StudioRoute[] {
  const s = getAppSettings()
  const order = (s.providers || []).map((p) => p.id)
  const grouped = new Map<string, StudioRoute>()
  const orphaned: string[] = []
  for (const m of s.models) {
    if (!hasTextCap(m) || !isRunnableModel(m)) continue
    const providerId = String(m.provider || '')
    if (!providerId || !order.includes(providerId)) {
      orphaned.push(m.key)
      continue
    }
    let route = grouped.get(providerId)
    if (!route) {
      const provider = (s.providers || []).find((p) => p.id === providerId)
      route = { id: routeIdForProvider(providerId), provider: providerId, label: String(provider?.label || providerId), models: [] }
      grouped.set(providerId, route)
    }
    route.models.push({
      id: `sb/${m.key}`,
      key: m.key,
      label: m.label || m.model || m.key,
      vision: modelHasCap(m, 'vision') || modelHasCap(m, 'view'),
    })
  }
  if (orphaned.length > 0) {
    console.warn(
      `[studio] ${orphaned.length} 个文本模型的渠道已不存在，未投给创意会话：${orphaned.slice(0, 5).join(', ')}` +
        `${orphaned.length > 5 ? ' …' : ''}`,
    )
  }
  return order.filter((id) => grouped.has(id)).map((id) => grouped.get(id)!)
}

/**
 * 创意会话的默认模型（宿主没有显式选择时用它播种）。
 *
 * 顺序与 `creative-chat` 规范一致：设置页「创意（对话助手）」→「文本 · 常规」→ 第一个可用文本模型。
 * 返回 `sb/<模型键>`；模型表为空时返回 `sb/default` 占位，避免宿主回落到内置官方路由绕过账本 ——
 * 该占位由门面在 `/v1/chat/completions` 上转成可读的未配置提示。
 */
export function studioDefaultModel(): string {
  const s = getAppSettings()
  const usable = (key: string | undefined) => {
    if (!key) return false
    const m = s.models.find((x) => x.key === key)
    return Boolean(m && isUsableChatTextModel(m))
  }
  const creative = String(s.stageModels?.creative || '').trim()
  if (usable(creative)) return `sb/${creative}`
  const textDefault = String(s.defaults?.text || '').trim()
  if (usable(textDefault)) return `sb/${textDefault}`
  const first = pickPreferredFallbackTextModel(s.models)
  return first ? `sb/${first.key}` : 'sb/default'
}

/**
 * 创意会话的输出上限：设置页「创意（对话助手）」的输出上限。
 * `undefined` 表示不限制 —— 请求不带 `max_tokens`，交给渠道默认值。
 */
export function studioCreativeMaxTokens(): number | undefined {
  const value = Number(getAppSettings().stageMaxTokens?.creative)
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined
}

/**
 * 创意会话入口（`/studio/`）的访问控制。
 *
 * 账号模式（配置了 SB_BILLING_BASE）下，创意会话与钱包同级：必须持有效会话才能进入。
 * 本机单操作员模式没有账号体系，入口由「宿主只监听回环」与前置代理（若配置）保护，
 * 这里直接放行 —— 不伪造一层并不存在的登录。
 */
export function authorizeStudioRequest(req: any): {
  ok: boolean
  status?: number
  message?: string
  publicBase: string
  /** 当前操作员的会话令牌（本地与远端计费模式均提取，供模型门面与工具桥精确记账） */
  sessionToken?: string
} {
  const forwardedProto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim()
  const host = String(req?.headers?.host || '127.0.0.1:5273')
  const proto = forwardedProto === 'https' || process.env.SB_PUBLIC_URL?.startsWith('https://') ? 'https' : 'http'
  const publicBase =
    String(process.env.SB_PUBLIC_URL || '').replace(/\/+$/, '') || `${proto}://${host}/studio`

  const headerSession = String(req?.headers?.['x-sb-session'] || '').trim()
  const token = headerSession || parseSessionCookie(req?.headers?.cookie) || parseBearer(req?.headers?.authorization)
  let session: ReturnType<typeof sessionFromToken> = null
  try {
    session = token ? sessionFromToken(token) : null
  } catch {
    session = null
  }

  if (billingModeInfo().mode !== 'remote') {
    // 本地账本模式：放行创意入口，同时透传有效 sessionToken 供 /v1/chat/completions 记账
    return { ok: true, publicBase, ...(session && token ? { sessionToken: token } : {}) }
  }

  if (!session) return { ok: false, status: 401, message: '未登录或会话已过期', publicBase }
  return { ok: true, publicBase, sessionToken: token || undefined }
}

const remoteAdminCache = new Map<string, { exp: number; session: BillingSession | null }>()
const REMOTE_ADMIN_CACHE_TTL_MS = 15_000

async function resolveRemoteSession(req: any): Promise<BillingSession | null> {
  const base = remoteBillingBase()
  if (!base) return null
  const token = extractSessionToken(req)
  if (!token) return null
  const cacheKey = `${base}|${crypto.createHash('sha256').update(token).digest('hex')}`
  const hit = remoteAdminCache.get(cacheKey)
  if (hit && hit.exp > Date.now()) return hit.session
  const headers: Record<string, string> = {
    accept: 'application/json',
    cookie: `sb_session=${encodeURIComponent(token)}`,
  }
  const authHeader = remoteBillingAuthHeader()
  if (authHeader) headers.authorization = authHeader
  else headers.authorization = `Bearer ${token}`
  try {
    const r = await fetch(`${base}/api/auth/me`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(5_000),
    })
    if (!r.ok) return null
    const j: any = await r.json().catch(() => null)
    const u = j?.user
    if (!u || !u.email) {
      remoteAdminCache.set(cacheKey, { exp: Date.now() + 5_000, session: null })
      return null
    }
    const isAdmin =
      Boolean(u.isAdmin) ||
      Boolean(u.is_admin) ||
      String(u.role || '').trim().toLowerCase() === 'admin'
    const session: BillingSession = {
      userId: Number(u.id || 0),
      email: String(u.email),
      role: isAdmin ? 'admin' : 'member',
      isAdmin,
      emailVerified: Boolean(u.email_verified ?? u.emailVerified),
      rawToken: token,
    }
    remoteAdminCache.set(cacheKey, { exp: Date.now() + REMOTE_ADMIN_CACHE_TTL_MS, session })
    return session
  } catch {
    return null
  }
}

async function resolveCurrentSession(req: any, root: string): Promise<BillingSession | null> {
  if (remoteBillingBase()) {
    return await resolveRemoteSession(req)
  }
  try {
    ensureBillingInit(root)
    return getSessionFromRequest(req)
  } catch {
    return null
  }
}

/**
 * 后端统一管理员守卫（支持 local 账本与 desktop remote 云端计费双模式）：
 * - 未登录：返回 HTTP 401 { ok: false, code: 'login_required', message }
 * - 非管理员：返回 HTTP 403 { ok: false, code: 'admin_required', message: '仅管理员可访问此功能' }
 */
export async function requireAdminAccess(
  req: any,
  res: any,
  root: string = appRoot || process.cwd(),
): Promise<BillingSession | null> {
  if (!remoteBillingBase()) {
    try {
      ensureBillingInit(root)
    } catch {
      /* 忽略初始化异常，由 requireAdmin 统一按未登录拒绝 */
    }
    return requireAdmin(req, res)
  }
  const session = await resolveRemoteSession(req)
  if (!session) {
    res.statusCode = 401
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify({ ok: false, kind: 'auth', code: 'login_required', message: '请先登录' }))
    return null
  }
  if (!isAdminUser(session)) {
    res.statusCode = 403
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify({ ok: false, kind: 'auth', code: 'admin_required', message: '仅管理员可访问此功能' }))
    return null
  }
  return { ...session, role: 'admin', isAdmin: true }
}

export function runServerStartupTasks(root: string) {
  /**
   * 内置案例种子：异步灌入，不阻塞启动。
   *
   * 13MB 解压 + 14,344 条写入约 2-3 秒，放在启动路径上会让首屏等待。
   * 灌之前先比对 settings 里的哈希标记，已灌过同版本直接返回（一次 SELECT）。
   * 失败只打日志——用户仍可手工跑 scripts/sync-case-sources.mjs。
   */
  try {
    cleanupStaleJobs(root)
  } catch {
    /* 清理失败不阻塞启动 */
  }
  try {
    sweepStaleDrafts(root)
  } catch {
    /* 清理失败不阻塞启动 */
  }
  try {
    // 安装根缺失即建：否则首次安装与并发读会互相等目录
    ensureInstalledSkillsDir(root)
  } catch {
    /* 只读环境忽略；安装时会给出可读错误 */
  }
  try {
    // 幂等清理存量专家配置中已删/不存在的技能死链，并确保内置专家对齐最新默认技能
    reconcileStoredExpertSkillRefs({
      appRoot: root,
      removeAllMissing: true,
      log: (line: string) => console.log(line),
    })
  } catch {
    /* 专家技能引用对账失败不阻塞启动 */
  }
  try {
    void bootstrapFeishuWsBridges().catch((err: any) => {
      console.warn('[feishu-ws] 启动引导失败:', err?.message || err)
    })
  } catch {
    /* 启动引导失败不阻塞主服务 */
  }
  try {
    startOrchPatrol()
    resumePendingOrchRuns()
  } catch {
    /* 编排巡检与续推引导失败不阻塞主服务 */
  }
  try {
    ensureBillingInit(root)
    startApibPricingSyncScheduler({
      log: (line: string) => console.log(line),
    })
  } catch (err: any) {
    console.warn('[apib-pricing-sync] 启动定时同步失败，已降级使用本地价目表:', err?.message || err)
  }
}

/** 退出前释放渲染作业与草稿 */
export function runServerShutdownTasks() {
  shutdownRenderJobs()
  discardAllDrafts()
  try {
    stopApibPricingSyncScheduler()
  } catch {
    /* ignore */
  }
  try {
    stopOrchPatrol()
  } catch {
    /* ignore */
  }
  try {
    void stopAllFeishuWsBridges().catch(() => {})
  } catch {
    /* ignore */
  }
}

const ACADEMY_JSON_COMPRESS_MIN_BYTES = 512

function appendVaryHeader(res: any, token: string) {
  const existing = res.getHeader?.('vary')
  const raw = Array.isArray(existing) ? existing.join(', ') : String(existing || '')
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (!parts.some((p) => p.toLowerCase() === token.toLowerCase())) {
    parts.push(token)
    res.setHeader('Vary', parts.join(', '))
  }
}

/**
 * 为 GET /api/academy/*（不含 /api/academy/uploads/* 与 /export 二进制流）的 200 JSON 响应
 * 统一附加弱 ETag（基于响应体 SHA-256 前 16 位）、Cache-Control、Vary、
 * If-None-Match → 304 协商缓存，以及基于 Accept-Encoding 的实时 br / gzip 压缩（> 512B 生效）。
 */
async function handleAcademyWithCompressionAndEtag(
  req: any,
  res: any,
  url: string,
  readJson: (r: any) => Promise<any>,
  root: string,
): Promise<boolean> {
  const method = String(req.method || 'GET').toUpperCase()
  const isBinaryAcademyRoute =
    url.startsWith('/api/academy/uploads/') ||
    url.endsWith('/export')
  const enableCacheAndCompress =
    method === 'GET' &&
    url.startsWith('/api/academy/') &&
    !isBinaryAcademyRoute

  if (!enableCacheAndCompress) {
    return handleAcademyHttp(req, res, url, readJson, root)
  }

  const origWrite = typeof res.write === 'function' ? res.write.bind(res) : null
  const origEnd = res.end.bind(res)
  const chunks: Buffer[] = []
  let bypassed = false

  const restore = () => {
    if (origWrite) res.write = origWrite
    res.end = origEnd
  }

  const isEligibleJson200 = () => {
    if (res.headersSent) return false
    const status = Number(res.statusCode || 200)
    if (status !== 200) return false
    const ct = String(res.getHeader?.('content-type') || '').toLowerCase()
    if (!ct.includes('application/json')) return false
    if (res.getHeader?.('content-encoding')) return false
    return true
  }

  if (origWrite) {
    res.write = (...args: any[]) => {
      if (bypassed || !isEligibleJson200()) {
        bypassed = true
        if (chunks.length > 0) {
          for (const prev of chunks.splice(0)) origWrite(prev)
        }
        return origWrite(...args)
      }
      const [chunk, encoding, cb] = args
      if (chunk !== undefined && chunk !== null) {
        chunks.push(
          Buffer.isBuffer(chunk)
            ? chunk
            : Buffer.from(String(chunk), typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8'),
        )
      }
      const callback = typeof encoding === 'function' ? encoding : cb
      if (typeof callback === 'function') callback()
      return true
    }
  }

  res.end = (...args: any[]) => {
    restore()

    const [chunk, encoding, cb] = args
    let finalCb: (() => void) | undefined
    let finalChunk: any = chunk
    let finalEnc: BufferEncoding = 'utf8'
    if (typeof chunk === 'function') {
      finalCb = chunk
      finalChunk = undefined
    } else if (typeof encoding === 'function') {
      finalCb = encoding
    } else {
      if (typeof encoding === 'string') finalEnc = encoding as BufferEncoding
      if (typeof cb === 'function') finalCb = cb
    }

    if (bypassed || !isEligibleJson200()) {
      if (origWrite && chunks.length > 0) {
        for (const prev of chunks.splice(0)) origWrite(prev)
      }
      return origEnd(...args)
    }

    if (finalChunk !== undefined && finalChunk !== null) {
      chunks.push(Buffer.isBuffer(finalChunk) ? finalChunk : Buffer.from(String(finalChunk), finalEnc))
    }

    const rawBuf = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)
    const digest = crypto.createHash('sha256').update(rawBuf).digest('hex').slice(0, 16)
    const etag = `W/"${digest}"`

    res.setHeader('ETag', etag)
    res.setHeader('Cache-Control', 'private, no-cache')
    appendVaryHeader(res, 'Accept-Encoding')

    if (matchesIfNoneMatch(req.headers?.['if-none-match'], etag)) {
      res.statusCode = 304
      res.removeHeader?.('content-type')
      res.removeHeader?.('content-length')
      res.removeHeader?.('content-encoding')
      return finalCb ? origEnd(finalCb) : origEnd()
    }

    let payload = rawBuf
    if (rawBuf.length > ACADEMY_JSON_COMPRESS_MIN_BYTES) {
      const picked = pickEncoding(req.headers?.['accept-encoding'])
      if (picked === 'br') {
        payload = zlib.brotliCompressSync(rawBuf, {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
            [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
            [zlib.constants.BROTLI_PARAM_SIZE_HINT]: rawBuf.length,
          },
        })
        res.setHeader('Content-Encoding', 'br')
      } else if (picked === 'gzip') {
        payload = zlib.gzipSync(rawBuf, { level: 6 })
        res.setHeader('Content-Encoding', 'gzip')
      }
    }

    res.setHeader('Content-Length', String(payload.length))
    return finalCb ? origEnd(payload, finalCb) : origEnd(payload)
  }

  try {
    return await handleAcademyHttp(req, res, url, readJson, root)
  } finally {
    restore()
  }
}

/**
 * 生成 HTTP 处理器。root 是仓库根（含 projects/ 与 public/）。
 * 注意：appRoot 是模块级变量，语义与原先 configureServer 里的赋值一致；
 * 一个进程只应有一个 handler，重复传入不同 root 会告警。
 */
export function createAppHandler({ root }: { root: string }) {
  if (appRoot && appRoot !== root) {
    console.warn(`[server] appRoot 已设置为 ${appRoot}，本次改用 ${root}`)
  }
  appRoot = root

  // 先把本机账本建起来：账号走线上（SB_BILLING_BASE）时本地账本不会再有登录入口，
  // 但本地模型调用仍会经过预扣/结算，缺库时会抛「billing DB 未打开」这种不可读的错误。
  try {
    initBilling(root)
    ensureAcademySeeded()
    // P2：启动后台非阻塞异步任务对账与滞留冻结清理（定时器 unref，绝不阻塞启动/退出）
    startAsyncTaskReconciler({
      root,
      resolveApimartConfig: () => {
        const provider = (getAppSettings().providers || []).find((p: Provider) => p.kind === 'apimart')
        if (!provider) return null
        const apiKey = providerKey(provider)
        if (!apiKey) return null
        return {
          baseUrl: resolveApimartBaseUrl(provider.baseUrl),
          apiKey,
          fetchImpl: getApimartFetch() as typeof fetch,
        }
      },
    })
  } catch (e) {
    console.warn(`[billing] 本机账本初始化失败：${(e as Error)?.message || e}`)
  }

  const handleCostumeAssets = registerCostumeAssetRoutes(null, {
    root,
    defaultImageModel: effImageModel('view'),
    upstreamTimeoutMs: SEEDREAM_TIMEOUT_MS,
    readJson,
    safeProjectName,
    localFileForRef,
    saveProjectImage,
    pickModel: (modelKey?: string) => pickFaceRefineModel(modelKey),
    billingDecision,
    guardImage: guardApimartImage,
    finalizeImage: finalizeApimartImage,
    releaseHold: releaseApimartHold,
    providerKey,
    missingKeyMessage,
    resolveApimartBaseUrl,
    resolveApimartHttpsProxy,
    uploadApimartImage,
    buildApimartImagePayload,
    submitApimartImage,
    pollApimartTask,
    imageUrlsFromTask,
    downloadApimartResult,
  })

  const handleAssetRefine = registerAssetRefineRoutes(null, {
    root,
    outDir: mediaPath(root, 'generated'),
    defaultImageModel: effImageModel('view'),
    upstreamTimeoutMs: SEEDREAM_TIMEOUT_MS,
    readJson,
    safeProjectName,
    parseProjectMediaUrl,
    localFileForRef,
    resolveCreativeFile,
    saveProjectImage,
    pickModel: (modelKey?: string) => pickFaceRefineModel(modelKey),
    billingDecision,
    guardImage: guardApimartImage,
    finalizeImage: finalizeApimartImage,
    releaseHold: releaseApimartHold,
    providerKey,
    missingKeyMessage,
    resolveApimartBaseUrl,
    probeApimartReachable,
    resolveApimartHttpsProxy,
    uploadApimartImage,
    buildApimartImagePayload,
    submitApimartImage,
    pollApimartTask,
    imageUrlsFromTask,
    downloadApimartResult,
  })

  return async (req: any, res: any, next: () => void) => {
    // 出图产物目录（原 configureServer 作用域上的闭包变量，搬移后在这里显式声明）
    const outDir = mediaPath(root, 'generated')
    const url = (req.url || '').split('?')[0]

    // 桌面端「共用线上账号」：账号与钱包接口整体转给线上服务，本机不再建第二套用户库。
    // 未配置 SB_BILLING_BASE 时恒为 false，容器与开发环境行为完全不变。
    if (shouldProxyRemoteBilling(url)) {
      await proxyRemoteBilling(req, res, req.url || url)
      return
    }
    // 线上产出的图/视频：本机没有就先回源落盘，之后与本地产物完全一致（可导出、可保存）
    if (shouldProxyRemoteMedia(url)) {
      if (await proxyRemoteMedia(req, res, url, root)) return
    }

        // itch 等本地入库道具：vendor/itch-props/
        if (url.startsWith('/itch-props/')) {
          try {
            const file = resolveItchPropFile(root, url)
            serveFile(res, req, file, mimeOf(path.extname(file).slice(1) || 'glb'))
          } catch {
            res.statusCode = 404
            res.end()
          }
          return
        }

        // CC0 道具（Poly Haven）：vendor/cc0-props/，按需拉取
        if (url.startsWith('/cc0-props/')) {
          try {
            const raw = String(url).split('?')[0]
            const rel = decodeURIComponent(raw.slice('/cc0-props/'.length))
            const assetId = rel.split('/')[1]
            if (rel.startsWith('polyhaven/') && assetId) {
              await ensurePolyHavenModel(root, assetId)
            }
            const file = resolveCc0PropFile(root, url)
            serveFile(res, req, file, mimeOf(path.extname(file).slice(1) || 'gltf'))
          } catch {
            res.statusCode = 404
            res.end()
          }
          return
        }

        if (url.startsWith('/api/canvas-thumb')) {
          if (await handleCanvasThumb(req, res, req.url || url, root, serveFile)) return
        }

        // 项目媒体：<projects>/<项目>/assets/，和项目数据同生命周期
        if (url.startsWith('/project-assets/')) {
          const parts = url.split('/').filter(Boolean)
          if (parts.length !== 3) {
            res.statusCode = 404
            res.end()
            return
          }
          let file = ''
          try {
            file = locateProjectMediaFile(
              root,
              decodeURIComponent(parts[1]),
              decodeURIComponent(parts[2]),
            )
          } catch {
            res.statusCode = 400
            res.end()
            return
          }
          serveFile(res, req, file, mimeOf(path.extname(file).slice(1) || 'png'))
          return
        }

        // 创意会话媒体：<projects>/creatives/<会话>/...，与创意记录同生命周期
        if (url.startsWith('/creative/')) {
          let file = ''
          try {
            file = resolveCreativeFile(root, decodeURIComponent(url))
          } catch {
            res.statusCode = 400
            res.end()
            return
          }
          serveFile(res, req, file, mimeOf(path.extname(file).slice(1) || 'png'))
          return
        }

        // 直接提供生成产物：vite 的 public 索引在启动时建立，
        // 运行中新写入的文件在 watcher 更新前会被 SPA fallback 吃掉（返回 index.html）。
        // 保留子目录（导出/导入会落在 exports/imports 下），并拒绝路径穿越。
        // prompt-cases：反推案例的证据帧副本（见 server/rea-video.mjs）。
        for (const dir of ['generated', 'videos', 'exports', 'voices', 'publish-packages', 'prompt-cases']) {
          if (url.startsWith(`/${dir}/`)) {
            const baseDir = mediaPath(root, dir)
            const rel = decodeURIComponent(url.slice(dir.length + 2).split('?')[0])
            const file = path.join(baseDir, rel)
            const inside = path.relative(baseDir, file)
            if (!rel || inside.startsWith('..') || path.isAbsolute(inside)) {
              res.statusCode = 400
              res.end()
              return
            }
            serveFile(res, req, file, mimeOf(path.extname(file).slice(1) || 'png'))
            return
          }
        }

        if (
          url.startsWith('/api/auth/') ||
          url.startsWith('/api/billing/') ||
          url.startsWith('/api/admin/ops')
        ) {
          if (await handleBillingHttp(req, res, url, readJson, root)) return
        }

        // 学院教程导出接口：单章 / 整套课程 ZIP（强制管理员鉴权，直接输出二进制流，绕过 JSON 压缩/ETag）
        const academyChapterExportMatch = url.match(/^\/api\/academy\/chapters\/([^/]+)\/export$/)
        if (academyChapterExportMatch) {
          if (String(req.method || 'GET').toUpperCase() !== 'GET') {
            res.statusCode = 405
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.end(JSON.stringify({ ok: false, code: 'method_not_allowed', message: '仅支持 GET 请求' }))
            return
          }
          try {
            ensureBillingInit(root)
            ensureAcademySeeded()
            const admin = requireAdmin(req, res)
            if (!admin) return
            let chId = academyChapterExportMatch[1]
            try {
              chId = decodeURIComponent(chId)
            } catch {
              /* 保留原始段，交由业务返回 404 */
            }
            const exported = await exportChapterZip(chId, { appRoot: root, includeUnpublished: true })
            sendAcademyZipResponse(res, exported)
          } catch (e: any) {
            const status = Number(e?.status) || 500
            res.statusCode = status
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.end(
              JSON.stringify({
                ok: false,
                kind: e?.kind || 'academy',
                ...(e?.code ? { code: e.code } : {}),
                message: e?.message || String(e),
              }),
            )
          }
          return
        }

        const academyCourseExportMatch = url.match(/^\/api\/academy\/courses\/([^/]+)\/export$/)
        if (academyCourseExportMatch) {
          if (String(req.method || 'GET').toUpperCase() !== 'GET') {
            res.statusCode = 405
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.end(JSON.stringify({ ok: false, code: 'method_not_allowed', message: '仅支持 GET 请求' }))
            return
          }
          try {
            ensureBillingInit(root)
            ensureAcademySeeded()
            const admin = requireAdmin(req, res)
            if (!admin) return
            let cId = academyCourseExportMatch[1]
            try {
              cId = decodeURIComponent(cId)
            } catch {
              /* 保留原始段，交由业务返回 404 */
            }
            const exported = await exportCourseZip(cId, { appRoot: root, includeUnpublished: true })
            sendAcademyZipResponse(res, exported)
          } catch (e: any) {
            const status = Number(e?.status) || 500
            res.statusCode = status
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.end(
              JSON.stringify({
                ok: false,
                kind: e?.kind || 'academy',
                ...(e?.code ? { code: e.code } : {}),
                message: e?.message || String(e),
              }),
            )
          }
          return
        }

        if (url.startsWith('/case-media/')) {
          if (await handleCaseMediaHttp(req, res, url, root)) return
        }

        if (
          url === '/api/prompt-cases' ||
          url.startsWith('/api/prompt-cases/') ||
          url === '/api/admin/prompt-cases' ||
          url.startsWith('/api/admin/prompt-cases/')
        ) {
          if (await handlePromptCasesHttp(req, res, req.url || url, readJson, root)) return
        }

        if (
          url === '/api/academy' ||
          url.startsWith('/api/academy/') ||
          url === '/api/admin/academy' ||
          url.startsWith('/api/admin/academy/')
        ) {
          if (await handleAcademyWithCompressionAndEtag(req, res, url, readJson, root)) return
        }

        if (url === '/api/downloads/manifest' || url === '/downloads' || url.startsWith('/downloads/')) {
          if (await handleDownloadsHttp(req, res, url, root)) return
        }

        if (url === '/api/health') {
          const ff = await ensureFf()
          // 视频可用性按当前绑定的视频渠道判断：早先只认 kind==='ark'，
          // 换成 APIMart 后即使 Key 正常也会误报 videoReady:false。
          const videoPick = pickModel('video')
          const videoRefPick = pickModel('videoRef')
          const videoReady = [videoPick, videoRefPick].some(({ provider }) =>
            provider ? Boolean(providerKey(provider)) : Boolean(readApiKey()),
          )
          // 配音可用性看当前绑定的音频渠道，不再只看 macOS say：
          // Linux 容器里没有 say，但 MiniMax/火山/APIMart 仍能正常出声。
          const audioPick = pickModel('audio')
          const audioKeyReady = audioPick.provider ? Boolean(providerKey(audioPick.provider)) : false
          const sayReady = fs.existsSync(SAY)
          const billing = billingModeInfo()
          res.setHeader('Content-Type', 'application/json')
          res.end(
            JSON.stringify({
              hasKey: Boolean(readApiKey()),
              // 账号与钱包走本地账本还是线上服务（计费强制常开）
              billingMode: billing.mode,
              billingBase: billing.base,
              billingEnabled: true,
              ffmpegAss: ff.ass,
              ffmpegCaptionFont: ff.font || '',
              ffmpegPath: ff.bin,
              model: effImageModel(),
              videoModel: effVideoModel(),
              videoRefModel: effVideoRefModel(),
              videoReady,
              ffmpegReady: fs.existsSync(FFMPEG),
              ttsReady: audioKeyReady || sayReady,
              ttsProvider: audioKeyReady
                ? `${audioPick.provider?.kind}:${audioPick.entry?.model || ''}`
                : sayReady
                  ? 'macos-say'
                  : '',
            }),
          )
          return
        }

        // ---- 聊天线程：按项目/工作台/集/镜头隔离，只存文本和摘要 ----
        if (url === '/api/chat-thread') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const rootDir = resolveRoot(root)
          try {
            dbPath(rootDir)
            const q = new URL(req.url || '', 'http://x')
            const readKey = (source: Record<string, unknown> | URLSearchParams) => {
              const get = (k: string) =>
                source instanceof URLSearchParams ? source.get(k) : (source[k] as unknown)
              const project = safeProjectName(String(get('project') || ''))
              const surface = String(get('surface') || '').trim()
              if (!/^[a-z0-9-]{1,40}$/.test(surface)) throw new Error(`surface 不合法：${surface}`)
              const ep = Number(get('episode'))
              const episode = Number.isFinite(ep) ? Math.max(0, Math.floor(ep)) : 0
              const shotId = String(get('shotId') || '').trim().slice(0, 80)
              return { project, surface, episode, shotId }
            }
            if (req.method === 'GET') {
              res.end(JSON.stringify({ ok: true, thread: getChatThread(readKey(q.searchParams)) ?? null }))
              return
            }
            if (req.method === 'DELETE') {
              deleteChatThread(readKey(q.searchParams))
              res.end(JSON.stringify({ ok: true }))
              return
            }
            if (req.method === 'PUT') {
              const body = await readJson(req)
              const key = readKey(body || {})
              if (!Array.isArray(body.messages)) throw new Error('messages 必须是数组')
              if (body.activeSkills !== undefined && !Array.isArray(body.activeSkills)) {
                throw new Error('activeSkills 必须是数组')
              }
              const thread = saveChatThread(key, body.messages, body.activeSkills || [])
              res.end(JSON.stringify({ ok: true, thread }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 GET / PUT / DELETE' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 创意会话：按 project 过滤列表；线程、源视频与产物都按会话隔离 ----
        if (url === '/api/creative/sessions' || url.startsWith('/api/creative/sessions/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const rootDir = resolveRoot(root)
          try {
            dbPath(rootDir)
            const tail = url.slice('/api/creative/sessions'.length).replace(/^\/+/, '')
            if (req.method === 'GET') {
              if (!tail) {
                const q = new URL(req.url || '', 'http://x')
                const projectQ = q.searchParams.get('project')
                const projectArg = q.searchParams.has('project') ? projectQ ?? '' : undefined
                res.end(
                  JSON.stringify({
                    ok: true,
                    sessions: (listCreativeSessions as (
                      r: string,
                      limit?: number,
                      projectFilter?: string,
                    ) => ReturnType<typeof listCreativeSessions>)(
                      root,
                      Number(q.searchParams.get('limit')) || 100,
                      projectArg,
                    ),
                  }),
                )
                return
              }
              const [id, sub] = tail.split('/')
              if (sub === 'thread') {
                const thread = getCreativeThread(root, id)
                res.end(JSON.stringify({ ok: true, thread }))
                return
              }
              if (sub === 'artifacts') {
                res.end(JSON.stringify({ ok: true, artifacts: listCreativeArtifacts(root, id) }))
                return
              }
              if (!sub) {
                const summary = creativeSessionSummary(root, id)
                if (!summary) {
                  res.statusCode = 404
                  res.end(JSON.stringify({ ok: false, message: `创意会话不存在：${id}` }))
                  return
                }
                // 旧会话可以看、可以导出，但不能继续对话：界面拿到这句就直接展示
                res.end(
                  JSON.stringify({
                    ok: true,
                    session: { ...summary, openable: false, notice: LEGACY_SESSION_NOTICE },
                  }),
                )
                return
              }
              res.statusCode = 404
              res.end(JSON.stringify({ ok: false, message: '未知的创意会话资源' }))
              return
            }
            if (req.method === 'POST' && !tail) {
              const body = await readJson(req)
              const session = (createCreativeSession as (
                r: string,
                init?: { title?: string; mode?: unknown; project?: string },
              ) => ReturnType<typeof createCreativeSession>)(root, {
                title: body?.title,
                mode: body?.mode,
                project: body?.project,
              })
              res.end(JSON.stringify({ ok: true, session }))
              return
            }
            if (req.method === 'PUT') {
              const body = await readJson(req)
              const [id, sub] = tail.split('/')
              if (sub === 'thread') {
                const thread = saveCreativeThread(root, id, body?.messages, body?.activeSkills || [])
                res.end(JSON.stringify({ ok: true, thread }))
                return
              }
              if (sub) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '未知的创意会话资源' }))
                return
              }
              const session = touchCreativeSession(root, id, {
                ...(body?.title !== undefined ? { title: body.title } : {}),
                ...(body?.mode !== undefined ? { mode: body.mode } : {}),
                ...(body?.project !== undefined ? { project: body.project } : {}),
                ...(body?.expertId !== undefined ? { expertId: body.expertId } : {}),
              })
              if (!session) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: `创意会话不存在：${id}` }))
                return
              }
              res.end(JSON.stringify({ ok: true, session }))
              return
            }
            if (req.method === 'DELETE') {
              if (!tail) {
                res.statusCode = 400
                res.end(JSON.stringify({ ok: false, message: '缺少会话 id' }))
                return
              }
              const removed = deleteCreativeSession(root, tail.split('/')[0])
              res.end(JSON.stringify({ ok: true, removed }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 GET / POST / PUT / DELETE' }))
          } catch (e: any) {
            // 线程超限是用户可恢复的输入问题，不是服务端故障；
            // 旧表只读是「预期行为」，返回 410 而不是 400，客户端才能据此提示迁移
            const tooLarge = e?.kind === 'thread-too-large'
            res.statusCode = tooLarge ? 413 : Number(e?.status) || 400
            res.end(JSON.stringify({ ok: false, kind: e?.kind || 'creative-error', message: e?.message || String(e) }))
          }
          return
        }

        // ---- 创意媒体：摄取、探测、切分、抽帧 ----
        if (url === '/api/creative/ingest' || url === '/api/creative/analyze' || url === '/api/creative/adapters') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const rootDir = resolveRoot(root)
          try {
            dbPath(rootDir)
            const settings = getAppSettings()
            // 环境变量兜底：容器部署时地址与凭据从环境注入
            const creative = applyCreativeEnvDefaults(normalizeCreativeSettings(settings.creative), process.env).settings

            if (url === '/api/creative/adapters') {
              res.end(
                JSON.stringify({
                  ok: true,
                  adapters: listIngestAdapters(creative),
                  ffmpeg: ffmpegStatus(),
                  analysis: creative.analysis,
                }),
              )
              return
            }
            if (req.method !== 'POST') {
              res.statusCode = 405
              res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
              return
            }

            const body = await readJson(req, url === '/api/creative/ingest' ? 0 : JSON_BODY_DEFAULT_MAX)

            if (url === '/api/creative/ingest') {
              const sessionId = String(body.sessionId || '')
              if (!creativeSessionSummary(root, sessionId)) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: `创意会话不存在：${sessionId || '(空)'}` }))
                return
              }
              const urlText = String(body.url || '').trim()
              const dataText = String(body.data || '').trim()
              if (urlText) {
                res.statusCode = 400
                res.end(
                  JSON.stringify({
                    ok: false,
                    message:
                      '创意室仅支持本地上传视频。抖音 / B 站等平台链接请在「素材页 → 链接下载」摄取。',
                  }),
                )
                return
              }
              if (!dataText) {
                res.statusCode = 400
                res.end(JSON.stringify({ ok: false, message: '请上传视频文件' }))
                return
              }
              const sessionDir = creativeSessionDir(root, sessionId)
              const sourceId = `src-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
              const got = await ingestCreativeSource(
                { data: body.data, name: body.name, adapter: body.adapter || 'upload' },
                { sessionId, sourceId, sourcesDir: path.join(sessionDir, 'sources') },
                creative,
              )
              let probe = null
              let probeError = ''
              try {
                probe = await probeMedia(got.file)
              } catch (e: any) {
                probeError = e?.message || String(e)
              }
              const meta = got.meta || {}
              const source = insertCreativeSource(root, sessionId, {
                id: sourceId,
                kind: 'video',
                platform: String(meta.platform || ''),
                platformId: String(meta.platformId || ''),
                author: String(meta.author || ''),
                title: String(meta.title || ''),
                url: String(meta.url || body.url || ''),
                file: `/creative/${sessionId}/sources/${path.basename(got.file)}`,
                bytes: got.bytes,
                ...(probe
                  ? {
                      duration: probe.duration,
                      width: probe.width,
                      height: probe.height,
                      fps: probe.fps,
                      bitrate: probe.bitrate,
                      vcodec: probe.vcodec,
                      acodec: probe.acodec,
                      hasAudio: probe.hasAudio,
                    }
                  : {}),
                meta: { adapter: got.adapter, warnings: got.warnings || [] },
              })
              // 封面失败不阻塞摄取：用户仍可切分与抽帧
              let cover = ''
              try {
                const coverName = `${sourceId}-cover-${crypto.randomBytes(2).toString('hex')}.jpg`
                const got2 = await extractCreativeCover(got.file, path.join(sessionDir, 'frames', coverName))
                cover = `/creative/${sessionId}/frames/${path.basename(got2.file)}`
                patchCreativeSource(root, sourceId, { cover })
              } catch {
                /* 封面可选 */
              }
              res.end(
                JSON.stringify({
                  ok: true,
                  adapter: got.adapter,
                  adapterLabel: got.adapterLabel,
                  warnings: got.warnings || [],
                  probeError,
                  source: getCreativeSource(root, sourceId),
                }),
              )
              return
            }

            // /api/creative/analyze
            const sourceId = String(body.sourceId || '')
            const source = getCreativeSource(root, sourceId)
            if (!source) {
              res.statusCode = 404
              res.end(JSON.stringify({ ok: false, message: `源视频不存在：${sourceId || '(空)'}` }))
              return
            }
            const sessionId = source.sessionId
            const sessionDir = creativeSessionDir(root, sessionId)
            const file = resolveCreativeFile(root, source.file)
            const action = String(body.action || 'probe')

            if (action === 'probe') {
              const probe = await probeMedia(file)
              const updated = patchCreativeSource(root, sourceId, {
                duration: probe.duration,
                width: probe.width,
                height: probe.height,
                fps: probe.fps,
                bitrate: probe.bitrate,
                vcodec: probe.vcodec,
                acodec: probe.acodec,
                hasAudio: probe.hasAudio,
              })
              res.end(JSON.stringify({ ok: true, probe, source: updated }))
              return
            }

            if (action === 'split') {
              const analysis = creative.analysis || {}
              const threshold = body.threshold == null ? analysis.threshold : Number(body.threshold)
              const minShotSeconds =
                body.minShotSeconds == null ? analysis.minShotSeconds : Number(body.minShotSeconds)
              const split = await splitScenes(file, { threshold, minShotSeconds })
              const maxShots = creative.limits?.maxShots ?? 40
              if (split.shots.length > maxShots) {
                res.statusCode = 400
                res.end(
                  JSON.stringify({
                    ok: false,
                    kind: 'too-many-shots',
                    message: `切分出 ${split.shots.length} 个镜头，超过上限 ${maxShots}；把阈值调高或缩短视频`,
                  }),
                )
                return
              }
              const existing = listCreativeShots(root, sourceId)
              // 重新切分：旧结果只标记过期，证据帧与分析结果保留
              const kept = new Map<number, { frames: string[]; analysis: unknown; status: string }>()
              existing.forEach((s) => {
                if (s.frames.length || s.analysis) {
                  kept.set(s.index, { frames: s.frames, analysis: s.analysis, status: 'stale' })
                }
              })
              const shots = replaceCreativeShots(
                root,
                sourceId,
                split.shots.map((s, i) => ({
                  start: s.start,
                  end: s.end,
                  frames: kept.get(i)?.frames ?? [],
                  status: kept.get(i)?.status ?? 'pending',
                  analysis: kept.get(i)?.analysis ?? null,
                })),
              )
              res.end(
                JSON.stringify({
                  ok: true,
                  duration: split.duration,
                  threshold: split.threshold,
                  shots,
                  staleCount: [...kept.values()].length,
                }),
              )
              return
            }

            if (action === 'frames') {
              const all = listCreativeShots(root, sourceId)
              if (!all.length) {
                res.statusCode = 400
                res.end(JSON.stringify({ ok: false, message: '还没有切分结果，先执行切分再抽帧' }))
                return
              }
              const wanted = Array.isArray(body.shotIndexes) && body.shotIndexes.length
                ? all.filter((s) => body.shotIndexes.map(Number).includes(s.index))
                : all
              const framesPerShot = Math.round(
                Math.min(
                  creative.limits?.maxFramesPerShot ?? 3,
                  Math.max(1, Number(body.framesPerShot) || creative.analysis?.framesPerShot || 1),
                ),
              )
              const results = []
              for (const shot of wanted) {
                const span = Math.max(0.05, shot.end - shot.start)
                const times =
                  framesPerShot === 1
                    ? [shot.start + span / 2]
                    : Array.from({ length: framesPerShot }, (_, i) =>
                        shot.start + span * ((i + 0.5) / framesPerShot),
                      )
                const frames = []
                const usedTimes = []
                const errors = []
                for (const t of times) {
                  const name = `${sourceId}-s${String(shot.index).padStart(2, '0')}-${crypto.randomBytes(2).toString('hex')}.jpg`
                  try {
                    const grabbed = await extractCreativeFrame(
                      file,
                      t,
                      path.join(sessionDir, 'frames', name),
                    )
                    frames.push(`/creative/${sessionId}/frames/${path.basename(grabbed.file)}`)
                    usedTimes.push(grabbed.at)
                  } catch (e: any) {
                    errors.push(e?.message || String(e))
                  }
                }
                // 重抽时覆盖，否则在旧帧后追加；空结果不动旧帧
                const nextFrames = frames.length
                  ? Boolean(body.overwrite)
                    ? frames
                    : [...shot.frames, ...frames]
                  : shot.frames
                const updated = patchCreativeShot(root, sourceId, shot.index, {
                  frames: nextFrames,
                  ...(frames.length ? { status: 'framed' } : {}),
                })
                results.push({ index: shot.index, frames: nextFrames, times: usedTimes, errors, shot: updated })
              }
              res.end(JSON.stringify({ ok: true, framesPerShot, shots: results }))
              return
            }

            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: `未知的分析动作：${action}` }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, kind: e?.kind || 'creative-media-error', message: e?.message || String(e) }))
          }
          return
        }

        /**
         * 内部 VLM 中转：给 rea-video 这类外部进程用。
         *
         * 为什么需要它：rea-video 用 Python requests 按普通 JSON 解析
         * `chat/completions`，而 APIMart 即使不传 stream 也只回 SSE
         * （`data: {...}` + `data: [DONE]`），于是它报
         * `Expecting value: line 1 column 1`。另外子进程也拿不到 apimart 的
         * 代理/IPv4 处理。这里用应用自己的 lite 客户端转发并按 parseChatBody
         * 归一成普通 OpenAI JSON 响应。
         *
         * 鉴权：只认 studio 内部令牌（宿主插件同款），不暴露到浏览器；
         * 密钥永不回显，模型固定从设置解析，不接受调用方指定 baseUrl。
         */
        // rea-video 会在 BASE_URL 后拼 /chat/completions，所以同时接受带 /v1 的写法
        if (
          (url === '/api/prompt-cases/vlm-proxy' || url === '/api/prompt-cases/vlm-proxy/v1/chat/completions') &&
          req.method === 'POST'
        ) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          // 两种传递方式都收：外部 CLI 通常只支持 Authorization: Bearer
          const bearer = String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim()
          const token = String(req.headers?.['x-studio-internal'] || '') || bearer
          const expected = String(process.env.SB_STUDIO_INTERNAL_TOKEN || '').trim()
          if (!expected || token !== expected) {
            res.statusCode = 403
            res.end(JSON.stringify({ ok: false, message: '内部接口，需要宿主令牌' }))
            return
          }
          try {
            const body = await readJson(req)
            /**
             * 模型解析顺序：`modelKey`（应用内键）→ `model`（上游模型名）→ 默认。
             *
             * 外部 CLI 只会在请求体里发 `model`（rea-video 就是 `{"model": "gpt-5.1"}`），
             * 只认 `modelKey` 会静默回退到默认模型——用户在下拉里选的模型形同虚设，
             * 日志里却显示着他选的那个名字。
             */
            const wantedModelKey = String(body?.modelKey || '').trim()
            const wantedModel = String(body?.model || '').trim()
            const picked = wantedModelKey
              ? pickVisionModel(wantedModelKey)
              : wantedModel
                ? pickVisionModelByUpstreamName(wantedModel)
                : pickVisionModel('')
            if (picked.error || !picked.entry) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  message: `视觉模型不可用：${picked.error === 'model-key-not-found' ? `找不到模型「${wantedModelKey || wantedModel}」` : picked.error || ''}`,
                }),
              )
              return
            }
            const entry = picked.entry
            const provider = picked.provider
            const key = providerKey(provider)
            if (!provider || !key) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '视觉模型渠道没有 API Key' }))
              return
            }
            let vlmBill: ReturnType<typeof guardApimartVision> | null = guardApimartVision({
              provider,
              providerKind: provider.kind || '*',
              req,
              model: entry.model,
              body: {
                messages: body?.messages || [],
                maxTokens: Number(body?.max_tokens) || 1800,
                projectId: body?.projectId || body?.project || '',
              },
            })
            if (vlmBill?.error) {
              res.statusCode = vlmBill.error.status || 402
              res.end(JSON.stringify({ ok: false, ...vlmBill.error }))
              return
            }
            const base = providerBaseUrl(provider)
            // apimart 必须走它自己的 fetch（代理 + IPv4）
            const doFetch = provider.kind === 'apimart' ? getApimartFetch() : fetch
            try {
              const r = await doFetch(`${base}/chat/completions`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  model: entry.model,
                  messages: body?.messages || [],
                  max_tokens: Number(body?.max_tokens) || 1800,
                  temperature: 0.2,
                  ...(body?.stream ? { stream: true } : {}),
                }),
              })
              const raw = await r.text()
              if (!r.ok) {
                if (vlmBill) {
                  releaseApimartHold(vlmBill, 'vlm_proxy_upstream_error')
                  vlmBill = null
                }
                if (provider.kind === 'apimart' && r.status === 402) {
                  const up = upstreamApimartBillingMessage(new Error(raw.slice(0, 200)))
                  res.statusCode = 402
                  res.end(JSON.stringify({ ok: false, ...up }))
                  return
                }
                /**
                 * 透传上游状态码而不是一律 502：限流（429）与上游 5xx 是「可以再试」
                 * 的信号，压成 502 会让调用方分不清该重试还是该改配置。
                 * 429/5xx 时给一句人话，其余保留原文摘要便于排查。
                 */
                const retryable = r.status === 429 || r.status >= 500
                res.statusCode = retryable ? r.status : 502
                res.end(
                  JSON.stringify({
                    ok: false,
                    kind: retryable ? 'upstream-busy' : 'upstream-error',
                    message: retryable
                      ? `视觉模型服务暂时不可用（${provider.label || provider.kind} ${r.status}），稍后重试；本次未产出视觉判定`
                      : `${provider.label || provider.kind} ${r.status}: ${raw.slice(0, 300)}`,
                    detail: raw.slice(0, 300),
                  }),
                )
                return
              }
              // SSE → 普通 JSON：rea-video 只认非流式响应
              const parsed = parseChatBody(raw, r.headers.get('content-type') || '')
              if (vlmBill) {
                try {
                  finalizeApimartVision(vlmBill, (parsed as any)?.usage, {
                    response: parsed,
                    headers: r.headers,
                    outputText: String((parsed as any)?.choices?.[0]?.message?.content ?? ''),
                  })
                  vlmBill = null
                } catch (billErr: any) {
                  vlmBill = null
                  res.statusCode = 402
                  res.end(JSON.stringify({ ok: false, kind: 'billing', message: billErr?.message || String(billErr) }))
                  return
                }
              }
              res.end(JSON.stringify(parsed))
            } catch (fetchErr) {
              if (vlmBill) {
                releaseApimartHold(vlmBill, 'vlm_proxy_exception')
                vlmBill = null
              }
              throw fetchErr
            }
          } catch (e: any) {
            res.statusCode = 502
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 创意产物：保存反推结果（服务端二次校验 reverse-v1）----
        if (url === '/api/creative/artifacts') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          try {
            const body = await readJson(req)
            const sessionId = String(body.sessionId || '')
            const checked = validateSkillContract('reverse-v1', body.payload)
            if (!checked.ok) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  kind: 'contract-invalid',
                  message: `反推结果不符合 reverse-v1：${checked.errors.join('；')}`,
                }),
              )
              return
            }
            const value = checked.value as Record<string, unknown>
            const title =
              String(body.title || '').trim() ||
              `${String((value.source as Record<string, unknown>)?.platform || '视频')}拆解 · ${
                Array.isArray(value.shots) ? value.shots.length : 0
              } 镜`
            const artifact = saveCreativeArtifact(root, sessionId, {
              kind: String(body.kind || 'reverse'),
              title,
              sourceId: String(body.sourceId || ''),
              payload: value,
              modelLabel: String(body.modelLabel || ''),
            })
            res.end(JSON.stringify({ ok: true, artifact }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, kind: 'artifact-error', message: e?.message || String(e) }))
          }
          return
        }

        // ---- 创意产物：导出与晋升（晋升只走现有项目写入路径）----
        if (url === '/api/creative/promote' || url === '/api/creative/export') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const rootDir = resolveRoot(root)
          try {
            dbPath(rootDir)
            if (req.method !== 'POST') {
              res.statusCode = 405
              res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
              return
            }
            const body = await readJson(req)
            const artifactId = String(body.artifactId || '')
            const artifact = getCreativeArtifact(root, artifactId)
            if (!artifact) {
              res.statusCode = 404
              res.end(JSON.stringify({ ok: false, message: `产物不存在：${artifactId || '(空)'}` }))
              return
            }
            const payload = artifact.payload && typeof artifact.payload === 'object' ? artifact.payload : {}
            const session = getCreativeSessionRecord(root, artifact.sessionId)
            const sourceUrl = String(body.sourceUrl || '')

            if (url === '/api/creative/export') {
              res.end(
                JSON.stringify({
                  ok: true,
                  format: 'json',
                  title: artifact.title || session?.title || '',
                  payload,
                  text: reversePackToText(payload as Record<string, unknown>, artifact.title || session?.title || ''),
                }),
              )
              return
            }

            const result = promoteReversePack(root, payload as Record<string, unknown>, {
              sessionId: artifact.sessionId,
              sourceId: artifact.sourceId,
              sourceUrl,
              title: String(body.title || artifact.title || session?.title || ''),
              style: String(body.style || ''),
              aspect: String(body.aspect || ''),
              target: body.target === 'existing' ? 'existing' : 'new',
              projectName: String(body.projectName || ''),
              episode: Number(body.episode) || 1,
            })
            res.end(JSON.stringify({ ok: true, ...result }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, kind: e?.kind || 'promote-error', message: e?.message || String(e) }))
          }
          return
        }

        // ---- MCP 市场与创意代理 ----
        if (url === '/api/mcp/market' && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const u = new URL(req.url || '/', 'http://local')
            const items = mcpMarketSearch({
              keyword: u.searchParams.get('keyword') || '',
              category: u.searchParams.get('category') || '',
            })
            res.end(JSON.stringify({ ok: true, items }))
          } catch (e: any) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }
        if (url === '/api/mcp/servers' && req.method === 'GET') {
          if (!(await requireAdminAccess(req, res, root))) return
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            res.end(JSON.stringify({ ok: true, servers: listConfiguredMcpServers() }))
          } catch (e: any) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }
        if (url === '/api/mcp/install' && req.method === 'POST') {
          if (!(await requireAdminAccess(req, res, root))) return
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            dbPath(resolveRoot(root))
            const body = await readJson(req)
            const marketId = String(body.marketId || '').trim()
            if (!marketId) throw new Error('缺少 marketId')
            const server = installMcpFromMarket(marketId)
            res.end(JSON.stringify({ ok: true, server }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }
        if (url.startsWith('/api/mcp/servers/')) {
          if (!(await requireAdminAccess(req, res, root))) return
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const serverId = decodeURIComponent(url.slice('/api/mcp/servers/'.length).replace(/\/+$/, ''))
          try {
            if (req.method === 'PATCH') {
              dbPath(resolveRoot(root))
              const body = await readJson(req)
              const server = saveMcpServerPatch(serverId, body || {})
              res.end(JSON.stringify({ ok: true, server }))
              return
            }
            if (req.method === 'DELETE') {
              dbPath(resolveRoot(root))
              removeMcpServer(serverId)
              res.end(JSON.stringify({ ok: true }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 PATCH / DELETE' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }
        if (url === '/api/mcp/creative-tools' && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const tools = await listCreativeMcpToolDescriptors(creativeMcpServers())
            res.end(JSON.stringify({ ok: true, tools }))
          } catch (e: any) {
            res.statusCode = 502
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }
        if (url === '/api/mcp/call' && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            dbPath(resolveRoot(root))
            const body = await readJson(req)
            const tool = String(body.tool || '').trim()
            const args = body.arguments && typeof body.arguments === 'object' ? body.arguments : {}
            const servers = creativeMcpServers()
            const parsed = parseMcpToolExternalName(
              tool,
              servers.map((s: { id: string }) => s.id),
            )
            if (!parsed) throw new Error('未知或未启用的 MCP 工具')
            const server = getMcpServerWithSecret(parsed.serverId)
            if (!server) throw new Error('找不到 MCP 配置')
            if (!server.creativeChat) throw new Error('该 MCP 未勾选创意聊天')
            const result = await callMcpTool(server, parsed.toolName, args)
            res.end(JSON.stringify({ ok: result.ok !== false, result: result.text, raw: result.raw }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- SkillHub 市场（服务端代理）----
        if (url === '/api/skillhub/categories' && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const items = await skillhubCategories()
            res.end(JSON.stringify({ ok: true, items }))
          } catch (e: any) {
            res.statusCode = 502
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }
        if (url.startsWith('/api/skillhub/skills')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const tail = url.slice('/api/skillhub/skills'.length).replace(/^\/+/, '')
          try {
            if (!tail && req.method === 'GET') {
              const u = new URL(req.url || '/', 'http://local')
              const out = await skillhubList({
                keyword: u.searchParams.get('keyword') || '',
                category: u.searchParams.get('category') || '',
                sortBy: u.searchParams.get('sortBy') || 'downloads',
                page: Number(u.searchParams.get('page')) || 1,
                pageSize: Number(u.searchParams.get('pageSize')) || 24,
              })
              res.end(JSON.stringify({ ok: true, ...out }))
              return
            }
            if (tail && req.method === 'GET') {
              const u = new URL(req.url || '/', 'http://local')
              const slug = decodeURIComponent(tail.split('/')[0] || tail)
              const detail = await skillhubDetail(slug, u.searchParams.get('namespace') || '')
              res.end(JSON.stringify({ ok: true, detail }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '不支持该 SkillHub 请求' }))
          } catch (e: any) {
            res.statusCode = e?.status === 404 ? 404 : 502
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }
        if (url === '/api/skillhub/install' && req.method === 'POST') {
          if (!(await requireAdminAccess(req, res, root))) return
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            dbPath(resolveRoot(root))
            const body = await readJson(req)
            const slug = String(body.slug || '').trim()
            const namespace = String(body.namespace || '').trim()
            let version = String(body.version || '').trim()
            let skillId = String(body.id || slug).trim()
            if (!slug) throw new Error('缺少技能 slug')

            const detail = await skillhubDetail(slug, namespace)
            const ns = namespace || String(detail.namespace || '')
            if (!version) version = String(detail.latestVersion || '')
            if (!version) throw new Error('SkillHub 未返回可安装的版本')

            const zip = await skillhubDownloadZip(slug, ns, version)
            const { text, files } = parseSkillPackage(Buffer.from(zip))
            const manifestName = manifestNameFromSkillText(text)
            if (manifestName) skillId = manifestName
            skillId = safeSkillId(skillId)
            const profile = classifySkillProfile(skillId, text, 'skillhub')

            const existing = getSkillInstallBySource(ns, slug)
            if (existing && existing.id !== skillId) {
              deleteSkillInstall(existing.id)
              removeInstalledSkill(root, existing.id)
            }

            const written = writeInstalledSkill(root, skillId, files)
            const saved = upsertSkillInstall({
              id: skillId,
              provider: 'skillhub',
              slug,
              namespace: ns,
              version,
              text,
              meta: {
                homepage: skillhubHomepage(ns, slug),
                name: String(detail.name || slug),
                summary: String(detail.summary || ''),
                profile,
                dir: written.dir,
                fileCount: written.fileCount,
                totalBytes: written.totalBytes,
                origin: 'skillhub',
              },
            })
            deleteSkillOverride(skillId)
            // 新技能要进专家技能根：白名单按 id 判定，不同步的话「已安装但专家用不到」
            notifySettingsChanged('skills')
            res.end(
              JSON.stringify({
                ok: true,
                profile,
                skill: {
                  id: saved!.id,
                  text: saved!.text,
                  builtinText: saved!.text,
                  source: 'skillhub',
                  profile,
                  attachments: listSkillAttachments(root, skillId),
                  fileCount: listSkillAttachments(root, skillId).length,
                  skillhub: {
                    slug: saved!.slug,
                    namespace: saved!.namespace,
                    version: saved!.version,
                    homepage: saved!.meta?.homepage,
                    name: saved!.meta?.name,
                  },
                },
              }),
            )
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url.startsWith('/api/skill-installs/') && req.method === 'DELETE') {
          if (!(await requireAdminAccess(req, res, root))) return
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            dbPath(resolveRoot(root))
            const id = safeSkillId(decodeURIComponent(url.slice('/api/skill-installs/'.length).replace(/\/+$/, '')))
            if (!getSkillInstall(id)) {
              // 内置技能不可卸载：文件随代码分发，删了会破坏仓库与安装包
              const builtin = listSkillFiles(root).skills.some((s) => s.id === id)
              throw new Error(
                builtin ? `技能「${id}」是内置技能，不能卸载` : `未安装技能「${id}」`,
              )
            }
            // 先删目录再删记录：目录删失败时记录还在，用户可重试
            removeInstalledSkill(root, id)
            deleteSkillInstall(id)
            // 卸载要把它从专家技能根里摘掉，否则模型还能在候选列表里看到它
            notifySettingsChanged('skills')
            res.end(JSON.stringify({ ok: true }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/skills/upload' && req.method === 'POST') {
          if (!(await requireAdminAccess(req, res, root))) return
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            dbPath(resolveRoot(root))
            const buf = await readBody(req, 70 * 1024 * 1024)
            const contentType = String(req.headers['content-type'] || '')
            let text = ''
            if (contentType.includes('application/json')) {
              const j = JSON.parse(buf.toString('utf8'))
              text = String(j.text || '')
            } else if (contentType.includes('multipart/form-data')) {
              throw new Error('请使用 zip 上传接口 /api/skills/upload-zip')
            } else {
              text = buf.toString('utf8')
            }
            if (!text.trim()) throw new Error('技能正文不能为空')
            const manifestName = manifestNameFromSkillText(text)
            if (!manifestName) throw new Error('SKILL.md 缺少 name')
            const skillId = safeSkillId(manifestName)
            const profile = classifySkillProfile(skillId, text, 'upload')
            // 纯文本上传没有附件：落盘只有一个 SKILL.md，附件计数为 0
            const written = writeInstalledSkill(root, skillId, [{ path: 'SKILL.md', data: Buffer.from(text, 'utf8') }])
            const saved = upsertSkillInstall({
              id: skillId,
              provider: 'upload',
              text,
              meta: {
                name: manifestName,
                profile,
                dir: written.dir,
                fileCount: written.fileCount,
                totalBytes: written.totalBytes,
                origin: 'upload-text',
              },
            })
            deleteSkillOverride(skillId)
            // 纯文本上传同样是技能集合变化：专家技能根要跟着重建
            notifySettingsChanged('skills')
            res.end(
              JSON.stringify({
                ok: true,
                profile,
                skill: {
                  id: saved!.id,
                  text: saved!.text,
                  builtinText: saved!.text,
                  source: 'upload',
                  profile,
                  attachments: [],
                  fileCount: 0,
                },
              }),
            )
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/skills/upload-zip' && req.method === 'POST') {
          if (!(await requireAdminAccess(req, res, root))) return
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            dbPath(resolveRoot(root))
            const buf = await readBody(req, 70 * 1024 * 1024)
            // 全量解压：references/scripts/assets 一起落盘，不再只挑 SKILL.md
            const { text, files } = parseSkillPackage(buf)
            const manifestName = manifestNameFromSkillText(text)
            if (!manifestName) throw new Error('SKILL.md 缺少 name')
            const skillId = safeSkillId(manifestName)
            const profile = classifySkillProfile(skillId, text, 'upload')
            // 校验全过才写盘：失败不会在 installed-skills/ 留下半份目录
            const written = writeInstalledSkill(root, skillId, files)
            const saved = upsertSkillInstall({
              id: skillId,
              provider: 'upload',
              text,
              meta: {
                name: manifestName,
                profile,
                dir: written.dir,
                fileCount: written.fileCount,
                totalBytes: written.totalBytes,
                origin: 'upload-zip',
              },
            })
            deleteSkillOverride(skillId)
            // zip 上传带附件：目录已落盘，专家技能根重建后即可读取包内文件
            notifySettingsChanged('skills')
            res.end(
              JSON.stringify({
                ok: true,
                profile,
                skill: {
                  id: saved!.id,
                  text: saved!.text,
                  builtinText: saved!.text,
                  source: 'upload',
                  profile,
                  attachments: listSkillAttachments(root, skillId),
                  fileCount: listSkillAttachments(root, skillId).length,
                },
              }),
            )
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 技能扩写：按已安装 SKILL.md 规范扩写素材生图 Prompt（统一文本模型 + 统一计费） ----
        if (url === '/api/skills/compose-prompt') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          let textProvider: { id?: string; label?: string; kind?: string; baseUrl?: string } | undefined
          let textBase = ''
          let apimartBillingCtx: ReturnType<typeof guardApimartText> | null = null
          try {
            const body = await readJson(req)
            const rawSkillId = String(body.skillId || '').trim()
            const assetKind = String(body.kind || '').trim()
            const rawPrompt = String(body.prompt ?? body.input ?? '').trim()
            const context = String(body.context || '').trim()
            const appearance = String(body.appearance || '').trim()
            const referenceImageUrl = String(body.referenceImageUrl || '').trim()

            const allowedKinds = new Set(['character', 'scene', 'prop', 'costume', 'music'])
            if (!allowedKinds.has(assetKind)) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  message: 'kind 必须是 character、scene、prop、costume 或 music',
                }),
              )
              return
            }
            if (!rawPrompt) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: 'prompt / input 不能为空' }))
              return
            }

            const rootDir = resolveRoot(root)
            dbPath(rootDir)

            let skillId = ''
            let skillText = ''
            const refSnippets: string[] = []

            if (rawSkillId) {
              skillId = safeSkillId(rawSkillId)
              const overrides = listSkillOverrides()
              const installs = listSkillInstalls()
              const disk = listSkillFiles(root)
              const diskById = new Map(disk.skills.map((s) => [s.id, s]))
              const catalog = mergeSkillCatalog(disk.skills, installs)
              const matched = catalog.find((c: { id: string }) => c.id === skillId)
              if (!matched) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: `技能「${skillId}」不存在` }))
                return
              }

              const builtin = diskById.get(skillId)?.text || matched.text
              const ov = overrides[skillId]
              skillText =
                matched.source === 'skillhub' || matched.source === 'upload'
                  ? matched.text
                  : ov
                    ? withBuiltinFrontmatter(builtin, ov.body)
                    : builtin

              // 附带读取最多 2 份 references/*.md 规范片段（总长度控制在 6000 字符内）
              const attachments = diskById.get(skillId)?.attachments || []
              let refBudget = 6000
              for (const att of attachments) {
                if (refSnippets.length >= 2 || refBudget <= 400) break
                if (!/^references\/.+\.(md|txt)$/i.test(att.path)) continue
                try {
                  const sub = readSkillSubFile(root, skillId, att.path)
                  const clipped = sub.text.slice(0, refBudget).trim()
                  if (clipped) {
                    refSnippets.push(`### ${att.path}\n${clipped}`)
                    refBudget -= clipped.length
                  }
                } catch {
                  /* 忽略单个不可读附件 */
                }
              }
            }

            const kindLabelMap: Record<string, string> = {
              character: '角色设定图（人物外观/服装/三视图或定妆）',
              scene: '场景设定图（环境构图/光影/氛围）',
              prop: '道具设定图（材质/结构/细节）',
              costume: '服装设定图（版型/面料/剪裁/细节）',
              music: '影视配乐/音效风格提示词（曲风/乐器编配/情绪起伏/节奏与氛围）',
            }

            const systemPrompt =
              assetKind === 'music'
                ? [
                    '你是一名专业的影视配乐与 AI 音乐提示词专家。请将用户输入的简短描述扩写为专业、具体、可直接提交给 Suno / Flow Music 等音乐生成模型的风格提示词。',
                    '要求：',
                    '1. 补充清晰的音乐流派、核心乐器编配、情绪张力、节奏速度（BPM/律动）与空间混响氛围；',
                    '2. 保留用户的核心情绪与剧情场景意图，不擅自跑题；',
                    '3. 只输出最终可直接用于生成音乐的纯文本 Prompt，不要输出解释、标题、Markdown 代码块或前后缀说明。',
                  ].join('\n')
                : skillText
                  ? [
                      `你是一名专业的影视/漫剧 AI 生图提示词专家。请严格遵循下方技能规范（SKILL.md），将用户输入的${kindLabelMap[assetKind]}描述扩写为可直接提交给生图模型的最终提示词（Prompt）。`,
                      '要求：',
                      '1. 严格吸收技能规范中的构图、画风、镜头语言、材质光影与约束要求；',
                      '2. 保留用户原始主体、外貌、服装、道具或场景核心信息，不擅自更改核心设定；',
                      '3. 若提供了参考原图，请结合原图视觉细节进行针对性润色补全；',
                      '4. 只输出最终可直接用于生图的纯文本 Prompt，不要输出解释、标题、Markdown 代码块或前后缀说明。',
                      '',
                      `=== 技能规范（${skillId}） ===`,
                      skillText.slice(0, 12000),
                      ...(refSnippets.length ? ['', '=== 技能参考规范 ===', refSnippets.join('\n\n')] : []),
                    ].join('\n')
                  : [
                      `你是一名专业的影视/漫剧 AI 生图提示词专家。请将用户输入的${kindLabelMap[assetKind]}描述扩写润色为画面感强、细节丰富、可直接提交给生图模型的专业提示词（Prompt）。`,
                      '要求：',
                      '1. 补充主体外观细节、材质质感、光影氛围、构图景别与画质描述；',
                      '2. 保留用户原始核心设定，不擅自更改关键特征；',
                      '3. 若提供了参考原图，请结合原图视觉特征进行精准润色；',
                      '4. 只输出最终可直接用于生图的纯文本 Prompt，不要输出解释、标题、Markdown 代码块或前后缀说明。',
                    ].join('\n')

            const userParts = [
              `素材类型：${assetKind}（${kindLabelMap[assetKind]}）`,
              `原始提示词 / 描述：\n${rawPrompt}`,
            ]
            if (appearance) userParts.push(`外观补充：\n${appearance}`)
            if (context) userParts.push(`项目/剧情上下文：\n${context}`)
            const userPrompt = userParts.join('\n\n')

            const modelKey = String(body.modelKey || '').trim()
            const rawModel = String(body.model || '').trim()
            const picked = pickTextModelByRequest(modelKey, rawModel, body.tier)
            if (picked.error || !picked.entry) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  kind: picked.error || 'no-text-model',
                  message:
                    picked.error === 'model-key-not-found'
                      ? `模型表里找不到可用的文本模型「${modelKey || rawModel}」，请到设置页检查环节模型或重新选择`
                      : '设置页还没有可用的文本模型，先添加一条 text / textPro 模型',
                }),
              )
              return
            }

            const entry = picked.entry
            const provider = picked.provider
            const model = entry.model
            const providerKind: ProviderKind = provider?.kind || 'ark'
            const key = providerKey(provider)
            if (!key) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  message: missingKeyMessage(provider),
                  kind: 'no-key',
                }),
              )
              return
            }
            if (providerKind === 'elevenlabs') {
              throw new Error('ElevenLabs 渠道不支持文本生成，请换文本模型')
            }

            apimartBillingCtx = guardApimartText({
              provider,
              providerKind: providerKind || '*',
              req,
              model,
              body: { system: systemPrompt, prompt: userPrompt },
            })
            if (apimartBillingCtx?.error) {
              res.statusCode = apimartBillingCtx.error.status || 402
              res.end(JSON.stringify({ ok: false, ...apimartBillingCtx.error }))
              return
            }

            const base = providerBaseUrl(provider)
            textProvider = provider
            textBase = base

            // 动态识图路由：仅按模型真实 vision 能力决定是否携带原图，读取失败静默降级为纯文本
            const canVision = modelHasCap(entry, 'vision')
            let resolvedRefImageUrl = ''
            if (canVision && referenceImageUrl) {
              try {
                if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(referenceImageUrl)) {
                  resolvedRefImageUrl = referenceImageUrl
                } else if (/^https?:\/\//i.test(referenceImageUrl)) {
                  resolvedRefImageUrl = referenceImageUrl
                } else {
                  let localFile = localFileForRef(referenceImageUrl, root)
                  if (!localFile && referenceImageUrl.startsWith('/creative/')) {
                    try {
                      const candidate = resolveCreativeFile(root, decodeURIComponent(referenceImageUrl.split('?')[0]))
                      if (fs.existsSync(candidate)) localFile = candidate
                    } catch {
                      /* 非法或越界路径，静默降级 */
                    }
                  }
                  if (localFile && fs.existsSync(localFile)) {
                    const st = fs.statSync(localFile)
                    if (st.size > 0 && st.size <= MAX_REF_BYTES) {
                      const bytes = fs.readFileSync(localFile)
                      const probed = probeImageSize(bytes)
                      const fileExt = path.extname(localFile).slice(1).toLowerCase()
                      const ext =
                        probed?.format === 'jpeg' || fileExt === 'jpg' || fileExt === 'jpeg'
                          ? 'jpg'
                          : probed?.format === 'webp' || fileExt === 'webp'
                            ? 'webp'
                            : 'png'
                      const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`
                      resolvedRefImageUrl = `data:${mime};base64,${bytes.toString('base64')}`
                    }
                  }
                }
              } catch {
                resolvedRefImageUrl = ''
              }
            }
            const usedVision = Boolean(canVision && resolvedRefImageUrl)
            const finalUserPrompt = usedVision
              ? `${userPrompt}\n\n已附带当前参考原图，请在保留原图优秀视觉特征（主体造型、构图、色彩与质感）的基础上，严格按技能规范与新要求改写最终生图 Prompt。`
              : userPrompt
            const userMessageContent: any = usedVision
              ? [
                  { type: 'image_url', image_url: { url: resolvedRefImageUrl } },
                  { type: 'text', text: finalUserPrompt },
                ]
              : finalUserPrompt

            const messages = convertChatMessages(
              [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userMessageContent },
              ],
              { providerKind, vision: usedVision },
            )

            const proxyMeta = {
              model,
              modelKey: entry.key,
              modelLabel: entry.label,
              provider: provider?.label || providerKind,
              usedVision,
            }

            if (isMockTextProvider(provider, entry)) {
              if (apimartBillingCtx) {
                releaseApimartHold(apimartBillingCtx, 'mock_text_provider')
                apimartBillingCtx = null
              }
              const mocked = `[skill:${skillId}] ${rawPrompt}`
              res.end(
                JSON.stringify({
                  ok: true,
                  prompt: mocked,
                  skillId,
                  kind: assetKind,
                  ...proxyMeta,
                }),
              )
              return
            }

            const endpoint = `${base}/chat/completions`
            const providerBody = {
              model,
              messages,
              temperature: 0.5,
            }
            const r = await fetch(endpoint, {
              method: 'POST',
              headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
              body: JSON.stringify(providerBody),
            })
            const raw = await r.text()
            if (!r.ok) {
              if (providerKind === 'apimart' && (r.status === 402 || /insufficient|balance|credit|quota/i.test(raw))) {
                if (apimartBillingCtx) releaseApimartHold(apimartBillingCtx)
                const up = upstreamApimartBillingMessage(new Error(raw.slice(0, 200)))
                res.statusCode = 402
                res.end(JSON.stringify({ ok: false, ...up }))
                return
              }
              throw new Error(`${provider?.label || providerKind} ${r.status}: ${raw.slice(0, 300)}`)
            }

            const j = parseChatBody(raw, r.headers.get('content-type') || '')
            const message = j?.choices?.[0]?.message
            const rawOut = String(message?.content ?? j?.reply ?? '').trim()
            const cleanedPrompt = rawOut
              .replace(/^```(?:text|prompt|markdown)?\s*/i, '')
              .replace(/\s*```$/, '')
              .trim()

            if (!cleanedPrompt) {
              throw new Error('技能扩写模型未返回有效提示词')
            }

            try {
              if (apimartBillingCtx) {
                finalizeApimartText(apimartBillingCtx, j?.usage, {
                  response: j,
                  headers: r.headers,
                  outputText: cleanedPrompt,
                  toolCalls: [],
                })
                apimartBillingCtx = null
              }
            } catch (billErr: any) {
              apimartBillingCtx = null
              res.statusCode = 402
              res.end(JSON.stringify({ ok: false, kind: 'billing', message: billErr?.message || String(billErr) }))
              return
            }

            res.end(
              JSON.stringify({
                ok: true,
                prompt: cleanedPrompt,
                skillId,
                kind: assetKind,
                usage: j?.usage,
                ...proxyMeta,
              }),
            )
          } catch (e: any) {
            releaseApimartHold(apimartBillingCtx || undefined)
            const overflow = isContextOverflowText(e?.message)
            res.statusCode = overflow ? 400 : 500
            res.end(
              JSON.stringify(
                overflow
                  ? { ok: false, kind: 'context-overflow', message: CONTEXT_OVERFLOW_HINT }
                  : { ok: false, message: explainTextFetchError(e, textProvider, textBase) },
              ),
            )
          }
          return
        }

        // ---- 技能：内置 SKILL.md + 市场安装 + 用户覆盖 ----
        if (url === '/api/skills' || url.startsWith('/api/skills/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const rootDir = resolveRoot(root)
          try {
            dbPath(rootDir)
            const tail = url.slice('/api/skills'.length).replace(/^\/+/, '')

            // 包内单文件读取：GET /api/skills/<id>/files?path=references/guide.md
            // 用子路径而不是查询串里的整个路径，是为了让 id 与文件路径各自可校验
            const fileMatch = tail.match(/^([^/]+)\/files\/?$/)
            if (fileMatch) {
              if (req.method !== 'GET') {
                res.statusCode = 405
                res.end(JSON.stringify({ ok: false, message: '包内文件只支持 GET' }))
                return
              }
              const fileId = safeSkillId(decodeURIComponent(fileMatch[1]))
              const u = new URL(req.url || '/', 'http://local')
              const rel = String(u.searchParams.get('path') || '')
              try {
                const got = readSkillSubFile(root, fileId, rel)
                res.end(
                  JSON.stringify({ ok: true, id: fileId, path: got.path, bytes: got.bytes, source: got.source, text: got.text }),
                )
              } catch (e: any) {
                res.statusCode = 400
                res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
              }
              return
            }

            const overrides = listSkillOverrides()
            const installs = listSkillInstalls()
            const disk = listSkillFiles(root)
            const diskById = new Map(disk.skills.map((s) => [s.id, s]))
            const catalog = mergeSkillCatalog(disk.skills, installs)

            /** 附件清单来自磁盘（逐文件合并安装与内置两个根）；安装记录只有正文，无附件 */
            const attachmentsFor = (id: string) => {
              const entry = diskById.get(id)
              const list = entry?.attachments || []
              return { attachments: list, fileCount: list.length }
            }
            /**
             * 「记录在、目录不在」：修复前安装的记录只有正文，包内文件从未落盘。
             * 只能按安装目录是否存在判定——附件数为 0 在「纯文本上装」时同样成立。
             */
            const filesMissingFor = (id: string) => !hasInstalledSkillDir(root, id)

            const asRecord = (entry: {
              id: string
              text: string
              source: string
              skillhub?: Record<string, unknown>
            }) => {
              const source = entry.source as 'builtin' | 'override' | 'skillhub' | 'upload'
              if (source === 'skillhub' || source === 'upload') {
                return {
                  id: entry.id,
                  text: entry.text,
                  builtinText: entry.text,
                  source,
                  ...attachmentsFor(entry.id),
                  ...(filesMissingFor(entry.id) ? { filesMissing: true } : {}),
                  ...(entry.skillhub ? { skillhub: entry.skillhub } : {}),
                }
              }
              const builtin = diskById.get(entry.id)?.text || entry.text
              const ov = overrides[entry.id]
              return {
                id: entry.id,
                text: ov ? withBuiltinFrontmatter(builtin, ov.body) : builtin,
                builtinText: builtin,
                source: ov ? 'override' : 'builtin',
                ...attachmentsFor(entry.id),
                ...(ov ? { baseVersion: ov.baseVersion, updatedAt: ov.updatedAt } : {}),
              }
            }

            if (req.method === 'GET') {
              if (!tail) {
                res.end(
                  JSON.stringify({
                    ok: true,
                    skills: catalog.map((e: { id: string; text: string; source: string; skillhub?: Record<string, unknown> }) =>
                  asRecord(e),
                ),
                    errors: disk.errors,
                  }),
                )
                return
              }
              const id = safeSkillId(decodeURIComponent(tail))
              const merged = catalog.find((c: { id: string }) => c.id === id)
              if (!merged) throw new Error(`技能「${id}」不存在`)
              res.end(JSON.stringify({ ok: true, skill: asRecord(merged as any) }))
              return
            }
            if (!tail) {
              res.statusCode = 405
              res.end(JSON.stringify({ ok: false, message: '只支持 GET /api/skills 或 /api/skills/<id>' }))
              return
            }
            const id = safeSkillId(decodeURIComponent(tail))
            if (getSkillInstall(id)) {
              throw new Error('市场/上传来源的技能请在设置里卸载后重装，不支持正文覆盖')
            }
            if (req.method === 'PUT') {
              if (!(await requireAdminAccess(req, res, root))) return
              const body = await readJson(req)
              const submitted = String(body.body || '')
              const { body: skillBody } = splitSkillText(submitted)
              if (!skillBody.trim()) throw new Error('技能正文不能为空')
              if (Buffer.byteLength(skillBody, 'utf8') > MAX_SKILL_BYTES) {
                throw new Error(`技能正文超过 ${MAX_SKILL_BYTES} 字节`)
              }
              const builtin = readSkillFile(root, id)
              setSkillOverride(id, skillBody, Number(body.baseVersion) || 1)
              res.end(
                JSON.stringify({
                  ok: true,
                  skill: {
                    id,
                    text: withBuiltinFrontmatter(builtin, skillBody),
                    builtinText: builtin,
                    source: 'override',
                  },
                }),
              )
              return
            }
            if (req.method === 'DELETE') {
              if (!(await requireAdminAccess(req, res, root))) return
              const builtin = readSkillFile(root, id)
              deleteSkillOverride(id)
              // 覆盖重置会把正文换回内置版本：技能根指向的目录不变，
              // 但宿主的文件监听未必盯着内置根，通知一次最稳
              notifySettingsChanged('skills')
              res.end(JSON.stringify({ ok: true, skill: { id, text: builtin, builtinText: builtin, source: 'builtin' } }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 GET / PUT / DELETE' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 创意专家：内置 experts/ + settings creativeExperts ----
        if (url === '/api/experts/import-zip' && req.method === 'POST') {
          if (!(await requireAdminAccess(req, res, root))) return
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            dbPath(resolveRoot(root))
            const buf = await readBody(req, 8 * 1024 * 1024)
            const rows = expertsFromZipBuffer(buf)
            mergeCustomExperts(rows)
            // 导入同样是专家集合变化：不通知的话新导入的专家要等下一次重启才在会话里出现
            notifySettingsChanged('experts')
            res.end(JSON.stringify({ ok: true, experts: listAllExperts(), imported: rows.length }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- Bots 路由族统一鉴权与用户 session 透传（防止未登录白嫖与多用户扣费串号） ----
        if (url === '/api/bots' || url.startsWith('/api/bots/')) {
          const botReqSessionToken = extractSessionToken(req)
          if (botReqSessionToken) {
            rememberStudioSessionToken({ req, sessionToken: botReqSessionToken })
          }
          const isInternalBotCall =
            Boolean(process.env.SB_STUDIO_INTERNAL_TOKEN) &&
            String(req.headers?.['x-studio-internal'] || '') === String(process.env.SB_STUDIO_INTERNAL_TOKEN)
          const isExternalWebhook = url.startsWith('/api/bots/webhooks/')
          const isMutatingOrExecBotReq = req.method !== 'GET' && req.method !== 'HEAD'
          if (!isInternalBotCall && !isExternalWebhook && isMutatingOrExecBotReq) {
            const pickedText = pickModel('text')
            const hasManagedBotText =
              billingModeInfo().mode === 'remote' ||
              (pickedText.provider ? isPlatformManagedProvider(pickedText.provider) : false) ||
              getAppSettings().providers.some((p) => (p.caps || []).includes('text') && isPlatformManagedProvider(p))
            if (hasManagedBotText) {
              const botSession = sessionFromRequest(req)
              if (!botSession) {
                res.statusCode = 401
                res.setHeader('Content-Type', 'application/json; charset=utf-8')
                res.end(
                  JSON.stringify({
                    ok: false,
                    kind: 'auth',
                    code: 'login_required',
                    message: '平台代调用 Bots 需要先登录',
                  }),
                )
                return
              }
              if (!botSession.emailVerified) {
                res.statusCode = 403
                res.setHeader('Content-Type', 'application/json; charset=utf-8')
                res.end(
                  JSON.stringify({
                    ok: false,
                    kind: 'auth',
                    code: 'email_unverified',
                    message: '请先完成邮箱验证后再使用 Bots',
                  }),
                )
                return
              }
            }
          }
        }

        if (url === '/api/bots/mcp/servers/test' && req.method === 'POST') {
          if (!(await requireAdminAccess(req, res, root))) return
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const body = await readJson(req)
            const result = await testMcpServer(body?.id || body?.server || body)
            res.end(JSON.stringify(result))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/bots/mcp/servers' || url.startsWith('/api/bots/mcp/servers/')) {
          if (!(await requireAdminAccess(req, res, root))) return
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const tail =
              url === '/api/bots/mcp/servers'
                ? ''
                : decodeURIComponent(url.slice('/api/bots/mcp/servers/'.length).replace(/\/+$/, ''))
            if (!tail && req.method === 'GET') {
              res.end(JSON.stringify({ ok: true, servers: listMcpServers() }))
              return
            }
            if (!tail && req.method === 'PUT') {
              const body = await readJson(req)
              const servers = saveMcpServers(body?.servers || [])
              res.end(JSON.stringify({ ok: true, servers }))
              return
            }
            if (!tail && req.method === 'POST') {
              const body = await readJson(req)
              const servers = upsertMcpServer(body?.server || body)
              res.end(JSON.stringify({ ok: true, servers }))
              return
            }
            if (tail && req.method === 'DELETE') {
              const servers = deleteMcpServer(tail)
              res.end(JSON.stringify({ ok: true, servers }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '支持 GET/POST/PUT /api/bots/mcp/servers 与 DELETE /api/bots/mcp/servers/<id>' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/bots/events/stream' && req.method === 'GET') {
          const q = new URL(req.url || '', 'http://x').searchParams
          const sessionId = String(q.get('sessionId') || '').trim()
          const headerLastId = req.headers['last-event-id']
          const rawLastId = Array.isArray(headerLastId) ? headerLastId[0] : headerLastId
          const lastEventId = Number(q.get('lastEventId') ?? rawLastId ?? 0) || 0

          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          })
          res.write(': connected\n\n')

          // 断线补发
          if (lastEventId > 0) {
            const missed = replayBotEvents(lastEventId, { sessionId })
            for (const frame of missed) {
              res.write(formatSseFrame(frame))
            }
          }

          const unsubscribe = subscribeBotEvents(
            (frame: unknown) => {
              if (!res.writableEnded) res.write(formatSseFrame(frame))
            },
            { sessionId },
          )
          const heartbeat = setInterval(() => {
            if (!res.writableEnded) res.write(': ping\n\n')
          }, 15_000)

          req.on('close', () => {
            clearInterval(heartbeat)
            unsubscribe()
          })
          return
        }

        if (url === '/api/bots/items' || url.startsWith('/api/bots/items/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const q = new URL(req.url || '', 'http://x').searchParams
            const tail =
              url === '/api/bots/items'
                ? ''
                : decodeURIComponent(url.slice('/api/bots/items/'.length).replace(/\/+$/, ''))
            if (!tail && req.method === 'GET') {
              const result = listBotItems({
                status: String(q.get('status') || '').trim(),
                sessionId: String(q.get('sessionId') || '').trim(),
                groupId: String(q.get('groupId') || '').trim(),
                botId: String(q.get('botId') || '').trim(),
                keyword: String(q.get('keyword') || '').trim(),
                cursor: String(q.get('cursor') || '').trim(),
                limit: Number(q.get('limit') || 50),
                offset: Number(q.get('offset') || 0),
              })
              res.end(JSON.stringify({ ok: true, ...result }))
              return
            }
            if (!tail && req.method === 'POST') {
              const body = await readJson(req)
              const item = createBotItem(body || {})
              publishBotEvent({
                eventType: 'item.updated',
                itemId: item.id,
                sessionId: item.sessionId,
                payload: { action: 'created', item },
              })
              res.statusCode = 201
              res.end(JSON.stringify({ ok: true, item }))
              return
            }
            if (tail.endsWith('/comments')) {
              const itemId = Number(tail.slice(0, -'/comments'.length))
              if (req.method === 'GET') {
                res.end(JSON.stringify({ ok: true, comments: listBotItemComments(itemId) }))
                return
              }
              if (req.method === 'POST') {
                const body = await readJson(req)
                const item = getBotItem(itemId)
                if (!item) {
                  res.statusCode = 404
                  res.end(JSON.stringify({ ok: false, code: 'NOT_FOUND', message: `Item 不存在：${itemId}` }))
                  return
                }
                const comment = addBotItemComment({ ...(body || {}), itemId })
                if (Array.isArray(comment.asks) && comment.asks.length > 0 && item.status !== 'needs_you') {
                  updateBotItem(itemId, { status: 'needs_you' })
                  publishBotEvent({
                    eventType: 'item.needs_you',
                    itemId,
                    sessionId: item.sessionId,
                    payload: { commentId: comment.id, asks: comment.asks },
                  })
                }
                publishBotEvent({
                  eventType: 'item.commented',
                  itemId,
                  sessionId: item.sessionId,
                  payload: { comment },
                })
                res.statusCode = 201
                res.end(JSON.stringify({ ok: true, comment }))
                return
              }
            }
            if (tail.endsWith('/links')) {
              const itemId = Number(tail.slice(0, -'/links'.length))
              if (req.method === 'POST') {
                const body = (await readJson(req)) || {}
                const updated = upsertBotItemLinks(itemId, body)
                if (!updated.ok) {
                  res.statusCode = updated.status || 400
                  res.end(JSON.stringify(updated))
                  return
                }
                publishBotEvent({
                  eventType: 'item.updated',
                  itemId: updated.item.id,
                  sessionId: updated.item.sessionId,
                  payload: { action: 'links_updated', item: updated.item },
                })
                res.end(JSON.stringify({ ok: true, item: updated.item }))
                return
              }
            }
            if (tail.endsWith('/reassign')) {
              const itemId = Number(tail.slice(0, -'/reassign'.length))
              if (req.method === 'POST') {
                const body = (await readJson(req)) || {}
                const updated = reassignBotItem(itemId, body)
                if (!updated.ok) {
                  res.statusCode = updated.status || 400
                  res.end(JSON.stringify(updated))
                  return
                }
                publishBotEvent({
                  eventType: 'item.updated',
                  itemId: updated.item.id,
                  sessionId: updated.item.sessionId,
                  payload: { action: 'reassigned', item: updated.item, comment: updated.comment },
                })
                res.end(JSON.stringify({ ok: true, item: updated.item, comment: updated.comment }))
                return
              }
            }
            if (tail.endsWith('/seen')) {
              const itemId = Number(tail.slice(0, -'/seen'.length))
              if (req.method === 'POST') {
                const updated = markBotItemSeen(itemId)
                if (!updated.ok) {
                  res.statusCode = updated.status || 400
                  res.end(JSON.stringify(updated))
                  return
                }
                publishBotEvent({
                  eventType: 'item.updated',
                  itemId: updated.item.id,
                  sessionId: updated.item.sessionId,
                  payload: { action: 'seen', item: updated.item },
                })
                res.end(JSON.stringify({ ok: true, item: updated.item }))
                return
              }
            }
            if (tail && !tail.includes('/')) {
              const itemId = Number(tail)
              if (req.method === 'GET') {
                const item = getBotItem(itemId)
                if (!item) {
                  res.statusCode = 404
                  res.end(JSON.stringify({ ok: false, code: 'NOT_FOUND', message: `Item 不存在：${tail}` }))
                  return
                }
                res.end(
                  JSON.stringify({
                    ok: true,
                    item,
                    comments: listBotItemComments(itemId),
                    jobs: listBotJobs({ itemId }).jobs,
                    delegations: listBotDelegations({ itemId, order: 'asc', limit: 200 }),
                  }),
                )
                return
              }
              if (req.method === 'PATCH') {
                const body = (await readJson(req)) || {}
                const expectedVersion = body.expectedVersion ?? body.version
                const updated = updateBotItem(itemId, { ...body, expectedVersion })
                if (!updated.ok) {
                  res.statusCode = updated.status || 400
                  res.end(JSON.stringify(updated))
                  return
                }
                publishBotEvent({
                  eventType: 'item.updated',
                  itemId: updated.item.id,
                  sessionId: updated.item.sessionId,
                  payload: { action: 'updated', item: updated.item },
                })
                res.end(JSON.stringify(updated))
                return
              }
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '支持 GET/POST /api/bots/items, GET/PATCH /api/bots/items/<id>, GET/POST /api/bots/items/<id>/comments, POST /api/bots/items/<id>/{links,reassign,seen}' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/bots/delegations' || url.startsWith('/api/bots/delegations/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const q = new URL(req.url || '', 'http://x').searchParams
            const tail =
              url === '/api/bots/delegations'
                ? ''
                : decodeURIComponent(url.slice('/api/bots/delegations/'.length).replace(/\/+$/, ''))
            if (!tail && req.method === 'GET') {
              const status = String(q.get('status') || '').trim()
              const itemIdRaw = q.get('itemId')
              const itemId = itemIdRaw != null && itemIdRaw !== '' ? Number(itemIdRaw) : null
              res.end(JSON.stringify({ ok: true, delegations: listBotDelegations({ status, itemId }) }))
              return
            }
            if (tail.endsWith('/reply') && req.method === 'POST') {
              const taskId = tail.slice(0, -'/reply'.length)
              const body = await readJson(req)
              const result = await replyToDelegatedTask({
                taskId,
                reply: body?.reply ?? body?.answer ?? '',
              })
              if (!result.ok) res.statusCode = 400
              res.end(JSON.stringify(result))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '支持 GET /api/bots/delegations 与 POST /api/bots/delegations/<taskId>/reply' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/bots/jobs' || url.startsWith('/api/bots/jobs/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const q = new URL(req.url || '', 'http://x').searchParams
            const tail =
              url === '/api/bots/jobs'
                ? ''
                : decodeURIComponent(url.slice('/api/bots/jobs/'.length).replace(/\/+$/, ''))
            if (!tail && req.method === 'GET') {
              const itemIdRaw = q.get('itemId')
              const itemId = itemIdRaw != null && itemIdRaw !== '' ? Number(itemIdRaw) : null
              res.end(
                JSON.stringify(
                  listBotJobs({
                    itemId,
                    status: String(q.get('status') || '').trim(),
                    sessionId: String(q.get('sessionId') || '').trim(),
                  }),
                ),
              )
              return
            }
            if (!tail && req.method === 'POST') {
              const body = await readJson(req)
              const started = startBotJob(body || {})
              if (!started.ok) res.statusCode = 400
              else res.statusCode = 202
              res.end(JSON.stringify(started))
              return
            }
            if (tail.endsWith('/cancel') && req.method === 'POST') {
              const jobId = tail.slice(0, -'/cancel'.length)
              res.end(JSON.stringify(cancelBotJob(jobId)))
              return
            }
            if (tail.endsWith('/retry') && req.method === 'POST') {
              const jobId = tail.slice(0, -'/retry'.length)
              const retried = retryBotJob(jobId)
              if (!retried.ok) res.statusCode = 400
              else res.statusCode = 202
              res.end(JSON.stringify(retried))
              return
            }
            if (tail && req.method === 'GET') {
              const detail = getBotJobDetail(tail)
              if (!detail?.ok) res.statusCode = 404
              res.end(JSON.stringify(detail))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '支持 GET/POST /api/bots/jobs, GET /api/bots/jobs/<id>, POST /api/bots/jobs/<id>/cancel, POST /api/bots/jobs/<id>/retry' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/bots/memory' || url.startsWith('/api/bots/memory/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const q = new URL(req.url || '', 'http://x').searchParams
            const sub =
              url === '/api/bots/memory'
                ? ''
                : decodeURIComponent(url.slice('/api/bots/memory/'.length).replace(/\/+$/, ''))
            if (sub === 'overview' && req.method === 'GET') {
              const botId = String(q.get('botId') || '').trim()
              res.end(JSON.stringify(getBotMemoryOverview(botId)))
              return
            }
            if (sub === 'search' && req.method === 'GET') {
              const botId = String(q.get('botId') || '').trim()
              const query = String(q.get('q') || '').trim()
              const tag = String(q.get('tag') || '').trim()
              const limit = Number(q.get('limit') || 50)
              res.end(JSON.stringify(searchBotMemory(botId, query, { tag, limit })))
              return
            }
            if (sub === 'topic' && req.method === 'GET') {
              const botId = String(q.get('botId') || '').trim()
              const topic = String(q.get('topic') || '').trim()
              res.end(JSON.stringify({ ok: true, botId, topic, content: readBotMemoryTopic(botId, topic) }))
              return
            }
            if (sub === 'topic' && req.method === 'PUT') {
              const body = await readJson(req)
              res.end(JSON.stringify(writeBotMemoryTopic(body?.botId, body?.topic, body?.content)))
              return
            }
            if (sub === 'journal' && req.method === 'GET') {
              const botId = String(q.get('botId') || '').trim()
              const month = String(q.get('month') || '').trim()
              res.end(JSON.stringify({ ok: true, botId, month, content: readBotJournal(botId, month) }))
              return
            }
            if (sub === 'journal' && req.method === 'POST') {
              const body = await readJson(req)
              res.end(JSON.stringify(appendBotJournal(body?.botId, body?.entry, { month: body?.month || '', tag: body?.tag || '' })))
              return
            }
            if (sub === 'forget' && req.method === 'POST') {
              const body = await readJson(req)
              res.end(JSON.stringify(forgetBotMemory(body?.botId, body?.fact || body?.query || body?.factSubstring, { topic: body?.topic || '' })))
              return
            }
            if (!sub && req.method === 'GET') {
              const botId = String(q.get('botId') || '').trim()
              res.end(JSON.stringify({ ok: true, botId, content: readBotMemory(botId) }))
              return
            }
            if (!sub && req.method === 'PUT') {
              const body = await readJson(req)
              res.end(JSON.stringify(writeBotMemory(body?.botId, body?.content)))
              return
            }
            if (!sub && req.method === 'POST') {
              const body = await readJson(req)
              res.end(JSON.stringify(appendBotMemory(body?.botId, body?.entry, { tag: body?.tag || '', topic: body?.topic || '' })))
              return
            }
            if (!sub && req.method === 'DELETE') {
              const botId = String(q.get('botId') || '').trim()
              const includeTopics = q.get('includeTopics') === '1' || q.get('includeTopics') === 'true'
              const includeJournals = q.get('includeJournals') === '1' || q.get('includeJournals') === 'true'
              res.end(JSON.stringify(clearBotMemory(botId, { includeTopics, includeJournals })))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '支持 GET/POST/PUT/DELETE /api/bots/memory 及 /overview /search /topic /journal /forget' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/bots/triggers/run' && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const body = await readJson(req)
            const result = await runBotTriggerNow(body?.id, { extraContext: body?.context || '' })
            res.end(JSON.stringify(result))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/bots/triggers/runs' && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const q = new URL(req.url || '', 'http://x').searchParams
            const triggerId = String(q.get('triggerId') || '').trim()
            const limit = Number(q.get('limit') || 50)
            res.end(JSON.stringify({ ok: true, runs: listBotTriggerRuns(triggerId, { limit }) }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/bots/triggers' || url.startsWith('/api/bots/triggers/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const q = new URL(req.url || '', 'http://x').searchParams
            const tail =
              url === '/api/bots/triggers'
                ? ''
                : decodeURIComponent(url.slice('/api/bots/triggers/'.length).replace(/\/+$/, ''))
            const parts = tail ? tail.split('/').filter(Boolean) : []
            if (parts.length === 0 && req.method === 'GET') {
              const kind = String(q.get('kind') || '').trim()
              const botId = String(q.get('botId') || '').trim()
              res.end(JSON.stringify({ ok: true, triggers: listBotTriggers({ kind, botId }) }))
              return
            }
            if (parts.length === 0 && req.method === 'POST') {
              const body = await readJson(req)
              res.end(JSON.stringify({ ok: true, triggers: upsertBotTrigger(body?.trigger || body) }))
              return
            }
            if (parts.length === 1 && req.method === 'GET') {
              const trigger = getBotTrigger(parts[0])
              if (!trigger) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: `触发器不存在：${parts[0]}` }))
                return
              }
              res.end(JSON.stringify({ ok: true, trigger }))
              return
            }
            if (parts.length === 1 && req.method === 'PATCH') {
              const body = await readJson(req)
              const trigger = setBotTriggerEnabled(parts[0], body?.enabled)
              res.end(JSON.stringify({ ok: true, trigger }))
              return
            }
            if (parts.length === 1 && req.method === 'DELETE') {
              res.end(JSON.stringify({ ok: true, triggers: deleteBotTrigger(parts[0]) }))
              return
            }
            if (parts.length === 2 && parts[1] === 'toggle' && req.method === 'POST') {
              const body = await readJson(req)
              const current = getBotTrigger(parts[0])
              const nextEnabled = body?.enabled !== undefined ? Boolean(body.enabled) : !(current?.enabled ?? true)
              const trigger = setBotTriggerEnabled(parts[0], nextEnabled)
              res.end(JSON.stringify({ ok: true, trigger }))
              return
            }
            if (parts.length === 2 && parts[1] === 'run' && req.method === 'POST') {
              const body = await readJson(req)
              const result = await runBotTriggerNow(parts[0], { extraContext: body?.context || '' })
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 2 && parts[1] === 'runs' && req.method === 'GET') {
              const limit = Number(q.get('limit') || 50)
              res.end(JSON.stringify({ ok: true, runs: listBotTriggerRuns(parts[0], { limit }) }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '支持 GET/POST/PATCH/DELETE /api/bots/triggers 及 /<id>/toggle /<id>/run /<id>/runs' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url.startsWith('/api/bots/webhooks/') && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const triggerId = decodeURIComponent(url.slice('/api/bots/webhooks/'.length).replace(/\/+$/, ''))
            const rawBody = await readBody(req, 2 * 1024 * 1024)
            const signature = String(
              req.headers['x-dsh-signature-256'] || req.headers['x-hub-signature-256'] || '',
            )
            const result = handleBotWebhook({
              triggerId,
              rawBody,
              signature,
              headers: req.headers,
            })
            res.statusCode = result.statusCode || (result.ok ? 202 : 400)
            res.end(JSON.stringify(result))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/bots/groups' || url.startsWith('/api/bots/groups/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const q = new URL(req.url || '', 'http://x').searchParams
            const tail =
              url === '/api/bots/groups'
                ? ''
                : decodeURIComponent(url.slice('/api/bots/groups/'.length).replace(/\/+$/, ''))
            const parts = tail ? tail.split('/').filter(Boolean) : []
            if (parts.length === 0 && req.method === 'GET') {
              res.end(JSON.stringify({ ok: true, groups: listBotGroups() }))
              return
            }
            if (parts.length === 0 && req.method === 'POST') {
              const body = await readJson(req)
              const group = createBotGroup({
                id: body?.id,
                name: body?.name,
                memberBotIds: body?.memberBotIds || body?.members || [],
                defaultBotId: body?.defaultBotId || '',
                sessionId: body?.sessionId || '',
              })
              res.statusCode = 201
              res.end(JSON.stringify({ ok: true, group }))
              return
            }
            if (parts.length === 1 && req.method === 'GET') {
              const group = getBotGroup(parts[0])
              if (!group) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: `群聊不存在：${parts[0]}` }))
                return
              }
              res.end(JSON.stringify({ ok: true, group }))
              return
            }
            if (parts.length === 1 && req.method === 'PATCH') {
              const body = await readJson(req)
              const group = updateBotGroupMembers(parts[0], {
                name: body?.name,
                memberBotIds: body?.memberBotIds,
                defaultBotId: body?.defaultBotId,
              })
              res.end(JSON.stringify({ ok: true, group }))
              return
            }
            if (parts.length === 1 && req.method === 'DELETE') {
              const deleted = deleteBotGroup(parts[0])
              if (!deleted) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: `群聊不存在：${parts[0]}` }))
                return
              }
              res.end(JSON.stringify(deleted))
              return
            }
            if (parts.length === 2 && parts[1] === 'stop' && req.method === 'POST') {
              const body = await readJson(req).catch(() => ({}))
              const result = stopBotGroup(parts[0], {
                reason: body?.reason || 'user_stopped',
              })
              if (!result.ok) {
                res.statusCode = result.statusCode || 400
                res.end(JSON.stringify({ ok: false, message: result.error, error: result.error }))
                return
              }
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 4 && parts[1] === 'members' && parts[3] === 'stop' && req.method === 'POST') {
              const body = await readJson(req).catch(() => ({}))
              const result = stopGroupMember(parts[0], parts[2], {
                reason: body?.reason || 'user_stopped',
              })
              if (!result.ok) {
                res.statusCode = result.statusCode || 400
                res.end(JSON.stringify({ ok: false, message: result.error, error: result.error }))
                return
              }
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 4 && parts[1] === 'members' && parts[3] === 'pause' && req.method === 'POST') {
              const result = pauseGroupMember(parts[0], parts[2])
              if (!result.ok) {
                res.statusCode = result.statusCode || 400
                res.end(JSON.stringify({ ok: false, message: result.error, error: result.error }))
                return
              }
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 4 && parts[1] === 'members' && parts[3] === 'resume' && req.method === 'POST') {
              const result = resumeGroupMember(parts[0], parts[2])
              if (!result.ok) {
                res.statusCode = result.statusCode || 400
                res.end(JSON.stringify({ ok: false, message: result.error, error: result.error }))
                return
              }
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 3 && parts[1] === 'members' && req.method === 'DELETE') {
              const result = removeGroupMember(parts[0], parts[2])
              if (!result.ok) {
                res.statusCode = result.statusCode || 400
                res.end(JSON.stringify({ ok: false, message: result.error, error: result.error }))
                return
              }
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 2 && parts[1] === 'attachments' && req.method === 'POST') {
              const contentType = String(req.headers['content-type'] || '')
              let filename = 'attachment.bin'
              let mimeType = ''
              let fileBuf: Buffer = Buffer.alloc(0)

              if (contentType.toLowerCase().includes('multipart/form-data')) {
                const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i)
                const boundary = boundaryMatch ? (boundaryMatch[1] || boundaryMatch[2]) : ''
                if (!boundary) {
                  res.statusCode = 400
                  res.end(JSON.stringify({ ok: false, message: 'multipart/form-data 缺少 boundary' }))
                  return
                }
                const rawBuf = await readBody(req, 55 * 1024 * 1024)
                const delimBuf = Buffer.from(`--${boundary}`)
                const headerSep = Buffer.from('\r\n\r\n')
                let offset = rawBuf.indexOf(delimBuf)
                while (offset >= 0) {
                  let partStart = offset + delimBuf.length
                  if (rawBuf[partStart] === 0x2d && rawBuf[partStart + 1] === 0x2d) break // --
                  if (rawBuf[partStart] === 0x0d && rawBuf[partStart + 1] === 0x0a) partStart += 2
                  const nextDelim = rawBuf.indexOf(delimBuf, partStart)
                  if (nextDelim < 0) break
                  let partEnd = nextDelim
                  if (partEnd >= 2 && rawBuf[partEnd - 2] === 0x0d && rawBuf[partEnd - 1] === 0x0a) {
                    partEnd -= 2
                  }
                  const sepIdx = rawBuf.indexOf(headerSep, partStart)
                  if (sepIdx >= 0 && sepIdx < partEnd) {
                    const headerText = rawBuf.subarray(partStart, sepIdx).toString('utf8')
                    const bodySlice = rawBuf.subarray(sepIdx + 4, partEnd)
                    const dispMatch = headerText.match(/content-disposition:[^\r\n]*/i)
                    const disp = dispMatch ? dispMatch[0] : ''
                    const fnStarMatch = disp.match(/filename\*=UTF-8''([^;\r\n]+)/i)
                    const fnMatch = disp.match(/filename="([^"]*)"/i) || disp.match(/filename=([^;\r\n]+)/i)
                    if (fnStarMatch || fnMatch) {
                      if (fnStarMatch) {
                        try {
                          filename = decodeURIComponent(fnStarMatch[1].trim())
                        } catch {
                          filename = fnStarMatch[1].trim()
                        }
                      } else if (fnMatch) {
                        filename = fnMatch[1].trim()
                      }
                      const ctMatch = headerText.match(/content-type:\s*([^\r\n;]+)/i)
                      if (ctMatch) mimeType = ctMatch[1].trim()
                      fileBuf = Buffer.from(bodySlice)
                      break
                    }
                  }
                  offset = nextDelim
                }
              } else {
                const rawBuf = await readBody(req, 70 * 1024 * 1024)
                const body = JSON.parse(rawBuf.toString('utf8') || '{}')
                filename = String(body?.filename || body?.name || 'attachment.bin').trim() || 'attachment.bin'
                mimeType = String(body?.mimeType || body?.type || '').trim()
                const dataUrl = typeof body?.dataUrl === 'string' ? body.dataUrl.trim() : ''
                if (dataUrl.startsWith('data:')) {
                  const commaIdx = dataUrl.indexOf(',')
                  if (commaIdx > 0) {
                    const metaPart = dataUrl.slice(5, commaIdx)
                    const dataPart = dataUrl.slice(commaIdx + 1)
                    if (!mimeType) {
                      const inferred = metaPart.split(';')[0]?.trim()
                      if (inferred) mimeType = inferred
                    }
                    fileBuf = metaPart.includes(';base64')
                      ? Buffer.from(dataPart, 'base64')
                      : Buffer.from(decodeURIComponent(dataPart), 'utf8')
                  }
                } else {
                  const b64 = String(body?.contentBase64 || body?.base64 || body?.dataBase64 || '').trim()
                  if (b64) {
                    fileBuf = Buffer.from(b64, 'base64')
                  } else if (typeof body?.content === 'string') {
                    fileBuf = Buffer.from(body.content, 'utf8')
                  }
                }
              }

              const result = saveBotGroupAttachment({
                groupId: parts[0],
                filename,
                mimeType,
                buffer: fileBuf,
              })
              if (!result.ok) {
                res.statusCode = result.statusCode || 400
                res.end(JSON.stringify({ ok: false, message: result.error, error: result.error }))
                return
              }
              res.statusCode = 201
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 4 && parts[1] === 'attachments' && parts[3] === 'raw' && req.method === 'GET') {
              const info = resolveBotGroupAttachmentFile(parts[0], parts[2])
              if (!info || !fs.existsSync(info.filePath)) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '群聊附件不存在' }))
                return
              }
              serveFile(res, req, info.filePath, info.mimeType)
              return
            }
            if (parts.length === 2 && parts[1] === 'messages' && req.method === 'GET') {
              const limit = Number(q.get('limit') || 200)
              res.end(JSON.stringify({ ok: true, messages: listBotGroupMessages(parts[0], { limit }) }))
              return
            }
            if (parts.length === 2 && parts[1] === 'messages' && req.method === 'DELETE') {
              const result = clearBotGroupMessages(parts[0])
              if (!result) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '群聊不存在' }))
                return
              }
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 2 && parts[1] === 'messages' && req.method === 'POST') {
              const body = await readJson(req)
              const reqTok = extractSessionToken(req)
              if (reqTok) {
                const grp = getBotGroup(parts[0])
                rememberStudioSessionToken({
                  req,
                  body,
                  sessionId: String(body?.sessionId || grp?.sessionId || `group:${parts[0]}`),
                  sessionToken: reqTok,
                })
              }
              const modelOverride = String(body?.modelOverride || body?.modelKey || body?.model || '').trim()
              const result = await sendBotGroupMessage({
                groupId: parts[0],
                senderKind: body?.senderKind || 'owner',
                senderId: body?.senderId || 'owner',
                senderName: body?.senderName || '我',
                content: body?.content || '',
                attachments: Array.isArray(body?.attachments) ? body.attachments : [],
                replyToMessageId: body?.replyToMessageId ?? null,
                maxRelayDepth: body?.maxRelayDepth ?? 2,
                ...(modelOverride ? { modelOverride } : {}),
              })
              res.statusCode = result.ok ? 200 : 400
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 4 && parts[1] === 'messages' && parts[3] === 'retry' && req.method === 'POST') {
              const body = await readJson(req).catch(() => ({}))
              const modelOverride = String(body?.modelOverride || body?.modelKey || body?.model || '').trim()
              const result = await retryBotGroupMessage({
                groupId: parts[0],
                messageId: Number(parts[2]),
                ...(modelOverride ? { modelOverride } : {}),
              })
              if (!result.ok) {
                res.statusCode = result.statusCode || 400
                res.end(
                  JSON.stringify({
                    ok: false,
                    message: result.message || result.error,
                    error: result.error,
                  }),
                )
                return
              }
              res.statusCode = 200
              res.end(JSON.stringify({ ok: true, message: result.message }))
              return
            }
            if (parts.length === 4 && parts[1] === 'messages' && parts[3] === 'to-item' && req.method === 'POST') {
              const body = await readJson(req)
              const result = promoteGroupMessageToItem({
                groupId: parts[0],
                messageId: Number(parts[2]),
                title: body?.title || '',
                doneMeans: body?.doneMeans || '',
                ownerBotId: body?.ownerBotId || '',
              })
              res.statusCode = result.ok ? 201 : 400
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 4 && parts[1] === 'messages' && parts[3] === 'to-artifact' && req.method === 'POST') {
              const body = await readJson(req)
              const result = promoteGroupMessageToArtifact({
                groupId: parts[0],
                messageId: Number(parts[2]),
                title: body?.title || '',
                kind: body?.kind || '',
              })
              if (!result.ok) {
                res.statusCode = result.statusCode || 400
                res.end(JSON.stringify({ ok: false, message: result.error, error: result.error }))
                return
              }
              res.statusCode = result.existed ? 200 : 201
              res.end(JSON.stringify({ ok: true, artifact: result.artifact, message: result.message }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '支持 GET/POST /api/bots/groups, GET/PATCH/DELETE /api/bots/groups/<id>, GET/POST /api/bots/groups/<id>/messages, POST /api/bots/groups/<id>/messages/<msgId>/to-item, POST /api/bots/groups/<id>/messages/<msgId>/to-artifact' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // === P2: Artifacts 通用交付物存储与预览 ===
        if (url === '/api/bots/artifacts' || url.startsWith('/api/bots/artifacts/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const launchSystemOpen = (targetPath: string, { reveal = false, dryRun = false } = {}): { revealed: boolean } => {
            const platform = process.platform
            const revealed = reveal && (platform === 'darwin' || platform === 'win32')
            if (dryRun) return { revealed }
            let cmd = ''
            let args: string[] = []
            if (platform === 'darwin') {
              cmd = 'open'
              args = reveal ? ['-R', targetPath] : [targetPath]
            } else if (platform === 'win32') {
              if (reveal) {
                cmd = 'explorer'
                args = [`/select,${targetPath}`]
              } else {
                cmd = 'cmd'
                args = ['/c', 'start', '', targetPath]
              }
            } else {
              cmd = 'xdg-open'
              args = [reveal ? path.dirname(targetPath) : targetPath]
            }
            const child = spawn(cmd, args, { detached: true, stdio: 'ignore' })
            child.unref()
            return { revealed }
          }
          try {
            const subPath =
              url === '/api/bots/artifacts'
                ? ''
                : decodeURIComponent(url.slice('/api/bots/artifacts/'.length).replace(/\/+$/, ''))
            const parts = subPath ? subPath.split('/') : []

            if (!subPath && req.method === 'GET') {
              const q = new URL(req.url || '/', 'http://local').searchParams
              const artifacts = listBotArtifacts({
                kind: q.get('kind') || '',
                itemId: q.get('itemId') ? Number(q.get('itemId')) : null,
                sessionId: q.get('sessionId') || '',
                groupId: q.get('groupId') || '',
                includeContent: q.get('includeContent') === '1' || q.get('includeContent') === 'true',
                limit: q.get('limit') ? Number(q.get('limit')) : 100,
                offset: q.get('offset') ? Number(q.get('offset')) : 0,
              })
              res.end(JSON.stringify({ ok: true, artifacts }))
              return
            }
            if (!subPath && req.method === 'POST') {
              const body = await readJson(req)
              const artifact = createBotArtifact(body || {})
              res.statusCode = 201
              res.end(JSON.stringify({ ok: true, artifact }))
              return
            }
            if (!subPath && req.method === 'DELETE') {
              const result = clearBotArtifacts()
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 1 && parts[0] === 'open-folder' && req.method === 'POST') {
              const body = await readJson(req).catch(() => ({}))
              const dir = getBotArtifactsRoot()
              fs.mkdirSync(dir, { recursive: true })
              const { revealed } = launchSystemOpen(dir, { reveal: false, dryRun: Boolean(body?.dryRun) })
              res.end(JSON.stringify({ ok: true, path: dir, revealed }))
              return
            }
            if (parts.length === 1 && req.method === 'GET') {
              const artifact = getBotArtifact(parts[0])
              if (!artifact) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: 'Artifact 不存在' }))
                return
              }
              res.end(JSON.stringify({ ok: true, artifact }))
              return
            }
            if (parts.length === 1 && (req.method === 'PATCH' || req.method === 'PUT')) {
              const body = await readJson(req)
              const artifact = updateBotArtifact(parts[0], body || {})
              if (!artifact) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: 'Artifact 不存在' }))
                return
              }
              res.end(JSON.stringify({ ok: true, artifact }))
              return
            }
            if (parts.length === 1 && req.method === 'DELETE') {
              const deleted = deleteBotArtifact(parts[0])
              if (!deleted) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: 'Artifact 不存在' }))
                return
              }
              res.end(JSON.stringify({ ok: true }))
              return
            }
            if (parts.length === 2 && parts[1] === 'preview' && req.method === 'GET') {
              const preview = getBotArtifactPreview(parts[0])
              if (!preview) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: 'Artifact 不存在' }))
                return
              }
              res.end(JSON.stringify({ ok: true, preview }))
              return
            }
            if (parts.length === 2 && parts[1] === 'raw' && req.method === 'GET') {
              const info = ensureBotArtifactFile(parts[0])
              if (!info || !fs.existsSync(info.filePath)) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: 'Artifact 不存在' }))
                return
              }
              serveFile(res, req, info.filePath, info.mimeType)
              return
            }
            if (parts.length === 2 && parts[1] === 'open-folder' && req.method === 'POST') {
              const body = await readJson(req).catch(() => ({}))
              const info = ensureBotArtifactFile(parts[0])
              if (!info || !fs.existsSync(info.filePath)) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: 'Artifact 不存在' }))
                return
              }
              const { revealed } = launchSystemOpen(info.filePath, { reveal: true, dryRun: Boolean(body?.dryRun) })
              res.end(JSON.stringify({ ok: true, path: info.filePath, revealed }))
              return
            }
            if (parts.length === 2 && parts[1] === 'open-file' && req.method === 'POST') {
              const body = await readJson(req).catch(() => ({}))
              const info = ensureBotArtifactFile(parts[0])
              if (!info || !fs.existsSync(info.filePath)) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: 'Artifact 不存在' }))
                return
              }
              launchSystemOpen(info.filePath, { reveal: false, dryRun: Boolean(body?.dryRun) })
              res.end(JSON.stringify({ ok: true, path: info.filePath }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '支持 GET/POST/DELETE /api/bots/artifacts, POST /api/bots/artifacts/open-folder, GET/PATCH/DELETE /api/bots/artifacts/<id>, GET /api/bots/artifacts/<id>/preview, GET /api/bots/artifacts/<id>/raw, POST /api/bots/artifacts/<id>/open-folder, POST /api/bots/artifacts/<id>/open-file' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // === P2: Connectors 外部连接器框架与事件归一化 ===
        if (url === '/api/bots/connectors' || url.startsWith('/api/bots/connectors/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const subPath =
              url === '/api/bots/connectors'
                ? ''
                : decodeURIComponent(url.slice('/api/bots/connectors/'.length).replace(/\/+$/, ''))
            const parts = subPath ? subPath.split('/') : []

            if (subPath === 'providers' && req.method === 'GET') {
              res.end(JSON.stringify({ ok: true, providers: listConnectorProviders() }))
              return
            }
            if (!subPath && req.method === 'GET') {
              const q = new URL(req.url || '/', 'http://local').searchParams
              const enabledParam = q.get('enabled')
              const connectors = listBotConnectors({
                provider: q.get('provider') || '',
                enabled: enabledParam === null ? null : enabledParam === '1' || enabledParam === 'true',
              })
              res.end(JSON.stringify({ ok: true, connectors }))
              return
            }
            if (!subPath && req.method === 'POST') {
              if (!(await requireAdminAccess(req, res, root))) return
              const body = await readJson(req)
              const connector = upsertBotConnector(body || {})
              if (connector?.provider === 'feishu') {
                void reconnectFeishuWsBridge(connector.id).catch((err: any) => {
                  console.warn(`[feishu-ws:${connector.id}] 创建后同步长连接失败:`, err?.message || err)
                })
              }
              res.statusCode = 201
              res.end(JSON.stringify({ ok: true, connector: getBotConnector(connector.id) || connector }))
              return
            }
            if (parts.length === 1 && req.method === 'GET') {
              const connector = getBotConnector(parts[0])
              if (!connector) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '连接器不存在' }))
                return
              }
              res.end(JSON.stringify({ ok: true, connector }))
              return
            }
            if (parts.length === 1 && req.method === 'PATCH') {
              if (!(await requireAdminAccess(req, res, root))) return
              const existing = getBotConnector(parts[0])
              if (!existing) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '连接器不存在' }))
                return
              }
              const body = await readJson(req)
              const connector = upsertBotConnector({ ...(body || {}), id: parts[0] })
              if (connector?.provider === 'feishu') {
                void reconnectFeishuWsBridge(connector.id).catch((err: any) => {
                  console.warn(`[feishu-ws:${connector.id}] 更新后同步长连接失败:`, err?.message || err)
                })
              }
              res.end(JSON.stringify({ ok: true, connector: getBotConnector(connector.id) || connector }))
              return
            }
            if (parts.length === 1 && req.method === 'DELETE') {
              if (!(await requireAdminAccess(req, res, root))) return
              const existing = getBotConnector(parts[0])
              if (existing?.provider === 'feishu') {
                await stopFeishuWsBridge(parts[0])
              }
              const deleted = deleteBotConnector(parts[0])
              if (!deleted) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '连接器不存在' }))
                return
              }
              res.end(JSON.stringify({ ok: true }))
              return
            }
            if (parts.length === 3 && parts[1] === 'ws' && parts[2] === 'reconnect' && req.method === 'POST') {
              if (!(await requireAdminAccess(req, res, root))) return
              const existing = getBotConnector(parts[0])
              if (!existing) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '连接器不存在' }))
                return
              }
              const result = await reconnectFeishuWsBridge(parts[0])
              const connector = getBotConnector(parts[0])
              res.statusCode = result.ok ? 200 : 400
              res.end(JSON.stringify({ ...result, connector }))
              return
            }
            if (parts.length === 2 && parts[1] === 'oauth-url' && req.method === 'GET') {
              if (!(await requireAdminAccess(req, res, root))) return
              const q = new URL(req.url || '/', 'http://local').searchParams
              const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() || 'http'
              const host = String(req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1').split(',')[0].trim()
              const origin = `${proto}://${host}`
              const oauthInfo = createConnectorOAuthUrl(parts[0], {
                state: q.get('state') || '',
                redirectUri: q.get('redirectUri') || '',
                origin,
              })
              res.end(JSON.stringify(oauthInfo))
              return
            }
            if (parts.length === 3 && parts[1] === 'oauth' && parts[2] === 'callback' && req.method === 'GET') {
              const q = new URL(req.url || '/', 'http://local').searchParams
              const code = q.get('code') || ''
              const state = q.get('state') || ''
              const result = await handleFeishuOAuthCallback({
                connectorIdOrProvider: parts[0],
                code,
                state,
              })
              res.setHeader('Content-Type', 'text/html; charset=utf-8')
              res.statusCode = result.statusCode || (result.ok ? 200 : 400)
              if (result.ok) {
                const userName = result.user?.name || ''
                const openId = result.user?.openId || ''
                res.end(
                  renderOAuthCallbackHtml({
                    ok: true,
                    title: '飞书授权成功',
                    message: userName ? `已成功授权飞书账号「${userName}」，窗口即将自动关闭。` : '已完成飞书账号授权，窗口即将自动关闭。',
                    connectorId: result.connector?.id || parts[0],
                    provider: result.connector?.provider || 'feishu',
                    userName,
                    openId,
                  }),
                )
              } else {
                res.end(
                  renderOAuthCallbackHtml({
                    ok: false,
                    title: '飞书授权失败',
                    message: result.error || '授权校验未通过，请关闭窗口后重试。',
                    connectorId: parts[0],
                    provider: 'feishu',
                  }),
                )
              }
              return
            }
            if (parts.length === 2 && parts[1] === 'test' && req.method === 'POST') {
              if (!(await requireAdminAccess(req, res, root))) return
              const result = await testBotConnectorConnection(parts[0])
              res.statusCode = result.statusCode || (result.ok ? 200 : 400)
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 2 && parts[1] === 'notify' && req.method === 'POST') {
              const body = await readJson(req)
              const result = await sendBotConnectorNotification(parts[0], body || {})
              res.statusCode = result.statusCode || (result.ok ? 200 : 400)
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 2 && parts[1] === 'events' && req.method === 'POST') {
              const chunks: Buffer[] = []
              for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
              const rawBody = Buffer.concat(chunks).toString('utf8')
              let payload: any = {}
              try {
                payload = rawBody ? JSON.parse(rawBody) : {}
              } catch {
                payload = { raw: rawBody }
              }
              const result: any = await handleBotConnectorEvent({
                connectorId: parts[0],
                eventName: String(req.headers['x-github-event'] || req.headers['x-connector-event'] || ''),
                headers: req.headers,
                rawBody,
                payload,
              })
              res.statusCode = result.statusCode || (result.ok ? 200 : 400)
              if (result.rawResponse && typeof result.rawResponse === 'object') {
                res.end(JSON.stringify(result.rawResponse))
              } else {
                res.end(JSON.stringify(result))
              }
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '支持 /api/bots/connectors CRUD (GET/POST/PATCH/DELETE), /providers, /<id>/test, /<id>/notify, /<id>/events, /<id>/oauth-url, /<id|feishu>/oauth/callback, /<id>/ws/reconnect' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // === P2: Look-around 主动只读巡检框架 ===
        if (url === '/api/bots/look-around' || url.startsWith('/api/bots/look-around/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const subPath =
              url === '/api/bots/look-around'
                ? ''
                : decodeURIComponent(url.slice('/api/bots/look-around/'.length).replace(/\/+$/, ''))
            const parts = subPath ? subPath.split('/') : []

            if ((subPath === 'config' || !subPath) && req.method === 'GET') {
              res.end(JSON.stringify({ ok: true, config: getLookAroundConfig() }))
              return
            }
            if ((subPath === 'config' || !subPath) && (req.method === 'PATCH' || req.method === 'PUT' || req.method === 'POST')) {
              const body = await readJson(req)
              const config = updateLookAroundConfig(body || {})
              res.end(JSON.stringify({ ok: true, config }))
              return
            }
            if (subPath === 'run' && req.method === 'POST') {
              const result = runLookAroundNow()
              res.end(JSON.stringify(result))
              return
            }
            if (subPath === 'suggestions' && req.method === 'GET') {
              const q = new URL(req.url || '/', 'http://local').searchParams
              const suggestions = listLookAroundSuggestions({
                status: q.get('status') || '',
                source: q.get('source') || '',
                limit: q.get('limit') ? Number(q.get('limit')) : 100,
              })
              res.end(JSON.stringify({ ok: true, suggestions }))
              return
            }
            if (parts.length === 3 && parts[0] === 'suggestions' && parts[2] === 'accept' && req.method === 'POST') {
              const body = await readJson(req).catch(() => ({}))
              const result = acceptLookAroundSuggestion(parts[1], body || {})
              res.statusCode = result.statusCode || (result.ok ? 201 : 400)
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 3 && parts[0] === 'suggestions' && parts[2] === 'dismiss' && req.method === 'POST') {
              const result = dismissLookAroundSuggestion(parts[1])
              res.statusCode = result.statusCode || (result.ok ? 200 : 400)
              res.end(JSON.stringify(result))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '支持 GET/PATCH /api/bots/look-around/config, POST /api/bots/look-around/run, GET /api/bots/look-around/suggestions, POST /api/bots/look-around/suggestions/<id>/accept|dismiss' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // === Orchestration 持久状态机 REST API ===
        if (url === '/api/bots/orch' || url.startsWith('/api/bots/orch/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const subPath =
              url === '/api/bots/orch'
                ? ''
                : decodeURIComponent(url.slice('/api/bots/orch/'.length).replace(/\/+$/, ''))
            const parts = subPath ? subPath.split('/') : []

            // GET /api/bots/orch/runs?itemId=...
            if (parts.length === 1 && parts[0] === 'runs' && req.method === 'GET') {
              const q = new URL(req.url || '/', 'http://local').searchParams
              const itemIdRaw = q.get('itemId')
              const groupIdRaw = q.get('groupId')
              const statusRaw = q.get('status')
              const limitRaw = q.get('limit')
              const runs = listOrchRuns({
                ...(itemIdRaw != null && itemIdRaw !== '' ? { itemId: itemIdRaw } : {}),
                ...(groupIdRaw ? { groupId: groupIdRaw } : {}),
                ...(statusRaw ? { status: statusRaw } : {}),
                ...(limitRaw ? { limit: Number(limitRaw) } : {}),
              })
              res.end(JSON.stringify({ ok: true, runs }))
              return
            }

            // GET /api/bots/orch/runs/:runId
            if (parts.length === 2 && parts[0] === 'runs' && req.method === 'GET') {
              const runId = parts[1]
              const detail = getOrchRunDetail(runId)
              if (!detail) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: `Run 不存在: ${runId}` }))
                return
              }
              res.end(
                JSON.stringify({
                  ok: true,
                  run: detail.run,
                  tasks: detail.tasks,
                  gates: detail.gates,
                  messages: detail.messages,
                }),
              )
              return
            }

            // POST /api/bots/orch/gates/:gateId/resolve
            if (parts.length === 3 && parts[0] === 'gates' && parts[2] === 'resolve' && req.method === 'POST') {
              const gateId = parts[1]
              const body = await readJson(req).catch(() => ({}))
              const resolved = resolveOrchGate(gateId, {
                resolution: body?.resolution != null ? String(body.resolution) : '',
                resolvedBy: body?.resolvedBy != null ? String(body.resolvedBy) : 'owner',
                ...(body?.nextTaskStatus ? { nextTaskStatus: String(body.nextTaskStatus) } : {}),
              })
              publishBotEvent({
                eventType: 'orch.updated',
                itemId: resolved.run?.itemId ?? null,
                persist: false,
                payload: {
                  runId: resolved.run.id,
                  reason: 'gate_resolved',
                  gateId: resolved.gate.id,
                  gateStatus: resolved.gate.status,
                  run: resolved.run,
                  status: resolved.run.status,
                },
              })
              void resumeOrchRun(resolved.run.id).catch(() => {})
              res.end(
                JSON.stringify({
                  ok: true,
                  gate: resolved.gate,
                  task: resolved.task,
                  run: resolved.run,
                  newlyReadyTasks: resolved.newlyReadyTasks,
                }),
              )
              return
            }

            // POST /api/bots/orch/tasks/:taskId/retry
            if (parts.length === 3 && parts[0] === 'tasks' && parts[2] === 'retry' && req.method === 'POST') {
              const taskId = parts[1]
              const retried = retryAndDispatchOrchTask(taskId)
              res.end(
                JSON.stringify({
                  ok: true,
                  task: retried.task,
                  run: retried.run,
                }),
              )
              return
            }

            res.statusCode = 405
            res.end(
              JSON.stringify({
                ok: false,
                message:
                  '支持 GET /api/bots/orch/runs, GET /api/bots/orch/runs/:runId, POST /api/bots/orch/gates/:gateId/resolve, POST /api/bots/orch/tasks/:taskId/retry',
              }),
            )
          } catch (e: any) {
            const msg = e?.message || String(e)
            res.statusCode = /不存在/.test(msg) ? 404 : 400
            res.end(JSON.stringify({ ok: false, message: msg }))
          }
          return
        }

        if (url === '/api/bots/options' && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const rootDir = resolveRoot(root)
          let models: Array<
            {
              id: string
              label: string
              provider?: string
              isDefault?: boolean
            } & StandardModelMeta
          > = []
          let skills: Array<{ id: string; name: string; description?: string }> = []
          let mcpServers: Array<{ id: string; name: string; transport?: string; status?: string }> = []
          let knowledgeBases: Array<{ id: string; name: string; docCount?: number }> = []
          let tools: Array<{ id: string; name: string; description: string; category: string }> = []
          const workspaceModes = [
            { id: 'inherit', label: '继承默认工作区' },
            { id: 'sandbox_dir', label: '独立沙箱目录' },
            { id: 'git_worktree', label: 'Git Worktree 隔离' },
          ]

          try {
            dbPath(rootDir)
            const s = await getAppSettingsWithCatalog()
            const providers = s.providers || []
            const runnableText = (s.models || []).filter((m) => isUsableChatTextModel(m))
            const candidates = runnableText.length
              ? runnableText
              : (s.models || []).filter((m) => hasTextCap(m) && !isLegacyCompletionModel(m))
            const candidateKeys = new Set(candidates.map((m) => m.key))
            const creativeKey = String(s.stageModels?.creative || '').trim()
            const defaultTextKey = String(s.defaults?.text || '').trim()
            const defaultKey = candidateKeys.has(creativeKey)
              ? creativeKey
              : candidateKeys.has(defaultTextKey)
                ? defaultTextKey
                : pickPreferredFallbackTextModel(candidates)?.key || candidates[0]?.key || ''
            models = candidates.map((m) => {
              const enriched = enrichModelEntry(m, providers)
              return {
                id: m.key,
                label: String(m.label || m.model || m.key),
                ...(enriched.providerLabel ? { provider: enriched.providerLabel } : {}),
                providerId: enriched.providerId,
                providerLabel: enriched.providerLabel,
                providerKind: enriched.providerKind,
                caps: enriched.caps,
                isAvailable: enriched.isAvailable,
                ...(enriched.pricing ? { pricing: enriched.pricing } : {}),
                ...(enriched.pricingByCap ? { pricingByCap: enriched.pricingByCap } : {}),
                isDefault: m.key === defaultKey,
              }
            })
          } catch {
            models = []
          }

          try {
            dbPath(rootDir)
            const installs = listSkillInstalls()
            const disk = listSkillFiles(root)
            const catalog = mergeSkillCatalog(disk.skills, installs)
            skills = catalog.map((entry: { id: string; text: string }) => {
              let name = entry.id
              let description = ''
              try {
                const parsed = parseSkillText(entry.id, entry.text || '')
                if (parsed?.manifest?.name) name = String(parsed.manifest.name).trim() || entry.id
                if (parsed?.manifest?.description) description = String(parsed.manifest.description).trim()
              } catch {
                /* ignore parse failure */
              }
              return {
                id: entry.id,
                name,
                ...(description ? { description } : {}),
              }
            })
          } catch {
            skills = []
          }

          try {
            mcpServers = listMcpServers().map((srv: any) => ({
              id: String(srv.id),
              name: String(srv.name || srv.id),
              ...(srv.transport ? { transport: String(srv.transport) } : {}),
              status: srv.enabled === false ? 'disabled' : 'enabled',
            }))
          } catch {
            mcpServers = []
          }

          try {
            const db = openDatabase(rootDir)
            const bases = listKnowledgeBases(db)
            knowledgeBases = await Promise.all(
              bases.map(async (base: any) => {
                const slug = baseSlugOf(base)
                let docCount: number | undefined
                if (slug) {
                  try {
                    const detail = await kbClient.listDocs(slug)
                    docCount = Number(detail?.docCount) || 0
                  } catch {
                    docCount = undefined
                  }
                }
                return {
                  id: String(base.id || slug || ''),
                  name: String(base.name || base.id || slug || ''),
                  ...(docCount !== undefined ? { docCount } : {}),
                }
              }),
            )
          } catch {
            knowledgeBases = []
          }

          try {
            tools = await listBotPlatformTools(root)
          } catch {
            tools = []
          }

          res.end(JSON.stringify({ ok: true, models, skills, mcpServers, knowledgeBases, workspaceModes, tools }))
          return
        }

        if (url === '/api/bots/templates' && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            dbPath(resolveRoot(root))
            res.end(JSON.stringify({ ok: true, templates: listBuiltinExperts() }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/bots/derive' && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            dbPath(resolveRoot(root))
            const body = await readJson(req)
            const templateId = String(body?.templateId || '').trim()
            if (!templateId) throw new Error('缺少 templateId')
            const draft = deriveBotFromTemplate(templateId, {
              id: body?.id,
              name: body?.name,
            })
            res.end(JSON.stringify({ ok: true, bot: draft }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/bots/session') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const db = openDatabase(resolveRoot(root))
            if (req.method === 'GET') {
              const q = new URL(req.url || '', 'http://x').searchParams
              const sessionId = String(q.get('sessionId') || '').trim()
              const botId = getSessionBotId(sessionId)
              let bot = null
              if (botId) {
                try {
                  bot = getExpert(botId)
                } catch {
                  bot = null
                }
              }
              res.end(JSON.stringify({ ok: true, sessionId, botId, bot }))
              return
            }
            if (req.method === 'POST') {
              const body = await readJson(req)
              const sessionId = String(body?.sessionId || '').trim()
              const botId = String(body?.botId || '').trim()
              if (!sessionId) throw new Error('缺少 sessionId')
              const reqTok = extractSessionToken(req)
              if (reqTok) {
                rememberStudioSessionToken({ req, body, sessionId, sessionToken: reqTok })
              }
              let bot: any = null
              if (botId) {
                bot = getExpert(botId)
              }
              setSessionBotId(sessionId, botId)
              let syncedKbId = ''
              if (bot?.defaultKbId && getKnowledgeBase(db, bot.defaultKbId)) {
                setSessionKnowledgeBase(db, sessionId, bot.defaultKbId)
                syncedKbId = bot.defaultKbId
              }
              res.end(
                JSON.stringify({
                  ok: true,
                  sessionId,
                  botId,
                  bot,
                  syncedKbId,
                  modelId: bot?.modelId || '',
                }),
              )
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '支持 GET/POST /api/bots/session' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 统一 Bot 管理接口（复用 experts 底层存储，实时生效） ----
        if (url === '/api/bots' || url.startsWith('/api/bots/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            dbPath(resolveRoot(root))
            const rawTail =
              url === '/api/bots' ? '' : url.slice('/api/bots/'.length).replace(/\/+$/, '')
            const parts = rawTail
              ? rawTail.split('/').filter(Boolean).map((seg: string) => decodeURIComponent(seg))
              : []
            if (parts.length === 0 && req.method === 'GET') {
              res.end(JSON.stringify({ ok: true, bots: listAllExperts() }))
              return
            }
            if (parts.length === 0 && req.method === 'POST') {
              const body = await readJson(req)
              const bot = createCustomExpert(body || {})
              if (typeof body?.initialMemory === 'string' && body.initialMemory.trim()) {
                writeBotMemory(bot.id, body.initialMemory)
              }
              notifySettingsChanged('experts')
              res.statusCode = 201
              res.end(JSON.stringify({ ok: true, bot }))
              return
            }
            if (parts.length === 2 && parts[1] === 'sessions' && req.method === 'GET') {
              const sessions = listBotSessions(parts[0])
              res.end(JSON.stringify({ ok: true, botId: parts[0], sessions }))
              return
            }
            if (parts.length === 2 && parts[1] === 'sessions' && req.method === 'DELETE') {
              const result = clearAllBotSessions(parts[0])
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 3 && parts[1] === 'sessions' && req.method === 'DELETE') {
              const result = deleteBotSession(parts[0], parts[2])
              if (!result) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '会话不存在' }))
                return
              }
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 4 && parts[1] === 'sessions' && parts[3] === 'messages' && req.method === 'GET') {
              const reqUrl = new URL(req.url || '/', 'http://localhost')
              const lim = Number(reqUrl.searchParams.get('limit') || 200)
              const result = listBotSessionMessages(parts[0], parts[2], { limit: lim })
              res.end(JSON.stringify({ ok: true, botId: parts[0], ...result }))
              return
            }
            if (parts.length === 3 && parts[1] === 'home' && parts[2] === 'messages' && req.method === 'POST') {
              const body = await readJson(req)
              const reqTok = extractSessionToken(req)
              if (reqTok) {
                rememberStudioSessionToken({
                  req,
                  body,
                  sessionId: String(body?.sessionId || `bot-home:${parts[0]}`),
                  sessionToken: reqTok,
                })
              }
              const modelOverride = String(body?.modelOverride || body?.modelKey || body?.model || '').trim()
              const result = await sendBotHomeMessage(parts[0], {
                content: String(body?.content || ''),
                attachments: Array.isArray(body?.attachments) ? body.attachments : [],
                sessionId: typeof body?.sessionId === 'string' ? body.sessionId : '',
                senderName: typeof body?.senderName === 'string' ? body.senderName : '我',
                ...(modelOverride ? { modelOverride } : {}),
              })
              res.statusCode = 201
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 3 && parts[1] === 'home' && parts[2] === 'new-chat' && req.method === 'POST') {
              const result = startNewBotHomeChat(parts[0])
              res.statusCode = 201
              res.end(JSON.stringify(result))
              return
            }
            if (parts.length === 1 && req.method === 'GET') {
              try {
                const bot = getExpert(parts[0])
                res.end(JSON.stringify({ ok: true, bot }))
              } catch (e: any) {
                const msg = e?.message || String(e)
                res.statusCode = /不存在/.test(msg) ? 404 : 400
                res.end(JSON.stringify({ ok: false, message: msg }))
              }
              return
            }
            if (parts.length === 1 && (req.method === 'PATCH' || req.method === 'PUT')) {
              const body = await readJson(req)
              const bot = updateCustomExpert(parts[0], body || {})
              notifySettingsChanged('experts')
              res.end(JSON.stringify({ ok: true, bot }))
              return
            }
            if (parts.length === 1 && req.method === 'DELETE') {
              const deleted = deleteCustomExpert(parts[0])
              notifySettingsChanged('experts')
              res.end(JSON.stringify({ ok: true, ...deleted }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '支持 GET/POST /api/bots 与 GET/PATCH/PUT/DELETE /api/bots/<id>' }))
          } catch (e: any) {
            res.statusCode = Number(e?.statusCode) || 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/experts' || url.startsWith('/api/experts/')) {
          try {
            dbPath(resolveRoot(root))
            const tail =
              url === '/api/experts' ? '' : decodeURIComponent(url.slice('/api/experts/'.length).replace(/\/+$/, ''))
            if (tail.endsWith('/icon') && req.method === 'GET') {
              const id = tail.slice(0, -'/icon'.length)
              try {
                serveBuiltinExpertIcon(id, res)
              } catch {
                res.statusCode = 404
                res.end()
              }
              return
            }
            if (tail.endsWith('/export-zip') && req.method === 'GET') {
              const id = tail.slice(0, -'/export-zip'.length)
              const expert = getExpert(id)
              const zip = expertToZipBuffer(expert)
              res.setHeader('Content-Type', 'application/zip')
              res.setHeader('Content-Disposition', `attachment; filename="${id}.zip"`)
              res.end(zip)
              return
            }
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
            return
          }

          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            dbPath(resolveRoot(root))
            const tail =
              url === '/api/experts' ? '' : decodeURIComponent(url.slice('/api/experts/'.length).replace(/\/+$/, ''))
            if (!tail && req.method === 'GET') {
              res.end(JSON.stringify({ ok: true, experts: listAllExperts() }))
              return
            }
            if (!tail && req.method === 'PUT') {
              if (!(await requireAdminAccess(req, res, root))) return
              const body = await readJson(req)
              saveCustomExperts(body?.experts || [])
              // 专家集合变了要让宿主重新编译 preset：否则新建的专家要等下一次重启才出现
              notifySettingsChanged('experts')
              res.end(JSON.stringify({ ok: true, experts: listAllExperts() }))
              return
            }
            if (tail && req.method === 'GET') {
              res.end(JSON.stringify({ ok: true, expert: getExpert(tail) }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '支持 GET/PUT /api/experts 与 GET /api/experts/<id>' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 可用模型脱敏只读列表（普通会员创作页可用，绝不暴露任何 apiKey/baseUrl） ----
        if (url === '/api/models' && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const q = new URL(req.url || '/', 'http://local').searchParams
            const wantsRefresh = q.get('refresh') === '1'
            const liveSettings = await getAppSettingsWithCatalog({ forceRefresh: wantsRefresh })
            const safe = redactSettingsForMember(liveSettings)
            res.end(
              JSON.stringify({
                ok: true,
                models: safe.models,
                defaults: safe.defaults,
                stageModels: safe.stageModels,
                stageMaxTokens: safe.stageMaxTokens,
                pricing: safe.pricing,
                providers: safe.providers,
              }),
            )
          } catch (e: any) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 管理员专用完整系统设置读接口（强校验 admin） ----
        if (url === '/api/settings/admin') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'GET') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 GET' }))
            return
          }
          if (!(await requireAdminAccess(req, res, root))) return
          try {
            const q = new URL(req.url || '/', 'http://local').searchParams
            const wantsRefresh = q.get('refresh') === '1'
            const liveSettings = await getAppSettingsWithCatalog({ forceRefresh: wantsRefresh })
            res.end(
              JSON.stringify({
                ok: true,
                settings: withKeyStatus(liveSettings),
                db: dbPath(resolveRoot(root)),
              }),
            )
          } catch (e: any) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 设置页：大模型 + 技能规则包，存 SQLite settings 表 ----
        if (url === '/api/settings') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            if (req.method === 'GET') {
              const q = new URL(req.url || '/', 'http://local').searchParams
              const wantsAdminView = q.get('admin') === '1' || q.get('scope') === 'admin'
              const wantsRefresh = q.get('refresh') === '1'
              if (wantsAdminView) {
                if (!(await requireAdminAccess(req, res, root))) return
                const liveSettings = await getAppSettingsWithCatalog({ forceRefresh: wantsRefresh })
                res.end(
                  JSON.stringify({
                    ok: true,
                    settings: withKeyStatus(liveSettings),
                    db: dbPath(resolveRoot(root)),
                  }),
                )
                return
              }
              const session = await resolveCurrentSession(req, root)
              if (session && isAdminUser(session)) {
                const liveSettings = await getAppSettingsWithCatalog({ forceRefresh: wantsRefresh })
                res.end(
                  JSON.stringify({
                    ok: true,
                    settings: withKeyStatus(liveSettings),
                    db: dbPath(resolveRoot(root)),
                  }),
                )
                return
              }
              const liveSettings = await getAppSettingsWithCatalog()
              res.end(
                JSON.stringify({
                  ok: true,
                  redacted: true,
                  settings: redactSettingsForMember(liveSettings),
                }),
              )
              return
            }
            if (req.method === 'PUT') {
              if (!(await requireAdminAccess(req, res, root))) return
              const body = await readJson(req)
              const settings = await saveAppSettingsAndRefresh(body || {})
              res.end(JSON.stringify({ ok: true, settings: withKeyStatus(settings) }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 GET / PUT' }))
          } catch (e: any) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 渠道模型目录：支持 APIMart 及各类 OpenAI/Ark/MiniMax/ElevenLabs 兼容渠道；同步刷新本地目录缓存 ----
        if (url === '/api/provider-catalog') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          if (!(await requireAdminAccess(req, res, root))) return
          try {
            const body = await readJson(req)
            const s = getPersistedAppSettings()
            const p =
              (body.provider as Provider | undefined) ||
              s.providers.find((x) => x.id === String(body.id || ''))
            if (!p) throw new Error('找不到这个渠道')
            const key = providerKey(p)
            if (!key) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  kind: 'no-key',
                  message: p.kind === 'apimart' ? '这个渠道还没有 APIMart API Key' : '这个渠道还没有配置 API Key',
                }),
              )
              return
            }
            const entries = await fetchProviderCatalogEntries(p, { apiKey: key })
            providerCatalogCache.setProviderEntries(p, key, entries)
            notifySettingsChanged('settings')
            res.end(JSON.stringify({ ok: true, entries }))
          } catch (e: any) {
            res.statusCode = e?.status || 500
            res.end(
              JSON.stringify({
                ok: false,
                kind: e?.kind || 'api',
                status: e?.status,
                message: e?.message || String(e),
              }),
            )
          }
          return
        }

        // ---- 渠道连通性测试：用最轻的真实调用验证 Key / baseUrl / 模型名 ----
        if (url === '/api/test-provider') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          if (!(await requireAdminAccess(req, res, root))) return
          try {
            const body = await readJson(req)
            const s = getAppSettings()
            const p =
              (body.provider as Provider | undefined) ||
              s.providers.find((x) => x.id === String(body.id || ''))
            if (!p) throw new Error('找不到这个渠道')
            const key = providerKey(p)
            if (!key) {
              res.end(
                JSON.stringify({
                  ok: false,
                  kind: 'no-key',
                  message:
                    p.kind === 'ark'
                      ? '没有 Key：填到设置页或配 ARK_API_KEY'
                      : p.kind === 'ark-plan'
                        ? 'Agent Plan 渠道需要单独填 Key，不会沿用标准方舟 Key'
                        : '这个渠道还没填 API Key',
                  latency: 0,
                }),
              )
              return
            }
            const base = String(p.baseUrl || '').replace(/\/+$/, '')
            if (!/^https?:\/\//.test(base)) throw new Error('Base URL 必须带 http(s)://')

            // 每个协议挑最轻的鉴权调用：文本类发 1 token 对话，其余查资源
            const t0 = Date.now()
            let endpoint = ''
            let init: RequestInit
            if (p.kind === 'elevenlabs') {
              endpoint = `${base}/v1/user`
              init = { headers: { 'xi-api-key': key } }
            } else if (p.kind === 'apimart') {
              // 目录是 APIMart 最轻的鉴权调用；404 再退到 1-token 对话
              endpoint = `${base}/models?expand=category`
              const t0Apimart = Date.now()
              let rv = await fetch(endpoint, { headers: { Authorization: `Bearer ${key}` } })
              let raw = (await rv.text()).slice(0, 800)
              let endpointUsed = endpoint
              if (rv.status === 404) {
                const m = pickPreferredFallbackTextModel(s.models.filter((x) => x.provider === p.id))?.model
                if (!m) {
                  res.end(
                    JSON.stringify({
                      ok: false,
                      kind: 'config',
                      message: '这个渠道还没有可运行的文本模型，先同步目录或手动添加一条',
                      latency: Date.now() - t0Apimart,
                      endpoint,
                    }),
                  )
                  return
                }
                endpointUsed = `${base}/chat/completions`
                rv = await fetch(endpointUsed, {
                  method: 'POST',
                  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    model: m,
                    messages: [{ role: 'user', content: 'ping' }],
                    max_tokens: 1,
                    stream: false,
                  }),
                })
                raw = (await rv.text()).slice(0, 800)
              }
              const latencyApimart = Date.now() - t0Apimart
              if (rv.ok) {
                let count = 0
                try {
                  const j = JSON.parse(raw)
                  count = Array.isArray(j?.data) ? j.data.length : 0
                } catch {
                  /* 对话成功但不一定可解析，按连通处理 */
                }
                res.end(
                  JSON.stringify({
                    ok: true,
                    kind: 'ok',
                    status: rv.status,
                    latency: latencyApimart,
                    endpoint: endpointUsed,
                    message: count ? `连通，目录 ${count} 个模型` : '连通，鉴权通过',
                  }),
                )
                return
              }
              const err = errorFromResponse(raw, rv.status)
              res.end(
                JSON.stringify({
                  ok: false,
                  kind: err.kind,
                  status: rv.status,
                  latency: latencyApimart,
                  endpoint: endpointUsed,
                  message:
                    err.kind === 'billing'
                      ? `余额不足，充值后再试：${err.message}`
                      : err.message,
                }),
              )
              return
            } else if (p.kind === 'minimax') {
              // MiniMax 没有稳定的 models 端点，用 1 token 文本对话验鉴权
              const m = s.models.find((x) => x.provider === p.id && x.cap === 'text')?.model || 'MiniMax-M1'
              endpoint = `${base}/chat/completions`
              init = {
                method: 'POST',
                headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  model: m,
                  messages: [{ role: 'user', content: 'ping' }],
                  max_tokens: 1,
                  ...(m === 'MiniMax-M3' ? { thinking: { type: 'disabled' } } : {}),
                }),
              }
            } else if (p.kind === 'ark-plan') {
              // Agent Plan 不提供 /models，直接用该渠道绑定的文本模型发 1 token
              const m = s.models.find((x) => x.provider === p.id && x.cap === 'text')?.model
              if (!m) {
                res.end(
                  JSON.stringify({
                    ok: false,
                    kind: 'config',
                    message: '这个渠道还没有文本模型，先在模型表加一条再测试',
                    latency: 0,
                  }),
                )
                return
              }
              endpoint = `${base}/chat/completions`
              init = {
                method: 'POST',
                headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  model: m,
                  messages: [{ role: 'user', content: 'ping' }],
                  max_tokens: 1,
                  ...(isDeepSeekFlash(p, m) ? { thinking: { type: 'disabled' } } : {}),
                }),
              }
            } else if (p.kind === 'volc-tts') {
              // 语音没有免费鉴权端点：发空请求，不产生音频；45000000 表示缺少 req_params
              const ttsEndpoint = `${base}/tts/unidirectional`
              const rv = await fetch(ttsEndpoint, {
                method: 'POST',
                headers: {
                  'X-Api-Key': key,
                  'X-Api-Resource-Id': 'seed-tts-2.0',
                  'X-Api-Connect-Id': crypto.randomUUID(),
                  'Content-Type': 'application/json',
                },
                body: '{}',
                signal: AbortSignal.timeout(30_000),
              })
              const rawTts = (await rv.text()).slice(0, 800)
              const firstLine = rawTts.split('\n').map((x) => x.trim()).find(Boolean) || ''
              let parsed: any = {}
              try {
                parsed = JSON.parse(firstLine)
              } catch {
                /* 保持原文 */
              }
              const code = Number(parsed?.code ?? parsed?.header?.code ?? 0)
              const msg = String(parsed?.message ?? parsed?.header?.message ?? '')
              const latencyTts = Date.now() - t0
              if (rv.status === 401 || rv.status === 403) {
                res.end(
                  JSON.stringify({
                    ok: false,
                    kind: 'auth',
                    status: rv.status,
                    latency: latencyTts,
                    endpoint: ttsEndpoint,
                    message: `Key 无效或没权限（HTTP ${rv.status}）：${(msg || rawTts).slice(0, 160)}`,
                  }),
                )
                return
              }
              if (/AgentPlanDeductNotEnabled/.test(rawTts)) {
                res.end(
                  JSON.stringify({
                    ok: false,
                    kind: 'plan',
                    status: rv.status,
                    latency: latencyTts,
                    endpoint: ttsEndpoint,
                    message: `Key 可用，但需在 Agent Plan 控制台开启扣减：${msg || rawTts.slice(0, 160)}`,
                  }),
                )
                return
              }
              if (code === 45000000 || code === 0) {
                res.end(
                  JSON.stringify({
                    ok: true,
                    kind: 'ok',
                    status: rv.status,
                    latency: latencyTts,
                    endpoint: ttsEndpoint,
                    message: '连通，鉴权通过（未合成音频）',
                  }),
                )
                return
              }
              res.end(
                JSON.stringify({
                  ok: false,
                  kind: 'api',
                  status: rv.status,
                  latency: latencyTts,
                  endpoint: ttsEndpoint,
                  message: `HTTP ${rv.status} code ${code}：${(msg || rawTts).slice(0, 160)}`,
                }),
              )
              return
            } else {
              // ark / openai：先试 models 列表（免费），不行再退回 1 token 对话
              endpoint = `${base}/models`
              init = { headers: { Authorization: `Bearer ${key}` } }
            }

            let r = await fetch(endpoint, init)
            if (!r.ok && r.status === 404 && (p.kind === 'ark' || p.kind === 'openai')) {
              const m = s.models.find((x) => x.provider === p.id && x.cap === 'text')?.model || ''
              endpoint = `${base}/chat/completions`
              r = await fetch(endpoint, {
                method: 'POST',
                headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  model: m,
                  messages: [{ role: 'user', content: 'ping' }],
                  max_tokens: 1,
                  ...(isDeepSeekFlash(p, m) ? { thinking: { type: 'disabled' } } : {}),
                }),
              })
            }
            const latency = Date.now() - t0
            const raw = (await r.text()).slice(0, 300)
            if (r.ok) {
              res.end(
                JSON.stringify({
                  ok: true,
                  kind: 'ok',
                  status: r.status,
                  latency,
                  endpoint,
                  message: '连通，鉴权通过',
                }),
              )
              return
            }
            const kind = r.status === 401 || r.status === 403 ? 'auth' : 'api'
            res.end(
              JSON.stringify({
                ok: false,
                kind,
                status: r.status,
                latency,
                endpoint,
                message:
                  kind === 'auth'
                    ? `Key 无效或没权限（HTTP ${r.status}）：${raw.slice(0, 160)}`
                    : `HTTP ${r.status}：${raw.slice(0, 160)}`,
              }),
            )
          } catch (e: any) {
            res.end(JSON.stringify({ ok: false, kind: 'net', message: e?.message || String(e), latency: 0 }))
          }
          return
        }

        if (url === '/api/itch-props' && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const manifest = readItchPropsManifest(root)
          res.end(
            JSON.stringify({
              ok: true,
              vendorReady: itchPropsVendorReady(root),
              ...manifest,
            }),
          )
          return
        }

        if (url === '/api/itch-props/import' && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const body = await readJson(req)
            const projectName = String(body?.project || '').trim()
            const propUrl = parseItchPropUrl(body?.url)
            const title = String(body?.title || '').trim()
            if (!projectName) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '缺少 project' }))
              return
            }
            if (!propUrl) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: 'url 须为 /itch-props/...' }))
              return
            }
            const row = await importItchPropToProject(root, projectName, propUrl, title)
            res.end(JSON.stringify({ ok: true, ...row }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/cc0-props' && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const q = new URL(req.url || '', 'http://x')
          const projectName = (q.searchParams.get('project') || '').trim()
          let projectCharacters: unknown[] = []
          if (projectName) {
            try {
              const proj = readProject(resolveRoot(root), projectName) as { characters?: unknown[] } | null
              if (proj && Array.isArray(proj.characters)) {
                projectCharacters = proj.characters
              }
            } catch {
              // 读取项目失败时静默降级为公共目录
            }
          }
          const manifest = (readMergedCc0PropsManifest as (appRoot: string, opts?: { projectCharacters?: unknown[] }) => any)(
            root,
            { projectCharacters },
          )
          res.end(
            JSON.stringify({
              ok: true,
              vendorReady: cc0PropsVendorReady(root),
              charactersReady: manifest.charactersReady,
              animalsReady: manifest.animalsReady,
              furnitureReady: manifest.furnitureReady,
              ...manifest,
            }),
          )
          return
        }

        // ---- 角色 3D 模型上传（.glb / .vrm，原始二进制流，上限 50MB）----
        if (url === '/api/upload-model3d') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          try {
            const q = new URL(req.url || '', 'http://x')
            const projectName = (q.searchParams.get('project') || '').trim()
            const rawFilename = (q.searchParams.get('filename') || 'model.glb').trim()
            if (!projectName) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '缺少 project 参数' }))
              return
            }
            const extMatch = rawFilename.toLowerCase().match(/\.(glb|vrm|gltf)$/)
            if (!extMatch) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '仅支持 .glb / .gltf / .vrm 格式的 3D 模型文件' }))
              return
            }
            const ext = extMatch[1]
            const MAX_MODEL3D_BYTES = 50 * 1024 * 1024
            const chunks: Buffer[] = []
            let total = 0
            await new Promise<void>((resolve, reject) => {
              req.on('data', (chunk: Buffer) => {
                total += chunk.length
                if (total > MAX_MODEL3D_BYTES) {
                  reject(Object.assign(new Error('3D 模型文件超过 50MB 上限'), { status: 413 }))
                  req.destroy()
                  return
                }
                chunks.push(chunk)
              })
              req.on('end', () => resolve())
              req.on('error', (err: Error) => reject(err))
            })
            if (total <= 0) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '上传的 3D 模型文件为空' }))
              return
            }
            const bytes = Buffer.concat(chunks, total)
            const saved = saveProjectMedia(root, safeProjectName(projectName), bytes, {
              ext,
              prefix: 'char-3d',
            })
            res.end(JSON.stringify({ ok: true, url: saved.url, ext, size: total }))
          } catch (e: any) {
            res.statusCode = e?.status && e.status >= 400 && e.status < 600 ? e.status : 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        if (url === '/api/cc0-props/import' && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const body = await readJson(req)
            const projectName = String(body?.project || '').trim()
            const propUrl = parseCc0PropUrl(body?.url)
            const title = String(body?.title || '').trim()
            if (!projectName) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '缺少 project' }))
              return
            }
            if (!propUrl) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: 'url 须为 /cc0-props/...' }))
              return
            }
            const row = await importCc0PropToProject(root, projectName, propUrl, title)
            res.end(JSON.stringify({ ok: true, ...row }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 项目数据：SQLite 读写（工作台与画布共用同一真相源；首次启动自动迁移 project.json）----
        if (url === '/api/project') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const q = new URL(req.url || '', 'http://x')
          const name = q.searchParams.get('name') || ''
          try {
            const rootDir = resolveRoot(root)

            if (req.method === 'GET' && !name) {
              res.end(JSON.stringify({ ok: true, root: rootDir, projects: listProjects(rootDir) }))
              return
            }

            // 删除预览：只读，不存在的项目返回 exists:false 而不是报错
            // ?names= 或请求体 {names:[...]} 走批量，一次算完，避免几百个选中项各发一次
            if (req.method === 'GET' && q.searchParams.get('preview') === 'delete') {
              const rawNames = q.searchParams.get('names')
              if (rawNames) {
                const list = rawNames.split(',').map((s) => s.trim()).filter(Boolean)
                res.end(JSON.stringify(previewProjectDeletes(rootDir, list)))
                return
              }
              const preview = previewProjectDelete(rootDir, name)
              res.end(JSON.stringify(preview))
              return
            }

            // 批量预览（POST + preview）：名字可能上百个，用请求体承载
            if (req.method === 'POST' && q.searchParams.get('preview') === 'delete') {
              const body = await readJson(req)
              const list = Array.isArray(body?.names) ? body.names : []
              if (!list.length) {
                res.statusCode = 400
                res.end(JSON.stringify({ ok: false, message: '缺少项目名' }))
                return
              }
              res.end(JSON.stringify(previewProjectDeletes(rootDir, list)))
              return
            }

            // 删除项目：?name= 单个，?names=a,b,c 或请求体 {names:[...]} 批量。
            // 批量不设数量上限，所以客户端优先用请求体——几百个项目名放查询串会顶到 URL 长度限制。
            if (req.method === 'DELETE') {
              const raw = q.searchParams.get('names')
              const body = raw ? null : await readJson(req).catch(() => ({}))
              const fromBody = Array.isArray(body?.names) ? body.names : []
              const names = raw
                ? raw.split(',').map((s) => s.trim()).filter(Boolean)
                : fromBody.length
                  ? fromBody
                  : name
                    ? [name]
                    : []
              if (!names.length) {
                res.statusCode = 400
                res.end(JSON.stringify({ ok: false, message: '缺少项目名' }))
                return
              }
              if (raw || fromBody.length) {
                const result = deleteProjects(rootDir, names, { appRoot: root })
                res.end(JSON.stringify(result))
                return
              }
              const one = deleteProjects(rootDir, names, { appRoot: root })
              const first = one.results[0]
              if (!first.ok && first.code === 'active_jobs') res.statusCode = 409
              else if (!first.ok && first.code === 'not_found') res.statusCode = 404
              else if (!first.ok) res.statusCode = 500
              res.end(JSON.stringify({ ...first, sharedFilesKept: true }))
              return
            }

            if (req.method === 'GET') {
              const cur = readProject(rootDir, name)
              // 旧 /generated 引用幂等迁移：复制进项目目录并改写；缺失项只标记不猜
              const migrated = migrateProjectMedia(root, name, cur)
              let project = cur
              let copied = 0
              if (migrated.changed) {
                try {
                  writeProject(rootDir, name, {
                    characters: migrated.characters,
                    designs: migrated.designs,
                  })
                  project = { ...cur, characters: migrated.characters, designs: migrated.designs }
                  copied = migrated.migrated
                } catch {
                  /* 迁移失败不阻塞项目读取；下次打开再试 */
                }
              }
              res.end(
                JSON.stringify({
                  ok: true,
                  project: { ...project, media: { migrated: copied, missing: migrated.missing } },
                }),
              )
              return
            }

            // 新建项目：?create=1
            if (req.method === 'POST' && q.searchParams.get('create')) {
              const body = await readJson(req).catch(() => ({}))
              const made = createProject(rootDir, name, body || {})
              res.end(JSON.stringify({ ok: true, name: made.name, created: true }))
              return
            }

            const body = await readJson(req)

            // POST = 局部合并（镜头按 id 合并、角色整体替换），保留未传的字段
            if (req.method === 'POST') {
              const cur = readProject(rootDir, name)
              const patch: Record<string, unknown> = {}
              // 显式删除：必须是字符串数组；先 merge 再删，同一 id 两处出现时以删除为准
              const deleteIds = body.deleteShotIds
              if (deleteIds !== undefined && !Array.isArray(deleteIds)) {
                throw new Error('deleteShotIds 必须是字符串数组')
              }
              if (Array.isArray(body.shots)) {
                // 写回模式：partial（缺省）= 只改提交的镜，其余不标孤儿；full = 声明为全集。
                // 非法值由 normalizeShotsMode 抛出，外层 catch 统一回 400
                const shotsMode = normalizeShotsMode(body.shotsMode)
                patch.shots = mergeShots(cur.shots, body.shots, shotsMode)
              }
              if (Array.isArray(deleteIds) && deleteIds.length) {
                const ids = deleteIds.map((x: unknown) => String(x))
                if (ids.some((x: string) => !x)) throw new Error('deleteShotIds 不能含空值')
                const base = Array.isArray(patch.shots) ? (patch.shots as any[]) : cur.shots
                const after = deleteShots(base, ids)
                // 删除不可撤销：先把真正会被删掉的镜头写进快照，写不进去就不删。
                // 用 after.removed 反查实际命中的镜头——传进来但不存在的 id 不该进快照。
                const doomed = (base as any[]).filter((s) => s?.id && ids.includes(String(s.id)))
                if (doomed.length) {
                  try {
                    writeShotsSnapshot(rootDir, name, doomed)
                  } catch (e) {
                    throw new Error(`镜头快照写入失败，已取消删除：${(e as Error)?.message || String(e)}`)
                  }
                }
                const pruned = pruneDanglingTransitions(after.shots)
                patch.shots = pruned.shots
                ;(patch as Record<string, unknown>).__removedShots = after.removed
              } else if (Array.isArray(body.shots)) {
                // 没删镜头也要兜底清一次悬空转场
                const pruned = pruneDanglingTransitions(patch.shots as any[])
                if (pruned.cleared) patch.shots = pruned.shots
              }
              // 角色 / 场景道具设定 / 集 / 素材整体替换（都是人改的结果，不是 LLM 增量）
              for (const k of ['characters', 'designs', 'lexiconWhitebox', 'material3dScenes', 'sceneLayouts', 'episodes', 'assets']) {
                if (body[k] === undefined) continue
                if (!Array.isArray(body[k])) throw new Error(`${k} 必须是数组`)
                patch[k] = body[k]
              }
              // 画布几何：逐行增改与按 key 删除。校验在 writeProject 里做，
              // 非法 key / 非有限坐标会抛错并被外层 catch 转成 400。
              for (const k of ['canvas', 'canvasDelete']) {
                if (body[k] === undefined) continue
                if (!Array.isArray(body[k])) throw new Error(`${k} 必须是数组`)
                patch[k] = body[k]
              }
              for (const k of ['source', 'logline', 'style', 'aspect']) {
                if (body[k] === undefined) continue
                if (typeof body[k] !== 'string') throw new Error(`${k} 必须是字符串`)
                patch[k] = body[k]
              }
              if (body.imageShotsToAssetCards !== undefined) {
                patch.imageShotsToAssetCards = Boolean(body.imageShotsToAssetCards)
              }
              // 项目标题：库里的 title 列由 data.name 写入（见 writeProject 的列映射），
              // 这里显式接住 body.title，避免调用方得知道这个历史映射。
              if (body.title !== undefined) {
                if (typeof body.title !== 'string' || !body.title.trim()) {
                  throw new Error('title 必须是非空字符串')
                }
                patch.name = body.title.trim()
              }
              if (Object.keys(patch).length === 0) {
                throw new Error('POST 需要 shots / characters / designs / sceneLayouts / episodes / source 等字段之一')
              }
              // 集内镜号唯一：重复会让 E{集}-{镜号} 的 id 碰撞
              if (Array.isArray(patch.shots)) {
                const dups = findDuplicateShotNos(patch.shots as any[])
                if (dups.length) {
                  const first = dups[0]
                  throw new Error(
                    `第 ${first.episode} 集镜号「${first.no}」重复（共 ${dups.length} 处）；镜头 id 由集号+镜号生成，重复会互相覆盖`,
                  )
                }
              }
              const removedShots = Number((patch as Record<string, unknown>).__removedShots) || 0
              delete (patch as Record<string, unknown>).__removedShots
              const saved = writeProject(rootDir, name, patch)
              res.end(
                JSON.stringify({
                  ok: true,
                  shots: saved.shots ?? [],
                  characters: saved.characters ?? [],
                  revision: Number(saved.revision) || 0,
                  ...(removedShots ? { removedShots } : {}),
                  savedAt: saved.updated_at,
                }),
              )
              return
            }

            if (req.method === 'PUT') {
              const saved = writeProject(rootDir, name, body.project || body)
              res.end(
                JSON.stringify({
                  ok: true,
                  savedAt: saved.updated_at,
                  shots: saved.shots?.length ?? 0,
                  revision: Number(saved.revision) || 0,
                }),
              )
              return
            }

            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 GET / POST / PUT / DELETE' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 分镜白模动作预演（P0 单镜 0 积分彩排/重渲 + P1 整集 Animatic）----
        if (url.startsWith('/api/projects/')) {
          const previsMatch = url.match(/^\/api\/projects\/([^/]+)\/shots\/([^/]+)\/whitebox-previs(\/rerender)?$/)
          const animaticMatch = url.match(/^\/api\/projects\/([^/]+)\/episodes\/([^/]+)\/whitebox-animatic$/)
          if (previsMatch || animaticMatch) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            if (req.method !== 'POST') {
              res.statusCode = 405
              res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
              return
            }
            const completePrevisText = async (opts: {
              system?: string
              prompt: string
              json?: boolean
              maxTokens?: number
              temperature?: number
              modelKey?: string
            }): Promise<string> => {
              const requestedKey = typeof opts.modelKey === 'string' ? opts.modelKey.trim() : ''
              let picked = pickModel('text', requestedKey || undefined)
              if ((!picked.entry || !picked.provider) && requestedKey) {
                picked = pickModel('text')
              }
              const entry = picked.entry
              const provider = picked.provider
              if (!entry || !provider) throw new Error('未配置可用文本模型')
              if (provider.kind === 'elevenlabs') throw new Error('文本渠道不支持对话补全')
              const key = providerKey(provider)
              if (!key) throw new Error('文本模型缺少 API Key')
              const previsProject = previsMatch
                ? decodeURIComponent(previsMatch[1])
                : animaticMatch
                  ? decodeURIComponent(animaticMatch[1])
                  : ''
              let previsBill: ReturnType<typeof guardApimartText> | null = guardApimartText({
                provider,
                providerKind: provider.kind || '*',
                req,
                model: entry.model,
                body: {
                  prompt: `${opts.system || ''}\n${opts.prompt || ''}`,
                  maxTokens: opts.maxTokens || 1200,
                  projectId: previsProject,
                },
              })
              if (previsBill?.error) {
                throw Object.assign(new Error(previsBill.error.message || '计费守卫拦截'), {
                  statusCode: previsBill.error.status || 402,
                  kind: previsBill.error.kind,
                  code: previsBill.error.code,
                })
              }
              const base = providerBaseUrl(provider)
              const deepThink = deepSeekThinking(entry, provider, entry.model, Boolean(opts.json))
              const doFetch = provider.kind === 'apimart' ? getApimartFetch() : fetch
              const messages: { role: string; content: string }[] = []
              if (opts.system) messages.push({ role: 'system', content: opts.system })
              messages.push({ role: 'user', content: opts.prompt })
              try {
                const r = await doFetch(`${base}/chat/completions`, {
                  method: 'POST',
                  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    model: entry.model,
                    messages,
                    max_tokens: opts.maxTokens || 1200,
                    temperature: opts.temperature ?? 0.25,
                    ...(provider.kind !== 'apimart' && deepThink ? { thinking: { type: deepThink } } : {}),
                  }),
                })
                const raw = await r.text()
                if (!r.ok) {
                  if (previsBill) {
                    releaseApimartHold(previsBill, 'whitebox_previs_upstream_error')
                    previsBill = null
                  }
                  if (provider.kind === 'apimart' && r.status === 402) {
                    const up = upstreamApimartBillingMessage(new Error(raw.slice(0, 200)))
                    throw Object.assign(new Error(up.message), { statusCode: 402, kind: up.kind, code: up.code })
                  }
                  throw new Error(`${provider.label || provider.kind} ${r.status}: ${raw.slice(0, 200)}`)
                }
                const parsed = parseChatBody(raw, r.headers.get('content-type') || '')
                const txt = String(parsed?.choices?.[0]?.message?.content ?? parsed?.reply ?? '')
                if (!txt.trim()) {
                  if (previsBill) {
                    releaseApimartHold(previsBill, 'whitebox_previs_empty')
                    previsBill = null
                  }
                  throw new Error('文本模型未返回有效内容')
                }
                if (previsBill) {
                  finalizeApimartText(previsBill, (parsed as any)?.usage, {
                    response: parsed,
                    headers: r.headers,
                    outputText: txt,
                  })
                  previsBill = null
                }
                return txt
              } catch (previsErr) {
                if (previsBill) {
                  releaseApimartHold(previsBill, 'whitebox_previs_exception')
                  previsBill = null
                }
                throw previsErr
              }
            }
            try {
              const body = await readJson(req).catch(() => ({}))
              if (previsMatch) {
                const projectName = decodeURIComponent(previsMatch[1])
                const shotId = decodeURIComponent(previsMatch[2])
                const isRerender = Boolean(previsMatch[3])
                const result = isRerender
                  ? await handleRerenderShotWhiteboxPrevis({
                      appRoot: root,
                      projectName,
                      shotId,
                      body,
                    })
                  : await handleGenerateShotWhiteboxPrevis({
                      appRoot: root,
                      projectName,
                      shotId,
                      body,
                      completeText: body?.skipLlm ? undefined : completePrevisText,
                    })
                res.end(JSON.stringify(result))
                return
              }
              if (animaticMatch) {
                const projectName = decodeURIComponent(animaticMatch[1])
                const epId = decodeURIComponent(animaticMatch[2])
                const result = await handleBuildEpisodeWhiteboxAnimatic({
                  appRoot: root,
                  projectName,
                  epId,
                  body,
                  completeText: body?.skipLlm ? undefined : completePrevisText,
                })
                res.end(JSON.stringify(result))
                return
              }
            } catch (e: any) {
              res.statusCode = Number(e?.statusCode) || 400
              res.end(
                JSON.stringify({
                  ok: false,
                  ...(e?.kind ? { kind: e.kind } : {}),
                  ...(e?.code ? { code: e.code } : {}),
                  message: e?.message || String(e),
                }),
              )
              return
            }
          }
        }

        // ---- 视觉理解：只接受声明 vision 能力的模型与参考板 dataURL ----
        if (url === '/api/vision') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          try {
            const body = await readJson(req)
            const prompt = String(body.prompt || '').trim()
            let image = String(body.image || '').trim()
            if (!prompt) throw new Error('prompt 不能为空')
            const m = image.match(/^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/)
            if (!m) throw new Error('参考板必须是 png/jpeg/webp 的 dataURL')
            if (Buffer.byteLength(m[2], 'base64') > 4 * 1024 * 1024) throw new Error('参考板超过 4MB')
            const reqModelKey = String(body.modelKey || '').trim()
            const reqModel = String(body.model || '').trim()
            const picked = reqModelKey
              ? pickVisionModel(reqModelKey)
              : reqModel
                ? pickVisionModelByUpstreamName(reqModel)
                : pickVisionModel('')
            if (picked.error || !picked.entry) {
              res.statusCode = 400
              res.end(JSON.stringify({
                ok: false,
                kind: picked.error || 'no-vision-model',
                message: picked.error === 'model-key-not-found'
                  ? `模型表里找不到视觉模型「${reqModelKey || reqModel}」`
                  : '设置页还没有可用的视觉模型，3D 将回退为文本生成',
              }))
              return
            }
            const entry = picked.entry
            const provider = picked.provider
            if (!provider || !['ark', 'ark-plan', 'apimart', 'openai'].includes(provider.kind)) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, kind: 'unsupported-vision-provider', message: '视觉模型只支持方舟 / APIMart / OpenAI 兼容渠道' }))
              return
            }
            const key = providerKey(provider)
            if (!key) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, kind: 'no-key', message: `渠道「${provider.label || provider.kind}」没有 API Key` }))
              return
            }
            let apimartVisionBill: ReturnType<typeof guardApimartVision> | null = guardApimartVision({
              provider,
              providerKind: provider.kind || '*',
              req,
              model: entry.model,
              body: {
                prompt,
                image,
                maxTokens: Number(body.maxTokens) || 1800,
                projectId: body.projectId || body.project || '',
              },
            })
            if (apimartVisionBill?.error) {
              res.statusCode = apimartVisionBill.error.status || 402
              res.end(JSON.stringify({ ok: false, ...apimartVisionBill.error }))
              return
            }
            const base = providerBaseUrl(provider)
            const messages: { role: string; content: unknown }[] = []
            if (body.system) messages.push({ role: 'system', content: String(body.system) })
            messages.push({
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: image } },
              ],
            })
            const deepThink = deepSeekThinking(entry, provider, entry.model, Boolean(body.json))
            const doFetch = provider.kind === 'apimart' ? getApimartFetch() : fetch
            try {
              const r = await doFetch(`${base}/chat/completions`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  model: entry.model,
                  messages,
                  max_tokens: Number(body.maxTokens) || 1800,
                  temperature: 0.2,
                  ...(deepThink ? { thinking: { type: deepThink } } : {}),
                }),
              })
              const raw = await r.text()
              if (!r.ok) {
                if (provider.kind === 'apimart' && r.status === 402) {
                  if (apimartVisionBill) {
                    releaseApimartHold(apimartVisionBill, 'vision_upstream_402')
                    apimartVisionBill = null
                  }
                  const up = upstreamApimartBillingMessage(new Error(raw.slice(0, 200)))
                  res.statusCode = 402
                  res.end(JSON.stringify({ ok: false, ...up }))
                  return
                }
                throw new Error(`${provider.label || provider.kind} ${r.status}: ${raw.slice(0, 300)}`)
              }
              const j = parseChatBody(raw, r.headers.get('content-type') || '')
              const text = String(j?.choices?.[0]?.message?.content ?? j?.reply ?? '')
              if (!text.trim()) throw new Error('视觉模型没有返回内容')
              if (apimartVisionBill) {
                try {
                  finalizeApimartVision(apimartVisionBill, (j as any)?.usage, {
                    response: j,
                    headers: r.headers,
                    outputText: text,
                  })
                  apimartVisionBill = null
                } catch (billErr: any) {
                  apimartVisionBill = null
                  res.statusCode = 402
                  res.end(JSON.stringify({ ok: false, kind: 'billing', message: billErr?.message || String(billErr) }))
                  return
                }
              }
              res.end(JSON.stringify({
                ok: true,
                text,
                ...(body.json ? { json: extractJson(text) } : {}),
                model: entry.model,
                modelKey: entry.key,
                modelLabel: entry.label,
                provider: provider.label || provider.kind,
              }))
            } catch (visionErr) {
              if (apimartVisionBill) {
                releaseApimartHold(apimartVisionBill, 'vision_failed')
                apimartVisionBill = null
              }
              throw visionErr
            }
          } catch (e: any) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 视频理解：只接受公网可访问 URL；本地视频由前端回退关键帧 ----
        if (url === '/api/video-vision') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          try {
            const body = await readJson(req)
            const prompt = String(body.prompt || '').trim()
            const video = String(body.video || '').trim()
            if (!prompt) throw new Error('prompt 不能为空')
            if (!/^https?:\/\//i.test(video)) {
              res.statusCode = 400
              res.end(JSON.stringify({
                ok: false,
                kind: 'unsupported-video-input',
                message: '当前视频理解渠道不支持本地视频；请使用关键帧回退',
              }))
              return
            }
            const reqModelKey = String(body.modelKey || '').trim()
            const reqModel = String(body.model || '').trim()
            const picked = reqModelKey
              ? pickVideoVisionModel(reqModelKey)
              : reqModel
                ? pickVideoVisionModelByUpstreamName(reqModel)
                : pickVideoVisionModel('')
            if (picked.error || !picked.entry) {
              res.statusCode = 400
              res.end(JSON.stringify({
                ok: false,
                kind: picked.error || 'no-video-vision-model',
                message: picked.error === 'model-key-not-found'
                  ? `模型表里找不到视频理解模型「${reqModelKey || reqModel}」`
                  : '设置页还没有可用的视频理解模型，已回退关键帧',
              }))
              return
            }
            const entry = picked.entry
            const provider = picked.provider
            if (!provider || !['ark', 'ark-plan', 'apimart', 'openai'].includes(provider.kind)) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, kind: 'unsupported-video-provider', message: '视频理解只支持方舟 / APIMart / OpenAI 兼容渠道' }))
              return
            }
            const key = providerKey(provider)
            if (!key) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, kind: 'no-key', message: `渠道「${provider.label || provider.kind}」没有 API Key` }))
              return
            }
            let apimartVideoVisionBill: ReturnType<typeof guardApimartVision> | null = guardApimartVision({
              provider,
              providerKind: provider.kind || '*',
              req,
              model: entry.model,
              body: {
                prompt,
                video,
                maxTokens: Number(body.maxTokens) || 1800,
                projectId: body.projectId || body.project || '',
              },
            })
            if (apimartVideoVisionBill?.error) {
              res.statusCode = apimartVideoVisionBill.error.status || 402
              res.end(JSON.stringify({ ok: false, ...apimartVideoVisionBill.error }))
              return
            }
            const base = providerBaseUrl(provider)
            const messages: { role: string; content: unknown }[] = []
            if (body.system) messages.push({ role: 'system', content: String(body.system) })
            messages.push({
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'video_url', video_url: { url: video } },
              ],
            })
            const deepThink = deepSeekThinking(entry, provider, entry.model, Boolean(body.json))
            const doFetch = provider.kind === 'apimart' ? getApimartFetch() : fetch
            try {
              const r = await doFetch(`${base}/chat/completions`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  model: entry.model,
                  messages,
                  max_tokens: Number(body.maxTokens) || 1800,
                  temperature: 0.2,
                  ...(deepThink ? { thinking: { type: deepThink } } : {}),
                }),
              })
              const raw = await r.text()
              if (!r.ok) {
                if (provider.kind === 'apimart' && r.status === 402) {
                  if (apimartVideoVisionBill) {
                    releaseApimartHold(apimartVideoVisionBill, 'video_vision_upstream_402')
                    apimartVideoVisionBill = null
                  }
                  const up = upstreamApimartBillingMessage(new Error(raw.slice(0, 200)))
                  res.statusCode = 402
                  res.end(JSON.stringify({ ok: false, ...up }))
                  return
                }
                throw new Error(`${provider.label || provider.kind} ${r.status}: ${raw.slice(0, 300)}`)
              }
              const j = parseChatBody(raw, r.headers.get('content-type') || '')
              const text = String(j?.choices?.[0]?.message?.content ?? j?.reply ?? '')
              if (!text.trim()) throw new Error('视频理解模型没有返回内容')
              if (apimartVideoVisionBill) {
                try {
                  finalizeApimartVision(apimartVideoVisionBill, (j as any)?.usage, {
                    response: j,
                    headers: r.headers,
                    outputText: text,
                  })
                  apimartVideoVisionBill = null
                } catch (billErr: any) {
                  apimartVideoVisionBill = null
                  res.statusCode = 402
                  res.end(JSON.stringify({ ok: false, kind: 'billing', message: billErr?.message || String(billErr) }))
                  return
                }
              }
              res.end(JSON.stringify({
                ok: true,
                text,
                ...(body.json ? { json: extractJson(text) } : {}),
                model: entry.model,
                modelKey: entry.key,
                modelLabel: entry.label,
                provider: provider.label || provider.kind,
              }))
            } catch (videoVisionErr) {
              if (apimartVideoVisionBill) {
                releaseApimartHold(apimartVideoVisionBill, 'video_vision_failed')
                apimartVideoVisionBill = null
              }
              throw videoVisionErr
            }
          } catch (e: any) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 文本 LLM：拆镜 / 提示词共用这一个原语 ----
        if (url === '/api/text') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          let textProvider: { id?: string; label?: string; kind?: string; baseUrl?: string } | undefined
          let textBase = ''
          let apimartBillingCtx: ReturnType<typeof guardApimartText> | null = null
          try {
            const body = await readJson(req)
            const system = String(body.system || '')
            const prompt = String(body.prompt || '')
            const wantJson = Boolean(body.json)
            const chatMessages = normalizeChatMessages(body.messages)
            const tools = normalizeToolSchemas(body.tools)
            const toolMode = tools.length > 0
            if (!chatMessages.length && !prompt.trim()) throw new Error('prompt 不能为空')
            if (Array.isArray(body.tools) && body.tools.length && !toolMode) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, kind: 'tools-invalid', message: 'tools 不是合法的 function 定义' }))
              return
            }

            // 选模型：modelKey（设置页里的模型表键，text/textPro 都算）> model（键或上游模型名）> 档位 lite/pro
            const modelKey = String(body.modelKey || '').trim()
            const rawModel = String(body.model || '').trim()
            const picked = pickTextModelByRequest(modelKey, rawModel, body.tier)
            if (picked.error || !picked.entry) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  kind: picked.error || 'no-text-model',
                  message:
                    picked.error === 'model-key-not-found'
                      ? `模型表里找不到可用的文本模型「${modelKey || rawModel}」，请到设置页检查环节模型或重新选择`
                      : '设置页还没有可用的文本模型，先添加一条 text / textPro 模型',
                }),
              )
              return
            }
            const entry = picked.entry
            const provider = picked.provider
            const model = entry.model
            const kind: ProviderKind = provider?.kind || 'ark'
            const key = providerKey(provider)
            if (!key) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  message: missingKeyMessage(provider),
                  kind: 'no-key',
                }),
              )
              return
            }
            if (kind === 'elevenlabs') {
              throw new Error('ElevenLabs 渠道不支持文本生成，请换文本模型')
            }
            apimartBillingCtx = guardApimartText({ provider, providerKind: kind || '*', req, model, body })
            if (apimartBillingCtx?.error) {
              res.statusCode = apimartBillingCtx.error.status || 402
              res.end(JSON.stringify({ ok: false, ...apimartBillingCtx.error }))
              return
            }
            if (toolMode && kind === 'apimart') {
              assertChatToolsObjectParameters(tools, { providerId: provider?.id, providerKind: kind })
            }
            const base = providerBaseUrl(provider)
            textProvider = provider
            textBase = base

            const messages = convertChatMessages(
              chatMessages.length
                ? chatMessages
                : [
                    ...(system ? [{ role: 'system', content: system }] : []),
                    { role: 'user', content: prompt },
                  ],
              { providerKind: kind, vision: modelHasCap(entry, 'vision') },
            )

            const isMiniMaxM3 = kind === 'minimax' && /^MiniMax-M3$/i.test(model)
            const deepThink = deepSeekThinking(entry, provider, model, wantJson)
            // 工具调用模式优先关 thinking：M3/豆包/DeepSeek Flash 的 reasoning 会吃掉参数输出预算。
            const toolThinking =
              toolMode && toolThinkingMode(provider?.id, model) === 'disable' ? 'disabled' : undefined
            const thinkingMode =
              toolThinking ||
              deepThink ||
              (isMiniMaxM3 && !toolMode ? (wantJson ? 'disabled' : 'adaptive') : undefined)
            const apimartResponses = kind === 'apimart' && toolMode && apimartUsesResponsesForTools(model)
            const endpoint = apimartResponses ? `${base}/responses` : `${base}/chat/completions`
            const maxTokens = Number(body.maxTokens) > 0 ? Number(body.maxTokens) : undefined
            const temperature = body.temperature ?? 0.7
            const toolChoice =
              typeof body.toolChoice === 'string' || (body.toolChoice && typeof body.toolChoice === 'object')
                ? body.toolChoice
                : 'auto'
            const providerBody = apimartResponses
              ? buildApimartResponsesBody({ model, messages, tools, maxTokens, toolChoice })
              : {
                  model,
                  messages,
                  // 调用方没指定就不带 max_tokens，由渠道自己的默认上限决定。
                  ...(maxTokens ? { max_tokens: maxTokens } : {}),
                  temperature,
                  ...(tools.length ? { tools, tool_choice: toolChoice } : {}),
                  ...(kind !== 'apimart' && thinkingMode ? { thinking: { type: thinkingMode } } : {}),
                }
            if (toolMode) {
              console.log(
                '[text] tool-mode',
                JSON.stringify({
                  provider: provider?.id,
                  model,
                  route: apimartResponses ? 'responses' : 'chat/completions',
                  thinking: thinkingMode || 'omit',
                  tools: tools.length,
                  messages: messages.length,
                }),
              )
            }

            const proxyMeta = {
              model,
              modelKey: entry.key,
              modelLabel: entry.label,
              provider: provider?.label || kind,
            }
            if (isMockTextProvider(provider, entry)) {
              if (apimartBillingCtx) {
                releaseApimartHold(apimartBillingCtx, 'mock_text_provider')
                apimartBillingCtx = null
              }
              const text = mockAssistantReply({ messages, prompt, toolMode })
              if (body.stream) {
                res.writeHead(200, {
                  'Content-Type': 'text/event-stream; charset=utf-8',
                  'Cache-Control': 'no-cache, no-transform',
                  Connection: 'keep-alive',
                  'X-Accel-Buffering': 'no',
                })
                res.flushHeaders?.()
                res.write(`data: ${JSON.stringify({ type: 'meta', ...proxyMeta })}\n\n`)
                res.write(
                  `data: ${JSON.stringify({ type: 'done', text, toolCalls: [], finishReason: 'stop', ...proxyMeta })}\n\n`,
                )
                res.end()
                return
              }
              let parsedJson: unknown
              if (wantJson && text.trim()) {
                try {
                  parsedJson = extractJson(text)
                } catch {
                  parsedJson = undefined
                }
              }
              res.end(
                JSON.stringify({
                  ok: true,
                  text,
                  toolCalls: [],
                  finishReason: 'stop',
                  ...(wantJson ? { json: parsedJson } : {}),
                  ...proxyMeta,
                }),
              )
              return
            }

            // ---- 流式：只发进度与最终结果；JSON 模式不把原始片段发给客户端
            if (body.stream) {
              res.writeHead(200, {
                'Content-Type': 'text/event-stream; charset=utf-8',
                'Cache-Control': 'no-cache, no-transform',
                Connection: 'keep-alive',
                'X-Accel-Buffering': 'no',
              })
              res.flushHeaders?.()
              const upstreamCtrl = new AbortController()
              let closed = false
              res.on('close', () => {
                closed = true
                upstreamCtrl.abort()
              })
              const send = (payload: Record<string, unknown>) => {
                if (closed || res.writableEnded) return
                res.write(`data: ${JSON.stringify(payload)}\n\n`)
              }
              const streamMeta = {
                model,
                modelKey: entry.key,
                modelLabel: entry.label,
                provider: provider?.label || kind,
              }
              send({ type: 'meta', ...streamMeta })
              let streamParser: ChatStreamParser | null = null
              try {
                const streamPayload = apimartResponses
                  ? providerBody
                  : { ...providerBody, stream: true, stream_options: { include_usage: true } }
                let upstream = await fetch(endpoint, {
                  method: 'POST',
                  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
                  body: JSON.stringify(streamPayload),
                  signal: upstreamCtrl.signal,
                })
                if (!apimartResponses && upstream.status === 400) {
                  const errPreview = await upstream.clone().text().catch(() => '')
                  if (/stream_options|include_usage/i.test(errPreview)) {
                    upstream = await fetch(endpoint, {
                      method: 'POST',
                      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
                      body: JSON.stringify({ ...providerBody, stream: true }),
                      signal: upstreamCtrl.signal,
                    })
                  }
                }
                if (!upstream.ok) {
                  const raw = await upstream.text()
                  if (apimartBillingCtx) {
                    releaseApimartHold(apimartBillingCtx, 'text_stream_upstream_error')
                    apimartBillingCtx = null
                  }
                  if (kind === 'apimart' && upstream.status === 402) {
                    const up = upstreamApimartBillingMessage(new Error(raw.slice(0, 200)))
                    send({ type: 'error', ...up })
                    res.end()
                    return
                  }
                  // 上下文超限：单独给 kind，前端据此给可操作出路，而不是裸露渠道报文
                  const overflow =
                    [400, 413, 422].includes(upstream.status) && isContextOverflowText(raw)
                  send(
                    overflow
                      ? { type: 'error', kind: 'context-overflow', message: CONTEXT_OVERFLOW_HINT }
                      : {
                          type: 'error',
                          message: `${provider?.label || kind} ${upstream.status}: ${raw.slice(0, 300)}`.slice(0, 600),
                        },
                  )
                  res.end()
                  return
                }
                const contentType = String(upstream.headers.get('content-type') || '')
                if (apimartResponses || !upstream.body || !contentType.includes('text/event-stream')) {
                  // APIMart Responses 或渠道忽略 stream：按整段 JSON 回退，客户端仍能完成本轮。
                  const raw = await upstream.text()
                  const j = apimartResponses ? parseApimartResponsesRaw(raw) : parseChatBody(raw, contentType)
                  const message = j?.choices?.[0]?.message
                  const toolCalls = normalizeToolCalls(message?.tool_calls, `call_${Date.now().toString(36)}`)
                  const text = String(message?.content ?? j?.reply ?? '')
                  if (!text.trim() && !toolCalls.length) {
                    if (apimartBillingCtx) {
                      releaseApimartHold(apimartBillingCtx, 'text_stream_empty_fallback')
                      apimartBillingCtx = null
                    }
                    send({ type: 'error', message: '模型没有返回内容' })
                    res.end()
                    return
                  }
                  let jsonValue: unknown
                  if (wantJson && text.trim()) {
                    try {
                      jsonValue = extractJson(text)
                    } catch {
                      jsonValue = undefined
                    }
                  }
                  send({
                    type: 'done',
                    text,
                    toolCalls,
                    ...(wantJson ? { json: jsonValue } : {}),
                    ...streamMeta,
                    ...(j?.choices?.[0]?.finish_reason ? { finishReason: j.choices[0].finish_reason } : {}),
                    ...(j?.usage ? { usage: j.usage } : {}),
                  })
                  try {
                    if (apimartBillingCtx) {
                      finalizeApimartText(apimartBillingCtx, j?.usage, {
                        response: j,
                        headers: upstream.headers,
                        outputText: text,
                        toolCalls,
                      })
                      apimartBillingCtx = null
                    }
                  } catch (billErr: any) {
                    apimartBillingCtx = null
                    if (!closed) send({ type: 'error', message: billErr?.message || String(billErr) })
                  }
                  res.end()
                  return
                }
                const parser = new ChatStreamParser()
                streamParser = parser
                const reader = upstream.body.getReader()
                const decoder = new TextDecoder()
                let lastChars = 0
                let lastAt = Date.now()
                for (;;) {
                  const { done, value } = await reader.read()
                  if (done) break
                  const out = parser.push(decoder.decode(value, { stream: true }))
                  // 正文增量直接转发：deltas 已经过 <think> 过滤，是可直接展示的文本。
                  // 按网络块合并成一条，避免每个 token 一个 SSE 事件。
                  // JSON 模式不发片段，避免客户端把半个 JSON 当正文。
                  if (!wantJson) {
                    const textDelta = (out.deltas || []).join('')
                    if (textDelta) send({ type: 'text_delta', delta: textDelta })
                  }
                  for (const delta of out.toolDeltas || []) {
                    send({
                      type: 'tool_call_delta',
                      index: delta.index,
                      id: delta.id,
                      name: delta.name,
                      delta: delta.delta,
                    })
                  }
                  if (out.done) break
                  const now = Date.now()
                  if (out.chars > lastChars && (out.chars - lastChars >= 32 || now - lastAt >= 150)) {
                    lastChars = out.chars
                    lastAt = now
                    send({ type: 'progress', chars: out.chars })
                  }
                }
                const tail = decoder.decode()
                if (tail) {
                  const out = parser.push(tail)
                  if (!wantJson) {
                    const textDelta = (out.deltas || []).join('')
                    if (textDelta) send({ type: 'text_delta', delta: textDelta })
                  }
                  for (const delta of out.toolDeltas || []) {
                    send({
                      type: 'tool_call_delta',
                      index: delta.index,
                      id: delta.id,
                      name: delta.name,
                      delta: delta.delta,
                    })
                  }
                }
                // 放出被 think 标签检测扣住的尾巴；未闭合的 think 块会被丢弃。
                parser.flush()
                const text = parser.text.trim()
                const toolCalls = parser.finalToolCalls()
                if (parser.error) {
                  if (apimartBillingCtx) {
                    releaseApimartHold(apimartBillingCtx, 'text_stream_parser_error')
                    apimartBillingCtx = null
                  }
                  send({ type: 'error', message: parser.error.slice(0, 600) })
                  res.end()
                  return
                }
                if (!text && !toolCalls.length) {
                  if (apimartBillingCtx) {
                    releaseApimartHold(apimartBillingCtx, 'text_stream_empty')
                    apimartBillingCtx = null
                  }
                  send({
                    type: 'error',
                    message: `模型没有返回内容（finish=${parser.finishReason || '?'}）`,
                  })
                  res.end()
                  return
                }
                let jsonValue: unknown
                if (wantJson && text) {
                  try {
                    jsonValue = extractJson(text)
                  } catch {
                    jsonValue = undefined
                  }
                }
                send({
                  type: 'done',
                  text,
                  toolCalls,
                  ...(wantJson ? { json: jsonValue } : {}),
                  ...streamMeta,
                  ...(parser.finishReason ? { finishReason: parser.finishReason } : {}),
                  ...(parser.usage ? { usage: parser.usage } : {}),
                })
                try {
                  if (apimartBillingCtx) {
                    finalizeApimartText(apimartBillingCtx, parser.usage, {
                      costMeta: parser.costMeta,
                      headers: upstream.headers,
                      outputText: text,
                      toolCalls,
                      reasoningChars: parser.reasoningChars || 0,
                    })
                    apimartBillingCtx = null
                  }
                } catch (billErr: any) {
                  apimartBillingCtx = null
                  if (!closed) send({ type: 'error', message: billErr?.message || String(billErr) })
                }
                res.end()
              } catch (e: any) {
                if (apimartBillingCtx) {
                  const partialText = streamParser?.text || ''
                  const partialTools = streamParser ? streamParser.finalToolCalls() : []
                  const partialReasoning = streamParser?.reasoningChars || 0
                  if (closed && (partialText.length > 0 || partialTools.length > 0 || partialReasoning > 0)) {
                    // 客户端流式断连但上游已产出内容：按已产出字符结算，堵住断连全额退款白嫖
                    try {
                      finalizeApimartText(apimartBillingCtx, streamParser?.usage, {
                        costMeta: streamParser?.costMeta,
                        outputText: partialText,
                        toolCalls: partialTools,
                        reasoningChars: partialReasoning,
                      })
                    } catch {
                      /* 结算异常不掩盖断连 */
                    }
                  } else {
                    releaseApimartHold(apimartBillingCtx, 'text_stream_exception')
                  }
                  apimartBillingCtx = null
                }
                if (!closed) {
                  const overflow = isContextOverflowText(e?.message)
                  send(
                    overflow
                      ? { type: 'error', kind: 'context-overflow', message: CONTEXT_OVERFLOW_HINT }
                      : { type: 'error', message: explainTextFetchError(e, textProvider, textBase) },
                  )
                  res.end()
                }
              }
              return
            }

            const r = await fetch(endpoint, {
              method: 'POST',
              headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
              body: JSON.stringify(providerBody),
            })
            const raw = await r.text()
            if (!r.ok) {
              if (kind === 'apimart' && r.status === 402) {
                if (apimartBillingCtx) releaseApimartHold(apimartBillingCtx)
                const up = upstreamApimartBillingMessage(new Error(raw.slice(0, 200)))
                res.statusCode = 402
                res.end(JSON.stringify({ ok: false, ...up }))
                return
              }
              throw new Error(`${provider?.label || kind} ${r.status}: ${raw.slice(0, 300)}`)
            }

            const j = apimartResponses
              ? parseApimartResponsesRaw(raw)
              : parseChatBody(raw, r.headers.get('content-type') || '')
            const message = j?.choices?.[0]?.message
            const toolCalls = normalizeToolCalls(message?.tool_calls, `call_${Date.now().toString(36)}`)
            const text = String(message?.content ?? j?.reply ?? '')
            if (!text.trim() && !toolCalls.length) {
              const finish = j?.choices?.[0]?.finish_reason
              const usage = j?.usage
              const reasoning = usage?.completion_tokens_details?.reasoning_tokens
              throw new Error(
                `模型没有返回内容（finish=${finish || '?'}，completion=${usage?.completion_tokens ?? '?'}${
                  reasoning != null ? `，reasoning=${reasoning}` : ''
                }）`,
              )
            }
            const meta = {
              model,
              modelKey: entry.key,
              modelLabel: entry.label,
              provider: provider?.label || kind,
              ...(thinkingMode ? { thinking: thinkingMode } : {}),
            }
            let parsedJson: unknown
            if (wantJson && text.trim()) {
              try {
                parsedJson = extractJson(text)
              } catch {
                // 保留原始文本，让客户端按 action 协议报错/修复；不要把 provider 的原始 JSON 丢掉。
                parsedJson = undefined
              }
            }
            try {
              if (apimartBillingCtx) {
                finalizeApimartText(apimartBillingCtx, j?.usage, {
                  response: j,
                  headers: r.headers,
                  outputText: text,
                  toolCalls,
                })
                apimartBillingCtx = null
              }
            } catch (billErr: any) {
              apimartBillingCtx = null
              res.statusCode = 402
              res.end(JSON.stringify({ ok: false, kind: 'billing', message: billErr?.message || String(billErr) }))
              return
            }
            res.end(
              JSON.stringify({
                ok: true,
                ...(wantJson ? { json: parsedJson } : {}),
                text,
                toolCalls,
                finishReason: j?.choices?.[0]?.finish_reason,
                usage: j?.usage,
                ...meta,
              }),
            )
          } catch (e: any) {
            releaseApimartHold(apimartBillingCtx || undefined)
            const overflow = isContextOverflowText(e?.message)
            res.statusCode = overflow ? 400 : 500
            res.end(
              JSON.stringify(
                overflow
                  ? { ok: false, kind: 'context-overflow', message: CONTEXT_OVERFLOW_HINT }
                  : { ok: false, message: explainTextFetchError(e, textProvider, textBase) },
              ),
            )
          }
          return
        }

        // ---- 场景草稿：agent 分片写代码的临时文件 ----
        if (url.startsWith('/api/scene-draft')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            if (req.method === 'GET') {
              const id = new URL(req.url || '', 'http://x').searchParams.get('id') || ''
              res.end(JSON.stringify({ ok: true, ...draftText(id) }))
              return
            }
            if (req.method !== 'POST') {
              res.statusCode = 405
              res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
              return
            }
            const body = await readJson(req)
            const action = url.slice('/api/scene-draft'.length).replace(/^\/+/, '')
            if (action === 'begin') {
              res.end(JSON.stringify({ ok: true, draft: beginDraft(body, root) }))
              return
            }
            if (action === 'append') {
              res.end(JSON.stringify({ ok: true, draft: appendDraft(body.id, body.chunk) }))
              return
            }
            if (action === 'read') {
              res.end(JSON.stringify({ ok: true, ...readDraft(body.id, body.startLine, body.endLine) }))
              return
            }
            if (action === 'patch') {
              res.end(JSON.stringify({ ok: true, draft: patchDraft(body.id, body.startLine, body.endLine, body.text) }))
              return
            }
            if (action === 'commit') {
              res.end(JSON.stringify({ ok: true, ...commitDraft(body.id) }))
              return
            }
            if (action === 'discard' || action === 'close') {
              res.end(JSON.stringify({ ok: true, ...discardDraft(body.id) }))
              return
            }
            res.statusCode = 404
            res.end(JSON.stringify({ ok: false, message: '未知的草稿接口' }))
          } catch (e: any) {
            res.statusCode = e?.code === 'not-found' ? 404 : 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 3D Agent 宿主工具（full_host）：job 沙箱内的 shell 与文件 ----
        if (url.startsWith('/api/agent/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          const action = url.slice('/api/agent/'.length).replace(/\/$/, '')
          try {
            const body = await readJson(req)
            if (action === 'ensure') {
              res.end(JSON.stringify(ensureAgentJob(root, body)))
              return
            }
            if (action === 'shell') {
              res.end(JSON.stringify(await agentShell(root, body)))
              return
            }
            if (action === 'read') {
              res.end(JSON.stringify(agentReadFile(root, body)))
              return
            }
            if (action === 'write') {
              res.end(JSON.stringify(agentWriteFile(root, body)))
              return
            }
            if (action === 'list') {
              res.end(JSON.stringify(agentListDir(root, body)))
              return
            }
            if (action === 'cancel') {
              res.end(JSON.stringify(cancelAgentJob(String(body.jobId || ''))))
              return
            }
            res.statusCode = 404
            res.end(JSON.stringify({ ok: false, message: '未知的 agent 接口' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- Blender 渲染宿主：健康检查 / 提交 / 进度 / 取消 ----
        if (url.startsWith('/api/blender/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const action = url.slice('/api/blender/'.length)
          try {
            if (action === 'health') {
              const refresh = new URL(req.url || '', 'http://x').searchParams.get('refresh') === '1'
              res.end(JSON.stringify(await blenderHealth({ refresh })))
              return
            }
            if (action === 'render') {
              if (req.method !== 'POST') {
                res.statusCode = 405
                res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
                return
              }
              const body = await readJson(req)
              const job = await submitRenderJob(body, root)
              res.end(JSON.stringify({ ok: true, job }))
              return
            }
            if (action === 'progress') {
              const id = new URL(req.url || '', 'http://x').searchParams.get('id') || ''
              const job = getRenderJob(id)
              if (!job) throw new Error('作业不存在或已清理')
              res.end(JSON.stringify({ ok: true, job }))
              return
            }
            if (action === 'jobs') {
              res.end(JSON.stringify({ ok: true, jobs: listRenderJobs() }))
              return
            }
            if (action === 'cancel') {
              if (req.method !== 'POST') {
                res.statusCode = 405
                res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
                return
              }
              const body = await readJson(req)
              const job = cancelRenderJob(String(body.id || ''))
              if (!job) throw new Error('作业不存在')
              res.end(JSON.stringify({ ok: true, job }))
              return
            }
            res.statusCode = 404
            res.end(JSON.stringify({ ok: false, message: '未知的 Blender 接口' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 素材深度捕捉（Gradio Video Depth Anything） ----
        if (url.startsWith('/api/depth-capture/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const tail = url.slice('/api/depth-capture/'.length).replace(/\/+$/, '')
          const sp = new URL(req.url || '', 'http://x').searchParams
          try {
            if (tail === 'config') {
              if (req.method !== 'GET') {
                res.statusCode = 405
                res.end(JSON.stringify({ ok: false, message: '只支持 GET' }))
                return
              }
              const probeRaw = sp.get('probe')
              const probe = probeRaw === '1' || probeRaw === 'true'
              const gradioUrl = sp.get('gradioUrl') || ''
              const config = await getDepthCaptureConfig({ probe, gradioUrl, appRoot: root })
              res.end(JSON.stringify({ ok: true, ...config }))
              return
            }

            if (tail === 'models') {
              if (req.method !== 'GET') {
                res.statusCode = 405
                res.end(JSON.stringify({ ok: false, message: '只支持 GET' }))
                return
              }
              res.end(JSON.stringify({ ok: true, ...getDepthModelsStatus(root) }))
              return
            }

            if (tail === 'models/download') {
              if (req.method !== 'POST') {
                res.statusCode = 405
                res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
                return
              }
              const body = (await readJson(req, 64 * 1024)) || {}
              const model = startDepthModelDownload(root, body.model || 'large')
              res.statusCode = 202
              res.end(JSON.stringify({ ok: true, model, ...getDepthModelsStatus(root) }))
              return
            }

            if (tail === 'dwpose/models') {
              if (req.method !== 'GET') {
                res.statusCode = 405
                res.end(JSON.stringify({ ok: false, message: '只支持 GET' }))
                return
              }
              res.end(JSON.stringify({ ok: true, ...getDwposeModelsStatus(root) }))
              return
            }

            if (tail === 'dwpose/models/download') {
              if (req.method !== 'POST') {
                res.statusCode = 405
                res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
                return
              }
              const status = startDwposeModelDownload(root)
              res.statusCode = 202
              res.end(JSON.stringify({ ok: true, ...status }))
              return
            }

            if (tail === 'jobs') {
              if (req.method === 'GET') {
                const projectId = sp.get('projectId') || ''
                const jobs = listDepthCaptureJobs(root, { projectId })
                res.end(JSON.stringify({ ok: true, jobs }))
                return
              }
              if (req.method === 'POST') {
                const contentType = String(req.headers['content-type'] || '')
                let payload: Record<string, any> = {}
                if (contentType.toLowerCase().includes('multipart/form-data')) {
                  const rawBuf = await readBody(req, 210 * 1024 * 1024)
                  const { fields, files } = parseMultipartFormData(rawBuf, contentType)
                  let parsedParams: Record<string, any> = {}
                  if (fields.params) {
                    try {
                      const p = JSON.parse(fields.params)
                      if (p && typeof p === 'object') parsedParams = p
                    } catch {
                      throw new Error('params 字段不是合法 JSON')
                    }
                  }
                  const pickedFile =
                    files.find((f: any) => f.fieldName === 'video' || f.fieldName === 'file') || files[0]
                  payload = {
                    ...parsedParams,
                    ...fields,
                    params: parsedParams,
                    ...(pickedFile
                      ? {
                          videoBuffer: pickedFile.buffer,
                          fileName: fields.fileName || fields.filename || pickedFile.fileName,
                          mimeType: pickedFile.mimeType,
                        }
                      : {}),
                  }
                } else {
                  payload = (await readJson(req, 280 * 1024 * 1024)) || {}
                }
                const job = await createDepthCaptureJob(root, payload)
                res.statusCode = 201
                res.end(JSON.stringify({ ok: true, job }))
                return
              }
              res.statusCode = 405
              res.end(JSON.stringify({ ok: false, message: '只支持 GET / POST' }))
              return
            }

            if (tail.startsWith('jobs/')) {
              const rest = tail.slice('jobs/'.length)
              if (rest.endsWith('/save-to-library')) {
                if (req.method !== 'POST') {
                  res.statusCode = 405
                  res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
                  return
                }
                const rawId = rest.slice(0, -'/save-to-library'.length)
                if (!rawId || rawId.includes('/')) {
                  res.statusCode = 404
                  res.end(JSON.stringify({ ok: false, message: '未知的深度捕捉接口' }))
                  return
                }
                const jobId = decodeURIComponent(rawId)
                const body = (await readJson(req, 64 * 1024)) || {}
                const saved = saveDepthCaptureJobToProjectLibrary(root, jobId, {
                  projectId: body.projectId || body.project || '',
                  title: body.title || '',
                })
                res.end(JSON.stringify({ ok: true, ...saved }))
                return
              }
              const rawId = rest
              if (!rawId || rawId.includes('/')) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '未知的深度捕捉接口' }))
                return
              }
              const jobId = decodeURIComponent(rawId)
              if (req.method === 'GET') {
                const job = getDepthCaptureJob(root, jobId)
                if (!job) {
                  res.statusCode = 404
                  res.end(JSON.stringify({ ok: false, message: '作业不存在' }))
                  return
                }
                res.end(JSON.stringify({ ok: true, job }))
                return
              }
              if (req.method === 'DELETE') {
                const deleteFiles = sp.get('deleteFiles') === '1' || sp.get('deleteFiles') === 'true'
                const removed = deleteDepthCaptureJob(root, jobId, { deleteFiles })
                if (!removed) {
                  res.statusCode = 404
                  res.end(JSON.stringify({ ok: false, message: '作业不存在' }))
                  return
                }
                res.end(JSON.stringify({ ok: true, deleted: true, id: jobId, job: removed }))
                return
              }
              res.statusCode = 405
              res.end(JSON.stringify({ ok: false, message: '只支持 GET / DELETE' }))
              return
            }

            res.statusCode = 404
            res.end(JSON.stringify({ ok: false, message: '未知的深度捕捉接口' }))
          } catch (e: any) {
            res.statusCode = Number(e?.status) || 400
            res.end(
              JSON.stringify({
                ok: false,
                message: e?.message || String(e),
                ...(e?.code ? { code: e.code } : {}),
              }),
            )
          }
          return
        }

        // ---- Sculta 静态 3D 模型编译与状态 ----
        if (url.startsWith('/api/sculta/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const action = url.slice('/api/sculta/'.length)
          try {
            if (action === 'status') {
              const cliPath = new URL(req.url || '', 'http://x').searchParams.get('cliPath') || ''
              const status = await getScultaStatus({ cliPath })
              res.end(JSON.stringify({ ok: true, ...status }))
              return
            }
            if (action === 'compile') {
              if (req.method !== 'POST') {
                res.statusCode = 405
                res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
                return
              }
              const body = await readJson(req)
              const code = String(body.code || '')
              const engine = body.engine === 'cli' || body.engine === 'wasm' ? body.engine : 'auto'
              const cliPath = String(body.cliPath || '')
              const projectName = String(body.projectName || '').trim()
              const rawId = String(body.assetId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '')
              const assetId = rawId || `model-${Date.now().toString(36)}`
              let outFile: string | undefined
              let assetUrl: string | undefined
              let fname: string | undefined
              if (projectName) {
                fname = `sculta-${assetId}.glb`
                outFile = resolveProjectMediaPath(root, projectName, fname)
                assetUrl = projectMediaUrl(projectName, fname)
              }
              const compiled = await compileScultaModel(code, { engine, cliPath, outFile })
              res.end(JSON.stringify({
                ok: true,
                assetId,
                ...(assetUrl ? { url: assetUrl, file: fname } : {}),
                engine: compiled.engine,
                engineVersion: compiled.engineVersion,
                meta: compiled.meta,
              }))
              return
            }
            if (action === 'generate') {
              if (req.method !== 'POST') {
                res.statusCode = 405
                res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
                return
              }
              const body = await readJson(req)
              const reqModelKey = String(body.modelKey || '').trim()
              const reqModel = String(body.model || '').trim()
              const picked = pickTextModelByRequest(reqModelKey, reqModel, body.tier)
              if (picked.error || !picked.entry || !picked.provider) {
                res.statusCode = 400
                res.end(
                  JSON.stringify({
                    ok: false,
                    kind: picked.error || 'no-text-model',
                    message:
                      picked.error === 'model-key-not-found'
                        ? `模型表里找不到可用的文本模型「${reqModelKey || reqModel}」`
                        : '没有可用的文本模型，请在设置页配置模型',
                  }),
                )
                return
              }
              const entry = picked.entry
              const provider = picked.provider
              const key = providerKey(provider)
              if (!key) throw new Error('所选文本模型缺少 API Key')
              const base =
                provider.kind === 'apimart'
                  ? resolveApimartBaseUrl(provider.baseUrl)
                  : String(provider.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/+$/, '')

              const engine = body.engine === 'cli' || body.engine === 'wasm' ? body.engine : 'auto'
              const cliPath = String(body.cliPath || '')
              const projectName = String(body.projectName || '').trim()
              const rawId = String(body.assetId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '')
              const assetId = rawId || `model-${Date.now().toString(36)}`
              let outFile: string | undefined
              let assetUrl: string | undefined
              let fname: string | undefined
              if (projectName) {
                fname = `sculta-${assetId}.glb`
                outFile = resolveProjectMediaPath(root, projectName, fname)
                assetUrl = projectMediaUrl(projectName, fname)
              }

              const specText = await getScultaSpecText(6000)
              const currentCode = String(body.currentCode || '').trim()
              const subjectType = body.subjectType === 'character' ? 'character' : 'scene'
              const sysLines =
                subjectType === 'character'
                  ? [
                      '你是 Sculta 3D 角色白模（风格化低模人偶）建模专家。请根据角色描述输出合法的 Sculta-Pipe 站立人形 3D 模型代码。',
                      '要求：',
                      '1. 单位为米（总身高约 1.65m~1.80m），采用合理头身比，脚底严格贴合地面 z=0（编译导出 glTF 时自动映射为 Y-up 贴地 y=0）。',
                      '2. 必须包含完整人形部件：双鞋、双腿、躯干/上衣、双臂、头部、发型轮廓，以及角色标志性配饰（如围巾/耳机/帽兜/背包/裙摆等），并还原角色主色调服装配色。',
                      '3. 必须将完整可执行的 Sculta-Pipe 代码包裹在 ```sculta 代码块中，并在代码块外用 1-2 句中文简述角色造型。',
                      '4. 【严格语法约束】`mat(...)`、`color(...)`、`move(...)`、`rot(...)`、`scale(...)` 都是网格管道操作符，严禁在顶层单独调用，必须紧跟几何体后用 `|` 连接。',
                      '5. 代码保持简洁（10~20 行），最后一行用 `character = part1 | add(part2) | ...` 合并导出全部部件。',
                      '',
                      '## 可直接编译通过的 3D 角色白模 Few-shot 示例',
                      '```sculta',
                      SCULTA_CHARACTER_FEW_SHOT_EXAMPLE,
                      '```',
                      '',
                      '## Sculta 官方语法规范',
                      specText,
                    ]
                  : [
                      '你是 Sculta 3D 建模专家。请根据用户需求输出合法的 Sculta-Pipe 静态 3D 模型代码。',
                      '要求：',
                      '1. 单位为米（1 unit = 1m），尽量让结构比例写实、部件命名清晰。',
                      '2. 必须将完整可执行的 Sculta-Pipe 代码包裹在 ```sculta 代码块中，并在代码块外用 1-2 句中文简述建模结果。',
                      '3. 【严格语法约束】`mat(...)`、`color(...)`、`array(...)`、`radial(...)`、`move(...)`、`rot(...)`、`scale(...)` 都是网格管道操作符，严禁在顶层或几何体之前单独调用（如 `mat("wood", color=...)` 或 `wood = mat(...)` 或独立 `array(...)` 都会报错 `expected mesh`）。必须紧跟在几何体表达式后用 `|` 连接，例如：`table = box(1.6, 0.8, 0.06) | move(0, 0.3, 0.75) | mat("wood", color=(0.52, 0.34, 0.20), roughness=0.6)`。',
                      '4. 多部件场景请确保代码简洁（8~22 行），最后一行用 `scene = part1 | add(part2) | ...` 合并导出全部部件。',
                      '',
                      '## 可直接编译通过的 3D 场景 Few-shot 示例',
                      '```sculta',
                      SCULTA_FEW_SHOT_EXAMPLE,
                      '```',
                      '',
                      '## Sculta 官方语法规范',
                      specText,
                    ]
              if (currentCode) {
                sysLines.push('', '## 当前已有 Sculta 代码（在此基础上增量修改）', '```sculta', currentCode, '```')
              }

              const history = Array.isArray(body.messages)
                ? body.messages
                    .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
                    .map((m: any) => ({ role: m.role, content: m.content }))
                : []
              if (!history.length) throw new Error('请输入建模描述')

              // 动态识图：仅当所选模型声明 vision 能力且提供了可用本地参考图时，拼入多模态 image_url
              const referenceImageUrl = String(body.referenceImageUrl || '').trim()
              let visionDataUrl = ''
              if (referenceImageUrl && modelHasCap(entry, 'vision')) {
                try {
                  const localFile = localFileForRef(referenceImageUrl, root)
                  if (localFile && fs.existsSync(localFile) && fs.statSync(localFile).isFile()) {
                    const stat = fs.statSync(localFile)
                    if (stat.size > 0 && stat.size <= 15 * 1024 * 1024) {
                      const ext = path.extname(localFile).slice(1).toLowerCase() || 'png'
                      const mime = mimeOf(ext)
                      const b64 = fs.readFileSync(localFile).toString('base64')
                      visionDataUrl = `data:${mime};base64,${b64}`
                    }
                  }
                } catch {
                  visionDataUrl = ''
                }
              }

              const buildConvo = (withVision: boolean): { role: string; content: any }[] => {
                const msgs: { role: string; content: any }[] = [
                  { role: 'system', content: sysLines.join('\n') },
                  ...history.map((m: any) => ({ role: m.role, content: m.content })),
                ]
                if (withVision && visionDataUrl) {
                  for (let i = msgs.length - 1; i >= 1; i--) {
                    if (msgs[i].role === 'user' && typeof msgs[i].content === 'string') {
                      const visionHint =
                        subjectType === 'character'
                          ? '\n\n请仔细参考附图中的角色 2D 设定图，尽量还原服装配色、发型轮廓与标志性配饰，输出可编译的站立人形 Sculta-Pipe 代码。'
                          : '\n\n请仔细参考附图中的场景 2D 设定图，尽量还原空间布局、主要建筑/家具结构与主色调，输出可编译的 Sculta-Pipe 代码。'
                      msgs[i] = {
                        role: 'user',
                        content: [
                          { type: 'text', text: `${msgs[i].content}${visionHint}` },
                          { type: 'image_url', image_url: { url: visionDataUrl } },
                        ],
                      }
                      break
                    }
                  }
                }
                return msgs
              }

              let usedVision = Boolean(visionDataUrl)
              let convo: { role: string; content: any }[] = buildConvo(usedVision)

              const MAX_RETRIES = 2
              const SCULTA_LLM_TIMEOUT_MS = 180_000
              const formatScultaServerError = (err: any): string => {
                const name = String(err?.name || '')
                const code = String(err?.code || err?.cause?.code || '')
                const msg = String(err?.message || err || '')
                if (
                  name === 'TimeoutError' ||
                  name === 'AbortError' ||
                  code === 'UND_ERR_HEADERS_TIMEOUT' ||
                  code === 'UND_ERR_BODY_TIMEOUT' ||
                  /aborted due to timeout|TimeoutError|AbortError|headers timeout|body timeout|timed?\s*out/i.test(msg)
                ) {
                  return '3D 场景生成超时（超过 3 分钟），建议切换更快的模型如 Flash 重试'
                }
                return msg
              }
              let lastCode = ''
              let lastExplanation = ''
              let lastError = ''
              // apimart 必须走它自己的 fetch（代理 + IPv4），与 /api/text 等 APIMart 调用保持一致
              const doFetch = provider.kind === 'apimart' ? getApimartFetch() : fetch

              for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
                let scultaBill: ReturnType<typeof guardApimartText> | null = guardApimartText({
                  provider,
                  providerKind: provider.kind || '*',
                  req,
                  model: entry.model,
                  body: { messages: convo, projectId: projectName },
                })
                if (scultaBill?.error) {
                  res.statusCode = scultaBill.error.status || 402
                  res.end(JSON.stringify({ ok: false, ...scultaBill.error }))
                  return
                }
                let r: Response
                let raw = ''
                let j: any = null
                let reply = ''
                // 根据模型家族抑制过长深度思考，避免 MiniMax / DeepSeek 推理模型把响应拖到超时
                const modelLower = String(entry.model || '').toLowerCase()
                const thinkingControl: Record<string, unknown> = /deepseek|qwen|glm/.test(modelLower)
                  ? { enable_thinking: false, max_tokens: 3072 }
                  : /minimax/.test(modelLower)
                    ? { reasoning_effort: 'low', max_tokens: 4096 }
                    : { max_tokens: 4096 }
                const sendScultaChat = async (extra: Record<string, unknown>, msgs = convo) =>
                  doFetch(`${base}/chat/completions`, {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      model: entry.model,
                      temperature: 0.2,
                      stream: true,
                      ...extra,
                      messages: msgs,
                    }),
                    signal: AbortSignal.timeout(SCULTA_LLM_TIMEOUT_MS),
                  })
                try {
                  try {
                    r = await sendScultaChat(thinkingControl)
                    // 上游 400 拒绝多模态图时，自动降级为纯文本重试一次，保证稳定
                    if (r.status === 400 && usedVision) {
                      usedVision = false
                      convo = buildConvo(false)
                      r = await sendScultaChat(thinkingControl, convo)
                    }
                    // 少数代理/渠道不接受 enable_thinking 或 reasoning_effort 时自动回退
                    if (r.status === 400 && Object.keys(thinkingControl).length > 1) {
                      const errProbe = await r.text().catch(() => '')
                      if (/enable_thinking|reasoning_effort|unknown|unrecognized|extra_forbidden/i.test(errProbe)) {
                        r = await sendScultaChat({ max_tokens: 4096 }, convo)
                      } else {
                        throw new Error(`模型请求失败 (400)：${errProbe.slice(0, 200)}`)
                      }
                    }
                  } catch (fetchErr: any) {
                    const friendly = formatScultaServerError(fetchErr)
                    if (friendly !== String(fetchErr?.message || fetchErr || '')) {
                      throw new Error(friendly)
                    }
                    throw new Error(explainTextFetchError(fetchErr, provider, base))
                  }
                  if (!r.ok) {
                    const errTxt = await r.text().catch(() => '')
                    if (provider.kind === 'apimart' && r.status === 402) {
                      if (scultaBill) {
                        releaseApimartHold(scultaBill, 'sculta_upstream_402')
                        scultaBill = null
                      }
                      const up = upstreamApimartBillingMessage(new Error(errTxt.slice(0, 200)))
                      res.statusCode = 402
                      res.end(JSON.stringify({ ok: false, ...up }))
                      return
                    }
                    throw new Error(`模型请求失败 (${r.status})：${errTxt.slice(0, 200)}`)
                  }
                  const ct = (r.headers.get('content-type') || '').toLowerCase()
                  if (ct.includes('text/event-stream') && r.body) {
                    const reader = r.body.getReader()
                    const decoder = new TextDecoder()
                    let sseBuf = ''
                    let accContent = ''
                    let lastUsage: any = null
                    while (true) {
                      const { done, value } = await reader.read()
                      if (done) break
                      sseBuf += decoder.decode(value, { stream: true })
                      const lines = sseBuf.split('\n')
                      sseBuf = lines.pop() || ''
                      for (const line of lines) {
                        const s = line.trim()
                        if (!s.startsWith('data:')) continue
                        const payloadStr = s.slice(5).trim()
                        if (!payloadStr || payloadStr === '[DONE]') continue
                        try {
                          const chunk = JSON.parse(payloadStr)
                          const delta = chunk?.choices?.[0]?.delta
                          if (typeof delta?.content === 'string') accContent += delta.content
                          if (chunk?.usage) lastUsage = chunk.usage
                        } catch {
                          /* 忽略不完整的 SSE 分片 */
                        }
                      }
                    }
                    reply = accContent.trim()
                    j = { usage: lastUsage, choices: [{ message: { content: reply } }] }
                  } else {
                    raw = await r.text()
                    j = parseChatBody(raw, ct)
                    reply = String((j as any)?.choices?.[0]?.message?.content ?? (j as any)?.reply ?? '').trim()
                  }
                  if (!reply) throw new Error('模型未返回内容')
                  // 本次 LLM 已经实际产出并消耗 token，立刻结算（覆盖后续编译失败触发重试的消耗）
                  if (scultaBill) {
                    try {
                      finalizeApimartText(scultaBill, (j as any)?.usage, { response: j, headers: r.headers })
                      scultaBill = null
                    } catch (billErr: any) {
                      scultaBill = null
                      res.statusCode = 402
                      res.end(JSON.stringify({ ok: false, kind: 'billing', message: billErr?.message || String(billErr) }))
                      return
                    }
                  }
                } catch (attemptErr) {
                  if (scultaBill) {
                    releaseApimartHold(scultaBill, 'sculta_attempt_failed')
                    scultaBill = null
                  }
                  throw attemptErr
                }

                const extracted = extractScultaCodeBlock(reply)
                lastCode = extracted.code
                lastExplanation = extracted.explanation

                try {
                  const compiled = await compileScultaModel(lastCode, { engine, cliPath, outFile })
                  res.end(JSON.stringify({
                    ok: true,
                    assetId,
                    modelKey: entry.key,
                    model: entry.model,
                    ...(assetUrl ? { url: assetUrl, file: fname } : {}),
                    code: lastCode,
                    explanation: lastExplanation || '已生成并编译 Sculta 静态模型。',
                    retries: attempt,
                    usedVision,
                    engine: compiled.engine,
                    engineVersion: compiled.engineVersion,
                    meta: compiled.meta,
                  }))
                  return
                } catch (compileErr: any) {
                  lastError = compileErr?.message || String(compileErr)
                  if (attempt < MAX_RETRIES) {
                    const fixHint = buildScultaCompileErrorHint(lastError)
                    convo.push({ role: 'assistant', content: reply })
                    convo.push({
                      role: 'user',
                      content: [
                        `上面的 Sculta 代码编译失败，报错如下：\n${lastError}`,
                        fixHint,
                        '请严格按 Sculta 语法规范修复，并重新输出完整可编译的 ```sculta 代码块。',
                      ]
                        .filter(Boolean)
                        .join('\n\n'),
                    })
                  }
                }
              }

              res.statusCode = 400
              res.end(JSON.stringify({
                ok: false,
                message: `自动修正 ${MAX_RETRIES} 次后仍编译失败：${lastError}`,
                code: lastCode,
                explanation: lastExplanation,
                retries: MAX_RETRIES,
              }))
              return
            }
            res.statusCode = 404
            res.end(JSON.stringify({ ok: false, message: '未知的 Sculta 接口' }))
          } catch (e: any) {
            const rawMsg = String(e?.message || e || '')
            const isTimeout =
              e?.name === 'TimeoutError' ||
              e?.name === 'AbortError' ||
              e?.code === 'UND_ERR_HEADERS_TIMEOUT' ||
              e?.code === 'UND_ERR_BODY_TIMEOUT' ||
              /aborted due to timeout|TimeoutError|AbortError|headers timeout|body timeout|timed?\s*out/i.test(rawMsg)
            res.statusCode = isTimeout ? 504 : 400
            res.end(
              JSON.stringify({
                ok: false,
                message: isTimeout
                  ? '3D 场景生成超时（超过 3 分钟），建议切换更快的模型如 Flash 重试'
                  : rawMsg,
              }),
            )
          }
          return
        }

        // ---- 3D 镜头参考视频摄取（抖音/B 站等，落项目 assets）----
        if (url === '/api/shot-3d/ingest-reference' && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const body = await readJson(req, 0)
            const settings = getAppSettings()
            const creative = applyCreativeEnvDefaults(normalizeCreativeSettings(settings.creative), process.env).settings
            const result = await ingestShot3dReference(root, body, creative)
            res.end(JSON.stringify({ ok: true, ...result }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 保存浏览器录制的调度视频（webm）+ 抽帧 ----
        if (url === '/api/save-video') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          try {
            const body = await readJson(req)
            const dataUrl = String(body.dataUrl || '')
            const duration = Number(body.duration) || 0
            const m = dataUrl.match(/^data:video\/(webm|mp4);base64,(.+)$/)
            if (!m) throw new Error('dataUrl 不是视频')
            const dir = mediaPath(root, 'videos')
            fs.mkdirSync(dir, { recursive: true })
            const stamp = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
            const src = path.join(dir, `schedule-${stamp}.webm`)
            fs.writeFileSync(src, Buffer.from(m[2], 'base64'))
            // 转 mp4：webm 在 Safari/剪辑软件里兼容性差，转失败就退回 webm
            const mp4 = path.join(dir, `schedule-${stamp}.mp4`)
            let out = `/videos/schedule-${stamp}.webm`
            try {
              const args = ['-y', '-i', src, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']
              if (duration > 0) args.push('-t', String(duration))
              args.push(mp4)
              await runFfmpeg(args)
              if (fs.existsSync(mp4) && fs.statSync(mp4).size > 1024) {
                try {
                  fs.unlinkSync(src)
                } catch {
                  /* 源文件删不掉无所谓 */
                }
                out = `/videos/schedule-${stamp}.mp4`
              }
            } catch {
              /* 保留 webm */
            }
            res.end(JSON.stringify({ ok: true, url: out }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 从视频抽关键帧（调度视频 → 出片参考图）----
        if (url === '/api/frames') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          try {
            const body = await readJson(req)
            const rel = String(body.video || '').trim()
            const local = localFileForRef(rel, root) || (!rel.startsWith('/') && rel ? rel : null)
            if (!local || !fs.existsSync(local)) throw new Error('视频不存在')
            const count = Math.min(6, Math.max(2, Number(body.count) || 3))
            const dur = await probeDuration(local).catch(() => 0)
            const times =
              Array.isArray(body.times) && body.times.length
                ? body.times.map(Number)
                : Array.from({ length: count }, (_, i) =>
                    Math.max(0.05, (dur || 3) * (count === 1 ? 0 : i / (count - 1)) * 0.92),
                  )
            const dir = mediaPath(root, 'generated')
            fs.mkdirSync(dir, { recursive: true })
            const urls: string[] = []
            const usedTimes: number[] = []
            const stats: { yavg?: number; dark: boolean }[] = []
            for (const [i, t] of times.entries()) {
              const tn = Number(t) || 0
              const name = `sched-${Date.now()}-${i}-${crypto.randomBytes(2).toString('hex')}.jpg`
              const out = path.join(dir, name)
              // 负时间表示「距片尾秒数」：-sseof 只决定解码窗口起点，
              // 真正取到末帧靠 -update 1 —— 从窗口起点解码到片尾，
              // 每帧覆盖写同一个文件，留在磁盘上的必然是解码输出的最后一帧。
              // 不能用 -frames:v 1（会在窗口起点就停，退回倒数第 1~3 帧）。
              const args =
                tn < 0
                  ? ['-y', '-sseof', String(tn), '-i', local, '-update', '1', '-q:v', '2', out]
                  : (() => {
                      const safeT = Math.max(0, Math.min(tn, Math.max(0, (dur || 3) - 0.05)))
                      return ['-y', '-ss', String(safeT), '-i', local, '-frames:v', '1', '-q:v', '2', out]
                    })()
              try {
                await runFfmpeg(args)
                if (fs.existsSync(out) && fs.statSync(out).size > 512) {
                  urls.push(`/generated/${name}`)
                  usedTimes.push(Math.round(tn * 100) / 100)
                  const yavg = await frameLuma(out)
                  stats.push({ ...(yavg === undefined ? {} : { yavg }), dark: yavg !== undefined && yavg < DARK_FRAME_YAVG })
                }
              } catch {
                /* 时间点可能落在最后一帧之后；跳过这一帧，别让整次抽帧失败 */
              }
            }
            if (urls.length === 0) throw new Error('抽帧失败')
            res.end(
              JSON.stringify({
                ok: true,
                urls,
                duration: Math.round(dur * 100) / 100,
                times: usedTimes,
                stats,
              }),
            )
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e), urls: [] }))
          }
          return
        }

        // ---- 压缩包导入：解包到系统临时目录，返回清单 ----
        if (url.startsWith('/api/import/bundle')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            // GET /api/import/bundle/:id/file/:fileId —— 读临时目录内的图片
            const tail = url.slice('/api/import/bundle'.length).replace(/^\/+/, '')
            if (req.method === 'GET' && tail) {
              const parts = tail.split('/').filter(Boolean)
              if (parts.length !== 3 || parts[1] !== 'file') {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '没有这个接口' }))
                return
              }
              const got = readBundleFile(decodeURIComponent(parts[0]), decodeURIComponent(parts[2]))
              if (!got) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '文件不存在或已过期' }))
                return
              }
              const ct = /\.png$/i.test(got.file.name)
                ? 'image/png'
                : /\.webp$/i.test(got.file.name)
                  ? 'image/webp'
                  : /\.gif$/i.test(got.file.name)
                    ? 'image/gif'
                    : 'image/jpeg'
              res.setHeader('Content-Type', ct)
              res.setHeader('Cache-Control', 'no-store')
              res.end(got.bytes)
              return
            }

            if (req.method === 'DELETE' && tail) {
              const removed = cleanupBundle(decodeURIComponent(tail.split('/')[0]))
              res.end(JSON.stringify({ ok: true, removed }))
              return
            }

            if (req.method === 'POST' && !tail) {
              // 二进制直传：与 /api/deliverables/import 一致，避免 base64 膨胀
              const chunks: Buffer[] = []
              let size = 0
              await new Promise<void>((resolve, reject) => {
                req.on('data', (c: Buffer) => {
                  size += c.length
                  if (size > MAX_BUNDLE_BYTES) {
                    reject(new Error(`压缩包超过 ${Math.round(MAX_BUNDLE_BYTES / 1024 / 1024)}MB 上限`))
                    req.destroy()
                    return
                  }
                  chunks.push(c)
                })
                req.on('end', () => resolve())
                req.on('error', reject)
              })
              const bytes = Buffer.concat(chunks)
              if (!bytes.length) throw new Error('上传内容为空')
              const result = openBundle(bytes)
              res.end(JSON.stringify({ ok: true, ...result }))
              return
            }

            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST 上传、GET 取文件、DELETE 清理' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 在线素材库：来源、检索、导入与来源元数据 ----
        if (url.startsWith('/api/stock/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const stockSettings = getAppSettings().stock
          // 与其它渠道一致：设置库没填时读 .env / 环境变量
          const stockEnv = {
            PEXELS_API_KEY: readEnvKey('PEXELS_API_KEY') || '',
            PIXABAY_API_KEY: readEnvKey('PIXABAY_API_KEY') || '',
            OPENVERSE_API_KEY: readEnvKey('OPENVERSE_API_KEY') || '',
            UNSPLASH_ACCESS_KEY: readEnvKey('UNSPLASH_ACCESS_KEY') || '',
            COVERR_API_KEY: readEnvKey('COVERR_API_KEY') || '',
          }
          /**
           * 中文关键词翻译：复用设置里已配置的文本模型，超时就降级。
           * 图库基本只认英文，这一步失败不阻断检索，但会带 translateFailed 让界面提示。
           */
          const stockReqQuery = new URL(req.url || '', 'http://x').searchParams
          const stockTranslateModelKey = String(stockReqQuery.get('modelKey') || '').trim()
          const stockTranslateModel = String(stockReqQuery.get('model') || '').trim()
          const translateChat = async (text: string, timeoutMs: number) => {
            const picked = pickTextModelByRequest(stockTranslateModelKey, stockTranslateModel)
            const entry = picked.entry
            const provider = picked.provider
            if (!entry || !provider) throw new Error('没有可用的文本模型')
            const key = providerKey(provider)
            if (!key) throw new Error('文本模型缺少 API Key')
            let stockBill: ReturnType<typeof guardApimartText> | null = guardApimartText({
              provider,
              providerKind: provider.kind || '*',
              req,
              model: entry.model,
              body: { prompt: String(text), maxTokens: 64 },
            })
            // 未登录或余额不足时抛错，由 translateQuery 优雅降级为不翻译直接搜原词，不阻塞图库搜索
            if (stockBill?.error) {
              throw new Error(stockBill.error.message || stockBill.error.code || 'billing_blocked')
            }
            const base = providerBaseUrl(provider)
            const doFetch = provider.kind === 'apimart' ? getApimartFetch() : fetch
            try {
              const r = await doFetch(`${base}/chat/completions`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  model: entry.model,
                  temperature: 0,
                  max_tokens: 64,
                  messages: [
                    {
                      role: 'system',
                      content:
                        '你是图库检索关键词翻译器。把中文影视检索词译成公开图库（Unsplash/Pexels/Mixkit）标签习惯的英文名词短语（2–5 个词）。只输出译文，不要解释、不要引号、不要句号。',
                    },
                    { role: 'user', content: String(text) },
                  ],
                }),
                signal: AbortSignal.timeout(Math.max(1000, timeoutMs)),
              })
              if (!r.ok) throw new Error(`翻译请求失败 ${r.status}`)
              const raw = await r.text()
              const j = parseChatBody(raw, r.headers.get('content-type') || '')
              const out = String((j as any)?.choices?.[0]?.message?.content ?? (j as any)?.reply ?? '')
              if (!out.trim()) throw new Error('翻译模型没有返回内容')
              if (stockBill) {
                finalizeApimartText(stockBill, (j as any)?.usage, { response: j, headers: r.headers })
                stockBill = null
              }
              return out
            } catch (translateErr) {
              if (stockBill) {
                releaseApimartHold(stockBill, 'stock_translate_failed')
                stockBill = null
              }
              throw translateErr
            }
          }
          const fail = (e: any, fallbackStatus = 502) => {
            const isStock = e instanceof StockError
            const kind = isStock ? e.kind : 'provider'
            const status =
              kind === 'bad-request' || kind === 'expired'
                ? 400
                : kind === 'auth'
                  ? 401
                  : kind === 'too-large' || kind === 'unsupported-type'
                    ? 400
                    : kind === 'not-found'
                      ? 404
                      : fallbackStatus
            res.statusCode = status
            res.end(JSON.stringify({ ok: false, kind, message: (e as Error).message || String(e) }))
          }

          try {
            if (url === '/api/stock/providers' && req.method === 'GET') {
              res.end(JSON.stringify({ ok: true, providers: describeStockProviders(stockSettings, stockEnv) }))
              return
            }

            if (url === '/api/stock/search' && req.method === 'GET') {
              const q = new URL(req.url || '', 'http://x').searchParams
              const result = await searchStockItems({
                provider: q.get('provider') || '',
                mediaType: q.get('type') || '',
                query: q.get('q') || '',
                page: q.get('page') ? Number(q.get('page')) : undefined,
                perPage: q.get('perPage') ? Number(q.get('perPage')) : undefined,
                orientation: q.get('orientation') || '',
                settings: stockSettings,
                env: stockEnv,
                chat: translateChat,
              })
              res.end(JSON.stringify({ ok: true, ...result }))
              return
            }

            if (url === '/api/stock/import' && req.method === 'POST') {
              const body = await readJson(req)
              // 只接受令牌；显式拒绝客户端提交的地址类参数，避免变成开放代理
              if (body?.url || body?.path || body?.downloadUrl || body?.sourceUrl) {
                res.statusCode = 400
                res.end(JSON.stringify({ ok: false, kind: 'bad-request', message: '导入只接受检索令牌，不接受下载地址' }))
                return
              }
              const project = safeProjectName(String(body?.project || '').trim())
              const dbRoot = resolveRoot(root)
              const result = await importStockItem({
                token: String(body?.token || ''),
                project,
                root: dbRoot,
                settings: stockSettings,
                env: stockEnv,
              })
              res.end(JSON.stringify({ ok: true, ...result }))
              return
            }

            if (url === '/api/stock/meta' && req.method === 'GET') {
              const q = new URL(req.url || '', 'http://x').searchParams
              const project = safeProjectName(String(q.get('project') || '').trim())
              const meta = stockMetaForUrl(resolveRoot(root), project, String(q.get('url') || ''))
              res.end(JSON.stringify({ ok: true, meta }))
              return
            }

            res.statusCode = 404
            res.end(JSON.stringify({ ok: false, kind: 'not-found', message: '未知的在线素材接口' }))
          } catch (e: any) {
            fail(e)
          }
          return
        }

        // ---- 知识库：AnythingLLM 伴生服务的服务端代理 ----
        // 凭据不出服务端：浏览器只调这里，上游 Key 只在本进程内存里用。
        // 未配置时所有接口都返回 ok:false + 可读原因，前端据此进引导态。
        if (url.startsWith('/api/knowledge/')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.setHeader('Cache-Control', 'no-store')
          const kbFail = (e: any) => {
            const status = Number(e?.status) || 0
            res.statusCode =
              e?.code === 'kb_not_configured' || e?.code === 'kb_name_taken'
                ? 409
                : e?.code === 'kb_not_found' || e?.code === 'kb_doc_not_found'
                  ? 404
                  : status === 401 || status === 403
                    ? 401
                    : status === 404
                      ? 404
                      : status === 413
                        ? 413
                        : status === 415
                          ? 415
                          : status === 422
                            ? 422
                            : status === 400
                              ? 400
                              : 502
            res.end(
              JSON.stringify({
                ok: false,
                configured: e?.code !== 'kb_not_configured',
                /*
                 * code 必须透给前端：工具层要区分「还没选库」（去选一个）与
                 * 「选过的库被删了」（重选一个）。两者靠文案区分太脆。
                 */
                code: String(e?.code || ''),
                message: translateKbError(e),
              }),
            )
          }
          try {
            if (url === '/api/knowledge/health' && req.method === 'GET') {
              const r = await kbClient.test()
              res.end(
                JSON.stringify({
                  ok: true,
                  mode: 'embedded',
                  status: 'online',
                  workspaceCount: r.workspaceCount,
                }),
              )
              return
            }

            if (url === '/api/knowledge/settings' && req.method === 'GET') {
              res.end(
                JSON.stringify({
                  ok: true,
                  ...redactKbSettings(getAppSettings().knowledge, process.env),
                }),
              )
              return
            }

            if (url === '/api/knowledge/test' && req.method === 'POST') {
              if (!(await requireAdminAccess(req, res, root))) return
              const r = await kbClient.test()
              /*
               * 连接成功后顺手把本应用的对话模型配置推给上游。
               *
               * 用户已经在设置页为「知识库」环节配过 MiniMax，再让他去 AnythingLLM
               * 界面手填一遍是重复劳动；知识库能不能回答取决于上游有没有 LLM，
               * 所以这一步属于「连接测试」的语义范围。
               *
               * 失败只回传原因、不改连接结论：连通性是硬事实，代配模型是便利功能。
               */
              const llm = knowledgeLlmConfig()
              let llmResult: { ok: boolean; error?: string; written?: string[] } | null = null
              if (llm) {
                try {
                  llmResult = await kbClient.applyLlmConfig(llm)
                } catch (e: any) {
                  llmResult = { ok: false, error: e?.message || String(e) }
                }
              }
              res.end(JSON.stringify({ ...r, ok: true, llm: llmResult, llmSource: llm ? llm.source : '' }))
              return
            }

            if (url === '/api/knowledge/accepted-types' && req.method === 'GET') {
              const types = await kbClient.acceptedTypes()
              res.end(JSON.stringify({ ok: true, ...types }))
              return
            }

            // ---- 库 CRUD：库是独立命名资源，与项目无关 ----
            if (url === '/api/knowledge/bases' && req.method === 'GET') {
              const db = openDatabase(resolveRoot(root))
              const bases = listKnowledgeBases(db)
              /*
               * 文档数要问上游（本地只存库名与 slug，不复制文档清单 —— 复制必然漂移）。
               * 并发回查、每库失败只让那一项没有 docCount，整体不报错：库列表是
               * 导航页，上游某几个 workspace 坏了不该让整页打不开。
               */
              const withCounts = await Promise.all(
                bases.map(async (base) => {
                  const slug = baseSlugOf(base)
                  if (!slug) return { ...base, docCount: undefined, broken: true }
                  try {
                    const detail = await kbClient.listDocs(slug)
                    return { ...base, docCount: Number(detail.docCount) || 0 }
                  } catch (e: any) {
                    // 404 = 上游 workspace 被手工删了：标记出来，界面提示删记录重建
                    const gone = Number(e?.status) === 404
                    return { ...base, docCount: undefined, ...(gone ? { broken: true } : {}) }
                  }
                }),
              )
              res.end(JSON.stringify({ ok: true, bases: withCounts }))
              return
            }

            if (url === '/api/knowledge/bases' && req.method === 'POST') {
              if (!(await requireAdminAccess(req, res, root))) return
              const body = await readJson(req)
              const name = String(body?.name || '').trim()
              if (!name) throw new Error('知识库名称不能为空')
              // 先本地查重：省一次上游建库请求，也给出更准确的文案
              const db = openDatabase(resolveRoot(root))
              if (getKnowledgeBaseByName(db, name)) {
                const err: any = new Error(`知识库名称已被占用：${name}`)
                err.code = 'kb_name_taken'
                throw err
              }
              const upstreamSlug = await kbClient.createUpstreamWorkspace(name)
              const base = createKnowledgeBase(db, { name, upstreamSlug })
              res.end(JSON.stringify({ ok: true, base }))
              return
            }

            const baseMatch = url.match(/^\/api\/knowledge\/bases\/([^/]+)$/)
            if (baseMatch) {
              if (!(await requireAdminAccess(req, res, root))) return
              const kbId = decodeURIComponent(baseMatch[1])
              const db = openDatabase(resolveRoot(root))
              if (req.method === 'PATCH' || req.method === 'PUT') {
                const body = await readJson(req)
                const base = renameKnowledgeBase(db, kbId, String(body?.name || ''))
                res.end(JSON.stringify({ ok: true, base }))
                return
              }
              if (req.method === 'DELETE') {
                const row = getKnowledgeBase(db, kbId)
                if (!row) {
                  const err: any = new Error(`知识库不存在：${kbId}`)
                  err.status = 404
                  throw err
                }
                // row 已在上面判空；deleteKnowledgeBase 返回的 base 只是同一行的副本
                const result = deleteKnowledgeBase(db, kbId)
                /*
                 * 尽力删上游 workspace。这一步只清「文档引用集合」，上游的文档池不受
                 * 影响（workspace 与文档池是两回事），所以删除是安全的。
                 * 失败只记 warning：外部服务挂了不该让用户删不掉库。
                 */
                const warnings: string[] = []
                try {
                  const r = await kbClient.deleteWorkspace(row.upstreamSlug)
                  if (r.deleted === false && r.reason !== 'not-found') {
                    warnings.push(
                      `内置知识库索引未清理（${r.reason || '未知原因'}）：${row.upstreamSlug}`,
                    )
                  }
                } catch (e: any) {
                  warnings.push(
                    `内置知识库索引未清理：${e?.message || String(e)}（${row.upstreamSlug}）`,
                  )
                }
                res.end(
                  JSON.stringify({
                    ok: true,
                    deleted: result.deleted,
                    id: kbId,
                    name: row.name,
                    sessionsCleared: result.sessionsCleared,
                    warnings,
                  }),
                )
                return
              }
              res.statusCode = 405
              res.end(JSON.stringify({ ok: false, message: '只支持 PATCH / DELETE' }))
              return
            }

            // ---- 会话选库：按 dsh 会话隔离 ----
            if (url === '/api/knowledge/session-kb') {
              const db = openDatabase(resolveRoot(root))
              if (req.method === 'GET') {
                const q = new URL(req.url || '', 'http://x').searchParams
                /*
                 * 三态要分开回：没选（kbId 空）、选了有效库（base 有值）、
                 * 选过的库已被删（kbId 有值但 base 为 null）。第三态界面要提示
                 * 「重新选择」而不是画成一个空下拉 —— 用户明明选过。
                 */
                const picked = getSessionKnowledgeSelection(db, String(q.get('sessionId') || ''))
                res.end(
                  JSON.stringify({
                    ok: true,
                    sessionId: String(q.get('sessionId') || ''),
                    kbId: picked?.kbId || '',
                    base: picked?.base || null,
                    /** 选过但库没了：界面据此显示「已失效，请重选」 */
                    gone: Boolean(picked && !picked.base),
                  }),
                )
                return
              }
              if (req.method === 'POST') {
                const body = await readJson(req)
                const kbId = String(body?.kbId || '').trim()
                if (!kbId) throw new Error('缺少知识库标识')
                if (!getKnowledgeBase(db, kbId)) {
                  const err: any = new Error(`知识库不存在：${kbId}`)
                  err.status = 404
                  throw err
                }
                setSessionKnowledgeBase(db, String(body?.sessionId || ''), kbId)
                res.end(JSON.stringify({ ok: true }))
                return
              }
              res.statusCode = 405
              res.end(JSON.stringify({ ok: false, message: '只支持 GET / POST' }))
              return
            }

            if (url === '/api/knowledge/docs' && req.method === 'GET') {
              const q = new URL(req.url || '', 'http://x').searchParams
              const { base, slug } = resolveKnowledgeScope(
                { kbId: q.get('kbId'), sessionId: q.get('sessionId') },
                root,
              )
              let detail
              try {
                detail = await kbClient.listDocs(slug)
              } catch (e: any) {
                // 上游库被手工删了但本地记录还在：给出可读说明，不自动重建（库名由用户定，重建等于造一个空库）
                if (Number(e?.status) !== 404) throw e
                const err: any = new Error(`上游知识库「${base.name}」已不存在：可在知识库页删除这条记录后重建`)
                err.status = 404
                throw err
              }
              res.end(JSON.stringify({ ...detail, ok: true, kbId: base.id, slug }))
              return
            }

            if (url === '/api/knowledge/upload' && req.method === 'POST') {
              if (!(await requireAdminAccess(req, res, root))) return
              const q = new URL(req.url || '', 'http://x').searchParams
              const { base, slug } = requireKnowledgeBase(q.get('kbId'), root)
              const filename = String(q.get('filename') || '').trim()
              // 先按 Content-Length 预拒绝：否则要等整个 Body 读完才报超限
              const declared = Number(req.headers['content-length']) || 0
              if (declared > MAX_KB_UPLOAD_BYTES) {
                res.statusCode = 413
                res.end(
                  JSON.stringify({
                    ok: false,
                    message: `文件超过上限 ${Math.round(MAX_KB_UPLOAD_BYTES / 1024 / 1024)}MB`,
                  }),
                )
                return
              }
              const bytes = await readBody(req, MAX_KB_UPLOAD_BYTES)
              const docs = await kbClient.uploadDoc({
                slug,
                filename,
                bytes,
                mime: String(req.headers['content-type'] || 'application/octet-stream'),
              })
              res.end(JSON.stringify({ ok: true, kbId: base.id, slug, documents: docs }))
              return
            }

            if (url === '/api/knowledge/remove' && req.method === 'POST') {
              if (!(await requireAdminAccess(req, res, root))) return
              const body = await readJson(req)
              const { base, slug } = requireKnowledgeBase(body?.kbId, root)
              const r = await kbClient.removeDocs(slug, body?.locations)
              res.end(JSON.stringify({ ok: true, kbId: base.id, ...r }))
              return
            }

            if (url === '/api/knowledge/purge' && req.method === 'POST') {
              if (!(await requireAdminAccess(req, res, root))) return
              const body = await readJson(req)
              // 彻底删除不依赖具体库：文档在实例文档池里，可被多个库挂载
              const r = await kbClient.purgeDocs(body?.locations)
              res.end(JSON.stringify({ ok: true, ...r }))
              return
            }

            if (url === '/api/knowledge/search' && req.method === 'POST') {
              const body = await readJson(req)
              // 界面用 kbId，Agent 工具用 sessionId（见 resolveKnowledgeScope 的注释）
              const { base, slug } = resolveKnowledgeScope(body, root)
              const hits = await kbClient.search(slug, body?.query, {
                topN: body?.topN,
                scoreThreshold: body?.scoreThreshold,
              })
              res.end(JSON.stringify({ ok: true, kbId: base.id, hits }))
              return
            }

            const wsDocMatch = url.match(/^\/api\/knowledge\/workspaces\/([^/]+)\/docs\/(.+)$/)
            if (wsDocMatch) {
              const rawSlug = safeDecodeKnowledgeParam(wsDocMatch[1], '知识库标识')
              const docId = safeDecodeKnowledgeParam(wsDocMatch[2], '文档标识').trim()
              if (!docId) {
                const err: any = new Error('缺少文档标识')
                err.status = 400
                throw err
              }
              if (req.method === 'GET') {
                const { base, slug } = requireKnowledgeWorkspace(rawSlug, root)
                const doc = await kbClient.getWorkspaceDoc(slug, docId)
                res.end(JSON.stringify({ ok: true, ...doc, kbId: base.id }))
                return
              }
              if (req.method === 'PUT') {
                if (!(await requireAdminAccess(req, res, root))) return
                const { base, slug } = requireKnowledgeWorkspace(rawSlug, root)
                let body: any
                try {
                  body = await readJson(req, MAX_KB_UPLOAD_BYTES)
                } catch (e: any) {
                  const msg = String(e?.message || '请求体解析失败')
                  const err: any = new Error(msg)
                  err.status = msg.includes('超过') ? 413 : 400
                  throw err
                }
                if (!body || typeof body !== 'object' || Array.isArray(body)) {
                  const err: any = new Error('请求体必须是 JSON 对象')
                  err.status = 400
                  throw err
                }
                if (typeof body.content !== 'string') {
                  const err: any = new Error('content 必须是字符串')
                  err.status = 400
                  throw err
                }
                if (
                  body.title !== undefined &&
                  body.title !== null &&
                  typeof body.title !== 'string'
                ) {
                  const err: any = new Error('title 必须是字符串')
                  err.status = 400
                  throw err
                }
                const updated = await kbClient.updateWorkspaceDoc(slug, docId, {
                  content: body.content,
                  ...(typeof body.title === 'string' ? { title: body.title } : {}),
                })
                res.end(JSON.stringify({ ok: true, ...updated, kbId: base.id }))
                return
              }
              res.statusCode = 405
              res.end(JSON.stringify({ ok: false, message: '只支持 GET / PUT' }))
              return
            }

            if (url === '/api/knowledge/doc' && req.method === 'GET') {
              const q = new URL(req.url || '', 'http://x').searchParams
              const docName = String(q.get('docName') || '')
              /*
               * 有作用域时必须先证明这份文档挂在该库里。
               *
               * 上游文档池是实例级共享的：`/v1/document/:name` 只认文件名，
               * 不认库。不加这一层，模型拿一个别的库的文件名就能读到内容 ——
               * 规格要求「工具参数无法指向其它库」，所以作用域校验放在这里，
               * 而不是靠模型自觉。没给作用域的调用（维护页按库查文档）走原路径。
               */
              const scoped = String(q.get('kbId') || '').trim() || String(q.get('sessionId') || '').trim()
              if (scoped) {
                const { slug } = resolveKnowledgeScope(
                  { kbId: q.get('kbId'), sessionId: q.get('sessionId') },
                  root,
                )
                let listed
                try {
                  listed = await kbClient.listDocs(slug)
                } catch (e: any) {
                  if (Number(e?.status) !== 404) throw e
                  const err: any = new Error('会话选定的知识库在上游已不存在：请重新选择知识库')
                  err.status = 404
                  throw err
                }
                const want = docName.includes('/') ? docName.slice(docName.lastIndexOf('/') + 1) : docName
                const hit = (listed.documents || []).find(
                  (d: any) =>
                    d.location === docName ||
                    d.location === want ||
                    (d.location || '').split('/').pop() === want ||
                    d.title === docName ||
                    d.title === want,
                )
                if (!hit) {
                  const err: any = new Error(`这份文档不在本次会话选定的知识库里：${docName}`)
                  err.status = 404
                  throw err
                }
              }
              const doc = await kbClient.readDoc(docName)
              res.end(JSON.stringify({ ok: true, ...doc }))
              return
            }

            res.statusCode = 404
            res.end(JSON.stringify({ ok: false, message: '未知的知识库接口' }))
          } catch (e: any) {
            kbFail(e)
          }
          return
        }

        // ---- 镜头语言预置导入：把内置 MP4 复制进项目素材 ----
        // 注意：这段曾嵌在 `/api/stock/` 分支里，路径永远匹配不上，
        // 于是调用方拿到 HTML 404（表现为「代理返回了非 JSON 响应」）。
        if (url === '/api/camera-lexicon/import' && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const body = await readJson(req)
            const project = safeProjectName(String(body?.project || '').trim())
            const key = String(body?.key || '').trim()
            if (!project || !key) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '需要 project 与 key' }))
              return
            }
            const { importCameraLexiconPreset } = await import('./cameraLexicon.mjs')
            const result = importCameraLexiconPreset(root, project, key)
            res.end(JSON.stringify({ ok: true, ...result }))
          } catch (e: any) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 热点发现（MediaCrawler / DTK）----
        if (url.startsWith('/api/hotspot/cover') && req.method === 'GET') {
          const parsed = new URL(url, 'http://localhost')
          await proxyHotspotCover(parsed.searchParams.get('url') || '', res)
          return
        }
        if (url === '/api/hotspot/status' && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          dbPath(resolveRoot(root))
          const hsUser = getSessionFromRequest(req)
          const hsUid = hsUser?.userId ? String(hsUser.userId) : 'local'
          const creative = applyCreativeEnvDefaults(normalizeCreativeSettings(getAppSettings().creative), process.env).settings
          res.end(JSON.stringify(hotspotStatus(root, creative.ingest?.dtk || null, hsUid)))
          return
        }
        if (url === '/api/hotspot/qr/start' && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          dbPath(resolveRoot(root))
          const body = (await readJson(req)) || {}
          const hsUser = getSessionFromRequest(req)
          const hsUid = hsUser?.userId ? String(hsUser.userId) : 'local'
          const result = await startHotspotQrLogin(root, { platform: String(body.platform || 'bili'), userId: hsUid })
          res.end(JSON.stringify(result))
          return
        }
        if (url.startsWith('/api/hotspot/qr/poll') && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          dbPath(resolveRoot(root))
          const parsed = new URL(url, 'http://localhost')
          const hsUser = getSessionFromRequest(req)
          const hsUid = hsUser?.userId ? String(hsUser.userId) : 'local'
          const result = await pollHotspotQrLogin(root, {
            sessionId: parsed.searchParams.get('sessionId') || '',
            userId: hsUid,
          })
          res.end(JSON.stringify(result))
          return
        }
        if (url === '/api/hotspot/qr/cancel' && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const body = (await readJson(req)) || {}
          const hsUser = getSessionFromRequest(req)
          const hsUid = hsUser?.userId ? String(hsUser.userId) : 'local'
          res.end(JSON.stringify(cancelHotspotQrLogin({ sessionId: String(body.sessionId || ''), userId: hsUid })))
          return
        }
        if (url.startsWith('/api/hotspot/cookie') && req.method === 'DELETE') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          dbPath(resolveRoot(root))
          const parsed = new URL(url, 'http://localhost')
          const hsUser = getSessionFromRequest(req)
          const hsUid = hsUser?.userId ? String(hsUser.userId) : 'local'
          const plat = parsed.searchParams.get('platform') || ''
          if (!plat) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, error: '缺少 platform 参数' }))
            return
          }
          res.end(JSON.stringify(deleteHotspotCookie(root, plat, hsUid)))
          return
        }
        if (url === '/api/hotspot/search' && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          dbPath(resolveRoot(root))
          const body = (await readJson(req)) || {}
          const hsUser = getSessionFromRequest(req)
          const hsUid = hsUser?.userId ? String(hsUser.userId) : 'local'
          const creative = applyCreativeEnvDefaults(normalizeCreativeSettings(getAppSettings().creative), process.env).settings
          const result =
            body.source === 'dtk'
              ? await runDtkHotspotSearch(root, { ...body, dtkConfig: creative.ingest?.dtk || null })
              : await runHotspotSearch(root, { ...body, userId: hsUid })
          res.end(JSON.stringify(result))
          return
        }
        if (url === '/api/hotspot/import' && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            dbPath(resolveRoot(root))
            const body = (await readJson(req)) || {}
            const projectName = String(body.projectName || '').trim()
            const targetUrl = String(body.url || '').trim()
            const title = String(body.title || 'hotspot-video').trim()
            if (!projectName || !targetUrl) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '缺少 projectName 或 url' }))
              return
            }
            const assetsDir = path.join(resolveRoot(root), projectName, 'assets')
            fs.mkdirSync(assetsDir, { recursive: true })
            const creative = applyCreativeEnvDefaults(normalizeCreativeSettings(getAppSettings().creative), process.env).settings
            const dtkCfg = creative.ingest?.dtk || {}
            const got = await ingestCreativeSource(
              { url: targetUrl, name: title, adapter: 'dtk' },
              { sessionId: 'hotspot', sourceId: `hotspot-${Date.now()}`, sourcesDir: assetsDir },
              {
                ...creative,
                ingest: {
                  ...creative.ingest,
                  dtk: {
                    enabled: true,
                    baseUrl: String(dtkCfg.baseUrl || process.env.DTK_BASE_URL || 'http://127.0.0.1:8000'),
                    apiKey: String(dtkCfg.apiKey || process.env.DTK_API_KEY || ''),
                  },
                },
              },
            )
            const fname = path.basename(got.file)
            const assetUrl = `/project-assets/${encodeURIComponent(projectName)}/${encodeURIComponent(fname)}`
            res.end(JSON.stringify({ ok: true, url: assetUrl, file: fname }))
          } catch (e: any) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 项目级固定音色库 ----
        if (url === '/api/voice-library' && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          const q = new URL(req.url || '', 'http://x').searchParams
          const name = String(q.get('name') || '').trim()
          if (!name) {
            res.end(JSON.stringify({ ok: true, voices: [] }))
            return
          }
          const voicesFile = path.join(resolveRoot(root), name, 'voices.json')
          try {
            const list = fs.existsSync(voicesFile) ? JSON.parse(fs.readFileSync(voicesFile, 'utf8')) : []
            res.end(JSON.stringify({ ok: true, voices: Array.isArray(list) ? list : [] }))
          } catch {
            res.end(JSON.stringify({ ok: true, voices: [] }))
          }
          return
        }
        if (url === '/api/voice-library/generate' && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          let vlibBill: ReturnType<typeof billingGuard.guardApimartAudio> | null = null
          try {
            const body = (await readJson(req)) || {}
            const projectName = String(body.projectName || '').trim()
            const sampleText = String(body.sampleText || '你好，这是固定音色参考样本。').trim()
            const reqModelKey = String(body.modelKey || body.voiceKey || '').trim()
            const reqModel = String(body.model || '').trim()
            const voiceId = String(body.voiceId || 'male-qn-qingse').trim()
            if (!projectName) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '缺少 projectName' }))
              return
            }
            const audioPick = reqModelKey || reqModel ? pickAudioModel(reqModelKey || reqModel) : pickAudioModel('')
            const pickedProvider = audioPick.provider
            const pickedEntry = audioPick.entry
            if (reqModelKey && pickedProvider && pickedProvider.kind !== 'minimax' && providerKey(pickedProvider)) {
              const voiceModel = pickedEntry?.model || reqModel || 'gpt-4o-mini-tts'
              vlibBill = billingGuard.guardApimartAudio({
                provider: pickedProvider,
                providerKind: pickedProvider.kind || '*',
                req,
                model: voiceModel,
                chars: sampleText.length,
                text: sampleText,
                projectId: projectName,
              })
              if (vlibBill?.error) {
                res.statusCode = vlibBill.error.status || 402
                res.end(JSON.stringify({ ok: false, ...vlibBill.error }))
                return
              }
              const outDir = mediaPath(root, 'voices')
              fs.mkdirSync(outDir, { recursive: true })
              const stamp = `vlib-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`
              const synth = await synthesize(sampleText, voiceId, 180, outDir, stamp, pickedEntry?.key || reqModelKey, undefined, true)
              if (vlibBill && !vlibBill.skipBilling) {
                billingGuard.finalizeApimartAudio(vlibBill, { chars: sampleText.length })
                vlibBill = null
              }
              const src = mediaPathFromUrl(root, synth.url)
              const ext = path.extname(src) || '.mp3'
              const copied = copyIntoProjectMedia(root, projectName, src, `voice-gen-${Date.now()}${ext}`)
              res.end(JSON.stringify({ ok: true, sampleUrl: copied.url, modelKey: pickedEntry?.key || reqModelKey, model: voiceModel }))
              return
            }
            const model =
              reqModel ||
              (pickedProvider?.kind === 'minimax' && pickedEntry?.model ? pickedEntry.model : '') ||
              'speech-02-hd'
            const minimaxProvider: Provider =
              pickedProvider?.kind === 'minimax'
                ? pickedProvider
                : getAppSettings().providers.find((p) => p.kind === 'minimax') || {
                    id: 'minimax',
                    label: 'MiniMax',
                    kind: 'minimax',
                    baseUrl: 'https://api.minimaxi.com/v1',
                    apiKey: '',
                  }
            const apiKey = providerKey(minimaxProvider)
            if (!apiKey) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '未配置 MINIMAX_API_KEY，无法调用在线 TTS 生成' }))
              return
            }
            vlibBill = billingGuard.guardApimartAudio({
              provider: minimaxProvider,
              providerKind: 'minimax',
              req,
              model,
              chars: sampleText.length,
              text: sampleText,
              projectId: projectName,
            })
            if (vlibBill?.error) {
              res.statusCode = vlibBill.error.status || 402
              res.end(JSON.stringify({ ok: false, ...vlibBill.error }))
              return
            }
            const minimaxBase = String(minimaxProvider?.baseUrl || 'https://api.minimaxi.com/v1').replace(/\/+$/, '')
            const ttsRes = await fetch(`${minimaxBase}/t2a_v2`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${apiKey}`,
              },
              body: JSON.stringify({
                model,
                text: sampleText,
                stream: false,
                voice_setting: { voice_id: voiceId, speed: 1.0, vol: 1.0, pitch: 0 },
                audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3' },
              }),
            })
            const ttsJson: any = await ttsRes.json()
            const hexAudio = ttsJson?.data?.audio
            if (!ttsRes.ok || !hexAudio) {
              if (vlibBill) {
                releaseApimartHold(vlibBill, 'voice_library_minimax_error')
                vlibBill = null
              }
              res.statusCode = 502
              res.end(JSON.stringify({ ok: false, message: ttsJson?.base_resp?.status_msg || 'MiniMax TTS 生成失败' }))
              return
            }
            if (vlibBill && !vlibBill.skipBilling) {
              billingGuard.finalizeApimartAudio(vlibBill, {
                chars: sampleText.length,
                response: ttsJson,
                headers: ttsRes.headers,
              })
              vlibBill = null
            }
            const assetsDir = path.join(resolveRoot(root), projectName, 'assets')
            fs.mkdirSync(assetsDir, { recursive: true })
            const fname = `voice-gen-${Date.now()}.mp3`
            fs.writeFileSync(path.join(assetsDir, fname), Buffer.from(hexAudio, 'hex'))
            const sampleUrl = `/project-assets/${encodeURIComponent(projectName)}/${encodeURIComponent(fname)}`
            res.end(JSON.stringify({ ok: true, sampleUrl, model, ...(pickedEntry?.key ? { modelKey: pickedEntry.key } : {}) }))
          } catch (e: any) {
            if (vlibBill) {
              releaseApimartHold(vlibBill, 'voice_library_exception')
              vlibBill = null
            }
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }
        if (url === '/api/voice-library/save' && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const body = (await readJson(req)) || {}
            const projectName = String(body.projectName || '').trim()
            const voiceName = String(body.name || '').trim()
            const prompt = String(body.prompt || '').trim()
            const sampleText = String(body.sampleText || '').trim()
            const dataUrl = String(body.dataUrl || '').trim()
            if (!projectName || !voiceName) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '缺少 projectName 或音色名称' }))
              return
            }
            const projDir = path.join(resolveRoot(root), projectName)
            const assetsDir = path.join(projDir, 'assets')
            fs.mkdirSync(assetsDir, { recursive: true })
            let sampleUrl = String(body.sampleUrl || '').trim()
            if (dataUrl.startsWith('data:')) {
              const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/)
              if (m) {
                const ext = m[1].includes('wav') ? '.wav' : m[1].includes('mp4') || m[1].includes('m4a') ? '.m4a' : '.mp3'
                const fname = `voice-${Date.now()}${ext}`
                fs.writeFileSync(path.join(assetsDir, fname), Buffer.from(m[2], 'base64'))
                sampleUrl = `/project-assets/${encodeURIComponent(projectName)}/${encodeURIComponent(fname)}`
              }
            }
            if (!sampleUrl) {
              const ttsKey = String(process.env.APIMART_API_KEY || process.env.MINIMAX_API_KEY || '').trim()
              if (!ttsKey) {
                res.statusCode = 400
                res.end(
                  JSON.stringify({
                    ok: false,
                    message: '未上传参考干声且未配置在线 TTS Key，请先上传干声或在设置页配置配音引擎 Key',
                  }),
                )
                return
              }
            }
            const voicesFile = path.join(projDir, 'voices.json')
            const list = fs.existsSync(voicesFile) ? JSON.parse(fs.readFileSync(voicesFile, 'utf8')) : []
            const arr = Array.isArray(list) ? list : []
            const entry = {
              id: `voice-${Date.now()}`,
              name: voiceName,
              prompt,
              sampleText,
              sampleUrl,
              createdAt: new Date().toISOString(),
            }
            arr.unshift(entry)
            fs.writeFileSync(voicesFile, JSON.stringify(arr, null, 2), 'utf8')
            res.end(JSON.stringify({ ok: true, voice: entry, voices: arr }))
          } catch (e: any) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }
        if (url === '/api/voice-library/delete' && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const body = (await readJson(req)) || {}
            const projectName = String(body.projectName || '').trim()
            const id = String(body.id || '').trim()
            if (!projectName || !id) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '缺少 projectName 或 id' }))
              return
            }
            const voicesFile = path.join(resolveRoot(root), projectName, 'voices.json')
            const list = fs.existsSync(voicesFile) ? JSON.parse(fs.readFileSync(voicesFile, 'utf8')) : []
            const next = (Array.isArray(list) ? list : []).filter((v: any) => v?.id !== id)
            fs.writeFileSync(voicesFile, JSON.stringify(next, null, 2), 'utf8')
            res.end(JSON.stringify({ ok: true, voices: next }))
          } catch (e: any) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }
        if (url === '/api/voice-library/export' && req.method === 'GET') {
          try {
            const q = new URL(req.url || '', 'http://x').searchParams
            const projectName = String(q.get('name') || '').trim()
            const id = String(q.get('id') || '').trim()
            const fmt = String(q.get('format') || 'mp3').trim().toLowerCase()
            if (!['mp3', 'wav', 'm4a', 'ogg', 'flac'].includes(fmt)) {
              res.statusCode = 400
              res.end('不支持的导出格式')
              return
            }
            const voicesFile = path.join(resolveRoot(root), projectName, 'voices.json')
            const list = fs.existsSync(voicesFile) ? JSON.parse(fs.readFileSync(voicesFile, 'utf8')) : []
            const found = (Array.isArray(list) ? list : []).find((v: any) => v?.id === id)
            const sampleUrl = String(found?.sampleUrl || '')
            const srcFile = sampleUrl
              ? path.join(resolveRoot(root), projectName, 'assets', decodeURIComponent(path.basename(sampleUrl.split('?')[0])))
              : ''
            if (!srcFile || !fs.existsSync(srcFile)) {
              res.statusCode = 404
              res.end('音色音频文件不存在')
              return
            }
            const safeName = String(found?.name || id).replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]+/g, '_')
            const outFile = path.join(os.tmpdir(), `voice-export-${Date.now()}.${fmt}`)
            const ffmpegBin = String(process.env.FFMPEG_PATH || path.join(path.dirname(process.execPath), 'ffmpeg'))
            const { execFileSync } = await import('node:child_process')
            execFileSync(ffmpegBin, ['-y', '-i', srcFile, outFile], { stdio: 'ignore', timeout: 30_000 })
            const buf = fs.readFileSync(outFile)
            try { fs.unlinkSync(outFile) } catch { /* ignore */ }
            res.setHeader('Content-Type', 'application/octet-stream')
            res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(`${safeName}.${fmt}`)}"`)
            res.end(buf)
          } catch (e: any) {
            res.statusCode = 500
            res.end(e?.message || String(e))
          }
          return
        }

        // ---- 项目可用素材（给素材卡选地址用，免手填）----
        if (url === '/api/media') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const q = new URL(req.url || '', 'http://x').searchParams
            const name = q.get('name') || ''
            const scan = (dir: string, exts: RegExp, limit: number) => {
              const full = mediaPath(root, dir)
              if (!fs.existsSync(full)) return []
              return fs
                .readdirSync(full)
                .filter((f) => exts.test(f))
                .map((f) => {
                  const st = fs.statSync(path.join(full, f))
                  return { name: f, url: `/${dir}/${f}`, size: st.size, mtime: st.mtimeMs }
                })
                .sort((a, b) => b.mtime - a.mtime)
                .slice(0, limit)
            }
            let projectImages: ReturnType<typeof scan> = []
            if (name) {
              try {
                projectImages = listProjectImages(root, name, 120)
              } catch {
                projectImages = []
              }
            }
            const images = [...projectImages, ...scan('generated', /\.(png|jpe?g|webp)$/i, 120)]
              .sort((a, b) => b.mtime - a.mtime)
              .slice(0, 120)
            let projectVideos: ReturnType<typeof scan> = []
            if (name) {
              try {
                const pAssetsDir = path.join(resolveRoot(root), name, 'assets')
                if (fs.existsSync(pAssetsDir)) {
                  projectVideos = fs
                    .readdirSync(pAssetsDir)
                    .filter((f) => /\.(mp4|mov|webm)$/i.test(f))
                    .map((f) => {
                      const st = fs.statSync(path.join(pAssetsDir, f))
                      return {
                        name: f,
                        url: `/project-assets/${encodeURIComponent(name)}/${encodeURIComponent(f)}`,
                        size: st.size,
                        mtime: st.mtimeMs,
                      }
                    })
                }
              } catch {
                projectVideos = []
              }
            }
            const videos = [...projectVideos, ...scan('videos', /\.(mp4|mov|webm)$/i, 60)]
              .sort((a, b) => b.mtime - a.mtime)
              .slice(0, 60)
            let assets: unknown[] = []
            if (name) {
              try {
                const proj = readProject(resolveRoot(root), name)
                assets = proj.assets ?? []
              } catch {
                assets = []
              }
            }
            res.end(JSON.stringify({ ok: true, images, videos, assets }))
          } catch (e: any) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e), images: [], videos: [], assets: [] }))
          }
          return
        }

        // ---- 保存前端生成的图片（俯视调度图等 dataURL）----
        if (url === '/api/save-image') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          try {
            const body = await readJson(req)
            const dataUrl = String(body.dataUrl || '')
            const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/)
            if (!m) throw new Error('dataUrl 格式不对')
            const ext = m[1] === 'jpeg' ? 'jpg' : m[1]
            const prefix = String(body.prefix || 'sheet').replace(/[^a-z0-9-]/gi, '') || 'sheet'
            const bytes = Buffer.from(m[2], 'base64')
            if (bytes.length > MAX_REF_BYTES) throw new Error('图片超过 30MB，无法保存')
            const projectName = String(body.project || '').trim()
            if (projectName) {
              const saved = saveProjectImage(root, safeProjectName(projectName), bytes, ext, prefix)
              res.end(JSON.stringify({ ok: true, url: saved.url }))
              return
            }
            const dir = mediaPath(root, 'generated')
            fs.mkdirSync(dir, { recursive: true })
            const name = `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`
            fs.writeFileSync(path.join(dir, name), bytes)
            res.end(JSON.stringify({ ok: true, url: `/generated/${name}` }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 已生成的视频列表（给「挂载已有视频」用）----
        if (url === '/api/videos') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const dir = mediaPath(root, 'videos')
            const list = fs.existsSync(dir)
              ? fs
                  .readdirSync(dir)
                  .filter((f) => /\.(mp4|mov|webm)$/i.test(f))
                  .map((f) => {
                    const st = fs.statSync(path.join(dir, f))
                    return { name: f, url: `/videos/${f}`, size: st.size, mtime: st.mtimeMs }
                  })
                  .sort((a, b) => b.mtime - a.mtime)
                  .slice(0, 80)
              : []
            res.end(JSON.stringify({ ok: true, videos: list }))
          } catch (e: any) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e), videos: [] }))
          }
          return
        }

        // ---- 可用音色 ----
        if (url === '/api/voices') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const q = new URL(req.url || '', 'http://x').searchParams
            const list = await listVoices(q.get('modelKey') || q.get('voiceKey') || q.get('model') || '', q.get('refresh') === '1')
            res.end(JSON.stringify({ ok: true, ...list }))
          } catch (e) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: (e as Error).message, voices: [] }))
          }
          return
        }

        // ---- 台词配音 ----
        // ---- Phase 2：参考媒体上传统一收口（/api/uploads/images、/api/uploads/videos）----
        if (url === '/api/uploads/images' || url === '/api/uploads/videos') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          try {
            const body = await readJson(req)
            const settings = getAppSettings()
            const apimartProvider =
              settings.providers.find((p) => p.kind === 'apimart' && p.id === String(body.providerId || '')) ||
              settings.providers.find((p) => p.kind === 'apimart')
            if (!apimartProvider) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, kind: 'no-provider', message: '未配置 APIMart 渠道' }))
              return
            }
            const decision = billingDecision(apimartProvider, req)
            if (decision?.error) {
              res.statusCode = decision.error.status
              res.end(JSON.stringify({ ok: false, ...decision.error }))
              return
            }
            const apiKey = providerKey(apimartProvider)
            if (!apiKey) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, kind: 'missing-key', message: missingKeyMessage(apimartProvider) }))
              return
            }
            let bytes: Buffer | null = null
            let mime = String(body.mimeType || body.mime || '').trim()
            const filename = String(body.filename || '').trim()
            if (typeof body.dataUrl === 'string' && body.dataUrl.startsWith('data:')) {
              const m = body.dataUrl.match(/^data:([^;]+);base64,(.+)$/s)
              if (m) {
                mime = mime || m[1]
                bytes = Buffer.from(m[2], 'base64')
              }
            } else if (typeof body.base64 === 'string' && body.base64.trim()) {
              bytes = Buffer.from(body.base64.trim(), 'base64')
            } else if (typeof body.ref === 'string' && body.ref.trim()) {
              const local = mediaPathFromUrl(root, body.ref.trim())
              if (fs.existsSync(local)) bytes = fs.readFileSync(local)
            }
            if (!bytes || !bytes.length) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '缺少待上传的媒体内容（dataUrl / base64 / ref）' }))
              return
            }
            const baseUrl = resolveApimartBaseUrl(apimartProvider.baseUrl)
            const uploaded =
              url === '/api/uploads/images'
                ? await uploadApimartImage({
                    baseUrl,
                    apiKey,
                    buffer: bytes,
                    mime: mime || 'image/jpeg',
                    filename: filename || 'image.jpg',
                  })
                : await uploadApimartVideo({
                    baseUrl,
                    apiKey,
                    buffer: bytes,
                    mime: mime || 'video/mp4',
                    filename: filename || 'video.mp4',
                  })
            res.end(JSON.stringify({ ok: true, ...uploaded }))
          } catch (e) {
            const err = e as any
            res.statusCode = err?.status && err.status >= 400 && err.status < 600 ? err.status : 500
            res.end(JSON.stringify({ ok: false, kind: err?.kind || 'upload', message: err?.message || String(e) }))
          }
          return
        }

        // ---- Phase 2：视频分析统一收口（/api/video/analyze）----
        if (url === '/api/video/analyze') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          let apimartAnalyzeBill: any = null
          try {
            const body = await readJson(req)
            const prompt = String(body.prompt || '').trim()
            const messages = Array.isArray(body.messages) ? body.messages : null
            if (!prompt && (!messages || !messages.length)) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '缺少分析提示词（prompt 或 messages）' }))
              return
            }
            const reqModelKey = String(body.modelKey || '').trim()
            const reqModel = String(body.model || '').trim()
            const picked = pickVideoAnalyzeModel(reqModelKey, reqModel)
            if (picked.error || !picked.provider || !picked.entry) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  kind: picked.error || 'no-model',
                  message:
                    picked.error === 'model-key-not-found'
                      ? `模型表里找不到可用的视频分析模型「${reqModelKey || reqModel}」`
                      : '未配置可用的视频分析/视觉模型',
                }),
              )
              return
            }
            const { provider, entry } = picked
            const model = entry.model
            apimartAnalyzeBill = guardApimartVision({ provider, providerKind: provider.kind || '*', req, model, body })
            if (apimartAnalyzeBill?.error) {
              res.statusCode = apimartAnalyzeBill.error.status
              res.end(JSON.stringify({ ok: false, ...apimartAnalyzeBill.error }))
              return
            }
            const apiKey = providerKey(provider)
            if (!apiKey) {
              if (apimartAnalyzeBill && !apimartAnalyzeBill.skipBilling) releaseApimartHold(apimartAnalyzeBill)
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, kind: 'missing-key', message: missingKeyMessage(provider) }))
              return
            }
            const baseUrl = providerBaseUrl(provider)
            const contentParts: any[] = []
            if (prompt) contentParts.push({ type: 'text', text: prompt })
            const frames = Array.isArray(body.frames) ? body.frames : []
            for (const f of frames) {
              const imgUrl = typeof f === 'string' ? f : String(f?.url || '')
              if (imgUrl) contentParts.push({ type: 'image_url', image_url: { url: imgUrl } })
            }
            const reqMessages = messages || [{ role: 'user', content: contentParts.length ? contentParts : prompt }]
            const fetchFn = provider.kind === 'apimart' ? getApimartFetch() : fetch
            const upstream = await fetchFn(`${baseUrl}/chat/completions`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${apiKey}`,
              },
              body: JSON.stringify({
                model,
                messages: reqMessages,
                ...(Number(body.maxTokens) > 0 ? { max_tokens: Math.floor(Number(body.maxTokens)) } : {}),
                stream: false,
              }),
            })
            const rawText = await upstream.text()
            if (!upstream.ok) {
              if (apimartAnalyzeBill && !apimartAnalyzeBill.skipBilling) releaseApimartHold(apimartAnalyzeBill)
              res.statusCode = upstream.status
              res.end(JSON.stringify({ ok: false, kind: 'upstream', message: rawText.slice(0, 400) }))
              return
            }
            const parsed = parseChatBody(rawText, upstream.headers.get('content-type') || '')
            const data = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed
            const textOut = String(data?.choices?.[0]?.message?.content || '')
            const usage = data?.usage || parsed?.usage || null
            if (apimartAnalyzeBill && !apimartAnalyzeBill.skipBilling) {
              finalizeApimartVision(apimartAnalyzeBill, usage, {
                response: data,
                headers: upstream.headers,
                outputText: textOut,
              })
              apimartAnalyzeBill = null
            }
            res.end(
              JSON.stringify({
                ok: true,
                text: textOut,
                model,
                modelKey: entry.key,
                modelLabel: entry.label,
                provider: provider.label || provider.kind,
                usage,
              }),
            )
          } catch (e) {
            if (apimartAnalyzeBill && !apimartAnalyzeBill.skipBilling) {
              try {
                releaseApimartHold(apimartAnalyzeBill)
              } catch {
                /* ignore */
              }
            }
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: (e as Error)?.message || String(e) }))
          }
          return
        }

        // provider 目前只有 macOS 内置 say（ElevenLabs 需要 belt CLI + 账号，当前环境没有）。
        // 换引擎只需重写 synthesize()：接 ElevenLabs 时改成
        //   belt app run elevenlabs/text-to-dialogue --input '{"segments":[{"text":...,"voice":...}]}'
        if (url === '/api/voice') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          try {
            const body = await readJson(req)
            const text = String(body.text || '').trim()
            const hasLines = Array.isArray(body.lines) && body.lines.length > 0
            if (!text && !hasLines) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '台词为空' }))
              return
            }
            if (text.length > 400) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '单句台词过长（上限 400 字）' }))
              return
            }
            const voiceKey = String(body.modelKey || body.voiceKey || body.model || '').trim()
            const voice = String(body.voice || 'Tingting')
            const rate = Math.min(260, Math.max(110, Number(body.rate) || 180))
            const stamp = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
            const sampleProject = String(body.project || '').trim()
            const lines = Array.isArray(body.lines) ? body.lines.slice(0, 12) : []

            // /api/voice 配音计费守卫：覆盖单句与多说话人 lines[] 单句覆盖 modelKey 的 APIMart 调用
            const apimartVoiceBills: Array<{ ctx: any; chars: number }> = []
            const releaseVoiceBilling = (reason = 'voice_failed') => {
              while (apimartVoiceBills.length > 0) {
                const item = apimartVoiceBills.pop()
                if (item?.ctx && !item.ctx.skipBilling) {
                  try {
                    releaseApimartHold(item.ctx, reason)
                  } catch {
                    /* 释放失败不掩盖原错误 */
                  }
                }
              }
            }
            const settleVoiceBilling = () => {
              const pending = apimartVoiceBills.splice(0, apimartVoiceBills.length)
              for (const item of pending) {
                if (!item?.ctx || item.ctx.skipBilling) continue
                billingGuard.finalizeApimartAudio(item.ctx, { chars: item.chars })
              }
            }

            if (lines.length > 0) {
              // 按 (provider, model) 聚合每一句实际走平台托管渠道的文本，覆盖 apimart / minimax / elevenlabs / volc-tts 等全部托管渠道
              const grouped = new Map<string, { provider: any; model: string; texts: string[]; chars: number }>()
              for (let i = 0; i < lines.length; i++) {
                const t = String(lines[i]?.text || '').trim()
                if (!t) continue
                if (t.length > 400) {
                  res.statusCode = 400
                  res.end(JSON.stringify({ ok: false, message: `第 ${i + 1} 句台词过长（上限 400 字）` }))
                  return
                }
                const lineModelKey = String(lines[i]?.modelKey || lines[i]?.voiceKey || lines[i]?.model || voiceKey || '').trim()
                const linePick = pickAudioModel(lineModelKey)
                if (linePick.provider) {
                  const lineModel = linePick.entry?.model || 'gpt-4o-mini-tts'
                  const gKey = `${linePick.provider.id || linePick.provider.kind || 'audio'}::${lineModel}`
                  const cur = grouped.get(gKey) || { provider: linePick.provider, model: lineModel, texts: [], chars: 0 }
                  cur.texts.push(t)
                  cur.chars += t.length
                  grouped.set(gKey, cur)
                }
              }
              for (const group of grouped.values()) {
                const bill = billingGuard.guardApimartAudio({
                  provider: group.provider,
                  providerKind: group.provider?.kind || '*',
                  req,
                  model: group.model,
                  chars: group.chars,
                  text: group.texts.join('\n'),
                  projectId: sampleProject,
                })
                if (bill?.error) {
                  releaseVoiceBilling('voice_guard_rejected')
                  res.statusCode = bill.error.status || 402
                  res.end(JSON.stringify({ ok: false, ...bill.error }))
                  return
                }
                apimartVoiceBills.push({ ctx: bill, chars: group.chars })
              }
            } else {
              const voicePick = pickAudioModel(voiceKey)
              if (voicePick.provider) {
                const voiceModel = voicePick.entry?.model || 'gpt-4o-mini-tts'
                const bill = billingGuard.guardApimartAudio({
                  provider: voicePick.provider,
                  providerKind: voicePick.provider?.kind || '*',
                  req,
                  model: voiceModel,
                  chars: text.length,
                  text,
                  projectId: sampleProject,
                })
                if (bill?.error) {
                  res.statusCode = bill.error.status || 402
                  res.end(JSON.stringify({ ok: false, ...bill.error }))
                  return
                }
                apimartVoiceBills.push({ ctx: bill, chars: text.length })
              }
            }

            const attachProjectAudio = async (url: string) => {
              if (!sampleProject) return url
              const source = mediaPathFromUrl(root, url)
              const ext = path.extname(source) || '.mp3'
              const copied = copyIntoProjectMedia(root, sampleProject, source, `voice-sample-${stamp}${ext}`)
              return copied.url
            }

            try {
              await ensureFf()
              const t0 = Date.now()
              const outDir = mediaPath(root, 'voices')
              fs.mkdirSync(outDir, { recursive: true })

              // 一镜多说话人：每行各自合成，再拼成一条音轨
              if (lines.length > 0) {
                const parts: { file: string; seconds: number; engine: string }[] = []
                const applied = new Set<string>()
                const unsupported = new Set<string>()
                for (let i = 0; i < lines.length; i++) {
                  const t = String(lines[i]?.text || '').trim()
                  if (!t) continue
                  if (t.length > 400) throw new Error(`第 ${i + 1} 句台词过长（上限 400 字）`)
                  const v = String(lines[i]?.voice || voice)
                  const r = Math.min(260, Math.max(110, Number(lines[i]?.rate) || rate))
                  const lineModelKey = String(lines[i]?.modelKey || lines[i]?.voiceKey || lines[i]?.model || voiceKey || '').trim()
                  const one = await synthesize(t, v, r, outDir, `${stamp}-${i}`, lineModelKey, lines[i], true)
                  for (const k of one.applied ?? []) applied.add(k)
                  for (const k of one.unsupported ?? []) unsupported.add(k)
                  parts.push({
                    file: mediaPathFromUrl(root, one.url),
                    seconds: one.seconds,
                    engine: one.engine,
                  })
                }
                if (parts.length === 0) throw new Error('没有可配音的台词')

                if (parts.length === 1) {
                  const only = parts[0]
                  settleVoiceBilling()
                  res.end(
                    JSON.stringify({
                      ok: true,
                      url: `/${path.relative(resolveMediaRoot(root), only.file).split(path.sep).join('/')}`,
                      engine: only.engine,
                      seconds: only.seconds,
                      lines: 1,
                      applied: [...applied],
                      unsupported: [...unsupported],
                      elapsed: Date.now() - t0,
                    }),
                  )
                  return
                }

                // 重编码拼接：不同 provider 的容器/编码可能不一样，直接 -c copy 会炸
                const merged = path.join(outDir, `${stamp}-mix.m4a`)
                const args: string[] = ['-y']
                for (const pt of parts) args.push('-i', pt.file)
                const streams = parts.map((_, i) => `[${i}:a]`).join('')
                args.push(
                  '-filter_complex',
                  `${streams}concat=n=${parts.length}:v=0:a=1[a]`,
                  '-map', '[a]', '-c:a', 'aac', '-b:a', '128k', '-ar', '48000',
                  merged,
                )
                await runFfmpeg(args)
                const total = await probeDuration(merged)
                settleVoiceBilling()
                res.end(
                  JSON.stringify({
                    ok: true,
                    url: `/voices/${path.basename(merged)}`,
                    engine: parts[0].engine,
                    seconds: total,
                    lines: parts.length,
                    applied: [...applied],
                    unsupported: [...unsupported],
                    elapsed: Date.now() - t0,
                  }),
                )
                return
              }

              const result = await synthesize(text, voice, rate, outDir, stamp, voiceKey, body.performance, true)
              const finalUrl = await attachProjectAudio(result.url)
              settleVoiceBilling()
              res.end(
                JSON.stringify({
                  ok: true,
                  url: finalUrl,
                  engine: result.engine,
                  seconds: result.seconds,
                  applied: result.applied ?? [],
                  unsupported: result.unsupported ?? [],
                  elapsed: Date.now() - t0,
                }),
              )
            } catch (voiceErr) {
              releaseVoiceBilling('voice_synth_failed')
              throw voiceErr
            }
          } catch (e) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: (e as Error).message }))
          }
          return
        }

        // ---- 按字幕时间码生成配音音轨 ----
        // 间隔不是参数：每句 adelay 到自己的 startMs，句间空白自然形成。
        // cue 解析与滤镜拼装在 server/voice-timeline.mjs（纯函数，可无网断言）。
        if (url === '/api/voice-timeline' && req.method === 'POST') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const body = await readJson(req)
            const rawCues = Array.isArray(body.cues) ? body.cues : Array.isArray(body.lines) ? body.lines : body.cues
            const norm = normalizeTimedCues(rawCues)
            if (!norm.ok) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: norm.error }))
              return
            }
            const cues = norm.cues
            const topModelKey = String(body.modelKey || body.voiceKey || body.model || '').trim()
            const topPick = pickAudioModel(topModelKey)
            const rate = Math.min(260, Math.max(110, Number(body.rate) || 180))
            const sampleProject = String(body.project || '').trim()
            const stamp = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`

            // /api/voice-timeline 配音计费守卫：同时覆盖顶层 modelKey/voiceKey 与单句 cues[]/lines[].modelKey 覆盖
            const timelineBills: Array<{ ctx: any; chars: number }> = []
            const releaseTimelineBilling = (reason = 'voice_timeline_failed') => {
              while (timelineBills.length > 0) {
                const item = timelineBills.pop()
                if (item?.ctx && !item.ctx.skipBilling) {
                  try {
                    releaseApimartHold(item.ctx, reason)
                  } catch {
                    /* 释放失败不掩盖原错误 */
                  }
                }
              }
            }
            const settleTimelineBilling = () => {
              const pending = timelineBills.splice(0, timelineBills.length)
              for (const item of pending) {
                if (!item?.ctx || item.ctx.skipBilling) continue
                billingGuard.finalizeApimartAudio(item.ctx, { chars: item.chars })
              }
            }

            const grouped = new Map<string, { provider: any; model: string; texts: string[]; chars: number }>()
            const resolvedCueModels: Array<{ modelKey: string; pick: ReturnType<typeof pickAudioModel> }> = []
            for (const cue of cues) {
              const cueModelKey = String(cue.modelKey || topModelKey || '').trim()
              const cuePick = pickAudioModel(cueModelKey)
              const effectiveKey = cuePick.entry?.key || cueModelKey
              resolvedCueModels.push({ modelKey: effectiveKey, pick: cuePick })
              const t = String(cue.text || '').trim()
              if (cuePick.provider && t) {
                const lineModel = cuePick.entry?.model || 'gpt-4o-mini-tts'
                const gKey = `${cuePick.provider.id || cuePick.provider.kind || 'audio'}::${lineModel}`
                const cur = grouped.get(gKey) || { provider: cuePick.provider, model: lineModel, texts: [], chars: 0 }
                cur.texts.push(t)
                cur.chars += t.length
                grouped.set(gKey, cur)
              }
            }
            for (const group of grouped.values()) {
              const bill = billingGuard.guardApimartAudio({
                provider: group.provider,
                providerKind: group.provider?.kind || '*',
                req,
                model: group.model,
                chars: Math.max(1, group.chars),
                text: group.texts.join('\n'),
                projectId: sampleProject,
              })
              if (bill?.error) {
                releaseTimelineBilling('voice_timeline_guard_rejected')
                res.statusCode = bill.error.status || 402
                res.end(JSON.stringify({ ok: false, ...bill.error }))
                return
              }
              timelineBills.push({ ctx: bill, chars: Math.max(1, group.chars) })
            }

            try {
              await ensureFf()
              const t0 = Date.now()
              const outDir = mediaPath(root, 'voices')
              fs.mkdirSync(outDir, { recursive: true })

              // 逐句合成：任一句失败即抛出，此时还没有写任何输出文件
              const { files, audioSecs } = await synthesizeTimedCues(cues, async (cue, i) => {
                const lineMeta = resolvedCueModels[i]
                const linePick = lineMeta?.pick || topPick
                const lineModelKey = lineMeta?.modelKey || topModelKey
                // 没带音色时不要塞一个具体名字：各渠道有自己的默认音色。
                // 只有回落到 macOS say 时才需要一个名字（否则 say -v "" 直接失败）。
                const useSayFallback = !linePick.provider || !providerKey(linePick.provider)
                const lineDefaultVoice = useSayFallback ? 'Tingting' : ''
                const voice = String(cue.voice || body.voice || '').trim() || lineDefaultVoice
                const one = await synthesize(
                  cue.text,
                  voice,
                  rate,
                  outDir,
                  `${stamp}-${i}`,
                  lineModelKey,
                  cue.performance || body.performance || undefined,
                  Boolean(voice),
                )
                return { file: mediaPathFromUrl(root, one.url), seconds: one.seconds }
              })

              const { filterComplex, totalSec } = buildTimedMixFilter(cues, audioSecs)
              const merged = path.join(outDir, `${stamp}-timeline.m4a`)
              const args: string[] = ['-y']
              for (const f of files) args.push('-i', f)
              args.push(
                '-filter_complex',
                filterComplex,
                '-map', '[aout]',
                '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
                merged,
              )
              await runFfmpeg(args)

              const overflow = computeTimelineOverflow(cues, audioSecs)
              const seconds = totalSec || (await probeDuration(merged))
              let outUrl = ''
              if (sampleProject) {
                const saved = saveProjectMedia(root, sampleProject, fs.readFileSync(merged), {
                  ext: 'm4a',
                  prefix: 'voice-timeline',
                })
                outUrl = saved.url
              } else {
                outUrl = `/voices/${path.basename(merged)}`
              }
              settleTimelineBilling()
              res.end(
                JSON.stringify({
                  ok: true,
                  url: outUrl,
                  seconds,
                  cueCount: cues.length,
                  modelKey: topPick.entry?.key || topModelKey,
                  cueModelKeys: resolvedCueModels.map((x) => x.modelKey),
                  audioSecs: audioSecs.map((s) => Math.round((Number(s) || 0) * 1000) / 1000),
                  overflow,
                  elapsed: Date.now() - t0,
                }),
              )
            } catch (timelineErr) {
              releaseTimelineBilling('voice_timeline_failed')
              throw timelineErr
            }
          } catch (e) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: (e as Error).message }))
          }
          return
        }

        // ---- 时间码配音音轨导出（多格式转码 + 9:16 字幕 MP4）----
        if (url === '/api/voice-timeline/export' && (req.method === 'GET' || req.method === 'POST')) {
          try {
            let ref = ''
            let fmt = 'mp3'
            let rawName = 'voice-timeline'
            let srtBody = ''
            if (req.method === 'POST') {
              const body = await readJson(req)
              ref = String(body.url || '').trim()
              fmt = String(body.format || 'mp3').trim().toLowerCase()
              rawName = String(body.name || 'voice-timeline')
              srtBody = String(body.srtBody || '').trim()
            } else {
              const q = new URL(req.url || '', 'http://x').searchParams
              ref = String(q.get('url') || '').trim()
              fmt = String(q.get('format') || 'mp3').trim().toLowerCase()
              rawName = String(q.get('name') || 'voice-timeline')
            }
            if (!['mp3', 'wav', 'm4a', 'ogg', 'flac', 'mp4'].includes(fmt)) {
              res.statusCode = 400
              res.end('不支持的导出格式')
              return
            }
            const srcFile = localFileForRef(ref, root)
            if (!srcFile) {
              res.statusCode = 404
              res.end('音轨文件不存在')
              return
            }
            await ensureFf()
            const stamp = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
            const outFile = path.join(os.tmpdir(), `voice-timeline-export-${stamp}.${fmt}`)
            let srtFile = ''
            let ffArgs: string[]
            if (fmt === 'mp4') {
              const W = 1080
              const H = 1920
              if (srtBody) {
                srtFile = path.join(os.tmpdir(), `voice-timeline-export-${stamp}.srt`)
                fs.writeFileSync(srtFile, srtBody.replace(/^\uFEFF/, '') + '\n', 'utf8')
              }
              if (srtFile && FF?.ass) {
                const fontSize = 6
                const fontName = FF.font || 'PingFang SC'
                const style =
                  `FontName=${fontName},FontSize=${fontSize},` +
                  `PrimaryColour=&H00FCF8F4,OutlineColour=&H80000000,BackColour=&H66000000,` +
                  `BorderStyle=1,Outline=1,Shadow=0,Spacing=0,` +
                  `Alignment=2,MarginV=10,MarginL=16,MarginR=16`
                const vf =
                  `subtitles=filename=${filtQuote(srtFile)}:` +
                  `original_size=${W}x${H}:force_style=${filtQuote(style)}`
                ffArgs = [
                  '-y',
                  '-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=24`,
                  '-i', srcFile,
                  '-vf', vf,
                  '-c:v', 'libx264', '-tune', 'stillimage', '-pix_fmt', 'yuv420p',
                  '-c:a', 'aac', '-b:a', '192k',
                  '-shortest',
                  '-movflags', '+faststart',
                  outFile,
                ]
              } else if (srtFile) {
                ffArgs = [
                  '-y',
                  '-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=24`,
                  '-i', srcFile,
                  '-i', srtFile,
                  '-c:v', 'libx264', '-tune', 'stillimage', '-pix_fmt', 'yuv420p',
                  '-c:a', 'aac', '-b:a', '192k',
                  '-c:s', 'mov_text',
                  '-shortest',
                  '-movflags', '+faststart',
                  outFile,
                ]
              } else {
                ffArgs = [
                  '-y',
                  '-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=24`,
                  '-i', srcFile,
                  '-c:v', 'libx264', '-tune', 'stillimage', '-pix_fmt', 'yuv420p',
                  '-c:a', 'aac', '-b:a', '192k',
                  '-shortest',
                  '-movflags', '+faststart',
                  outFile,
                ]
              }
            } else {
              ffArgs = ['-y', '-i', srcFile, outFile]
            }
            await runFfmpeg(ffArgs)
            const buf = fs.readFileSync(outFile)
            try {
              fs.unlinkSync(outFile)
              if (srtFile) fs.unlinkSync(srtFile)
            } catch {
              /* 临时文件清理失败不影响下载 */
            }
            const safeName = rawName
              .replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]+/g, '_')
              .slice(0, 60)
            res.setHeader('Content-Type', fmt === 'mp4' ? 'video/mp4' : 'application/octet-stream')
            res.setHeader(
              'Content-Disposition',
              `attachment; filename="${encodeURIComponent(`${safeName}.${fmt}`)}"`,
            )
            res.end(buf)
          } catch (e) {
            res.statusCode = 500
            res.end((e as Error)?.message || String(e))
          }
          return
        }

        // ---- 音乐与音效工坊：统一音乐生成 / Suno 音效 / AI 歌词（APIMart Flow Music + Suno V6/V6.1）----
        const resolveApimartMusicTarget = (
          body: Record<string, unknown>,
          opts: { defaultEngine?: 'flowmusic' | 'suno'; requireSuno?: boolean } = {},
        ): {
          provider?: Provider
          entry?: ModelEntry
          engine: 'flowmusic' | 'suno'
          billingModel: 'flowmusic' | 'suno'
          error?: { status: number; message: string }
        } => {
          const settings = getAppSettings()
          const modelKey = String(body.modelKey || body.model || '').trim()
          const reqEngine = String(body.engine || body.providerEngine || '').trim().toLowerCase()
          const explicitEngine: 'flowmusic' | 'suno' | '' =
            reqEngine === 'suno' || reqEngine === 'ai-music'
              ? 'suno'
              : reqEngine === 'flowmusic' || reqEngine === 'flow-music' || reqEngine === 'lyria'
                ? 'flowmusic'
                : ''

          let entry: ModelEntry | undefined
          let provider: Provider | undefined
          if (modelKey) {
            entry =
              settings.models.find((m) => m.key === modelKey) ||
              settings.models.find((m) => String(m.model || '').toLowerCase() === modelKey.toLowerCase())
            if (entry) {
              provider = settings.providers.find((p) => p.id === entry!.provider)
              if (provider?.kind !== 'apimart') {
                return {
                  engine: 'flowmusic',
                  billingModel: 'flowmusic',
                  error: { status: 400, message: '音乐与音效生成仅支持 APIMart 渠道（Flow Music / Suno）' },
                }
              }
              const entryModel = String(entry.model || '').trim()
              const entryEngine = musicEngineFor(entryModel)
              const isMusic =
                Boolean((entry as { features?: { music?: boolean } })?.features?.music) || entryEngine !== 'unknown'
              if (!isMusic) {
                return {
                  engine: 'flowmusic',
                  billingModel: 'flowmusic',
                  error: { status: 400, message: '所选模型不是音乐模型（请选择 Flow Music 或 Suno AI Music）' },
                }
              }
              const resolvedEngine: 'flowmusic' | 'suno' =
                opts.requireSuno ? 'suno' : explicitEngine || (entryEngine === 'suno' ? 'suno' : 'flowmusic')
              return { provider, entry, engine: resolvedEngine, billingModel: resolvedEngine }
            }
          }

          // 未命中显式条目时：按引擎查找已配置模型，或直接解析已启用的 APIMart 渠道
          const inferredFromKey = modelKey ? musicEngineFor(modelKey) : 'unknown'
          const targetEngine: 'flowmusic' | 'suno' = opts.requireSuno
            ? 'suno'
            : explicitEngine ||
              (inferredFromKey !== 'unknown' ? inferredFromKey : opts.defaultEngine || 'flowmusic')

          const matchedModel = settings.models.find((m) => {
            const p = settings.providers.find((x) => x.id === m.provider)
            if (!p || p.kind !== 'apimart') return false
            return musicEngineFor(m.model) === targetEngine
          })
          if (matchedModel) {
            provider = settings.providers.find((p) => p.id === matchedModel.provider)
            return { provider, entry: matchedModel, engine: targetEngine, billingModel: targetEngine }
          }

          // 兼容历史 pickModel('audio') 回退：只在未显式指定未知模型时回退到 APIMart 渠道
          if (modelKey && inferredFromKey === 'unknown') {
            const picked = pickModel('audio', modelKey)
            if (picked.provider?.kind === 'apimart' && picked.entry) {
              const em = musicEngineFor(picked.entry.model)
              const isMusic = Boolean((picked.entry as { features?: { music?: boolean } })?.features?.music) || em !== 'unknown'
              if (isMusic) {
                const eng: 'flowmusic' | 'suno' = opts.requireSuno ? 'suno' : em === 'suno' ? 'suno' : 'flowmusic'
                return { provider: picked.provider, entry: picked.entry, engine: eng, billingModel: eng }
              }
            }
            return {
              engine: targetEngine,
              billingModel: targetEngine,
              error: { status: 400, message: '所选模型不是可用的音乐模型（请选择 Flow Music 或 Suno）' },
            }
          }

          const apimartProvider = settings.providers.find(
            (p) => p.kind === 'apimart' && (p as { enabled?: boolean }).enabled !== false,
          )
          if (!apimartProvider) {
            return {
              engine: targetEngine,
              billingModel: targetEngine,
              error: { status: 400, message: '请先在设置页配置 APIMart 渠道后再生成音乐或音效' },
            }
          }
          return { provider: apimartProvider, engine: targetEngine, billingModel: targetEngine }
        }

        const saveRemoteMusicTrack = async ({
          track,
          fetchImpl,
          projectId,
          prefix,
        }: {
          track: {
            index: number
            clipId: string
            audioUrl: string
            wavUrl: string
            coverUrl: string
            title: string
            duration: number
            lyrics: string
            tags: string
            lyricsTimingMarkers?: unknown[]
            bpm?: number
          }
          fetchImpl: typeof fetch
          projectId: string
          prefix: string
        }) => {
          const { bytes, contentType } = await downloadApimartResult({
            url: track.audioUrl,
            fetchImpl,
            timeoutMs: 180_000,
          })
          const ext = /\.wav(\?|$)/i.test(track.audioUrl) || contentType.includes('wav')
            ? 'wav'
            : /\.mp3(\?|$)/i.test(track.audioUrl) || contentType.includes('mpeg')
              ? 'mp3'
              : 'm4a'
          let outUrl = ''
          let seconds = Number(track.duration) || 0
          if (projectId) {
            const saved = saveProjectMedia(root, projectId, bytes, { ext, prefix })
            outUrl = saved.url
            const local = mediaPathFromUrl(root, outUrl)
            if (local && fs.existsSync(local) && !seconds) {
              seconds = await probeDuration(local).catch(() => 0)
            }
          } else {
            const outDir = mediaPath(root, 'generated')
            fs.mkdirSync(outDir, { recursive: true })
            const name = `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`
            const fullPath = path.join(outDir, name)
            fs.writeFileSync(fullPath, bytes)
            outUrl = `/generated/${name}`
            if (!seconds) seconds = await probeDuration(fullPath).catch(() => 0)
          }
          return {
            ...track,
            localUrl: outUrl,
            duration: Math.round((Number(seconds) || 0) * 100) / 100,
          }
        }

        if (url === '/api/music') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          let refunded = false
          let apimartMusicBill: ReturnType<typeof billingGuard.guardApimartMusic> | null = null
          try {
            const body = (await readJson(req)) || {}
            const resolved = resolveApimartMusicTarget(body, { defaultEngine: 'flowmusic' })
            if (resolved.error || !resolved.provider) {
              res.statusCode = resolved.error?.status || 400
              res.end(JSON.stringify({ ok: false, message: resolved.error?.message || '未配置 APIMart 渠道' }))
              return
            }
            const { provider, engine, billingModel } = resolved
            const apiKey = providerKey(provider)
            if (!apiKey) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: 'APIMart 渠道没有 API Key' }))
              return
            }

            const sound = String(body.sound_prompt || body.soundPrompt || body.prompt || body.text || '').trim()
            const style = String(body.style || '').trim()
            const lyrics = String(body.lyrics || '').trim()
            const instrumental = body.instrumental !== false && !lyrics
            const requestedInstrumental =
              body.instrumental !== undefined ? Boolean(body.instrumental) : engine === 'suno' ? !lyrics : !lyrics
            const title = String(body.title || (requestedInstrumental ? '剧情配乐' : '主题曲')).trim().slice(0, 80)
            const sampleProject = String(body.projectId || body.project || '').trim()
            const rawBpm = body.bpm !== undefined && body.bpm !== null ? String(body.bpm).trim() : ''
            const rawSeed = body.seed !== undefined && body.seed !== null ? String(body.seed).trim() : ''
            const rawVersion = String(body.version || '').trim()

            // 先构造并校验上游 payload，避免参数非法时误冻结积分
            const payload =
              engine === 'suno'
                ? buildSunoMusicPayload({
                    prompt: sound,
                    style: style || sound,
                    lyrics: requestedInstrumental ? '' : lyrics,
                    title,
                    instrumental: requestedInstrumental,
                    version: rawVersion || 'v6.1',
                    duration: body.duration ?? body.length,
                    negativeTags: String(body.negative_tags || body.negativeTags || ''),
                    vocalGender: String(body.vocal_gender || body.vocalGender || ''),
                    audioFormat: String(body.audio_format || body.audioFormat || ''),
                    variety: String(body.variety || ''),
                    styleWeight: body.style_weight ?? body.styleWeight,
                    weirdnessConstraint: body.weirdness_constraint ?? body.weirdnessConstraint,
                    audioWeight: body.audio_weight ?? body.audioWeight,
                    maxMode: body.max_mode === true || body.maxMode === true,
                    custom: body.custom,
                  })
                : buildFlowMusicPayload({
                    soundPrompt: sound || style,
                    lyrics: requestedInstrumental && !lyrics ? '' : lyrics,
                    title,
                    length: body.length ?? body.duration,
                    bpm: rawBpm,
                    version: rawVersion || 'lyria-4',
                    seed: rawSeed,
                  })

            const specKey = engine === 'suno' ? 'music' : 'default'
            apimartMusicBill = billingGuard.guardApimartMusic({
              provider,
              providerKind: provider?.kind || '*',
              req,
              model: billingModel,
              specKey,
              count: 1,
              projectId: sampleProject,
            })
            if (apimartMusicBill?.error) {
              res.statusCode = apimartMusicBill.error.status || 402
              res.end(JSON.stringify({ ok: false, ...apimartMusicBill.error }))
              return
            }

            let submittedMusicTaskId = ''
            try {
              const base = resolveApimartBaseUrl(provider.baseUrl)
              const fetchImpl = getApimartFetch() as typeof fetch
              const t0 = Date.now()
              const { taskId } = await submitApimartMusic({ baseUrl: base, apiKey, payload, fetchImpl })
              submittedMusicTaskId = String(taskId || '').trim()
              if (submittedMusicTaskId && apimartMusicBill && !apimartMusicBill.skipBilling) {
                recordPendingAsyncTask(apimartMusicBill, {
                  upstreamTaskId: submittedMusicTaskId,
                  kind: 'music',
                  pollEndpoint: '/v1/music/tasks/',
                  model: billingModel,
                  res: specKey,
                  projectId: sampleProject,
                  targetMeta: {
                    title,
                    category: body.category === 'song' || (!requestedInstrumental && Boolean(lyrics || !instrumental)) ? 'song' : 'bgm',
                    instrumental: requestedInstrumental,
                    prompt: sound || style,
                  },
                })
              }
              const done = await pollApimartMusicTask({
                baseUrl: base,
                apiKey,
                taskId,
                fetchImpl,
                timeoutMs: 8 * 60 * 1000,
                intervalMs: 5000,
              })
              const rawTracks = musicTracksFromTask(done)
              if (!rawTracks.length) throw new Error('音乐任务完成但没有 audio_url')

              const savedTracks = []
              for (const tr of rawTracks) {
                const sTrack = await saveRemoteMusicTrack({
                  track: tr,
                  fetchImpl,
                  projectId: sampleProject,
                  prefix: engine === 'suno' ? 'suno-music' : 'flow-music',
                })
                savedTracks.push(sTrack)
              }

              const category: 'bgm' | 'song' =
                body.category === 'song' || (!requestedInstrumental && Boolean(lyrics || !instrumental))
                  ? 'song'
                  : 'bgm'

              const createdAssets: NonNullable<ReturnType<typeof createProjectAudioAsset>>[] = []
              const rootDir = resolveRoot(root)
              const parsedBpm = Number(rawBpm) || savedTracks[0]?.bpm || 0
              for (let idx = 0; idx < savedTracks.length; idx += 1) {
                const tr = savedTracks[idx]
                const trackTitle =
                  savedTracks.length > 1
                    ? `${tr.title || title} (${idx + 1})`
                    : tr.title || title
                if (sampleProject) {
                  try {
                    const savedAsset = createProjectAudioAsset(rootDir, sampleProject, {
                      category,
                      title: trackTitle,
                      audioUrl: tr.localUrl,
                      wavUrl: tr.wavUrl,
                      coverUrl: tr.coverUrl,
                      duration: tr.duration,
                      bpm: tr.bpm || parsedBpm,
                      provider: 'apimart',
                      model: engine === 'suno' ? 'suno' : 'flowmusic',
                      version: String(payload.version || rawVersion || ''),
                      clipId: tr.clipId,
                      taskId,
                      audioIndex: tr.index,
                      instrumental: requestedInstrumental,
                      prompt: sound || style,
                      lyrics: tr.lyrics || (requestedInstrumental ? '' : lyrics),
                      seed: rawSeed,
                      meta: {
                        tags: tr.tags || style,
                        lyricsTimingMarkers: tr.lyricsTimingMarkers,
                        creditsCost: done?.credits_cost,
                        elapsed: Date.now() - t0,
                      },
                    })
                    if (savedAsset) createdAssets.push(savedAsset)
                  } catch {
                    /* 项目名无效时不阻断生成返回 */
                  }
                }
              }

              if (apimartMusicBill && !apimartMusicBill.skipBilling) {
                billingGuard.finalizeApimartMusic(apimartMusicBill, { count: 1, taskData: done })
                if (submittedMusicTaskId) {
                  markAsyncBillingJobStatus(submittedMusicTaskId, 'settled', { resultUrl: savedTracks[0]?.localUrl || '' })
                }
                apimartMusicBill = null
              }

              const primary = savedTracks[0]
              res.end(
                JSON.stringify({
                  ok: true,
                  jobId: taskId,
                  taskId,
                  clipId: primary.clipId,
                  audioUrl: primary.localUrl,
                  url: primary.localUrl,
                  wavUrl: primary.wavUrl,
                  coverUrl: primary.coverUrl,
                  duration: primary.duration,
                  seconds: primary.duration,
                  bpm: primary.bpm || parsedBpm || undefined,
                  provider: 'apimart',
                  engine: `apimart:${engine}`,
                  model: engine === 'suno' ? 'suno' : 'flowmusic',
                  version: String(payload.version || rawVersion || ''),
                  category,
                  instrumental: requestedInstrumental,
                  asset: createdAssets[0] || null,
                  assets: createdAssets,
                  tracks: savedTracks.map((tr, i) => ({
                    index: tr.index,
                    clipId: tr.clipId,
                    audioUrl: tr.localUrl,
                    wavUrl: tr.wavUrl,
                    coverUrl: tr.coverUrl,
                    title: tr.title || title,
                    duration: tr.duration,
                    bpm: tr.bpm || parsedBpm || undefined,
                    lyrics: tr.lyrics,
                    assetId: createdAssets[i]?.id || '',
                  })),
                  elapsed: Date.now() - t0,
                }),
              )
            } catch (musicErr) {
              const recoverable = Boolean(submittedMusicTaskId) && isRecoverablePollingError(musicErr, false)
              if (!recoverable && apimartMusicBill && !apimartMusicBill.skipBilling) {
                try {
                  releaseApimartHold(apimartMusicBill, 'music_failed')
                  if (submittedMusicTaskId) {
                    markAsyncBillingJobStatus(submittedMusicTaskId, 'released', {
                      errorMessage: (musicErr as Error)?.message || 'music_failed',
                    })
                  }
                  refunded = true
                } catch {
                  /* 释放失败不掩盖原错误 */
                }
                apimartMusicBill = null
              }
              throw musicErr
            }
          } catch (e) {
            const msg = e instanceof ApimartError ? e.message : (e as Error).message
            res.statusCode = e instanceof ApimartError && e.kind === 'bad-request' ? 400 : 500
            res.end(JSON.stringify({ ok: false, message: msg || '音乐生成失败', refunded }))
          }
          return
        }

        // ---- Suno 音效生成（环境底噪 Ambience / 动作音效 SFX）：POST /api/sfx ----
        if (url === '/api/sfx') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          let refunded = false
          let sfxBill: ReturnType<typeof billingGuard.guardApimartMusic> | null = null
          try {
            const body = (await readJson(req)) || {}
            const resolved = resolveApimartMusicTarget(body, { defaultEngine: 'suno', requireSuno: true })
            if (resolved.error || !resolved.provider) {
              res.statusCode = resolved.error?.status || 400
              res.end(JSON.stringify({ ok: false, message: resolved.error?.message || '未配置 APIMart 渠道' }))
              return
            }
            const { provider } = resolved
            const apiKey = providerKey(provider)
            if (!apiKey) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: 'APIMart 渠道没有 API Key' }))
              return
            }

            const category: 'ambience' | 'sfx' =
              String(body.category || '').trim().toLowerCase() === 'ambience' ? 'ambience' : 'sfx'
            const prompt = String(body.prompt || '').trim()
            const loopHint = Boolean(body.loopHint ?? body.loop_hint ?? (category === 'ambience' && body.type === 'loop'))
            const rawVersion = String(body.version || 'v6.1').trim()
            const title =
              String(body.title || '').trim().slice(0, 80) ||
              prompt.slice(0, 28) ||
              (category === 'ambience' ? '环境底噪' : '动作音效')
            const projectId = String(body.projectId || body.project || '').trim()

            const payload = buildSunoSoundsPayload({
              prompt,
              category,
              loopHint,
              version: rawVersion,
              bpm: body.bpm,
              key: String(body.key || ''),
              audioFormat: String(body.audio_format || body.audioFormat || ''),
            })

            sfxBill = billingGuard.guardApimartMusic({
              provider,
              providerKind: provider?.kind || '*',
              req,
              model: 'suno',
              specKey: 'sounds',
              count: 1,
              projectId,
            })
            if (sfxBill?.error) {
              res.statusCode = sfxBill.error.status || 402
              res.end(JSON.stringify({ ok: false, ...sfxBill.error }))
              return
            }

            try {
              const base = resolveApimartBaseUrl(provider.baseUrl)
              const fetchImpl = getApimartFetch() as typeof fetch
              const t0 = Date.now()
              const { taskId } = await submitApimartSunoSounds({ baseUrl: base, apiKey, payload, fetchImpl })
              if (taskId && sfxBill && !sfxBill.skipBilling) {
                recordPendingAsyncTask(sfxBill, {
                  upstreamTaskId: taskId,
                  kind: 'sfx',
                  pollEndpoint: '/v1/music/tasks/',
                  model: 'suno',
                  res: 'sounds',
                  projectId,
                  targetMeta: { title, category, prompt, instrumental: true },
                })
              }
              const done = await pollApimartMusicTask({
                baseUrl: base,
                apiKey,
                taskId,
                fetchImpl,
                timeoutMs: 6 * 60 * 1000,
                intervalMs: 4000,
              })
              const rawTracks = musicTracksFromTask(done)
              if (!rawTracks.length) throw new Error('音效任务完成但没有 audio_url')

              const savedTracks = []
              for (const tr of rawTracks) {
                const sTrack = await saveRemoteMusicTrack({
                  track: tr,
                  fetchImpl,
                  projectId,
                  prefix: category === 'ambience' ? 'sfx-ambience' : 'sfx-action',
                })
                savedTracks.push(sTrack)
              }

              const createdAssets: NonNullable<ReturnType<typeof createProjectAudioAsset>>[] = []
              const rootDir = resolveRoot(root)
              const requestedDuration = Number(body.duration) || 0
              for (let idx = 0; idx < savedTracks.length; idx += 1) {
                const tr = savedTracks[idx]
                const trackTitle = savedTracks.length > 1 ? `${title} (${idx + 1})` : title
                if (projectId) {
                  try {
                    const savedAsset = createProjectAudioAsset(rootDir, projectId, {
                      category,
                      title: trackTitle,
                      audioUrl: tr.localUrl,
                      wavUrl: tr.wavUrl,
                      coverUrl: tr.coverUrl,
                      duration: tr.duration || requestedDuration,
                      bpm: tr.bpm || (Number(body.bpm) || 0),
                      provider: 'apimart',
                      model: 'suno',
                      version: String(payload.version || rawVersion),
                      clipId: tr.clipId,
                      taskId,
                      audioIndex: tr.index,
                      instrumental: true,
                      prompt,
                      loopHint,
                      meta: {
                        soundType: payload.type,
                        requestedDuration: requestedDuration || undefined,
                        creditsCost: done?.credits_cost,
                        elapsed: Date.now() - t0,
                      },
                    })
                    if (savedAsset) createdAssets.push(savedAsset)
                  } catch {
                    /* ignore invalid projectId */
                  }
                }
              }

              if (sfxBill && !sfxBill.skipBilling) {
                billingGuard.finalizeApimartMusic(sfxBill, { count: 1, taskData: done })
                sfxBill = null
              }

              const primary = savedTracks[0]
              res.end(
                JSON.stringify({
                  ok: true,
                  jobId: taskId,
                  taskId,
                  clipId: primary.clipId,
                  audioUrl: primary.localUrl,
                  url: primary.localUrl,
                  duration: primary.duration || requestedDuration,
                  category,
                  loopHint,
                  provider: 'apimart',
                  model: 'suno',
                  version: String(payload.version || rawVersion),
                  asset: createdAssets[0] || null,
                  assets: createdAssets,
                  tracks: savedTracks.map((tr, i) => ({
                    index: tr.index,
                    clipId: tr.clipId,
                    audioUrl: tr.localUrl,
                    title: tr.title || title,
                    duration: tr.duration || requestedDuration,
                    assetId: createdAssets[i]?.id || '',
                  })),
                  elapsed: Date.now() - t0,
                }),
              )
            } catch (sfxErr) {
              if (sfxBill && !sfxBill.skipBilling) {
                try {
                  releaseApimartHold(sfxBill, 'sfx_failed')
                  refunded = true
                } catch {
                  /* ignore */
                }
                sfxBill = null
              }
              throw sfxErr
            }
          } catch (e) {
            const msg = e instanceof ApimartError ? e.message : (e as Error).message
            res.statusCode = e instanceof ApimartError && e.kind === 'bad-request' ? 400 : 500
            res.end(JSON.stringify({ ok: false, message: msg || '音效生成失败', refunded }))
          }
          return
        }

        // ---- Suno AI 歌词生成：POST /api/music/lyrics ----
        if (url === '/api/music/lyrics') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          let refunded = false
          let lyricsBill: ReturnType<typeof billingGuard.guardApimartMusic> | null = null
          try {
            const body = (await readJson(req)) || {}
            const resolved = resolveApimartMusicTarget(body, { defaultEngine: 'suno', requireSuno: true })
            if (resolved.error || !resolved.provider) {
              res.statusCode = resolved.error?.status || 400
              res.end(JSON.stringify({ ok: false, message: resolved.error?.message || '未配置 APIMart 渠道' }))
              return
            }
            const { provider } = resolved
            const apiKey = providerKey(provider)
            if (!apiKey) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: 'APIMart 渠道没有 API Key' }))
              return
            }

            const projectId = String(body.projectId || body.project || '').trim()
            let promptText = String(body.prompt || '').trim()
            const contextParts: string[] = []

            // 若关联了当前项目且前端勾选或未写长描述，补充项目故事梗概与画风上下文
            if (projectId && (body.useProjectContext !== false || !promptText)) {
              try {
                const proj = readProject(resolveRoot(root), projectId)
                if (proj) {
                  const pieces = [
                    proj.name ? `项目《${proj.name}》` : '',
                    proj.logline ? `剧情简介：${String(proj.logline).slice(0, 300)}` : '',
                    proj.style ? `风格：${String(proj.style).slice(0, 120)}` : '',
                  ].filter(Boolean)
                  if (pieces.length) contextParts.push(pieces.join('；'))
                }
              } catch {
                /* 项目读取失败不阻塞歌词生成 */
              }
            }

            // 可选关联知识库剧本片段
            const kbId = String(body.kbId || '').trim()
            const kbSlug = String(body.kbSlug || '').trim()
            const docId = String(body.docId || body.docName || '').trim()
            if ((kbId || kbSlug) && docId) {
              try {
                const slug = kbId ? resolveKnowledgeScope({ kbId }, root).slug : kbSlug
                if (slug && kbClient) {
                  const listed = await kbClient.listDocs(slug)
                  const want = docId.includes('/') ? docId.slice(docId.lastIndexOf('/') + 1) : docId
                  const hit = (listed.documents || []).find(
                    (d: any) =>
                      d.location === docId ||
                      d.location === want ||
                      (d.location || '').split('/').pop() === want ||
                      d.title === docId ||
                      d.title === want,
                  )
                  if (hit) {
                    const doc = await kbClient.readDoc(hit.location || docId)
                    const excerpt = String(doc?.text || '').trim().slice(0, 800)
                    if (excerpt) contextParts.push(`参考剧本《${doc?.title || hit.title || want}》：${excerpt}`)
                  }
                }
              } catch {
                /* 知识库不可用时静默降级 */
              }
            }

            if (!promptText && contextParts.length > 0) {
              promptText = `为以下漫剧创作一首主题曲歌词，包含 [Verse] [Chorus] [Bridge] 结构。${contextParts.join('\n')}`
            } else if (promptText && contextParts.length > 0 && body.includeContext !== false) {
              promptText = `${promptText}\n\n背景参考：${contextParts.join('；')}`
            }

            const payload = buildSunoLyricsPayload({
              prompt: promptText,
              lyricsModel: String(body.lyricsModel || body.lyrics_model || ''),
            })

            lyricsBill = billingGuard.guardApimartMusic({
              provider,
              providerKind: provider?.kind || '*',
              req,
              model: 'suno',
              specKey: 'lyrics',
              count: 1,
              projectId,
            })
            if (lyricsBill?.error) {
              res.statusCode = lyricsBill.error.status || 402
              res.end(JSON.stringify({ ok: false, ...lyricsBill.error }))
              return
            }

            try {
              const base = resolveApimartBaseUrl(provider.baseUrl)
              const fetchImpl = getApimartFetch() as typeof fetch
              const t0 = Date.now()
              const { taskId } = await submitApimartSunoLyrics({ baseUrl: base, apiKey, payload, fetchImpl })
              const done = await pollApimartMusicTask({
                baseUrl: base,
                apiKey,
                taskId,
                fetchImpl,
                timeoutMs: 3 * 60 * 1000,
                intervalMs: 3000,
              })
              const parsed = lyricsFromTask(done)
              if (!parsed.lyrics) throw new Error('歌词生成任务完成但未返回有效歌词内容')

              if (lyricsBill && !lyricsBill.skipBilling) {
                billingGuard.finalizeApimartMusic(lyricsBill, { count: 1, taskData: done })
                lyricsBill = null
              }

              res.end(
                JSON.stringify({
                  ok: true,
                  jobId: taskId,
                  taskId,
                  title: parsed.title || '主题曲',
                  lyrics: parsed.lyrics,
                  tags: parsed.tags || '',
                  provider: 'apimart',
                  model: 'suno',
                  elapsed: Date.now() - t0,
                }),
              )
            } catch (lyrErr) {
              if (lyricsBill && !lyricsBill.skipBilling) {
                try {
                  releaseApimartHold(lyricsBill, 'lyrics_failed')
                  refunded = true
                } catch {
                  /* ignore */
                }
                lyricsBill = null
              }
              throw lyrErr
            }
          } catch (e) {
            const msg = e instanceof ApimartError ? e.message : (e as Error).message
            res.statusCode = e instanceof ApimartError && e.kind === 'bad-request' ? 400 : 500
            res.end(JSON.stringify({ ok: false, message: msg || 'AI 歌词生成失败', refunded }))
          }
          return
        }

        // ---- 公共真实特效/动作素材包检索：GET /api/vfx-action-packs ----
        if (url === '/api/vfx-action-packs' && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const q = new URL(req.url || '', 'http://x').searchParams
            const data = listPublicVfxActionPacks({
              kind: String(q.get('kind') || '').trim(),
              category: String(q.get('category') || '').trim(),
              q: String(q.get('q') || '').trim(),
            })
            res.end(JSON.stringify({ ok: true, ...data }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 项目级武术体系定调：/api/projects/:id/martial-arts-styles ----
        const martialStylesMatch = url.match(/^\/api\/projects\/([^/]+)\/martial-arts-styles$/)
        if (martialStylesMatch) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const rootDir = resolveRoot(root)
            const projectId = safeProjectName(decodeURIComponent(martialStylesMatch[1]))
            if (req.method === 'GET') {
              const styles = getProjectMartialStyles(rootDir, projectId)
              res.end(JSON.stringify({ ok: true, projectId, styles, options: MARTIAL_STYLE_OPTIONS }))
              return
            }
            if (req.method === 'PUT') {
              const body = (await readJson(req)) || {}
              const styles = setProjectMartialStyles(rootDir, projectId, Array.isArray(body.styles) ? body.styles : [])
              res.end(JSON.stringify({ ok: true, projectId, styles }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 GET / PUT' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 项目级特效与动作资产库：/api/projects/:id/vfx-action-assets ----
        const vfxActionMatch = url.match(/^\/api\/projects\/([^/]+)\/vfx-action-assets(?:\/([^/]+))?$/)
        if (vfxActionMatch) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const rootDir = resolveRoot(root)
            const projectId = safeProjectName(decodeURIComponent(vfxActionMatch[1]))
            const tail = vfxActionMatch[2] ? decodeURIComponent(vfxActionMatch[2]) : ''
            const q = new URL(req.url || '', 'http://x').searchParams

            if (tail === 'import-sources' && req.method === 'GET') {
              const sources = listImportableActionSources(rootDir, projectId)
              res.end(JSON.stringify({ ok: true, projectId, ...sources }))
              return
            }

            if (tail === 'import-case' && req.method === 'POST') {
              const body = (await readJson(req)) || {}
              const asset = importCaseToVfxAction(rootDir, projectId, body)
              res.statusCode = 201
              res.end(JSON.stringify({ ok: true, asset }))
              return
            }

            if (tail === 'import-pack' && req.method === 'POST') {
              const body = (await readJson(req)) || {}
              const asset = importPackItemToVfxAction(rootDir, projectId, body)
              res.statusCode = 201
              res.end(JSON.stringify({ ok: true, asset }))
              return
            }

            if (tail === 'import-depth' && req.method === 'POST') {
              const body = (await readJson(req)) || {}
              const asset = importDepthCaptureToAction(rootDir, projectId, body)
              res.statusCode = 201
              res.end(JSON.stringify({ ok: true, asset }))
              return
            }

            if (tail === 'import-whitebox' && req.method === 'POST') {
              const body = (await readJson(req)) || {}
              const asset = importWhiteboxToAction(rootDir, projectId, body)
              res.statusCode = 201
              res.end(JSON.stringify({ ok: true, asset }))
              return
            }

            if (tail === 'upload' && req.method === 'POST') {
              const chunks: Buffer[] = []
              for await (const ch of req) chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch))
              const rawBuf = Buffer.concat(chunks)
              const contentType = String(req.headers['content-type'] || '')
              const parsed = parseMultipartFormData(rawBuf, contentType)
              const filePart = parsed.files?.file || Object.values(parsed.files || {})[0]
              if (!filePart || !filePart.data?.length) {
                res.statusCode = 400
                res.end(JSON.stringify({ ok: false, message: '未收到上传文件' }))
                return
              }
              const saved = saveUploadedVfxActionMedia(rootDir, projectId, {
                filename: filePart.filename || 'media.mp4',
                mimeType: filePart.contentType || '',
                buffer: filePart.data,
              })
              res.statusCode = 201
              res.end(JSON.stringify({ ok: true, ...saved }))
              return
            }

            if (!tail) {
              if (req.method === 'GET') {
                const kind = String(q.get('kind') || '').trim().toLowerCase()
                const category = String(q.get('category') || '').trim()
                const kw = String(q.get('q') || '').trim()
                const assets = listVfxActionAssets(rootDir, projectId, { kind, category, q: kw })
                const all = kind ? listVfxActionAssets(rootDir, projectId) : assets
                const counts = {
                  vfx: all.filter((a) => a.kind === 'vfx').length,
                  action: all.filter((a) => a.kind === 'action').length,
                }
                const martialStyles = getProjectMartialStyles(rootDir, projectId)
                res.end(
                  JSON.stringify({
                    ok: true,
                    projectId,
                    assets,
                    counts,
                    categories: VFX_CATEGORIES,
                    martialStyles,
                    martialStyleOptions: MARTIAL_STYLE_OPTIONS,
                  }),
                )
                return
              }
              if (req.method === 'POST') {
                const body = (await readJson(req)) || {}
                const asset = createVfxActionAsset(rootDir, projectId, body)
                res.statusCode = 201
                res.end(JSON.stringify({ ok: true, asset }))
                return
              }
              res.statusCode = 405
              res.end(JSON.stringify({ ok: false, message: '只支持 GET / POST' }))
              return
            }

            if (req.method === 'GET') {
              const asset = getVfxActionAsset(rootDir, projectId, tail)
              if (!asset) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '资产不存在' }))
                return
              }
              res.end(JSON.stringify({ ok: true, asset }))
              return
            }
            if (req.method === 'PUT' || req.method === 'PATCH') {
              const body = (await readJson(req)) || {}
              const asset = updateVfxActionAsset(rootDir, projectId, tail, body)
              if (!asset) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '资产不存在' }))
                return
              }
              res.end(JSON.stringify({ ok: true, asset }))
              return
            }
            if (req.method === 'DELETE') {
              const deleted = deleteVfxActionAsset(rootDir, projectId, tail)
              if (!deleted) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '资产不存在' }))
                return
              }
              res.end(JSON.stringify({ ok: true, deleted: true, id: tail }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '不支持的请求方法' }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e) }))
          }
          return
        }

        // ---- 项目音轨库 CRUD 与画布/分集联动：/api/projects/:id/audio-assets ----
        const audioAssetsMatch = url.match(/^\/api\/projects\/([^/]+)\/audio-assets(?:\/([^/]+?)(?:\/(bind))?)?$/)
        if (audioAssetsMatch) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const rootDir = resolveRoot(root)
            const projectId = safeProjectName(decodeURIComponent(audioAssetsMatch[1]))
            const assetId = audioAssetsMatch[2] ? decodeURIComponent(audioAssetsMatch[2]) : ''
            const subAction = audioAssetsMatch[3] || ''
            const q = new URL(req.url || '', 'http://x').searchParams

            if (!assetId) {
              if (req.method === 'GET') {
                const category = String(q.get('category') || '').trim().toLowerCase()
                const all = listProjectAudioAssets(rootDir, projectId)
                const filtered = category && category !== 'all' ? all.filter((a) => a.category === category) : all
                const counts = {
                  all: all.length,
                  bgm: all.filter((a) => a.category === 'bgm').length,
                  song: all.filter((a) => a.category === 'song').length,
                  ambience: all.filter((a) => a.category === 'ambience').length,
                  sfx: all.filter((a) => a.category === 'sfx').length,
                }
                res.end(
                  JSON.stringify({
                    ok: true,
                    projectId,
                    assets: filtered,
                    counts,
                    episodeBgmMap: buildEpisodeBgmMap(all),
                  }),
                )
                return
              }
              if (req.method === 'POST') {
                const body = (await readJson(req)) || {}
                const created = createProjectAudioAsset(rootDir, projectId, body)
                const all = listProjectAudioAssets(rootDir, projectId)
                res.statusCode = 201
                res.end(
                  JSON.stringify({
                    ok: true,
                    asset: created,
                    assets: all,
                    episodeBgmMap: buildEpisodeBgmMap(all),
                  }),
                )
                return
              }
              if (req.method === 'DELETE') {
                const qId = String(q.get('id') || '').trim()
                if (!qId) {
                  res.statusCode = 400
                  res.end(JSON.stringify({ ok: false, message: '缺少要删除的音轨 id' }))
                  return
                }
                const deleted = deleteProjectAudioAsset(rootDir, projectId, qId)
                if (!deleted) {
                  res.statusCode = 404
                  res.end(JSON.stringify({ ok: false, message: '音轨不存在' }))
                  return
                }
                const all = listProjectAudioAssets(rootDir, projectId)
                res.end(JSON.stringify({ ok: true, deleted: true, id: qId, assets: all, episodeBgmMap: buildEpisodeBgmMap(all) }))
                return
              }
              res.statusCode = 405
              res.end(JSON.stringify({ ok: false, message: '只支持 GET / POST / DELETE' }))
              return
            }

            if (subAction === 'bind' && req.method === 'POST') {
              const body = (await readJson(req)) || {}
              const action = String(body.action || '').trim().toLowerCase()
              if (action === 'set-episode-bgm' || action === 'clear-episode-bgm') {
                const episodeNo = Math.max(1, Math.round(Number(body.episodeNo ?? body.episode ?? 1) || 1))
                const volume = body.volume !== undefined ? Number(body.volume) : 0.3
                const updated = setEpisodeBgmAudioAsset(rootDir, projectId, assetId, {
                  episodeNo,
                  volume,
                  clear: action === 'clear-episode-bgm' || body.clear === true,
                })
                if (!updated) {
                  res.statusCode = 404
                  res.end(JSON.stringify({ ok: false, message: '音轨不存在' }))
                  return
                }
                res.end(JSON.stringify({ ok: true, ...updated }))
                return
              }
              if (action === 'attach-shot' || action === 'detach-shot') {
                const shotId = String(body.shotId || '').trim()
                const shotNo = String(body.shotNo || '').trim()
                const volume = body.volume !== undefined ? Number(body.volume) : undefined
                const updated = bindAudioAssetToShot(rootDir, projectId, assetId, {
                  shotId,
                  shotNo,
                  volume,
                  detach: action === 'detach-shot',
                })
                if (!updated) {
                  res.statusCode = 404
                  res.end(JSON.stringify({ ok: false, message: '音轨不存在' }))
                  return
                }
                res.end(JSON.stringify({ ok: true, ...updated }))
                return
              }
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '不支持的联动操作（支持 set-episode-bgm / attach-shot / detach-shot）' }))
              return
            }

            if (req.method === 'GET') {
              const asset = getProjectAudioAsset(rootDir, projectId, assetId)
              if (!asset) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '音轨不存在' }))
                return
              }
              res.end(JSON.stringify({ ok: true, asset }))
              return
            }
            if (req.method === 'DELETE') {
              const deleted = deleteProjectAudioAsset(rootDir, projectId, assetId)
              if (!deleted) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '音轨不存在' }))
                return
              }
              const all = listProjectAudioAssets(rootDir, projectId)
              res.end(JSON.stringify({ ok: true, deleted: true, id: assetId, assets: all, episodeBgmMap: buildEpisodeBgmMap(all) }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 GET / DELETE / POST bind' }))
            return
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e), kind: 'bad-request' }))
            return
          }
        }

        // ---- 口型：外部 provider + 本地抽帧验收 ----
        if (url === '/api/lipsync') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          let lipsyncBill: ReturnType<typeof guardApimartLipsync> | null = null
          try {
            const body = await readJson(req)
            const config = normalizeLipSyncSettings(getAppSettings().lipSync)
            if (config.provider !== 'sync-labs') {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '口型 provider 未配置' }))
              return
            }
            const lipsyncProvider = {
              id: 'sync-labs',
              kind: 'sync-labs',
              apiKey: String(config.apiKey || '').trim(),
            }
            const apiKey = resolveProviderCredential(lipsyncProvider).apiKey
            if (!apiKey) throw new Error('Sync Labs Key 未配置，去设置页填写')
            const project = String(body.project || '').trim()
            if (!project) throw new Error('缺少项目名')
            const video = localMediaFile(root, String(body.video || ''))
            const audio = localMediaFile(root, String(body.audio || ''))
            const lipsyncModel = String(body.model || 'lipsync-2')
            const videoSecs = await probeDuration(video).catch(() => 5)
            lipsyncBill = guardApimartLipsync({
              provider: lipsyncProvider,
              providerKind: 'sync-labs',
              req,
              model: lipsyncModel,
              seconds: Math.max(1, Math.ceil(videoSecs || 5)),
              projectId: project,
            })
            if (lipsyncBill?.error) {
              res.statusCode = lipsyncBill.error.status || 402
              res.end(JSON.stringify({ ok: false, ...lipsyncBill.error }))
              return
            }
            const stamp = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
            const tmp = mediaPath(root, 'videos', `lipsync-${stamp}.mp4`)
            const result = await runSyncLabs({
              baseUrl: config.baseUrl,
              apiKey,
              videoFile: video,
              audioFile: audio,
              outputFile: tmp,
              model: lipsyncModel,
            })
            if (lipsyncBill && !lipsyncBill.skipBilling) {
              finalizeApimartLipsync(lipsyncBill, { response: result })
              lipsyncBill = null
            }
            const copied = copyIntoProjectMedia(root, project, result.outputFile, `lipsync-${stamp}.mp4`)
            try {
              fs.unlinkSync(tmp)
            } catch {
              /* 临时文件删不掉不影响结果 */
            }
            res.end(
              JSON.stringify({
                ok: true,
                provider: 'sync-labs',
                outputVideo: copied.url,
                jobId: result.jobId,
              }),
            )
          } catch (e) {
            if (lipsyncBill) {
              releaseApimartHold(lipsyncBill, 'lipsync_failed')
              lipsyncBill = null
            }
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: (e as Error).message }))
          }
          return
        }

        if (url === '/api/lipsync/qa') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          try {
            const body = await readJson(req)
            const video = localMediaFile(root, String(body.video || ''))
            const audio = body.audio ? localMediaFile(root, String(body.audio)) : undefined
            const stamp = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
            const outDir = mediaPath(root, 'lipsync-qa', stamp)
            const ff = await ensureFf()
            const result = await analyzeLipSync({
              video,
              audio,
              outDir,
              ffmpeg: ff.bin,
              ffprobe: ffProbe(),
              noise: body.noise || '-35dB',
              minSilence: Number(body.minSilence) || 0.35,
            })
            const frames = result.frames.map((frame) => ({
              ...frame,
              path: `/lipsync-qa/${stamp}/${path.basename(frame.path)}`,
            }))
            res.end(JSON.stringify({ ok: true, ...result, frames }))
          } catch (e) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: (e as Error).message }))
          }
          return
        }

        // ---- animatic 合成：静帧 + 视频混编（同样走任务 + 轮询） ----
        if (url === '/api/assemble') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')

          if (req.method === 'GET') {
            const q = new URL(req.url || '', 'http://x').searchParams
            const job = exportJobs.get(q.get('id') || '')
            if (!job) {
              res.statusCode = 404
              res.end(JSON.stringify({ ok: false, message: '任务不存在', status: 'failed' }))
              return
            }
            res.end(JSON.stringify({ ok: true, ...job }))
            return
          }

          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST / GET' }))
            return
          }
          const ff = await ensureFf()
          if (!fs.existsSync(ff.bin)) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: `未找到 ffmpeg：${ff.bin}` }))
            return
          }

          try {
            const body = await readJson(req)
            const segments = Array.isArray(body.segments) ? body.segments : []
            if (segments.length === 0) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '没有镜头可合成' }))
              return
            }
            const resolution = ['480p', '720p', '1080p'].includes(String(body.resolution))
              ? (String(body.resolution) as '480p' | '720p' | '1080p')
              : '720p'
            const joins: ExportJoinInput[] = Array.isArray(body.joins)
              ? body.joins.map((j: any) =>
                  j?.mode === 'effect'
                    ? { mode: 'effect' as const, seconds: Number(j.seconds) || 0, xfade: String(j.xfade || 'fade') }
                    : { mode: 'cut' as const },
                )
              : []
            const captionStyle: CaptionStyleInput =
              body.captionStyle && typeof body.captionStyle === 'object' ? body.captionStyle : {}
            const captionMode: 'auto' | 'png' = body.captionMode === 'png' ? 'png' : 'auto'

            const id = `e-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
            exportJobs.set(id, { status: 'running', startedAt: Date.now() })
            res.end(JSON.stringify({ ok: true, id }))

            ;(async () => {
              const t0 = Date.now()
              try {
                const outRoot = mediaPath(root, 'exports')
                fs.mkdirSync(outRoot, { recursive: true })
                const name = `animatic-${resolution}-${Date.now()}.mp4`
                const outFile = path.join(outRoot, name)
                const info = await buildAnimatic(
                  segments,
                  resolution,
                  root,
                  outFile,
                  joins,
                  captionStyle,
                  captionMode,
                )
                exportJobs.set(id, {
                  status: 'succeeded',
                  url: `/exports/${name}`,
                  shots: info.shots,
                  transitions: info.transitions,
                  seconds: info.seconds,
                  voiced: info.voiced,
                  subbed: info.subbed,
                  captions: info.captions,
                  ...(info.srtFile ? { srtUrl: `/exports/${path.basename(info.srtFile)}` } : {}),
                  captionWarnings: info.captionWarnings,
                  overflows: info.overflows,
                  startedAt: t0,
                  elapsed: Date.now() - t0,
                })
              } catch (e) {
                exportJobs.set(id, {
                  status: 'failed',
                  message: (e as Error).message,
                  startedAt: t0,
                  elapsed: Date.now() - t0,
                })
              }
            })()
          } catch (e) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: (e as Error).message }))
          }
          return
        }

        // ---- 凭上游 task_id 拉取已完成的成片（不重复提交）----
        if (url.startsWith('/api/tasks/pending') || url === '/api/tasks/recover') {
          const handled = await handleAsyncTaskRoutes(req, res, url, {
            root,
            readJson,
            resolveApimartConfig: () => {
              const provider = resolveApimartMusicTarget({}, { defaultEngine: 'flowmusic' })?.provider
              if (!provider) return null
              const apiKey = providerKey(provider)
              if (!apiKey) return null
              return {
                baseUrl: resolveApimartBaseUrl(provider.baseUrl),
                apiKey,
                fetchImpl: getApimartFetch() as typeof fetch,
              }
            },
          })
          if (handled) return
        }

        if (url === '/api/seedance/recover') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          try {
            const body = await readJson(req)
            const upstreamTaskId = String(body.upstreamTaskId || '').trim()
            const wantKey = String(body.modelKey || body.model || '').trim()
            const kindHint = String(body.providerKind || '').trim()
            if (!upstreamTaskId) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '缺少上游 task_id', kind: 'bad-request' }))
              return
            }
            const pick = pickVideoModel(wantKey)
            if (pick.error || !pick.entry) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  message: `模型不存在：${wantKey || '（未选择）'}`,
                  kind: pick.error || 'model-key-not-found',
                }),
              )
              return
            }
            const provider = pick.provider
            const runKey = providerKey(provider)
            if (!runKey) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  message: missingKeyMessage(provider),
                  kind: 'no-key',
                }),
              )
              return
            }
            const recoverPrep = prepareRecoverVideoBilling({ provider, req, upstreamTaskId })
            if (recoverPrep?.error) {
              res.statusCode = recoverPrep.error.status || 401
              res.end(JSON.stringify({ ok: false, ...recoverPrep.error }))
              return
            }
            const recoverModel = pick.entry.model
            const recoverSeconds = Math.max(1, Number(body.seconds) || 5)
            const rawRecoverRes = String(body.resolution || '').toLowerCase()
            const recoverRes =
              rawRecoverRes === '4k'
                ? '4k'
                : rawRecoverRes === '1080p'
                  ? '1080p'
                  : rawRecoverRes === '480p'
                    ? '480p'
                    : '720p'
            const recoverHasVideoRef = Boolean(body.hasVideoRef)
            const useArk = kindHint === 'ark' || (!kindHint && provider?.kind === 'ark')
            const base = providerBaseUrl(provider)
            const outDir = mediaPath(root, 'videos')
            fs.mkdirSync(outDir, { recursive: true })

            if (useArk) {
              const task = await fetchVideoTask({ baseUrl: base, apiKey: runKey, taskId: upstreamTaskId })
              const status = String(task.status || '').toLowerCase()
              if (!['succeeded', 'failed', 'expired', 'cancelled', 'canceled'].includes(status)) {
                res.statusCode = 409
                res.end(
                  JSON.stringify({
                    ok: false,
                    kind: 'still-running',
                    message: `方舟任务仍在进行（${status || 'unknown'}），稍后再试`,
                    status,
                  }),
                )
                return
              }
              if (status !== 'succeeded') {
                const err = task.error || {}
                res.statusCode = 422
                res.end(
                  JSON.stringify({
                    ok: false,
                    message: String(err.message || '上游任务未成功，无法拉取'),
                    status,
                  }),
                )
                return
              }
              const videoUrl = String(task.content?.video_url || '').trim()
              if (!videoUrl) {
                res.statusCode = 422
                res.end(JSON.stringify({ ok: false, message: '上游任务成功但未返回视频地址' }))
                return
              }
              const settleRes = settleRecoverVideoBilling(recoverPrep, {
                model: recoverModel,
                seconds: recoverSeconds,
                res: recoverRes,
                hasVideoRef: recoverHasVideoRef,
                taskData: task,
              })
              if (settleRes?.error) {
                res.statusCode = settleRes.error.status || 402
                res.end(JSON.stringify({ ok: false, ...settleRes.error }))
                return
              }
              const art = await downloadVideoArtifacts({ videoUrl, videoDir: outDir })
              res.end(JSON.stringify({ ok: true, url: art.url, upstreamTaskId }))
              return
            }

            if (provider?.kind !== 'apimart' && kindHint !== 'apimart') {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '仅支持方舟或 APIMart 渠道拉取成片', kind: 'unsupported' }))
              return
            }
            const data = await getApimartTask({ baseUrl: base, apiKey: runKey, taskId: upstreamTaskId })
            const status = String(data?.status || '')
            if (status !== 'completed' && status !== 'failed' && status !== 'cancelled') {
              res.statusCode = 409
              res.end(
                JSON.stringify({
                  ok: false,
                  kind: 'still-running',
                  message: `APIMart 任务仍在进行（${status || 'unknown'}），稍后再试`,
                  status,
                }),
              )
              return
            }
            if (status !== 'completed') {
              const message = String(data?.error?.message || data?.error || `任务 ${status}`)
              res.statusCode = 422
              res.end(JSON.stringify({ ok: false, message, status }))
              return
            }
            const remoteUrl = videoUrlFromTask(data)
            if (!remoteUrl) {
              res.statusCode = 422
              res.end(JSON.stringify({ ok: false, message: '上游任务已完成但未返回视频地址' }))
              return
            }
            const settleRes = settleRecoverVideoBilling(recoverPrep, {
              model: recoverModel,
              seconds: recoverSeconds,
              res: recoverRes,
              hasVideoRef: recoverHasVideoRef,
              taskData: data,
            })
            if (settleRes?.error) {
              res.statusCode = settleRes.error.status || 402
              res.end(JSON.stringify({ ok: false, ...settleRes.error }))
              return
            }
            const dl = await downloadApimartResult({ url: remoteUrl })
            const name = `shot-vid-recover-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.mp4`
            fs.writeFileSync(path.join(outDir, name), dl.bytes)
            res.end(JSON.stringify({ ok: true, url: `/videos/${name}`, upstreamTaskId }))
          } catch (e) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: (e as Error).message }))
          }
          return
        }

        // ---- 图生视频：提交方舟任务 + 服务端轮询 + 下载产物 ----
        if (url === '/api/seedance') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')

          if (req.method === 'GET') {
            const q = new URL(req.url || '', 'http://x').searchParams
            const id = q.get('id') || ''
            const job = videoJobs.get(id)
            if (!job) {
              res.statusCode = 404
              res.end(JSON.stringify({ ok: false, message: '任务不存在', status: 'failed' }))
              return
            }
            res.end(JSON.stringify({ ok: true, ...job }))
            return
          }

          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST / GET' }))
            return
          }

          try {
            const body = await readJson(req)
            let image = String(body.image || '')
            // 参考图（reference_image）模式：张数由前端拼装，服务端不默认截断
            const refImages: string[] = Array.isArray(body.refImages)
              ? body.refImages.map((x: unknown) => String(x || '')).filter(Boolean)
              : []
            // 3D 调度视频参考（reference_video）：1~3 段
            const refVideos: string[] = Array.isArray(body.refVideos)
              ? body.refVideos.map((x: unknown) => String(x || '')).filter(Boolean).slice(0, 3)
              : []
            const generateAudio = Boolean(body.generateAudio)
            const audioRefInput = String(body.audioRef || '').trim()
            // 原生音频与首尾帧互斥：关键帧改走 reference_image，保持参考模式。
            if (generateAudio && image) {
              refImages.unshift(image)
              image = ''
            }
            // 出片输入只有三类互斥形态：首帧、全模态参考（图/视频）、纯文本。
            // 图与视频同属全模态参考，可以并存；只有首帧与参考互斥。
            const videoRefMode = refVideos.length > 0
            const refMode = refImages.length > 0
            // 全模态参考（图 / 视频）与首帧互斥
            const referenceMode = refMode || videoRefMode

            const seconds = Math.min(12, Math.max(2, Math.round(Number(body.seconds) || 5)))
            const ratio = ['16:9', '9:16', '4:3', '1:1', '3:4', '21:9'].includes(String(body.ratio))
              ? String(body.ratio)
              : '16:9'
            const rawRes = String(body.resolution || '').toLowerCase()
            const resolution =
              rawRes === '4k'
                ? '4k'
                : rawRes === '1080p'
                  ? '1080p'
                  : rawRes === '720p'
                    ? '720p'
                    : '480p'
            // 正文由前端逐字提交：服务端不追加、不兜底，空正文直接拒绝
            const prompt = String(body.prompt || '').trim()
            if (!prompt) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, kind: 'bad-request', message: '提示词为空' }))
              return
            }
            const cameraFixed = Boolean(body.cameraFixed)

            // 视频族解析：显式 key 在 video / videoRef 两族精确命中；视频参考必须由条目声明能力
            const wantKey = String(body.modelKey || body.model || '').trim()
            let pick = videoRefMode
              ? pickVideoModel(wantKey, { needVideoRef: true, refMode: true })
              : refMode
                ? pickVideoModel(wantKey, { refMode: true })
                : pickVideoModel(wantKey)
            if (pick.error) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  kind: pick.error,
                  message:
                    pick.error === 'model-key-not-found'
                      ? `模型不存在：${wantKey || '（未选择）'}`
                      : `当前模型不支持视频参考，请选 Seedance 2.0/2.5（${pick.entry?.label || pick.entry?.model || '未命名'}）`,
                }),
              )
              return
            }
            let model = pick.entry?.model || (referenceMode ? effVideoRefModel() : effVideoModel())
            // 没有任何图片输入时只能走纯文本：仅对声明 textToVideo 的模型放行
            const textMode = !image && !referenceMode
            const supportsText = Boolean(pick.entry?.features?.textToVideo)
            if (textMode && !supportsText) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  message:
                    '没有可用输入：抽取首尾帧、连线参考图，或换一个支持文生视频的模型',
                  kind: 'bad-request',
                }),
              )
              return
            }
            let provider = pick.provider
            let runKey = providerKey(provider)
            if (!runKey) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  message: missingKeyMessage(provider),
                  kind: 'no-key',
                }),
              )
              return
            }
            if (provider && provider.kind !== 'ark' && provider.kind !== 'apimart') {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  message: '视频出片目前只支持方舟或 APIMart 渠道，请在设置里选择对应渠道的视频模型',
                  kind: 'unsupported',
                }),
              )
              return
            }
            let base = providerBaseUrl(provider)

            if (provider?.kind === 'apimart' && (refMode || videoRefMode || refImages.length > 0 || generateAudio)) {
              if (!(await probeApimartReachable({ baseUrl: base, apiKey: runKey }))) {
                const px = resolveApimartHttpsProxy()
                res.statusCode = 400
                res.end(
                  JSON.stringify({
                    ok: false,
                    kind: 'network',
                    message: px
                      ? `无法经代理 ${px} 连接 APIMart，请检查 Clash/Surge 规则是否放行 api.apib.ai`
                      : '无法连接 APIMart：请开启系统 HTTP/HTTPS 代理，或设置环境变量 HTTPS_PROXY（桌面端会自动读取 macOS 系统代理）',
                  }),
                )
                return
              }
            }

            if (provider?.kind === 'apimart') {
              const family = videoFamilyFor(model)
              if (generateAudio && family !== 'seedance-2.5') {
                res.statusCode = 400
                res.end(JSON.stringify({ ok: false, message: '当前 APIMart 视频族未接入原生音频参考', kind: 'unsupported' }))
                return
              }
              if (generateAudio && seconds < 4) {
                res.statusCode = 400
                res.end(JSON.stringify({ ok: false, message: 'Seedance 2.5 原生音频最短 4 秒', kind: 'bad-request' }))
                return
              }
              // 音色参考是可选增强：没有样本时只发 generate_audio，声音由模型决定。
              // 2026-11-22 实测 task_01M81KX9X0DN2JBVBSXS9KCGY1 通过（无 audio_url）。
              if (!family) {
                res.statusCode = 400
                res.end(
                  JSON.stringify({
                    ok: false,
                    message: `视频模型「${model}」尚未接入 APIMart 运行时`,
                    kind: 'unsupported',
                  }),
                )
                return
              }

              // 上传参考素材前先做鉴权预检，避免未登录/未验证请求消耗上游上传配额
              const preDecision = billingDecision(provider, req)
              if (preDecision?.error) {
                res.statusCode = preDecision.error.status || 401
                res.end(JSON.stringify({ ok: false, ...preDecision.error }))
                return
              }

              const skipped: string[] = []
              const refSkipReasons: string[] = []
              const refUrls: string[] = []
              const refVideoUrls: string[] = []
              // 首帧与全模态参考互斥：有参考时不提交首帧。
              const firstSource = image
              const lastSource = String(body.lastFrame || '')
              const refSources = refImages
              const effRefMode = refMode
              const effVideoRefMode = videoRefMode
              const effReferenceMode = refMode || videoRefMode
              const withFrames = !effReferenceMode
              const uploadApimartRef = async (ref: string, tag: string) => {
                const dataUrl = resolveRef(ref, root)
                if (/^https?:\/\//i.test(dataUrl)) return dataUrl
                const m = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.*)$/)
                if (!m) throw new ApimartError(`参考图格式不支持：${tag}`, { kind: 'bad-request' })
                const ext = /png/i.test(m[1]) ? 'png' : /webp/i.test(m[1]) ? 'webp' : 'jpg'
                const up = await uploadApimartImage({
                  baseUrl: base,
                  apiKey: runKey,
                  buffer: Buffer.from(m[2], 'base64'),
                  mime: m[1],
                  filename: `video-ref-${tag}.${ext}`,
                })
                return up.url
              }

              let firstFrame = ''
              let lastFrame = ''
              try {
                if (withFrames && firstSource) firstFrame = await uploadApimartRef(firstSource, 'first')
                if (withFrames && lastSource) lastFrame = await uploadApimartRef(lastSource, 'last')
                if (effRefMode) {
                  for (const r of refSources) {
                    try {
                      refUrls.push(await uploadApimartRef(r, `ref-${refUrls.length}`))
                    } catch (e) {
                      skipped.push(r)
                      const msg = e instanceof Error ? e.message : String(e)
                      refSkipReasons.push(`${r}（${msg}）`)
                    }
                  }
                  if (refUrls.length === 0) {
                    const detail = refSkipReasons.length ? refSkipReasons.join('；') : skipped.join('、')
                    throw new ApimartError(`参考图都不可用：${detail}`, { kind: 'download' })
                  }
                }
                if (effVideoRefMode) {
                  for (const r of refVideos) {
                    const v = resolveVideoRef(r, root)
                    if (v.external) {
                      refVideoUrls.push(v.external)
                      continue
                    }
                    // 本地视频（项目素材 / 生成产物）先换公网 URL：
                    // POST /uploads/videos 实测可用，返回保留 3 天的签名地址。
                    const mp4 = await ensureMp4Video(v.local)
                    try {
                      // 参考视频时长：Seedance 2.5 的参考任务边界是 2–30 秒。
                      // 不校验的话会先花一次上传配额再被上游拒绝，用户还看不到原因
                      // （上游只回「参数无效」）。注意上游那句「4 到 30 秒」是**被判成
                      // 视频编辑时**的要求，声明 omni_reference_task_type 后不适用。
                      const dur = await probeDuration(mp4.file).catch(() => 0)
                      if (dur > 0 && (dur < 2 || dur > 30)) {
                        throw new ApimartError(
                          `参考视频需 2-30 秒，当前 ${dur.toFixed(1)} 秒：${r}`,
                          { kind: 'bad-request' },
                        )
                      }
                      const up = await uploadApimartVideo({
                        baseUrl: base,
                        apiKey: runKey,
                        filePath: mp4.file,
                        mime: 'video/mp4',
                        filename: `video-ref-${refVideoUrls.length}.mp4`,
                      })
                      refVideoUrls.push(up.url)
                    } finally {
                      if (mp4.temp) {
                        try {
                          fs.unlinkSync(mp4.file)
                        } catch {
                          /* 临时转码文件删不掉不影响结果 */
                        }
                      }
                    }
                  }
                }
              } catch (e) {
                const err = e as ApimartError
                res.statusCode = 400
                res.end(
                  JSON.stringify({
                    ok: false,
                    message: err.message,
                    kind: err.kind || 'video-ref',
                  }),
                )
                return
              }

              let payload: Record<string, unknown>
              let nativeAudioUrl = ''
              const finalPrompt = prompt
              try {
                // 有参考才解析；无参考时留空，payload 只发 generate_audio（声音由模型决定）。
                // 有参考但文件不可读/不合规仍然抛错阻止提交，不静默降级。
                if (generateAudio && audioRefInput) nativeAudioUrl = await resolveApimartAudioRef(root, audioRefInput)
                payload = buildApimartVideoPayload({
                  family,
                  model,
                  prompt: finalPrompt,
                  ratio,
                  seconds,
                  resolution,
                  firstFrame,
                  lastFrame,
                  referenceImages: refUrls,
                  referenceVideos: refVideoUrls,
                  audioUrl: nativeAudioUrl,
                  generateAudio,
                })
              } catch (e) {
                const err = e as ApimartError
                res.statusCode = 400
                res.end(JSON.stringify({ ok: false, message: err.message, kind: err.kind || 'bad-request' }))
                return
              }

              const mode = generateAudio
                ? 'native'
                : videoRefMode
                  ? 'video'
                  : refMode
                    ? 'ref'
                    : textMode
                      ? 'text'
                      : 'first'
              const effectiveApimartRes =
                /^omni-flash-ext$/i.test(String(model)) && resolution === '480p' ? '720p' : resolution
              const apimartVidBill = guardApimartVideo({
                provider,
                providerKind: provider?.kind || 'apimart',
                req,
                model,
                seconds,
                res: effectiveApimartRes,
                hasVideoRef: videoRefMode,
                projectId: String(body.project || body.projectName || '').trim(),
              })
              if (apimartVidBill?.error) {
                res.statusCode = apimartVidBill.error.status || 402
                res.end(JSON.stringify({ ok: false, ...apimartVidBill.error }))
                return
              }

              if (body.dryRun) {
                releaseApimartHold(apimartVidBill || undefined)
                res.end(
                  JSON.stringify({
                    ok: true,
                    id: 'dry-run',
                    mode,
                    family,
                    model,
                    skipped,
                    request: payload,
                  }),
                )
                return
              }

              const attachProject = String(body.project || body.projectName || '').trim()
              const attachShotId = String(body.shotId || '').trim()
              const clipAttach =
                attachProject && attachShotId
                  ? { projectName: attachProject, shotId: attachShotId, modelKey: model }
                  : undefined

              const id = `v-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
              const startedAt = Date.now()
              videoJobs.set(id, { status: 'running', startedAt, prompt: finalPrompt })
              const outDir = mediaPath(root, 'videos')
              fs.mkdirSync(outDir, { recursive: true })
              res.end(JSON.stringify({ ok: true, id, mode, family, model, skipped, provider: provider?.label, prompt: finalPrompt }))

              ;(async () => {
                let taskId = ''
                try {
                  const submitted = await submitApimartVideo({ baseUrl: base, apiKey: runKey, payload })
                  taskId = submitted.taskId
                  const running = videoJobs.get(id)
                  if (running) running.taskId = taskId
                  if (apimartVidBill && !apimartVidBill.skipBilling && apimartVidBill.session?.userId) {
                    recordAsyncBillingJob({
                      upstreamTaskId: taskId,
                      localJobId: id,
                      userId: apimartVidBill.session.userId,
                      providerKind: apimartVidBill.providerKind || 'apimart',
                      model,
                      seconds,
                      res: apimartVidBill.specKey || effectiveApimartRes,
                      holdCreditsVal: apimartVidBill.holdCredits || 0,
                      status: 'held',
                      traceId: apimartVidBill.traceId || '',
                      clientType: apimartVidBill.clientType || 'web',
                      projectId: apimartVidBill.projectId || '',
                    })
                  }
                  const done = await pollApimartTask({ baseUrl: base, apiKey: runKey, taskId })
                  const videoUrl = videoUrlFromTask(done)
                  if (!videoUrl) throw new ApimartError('任务未返回视频地址', { kind: 'api' })
                  const dl = await downloadApimartResult({ url: videoUrl })
                  const name = `shot-vid-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.mp4`
                  const clipUrl = `/videos/${name}`
                  // 先结算记账，再落盘写回分镜并标记 succeeded
                  if (apimartVidBill && !apimartVidBill.skipBilling) {
                    finalizeApimartVideo(apimartVidBill, { taskData: done })
                    markAsyncBillingJobStatus(taskId, 'settled')
                  }
                  fs.writeFileSync(path.join(outDir, name), dl.bytes)
                  videoJobs.set(id, {
                    status: 'succeeded',
                    url: clipUrl,
                    startedAt,
                    elapsed: Date.now() - startedAt,
                    taskId,
                    prompt: finalPrompt,
                  })
                  if (clipAttach) {
                    persistShotClipFromVideoJob(root, clipAttach.projectName, clipAttach.shotId, clipUrl, {
                      url: clipUrl,
                      prompt: finalPrompt,
                      modelKey: clipAttach.modelKey,
                      upstreamTaskId: taskId,
                      createdAt: new Date().toISOString(),
                    })
                  }
                } catch (e) {
                  const err = e as ApimartError & { taskId?: string }
                  let message = String(err?.message || e)
                  const upstreamId = String(taskId || err?.taskId || '').trim()
                  const networkish =
                    err?.kind === 'network' || /fetch failed|网络|轮询 APIMart|下载成片/i.test(message)
                  if (upstreamId && networkish) {
                    resumeApimartVideoJob({
                      jobId: id,
                      taskId: upstreamId,
                      baseUrl: base,
                      apiKey: runKey,
                      startedAt,
                      finalPrompt,
                      outDir,
                      apimartVidBill: apimartVidBill || undefined,
                      attach: clipAttach,
                      appRoot: root,
                    })
                    return
                  }
                  releaseApimartHold(apimartVidBill || undefined, 'video_failed')
                  if (upstreamId) markAsyncBillingJobStatus(upstreamId, 'released')
                  if (upstreamId && !message.includes(upstreamId)) {
                    message = `${message}\nAPIMart task_id：${upstreamId}`
                  }
                  videoJobs.set(id, {
                    status: 'failed',
                    message,
                    startedAt,
                    elapsed: Date.now() - startedAt,
                    ...(upstreamId ? { taskId: upstreamId } : {}),
                    prompt: finalPrompt,
                  })
                }
              })()
              return
            }

            // 上传参考视频前先做鉴权预检，避免未登录请求消耗方舟 Files API 配额
            const arkPreDecision = billingDecision(provider, req)
            if (arkPreDecision?.error) {
              res.statusCode = arkPreDecision.error.status || 401
              res.end(JSON.stringify({ ok: false, ...arkPreDecision.error }))
              return
            }

            // 本地图片转 data URL（方舟访问不到 127.0.0.1）；参考图个别失效不整单失败
            let firstUrl = ''
            let lastUrl = ''
            const refUrls: string[] = []
            const refVideoUrls: string[] = []
            const skipped: string[] = []
            const refSkipReasons: string[] = []
            const tempVideos: string[] = []
            const arkImage = image
            try {
              if (refMode) {
                for (const r of refImages) {
                  try {
                    refUrls.push(resolveRef(r, root))
                  } catch (e) {
                    skipped.push(r)
                    const msg = e instanceof Error ? e.message : String(e)
                    refSkipReasons.push(`${r}（${msg}）`)
                  }
                }
                if (refUrls.length === 0) {
                  const detail = refSkipReasons.length ? refSkipReasons.join('；') : skipped.join('、')
                  throw new Error(`参考图都不可用：${detail}`)
                }
              } else if (!videoRefMode && arkImage) {
                firstUrl = resolveRef(arkImage, root)
              }

              if (videoRefMode) {
                // 2.5 的参考视频可到 30 秒；2.0 是 15 秒
                const maxDuration = pick.entry?.videoRefTaskType === 'reference' ? 30 : 15
                for (const r of refVideos) {
                  const v = resolveVideoRef(r, root)
                  if (v.external) {
                    refVideoUrls.push(v.external)
                    continue
                  }
                  const mp4 = await ensureMp4Video(v.local)
                  if (mp4.temp) tempVideos.push(mp4.file)
                  const dur = await probeDuration(mp4.file).catch(() => 0)
                  const uploaded = await ensureUploadedVideo({
                    baseUrl: base,
                    apiKey: runKey,
                    filePath: mp4.file,
                    seconds: dur,
                    maxDuration,
                  })
                  refVideoUrls.push(uploaded.downloadUrl)
                }
              }
            } catch (e) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  message: (e as Error).message,
                  kind: e instanceof FileError ? e.kind : 'video-ref',
                }),
              )
              return
            } finally {
              for (const f of tempVideos) {
                try {
                  fs.unlinkSync(f)
                } catch {
                  /* 临时文件删不掉不影响结果 */
                }
              }
            }

            const finalPrompt = prompt

            let payload: Record<string, unknown>
            try {
              payload = buildVideoPayload({
                model,
                prompt: finalPrompt,
                ratio,
                seconds,
                resolution,
                cameraFixed,
                firstFrame: firstUrl,
                referenceImages: refUrls,
                referenceVideos: refVideoUrls,
                videoRefTaskType: videoRefMode ? pick.entry?.videoRefTaskType || '' : '',
              })
            } catch (e) {
              if (!(e instanceof VideoParamError)) throw e
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  message: e.message,
                  kind: e.kind,
                  ...(e.details || {}),
                }),
              )
              return
            }

            const mode = videoRefMode ? 'video' : refMode ? 'ref' : 'first'
            const arkVidBill = guardApimartVideo({
              provider,
              providerKind: provider?.kind || 'ark',
              req,
              model,
              seconds,
              res: resolution,
              hasVideoRef: videoRefMode,
              projectId: String(body.project || body.projectName || '').trim(),
            })
            if (arkVidBill?.error) {
              res.statusCode = arkVidBill.error.status || 402
              res.end(JSON.stringify({ ok: false, ...arkVidBill.error }))
              return
            }
            // dryRun：只回显将要提交的请求体，不真的出片（调试 / 验证用）
            if (body.dryRun) {
              releaseApimartHold(arkVidBill || undefined)
              res.end(
                JSON.stringify({
                  ok: true,
                  id: 'dry-run',
                  mode,
                  model,
                  skipped,
                  request: payload,
                }),
              )
              return
            }

            const id = `v-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
            const startedAt = Date.now()
            videoJobs.set(id, { status: 'running', startedAt, prompt: finalPrompt })

            const outDir = mediaPath(root, 'videos')
            fs.mkdirSync(outDir, { recursive: true })

            res.end(JSON.stringify({ ok: true, id, mode, model, skipped, prompt: finalPrompt }))

            // 提交后后台轮询，前端继续用本地 job id 查询
            ;(async () => {
              let taskId = ''
              try {
                const submitted = await submitVideoTask({ baseUrl: base, apiKey: runKey, payload })
                taskId = submitted.taskId
                const running = videoJobs.get(id)
                if (running) running.taskId = taskId
                if (arkVidBill && !arkVidBill.skipBilling && arkVidBill.session?.userId) {
                  recordAsyncBillingJob({
                    upstreamTaskId: taskId,
                    localJobId: id,
                    userId: arkVidBill.session.userId,
                    providerKind: arkVidBill.providerKind || 'ark',
                    model,
                    seconds,
                    res: arkVidBill.specKey || resolution,
                    holdCreditsVal: arkVidBill.holdCredits || 0,
                    status: 'held',
                    traceId: arkVidBill.traceId || '',
                    clientType: arkVidBill.clientType || 'web',
                    projectId: arkVidBill.projectId || '',
                  })
                }

                const done = await pollVideoTask({ baseUrl: base, apiKey: runKey, taskId })
                const art = await downloadVideoArtifacts({
                  videoUrl: done.videoUrl,
                  videoDir: outDir,
                })
                if (arkVidBill && !arkVidBill.skipBilling) {
                  finalizeApimartVideo(arkVidBill, { taskData: done.raw || done })
                  markAsyncBillingJobStatus(taskId, 'settled')
                }
                videoJobs.set(id, {
                  status: 'succeeded',
                  url: art.url,
                  startedAt,
                  elapsed: Date.now() - startedAt,
                  taskId,
                  prompt: finalPrompt,
                })
              } catch (e) {
                releaseApimartHold(arkVidBill || undefined, 'video_failed')
                if (taskId) markAsyncBillingJobStatus(taskId, 'released')
                const raw = String((e as Error)?.message || e)
                // 方舟的 Key 会过期/被删，但设置页里仍显示「已配置」。
                // 直接把上游原话抛给用户，他看不出该怎么处理，所以补一句可操作的出路。
                const hint =
                  /API key doesn't exist|AuthenticationError|InvalidApiKey|401/i.test(raw) &&
                  provider?.kind === 'ark'
                    ? '\n\n方舟这个 Key 已失效（服务端返回认证失败）。两条出路：' +
                      '① 到设置页「字节 · 火山方舟」换上有效的 ARK Key；' +
                      '② 把「视频」和「视频参考」默认模型改成 APIMart 的 Seedance 条目（已实测可出片）。'
                    : ''
                videoJobs.set(id, {
                  status: 'failed',
                  message: raw + hint,
                  startedAt,
                  elapsed: Date.now() - startedAt,
                  ...(taskId ? { taskId } : {}),
                  prompt: finalPrompt,
                })
              }
            })()
          } catch (e) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, message: (e as Error).message }))
          }
          return
        }

        // ---- 角色面部真实感微调（P0 结构化全局精修 + P1 局部涂抹向内羽化融合）----
        if (url === '/api/character/face-refine') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }

          const routeAbort = new AbortController()
          const onClientClose = () => {
            if (!res.writableEnded) routeAbort.abort()
          }
          res.on('close', onClientClose)
          req.on('aborted', onClientClose)
          res.socket?.on('close', onClientClose)

          let billCtx: ReturnType<typeof guardApimartImage> | null = null
          try {
            let body: any
            try {
              body = await readJson(req)
            } catch (e) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  kind: 'bad-request',
                  message: (e as Error)?.message || '请求体不是合法 JSON',
                }),
              )
              return
            }

            const validated = validateFaceRefineInput(body)

            let mediaProject = ''
            if (validated.projectId) {
              try {
                mediaProject = safeProjectName(validated.projectId)
              } catch (e) {
                res.statusCode = 400
                res.end(
                  JSON.stringify({
                    ok: false,
                    kind: 'bad-request',
                    message: (e as Error).message,
                  }),
                )
                return
              }
            } else {
              const parsedPm = parseProjectMediaUrl(validated.sourceImageUrl)
              if (parsedPm) mediaProject = parsedPm.name
            }

            // 选模型与能力校验（在读图/预扣前先做快速失败）
            const picked = pickFaceRefineModel(validated.modelKey)
            if (picked.error || !picked.entry) {
              res.statusCode = picked.error?.status || 400
              res.end(
                JSON.stringify({
                  ok: false,
                  kind: picked.error?.kind || 'no-image-model',
                  message: picked.error?.message || '没有可用的图像编辑模型',
                }),
              )
              return
            }
            const imgEntry = picked.entry
            const imgProvider = picked.provider
            const kind: ProviderKind = imgProvider?.kind || 'ark'
            const model = imgEntry.model || effImageModel('view')

            // 先检查鉴权与平台计费守卫（未登录 401 / 未验证 403 / 积分不足 402）
            // 注意：先预检原图与蒙版，再预扣积分，避免参数错误白触发冻结；
            // 但未登录/无权限在平台托管模式下也应尽早拦截，所以这里先做 billingDecision 只读鉴权检查！
            const authPrecheck = billingDecision(imgProvider, req)
            if (authPrecheck?.error) {
              res.statusCode = authPrecheck.error.status || 401
              res.end(JSON.stringify({ ok: false, ...authPrecheck.error }))
              return
            }

            const imgKey = providerKey(imgProvider)
            if (!imgKey) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  kind: 'no-key',
                  message: missingKeyMessage(imgProvider),
                }),
              )
              return
            }

            // 加载底图并校验有效尺寸
            const sourceImg = await loadFaceRefineSourceImage(
              validated.sourceImageUrl,
              root,
              routeAbort.signal,
            )
            const sourceSize = probeImageSize(sourceImg.bytes)
            const ratio =
              validated.ratio ||
              (sourceSize ? inferNearestRatio(sourceSize.width, sourceSize.height) : '3:4')

            // 收集全部参考图（顺序：[角色原图, 可选参考妆容图]），提前校验避免无效图白冻结积分
            const refInputs = collectFaceRefineReferenceImages(validated)
            const extraRefs: Array<{
              ref: string
              img: { bytes: Buffer; mime: string; ext: string; dataUrl: string } | null
            }> = []
            for (const extraRef of refInputs.slice(1)) {
              if (kind === 'apimart' && /^https?:\/\//i.test(extraRef)) {
                extraRefs.push({ ref: extraRef, img: null })
              } else {
                const extraImg = await loadFaceRefineSourceImage(extraRef, root, routeAbort.signal)
                extraRefs.push({ ref: extraRef, img: extraImg })
              }
            }

            // P1 局部涂抹预检：先校验蒙版非空并推导聚焦方位提示
            let maskRegionHint = ''
            if (validated.mode === 'inpaint') {
              const maskMeta = await inspectMaskDataUrl(validated.maskDataUrl)
              maskRegionHint = formatMaskRegionHint(maskMeta.bbox, maskMeta.width, maskMeta.height)
            }

            const { appliedPrompt, summaryTraits } = buildFaceRefinePrompt(validated, {
              maskRegionHint,
            })

            // 单一事实源：上游请求规格与计费 specKey 严格一致
            const imgSpec = resolveImageRequestSpec({
              providerKind: kind,
              model,
              ratio,
              resolution: validated.resolution,
              quality: validated.quality,
            })

            // 正式预扣平台积分（BYOK 时 skipBilling=true）
            billCtx = guardApimartImage({
              provider: imgProvider,
              providerKind: kind || '*',
              req,
              model,
              n: 1,
              specKey: imgSpec.billingSpecKey,
              projectId: mediaProject,
            })
            if (billCtx?.error) {
              const errObj = billCtx.error
              billCtx = null
              res.statusCode = errObj.status || 402
              res.end(JSON.stringify({ ok: false, ...errObj }))
              return
            }

            const t0 = Date.now()
            let generatedBytes: Buffer
            let generatedExt = 'png'
            let taskDataForBilling: unknown = null

            if (kind === 'apimart') {
              const base = resolveApimartBaseUrl(imgProvider?.baseUrl)
              const allRefs: Array<{
                ref: string
                img: { bytes: Buffer; mime: string; ext: string; dataUrl: string } | null
                filenamePrefix: string
              }> = [
                { ref: validated.sourceImageUrl, img: sourceImg, filenamePrefix: 'face-source' },
                ...extraRefs.map((item, idx) => ({
                  ref: item.ref,
                  img: item.img,
                  filenamePrefix: idx === 0 ? 'face-makeup-ref' : `face-makeup-ref-${idx + 1}`,
                })),
              ]
              const refUrls: string[] = []
              let apimartProbed = false
              for (const item of allRefs) {
                if (/^https?:\/\//i.test(item.ref)) {
                  refUrls.push(item.ref)
                  continue
                }
                if (!apimartProbed && /apimart\.ai/i.test(base)) {
                  apimartProbed = true
                  if (!(await probeApimartReachable({ baseUrl: base, apiKey: imgKey }))) {
                    releaseApimartHold(billCtx || undefined, 'apimart_unreachable')
                    billCtx = null
                    const px = resolveApimartHttpsProxy()
                    res.statusCode = 400
                    res.end(
                      JSON.stringify({
                        ok: false,
                        kind: 'network',
                        message: px
                          ? `无法经代理 ${px} 连接 APIMart，请检查代理规则是否放行 api.apib.ai`
                          : '无法连接 APIMart：请开启系统 HTTP/HTTPS 代理，或设置环境变量 HTTPS_PROXY（桌面端会自动读取 macOS 系统代理）',
                      }),
                    )
                    return
                  }
                }
                const refImg = item.img || (await loadFaceRefineSourceImage(item.ref, root, routeAbort.signal))
                const up = await uploadApimartImage({
                  baseUrl: base,
                  apiKey: imgKey,
                  buffer: refImg.bytes,
                  mime: refImg.mime,
                  filename: `${item.filenamePrefix}.${refImg.ext}`,
                  signal: routeAbort.signal,
                })
                refUrls.push(up.url)
              }

              const payload = buildApimartImagePayload({
                model,
                prompt: appliedPrompt,
                ratio,
                resolution: imgSpec.apimartResolution,
                quality: imgSpec.apimartQuality,
                refUrls,
                n: 1,
              })
              const submitted = await submitApimartImage({
                baseUrl: base,
                apiKey: imgKey,
                payload,
                signal: routeAbort.signal,
              })
              if (submitted.taskId && billCtx && !billCtx.skipBilling) {
                recordPendingAsyncTask(billCtx, {
                  upstreamTaskId: submitted.taskId,
                  kind: 'face-refine',
                  pollEndpoint: '/v1/tasks/',
                  model,
                  res: imgSpec.billingSpecKey,
                  projectId: mediaProject,
                  targetMeta: { prefix: 'face-refine' },
                })
              }
              const taskData = submitted.url
                ? { result: { images: [{ url: [submitted.url] }] } }
                : await pollApimartTask({
                    baseUrl: base,
                    apiKey: imgKey,
                    taskId: submitted.taskId || '',
                    signal: routeAbort.signal,
                  })
              taskDataForBilling = taskData
              const urls = imageUrlsFromTask(taskData)
              if (!urls.length) throw new ApimartError('图像编辑任务未返回图片', { kind: 'api' })
              const dl = await downloadApimartResult({ url: urls[0], signal: routeAbort.signal })
              generatedBytes = dl.bytes
              generatedExt = /jpeg|jpg/i.test(dl.contentType)
                ? 'jpg'
                : /webp/i.test(dl.contentType)
                  ? 'webp'
                  : 'png'
            } else {
              const base = String(
                imgProvider?.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3',
              ).replace(/\/+$/, '')
              const imgEndpoint = `${base}/images/generations`
              const size = imgSpec.pixelSize
              const arkImageList = [
                sourceImg.dataUrl,
                ...extraRefs.map((item) => item.img?.dataUrl).filter((v): v is string => Boolean(v)),
              ]
              const payload: Record<string, unknown> = {
                model,
                prompt: appliedPrompt,
                size,
                ...(imgSpec.apimartQuality ? { quality: imgSpec.apimartQuality } : {}),
                response_format: 'url',
                watermark: false,
                image: arkImageList.length > 1 ? arkImageList : arkImageList[0],
              }
              const lt = linkedTimeout(routeAbort.signal, SEEDREAM_TIMEOUT_MS)
              let rawResp: any
              try {
                const r = await fetch(imgEndpoint, {
                  method: 'POST',
                  headers: {
                    Authorization: `Bearer ${imgKey}`,
                    'Content-Type': 'application/json',
                  },
                  body: JSON.stringify(payload),
                  signal: lt.signal,
                })
                const text = await r.text()
                if (!r.ok) {
                  let msg = text.slice(0, 300)
                  try {
                    const j = JSON.parse(text)
                    msg = `${j?.error?.code ?? ''} — ${j?.error?.message ?? msg}`
                  } catch {
                    /* 保持原文 */
                  }
                  const errKind = /overdue|arrear|balance|insufficient|欠费/.test(text.toLowerCase())
                    ? 'billing'
                    : r.status === 401
                      ? 'auth'
                      : 'api'
                  const err = new Error(msg) as Error & { kind?: string; status?: number }
                  err.kind = errKind
                  err.status = r.status
                  throw err
                }
                rawResp = JSON.parse(text)
              } catch (e) {
                if ((e as Error)?.name === 'AbortError') {
                  const err = new Error(lt.timedOut() ? '面部微调生成超时' : '请求已取消') as Error & {
                    kind?: string
                  }
                  err.kind = lt.timedOut() ? 'timeout' : 'aborted'
                  throw err
                }
                throw e
              } finally {
                lt.dispose()
              }

              taskDataForBilling = rawResp
              const firstItem = (Array.isArray(rawResp?.data) ? rawResp.data : []).find(
                (it: any) => it?.url || it?.b64_json,
              )
              if (!firstItem) {
                const err = new Error('上游图像接口未返回图片') as Error & {
                  kind?: string
                  status?: number
                }
                err.kind = 'api'
                err.status = 502
                throw err
              }
              if (firstItem.url) {
                const dlt = linkedTimeout(routeAbort.signal, SEEDREAM_DOWNLOAD_TIMEOUT_MS)
                try {
                  const ir = await fetch(firstItem.url, { signal: dlt.signal })
                  if (!ir.ok) throw new Error(`下载微调图片失败 HTTP ${ir.status}`)
                  const ct = ir.headers.get('content-type') || ''
                  generatedExt = /jpeg|jpg/i.test(ct) ? 'jpg' : /webp/i.test(ct) ? 'webp' : 'png'
                  generatedBytes = Buffer.from(await ir.arrayBuffer())
                } finally {
                  dlt.dispose()
                }
              } else {
                generatedBytes = Buffer.from(firstItem.b64_json, 'base64')
                generatedExt = 'png'
              }
            }

            if (routeAbort.signal.aborted) {
              releaseApimartHold(billCtx || undefined, 'client_aborted')
              billCtx = null
              if (!res.writableEnded) {
                res.statusCode = 499
                res.end(JSON.stringify({ ok: false, message: '请求已取消', kind: 'aborted' }))
              }
              return
            }

            // P1 局部涂抹：在本地执行向内羽化像素融合，保证未涂抹区域 100% 保留原图像素不变
            let finalBytes = generatedBytes
            let finalExt = generatedExt
            if (validated.mode === 'inpaint') {
              const blended = await blendFaceRefineInpaint({
                sourceBytes: sourceImg.bytes,
                generatedBytes,
                maskDataUrl: validated.maskDataUrl,
                featherRadius: validated.featherRadius,
              })
              finalBytes = blended.pngBytes
              // 强制无损 PNG 落盘，防止有损压缩污染非涂抹区域像素
              finalExt = 'png'
            }

            // 结算平台积分
            try {
              if (billCtx && !billCtx.skipBilling) {
                finalizeApimartImage(billCtx, {
                  produced: 1,
                  taskDatas: taskDataForBilling ? [taskDataForBilling] : [],
                })
                billCtx = null
              }
            } catch (billErr: any) {
              billCtx = null
              res.statusCode = 402
              res.end(
                JSON.stringify({
                  ok: false,
                  kind: 'billing',
                  message: billErr?.message || String(billErr),
                }),
              )
              return
            }

            // 落盘至项目媒体目录（或无项目时落至公共产物目录）
            const filePrefix = sanitizeCharacterPrefix(validated.characterId)
            let imageUrl = ''
            if (mediaProject) {
              const saved = saveProjectImage(root, mediaProject, finalBytes, finalExt, filePrefix)
              imageUrl = saved.url
            } else {
              fs.mkdirSync(outDir, { recursive: true })
              const name = `${filePrefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${finalExt}`
              fs.writeFileSync(path.join(outDir, name), finalBytes)
              imageUrl = `/generated/${name}`
            }

            res.end(
              JSON.stringify({
                ok: true,
                imageUrl,
                appliedPrompt,
                summaryTraits,
                mode: validated.mode,
                ...(imgSpec.effectiveResolution ? { resolution: imgSpec.effectiveResolution } : {}),
                specKey: imgSpec.billingSpecKey,
                model,
                provider: imgProvider?.label || kind,
                elapsed: Date.now() - t0,
              }),
            )
          } catch (e) {
            if (billCtx) {
              releaseApimartHold(billCtx, 'face_refine_failed')
              billCtx = null
            }
            if (res.writableEnded || res.destroyed) return
            const err = e as Error & { kind?: string; status?: number; code?: string }
            const status =
              err instanceof FaceRefineParamError
                ? err.status
                : err.kind === 'timeout'
                  ? 504
                  : err.status && err.status >= 400 && err.status < 600
                    ? err.status
                    : 500
            res.statusCode = status
            res.end(
              JSON.stringify({
                ok: false,
                message: err.message || '面部微调失败，可重试',
                kind: err.kind || (status === 400 ? 'bad-request' : 'api'),
                ...(err.code ? { code: err.code } : {}),
              }),
            )
          } finally {
            res.off('close', onClientClose)
            req.off('aborted', onClientClose)
            res.socket?.off('close', onClientClose)
          }
          return
        }

        // ---- 素材-场景/道具「标注精修」：/api/asset/refine & /api/asset/refine/presets ----
        if (url === '/api/asset/refine' || url === '/api/asset/refine/presets') {
          if (await handleAssetRefine(req, res, url)) return
        }

        if (await handleCostumeAssets(req, res, url)) return

        // ---- 项目级「多宫格提示词方案库」CRUD：/api/projects/:id/grid-plans(/:planId) ----
        const gridPlansMatch = url.match(/^\/api\/projects\/([^/]+)\/grid-plans(?:\/([^/]+))?$/)
        if (gridPlansMatch) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          try {
            const rootDir = resolveRoot(root)
            const projectId = safeProjectName(decodeURIComponent(gridPlansMatch[1]))
            const planId = gridPlansMatch[2] ? decodeURIComponent(gridPlansMatch[2]) : ''

            if (!planId) {
              if (req.method === 'GET') {
                const plans = listGridPlans(rootDir, projectId)
                res.end(JSON.stringify({ ok: true, projectId, plans }))
                return
              }
              if (req.method === 'POST') {
                const body = await readJson(req)
                const plan = createGridPlan(rootDir, projectId, body || {})
                res.statusCode = 201
                res.end(JSON.stringify({ ok: true, plan }))
                return
              }
              res.statusCode = 405
              res.end(JSON.stringify({ ok: false, message: '只支持 GET / POST' }))
              return
            }

            if (req.method === 'GET') {
              const plan = getGridPlan(rootDir, projectId, planId)
              if (!plan) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '方案不存在' }))
                return
              }
              res.end(JSON.stringify({ ok: true, plan }))
              return
            }
            if (req.method === 'PUT' || req.method === 'PATCH') {
              const body = await readJson(req)
              const plan = updateGridPlan(rootDir, projectId, planId, body || {})
              if (!plan) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '方案不存在' }))
                return
              }
              res.end(JSON.stringify({ ok: true, plan }))
              return
            }
            if (req.method === 'DELETE') {
              const deleted = deleteGridPlan(rootDir, projectId, planId)
              if (!deleted) {
                res.statusCode = 404
                res.end(JSON.stringify({ ok: false, message: '方案不存在' }))
                return
              }
              res.end(JSON.stringify({ ok: true, deleted: true, id: planId }))
              return
            }
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 GET / PUT / DELETE' }))
            return
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e), kind: 'bad-request' }))
            return
          }
        }

        // ---- 多宫格无损重切（0 积分，不触碰计费与大模型）：POST /api/storyboard-grid/reslice ----
        if (url === '/api/storyboard-grid/reslice') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          try {
            const body = await readJson(req)
            const rootDir = resolveRoot(root)
            const projectId = safeProjectName(String(body.projectId || body.project || '').trim())
            const gridJobId = String(body.gridJobId || '').trim()
            if (!gridJobId) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '缺少 gridJobId', kind: 'bad-request' }))
              return
            }
            const job = getGridJob(rootDir, projectId, gridJobId)
            if (!job) {
              res.statusCode = 404
              res.end(JSON.stringify({ ok: false, message: '未找到对应的多宫格任务记录', kind: 'not-found' }))
              return
            }
            const resliced = await resliceGridImage({
              appRoot: root,
              projectId,
              fullImageUrl: job.fullImageUrl,
              layout: job.layout,
              aspect: job.aspect,
              xSplits: Array.isArray(body.xSplits) ? body.xSplits : job.xSplits,
              ySplits: Array.isArray(body.ySplits) ? body.ySplits : job.ySplits,
              outerTrim: body.outerTrim !== undefined ? body.outerTrim : job.outerTrim,
              trimBorderPx: body.trimBorderPx !== undefined ? Number(body.trimBorderPx) : job.trimBorderPx,
              jobTag: gridJobId.slice(-8),
            })
            const updatedJob = updateGridJobSlices(rootDir, projectId, gridJobId, {
              xSplits: resliced.xSplits,
              ySplits: resliced.ySplits,
              trimBorderPx: resliced.trimBorderPx,
              slices: resliced.slices,
            })
            if (job.planId && updatedJob) {
              updateGridPlan(rootDir, projectId, job.planId, { lastJob: updatedJob })
            }
            res.end(
              JSON.stringify({
                ok: true,
                gridJobId,
                fullImageUrl: job.fullImageUrl,
                width: resliced.width,
                height: resliced.height,
                cols: resliced.cols,
                rows: resliced.rows,
                detectedSplits: {
                  x: resliced.xSplits,
                  y: resliced.ySplits,
                  outerTrim: job.outerTrim || null,
                },
                trimBorderPx: resliced.trimBorderPx,
                slices: resliced.slices,
                creditsCharged: 0,
              }),
            )
            return
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e), kind: 'bad-request' }))
            return
          }
        }

        // ---- 多宫格一键应用到画布（新建连续分镜 / 回填已有分镜首帧）：POST /api/storyboard-grid/apply ----
        if (url === '/api/storyboard-grid/apply') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          try {
            const body = await readJson(req)
            const projectId = safeProjectName(String(body.projectId || body.project || '').trim())
            const result = applyGridSlicesToProject({
              appRoot: root,
              projectId,
              episode: Number(body.episode) || 1,
              mode: body.mode === 'fill_existing' ? 'fill_existing' : 'create_new',
              mappings: Array.isArray(body.mappings) ? body.mappings : [],
            })
            res.end(JSON.stringify(result))
            return
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e), kind: 'bad-request' }))
            return
          }
        }

        // ---- 多宫格单格三档精修：POST /api/storyboard-grid/panel-refine ----
        if (url === '/api/storyboard-grid/panel-refine') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          const routeAbort = new AbortController()
          const onClientClose = () => {
            if (!res.writableEnded) routeAbort.abort()
          }
          res.on('close', onClientClose)
          req.on('aborted', onClientClose)
          res.socket?.on('close', onClientClose)

          try {
            const body = await readJson(req)
            const projectId = safeProjectName(String(body.projectId || body.project || '').trim())
            const validated = validateGridPanelRefineInput(body)
            if (!validated.ok) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: validated.message, kind: 'bad-request' }))
              return
            }
            const input = validated.data
            const { prompt, refImageUrls } = buildGridPanelRefinePrompt(input)

            const { entry: imgEntry, provider: imgProvider } = pickModel('image', String(body.modelKey || body.model || ''))
            const resParsed = parseImageResolutionInput(body.resolution)
            if (!resParsed.ok) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: resParsed.error, kind: 'bad-request' }))
              return
            }
            const panelQuality = normalizeImageQuality(body.quality)
            const panelKind: ProviderKind = imgProvider?.kind || 'ark'
            const panelModel = imgEntry?.model || effImageModel('image')
            const panelSpec = resolveImageRequestSpec({
              providerKind: panelKind,
              model: panelModel,
              ratio: input.aspect,
              resolution: resParsed.resolution,
              quality: panelQuality,
            })

            if (body.dryRun) {
              res.end(
                JSON.stringify({
                  ok: true,
                  dryRun: true,
                  projectId,
                  mode: input.mode,
                  cellIndex: input.cellIndex,
                  skillId: input.skillId,
                  aspect: input.aspect,
                  ...(panelSpec.effectiveResolution ? { resolution: panelSpec.effectiveResolution } : {}),
                  specKey: panelSpec.billingSpecKey,
                  size: panelSpec.pixelSize || input.aspect,
                  model: panelModel,
                  modelKey: imgEntry?.key || '',
                  prompt,
                  refImageUrls,
                }),
              )
              return
            }

            if (!imgEntry) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '没有可用的图像模型，请到设置页配置', kind: 'no-image-model' }))
              return
            }
            if (!isRunnableModel(imgEntry)) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: `模型「${imgEntry.label}」尚未接入运行时`, kind: 'unsupported' }))
              return
            }
            const kind: ProviderKind = imgProvider?.kind || 'ark'
            const model = imgEntry?.model || effImageModel('image')
            const imgKey = providerKey(imgProvider)
            if (!imgKey) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: missingKeyMessage(imgProvider), kind: 'no-key' }))
              return
            }

            const refAccepted =
              kind === 'apimart'
                ? imgEntry.features?.imageRef !== 'none'
                : kind === 'ark' || kind === 'ark-plan'
            const effectiveRefs = refAccepted ? refImageUrls : []

            let imageBytes: Buffer | null = null
            let imageExt = 'png'

            if (kind === 'apimart') {
              const preDecision = billingDecision(imgProvider, req)
              if (preDecision?.error) {
                res.statusCode = preDecision.error.status || 401
                res.end(JSON.stringify({ ok: false, ...preDecision.error }))
                return
              }
              const base = resolveApimartBaseUrl(imgProvider?.baseUrl)
              const featureRef = imgEntry.features?.imageRef
              const maxRefs = featureRef === 'single' ? 1 : 10
              const refUrls: string[] = []
              for (const ref of effectiveRefs) {
                if (refUrls.length >= maxRefs) break
                try {
                  if (/^https?:\/\//i.test(ref)) {
                    refUrls.push(ref)
                    continue
                  }
                  const dataUrl = ref.startsWith('data:image/') ? ref : resolveRef(ref, root)
                  const m = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.*)$/)
                  if (!m) continue
                  const ext = /png/i.test(m[1]) ? 'png' : /webp/i.test(m[1]) ? 'webp' : 'jpg'
                  const up = await uploadApimartImage({
                    baseUrl: base,
                    apiKey: imgKey,
                    buffer: Buffer.from(m[2], 'base64'),
                    mime: m[1],
                    filename: `grid-panel-ref-${refUrls.length}.${ext}`,
                    signal: routeAbort.signal,
                  })
                  refUrls.push(up.url)
                } catch {
                  /* 单张参考图上传失败继续其余参考图 */
                }
              }

              const bill = guardApimartImage({
                provider: imgProvider,
                providerKind: 'apimart',
                req,
                model,
                n: 1,
                specKey: panelSpec.billingSpecKey,
                projectId,
              })
              if (bill?.error) {
                res.statusCode = bill.error.status || 402
                res.end(JSON.stringify({ ok: false, ...bill.error }))
                return
              }

              let panelTaskId = ''
              try {
                const payload = buildApimartImagePayload({
                  model,
                  prompt,
                  ratio: input.aspect,
                  resolution: panelSpec.apimartResolution,
                  quality: panelSpec.apimartQuality,
                  refUrls,
                  n: 1,
                })
                const submitted = await submitApimartImage({
                  baseUrl: base,
                  apiKey: imgKey,
                  payload,
                  signal: routeAbort.signal,
                })
                panelTaskId = String(submitted.taskId || '').trim()
                if (panelTaskId && bill && !bill.skipBilling) {
                  recordPendingAsyncTask(bill, {
                    upstreamTaskId: panelTaskId,
                    kind: 'panel-refine',
                    pollEndpoint: '/v1/tasks/',
                    model,
                    res: panelSpec.billingSpecKey,
                    projectId,
                    targetMeta: { prefix: 'grid-panel-refine' },
                  })
                }
                const taskData = submitted.url
                  ? { result: { images: [{ url: [submitted.url] }] } }
                  : await pollApimartTask({
                      baseUrl: base,
                      apiKey: imgKey,
                      taskId: submitted.taskId || '',
                      signal: routeAbort.signal,
                    })
                const urls = imageUrlsFromTask(taskData)
                if (!urls.length) throw new ApimartError('任务未返回图片', { kind: 'api' })
                const dl = await downloadApimartResult({ url: urls[0], signal: routeAbort.signal })
                imageBytes = dl.bytes
                imageExt = /jpeg|jpg/i.test(dl.contentType) ? 'jpg' : /webp/i.test(dl.contentType) ? 'webp' : 'png'

                if (bill && !bill.skipBilling) {
                  finalizeApimartImage(bill, { produced: 1, taskDatas: [taskData] })
                  if (panelTaskId) markAsyncBillingJobStatus(panelTaskId, 'settled')
                }
              } catch (err) {
                const recoverable = Boolean(panelTaskId) && isRecoverablePollingError(err, routeAbort.signal.aborted)
                if (!recoverable) {
                  releaseApimartHold(bill || undefined, routeAbort.signal.aborted ? 'client_aborted' : 'grid_panel_refine_failed')
                  if (panelTaskId) markAsyncBillingJobStatus(panelTaskId, 'released', { errorMessage: (err as Error)?.message || 'grid_panel_refine_failed' })
                }
                throw err
              }
            } else {
              const base = String(imgProvider?.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/+$/, '')
              const imgEndpoint = `${base}/images/generations`
              const payload: Record<string, unknown> = {
                model,
                prompt,
                size: panelSpec.pixelSize,
                ...(panelSpec.apimartQuality ? { quality: panelSpec.apimartQuality } : {}),
                response_format: 'url',
                ...(refAccepted ? { watermark: false } : {}),
              }
              if (refAccepted && effectiveRefs.length) {
                payload.image = effectiveRefs
                  .map((r) => (r.startsWith('data:image/') ? r : resolveRef(r, root)))
                  .slice(0, 10)
              }

              let bill: ReturnType<typeof guardApimartImage> | null = guardApimartImage({
                provider: imgProvider,
                providerKind: kind || '*',
                req,
                model,
                n: 1,
                specKey: panelSpec.billingSpecKey,
                projectId,
              })
              if (bill?.error) {
                res.statusCode = bill.error.status || 402
                res.end(JSON.stringify({ ok: false, ...bill.error }))
                return
              }

              try {
                const lt = linkedTimeout(routeAbort.signal, SEEDREAM_TIMEOUT_MS)
                let upstreamJson: any
                try {
                  const r = await fetch(imgEndpoint, {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${imgKey}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                    signal: lt.signal,
                  })
                  const text = await r.text()
                  if (!r.ok) {
                    let msg = text.slice(0, 300)
                    try {
                      const j = JSON.parse(text)
                      msg = `${j?.error?.code ?? ''} — ${j?.error?.message ?? msg}`
                    } catch {
                      /* ignore */
                    }
                    const err = new Error(msg) as Error & { kind?: string; status?: number }
                    err.status = r.status
                    err.kind = r.status === 401 ? 'auth' : 'api'
                    throw err
                  }
                  upstreamJson = JSON.parse(text)
                } finally {
                  lt.dispose()
                }

                const firstItem = (upstreamJson?.data || []).find((it: any) => it?.url || it?.b64_json)
                if (!firstItem) throw new Error('模型接口未返回图片')
                if (firstItem.url) {
                  const lt2 = linkedTimeout(routeAbort.signal, SEEDREAM_DOWNLOAD_TIMEOUT_MS)
                  try {
                    const ir = await fetch(firstItem.url, { signal: lt2.signal })
                    if (!ir.ok) throw new Error(`下载单格精修图失败 HTTP ${ir.status}`)
                    const ct = ir.headers.get('content-type') || ''
                    imageExt = ct.includes('jpeg') || ct.includes('jpg') ? 'jpg' : ct.includes('webp') ? 'webp' : 'png'
                    imageBytes = Buffer.from(await ir.arrayBuffer())
                  } finally {
                    lt2.dispose()
                  }
                } else {
                  imageBytes = Buffer.from(firstItem.b64_json, 'base64')
                }

                if (bill && !bill.skipBilling) {
                  finalizeApimartImage(bill, { produced: 1, taskDatas: [upstreamJson] })
                  bill = null
                }
              } catch (err) {
                if (bill) {
                  releaseApimartHold(bill, routeAbort.signal.aborted ? 'client_aborted' : 'grid_panel_refine_failed')
                  bill = null
                }
                throw err
              }
            }

            if (!imageBytes || imageBytes.length === 0) {
              res.statusCode = 502
              res.end(JSON.stringify({ ok: false, message: '单格精修图片为空，请重试', kind: 'download' }))
              return
            }

            // 若修细节模式带有画笔蒙版，做本地羽化像素融合，未涂抹区域 100% 保留原像素
            let finalBytes = imageBytes
            let finalExt = imageExt
            if (input.mode === 'detail' && input.maskDataUrl) {
              try {
                const origFile = localFileForRef(input.sourceImageUrl, root)
                if (origFile && fs.existsSync(origFile)) {
                  const blended = await blendFaceRefineInpaint({
                    sourceBytes: fs.readFileSync(origFile),
                    generatedBytes: imageBytes,
                    maskDataUrl: input.maskDataUrl,
                  })
                  if (blended?.pngBytes?.length) {
                    finalBytes = blended.pngBytes
                    finalExt = 'png'
                  }
                }
              } catch {
                /* 融合异常时回退直接使用生成图 */
              }
            }

            const saved = saveProjectImage(root, projectId, finalBytes, finalExt, `grid-panel-c${String(input.cellIndex).padStart(2, '0')}`)
            res.end(
              JSON.stringify({
                ok: true,
                imageUrl: saved.url,
                mode: input.mode,
                cellIndex: input.cellIndex,
                skillId: input.skillId,
                ...(panelSpec.effectiveResolution ? { resolution: panelSpec.effectiveResolution } : {}),
                specKey: panelSpec.billingSpecKey,
              }),
            )
            return
          } catch (e: any) {
            res.statusCode = e?.status && Number(e.status) >= 400 ? Number(e.status) : 500
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e), kind: e?.kind || 'api' }))
            return
          } finally {
            res.off('close', onClientClose)
            req.off('aborted', onClientClose)
            res.socket?.off('close', onClientClose)
          }
        }

        // ---- 单格无损贴回多宫格并同步分镜卡：POST /api/storyboard-grid/panel-composite ----
        if (url === '/api/storyboard-grid/panel-composite') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          try {
            const body = await readJson(req)
            const projectId = safeProjectName(String(body.projectId || body.project || '').trim())
            const composed = await compositePanelIntoGridImage({
              appRoot: root,
              projectId,
              fullImageUrl: String(body.fullImageUrl || '').trim(),
              refinedPanelUrl: String(body.refinedPanelUrl || '').trim(),
              cellIndex: Number(body.cellIndex) || 1,
              layout: body.layout,
              aspect: body.aspect,
              xSplits: Array.isArray(body.xSplits) ? body.xSplits : null,
              ySplits: Array.isArray(body.ySplits) ? body.ySplits : null,
              trimBorderPx: Number(body.trimBorderPx) || 0,
              crop: body.crop && typeof body.crop === 'object' ? body.crop : null,
            })

            const syncedShotId = body.syncShotId
              ? syncRefinedPanelToShot({
                  appRoot: root,
                  projectId,
                  shotId: String(body.syncShotId),
                  panelUrl: composed.panelUrl,
                  prompt: typeof body.syncPrompt === 'string' ? body.syncPrompt : '',
                })
              : null

            // 若传入 planId，同步更新方案的 lastJob
            const planId = String(body.planId || '').trim()
            if (planId) {
              try {
                const rootDir = resolveRoot(root)
                const plan = getGridPlan(rootDir, projectId, planId)
                if (plan?.lastJob) {
                  const nextSlices = Array.isArray(plan.lastJob.slices)
                    ? plan.lastJob.slices.map((sl: any) =>
                        Number(sl.index) === composed.cellIndex ? { ...sl, url: composed.panelUrl } : sl,
                      )
                    : []
                  updateGridPlan(rootDir, projectId, planId, {
                    lastJob: {
                      ...plan.lastJob,
                      fullImageUrl: composed.fullImageUrl,
                      slices: nextSlices,
                    },
                  })
                }
              } catch {
                /* 方案更新失败不影响贴回结果 */
              }
            }

            res.end(
              JSON.stringify({
                ok: true,
                ...composed,
                syncedShotId,
              }),
            )
            return
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: e?.message || String(e), kind: 'bad-request' }))
            return
          }
        }

        // ---- 多宫格一次出图 + 智能切格：POST /api/storyboard-grid/generate ----
        if (url === '/api/storyboard-grid/generate') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
            return
          }
          const t0 = Date.now()
          const routeAbort = new AbortController()
          const onClientClose = () => {
            if (!res.writableEnded) routeAbort.abort()
          }
          res.on('close', onClientClose)
          req.on('aborted', onClientClose)
          res.socket?.on('close', onClientClose)

          try {
            const body = await readJson(req)
            const rootDir = resolveRoot(root)
            const projectId = safeProjectName(String(body.projectId || body.project || '').trim())
            const planId = String(body.planId || '').trim()
            const layout = normalizeGridLayout(body.layout)
            const aspect = normalizeGridAspect(body.aspect)
            const globalStyle = String(body.globalStyle || '').trim()
            const cells = Array.isArray(body.cells) ? body.cells : []
            const refAssets = Array.isArray(body.refAssets) ? body.refAssets : []
            const rawRefUrls: string[] = [
              ...(Array.isArray(body.refImageUrls) ? body.refImageUrls : []),
              ...refAssets.map((a: any) => a?.url),
            ]
              .filter(Boolean)
              .map(String)
              .filter((r) => !r.startsWith('data:image/svg'))
            const dedupRefUrls = [...new Set(rawRefUrls)].slice(0, 10)

            const hasAnyCellPrompt = cells.some((c: any) => c && String(c.prompt || '').trim())
            if (!hasAnyCellPrompt && !globalStyle) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '请至少填写一格画面提示词', kind: 'bad-request' }))
              return
            }

            const prompt = buildStoryboardGridPrompt({
              layout,
              aspect,
              globalStyle,
              cells,
              refAssets,
            })

            const { entry: imgEntry, provider: imgProvider } = pickModel('image', String(body.modelKey || body.model || ''))
            const resParsed = parseImageResolutionInput(body.resolution)
            if (!resParsed.ok) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: resParsed.error, kind: 'bad-request' }))
              return
            }
            const gridQuality = normalizeImageQuality(body.quality)
            const gridKind: ProviderKind = imgProvider?.kind || 'ark'
            const gridModel = imgEntry?.model || effImageModel('image')
            const gridImgSpec = resolveImageRequestSpec({
              providerKind: gridKind,
              model: gridModel,
              ratio: aspect,
              resolution: resParsed.resolution,
              quality: gridQuality,
            })

            if (body.dryRun) {
              res.end(
                JSON.stringify({
                  ok: true,
                  dryRun: true,
                  projectId,
                  layout,
                  aspect,
                  ...(gridImgSpec.effectiveResolution ? { resolution: gridImgSpec.effectiveResolution } : {}),
                  specKey: gridImgSpec.billingSpecKey,
                  size: gridImgSpec.pixelSize || aspect,
                  model: gridModel,
                  modelKey: imgEntry?.key || '',
                  prompt,
                  refImageUrls: dedupRefUrls,
                }),
              )
              return
            }

            if (!imgEntry) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '没有可用的图像模型，请到设置页配置', kind: 'no-image-model' }))
              return
            }
            if (!isRunnableModel(imgEntry)) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: `模型「${imgEntry.label}」尚未接入运行时`, kind: 'unsupported' }))
              return
            }
            const kind: ProviderKind = imgProvider?.kind || 'ark'
            const model = imgEntry?.model || effImageModel('image')
            const imgKey = providerKey(imgProvider)
            if (!imgKey) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: missingKeyMessage(imgProvider), kind: 'no-key' }))
              return
            }

            const refAccepted =
              kind === 'apimart'
                ? imgEntry.features?.imageRef !== 'none'
                : kind === 'ark' || kind === 'ark-plan'
            const effectiveRefs = refAccepted ? dedupRefUrls : []
            const droppedRefWarning =
              dedupRefUrls.length > 0 && !refAccepted
                ? `当前模型「${imgEntry.label}」不支持参考图，已自动降级为纯提示词出图`
                : ''

            let imageBytes: Buffer | null = null
            let imageExt = 'png'

            if (kind === 'apimart') {
              const gridPreDecision = billingDecision(imgProvider, req)
              if (gridPreDecision?.error) {
                res.statusCode = gridPreDecision.error.status || 401
                res.end(JSON.stringify({ ok: false, ...gridPreDecision.error }))
                return
              }
              const base = resolveApimartBaseUrl(imgProvider?.baseUrl)
              const featureRef = imgEntry.features?.imageRef
              const maxRefs = featureRef === 'single' ? 1 : 10
              const refUrls: string[] = []
              const needsUpload = effectiveRefs.some((r) => !/^https?:\/\//i.test(r))
              if (needsUpload && !(await probeApimartReachable({ baseUrl: base, apiKey: imgKey }))) {
                const px = resolveApimartHttpsProxy()
                res.statusCode = 400
                res.end(
                  JSON.stringify({
                    ok: false,
                    kind: 'network',
                    message: px
                      ? `无法经代理 ${px} 连接 APIMart，请检查代理规则`
                      : '无法连接 APIMart：请开启系统 HTTP/HTTPS 代理，或设置环境变量 HTTPS_PROXY',
                  }),
                )
                return
              }
              for (const ref of effectiveRefs) {
                if (refUrls.length >= maxRefs) break
                try {
                  if (/^https?:\/\//i.test(ref)) {
                    refUrls.push(ref)
                    continue
                  }
                  const dataUrl = resolveRef(ref, root)
                  const m = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.*)$/)
                  if (!m) continue
                  const ext = /png/i.test(m[1]) ? 'png' : /webp/i.test(m[1]) ? 'webp' : 'jpg'
                  const up = await uploadApimartImage({
                    baseUrl: base,
                    apiKey: imgKey,
                    buffer: Buffer.from(m[2], 'base64'),
                    mime: m[1],
                    filename: `grid-ref-${refUrls.length}.${ext}`,
                    signal: routeAbort.signal,
                  })
                  refUrls.push(up.url)
                } catch {
                  /* 单张参考图上传失败继续其余参考图 */
                }
              }

              const bill = guardApimartImage({
                provider: imgProvider,
                providerKind: 'apimart',
                req,
                model,
                n: 1,
                specKey: gridImgSpec.billingSpecKey,
                projectId,
              })
              if (bill?.error) {
                res.statusCode = bill.error.status || 402
                res.end(JSON.stringify({ ok: false, ...bill.error }))
                return
              }

              let gridTaskId = ''
              try {
                const payload = buildApimartImagePayload({
                  model,
                  prompt,
                  ratio: aspect,
                  resolution: gridImgSpec.apimartResolution,
                  quality: gridImgSpec.apimartQuality,
                  refUrls,
                  n: 1,
                })
                const submitted = await submitApimartImage({
                  baseUrl: base,
                  apiKey: imgKey,
                  payload,
                  signal: routeAbort.signal,
                })
                gridTaskId = String(submitted.taskId || '').trim()
                if (gridTaskId && bill && !bill.skipBilling) {
                  recordPendingAsyncTask(bill, {
                    upstreamTaskId: gridTaskId,
                    kind: 'grid',
                    pollEndpoint: '/v1/tasks/',
                    model,
                    res: gridImgSpec.billingSpecKey,
                    projectId,
                    targetMeta: { prefix: 'storyboard-grid' },
                  })
                }
                const taskData = submitted.url
                  ? { result: { images: [{ url: [submitted.url] }] } }
                  : await pollApimartTask({
                      baseUrl: base,
                      apiKey: imgKey,
                      taskId: submitted.taskId || '',
                      signal: routeAbort.signal,
                    })
                const urls = imageUrlsFromTask(taskData)
                if (!urls.length) throw new ApimartError('任务未返回图片', { kind: 'api' })
                const dl = await downloadApimartResult({ url: urls[0], signal: routeAbort.signal })
                imageBytes = dl.bytes
                imageExt = /jpeg|jpg/i.test(dl.contentType) ? 'jpg' : /webp/i.test(dl.contentType) ? 'webp' : 'png'

                if (bill && !bill.skipBilling) {
                  finalizeApimartImage(bill, { produced: 1, taskDatas: [taskData] })
                  if (gridTaskId) markAsyncBillingJobStatus(gridTaskId, 'settled')
                }
              } catch (err) {
                const recoverable = Boolean(gridTaskId) && isRecoverablePollingError(err, routeAbort.signal.aborted)
                if (!recoverable) {
                  releaseApimartHold(bill || undefined, routeAbort.signal.aborted ? 'client_aborted' : 'grid_generate_failed')
                  if (gridTaskId) markAsyncBillingJobStatus(gridTaskId, 'released', { errorMessage: (err as Error)?.message || 'grid_generate_failed' })
                }
                throw err
              }
            } else {
              const base = String(imgProvider?.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/+$/, '')
              const imgEndpoint = `${base}/images/generations`
              const size = gridImgSpec.pixelSize
              const payload: Record<string, unknown> = {
                model,
                prompt,
                size,
                ...(gridImgSpec.apimartQuality ? { quality: gridImgSpec.apimartQuality } : {}),
                response_format: 'url',
                ...(refAccepted ? { watermark: false } : {}),
              }
              if (refAccepted && effectiveRefs.length) {
                payload.image = effectiveRefs.map((r) => resolveRef(r, root)).slice(0, 10)
              }

              let bill: ReturnType<typeof guardApimartImage> | null = guardApimartImage({
                provider: imgProvider,
                providerKind: kind || '*',
                req,
                model,
                n: 1,
                specKey: gridImgSpec.billingSpecKey,
                projectId,
              })
              if (bill?.error) {
                res.statusCode = bill.error.status || 402
                res.end(JSON.stringify({ ok: false, ...bill.error }))
                return
              }

              try {
                const lt = linkedTimeout(routeAbort.signal, SEEDREAM_TIMEOUT_MS)
                let upstreamJson: any
                try {
                  const r = await fetch(imgEndpoint, {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${imgKey}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                    signal: lt.signal,
                  })
                  const text = await r.text()
                  if (!r.ok) {
                    let msg = text.slice(0, 300)
                    try {
                      const j = JSON.parse(text)
                      msg = `${j?.error?.code ?? ''} — ${j?.error?.message ?? msg}`
                    } catch {
                      /* ignore */
                    }
                    const err = new Error(msg) as Error & { kind?: string; status?: number }
                    err.status = r.status
                    err.kind = r.status === 401 ? 'auth' : 'api'
                    throw err
                  }
                  upstreamJson = JSON.parse(text)
                } finally {
                  lt.dispose()
                }

                const firstItem = (upstreamJson?.data || []).find((it: any) => it?.url || it?.b64_json)
                if (!firstItem) throw new Error('模型接口未返回图片')
                if (firstItem.url) {
                  const lt2 = linkedTimeout(routeAbort.signal, SEEDREAM_DOWNLOAD_TIMEOUT_MS)
                  try {
                    const ir = await fetch(firstItem.url, { signal: lt2.signal })
                    if (!ir.ok) throw new Error(`下载多宫格大图失败 HTTP ${ir.status}`)
                    const ct = ir.headers.get('content-type') || ''
                    imageExt = ct.includes('jpeg') || ct.includes('jpg') ? 'jpg' : ct.includes('webp') ? 'webp' : 'png'
                    imageBytes = Buffer.from(await ir.arrayBuffer())
                  } finally {
                    lt2.dispose()
                  }
                } else {
                  imageBytes = Buffer.from(firstItem.b64_json, 'base64')
                }

                if (bill && !bill.skipBilling) {
                  finalizeApimartImage(bill, { produced: 1, taskDatas: [upstreamJson] })
                  bill = null
                }
              } catch (err) {
                if (bill) {
                  releaseApimartHold(bill, routeAbort.signal.aborted ? 'client_aborted' : 'grid_generate_failed')
                  bill = null
                }
                throw err
              }
            }

            if (!imageBytes || imageBytes.length === 0) {
              res.statusCode = 502
              res.end(JSON.stringify({ ok: false, message: '多宫格图片为空，请重试', kind: 'download' }))
              return
            }

            const savedFull = saveProjectImage(root, projectId, imageBytes, imageExt, 'grid-full')
            const gridJobId = `gj_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`
            const sliced = await detectAndSliceGridImage({
              appRoot: root,
              projectId,
              fullImageUrl: savedFull.url,
              layout,
              aspect,
              jobTag: gridJobId.slice(-8),
            })

            const savedJob = saveGridJob(rootDir, projectId, {
              id: gridJobId,
              planId,
              layout,
              aspect,
              modelKey: imgEntry.key,
              fullImageUrl: savedFull.url,
              width: sliced.width,
              height: sliced.height,
              xSplits: sliced.detectedSplits.x,
              ySplits: sliced.detectedSplits.y,
              outerTrim: sliced.detectedSplits.outerTrim,
              trimBorderPx: sliced.trimBorderPx,
              slices: sliced.slices,
            })

            if (planId && savedJob) {
              updateGridPlan(rootDir, projectId, planId, { lastJob: savedJob })
            }

            res.end(
              JSON.stringify({
                ok: true,
                gridJobId,
                fullImageUrl: savedFull.url,
                width: sliced.width,
                height: sliced.height,
                cols: sliced.cols,
                rows: sliced.rows,
                detectedSplits: sliced.detectedSplits,
                trimBorderPx: sliced.trimBorderPx,
                slices: sliced.slices,
                ...(gridImgSpec.effectiveResolution ? { resolution: gridImgSpec.effectiveResolution } : {}),
                specKey: gridImgSpec.billingSpecKey,
                model,
                modelKey: imgEntry.key,
                provider: imgProvider?.label || kind,
                ...(droppedRefWarning ? { warning: droppedRefWarning } : {}),
                elapsed: Date.now() - t0,
              }),
            )
            return
          } catch (e: any) {
            if (res.writableEnded || res.destroyed) return
            const status = e?.status || (e?.kind === 'timeout' ? 504 : 500)
            res.statusCode = status
            res.end(
              JSON.stringify({
                ok: false,
                message: e?.message || String(e),
                kind: e?.kind || 'api',
              }),
            )
            return
          }
        }

        if (url !== '/api/seedream') return next()

        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        if (req.method !== 'POST') {
          res.statusCode = 405
          res.end(JSON.stringify({ ok: false, message: '只支持 POST' }))
          return
        }

        try {
          const body = await readJson(req)
          let mediaProject = ''
          if (body.project) {
            try {
              mediaProject = safeProjectName(String(body.project).trim())
            } catch (e) {
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  message: (e as Error).message,
                  kind: 'bad-request',
                }),
              )
              return
            }
          }
          const prompt = String(body.prompt || '').trim()
          if (!prompt) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: '提示词为空', kind: 'bad-request' }))
            return
          }

          // 渠道分发：方舟 Seedream 支持参考图；第三方走 OpenAI 兼容 images/generations（纯文生图）
          const cap: Cap = body.cap === 'view' ? 'view' : 'image'
          const { entry: imgEntry, provider: imgProvider } = pickModel(cap, String(body.modelKey || body.model || ''))
          if (!imgEntry) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: `没有可用的${cap === 'view' ? '三视图' : '图像'}模型，请到设置页配置`, kind: 'no-image-model' }))
            return
          }
          if (!isRunnableModel(imgEntry)) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: `模型「${imgEntry.label}」尚未接入运行时`, kind: 'unsupported' }))
            return
          }
          const kind: ProviderKind = imgProvider?.kind || 'ark'
          const model = imgEntry?.model || effImageModel(cap)
          const imgKey = providerKey(imgProvider)
          if (!imgKey) {
            res.statusCode = 400
            res.end(
              JSON.stringify({
                ok: false,
                message: missingKeyMessage(imgProvider),
                kind: 'no-key',
              }),
            )
            return
          }

          // 参考图前置校验：渠道或模型不收参考图时必须直接失败。
          // 静默丢弃参考图会让三视图 / 表情总图产出「不是这个人」的图，而用户以为成功。
          const incomingRefs = [body.refImage, ...(Array.isArray(body.refImages) ? body.refImages : [])]
            .filter(Boolean)
            .map(String)
            // 方舟不接受 svg 参考图；示例占位图是 svg，按无参考图处理
            .filter((r) => !r.startsWith('data:image/svg'))
          // apimart 由模型 features.imageRef 声明；方舟两档都收；其余渠道只做纯文生图
          const refAccepted =
            kind === 'apimart'
              ? imgEntry.features?.imageRef !== 'none'
              : kind === 'ark' || kind === 'ark-plan'
          if (incomingRefs.length && !refAccepted) {
            res.statusCode = 400
            res.end(
              JSON.stringify({
                ok: false,
                message: `模型「${imgEntry.label}」不支持参考图，请换一个支持参考图的模型`,
                kind: 'unsupported',
              }),
            )
            return
          }

          const resParsed = parseImageResolutionInput(body.resolution)
          if (!resParsed.ok) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: resParsed.error, kind: 'bad-request' }))
            return
          }
          const reqQuality = normalizeImageQuality(body.quality)

          if (kind === 'apimart') {
            const base = resolveApimartBaseUrl(imgProvider?.baseUrl)
            const ratio = String(body.ratio || '16:9')
            const n = Math.min(4, Math.max(1, Number(body.n) || 1))
            const imgSpec = resolveImageRequestSpec({
              providerKind: 'apimart',
              model,
              ratio,
              resolution: resParsed.resolution,
              size: body.size,
              quality: reqQuality,
            })
            const featureRef = imgEntry.features?.imageRef
            const rawRefs = [body.refImage, ...(Array.isArray(body.refImages) ? body.refImages : [])]
              .filter(Boolean)
              .map(String)
              .filter((r) => !r.startsWith('data:image/svg'))

            const t0 = Date.now()
            const routeAbort = new AbortController()
            const onClientClose = () => {
              if (!res.writableEnded) routeAbort.abort()
            }
            res.on('close', onClientClose)
            req.on('aborted', onClientClose)
            res.socket?.on('close', onClientClose)

            const refUrls: string[] = []
            const dropped: string[] = []
            const maxRefs = featureRef === 'single' ? 1 : 10
            const imgPreDecision = billingDecision(imgProvider, req)
            if (imgPreDecision?.error) {
              res.statusCode = imgPreDecision.error.status || 401
              res.end(JSON.stringify({ ok: false, ...imgPreDecision.error }))
              return
            }
            const needsApimartUpload = rawRefs.some((r) => !/^https?:\/\//i.test(r))
            if (
              needsApimartUpload &&
              !(await probeApimartReachable({ baseUrl: base, apiKey: imgKey }))
            ) {
              const px = resolveApimartHttpsProxy()
              res.statusCode = 400
              res.end(
                JSON.stringify({
                  ok: false,
                  kind: 'network',
                  message: px
                    ? `无法经代理 ${px} 连接 APIMart，请检查代理规则是否放行 api.apib.ai`
                    : '无法连接 APIMart：请开启系统 HTTP/HTTPS 代理，或设置环境变量 HTTPS_PROXY（桌面端会自动读取 macOS 系统代理）',
                }),
              )
              return
            }
            for (const ref of rawRefs) {
              if (refUrls.length >= maxRefs) {
                dropped.push(ref)
                continue
              }
              try {
                if (/^https?:\/\//i.test(ref)) {
                  refUrls.push(ref)
                  continue
                }
                const dataUrl = resolveRef(ref, root)
                const m = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.*)$/)
                if (!m) {
                  dropped.push(ref)
                  continue
                }
                const ext = /png/i.test(m[1]) ? 'png' : /webp/i.test(m[1]) ? 'webp' : 'jpg'
                const up = await uploadApimartImage({
                  baseUrl: base,
                  apiKey: imgKey,
                  buffer: Buffer.from(m[2], 'base64'),
                  mime: m[1],
                  filename: `ref-${refUrls.length}.${ext}`,
                  signal: routeAbort.signal,
                })
                refUrls.push(up.url)
              } catch {
                dropped.push(ref)
              }
            }
            if (rawRefs.length && refUrls.length === 0) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, message: '参考图全部不可用，请重新选择', kind: 'download', droppedRefs: dropped.length }))
              return
            }

            const apimartImgBill = guardApimartImage({
              provider: imgProvider,
              providerKind: imgProvider?.kind || 'apimart',
              req,
              model,
              n,
              specKey: imgSpec.billingSpecKey,
              projectId: mediaProject,
            })
            if (apimartImgBill?.error) {
              res.statusCode = apimartImgBill.error.status || 402
              res.end(JSON.stringify({ ok: false, ...apimartImgBill.error }))
              return
            }

            const submittedTaskIds: string[] = []
            const callApimart = async () => {
              const payload = buildApimartImagePayload({
                model,
                prompt,
                ratio,
                resolution: imgSpec.apimartResolution,
                quality: imgSpec.apimartQuality,
                refUrls,
                n: 1,
              })
              const submitted = await submitApimartImage({
                baseUrl: base,
                apiKey: imgKey,
                payload,
                signal: routeAbort.signal,
              })
              const tid = String(submitted.taskId || '').trim()
              if (tid) {
                submittedTaskIds.push(tid)
                if (apimartImgBill && !apimartImgBill.skipBilling) {
                  recordPendingAsyncTask(apimartImgBill, {
                    upstreamTaskId: tid,
                    kind: 'image',
                    pollEndpoint: '/v1/tasks/',
                    model,
                    res: imgSpec.billingSpecKey,
                    projectId: mediaProject,
                    targetMeta: { prefix: 'img', ratio },
                  })
                }
              }
              const taskData = submitted.url
                ? { result: { images: [{ url: [submitted.url] }] } }
                : await pollApimartTask({
                    baseUrl: base,
                    apiKey: imgKey,
                    taskId: tid,
                    signal: routeAbort.signal,
                  })
              const urls = imageUrlsFromTask(taskData)
              if (!urls.length) throw new ApimartError('任务未返回图片', { kind: 'api' })
              const files: { bytes: Buffer; contentType: string }[] = []
              for (const u of urls) {
                files.push(await downloadApimartResult({ url: u, signal: routeAbort.signal }))
              }
              return { files, taskData, taskId: tid }
            }

            const settled = await Promise.allSettled(Array.from({ length: n }, () => callApimart()))
            if (routeAbort.signal.aborted) {
              // 若已拿到上游 taskId，保留 held 状态供恢复接口/Reconciler 取回，不盲目退还导致坏账
              if (submittedTaskIds.length === 0) {
                releaseApimartHold(apimartImgBill || undefined, 'client_aborted')
              }
              if (!res.writableEnded) {
                res.statusCode = 499
                res.end(
                  JSON.stringify({
                    ok: false,
                    message: submittedTaskIds.length ? '请求已取消，上游任务仍在执行，可通过恢复接口取回产物' : '请求已取消',
                    kind: 'aborted',
                    ...(submittedTaskIds.length ? { upstreamTaskId: submittedTaskIds[0], taskId: submittedTaskIds[0], taskIds: submittedTaskIds } : {}),
                  }),
                )
              }
              return
            }
            const fulfilled = settled.filter(
              (s): s is PromiseFulfilledResult<{ files: { bytes: Buffer; contentType: string }[]; taskData: unknown; taskId: string }> =>
                s.status === 'fulfilled',
            )
            const timedOut = settled.filter(
              (s) => s.status === 'rejected' && (s.reason as Error & { kind?: string })?.kind === 'timeout',
            ).length
            const failed = settled.length - fulfilled.length - timedOut
            if (fulfilled.length === 0) {
              const first = settled.find((s) => s.status === 'rejected') as PromiseRejectedResult | undefined
              const e = first?.reason as (Error & { kind?: string; status?: number; taskId?: string }) | undefined
              const recoverable = submittedTaskIds.length > 0 && (timedOut > 0 || isRecoverablePollingError(e, false))
              if (!recoverable) {
                releaseApimartHold(apimartImgBill || undefined)
                for (const tid of submittedTaskIds) {
                  markAsyncBillingJobStatus(tid, 'released', { errorMessage: e?.message || 'image_failed' })
                }
              }
              res.statusCode = timedOut > 0 ? 504 : e?.status || 500
              res.end(
                JSON.stringify({
                  ok: false,
                  message: timedOut > 0 ? '生成超时，可通过恢复接口取回产物' : e?.message || '生成失败，可重试',
                  kind: timedOut > 0 ? 'timeout' : e?.kind ?? 'api',
                  timedOut,
                  ...(submittedTaskIds.length ? { upstreamTaskId: submittedTaskIds[0], taskId: submittedTaskIds[0], taskIds: submittedTaskIds } : {}),
                }),
              )
              return
            }

            try {
              const produced = fulfilled.reduce((acc, s) => acc + (s.value?.files?.length || 0), 0)
              const taskDatas = fulfilled.map((s) => s.value?.taskData).filter(Boolean)
              if (apimartImgBill && !apimartImgBill.skipBilling) {
                finalizeApimartImage(apimartImgBill, { produced: Math.max(1, produced), taskDatas })
                for (const s of fulfilled) {
                  if (s.value?.taskId) markAsyncBillingJobStatus(s.value.taskId, 'settled')
                }
              }
            } catch (billErr: any) {
              res.statusCode = 402
              res.end(JSON.stringify({ ok: false, kind: 'billing', message: billErr?.message || String(billErr) }))
              return
            }

            fs.mkdirSync(outDir, { recursive: true })
            const urls: string[] = []
            for (const item of fulfilled.flatMap((s) => s.value.files)) {
              const ext = /jpeg|jpg/i.test(item.contentType)
                ? 'jpg'
                : /webp/i.test(item.contentType)
                  ? 'webp'
                  : 'png'
              if (mediaProject) {
                const saved = saveProjectImage(root, mediaProject, item.bytes, ext, cap === 'view' ? 'char' : 'design')
                urls.push(saved.url)
              } else {
                const name = `shot-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`
                fs.writeFileSync(path.join(outDir, name), item.bytes)
                urls.push(`/generated/${name}`)
              }
            }
            if (urls.length === 0) {
              res.statusCode = 502
              res.end(JSON.stringify({ ok: false, message: '候选图片下载失败，请重试', kind: 'download' }))
              return
            }
            const allFiles = fulfilled.flatMap((s) => s.value.files)
            const firstDim = allFiles[0]?.bytes ? probeImageSize(allFiles[0].bytes) : null
            const actualSize = firstDim
              ? `${firstDim.width}x${firstDim.height}`
              : imgSpec.pixelSize || ratio
            const warnings = [
              dropped.length ? `${dropped.length} 张参考图未使用` : '',
              timedOut ? `${timedOut} 个候选超时` : '',
              failed ? `${failed} 个候选失败` : '',
            ].filter(Boolean)
            res.end(
              JSON.stringify({
                ok: true,
                urls,
                url: urls[0],
                size: actualSize,
                ...(imgSpec.effectiveResolution ? { resolution: imgSpec.effectiveResolution } : {}),
                specKey: imgSpec.billingSpecKey,
                model,
                provider: imgProvider?.label || 'APIMart',
                ...(warnings.length ? { warning: warnings.join('，') + '，已使用成功结果', timedOut, failed } : {}),
                elapsed: Date.now() - t0,
              }),
            )
            return
          }

          const base = String(imgProvider?.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3').replace(
            /\/+$/,
            '',
          )
          const imgEndpoint = `${base}/images/generations`
          const refSupported = kind === 'ark' || kind === 'ark-plan'

          const ratio = String(body.ratio || '16:9')
          const arkImgSpec = resolveImageRequestSpec({
            providerKind: kind,
            model,
            ratio,
            resolution: resParsed.resolution,
            size: body.size,
            quality: reqQuality,
          })
          const size = arkImgSpec.pixelSize
          const n = Math.min(4, Math.max(1, Number(body.n) || 1))
          const payload: Record<string, unknown> = {
            model,
            prompt,
            size,
            ...(arkImgSpec.apimartQuality ? { quality: arkImgSpec.apimartQuality } : {}),
            response_format: 'url',
            ...(refSupported ? { watermark: false } : {}),
          }
          if (refSupported && body.refImage) {
            const ref = String(body.refImage)
            // 方舟不接受 svg 参考图；示例占位图是 svg，直接跳过
            if (!ref.startsWith('data:image/svg')) payload.image = resolveRef(ref, root)
          }
          // 多参考图（角色三视图 / 场景图 / 道具图）：Seedream 4.5 的 image 字段收数组，上限 10 张。
          const multiRefs: string[] = Array.isArray(body.refImages) ? body.refImages.map(String) : []
          if (refSupported && multiRefs.length) {
            const single = payload.image ? [payload.image as string] : []
            const resolved = multiRefs
              .filter((r) => r && !r.startsWith('data:image/svg'))
              .map((r) => resolveRef(r, root))
            payload.image = [...single, ...resolved].slice(0, 10)
          }

          const t0 = Date.now()
          const routeAbort = new AbortController()
          const onClientClose = () => {
            if (!res.writableEnded) routeAbort.abort()
          }
          res.on('close', onClientClose)
          req.on('aborted', onClientClose)
          res.socket?.on('close', onClientClose)

          // n 张 = n 次独立请求（不是 sequential 组图：组图出的是一组连贯故事板，
          // 不是同一提示词的多个变体，做"候选选优"语义不对）
          const callArk = async (pl: Record<string, unknown>) => {
            const lt = linkedTimeout(routeAbort.signal, SEEDREAM_TIMEOUT_MS)
            try {
              const r = await fetch(imgEndpoint, {
                method: 'POST',
                headers: { Authorization: `Bearer ${imgKey}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(pl),
                signal: lt.signal,
              })
              const text = await r.text()
              if (!r.ok) {
                let msg = text.slice(0, 300)
                try {
                  const j = JSON.parse(text)
                  msg = `${j?.error?.code ?? ''} — ${j?.error?.message ?? msg}`
                } catch {
                  /* 保持原文 */
                }
                const kind = /overdue|arrear|balance|insufficient|欠费/.test(text.toLowerCase())
                  ? 'billing'
                  : r.status === 401
                    ? 'auth'
                    : 'api'
                const err = new Error(msg) as Error & { kind?: string; status?: number }
                err.kind = kind
                err.status = r.status
                throw err
              }
              return JSON.parse(text)
            } catch (e) {
              if ((e as Error)?.name === 'AbortError') {
                const err = new Error(lt.timedOut() ? '候选生成超时' : '请求已取消') as Error & { kind?: string }
                err.kind = lt.timedOut() ? 'timeout' : 'aborted'
                throw err
              }
              throw e
            } finally {
              lt.dispose()
            }
          }

          let otherImgBill: ReturnType<typeof guardApimartImage> | null = guardApimartImage({
            provider: imgProvider,
            providerKind: kind || '*',
            req,
            model,
            n,
            specKey: arkImgSpec.billingSpecKey,
            projectId: mediaProject,
          })
          if (otherImgBill?.error) {
            res.statusCode = otherImgBill.error.status || 402
            res.end(JSON.stringify({ ok: false, ...otherImgBill.error }))
            return
          }

          try {
            const settled = await Promise.allSettled(
              Array.from({ length: n }, () => callArk(payload)),
            )
            if (routeAbort.signal.aborted) {
              releaseApimartHold(otherImgBill || undefined, 'client_aborted')
              otherImgBill = null
              if (!res.writableEnded) {
                res.statusCode = 499
                res.end(JSON.stringify({ ok: false, message: '请求已取消', kind: 'aborted' }))
              }
              return
            }
            const fulfilled = settled.filter(
              (s): s is PromiseFulfilledResult<any> => s.status === 'fulfilled',
            )
            const timedOut = settled.filter(
              (s) => s.status === 'rejected' && (s.reason as Error & { kind?: string })?.kind === 'timeout',
            ).length
            const failed = settled.length - fulfilled.length - timedOut

            if (fulfilled.length === 0) {
              releaseApimartHold(otherImgBill || undefined, 'image_failed')
              otherImgBill = null
              const first = settled.find((s) => s.status === 'rejected') as
                | PromiseRejectedResult
                | undefined
              const e = first?.reason as (Error & { kind?: string; status?: number }) | undefined
              res.statusCode = timedOut > 0 ? 504 : e?.status || 500
              res.end(
                JSON.stringify({
                  ok: false,
                  message: timedOut > 0 ? '生成超时，可重试' : e?.message || '生成失败，可重试',
                  kind: timedOut > 0 ? 'timeout' : e?.kind ?? 'api',
                  timedOut,
                }),
              )
              return
            }

            const items: any[] = fulfilled
              .flatMap((s) => s.value?.data ?? [])
              .filter((it: any) => it?.url || it?.b64_json)
            if (items.length === 0) {
              releaseApimartHold(otherImgBill || undefined, 'image_empty')
              otherImgBill = null
              res.statusCode = 502
              res.end(JSON.stringify({ ok: false, message: '接口未返回图片', kind: 'api' }))
              return
            }

            fs.mkdirSync(outDir, { recursive: true })
            const urls: string[] = []

            let downloadFailed = 0
            for (const item of items) {
              let ext = 'png'
              let bytes: Buffer
              if (item.url) {
                const lt = linkedTimeout(routeAbort.signal, SEEDREAM_DOWNLOAD_TIMEOUT_MS)
                try {
                  const ir = await fetch(item.url, { signal: lt.signal })
                  if (!ir.ok) throw new Error(`下载生成的图片失败 HTTP ${ir.status}`)
                  const ct = ir.headers.get('content-type') || ''
                  ext =
                    ct.includes('jpeg') || ct.includes('jpg') ? 'jpg' : ct.includes('webp') ? 'webp' : 'png'
                  bytes = Buffer.from(await ir.arrayBuffer())
                } catch {
                  downloadFailed++
                  continue
                } finally {
                  lt.dispose()
                }
              } else {
                bytes = Buffer.from(item.b64_json, 'base64')
              }
              if (mediaProject) {
                // 角色三视图 / 场景道具设定图：跟随项目目录
                const saved = saveProjectImage(
                  root,
                  mediaProject,
                  bytes,
                  ext,
                  cap === 'view' ? 'char' : 'design',
                )
                urls.push(saved.url)
              } else {
                const name = `shot-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`
                fs.writeFileSync(path.join(outDir, name), bytes)
                urls.push(`/generated/${name}`)
              }
            }

            if (urls.length === 0) {
              releaseApimartHold(otherImgBill || undefined, 'image_download_failed')
              otherImgBill = null
              res.statusCode = 502
              res.end(JSON.stringify({ ok: false, message: '候选图片下载失败，请重试', kind: 'download' }))
              return
            }
            try {
              if (otherImgBill && !otherImgBill.skipBilling) {
                finalizeApimartImage(otherImgBill, {
                  produced: Math.max(1, urls.length),
                  taskDatas: fulfilled.map((s) => s.value),
                })
                otherImgBill = null
              }
            } catch (billErr: any) {
              otherImgBill = null
              res.statusCode = 402
              res.end(JSON.stringify({ ok: false, kind: 'billing', message: billErr?.message || String(billErr) }))
              return
            }
            const warnings = [
              timedOut ? `${timedOut} 个候选超时` : '',
              failed ? `${failed} 个候选失败` : '',
              downloadFailed ? `${downloadFailed} 张候选下载失败` : '',
            ].filter(Boolean)
            res.end(
              JSON.stringify({
                ok: true,
                urls,
                url: urls[0],
                size,
                resolution: arkImgSpec.effectiveResolution,
                specKey: arkImgSpec.billingSpecKey,
                model,
                provider: imgProvider?.label || kind,
                ...(warnings.length ? { warning: warnings.join('，') + '，已使用成功结果', timedOut, failed } : {}),
                elapsed: Date.now() - t0,
              }),
            )
          } catch (otherImgErr) {
            if (otherImgBill) {
              releaseApimartHold(otherImgBill, 'image_exception')
              otherImgBill = null
            }
            throw otherImgErr
          }
        } catch (e) {
          if (res.writableEnded || res.destroyed) return
          const err = e as Error & { kind?: string; status?: number }
          res.statusCode = err.status || (err.kind === 'timeout' ? 504 : 500)
          res.end(
            JSON.stringify({
              ok: false,
              message: err.message,
              kind: err.kind || 'network',
            }),
          )
        }
  }
}
