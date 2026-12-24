import assert from 'node:assert/strict'
import { test } from 'node:test'
import { refusal, setup, START } from './helpers.mjs'
import { ALICE, BOB, CAROL, signWith, USDT } from './keys.mjs'

test('a refused transaction is a duplicate the next time: the ID is remembered before the other checks', async (context) => {
  const { node, pay, send } = await setup(context)
  const payment = await pay()
  node.mine(20)
  assert.equal(refusal(await send(payment))[0], 'TRANSACTION_EXPIRATION_ERROR')
  assert.deepEqual(refusal(await send(payment)), ['DUP_TRANSACTION_ERROR', 'Transaction already exists.'])
  const unsigned = { ...(await pay(2_000_000)), signature: [] }
  assert.equal(refusal(await send(unsigned))[0], 'SIGERROR')
  assert.equal(refusal(await send(unsigned))[0], 'DUP_TRANSACTION_ERROR')
})

test('txIdCache false: the refusal stays the same, and only an accepted transaction is a duplicate', async (context) => {
  const { node, pay, send } = await setup(context, { txIdCache: false })
  const [expired, good] = [await pay(), await pay(2_000_000)]
  assert.equal((await send(good)).result, true)
  assert.deepEqual(refusal(await send(good)), ['DUP_TRANSACTION_ERROR', 'Dup transaction.'])
  node.mine()
  assert.deepEqual(refusal(await send(good)), ['DUP_TRANSACTION_ERROR', 'Dup transaction.'])
  node.mine(19)
  for (const _ of [1, 2]) assert.equal(refusal(await send(expired))[0], 'TRANSACTION_EXPIRATION_ERROR')
})

test('expiration at broadcast: the next slot is still good, one slot later is not', async (context) => {
  const { node, pay, send } = await setup(context)
  const [first, second] = [await pay(1), await pay(2)]
  node.mine(19)
  assert.equal((await send(first)).result, true)
  node.mine()
  assert.equal(refusal(await send(second))[0], 'TRANSACTION_EXPIRATION_ERROR')
})

test('skipSlots: a block can be later than the expiration of a transaction in it', async (context) => {
  const { node, pay, send, info } = await setup(context)
  const payment = await pay()
  node.mine(19)
  await send(payment)
  node.mine(1, { skipSlots: 2 })
  const { blockTimeStamp, receipt } = await info(payment.txID)
  assert.ok(blockTimeStamp > payment.raw_data.expiration)
  assert.equal(blockTimeStamp, START + 22 * 3000)
  assert.equal(receipt.net_usage > 0, true)
})

test('a lagging node accepts a transaction that is too old for the network: success, and never in a block', async (context) => {
  const { node, pay, send, info, transaction } = await setup(context)
  const payment = await pay()
  node.mine(20)
  node.lag(5)
  assert.equal((await send(payment)).result, true)
  assert.equal((await transaction(payment.txID)).txID, payment.txID)
  node.mine()
  node.lag(0)
  assert.deepEqual(await info(payment.txID), {})
  assert.deepEqual(await transaction(payment.txID), {})
})

test('solidify: /walletsolidity sees a transaction only when its block is final', async (context) => {
  const { node, ask, pay, send, trx } = await setup(context)
  const payment = await pay()
  await send(payment)
  assert.equal(await trx(BOB.address), 2_000_000, 'java-tron shows the balance with waiting transactions')
  const solid = () => ask('walletsolidity/gettransactioninfobyid', { value: payment.txID })
  const solidBalance = async () => (await ask('walletsolidity/getaccount', { address: BOB.address, visible: true })).balance
  assert.deepEqual(await solid(), {})
  node.mine(3)
  assert.deepEqual(await solid(), {})
  node.solidify(20)
  assert.deepEqual(await solid(), {})
  assert.equal(await solidBalance(), 1_000_000)
  node.solidify(21)
  assert.equal((await solid()).id, payment.txID)
  assert.equal(await solidBalance(), 2_000_000)
  assert.equal((await ask('walletsolidity/getnowblock')).block_header.raw_data.number, 21)
  node.solidify()
  assert.equal((await ask('walletsolidity/getnowblock')).block_header.raw_data.number, 23)
  assert.throws(() => node.solidify(22), /from 23/)
  assert.throws(() => node.solidify(24), RangeError)
})

test('gettransactionbyid shows contractRet SUCCESS before the transaction is in a block', async (context) => {
  const { node, payUsdt, send, info, transaction } = await setup(context)
  const payment = await payUsdt()
  await send(payment)
  assert.deepEqual((await transaction(payment.txID)).ret, [{ contractRet: 'SUCCESS' }])
  assert.deepEqual(await info(payment.txID), {})
  node.mine()
  assert.equal((await info(payment.txID)).receipt.result, 'SUCCESS')
})

