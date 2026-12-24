import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { broadcast, BROADCAST, NodeError, NotSupported, parseTransaction, PATHS, printRefusal, read } from './api'
import { Chain, emptyAccount, Refusal, type State } from './chain'
import { toHexAddress } from './codec'
import { USDT_ADDRESS, ZERO_ADDRESS } from './usdt'

export interface AccountOptions {
  /** TRX as a decimal text, for example '12.5'. An account without `trx`, `energy` or `bandwidth` is not activated. */
  trx?: string
  /** USDT as a decimal text. */
  usdt?: string
  /** Energy from staking or renting. */
  energy?: number
  /** Bandwidth from staking. The 600 free bandwidth come on top. */
  bandwidth?: number
}

export interface MockNodeOptions {
  /** Default 0: any free port. */
  port?: number
  /** Default 127.0.0.1, so other machines cannot reach the mock. */
  host?: string
  /** Time of the newest block in milliseconds. Default: the time of the start. */
  now?: number
  accounts?: Record<string, AccountOptions>
  /** Default true, as seen on nile.trongrid.io: a transaction ID that was sent before gets DUP_TRANSACTION_ERROR, also when it was refused. */
  txIdCache?: boolean
}

/** What a new chain starts with. */
export type StartOptions = Pick<MockNodeOptions, 'now' | 'accounts'>

export const FAULT_TYPES = ['timeout_after_accept', 'timeout_before_accept', 'http_429', 'http_503', 'server_busy', 'duplicate', 'drop_after_accept', 'empty'] as const
export type FaultType = (typeof FAULT_TYPES)[number]
const BROADCAST_ONLY: readonly FaultType[] = ['timeout_after_accept', 'server_busy', 'duplicate', 'drop_after_accept']

export interface Fault {
  type: FaultType
  /** How many requests get this fault. Default 1. */
  times?: number
}

export interface TransferOptions {
  token: 'TRX' | 'USDT'
  from: string
  to: string
  /** Decimal text, for example '25.5'. */
  amount: string
  /** Default SUCCESS. The other two are for USDT only. */
  result?: 'SUCCESS' | 'REVERT' | 'OUT_OF_ENERGY'
}

export interface RecordedRequest {
  method: string
  path: string
  body: Record<string, unknown>
  /** HTTP status of the answer, or null when the fault gave no answer. */
  status: number | null
  fault?: FaultType
}

export interface MockNode {
  /** Use it as TronWeb fullHost or as the endpoint of a tronpy HTTPProvider. */
  readonly url: string
  /** Every request to the node, oldest first. Control calls are not in it. */
  readonly requests: readonly RecordedRequest[]
  /** Adds blocks. `skipSlots` leaves 3-second slots empty before the first of them. */
  mine(count?: number, options?: { skipSlots?: number }): void
  /** Makes blocks up to this number final for /walletsolidity. Default: the newest block. */
  solidify(blockNumber?: number): void
  /** Moves the clock forward. The next block is not earlier than this. */
  setTime(ms: number): void
  /** A transfer by somebody else, for the next block. A sender without enough money gets it from the mock. */
  addTransfer(transfer: TransferOptions): { txid: string }
  /** The next requests to this path fail in this way. Several faults on one path wait in line. */
  fault(path: string, fault: Fault): void
  /** The node answers as if it had not received the newest blocks. 0 ends it. */
  lag(blocks: number): void
  /** Back to the start: new chain, no faults, no recorded requests. */
  reset(options?: StartOptions): void
  close(): Promise<void>
}

type Json = Record<string, unknown>
const CONTROL_FIELDS: Record<string, string[]> = {
  mine: ['count', 'skipSlots'],
  solidify: ['blockNumber'],
  time: ['ms'],
  lag: ['blocks'],
  transfer: ['token', 'from', 'to', 'amount', 'result'],
  fault: ['path', 'type', 'times'],
  reset: ['now', 'accounts'],
}
const MAX_BODY = 4 * 1024 * 1024
const ONE_DAY = 24 * 60 * 60 * 1000

