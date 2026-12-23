/** 测试档位开关：BILLING_TEST_PACK 控制默认档位是否含 0.01 元档 */
let bad = 0
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : ' ' + extra}`)
  if (!cond) bad++
}

delete process.env.BILLING_TEST_PACK
const off = await import('./server/billing/constants.mjs')
check('默认 6 档（含 0.1 元档）', off.defaultRechargePacks().length === 6)
const mini = off.defaultRechargePacks().find((p) => p.id === 'mini')
check('含 0.1 元档位（等额零赠送）', mini?.price_cny === 0.1 && mini?.credits_total === 0.1 && mini?.credits_bonus === 0)
check(
  '默认全部档位等额零赠送',
  off.defaultRechargePacks().every((p) => p.credits_total === p.price_cny && p.credits_bonus === 0),
)
check('默认不含测试档', !off.defaultRechargePacks().some((p) => p.id === 'test-001'))

process.env.BILLING_TEST_PACK = '1'
const on = await import(`./server/billing/constants.mjs?t=${Date.now()}`)
const packs = on.defaultRechargePacks()
check('开启后 7 档', packs.length === 7, String(packs.length))
const test = packs.find((p) => p.id === 'test-001')
check('测试档 0.01 元等额零赠送', test?.price_cny === 0.01 && test?.credits_total === 0.01 && test?.credits_bonus === 0)
check('开启后全部档位等额零赠送', packs.every((p) => p.credits_total === p.price_cny && p.credits_bonus === 0))
check('测试档置顶', packs[0]?.id === 'test-001')

process.exit(bad ? 1 : 0)
