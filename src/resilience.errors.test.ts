import { stripVTControlCharacters } from 'node:util'

import type { ArgumentsHost } from '@nestjs/common'
import {
	GatewayTimeoutError,
	InternalServerError,
	ServiceUnavailableError,
} from '@turystack/exceptions'
import { AppErrorTransform } from '@turystack/nestjs-server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CircuitBreaker, resetCircuits } from '@/circuit-breaker.decorator.js'
import {
	ResilienceCircuitOpenError,
	ResilienceTimeoutError,
} from '@/resilience.errors.js'
import { Timeout } from '@/timeout.decorator.js'

/**
 * What the real `AppErrorTransform` of `@turystack/nestjs-server` answers
 * for `error`, and what Nest's logger wrote while it did.
 */
function answer(error: unknown): {
	body: Record<string, unknown>
	log: string
} {
	const written: string[] = []
	const capture = (chunk: unknown) => {
		written.push(String(chunk))

		return true
	}
	vi.spyOn(process.stdout, 'write').mockImplementation(capture)
	vi.spyOn(process.stderr, 'write').mockImplementation(capture)

	const response = {
		headersSent: false,
		json: vi.fn(),
		status: vi.fn(),
	}
	response.status.mockReturnValue(response)
	const host = {
		switchToHttp: () => ({
			getResponse: () => response,
		}),
	} as unknown as ArgumentsHost

	new AppErrorTransform().catch(error, host)
	vi.restoreAllMocks()

	return {
		body: response.json.mock.calls[0]?.[0] as Record<string, unknown>,
		log: stripVTControlCharacters(written.join('')),
	}
}

class PaymentGatewayAdapter {
	@CircuitBreaker({
		failureThreshold: 1,
		resetTimeout: 60_000,
	})
	async charge(): Promise<never> {
		throw new InternalServerError('provider down')
	}

	@Timeout(5)
	async capture(): Promise<string> {
		await new Promise((resolve) => setTimeout(resolve, 50))

		return 'late'
	}
}

describe('resilience errors in the API body', () => {
	afterEach(() => {
		resetCircuits()
		vi.restoreAllMocks()
	})

	it('answers an open circuit without its name or its timing', async () => {
		const adapter = new PaymentGatewayAdapter()

		await expect(adapter.charge()).rejects.toThrow('provider down')

		const error = await adapter.charge().catch((caught: unknown) => caught)
		const { body, log } = answer(error)

		expect(error).toBeInstanceOf(ResilienceCircuitOpenError)
		expect(error).toBeInstanceOf(ServiceUnavailableError)
		expect(body).toEqual({
			code: 'resilience.circuit_open',
			message: 'The service is temporarily unavailable.',
			status_code: 503,
		})
		expect(body).not.toHaveProperty('statusCode')
		expect(JSON.stringify(body)).not.toMatch(
			/PaymentGatewayAdapter|retryAfterMilliseconds/,
		)
		expect(error).toMatchObject({
			circuit: 'PaymentGatewayAdapter.charge',
			retryAfterMilliseconds: expect.any(Number),
		})
		expect(log).toContain('PaymentGatewayAdapter.charge')
	})

	it('answers a timeout without the operation or the budget', async () => {
		const error = await new PaymentGatewayAdapter()
			.capture()
			.catch((caught: unknown) => caught)
		const { body, log } = answer(error)

		expect(error).toBeInstanceOf(ResilienceTimeoutError)
		expect(error).toBeInstanceOf(GatewayTimeoutError)
		expect(body).toEqual({
			code: 'resilience.timeout',
			message: 'The operation took too long to complete.',
			status_code: 504,
		})
		expect(JSON.stringify(body)).not.toMatch(/capture|timeoutMilliseconds/)
		expect(error).toMatchObject({
			operation: 'capture',
			timeoutMilliseconds: 5,
		})
		expect(log).toMatch(/operation['"]?: ['"]capture['"]/)
	})
})