// Real text of api.trongrid.io on 2026-12-24.
const RATE_LIMIT = {
  Error: 'request credit rate exceeded the allowed_credit(300 credits/s), and the query server is suspended for 5 s. To obtain higher request quotas and a more stable service, it is recommended to authenticate with an API Key. Please refer to the documentation: https://developers.tron.network/reference/select-network#how-to-get-an-api-key',
}

function units(amount: unknown, name: string): bigint {
  const match = typeof amount === 'string' && /^(\d+)(?:\.(\d{1,6}))?$/.exec(amount)
  if (!match) throw new TypeError(`${name}: give a decimal text with at most 6 decimals, for example '12.5'`)
  return BigInt(match[1]! + (match[2] ?? '').padEnd(6, '0'))
}

// More than exists, and small enough that no balance can pass the uint256 of the contract.
const MAX_USDT = 1_000_000_000_000n

function usdtUnits(amount: unknown, name: string): bigint {
  const value = units(amount, name)
  if (value > MAX_USDT * 1_000_000n) throw new RangeError(`${name}: at most ${MAX_USDT} USDT`)
  return value
}

/** A typing error in a name must not pass without a word. */
function onlyKnown(object: object, known: readonly string[], place: string): void {
  const unknown = Object.keys(object).find((name) => !known.includes(name))
  if (unknown !== undefined) throw new TypeError(`${place}: unknown field ${unknown}. It takes: ${known.join(', ') || 'nothing'}`)
}

