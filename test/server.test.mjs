import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { startMockNode } from '../dist/index.js'
import { setup } from './helpers.mjs'
import { ALICE, BOB, post, USDT } from './keys.mjs'

const file = (path) => fileURLToPath(new URL(path, import.meta.url))

test('an unknown path gets 501 and a clear text', async (context) => {
  const { node } = await setup(context)
  for (const path of ['wallet/freezebalancev2', 'wallet/estimateenergy', 'v1/accounts/x', 'walletsolidity/getchainparameters', '']) {
    const { status, answer } = await post(node.url, path)
    assert.equal(status, 501)
    assert.match(answer.Error, /tron-mock-node does not have/)
  }
})

test('what the mock cannot do correctly gets 501, never an invented answer', async (context) => {
  const { node, tronWeb } = await setup(context)
  const call = { owner_address: ALICE.address, contract_address: USDT, function_selector: 'approve(address,uint256)', parameter: '0'.repeat(128), visible: true }
  assert.equal((await post(node.url, 'wallet/triggerconstantcontract', call)).status, 501)
  assert.equal((await post(node.url, 'wallet/triggersmartcontract', { ...call, contract_address: BOB.address })).status, 501)
  const freeze = await tronWeb.trx.sign(await tronWeb.transactionBuilder.freezeBalanceV2(1_000_000, 'ENERGY', ALICE.address))
  const { status, answer } = await post(node.url, 'wallet/broadcasttransaction', freeze)
  assert.equal(status, 501)
  assert.match(answer.Error, /not FreezeBalanceV2Contract/)
})

test('the trigger calls report a wrong address inside result, as java-tron does', async (context) => {
  const { ask } = await setup(context)
  const answer = await ask('wallet/triggerconstantcontract', { owner_address: 'Tx', contract_address: USDT, function_selector: 'balanceOf(address)', visible: true })
  assert.equal(answer.result.code, 'OTHER_ERROR')
  assert.match(answer.result.message, /invalid address for field: protocol\.TriggerSmartContract\.owner_address/)
})

test('GET with a query works like POST', async (context) => {
  const { node } = await setup(context)
  const answer = await (await fetch(`${node.url}/wallet/getaccount?address=${ALICE.address}&visible=true`)).json()
  assert.equal(answer.balance, 100_000_000)
  assert.deepEqual(node.requests.at(-1), { method: 'GET', path: 'wallet/getaccount', body: { address: ALICE.address, visible: 'true' }, status: 200 })
})

test('two nodes share nothing', async (context) => {
  const [first, second] = [await setup(context), await setup(context)]
  assert.notEqual(first.node.url, second.node.url)
  const payment = await first.pay()
  await first.send(payment)
  first.node.mine()
  first.node.fault('wallet/getnowblock', { type: 'empty' })
  assert.ok((await first.info(payment.txID)).id)
  assert.deepEqual(await second.info(payment.txID), {})
  assert.equal((await second.ask('wallet/getnowblock')).block_header.raw_data.number, 20)
  assert.equal(second.node.requests.some(({ path }) => path === 'wallet/broadcasttransaction'), false)
})

test('reset brings back the start, or other accounts', async (context) => {
  const { node, ask, pay, send, trx } = await setup(context)
  await send(await pay())
  node.mine()
  node.fault('wallet/getnowblock', { type: 'empty' })
  node.lag(3)
  node.reset()
  assert.equal(node.requests.length, 0)
  assert.equal((await ask('wallet/getnowblock')).block_header.raw_data.number, 20)
  assert.equal(await trx(BOB.address), 1_000_000)
  assert.throws(() => node.reset({ accounts: { nonsense: { trx: '1' } } }), /not a TRON address/)
  node.reset({ accounts: { [BOB.address]: { trx: '9' } } })
  assert.equal(await trx(BOB.address), 9_000_000)
  assert.equal(await trx(ALICE.address), 0)
})

test('it listens on 127.0.0.1 only', async (context) => {
  const { node } = await setup(context)
  assert.match(node.url, /^http:\/\/127\.0\.0\.1:\d+$/)
  const outside = Object.values(networkInterfaces()).flat().find(({ family, internal }) => family === 'IPv4' && !internal)
  if (!outside) return context.skip('this machine has no other address')
  await assert.rejects(fetch(node.url.replace('127.0.0.1', outside.address), { signal: AbortSignal.timeout(2000) }))
})

test('close() ends open requests, can be called twice, and lets the process end', async () => {
  const program = `
    const { startMockNode } = require(${JSON.stringify(file('../dist/index.js'))})
    startMockNode().then(async (node) => {
      node.fault('wallet/getnowblock', { type: 'timeout_before_accept' })
      const open = fetch(node.url + '/wallet/getnowblock').catch(() => console.log('request ended'))
      while (node.requests.length === 0) await new Promise((resolve) => setTimeout(resolve, 5))
      await Promise.all([node.close(), node.close()])
      await open
    })`
  const child = spawn(process.execPath, ['-e', program], { timeout: 30000 })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  const [code, signal] = await once(child, 'close')
  assert.deepEqual([code, signal, output], [0, null, 'request ended\n'])
})

