export class ApiClientError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(message: string, status = 500, retryable = false) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.retryable = retryable;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

function mergeAbortSignals(
  externalSignal?: AbortSignal,
  timeoutMs?: number
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  let timeoutId: number | undefined;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  if (typeof timeoutMs === 'number' && timeoutMs > 0) {
    timeoutId = window.setTimeout(() => {
      controller.abort(new ApiClientError('Request timed out.', 408, true));
    }, timeoutMs);
  }

  const cleanup = () => {
    if (timeoutId !== undefined) {
      window.clearTimeout(timeoutId);
    }
    externalSignal?.removeEventListener('abort', onExternalAbort);
  };

  return { signal: controller.signal, cleanup };
}

export async function requestJson<T>(
  url: string,
  options: RequestOptions = {}
): Promise<{ data: T; latencyMs: number }> {
  const { method = 'GET', body, signal, timeoutMs = 10000, headers = {} } = options;
  const merged = mergeAbortSignals(signal, timeoutMs);
  const startedAt = performance.now();

  try {
    const response = await fetch(url, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: merged.signal,
    });

    const latencyMs = Math.round(performance.now() - startedAt);

    if (!response.ok) {
      let errorMsg = `Request failed (${response.status})`;
      try {
        const errJson = (await response.json()) as { error?: string };
        if (errJson?.error) errorMsg = errJson.error;
      } catch {
        // Ignore parse fallback
      }
      throw new ApiClientError(
        errorMsg,
        response.status,
        response.status >= 500 || response.status === 429
      );
    }

    const data = (await response.json()) as T;
    return { data, latencyMs };
  } catch (err) {
    if (err instanceof ApiClientError) {
      throw err;
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiClientError('Request cancelled.', 499, false);
    }
    throw new ApiClientError(
      'Could not reach the Sentinel Mentor server. Check that it is running.',
      0,
      true
    );
  } finally {
    merged.cleanup();
  }
}

export async function streamSseEvents<TEvent>(
  url: string,
  options: {
    body: unknown;
    signal?: AbortSignal;
    timeoutMs?: number;
    onEvent: (event: TEvent) => void;
  }
): Promise<{ latencyMs: number }> {
  const { body, signal, timeoutMs = 45000, onEvent } = options;
  const merged = mergeAbortSignals(signal, timeoutMs);
  const startedAt = performance.now();

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: merged.signal,
    });

    if (!response.ok || !response.body) {
      let errMsg = `Stream failed (${response.status})`;
      try {
        const payload = (await response.json()) as { error?: string };
        if (payload?.error) errMsg = payload.error;
      } catch {
        // Ignore parse fallback
      }
      throw new ApiClientError(
        errMsg,
        response.status,
        response.status >= 500 || response.status === 429
      );
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        const dataLine = block
          .split('\n')
          .find((line) => line.startsWith('data: '));
        if (!dataLine) continue;

        const payload = JSON.parse(dataLine.slice(6)) as TEvent;
        onEvent(payload);
      }
    }

    return { latencyMs: Math.round(performance.now() - startedAt) };
  } catch (err) {
    if (err instanceof ApiClientError) {
      throw err;
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiClientError('Response cancelled.', 499, false);
    }
    throw new ApiClientError(
      'The connection to the Sentinel Mentor server failed. Please try again.',
      0,
      true
    );
  } finally {
    merged.cleanup();
  }
}
