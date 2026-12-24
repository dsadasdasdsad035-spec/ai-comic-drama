/**
 * 后端回归脚本：素材深度捕捉（Gradio Video Depth Anything）模块与 4 个 REST 接口。
 *
 * 覆盖：
 * 1. 纯函数：Gradio /gradio_api/info 解析、参数校验与规范化、文件 URL 解析与输出提取；
 * 2. Mock Gradio 端到端链路：upload -> call -> SSE (heartbeat/complete/error) -> download；
 * 3. 4 个 REST 接口：config（含 probe=1）、jobs POST（multipart / base64 / sourceVideoUrl）、
 *    jobs GET 列表与 projectId 过滤、jobs/:id GET 详情、jobs/:id DELETE；
 * 4. 落盘持久化（depth-capture/jobs.json 重载不丢记录）与视频 HTTP Range 206 播放。
 *
 * 用法：
 *   node verify-depth-capture.mjs          # 本地完整回归（不消耗外网推理配额）
 *   node verify-depth-capture.mjs --live   # 额外探测真实 HF Space /gradio_api/info
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_DEPTH_GRADIO_URL,
  LOCAL_DEPTH_GRADIO_URL,
  DepthCaptureError,
  _resetDepthCaptureCacheForTest,
  buildGradioInferenceParams,
  extractGradioVideoOutputs,
  formatGradioSseError,
  getDepthCaptureConfig,
  normalizeDepthParams,
  parseGradioInfo,
  resolveEffectiveGradioUrl,
  resolveGradioFileUrl,
} from './server/depth-capture.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const LIVE_PROBE = process.argv.includes('--live')

function logStep(name) {
  console.log(`✓ ${name}`)
}

// ---- 1. 纯函数校验 ----
{
  const sampleInfo = {
    named_endpoints: {
      '/infer_video_depth': {
        parameters: [
          {
            label: 'Input Video',
            parameter_name: 'input_video',
            parameter_has_default: false,
            parameter_default: null,
            type: { title: 'VideoData', type: 'object' },
            python_type: { type: 'dict(video: filepath, subtitles: filepath | None)' },
            component: 'Video',
          },
          {
            label: 'max process length',
            parameter_name: 'max_len',
            parameter_has_default: true,
            parameter_default: 0,
            type: { type: 'number' },
            python_type: { type: 'float' },
            component: 'Slider',
          },
          {
            label: 'target FPS',
            parameter_name: 'target_fps',
            parameter_has_default: true,
            parameter_default: -1,
            type: { type: 'number' },
            python_type: { type: 'float' },
            component: 'Slider',
          },
          {
            label: 'max side resolution',
            parameter_name: 'max_res',
            parameter_has_default: true,
            parameter_default: 1280,
            type: { type: 'number' },
            python_type: { type: 'float' },
            component: 'Slider',
          },
          {
            label: 'grayscale',
            parameter_name: 'grayscale',
            parameter_has_default: true,
            parameter_default: false,
            type: { type: 'boolean' },
            python_type: { type: 'bool' },
            component: 'Checkbox',
          },
        ],
        returns: [
          { label: 'Preprocessed video', component: 'Video', type: { title: 'VideoData' } },
          { label: 'Generated Depth Video', component: 'Video', type: { title: 'VideoData' } },
        ],
      },
    },
  }

  const parsed = parseGradioInfo(sampleInfo)
  assert.equal(parsed.endpointFound, true)
  assert.deepEqual(
    parsed.parameters.map((p) => p.name),
    ['input_video', 'max_len', 'target_fps', 'max_res', 'grayscale'],
  )
  assert.equal(parsed.returns.length, 2)
  assert.equal(parsed.returns[1].label, 'Generated Depth Video')

  // 默认参数（max_len=0 不截断、target_fps=-1 跟随原帧率）与 camelCase 兼容
  assert.deepEqual(normalizeDepthParams({}), {
    max_len: 0,
    target_fps: -1,
    max_res: 1280,
    grayscale: false,
  })
  assert.deepEqual(normalizeDepthParams({ max_len: 0, target_fps: -1 }), {
    max_len: 0,
    target_fps: -1,
    max_res: 1280,
    grayscale: false,
  })
  assert.deepEqual(normalizeDepthParams({ maxLen: '-1', targetFps: 0 }), {
    max_len: -1,
    target_fps: 0,
    max_res: 1280,
    grayscale: false,
  })
  assert.deepEqual(
    normalizeDepthParams({ maxLen: '300', targetFps: -1, maxRes: 720, grayscale: 'true' }),
    { max_len: 300, target_fps: -1, max_res: 720, grayscale: true },
  )
  assert.throws(() => normalizeDepthParams({ max_len: -2 }), DepthCaptureError)
  assert.throws(() => normalizeDepthParams({ max_len: 200000 }), DepthCaptureError)
  assert.throws(() => normalizeDepthParams({ target_fps: -2 }), DepthCaptureError)
  assert.throws(() => normalizeDepthParams({ target_fps: 200 }), DepthCaptureError)
  assert.throws(() => normalizeDepthParams({ max_res: 240 }), DepthCaptureError)
  assert.throws(() => normalizeDepthParams({ grayscale: 'maybe' }), DepthCaptureError)

  // 本地 Gradio 原样透传 max_len=0 / target_fps=-1；远程 HF Space 映射为 -1 兼容不截断
  assert.deepEqual(
    buildGradioInferenceParams(LOCAL_DEPTH_GRADIO_URL, normalizeDepthParams({})),
    { max_len: 0, target_fps: -1, max_res: 1280, grayscale: false },
  )
  assert.deepEqual(
    buildGradioInferenceParams(DEFAULT_DEPTH_GRADIO_URL, normalizeDepthParams({})),
    { max_len: -1, target_fps: -1, max_res: 1280, grayscale: false },
  )

  // 文件 URL 解析（绝对 URL、相对 /gradio_api/file=、仅 path）
  const base = 'https://example.hf.space'
  assert.equal(
    resolveGradioFileUrl({ video: { url: 'https://cdn.example.com/a.mp4' } }, base),
    'https://cdn.example.com/a.mp4',
  )
  assert.equal(
    resolveGradioFileUrl({ video: { url: '/gradio_api/file=/tmp/gradio/out.mp4' } }, base),
    'https://example.hf.space/gradio_api/file=/tmp/gradio/out.mp4',
  )
  assert.equal(
    resolveGradioFileUrl({ video: { path: '/tmp/gradio/only path.mp4' } }, base),
    'https://example.hf.space/gradio_api/file=/tmp/gradio/only%20path.mp4',
  )

  const outs = extractGradioVideoOutputs(
    [
      { video: { url: '/gradio_api/file=/tmp/gradio/pre.mp4' }, subtitles: null },
      { video: { url: '/gradio_api/file=/tmp/gradio/depth.mp4' }, subtitles: null },
    ],
    base,
    { grayscale: false },
  )
  assert.equal(outs.depthRemoteUrl, 'https://example.hf.space/gradio_api/file=/tmp/gradio/depth.mp4')
  assert.equal(outs.grayRemoteUrl, null)

  // SSE 错误透出格式化校验
  assert.ok(
    formatGradioSseError('null', { gradioUrl: DEFAULT_DEPTH_GRADIO_URL }).includes('data: null'),
  )
  assert.ok(
    formatGradioSseError('null', { gradioUrl: LOCAL_DEPTH_GRADIO_URL }).includes('本地 Gradio'),
  )
  assert.ok(
    formatGradioSseError('null', {
      gradioUrl: LOCAL_DEPTH_GRADIO_URL,
      lastErrorDetail: 'ffmpeg 抽帧失败: invalid data',
    }).includes('ffmpeg 抽帧失败: invalid data'),
  )
  assert.ok(
    formatGradioSseError(JSON.stringify({ output: { error: 'MPS out of memory' } })).includes(
      'MPS out of memory',
    ),
  )
  assert.ok(
    formatGradioSseError(JSON.stringify({ title: 'RuntimeError', message: 'bad codec' })).includes(
      'RuntimeError: bad codec',
    ),
  )
  logStep('纯函数校验（/gradio_api/info 解析、参数范围、文件 URL 提取、SSE 错误透出）通过')
}

// ---- 2. 构建临时隔离环境 + Mock Gradio + 真实 server-build/app.mjs HTTP 路由 ----
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'depth-capture-verify-'))
const prevMediaRoot = process.env.SB_MEDIA_ROOT
const prevProjectsDir = process.env.SB_PROJECTS_DIR
const prevStateRoot = process.env.SB_STATE_ROOT

process.env.SB_MEDIA_ROOT = path.join(tmpDir, 'media')
process.env.SB_PROJECTS_DIR = path.join(tmpDir, 'projects')
process.env.SB_STATE_ROOT = path.join(tmpDir, 'state')

const FAKE_MP4_SRC = Buffer.from('00000018667479706d703432000000006d70343269736f6d-SRC-VIDEO-PAYLOAD', 'utf8')
const FAKE_MP4_DEPTH = Buffer.from('00000018667479706d703432000000006d70343269736f6d-DEPTH-VIDEO-RESULT', 'utf8')

const mockState = {
  uploadCount: 0,
  lastCallPayload: null,
  nextEventMode: 'complete', // 'complete' | 'error'
}

const mockGradio = http.createServer(async (req, res) => {
  const url = (req.url || '').split('?')[0]
  if (req.method === 'GET' && url === '/gradio_api/info') {
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify({
        named_endpoints: {
          '/infer_video_depth': {
            parameters: [
              { label: 'Input Video', parameter_name: 'input_video', component: 'Video', type: { title: 'VideoData' } },
              { label: 'max process length', parameter_name: 'max_len', parameter_has_default: true, parameter_default: 0, component: 'Slider', type: { type: 'number' } },
              { label: 'target FPS', parameter_name: 'target_fps', parameter_has_default: true, parameter_default: -1, component: 'Slider', type: { type: 'number' } },
              { label: 'max side resolution', parameter_name: 'max_res', parameter_has_default: true, parameter_default: 1280, component: 'Slider', type: { type: 'number' } },
              { label: 'grayscale', parameter_name: 'grayscale', parameter_has_default: true, parameter_default: false, component: 'Checkbox', type: { type: 'boolean' } },
            ],
            returns: [
              { label: 'Preprocessed video', component: 'Video', type: { title: 'VideoData' } },
              { label: 'Generated Depth Video', component: 'Video', type: { title: 'VideoData' } },
            ],
          },
        },
      }),
    )
    return
  }

  if (req.method === 'POST' && url === '/gradio_api/upload') {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks)
    assert.ok(raw.includes(Buffer.from('name="files"')), 'upload 请求应使用 files 字段名')
    mockState.uploadCount += 1
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify([`/tmp/gradio/upload_${mockState.uploadCount}/clip.mp4`]))
    return
  }

  if (req.method === 'POST' && url === '/gradio_api/call/infer_video_depth') {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    mockState.lastCallPayload = body
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ event_id: `evt_${mockState.nextEventMode}_${Date.now()}` }))
    return
  }

  if (req.method === 'GET' && url.startsWith('/gradio_api/call/infer_video_depth/')) {
    const eventId = url.slice('/gradio_api/call/infer_video_depth/'.length)
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })
    res.write('event: heartbeat\ndata: null\n\n')
    await new Promise((r) => setTimeout(r, 25))
    if (eventId.includes('evt_error_null_with_log_')) {
      res.write('event: log\ndata: ["ffmpeg decode error: corrupt moov atom", "error"]\n\n')
      res.write('event: error\ndata: null\n\n')
      res.end()
      return
    }
    if (eventId.includes('evt_error_null_')) {
      res.write('event: error\ndata: null\n\n')
      res.end()
      return
    }
    if (eventId.includes('evt_error_')) {
      res.write('event: error\ndata: "ZeroGPU quota exceeded for test"\n\n')
      res.end()
      return
    }
    const completeData = [
      {
        video: {
          path: '/tmp/gradio/out/preprocessed.mp4',
          url: '/gradio_api/file=/tmp/gradio/out/preprocessed.mp4',
          mime_type: 'video/mp4',
          meta: { _type: 'gradio.FileData' },
        },
        subtitles: null,
      },
      {
        video: {
          path: '/tmp/gradio/out/depth.mp4',
          url: '/gradio_api/file=/tmp/gradio/out/depth.mp4',
          mime_type: 'video/mp4',
          meta: { _type: 'gradio.FileData' },
        },
        subtitles: null,
      },
    ]
    res.write(`event: complete\ndata: ${JSON.stringify(completeData)}\n\n`)
    res.end()
    return
  }

  if (req.method === 'GET' && url === '/gradio_api/file=/tmp/gradio/out/depth.mp4') {
    res.setHeader('Content-Type', 'video/mp4')
    res.end(FAKE_MP4_DEPTH)
    return
  }

  res.statusCode = 404
  res.end('not found')
})

const { createAppHandler } = await import(path.join(__dirname, 'server-build', 'app.mjs'))
const appHandler = createAppHandler({ root: tmpDir })
const appServer = http.createServer((req, res) => {
  appHandler(req, res, () => {
    res.statusCode = 404
    res.end('unhandled')
  })
})

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  return `http://127.0.0.1:${addr.port}`
}

async function pollJob(appBase, jobId, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const r = await fetch(`${appBase}/api/depth-capture/jobs/${encodeURIComponent(jobId)}`)
    assert.equal(r.status, 200)
    const d = await r.json()
    if (d.job.status === 'done' || d.job.status === 'failed') return d.job
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
  throw new Error(`等待作业 ${jobId} 结束超时`)
}

try {
  const mockGradioUrl = await listen(mockGradio)
  const appBase = await listen(appServer)

  // 2.1 GET /api/depth-capture/config（不探测 & 探测 mock Gradio）
  {
    const r1 = await fetch(`${appBase}/api/depth-capture/config`)
    assert.equal(r1.status, 200)
    const d1 = await r1.json()
    assert.equal(d1.ok, true)
    assert.equal(d1.defaultGradioUrl, DEFAULT_DEPTH_GRADIO_URL)
    assert.equal(d1.gradioUrl, d1.localOnline ? LOCAL_DEPTH_GRADIO_URL : DEFAULT_DEPTH_GRADIO_URL)
    assert.equal(d1.endpoint, '/infer_video_depth')
    assert.deepEqual(d1.defaults, { max_len: 0, target_fps: -1, max_res: 1280, grayscale: false })
    assert.ok(d1.limits.max_len.min <= 0, 'limits.max_len.min 应允许 0 或 -1')
    assert.ok(d1.limits.target_fps.min <= -1, 'limits.target_fps.min 应允许 -1')

    const r2 = await fetch(
      `${appBase}/api/depth-capture/config?probe=1&gradioUrl=${encodeURIComponent(mockGradioUrl)}`,
    )
    assert.equal(r2.status, 200)
    const d2 = await r2.json()
    assert.equal(d2.ok, true)
    assert.equal(d2.probe.ok, true)
    assert.equal(d2.probe.reachable, true)
    assert.equal(d2.probe.endpointFound, true)
    assert.equal(d2.probe.parameters.length, 5)
    assert.equal(d2.probe.returns.length, 2)

    // 自动探测本机 Gradio 在线优先 / 离线回退 HF Space / 环境变量优先生效
    const prevEnvUrl = process.env.DEPTH_GRADIO_URL
    try {
      delete process.env.DEPTH_GRADIO_URL
      const localOn = await getDepthCaptureConfig({ localGradioUrl: mockGradioUrl, probe: true })
      assert.equal(localOn.gradioUrl, mockGradioUrl)
      assert.equal(localOn.gradioSource, 'local')
      assert.equal(localOn.localOnline, true)
      assert.equal(localOn.probe.ok, true)

      const localOff = await resolveEffectiveGradioUrl({
        localGradioUrl: 'http://127.0.0.1:1',
        localProbeTimeoutMs: 500,
      })
      assert.equal(localOff.gradioUrl, DEFAULT_DEPTH_GRADIO_URL)
      assert.equal(localOff.source, 'default')
      assert.equal(localOff.localOnline, false)

      process.env.DEPTH_GRADIO_URL = 'https://custom-depth.example.com'
      const fromEnv = await resolveEffectiveGradioUrl({ localGradioUrl: mockGradioUrl })
      assert.equal(fromEnv.gradioUrl, 'https://custom-depth.example.com')
      assert.equal(fromEnv.source, 'env')
    } finally {
      if (prevEnvUrl === undefined) delete process.env.DEPTH_GRADIO_URL
      else process.env.DEPTH_GRADIO_URL = prevEnvUrl
    }
    logStep('GET /api/depth-capture/config、?probe=1 与本机自动探测回退通过')
  }

  // 2.2 参数校验错误拦截
  {
    const badMissing = await fetch(`${appBase}/api/depth-capture/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'depth_demo' }),
    })
    assert.equal(badMissing.status, 400)

    const badParam = await fetch(`${appBase}/api/depth-capture/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoBase64: FAKE_MP4_SRC.toString('base64'),
        max_res: 100,
      }),
    })
    assert.equal(badParam.status, 400)

    const badProj = await fetch(`${appBase}/api/depth-capture/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: '../escape',
        videoBase64: FAKE_MP4_SRC.toString('base64'),
      }),
    })
    assert.equal(badProj.status, 400)

    const badSource = await fetch(`${appBase}/api/depth-capture/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceVideoUrl: '/generated/depth/not-exists.mp4' }),
    })
    assert.equal(badSource.status, 400)
    logStep('POST /api/depth-capture/jobs 参数校验与越界拦截通过')
  }

  // 2.3 multipart/form-data 上传 + projectId + HTTP Range 206 校验
  let job1
  {
    mockState.nextEventMode = 'complete'
    const form = new FormData()
    form.append('projectId', 'depth_demo')
    form.append('gradioUrl', mockGradioUrl)
    form.append('max_len', '240')
    form.append('target_fps', '12')
    form.append('max_res', '960')
    form.append('grayscale', 'false')
    form.append('video', new Blob([FAKE_MP4_SRC], { type: 'video/mp4' }), 'demo_clip.mp4')

    const r = await fetch(`${appBase}/api/depth-capture/jobs`, { method: 'POST', body: form })
    assert.equal(r.status, 201)
    const created = await r.json()
    assert.equal(created.ok, true)
    assert.ok(created.job.id.startsWith('dc_'))
    assert.equal(created.job.projectId, 'depth_demo')

    job1 = await pollJob(appBase, created.job.id)
    assert.equal(job1.status, 'done')
    assert.equal(job1.progress, 100)
    assert.equal(job1.error, null)
    assert.ok(job1.sourceVideoUrl.startsWith('/project-assets/depth_demo/'))
    assert.ok(job1.depthVideoUrl.startsWith('/project-assets/depth_demo/'))
    assert.equal(job1.grayVideoUrl, null)
    assert.equal(typeof job1.durationMs, 'number')
    assert.ok(job1.finishedAt)

    // 核对发给 Gradio 的 5 个入参顺序与 VideoData 结构
    assert.ok(Array.isArray(mockState.lastCallPayload?.data))
    assert.equal(mockState.lastCallPayload.data.length, 5)
    assert.equal(mockState.lastCallPayload.data[0].video.meta._type, 'gradio.FileData')
    assert.equal(mockState.lastCallPayload.data[0].subtitles, null)
    assert.deepEqual(mockState.lastCallPayload.data.slice(1), [240, 12, 960, false])

    // 验证深度视频支持 HTTP Range 206 分片播放
    const rangeRes = await fetch(`${appBase}${job1.depthVideoUrl}`, {
      headers: { Range: 'bytes=0-15' },
    })
    assert.equal(rangeRes.status, 206)
    assert.equal(rangeRes.headers.get('content-type'), 'video/mp4')
    assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes')
    const chunk = Buffer.from(await rangeRes.arrayBuffer())
    assert.deepEqual(chunk, FAKE_MP4_DEPTH.subarray(0, 16))
    logStep('multipart 上传 + Gradio 5 入参契约 + 深度视频 HTTP Range 206 播放通过')
  }

  // 2.4 JSON videoBase64 + 无 projectId (/generated/depth/) + grayscale=true
  let job2
  {
    mockState.nextEventMode = 'complete'
    const r = await fetch(`${appBase}/api/depth-capture/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gradioUrl: mockGradioUrl,
        videoBase64: `data:video/mp4;base64,${FAKE_MP4_SRC.toString('base64')}`,
        fileName: 'clip_b64.mp4',
        params: { max_len: 100, target_fps: 10, max_res: 720, grayscale: true },
      }),
    })
    assert.equal(r.status, 201)
    const created = await r.json()
    job2 = await pollJob(appBase, created.job.id)
    assert.equal(job2.status, 'done')
    assert.equal(job2.projectId, null)
    assert.ok(job2.sourceVideoUrl.startsWith('/generated/depth/'))
    assert.ok(job2.depthVideoUrl.startsWith('/generated/depth/'))
    assert.equal(job2.grayVideoUrl, job2.depthVideoUrl)

    const rangeRes = await fetch(`${appBase}${job2.depthVideoUrl}`, {
      headers: { Range: 'bytes=4-11' },
    })
    assert.equal(rangeRes.status, 206)
    assert.deepEqual(Buffer.from(await rangeRes.arrayBuffer()), FAKE_MP4_DEPTH.subarray(4, 12))
    logStep('JSON videoBase64 + /generated/depth/ 落盘 + grayscale 输出通过')
  }

  // 2.5 已有项目 sourceVideoUrl + Gradio SSE error 事件记录真实错误
  let job3
  {
    mockState.nextEventMode = 'error'
    const r = await fetch(`${appBase}/api/depth-capture/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'depth_demo',
        gradioUrl: mockGradioUrl,
        sourceVideoUrl: job1.sourceVideoUrl,
      }),
    })
    assert.equal(r.status, 201)
    const created = await r.json()
    job3 = await pollJob(appBase, created.job.id)
    assert.equal(job3.status, 'failed')
    assert.ok(String(job3.error || '').includes('ZeroGPU quota exceeded for test'))
    // 缺省参数发往本地 Gradio 时应原样透传 max_len=0 与 target_fps=-1，不被钳制回旧默认值
    assert.deepEqual(job3.params, { max_len: 0, target_fps: -1, max_res: 1280, grayscale: false })
    assert.deepEqual(mockState.lastCallPayload.data.slice(1), [0, -1, 1280, false])

    // 额外校验 event: log + event: error (data: null) 透出真实错误，而非笼统 null
    mockState.nextEventMode = 'error_null_with_log'
    const rNullLog = await fetch(`${appBase}/api/depth-capture/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'depth_demo',
        gradioUrl: mockGradioUrl,
        sourceVideoUrl: job1.sourceVideoUrl,
      }),
    })
    assert.equal(rNullLog.status, 201)
    const jNullLog = await pollJob(appBase, (await rNullLog.json()).job.id)
    assert.equal(jNullLog.status, 'failed')
    assert.ok(String(jNullLog.error || '').includes('corrupt moov atom'))

    // 纯 event: error (data: null) 透出清晰可读提示
    mockState.nextEventMode = 'error_null'
    const rNull = await fetch(`${appBase}/api/depth-capture/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'depth_demo',
        gradioUrl: mockGradioUrl,
        sourceVideoUrl: job1.sourceVideoUrl,
      }),
    })
    assert.equal(rNull.status, 201)
    const jNull = await pollJob(appBase, (await rNull.json()).job.id)
    assert.equal(jNull.status, 'failed')
    assert.ok(String(jNull.error || '').includes('本地 Gradio'))
    logStep('已有 sourceVideoUrl 复用 + Gradio SSE error/null 错误透出通过')
  }

  // 2.6 jobs.json 磁盘持久化 + 列表过滤 + DELETE
  {
    const jobsJsonPath = path.join(process.env.SB_MEDIA_ROOT, 'depth-capture', 'jobs.json')
    assert.ok(fs.existsSync(jobsJsonPath), '应生成 depth-capture/jobs.json')

    // 模拟重启：清内存缓存后从磁盘重读
    _resetDepthCaptureCacheForTest()

    const listAll = await (await fetch(`${appBase}/api/depth-capture/jobs`)).json()
    assert.equal(listAll.ok, true)
    assert.equal(listAll.jobs.length, 5)

    const listProj = await (await fetch(`${appBase}/api/depth-capture/jobs?projectId=depth_demo`)).json()
    assert.equal(listProj.ok, true)
    assert.equal(listProj.jobs.length, 4)
    assert.ok(listProj.jobs.every((j) => j.projectId === 'depth_demo'))

    const delRes = await fetch(`${appBase}/api/depth-capture/jobs/${encodeURIComponent(job2.id)}?deleteFiles=1`, {
      method: 'DELETE',
    })
    assert.equal(delRes.status, 200)
    const delBody = await delRes.json()
    assert.equal(delBody.ok, true)
    assert.equal(delBody.deleted, true)
    assert.equal(delBody.id, job2.id)

    const afterGet = await fetch(`${appBase}/api/depth-capture/jobs/${encodeURIComponent(job2.id)}`)
    assert.equal(afterGet.status, 404)

    const delAgain = await fetch(`${appBase}/api/depth-capture/jobs/${encodeURIComponent(job2.id)}`, {
      method: 'DELETE',
    })
    assert.equal(delAgain.status, 404)
    logStep('jobs.json 重载持久化、projectId 过滤与 DELETE 清理通过')
  }

  // 2.7 可选真实 HF Space /gradio_api/info 连通探测
  if (LIVE_PROBE) {
    const live = await getDepthCaptureConfig({ probe: true })
    assert.equal(live.probe.ok, true, `真实 Gradio 探测失败：${live.probe.error}`)
    assert.equal(live.probe.endpointFound, true)
    assert.deepEqual(
      live.probe.parameters.map((p) => p.name),
      ['input_video', 'max_len', 'target_fps', 'max_res', 'grayscale'],
    )
    logStep(`真实 Gradio Space /gradio_api/info 探测通过（${live.probe.latencyMs}ms）`)
  }

  console.log('\nALL DEPTH CAPTURE CHECKS PASSED')
} finally {
  appServer.close()
  mockGradio.close()
  if (prevMediaRoot === undefined) delete process.env.SB_MEDIA_ROOT
  else process.env.SB_MEDIA_ROOT = prevMediaRoot
  if (prevProjectsDir === undefined) delete process.env.SB_PROJECTS_DIR
  else process.env.SB_PROJECTS_DIR = prevProjectsDir
  if (prevStateRoot === undefined) delete process.env.SB_STATE_ROOT
  else process.env.SB_STATE_ROOT = prevStateRoot
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
