import { ALICE, BOB, CAROL, USDT } from './keys.mjs'

const NEVER_USED = 'TEwq5r7nU7eDzeTLPUkPsgdPEhv5fGdW44'
const HOLDER = 'TNXoiAJ3dct8Fjg4M9fkLFh9S2v9TXc32G'
const OTHER_HOLDER = 'TMuA6YqfCeX8EhbfYEg5y7S4DqzSJireY9'

/** Without the class name ("class org.tron...Exception : text"), which differs between versions, and the position "1:12:", which the mock leaves out. */
export const plain = (answer) => (typeof answer?.Error === 'string' ? { Error: answer.Error.replace(/^class [\w.$]+ : /, '').replace(/^\d+:\d+: /, '') } : answer)

/** The two real accounts of the recordings, with roughly their real balances. */
export const ACCOUNTS = { [HOLDER]: { trx: '156', usdt: '6000', energy: 1256 }, [OTHER_HOLDER]: { trx: '1', usdt: '3' } }

const BLOCK = ['blockID']
const BUILT = ['raw_data', 'raw_data_hex', 'txID', 'visible']
/**
 * name of the recording: { need, extra }
 * same: the answers are equal. need: keys that both have. realOnly: keys that only the real node gives, each with a reason.
 */
export const SAME = [
  'futureBlock', 'unknownTransaction', 'unknownInfo', 'unknownInfoSolid', 'futureInfos', 'infosOfBlock0', 'unusedAccount', 'unusedResources',
  'chainParameters', 'buildUsdtNoOwner', 'buildTrxNoOwnerAccount', 'buildTrxToSelf', 'buildTrxZero', 'buildTrxTooMuch', 'buildTrxEmpty', 'invalidJson', 'noRawData', 'noContract',
  'invalidId', 'invalidAddress', 'base58NotVisible', 'hexVisible', 'oddId', 'idWith0x', 'blockNumberInQuotes', 'blockNumberText', 'blockNumberNegative', 'blockIdText', 'blockIdNegative',
  'buildTrxInQuotes', 'buildTrxDecimal', 'buildTrxNegative', 'buildTrxShortAddress', 'buildTrxNotAscii',
  'estimateEnergy', 'estimateEnergyHex', 'estimateEnergyNoOwner',
]
export const SAME_SHAPE = {
  nowBlockHeader: { need: BLOCK },
  account: {
    need: ['address', 'balance', 'create_time', 'owner_permission', 'active_permission'],
    realOnly: [
      'latest_opration_time', 'latest_consume_time', 'latest_consume_free_time', 'account_resource.latest_consume_time_for_energy', // not tracked
      'account_resource.acquired_delegated_frozen_balance_for_energy', // the mock takes energy as a number, not as a stake
    ],
  },
  resources: { need: ['freeNetLimit', 'EnergyLimit'] },
  balanceOf: { need: ['constant_result', 'energy_used', 'energy_penalty', 'transaction'] },
  simulateTransfer: { need: ['constant_result', 'energy_used', 'logs'] },
  simulateZero: { need: ['constant_result', 'energy_used', 'logs'] },
  simulateNewHolder: { need: ['constant_result', 'energy_used', 'logs'] },
  simulateRevert: { need: ['constant_result', 'energy_used', 'result'] },
  simulateZeroAddress: { need: ['constant_result', 'energy_used', 'result'] },
  buildUsdt: { need: ['transaction', 'result'] },
  buildUsdtHex: { need: ['transaction', 'result'] },
  buildTrx: { need: BUILT },
  signWeight: { need: ['permission', 'transaction', 'result'] },
  signWeightHex: { need: ['permission', 'transaction', 'result'] },
  usdtAccount: { need: ['account_name', 'type', 'address'], realOnly: ['balance'] }, // people sent TRX to it
  buildTrxMemoNotAscii: { need: BUILT },
  buildUsdtLimitInQuotes: { need: ['transaction', 'result'] },
  balanceOfNoAccount: { need: ['constant_result'] },
  simulateNoAccount: { need: ['constant_result', 'result'] },
  simulateHuge: { need: ['constant_result', 'result'] },
  simulateSelf: { need: ['constant_result', 'logs'] },
  simulateZeroNewHolder: { need: ['constant_result', 'logs'] },
  contract: { need: ['abi', 'name'], realOnly: ['bytecode'] }, // the mock runs no bytecode
}
SAME_SHAPE.accountHex = SAME_SHAPE.account
/** The number values of these must be equal too. */
export const SAME_ENERGY = ['balanceOf', 'simulateTransfer', 'simulateZero', 'simulateNewHolder', 'simulateRevert', 'simulateZeroAddress',
  'balanceOfNoAccount', 'simulateNoAccount', 'simulateHuge', 'simulateSelf', 'simulateZeroNewHolder']

/** { "path.to.field": "type" }, with [] for lists. */
export function shape(value, path = '', into = new Map()) {
  if (Array.isArray(value)) {
    into.set(path, 'array')
    for (const item of value) shape(item, `${path}[]`, into)
  } else if (value && typeof value === 'object') {
    if (path) into.set(path, 'object')
    for (const [key, item] of Object.entries(value)) shape(item, path ? `${path}.${key}` : key, into)
  } else {
    into.set(path, typeof value)
  }
  return into
}

/** Differences between two answers in field names and types, as readable lines. */
export function shapeDifferences(mock, real, { need = [], realOnly = [], optional = [] } = {}) {
  const [mockShape, realShape] = [shape(mock), shape(real)]
  const lines = []
  for (const [field, type] of mockShape) {
    if (!realShape.has(field)) optional.includes(field) || lines.push(`only the mock has ${field}`)
    else if (realShape.get(field) !== type) lines.push(`${field} is ${type} in the mock and ${realShape.get(field)} in the real answer`)
  }
  for (const field of realShape.keys()) {
    if (!mockShape.has(field) && !realOnly.includes(field) && !optional.includes(field)) lines.push(`only the real answer has ${field}`)
  }
  for (const field of need) if (!mockShape.has(field) || !realShape.has(field)) lines.push(`${field} is missing`)
  return lines
}

export { ALICE, BOB, CAROL, USDT, HOLDER, OTHER_HOLDER, NEVER_USED }
