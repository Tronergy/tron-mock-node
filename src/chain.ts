import {
  blockId, encodeRaw, encodeTransaction, hexToBytes, merkleRoot, recoverAddress, sha256, toBase58,
  type BlockHeader, type Contract, type ContractResult, type RawTransaction,
} from './codec'
import { decodeTransfer, transferEnergy, TRANSFER, USDT_ADDRESS, word, type EnergyUse } from './usdt'

export const SLOT = 3000
const START_BLOCKS = 20
const DAY = 24 * 60 * 60 * 1000
const TRX = 1_000_000

// Mainnet chain parameters on 2026-12-24. Prices are in sun.
export const FREE_BANDWIDTH = 600
const BANDWIDTH_PRICE = 1000
const ENERGY_PRICE = 100
const NEW_ACCOUNT_BANDWIDTH_FEE = 100_000
const NEW_ACCOUNT_FEE = 1 * TRX
const MEMO_FEE = 1 * TRX
const MAX_FEE_LIMIT = 15_000 * TRX
/** java-tron counts this many bytes for the result of each transaction (Constant.MAX_RESULT_SIZE_IN_TX). */
const RESULT_BYTES = 64
const MAX_TRANSACTION_BYTES = 500 * 1024
const MAX_CREATE_ACCOUNT_BYTES = 1000
const SIGNATURE_FIELD_BYTES = 67

export interface Account {
  balance: number
  createdAt: number
  contract?: boolean
  energyLimit: number
  energyUsed: number
  netLimit: number
  netUsed: number
  freeNetUsed: number
}

/** A USDT balance can exist without an account, as on the real chain. */
export interface State {
  accounts: Map<string, Account>
  usdt: Map<string, bigint>
}

export interface Transaction {
  id: string
  raw: RawTransaction
  rawBytes: Buffer
  signatures: string[]
  /** Made by addTransfer: the sender gets the money and is not checked. */
  injected?: 'SUCCESS' | 'REVERT' | 'OUT_OF_ENERGY'
  /** Accepted, but no block will ever hold it. */
  lost?: boolean
  block?: number
}

export interface Outcome {
  result: ContractResult
  fee: number
  netUsage: number
  netFee: number
  energyUsage: number
  energyFee: number
  energy: EnergyUse
  contractResult: string
  message: string
  transfer?: { from: string; to: string; amount: bigint }
}

export interface Block {
  id: string
  header: BlockHeader
  transactions: Transaction[]
  outcomes: Map<string, Outcome>
  state: State
}

/** What the node answers from: the blocks it has, plus the transactions that wait for one. */
export interface View {
  blocks: Block[]
  head: Block
  state: State
  waiting: Map<string, { transaction: Transaction; outcome?: Outcome }>
}

export type RefusalCode =
  | 'SIGERROR' | 'CONTRACT_VALIDATE_ERROR' | 'BANDWITH_ERROR' | 'DUP_TRANSACTION_ERROR' | 'TAPOS_ERROR' | 'TRANSACTION_EXPIRATION_ERROR' | 'TOO_BIG_TRANSACTION_ERROR' | 'SERVER_BUSY'

export class Refusal extends Error {
  constructor(readonly code: RefusalCode, message: string) {
    super(message)
  }
}

const invalid = (message: string): Refusal => new Refusal('CONTRACT_VALIDATE_ERROR', `Contract validate error : ${message}`)
const badSignature = (message: string): Refusal => new Refusal('SIGERROR', `Validate signature error: ${message}`)
const tooBig = (message: string): Refusal => new Refusal('TOO_BIG_TRANSACTION_ERROR', message)
const noBandwidth = (): Refusal => new Refusal('BANDWITH_ERROR', 'Account resource insufficient error.')

export const emptyAccount = (createdAt: number): Account => ({ balance: 0, createdAt, energyLimit: 0, energyUsed: 0, netLimit: 0, netUsed: 0, freeNetUsed: 0 })

export function makeTransaction(raw: RawTransaction, signatures: string[] = [], extra: Pick<Transaction, 'injected'> = {}): Transaction {
  const rawBytes = encodeRaw(raw)
  return { id: sha256(rawBytes).toString('hex'), raw, rawBytes, signatures, ...extra }
}

const bandwidthOf = (transaction: Transaction): number => encodeTransaction(transaction.rawBytes, transaction.signatures).length + RESULT_BYTES

export const INVALID_SIGNATURE = 'the signature is not valid'

