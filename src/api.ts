import {
  checkTrxTransfer, FREE_BANDWIDTH, INVALID_SIGNATURE, makeTransaction, Refusal, signatureProblem,
  type Block, type Chain, type Outcome, type Transaction, type View,
} from './chain'
import { functionSelector, isHex, toBase58, toHexAddress, type Contract, type RawTransaction } from './codec'
import { CHAIN_PARAMETERS, NETWORK_TOTALS, USDT_ABI } from './recorded'
import { BALANCE_OF, BALANCE_OF_ENERGY, decodeTransfer, TRANSFER_EVENT, transferEnergy, USDT_ADDRESS, word } from './usdt'

type Json = Record<string, unknown>

/** java-tron answers {"Error": "..."} with HTTP 200. */
export class NodeError extends Error {}
/** Something real nodes do and this mock does not. Answered with HTTP 501. */
export class NotSupported extends Error {}

interface Call {
  chain: Chain
  view: View
  params: Json
  visible: boolean
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

/** JSON as java-tron prints protobuf: a zero, empty text or false is left out. */
function compact(object: Json): Json {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== 0 && value !== '' && value !== false))
}

const NOT_A_NUMBER = (value: unknown): NodeError => new NodeError(`Couldn't parse integer: For input string: "${typeof value === 'string' ? `"${value}"` : String(value)}"`)

/** A number field. Real nodes refuse a number in quotes here, so a client that sends "7" has a bug that must show. */
function integer(params: Json, name: string): number {
  const value = params[name] ?? 0
  if (typeof value !== 'number' || !Number.isInteger(value)) throw NOT_A_NUMBER(value)
  if (!Number.isSafeInteger(value)) throw new NotSupported(`${name} is larger than ${MAX_SAFE}, the largest integer this mock can keep exact`)
  return value
}

/** The few fields where real nodes also take a number in quotes: fee_limit and Permission_id of the calls that build a transaction. */
function quotedInteger(params: Json, name: string): number {
  const value = params[name]
  if (typeof value !== 'string') return integer(params, name)
  if (!/^-?\d+$/.test(value)) throw new NodeError(`invalid key [${name}]: expect a 64-bit integer`)
  return integer({ [name]: Number(value) }, name)
}

/** java-tron ByteArray.fromHexString: 0x in front is fine, and an odd number of digits gets a 0 in front. */
function parseHex(value: unknown): string {
  const digits = typeof value === 'string' ? value.replace(/^0x/i, '') : value
  const even = typeof digits === 'string' && digits.length % 2 === 1 ? `0${digits}` : digits
  if (!isHex(even)) throw new NodeError('INVALID hex String')
  return even.toLowerCase()
}

const hexValue = (params: Json, name: string): string => parseHex(params[name] ?? '')

/** Hex address, or '' when the field is missing. With visible=true java-tron takes only base58. */
function address(params: Json, name: string, visible: boolean, message: string): string {
  const value = params[name]
  if (value === undefined || value === '') return ''
  if (!visible) return parseHex(value)
  const hex = typeof value === 'string' && value.startsWith('T') ? toHexAddress(value) : undefined
  if (!hex) throw new NodeError(`invalid address for field: protocol.${message}.${name}`)
  return hex
}

const showAddress = (hex: string, visible: boolean): string => (visible ? toBase58(hex) : hex)
const showMessage = (text: string, visible: boolean): string => (visible ? text : Buffer.from(text).toString('hex'))

