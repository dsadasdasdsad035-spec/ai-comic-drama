import { getBillingDb, withBillingTxn } from './db.mjs'
import { getBillingSettings } from './settings.mjs'
import { CREDIT_MICRO, CREDITS_PER_USD, creditsFromMicro, microFromCredits } from './constants.mjs'

export const VALID_CAPABILITIES = new Set(['text', 'image', 'video', 'audio', 'vision'])
export const VALID_METRICS = new Set(['text_in', 'text_out', 'image', 'video_second', 'audio_char', 'audio_kchar', 'request'])
export const VALID_MARKUP_MODES = new Set(['fixed_add', 'rate_add', 'hybrid'])

export function normalizeProviderKind(raw, fallback = '*') {
  const s = String(raw ?? '').trim().toLowerCase()
  return s || fallback
}

/** 推荐定价与风控常量 */
export const RECOMMENDED_MARKUP_RATE = 0.2
export const FALLBACK_MARKUP_RATE = 0.25
export const LOSS_LINE_MULTIPLIER = 1.05
export const BULK_MULTIPLIER_MIN = 1.0
export const BULK_MULTIPLIER_MAX = 5.0

const SCALE = 1_000_000n
const HALF_SCALE = 500_000n
const SEED_SCHEMA_VERSION = 5
const HIGH_IMAGE_SPECS = new Set(['2K', '4K', '8K'])

/**
 * 推荐定价模板（Credits）；与 apib.ai / apimart.ai 真实成本对齐：
 * - 常规显式模型：统一温和加价 +20%（rate_add, markup_rate = 0.20, 折合 1.20x）
 * - Seedance 2.5：按真实实测成本（720p 5s = 16.902 Credits → 3.38 Credits/秒；480p 1.50/秒；1080p 7.605/秒）+20%
 * - 未配价模型通配符 '*'：按能力维度统一 +25%（markup_rate = 0.25, 1.25x）保底防倒挂
 */
