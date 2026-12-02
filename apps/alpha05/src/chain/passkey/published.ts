/**
 * #4203 — the published contracts a passkey account is built from, pinned
 * (Security condition C1).
 *
 * A passkey account is an existing reviewed open-source smart account,
 * deployed unchanged: this app writes no contract code. Every contract below
 * is the published release at its canonical address, and the app accepts a
 * network for passkey accounts only when the code at each address hashes to
 * the figure here (read at setup and before every adoption, `pinnedCodeOk`).
 * The hashes were read on all six networks and the three testnets on
 * 2026-12-02 and are the same everywhere; the reviews of each release are
 * cited in the private build design.
 *
 * Releases: Safe 1.4.1 (L2 singleton, proxy factory, MultiSend and
 * MultiSendCallOnly), the Safe 4337 module 0.3.0 (EntryPoint v0.7 only) and
 * the Safe passkey module 0.2.1 (shared WebAuthn signer and its fallback
 * P-256 verifier). No EntryPoint v0.6 module, and no v0.8 until an audited
 * module exists for it.
 *
 * The ABIs here are the published functions this app calls, written from
 * the contracts' own sources: these contracts are not Vaipakam's and are not
 * in the generated ABI bundle.
 */
import { keccak256, parseAbi, type PublicClient } from 'viem';

type Hex = `0x${string}`;

export interface PinnedContract {
  address: Hex;
  codeHash: Hex;
}

