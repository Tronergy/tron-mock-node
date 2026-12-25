// Records real answers from public nodes into test/fixtures. Read-only, one call per 1.2 seconds.
// Run by hand: node scripts/record.mjs [node name ...]   Only the named recordings are made again when names are given.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { NODES, call } from './nodes.mjs'

const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const HOLDER = 'TNXoiAJ3dct8Fjg4M9fkLFh9S2v9TXc32G'
const OTHER_HOLDER = 'TMuA6YqfCeX8EhbfYEg5y7S4DqzSJireY9'
const UNUSED = 'TEwq5r7nU7eDzeTLPUkPsgdPEhv5fGdW44'
const UNKNOWN_ID = '0'.repeat(63) + '1'
const TX = {
  usdtSuccess: 'c0f43e044134080b2536308e93382c67ae4a19cadc867773e81ee9d401505bf7',
  usdtRevert: 'ccabad50f9c7504de2240a11d76c7986d40340d79c60cf17564d9058471dead8',
  usdtOutOfEnergy: 'ea4bebd21a45ce63209afb49b42d8b2bffb5f36c427e5837dfa4e3c261e47690',
  usdtNewHolder: '35a3edf924e844a8b59623d17c3f188293ac0970d40f69d9bce2e1c0c2f3dffa',
  trxFreeBandwidth: '4f411d4eb6c3ae93155d0f093b7cbf39d2e0214e7add1fffbb7f90fd2064cf76',
  trxNewAccount: '2774d039ce6c3a57bf3b51856b96f9952a9e7792440ce8ee50dc78c30aa149ab',
}
const word = (hexOrNumber) => BigInt(hexOrNumber).toString(16).padStart(64, '0')
const OTHER_HOLDER_WORD = word('0x82dd6b9966724ae2fdc79b416c7588da67ff1b35')
const usdtCall = (function_selector, parameter) => ({ owner_address: HOLDER, contract_address: USDT, function_selector, parameter, visible: true })

