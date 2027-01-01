import { HeimdallError } from './errors.js';
import type { CachePort } from './ports/cache.port.js';

export type CircuitState = 'closed' | 'open' | 'half_open';

export interface CircuitBreakerOptions {
  name: string;
  failureThreshold?: number;
  resetTimeoutMs?: number;
  timeoutMs?: number;
  maxRetries?: number;
}

export class CircuitBreaker {
  public readonly name: string;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  private state: CircuitState = 'closed';
  private consecutiveFailures = 0;
  private nextAttemptAt = 0;

  constructor(options: CircuitBreakerOptions) {
    this.name = options.name;
    this.failureThreshold = options.failureThreshold ?? 5;
    this.resetTimeoutMs = options.resetTimeoutMs ?? 30_000;
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.maxRetries = options.maxRetries ?? 1;
  }

  getState(): CircuitState {
    if (this.state === 'open' && Date.now() >= this.nextAttemptAt) {
      this.state = 'half_open';
    }
    return this.state;
  }

  getStateNumeric(): number {
    const s = this.getState();
    return s === 'closed' ? 0 : s === 'open' ? 1 : 2;
  }

  async execute<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const current = this.getState();
    if (current === 'open') {
      throw new HeimdallError(
        'circuit_open',
        `Upstream "${this.name}" temporarily unavailable (circuit open)`,
        503
      );
    }

    let lastError: unknown;
    const attempts = current === 'half_open' ? 1 : this.maxRetries + 1;

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const result = await fn(controller.signal);
        this.onSuccess();
        return result;
      } catch (err) {
        lastError = err;
        // Do not retry 4xx client errors from upstream
        if (err instanceof HeimdallError && err.statusCode >= 400 && err.statusCode < 500) {
          throw err;
        }
        if (attempt < attempts - 1) {
          await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
        }
      } finally {
        clearTimeout(timer);
      }
    }

    this.onFailure();
    throw lastError;
  }

  private onSuccess(): void {
    this.consecutiveFailures = 0;
    this.state = 'closed';
  }

  private onFailure(): void {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.state = 'open';
      this.nextAttemptAt = Date.now() + this.resetTimeoutMs;
    }
  }
}

/**
 * Fail-open cache wrapper: if primary cache (e.g. Redis) fails momentarily,
 * seamlessly falls back to local in-memory LRU cache without crashing AuthZ/PAT flows.
 */
export class ResilientCacheAdapter implements CachePort {
  constructor(
    private readonly primary: CachePort,
    private readonly fallback: CachePort
  ) {}

  async get<T>(key: string): Promise<T | null> {
    try {
      const val = await this.primary.get<T>(key);
      if (val !== null) return val;
    } catch {
      // Fail-open to fallback
    }
    return this.fallback.get<T>(key);
  }

  async set<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    await this.fallback.set(key, value, ttlSeconds);
    try {
      await this.primary.set(key, value, ttlSeconds);
    } catch {
      // Fail-open
    }
  }

  async del(key: string): Promise<void> {
    await this.fallback.del(key);
    try {
      await this.primary.del(key);
    } catch {
      // Fail-open
    }
  }

  async delByPrefix(prefix: string): Promise<void> {
    await this.fallback.delByPrefix(prefix);
    try {
      await this.primary.delByPrefix(prefix);
    } catch {
      // Fail-open
    }
  }
}