export const SEED_ROWS = [
  // --- 图像（显式覆盖主流在用生图模型） ---
  {
    capability: 'image',
    model_key: 'seedream-5-0-pro',
    metric: 'image',
    spec_key: 'default',
    credits_per_unit: 0.36,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedream 5.0 Pro 默认生图（推荐 1.20x）',
  },
  {
    capability: 'image',
    model_key: 'seedream-5-0-pro',
    metric: 'image',
    spec_key: '1K',
    credits_per_unit: 0.36,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedream 5.0 Pro 1K 生图（apib.ai $0.036/张，推荐 1.20x）',
  },
  {
    capability: 'image',
    model_key: 'seedream-5-0-pro',
    metric: 'image',
    spec_key: '2K',
    credits_per_unit: 0.72,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedream 5.0 Pro 2K 生图（apib.ai $0.072/张，推荐 1.20x）',
  },
  {
    capability: 'image',
    model_key: 'seedream-4-5',
    metric: 'image',
    spec_key: 'default',
    credits_per_unit: 0.32,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedream 4.5 默认生图（推荐 1.20x）',
  },
  {
    capability: 'image',
    model_key: 'seedream-4-0',
    metric: 'image',
    spec_key: 'default',
    credits_per_unit: 0.28,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedream 4.0 默认生图（推荐 1.20x）',
  },
  {
    capability: 'image',
    model_key: 'gpt-image-1',
    metric: 'image',
    spec_key: 'default',
    credits_per_unit: 0.8,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT Image 1 生图（推荐 1.20x）',
  },
  {
    capability: 'image',
    model_key: 'flux-2-pro',
    metric: 'image',
    spec_key: 'default',
    credits_per_unit: 0.55,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Flux 2 Pro 生图（推荐 1.20x）',
  },
  {
    capability: 'image',
    model_key: 'flux-pro',
    metric: 'image',
    spec_key: 'default',
    credits_per_unit: 0.45,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Flux Pro 生图（推荐 1.20x）',
  },
  {
    capability: 'image',
    model_key: 'imagen-4',
    metric: 'image',
    spec_key: 'default',
    credits_per_unit: 0.4,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Imagen 4 生图（推荐 1.20x）',
  },
  {
    capability: 'image',
    model_key: 'qwen-image',
    metric: 'image',
    spec_key: 'default',
    credits_per_unit: 0.25,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Qwen Image 生图（推荐 1.20x）',
  },
  {
    capability: 'image',
    model_key: 'midjourney',
    metric: 'image',
    spec_key: 'default',
    credits_per_unit: 0.6,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Midjourney 生图（推荐 1.20x）',
  },
  {
    capability: 'image',
    model_key: 'ideogram',
    metric: 'image',
    spec_key: 'default',
    credits_per_unit: 0.5,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Ideogram 生图（推荐 1.20x）',
  },
  {
    capability: 'image',
    model_key: 'grok-imagine-image',
    metric: 'image',
    spec_key: 'default',
    credits_per_unit: 0.5,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Grok Imagine 生图（推荐 1.20x）',
  },
  // --- 文本（显式覆盖主流在用文本/推理模型，防高价模型倒挂） ---
  {
    capability: 'text',
    model_key: 'nano-banana-2-lite',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.000002,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Nano Banana 2 Lite 输入 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'nano-banana-2-lite',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.000012,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Nano Banana 2 Lite 输出 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-5.1',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.00001,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-5.1 输入 token（apib.ai $1.00/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-5.1',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.00008,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-5.1 输出 token（apib.ai $8.00/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-5.4-pro',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.00024,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-5.4 Pro 输入 token（apib.ai $24/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-5.4-pro',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.00144,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-5.4 Pro 输出 token（apib.ai $144/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-5.2-pro',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.000168,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-5.2 Pro 输入 token（apib.ai $16.8/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-5.2-pro',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.001344,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-5.2 Pro 输出 token（apib.ai $134.4/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-5.5',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.00004,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-5.5 输入 token（apib.ai $4/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-5.5',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.00024,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-5.5 输出 token（apib.ai $24/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-5.4',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.00002,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-5.4 输入 token（apib.ai $2/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-5.4',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.00012,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-5.4 输出 token（apib.ai $12/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-5.2',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.000014,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-5.2 输入 token（apib.ai $1.4/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-5.2',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.000112,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-5.2 输出 token（apib.ai $11.2/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'o3-pro',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.00016,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'o3-pro 输入 token（apib.ai $16/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'o3-pro',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.00064,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'o3-pro 输出 token（apib.ai $64/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-6.1-sol',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.000016,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-6.1-Sol 推理输入 token（apib.ai $1.6/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-6.1-sol',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.00008,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-6.1-Sol 推理输出 token（apib.ai $8/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-4o',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.000025,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-4o 输入 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-4o',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.0001,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-4o 输出 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-4.1',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.00002,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-4.1 输入 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gpt-4.1',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.00008,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-4.1 输出 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'claude-opus-4',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.00015,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Claude Opus 4 输入 token（$15/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'claude-opus-4',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.00075,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Claude Opus 4 输出 token（$75/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'claude-sonnet-4',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.00003,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Claude Sonnet 4 输入 token（$3/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'claude-sonnet-4',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.00015,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Claude Sonnet 4 输出 token（$15/1M，推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gemini-2.5-pro',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.0000125,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Gemini 2.5 Pro 输入 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gemini-2.5-pro',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.0001,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Gemini 2.5 Pro 输出 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gemini-3.5-flash',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.000003,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Gemini Flash 输入 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'gemini-3.5-flash',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.000025,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Gemini Flash 输出 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'deepseek-chat',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.0000027,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'DeepSeek Chat 输入 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'deepseek-chat',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.000011,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'DeepSeek Chat 输出 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'deepseek-reasoner',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.0000055,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'DeepSeek Reasoner 输入 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'deepseek-reasoner',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.000022,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'DeepSeek Reasoner 输出 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'deepseek-v4-flash',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.000002,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'DeepSeek Flash 输入 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'deepseek-v4-flash',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.000008,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'DeepSeek Flash 输出 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'doubao-seed-1.6',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.000003,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: '豆包 Seed 1.6/2.0 输入 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'doubao-seed-1.6',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.000012,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: '豆包 Seed 1.6/2.0 输出 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'minimax-m3',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.000004,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'MiniMax M1/M3 输入 token（推荐 1.20x）',
  },
  {
    capability: 'text',
    model_key: 'minimax-m3',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.000016,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'MiniMax M1/M3 输出 token（推荐 1.20x）',
  },
  // --- 视频：Seedance 2.5 两档精确计价（无参考视频官价 ~2.16/s vs 带参考视频 -ref 实测防穿仓 ~3.38/s，补齐 4K） ---
  {
    capability: 'video',
    model_key: 'seedance-2.5',
    metric: 'video_second',
    spec_key: '480p',
    credits_per_unit: 0.9608,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.5 480p 无参考视频（apib.ai $0.0961/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.5',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 2.16,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.5 720p 无参考视频（apib.ai $0.216/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.5',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 5.346,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.5 1080p 无参考视频（apib.ai $0.5346/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.5',
    metric: 'video_second',
    spec_key: '4k',
    credits_per_unit: 8.609,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.5 4K 无参考视频（apib.ai $0.8609/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.5',
    metric: 'video_second',
    spec_key: 'default',
    credits_per_unit: 2.16,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.5 默认按 720p 无参考视频计价（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.5',
    metric: 'video_second',
    spec_key: '480p-ref',
    credits_per_unit: 1.5,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.5 480p 带参考视频防穿仓分档（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.5',
    metric: 'video_second',
    spec_key: '720p-ref',
    credits_per_unit: 3.38,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.5 720p 带参考视频（实测 5s=16.902 Credits → 3.38/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.5',
    metric: 'video_second',
    spec_key: '1080p-ref',
    credits_per_unit: 7.605,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.5 1080p 带参考视频（720p × 2.25 像素比防穿仓，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.5',
    metric: 'video_second',
    spec_key: '4k-ref',
    credits_per_unit: 12.168,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.5 4K 带参考视频防穿仓分档（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.5',
    metric: 'video_second',
    spec_key: 'default-ref',
    credits_per_unit: 3.38,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.5 默认带参考视频分档（推荐 1.20x）',
  },
  // --- 视频：Seedance 2.5 Flash / 2.6 / 2.6 Flash / 2.0 独立显式价目（防误归低价） ---
  {
    capability: 'video',
    model_key: 'seedance-2-5-flash',
    metric: 'video_second',
    spec_key: '480p',
    credits_per_unit: 0.631,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.5 Flash 480p（apib.ai $0.0631/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2-5-flash',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 1.419,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.5 Flash 720p（apib.ai $0.1419/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2-5-flash',
    metric: 'video_second',
    spec_key: 'default',
    credits_per_unit: 1.419,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.5 Flash 默认 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2-6',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 2.527,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.6 720p（apib.ai $0.2527/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2-6',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 6.221,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.6 1080p（apib.ai $0.6221/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2-6',
    metric: 'video_second',
    spec_key: '4k',
    credits_per_unit: 10.109,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.6 4K（apib.ai $1.0109/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2-6',
    metric: 'video_second',
    spec_key: 'default',
    credits_per_unit: 2.527,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.6 默认 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2-6-flash',
    metric: 'video_second',
    spec_key: '480p',
    credits_per_unit: 0.399,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.6 Flash 480p（apib.ai $0.0399/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2-6-flash',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 0.812,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.6 Flash 720p（apib.ai $0.0812/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2-6-flash',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 1.633,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.6 Flash 1080p（apib.ai $0.1633/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.0',
    metric: 'video_second',
    spec_key: '480p',
    credits_per_unit: 0.66,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.0 480p（apib.ai $0.066/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.0',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 1.42,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.0 720p（apib.ai $0.142/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.0',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 3.544,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.0 1080p（apib.ai $0.3544/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.0',
    metric: 'video_second',
    spec_key: '4k',
    credits_per_unit: 7.22,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.0 4K（apib.ai $0.722/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.0',
    metric: 'video_second',
    spec_key: 'default',
    credits_per_unit: 1.42,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.0 默认 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.0-face',
    metric: 'video_second',
    spec_key: '480p',
    credits_per_unit: 0.992,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.0 Face 480p（apib.ai $0.0992/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.0-face',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 2.136,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.0 Face 720p（apib.ai $0.2136/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance-2.0-face',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 5.0,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 2.0 Face 1080p（apib.ai $0.50/s，推荐 1.20x）',
  },
  // --- 视频：Seedance 1.x 兼容规则（补齐 1080p 防穿透） ---
  {
    capability: 'video',
    model_key: 'seedance',
    metric: 'video_second',
    spec_key: '480p',
    credits_per_unit: 0.08,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 1.x 480p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 0.15,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 1.x 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'seedance',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 0.34,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Seedance 1.x 1080p（防穿透，推荐 1.20x）',
  },
  // --- 视频：Kling v3 / v3-pro / v3-omni / v2.6 等全量显式价目（对齐 apib.ai 黄金价并补 4K） ---
  {
    capability: 'video',
    model_key: 'kling-v3',
    metric: 'video_second',
    spec_key: '480p',
    credits_per_unit: 0.672,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v3 标准 480p（apib.ai $0.0672/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v3',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 0.672,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v3 标准 720p（apib.ai $0.0672/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v3',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 0.896,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v3 Pro 1080p（apib.ai $0.0896/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v3',
    metric: 'video_second',
    spec_key: '4k',
    credits_per_unit: 4.286,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v3 4K（apib.ai $0.4286/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v3',
    metric: 'video_second',
    spec_key: 'default',
    credits_per_unit: 0.672,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v3 默认 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v3-pro',
    metric: 'video_second',
    spec_key: '480p',
    credits_per_unit: 0.896,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v3 Pro 480p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v3-pro',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 0.896,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v3 Pro 720p（apib.ai $0.0896/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v3-pro',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 1.344,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v3 Pro 1080p（含音频高档 $0.1344/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v3-pro',
    metric: 'video_second',
    spec_key: '4k',
    credits_per_unit: 4.286,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v3 Pro 4K（apib.ai $0.4286/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v3-pro',
    metric: 'video_second',
    spec_key: 'default',
    credits_per_unit: 0.896,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v3 Pro 默认 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v3-omni',
    metric: 'video_second',
    spec_key: '480p',
    credits_per_unit: 0.672,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v3 Omni 480p（apib.ai $0.0672/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v3-omni',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 0.672,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v3 Omni 720p（apib.ai $0.0672/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v3-omni',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 0.896,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v3 Omni 1080p（apib.ai $0.0896/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v3-omni',
    metric: 'video_second',
    spec_key: '4k',
    credits_per_unit: 4.286,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v3 Omni 4K（apib.ai $0.4286/s，推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v3-omni',
    metric: 'video_second',
    spec_key: 'default',
    credits_per_unit: 0.672,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v3 Omni 默认 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v2-6',
    metric: 'video_second',
    spec_key: '480p',
    credits_per_unit: 0.7,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v2.6 480p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v2-6',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 1.1,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v2.6 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'kling-v2-6',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 1.9,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Kling v2.6 1080p（推荐 1.20x）',
  },
  // --- 视频：Veo 3 / Veo 3.1 / Sora 2 / Sora 2 Pro / Vidu / Hailuo / Wan / Pixverse / Omni-Flash-Ext ---
  {
    capability: 'video',
    model_key: 'veo3',
    metric: 'video_second',
    spec_key: '480p',
    credits_per_unit: 2.0,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Veo 3 480p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'veo3',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 3.5,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Veo 3 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'veo3',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 5.0,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Veo 3 1080p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'veo3.1',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 4.0,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Veo 3.1 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'veo3.1',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 6.0,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Veo 3.1 1080p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'sora-2',
    metric: 'video_second',
    spec_key: '480p',
    credits_per_unit: 1.0,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Sora 2 480p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'sora-2',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 2.0,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Sora 2 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'sora-2',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 3.5,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Sora 2 1080p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'sora-2-pro',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 3.5,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Sora 2 Pro 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'sora-2-pro',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 5.5,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Sora 2 Pro 1080p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'vidu-q2',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 1.0,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Vidu Q2 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'vidu-q2',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 2.0,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Vidu Q2 1080p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'hailuo-2.3',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 0.9,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Hailuo 2.3 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'hailuo-2.3',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 1.8,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Hailuo 2.3 1080p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'wan2.6',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 0.85,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Wan 2.6/2.7 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'wan2.6',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 1.7,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Wan 2.6/2.7 1080p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'pixverse-v4.5',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 0.8,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Pixverse 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'pixverse-v4.5',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 1.6,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Pixverse 1080p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'omni-flash-ext',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 1.2,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Omni-Flash-Ext 720p（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'omni-flash-ext',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 2.4,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Omni-Flash-Ext 1080p（推荐 1.20x）',
  },
  // --- 口型同步（Sync Labs lipsync-2） ---
  {
    provider_kind: 'sync-labs',
    capability: 'video',
    model_key: 'lipsync-2',
    metric: 'video_second',
    spec_key: 'default',
    credits_per_unit: 0.8,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Sync Labs lipsync-2 口型同步按秒计费（推荐 1.20x）',
  },
  {
    capability: 'video',
    model_key: 'lipsync-2',
    metric: 'video_second',
    spec_key: 'default',
    credits_per_unit: 0.8,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Sync Labs lipsync-2 通用按秒计费（推荐 1.20x）',
  },
  // --- 音频 / 配音 / 音乐 ---
  {
    capability: 'audio',
    model_key: 'gpt-4o-mini-tts',
    metric: 'audio_char',
    spec_key: 'default',
    credits_per_unit: 0.00058,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'GPT-4o mini TTS 按中文折算防倒挂（0.58 Credits/千字，推荐 1.20x）',
  },
  {
    capability: 'audio',
    model_key: 'speech-02-hd',
    metric: 'audio_char',
    spec_key: 'default',
    credits_per_unit: 0.0005,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'MiniMax Speech-02 HD / 2.8 HD 配音（0.5 Credits/千字，推荐 1.20x）',
  },
  {
    capability: 'audio',
    model_key: 'speech-02-turbo',
    metric: 'audio_char',
    spec_key: 'default',
    credits_per_unit: 0.0003,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'MiniMax Speech-02 Turbo 配音（0.3 Credits/千字，推荐 1.20x）',
  },
  {
    capability: 'audio',
    model_key: 'eleven_multilingual_v2',
    metric: 'audio_char',
    spec_key: 'default',
    credits_per_unit: 0.0025,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'ElevenLabs Multilingual v2 / v3 配音（2.5 Credits/千字，推荐 1.20x）',
  },
  {
    capability: 'audio',
    model_key: 'eleven_turbo_v2_5',
    metric: 'audio_char',
    spec_key: 'default',
    credits_per_unit: 0.0015,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'ElevenLabs Turbo v2.5 配音（1.5 Credits/千字，推荐 1.20x）',
  },
  {
    capability: 'audio',
    model_key: 'seed-tts-2.0',
    metric: 'audio_char',
    spec_key: 'default',
    credits_per_unit: 0.00025,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: '火山 Seed TTS 配音（0.25 Credits/千字，推荐 1.20x）',
  },
  {
    capability: 'audio',
    model_key: 'flowmusic',
    metric: 'request',
    spec_key: 'default',
    credits_per_unit: 0.6,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Flow Music 文生音乐按次计费（apib.ai $0.06/次，推荐 1.20x）',
  },
  {
    capability: 'audio',
    model_key: 'flowmusic',
    metric: 'request',
    spec_key: 'lyrics',
    credits_per_unit: 0.2,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Flow Music 歌词生成按次计费（apib.ai $0.02/次，推荐 1.20x）',
  },
  {
    capability: 'audio',
    model_key: 'suno',
    metric: 'request',
    spec_key: 'default',
    credits_per_unit: 0.5,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Suno AI Music 主生成按次计费（apib.ai $0.05/次，推荐 1.20x）',
  },
  {
    capability: 'audio',
    model_key: 'suno',
    metric: 'request',
    spec_key: 'music',
    credits_per_unit: 0.5,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Suno AI Music 主生成 V6/V6.1 按次计费（apib.ai $0.05/次，推荐 1.20x）',
  },
  {
    capability: 'audio',
    model_key: 'suno',
    metric: 'request',
    spec_key: 'sounds',
    credits_per_unit: 0.096,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Suno 音效生成 sounds 按次计费（apib.ai $0.0096/次，推荐 1.20x）',
  },
  {
    capability: 'audio',
    model_key: 'suno',
    metric: 'request',
    spec_key: 'lyrics',
    credits_per_unit: 0.08,
    markup_mode: 'rate_add',
    markup_rate: RECOMMENDED_MARKUP_RATE,
    note: 'Suno AI 歌词生成按次计费（apib.ai $0.008/次，推荐 1.20x）',
  },
  // --- 未显式配价模型通配符 '*' 兜底规则（统一 +25% 保底防倒挂） ---
  {
    capability: 'text',
    model_key: '*',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.000004,
    markup_mode: 'rate_add',
    markup_rate: FALLBACK_MARKUP_RATE,
    note: '未配价文本模型输入兜底（+25% 保底防倒挂）',
  },
  {
    capability: 'text',
    model_key: '*',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.000024,
    markup_mode: 'rate_add',
    markup_rate: FALLBACK_MARKUP_RATE,
    note: '未配价文本模型输出兜底（+25% 保底防倒挂）',
  },
  {
    capability: 'image',
    model_key: '*',
    metric: 'image',
    spec_key: 'default',
    credits_per_unit: 0.36,
    markup_mode: 'rate_add',
    markup_rate: FALLBACK_MARKUP_RATE,
    note: '未配价生图模型兜底（+25% 保底防倒挂）',
  },
  {
    capability: 'image',
    model_key: '*',
    metric: 'image',
    spec_key: '1K',
    credits_per_unit: 0.36,
    markup_mode: 'rate_add',
    markup_rate: FALLBACK_MARKUP_RATE,
    note: '未配价生图模型 1K 兜底（+25% 保底防倒挂）',
  },
  {
    capability: 'image',
    model_key: '*',
    metric: 'image',
    spec_key: '2K',
    credits_per_unit: 0.72,
    markup_mode: 'rate_add',
    markup_rate: FALLBACK_MARKUP_RATE,
    note: '未配价生图模型 2K 兜底（+25% 保底防倒挂）',
  },
  {
    capability: 'image',
    model_key: '*',
    metric: 'image',
    spec_key: '4K',
    credits_per_unit: 1.0,
    markup_mode: 'rate_add',
    markup_rate: FALLBACK_MARKUP_RATE,
    note: '未配价生图模型 4K 兜底（+25% 保底防倒挂）',
  },
  {
    capability: 'video',
    model_key: '*',
    metric: 'video_second',
    spec_key: '480p',
    credits_per_unit: 0.5,
    markup_mode: 'rate_add',
    markup_rate: FALLBACK_MARKUP_RATE,
    note: '未配价视频模型 480p 兜底（+25% 保底防倒挂）',
  },
  {
    capability: 'video',
    model_key: '*',
    metric: 'video_second',
    spec_key: '720p',
    credits_per_unit: 1.0,
    markup_mode: 'rate_add',
    markup_rate: FALLBACK_MARKUP_RATE,
    note: '未配价视频模型 720p 兜底（+25% 保底防倒挂）',
  },
  {
    capability: 'video',
    model_key: '*',
    metric: 'video_second',
    spec_key: '1080p',
    credits_per_unit: 2.25,
    markup_mode: 'rate_add',
    markup_rate: FALLBACK_MARKUP_RATE,
    note: '未配价视频模型 1080p 兜底（+25% 保底防倒挂）',
  },
  {
    capability: 'video',
    model_key: '*',
    metric: 'video_second',
    spec_key: '4k',
    credits_per_unit: 5.0,
    markup_mode: 'rate_add',
    markup_rate: FALLBACK_MARKUP_RATE,
    note: '未配价视频模型 4K 兜底（+25% 保底防倒挂）',
  },
  {
    capability: 'video',
    model_key: '*',
    metric: 'video_second',
    spec_key: 'default',
    credits_per_unit: 1.0,
    markup_mode: 'rate_add',
    markup_rate: FALLBACK_MARKUP_RATE,
    note: '未配价视频模型默认兜底（+25% 保底防倒挂）',
  },
  {
    capability: 'audio',
    model_key: '*',
    metric: 'audio_char',
    spec_key: 'default',
    credits_per_unit: 0.00058,
    markup_mode: 'rate_add',
    markup_rate: FALLBACK_MARKUP_RATE,
    note: '未配价配音模型兜底（+25% 保底防倒挂）',
  },
  {
    capability: 'audio',
    model_key: '*',
    metric: 'request',
    spec_key: 'default',
    credits_per_unit: 0.68,
    markup_mode: 'rate_add',
    markup_rate: FALLBACK_MARKUP_RATE,
    note: '未配价音乐/音频按次兜底（+25% 保底防倒挂）',
  },
  {
    capability: 'vision',
    model_key: '*',
    metric: 'text_in',
    spec_key: 'default',
    credits_per_unit: 0.000004,
    markup_mode: 'rate_add',
    markup_rate: FALLBACK_MARKUP_RATE,
    note: '未配价视觉模型输入兜底（+25% 保底防倒挂）',
  },
  {
    capability: 'vision',
    model_key: '*',
    metric: 'text_out',
    spec_key: 'default',
    credits_per_unit: 0.000024,
    markup_mode: 'rate_add',
    markup_rate: FALLBACK_MARKUP_RATE,
    note: '未配价视觉模型输出兜底（+25% 保底防倒挂）',
  },
]