function printTransaction({ id, raw, rawBytes, signatures }: Transaction, visible: boolean, ret?: Json): Json {
  const contracts = (raw.contract ? [raw.contract] : []).map(({ type, owner, target, amount, data, permissionId }) => ({
    parameter: {
      value: type === 'TransferContract'
        ? compact({ owner_address: showAddress(owner, visible), to_address: showAddress(target, visible), amount })
        : compact({ owner_address: showAddress(owner, visible), contract_address: showAddress(target, visible), data }),
      type_url: `type.googleapis.com/protocol.${type}`,
    },
    type,
    ...(permissionId > 0 && { Permission_id: permissionId }),
  }))
  const rawData = {
    ...compact({ ref_block_bytes: raw.refBlockBytes, ref_block_hash: raw.refBlockHash, expiration: raw.expiration, data: raw.memo }),
    contract: contracts,
    ...compact({ timestamp: raw.timestamp, fee_limit: raw.feeLimit }),
  }
  return { raw_data: rawData, ...(signatures.length && { signature: signatures }), ...(ret && { ret: [ret] }), raw_data_hex: rawBytes.toString('hex'), txID: id }
}

function printBlock({ id, header, transactions, outcomes }: Block, visible: boolean, detail = true): Json {
  const { timestamp, txTrieRoot, parentHash, number, witnessAddress, version } = header
  return {
    blockID: id,
    block_header: {
      raw_data: compact({ timestamp, txTrieRoot, parentHash, number, witness_address: showAddress(witnessAddress, visible), version }),
      // Nobody can check it: the mock has no block producer keys.
      witness_signature: '0'.repeat(130),
    },
    ...(detail && transactions.length > 0 && { transactions: transactions.map((transaction) => printTransaction(transaction, visible, { contractRet: outcomes.get(transaction.id)!.result })) }),
  }
}

function printLog({ from, to, amount }: NonNullable<Outcome['transfer']>, shownAddress: string): Json {
  return { address: shownAddress, topics: [TRANSFER_EVENT, word(from), word(to)], data: word(amount) }
}

function printInfo(block: Block, transaction: Transaction, visible: boolean): Json {
  const outcome = block.outcomes.get(transaction.id)!
  const isCall = transaction.raw.contract!.type === 'TriggerSmartContract'
  const failed = outcome.result !== 'SUCCESS'
  return {
    ...compact({ id: transaction.id, fee: outcome.fee, blockNumber: block.header.number, blockTimeStamp: block.header.timestamp }),
    contractResult: [outcome.contractResult],
    ...(isCall && { contract_address: showAddress(USDT_ADDRESS, visible) }),
    receipt: compact({
      energy_usage: outcome.energyUsage,
      energy_fee: outcome.energyFee,
      energy_usage_total: outcome.energy.total,
      net_usage: outcome.netUsage,
      net_fee: outcome.netFee,
      result: isCall && outcome.result,
      energy_penalty_total: outcome.energy.penalty,
    }),
    ...(outcome.transfer && { log: [printLog(outcome.transfer, visible ? toBase58(USDT_ADDRESS) : USDT_ADDRESS.slice(2))] }),
    ...(failed && { result: 'FAILED', resMessage: Buffer.from(outcome.message).toString('hex') }),
  }
}

function findMined({ blocks }: View, id: string): { block: Block; transaction: Transaction } | undefined {
  const block = blocks.find(({ outcomes }) => outcomes.has(id))
  return block && { block, transaction: block.transactions.find((transaction) => transaction.id === id)! }
}

const blockAt = ({ blocks }: View, number: number): Block | undefined => blocks[number]

function getBlock({ view, params, visible }: Call): Json {
  const wanted = String(params.id_or_num ?? '')
  const detail = String(params.detail) === 'true'
  if (wanted === '') return printBlock(view.head, visible, detail)
  if (/^-?\d{1,19}$/.test(wanted)) {
    if (Number(wanted) < 0) throw new NodeError('num must be non-positive number.')
    const block = blockAt(view, Number(wanted))
    return block ? printBlock(block, visible, detail) : {}
  }
  if (wanted.length !== 64 || !isHex(wanted) || parseInt(wanted.slice(0, 16), 16) > view.head.header.number) throw new NodeError('id must be legal block hash.')
  const block = blockAt(view, parseInt(wanted.slice(0, 16), 16))
  return block?.id === wanted.toLowerCase() ? printBlock(block, visible, detail) : {}
}