const common = [
  ['nowBlockHeader', 'wallet/getblock', { detail: false }],
  ['nowBlock', 'wallet/getnowblock', {}],
  ['solidNowBlock', 'walletsolidity/getnowblock', {}],
  ['futureBlock', 'wallet/getblockbynum', { num: 999999999 }],
  ['unknownTransaction', 'wallet/gettransactionbyid', { value: UNKNOWN_ID }],
  ['unknownInfo', 'wallet/gettransactioninfobyid', { value: UNKNOWN_ID }],
  ['unknownInfoSolid', 'walletsolidity/gettransactioninfobyid', { value: UNKNOWN_ID }],
  ['invalidId', 'wallet/gettransactionbyid', { value: 'zz' }],
  ['account', 'wallet/getaccount', { address: HOLDER, visible: true }],
  ['accountHex', 'wallet/getaccount', { address: '4189cbcb2372e1c2fbc00f24895a406a0c722c89f3' }],
  ['unusedAccount', 'wallet/getaccount', { address: UNUSED, visible: true }],
  ['invalidAddress', 'wallet/getaccount', { address: UNUSED.slice(0, -1) + 'x', visible: true }],
  ['resources', 'wallet/getaccountresource', { address: HOLDER, visible: true }],
  ['unusedResources', 'wallet/getaccountresource', { address: UNUSED, visible: true }],
  ['chainParameters', 'wallet/getchainparameters', {}],
  ['balanceOf', 'wallet/triggerconstantcontract', usdtCall('balanceOf(address)', OTHER_HOLDER_WORD)],
  ['simulateTransfer', 'wallet/triggerconstantcontract', usdtCall('transfer(address,uint256)', OTHER_HOLDER_WORD + word(1))],
  ['simulateZero', 'wallet/triggerconstantcontract', usdtCall('transfer(address,uint256)', OTHER_HOLDER_WORD + word(0))],
  ['simulateNewHolder', 'wallet/triggerconstantcontract', usdtCall('transfer(address,uint256)', word(153) + word(1))],
  ['simulateRevert', 'wallet/triggerconstantcontract', usdtCall('transfer(address,uint256)', word(153) + word(10n ** 17n))],
  ['simulateZeroAddress', 'wallet/triggerconstantcontract', usdtCall('transfer(address,uint256)', word(0) + word(1))],
  ['buildUsdt', 'wallet/triggersmartcontract', { ...usdtCall('transfer(address,uint256)', OTHER_HOLDER_WORD + word(1)), fee_limit: 30000000 }],
  ['buildUsdtHex', 'wallet/triggersmartcontract', { owner_address: '4189cbcb2372e1c2fbc00f24895a406a0c722c89f3', contract_address: '41a614f803b6fd780986a42c78ec9c7f77e6ded13c', function_selector: 'transfer(address,uint256)', parameter: OTHER_HOLDER_WORD + word(1), fee_limit: 30000000 }],
  ['buildUsdtNoOwner', 'wallet/triggersmartcontract', {}],
  ['buildTrx', 'wallet/createtransaction', { owner_address: HOLDER, to_address: OTHER_HOLDER, amount: 1, visible: true }],
  ['signWeight', 'wallet/getsignweight', (fixtures) => fixtures.buildTrx.answer], // not signed, not sent
  ['signWeightHex', 'wallet/getsignweight', (fixtures) => fixtures.buildUsdtHex.answer.transaction],
  ['buildTrxNoOwnerAccount', 'wallet/createtransaction', { owner_address: UNUSED, to_address: HOLDER, amount: 1, visible: true }],
  ['buildTrxToSelf', 'wallet/createtransaction', { owner_address: HOLDER, to_address: HOLDER, amount: 1, visible: true }],
  ['buildTrxZero', 'wallet/createtransaction', { owner_address: HOLDER, to_address: OTHER_HOLDER, amount: 0, visible: true }],
  ['buildTrxTooMuch', 'wallet/createtransaction', { owner_address: HOLDER, to_address: OTHER_HOLDER, amount: 9000000000000000, visible: true }],
  ['buildTrxEmpty', 'wallet/createtransaction', {}],
  ['invalidJson', 'wallet/broadcasttransaction', 'nonsense'],
  ['noRawData', 'wallet/broadcasttransaction', {}],
  ['contract', 'wallet/getcontract', { value: USDT, visible: true }],
  ['noContract', 'wallet/getcontract', { value: UNUSED, visible: true }],
  ['usdtAccount', 'wallet/getaccount', { address: USDT, visible: true }],
  ['base58NotVisible', 'wallet/getaccount', { address: HOLDER }],
  ['hexVisible', 'wallet/getaccount', { address: '4189cbcb2372e1c2fbc00f24895a406a0c722c89f3', visible: true }],
  ['oddId', 'wallet/gettransactionbyid', { value: 'abc' }],
  ['idWith0x', 'wallet/gettransactioninfobyid', { value: '0x' + UNKNOWN_ID }],
  ['blockNumberInQuotes', 'wallet/getblockbynum', { num: '5' }],
  ['blockNumberText', 'wallet/getblockbynum', { num: 'abc' }],
  ['blockNumberNegative', 'wallet/getblockbynum', { num: -1 }],
  ['blockIdText', 'wallet/getblock', { id_or_num: 'abc' }],
  ['blockIdNegative', 'wallet/getblock', { id_or_num: '-1' }],
  ['buildTrxInQuotes', 'wallet/createtransaction', { owner_address: HOLDER, to_address: OTHER_HOLDER, amount: '7', visible: true }],
  ['buildTrxDecimal', 'wallet/createtransaction', { owner_address: HOLDER, to_address: OTHER_HOLDER, amount: 1.5, visible: true }],
  ['buildTrxNegative', 'wallet/createtransaction', { owner_address: HOLDER, to_address: OTHER_HOLDER, amount: -5, visible: true }],
  ['buildTrxShortAddress', 'wallet/createtransaction', { owner_address: '4189cbcb2372e1c2fbc00f24895a406a0c722c89f3', to_address: '4182', amount: 1 }],
  ['buildTrxNotAscii', 'wallet/createtransaction', { owner_address: HOLDER, to_address: 'Тест€', amount: 1, visible: true }],
  ['buildTrxMemoNotAscii', 'wallet/createtransaction', { owner_address: HOLDER, to_address: OTHER_HOLDER, amount: 1, extra_data: 'Привет €', visible: true }],
  ['buildUsdtLimitInQuotes', 'wallet/triggersmartcontract', { ...usdtCall('transfer(address,uint256)', OTHER_HOLDER_WORD + word(1)), fee_limit: '30000000' }],
  ['balanceOfNoAccount', 'wallet/triggerconstantcontract', { ...usdtCall('balanceOf(address)', word(153)), owner_address: UNUSED }],
  ['simulateNoAccount', 'wallet/triggerconstantcontract', { ...usdtCall('transfer(address,uint256)', OTHER_HOLDER_WORD + word(1)), owner_address: UNUSED }],
  ['simulateHuge', 'wallet/triggerconstantcontract', usdtCall('transfer(address,uint256)', OTHER_HOLDER_WORD + 'f'.repeat(64))],
  ['simulateSelf', 'wallet/triggerconstantcontract', usdtCall('transfer(address,uint256)', word('0x89cbcb2372e1c2fbc00f24895a406a0c722c89f3') + word(1))],
  ['estimateEnergy', 'wallet/estimateenergy', usdtCall('transfer(address,uint256)', OTHER_HOLDER_WORD + word(1))],
  ['estimateEnergyHex', 'walletsolidity/estimateenergy', { owner_address: '4189cbcb2372e1c2fbc00f24895a406a0c722c89f3', contract_address: '41a614f803b6fd780986a42c78ec9c7f77e6ded13c', function_selector: 'transfer(address,uint256)', parameter: OTHER_HOLDER_WORD + word(1) }],
  ['estimateEnergyNoOwner', 'wallet/estimateenergy', {}],
  ['simulateZeroNewHolder', 'wallet/triggerconstantcontract', usdtCall('transfer(address,uint256)', word(153) + word(0))],
]
const transactions = Object.entries(TX).flatMap(([name, value]) => [
  [`${name}.transaction`, 'wallet/gettransactionbyid', { value }],
  [`${name}.info`, 'wallet/gettransactioninfobyid', { value }],
])
const extra = {
  // TronGrid without a key answered every gettransactioninfobyblocknum with 429, so only this node has them.
  publicnode: [
    ...transactions,
    ['futureInfos', 'wallet/gettransactioninfobyblocknum', { num: 999999999 }],
    ['infosOfBlock0', 'wallet/gettransactioninfobyblocknum', { num: 0 }],
    ['usdtSuccess.visibleInfo', 'wallet/gettransactioninfobyid', { value: TX.usdtSuccess, visible: true }], ['infosOfBlock', 'wallet/gettransactioninfobyblocknum', { num: 89154000 }],
  ],
  trongrid: [['emptyBlock', 'wallet/getblockbynum', { num: 1 }], ['smallBlock', 'wallet/getblockbynum', { num: 2000000 }], ['genesisBlock', 'wallet/getblockbynum', {}]],
}