test('a port in use is an error', async (context) => {
  const { node } = await setup(context)
  await assert.rejects(startMockNode({ port: Number(new URL(node.url).port) }), { code: 'EADDRINUSE' })
})

test('command line: accounts, faults, transfers and mining over HTTP', async (context) => {
  const child = spawn(process.execPath, [file('../dist/cli.js'), '--port', '0', '--now', '1798140000000'])
  context.after(() => child.kill())
  const [line] = await once(child.stdout, 'data')
  const url = /http:\S+/.exec(String(line))[0]
  const control = (action, body) => post(url, `__mock/${action}`, body)

  assert.deepEqual((await control('reset', { accounts: { [ALICE.address]: { trx: '5' } } })).answer, { ok: true })
  const { txid } = (await control('transfer', { token: 'USDT', from: BOB.address, to: ALICE.address, amount: '3' })).answer
  await control('mine', { count: 2, skipSlots: 1 })
  await control('solidify')
  const info = (await post(url, 'walletsolidity/gettransactioninfobyid', { value: txid })).answer
  assert.equal(info.blockTimeStamp, 1798140006000)
  await control('fault', { path: 'wallet/getnowblock', type: 'http_429' })
  assert.equal((await post(url, 'wallet/getnowblock')).status, 429)
  await control('time', { ms: 1798140060000 })
  await control('lag', { blocks: 1 })
  assert.equal((await post(url, 'wallet/getnowblock')).answer.block_header.raw_data.number, 21)
  const requests = await (await fetch(`${url}/__mock/requests`)).json()
  assert.deepEqual(requests.map(({ path, status }) => [path, status]), [['walletsolidity/gettransactioninfobyid', 200], ['wallet/getnowblock', 429], ['wallet/getnowblock', 200]])

  for (const [action, body, status] of [['mine', { count: 'x' }, 400], ['fault', { path: 'nope', type: 'empty' }, 400], ['constructor', {}, 404], ['reset', { accounts: null }, 400]]) {
    assert.equal((await control(action, body)).status, status, action)
  }
  child.kill('SIGTERM')
  const [code] = await once(child, 'close')
  assert.equal(code, 0)
})

test('command line: a wrong option stops with a message', async () => {
  const child = spawn(process.execPath, [file('../dist/cli.js'), '--prot', '1'])
  let output = ''
  child.stderr.on('data', (chunk) => { output += chunk })
  const [code] = await once(child, 'close')
  assert.equal(code, 1)
  assert.match(output, /--prot/)
})

test('paths are as strict as on a real node: // is fine, / at the end is not', async (context) => {
  const { node } = await setup(context)
  const first = await fetch(`${node.url}//wallet/getnowblock`)
  assert.equal(first.status, 200)
  assert.ok((await first.json()).blockID)
  assert.equal((await fetch(`${node.url}/wallet/getnowblock/`)).status, 501)
  assert.equal((await fetch(`${node.url}//`)).status, 501)
})

test('a number in quotes is refused in a JSON body and in a broadcast, and fine in a query', async (context) => {
  const { node, ask, pay, send, transaction } = await setup(context)
  assert.match((await ask('wallet/getblockbynum', { num: '5' })).Error, /Couldn't parse integer/)
  assert.equal((await (await fetch(`${node.url}/wallet/getblockbynum?num=5`)).json()).block_header.raw_data.number, 5)
  const payment = await pay()
  payment.raw_data.expiration = String(payment.raw_data.expiration)
  assert.match((await send(payment)).Error, /Couldn't parse integer/)
  assert.deepEqual(await transaction(payment.txID), {})
})

test('0x in front of IDs, addresses and signatures is fine, as in java-tron', async (context) => {
  const { node, ask, pay, send, info, tronWeb } = await setup(context)
  const payment = await pay()
  payment.signature = payment.signature.map((signature) => `0x${signature.replace(/^0x/, '')}`)
  assert.equal((await send(payment)).result, true)
  node.mine()
  assert.equal((await info(`0x${payment.txID}`)).id, payment.txID)
  assert.ok((await ask('wallet/getaccount', { address: `0x${tronWeb.address.toHex(ALICE.address)}` })).balance)
})

test('typing errors in field names are errors', async (context) => {
  const { node } = await setup(context)
  await assert.rejects(startMockNode({ accounts: { [ALICE.address]: { TRX: '5' } } }), /unknown field TRX/)
  const { status, answer } = await post(node.url, '__mock/mine', { count: 1, skip_slots: 3 })
  assert.equal(status, 400)
  assert.match(answer.Error, /unknown field skip_slots/)
})

test('getsignweight: a signature that is no signature gets the code of real nodes', async (context) => {
  const { ask, pay } = await setup(context)
  const answer = await ask('wallet/getsignweight', { ...(await pay()), signature: ['11'.repeat(64) + '1b'] })
  assert.equal(answer.result.code, 'COMPUTE_ADDRESS_ERROR')
})
