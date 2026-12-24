import { createHash } from 'node:crypto'
import { secp256k1 } from '@noble/curves/secp256k1'
import { keccak_256 } from '@noble/hashes/sha3'

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

export const sha256 = (data: Uint8Array): Buffer => createHash('sha256').update(data).digest()
export const hexToBytes = (hex: string): Buffer => Buffer.from(hex, 'hex')
export const isHex = (value: unknown): value is string => typeof value === 'string' && value.length % 2 === 0 && /^[0-9a-f]*$/i.test(value)

/** Hex address (41...) to base58check (T...). */
export function toBase58(hexAddress: string): string {
  const payload = hexToBytes(hexAddress)
  let number = BigInt('0x' + Buffer.concat([payload, sha256(sha256(payload)).subarray(0, 4)]).toString('hex'))
  let text = ''
  for (; number > 0n; number /= 58n) text = ALPHABET[Number(number % 58n)] + text
  return text
}

/** Base58check or hex address to lower-case hex (41...), or undefined when it is not an address. */
export function toHexAddress(address: unknown): string | undefined {
  if (typeof address !== 'string') return undefined
  if (/^41[0-9a-f]{40}$/i.test(address)) return address.toLowerCase()
  if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) return undefined
  let number = 0n
  for (const character of address) number = number * 58n + BigInt(ALPHABET.indexOf(character))
  const bytes = hexToBytes(number.toString(16).padStart(50, '0'))
  const payload = bytes.subarray(0, 21)
  const valid = bytes.length === 25 && payload[0] === 0x41 && sha256(sha256(payload)).subarray(0, 4).equals(bytes.subarray(21))
  return valid ? payload.toString('hex') : undefined
}

export const functionSelector = (signature: string): string => Buffer.from(keccak_256(signature)).subarray(0, 4).toString('hex')

/** The address that made a 65-byte signature, or undefined when the signature is not valid. */
export function recoverAddress(hash: Uint8Array, signature: string): string | undefined {
  try {
    const recovery = parseInt(signature.slice(128, 130), 16)
    const publicKey = secp256k1.Signature.fromCompact(signature.slice(0, 128))
      .addRecoveryBit(recovery >= 27 ? recovery - 27 : recovery)
      .recoverPublicKey(hash)
      .toRawBytes(false)
    return '41' + Buffer.from(keccak_256(publicKey.subarray(1))).subarray(12).toString('hex')
  } catch {
    return undefined
  }
}

function varint(value: number | bigint): Buffer {
  let rest = BigInt.asUintN(64, BigInt(value))
  const bytes: number[] = []
  do {
    bytes.push(Number(rest & 127n) | (rest > 127n ? 128 : 0))
    rest >>= 7n
  } while (rest > 0n)
  return Buffer.from(bytes)
}

// Protobuf fields. Like proto3, a zero or empty value is not written.
const int = (field: number, value: number | undefined): Buffer => (value ? Buffer.concat([varint(field << 3), varint(value)]) : Buffer.alloc(0))
const bytes = (field: number, value: Uint8Array): Buffer => (value.length ? Buffer.concat([varint((field << 3) | 2), varint(value.length), value]) : Buffer.alloc(0))
const hexField = (field: number, value: string | undefined): Buffer => bytes(field, hexToBytes(value ?? ''))

export type ContractType = 'TransferContract' | 'TriggerSmartContract'

/** All addresses and byte fields are hex without 0x. */
export interface Contract {
  type: ContractType
  owner: string
  /** Recipient of TRX, or the called contract. */
  target: string
  /** TransferContract only. */
  amount: number
  /** TriggerSmartContract only. */
  data: string
  permissionId: number
}

export interface RawTransaction {
  refBlockBytes: string
  refBlockHash: string
  expiration: number
  memo: string
  contract?: Contract
  timestamp: number
  feeLimit: number
}

/** Transaction.raw of java-tron protocol/src/main/protos/core/Tron.proto. */
export function encodeRaw(raw: RawTransaction): Buffer {
  let contract: Buffer = Buffer.alloc(0)
  if (raw.contract) {
    const { type, owner, target, amount, data, permissionId } = raw.contract
    const transfer = type === 'TransferContract'
    const value = Buffer.concat([hexField(1, owner), hexField(2, target), transfer ? int(3, amount) : hexField(4, data)])
    const parameter = Buffer.concat([bytes(1, Buffer.from(`type.googleapis.com/protocol.${type}`)), bytes(2, value)])
    contract = bytes(11, Buffer.concat([int(1, transfer ? 1 : 31), bytes(2, parameter), int(5, permissionId)]))
  }
  return Buffer.concat([
    hexField(1, raw.refBlockBytes),
    hexField(4, raw.refBlockHash),
    int(8, raw.expiration),
    hexField(10, raw.memo),
    contract,
    int(14, raw.timestamp),
    int(18, raw.feeLimit),
  ])
}

const CONTRACT_RESULT = { DEFAULT: 0, SUCCESS: 1, REVERT: 2, OUT_OF_ENERGY: 10 } as const
export type ContractResult = Exclude<keyof typeof CONTRACT_RESULT, 'DEFAULT'>

export const encodeTransaction = (rawBytes: Uint8Array, signatures: string[], result?: ContractResult): Buffer =>
  Buffer.concat([bytes(1, rawBytes), ...signatures.map((signature) => hexField(2, signature)), result ? bytes(5, int(3, CONTRACT_RESULT[result])) : Buffer.alloc(0)])

/** txTrieRoot, as in java-tron MerkleTree: pairs are hashed, an odd one moves up unchanged. */
export function merkleRoot(transactions: Uint8Array[]): string {
  let level = transactions.map(sha256)
  if (level.length === 0) return '0'.repeat(64)
  while (level.length > 1) {
    const next: Buffer[] = []
    for (let index = 0; index < level.length; index += 2) {
      const right = level[index + 1]
      next.push(right ? sha256(Buffer.concat([level[index]!, right])) : level[index]!)
    }
    level = next
  }
  return level[0]!.toString('hex')
}

export interface BlockHeader {
  timestamp: number
  txTrieRoot: string
  parentHash: string
  number: number
  witnessAddress: string
  version: number
}

/** The block number in the first 8 bytes, then the last 24 bytes of the header hash. */
export function blockId(header: BlockHeader): string {
  const hash = sha256(
    Buffer.concat([int(1, header.timestamp), hexField(2, header.txTrieRoot), hexField(3, header.parentHash), int(7, header.number), hexField(9, header.witnessAddress), int(10, header.version)]),
  )
  return header.number.toString(16).padStart(16, '0') + hash.subarray(8).toString('hex')
}