// Long lists are cut, and the cut is written down, so that the fixtures stay readable.
function trim(name, answer) {
  if (Array.isArray(answer) && answer.length > 3) return [answer.slice(0, 3), `first 3 of ${answer.length} entries`]
  if (answer?.transactions?.length > 2 && name !== 'smallBlock') return [{ ...answer, transactions: answer.transactions.slice(0, 2) }, `first 2 of ${answer.transactions.length} transactions`]
  if (answer?.bytecode) return [{ ...answer, bytecode: answer.bytecode.slice(0, 64) }, 'bytecode cut to 32 bytes']
  if (answer?.assetNetUsed || answer?.assetV2 || answer?.free_asset_net_usageV2) {
    const { assetNetUsed, assetNetLimit, assetV2, free_asset_net_usageV2, ...rest } = answer
    return [rest, 'TRC-10 token lists removed']
  }
  return [answer]
}

const [onlyNode, ...onlyNames] = process.argv.slice(2)
for (const node of Object.keys(NODES).filter((name) => !onlyNode || name === onlyNode)) {
  const file = new URL(`../test/fixtures/${node}.json`, import.meta.url)
  const fixtures = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  for (const [name, path, bodyOrBuild] of [...common, ...extra[node]]) {
    if (onlyNames.length && !onlyNames.includes(name)) continue
    const body = typeof bodyOrBuild === 'function' ? bodyOrBuild(fixtures) : bodyOrBuild
    const recordedAt = new Date().toISOString()
    const { status, contentType, answer } = await call(node, path, body)
    const [kept, cut] = trim(name, answer)
    fixtures[name] = { url: `${NODES[node]}/${path}`, recordedAt, body, status, contentType, ...(cut && { cut }), answer: kept }
    console.log(node, name, status, JSON.stringify(kept).slice(0, 100))
  }
  writeFileSync(file, JSON.stringify(fixtures, null, 1) + '\n')
}
