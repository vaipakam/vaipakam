/**
 * Struct types derived from the compiled ABI (#4096).
 *
 * A struct the app builds for a contract call is typed from the facet's
 * generated typed module (`./typed/<Facet>.ts`, see
 * `scripts/gen-typed-abis.mjs`), never by hand: a field the contract adds,
 * drops or renames is then a compile error at the place that builds it,
 * where a hand-typed interface compiled and the encoding failed at run time.
 */
import type { Abi, AbiStateMutability, ContractFunctionArgs, ContractFunctionName, ContractFunctionReturnType } from 'viem';

/** The TypeScript value of argument `index` of `fn` on `abi`, as viem
 *  encodes it (viem's `AbiParametersToPrimitiveTypes` over the inputs). */
export type ArgOf<
  abi extends Abi,
  fn extends ContractFunctionName<abi, AbiStateMutability>,
  index extends number,
> = ContractFunctionArgs<abi, AbiStateMutability, fn> extends infer A extends readonly unknown[] ? A[index] : never;

/** The whole argument list of `fn` on `abi`. Check a literal argument list
 *  with `satisfies ArgsOf<...>` where the call itself is typed loosely (a
 *  batch step, an `Abi`-typed call). */
export type ArgsOf<abi extends Abi, fn extends ContractFunctionName<abi, AbiStateMutability>> = ContractFunctionArgs<abi, AbiStateMutability, fn>;

/** What `fn` on `abi` returns, as viem decodes it: read a simulated or
 *  called result through this, never through a hand-written cast. */
export type ReturnOf<abi extends Abi, fn extends ContractFunctionName<abi, AbiStateMutability>> = ContractFunctionReturnType<abi, AbiStateMutability, fn>;

/** The element type of an array argument. */
export type ElementOf<T> = T extends readonly (infer E)[] ? E : never;