export const RECOMMENDED_PRICE_RULES = SEED_ROWS

/** 内存缓存：绑定当前 DB 实例引用，避免测试切换独立 DB 文件时读到旧缓存 */
let cacheDbRef = null
let rulesCache = null
/** 记录已在当前进程完成种子初始化/升级的 DB 实例，避免重复扫描及复活管理员硬删除的规则 */
const seededDbRefs = new WeakSet()

export function invalidatePriceRulesCache() {
  rulesCache = null
  cacheDbRef = null
}

function divRound(num, den) {
  if (den === 0n) return 0n
  if (num >= 0n) return (num + den / 2n) / den
  return -((-num + den / 2n) / den)
}

function toBigScaled(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return 0n
  return BigInt(Math.round(n * Number(SCALE)))
}

function capabilityForMetric(metric) {
  if (metric === 'text_in' || metric === 'text_out') return 'text'
  if (metric === 'image') return 'image'
  if (metric === 'video_second') return 'video'
  if (metric === 'audio_char' || metric === 'audio_kchar') return 'audio'
  return 'text'
}

function readSeedVersion(d) {
  try {
    const row = d.prepare('SELECT json FROM billing_settings WHERE id = 1').get()
    if (!row) return 0
    const obj = JSON.parse(String(row.json || '{}'))
    return Number(obj.price_seed_version) || 0
  } catch {
    return 0
  }
}

function writeSeedVersion(d, version) {
  try {
    const row = d.prepare('SELECT json FROM billing_settings WHERE id = 1').get()
    if (!row) return
    const obj = JSON.parse(String(row.json || '{}'))
    if (Number(obj.price_seed_version) === version) return
    obj.price_seed_version = version
    d.prepare('UPDATE billing_settings SET json = ? WHERE id = 1').run(JSON.stringify(obj))
  } catch {
    /* ignore malformed settings */
  }
}

export function seedPriceCatalogIfEmpty() {
  const d = getBillingDb()
  if (seededDbRefs.has(d)) return

  const oldCount = d.prepare('SELECT COUNT(*) AS c FROM price_catalog').get().c
  if (oldCount === 0) {
    const ins = d.prepare(
      `INSERT OR IGNORE INTO price_catalog (model_key, metric, spec_key, credits_per_unit, synced_at)
       VALUES (?, ?, ?, ?, datetime('now'))`,
    )
    for (const r of SEED_ROWS) ins.run(r.model_key, r.metric, r.spec_key, r.credits_per_unit)
  }

  const insRule = d.prepare(
    `INSERT OR IGNORE INTO price_rules
     (provider_kind, capability, model_key, metric, spec_key, upstream_unit_micro, markup_mode, markup_rate, markup_fixed_micro, enabled, note, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, 'system', datetime('now'))`,
  )

  const ruleCount = d.prepare('SELECT COUNT(*) AS c FROM price_rules').get().c
  if (ruleCount === 0) {
    for (const r of SEED_ROWS) {
      const pk = normalizeProviderKind(r.provider_kind ?? r.providerKind, '*')
      const cap = r.capability || capabilityForMetric(r.metric)
      const mode = r.markup_mode || 'rate_add'
      const rate = r.markup_rate ?? (r.model_key === '*' ? FALLBACK_MARKUP_RATE : RECOMMENDED_MARKUP_RATE)
      insRule.run(pk, cap, r.model_key, r.metric, r.spec_key, microFromCredits(r.credits_per_unit), mode, rate, r.note || 'seed')
    }
    writeSeedVersion(d, SEED_SCHEMA_VERSION)
    seededDbRefs.add(d)
    invalidatePriceRulesCache()
    return
  }

  const currentSeedVersion = readSeedVersion(d)
  if (currentSeedVersion < SEED_SCHEMA_VERSION) {
    let changed = false

    // 兼容存量数据库：若库内全部规则仍为未人工调整过的旧 0% 加价，启动/加载时平滑升级至推荐 1.20x（+20%）
    const auditCount = d.prepare('SELECT COUNT(*) AS c FROM price_audit_logs').get().c
    const nonLegacyCount = d
      .prepare(
        `SELECT COUNT(*) AS c FROM price_rules
         WHERE updated_by != 'system'
            OR markup_mode != 'rate_add'
            OR ABS(markup_rate) > 1e-9
            OR markup_fixed_micro != 0`,
      )
      .get().c

    if (auditCount === 0 && nonLegacyCount === 0) {
      d.prepare(
        `UPDATE price_rules
         SET markup_mode = 'rate_add',
             markup_rate = CASE WHEN model_key = '*' THEN ? ELSE ? END,
             markup_fixed_micro = 0,
             note = CASE WHEN note = '' OR note = 'seed' THEN '自动升级至推荐 1.20x' ELSE note END,
             updated_at = datetime('now')
         WHERE updated_by = 'system'`,
      ).run(FALLBACK_MARKUP_RATE, RECOMMENDED_MARKUP_RATE)
      changed = true
    }

    // 补齐缺失的新增默认规则，并上修存量未被管理员手工改动的 system 倒挂规则（保留管理员覆盖）
    const insLegacy = d.prepare(
      `INSERT OR IGNORE INTO price_catalog (model_key, metric, spec_key, credits_per_unit, synced_at)
       VALUES (?, ?, ?, ?, datetime('now'))`,
    )
    const updSystemRule = d.prepare(
      `UPDATE price_rules
       SET upstream_unit_micro = ?, note = ?, updated_at = datetime('now')
       WHERE provider_kind = ? AND capability = ? AND model_key = ? AND metric = ? AND spec_key = ?
         AND updated_by = 'system'`,
    )
    for (const r of SEED_ROWS) {
      const pk = normalizeProviderKind(r.provider_kind ?? r.providerKind, '*')
      const cap = r.capability || capabilityForMetric(r.metric)
      const mode = r.markup_mode || 'rate_add'
      const rate = r.markup_rate ?? (r.model_key === '*' ? FALLBACK_MARKUP_RATE : RECOMMENDED_MARKUP_RATE)
      const microVal = microFromCredits(r.credits_per_unit)
      const res = insRule.run(
        pk,
        cap,
        r.model_key,
        r.metric,
        r.spec_key,
        microVal,
        mode,
        rate,
        r.note || 'seed',
      )
      insLegacy.run(r.model_key, r.metric, r.spec_key, r.credits_per_unit)
      if (Number(res.changes) > 0) {
        changed = true
      } else {
        const updRes = updSystemRule.run(microVal, r.note || 'seed', pk, cap, r.model_key, r.metric, r.spec_key)
        if (Number(updRes.changes) > 0) changed = true
      }
    }

    writeSeedVersion(d, SEED_SCHEMA_VERSION)
    if (changed) invalidatePriceRulesCache()
  }

  seededDbRefs.add(d)
}

function loadRulesCache() {
  const d = getBillingDb()
  if (rulesCache && cacheDbRef === d) return rulesCache
  const rows = d.prepare('SELECT * FROM price_rules ORDER BY id ASC').all()
  rulesCache = rows.map(normalizeRuleRow)
  cacheDbRef = d
  return rulesCache
}

function normalizeRuleRow(row) {
  const providerKind = normalizeProviderKind(row.provider_kind ?? row.providerKind, '*')
  const upstreamUnitMicro = Math.max(0, Math.round(Number(row.upstream_unit_micro) || 0))
  const markupMode = VALID_MARKUP_MODES.has(row.markup_mode) ? row.markup_mode : 'rate_add'
  const markupRate = Number.isFinite(Number(row.markup_rate)) ? Math.max(0, Number(row.markup_rate)) : 0
  const markupFixedMicro = Math.max(0, Math.round(Number(row.markup_fixed_micro) || 0))
  const unit = calculateRuleCharge(
    {
      upstream_unit_micro: upstreamUnitMicro,
      markup_mode: markupMode,
      markup_rate: markupRate,
      markup_fixed_micro: markupFixedMicro,
    },
    1,
  )
  return {
    id: Number(row.id),
    provider_kind: providerKind,
    providerKind,
    capability: String(row.capability),
    model_key: String(row.model_key),
    metric: String(row.metric),
    spec_key: String(row.spec_key || 'default'),
    upstream_unit_micro: upstreamUnitMicro,
    upstream_unit_credits: upstreamUnitMicro / CREDIT_MICRO,
    markup_mode: markupMode,
    markup_rate: markupRate,
    markup_fixed_micro: markupFixedMicro,
    markup_fixed_credits: markupFixedMicro / CREDIT_MICRO,
    platform_unit_micro: unit.total_charge_micro,
    platform_unit_credits: unit.total_charge_micro / CREDIT_MICRO,
    enabled: Number(row.enabled) !== 0,
    note: String(row.note || ''),
    updated_by: String(row.updated_by || 'system'),
    updated_at: String(row.updated_at || ''),
  }
}

/**
 * 整数微元动态加价计算（彻底规避 JS 浮点精度误差）。
 * 保证 upstream_cost_micro + platform_markup_micro === total_charge_micro。
 */
export function calculateRuleCharge(rule, qty = 1) {
  const upstreamUnit = BigInt(Math.max(0, Math.round(Number(rule?.upstream_unit_micro) || 0)))
  const mode = VALID_MARKUP_MODES.has(rule?.markup_mode) ? rule.markup_mode : 'rate_add'
  const rateScaled = toBigScaled(rule?.markup_rate ?? 0)
  const fixedUnit = BigInt(Math.max(0, Math.round(Number(rule?.markup_fixed_micro) || 0)))
  const qtyScaled = toBigScaled(Math.max(0, Number(qty) || 0))

  const upstreamCost = divRound(upstreamUnit * qtyScaled, SCALE)
  let markupFromRate = 0n
  let markupFromFixed = 0n

  if (mode === 'rate_add' || mode === 'hybrid') {
    markupFromRate = divRound(upstreamCost * rateScaled, SCALE)
  }
  if (mode === 'fixed_add' || mode === 'hybrid') {
    markupFromFixed = divRound(fixedUnit * qtyScaled, SCALE)
  }

  const platformMarkup = markupFromRate + markupFromFixed
  const totalCharge = upstreamCost + platformMarkup

  const unitRateMarkup = mode === 'rate_add' || mode === 'hybrid' ? divRound(upstreamUnit * rateScaled, SCALE) : 0n
  const unitFixedMarkup = mode === 'fixed_add' || mode === 'hybrid' ? fixedUnit : 0n
  const unitPlatform = upstreamUnit + unitRateMarkup + unitFixedMarkup

  return {
    upstream_cost_micro: Number(upstreamCost),
    platform_markup_micro: Number(platformMarkup),
    platform_margin_micro: Number(platformMarkup),
    total_charge_micro: Number(totalCharge),
    upstream_cost: Number(upstreamCost) / CREDIT_MICRO,
    platform_margin: Number(platformMarkup) / CREDIT_MICRO,
    total_charged: Number(totalCharge) / CREDIT_MICRO,
    unit_upstream_micro: Number(upstreamUnit),
    unit_platform_micro: Number(unitPlatform),
  }
}

function markupMult() {
  const p = Number(getBillingSettings().usage_markup_percent) || 0
  return 1 + p / 100
}

/**
 * 规则 4 级优先级匹配（每级内先精确 spec_key 再回退 'default'）：
 * 1. 精确 provider_kind + 精确 model_key
 * 2. 精确 provider_kind + 通配符 '*'
 * 3. 通用 '*' + 精确 model_key
 * 4. 通用 '*' + 通配符 '*'（+25% 兜底）
 */
export function lookupPriceRule(capability, modelKey, metric, specKey = 'default', opts = {}) {
  const rules = loadRulesCache()
  const cap = String(capability || capabilityForMetric(metric))
  const mk = String(modelKey || '')
  const mt = String(metric || '')
  const sk = cap === 'image' ? normalizeImageSpec(specKey) : String(specKey || 'default')
  const pk = normalizeProviderKind(opts?.providerKind ?? opts?.provider_kind, '*')
  const includeWildcard = opts?.includeWildcard !== false
  // 图像高规格（2K / 4K / 8K）禁止静默回退到低价 default（1K），防止选 4K 反而按 1K 计费倒挂
  const allowDefaultFallback =
    opts?.allowDefaultFallback === true || !(cap === 'image' && HIGH_IMAGE_SPECS.has(sk))

  const enabledRules = rules.filter((r) => r.enabled && r.capability === cap && r.metric === mt)
  const findBy = (providerKind, model) =>
    enabledRules.find((r) => r.provider_kind === providerKind && r.model_key === model && r.spec_key === sk) ||
    (sk !== 'default' && allowDefaultFallback
      ? enabledRules.find((r) => r.provider_kind === providerKind && r.model_key === model && r.spec_key === 'default')
      : null)

  const candidates = []
  if (pk !== '*') {
    candidates.push(findBy(pk, mk))
    if (includeWildcard) candidates.push(findBy(pk, '*'))
  }
  candidates.push(findBy('*', mk))
  if (includeWildcard) candidates.push(findBy('*', '*'))

  for (const hit of candidates) {
    if (hit) return hit
  }
  return null
}

