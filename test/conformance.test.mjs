import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'
import { startMockNode } from '../dist/index.js'
import { ACCOUNTS, SAME, SAME_ENERGY, SAME_SHAPE, shapeDifferences } from './conformance-cases.mjs'
import { ALICE, BOB, connect, post, USDT } from './keys.mjs'
import { refusedTransactions } from './refused.mjs'

const load = (name) => JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), 'utf8'))
const recordings = { publicnode: load('publicnode'), trongrid: load('trongrid') }
// java-tron versions differ in the class name before the text: "class org.tron...Exception : text" or "text".
// The position "1:12:" of the parser is left out by the mock.
const plain = (answer) => (typeof answer?.Error === 'string' ? { Error: answer.Error.replace(/^class [\w.$]+ : /, '').replace(/^\d+:\d+: /, '') } : answer)
const pathOf = ({ url }) => new URL(url).pathname.slice(1)

for (const [name, fixtures] of Object.entries(recordings)) {
  describe(`same as ${name}`, () => {
    let node
    before(async () => { node = await startMockNode({ accounts: ACCOUNTS }) })
    after(() => node.close())

    for (const key of [...SAME, 'invalidId', 'invalidAddress'].filter((key) => fixtures[key])) {
      test(`${key}: equal answer`, async (context) => {
        const recorded = fixtures[key]
        // One TronGrid backend is older: other texts for two broken requests, and fewer chain parameters.
        if (name === 'trongrid' && ['invalidJson', 'noRawData', 'chainParameters'].includes(key)) {
          return context.skip('java-tron version of this backend differs, see publicnode')
        }
        const { status, answer } = await post(node.url, pathOf(recorded), recorded.body)
        assert.equal(status, recorded.status)
        assert.deepEqual(plain(answer), plain(recorded.answer))
      })
    }
    for (const [key, rules] of Object.entries(SAME_SHAPE)) {
      test(`${key}: same fields and types`, async () => {
        const recorded = fixtures[key]
        const { status, answer } = await post(node.url, pathOf(recorded), recorded.body)
        assert.equal(status, recorded.status)
        // Older nodes leave contractRet out of a reverted simulation.
        const optional = ['transaction.ret[].contractRet']
        assert.deepEqual(shapeDifferences(answer, recorded.answer, { ...rules, optional }), [])
        if (SAME_ENERGY.includes(key)) {
          assert.equal(answer.energy_used, recorded.answer.energy_used)
          assert.equal(answer.energy_penalty, recorded.answer.energy_penalty)
          assert.deepEqual(answer.result, recorded.answer.result)
          if (key !== 'balanceOf') assert.deepEqual(answer.constant_result, recorded.answer.constant_result)
          assert.deepEqual(answer.logs, recorded.answer.logs)
        }
      })
    }
  })
}

