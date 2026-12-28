import { circuitBreaker } from '@/circuit-breaker.js'
import type { CircuitBreakerOptions } from '@/resilience.types.js'

export { circuitState, resetCircuits } from '@/circuit-breaker.js'

/**
 * Stops calling a dependency that is already failing, so a degraded provider
 * does not cascade into the caller.
 *
 * Place it **outermost** — above `@Retry` — so an open circuit fails fast
 * without spending the retry budget.
 *
 * @example
 * ```ts
 * @CircuitBreaker({ failureThreshold: 5, resetTimeout: 30_000 })
 * @Retry({ attempts: 3 })
 * @Timeout(5_000)
 * async charge(input: ChargeInput) { ... }
 * ```
 */
export function CircuitBreaker(options: CircuitBreakerOptions = {}) {
	return (
		target: object,
		propertyKey: string | symbol,
		descriptor: PropertyDescriptor,
	): PropertyDescriptor => {
		const original = descriptor.value as (
			...methodArguments: unknown[]
		) => Promise<unknown>
		const name =
			options.name ??
			`${
				(
					target as {
						constructor: {
							name: string
						}
					}
				).constructor.name
			}.${String(propertyKey)}`
		const breaker = circuitBreaker(name, options)

		descriptor.value = function (this: unknown, ...methodArguments: unknown[]) {
			return breaker.execute(() => original.apply(this, methodArguments))
		}

		return descriptor
	}
}