test('lag: the node answers from older blocks, with older balances', async (context) => {
  const { node, ask, tronWeb, trx, send } = await setup(context)
  const { txid } = node.addTransfer({ token: 'TRX', from: CAROL.address, to: BOB.address, amount: '5' })
  node.mine()
  node.solidify()
  node.lag(1)
  const number = async (path) => (await ask(path)).block_header.raw_data.number
  assert.equal(await number('wallet/getnowblock'), 20)
  assert.equal(await number('walletsolidity/getnowblock'), 20)
  assert.deepEqual(await ask('wallet/getblockbynum', { num: 21 }), {})
  assert.deepEqual(await ask('wallet/gettransactioninfobyblocknum', { num: 21 }), [])
  assert.deepEqual(await ask('wallet/gettransactioninfobyid', { value: txid }), {})
  assert.equal((await ask('walletsolidity/getaccount', { address: BOB.address, visible: true })).balance, 1_000_000)

  node.lag(0)
  const built = await tronWeb.trx.sign(await tronWeb.transactionBuilder.sendTrx(BOB.address, 1, ALICE.address))
  node.lag(1)
  assert.equal(refusal(await send(built))[0], 'TAPOS_ERROR', 'a lagging node does not know the reference block')
  node.lag(0)
  assert.equal(await trx(BOB.address), 6_000_000)
  assert.throws(() => node.lag(22), RangeError)
})

test('energy: own energy first, then burned TRX, then OUT_OF_ENERGY for an empty wallet', async (context) => {
  const accounts = { [ALICE.address]: { trx: '3', usdt: '50', energy: 64_285 + 60_000 }, [BOB.address]: { usdt: '1' } }
  const { node, ask, payUsdt, send, info, usdt, trx } = await setup(context, { accounts })
  const pay = async (units) => {
    const payment = await payUsdt(units)
    assert.equal((await send(payment)).result, true)
    node.mine()
    return (await info(payment.txID))
  }
  const own = await pay(1)
  assert.deepEqual(own.receipt, { energy_usage: 64_285, energy_usage_total: 64_285, net_usage: own.receipt.net_usage, result: 'SUCCESS', energy_penalty_total: 49_635 })
  assert.equal('fee' in own, false)
  const mixed = await pay(2)
  assert.equal(mixed.receipt.energy_usage, 60_000)
  assert.equal(mixed.receipt.energy_fee, 428_500)
  assert.equal(mixed.fee, mixed.receipt.energy_fee + (mixed.receipt.net_fee ?? 0))
  const empty = await pay(3)
  assert.equal(empty.receipt.result, 'OUT_OF_ENERGY')
  assert.equal(empty.log, undefined)
  assert.equal(await usdt(ALICE.address), 50_000_000 - 3)
  assert.ok((await trx(ALICE.address)) < 100, 'the failed transfer burned what was left')
  const resources = await ask('wallet/getaccountresource', { address: ALICE.address, visible: true })
  assert.equal(resources.EnergyUsed, resources.EnergyLimit)
})

test('bandwidth: 600 free bytes, then TRX, then BANDWITH_ERROR', async (context) => {
  const { node, pay, send, info } = await setup(context, { accounts: { [ALICE.address]: { trx: '0.3' }, [BOB.address]: { trx: '1' } } })
  const receipts = []
  for (const sun of [1, 2, 3]) {
    const payment = await pay(sun)
    assert.equal((await send(payment)).result, true)
    node.mine()
    receipts.push((await info(payment.txID)).receipt)
  }
  const size = receipts[0].net_usage
  assert.deepEqual(receipts, [{ net_usage: size }, { net_usage: size }, { net_fee: size * 1000 }])
  assert.deepEqual(refusal(await send(await pay(4))), ['BANDWITH_ERROR', 'Account resource insufficient error.'])
})

test('a memo costs 1 TRX', async (context) => {
  const { node, tronWeb, send, info } = await setup(context)
  const plain = await tronWeb.transactionBuilder.sendTrx(BOB.address, 1, ALICE.address)
  const payment = await tronWeb.trx.sign(await tronWeb.transactionBuilder.addUpdateData(plain, 'order 5', 'utf8'))
  await send(payment)
  node.mine()
  assert.equal((await info(payment.txID)).fee, 1_000_000)
})

test('an address that only has USDT is not activated', async (context) => {
  const { ask, tronWeb, send, usdt } = await setup(context, { accounts: { [CAROL.address]: { usdt: '7' } } })
  assert.deepEqual(await ask('wallet/getaccount', { address: CAROL.address, visible: true }), {})
  assert.equal(await usdt(CAROL.address), 7_000_000)
  const { transaction } = await tronWeb.transactionBuilder.triggerSmartContract(USDT, 'transfer(address,uint256)', {}, [{ type: 'address', value: BOB.address }, { type: 'uint256', value: 1 }], CAROL.address)
  assert.deepEqual(refusal(await send(signWith(transaction, CAROL.key))), ['CONTRACT_VALIDATE_ERROR', `Contract validate error : account [${CAROL.address}] does not exist`])
})

