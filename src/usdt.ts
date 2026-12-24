/** Mainnet USDT (TRC-20), hex form of TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t. */
export const USDT_ADDRESS = '41a614f803b6fd780986a42c78ec9c7f77e6ded13c'
export const TRANSFER = 'a9059cbb'
export const BALANCE_OF = '70a08231'
export const TRANSFER_EVENT = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

export const ZERO_ADDRESS = '41' + '0'.repeat(40)

export interface EnergyUse {
  total: number
  /** The part added by the network's energy factor for busy contracts. */
  penalty: number
}

// Read from https://tron-rpc.publicnode.com on 2026-12-24, see test/fixtures.
export const BALANCE_OF_ENERGY: EnergyUse = { total: 4062, penalty: 3127 }
export const REVERT_ENERGY: EnergyUse = { total: 8624, penalty: 6640 }
const ZERO_ADDRESS_ENERGY: EnergyUse = { total: 7896, penalty: 6079 }
const ZERO_AMOUNT_ENERGY: EnergyUse = { total: 63999, penalty: 49415 }
const HOLDER_ENERGY: EnergyUse = { total: 64285, penalty: 49635 }
const NEW_HOLDER_ENERGY: EnergyUse = { total: 130285, penalty: 100635 }

export interface TransferCall {
  to: string
  amount: bigint
}

/** Reads transfer(address,uint256). The contract ignores the first 12 bytes of the address word. */
export function decodeTransfer(data: string): TransferCall | undefined {
  if (!data.startsWith(TRANSFER) || data.length < 136) return undefined
  return { to: '41' + data.slice(32, 72), amount: BigInt('0x' + data.slice(72, 136)) }
}

export const word = (value: string | bigint): string => (typeof value === 'bigint' ? value.toString(16) : value.slice(-40)).padStart(64, '0')

/** What the USDT contract does with a transfer, for these two balances. */
export function transferEnergy(call: TransferCall, senderBalance: bigint, recipientBalance: bigint): { reverts: boolean; energy: EnergyUse } {
  if (call.to === ZERO_ADDRESS) return { reverts: true, energy: ZERO_ADDRESS_ENERGY }
  if (call.amount > senderBalance) return { reverts: true, energy: REVERT_ENERGY }
  if (call.amount === 0n) return { reverts: false, energy: ZERO_AMOUNT_ENERGY }
  return { reverts: false, energy: recipientBalance === 0n ? NEW_HOLDER_ENERGY : HOLDER_ENERGY }
}
