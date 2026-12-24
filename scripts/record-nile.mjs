// Sends transactions that must be refused to the Nile TESTNET and records the answers. Never use a mainnet address here.
// The keys come from a published test phrase. No coin moves. Run by hand: node scripts/record-nile.mjs
import { writeFileSync } from 'node:fs'
import { connect, post } from '../test/keys.mjs'
import { refusedTransactions } from '../test/refused.mjs'

const NILE = 'https://nile.trongrid.io'
const pause = () => new Promise((resolve) => setTimeout(resolve, 1300))
const tronWeb = connect(NILE)
const cases = {}
for (const [name, transaction] of Object.entries(await refusedTransactions(tronWeb))) {
  const answers = []
  for (const _ of [1, 2, 3]) {
    await pause()
    const { answer } = await post(NILE, 'wallet/broadcasttransaction', transaction)
    answers.push({ ...answer, text: Buffer.from(answer.message ?? '', 'hex').toString() })
  }
  cases[name] = { transaction, answers }
  console.log(name, answers.map(({ code, text }) => `${code}: ${text}`))
}
writeFileSync(new URL('../test/fixtures/nile-refused.json', import.meta.url), JSON.stringify({ url: `${NILE}/wallet/broadcasttransaction`, recordedAt: new Date().toISOString(), cases }, null, 1) + '\n')
