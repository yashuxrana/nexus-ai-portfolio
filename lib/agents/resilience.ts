type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

type RequestSample = { at: number; failed: boolean };

class CircuitBreaker {
  private state: CircuitState = 'CLOSED';
  private openedAt = 0;
  private halfOpenInFlight = false;
  private readonly samples: RequestSample[] = [];

  mayRequest() {
    const now = Date.now();
    if (this.state === 'OPEN') {
      if (now - this.openedAt < 30_000) return false;
      this.state = 'HALF_OPEN';
    }
    if (this.state === 'HALF_OPEN') {
      if (this.halfOpenInFlight) return false;
      this.halfOpenInFlight = true;
    }
    return true;
  }

  record(failed: boolean) {
    const now = Date.now();
    this.samples.push({ at: now, failed });
    while (this.samples.length && now - this.samples[0].at > 60_000) this.samples.shift();
    if (this.state === 'HALF_OPEN') {
      this.halfOpenInFlight = false;
      if (!failed) { this.state = 'CLOSED'; this.samples.length = 0; return; }
      this.trip(now); return;
    }
    if (this.samples.length >= 20 && this.samples.filter((sample) => sample.failed).length / this.samples.length > 0.3) this.trip(now);
  }

  private trip(now: number) { this.state = 'OPEN'; this.openedAt = now; this.halfOpenInFlight = false; }
}

const breakers = new Map<string, CircuitBreaker>();
const searchCache = new Map<string, { expiresAt: number; value: Response }>();

export class CircuitOpenError extends Error {
  constructor(service: string) { super(`${service} circuit breaker is open`); }
}

export async function requestWithResilience(service: string, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const breaker = breakers.get(service) ?? new CircuitBreaker();
  breakers.set(service, breaker);
  if (!breaker.mayRequest()) throw new CircuitOpenError(service);

  const cacheKey = service === 'search' ? await sha256(`${String(input)}:${init?.body ?? ''}`) : undefined;
  const cached = cacheKey && searchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value.clone();

  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const response = await fetch(input, init);
      if (response.ok) {
        breaker.record(false);
        if (cacheKey) searchCache.set(cacheKey, { expiresAt: Date.now() + 86_400_000, value: response.clone() });
        return response;
      }
      if (response.status < 429 && response.status < 500) { breaker.record(true); return response; }
      lastError = new Error(`${service} returned HTTP ${response.status}`);
      const retryAfter = response.status === 429 ? parseRetryAfter(response.headers.get('retry-after')) : undefined;
      if (attempt < 4) await delay(retryAfter ?? fullJitterDelay(attempt));
    } catch (error) {
      lastError = error;
      if (attempt < 4) await delay(fullJitterDelay(attempt));
    }
  }
  breaker.record(true);
  throw lastError instanceof Error ? lastError : new Error(`${service} request failed`);
}

function fullJitterDelay(attempt: number) {
  const exponential = Math.min(32_000, 1_000 * 2 ** attempt);
  return exponential + Math.random() * 0.5 * exponential;
}
function parseRetryAfter(value: string | null) {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.min(32_000, seconds * 1_000);
  const dateDelay = Date.parse(value) - Date.now();
  return Number.isFinite(dateDelay) ? Math.min(32_000, Math.max(0, dateDelay)) : undefined;
}
function delay(ms: number) { return new Promise((resolve) => setTimeout(resolve, ms)); }
async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function executeWithResilience<T>(service: string, operation: () => Promise<T>): Promise<T> {
  const breaker = breakers.get(service) ?? new CircuitBreaker();
  breakers.set(service, breaker);
  if (!breaker.mayRequest()) throw new CircuitOpenError(service);
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try { const result = await operation(); breaker.record(false); return result; }
    catch (error) { lastError = error; if (attempt < 4) await delay(fullJitterDelay(attempt)); }
  }
  breaker.record(true);
  throw lastError instanceof Error ? lastError : new Error(`${service} request failed`);
}