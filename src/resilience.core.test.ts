import {
	BadRequestError,
	GatewayTimeoutError,
	InternalServerError,
	ServiceUnavailableError,
} from '@turystack/exceptions'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
	circuitBreaker,
	circuitState,
	createCircuitBreaker,
	resetCircuits,
} from '@/circuit-breaker.js'
import type { CircuitStateChange } from '@/resilience.types.js'
import { MAX_TIMER_DELAY, retry } from '@/retry.js'
import { withTimeout } from '@/timeout.js'

const sleep = (milliseconds: number) =>
	new Promise((resolve) => setTimeout(resolve, milliseconds))

describe('retry', () => {
	it('hands each attempt its number and returns the recovered value', async () => {
		const seen: number[] = []

		const result = await retry(
			async (attempt) => {
				seen.push(attempt)

				if (attempt < 3) {
					throw new InternalServerError('down')
				}

				return 'ok'
			},
			{
				attempts: 3,
				baseDelay: 1,
				jitter: false,
			},
		)

		expect(result).toBe('ok')
		expect(seen).toEqual([
			1,
			2,
			3,
		])
	})

	it('does not retry a client error', async () => {
		const operation = vi.fn(async () => {
			throw new BadRequestError('bad')
		})

		await expect(
			retry(operation, {
				attempts: 3,
				baseDelay: 1,
			}),
		).rejects.toBeInstanceOf(BadRequestError)
		expect(operation).toHaveBeenCalledTimes(1)
	})

	it('runs once when attempts is below one', async () => {
		const operation = vi.fn(async () => 'ok')

		await expect(
			retry(operation, {
				attempts: 0,
			}),
		).resolves.toBe('ok')
		expect(operation).toHaveBeenCalledTimes(1)
	})

	it('jitters the delay by default', async () => {
		const random = vi.spyOn(Math, 'random').mockReturnValue(0)
		const operation = vi.fn(async () => {
			throw new Error('ECONNRESET')
		})

		await expect(
			retry(operation, {
				attempts: 2,
				baseDelay: 1_000,
			}),
		).rejects.toThrow('ECONNRESET')
		expect(random).toHaveBeenCalled()
		expect(operation).toHaveBeenCalledTimes(2)
		random.mockRestore()
	})

	it('spaces fixed-backoff attempts by the base delay', async () => {
		const operation = vi.fn(async () => {
			throw new Error('ECONNRESET')
		})
		const startedAt = Date.now()

		await expect(
			retry(operation, {
				attempts: 3,
				backoff: 'fixed',
				baseDelay: 15,
				jitter: false,
			}),
		).rejects.toThrow('ECONNRESET')
		expect(Date.now() - startedAt).toBeGreaterThanOrEqual(25)
	})

	describe('delayFor', () => {
		afterEach(() => {
			vi.useRealTimers()
		})

		it('waits the delay the failure asks for instead of the backoff', async () => {
			vi.useFakeTimers()

			const operation = vi.fn(async (attempt: number) => {
				if (attempt === 1) {
					throw new InternalServerError('busy')
				}

				return 'ok'
			})
			const call = retry(operation, {
				attempts: 2,
				baseDelay: 0,
				delayFor: () => 2_000,
			})

			await vi.advanceTimersByTimeAsync(1_999)
			expect(operation).toHaveBeenCalledTimes(1)

			await vi.advanceTimersByTimeAsync(1)
			await expect(call).resolves.toBe('ok')
			expect(operation).toHaveBeenCalledTimes(2)
		})

		it('throws at once when the asked delay is over maxDelay', async () => {
			const operation = vi.fn(async () => {
				throw new InternalServerError('busy')
			})

			await expect(
				retry(operation, {
					attempts: 3,
					delayFor: () => 60_000,
					maxDelay: 5_000,
				}),
			).rejects.toThrow('busy')
			expect(operation).toHaveBeenCalledTimes(1)
		})

		it('holds a huge asked delay at the timer ceiling under maxDelay: Infinity', async () => {
			const timeouts = vi.spyOn(globalThis, 'setTimeout')
			const operation = vi.fn(async (attempt: number) => {
				if (attempt === 1) {
					throw new InternalServerError('busy')
				}

				return 'ok'
			})
			const controller = new AbortController()
			const call = retry(operation, {
				attempts: 2,
				delayFor: () => 99_999_999_999_000,
				maxDelay: Number.POSITIVE_INFINITY,
				signal: controller.signal,
			})

			// Unclamped, Node overflows the timer to 1 ms and retries at once.
			await sleep(30)
			expect(operation).toHaveBeenCalledTimes(1)
			expect(timeouts).toHaveBeenCalledWith(
				expect.any(Function),
				MAX_TIMER_DELAY,
			)

			timeouts.mockRestore()
			controller.abort(new Error('done waiting'))
			await expect(call).rejects.toThrow('done waiting')
		})

		it('falls back to the backoff when it returns undefined', async () => {
			const operation = vi.fn(async () => {
				throw new InternalServerError('busy')
			})

			await expect(
				retry(operation, {
					attempts: 2,
					baseDelay: 0,
					delayFor: () => undefined,
				}),
			).rejects.toThrow('busy')
			expect(operation).toHaveBeenCalledTimes(2)
		})
	})

	it('stops waiting between attempts when the signal aborts', async () => {
		const controller = new AbortController()
		const operation = vi.fn(async () => {
			throw new InternalServerError('down')
		})
		const startedAt = Date.now()
		const call = retry(operation, {
			attempts: 3,
			backoff: 'fixed',
			baseDelay: 10_000,
			jitter: false,
			signal: controller.signal,
		})

		setTimeout(() => controller.abort(new Error('caller gave up')), 20)

		await expect(call).rejects.toThrow('caller gave up')
		expect(Date.now() - startedAt).toBeLessThan(1_000)
		expect(operation).toHaveBeenCalledTimes(1)
	})
})