/** java-tron TransactionCapsule.checkWeight, for an account with one key. */
export function signatureProblem({ id, raw, signatures }: Transaction): string | undefined {
  if (signatures.length > 1) return `Signature count is ${signatures.length} more than key counts of permission : 1`
  const signer = recoverAddress(hexToBytes(id), signatures[0]!)
  if (!signer) return INVALID_SIGNATURE
  return signer === raw.contract!.owner ? undefined : `${id} is signed by ${toBase58(signer)} but it is not contained of permission.`
}

const isAddress = (hex: string): boolean => /^41[0-9a-f]{40}$/.test(hex)

/** java-tron TransferActuator.validate. `balance` is what the sender has left after bandwidth. */
export function checkTrxTransfer(state: State, { owner, target, amount }: Contract, balance = state.accounts.get(owner)?.balance): void {
  if (!isAddress(owner)) throw invalid('Invalid ownerAddress!')
  if (!isAddress(target)) throw invalid('Invalid toAddress!')
  if (owner === target) throw invalid('Cannot transfer TRX to yourself.')
  if (balance === undefined) throw invalid('Validate TransferContract error, no OwnerAccount.')
  if (amount <= 0) throw invalid('Amount must be greater than 0.')
  if (balance < amount + (state.accounts.has(target) ? 0 : NEW_ACCOUNT_FEE)) throw invalid('Validate TransferContract error, balance is not sufficient.')
}

/** Runs one transaction as java-tron Manager.processTransaction does after its header checks. */
function execute(before: State, transaction: Transaction, time: number): { state: State; outcome: Outcome } {
  const { raw, injected } = transaction
  const contract = raw.contract!
  const state: State = { accounts: new Map(before.accounts), usdt: new Map(before.usdt) }
  const call = contract.type === 'TriggerSmartContract' ? decodeTransfer(contract.data) : undefined
  const usdtOf = (address: string): bigint => state.usdt.get(address) ?? 0n

  const sender: Account = { ...(state.accounts.get(contract.owner) ?? (injected ? emptyAccount(time) : undefined))! }
  if (injected) {
    sender.balance = Math.max(sender.balance, contract.amount + 31 * TRX)
    if (call && usdtOf(contract.owner) < call.amount) state.usdt.set(contract.owner, call.amount)
  } else if (!state.accounts.has(contract.owner)) {
    throw invalid(`account [${toBase58(contract.owner)}] does not exist`)
  }

  const outcome: Outcome = {
    result: 'SUCCESS', fee: 0, netUsage: 0, netFee: 0, energyUsage: 0, energyFee: 0, energy: { total: 0, penalty: 0 }, contractResult: '', message: '',
  }
  const burn = (amount: number): void => {
    if (sender.balance < amount) throw noBandwidth()
    sender.balance -= amount
    outcome.fee += amount
  }

  const size = bandwidthOf(transaction)
  const createsAccount = contract.type === 'TransferContract' && !state.accounts.has(contract.target)
  const unsignedSize = size - RESULT_BYTES - transaction.signatures.length * SIGNATURE_FIELD_BYTES
  if (createsAccount && unsignedSize > MAX_CREATE_ACCOUNT_BYTES) {
    throw tooBig(`Too big new account transaction, TxId ${transaction.id}, the size is ${unsignedSize} bytes, maxTxSize ${MAX_CREATE_ACCOUNT_BYTES}`)
  }
  if (sender.netLimit - sender.netUsed >= size) {
    sender.netUsed += size
    outcome.netUsage = size
  } else if (!createsAccount && FREE_BANDWIDTH - sender.freeNetUsed >= size) {
    sender.freeNetUsed += size
    outcome.netUsage = size
  } else {
    outcome.netFee = createsAccount ? NEW_ACCOUNT_BANDWIDTH_FEE : size * BANDWIDTH_PRICE
    burn(outcome.netFee)
  }
  if (raw.memo) burn(MEMO_FEE)

  if (contract.type === 'TransferContract') {
    checkTrxTransfer(state, contract, sender.balance)
    if (createsAccount) burn(NEW_ACCOUNT_FEE)
    sender.balance -= contract.amount
    const recipient = state.accounts.get(contract.target) ?? emptyAccount(time)
    state.accounts.set(contract.target, { ...recipient, balance: recipient.balance + contract.amount })
  } else if (call) {
    if (raw.feeLimit < 0 || raw.feeLimit > MAX_FEE_LIMIT) throw invalid(`feeLimit must be >= 0 and <= ${MAX_FEE_LIMIT}`)
    const energyLeft = Math.max(sender.energyLimit - sender.energyUsed, 0)
    const energyCap = Math.min(energyLeft + Math.floor(sender.balance / ENERGY_PRICE), Math.floor(raw.feeLimit / ENERGY_PRICE))
    const senderUsdt = injected === 'REVERT' ? -1n : usdtOf(contract.owner)
    const { reverts, energy } = transferEnergy(call, senderUsdt, usdtOf(call.to))
    outcome.energy = energy
    if (energy.total > energyCap) {
      outcome.result = 'OUT_OF_ENERGY'
      outcome.energy = { total: energyCap, penalty: Math.floor((energyCap * energy.penalty) / energy.total) }
      outcome.message = `Not enough energy: curInvokeEnergyLimit[${energyCap}]`
    } else if (reverts) {
      outcome.result = 'REVERT'
      outcome.message = 'REVERT opcode executed'
    } else {
      outcome.contractResult = word(0n)
      outcome.transfer = { from: contract.owner, ...call }
      state.usdt.set(contract.owner, usdtOf(contract.owner) - call.amount)
      state.usdt.set(call.to, usdtOf(call.to) + call.amount)
    }
    outcome.energyUsage = Math.min(outcome.energy.total, energyLeft)
    sender.energyUsed += outcome.energyUsage
    outcome.energyFee = (outcome.energy.total - outcome.energyUsage) * ENERGY_PRICE
    burn(outcome.energyFee)
  }
  state.accounts.set(contract.owner, sender)
  return { state, outcome }
}