function lookupAudioRule(modelKey, specKey = 'default', opts = {}) {
  const rules = loadRulesCache()
  const mk = String(modelKey || '')
  const sk = String(specKey || 'default')
  const pk = normalizeProviderKind(opts?.providerKind ?? opts?.provider_kind, '*')
  const includeWildcard = opts?.includeWildcard !== false

  const enabled = rules.filter(
    (r) => r.enabled && r.capability === 'audio' && (r.metric === 'audio_char' || r.metric === 'audio_kchar'),
  )
  const findTier = (providerKind, model) => {
    for (const metric of ['audio_char', 'audio_kchar']) {
      const exact = enabled.find(
        (r) => r.provider_kind === providerKind && r.model_key === model && r.metric === metric && r.spec_key === sk,
      )
      if (exact) return exact
      if (sk !== 'default') {
        const def = enabled.find(
          (r) =>
            r.provider_kind === providerKind &&
            r.model_key === model &&
            r.metric === metric &&
            r.spec_key === 'default',
        )
        if (def) return def
      }
    }
    return null
  }

  const tiers = []
  if (pk !== '*') {
    tiers.push([pk, mk])
    if (includeWildcard) tiers.push([pk, '*'])
  }
  tiers.push(['*', mk])
  if (includeWildcard) tiers.push(['*', '*'])

  for (const [tierPk, tierMk] of tiers) {
    const hit = findTier(tierPk, tierMk)
    if (hit) return hit
  }
  return null
}

function lookupLegacyRow(modelKey, metric, specKey = 'default') {
  const d = getBillingDb()
  let row = d
    .prepare('SELECT credits_per_unit FROM price_catalog WHERE model_key = ? AND metric = ? AND spec_key = ?')
    .get(modelKey, metric, specKey)
  if (!row) {
    row = d
      .prepare('SELECT credits_per_unit FROM price_catalog WHERE model_key = ? AND metric = ? AND spec_key = ?')
      .get(modelKey, metric, 'default')
  }
  if (!row) return null
  const upstreamMicro = microFromCredits(Number(row.credits_per_unit))
  const p = Number(getBillingSettings().usage_markup_percent) || 0
  return {
    provider_kind: '*',
    providerKind: '*',
    upstream_unit_micro: upstreamMicro,
    markup_mode: 'rate_add',
    markup_rate: Math.max(FALLBACK_MARKUP_RATE, p / 100),
    markup_fixed_micro: 0,
  }
}

function resolveRuleOrFallback(capability, modelKey, metric, specKey, fallbackModelKey, fallbackCreditsPerUnit, opts = {}) {
  const providerKind = normalizeProviderKind(opts?.providerKind ?? opts?.provider_kind, '*')
  const rule =
    lookupPriceRule(capability, modelKey, metric, specKey, { providerKind }) ||
    (fallbackModelKey ? lookupPriceRule(capability, fallbackModelKey, metric, specKey, { providerKind }) : null) ||
    lookupLegacyRow(modelKey, metric, specKey) ||
    (fallbackModelKey ? lookupLegacyRow(fallbackModelKey, metric, specKey) : null)
  if (rule) return rule
  const settingsMarkup = Number(getBillingSettings().usage_markup_percent) || 0
  return {
    provider_kind: providerKind,
    providerKind,
    upstream_unit_micro: microFromCredits(fallbackCreditsPerUnit),
    markup_mode: 'rate_add',
    markup_rate: Math.max(FALLBACK_MARKUP_RATE, settingsMarkup / 100),
    markup_fixed_micro: 0,
  }
}

/**
 * 从 ModelEntry.model 字符串归一化价目键（严格防误匹配）：
 * 仅对明确日期快照/规范别名做收敛，严禁宽泛模糊归并（避免 seedance-2.0/2-6 误归 1.x，
 * 避免 gpt-5.4-pro/gpt-5.2-pro/gpt-5.5 误归 gpt-5.1，避免 seedance-2-5-flash 误归 seedance-2.5）。
 */
export function modelKeyFromId(model) {
  const m = String(model || '').trim().toLowerCase()
  const rawBase = m.split('/').pop().split(':')[0] || ''
  if (!rawBase) return 'default'
  // 剥离本仓库预设条目常见前缀（如 apimart-video-seedance-2-5、ark-image-seedream-5-0-pro）
  const base = rawBase.replace(
    /^(?:apimart|ark|openai|anthropic|deepseek|minimax|elevenlabs)-(?:text|image|view|video|videoref|audio|vision|music)-/i,
    '',
  )
  // 音频 / 音乐优先（避免 gpt-4o-mini-tts 被 gpt-4o 吞掉）
  if (/^gpt-4o-mini-tts(?:[-_ .].*)?$/i.test(base)) return 'gpt-4o-mini-tts'
  if (/^flow[-_ ]?music$/i.test(base)) return 'flowmusic'
  if (/^(?:suno|ai[-_ ]?music)(?:[-_ .]*v?6(?:\.1|-1)?(?:[-_ .]*(?:wild|mini))?)?$/i.test(base)) return 'suno'
  if (/^speech[-_ .]*(?:02|2[.\-_ ]?8)[-_ .]*turbo$/i.test(base)) return 'speech-02-turbo'
  if (/^speech[-_ .]*(?:02|2[.\-_ ]?8)[-_ .]*hd$/i.test(base)) return 'speech-02-hd'
  if (/^eleven[_-]?turbo/i.test(base)) return 'eleven_turbo_v2_5'
  if (/^eleven[_-]?(?:multilingual|v3)/i.test(base)) return 'eleven_multilingual_v2'
  if (/^(?:seed[-_ .]*tts|volc[-_ .]*tts)/i.test(base)) return 'seed-tts-2.0'

  // 图像：仅收敛明确日期后缀，不吞掉 5-5 / 5-0-flash / 5-0-lite 等不同型号
  if (/^(?:doubao-)?seedream[-_ .]*5[-_ .]*0[-_ .]*pro(?:-\d{4,8})?$/i.test(base)) return 'seedream-5-0-pro'
  if (/^(?:doubao-)?seedream[-_ .]*4[-_ .]*5(?:-\d{4,8})?$/i.test(base)) return 'seedream-4-5'
  if (/^(?:doubao-)?seedream[-_ .]*4[-_ .]*0(?:-\d{4,8})?$/i.test(base)) return 'seedream-4-0'

  // 视频：严格区分每一代与 flash / face / pro 变体，彻底消除 seedance 2.0/2.6 误归 1.x 倒挂
  if (/^(?:doubao-)?seedance[-_ ]?v?2[.\-_ ]5[-_ .]*flash$/i.test(base)) return 'seedance-2-5-flash'
  if (/^(?:doubao-)?seedance[-_ ]?v?2[.\-_ ]5(?:[-_ .]*(?:pro|hd|std|standard|\d{6,8}))?$/i.test(base)) return 'seedance-2.5'
  if (/^(?:doubao-)?seedance[-_ ]?v?2[.\-_ ]6[-_ .]*flash$/i.test(base)) return 'seedance-2-6-flash'
  if (/^(?:doubao-)?seedance[-_ ]?v?2[.\-_ ]6(?:-\d{6,8})?$/i.test(base)) return 'seedance-2-6'
  if (/^(?:doubao-)?seedance[-_ ]?v?2[.\-_ ]0[-_ .]*fast[-_ .]*face$/i.test(base)) return 'seedance-2.0-fast-face'
  if (/^(?:doubao-)?seedance[-_ ]?v?2[.\-_ ]0[-_ .]*fast$/i.test(base)) return 'seedance-2.0-fast'
  if (/^(?:doubao-)?seedance[-_ ]?v?2[.\-_ ]0[-_ .]*face$/i.test(base)) return 'seedance-2.0-face'
  if (/^(?:doubao-)?seedance[-_ ]?v?2[.\-_ ]0[-_ .]*mini$/i.test(base)) return 'seedance-2.0-mini'
  if (/^(?:doubao-)?seedance[-_ ]?v?2[.\-_ ]0(?:[-_ .]*(?:pro|std|\d{6,8}))?$/i.test(base)) return 'seedance-2.0'
  // 仅 1.x 系列或裸 'seedance' 才归入旧 seedance 规则，严禁捕获 2.x/3.x！
  if (/^(?:doubao-)?seedance(?:[-_ ]?v?1(?:[.\-_ ][0-9]+)?(?:[-_ .].*)?)?$/i.test(base)) return 'seedance'
  if (/^kling[-_ .]*v?3[-_ .]*omni$/i.test(base)) return 'kling-v3-omni'
  if (/^kling[-_ .]*v?3[-_ .]*pro$/i.test(base)) return 'kling-v3-pro'
  if (/^kling[-_ .]*v?3$/i.test(base)) return 'kling-v3'
  if (/^kling[-_ .]*v?2[.\-_ ]?6$/i.test(base)) return 'kling-v2-6'
  if (/^lipsync[-_ .]*2$/i.test(base)) return 'lipsync-2'

  // 文本：仅收敛明确日期快照，严禁把 gpt-5.4-pro / gpt-5.2-pro / gpt-5.5 归入 gpt-5.1
  if (/^nano-banana-2-lite$/i.test(base)) return 'nano-banana-2-lite'
  if (/^gpt-5\.1(?:-\d{4}-\d{2}-\d{2})?$/i.test(base)) return 'gpt-5.1'
  if (/^gpt-5\.2(?:-\d{4}-\d{2}-\d{2})?$/i.test(base)) return 'gpt-5.2'
  if (/^gpt-4o(?:-\d{4}-\d{2}-\d{2})?$/i.test(base)) return 'gpt-4o'
  if (/^gpt-4\.1(?:-\d{4}-\d{2}-\d{2})?$/i.test(base)) return 'gpt-4.1'
  if (/^claude[-_ .]*opus(?:[-_ .]*4(?:[-_ .]*(?:[0-9]+|latest))?)?$/i.test(base)) return 'claude-opus-4'
  if (/^claude[-_ .]*sonnet(?:[-_ .]*4(?:[-_ .]*(?:[0-9]+|latest))?)?$/i.test(base)) return 'claude-sonnet-4'
  if (/^doubao[-_ .]*seed[-_ .]*1[.\-_ ]?6/i.test(base)) return 'doubao-seed-1.6'
  return base
}

/** 归一化图像规格键（支持 1K / 2K / 4K / 8K 与像素尺寸自动识别） */
export function normalizeImageSpec(rawSpec) {
  const s = String(rawSpec || '').trim()
  if (!s) return 'default'
  const lower = s.toLowerCase()
  if (lower === 'default') return 'default'
  if (lower === '1k' || lower === '1024' || lower === '1024x1024') return '1K'
  if (lower === '2k' || lower === '2048' || lower === '2048x2048') return '2K'
  if (lower === '4k' || lower === '4096' || lower === '4096x4096') return '4K'
  if (lower === '8k') return '8K'
  const dimMatch = lower.match(/^(\d{3,5})\s*[x×]\s*(\d{3,5})$/)
  if (dimMatch) {
    const maxDim = Math.max(Number(dimMatch[1]), Number(dimMatch[2]))
    if (maxDim >= 3840) return '4K'
    if (maxDim >= 1920) return '2K'
    if (maxDim >= 768) return '1K'
  }
  return s
}

export function normalizeVideoSpec(res, opts = {}) {
  const raw = String(res || '480p').trim().toLowerCase()
  const hasRef = Boolean(opts?.hasVideoRef) || raw.endsWith('-ref')
  const clean = raw.replace(/-ref$/, '')
  let base = 'default'
  if (clean.includes('4k') || clean.includes('2160')) base = '4k'
  else if (clean.includes('1080')) base = '1080p'
  else if (clean.includes('720')) base = '720p'
  else if (clean.includes('480')) base = '480p'
  return hasRef ? `${base}-ref` : base
}

