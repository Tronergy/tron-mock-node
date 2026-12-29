# tron-mock-node: test TRON payment code without a testnet

English | [Русский](https://github.com/Tronergy/tron-mock-node/blob/main/README.ru.md)

Your code sends USDT on TRON. What does it do when the broadcast times out, but the node took the transaction? When the transaction is accepted and never mined? When TronGrid answers 429, or the transfer ends with `OUT_OF_ENERGY`?

Nile and Shasta cannot give you these cases when a test needs them, and they need a faucet. This mock TRON node can. It runs on your machine, answers the HTTP calls that USDT and TRX payments need, and works with TronWeb, tronpy and any other HTTP client. No API key, no faucet, no Docker.

The mock charges what mainnet charges in December 2026: a USDT transfer uses 64,285 energy if the recipient holds USDT and 130,285 if it holds none. An account without energy burns 6.4285 or 13.0285 TRX, plus 0.345 TRX when it has no free bandwidth. So your tests also find a wallet with too little TRX and a `fee_limit` that is too low. To compare with the real network, run `npm run test:live` in this repository or `npx tron-usdt-fee RECIPIENT`.

```sh
npm install --save-dev tron-mock-node
```

Node.js 20 or newer (tronweb 6.5.3 itself asks for 22.24 or newer). It works with `import` and `require`, so also with Jest.

## Example: the broadcast times out, but the payment goes through

Save as `pay.test.mjs`, run `npm install --save-dev tronweb tron-mock-node`, then `node --test pay.test.mjs`.

```js
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { providers, TronWeb } from 'tronweb'
import { startMockNode } from 'tron-mock-node'

// Public test phrase from the Hardhat docs. Everybody has these keys: never send real money to them.
const PHRASE = 'test test test test test test test test test test test junk'
const shop = TronWeb.fromMnemonic(PHRASE, "m/44'/195'/0'/0/0")
const customer = TronWeb.fromMnemonic(PHRASE, "m/44'/195'/0'/0/1")
const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'

// The code under test. It builds and signs once, and after an error it asks for that same ID.
async function sendUsdt(tronWeb, to, units) {
  const parameters = [{ type: 'address', value: to }, { type: 'uint256', value: units }]
  const { transaction } = await tronWeb.transactionBuilder.triggerSmartContract(USDT, 'transfer(address,uint256)', { feeLimit: 30_000_000 }, parameters)
  const signed = await tronWeb.trx.sign(transaction)
  try {
    await tronWeb.trx.sendRawTransaction(signed)
  } catch {
    // Unknown result. Do not build a second payment.
  }
  return signed.txID
}

test('a timeout after the node accepted does not pay twice', async (t) => {
  const node = await startMockNode({
    accounts: { [shop.address]: { trx: '100', usdt: '50' }, [customer.address]: { usdt: '1' } },
  })
  t.after(() => node.close())
  const provider = new providers.HttpProvider(node.url, 500) // 500 ms timeout
  const tronWeb = new TronWeb({ fullHost: provider, privateKey: shop.privateKey.slice(2) })

  node.fault('wallet/broadcasttransaction', { type: 'timeout_after_accept' })
  const txid = await sendUsdt(tronWeb, customer.address, 2_000_000)

  assert.deepEqual(await tronWeb.trx.getUnconfirmedTransactionInfo(txid), {}) // not in a block yet
  node.mine()
  const info = await tronWeb.trx.getUnconfirmedTransactionInfo(txid)
  assert.equal(info.receipt.result, 'SUCCESS')

  assert.deepEqual(await tronWeb.trx.getTransactionInfo(txid), {}) // in a block, but not final
  node.solidify()
  assert.equal((await tronWeb.trx.getTransactionInfo(txid)).id, txid)

  const broadcasts = node.requests.filter(({ path }) => path === 'wallet/broadcasttransaction')
  assert.equal(broadcasts.length, 1)
})
```

The mock uses the mainnet address of USDT, so the code under test needs no change except the node URL.

More examples: [what a USDT transfer will cost, with tests for energy, bandwidth and a wallet without enough TRX](https://github.com/Tronergy/tron-mock-node/tree/main/examples/estimate-fee).

## Python, PHP, Go and other languages

Start the server, and control it with POST requests:

```sh
npx tron-mock-node --port 9090
```

```python
import json, urllib.request
from tronpy import Tron
from tronpy.providers import HTTPProvider

NODE = "http://127.0.0.1:9090"
USDT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"
SHOP, CUSTOMER = "TWer2Ygk5TEheHp3TPuYeqxmB6SsGZmaL6", "TPjjvMwjPoDC32V2dGDYTkLH4E5LAtBZ6C"

def mock(action, **body):
    request = urllib.request.Request(f"{NODE}/__mock/{action}", json.dumps(body).encode(), method="POST")
    return json.load(urllib.request.urlopen(request))

mock("reset", accounts={SHOP: {"trx": "10"}})
deposit = mock("transfer", token="USDT", **{"from": CUSTOMER}, to=SHOP, amount="25.5")
mock("mine")

client = Tron(HTTPProvider(NODE))
print(client.get_transaction_info(deposit["txid"])["receipt"]["result"])  # SUCCESS
print(client.get_contract(USDT).functions.balanceOf(SHOP))                # 25500000
```

| Call | JSON body |
| --- | --- |
| `POST /__mock/mine` | `{"count": 1, "skipSlots": 0}` |
| `POST /__mock/solidify` | `{"blockNumber": 21}`, or `{}` for the newest block |
| `POST /__mock/time` | `{"ms": 1800000000000}` |
| `POST /__mock/transfer` | `{"token": "USDT", "from": "T...", "to": "T...", "amount": "5", "result": "REVERT"}` |
| `POST /__mock/fault` | `{"path": "wallet/broadcasttransaction", "type": "http_429", "times": 2}` |
| `POST /__mock/lag` | `{"blocks": 3}` |
| `POST /__mock/reset` | `{}`, or new `accounts` and `now`. They stay for the next reset |
| `GET /__mock/requests` | |

`npx tron-mock-node --help` lists the options.

**tronpy and time:** tronpy takes the time of a new transaction from your computer, and the clock of the mock stands still. So call `reset` before each test, and leave `now` and `time` alone when tronpy builds the transaction.

## Library

`startMockNode({ port, host, now, accounts, txIdCache })` gives you a node. All options can be left out. An account is `{ trx: '12.5', usdt: '3', energy: 65000, bandwidth: 0 }`. An address that has only `usdt` is not activated, as on the real chain.

| Call | What it does |
| --- | --- |
| `node.url` | TronWeb `fullHost`, or the endpoint of a tronpy `HTTPProvider` |
| `node.mine(count, { skipSlots })` | Adds blocks, 3 seconds apart. Nothing is mined by itself. `skipSlots` leaves slots empty before the first new block |
| `node.solidify(blockNumber)` | Makes blocks final for `/walletsolidity`. Without a number: all of them |
| `node.setTime(ms)` | Moves the clock forward. The next block is not earlier |
| `node.addTransfer({ token, from, to, amount, result })` | A transfer by somebody else, for the next block, for example a deposit. `result` is `SUCCESS`, `REVERT` or `OUT_OF_ENERGY`. A sender without enough money gets it from the mock |
| `node.fault(path, { type, times })` | The next requests to this path fail |
| `node.lag(blocks)` | The node answers as if it had missed the newest blocks. `lag(0)` ends it |
| `node.requests` | Every request: method, path, body, status, fault |
| `node.reset({ accounts, now })` | New chain. Without options: same accounts. No faults, no requests |
| `await node.close()` | Stops the server and ends open requests |

### Faults

| Type | What the client sees | What happens to the transaction |
| --- | --- | --- |
| `timeout_after_accept` | No answer | Accepted. The next block has it |
| `timeout_before_accept` | No answer | Nothing |
| `drop_after_accept` | Success | Never in a block. Gone after its expiration |
| `duplicate` | `DUP_TRANSACTION_ERROR` | Accepted, as when a proxy sent the request twice |
| `server_busy` | `SERVER_BUSY` | Nothing |
| `http_429` | HTTP 429 with the text of TronGrid | Nothing |
| `http_503` | HTTP 503 with a text of our own | Nothing |
| `empty` | `{}`, as for an unknown transaction | Nothing |

`http_429`, `http_503`, `empty` and `timeout_before_accept` work on every path. The others are for `wallet/broadcasttransaction`. With a timeout fault the request stays open until your client gives up, so give your client a short timeout.

Some cases need no fault. Set a low `feeLimit` for `OUT_OF_ENERGY`, send more USDT than the sender has for `REVERT`, or mine 20 blocks between building and sending for `TRANSACTION_EXPIRATION_ERROR` (25 with tronpy, see above).

## Three things real nodes do that surprise people

The mock does them too. They come from the [java-tron 4.8.3 source](https://github.com/tronprotocol/java-tron/blob/GreatVoyage-v4.8.3/framework/src/main/java/org/tron/core/Wallet.java#L516).

1. **`DUP_TRANSACTION_ERROR` does not mean that the payment went through.** With its ID cache on, a node remembers the ID before it checks the signature and the expiration. Send a refused transaction to the same node again and you get "Transaction already exists." We saw this on the Nile testnet on 24 December 2026 with an expired, an unsigned and an unfunded transaction. The java-tron default is off; `txIdCache: false` gives you that.
2. **`contractRet: "SUCCESS"` from `gettransactionbyid` does not mean that the transaction is in a block.** The node also serves waiting transactions, with the result of a trial run. Only `gettransactioninfobyid` with a `blockNumber` tells you.
3. **A transaction can be in a block that is later than its expiration.** The node compares the expiration with the slot after the parent block. After missed slots the real block time is later. Test it with `skipSlots`.

## What it covers

`/wallet`: `getnowblock`, `getblock`, `getblockbynum`, `getaccount`, `getaccountresource`, `getchainparameters`, `getcontract`, `getsignweight`, `createtransaction`, `triggerconstantcontract`, `estimateenergy`, `triggersmartcontract`, `broadcasttransaction`, `gettransactionbyid`, `gettransactioninfobyid`, `gettransactioninfobyblocknum`.

`/walletsolidity`: `getnowblock`, `getblock`, `getblockbynum`, `getaccount`, `triggerconstantcontract`, `estimateenergy`, `gettransactionbyid`, `gettransactioninfobyid`, `gettransactioninfobyblocknum`.

`estimateenergy` answers what TronGrid and PublicNode answer: this node does not support estimate energy.

Transactions: TRX transfers and USDT `transfer(address,uint256)`. Reads: USDT `balanceOf(address)`.

Everything else gets HTTP 501 with a text that says what is missing. The mock never makes up an answer.

## Limits

- **It runs no contracts.** To test your own contract use [`tronbox/tre`](https://hub.docker.com/r/tronbox/tre), a private chain in Docker, or [`@metamask/java-tron-up`](https://www.npmjs.com/package/@metamask/java-tron-up), which installs a real java-tron for tests.
- USDT energy is the mainnet value of 24 December 2026, checked again on 26 December: 64,285 for a recipient with USDT, 130,285 for one without, 8,624 for a revert. The network can change this. The mock does not. The contract owner pays no part of it.
- Used energy and bandwidth do not come back with time. Use `reset()`.
- For `OUT_OF_ENERGY` the text in `resMessage` and `energy_penalty_total` are approximate, because the mock does not know which instruction ran out.
- Block signatures, and the signatures of `addTransfer`, are zeros. Signatures of your own transactions are checked.
- Each account has one key. No multi-signature, no TRC-10, no staking, no events API (`/v1/...`), no gRPC, no forks.
- `getaccount` has no timestamps of last use, and `getcontract` has no bytecode.
- Error texts differ between java-tron versions. The mock has those of 4.8.3, without the position (`1:12:`) and the Java class name that some nodes put in front. Compare codes, not texts.
- Numbers must be JSON numbers: `"amount": "7"` in quotes is an error, as on real nodes.
- It listens on 127.0.0.1. `--host 0.0.0.0` opens it to your network. There is no password, so do that only for containers.

## How we know that it answers like a real node

[`test/fixtures`](https://github.com/Tronergy/tron-mock-node/tree/main/test/fixtures) has real answers from TronGrid and PublicNode, each with URL and time. The tests compare fields, types, error texts, energy and fees. Transaction IDs, block IDs and bandwidth are computed as java-tron does, and checked with real mainnet transactions and blocks. Refused broadcasts are compared with the Nile testnet.

```sh
npm test               # offline
npm run test:python    # needs: pip install tronpy
npm run test:live      # compares again with the live nodes, read-only
```

## Related tools

- [tron-usdt-fee](https://github.com/Tronergy/tron-usdt-fee): what one USDT transfer will cost, for Node.js, Python and Go
- [tron-tx-verdict](https://github.com/Tronergy/tron-tx-verdict): is a sent transaction final, and is it safe to pay again
- [tron-error-explainer](https://github.com/Tronergy/tron-error-explainer): what a TRON error means and what to do next
- [tron-permissions](https://github.com/Tronergy/tron-permissions): read, build and check multisig permissions

## Who makes this

[Tronergy](https://tronergy.io?utm_source=github&utm_medium=repository&utm_campaign=tron-mock-node), a service that rents TRON energy. You do not need us for tests: the mock never calls our servers, and its energy is free and made up. On mainnet, energy for one transfer is sold as 65,000 or 131,000. Renting helps only there, when you send USDT often and have no staked TRX. If you send rarely, or your account already has enough energy, it does not. To see what one real transfer costs, use [tron-usdt-fee](https://github.com/Tronergy/tron-usdt-fee).

This is not an official TRON or Tether project. MIT licence.
