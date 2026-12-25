# How much TRX will this USDT transfer cost?

Developers asked this in [TronWeb issue 360](https://github.com/tronprotocol/tronweb/issues/360). The first answer there, `estimateEnergy`, is switched off on TronGrid and PublicNode. `estimate-fee.mjs` uses calls that they have, and tells you how the transfer will end:

```js
import { TronWeb } from 'tronweb'
import { estimateUsdtFee } from './estimate-fee.mjs'

const tronWeb = new TronWeb({ fullHost: 'https://api.trongrid.io' })
console.log(await estimateUsdtFee(tronWeb, { from: 'T...', to: 'T...', units: 1_000_000 }))
```

```text
{
  energy: 64285, missingEnergy: 64285, bandwidth: 345,
  energySun: 6428500, bandwidthSun: 0, totalSun: 6428500, ending: 'SUCCESS'
}
```

`ending` is `SUCCESS`, `OUT_OF_ENERGY` (it fails and can still cost TRX) or `BANDWITH_ERROR` (the node refuses it, no cost). Without enough USDT the function throws.

## Run the tests

They need no testnet and no TRX. In an empty folder with the two files:

```sh
npm install tronweb tron-mock-node
node --test estimate-fee.test.mjs
```

| Question | What the test compares with the estimate |
| --- | --- |
| Is the total right? | The receipts of two mainnet transfers |
| Energy: what if the wallet has some? | The TRX that is gone from the wallet after the transfer |
| Bandwidth: when is it free? | The same, for two and three transfers in a row |
| What if one sun is missing? | The transfer ends with `OUT_OF_ENERGY` |
| What if the fee limit is too low? | It fails too, even when the wallet has the energy |

To test your own code, replace the import in `estimate-fee.test.mjs` with your function.

## Limits

For wallets with one key and transfers without a memo. TRON charges 1 TRX more for each of these. The energy of 64,285 is the value of 24 December 2026, and the mock node does not follow later changes. The estimate itself reads the live values from your node.
