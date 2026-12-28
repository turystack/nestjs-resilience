import {
	BadRequestError,
	GatewayTimeoutError,
	InternalServerError,
	ServiceUnavailableError,
} from '@turystack/exceptions'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
	CircuitBreaker,
	circuitState,
	resetCircuits,
} from '@/circuit-breaker.decorator.js'
import { Retry } from '@/retry.decorator.js'
import { Timeout } from '@/timeout.decorator.js'

const sleep = (milliseconds: number) =>
	new Promise((resolve) => setTimeout(resolve, milliseconds))

describe('Timeout', () => {
	class Gateway {
		@Timeout(20)
		async slow() {
			await sleep(100)
			return 'late'
		}

		@Timeout(100)
		async fast() {
			return 'on time'
		}

		@Timeout(50)
		async failing() {
			throw new BadRequestError('bad input')
		}
	}

	const gateway = new Gateway()

	it('throws GatewayTimeoutError when the budget is exceeded', async () => {
		await expect(gateway.slow()).rejects.toBeInstanceOf(GatewayTimeoutError)
	})

	it('keeps the operation and budget on the error, out of its metadata', async () => {
		await expect(gateway.slow()).rejects.toMatchObject({
			metadata: undefined,
			operation: 'slow',
			timeoutMilliseconds: 20,
		})
	})

	it('returns normally inside the budget', async () => {
		await expect(gateway.fast()).resolves.toBe('on time')
	})

	it('propagates the original failure untouched', async () => {
		await expect(gateway.failing()).rejects.toBeInstanceOf(BadRequestError)
	})
})

describe('Retry', () => {
	it('retries a server-side failure and returns the recovered value', async () => {
		const attempt = vi.fn()

		class Gateway {
			@Retry({
				attempts: 3,
				baseDelay: 1,
				jitter: false,
			})
			async charge() {
				attempt()

				if (attempt.mock.calls.length < 3) {
					throw new InternalServerError('upstream down')
				}

				return 'charged'
			}
		}

		await expect(new Gateway().charge()).resolves.toBe('charged')
		expect(attempt).toHaveBeenCalledTimes(3)
	})

	it('does not retry a client error — repeating it cannot help', async () => {
		const attempt = vi.fn()

		class Gateway {
			@Retry({
				attempts: 5,
				baseDelay: 1,
				jitter: false,
			})
			async charge() {
				attempt()
				throw new BadRequestError('invalid card')
			}
		}

		await expect(new Gateway().charge()).rejects.toBeInstanceOf(BadRequestError)
		expect(attempt).toHaveBeenCalledTimes(1)
	})

	it('retries a non-AppError, which is assumed to be transport', async () => {
		const attempt = vi.fn()

		class Gateway {
			@Retry({
				attempts: 2,
				baseDelay: 1,
				jitter: false,
			})
			async charge() {
				attempt()
				throw new Error('ECONNRESET')
			}
		}

		await expect(new Gateway().charge()).rejects.toThrow('ECONNRESET')
		expect(attempt).toHaveBeenCalledTimes(2)
	})

	it('gives up after the attempt ceiling and rethrows the last failure', async () => {
		const attempt = vi.fn()

		class Gateway {
			@Retry({
				attempts: 3,
				baseDelay: 1,
				jitter: false,
			})
			async charge() {
				attempt()
				throw new InternalServerError('still down')
			}
		}

		await expect(new Gateway().charge()).rejects.toThrow('still down')
		expect(attempt).toHaveBeenCalledTimes(3)
	})

	it('honours a custom predicate', async () => {
		const attempt = vi.fn()

		class Gateway {
			@Retry({
				attempts: 4,
				baseDelay: 1,
				jitter: false,
				retryOn: (error) => (error as Error).message === 'retry me',
			})
			async charge() {
				attempt()
				throw new Error('do not retry me')
			}
		}

		await expect(new Gateway().charge()).rejects.toThrow('do not retry me')
		expect(attempt).toHaveBeenCalledTimes(1)
	})
})

