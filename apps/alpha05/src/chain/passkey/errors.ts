/** A refusal in the passkey account's own words, with an EIP-1193 code. */
export class PasskeyRefusal extends Error {
  readonly code: number;
  constructor(message: string, code = 4100) {
    super(message);
    this.name = 'PasskeyRefusal';
    this.code = code;
  }
}