/** Every contract the account depends on, by role. */
export const PINNED = {
  entryPoint: { address: '0x0000000071727De22E5E9d8BAf0edAc6f37da032', codeHash: '0x8db5ff695839d655407cc8490bb7a5d82337a86a6b39c3f0258aa6c3b582fc58' },
  safeSingleton: { address: '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762', codeHash: '0xb1f926978a0f44a2c0ec8fe822418ae969bd8c3f18d61e5103100339894f81ff' },
  proxyFactory: { address: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67', codeHash: '0x50c3cdc4074750a7a974204a716c999edd37482f907608d960b2b025ee0b3317' },
  module4337: { address: '0x75cf11467937ce3F2f357CE24ffc3DBF8fD5c226', codeHash: '0x2aea997c4e3cf0e2f333025372e219abcfde81c21fc2f8fb066414a5685dd3e0' },
  moduleSetup: { address: '0x2dd68b007B46fBe91B9A7c3EDa5A7a1063cB5b47', codeHash: '0xaf2d170bb766d2773c3fa88717f5b3599827478074d3767d1dee55e5c2f3fbcb' },
  multiSend: { address: '0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526', codeHash: '0x0e4f7fc66550a322d1e7688e181b75e217e662a4f3f4d6a29b22bc61217c4b77' },
  multiSendCallOnly: { address: '0x9641d764fc13c8B624c04430C7356C1C7C8102e2', codeHash: '0xecd5bd14a08c5d2122379900b2f272bdf107a7e92423c10dd5fe3254386c9939' },
  sharedSigner: { address: '0x94a4F6affBd8975951142c3999aEAB7ecee555c2', codeHash: '0xeaa32d0280053e2feea48a7c3fa15a535cd07c23ff60c9469cfa1999533e9332' },
  fallbackVerifier: { address: '0xA86e0054C51E4894D88762a017ECc5E5235f5DBA', codeHash: '0xa493dea44e0b8e3b88da6da9fe4447abeefef94ab58ae0b2e001504a38203e80' },
} as const satisfies Record<string, PinnedContract>;

export type PinnedRole = keyof typeof PINNED;

/** The runtime code hash of every account proxy the pinned factory creates
 *  (its code is the same for every account; the singleton is in storage). */
export const SAFE_PROXY_CODE_HASH: Hex = '0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c';

/** The pinned factory's `proxyCreationCode()`, so the app derives an
 *  account's address itself (C9). Its hash is checked in the tests against
 *  the factory's own answer. */
export const SAFE_PROXY_CREATION_CODE: Hex =
  '0x608060405234801561001057600080fd5b506040516101e63803806101e68339818101604052602081101561003357600080fd5b8101908080519060200190929190505050600073ffffffffffffffffffffffffffffffffffffffff168173ffffffffffffffffffffffffffffffffffffffff1614156100ca576040517f08c379a00000000000000000000000000000000000000000000000000000000081526004018080602001828103825260228152602001806101c46022913960400191505060405180910390fd5b806000806101000a81548173ffffffffffffffffffffffffffffffffffffffff021916908373ffffffffffffffffffffffffffffffffffffffff1602179055505060ab806101196000396000f3fe608060405273ffffffffffffffffffffffffffffffffffffffff600054167fa619486e0000000000000000000000000000000000000000000000000000000060003514156050578060005260206000f35b3660008037600080366000845af43d6000803e60008114156070573d6000fd5b3d6000f3fea264697066735822122003d1488ee65e08fa41e58e888a9865554c535f2c77126a82cb4c0f917f31441364736f6c63430007060033496e76616c69642073696e676c65746f6e20616464726573732070726f7669646564';

/** The P-256 precompile (RIP-7212) every one of the six networks answers. */
export const P256_PRECOMPILE: Hex = '0x0000000000000000000000000000000000000100';

/** The shared signer's verifier choice: the precompile first, the pinned
 *  fallback verifier when the precompile does not answer (C2: a network that
 *  ever drops the precompile still verifies, at the fallback's cost). The
 *  passkey module packs it as `uint176(precompile) << 160 | fallback`. */
export const VERIFIERS: bigint = (BigInt(P256_PRECOMPILE) << 160n) | BigInt(PINNED.fallbackVerifier.address);

export const SAFE_ABI = parseAbi([
  'function setup(address[] _owners, uint256 _threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)',
  'function getStorageAt(uint256 offset, uint256 length) view returns (bytes)',
  'function nonce() view returns (uint256)',
  'function isOwner(address owner) view returns (bool)',
  'function addOwnerWithThreshold(address owner, uint256 _threshold)',
]);

export const PROXY_FACTORY_ABI = parseAbi([
  'function createProxyWithNonce(address _singleton, bytes initializer, uint256 saltNonce) returns (address proxy)',
  'function proxyCreationCode() pure returns (bytes)',
]);

export const MODULE_SETUP_ABI = parseAbi(['function enableModules(address[] modules)']);

export const MULTI_SEND_ABI = parseAbi(['function multiSend(bytes transactions) payable']);

export const SHARED_SIGNER_ABI = parseAbi([
  'struct Signer { uint256 x; uint256 y; uint176 verifiers; }',
  'function configure(Signer signer)',
  'function getConfiguration(address account) view returns (Signer signer)',
  'function isValidSignature(bytes data, bytes signature) view returns (bytes4)',
  'function isValidSignature(bytes32 message, bytes signature) view returns (bytes4)',
]);

export const MODULE_4337_ABI = parseAbi([
  'function executeUserOp(address to, uint256 value, bytes data, uint8 operation)',
  'function executeUserOpWithErrorString(address to, uint256 value, bytes data, uint8 operation)',
  'function domainSeparator() view returns (bytes32)',
  'struct PackedUserOperation { address sender; uint256 nonce; bytes initCode; bytes callData; bytes32 accountGasLimits; uint256 preVerificationGas; bytes32 gasFees; bytes paymasterAndData; bytes signature; }',
  'function getOperationHash(PackedUserOperation userOp) view returns (bytes32)',
]);

export const ENTRY_POINT_ABI = parseAbi([
  'struct PackedUserOperation { address sender; uint256 nonce; bytes initCode; bytes callData; bytes32 accountGasLimits; uint256 preVerificationGas; bytes32 gasFees; bytes paymasterAndData; bytes signature; }',
  'function handleOps(PackedUserOperation[] ops, address beneficiary)',
  'function getNonce(address sender, uint192 key) view returns (uint256)',
  'function getUserOpHash(PackedUserOperation userOp) view returns (bytes32)',
  'function balanceOf(address account) view returns (uint256)',
  'event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)',
  'event UserOperationRevertReason(bytes32 indexed userOpHash, address indexed sender, uint256 nonce, bytes revertReason)',
  'event AccountDeployed(bytes32 indexed userOpHash, address indexed sender, address factory, address paymaster)',
  'error FailedOp(uint256 opIndex, string reason)',
  'error FailedOpWithRevert(uint256 opIndex, string reason, bytes inner)',
]);

/** Which pinned contract is missing or differs on a network; empty when all
 *  match. A read that fails counts as a mismatch: the network is not offered
 *  for passkey accounts until it can be checked. */
export async function pinnedCodeMismatches(c: Pick<PublicClient, 'getCode'>): Promise<PinnedRole[]> {
  const roles = Object.keys(PINNED) as PinnedRole[];
  const found = await Promise.all(
    roles.map((r) =>
      c
        .getCode({ address: PINNED[r].address })
        .then((code) => (code !== undefined && code !== '0x' ? keccak256(code) : null))
        .catch(() => null),
    ),
  );
  return roles.filter((r, i) => found[i]?.toLowerCase() !== PINNED[r].codeHash.toLowerCase());
}
