import type {
  FocusAreaId,
  LiveClientFrame,
  LiveServerEvent,
  VoiceName,
} from '../types/mentor.ts';

export const liveSocketService = {
  buildWebSocketUrl(params: {
    voice: VoiceName;
    focusArea: FocusAreaId;
    autoGreet: boolean;
  }): string {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const greetParam = params.autoGreet ? '1' : '0';
    return `${protocol}//${window.location.host}/api/live?voice=${encodeURIComponent(
      params.voice
    )}&focusArea=${encodeURIComponent(params.focusArea)}&greet=${greetParam}`;
  },

  serializeFrame(frame: LiveClientFrame): string {
    return JSON.stringify(frame);
  },

  parseServerEvent(rawData: string): LiveServerEvent | null {
    try {
      const parsed = JSON.parse(rawData) as Record<string, unknown>;
      if (typeof parsed.type !== 'string') return null;
      return parsed as unknown as LiveServerEvent;
    } catch {
      return null;
    }
  },
};
