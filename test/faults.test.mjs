import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { FAULT_TYPES } from '../dist/index.js'
import { refusal, setup } from './helpers.mjs'
import { BOB } from './keys.mjs'

const BROADCAST = 'wallet/broadcasttransaction'
/** Sends, waits until the node has the request, then gives up like a client with a timeout. */
async function giveUp(node, send, payment) {
  const client = new AbortController()
  const open = assert.rejects(send(payment, { signal: client.signal }), { name: 'AbortError' })
  while (!node.requests.at(-1)?.fault) await new Promise((resolve) => setTimeout(resolve, 5))
  client.abort()
  await open
}
const tested = new Set()
const faultTest = (type, body) => {
  tested.add(type)
  test(`fault ${type}`, async (context) => body(await setup(context), type))
}

faultTest('timeout_after_accept', async ({ node, pay, send, info, transaction, trx }, type) => {
  const payment = await pay()
  node.fault(BROADCAST, { type })
  await giveUp(node, send, payment)
  assert.equal(node.requests.at(-1).status, null)
  assert.equal(node.requests.at(-1).fault, type)

  assert.equal((await transaction(payment.txID)).txID, payment.txID)
  assert.deepEqual(await info(payment.txID), {})
  const [code] = refusal(await send(payment))
  assert.equal(code, 'DUP_TRANSACTION_ERROR')
  node.mine()
  assert.equal((await info(payment.txID)).blockNumber, 21)
  assert.equal(await trx(BOB.address), 2_000_000)
})

faultTest('timeout_before_accept', async ({ node, pay, send, info, transaction, trx }, type) => {
  const payment = await pay()
  node.fault(BROADCAST, { type })
  await giveUp(node, send, payment)
  assert.deepEqual(await transaction(payment.txID), {})
  node.mine()
  assert.deepEqual(await info(payment.txID), {})
  assert.equal(await trx(BOB.address), 1_000_000)
  assert.equal((await send(payment)).result, true, 'the same transaction can be sent again')
})

faultTest('http_429', async ({ node, pay, send, info }, type) => {
  const payment = await pay()
  node.fault(BROADCAST, { type, times: 2 })
  const recorded = JSON.parse(readFileSync(new URL('fixtures/trongrid.json', import.meta.url), 'utf8')).rateLimit
  const { status, ...answer } = await send(payment)
  assert.equal(status, recorded.status)
  const withoutSeconds = (text) => text.replace(/suspended for \d+ s/, '')
  assert.equal(withoutSeconds(answer.Error), withoutSeconds(recorded.answer.Error))
  assert.equal((await send(payment)).status, 429)
  node.mine()
  assert.deepEqual(await info(payment.txID), {})
  assert.equal((await send(payment)).result, true)
})

faultTest('http_503', async ({ node, ask, pay, send, transaction }, type) => {
  const payment = await pay()
  node.fault(BROADCAST, { type })
  assert.equal((await send(payment)).status, 503)
  assert.deepEqual(await transaction(payment.txID), {})
  node.fault('/wallet/getnowblock', { type })
  assert.equal('blockID' in (await ask('wallet/getnowblock')), false)
  assert.equal('blockID' in (await ask('wallet/getnowblock')), true)
})

faultTest('server_busy', async ({ node, pay, send, info }, type) => {
  const payment = await pay()
  node.fault(BROADCAST, { type })
  const answer = await send(payment)
  assert.deepEqual(refusal(answer), ['SERVER_BUSY', 'Server busy.'])
  assert.equal(answer.txid, payment.txID)
  node.mine()
  assert.deepEqual(await info(payment.txID), {})
  assert.equal((await send(payment)).result, true, 'java-tron checks this before it remembers the ID')
})

faultTest('duplicate', async ({ node, pay, send, info }, type) => {
  const payment = await pay()
  node.fault(BROADCAST, { type })
  assert.deepEqual(refusal(await send(payment)), ['DUP_TRANSACTION_ERROR', 'Transaction already exists.'])
  node.mine()
  assert.equal((await info(payment.txID)).id, payment.txID)
})

faultTest('drop_after_accept', async ({ node, pay, send, info, transaction, trx }, type) => {
  const payment = await pay()
  node.fault(BROADCAST, { type })
  assert.equal((await send(payment)).result, true)
  assert.equal((await transaction(payment.txID)).txID, payment.txID)
  node.mine(19)
  assert.equal((await transaction(payment.txID)).txID, payment.txID, 'still waiting before the expiration')
  node.mine()
  assert.deepEqual(await transaction(payment.txID), {}, 'gone at the expiration, 60 seconds later')
  assert.deepEqual(await info(payment.txID), {})
  assert.equal(await trx(BOB.address), 1_000_000)
})

faultTest('empty', async ({ node, ask, pay, send, transaction }, type) => {
  const payment = await pay()
  node.fault(BROADCAST, { type })
  assert.deepEqual(await send(payment), { status: 200 })
  assert.deepEqual(await transaction(payment.txID), {})
  node.fault('wallet/getaccount', { type })
  assert.deepEqual(await ask('wallet/getaccount', { address: BOB.address, visible: true }), {})
})

test('every fault type has a test', () => assert.deepEqual([...tested].sort(), [...FAULT_TYPES].sort()))

test('faults wait in line and touch only their path', async (context) => {
  const { node, ask } = await setup(context)
  node.fault('wallet/getblock', { type: 'http_503' })
  node.fault('wallet/getblock', { type: 'empty' })
  assert.ok((await ask('wallet/getnowblock')).blockID)
  assert.ok((await ask('wallet/getblock')).Error)
  assert.deepEqual(await ask('wallet/getblock'), {})
  assert.ok((await ask('wallet/getblock')).blockID)
})

test('wrong faults are errors in the test, not silent', async (context) => {
  const { node } = await setup(context)
  assert.throws(() => node.fault('wallet/getnowblok', { type: 'empty' }), /not a path of this mock/)
  assert.throws(() => node.fault('wallet/getnowblock', { type: 'timeout' }), /type is one of/)
  assert.throws(() => node.fault('wallet/getnowblock', { type: 'duplicate' }), /works only on/)
  assert.throws(() => node.fault('wallet/getnowblock', { type: 'empty', times: 0 }), RangeError)
})
