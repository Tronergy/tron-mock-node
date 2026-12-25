// Each estimate is compared with something that does not come from the estimate: a receipt of TRON mainnet,
// or the TRX that is gone from the wallet after the same transfer ran on the mock node.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TronWeb } from 'tronweb'
import { startMockNode } from 'tron-mock-node'
import { bandwidthOf, estimateUsdtFee, feeOf } from './estimate-fee.mjs'

// Public test phrase from the Hardhat docs. Everybody has these keys: never send real money to them.
const PHRASE = 'test test test test test test test test test test test junk'
const [shop, customer] = [0, 1].map((index) => TronWeb.fromMnemonic(PHRASE, `m/44'/195'/0'/0/${index}`))
const NEW_CUSTOMER = 'TEwq5r7nU7eDzeTLPUkPsgdPEhv5fGdW44' // holds no USDT
const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const TRX = 1_000_000

async function setup(context, wallet) {
  const node = await startMockNode({ accounts: { [shop.address]: { usdt: '100', ...wallet }, [customer.address]: { usdt: '1' } } })
  context.after(() => node.close())
  const tronWeb = new TronWeb({ fullHost: node.url, privateKey: shop.privateKey.slice(2) })
  const balance = () => tronWeb.trx.getUnconfirmedBalance(shop.address)
  return {
    node,
    tronWeb,
    estimate: (options) => estimateUsdtFee(tronWeb, { from: shop.address, to: customer.address, units: 1_000_000, ...options }),
    /** Really sends it. `spent` is the difference of the two balances. */
    async pay({ to = customer.address, units = 1_000_000, feeLimit = 30 * TRX } = {}) {
      const before = await balance()
      const { transaction } = await tronWeb.transactionBuilder.triggerSmartContract(USDT, 'transfer(address,uint256)', { feeLimit }, [{ type: 'address', value: to }, { type: 'uint256', value: units }])
      const { result, code, txid } = await tronWeb.trx.sendRawTransaction(await tronWeb.trx.sign(transaction))
      node.mine()
      const info = await tronWeb.trx.getUnconfirmedTransactionInfo(txid)
      return { ending: result ? info.receipt.result : code, spent: before - (await balance()), receipt: info.receipt }
    },
  }
}

test('the same fee as on mainnet', () => {
  // From tronscan.org, blocks 89,154,000 to 89,154,015, 24 December 2026. Neither wallet had energy or bandwidth left.
  const receipts = [
    { id: 'c0f43e044134080b2536308e93382c67ae4a19cadc867773e81ee9d401505bf7', energy: 64_285, feeLimit: 6_446_000, energy_fee: 6_428_500, net_fee: 345_000, fee: 6_773_500 },
    { id: '35a3edf924e844a8b59623d17c3f188293ac0970d40f69d9bce2e1c0c2f3dffa', energy: 130_285, feeLimit: 225_000_000, energy_fee: 13_028_500, net_fee: 345_000, fee: 13_373_500 },
  ]
  for (const { id, energy, feeLimit, energy_fee, net_fee, fee } of receipts) {
    const bandwidth = bandwidthOf('00'.repeat(211)) // both have 211 bytes of raw_data
    const estimate = feeOf({ energy, bandwidth, resources: {}, balance: 1000 * TRX, energyPrice: 100, bandwidthPrice: 1000, feeLimit })
    assert.deepEqual([estimate.energySun, estimate.bandwidthSun, estimate.totalSun], [energy_fee, net_fee, fee], id)
    assert.equal(estimate.ending, 'SUCCESS')
  }
})

test('energy: a recipient without USDT costs about twice as much', async (context) => {
  const { estimate, pay } = await setup(context, { trx: '100' })
  const [holder, newHolder] = [await estimate(), await estimate({ to: NEW_CUSTOMER })]
  assert.deepEqual([holder.energy, holder.energySun], [64_285, 6_428_500])
  assert.deepEqual([newHolder.energy, newHolder.energySun], [130_285, 13_028_500])
  assert.equal((await pay()).receipt.energy_fee, holder.energySun)
})

test('energy: TRX is burned only for what the wallet is missing', async (context) => {
  for (const [energy, burned] of [[64_285, 0], [64_284, 100], [50_000, 1_428_500], [0, 6_428_500]]) {
    const { estimate, pay } = await setup(context, { trx: '100', energy })
    const { energySun, totalSun } = await estimate()
    const { ending, spent } = await pay()
    assert.deepEqual([energySun, totalSun, spent, ending], [burned, burned, burned, 'SUCCESS'], `with ${energy} energy`)
  }
})

