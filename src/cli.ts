#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { startMockNode, type MockNodeOptions } from './index'

const HELP = `tron-mock-node: a mock TRON node for tests. It has no real money and no real blocks.

Usage: tron-mock-node [--port 9090] [--host 127.0.0.1] [--now MS] [--accounts FILE.json] [--no-txid-cache]

  --accounts   JSON file: { "T...": { "trx": "100", "usdt": "50", "energy": 65000, "bandwidth": 0 } }
  --now        Time of the newest block in milliseconds
  --host       0.0.0.0 makes the mock reachable from other machines, for example from containers

Control it with POST and a JSON body:
  /__mock/mine      {"count": 1, "skipSlots": 0}
  /__mock/solidify  {"blockNumber": 21}
  /__mock/time      {"ms": 1800000000000}
  /__mock/transfer  {"token": "USDT", "from": "T...", "to": "T...", "amount": "5", "result": "SUCCESS"}
  /__mock/fault     {"path": "wallet/broadcasttransaction", "type": "timeout_after_accept", "times": 1}
  /__mock/lag       {"blocks": 3}
  /__mock/reset     {"accounts": {...}, "now": 1800000000000}
  GET /__mock/requests lists the requests so far.
`

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      port: { type: 'string', default: '9090' },
      host: { type: 'string' },
      now: { type: 'string' },
      accounts: { type: 'string' },
      'no-txid-cache': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  const options: MockNodeOptions = { port: Number(values.port), txIdCache: !values['no-txid-cache'] }
  if (values.host) options.host = values.host
  if (values.now) options.now = Number(values.now)
  if (values.accounts) options.accounts = JSON.parse(readFileSync(values.accounts, 'utf8')) as NonNullable<MockNodeOptions['accounts']>
  const node = await startMockNode(options)
  console.log(`tron-mock-node listens on ${node.url}`)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void node.close())
}

main().catch((error: Error) => {
  console.error(`tron-mock-node: ${error.message}`)
  process.exitCode = 1
})
