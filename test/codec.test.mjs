import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { TronWeb } from 'tronweb'
import { parseTransaction } from '../dist/api.js'
import { blockId, encodeTransaction, hexToBytes, merkleRoot, recoverAddress, sha256, toBase58, toHexAddress } from '../dist/codec.js'
import { ALICE, BOB, CAROL, USDT } from './keys.mjs'

const load = (name) => JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), 'utf8'))
const real = load('publicnode')
const archive = load('trongrid')
const transactions = Object.entries(real).filter(([name]) => name.endsWith('.transaction')).map(([name, { answer }]) => [name.split('.')[0], answer])

test('real mainnet transactions: same bytes, same id, and the signature gives the sender', () => {
  assert.equal(transactions.length, 6)
  for (const [name, answer] of transactions) {
    const parsed = parseTransaction(answer, false)
    assert.equal(parsed.rawBytes.toString('hex'), answer.raw_data_hex, name)
    assert.equal(parsed.id, answer.txID, name)
    const signer = recoverAddress(hexToBytes(parsed.id), answer.signature[0])
    // An account can let another key sign through a permission. Then the key is not the owner.
    if (answer.raw_data.contract[0].Permission_id) assert.match(signer, /^41[0-9a-f]{40}$/)
    else assert.equal(signer, parsed.raw.contract.owner, name)
  }
})

test('real mainnet receipts: bandwidth is the size of the transaction plus 64', () => {
  for (const [name, answer] of transactions) {
    if (name === 'trxNewAccount') continue // a fixed fee, not by size
    const { receipt } = real[`${name}.info`].answer
    const size = encodeTransaction(hexToBytes(answer.raw_data_hex), answer.signature).length + 64
    assert.equal(size, receipt.net_usage ?? receipt.net_fee / 1000, name)
  }
})

test('real blocks: block id and txTrieRoot', () => {
  for (const { answer } of [real.nowBlockHeader, archive.nowBlockHeader, archive.emptyBlock, archive.smallBlock]) {
    const { timestamp, txTrieRoot, parentHash, number, witness_address: witnessAddress, version = 0 } = answer.block_header.raw_data
    assert.equal(blockId({ timestamp, txTrieRoot, parentHash, number, witnessAddress, version }), answer.blockID)
  }
  const { transactions: list, block_header: header } = archive.smallBlock.answer
  assert.ok(list.length > 2)
  const encoded = list.map(({ raw_data_hex, signature, ret }) => encodeTransaction(hexToBytes(raw_data_hex), signature, ret?.[0].contractRet))
  assert.equal(merkleRoot(encoded), header.raw_data.txTrieRoot)
})

test('addresses agree with tronweb', () => {
  for (const address of [ALICE.address, BOB.address, CAROL.address, USDT]) {
    const hex = TronWeb.address.toHex(address)
    assert.equal(toHexAddress(address), hex.toLowerCase())
    assert.equal(toBase58(hex), address)
  }
  for (const wrong of ['', 'T', USDT.slice(0, -1) + 'u', '0x' + 'a6'.repeat(20), '42' + 'a6'.repeat(20), 5, null]) assert.equal(toHexAddress(wrong), undefined)
})

test('a broken signature gives no address', () => {
  assert.equal(recoverAddress(sha256(Buffer.from('x')), '00'.repeat(65)), undefined)
})