describe('withTimeout', () => {
	it('rejects with GatewayTimeoutError and aborts the signal', async () => {
		let received: AbortSignal | undefined

		await expect(
			withTimeout(
				(signal) => {
					received = signal

					return sleep(100)
				},
				10,
				'fetch',
			),
		).rejects.toMatchObject({
			code: 'resilience.timeout',
			message: 'The operation took too long to complete.',
			metadata: undefined,
			operation: 'fetch',
			statusCode: 504,
			timeoutMilliseconds: 10,
		})
		expect(received?.aborted).toBe(true)
		expect(received?.reason).toBeInstanceOf(GatewayTimeoutError)
	})

	it('propagates a synchronous throw without arming the timer', async () => {
		await expect(
			withTimeout(() => {
				throw new BadRequestError('sync')
			}, 50),
		).rejects.toBeInstanceOf(BadRequestError)
	})

	it('holds an Infinity budget at the timer ceiling instead of firing at once', async () => {
		await expect(
			withTimeout(async () => {
				await sleep(20)

				return 'done'
			}, Number.POSITIVE_INFINITY),
		).resolves.toBe('done')
	})

	it('leaves the signal untouched when the work settles in time', async () => {
		let received: AbortSignal | undefined

		await expect(
			withTimeout(async (signal) => {
				received = signal

				return 'done'
			}, 50),
		).resolves.toBe('done')
		expect(received?.aborted).toBe(false)
	})
})

