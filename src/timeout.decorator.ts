import { withTimeout } from '@/timeout.js'

/**
 * Fails a call that has not settled within `ms`.
 *
 * Place it **closest to the method** so the budget applies per attempt — above
 * `@Retry` it would time out the whole retry sequence instead.
 *
 * The underlying work is not cancelled: the promise is abandoned, not aborted.
 * Providers that support cancellation should still be given an `AbortSignal`,
 * or call {@link withTimeout} directly, which hands one to the operation.
 *
 * @example
 * ```ts
 * @Timeout(5_000)
 * async charge(input: ChargeInput) { ... }
 * ```
 */
export function Timeout(milliseconds: number) {
	return (
		_target: object,
		propertyKey: string | symbol,
		descriptor: PropertyDescriptor,
	): PropertyDescriptor => {
		const original = descriptor.value as (
			...methodArguments: unknown[]
		) => Promise<unknown>

		descriptor.value = function (this: unknown, ...methodArguments: unknown[]) {
			return withTimeout(
				() => original.apply(this, methodArguments),
				milliseconds,
				String(propertyKey),
			)
		}

		return descriptor
	}
}
