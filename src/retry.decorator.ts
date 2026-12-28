import type { RetryOptions } from '@/resilience.types.js'
import { retry } from '@/retry.js'

/**
 * Repeats a failed call while the failure looks transient.
 *
 * **The decorated operation must be idempotent.** A retry cannot tell a lost
 * response from a failed call, so a non-idempotent mutation may be applied more
 * than once.
 *
 * Place it between `@CircuitBreaker` and `@Timeout`, so each attempt carries
 * its own timeout budget.
 *
 * @example
 * ```ts
 * @Retry({ attempts: 3, backoff: 'exponential' })
 * @Timeout(5_000)
 * async charge(input: ChargeInput) { ... }
 * ```
 */
export function Retry(options: RetryOptions = {}) {
	return (
		_target: object,
		_propertyKey: string | symbol,
		descriptor: PropertyDescriptor,
	): PropertyDescriptor => {
		const original = descriptor.value as (
			...methodArguments: unknown[]
		) => Promise<unknown>

		descriptor.value = function (this: unknown, ...methodArguments: unknown[]) {
			return retry(() => original.apply(this, methodArguments), options)
		}

		return descriptor
	}
}
