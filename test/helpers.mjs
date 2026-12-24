import { startMockNode } from '../dist/index.js'
import { ALICE, BOB, connect, post, USDT } from './keys.mjs'

export const START = 1_798_140_000_000

/** A node where Alice has 100 TRX and 50 USDT, and Bob has 1 TRX and 1 USDT. It is closed when the test ends. */
export async function setup(context, options = {}) {
  const node = await startMockNode({ now: START, accounts: { [ALICE.address]: { trx: '100', usdt: '50' }, [BOB.address]: { trx: '1', usdt: '1' } }, ...options })
  context.after(() => node.close())
  const tronWeb = connect(node.url)
  const ask = async (path, body) => (await post(node.url, path, body)).answer
  return {
    node,
    tronWeb,
    ask,
    pay: async (sun = 1_000_000, to = BOB.address) => tronWeb.trx.sign(await tronWeb.transactionBuilder.sendTrx(to, sun, ALICE.address)),
    payUsdt: async (units = 1_000_000, { to = BOB.address, feeLimit = 30_000_000 } = {}) => {
      const { transaction } = await tronWeb.transactionBuilder.triggerSmartContract(USDT, 'transfer(address,uint256)', { feeLimit }, [{ type: 'address', value: to }, { type: 'uint256', value: units }])
      return tronWeb.trx.sign(transaction)
    },
    send: (transaction, options) => post(node.url, 'wallet/broadcasttransaction', transaction, options).then(({ status, answer }) => ({ status, ...answer })),
    info: (value) => ask('wallet/gettransactioninfobyid', { value }),
    transaction: (value) => ask('wallet/gettransactionbyid', { value }),
    trx: async (address) => (await ask('wallet/getaccount', { address, visible: true })).balance ?? 0,
    usdt: async (address) => Number((await ask('wallet/triggerconstantcontract', { owner_address: address, contract_address: USDT, function_selector: 'balanceOf(address)', parameter: tronWeb.address.toHex(address).slice(2).padStart(64, '0'), visible: true })).constant_result[0].replace(/^0+(?=.)/, '0x')),
  }
}

export const refusal = ({ code, message }) => [code, Buffer.from(message, 'hex').toString()]
