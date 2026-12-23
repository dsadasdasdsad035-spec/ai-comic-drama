/** 测试档位开关：BILLING_TEST_PACK 控制默认档位是否含 0.01 元档 */
let bad = 0
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : ' ' + extra}`)
  if (!cond) bad++
}

delete process.env.BILLING_TEST_PACK
const off = await import('./server/billing/constants.mjs')
const expectedSix = [
  { id: 'mini', price_cny: 0.1, credits_total: 0.14, credits_bonus: 0 },
  { id: 'starter', price_cny: 70, credits_total: 100, credits_bonus: 0 },
  { id: 'standard', price_cny: 175, credits_total: 250, credits_bonus: 0 },
  { id: 'pro', price_cny: 350, credits_total: 500, credits_bonus: 0 },
  { id: 'business', price_cny: 700, credits_total: 1000, credits_bonus: 0 },
  { id: 'enterprise', price_cny: 3500, credits_total: 5000, credits_bonus: 0 },
]
check('汇率常量 CNY_PER_USD 为 7.00', off.CNY_PER_USD === 7 && off.DEFAULT_BILLING_SETTINGS.fx_usd_cny === 7)
const offPacks = off.defaultRechargePacks()
check('默认 6 档（含 0.1 元档）', offPacks.length === 6)
const mini = offPacks.find((p) => p.id === 'mini')
check('含 0.1 元档位（0.14 积分零赠送）', mini?.price_cny === 0.1 && mini?.credits_total === 0.14 && mini?.credits_bonus === 0)
check(
  '默认 6 档按 $1=¥7.00=10 Credits 且零赠送',
  expectedSix.every(
    (exp, i) =>
      offPacks[i]?.id === exp.id &&
      offPacks[i]?.price_cny === exp.price_cny &&
      offPacks[i]?.credits_total === exp.credits_total &&
      offPacks[i]?.credits_bonus === exp.credits_bonus,
  ),
  JSON.stringify(offPacks),
)
check('默认不含测试档', !offPacks.some((p) => p.id === 'test-001'))

process.env.BILLING_TEST_PACK = '1'
const on = await import(`./server/billing/constants.mjs?t=${Date.now()}`)
const packs = on.defaultRechargePacks()
check('开启后 7 档', packs.length === 7, String(packs.length))
const test = packs.find((p) => p.id === 'test-001')
check('测试档 0.01 元零赠送', test?.price_cny === 0.01 && test?.credits_total === 0.01 && test?.credits_bonus === 0)
check('开启后全部档位零赠送', packs.every((p) => p.credits_bonus === 0))
check('测试档置顶', packs[0]?.id === 'test-001')

process.exit(bad ? 1 : 0)