test('bandwidth: 600 are free each day, and 255 left over do not help the next transfer', async (context) => {
  const { estimate, pay } = await setup(context, { trx: '100', energy: 1_000_000 })
  assert.equal((await estimate()).bandwidthSun, 0)
  const first = await pay()
  assert.deepEqual([first.spent, first.receipt.net_usage], [0, 345])

  assert.equal((await estimate()).bandwidthSun, 345_000)
  const second = await pay()
  assert.deepEqual([second.spent, second.receipt.net_fee], [345_000, 345_000])
})

test('bandwidth: staked bandwidth is used when the free part is too small', async (context) => {
  const { estimate, pay } = await setup(context, { trx: '100', energy: 1_000_000, bandwidth: 345 })
  for (const expected of [0, 0, 345_000]) {
    assert.equal((await estimate()).bandwidthSun, expected)
    assert.equal((await pay()).spent, expected)
  }
  // The free part is used up before the stake is: 200 + 345 can pay for 345, but 200 + 344 cannot.
  const used = { energy: 0, bandwidth: 345, balance: TRX, energyPrice: 100, bandwidthPrice: 1000, feeLimit: TRX }
  assert.equal(feeOf({ ...used, resources: { freeNetLimit: 600, freeNetUsed: 400, NetLimit: 345 } }).bandwidthSun, 0)
  assert.equal(feeOf({ ...used, resources: { freeNetLimit: 600, freeNetUsed: 400, NetLimit: 344 } }).bandwidthSun, 345_000)
})

test('not enough TRX: one sun less than the estimate fails, and the TRX is gone', async (context) => {
  const exact = await setup(context, { trx: '6.4285' })
  assert.equal((await exact.estimate()).ending, 'SUCCESS')
  assert.deepEqual((({ ending, spent }) => ({ ending, spent }))(await exact.pay()), { ending: 'SUCCESS', spent: 6_428_500 })

  const short = await setup(context, { trx: '6.428499' })
  assert.equal((await short.estimate()).ending, 'OUT_OF_ENERGY')
  const { ending, spent } = await short.pay()
  assert.equal(ending, 'OUT_OF_ENERGY')
  assert.ok(spent > 6 * TRX, `a failed transfer cost ${spent} sun`)
})

test('not enough TRX for bandwidth: the node refuses the transfer and it costs nothing', async (context) => {
  const { estimate, pay } = await setup(context, { trx: '0.344999', energy: 1_000_000 })
  await pay() // uses the free bandwidth
  assert.equal((await estimate()).ending, 'BANDWITH_ERROR')
  const { ending, spent } = await pay()
  assert.deepEqual([ending, spent], ['BANDWITH_ERROR', 0])
})

test('a fee limit below the whole energy fails, even when the wallet has the energy', async (context) => {
  const { estimate, pay } = await setup(context, { trx: '100', energy: 1_000_000 })
  for (const [feeLimit, ending] of [[6_428_500, 'SUCCESS'], [6_428_499, 'OUT_OF_ENERGY']]) {
    assert.equal((await estimate({ feeLimit })).ending, ending)
    assert.equal((await pay({ feeLimit })).ending, ending)
  }
})

test('not enough USDT: an error, and not the low energy of the failed call', async (context) => {
  const { estimate, tronWeb } = await setup(context, { trx: '100' })
  await assert.rejects(estimate({ units: 100_000_001 }), /REVERT opcode executed/)
  assert.ok((await estimate({ units: 100_000_000 })).energy > 60_000)
  // The answer that TronWeb turns into this error. Code that reads only energy_used takes it for a cheap transfer.
  const answer = await tronWeb.fullNode.request('wallet/triggerconstantcontract', {
    owner_address: shop.address, contract_address: USDT, function_selector: 'transfer(address,uint256)', visible: true,
    parameter: TronWeb.address.toHex(customer.address).slice(2).padStart(64, '0') + (100_000_001).toString(16).padStart(64, '0'),
  }, 'post')
  assert.deepEqual([answer.result.result, answer.energy_used], [true, 8_624])
})

test('estimateEnergy, the first answer in the issue, does not work on public nodes', async (context) => {
  const { tronWeb } = await setup(context, { trx: '100' })
  await assert.rejects(tronWeb.transactionBuilder.estimateEnergy(USDT, 'transfer(address,uint256)', {}, [{ type: 'address', value: customer.address }, { type: 'uint256', value: 1 }]))
})
