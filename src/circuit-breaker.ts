import { ResilienceCircuitOpenError } from '@/resilience.errors.js'
import type {
	CircuitBreakerOptions,
	CircuitState,
	CircuitStateChange,
	CreateCircuitBreakerOptions,
} from '@/resilience.types.js'

const DEFAULT_FAILURE_THRESHOLD = 5
const DEFAULT_RESET_TIMEOUT = 30_000
const DEFAULT_HALF_OPEN_ATTEMPTS = 1

type Circuit = {
	failures: number
	/**
	 * Bumped every time the circuit opens. A call remembers the generation it
	 * started in; once the circuit re-opened, that call's outcome is stale and
	 * neither counts nor heals.
	 */
	generation: number
	halfOpenInFlight: number
	openedAt?: number
	state: CircuitState
}

/** A circuit, as returned by {@link circuitBreaker} and {@link createCircuitBreaker}. */
export type CircuitBreakerInstance = {
	/** Runs `operation` through the circuit, failing fast while it is open. */
	execute<T>(operation: () => Promise<T>): Promise<T>
	/** The circuit's name. */
	readonly name: string
	/** The circuit's current state. */
	state(): CircuitState
}

/**
 * One circuit per name, held in this process only.
 *
 * Deliberately not shared across instances: the breaker exists to stop *this*
 * process from spending threads and connections on a dependency it already
 * knows is down. Each instance paying a few calls to learn that is cheaper than
 * coupling every instance to a shared store.
 */
const circuits = new Map<string, Circuit>()

/** Test seam — resets every circuit in the process. */
export function resetCircuits(): void {
	circuits.clear()
}

/** Current state of a circuit, for metrics and assertions. */
export function circuitState(name: string): CircuitState | undefined {
	return circuits.get(name)?.state
}

function circuitFor(name: string): Circuit {
	const existing = circuits.get(name)

	if (existing) {
		return existing
	}

	const created = newCircuit()

	circuits.set(name, created)

	return created
}

function newCircuit(): Circuit {
	return {
		failures: 0,
		generation: 0,
		halfOpenInFlight: 0,
		state: 'closed',
	}
}

function close(circuit: Circuit): void {
	circuit.failures = 0
	circuit.halfOpenInFlight = 0
	circuit.state = 'closed'
	circuit.openedAt = undefined
}

function open(circuit: Circuit): void {
	circuit.generation += 1
	circuit.halfOpenInFlight = 0
	circuit.state = 'open'
	circuit.openedAt = Date.now()
}

function halfOpen(circuit: Circuit): void {
	circuit.state = 'half-open'
	circuit.halfOpenInFlight = 0
}

/**
 * The circuit called `name` — the functional core behind
 * {@link CircuitBreaker}.
 *
 * State lives in the process, keyed by name: two instances with the same name
 * drive the same circuit, two names never affect each other.
 *
 * @example
 * ```ts
 * const breaker = circuitBreaker('stripe', { failureThreshold: 5 })
 * const charge = await breaker.execute(() => stripe.charge(input))
 * ```
 */
export function circuitBreaker(
	name: string,
	options: Omit<CircuitBreakerOptions, 'name'> = {},
): CircuitBreakerInstance {
	return breakerOn(name, () => circuitFor(name), options)
}

/**
 * A circuit owned by the returned instance alone — not registered by name, so
 * {@link circuitState} and {@link resetCircuits} do not see it, and another
 * instance with the same name drives a circuit of its own.
 *
 * For a library that builds one circuit per object it creates (an HTTP
 * client), where a shared name would couple two unrelated objects.
 *
 * `onStateChange` reports every transition (`closed → open`,
 * `open → half-open`, `half-open → closed`, `half-open → open`) — for a log
 * line ops can follow. It is not offered on the shared, decorator-backed
 * circuit, where one caller's listener would see every caller's traffic.
 *
 * @example
 * ```ts
 * const breaker = createCircuitBreaker('http:stripe', { failureThreshold: 5 })
 * breaker.state() // 'closed'
 * ```
 */
export function createCircuitBreaker(
	name: string,
	options: CreateCircuitBreakerOptions = {},
): CircuitBreakerInstance {
	const circuit = newCircuit()

	return breakerOn(name, () => circuit, options)
}

function breakerOn(
	name: string,
	circuitOf: () => Circuit,
	options: CreateCircuitBreakerOptions,
): CircuitBreakerInstance {
	const threshold = options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD
	const resetTimeout = options.resetTimeout ?? DEFAULT_RESET_TIMEOUT
	const halfOpenAttempts =
		options.halfOpenAttempts ?? DEFAULT_HALF_OPEN_ATTEMPTS
	const failOn = options.failOn ?? (() => true)
	const onStateChange = options.onStateChange

	/**
	 * Applies a transition and reports it when the state actually changed. A
	 * listener that throws must not turn a call's outcome into its error.
	 */
	const move = (circuit: Circuit, to: (circuit: Circuit) => void): void => {
		const from = circuit.state

		to(circuit)

		if (!onStateChange || circuit.state === from) {
			return
		}

		const change: CircuitStateChange = {
			from,
			name,
			to: circuit.state,
		}

		try {
			onStateChange(change)
		} catch {
			// Observability must never break the call it observes.
		}
	}

	return {
		async execute<T>(operation: () => Promise<T>): Promise<T> {
			const circuit = circuitOf()

			if (circuit.state === 'open') {
				const elapsed = Date.now() - (circuit.openedAt ?? 0)

				if (elapsed < resetTimeout) {
					throw new ResilienceCircuitOpenError(name, resetTimeout - elapsed)
				}

				move(circuit, halfOpen)
			}

			const trial = circuit.state === 'half-open'

			if (trial) {
				if (circuit.halfOpenInFlight >= halfOpenAttempts) {
					throw new ResilienceCircuitOpenError(name)
				}

				circuit.halfOpenInFlight += 1
			}

			const generation = circuit.generation

			try {
				const result = await operation()

				// A success from before the circuit last opened proves nothing about
				// now: a trial that failed meanwhile keeps it open for the full
				// reset timeout.
				if (circuit.generation === generation) {
					move(circuit, close)
				}

				return result
			} catch (error) {
				if (circuit.generation !== generation) {
					throw error
				}

				// An error the predicate excludes says nothing about the dependency
				// (a caller mistake, an abort): it neither counts nor heals. A trial
				// slot it held is released, so the next call can try again.
				const countsAsFailure = failOn(error)

				if (!countsAsFailure) {
					if (trial) {
						circuit.halfOpenInFlight = Math.max(0, circuit.halfOpenInFlight - 1)
					}

					throw error
				}

				circuit.failures += 1

				// A failed trial call re-opens immediately: the dependency proved it
				// is still down, and waiting for the threshold again would keep
				// sending traffic at it.
				if (circuit.state === 'half-open' || circuit.failures >= threshold) {
					move(circuit, open)
				}

				throw error
			}
		},
		name,
		state: () => circuitOf().state,
	}
}
