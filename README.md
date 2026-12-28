<div align="center">
  <a href="https://tury.dev"><img src="https://tury.dev/logo.svg" alt="Turystack" width="88" height="88" /></a>
  <h1>@turystack/nestjs-resilience</h1>
  <p>Timeout, retry and circuit breaker for the calls that leave a NestJS process.</p>
  <p>
    <a href="https://www.npmjs.com/package/@turystack/nestjs-resilience"><img src="https://img.shields.io/npm/v/@turystack/nestjs-resilience" alt="npm version" /></a>
    <a href="https://github.com/turystack/nestjs-resilience/actions/workflows/typecheck.yml"><img src="https://github.com/turystack/nestjs-resilience/actions/workflows/typecheck.yml/badge.svg?branch=main" alt="Typecheck and Lint" /></a>
    <a href="https://github.com/turystack/nestjs-resilience/actions/workflows/tests.yml"><img src="https://github.com/turystack/nestjs-resilience/actions/workflows/tests.yml/badge.svg?branch=main" alt="Tests" /></a>
    <a href="https://github.com/turystack/nestjs-resilience/actions/workflows/build.yml"><img src="https://github.com/turystack/nestjs-resilience/actions/workflows/build.yml/badge.svg?branch=main" alt="Build" /></a>
    <a href="https://github.com/turystack/nestjs-resilience/actions/workflows/tests.yml"><img src="https://img.shields.io/badge/coverage-%E2%89%A585%25%20per%20file-brightgreen" alt="Coverage of at least 85% in every file" /></a>
    <a href="https://www.typescriptlang.org"><img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript" /></a>
    <a href="https://github.com/turystack/nestjs-resilience/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" /></a>
  </p>
  <p>
    <a href="https://tury.dev/libs/nestjs-resilience">Documentation</a> ·
    <a href="https://www.npmjs.com/package/@turystack/nestjs-resilience">npm</a> ·
    <a href="https://github.com/turystack/nestjs-resilience/issues">Issues</a>
  </p>
</div>

## What it solves

Timeout, retry with backoff and circuit breaker decorators for calls that leave the process.

- **A budget per attempt:** `@Timeout` ends a call that does not answer.
- **Retries that wait:** exponential backoff with jitter, and by default never on a 4xx.
- **A failing provider left alone:** `@CircuitBreaker` refuses at once while the circuit is open.
- **Functions too:** `withTimeout`, `retry` and `circuitBreaker` work outside a class.

## Installation

```bash
pnpm add @turystack/nestjs-resilience
```

### Peer dependencies

The host application provides these:

```bash
pnpm add @nestjs/common @turystack/exceptions reflect-metadata
```

## Example

```ts
import { CircuitBreaker, Retry, Timeout } from '@turystack/nestjs-resilience'

export class PaymentGateway {
  // The order matters: the circuit outermost, the timeout closest to the method.
  @CircuitBreaker({ failureThreshold: 5, resetTimeout: 30_000 })
  @Retry({ attempts: 3, backoff: 'exponential' })
  @Timeout(5_000)
  async status(payment_id: string) {
    const response = await fetch(`https://gateway.example.com/payments/${payment_id}`)

    return response.json()
  }
}
```

A retry may run the operation more than once: use it on one that is idempotent.

## Documentation

Options, API reference and examples:

**https://tury.dev/libs/nestjs-resilience**

## Development

```bash
pnpm install
pnpm typecheck
pnpm check
pnpm test
pnpm build
```

## License

[MIT](https://github.com/turystack/nestjs-resilience/blob/main/LICENSE) © Turystack
