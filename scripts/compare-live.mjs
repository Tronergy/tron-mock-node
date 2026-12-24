// Compares the mock with live nodes, by hand or once a week in CI: npm run test:live
// Read-only, one call per 1.2 seconds. No transaction is signed or sent.
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { startMockNode } from '../dist/index.js'
import { ACCOUNTS, plain, SAME, SAME_ENERGY, SAME_SHAPE, shapeDifferences } from '../test/conformance-cases.mjs'
import { post } from '../test/keys.mjs'
import { call, NODES } from './nodes.mjs'

const same = (mock, real) => isDeepStrictEqual(plain(mock), plain(real))
const mock = await startMockNode({ accounts: ACCOUNTS })
let failures = 0
for (const node of Object.keys(NODES)) {
  const fixtures = JSON.parse(readFileSync(new URL(`../test/fixtures/${node}.json`, import.meta.url), 'utf8'))
  for (const name of [...SAME, ...Object.keys(SAME_SHAPE)].filter((key) => fixtures[key])) {
    // Backends of TronGrid run different java-tron versions, which differ in these three.
    if (node === 'trongrid' && ['invalidJson', 'noRawData', 'chainParameters'].includes(name)) continue
    const { url, body } = fixtures[name]
    const path = new URL(url).pathname.slice(1)
    const live = await call(node, path, body)
    const { answer } = await post(mock.url, path, body)
    // The real account also has old TRC-10 tokens, and the time decides which usage fields are zero.
    const optional = ['transaction.ret[].contractRet', 'NetLimit', 'freeNetUsed', 'NetUsed', 'EnergyUsed', 'net_usage', 'free_net_usage']
    if (/account$/i.test(name) || name === 'accountHex') optional.push(...Object.keys(live.answer).filter((key) => /asset/i.test(key)).flatMap((key) => [key, `${key}[]`, `${key}[].key`, `${key}[].value`]))
    if (name === 'resources') optional.push(...['assetNetUsed', 'assetNetLimit'].flatMap((key) => [key, `${key}[]`, `${key}[].key`, `${key}[].value`]))
    const problems = live.status === 429 ? ['not compared: rate limit'] : SAME.includes(name)
      ? (same(answer, live.answer) ? [] : [`mock ${JSON.stringify(answer).slice(0, 200)} but live ${JSON.stringify(live.answer).slice(0, 200)}`])
      : shapeDifferences(answer, live.answer, { ...SAME_SHAPE[name], optional })
    if (SAME_ENERGY.includes(name) && answer.energy_used !== live.answer.energy_used) problems.push(`energy ${answer.energy_used} in the mock, ${live.answer.energy_used} live`)
    if (problems.length) failures += 1
    console.log(problems.length ? 'DIFFERENT' : 'ok', node, name, ...problems)
  }
}
await mock.close()
console.log(failures ? `${failures} differences` : 'The mock and the live nodes agree.')
process.exitCode = failures ? 1 : 0
