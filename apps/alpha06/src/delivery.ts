import { decodeErrorResult, isAddressEqual, isHex, parseAbi, type Address } from 'viem'
import { extractRevertData } from '@vaipakam/lib/revertData'

const errors = parseAbi(['error TokenDeliveryShort(address token,uint256 requested,uint256 received)'])

// Only a simulation may offer a smaller minimum. A second simulation must
// succeed with that exact minimum, and the user must review it before sending.
export async function delivery<T>(asset:Address, amount:bigint, simulate:(least:bigint)=>Promise<T>) {
  try {
    return {simulation:await simulate(amount),least:amount}
  } catch (error) {
    const data = extractRevertData(error)
    if (!isHex(data)) throw error
    const [token,requested,received] = decodeErrorResult({abi:errors,data}).args
    if (!isAddressEqual(asset,token) || requested!==amount || received<=0n || received>=amount) throw error
    return {simulation:await simulate(received),least:received}
  }
}
