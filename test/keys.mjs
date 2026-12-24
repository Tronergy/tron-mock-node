import { TronWeb, utils } from 'tronweb'

// PUBLIC TEST KEYS. This phrase is printed in the documentation of Hardhat and Foundry. Everybody has it.
// Never send real money to these addresses.
export const TEST_PHRASE = 'test test test test test test test test test test test junk'
const wallet = (index) => TronWeb.fromMnemonic(TEST_PHRASE, `m/44'/195'/0'/0/${index}`)
export const ALICE = { address: wallet(0).address, key: wallet(0).privateKey.slice(2) }
export const BOB = { address: wallet(1).address, key: wallet(1).privateKey.slice(2) }
export const CAROL = { address: wallet(2).address, key: wallet(2).privateKey.slice(2) }
export const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'

const bytes = utils.code.hexStr2byteArray
export const signWith = (transaction, key) => ({ ...transaction, signature: [utils.crypto.ECKeySign(bytes(transaction.txID), bytes(key))] })
export const connect = (url, key = ALICE.key) => new TronWeb({ fullHost: url, privateKey: key })

export async function post(url, path, body = {}, options = {}) {
  const response = await fetch(`${url}/${path}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), ...options })
  return { status: response.status, answer: await response.json() }
}