export function estimateTextBreakdown(model, promptTokensEst, maxOutputTokens, opts = {}) {
  const providerKind = normalizeProviderKind(opts?.providerKind ?? opts?.provider_kind, '*')
  const key = modelKeyFromId(model)
  const inRule = resolveRuleOrFallback('text', key, 'text_in', 'default', 'gpt-5.1', 0.00001, { providerKind })
  const outRule = resolveRuleOrFallback('text', key, 'text_out', 'default', 'gpt-5.1', 0.00008, { providerKind })
  const inTok = Math.max(1, Number(promptTokensEst) || 500)
  const outTok = Math.max(1, Number(maxOutputTokens) || 1024)
  const inCharge = calculateRuleCharge(inRule, inTok)
  const outCharge = calculateRuleCharge(outRule, outTok)
  const upstreamMicro = inCharge.upstream_cost_micro + outCharge.upstream_cost_micro
  const markupMicro = inCharge.platform_markup_micro + outCharge.platform_markup_micro
  const totalMicro = upstreamMicro + markupMicro
  return {
    provider_kind: providerKind,
    providerKind,
    upstream_cost_micro: upstreamMicro,
    platform_markup_micro: markupMicro,
    platform_margin_micro: markupMicro,
    total_charge_micro: totalMicro,
    upstream_cost: upstreamMicro / CREDIT_MICRO,
    platform_margin: markupMicro / CREDIT_MICRO,
    total_charged: totalMicro / CREDIT_MICRO,
  }
}

export function settleTextBreakdown(model, usage, opts = {}) {
  const providerKind = normalizeProviderKind(opts?.providerKind ?? opts?.provider_kind, '*')
  const cap = opts?.capability === 'vision' ? 'vision' : 'text'
  const key = modelKeyFromId(model)
  const inRule = resolveRuleOrFallback(cap, key, 'text_in', 'default', 'gpt-5.1', 0.000004, { providerKind })
  const outRule = resolveRuleOrFallback(cap, key, 'text_out', 'default', 'gpt-5.1', 0.000024, { providerKind })
  // 兼容 chat/completions (prompt_tokens/completion_tokens) 与 /responses (input_tokens/output_tokens)
  const inTok = Math.max(0, Number(usage?.prompt_tokens ?? usage?.input_tokens) || 0)
  const outTok = Math.max(0, Number(usage?.completion_tokens ?? usage?.output_tokens) || 0)
  const inCharge = calculateRuleCharge(inRule, inTok)
  const outCharge = calculateRuleCharge(outRule, outTok)
  const upstreamMicro = inCharge.upstream_cost_micro + outCharge.upstream_cost_micro
  const markupMicro = inCharge.platform_markup_micro + outCharge.platform_markup_micro
  const totalMicro = upstreamMicro + markupMicro
  return {
    provider_kind: providerKind,
    providerKind,
    upstream_cost_micro: upstreamMicro,
    platform_markup_micro: markupMicro,
    platform_margin_micro: markupMicro,
    total_charge_micro: totalMicro,
    upstream_cost: upstreamMicro / CREDIT_MICRO,
    platform_margin: markupMicro / CREDIT_MICRO,
    total_charged: totalMicro / CREDIT_MICRO,
  }
}

export function estimateVisionBreakdown(model, promptTokensEst, maxOutputTokens, opts = {}) {
  const providerKind = normalizeProviderKind(opts?.providerKind ?? opts?.provider_kind, '*')
  const key = modelKeyFromId(model)
  const inRule =
    lookupPriceRule('vision', key, 'text_in', 'default', { providerKind, includeWildcard: false }) ||
    lookupPriceRule('text', key, 'text_in', 'default', { providerKind, includeWildcard: false }) ||
    resolveRuleOrFallback('vision', key, 'text_in', 'default', 'gpt-5.1', 0.000004, { providerKind })
  const outRule =
    lookupPriceRule('vision', key, 'text_out', 'default', { providerKind, includeWildcard: false }) ||
    lookupPriceRule('text', key, 'text_out', 'default', { providerKind, includeWildcard: false }) ||
    resolveRuleOrFallback('vision', key, 'text_out', 'default', 'gpt-5.1', 0.000024, { providerKind })
  const inTok = Math.max(1, Number(promptTokensEst) || 1500)
  const outTok = Math.max(1, Number(maxOutputTokens) || 1800)
  const inCharge = calculateRuleCharge(inRule, inTok)
  const outCharge = calculateRuleCharge(outRule, outTok)
  const upstreamMicro = inCharge.upstream_cost_micro + outCharge.upstream_cost_micro
  const markupMicro = inCharge.platform_markup_micro + outCharge.platform_markup_micro
  const totalMicro = upstreamMicro + markupMicro
  return {
    provider_kind: providerKind,
    providerKind,
    upstream_cost_micro: upstreamMicro,
    platform_markup_micro: markupMicro,
    platform_margin_micro: markupMicro,
    total_charge_micro: totalMicro,
    upstream_cost: upstreamMicro / CREDIT_MICRO,
    platform_margin: markupMicro / CREDIT_MICRO,
    total_charged: totalMicro / CREDIT_MICRO,
  }
}

export function settleVisionBreakdown(model, usage, opts = {}) {
  return settleTextBreakdown(model, usage, { ...opts, capability: 'vision' })
}

function imageTierScaleFactor(fromSpec, toSpec) {
  const rank = { default: 1, '1K': 1, '2K': 2, '4K': 3, '8K': 4 }
  const a = rank[fromSpec] || 1
  const b = rank[toSpec] || 1
  if (b <= a) return 1
  if (a === 1 && b === 2) return 2.0
  if (a === 2 && b === 3) return 1.5
  if (a === 1 && b === 3) return 3.0
  if (a === 3 && b === 4) return 2.0
  if (a === 2 && b === 4) return 3.0
  return 6.0
}

export function estimateImageBreakdown(model, n = 1, specKey = 'default', opts = {}) {
  const providerKind = normalizeProviderKind(opts?.providerKind ?? opts?.provider_kind, '*')
  const key = modelKeyFromId(model)
  const normSpec = normalizeImageSpec(specKey)
  const count = Math.max(1, Number(n) || 1)

  if (HIGH_IMAGE_SPECS.has(normSpec)) {
    // 1. 优先精确命中当前模型的高规格规则（禁止静默回退到本模型低价 default/1K）
    const exactModelRule = lookupPriceRule('image', key, 'image', normSpec, {
      providerKind,
      includeWildcard: false,
    })
    if (exactModelRule) {
      return {
        provider_kind: providerKind,
        providerKind,
        spec_key: normSpec,
        ...calculateRuleCharge(exactModelRule, count),
      }
    }

    // 2. 该模型缺失此高规格规则时：对比「通配符同规格保底」与「本模型最高已知低档按阶梯倍率上浮」，取高者防倒挂
    const wildcardRule =
      lookupPriceRule('image', '*', 'image', normSpec, { providerKind }) ||
      resolveRuleOrFallback('image', '*', 'image', normSpec, null, normSpec === '8K' ? 2.0 : normSpec === '4K' ? 1.0 : 0.72, {
        providerKind,
      })
    const lowerSearch =
      normSpec === '8K' ? ['4K', '2K', '1K', 'default'] : normSpec === '4K' ? ['2K', '1K', 'default'] : ['1K', 'default']
    let scaledOwnRule = null
    for (const lowerSp of lowerSearch) {
      const ownLower = lookupPriceRule('image', key, 'image', lowerSp, {
        providerKind,
        includeWildcard: false,
        allowDefaultFallback: false,
      })
      if (ownLower) {
        const factor = imageTierScaleFactor(lowerSp, normSpec)
        scaledOwnRule = {
          ...ownLower,
          spec_key: normSpec,
          upstream_unit_micro: Math.round(Number(ownLower.upstream_unit_micro) * factor),
        }
        break
      }
    }

    const wildCharge = calculateRuleCharge(wildcardRule, count)
    if (scaledOwnRule) {
      const ownCharge = calculateRuleCharge(scaledOwnRule, count)
      if (ownCharge.total_charge_micro >= wildCharge.total_charge_micro) {
        return {
          provider_kind: providerKind,
          providerKind,
          spec_key: normSpec,
          ...ownCharge,
        }
      }
    }
    return {
      provider_kind: providerKind,
      providerKind,
      spec_key: normSpec,
      ...wildCharge,
    }
  }

  const rule = resolveRuleOrFallback('image', key, 'image', normSpec, 'seedream-5-0-pro', 0.36, { providerKind })
  return {
    provider_kind: providerKind,
    providerKind,
    spec_key: normSpec,
    ...calculateRuleCharge(rule, count),
  }
}

export function estimateVideoBreakdown(model, seconds, res = '480p', opts = {}) {
  const providerKind = normalizeProviderKind(opts?.providerKind ?? opts?.provider_kind, '*')
  const key = modelKeyFromId(model)
  const hasVideoRef = Boolean(opts?.hasVideoRef) || String(res || '').trim().toLowerCase().endsWith('-ref')
  const spec = normalizeVideoSpec(res, { hasVideoRef })
  const baseSpec = spec.replace(/-ref$/, '')
  const isSeedance25 = key === 'seedance-2.5'
  const fallbackUnit = isSeedance25
    ? hasVideoRef
      ? baseSpec === '4k'
        ? 12.168
        : baseSpec === '1080p'
          ? 7.605
          : baseSpec === '720p' || baseSpec === 'default'
            ? 3.38
            : 1.5
      : baseSpec === '4k'
        ? 8.609
        : baseSpec === '1080p'
          ? 5.346
          : baseSpec === '720p' || baseSpec === 'default'
            ? 2.16
            : 0.9608
    : baseSpec === '4k'
      ? 5.0
      : baseSpec === '1080p'
        ? 2.25
        : baseSpec === '720p' || baseSpec === 'default'
          ? 1.0
          : 0.5
  // 若带 -ref 请求但该模型没有专属 -ref 规则，优先回退到同模型无 -ref 的同分辨率规则，避免误落到 default 或 '*'
  const exactRefRule =
    hasVideoRef
      ? lookupPriceRule('video', key, 'video_second', spec, { providerKind, includeWildcard: false })
      : null
  const rule =
    exactRefRule ||
    resolveRuleOrFallback(
      'video',
      key,
      'video_second',
      baseSpec,
      isSeedance25 ? 'seedance-2.5' : null,
      fallbackUnit,
      { providerKind },
    )
  return {
    provider_kind: providerKind,
    providerKind,
    spec_key: exactRefRule ? spec : baseSpec,
    ...calculateRuleCharge(rule, Math.max(1, Number(seconds) || 5)),
  }
}

export function estimateAudioBreakdown(model, chars = 1, specKey = 'default', opts = {}) {
  const providerKind = normalizeProviderKind(opts?.providerKind ?? opts?.provider_kind, '*')
  const key = modelKeyFromId(model)
  const count = Math.max(0, Number(chars) || 0)
  // 按 4 级优先级（渠道+模型 > 渠道+* > *+模型 > *+*）匹配 audio_char / audio_kchar
  const matched =
    lookupAudioRule(key, specKey, { providerKind }) ||
    lookupAudioRule('gpt-4o-mini-tts', specKey, { providerKind })
  if (matched) {
    const qty = matched.metric === 'audio_kchar' ? count / 1000 : count
    return {
      provider_kind: providerKind,
      providerKind,
      ...calculateRuleCharge(matched, qty),
    }
  }
  const fallback = resolveRuleOrFallback('audio', key, 'audio_char', specKey, 'gpt-4o-mini-tts', 0.00005, {
    providerKind,
  })
  return {
    provider_kind: providerKind,
    providerKind,
    ...calculateRuleCharge(fallback, count),
  }
}

export function estimateMusicBreakdown(model = 'flowmusic', count = 1, specKey = 'default', opts = {}) {
  const providerKind = normalizeProviderKind(opts?.providerKind ?? opts?.provider_kind, '*')
  const key = modelKeyFromId(model) || 'flowmusic'
  const rule = resolveRuleOrFallback('audio', key, 'request', specKey, 'flowmusic', 0.2, { providerKind })
  return {
    provider_kind: providerKind,
    providerKind,
    ...calculateRuleCharge(rule, Math.max(1, Number(count) || 1)),
  }
}

// ---------- 双层结算：第 1 层上游实扣提取与按倍率结算 ----------

const UPSTREAM_CREDITS_KEYS = [
  'credits_cost',
  'cost_credits',
  'credits',
  'actual_credits',
  'credits_used',
  'total_credits',
]

const UPSTREAM_USD_KEYS = [
  'cost_usd',
  'usd_cost',
  'total_cost',
  'cost',
]

const UPSTREAM_CREDITS_HEADERS = [
  'x-credits',
  'x-credits-cost',
  'x-cost-credits',
  'x-usage-credits',
  'x-apimart-credits',
]

const UPSTREAM_USD_HEADERS = [
  'x-cost-usd',
  'x-cost',
  'x-usage-cost',
  'x-apimart-cost',
]

