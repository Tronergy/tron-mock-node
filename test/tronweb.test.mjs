import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setup } from './helpers.mjs'
import { ALICE, BOB, USDT } from './keys.mjs'

test('tronweb: build, sign, broadcast, mine, solidify and read a USDT payment', async (context) => {
  const { node, tronWeb } = await setup(context)
  const contract = await tronWeb.contract().at(USDT)
  assert.equal(await contract.balanceOf(BOB.address).call(), 1_000_000n)

  const txid = await contract.transfer(BOB.address, 2_500_000).send({ feeLimit: 30_000_000 })
  assert.deepEqual(await tronWeb.trx.getUnconfirmedTransactionInfo(txid), {})
  node.mine()
  const info = await tronWeb.trx.getUnconfirmedTransactionInfo(txid)
  assert.equal(info.receipt.result, 'SUCCESS')
  assert.deepEqual(await tronWeb.trx.getTransactionInfo(txid), {})
  node.solidify()
  assert.equal((await tronWeb.trx.getTransactionInfo(txid)).id, txid)
  assert.equal((await tronWeb.trx.getConfirmedTransaction(txid)).ret[0].contractRet, 'SUCCESS')
  assert.equal(await contract.balanceOf(BOB.address).call(), 3_500_000n)
})

test('tronweb: TRX payment, balances and node reads', async (context) => {
  const { node, tronWeb } = await setup(context)
  const result = await tronWeb.trx.sendTransaction(BOB.address, 4_000_000)
  assert.equal(result.result, true)
  assert.equal(await tronWeb.trx.getBalance(BOB.address), 1_000_000)
  node.mine()
  node.solidify()
  assert.equal(await tronWeb.trx.getBalance(BOB.address), 5_000_000)
  assert.equal((await tronWeb.trx.getAccountResources(ALICE.address)).freeNetLimit, 600)
  assert.equal((await tronWeb.trx.getBlock(21)).transactions.length, 1)
  assert.equal((await tronWeb.trx.getChainParameters()).find(({ key }) => key === 'getEnergyFee').value, 100)
  assert.equal(await tronWeb.isConnected().then(({ fullNode, solidityNode }) => fullNode && solidityNode), true)
})

test('tronweb: a transaction built by the node has the id that tronweb computes', async (context) => {
  const { ask, tronWeb, send } = await setup(context)
  const transfer = { owner_address: ALICE.address, to_address: BOB.address, amount: 5, visible: true }
  const [first, second] = [await ask('wallet/createtransaction', transfer), await ask('wallet/createtransaction', transfer)]
  assert.notEqual(first.txID, second.txID)
  assert.equal(tronWeb.utils.transaction.txCheck(first), true)
  const signed = await tronWeb.trx.sign(first)
  assert.equal((await send(signed)).result, true)
})

test('tronweb: simulation gives the energy of the transfer', async (context) => {
  const { tronWeb } = await setup(context)
  const simulate = (to, amount) => tronWeb.transactionBuilder.triggerConstantContract(USDT, 'transfer(address,uint256)', {}, [{ type: 'address', value: to }, { type: 'uint256', value: amount }])
  assert.equal((await simulate(BOB.address, 1)).energy_used, 64_285)
  assert.equal((await simulate('TEwq5r7nU7eDzeTLPUkPsgdPEhv5fGdW44', 1)).energy_used, 130_285)
})
