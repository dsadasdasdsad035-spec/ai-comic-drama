/** 商业化计费强制常开：即使尝试设为 false 也不会因 disabled 跳过，仅 BYOK / 非 APIMart 跳过 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openBillingDbFile } from './server/billing/db.mjs'
import { billingDecision } from './server/billing/guard.mjs'
import { patchBillingSettings, getBillingSettings, isBillingEnabled } from './server/billing/settings.mjs'

let bad = 0
const check = (name, cond) => {
  console.log(`${cond ? '✅' : '❌'} ${name}`)
  if (!cond) bad++
}

process.env.SB_IGNORE_DOTENV = '1'
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bill-')), 'billing.sqlite')
process.env.BILLING_DB_PATH = file
openBillingDbFile(file)
process.env.APIMART_API_KEY = 'k'
delete process.env.ARK_API_KEY
delete process.env.VOLC_ARK_API_KEY

check('默认强制常开', isBillingEnabled() === true && getBillingSettings().billing_enabled === true)
patchBillingSettings({ billing_enabled: false })
check('禁止关闭开关', isBillingEnabled() === true && getBillingSettings().billing_enabled === true)

const d = billingDecision({ kind: 'apimart', apiKey: '' }, { headers: {} })
check('平台托管 APIMart 未登录必须拦截', d.skipBilling === false && d.error?.code === 'login_required')

const dByok = billingDecision({ kind: 'apimart', apiKey: 'user-own-key' }, { headers: {} })
check('BYOK 自填 apiKey 跳过计费', dByok.skipBilling === true && dByok.reason === 'byok')

const dOther = billingDecision({ kind: 'ark', apiKey: '' }, { headers: {} })
check('无托管凭据渠道跳过计费', dOther.skipBilling === true && dOther.reason === 'no-platform-credential')

process.exit(bad ? 1 : 0)