function parsePositiveNumber(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const n = Number(trimmed)
    return Number.isFinite(n) && n > 0 ? n : null
  }
  return null
}

function readHeaderValue(headers, name) {
  if (!headers) return null
  if (typeof headers.get === 'function') {
    return headers.get(name)
  }
  if (typeof headers === 'object') {
    const lower = name.toLowerCase()
    for (const [k, v] of Object.entries(headers)) {
      if (String(k).toLowerCase() === lower) return v
    }
  }
  return null
}

function collectCandidateObjects(source) {
  const list = Array.isArray(source) ? source : [source]
  const usageObjs = []
  const topObjs = []
  const headerBags = []
  const seenUsage = new Set()
  const seenTop = new Set()

  const addUsage = (obj, prefix) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || seenUsage.has(obj)) return
    seenUsage.add(obj)
    usageObjs.push({ obj, prefix })
  }
  const addTop = (obj, prefix) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || seenTop.has(obj)) return
    seenTop.add(obj)
    topObjs.push({ obj, prefix })
  }

  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    if (item.headers) headerBags.push(item.headers)
    if (item.usage && typeof item.usage === 'object') addUsage(item.usage, 'usage')
    if (item.data?.usage && typeof item.data.usage === 'object') addUsage(item.data.usage, 'data.usage')
    if (item.result?.usage && typeof item.result.usage === 'object') addUsage(item.result.usage, 'result.usage')
    if (item.response?.usage && typeof item.response.usage === 'object') addUsage(item.response.usage, 'response.usage')
    if (item.taskData?.usage && typeof item.taskData.usage === 'object') addUsage(item.taskData.usage, 'taskData.usage')
    if (item.taskData?.raw?.usage && typeof item.taskData.raw.usage === 'object') addUsage(item.taskData.raw.usage, 'taskData.raw.usage')
    if (item.raw?.usage && typeof item.raw.usage === 'object') addUsage(item.raw.usage, 'raw.usage')

    addTop(item, '')
    if (item.data && typeof item.data === 'object') addTop(item.data, 'data')
    if (item.result && typeof item.result === 'object') addTop(item.result, 'result')
    if (item.response && typeof item.response === 'object') addTop(item.response, 'response')
    if (item.taskData && typeof item.taskData === 'object') addTop(item.taskData, 'taskData')
    if (item.taskData?.raw && typeof item.taskData.raw === 'object') addTop(item.taskData.raw, 'taskData.raw')
    if (item.raw && typeof item.raw === 'object') addTop(item.raw, 'raw')
    if (item.upstream && typeof item.upstream === 'object') addTop(item.upstream, 'upstream')
  }

  return { usageObjs, topObjs, headerBags }
}

/**
 * 从上游响应对象（usage / 顶层 JSON / 异步任务 data）或响应头中提取有效正数实扣 Credits。
 * 优先级：
 * 1. Credits 原生字段（usage -> top-level -> response headers）
 * 2. USD 成本字段（自动按 CREDITS_PER_USD = 10 换算为 Credits：usage -> top-level -> response headers）
 * 均无有效正数时返回 null（交由第 2 层本地费率表兜底）。
 */
export function extractUpstreamActualCostCredits(source, headers = null) {
  const { usageObjs, topObjs, headerBags } = collectCandidateObjects(source)
  const allHeaders = headers ? [headers, ...headerBags] : headerBags

  const buildHit = (rawValue, unit, field) => {
    const upstreamCostCredits = unit === 'usd' ? rawValue * CREDITS_PER_USD : rawValue
    if (!Number.isFinite(upstreamCostCredits) || upstreamCostCredits <= 0) return null
    return {
      upstreamCostCredits,
      upstreamCostMicro: Math.max(1, microFromCredits(upstreamCostCredits)),
      rawValue,
      unit,
      field,
    }
  }

  // 1. Credits 字段优先
  for (const { obj, prefix } of usageObjs) {
    for (const k of UPSTREAM_CREDITS_KEYS) {
      const n = parsePositiveNumber(obj[k])
      if (n !== null) return buildHit(n, 'credits', prefix ? `${prefix}.${k}` : k)
    }
  }
  for (const { obj, prefix } of topObjs) {
    for (const k of UPSTREAM_CREDITS_KEYS) {
      const n = parsePositiveNumber(obj[k])
      if (n !== null) return buildHit(n, 'credits', prefix ? `${prefix}.${k}` : k)
    }
  }
  for (const bag of allHeaders) {
    for (const h of UPSTREAM_CREDITS_HEADERS) {
      const n = parsePositiveNumber(readHeaderValue(bag, h))
      if (n !== null) return buildHit(n, 'credits', `header:${h}`)
    }
  }

  // 2. USD 成本字段换算（USD * 10 = Credits）
  for (const { obj, prefix } of usageObjs) {
    for (const k of UPSTREAM_USD_KEYS) {
      const n = parsePositiveNumber(obj[k])
      if (n !== null) return buildHit(n, 'usd', prefix ? `${prefix}.${k}` : k)
    }
  }
  for (const { obj, prefix } of topObjs) {
    for (const k of UPSTREAM_USD_KEYS) {
      const n = parsePositiveNumber(obj[k])
      if (n !== null) return buildHit(n, 'usd', prefix ? `${prefix}.${k}` : k)
    }
  }
  for (const bag of allHeaders) {
    for (const h of UPSTREAM_USD_HEADERS) {
      const n = parsePositiveNumber(readHeaderValue(bag, h))
      if (n !== null) return buildHit(n, 'usd', `header:${h}`)
    }
  }

  return null
}

/**
 * 批量任务（如多张生图 n > 1）聚合上游实扣：
 * 仅当所有已完成子任务都返回了有效正数实扣时汇总使用第 1 层，否则返回 null 回退本地费率表防漏扣。
 */
export function aggregateUpstreamActualCostCredits(sources, headers = null) {
  if (!Array.isArray(sources) || sources.length === 0) return null
  let totalCredits = 0
  let totalMicro = 0
  const fields = new Set()
  const units = new Set()
  for (const item of sources) {
    const hit = extractUpstreamActualCostCredits(item, headers)
    if (!hit) return null
    totalCredits += hit.upstreamCostCredits
    totalMicro += hit.upstreamCostMicro
    fields.add(hit.field)
    units.add(hit.unit)
  }
  if (!(totalCredits > 0)) return null
  return {
    upstreamCostCredits: totalCredits,
    upstreamCostMicro: Math.max(1, totalMicro),
    rawValue: totalCredits,
    unit: units.size === 1 ? [...units][0] : 'credits',
    field: [...fields].join(','),
    batchCount: sources.length,
  }
}

/** 解析用于上游实报实销的加价倍率（对应规则优先，缺省回退全局默认 0.20） */
export function resolveUpstreamMarkupRate({
  capability = 'text',
  model = '',
  metric = '',
  specKey = 'default',
  providerKind = '*',
  provider_kind = '',
  markupRate = null,
} = {}) {
  if (markupRate !== null && markupRate !== undefined && Number.isFinite(Number(markupRate)) && Number(markupRate) >= 0) {
    return Number(markupRate)
  }
  const key = modelKeyFromId(model)
  const cap = String(capability || 'text')
  const spec = cap === 'video' ? normalizeVideoSpec(specKey) : String(specKey || 'default')
  const pk = normalizeProviderKind(providerKind !== '*' ? providerKind : provider_kind || providerKind, '*')

  let rule = null
  try {
    if (cap === 'text' || cap === 'vision') {
      const m1 = metric || 'text_out'
      const m2 = m1 === 'text_out' ? 'text_in' : 'text_out'
      rule =
        lookupPriceRule(cap, key, m1, spec, { providerKind: pk }) ||
        lookupPriceRule(cap, key, m2, spec, { providerKind: pk })
    } else if (cap === 'image') {
      rule = lookupPriceRule('image', key, metric || 'image', spec, { providerKind: pk })
    } else if (cap === 'video') {
      rule = lookupPriceRule('video', key, metric || 'video_second', spec, { providerKind: pk })
    } else if (cap === 'audio' && metric === 'request') {
      rule = lookupPriceRule('audio', key || 'flowmusic', 'request', spec, { providerKind: pk })
    } else if (cap === 'audio') {
      rule = lookupAudioRule(key, spec, { providerKind: pk })
    }
  } catch {
    rule = null
  }

  if (rule && Number.isFinite(Number(rule.markup_rate)) && Number(rule.markup_rate) >= 0) {
    return Number(rule.markup_rate)
  }
  try {
    const pct = Number(getBillingSettings().usage_markup_percent) || 0
    if (pct > 0) return pct / 100
  } catch {
    /* ignore */
  }
  return RECOMMENDED_MARKUP_RATE
}

/**
 * 第 1 层（上游实报实销）整数微元结算：
 * 按 upstreamCostCredits × (1 + markupRate) 精确拆分上游成本与平台毛利。
 */
export function settleUpstreamActualBreakdown(upstreamCostCredits, opts = {}) {
  const credits = Number(upstreamCostCredits)
  if (!Number.isFinite(credits) || credits <= 0) {
    throw new Error('upstreamCostCredits 必须为正数')
  }
  const providerKind = normalizeProviderKind(opts?.providerKind ?? opts?.provider_kind, '*')
  const markupRate = resolveUpstreamMarkupRate({ ...opts, providerKind })
  const upstreamMicro = Math.max(1, microFromCredits(credits))
  const charge = calculateRuleCharge(
    {
      upstream_unit_micro: upstreamMicro,
      markup_mode: 'rate_add',
      markup_rate: markupRate,
      markup_fixed_micro: 0,
    },
    1,
  )
  return {
    ...charge,
    provider_kind: providerKind,
    providerKind,
    markup_rate: markupRate,
    pricingSource: 'upstream_actual',
  }
}

// ---------- 向后兼容的既有导出函数 ----------

export function estimateTextCredits(model, promptTokensEst, maxOutputTokens, opts = {}) {
  return estimateTextBreakdown(model, promptTokensEst, maxOutputTokens, opts).total_charged
}

export function settleTextCredits(model, usage, opts = {}) {
  return settleTextBreakdown(model, usage, opts).total_charged
}

export function estimateImageCredits(model, n = 1, specKey = 'default', opts = {}) {
  return estimateImageBreakdown(model, n, specKey, opts).total_charged
}

export function estimateVideoCredits(model, seconds, res = '480p', opts = {}) {
  return estimateVideoBreakdown(model, seconds, res, opts).total_charged
}

export function creditsToMicro(credits) {
  return microFromCredits(credits)
}

// ---------- 管理员费率 CRUD + 审计日志 + 实时试算 ----------

function validationError(message, status = 400) {
  return Object.assign(new Error(message), { status, kind: 'validation' })
}

function parseMicroInput(microVal, creditsVal, fieldName) {
  if (microVal !== undefined && microVal !== null && microVal !== '') {
    const n = Number(microVal)
    if (!Number.isFinite(n) || n < 0) throw validationError(`${fieldName} 不能为负数`)
    return Math.round(n)
  }
  if (creditsVal !== undefined && creditsVal !== null && creditsVal !== '') {
    const n = Number(creditsVal)
    if (!Number.isFinite(n) || n < 0) throw validationError(`${fieldName} 不能为负数`)
    return microFromCredits(n)
  }
  return null
}