describe('mined transactions against recorded mainnet receipts', () => {
  const real = recordings.publicnode
  const NEW = 'TEwq5r7nU7eDzeTLPUkPsgdPEhv5fGdW44'
  let node
  before(async () => {
    node = await startMockNode({ accounts: { [ALICE.address]: { trx: '1000', usdt: '100' }, [BOB.address]: { trx: '1', usdt: '1' } } })
  })
  after(() => node.close())

  async function mined(build) {
    const tronWeb = connect(node.url)
    const transaction = await tronWeb.trx.sign(await build(tronWeb))
    assert.equal((await tronWeb.trx.sendRawTransaction(transaction)).result, true)
    node.mine()
    return {
      info: (await post(node.url, 'wallet/gettransactioninfobyid', { value: transaction.txID })).answer,
      transaction: (await post(node.url, 'wallet/gettransactionbyid', { value: transaction.txID })).answer,
    }
  }
  const usdt = (to, amount, feeLimit) => async (tronWeb) =>
    (await tronWeb.transactionBuilder.triggerSmartContract(USDT, 'transfer(address,uint256)', { feeLimit }, [{ type: 'address', value: to }, { type: 'uint256', value: amount }])).transaction

  function compare(mock, name, optional = []) {
    assert.deepEqual(shapeDifferences(mock.info, real[`${name}.info`].answer, { optional }), [])
    assert.deepEqual(shapeDifferences(mock.transaction, real[`${name}.transaction`].answer, { optional: ['raw_data.data', 'raw_data.contract[].Permission_id'] }), [])
    assert.deepEqual(mock.transaction.ret, real[`${name}.transaction`].answer.ret)
    assert.equal(mock.info.receipt.result, real[`${name}.info`].answer.receipt.result)
    assert.equal(mock.info.result, real[`${name}.info`].answer.result)
  }
  // Which of these appear depends on the energy and bandwidth of the sender, not on the node.
  const payment = ['fee', 'receipt.net_usage', 'receipt.net_fee']

  test('TRX transfer with free bandwidth', async () => {
    const result = await mined((tronWeb) => tronWeb.transactionBuilder.sendTrx(BOB.address, 1_000_000, ALICE.address))
    compare(result, 'trxFreeBandwidth')
  })
  test('TRX transfer that activates an account costs 1.1 TRX', async () => {
    const result = await mined((tronWeb) => tronWeb.transactionBuilder.sendTrx(NEW, 1_000_000, ALICE.address))
    compare(result, 'trxNewAccount')
    assert.equal(result.info.fee, real['trxNewAccount.info'].answer.fee)
    assert.equal(result.info.receipt.net_fee, real['trxNewAccount.info'].answer.receipt.net_fee)
  })
  test('USDT transfer to a holder', async () => {
    const result = await mined(usdt(BOB.address, 1_000_000, 30_000_000))
    compare(result, 'usdtSuccess', payment)
    const expected = real['usdtSuccess.info'].answer
    assert.equal(result.info.receipt.energy_usage_total, expected.receipt.energy_usage_total)
    assert.equal(result.info.receipt.energy_penalty_total, expected.receipt.energy_penalty_total)
    assert.equal(result.info.receipt.energy_fee, expected.receipt.energy_fee)
    assert.equal(result.info.log[0].address, expected.log[0].address)
    assert.equal(result.info.log[0].topics[0], expected.log[0].topics[0])
    assert.deepEqual(result.info.contractResult, expected.contractResult)
  })
  test('USDT transfer to an address without USDT', async () => {
    const result = await mined(usdt(NEW, 1_000_000, 30_000_000))
    compare(result, 'usdtNewHolder', payment)
    assert.equal(result.info.receipt.energy_usage_total, real['usdtNewHolder.info'].answer.receipt.energy_usage_total)
  })
  test('USDT transfer of more than the sender has', async () => {
    const result = await mined(usdt(BOB.address, 900_000_000, 30_000_000))
    compare(result, 'usdtRevert', payment)
    assert.equal(result.info.receipt.energy_usage_total, real['usdtRevert.info'].answer.receipt.energy_usage_total)
    assert.equal(result.info.resMessage, real['usdtRevert.info'].answer.resMessage)
  })
  test('USDT transfer with a fee limit that is too low burns the whole limit', async () => {
    const result = await mined(usdt(BOB.address, 1_000_000, 5_731_800))
    compare(result, 'usdtOutOfEnergy', payment)
    assert.equal(result.info.receipt.energy_usage_total, real['usdtOutOfEnergy.info'].answer.receipt.energy_usage_total)
    assert.equal(result.info.receipt.energy_fee, real['usdtOutOfEnergy.info'].answer.receipt.energy_fee)
  })
  test('list of a block', async () => {
    const { answer } = await post(node.url, 'wallet/gettransactioninfobyblocknum', { num: 21 })
    assert.deepEqual(shapeDifferences(answer[0], real['trxFreeBandwidth.info'].answer), [])
  })
  test('full block', async () => {
    const { answer } = await post(node.url, 'wallet/getblockbynum', { num: 23 })
    const recorded = { ...real.nowBlock.answer, transactions: [real['usdtSuccess.transaction'].answer] }
    assert.deepEqual(shapeDifferences(answer, recorded), [])
  })
  test('block without transactions has no transactions field and a zero root', async () => {
    const empty = recordings.trongrid.emptyBlock.answer
    const { answer } = await post(node.url, 'wallet/getblockbynum', { num: 5 })
    assert.equal(answer.block_header.raw_data.txTrieRoot, empty.block_header.raw_data.txTrieRoot)
    assert.equal('transactions' in answer, 'transactions' in empty)
  })
})

test('refused broadcasts: same code and text as the Nile testnet', async () => {
  const node = await startMockNode({ accounts: { [ALICE.address]: { trx: '37' }, [BOB.address]: { trx: '0' } } })
  const { cases } = load('nile-refused')
  for (const [name, transaction] of Object.entries(await refusedTransactions(connect(node.url)))) {
    const { answer } = await post(node.url, 'wallet/broadcasttransaction', transaction)
    const recorded = cases[name].answers[0]
    assert.equal(answer.code, recorded.code, name)
    assert.deepEqual(Object.keys(answer).sort(), ['code', 'message', 'txid'], name)
    const text = Buffer.from(answer.message, 'hex').toString().replace(transaction.txID, cases[name].transaction.txID)
    // Nile runs a newer java-tron with another text here. The mock has the text of release 4.8.3.
    if (name === 'twoSignatures') assert.match(text, /Signature count is 2 more than key counts of permission : 1/)
    else assert.equal(text, recorded.text, name)
  }
  await node.close()
})
