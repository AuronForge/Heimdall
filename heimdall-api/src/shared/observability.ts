const LATENCY_BUCKETS_MS = [5, 10, 25, 50, 100, 250, 500, 1000];

export class MetricsRegistry {
  private readonly startedAt = Date.now();
  private readonly httpCounters = new Map<string, number>();
  private readonly statusCounters = new Map<number, number>();
  private readonly authzDecisions = new Map<string, number>();
  private readonly authzCache = new Map<string, number>();
  private readonly patIntrospections = new Map<string, number>();
  private readonly seatLimitBlocks = new Map<string, number>();
  private readonly bucketCounts = new Array<number>(LATENCY_BUCKETS_MS.length + 1).fill(0);
  private latencySumMs = 0;
  private latencyCount = 0;
  private readonly circuitStates = new Map<string, () => number>();

  registerCircuitBreaker(name: string, getter: () => number): void {
    this.circuitStates.set(name, getter);
  }

  recordHttpRequest(method: string, route: string, statusCode: number, durationMs: number): void {
    const statusClass = `${Math.floor(statusCode / 100)}xx`;
    const key = `${method.toUpperCase()}|${route}|${statusClass}`;
    this.httpCounters.set(key, (this.httpCounters.get(key) ?? 0) + 1);
    this.statusCounters.set(statusCode, (this.statusCounters.get(statusCode) ?? 0) + 1);

    this.latencySumMs += durationMs;
    this.latencyCount += 1;

    for (let i = 0; i < LATENCY_BUCKETS_MS.length; i += 1) {
      if (durationMs <= LATENCY_BUCKETS_MS[i]) {
        this.bucketCounts[i] += 1;
      }
    }
    this.bucketCounts[LATENCY_BUCKETS_MS.length] += 1;
  }

  recordAuthzDecision(moduleId: string, decision: 'allow' | 'deny' | 'default_deny'): void {
    const key = `${moduleId}|${decision}`;
    this.authzDecisions.set(key, (this.authzDecisions.get(key) ?? 0) + 1);
  }

  recordAuthzCache(result: 'hit' | 'miss'): void {
    this.authzCache.set(result, (this.authzCache.get(result) ?? 0) + 1);
  }

  recordPatIntrospection(result: string): void {
    this.patIntrospections.set(result, (this.patIntrospections.get(result) ?? 0) + 1);
  }

  recordSeatLimitBlock(moduleId: string): void {
    this.seatLimitBlocks.set(moduleId, (this.seatLimitBlocks.get(moduleId) ?? 0) + 1);
  }

  renderPrometheus(): string {
    const lines: string[] = [];

    lines.push('# HELP heimdall_process_uptime_seconds Process uptime in seconds');
    lines.push('# TYPE heimdall_process_uptime_seconds gauge');
    lines.push(`heimdall_process_uptime_seconds ${((Date.now() - this.startedAt) / 1000).toFixed(2)}`);

    lines.push('# HELP heimdall_http_requests_total Total HTTP requests by method, route and status class');
    lines.push('# TYPE heimdall_http_requests_total counter');
    for (const [key, count] of this.httpCounters.entries()) {
      const [method, route, statusClass] = key.split('|');
      lines.push(
        `heimdall_http_requests_total{method="${method}",route="${route}",status_class="${statusClass}"} ${count}`
      );
    }

    lines.push('# HELP heimdall_http_status_total Total HTTP responses by exact status code');
    lines.push('# TYPE heimdall_http_status_total counter');
    for (const [code, count] of this.statusCounters.entries()) {
      lines.push(`heimdall_http_status_total{status="${code}"} ${count}`);
    }

    lines.push('# HELP heimdall_http_request_duration_ms HTTP request duration histogram in milliseconds');
    lines.push('# TYPE heimdall_http_request_duration_ms histogram');
    for (let i = 0; i < LATENCY_BUCKETS_MS.length; i += 1) {
      lines.push(
        `heimdall_http_request_duration_ms_bucket{le="${LATENCY_BUCKETS_MS[i]}"} ${this.bucketCounts[i]}`
      );
    }
    lines.push(
      `heimdall_http_request_duration_ms_bucket{le="+Inf"} ${this.bucketCounts[LATENCY_BUCKETS_MS.length]}`
    );
    lines.push(`heimdall_http_request_duration_ms_sum ${this.latencySumMs.toFixed(2)}`);
    lines.push(`heimdall_http_request_duration_ms_count ${this.latencyCount}`);

    lines.push('# HELP heimdall_authz_decisions_total Layer 2 AuthZ PDP decisions by module and outcome');
    lines.push('# TYPE heimdall_authz_decisions_total counter');
    for (const [key, count] of this.authzDecisions.entries()) {
      const [moduleId, decision] = key.split('|');
      lines.push(`heimdall_authz_decisions_total{module="${moduleId}",decision="${decision}"} ${count}`);
    }

    lines.push('# HELP heimdall_authz_cache_total Layer 2 AuthZ cache hits and misses');
    lines.push('# TYPE heimdall_authz_cache_total counter');
    for (const [result, count] of this.authzCache.entries()) {
      lines.push(`heimdall_authz_cache_total{result="${result}"} ${count}`);
    }

    lines.push('# HELP heimdall_pat_introspections_total Scoped PAT introspection outcomes');
    lines.push('# TYPE heimdall_pat_introspections_total counter');
    for (const [result, count] of this.patIntrospections.entries()) {
      lines.push(`heimdall_pat_introspections_total{result="${result}"} ${count}`);
    }

    lines.push('# HELP heimdall_seat_limit_blocks_total Seat assignment attempts blocked by max_seats');
    lines.push('# TYPE heimdall_seat_limit_blocks_total counter');
    for (const [moduleId, count] of this.seatLimitBlocks.entries()) {
      lines.push(`heimdall_seat_limit_blocks_total{module="${moduleId}"} ${count}`);
    }

    if (this.circuitStates.size > 0) {
      lines.push('# HELP heimdall_circuit_breaker_state Circuit breaker state (0=closed, 1=open, 2=half_open)');
      lines.push('# TYPE heimdall_circuit_breaker_state gauge');
      for (const [name, getter] of this.circuitStates.entries()) {
        lines.push(`heimdall_circuit_breaker_state{service="${name}"} ${getter()}`);
      }
    }

    return `${lines.join('\n')}\n`;
  }
}