function writeAuditLog(d, { ruleId, operatorUserId, action, before, after, reason }) {
  d.prepare(
    `INSERT INTO price_audit_logs (rule_id, operator_user_id, action, before_json, after_json, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
  ).run(
    Number(ruleId),
    String(operatorUserId || 'system'),
    action,
    JSON.stringify(before || {}),
    JSON.stringify(after || {}),
    String(reason || ''),
  )
}

export function listPriceRules(filters = {}) {
  const all = loadRulesCache()
  const rawPk = String(filters.providerKind ?? filters.provider_kind ?? '').trim().toLowerCase()
  const filterPk = rawPk && rawPk !== 'all' ? rawPk : ''
  return all.filter((r) => {
    if (filterPk && r.provider_kind !== filterPk) return false
    if (filters.capability && r.capability !== filters.capability) return false
    if (filters.model_key && r.model_key !== filters.model_key) return false
    if (filters.metric && r.metric !== filters.metric) return false
    if (filters.enabled !== undefined && filters.enabled !== null && filters.enabled !== '') {
      const want = filters.enabled === true || filters.enabled === 'true' || filters.enabled === 1 || filters.enabled === '1'
      if (r.enabled !== want) return false
    }
    if (filters.keyword) {
      const kw = String(filters.keyword).trim().toLowerCase()
      if (
        kw &&
        !r.model_key.toLowerCase().includes(kw) &&
        !r.note.toLowerCase().includes(kw) &&
        !r.provider_kind.toLowerCase().includes(kw)
      ) {
        return false
      }
    }
    return true
  })
}

export function getPriceRuleById(id) {
  const numId = Number(id)
  if (!Number.isInteger(numId) || numId <= 0) return null
  const row = getBillingDb().prepare('SELECT * FROM price_rules WHERE id = ?').get(numId)
  return row ? normalizeRuleRow(row) : null
}

export function createPriceRule(payload, operatorUserId = 'admin', reason = '') {
  const providerKind = normalizeProviderKind(payload?.providerKind ?? payload?.provider_kind, '*')
  const capability = String(payload?.capability || '').trim()
  const modelKey = String(payload?.model_key || '').trim()
  const metric = String(payload?.metric || '').trim()
  const specKey = String(payload?.spec_key || 'default').trim() || 'default'
  const markupMode = String(payload?.markup_mode || 'rate_add').trim()
  const markupRate = payload?.markup_rate !== undefined ? Number(payload.markup_rate) : 0
  const enabled = payload?.enabled === undefined ? 1 : payload.enabled ? 1 : 0
  const note = String(payload?.note || '').trim()

  if (!VALID_CAPABILITIES.has(capability)) throw validationError(`不支持的能力类型: ${capability}`)
  if (!modelKey) throw validationError('model_key 不能为空')
  if (!VALID_METRICS.has(metric)) throw validationError(`不支持的计费维度: ${metric}`)
  if (!VALID_MARKUP_MODES.has(markupMode)) throw validationError(`不支持的加价模式: ${markupMode}`)
  if (!Number.isFinite(markupRate) || markupRate < 0) throw validationError('markup_rate 不能为负数')

  const upstreamUnitMicro = parseMicroInput(
    payload?.upstream_unit_micro,
    payload?.upstream_unit_price ?? payload?.upstream_unit_credits,
    'upstream_unit_micro',
  )
  if (upstreamUnitMicro === null) throw validationError('缺少 upstream_unit_micro（或 upstream_unit_price）')

  const markupFixedMicro =
    parseMicroInput(
      payload?.markup_fixed_micro,
      payload?.markup_fixed ?? payload?.markup_fixed_credits,
      'markup_fixed_micro',
    ) ?? 0

  const created = withBillingTxn((d) => {
    const dup = d
      .prepare(
        'SELECT id FROM price_rules WHERE provider_kind = ? AND capability = ? AND model_key = ? AND metric = ? AND spec_key = ?',
      )
      .get(providerKind, capability, modelKey, metric, specKey)
    if (dup) throw validationError('同渠道/能力/模型/维度/规格的计费规则已存在', 409)

    const info = d
      .prepare(
        `INSERT INTO price_rules
         (provider_kind, capability, model_key, metric, spec_key, upstream_unit_micro, markup_mode, markup_rate, markup_fixed_micro, enabled, note, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
      )
      .run(
        providerKind,
        capability,
        modelKey,
        metric,
        specKey,
        upstreamUnitMicro,
        markupMode,
        markupRate,
        markupFixedMicro,
        enabled,
        note,
        String(operatorUserId || 'admin'),
      )
    const row = d.prepare('SELECT * FROM price_rules WHERE id = ?').get(Number(info.lastInsertRowid))
    const normalized = normalizeRuleRow(row)
    writeAuditLog(d, {
      ruleId: normalized.id,
      operatorUserId,
      action: 'create',
      before: {},
      after: normalized,
      reason: reason || payload?.reason || '',
    })
    return normalized
  })

  invalidatePriceRulesCache()
  return created
}