test('addTransfer: deposits and failed transfers by other people', async (context) => {
  const { node, info, usdt, trx } = await setup(context)
  const good = node.addTransfer({ token: 'USDT', from: CAROL.address, to: BOB.address, amount: '5.25' })
  const reverted = node.addTransfer({ token: 'USDT', from: CAROL.address, to: BOB.address, amount: '5.25', result: 'REVERT' })
  const noEnergy = node.addTransfer({ token: 'USDT', from: ALICE.address, to: BOB.address, amount: '5', result: 'OUT_OF_ENERGY' })
  const coins = node.addTransfer({ token: 'TRX', from: CAROL.address, to: BOB.address, amount: '2' })
  assert.equal(new Set([good, reverted, noEnergy, coins].map(({ txid }) => txid)).size, 4)
  node.mine()
  assert.equal((await info(good.txid)).receipt.result, 'SUCCESS')
  assert.equal(BigInt('0x' + (await info(good.txid)).log[0].data), 5_250_000n)
  assert.equal((await info(reverted.txid)).receipt.result, 'REVERT')
  assert.equal((await info(noEnergy.txid)).receipt.result, 'OUT_OF_ENERGY')
  assert.equal((await info(coins.txid)).receipt.result, undefined)
  assert.equal(await usdt(BOB.address), 6_250_000)
  assert.equal(await trx(BOB.address), 3_000_000)
  assert.throws(() => node.addTransfer({ token: 'TRX', from: CAROL.address, to: BOB.address, amount: '2', result: 'REVERT' }), /runs no contract/)
  assert.throws(() => node.addTransfer({ token: 'USDT', from: CAROL.address, to: BOB.address, amount: 5 }), /decimal text/)
  assert.throws(() => node.addTransfer({ token: 'USDT', from: 'Tx', to: BOB.address, amount: '5' }), /not a TRON address/)
})

test('the clock moves only when the test moves it', async (context) => {
  const { node, ask } = await setup(context)
  const time = async () => (await ask('wallet/getnowblock')).block_header.raw_data.timestamp
  assert.equal(await time(), START)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(await time(), START)
  node.mine(2)
  assert.equal(await time(), START + 6000)
  node.setTime(START + 60_001)
  assert.equal(await time(), START + 6000, 'no block comes by itself')
  node.mine()
  assert.equal(await time(), START + 63_000)
  assert.throws(() => node.setTime(START), RangeError)
  assert.throws(() => node.mine(0), RangeError)
  assert.throws(() => node.mine(1, { skipSlots: -1 }), RangeError)
})

test('addTransfer: impossible orders are errors, not a surprise on the chain', async (context) => {
  const { node } = await setup(context)
  const order = { token: 'USDT', from: CAROL.address, to: BOB.address }
  assert.throws(() => node.addTransfer({ ...order, amount: '9'.repeat(80) }), /at most 1000000000000 USDT/)
  assert.throws(() => node.addTransfer({ ...order, amount: '1', to: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb' }), /can only be REVERT/)
  assert.throws(() => node.reset({ accounts: { [BOB.address]: { usdt: '9'.repeat(80) } } }), /at most/)
})

test('addTransfer while the node lags more than a minute: the transfer still gets into a block', async (context) => {
  const { node, info } = await setup(context)
  node.mine(10)
  node.lag(30)
  const { txid } = node.addTransfer({ token: 'USDT', from: CAROL.address, to: BOB.address, amount: '5' })
  node.lag(0)
  node.mine()
  assert.equal((await info(txid)).blockNumber, 31)
})

test('a thousand waiting transfers do not slow down addTransfer', async (context) => {
  const { node } = await setup(context)
  const start = performance.now()
  for (let index = 0; index < 1000; index++) node.addTransfer({ token: 'USDT', from: CAROL.address, to: BOB.address, amount: '1' })
  assert.ok(performance.now() - start < 3000)
})

test('too big transactions are refused', async (context) => {
  const { tronWeb, ask, send, transaction } = await setup(context)
  const build = async (to, bytes) => {
    const plain = await tronWeb.transactionBuilder.sendTrx(to, 1, ALICE.address)
    return tronWeb.trx.sign(await tronWeb.transactionBuilder.addUpdateData(plain, 'x'.repeat(bytes), 'utf8'))
  }
  const huge = await build(BOB.address, 512_000)
  const [code, text] = refusal(await send(huge))
  assert.equal(code, 'TOO_BIG_TRANSACTION_ERROR')
  assert.match(text, /^Too big transaction with result, .* maxTxSize 512000$/)
  assert.deepEqual(await transaction(huge.txID), {})
  assert.match(refusal(await send(await build(CAROL.address, 1000)))[1], /^Too big new account transaction, .* maxTxSize 1000$/)
  assert.equal((await send(await build(BOB.address, 1000))).result, true)
  assert.ok(await ask('wallet/getnowblock'))
})
