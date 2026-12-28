/** Decides whether a failure is worth another attempt. */
export type RetryPredicate = (error: unknown, attempt: number) => boolean

/** Options for {@link Retry} and {@link retry}. */
export type RetryOptions = {
	/** Total attempts, first one included. Defaults to `3`. */
	attempts?: number
	/** Delay growth between attempts. Defaults to `'exponential'`. */
	backoff?: 'exponential' | 'fixed'
	/** Delay before the second attempt, in ms. Defaults to `100`. */
	baseDelay?: number
	/**
	 * The delay a failure asks for, in ms — e.g. an HTTP `Retry-After` — or
	 * `undefined` to use the backoff. Used as is, without jitter; a delay over
	 * `maxDelay` stops the retry and the failure is thrown.
	 */
	delayFor?: (error: unknown, attempt: number) => number | undefined
	/** Randomises the delay to avoid a synchronised retry storm. Defaults to `true`. */
	jitter?: boolean
	/**
	 * Ceiling for a single delay, in ms. Defaults to `5_000`. Any wait is also
	 * held at 2^31-1 ms, the most `setTimeout` honours — even with `Infinity`.
	 */
	maxDelay?: number
	/**
	 * Overrides which failures are retried. The default retries anything that is
	 * not a client error — an `AppError` with a 4xx `statusCode` will not
	 * succeed by being repeated.
	 */
	retryOn?: RetryPredicate
	/**
	 * Cancels the wait between attempts: when it aborts, the retry rejects
	 * with the signal's reason instead of sleeping on.
	 */
	signal?: AbortSignal
}

/** Options for {@link CircuitBreaker} and {@link circuitBreaker}. */
export type CircuitBreakerOptions = {
	/**
	 * Decides which errors count toward opening the circuit. An error it
	 * excludes still reaches the caller but leaves the circuit as it was:
	 * neither a failure nor a success. Defaults to every error.
	 */
	failOn?: (error: unknown) => boolean
	/** Consecutive failures that open the circuit. Defaults to `5`. */
	failureThreshold?: number
	/**
	 * Trial calls allowed while half-open. A single failure re-opens the
	 * circuit. Defaults to `1`.
	 */
	halfOpenAttempts?: number
	/**
	 * Identifier for the circuit — reported in the thrown error and in metrics.
	 * Defaults to `ClassName.methodName`.
	 */
	name?: string
	/** Time the circuit stays open before a trial call, in ms. Defaults to `30_000`. */
	resetTimeout?: number
}

/** Circuit states, in the order they are traversed. */
export type CircuitState = 'closed' | 'half-open' | 'open'

/** One transition of a circuit, as reported to `onStateChange`. */
export type CircuitStateChange = {
	/** The state the circuit left. */
	from: CircuitState
	/** The circuit's name. */
	name: string
	/** The state the circuit entered. */
	to: CircuitState
}

/** Options for {@link createCircuitBreaker}: a private circuit can be observed. */
export type CreateCircuitBreakerOptions = Omit<
	CircuitBreakerOptions,
	'name'
> & {
	/**
	 * Called once per transition, after it happened. A listener that throws is
	 * ignored: it never changes the call's outcome.
	 */
	onStateChange?: (change: CircuitStateChange) => void
}
