# Changelog

## Unreleased

- `estimateenergy` answers as TronGrid and PublicNode do, which have it switched off. It was HTTP 501 before.
- New example: estimate the fee of a USDT transfer, with tests.

## 0.1.0 (2026-12-24)

First version.

- A mock TRON node over HTTP for TronWeb, tronpy and any other client, as a Node.js library and as a command line server.
- Blocks, solid blocks and time that move only when the test moves them.
- Eight faults on demand, a lagging node, skipped slots, and transfers that end with SUCCESS, REVERT or OUT_OF_ENERGY.
- Broadcast checks in the order of java-tron 4.8.3.
- Tests against recorded answers of TronGrid, PublicNode and the Nile testnet.