function getBlockByNum({ view, params, visible }: Call): Json {
  const block = blockAt(view, integer(params, 'num'))
  return block ? printBlock(block, visible) : {}
}

/** The two permissions of an account that nobody changed: its own key may do everything. */
function permissionOf(shownAddress: string, id: 0 | 2): Json {
  const keys = [{ address: shownAddress, weight: 1 }]
  if (id === 0) return { permission_name: 'owner', threshold: 1, keys }
  return { type: 'Active', id, permission_name: 'active', threshold: 1, operations: '7fff1fc0033e0300000000000000000000000000000000000000000000000000', keys }
}

function getAccount({ view, params, visible }: Call): Json {
  const hex = address(params, 'address', visible, 'Account')
  const account = view.state.accounts.get(hex)
  if (!account) return {}
  const shown = showAddress(hex, visible)
  return {
    ...(account.contract && { account_name: 'TetherToken', type: 'Contract' }),
    ...compact({ address: shown, balance: account.balance, create_time: account.contract ? 0 : account.createdAt, net_usage: account.netUsed, free_net_usage: account.freeNetUsed }),
    net_window_size: 28800000,
    net_window_optimized: true,
    account_resource: { ...compact({ energy_usage: account.energyUsed }), energy_window_size: 28800000, energy_window_optimized: true },
    ...(!account.contract && { owner_permission: permissionOf(shown, 0), active_permission: [permissionOf(shown, 2)] }),
    frozenV2: [{}, { type: 'ENERGY' }, { type: 'TRON_POWER' }],
    asset_optimized: true,
  }
}

function getAccountResource({ view, params, visible }: Call): Json {
  const account = view.state.accounts.get(address(params, 'address', visible, 'Account'))
  if (!account) return {}
  return compact({
    freeNetUsed: account.freeNetUsed,
    freeNetLimit: FREE_BANDWIDTH,
    NetUsed: account.netUsed,
    NetLimit: account.netLimit,
    TotalNetLimit: NETWORK_TOTALS.TotalNetLimit,
    TotalNetWeight: NETWORK_TOTALS.TotalNetWeight,
    EnergyUsed: account.energyUsed,
    EnergyLimit: account.energyLimit,
    TotalEnergyLimit: NETWORK_TOTALS.TotalEnergyLimit,
    TotalEnergyWeight: NETWORK_TOTALS.TotalEnergyWeight,
  })
}

function getContract({ params, visible }: Call): Json {
  const hex = address(params, 'value', visible, 'BytesMessage')
  if (hex !== USDT_ADDRESS) return {}
  return {
    origin_address: showAddress('41517591d35d313bf6a5e33098284502b045e2bc08', visible),
    contract_address: showAddress(USDT_ADDRESS, visible),
    abi: USDT_ABI,
    consume_user_resource_percent: 30,
    name: 'TetherToken',
    origin_energy_limit: 10000000,
    code_hash: '99bb60e56b4cd2642c6847e372b18b6e0f9514229e3086d3a042d60a4c7b78a9',
  }
}

function getTransactionById({ view, params, visible }: Call): Json {
  const id = hexValue(params, 'value')
  const mined = findMined(view, id)
  if (mined) return printTransaction(mined.transaction, visible, { contractRet: mined.block.outcomes.get(id)!.result })
  // A waiting transaction is served with the result of its trial run, as java-tron does.
  const waiting = view.waiting.get(id)
  return waiting ? printTransaction(waiting.transaction, visible, waiting.outcome && { contractRet: waiting.outcome.result }) : {}
}

function getTransactionInfoById({ view, params, visible }: Call): Json {
  const mined = findMined(view, hexValue(params, 'value'))
  return mined ? printInfo(mined.block, mined.transaction, visible) : {}
}

function getTransactionInfoByBlockNum({ view, params, visible }: Call): Json | Json[] {
  const number = integer(params, 'num')
  if (number <= 0) return {}
  const block = blockAt(view, number)
  return block ? block.transactions.map((transaction) => printInfo(block, transaction, visible)) : []
}

