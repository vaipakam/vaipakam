/**
 * The models these jobs may use, what each costs and how each is asked to
 * run cheaply.
 *
 * A model missing here is refused rather than priced by guess: a job whose
 * cost cannot be worked out cannot be held under the cap.
 *
 * Prices are US dollars per million tokens, the first-party API list prices
 * as of 2026-11-03. The Message Batches API charges half of each figure.
 * Prompt caching is not used by these jobs, so cache prices are not listed.
 */

export interface ModelPrice {
  /** Dollars per million input tokens. */
  readonly input: number;
  /** Dollars per million output tokens (thinking tokens bill as output). */
  readonly output: number;
  /**
   * Where the model charges more past a prompt size: the size, in input
   * tokens, and the prices that apply to the whole request past it.
   */
  readonly longPrompt?: { readonly over: number; readonly input: number; readonly output: number };
}

/**
 * How a job asks the model for the least reasoning: translation and
 * summarising need none. `omit` sends no `thinking` field (the model's own
 * default is already off, or it cannot be turned off).
 */
export type ThinkingOff = 'between_tools' | 'disabled' | 'omit';

export interface ModelProfile {
  readonly price: ModelPrice;
  readonly thinkingOff: ThinkingOff;
  /** Whether `output_config.effort` is accepted. */
  readonly effort: boolean;
}

export const MODELS: Readonly<Record<string, ModelProfile>> = {
  // The default for these jobs: thinking turned off with `between_tools`
  // (the model refuses `disabled`), accepted at effort high or below.
  'claude-sonnet-5-5': {
    price: { input: 2, output: 10 },
    thinkingOff: 'between_tools',
    effort: true,
  },
  // `disabled` is accepted at effort high or below.
  'claude-haiku-5-5': {
    price: {
      input: 0.1,
      output: 0.5,
      longPrompt: { over: 100_000, input: 0.5, output: 2.5 },
    },
    thinkingOff: 'disabled',
    effort: true,
  },
  // Thinking cannot be turned off on this model; low effort keeps it short.
  'claude-opus-5-5': {
    price: { input: 4, output: 20 },
    thinkingOff: 'omit',
    effort: true,
  },
  // The translation script's long-standing default. Runs without thinking
  // unless asked.
  'claude-opus-4-8': {
    price: { input: 5, output: 25 },
    thinkingOff: 'omit',
    effort: true,
  },
};

/** The profile for `model`, or an error naming the models that are priced. */
export function profileFor(model: string): ModelProfile {
  const p = MODELS[model];
  if (!p) {
    throw new Error(
      `No price recorded for model "${model}"; a job cannot be held under ` +
        `its spend cap without one. Priced models: ${Object.keys(MODELS).join(', ')}.`,
    );
  }
  return p;
}

export interface TokenUsage {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_creation_input_tokens?: number | null;
  readonly cache_read_input_tokens?: number | null;
}

/**
 * What `usage` costs on `model`, in dollars. Cache tokens, which these jobs
 * do not ask for, are priced as plain input so an unexpected cache write is
 * never under-counted.
 */
export function costOf(model: string, usage: TokenUsage, batch: boolean): number {
  const { price } = profileFor(model);
  const input =
    usage.input_tokens +
    (usage.cache_creation_input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0);
  const rates =
    price.longPrompt && input > price.longPrompt.over ? price.longPrompt : price;
  const dollars = (input * rates.input + usage.output_tokens * rates.output) / 1_000_000;
  return batch ? dollars / 2 : dollars;
}

/**
 * A request's worst case before it is sent: its prompt at the estimated
 * size and every output token it may write.
 */
export function worstCaseCost(
  model: string,
  inputTokens: number,
  maxOutputTokens: number,
  batch: boolean,
): number {
  return costOf(model, { input_tokens: inputTokens, output_tokens: maxOutputTokens }, batch);
}

/**
 * An upper bound on a prompt's tokens, for the pre-flight check only (the
 * bill uses the API's own count): its UTF-8 length in bytes, since every
 * token stands for at least one byte, plus an allowance for the request's
 * framing. Characters are not a bound: one non-Latin character can take
 * more than one token.
 */
export function estimateInputTokens(text: string): number {
  return Buffer.byteLength(text, 'utf8') + 64;
}