describe('circuitBreaker', () => {
	beforeEach(() => {
		resetCircuits()
	})

	it('shares state between instances with the same name', async () => {
		const first = circuitBreaker('core.shared', {
			failureThreshold: 1,
		})
		const second = circuitBreaker('core.shared')

		await expect(
			first.execute(async () => {
				throw new InternalServerError('down')
			}),
		).rejects.toThrow('down')

		expect(second.state()).toBe('open')
		await expect(second.execute(async () => 'ok')).rejects.toBeInstanceOf(
			ServiceUnavailableError,
		)
	})

	it('keeps different names isolated', async () => {
		const failing = circuitBreaker('core.a', {
			failureThreshold: 1,
		})
		const healthy = circuitBreaker('core.b', {
			failureThreshold: 1,
		})

		await expect(
			failing.execute(async () => {
				throw new InternalServerError('down')
			}),
		).rejects.toThrow('down')

		expect(circuitState('core.a')).toBe('open')
		await expect(healthy.execute(async () => 'ok')).resolves.toBe('ok')
		expect(healthy.state()).toBe('closed')
	})

	it('does not count an error that failOn excludes', async () => {
		const breaker = circuitBreaker('core.fail-on', {
			failOn: (error) => !(error instanceof BadRequestError),
			failureThreshold: 1,
		})

		await expect(
			breaker.execute(async () => {
				throw new BadRequestError('caller mistake')
			}),
		).rejects.toBeInstanceOf(BadRequestError)
		expect(breaker.state()).toBe('closed')
	})

	it('leaves the failure streak alone on an excluded error', async () => {
		const breaker = circuitBreaker('core.streak', {
			failOn: (error) => !(error instanceof BadRequestError),
			failureThreshold: 2,
		})

		await expect(
			breaker.execute(async () => {
				throw new InternalServerError('down')
			}),
		).rejects.toThrow('down')
		await expect(
			breaker.execute(async () => {
				throw new BadRequestError('caller mistake')
			}),
		).rejects.toBeInstanceOf(BadRequestError)
		await expect(
			breaker.execute(async () => {
				throw new InternalServerError('down')
			}),
		).rejects.toThrow('down')

		// Two provider failures in a row: the excluded error did not reset them.
		expect(breaker.state()).toBe('open')
	})

	it('stays half-open and frees the trial slot on an excluded error', async () => {
		const breaker = circuitBreaker('core.half-open-excluded', {
			failOn: (error) => !(error instanceof BadRequestError),
			failureThreshold: 1,
			resetTimeout: 10,
		})

		await expect(
			breaker.execute(async () => {
				throw new InternalServerError('down')
			}),
		).rejects.toThrow('down')
		await sleep(20)

		await expect(
			breaker.execute(async () => {
				throw new BadRequestError('aborted by caller')
			}),
		).rejects.toBeInstanceOf(BadRequestError)
		expect(breaker.state()).toBe('half-open')

		// The slot was released: the next call is the trial, and it heals.
		await expect(breaker.execute(async () => 'ok')).resolves.toBe('ok')
		expect(breaker.state()).toBe('closed')
	})

	it('rejects a second trial while one is in flight', async () => {
		const breaker = circuitBreaker('core.in-flight', {
			failureThreshold: 1,
			resetTimeout: 10,
		})

		await expect(
			breaker.execute(async () => {
				throw new InternalServerError('down')
			}),
		).rejects.toThrow('down')
		await sleep(20)

		const trial = breaker.execute(async () => {
			await sleep(20)

			return 'ok'
		})

		await expect(breaker.execute(async () => 'ok')).rejects.toMatchObject({
			circuit: 'core.in-flight',
			code: 'resilience.circuit_open',
			message: 'The service is temporarily unavailable.',
			metadata: undefined,
			statusCode: 503,
		})
		await expect(trial).resolves.toBe('ok')
	})

	it('keeps a circuit open when one of two concurrent trials fails', async () => {
		const breaker = circuitBreaker('core.two-trials', {
			failureThreshold: 1,
			halfOpenAttempts: 2,
			resetTimeout: 100,
		})

		await expect(
			breaker.execute(async () => {
				throw new InternalServerError('down')
			}),
		).rejects.toThrow('down')
		await sleep(110)

		const slowSuccess = breaker.execute(async () => {
			await sleep(30)

			return 'late ok'
		})
		const fastFailure = breaker.execute(async () => {
			await sleep(5)
			throw new InternalServerError('still down')
		})

		await expect(fastFailure).rejects.toThrow('still down')
		expect(breaker.state()).toBe('open')

		// The late success does not close what the failed trial re-opened.
		await expect(slowSuccess).resolves.toBe('late ok')
		expect(breaker.state()).toBe('open')
		await expect(breaker.execute(async () => 'ok')).rejects.toMatchObject({
			circuit: 'core.two-trials',
			code: 'resilience.circuit_open',
			message: 'The service is temporarily unavailable.',
			metadata: undefined,
			retryAfterMilliseconds: expect.any(Number),
			statusCode: 503,
		})
	})

	describe('createCircuitBreaker', () => {
		it('gives each instance its own circuit, off the registry', async () => {
			const first = createCircuitBreaker('core.private', {
				failureThreshold: 1,
			})
			const second = createCircuitBreaker('core.private', {
				failureThreshold: 1,
			})

			await expect(
				first.execute(async () => {
					throw new InternalServerError('down')
				}),
			).rejects.toThrow('down')

			expect(first.state()).toBe('open')
			expect(second.state()).toBe('closed')
			await expect(second.execute(async () => 'ok')).resolves.toBe('ok')
			expect(circuitState('core.private')).toBeUndefined()
		})

		it('reports every transition to onStateChange, once each', async () => {
			const changes: CircuitStateChange[] = []
			const breaker = createCircuitBreaker('core.observed', {
				failureThreshold: 1,
				onStateChange: (change) => changes.push(change),
				resetTimeout: 10,
			})
			const fail = () =>
				breaker.execute(async () => {
					throw new InternalServerError('down')
				})

			await expect(breaker.execute(async () => 'ok')).resolves.toBe('ok')
			await expect(fail()).rejects.toThrow('down')
			await expect(fail()).rejects.toMatchObject({
				code: 'resilience.circuit_open',
			})
			await sleep(15)
			await expect(fail()).rejects.toThrow('down')
			await sleep(15)
			await expect(breaker.execute(async () => 'ok')).resolves.toBe('ok')
			await expect(breaker.execute(async () => 'ok')).resolves.toBe('ok')

			expect(changes.map(({ from, to }) => `${from}->${to}`)).toEqual([
				'closed->open',
				'open->half-open',
				'half-open->open',
				'open->half-open',
				'half-open->closed',
			])
			expect(changes[0]?.name).toBe('core.observed')
		})

		it('keeps the call outcome when the onStateChange listener throws', async () => {
			const breaker = createCircuitBreaker('core.observed-throws', {
				failureThreshold: 1,
				onStateChange: () => {
					throw new Error('listener broke')
				},
			})

			await expect(
				breaker.execute(async () => {
					throw new InternalServerError('down')
				}),
			).rejects.toThrow('down')
			expect(breaker.state()).toBe('open')
		})

		it('survives resetCircuits, which only clears the registry', async () => {
			const breaker = createCircuitBreaker('core.private-reset', {
				failureThreshold: 1,
			})

			await expect(
				breaker.execute(async () => {
					throw new InternalServerError('down')
				}),
			).rejects.toThrow('down')
			resetCircuits()

			expect(breaker.state()).toBe('open')
		})
	})
})
