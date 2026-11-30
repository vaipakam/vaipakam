/**
 * Compile-time checks that the contract structs alpha05 takes from shared
 * packages match the compiled ABI (#4096). These types are written in
 * `@vaipakam/lib`, which other apps share, so alpha05 cannot derive them;
 * instead each is pinned here, both ways, to the struct the call takes. A
 * contract change to one of them fails alpha05's typecheck on this file.
 */
import type { SignedOfferMessage } from '@vaipakam/lib/signedOfferSet';
import type { directAuth } from '@vaipakam/lib/protectedAccountView';
import type { SignedOfferStruct, VaultProtectionAuth } from './contractStructs';

/** `true` when `T` is `any`, which would make every comparison pass. */
type IsAny<T> = 0 extends 1 & T ? true : false;

/** `true` only when `A` and `B` accept exactly the same values (never for `any`). */
type Same<A, B> = IsAny<A> extends true ? false : IsAny<B> extends true ? false : [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/** Resolves only for `true`, so a mismatch is a compile error here. */
type Holds<T extends true> = T;

export type StructChecks = [
  Holds<Same<SignedOfferMessage, SignedOfferStruct>>,
  Holds<Same<ReturnType<typeof directAuth>, VaultProtectionAuth>>,
];