function createTransaction({ chain, view, params, visible }: Call): Json {
  const contract: Contract = {
    type: 'TransferContract',
    owner: address(params, 'owner_address', visible, 'TransferContract'),
    target: address(params, 'to_address', visible, 'TransferContract'),
    amount: integer(params, 'amount'),
    data: '',
    permissionId: quotedInteger(params, 'Permission_id'),
  }
  try {
    checkTrxTransfer(view.state, contract)
  } catch (error) {
    if (error instanceof Refusal) throw new NodeError(error.message.replace('Contract validate error : ', ''))
    throw error
  }
  const memo = params.extra_data === undefined ? '' : visible ? Buffer.from(String(params.extra_data)).toString('hex') : hexValue(params, 'extra_data')
  return { ...printTransaction(chain.draft(contract, 0, memo), visible), visible }
}

/** triggerconstantcontract and triggersmartcontract. They report errors inside `result`, not as {"Error"}. */
function trigger(call: Call, simulate: boolean): Json {
  try {
    return runTrigger(call, simulate)
  } catch (error) {
    if (error instanceof NodeError) return { result: { code: 'OTHER_ERROR', message: showMessage(error.message.replaceAll('"', "'"), call.visible) } }
    throw error
  }
}

function runTrigger({ chain, view, params, visible }: Call, simulate: boolean): Json {
  for (const name of simulate ? ['owner_address'] : ['owner_address', 'contract_address']) {
    if (!params[name]) throw new NodeError(`class java.security.InvalidParameterException : ${name} isn't set.`)
  }
  const owner = address(params, 'owner_address', visible, 'TriggerSmartContract')
  const target = address(params, 'contract_address', visible, 'TriggerSmartContract')
  if (target !== USDT_ADDRESS) throw new NotSupported('This mock knows one contract: USDT, TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t. To run other contracts use tronbox/tre.')
  if (!toHexAddress(owner)) throw new NotSupported('owner_address is not a TRON address.')
  for (const name of ['call_value', 'call_token_value', 'token_id']) {
    if (integer(params, name) !== 0) throw new NotSupported(`This mock does not support ${name}.`)
  }
  const parameter = params.parameter ?? ''
  if (params.function_selector && (typeof parameter !== 'string' || !/^[0-9a-f]*$/i.test(parameter))) {
    throw new NodeError('exception decoding Hex string: invalid characters encountered in Hex string')
  }
  const data = params.function_selector ? parseHex(functionSelector(String(params.function_selector)) + parameter) : hexValue(params, 'data')
  const contract: Contract = { type: 'TriggerSmartContract', owner, target, amount: 0, data, permissionId: quotedInteger(params, 'Permission_id') }
  const feeLimit = quotedInteger(params, 'fee_limit')

  if (data.startsWith(BALANCE_OF) && data.length === 72) {
    const balance = view.state.usdt.get('41' + data.slice(32)) ?? 0n
    return {
      transaction: { ...printTransaction(chain.draft(contract, feeLimit), visible, {}), visible },
      constant_result: [word(balance)],
      result: { result: true },
      energy_used: BALANCE_OF_ENERGY.total,
      energy_penalty: BALANCE_OF_ENERGY.penalty,
    }
  }
  const call = decodeTransfer(data)
  if (!call) throw new NotSupported(`This mock knows two USDT methods, with complete parameters: transfer(address,uint256) and balanceOf(address). This call has the data ${data.slice(0, 200) || '(none)'}.`)
  if (!simulate) return { transaction: { ...printTransaction(chain.draft(contract, feeLimit), visible), visible }, result: { result: true } }

  const { reverts, energy } = transferEnergy(call, view.state.usdt.get(owner) ?? 0n, view.state.usdt.get(call.to) ?? 0n)
  return {
    transaction: { ...printTransaction(chain.draft(contract, feeLimit), visible, reverts ? { ret: 'FAILED', contractRet: 'REVERT' } : {}), visible },
    constant_result: [reverts ? '' : word(0n)],
    result: reverts ? { result: true, message: showMessage('REVERT opcode executed', visible) } : { result: true },
    energy_used: energy.total,
    // Real nodes print the 20 bytes without the 41 prefix here, so with visible=true it is no valid address.
    ...(!reverts && { logs: [printLog({ from: owner, ...call }, showAddress(USDT_ADDRESS.slice(2), visible))] }),
    energy_penalty: energy.penalty,
  }
}

