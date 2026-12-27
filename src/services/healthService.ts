import { requestJson } from '../lib/apiClient.ts';
import type { HealthResponse, HealthWithMetrics } from '../types/mentor.ts';

export const healthService = {
  async getHealth(signal?: AbortSignal): Promise<HealthWithMetrics> {
    const { data, latencyMs } = await requestJson<HealthResponse>('/api/health', {
      method: 'GET',
      signal,
      timeoutMs: 6000,
    });

    return {
      ...data,
      latencyMs,
      checkedAt: new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
    };
  },
};