export function updatePriceRule(id, patch, operatorUserId = 'admin', reason = '') {
  const numId = Number(id)
  if (!Number.isInteger(numId) || numId <= 0) throw validationError('无效的规则 ID')

  const updated = withBillingTxn((d) => {
    const existingRow = d.prepare('SELECT * FROM price_rules WHERE id = ?').get(numId)
    if (!existingRow) throw validationError('计费规则不存在', 404)
    const before = normalizeRuleRow(existingRow)

    const rawProviderKind = patch?.providerKind !== undefined ? patch.providerKind : patch?.provider_kind
    const nextProviderKind =
      rawProviderKind !== undefined ? normalizeProviderKind(rawProviderKind, '*') : before.provider_kind
    const nextCapability = patch?.capability !== undefined ? String(patch.capability).trim() : before.capability
    const nextModelKey = patch?.model_key !== undefined ? String(patch.model_key).trim() : before.model_key
    const nextMetric = patch?.metric !== undefined ? String(patch.metric).trim() : before.metric
    const nextSpecKey = patch?.spec_key !== undefined ? String(patch.spec_key).trim() || 'default' : before.spec_key
    const nextMarkupMode = patch?.markup_mode !== undefined ? String(patch.markup_mode).trim() : before.markup_mode
    const nextMarkupRate = patch?.markup_rate !== undefined ? Number(patch.markup_rate) : before.markup_rate
    const nextEnabled = patch?.enabled !== undefined ? (patch.enabled ? 1 : 0) : before.enabled ? 1 : 0
    const nextNote = patch?.note !== undefined ? String(patch.note).trim() : before.note

    if (!VALID_CAPABILITIES.has(nextCapability)) throw validationError(`不支持的能力类型: ${nextCapability}`)
    if (!nextModelKey) throw validationError('model_key 不能为空')
    if (!VALID_METRICS.has(nextMetric)) throw validationError(`不支持的计费维度: ${nextMetric}`)
    if (!VALID_MARKUP_MODES.has(nextMarkupMode)) throw validationError(`不支持的加价模式: ${nextMarkupMode}`)
    if (!Number.isFinite(nextMarkupRate) || nextMarkupRate < 0) throw validationError('markup_rate 不能为负数')

    const parsedUpstream = parseMicroInput(
      patch?.upstream_unit_micro,
      patch?.upstream_unit_price ?? patch?.upstream_unit_credits,
      'upstream_unit_micro',
    )
    const nextUpstreamUnitMicro = parsedUpstream !== null ? parsedUpstream : before.upstream_unit_micro

    const parsedFixed = parseMicroInput(
      patch?.markup_fixed_micro,
      patch?.markup_fixed ?? patch?.markup_fixed_credits,
      'markup_fixed_micro',
    )
    const nextMarkupFixedMicro = parsedFixed !== null ? parsedFixed : before.markup_fixed_micro

    const dup = d
      .prepare(
        'SELECT id FROM price_rules WHERE provider_kind = ? AND capability = ? AND model_key = ? AND metric = ? AND spec_key = ? AND id != ?',
      )
      .get(nextProviderKind, nextCapability, nextModelKey, nextMetric, nextSpecKey, numId)
    if (dup) throw validationError('同渠道/能力/模型/维度/规格的计费规则已存在', 409)

    d.prepare(
      `UPDATE price_rules
       SET provider_kind = ?, capability = ?, model_key = ?, metric = ?, spec_key = ?,
           upstream_unit_micro = ?, markup_mode = ?, markup_rate = ?, markup_fixed_micro = ?,
           enabled = ?, note = ?, updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(
      nextProviderKind,
      nextCapability,
      nextModelKey,
      nextMetric,
      nextSpecKey,
      nextUpstreamUnitMicro,
      nextMarkupMode,
      nextMarkupRate,
      nextMarkupFixedMicro,
      nextEnabled,
      nextNote,
      String(operatorUserId || 'admin'),
      numId,
    )

    const afterRow = d.prepare('SELECT * FROM price_rules WHERE id = ?').get(numId)
    const after = normalizeRuleRow(afterRow)

    const isToggleOnly =
      patch?.enabled !== undefined &&
      Object.keys(patch).every((k) => k === 'enabled' || k === 'reason' || k === 'note')
    writeAuditLog(d, {
      ruleId: numId,
      operatorUserId,
      action: isToggleOnly ? 'toggle' : 'update',
      before,
      after,
      reason: reason || patch?.reason || '',
    })
    return after
  })

  invalidatePriceRulesCache()
  return updated
}

export function deletePriceRule(id, operatorUserId = 'admin', reason = '', opts = {}) {
  const numId = Number(id)
  if (!Number.isInteger(numId) || numId <= 0) throw validationError('无效的规则 ID')
  const hard = Boolean(opts?.hard)

  const result = withBillingTxn((d) => {
    const existingRow = d.prepare('SELECT * FROM price_rules WHERE id = ?').get(numId)
    if (!existingRow) throw validationError('计费规则不存在', 404)
    const before = normalizeRuleRow(existingRow)

    if (hard) {
      d.prepare('DELETE FROM price_rules WHERE id = ?').run(numId)
      writeAuditLog(d, {
        ruleId: numId,
        operatorUserId,
        action: 'delete',
        before,
        after: {},
        reason: reason || '',
      })
      return { deleted: true, hard: true, id: numId }
    }

    d.prepare("UPDATE price_rules SET enabled = 0, updated_by = ?, updated_at = datetime('now') WHERE id = ?").run(
      String(operatorUserId || 'admin'),
      numId,
    )
    const after = normalizeRuleRow(d.prepare('SELECT * FROM price_rules WHERE id = ?').get(numId))
    writeAuditLog(d, {
      ruleId: numId,
      operatorUserId,
      action: 'delete',
      before,
      after,
      reason: reason || '',
    })
    return { deleted: true, hard: false, id: numId, rule: after }
  })

  invalidatePriceRulesCache()
  return result
}

/**
 * 批量调整全站（或指定 capability / providerKind）启用规则的加价倍率（rate_add 语义）。
 * 支持传入 multiplier（1.0 ~ 5.0，如 1.20）或 markupRate（0 ~ 4.0，如 0.20）。
 * 在单事务内更新 price_rules、写入 price_audit_logs 审计日志并立即刷新内存缓存热生效。
 */
export function bulkUpdateMarkupRate({
  multiplier,
  markupRate,
  markup_rate,
  capability = '',
  providerKind = '',
  provider_kind = '',
  operatorEmail = '',
  operatorUserId = '',
  reason = '',
} = {}) {
  const rawMultiplier = multiplier
  const rawMarkupRate = markupRate !== undefined ? markupRate : markup_rate

  let resolvedRate = null
  let resolvedMultiplier = null

  if (rawMultiplier !== undefined && rawMultiplier !== null && rawMultiplier !== '') {
    const m = Number(rawMultiplier)
    if (!Number.isFinite(m) || m < BULK_MULTIPLIER_MIN || m > BULK_MULTIPLIER_MAX) {
      throw validationError(
        `加价倍率 multiplier 须在 ${BULK_MULTIPLIER_MIN.toFixed(1)} ~ ${BULK_MULTIPLIER_MAX.toFixed(1)} 之间`,
      )
    }
    resolvedMultiplier = Math.round(m * 1_000_000) / 1_000_000
    resolvedRate = Math.round((resolvedMultiplier - 1) * 1_000_000) / 1_000_000
  } else if (rawMarkupRate !== undefined && rawMarkupRate !== null && rawMarkupRate !== '') {
    const r = Number(rawMarkupRate)
    const maxRate = BULK_MULTIPLIER_MAX - 1
    if (!Number.isFinite(r) || r < 0 || r > maxRate) {
      throw validationError(`加价比例 markupRate 须在 0 ~ ${maxRate.toFixed(1)} 之间（对应 1.0x ~ 5.0x）`)
    }
    resolvedRate = Math.round(r * 1_000_000) / 1_000_000
    resolvedMultiplier = Math.round((1 + resolvedRate) * 1_000_000) / 1_000_000
  } else {
    throw validationError('缺少参数：请提供 multiplier（1.0 ~ 5.0）或 markupRate（0 ~ 4.0）')
  }

  const rawCap = String(capability || '').trim().toLowerCase()
  const capFilter = rawCap && rawCap !== 'all' ? rawCap : ''
  if (capFilter && !VALID_CAPABILITIES.has(capFilter)) {
    throw validationError(`不支持的能力类型: ${capFilter}`)
  }

  const rawPk = String(providerKind || provider_kind || '').trim().toLowerCase()
  const pkFilter = rawPk && rawPk !== 'all' ? rawPk : ''

  const operator = String(operatorEmail || operatorUserId || 'admin').trim() || 'admin'
  const scopeParts = [pkFilter, capFilter].filter(Boolean)
  const scopeLabel = scopeParts.length ? `（${scopeParts.join(' / ')}）` : '（全站）'
  const auditReason =
    String(reason || '').trim() || `批量调整加价倍率至 ${resolvedMultiplier.toFixed(2)}x${scopeLabel}`

  const affected = withBillingTxn((d) => {
    const where = ['enabled = 1']
    const params = []
    if (capFilter) {
      where.push('capability = ?')
      params.push(capFilter)
    }
    if (pkFilter) {
      where.push('provider_kind = ?')
      params.push(pkFilter)
    }
    const targetRows = d
      .prepare(`SELECT * FROM price_rules WHERE ${where.join(' AND ')} ORDER BY id ASC`)
      .all(...params)

    const upd = d.prepare(
      `UPDATE price_rules
       SET markup_mode = 'rate_add',
           markup_rate = ?,
           markup_fixed_micro = 0,
           updated_by = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
    const getById = d.prepare('SELECT * FROM price_rules WHERE id = ?')

    let count = 0
    for (const row of targetRows) {
      const before = normalizeRuleRow(row)
      upd.run(resolvedRate, operator, before.id)
      const after = normalizeRuleRow(getById.get(before.id))
      writeAuditLog(d, {
        ruleId: before.id,
        operatorUserId: operator,
        action: 'update',
        before,
        after,
        reason: auditReason,
      })
      count++
    }
    return count
  })

  invalidatePriceRulesCache()

  const warning =
    resolvedMultiplier < LOSS_LINE_MULTIPLIER
      ? `当前加价倍率 ${resolvedMultiplier.toFixed(2)}x 低于 ${LOSS_LINE_MULTIPLIER.toFixed(2)}x 亏损红线（需覆盖支付手续费与汇率波动）`
      : null

  return {
    affected,
    updatedCount: affected,
    updated_count: affected,
    multiplier: resolvedMultiplier,
    markupRate: resolvedRate,
    markup_rate: resolvedRate,
    capability: capFilter || null,
    providerKind: pkFilter || null,
    provider_kind: pkFilter || null,
    ...(warning ? { warning } : {}),
    rules: listPriceRules(),
  }
}

/**
 * 一键恢复推荐 1.20x 温和加价模板（含 Seedance 2.5 修正单价与全能力 +25% 通配符兜底规则）。
 * 在单事务内更新/补齐 price_rules、同步 price_catalog、写入 price_audit_logs 审计日志并立即刷新缓存。
 */
export function resetToRecommendedPricing({ operatorEmail = '', operatorUserId = '', reason = '' } = {}) {
  const operator = String(operatorEmail || operatorUserId || 'admin').trim() || 'admin'
  const auditReason =
    String(reason || '').trim() ||
    '一键恢复推荐 1.20x 温和加价模板（含 Seedance 2.5 修正与 +25% 兜底规则）'

  const { updatedCount, createdCount } = withBillingTxn((d) => {
    const findRule = d.prepare(
      'SELECT * FROM price_rules WHERE provider_kind = ? AND capability = ? AND model_key = ? AND metric = ? AND spec_key = ?',
    )
    const updRule = d.prepare(
      `UPDATE price_rules
       SET upstream_unit_micro = ?,
           markup_mode = ?,
           markup_rate = ?,
           markup_fixed_micro = 0,
           enabled = 1,
           note = ?,
           updated_by = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
    const insRule = d.prepare(
      `INSERT INTO price_rules
       (provider_kind, capability, model_key, metric, spec_key, upstream_unit_micro, markup_mode, markup_rate, markup_fixed_micro, enabled, note, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, datetime('now'))`,
    )
    const upsertLegacy = d.prepare(
      `INSERT INTO price_catalog (model_key, metric, spec_key, credits_per_unit, synced_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(model_key, metric, spec_key)
       DO UPDATE SET credits_per_unit = excluded.credits_per_unit, synced_at = datetime('now')`,
    )
    const getById = d.prepare('SELECT * FROM price_rules WHERE id = ?')

    const touchedIds = new Set()
    let updated = 0
    let created = 0

    for (const r of SEED_ROWS) {
      const pk = normalizeProviderKind(r.provider_kind ?? r.providerKind, '*')
      const cap = r.capability || capabilityForMetric(r.metric)
      const upstreamMicro = microFromCredits(r.credits_per_unit)
      const mode = r.markup_mode || 'rate_add'
      const rate = r.markup_rate ?? (r.model_key === '*' ? FALLBACK_MARKUP_RATE : RECOMMENDED_MARKUP_RATE)
      const note = r.note || '推荐模板'

      upsertLegacy.run(r.model_key, r.metric, r.spec_key, r.credits_per_unit)

      const existing = findRule.get(pk, cap, r.model_key, r.metric, r.spec_key)
      if (existing) {
        const before = normalizeRuleRow(existing)
        updRule.run(upstreamMicro, mode, rate, note, operator, before.id)
        const after = normalizeRuleRow(getById.get(before.id))
        writeAuditLog(d, {
          ruleId: before.id,
          operatorUserId: operator,
          action: 'update',
          before,
          after,
          reason: auditReason,
        })
        touchedIds.add(before.id)
        updated++
      } else {
        const info = insRule.run(pk, cap, r.model_key, r.metric, r.spec_key, upstreamMicro, mode, rate, note, operator)
        const newId = Number(info.lastInsertRowid)
        const after = normalizeRuleRow(getById.get(newId))
        writeAuditLog(d, {
          ruleId: newId,
          operatorUserId: operator,
          action: 'create',
          before: {},
          after,
          reason: auditReason,
        })
        touchedIds.add(newId)
        created++
      }
    }

    // 对管理员自建的已启用扩展规则，同步回推荐加价比例（通配符 '*' +25%，其他 +20%），不删除自建规则
    const allEnabled = d.prepare('SELECT * FROM price_rules WHERE enabled = 1 ORDER BY id ASC').all()
    const updCustom = d.prepare(
      `UPDATE price_rules
       SET markup_mode = 'rate_add',
           markup_rate = ?,
           markup_fixed_micro = 0,
           updated_by = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
    for (const row of allEnabled) {
      const id = Number(row.id)
      if (touchedIds.has(id)) continue
      const before = normalizeRuleRow(row)
      const targetRate = before.model_key === '*' ? FALLBACK_MARKUP_RATE : RECOMMENDED_MARKUP_RATE
      if (
        before.markup_mode === 'rate_add' &&
        Math.abs(before.markup_rate - targetRate) < 1e-9 &&
        before.markup_fixed_micro === 0
      ) {
        continue
      }
      updCustom.run(targetRate, operator, id)
      const after = normalizeRuleRow(getById.get(id))
      writeAuditLog(d, {
        ruleId: id,
        operatorUserId: operator,
        action: 'update',
        before,
        after,
        reason: auditReason,
      })
      updated++
    }

    writeSeedVersion(d, SEED_SCHEMA_VERSION)
    return { updatedCount: updated, createdCount: created }
  })

  invalidatePriceRulesCache()

  return {
    affected: updatedCount + createdCount,
    updatedCount,
    updated_count: updatedCount,
    createdCount,
    created_count: createdCount,
    recommendedMultiplier: 1 + RECOMMENDED_MARKUP_RATE,
    recommended_multiplier: 1 + RECOMMENDED_MARKUP_RATE,
    fallbackMultiplier: 1 + FALLBACK_MARKUP_RATE,
    fallback_multiplier: 1 + FALLBACK_MARKUP_RATE,
    rules: listPriceRules(),
  }
}

export function listPriceAuditLogs({ rule_id, limit = 50, offset = 0 } = {}) {
  const d = getBillingDb()
  const lim = Math.min(200, Math.max(1, Number(limit) || 50))
  const off = Math.max(0, Number(offset) || 0)
  const rows =
    rule_id !== undefined && rule_id !== null && rule_id !== ''
      ? d
          .prepare('SELECT * FROM price_audit_logs WHERE rule_id = ? ORDER BY id DESC LIMIT ? OFFSET ?')
          .all(Number(rule_id), lim, off)
      : d.prepare('SELECT * FROM price_audit_logs ORDER BY id DESC LIMIT ? OFFSET ?').all(lim, off)

  return rows.map((r) => ({
    id: Number(r.id),
    rule_id: Number(r.rule_id),
    operator_user_id: String(r.operator_user_id),
    action: String(r.action),
    before: safeJson(r.before_json),
    after: safeJson(r.after_json),
    reason: String(r.reason || ''),
    created_at: String(r.created_at),
  }))
}

/**
 * 实时试算：支持按已存规则试算，或传入未保存的 rule_override 进行所见即所得试算。
 * 返回上游成本（upstream_cost）、平台毛利（platform_margin）、用户实付（total_charged）及 micro 整数值。
 */
export function simulatePrice(input = {}) {
  const providerKind = normalizeProviderKind(input.providerKind ?? input.provider_kind, '*')
  const capability = String(input.capability || '').trim()
  const modelKey = String(input.model_key || input.model || '').trim()
  const specKey = String(input.spec_key || 'default').trim() || 'default'

  // 文本双维度试算（prompt_tokens + completion_tokens）
  if (
    (capability === 'text' || (!input.metric && (input.prompt_tokens !== undefined || input.completion_tokens !== undefined))) &&
    !input.metric
  ) {
    const promptTokens = Math.max(0, Number(input.prompt_tokens) || 0)
    const completionTokens = Math.max(0, Number(input.completion_tokens) || 0)
    const inRule =
      input.in_rule_override ||
      lookupPriceRule('text', modelKeyFromId(modelKey) || modelKey, 'text_in', specKey, { providerKind }) ||
      lookupPriceRule('text', modelKey, 'text_in', specKey, { providerKind })
    const outRule =
      input.out_rule_override ||
      lookupPriceRule('text', modelKeyFromId(modelKey) || modelKey, 'text_out', specKey, { providerKind }) ||
      lookupPriceRule('text', modelKey, 'text_out', specKey, { providerKind })

    const inCalc = inRule ? calculateRuleCharge(inRule, promptTokens) : calculateRuleCharge({ upstream_unit_micro: 0 }, 0)
    const outCalc = outRule ? calculateRuleCharge(outRule, completionTokens) : calculateRuleCharge({ upstream_unit_micro: 0 }, 0)

    const upstreamMicro = inCalc.upstream_cost_micro + outCalc.upstream_cost_micro
    const markupMicro = inCalc.platform_markup_micro + outCalc.platform_markup_micro
    const totalMicro = upstreamMicro + markupMicro

    return {
      provider_kind: providerKind,
      providerKind,
      capability: 'text',
      model_key: modelKey,
      spec_key: specKey,
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      upstream_cost_micro: upstreamMicro,
      platform_markup_micro: markupMicro,
      platform_margin_micro: markupMicro,
      total_charge_micro: totalMicro,
      upstream_cost: upstreamMicro / CREDIT_MICRO,
      platform_margin: markupMicro / CREDIT_MICRO,
      total_charged: totalMicro / CREDIT_MICRO,
      breakdown: { input: inCalc, output: outCalc },
    }
  }

  // 单维度试算
  const metric = String(input.metric || (capability === 'image' ? 'image' : capability === 'video' ? 'video_second' : capability === 'audio' ? 'audio_char' : 'request'))
  const cap = capability || capabilityForMetric(metric)
  const qty = Math.max(0, Number(input.qty ?? 1) || 0)

  let rule = null
  if (input.rule_override && typeof input.rule_override === 'object') {
    const ov = input.rule_override
    const upstreamUnitMicro =
      parseMicroInput(ov.upstream_unit_micro, ov.upstream_unit_price ?? ov.upstream_unit_credits, 'upstream_unit_micro') ?? 0
    const markupFixedMicro =
      parseMicroInput(ov.markup_fixed_micro, ov.markup_fixed ?? ov.markup_fixed_credits, 'markup_fixed_micro') ?? 0
    rule = {
      provider_kind: normalizeProviderKind(ov.providerKind ?? ov.provider_kind, providerKind),
      upstream_unit_micro: upstreamUnitMicro,
      markup_mode: VALID_MARKUP_MODES.has(ov.markup_mode) ? ov.markup_mode : 'rate_add',
      markup_rate: Math.max(0, Number(ov.markup_rate) || 0),
      markup_fixed_micro: markupFixedMicro,
    }
  } else {
    rule =
      lookupPriceRule(cap, modelKey, metric, specKey, { providerKind }) ||
      lookupPriceRule(cap, modelKeyFromId(modelKey), metric, specKey, { providerKind })
    if (!rule) throw validationError(`未找到匹配的计费规则: ${providerKind}/${cap}/${modelKey}/${metric}/${specKey}`, 404)
  }

  const calc = calculateRuleCharge(rule, qty)
  return {
    provider_kind: providerKind,
    providerKind,
    matched_provider_kind: rule.provider_kind ?? providerKind,
    capability: cap,
    model_key: modelKey,
    metric,
    spec_key: specKey,
    qty,
    rule_id: rule.id ?? null,
    markup_mode: rule.markup_mode,
    ...calc,
    credits_preview: creditsFromMicro(calc.total_charge_micro),
  }
}

function safeJson(s) {
  try {
    return JSON.parse(String(s || '{}'))
  } catch {
    return {}
  }
}
