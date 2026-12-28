import {
	GatewayTimeoutError,
	ServiceUnavailableError,
} from '@turystack/exceptions'

/*
 * Each class carries the stable code `resilience.<name>` on its instance
 * `code` and a fixed `message`, keeping its category's status and
 * `instanceof`. `AppErrorTransform` spreads `metadata` into the API's error
 * body, so there is none: the operation, the circuit — a class and method
 * name by default (`PaymentGatewayAdapter.charge`) — and the timings are plain
 * fields, for the log line, never the body.
 */

/** A call did not settle within its budget. HTTP 504, code `resilience.timeout`. */
export class ResilienceTimeoutError extends GatewayTimeoutError {
	static readonly code = 'resilience.timeout'

	override readonly name = 'ResilienceTimeoutError'

	/** The operation timed out — for the log line, not the API body. */
	readonly operation: string
	/** The budget, in ms — for the log line, not the API body. */
	readonly timeoutMilliseconds: number

	constructor(operation: string, timeoutMilliseconds: number) {
		super(
			'The operation took too long to complete.',
			undefined,
			ResilienceTimeoutError.code,
		)
		this.operation = operation
		this.timeoutMilliseconds = timeoutMilliseconds
	}
}

/**
 * The circuit is open: the call was not made. HTTP 503, code
 * `resilience.circuit_open`.
 */
export class ResilienceCircuitOpenError extends ServiceUnavailableError {
	static readonly code = 'resilience.circuit_open'

	override readonly name = 'ResilienceCircuitOpenError'

	/** The circuit's name — for the log line, not the API body. */
	readonly circuit: string
	/**
	 * Time until the circuit lets a trial call through, in ms — for the log
	 * line, not the API body; `undefined` while a trial is already running.
	 */
	readonly retryAfterMilliseconds?: number

	constructor(circuit: string, retryAfterMilliseconds?: number) {
		super(
			'The service is temporarily unavailable.',
			undefined,
			ResilienceCircuitOpenError.code,
		)
		this.circuit = circuit

		if (retryAfterMilliseconds !== undefined) {
			this.retryAfterMilliseconds = retryAfterMilliseconds
		}
	}
}