function trxUnits(amount: unknown, name: string): bigint {
  const sun = units(amount, name)
  if (sun > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError(`${name}: at most ${Number.MAX_SAFE_INTEGER / 1e6} TRX`)
  return sun
}

function resource(amount: unknown, name: string): number {
  if (!Number.isSafeInteger(amount) || (amount as number) < 0) throw new TypeError(`${name}: give a whole number, 0 or more`)
  return amount as number
}

function hexAddress(address: unknown, name: string): string {
  const hex = toHexAddress(address)
  if (!hex) throw new TypeError(`${name}: ${String(address)} is not a TRON address`)
  return hex
}

function startState(accounts: Record<string, AccountOptions>, now: number): State {
  const state: State = { accounts: new Map([[USDT_ADDRESS, { ...emptyAccount(now), contract: true }]]), usdt: new Map() }
  for (const [address, account] of Object.entries(accounts)) {
    onlyKnown(account, ['trx', 'usdt', 'energy', 'bandwidth'], `account ${address}`)
    const { trx, usdt, energy, bandwidth } = account
    const hex = hexAddress(address, 'accounts')
    if (usdt !== undefined) state.usdt.set(hex, usdtUnits(usdt, 'usdt'))
    if (trx === undefined && energy === undefined && bandwidth === undefined) continue
    state.accounts.set(hex, {
      ...emptyAccount(now),
      balance: Number(trxUnits(trx ?? '0', 'trx')),
      energyLimit: resource(energy ?? 0, 'energy'),
      netLimit: resource(bandwidth ?? 0, 'bandwidth'),
    })
  }
  return state
}

/** Real nodes take //wallet/getblock, but not wallet/getblock/. */
const normalizePath = (path: string): string => path.replace(/^\/+/, '')

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY) throw new NodeError(`body size is too big, the limit is ${MAX_BODY}`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** In a query everything is text. */
const QUERY_NUMBERS = new Set(['num', 'amount', 'fee_limit', 'call_value', 'Permission_id'])

function parseBody(text: string, query: URLSearchParams): Json {
  if (text.trim() === '') return Object.fromEntries([...query].map(([name, value]) => [name, QUERY_NUMBERS.has(name) && /^-?\d+$/.test(value) ? Number(value) : value]))
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {}
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new NodeError('INVALID JSON body')
  return body as Json
}

function send(response: ServerResponse, status: number, answer: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json;charset=utf-8' }).end(JSON.stringify(answer) + '\n')
}

export async function startMockNode(options: MockNodeOptions = {}): Promise<MockNode> {
  const { port = 0, host = '127.0.0.1', txIdCache = true } = options
  let start: StartOptions = { now: options.now, accounts: options.accounts }
  const requests: RecordedRequest[] = []
  const faults = new Map<string, { type: FaultType; left: number }[]>()

  const newChain = ({ now = Date.now(), accounts = {} }: StartOptions): Chain => {
    if (!Number.isSafeInteger(now) || now < ONE_DAY) throw new RangeError('now: give a time in milliseconds')
    return new Chain(now, startState(accounts, now), txIdCache)
  }
  let chain = newChain(start)

  const control = {
    mine(count = 1, { skipSlots = 0 }: { skipSlots?: number } = {}): void {
      if (!Number.isInteger(count) || count < 1) throw new RangeError('mine: count must be 1 or more')
      if (!Number.isInteger(skipSlots) || skipSlots < 0) throw new RangeError('mine: skipSlots must be 0 or more')
      chain.mine(count, skipSlots)
    },
    solidify: (blockNumber?: number): void => chain.solidify(blockNumber),
    setTime: (ms: number): void => chain.setTime(ms),
    lag: (blocks: number): void => chain.lag(blocks),
    addTransfer({ token, from, to, amount, result = 'SUCCESS' }: TransferOptions): { txid: string } {
      if (token !== 'TRX' && token !== 'USDT') throw new TypeError("addTransfer: token is 'TRX' or 'USDT'")
      if (!['SUCCESS', 'REVERT', 'OUT_OF_ENERGY'].includes(result)) throw new TypeError("addTransfer: result is 'SUCCESS', 'REVERT' or 'OUT_OF_ENERGY'")
      if (token === 'TRX' && result !== 'SUCCESS') throw new TypeError(`addTransfer: a TRX transfer runs no contract, so it cannot end with ${result}`)
      const [owner, target] = [hexAddress(from, 'from'), hexAddress(to, 'to')]
      const value = token === 'TRX' ? trxUnits(amount, 'amount') : usdtUnits(amount, 'amount')
      if (token === 'TRX' && (value === 0n || owner === target)) throw new RangeError('addTransfer: a TRX transfer needs an amount above 0 and two different addresses')
      if (target === ZERO_ADDRESS && result !== 'REVERT') throw new RangeError('addTransfer: USDT refuses transfers to the zero address, so the result can only be REVERT')
      return { txid: chain.addTransfer(token, owner, target, value, result).id }
    },
    fault(path: string, { type, times = 1 }: Fault): void {
      const name = normalizePath(path)
      if (!PATHS.includes(name)) throw new TypeError(`fault: ${path} is not a path of this mock. It has: ${PATHS.join(', ')}`)
      if (!FAULT_TYPES.includes(type)) throw new TypeError(`fault: type is one of ${FAULT_TYPES.join(', ')}`)
      if (name !== BROADCAST && BROADCAST_ONLY.includes(type)) throw new TypeError(`fault: ${type} works only on ${BROADCAST}`)
      if (!Number.isInteger(times) || times < 1) throw new RangeError('fault: times must be 1 or more')
      faults.set(name, [...(faults.get(name) ?? []), { type, left: times }])
    },
    reset(options: StartOptions = {}): void {
      const next = { ...start, ...options }
      chain = newChain(next)
      start = next
      requests.length = 0
      faults.clear()
    },
  }

  function takeFault(path: string): FaultType | undefined {
    const [first, ...rest] = faults.get(path) ?? []
    if (!first) return undefined
    first.left -= 1
    if (first.left === 0) faults.set(path, rest)
    return first.type
  }

  /** The status and answer, or undefined when the client gets no answer. */
  function answerNode(path: string, params: Json, fault: FaultType | undefined): { status: number; answer: unknown } | undefined {
    const visible = String(params.visible) === 'true'
    if (fault === 'http_429') return { status: 429, answer: RATE_LIMIT }
    if (fault === 'http_503') return { status: 503, answer: { Error: 'Service Unavailable' } }
    if (fault === 'empty') return { status: 200, answer: {} }
    if (fault === 'timeout_before_accept') return undefined
    if (path !== BROADCAST) return { status: 200, answer: read(chain, path, params, visible) }
    if (fault === 'server_busy') {
      return { status: 200, answer: printRefusal(new Refusal('SERVER_BUSY', 'Server busy.'), parseTransaction(params, visible).id, visible) }
    }
    const answer = broadcast(chain, params, visible, fault === 'drop_after_accept')
    if (fault === 'timeout_after_accept') return undefined
    if (fault === 'duplicate' && answer.result) {
      return { status: 200, answer: printRefusal(new Refusal('DUP_TRANSACTION_ERROR', 'Transaction already exists.'), answer.txid as string, visible) }
    }
    return { status: 200, answer }
  }

  function answerControl(method: string, action: string, body: Json): { status: number; answer: unknown } {
    if (method === 'GET' && action === 'requests') return { status: 200, answer: requests }
    if (method !== 'POST') return { status: 405, answer: { Error: 'Use POST, or GET /__mock/requests' } }
    try {
      if (Object.hasOwn(CONTROL_FIELDS, action)) onlyKnown(body, CONTROL_FIELDS[action]!, action)
      const actions: Record<string, () => unknown> = {
        mine: () => control.mine(body.count as number | undefined, { skipSlots: body.skipSlots as number | undefined }),
        solidify: () => control.solidify(body.blockNumber as number | undefined),
        time: () => control.setTime(body.ms as number),
        lag: () => control.lag(body.blocks as number),
        transfer: () => control.addTransfer(body as unknown as TransferOptions),
        fault: () => control.fault(String(body.path), body as unknown as Fault),
        reset: () => control.reset(body as StartOptions),
      }
      if (!Object.hasOwn(actions, action)) return { status: 404, answer: { Error: `Unknown control call. There are: ${Object.keys(actions).join(', ')}, requests` } }
      return { status: 200, answer: actions[action]!() ?? { ok: true } }
    } catch (error) {
      return { status: 400, answer: { Error: (error as Error).message } }
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const method = request.method ?? 'GET'
    const [pathname = '', ...query] = (request.url ?? '/').split('?')
    const path = normalizePath(pathname)
    const record: RecordedRequest = { method, path, body: {}, status: null }
    const isControl = path.startsWith('__mock/')
    if (!isControl) requests.push(record)
    let reply: { status: number; answer: unknown } | undefined
    try {
      const body = parseBody(await readBody(request), new URLSearchParams(query.join('?')))
      record.body = body
      if (isControl) {
        reply = answerControl(method, path.slice('__mock/'.length), body)
      } else if (!PATHS.includes(path)) {
        throw new NotSupported(`tron-mock-node does not have ${path}. It has: ${PATHS.join(', ')}`)
      } else {
        const fault = takeFault(path)
        if (fault) record.fault = fault
        reply = answerNode(path, body, fault)
      }
    } catch (error) {
      if (error instanceof NodeError) reply = { status: isControl ? 400 : 200, answer: { Error: error.message } }
      else if (error instanceof NotSupported) reply = { status: 501, answer: { Error: error.message } }
      else reply = { status: 500, answer: { Error: `Bug in tron-mock-node: ${(error as Error).stack}` } }
    }
    // Without a reply the request stays open until the client gives up or close() ends it.
    if (!reply) return
    record.status = reply.status
    send(response, reply.status, reply.answer)
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(() => response.destroy())
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const { port: boundPort } = server.address() as AddressInfo

  let closing: Promise<void> | undefined
  return {
    ...control,
    url: `http://${host.includes(':') ? `[${host}]` : host}:${boundPort}`,
    requests,
    close: () => (closing ??= new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })),
  }
}
