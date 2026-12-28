import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openBillingDbFile } from './server/billing/db.mjs'
import {
  seedPriceCatalogIfEmpty,
  estimateImageCredits,
  estimateTextCredits,
  estimateVideoCredits,
} from './server/billing/price-catalog.mjs'

let bad = 0
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? ' | ' + extra : ''}`)
  if (!cond) bad++
}

const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bill-')), 'billing.sqlite')
process.env.BILLING_DB_PATH = file
openBillingDbFile(file)
seedPriceCatalogIfEmpty()

const img = estimateImageCredits('seedream-5-0-pro-260628', 1)
check('seedream 图单价（推荐 1.20x = 0.432）', Math.abs(img - 0.432) < 1e-6, String(img))

const txt = estimateTextCredits('gpt-5.1', 1000, 500)
check('文本预估 >0', txt > 0, String(txt))

const vid720 = estimateVideoCredits('seedance-2.5', 5, '720p')
check('seedance-2.5 无参视 720p 5s（12.96）', Math.abs(vid720 - 12.96) < 1e-6, String(vid720))

const vid1080 = estimateVideoCredits('seedance-2.5', 5, '1080p')
check('seedance-2.5 无参视 1080p 5s（32.076）', Math.abs(vid1080 - 32.076) < 1e-6, String(vid1080))

const vid720Ref = estimateVideoCredits('seedance-2.5', 5, '720p', { hasVideoRef: true })
check('seedance-2.5 带参视 720p-ref 5s（20.28）', Math.abs(vid720Ref - 20.28) < 1e-6, String(vid720Ref))

const vid1080Ref = estimateVideoCredits('seedance-2.5', 5, '1080p', { hasVideoRef: true })
check('seedance-2.5 带参视 1080p-ref 5s（45.63）', Math.abs(vid1080Ref - 45.63) < 1e-6, String(vid1080Ref))

process.exit(bad ? 1 : 0)