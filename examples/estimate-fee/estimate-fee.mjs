// What will this USDT transfer cost, and can the sender pay for it? Reads only, signs and sends nothing.
// Answers https://github.com/tronprotocol/tronweb/issues/360 with calls that every public node has.

const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const SIGNATURE_BYTES = 67 // 65 bytes and their protobuf header, for a wallet with one key
const RESULT_BYTES = 64 // java-tron counts them for every transaction

/** Bytes of bandwidth. `rawDataHex` is `raw_data_hex` of the unsigned transaction. */
export function bandwidthOf(rawDataHex) {
  const raw = rawDataHex.length / 2
  const header = raw < 128 ? 2 : raw < 16_384 ? 3 : 4
  return header + raw + SIGNATURE_BYTES + RESULT_BYTES
}

/** The fee in sun (1 TRX = 1,000,000 sun) and how the transfer will end. All numbers come from the node. */
export function feeOf({ energy, bandwidth, resources, balance, energyPrice, bandwidthPrice, feeLimit }) {
  const left = (limit = 0, used = 0) => Math.max(limit - used, 0)
  // Bandwidth is all or nothing: one of the two sources must cover the whole transaction.
  const hasBandwidth = left(resources.NetLimit, resources.NetUsed) >= bandwidth || left(resources.freeNetLimit, resources.freeNetUsed) >= bandwidth
  const bandwidthSun = hasBandwidth ? 0 : bandwidth * bandwidthPrice
  // Energy is not: what the wallet has is used first, and TRX is burned for the rest.
  const ownEnergy = left(resources.EnergyLimit, resources.EnergyUsed)
  const missingEnergy = Math.max(energy - ownEnergy, 0)
  const energySun = missingEnergy * energyPrice

  let ending = 'SUCCESS'
  if (balance < bandwidthSun) ending = 'BANDWITH_ERROR' // the node refuses it. The spelling is TRON's
  else if (balance < bandwidthSun + energySun || feeLimit < energy * energyPrice) ending = 'OUT_OF_ENERGY' // it fails and can still cost TRX
  return { energy, missingEnergy, bandwidth, energySun, bandwidthSun, totalSun: energySun + bandwidthSun, ending }
}

/** Throws "REVERT opcode executed" when the transfer would fail, for example without enough USDT. */
export async function estimateUsdtFee(tronWeb, { from, to, units, feeLimit = 30_000_000 }) {
  const call = [USDT, 'transfer(address,uint256)', { feeLimit }, [{ type: 'address', value: to }, { type: 'uint256', value: units }], from]
  const { energy_used: energy } = await tronWeb.transactionBuilder.triggerConstantContract(...call)
  const { transaction } = await tronWeb.transactionBuilder.triggerSmartContract(...call)
  const parameters = await tronWeb.trx.getChainParameters()
  const price = (name) => parameters.find(({ key }) => key === name).value
  return feeOf({
    energy,
    bandwidth: bandwidthOf(transaction.raw_data_hex),
    resources: await tronWeb.trx.getAccountResources(from),
    balance: await tronWeb.trx.getUnconfirmedBalance(from),
    energyPrice: price('getEnergyFee'),
    bandwidthPrice: price('getTransactionFee'),
    feeLimit,
  })
}