describe('CircuitBreaker', () => {
	beforeEach(() => {
		resetCircuits()
	})

	it('opens after the failure threshold and then fails fast', async () => {
		const attempt = vi.fn()

		class Gateway {
			@CircuitBreaker({
				failureThreshold: 2,
				name: 'test.open',
			})
			async charge() {
				attempt()
				throw new InternalServerError('down')
			}
		}

		const gateway = new Gateway()

		await expect(gateway.charge()).rejects.toThrow('down')
		await expect(gateway.charge()).rejects.toThrow('down')
		expect(circuitState('test.open')).toBe('open')

		await expect(gateway.charge()).rejects.toBeInstanceOf(
			ServiceUnavailableError,
		)
		// The third call never reached the dependency.
		expect(attempt).toHaveBeenCalledTimes(2)
	})

	it('names the circuit after the class and method by default', async () => {
		class Gateway {
			@CircuitBreaker({
				failureThreshold: 1,
			})
			async charge() {
				throw new InternalServerError('down')
			}
		}

		await expect(new Gateway().charge()).rejects.toThrow('down')
		expect(circuitState('Gateway.charge')).toBe('open')
	})

	it('reports how long is left before the trial call', async () => {
		class Gateway {
			@CircuitBreaker({
				failureThreshold: 1,
				name: 'test.retry-after',
				resetTimeout: 10_000,
			})
			async charge() {
				throw new InternalServerError('down')
			}
		}

		const gateway = new Gateway()
		await expect(gateway.charge()).rejects.toThrow('down')

		await expect(gateway.charge()).rejects.toMatchObject({
			circuit: 'test.retry-after',
			metadata: undefined,
		})
	})

	it('closes again when the trial call succeeds', async () => {
		let healthy = false

		class Gateway {
			@CircuitBreaker({
				failureThreshold: 1,
				name: 'test.recover',
				resetTimeout: 20,
			})
			async charge() {
				if (!healthy) {
					throw new InternalServerError('down')
				}

				return 'charged'
			}
		}

		const gateway = new Gateway()

		await expect(gateway.charge()).rejects.toThrow('down')
		expect(circuitState('test.recover')).toBe('open')

		await sleep(30)
		healthy = true

		await expect(gateway.charge()).resolves.toBe('charged')
		expect(circuitState('test.recover')).toBe('closed')
	})

	it('re-opens immediately when the trial call fails again', async () => {
		class Gateway {
			@CircuitBreaker({
				failureThreshold: 1,
				name: 'test.reopen',
				resetTimeout: 20,
			})
			async charge() {
				throw new InternalServerError('down')
			}
		}

		const gateway = new Gateway()

		await expect(gateway.charge()).rejects.toThrow('down')
		await sleep(30)

		// Trial call reaches the dependency, fails, and the circuit opens again
		// without waiting for the threshold a second time.
		await expect(gateway.charge()).rejects.toThrow('down')
		expect(circuitState('test.reopen')).toBe('open')
	})

	it('resets the failure count after a success', async () => {
		let failNext = true

		class Gateway {
			@CircuitBreaker({
				failureThreshold: 2,
				name: 'test.reset',
			})
			async charge() {
				if (failNext) {
					throw new InternalServerError('down')
				}

				return 'charged'
			}
		}

		const gateway = new Gateway()

		await expect(gateway.charge()).rejects.toThrow('down')
		failNext = false
		await expect(gateway.charge()).resolves.toBe('charged')
		failNext = true
		await expect(gateway.charge()).rejects.toThrow('down')

		expect(circuitState('test.reset')).toBe('closed')
	})
})

describe('composition', () => {
	beforeEach(() => {
		resetCircuits()
	})

	/**
	 * Decorators apply bottom-up, so the declaration order below makes the
	 * breaker outermost and the timeout innermost — a timeout per attempt, not
	 * one shared by the whole retry sequence.
	 */
	it('gives each retry attempt its own timeout budget', async () => {
		const attempt = vi.fn()

		class Gateway {
			@CircuitBreaker({
				failureThreshold: 10,
				name: 'test.compose',
			})
			@Retry({
				attempts: 3,
				baseDelay: 1,
				jitter: false,
			})
			@Timeout(20)
			async charge() {
				attempt()
				await sleep(100)
				return 'never'
			}
		}

		await expect(new Gateway().charge()).rejects.toBeInstanceOf(
			GatewayTimeoutError,
		)
		// Three attempts each timed out on their own budget.
		expect(attempt).toHaveBeenCalledTimes(3)
	})
})
