import { useQuery } from '@tanstack/react-query';
import { healthService } from '../services/healthService.ts';
import { useMentorStore } from '../stores/useMentorStore.ts';
import type { HealthWithMetrics } from '../types/mentor.ts';

export function useHealthQuery() {
  return useQuery<HealthWithMetrics, Error>({
    queryKey: ['system', 'health'],
    queryFn: async ({ signal }) => {
      const recordEvent = useMentorStore.getState().recordSystemEvent;
      try {
        const result = await healthService.getHealth(signal);
        recordEvent({
          source: 'health',
          summary: result.configured
            ? 'Backend reachable; API key set (not tested)'
            : 'Backend reachable; API key missing',
          detail: `GET /api/health · 200 OK`,
          severity: result.configured ? 'success' : 'warning',
          durationMs: result.latencyMs,
        });
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Health check failed';
        recordEvent({
          source: 'health',
          summary: 'Backend health check failed',
          detail: message,
          severity: 'error',
        });
        throw err;
      }
    },
    refetchInterval: 30000,
    retry: 1,
    staleTime: 10000,
  });
}