const RAW_FIELDS = new Set(['ref_block_bytes', 'ref_block_hash', 'expiration', 'data', 'contract', 'timestamp', 'fee_limit', 'auths', 'scripts', 'ref_block_num'])

/** Builds the bytes from raw_data, as java-tron does. It ignores the txID and raw_data_hex of the client. */
export function parseTransaction(params: Json, visible: boolean): Transaction {
  const rawData = params.raw_data as Json | undefined
  if (!rawData || typeof rawData !== 'object') throw new NodeError("Field 'raw_data' is missing")
  if (!Array.isArray(rawData.contract)) throw new NodeError("Field 'contract' is missing")
  if (rawData.contract.length > 1) throw new NotSupported('This mock takes transactions with one contract.')
  for (const name of Object.keys(rawData)) if (!RAW_FIELDS.has(name)) throw new NodeError(`Unknown field raw_data.${name}`)
  for (const name of ['auths', 'scripts', 'ref_block_num']) {
    const value = rawData[name]
    if (value && !(Array.isArray(value) && value.length === 0)) throw new NotSupported(`This mock does not support raw_data.${name}.`)
  }
  const signatures = Array.isArray(params.signature) ? params.signature : []

  const raw: RawTransaction = {
    refBlockBytes: hexValue(rawData, 'ref_block_bytes'),
    refBlockHash: hexValue(rawData, 'ref_block_hash'),
    expiration: integer(rawData, 'expiration'),
    memo: hexValue(rawData, 'data'),
    contract: rawData.contract[0] && parseContract(rawData.contract[0], visible),
    timestamp: integer(rawData, 'timestamp'),
    feeLimit: integer(rawData, 'fee_limit'),
  }
  return makeTransaction(raw, signatures.map(parseHex))
}

function parseContract(contract: Json, visible: boolean): Contract | undefined {
  const type = contract.type
  if (type !== 'TransferContract' && type !== 'TriggerSmartContract') throw new NotSupported(`This mock takes TransferContract and TriggerSmartContract, not ${String(type)}.`)
  const value = ((contract.parameter as Json | undefined)?.value ?? {}) as Json
  try {
    const owner = address(value, 'owner_address', visible, type)
    const permissionId = integer(contract, 'Permission_id')
    if (type === 'TransferContract') return { type, owner, target: address(value, 'to_address', visible, type), amount: integer(value, 'amount'), data: '', permissionId }
    const target = address(value, 'contract_address', visible, type)
    const data = hexValue(value, 'data')
    if (target !== USDT_ADDRESS) throw new NotSupported('This mock knows one contract: USDT, TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t. To run other contracts use tronbox/tre.')
    for (const name of ['call_value', 'call_token_value', 'token_id']) if (integer(value, name) !== 0) throw new NotSupported(`This mock does not support ${name}.`)
    if (!decodeTransfer(data)) throw new NotSupported('This mock can broadcast one USDT method: transfer(address,uint256).')
    return { type, owner, target, amount: 0, data, permissionId }
  } catch (error) {
    // java-tron drops a contract that it cannot read, and then finds no contract.
    if (error instanceof NodeError) return undefined
    throw error
  }
}

export const printRefusal = (refusal: Refusal, id: string, visible: boolean): Json => ({ code: refusal.code, message: showMessage(refusal.message, visible), txid: id })

