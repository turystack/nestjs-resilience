import { ResilienceTimeoutError } from '@/resilience.errors.js'
import { clampDelay } from '@/retry.js'

/**
 * Fails `run` with a `ResilienceTimeoutError` (a `GatewayTimeoutError`) when it has not settled
 * within `ms` — the functional core behind {@link Timeout}.
 *
 * `run` receives an `AbortSignal` that fires when the budget runs out. Work
 * that forwards it (to `fetch`, a driver, an SDK) is actually cancelled; work
 * that ignores it is abandoned, not aborted.
 *
 * A budget past `setTimeout`'s ceiling (2^31-1 ms, `Infinity` included) is
 * held at that ceiling instead of overflowing into a 1 ms timeout.
 *
 * @param run The work to bound.
 * @param milliseconds The budget, in ms.
 * @param operation Name kept on the error's `operation`, for the log line —
 * never the API body. Defaults to `'operation'`.
 *
 * @example
 * ```ts
 * const response = await withTimeout((signal) => fetch(url, { signal }), 5_000, 'viacep')
 * ```
 */
export async function withTimeout<T>(
	run: (signal: AbortSignal) => Promise<T>,
	milliseconds: number,
	operation = 'operation',
): Promise<T> {
	const controller = new AbortController()
	let timer: NodeJS.Timeout | undefined

	try {
		return await Promise.race([
			run(controller.signal),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					const error = new ResilienceTimeoutError(operation, milliseconds)

					controller.abort(error)
					reject(error)
				}, clampDelay(milliseconds))
			}),
		])
	} finally {
		if (timer) {
			clearTimeout(timer)
		}
	}
}