export class Chain {
  readonly blocks: Block[] = []
  private readonly accepted: Transaction[] = []
  private readonly seenIds = new Set<string>()
  private solidNumber: number
  private lagBlocks = 0
  private clock: number
  private created = 0

  constructor(now: number, state: State, private readonly txIdCache: boolean) {
    const headTime = Math.floor(now / SLOT) * SLOT
    this.clock = now
    for (let number = 0; number <= START_BLOCKS; number++) this.addBlock(headTime - (START_BLOCKS - number) * SLOT, [], new Map(), state)
    this.solidNumber = START_BLOCKS
  }

  private get head(): Block {
    return this.blocks[this.blocks.length - 1]!
  }

  /** The newest block that this node knows, which is older than `head` when it lags. */
  private get visibleHead(): Block {
    return this.blocks[this.head.header.number - this.lagBlocks]!
  }

  private addBlock(timestamp: number, transactions: Transaction[], outcomes: Map<string, Outcome>, state: State): void {
    const number = this.blocks.length
    const header: BlockHeader = {
      timestamp,
      txTrieRoot: merkleRoot(transactions.map((transaction) => encodeTransaction(transaction.rawBytes, transaction.signatures, outcomes.get(transaction.id)?.result))),
      parentHash: this.blocks[number - 1]?.id ?? '0'.repeat(64),
      number,
      witnessAddress: '41' + number.toString(16).padStart(40, '0'),
      version: 39,
    }
    this.blocks.push({ id: blockId(header), header, transactions, outcomes, state })
  }

  mine(count: number, skipSlots: number): void {
    for (let index = 0; index < count; index++) {
      const parent = this.head
      const nextSlot = parent.header.timestamp + SLOT
      const timestamp = Math.max(nextSlot, Math.ceil(this.clock / SLOT) * SLOT) + (index === 0 ? skipSlots * SLOT : 0)
      const included: Transaction[] = []
      const outcomes = new Map<string, Outcome>()
      let state = parent.state
      for (const transaction of this.accepted) {
        // java-tron compares the expiration with the slot after the parent block, not with the time of
        // the new block. So after skipped slots a block can be later than the expiration.
        if (transaction.block !== undefined || transaction.lost || transaction.raw.expiration < nextSlot) continue
        try {
          const done = execute(state, transaction, timestamp)
          state = done.state
          outcomes.set(transaction.id, done.outcome)
          included.push(transaction)
        } catch (error) {
          if (!(error instanceof Refusal)) throw error
        }
      }
      this.addBlock(timestamp, included, outcomes, state)
      for (const transaction of included) transaction.block = this.head.header.number
      this.clock = Math.max(this.clock, timestamp)
    }
  }

  solidify(number: number = this.head.header.number): void {
    if (!Number.isInteger(number) || number < this.solidNumber || number > this.head.header.number) {
      throw new RangeError(`solidify: give a block number from ${this.solidNumber} (solid now) to ${this.head.header.number} (newest)`)
    }
    this.solidNumber = number
  }

  setTime(time: number): void {
    if (!Number.isSafeInteger(time) || time < this.clock) throw new RangeError(`setTime: give milliseconds, not before ${this.clock}`)
    this.clock = time
  }

  lag(blocks: number): void {
    if (!Number.isInteger(blocks) || blocks < 0 || blocks > this.head.header.number) throw new RangeError(`lag: give a number of blocks from 0 to ${this.head.header.number}`)
    this.lagBlocks = blocks
  }

