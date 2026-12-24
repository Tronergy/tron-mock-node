import { ALICE, BOB, CAROL, signWith } from './keys.mjs'

/** Transactions that every node refuses. Used on the mock, and by scripts/record-nile.mjs on the Nile testnet. */
export async function refusedTransactions(tronWeb) {
  const reference = await tronWeb.trx.getCurrentRefBlockParams()
  const build = (amount, header = {}) => tronWeb.transactionBuilder.sendTrx(CAROL.address, amount, ALICE.address, { blockHeader: { ...reference, ...header } })
  const signed = async (amount, header) => signWith(await build(amount, header), ALICE.key)
  const now = reference.timestamp
  const short = await signed(5)
  const twice = await signed(6)
  return {
    notSigned: await build(1),
    expired: await signed(2, { expiration: now - 60_000, timestamp: now - 120_000 }),
    farExpiration: await signed(3, { expiration: now + 48 * 3_600_000 }),
    wrongReferenceBlock: await signed(4, { ref_block_hash: '0011223344556677' }),
    shortSignature: { ...short, signature: [short.signature[0].slice(0, 100)] },
    twoSignatures: { ...twice, signature: [twice.signature[0], twice.signature[0]] },
    wrongKey: signWith(await build(7), BOB.key),
    tooMuchMoney: await signed(8_000_000_000_000_000),
  }
}

/** Refusals that Wallet.broadcastTransaction makes before it remembers the ID. */
export const NOT_REMEMBERED = ['shortSignature']
