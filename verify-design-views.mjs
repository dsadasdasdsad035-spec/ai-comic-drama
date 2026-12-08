import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Bundle TS modules to /tmp for direct Node execution
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-design-views-'))
const outFile = path.join(tmpDir, 'bundle.mjs')

execFileSync(
  'npx',
  [
    'esbuild',
    'src/characters.ts',
    'src/designViews.ts',
    'src/assetCards.ts',
    '--bundle',
    '--platform=node',
    '--format=esm',
    `--outdir=${tmpDir}`,
  ],
  { stdio: 'pipe' },
)

const characters = await import(path.join(tmpDir, 'characters.js'))
const designViews = await import(path.join(tmpDir, 'designViews.js'))
const assetCards = await import(path.join(tmpDir, 'assetCards.js'))

// 1. Character turnaround includes 3 views + 7 emotions
assert.equal(characters.TURNAROUND_EMOTIONS_CN.length, 7)
assert.deepEqual([...characters.TURNAROUND_EMOTIONS_CN], ['喜', '怒', '哀', '乐', '惊', '恐', '厌'])
for (const kw of ['front view', 'side view', 'back view', '7 head-and-shoulders', 'happy', 'angry', 'sad', 'joyful', 'surprised', 'fearful', 'disgusted']) {
  assert.ok(
    characters.TURNAROUND_SUFFIX.toLowerCase().includes(kw),
    `TURNAROUND_SUFFIX should include "${kw}"`,
  )
}

// 2. Scene & prop subtypes + default fallbacks
assert.equal(designViews.resolveDesignSubtype({ kind: 'scene' }), 'general')
assert.equal(designViews.resolveDesignSubtype({ kind: 'prop' }), 'normal')
assert.equal(designViews.resolveDesignSubtype({ kind: 'scene', subtype: 'interior' }), 'interior')
assert.equal(designViews.resolveDesignSubtype({ kind: 'prop', subtype: 'core' }), 'core')
// Invalid subtype for kind falls back safely
assert.equal(designViews.resolveDesignSubtype({ kind: 'scene', subtype: 'core' }), 'general')
assert.equal(designViews.resolveDesignSubtype({ kind: 'prop', subtype: 'interior' }), 'normal')

// 3. View slots per subtype
assert.deepEqual(
  designViews.designSubtypeSpec({ kind: 'scene', subtype: 'general' }).views.map((v) => v.key),
  ['multi-angle', 'panorama-360', 'day-night'],
)
assert.deepEqual(
  designViews.designSubtypeSpec({ kind: 'scene', subtype: 'exterior' }).views.map((v) => v.key),
  ['elevations'],
)
assert.deepEqual(
  designViews.designSubtypeSpec({ kind: 'scene', subtype: 'interior' }).views.map((v) => v.key),
  ['walls', 'floorplan'],
)
assert.deepEqual(
  designViews.designSubtypeSpec({ kind: 'prop', subtype: 'core' }).views.map((v) => v.key),
  ['exploded', 'states'],
)
assert.deepEqual(
  designViews.designSubtypeSpec({ kind: 'prop', subtype: 'normal' }).views.map((v) => v.key),
  [],
)

// 4. Ratios & prompts
assert.equal(designViews.designViewRatio({ kind: 'scene', subtype: 'interior' }, 'main'), '16:9')
assert.equal(designViews.designViewRatio({ kind: 'scene', subtype: 'interior' }, 'floorplan'), '1:1')
assert.equal(designViews.designViewRatio({ kind: 'prop', subtype: 'core' }, 'main'), '1:1')
assert.equal(designViews.designViewRatio({ kind: 'prop', subtype: 'core' }, 'states'), '16:9')

const interiorPrompt = designViews.buildDesignViewPrompt(
  { kind: 'scene', subtype: 'interior', promptEn: 'cozy wooden living room' },
  'walls',
  'anime cel-shaded',
)
assert.ok(interiorPrompt.includes('cozy wooden living room'))
assert.ok(interiorPrompt.includes('anime cel-shaded'))
assert.ok(interiorPrompt.includes('four walls'))

// 5. assetCardKey distinguishes main view vs supplementary views
assert.equal(
  assetCards.assetCardKey({ kind: 'scene', title: '客厅', designId: 'd1' }),
  'design:d1',
)
assert.equal(
  assetCards.assetCardKey({ kind: 'scene', title: '客厅 · 四面墙视角', designId: 'd1', designViewKey: 'walls' }),
  'design:d1:walls',
)
assert.notEqual(
  assetCards.assetCardKey({ kind: 'scene', title: '客厅', designId: 'd1' }),
  assetCards.assetCardKey({ kind: 'scene', title: '客厅 · 四面墙视角', designId: 'd1', designViewKey: 'walls' }),
)

fs.rmSync(tmpDir, { recursive: true, force: true })
console.log('verify-design-views: ALL PASSED')