  view(solid = false): View {
    const newest = this.head.header.number - this.lagBlocks
    const blocks = this.blocks.slice(0, (solid ? Math.min(this.solidNumber, newest) : newest) + 1)
    const head = blocks[blocks.length - 1]!
    const waiting: View['waiting'] = new Map()
    let state = head.state
    if (solid) return { blocks, head, state, waiting }
    for (const transaction of this.accepted) {
      const visibleInBlock = transaction.block !== undefined && transaction.block <= head.header.number
      if (visibleInBlock || transaction.raw.expiration <= head.header.timestamp) continue
      const entry: { transaction: Transaction; outcome?: Outcome } = { transaction }
      try {
        const done = execute(state, transaction, head.header.timestamp)
        state = done.state
        entry.outcome = done.outcome
      } catch (error) {
        if (!(error instanceof Refusal)) throw error
      }
      waiting.set(transaction.id, entry)
    }
    return { blocks, head, state, waiting }
  }

  /** The header a node puts on a transaction that it builds. */
  draft(contract: Contract, feeLimit: number, memo = '', head = this.visibleHead): Transaction {
    return makeTransaction({
      refBlockBytes: head.id.slice(12, 16),
      refBlockHash: head.id.slice(16, 32),
      expiration: head.header.timestamp + 60_000,
      memo,
      contract,
      // The clock stands still between two calls. One millisecond more each time keeps the ids different.
      timestamp: this.clock + this.created++,
      feeLimit,
    })
  }

  accept(transaction: Transaction, lost = false): void {
    this.seenIds.add(transaction.id)
    this.accepted.push(lost ? { ...transaction, lost } : transaction)
  }

  /** The checks of java-tron Wallet.broadcastTransaction and Manager.pushTransaction, in their order. */
  broadcast(transaction: Transaction, lost = false): void {
    const { id, raw, signatures } = transaction
    const { contract } = raw
    for (const signature of signatures) {
      const size = signature.length / 2
      if (size < 65 || size > 68) throw badSignature(`Signature size is ${size}`)
    }
    if (this.txIdCache) {
      if (this.seenIds.has(id)) throw new Refusal('DUP_TRANSACTION_ERROR', 'Transaction already exists.')
      this.seenIds.add(id)
    }
    if (!contract) throw invalid('No contract!')
    const { blocks, head, state, waiting } = this.view()
    const headTime = head.header.timestamp
    const expired = new Refusal('TRANSACTION_EXPIRATION_ERROR', 'Transaction expired')
    if (raw.expiration < headTime + SLOT) throw expired

    if (signatures.length === 0) throw badSignature('miss sig or contract')
    if (contract.permissionId !== 0 && contract.permissionId !== 2) throw badSignature("permission isn't exit")
    const problem = signatureProblem(transaction)
    if (problem) throw badSignature(problem)

    const reference = blocks.findLast((block) => block.id.slice(12, 16) === raw.refBlockBytes)
    if (reference?.id.slice(16, 32) !== raw.refBlockHash) throw new Refusal('TAPOS_ERROR', 'Tapos check error.')
    const size = bandwidthOf(transaction) + RESULT_BYTES
    if (size > MAX_TRANSACTION_BYTES) throw tooBig(`Too big transaction with result, TxId ${id}, the size is ${size} bytes, maxTxSize ${MAX_TRANSACTION_BYTES}`)
    if (raw.expiration > headTime + DAY) throw expired
    if (waiting.has(id) || blocks.some((block) => block.outcomes.has(id))) {
      throw new Refusal('DUP_TRANSACTION_ERROR', 'Dup transaction.')
    }
    execute(state, transaction, headTime)
    this.accept(transaction, lost)
  }

  addTransfer(token: 'TRX' | 'USDT', from: string, to: string, amount: bigint, result: NonNullable<Transaction['injected']>): Transaction {
    const base = { owner: from, permissionId: 0 }
    const contract: Contract = token === 'TRX'
      ? { ...base, type: 'TransferContract', target: to, amount: Number(amount), data: '' }
      : { ...base, type: 'TriggerSmartContract', target: USDT_ADDRESS, amount: 0, data: TRANSFER + word(to) + word(amount) }
    // A limit of 10,000 energy pays for no transfer.
    const feeLimit = token === 'TRX' ? 0 : result === 'OUT_OF_ENERGY' ? 1 * TRX : 30 * TRX
    // Somebody else sends it through another node, so the lag of this one does not matter.
    const { raw } = this.draft(contract, feeLimit, '', this.head)
    const transaction = makeTransaction(raw, ['0'.repeat(130)], { injected: result })
    this.accept(transaction)
    return transaction
  }
}

