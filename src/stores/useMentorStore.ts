import { create } from 'zustand';
import type {
  ConversationMessage,
  FocusAreaId,
  InteractionMode,
  LiveSessionStatus,
  StoredTurn,
  SystemEventEntry,
  SystemEventSeverity,
  VoiceName,
} from '../types/mentor.ts';

function formatTime(date: Date): string {
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function nowTime(): string {
  return formatTime(new Date());
}

function nowPreciseTime(): string {
  return new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

interface MentorStoreState {
  mode: InteractionMode;
  focusArea: FocusAreaId;
  voice: VoiceName;
  draft: string;
  messages: ConversationMessage[];
  liveStatus: LiveSessionStatus;
  isMuted: boolean;
  liveElapsedSeconds: number;
  liveError: string | null;
  chatError: string | null;
  lastFailedPrompt: string | null;
  activeUserVoiceId: string | null;
  activeModelVoiceId: string | null;
  eventLog: SystemEventEntry[];
  lastChatLatencyMs: number | null;
  isResetModalOpen: boolean;

  setMode: (mode: InteractionMode) => void;
  setFocusArea: (focusArea: FocusAreaId) => void;
  setVoice: (voice: VoiceName) => void;
  setDraft: (draft: string) => void;
  setLiveStatus: (status: LiveSessionStatus) => void;
  setIsMuted: (muted: boolean) => void;
  incrementElapsedSeconds: () => void;
  resetElapsedSeconds: () => void;
  setLiveError: (error: string | null) => void;
  setChatError: (error: string | null, failedPrompt?: string | null) => void;
  setLastChatLatencyMs: (ms: number | null) => void;
  setResetModalOpen: (open: boolean) => void;

  appendMessage: (msg: Omit<ConversationMessage, 'id' | 'timestamp'> & { id?: string }) => string;
  appendMessageDelta: (id: string, delta: string) => void;
  finalizeMessage: (id: string, patch?: Partial<ConversationMessage>) => void;
  removeMessage: (id: string) => void;

  appendUserVoiceChunk: (chunk: string) => void;
  appendModelVoiceChunk: (chunk: string) => void;
  finalizeVoiceTurn: (which: 'user' | 'model' | 'both', interrupted?: boolean) => void;

  recordSystemEvent: (event: {
    source: SystemEventEntry['source'];
    summary: string;
    detail?: string;
    severity: SystemEventSeverity;
    durationMs?: number;
  }) => void;
  clearEventLog: () => void;
  restoreMessages: (turns: StoredTurn[]) => void;
  resetSession: () => void;
}

export const useMentorStore = create<MentorStoreState>((set, get) => ({
  mode: 'voice',
  focusArea: 'general',
  voice: 'Charon',
  draft: '',
  messages: [],
  liveStatus: 'idle',
  isMuted: false,
  liveElapsedSeconds: 0,
  liveError: null,
  chatError: null,
  lastFailedPrompt: null,
  activeUserVoiceId: null,
  activeModelVoiceId: null,
  eventLog: [],
  lastChatLatencyMs: null,
  isResetModalOpen: false,

  setMode: (mode) => set({ mode }),
  setFocusArea: (focusArea) => set({ focusArea }),
  setVoice: (voice) => set({ voice }),
  setDraft: (draft) => set({ draft }),
  setLiveStatus: (liveStatus) => set({ liveStatus }),
  setIsMuted: (isMuted) => set({ isMuted }),
  incrementElapsedSeconds: () =>
    set((state) => ({ liveElapsedSeconds: state.liveElapsedSeconds + 1 })),
  resetElapsedSeconds: () => set({ liveElapsedSeconds: 0 }),
  setLiveError: (liveError) => set({ liveError }),
  setChatError: (chatError, failedPrompt = null) =>
    set({ chatError, lastFailedPrompt: failedPrompt }),
  setLastChatLatencyMs: (lastChatLatencyMs) => set({ lastChatLatencyMs }),
  setResetModalOpen: (isResetModalOpen) => set({ isResetModalOpen }),

  appendMessage: (msg) => {
    const id = msg.id ?? makeId(msg.role);
    const next: ConversationMessage = {
      ...msg,
      id,
      timestamp: nowTime(),
    };
    set((state) => ({ messages: [...state.messages, next] }));
    return id;
  },

  appendMessageDelta: (id, delta) => {
    set((state) => ({
      messages: state.messages.map((m) =>
        m.id === id ? { ...m, text: `${m.text}${delta}` } : m
      ),
    }));
  },

  finalizeMessage: (id, patch) => {
    set((state) => ({
      messages: state.messages.map((m) =>
        m.id === id ? { ...m, isStreaming: false, ...patch } : m
      ),
    }));
  },

  removeMessage: (id) => {
    set((state) => ({
      messages: state.messages.filter((m) => m.id !== id),
    }));
  },

  appendUserVoiceChunk: (chunk) => {
    const existingId = get().activeUserVoiceId;
    if (existingId) {
      get().appendMessageDelta(existingId, chunk);
      return;
    }
    const newId = makeId('voice-user');
    set((state) => ({
      activeUserVoiceId: newId,
      messages: [
        ...state.messages,
        {
          id: newId,
          role: 'user',
          text: chunk.trimStart(),
          modality: 'voice',
          timestamp: nowTime(),
          isStreaming: true,
        },
      ],
    }));
  },

  appendModelVoiceChunk: (chunk) => {
    if (get().activeUserVoiceId) {
      get().finalizeVoiceTurn('user', false);
    }
    const existingId = get().activeModelVoiceId;
    if (existingId) {
      get().appendMessageDelta(existingId, chunk);
      return;
    }
    const newId = makeId('voice-model');
    set((state) => ({
      activeModelVoiceId: newId,
      messages: [
        ...state.messages,
        {
          id: newId,
          role: 'model',
          text: chunk.trimStart(),
          modality: 'voice',
          timestamp: nowTime(),
          isStreaming: true,
        },
      ],
    }));
  },

  finalizeVoiceTurn: (which, interrupted = false) => {
    const { activeUserVoiceId, activeModelVoiceId } = get();
    const userId = which === 'user' || which === 'both' ? activeUserVoiceId : null;
    const modelId = which === 'model' || which === 'both' ? activeModelVoiceId : null;

    if (!userId && !modelId) return;

    set((state) => ({
      messages: state.messages.map((m) => {
        if (m.id === userId) {
          return { ...m, isStreaming: false };
        }
        if (m.id === modelId) {
          return {
            ...m,
            isStreaming: false,
            ...(interrupted ? { interrupted: true } : {}),
          };
        }
        return m;
      }),
      activeUserVoiceId:
        which === 'user' || which === 'both' ? null : state.activeUserVoiceId,
      activeModelVoiceId:
        which === 'model' || which === 'both' ? null : state.activeModelVoiceId,
    }));
  },

  recordSystemEvent: (event) => {
    const entry: SystemEventEntry = {
      id: makeId('evt'),
      timestamp: nowPreciseTime(),
      ...event,
    };
    set((state) => ({
      eventLog: [entry, ...state.eventLog].slice(0, 40),
    }));
  },

  clearEventLog: () => set({ eventLog: [] }),

  /** Shows the server's history after a page reload. */
  restoreMessages: (turns) => {
    if (get().messages.length > 0) return;
    set({
      messages: turns.map(({ role, text, modality, at }) => ({
        id: makeId(role),
        role,
        text,
        modality,
        timestamp: formatTime(new Date(at)),
      })),
    });
  },

  resetSession: () => {
    set({
      messages: [],
      draft: '',
      chatError: null,
      lastFailedPrompt: null,
      liveError: null,
      activeUserVoiceId: null,
      activeModelVoiceId: null,
      lastChatLatencyMs: null,
      isResetModalOpen: false,
    });
  },
}));