export function broadcast(chain: Chain, params: Json, visible: boolean, lost: boolean): Json {
  const transaction = parseTransaction(params, visible)
  try {
    chain.broadcast(transaction, lost)
    return { result: true, txid: transaction.id }
  } catch (error) {
    if (error instanceof Refusal) return printRefusal(error, transaction.id, visible)
    throw error
  }
}

/** java-tron Wallet.getTransactionSignWeight. tronpy calls it to build a transaction, tronweb to change one. */
function getSignWeight({ view, params, visible }: Call): Json {
  const transaction = parseTransaction(params, visible)
  const { id, raw: { contract }, signatures } = transaction
  const shown = { result: { result: true }, txid: id, transaction: printTransaction(transaction, visible) }
  const failure = (code: string, message: string): Json => ({ result: { code, message }, transaction: shown })
  const wrongSize = signatures.find((signature) => signature.length < 130 || signature.length > 136)
  if (wrongSize) return { result: { code: 'SIGNATURE_FORMAT_ERROR', message: `Signature size is ${wrongSize.length / 2}` } }
  if (!contract) return failure('OTHER_ERROR', 'Invalid transaction: no valid contract')
  if (!view.state.accounts.has(contract.owner)) return failure('PERMISSION_ERROR', 'Account does not exist!')
  if (contract.permissionId !== 0 && contract.permissionId !== 2) return failure('PERMISSION_ERROR', 'Permission for this, does not exist!')

  const owner = showAddress(contract.owner, visible)
  const permission = permissionOf(owner, contract.permissionId)
  if (signatures.length === 0) return { permission, result: { code: 'NOT_ENOUGH_PERMISSION' }, transaction: shown }
  const problem = signatureProblem(transaction)
  if (problem) return { permission, ...failure(problem === INVALID_SIGNATURE ? 'COMPUTE_ADDRESS_ERROR' : 'PERMISSION_ERROR', problem) }
  return { permission, approved_list: [owner], current_weight: 1, result: {}, transaction: shown }
}

/** TronGrid and PublicNode have this call switched off. They read owner_address first, and then nothing else. */
function estimateEnergy({ params, visible }: Call): Json {
  const failure = (code: string, message: string): Json => ({ result: { code, message: showMessage(message, visible) } })
  return params.owner_address
    ? failure('CONTRACT_VALIDATE_ERROR', 'this node does not support estimate energy')
    : failure('OTHER_ERROR', "class java.security.InvalidParameterException : owner_address isn't set.")
}

const reads: Record<string, (call: Call) => unknown> = {
  getnowblock: ({ view, visible }) => printBlock(view.head, visible),
  getblock: getBlock,
  getblockbynum: getBlockByNum,
  getaccount: getAccount,
  gettransactionbyid: getTransactionById,
  gettransactioninfobyid: getTransactionInfoById,
  gettransactioninfobyblocknum: getTransactionInfoByBlockNum,
  triggerconstantcontract: (call) => trigger(call, true),
  estimateenergy: estimateEnergy,
}

const walletOnly: Record<string, (call: Call) => unknown> = {
  getaccountresource: getAccountResource,
  getchainparameters: () => ({ chainParameter: CHAIN_PARAMETERS }),
  getcontract: getContract,
  getsignweight: getSignWeight,
  createtransaction: createTransaction,
  triggersmartcontract: (call) => trigger(call, false),
}

export const BROADCAST = 'wallet/broadcasttransaction'
export const PATHS = [...Object.keys({ ...reads, ...walletOnly }).map((name) => `wallet/${name}`), BROADCAST, ...Object.keys(reads).map((name) => `walletsolidity/${name}`)]

export function read(chain: Chain, path: string, params: Json, visible: boolean): unknown {
  const [service, name] = path.split('/') as [string, string]
  const view = chain.view(service === 'walletsolidity')
  return (reads[name] ?? walletOnly[name])!({ chain, view, params, visible })
}
