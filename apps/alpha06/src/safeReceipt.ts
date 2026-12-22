import {
  decodeFunctionData,
  keccak256,
  parseAbi,
  stringToHex,
  type Address,
  type EIP1193Provider,
  type Hex,
  type RpcTransactionReceipt,
} from 'viem'

const execution = parseAbi([
  'function execTransaction(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,bytes signatures)',
])
const success = keccak256(stringToHex('ExecutionSuccess(bytes32,uint256)'))
const failure = keccak256(stringToHex('ExecutionFailure(bytes32,uint256)'))

// SafeAppProvider aliases transactionHash to the proposal hash. Expose the
// single CALL's participants and outcome to the app, retaining the original
// logs (including the chain transaction hash) for protocol event verification.
export async function safeReceipt(raw: EIP1193Provider, safe: Address, hash: Hex, receipt: RpcTransactionReceipt) {
  const matches = (address?: string | null) => address?.toLowerCase() === safe.toLowerCase()
  const invalid = 'Could not verify Safe execution. Check your Safe activity before retrying.'
  if (receipt.transactionHash !== hash || !matches(receipt.to)) throw Error(invalid)
  const tx = await raw.request({ method: 'eth_getTransactionByHash', params: [hash] })
  if (!tx || !matches(tx.to) || tx.blockHash !== receipt.blockHash) throw Error(invalid)
  const {
    args: [to, , , operation],
  } = decodeFunctionData({ abi: execution, data: tx.input })
  if (operation !== 0) throw Error(invalid)
  let status = receipt.status
  if (status === '0x1') {
    const event = receipt.logs.find(({ address, topics, data }) => {
      if (!matches(address) || (topics[0] !== success && topics[0] !== failure)) return false
      // Safe 1.4 indexes txHash. Earlier versions put it in the first data word.
      return (topics[1] ?? data.slice(0, 66)).toLowerCase() === hash.toLowerCase()
    })
    if (!event) throw Error(invalid)
    if (event.topics[0] === failure) status = '0x0'
  }
  return { ...receipt, from: safe, to, status }
}
