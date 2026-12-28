import { AppError } from '@turystack/exceptions'

import type { RetryOptions } from '@/resilience.types.js'

const DEFAULT_ATTEMPTS = 3
const DEFAULT_BASE_DELAY = 100
const DEFAULT_MAX_DELAY = 5_000

/**
 * A client error will not start succeeding because it was sent again — only
 * server-side and transport failures are worth another attempt.
 */
function isTransient(error: unknown): boolean {
	if (error instanceof AppError) {
		return error.statusCode >= 500
	}

	return true
}

function backoffFor(attempt: number, options: RetryOptions): number {
	const base = options.baseDelay ?? DEFAULT_BASE_DELAY
	const max = options.maxDelay ?? DEFAULT_MAX_DELAY
	const raw = options.backoff === 'fixed' ? base : base * 2 ** (attempt - 1)
	const capped = Math.min(raw, max)

	if (options.jitter === false) {
		return capped
	}

	// Full jitter: spreads a fleet that failed together instead of having it
	// retry in lockstep and hit the dependency with the same spike again.
	return Math.round(Math.random() * capped)
}

/**
 * The wait before the next attempt, or `undefined` to stop retrying.
 *
 * A delay the failure asks for (`delayFor`) wins over the backoff, without
 * jitter: the dependency said when it will take traffic again. One longer
 * than `maxDelay` stops the retry — waiting that long inside a call is worse
 * than surfacing the failure.
 */
function waitFor(
	error: unknown,
	attempt: number,
	options: RetryOptions,
): number | undefined {
	const asked = options.delayFor?.(error, attempt)

	if (asked === undefined) {
		return backoffFor(attempt, options)
	}

	if (asked > (options.maxDelay ?? DEFAULT_MAX_DELAY)) {
		return undefined
	}

	return Math.max(0, asked)
}

/**
 * Longest delay `setTimeout` honours (2^31-1 ms, ~24.8 days). Past it Node
 * warns with `TimeoutOverflowWarning` and fires after 1 ms — a huge
 * `Retry-After` under `maxDelay: Infinity` would retry at once.
 */
export const MAX_TIMER_DELAY = 2_147_483_647

/** A wait `setTimeout` can honour: within `[0, MAX_TIMER_DELAY]`, `NaN` as `0`. */
export function clampDelay(delay: number): number {
	const isNotANumber = Number.isNaN(delay)

	if (isNotANumber || delay <= 0) {
		return 0
	}

	return Math.min(delay, MAX_TIMER_DELAY)
}

/** Waits `wait` ms, or rejects with the signal's reason as soon as it aborts. */
function sleep(wait: number, signal: AbortSignal | undefined): Promise<void> {
	const clampedDelay = clampDelay(wait)

	if (!signal) {
		return new Promise((resolve) => setTimeout(resolve, clampedDelay))
	}

	signal.throwIfAborted()

	return new Promise((resolve, reject) => {
		const onAbort = () => {
			clearTimeout(timer)
			reject(signal.reason)
		}
		const timer = setTimeout(() => {
			signal.removeEventListener('abort', onAbort)
			resolve()
		}, clampedDelay)

		signal.addEventListener('abort', onAbort, {
			once: true,
		})
	})
}

/**
 * Runs `operation` and repeats it while the failure looks transient — the
 * functional core behind {@link Retry}.
 *
 * `operation` receives the attempt number, starting at `1`, so a caller can
 * report how many attempts a result took.
 *
 * `options.signal` cancels the wait between attempts: when it aborts, `retry`
 * rejects with its reason instead of sleeping on.
 *
 * **The operation must be idempotent.** A retry cannot tell a lost response
 * from a failed call, so a non-idempotent mutation may be applied more than
 * once.
 *
 * @example
 * ```ts
 * const rate = await retry(() => fx.rate('BRL'), { attempts: 3 })
 * ```
 */
export async function retry<T>(
	operation: (attempt: number) => Promise<T>,
	options: RetryOptions = {},
): Promise<T> {
	const attempts = Math.max(1, options.attempts ?? DEFAULT_ATTEMPTS)
	const shouldRetry =
		options.retryOn ?? ((error: unknown) => isTransient(error))
	let lastError: unknown

	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		try {
			return await operation(attempt)
		} catch (error) {
			lastError = error

			if (attempt === attempts) {
				throw error
			}

			const isRetryable = shouldRetry(error, attempt)

			if (!isRetryable) {
				throw error
			}

			const wait = waitFor(error, attempt, options)

			if (wait === undefined) {
				throw error
			}

			await sleep(wait, options.signal)
		}
	}

	throw lastError
}
