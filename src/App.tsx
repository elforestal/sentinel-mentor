import { useEffect, useRef } from 'react';
import { Download, MessageSquare, Mic } from 'lucide-react';
import { maskSensitiveText } from '../server/masking.ts';
import { AcousticStage } from './components/AcousticStage.tsx';
import { ComposerDock } from './components/ComposerDock.tsx';
import { ConfirmActionModal } from './components/ConfirmActionModal.tsx';
import { ExecutiveHeader } from './components/ExecutiveHeader.tsx';
import { LivingGridBackground } from './components/LivingGridBackground.tsx';
import { SessionConfigDeck } from './components/SessionConfigDeck.tsx';
import { SystemDiagnosticsPanel } from './components/SystemDiagnosticsPanel.tsx';
import { TranscriptFeed } from './components/TranscriptFeed.tsx';
import { useChatMutation } from './hooks/useChatMutation.ts';
import { useHealthQuery } from './hooks/useHealthQuery.ts';
import { useLiveMentor } from './hooks/useLiveMentor.ts';
import { exportTranscriptMarkdown } from './lib/exportTranscript.ts';
import { sessionService } from './services/sessionService.ts';
import { useMentorStore } from './stores/useMentorStore.ts';
import {
  FOCUS_AREAS,
  type InteractionMode,
  type PracticeStarter,
} from './types/mentor.ts';

export default function App() {
  const mode = useMentorStore((s) => s.mode);
  const focusArea = useMentorStore((s) => s.focusArea);
  const voice = useMentorStore((s) => s.voice);
  const draft = useMentorStore((s) => s.draft);
  const messages = useMentorStore((s) => s.messages);
  const chatError = useMentorStore((s) => s.chatError);
  const lastFailedPrompt = useMentorStore((s) => s.lastFailedPrompt);
  const eventLog = useMentorStore((s) => s.eventLog);
  const lastChatLatencyMs = useMentorStore((s) => s.lastChatLatencyMs);
  const isResetModalOpen = useMentorStore((s) => s.isResetModalOpen);

  const setMode = useMentorStore((s) => s.setMode);
  const setFocusArea = useMentorStore((s) => s.setFocusArea);
  const setVoice = useMentorStore((s) => s.setVoice);
  const setDraft = useMentorStore((s) => s.setDraft);
  const setResetModalOpen = useMentorStore((s) => s.setResetModalOpen);
  const clearEventLog = useMentorStore((s) => s.clearEventLog);

  const textInputRef = useRef<HTMLTextAreaElement | null>(null);

  const healthQuery = useHealthQuery();
  const chatMutation = useChatMutation();
  const liveMentor = useLiveMentor();

  useEffect(() => {
    sessionService
      .ready()
      .then(({ messages: stored }) =>
        useMentorStore.getState().restoreMessages(stored)
      )
      // Sending a message or starting voice tries again and shows any error.
      .catch(() => {});
  }, []);

  const isVoiceConnected =
    liveMentor.status === 'listening' ||
    liveMentor.status === 'speaking' ||
    liveMentor.status === 'connecting';

  const activeFocus =
    FOCUS_AREAS.find((area) => area.id === focusArea) ?? FOCUS_AREAS[0];

  const handleModeChange = (nextMode: InteractionMode) => {
    if (nextMode === 'text' && isVoiceConnected) {
      liveMentor.stopSession();
    }
    setMode(nextMode);
    if (nextMode === 'text') {
      window.setTimeout(() => textInputRef.current?.focus(), 50);
    }
  };

  const handleStartVoice = () => {
    useMentorStore.getState().setChatError(null, null);
    void liveMentor.startSession({ autoGreet: messages.length === 0 });
  };

  const handleStopVoice = () => {
    liveMentor.stopSession();
  };

  const sendMessage = async (rawText: string) => {
    // The server masks again and does not trust this. Doing it here too keeps
    // secrets out of the transcript on screen, Retry, and exported files.
    const trimmed = maskSensitiveText(rawText.trim());
    if (!trimmed) return;

    if (
      liveMentor.status === 'listening' ||
      liveMentor.status === 'speaking'
    ) {
      const sent = liveMentor.sendTextInVoiceSession(trimmed);
      if (sent) {
        useMentorStore.getState().finalizeVoiceTurn('both', false);
        useMentorStore.getState().appendMessage({
          role: 'user',
          text: trimmed,
          modality: 'text',
        });
        setDraft('');
        return;
      }
    }

    if (chatMutation.isStreaming) return;
    setDraft('');
    try {
      await chatMutation.sendChatPrompt({ userText: trimmed });
    } catch {
      // Error surfaced cleanly via Zustand chatError state
    }
  };

  const handleRetryFailedPrompt = () => {
    if (!lastFailedPrompt || chatMutation.isStreaming) return;
    void chatMutation
      .sendChatPrompt({ userText: lastFailedPrompt, skipUserAppend: true })
      .catch(() => {});
  };

  const handleSelectStarter = (starter: PracticeStarter) => {
    setFocusArea(starter.focusArea);
    void sendMessage(starter.prompt);
  };

  const handleRequestChallenge = () => {
    const prompt =
      focusArea === 'general'
        ? 'Give me a short, realistic Agentic AI security scenario or question to talk through.'
        : `Give me a short, realistic scenario focused on ${activeFocus.label} and ask how I would handle it.`;
    void sendMessage(prompt);
  };

  const executeResetSession = async () => {
    if (isVoiceConnected) {
      liveMentor.stopSession();
    }
    chatMutation.cancelStream();
    setResetModalOpen(false);
    try {
      await sessionService.reset();
      useMentorStore.getState().resetSession();
    } catch {
      // Keep the transcript on screen, because the server may still hold it.
      useMentorStore
        .getState()
        .setChatError('The conversation could not be cleared. Please try New Session again.');
    }
  };

  const handleRequestNewSession = () => {
    if (messages.length > 0 || isVoiceConnected) {
      setResetModalOpen(true);
      return;
    }
    void executeResetSession();
  };

  return (
    <div className="relative min-h-screen flex flex-col text-slate-100">
      <LivingGridBackground />

      <ExecutiveHeader
        focusArea={focusArea}
        isFocusLocked={isVoiceConnected}
        onSelectFocus={setFocusArea}
        onRequestNewSession={handleRequestNewSession}
      />

      <main className="relative z-10 flex-1 max-w-[1440px] w-full mx-auto px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left HUD Column: Voice Console + Config + Real System Diagnostics */}
        <div className="lg:col-span-5 flex flex-col gap-6">
          <section
            aria-label="Voice mentorship console"
            className="bg-[#111827]/95 border border-slate-800/90 rounded-xl p-6 space-y-6"
          >
            <div className="flex items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-xl font-semibold tracking-tight text-slate-50">
                  Agentic AI Security Coach
                </h1>
                <p className="text-xs text-slate-400 mt-0.5">
                  Strict, supportive real-time mentorship
                </p>
              </div>

              <div
                role="tablist"
                aria-label="Interaction mode"
                className="flex items-center gap-1 p-1 bg-[#0b1120] border border-slate-800 rounded-lg shrink-0"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'voice'}
                  onClick={() => handleModeChange('voice')}
                  className={`inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 ${
                    mode === 'voice'
                      ? 'bg-[#161f31] text-slate-50 border border-slate-700/80'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  <Mic className="w-3.5 h-3.5" />
                  Voice
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'text'}
                  onClick={() => handleModeChange('text')}
                  className={`inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 ${
                    mode === 'text'
                      ? 'bg-[#161f31] text-slate-50 border border-slate-700/80'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  Text
                </button>
              </div>
            </div>

            <div className="border-t border-slate-800/90">
              {mode === 'voice' ? (
                <AcousticStage
                  status={liveMentor.status}
                  isMuted={liveMentor.isMuted}
                  elapsedSeconds={liveMentor.elapsedSeconds}
                  errorMessage={liveMentor.errorMessage}
                  getAudioLevels={liveMentor.getAudioLevels}
                  onStartVoice={handleStartVoice}
                  onStopVoice={handleStopVoice}
                  onToggleMute={liveMentor.toggleMute}
                  onSwitchToText={() => handleModeChange('text')}
                />
              ) : (
                <div className="py-7 px-4 text-center space-y-4">
                  <div className="mx-auto w-12 h-12 rounded-full bg-[#161f31] border border-slate-700 flex items-center justify-center text-sky-400">
                    <MessageSquare className="w-5 h-5" />
                  </div>
                  <div className="max-w-sm mx-auto space-y-1.5">
                    <h2 className="font-display text-base font-semibold text-slate-100">
                      Text Chat Fallback Active
                    </h2>
                    <p className="text-sm text-slate-400 leading-relaxed">
                      Type your reasoning in the conversation deck. Your mentor
                      evaluates and corrects mistakes in real time.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleModeChange('voice')}
                    className="inline-flex items-center gap-2 min-h-[40px] px-5 py-2 rounded-lg border border-slate-700 bg-[#161f31] text-sm font-medium text-slate-100 hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
                  >
                    <Mic className="w-4 h-4 text-sky-400" />
                    Switch to Voice Mode
                  </button>
                </div>
              )}
            </div>

            <SessionConfigDeck
              mode={mode}
              focusArea={focusArea}
              voice={voice}
              isVoiceConnected={isVoiceConnected}
              isChallengeDisabled={
                chatMutation.isStreaming || liveMentor.status === 'connecting'
              }
              onFocusChange={setFocusArea}
              onVoiceChange={setVoice}
              onRequestChallenge={handleRequestChallenge}
            />
          </section>

          <SystemDiagnosticsPanel
            health={healthQuery.data}
            isHealthLoading={healthQuery.isLoading}
            isHealthFetching={healthQuery.isFetching}
            healthError={healthQuery.error}
            onRefreshHealth={() => {
              void healthQuery.refetch();
            }}
            liveStatus={liveMentor.status}
            messages={messages}
            lastChatLatencyMs={lastChatLatencyMs}
            eventLog={eventLog}
            onClearEventLog={clearEventLog}
          />
        </div>

        {/* Right HUD Column: Unified Conversation & Composer */}
        <section
          aria-label="Conversation transcript and text chat"
          className="lg:col-span-7 bg-[#111827]/95 border border-slate-800/90 rounded-xl flex flex-col h-[calc(100vh-7.5rem)] min-h-[580px]"
        >
          <div className="px-6 py-4 border-b border-slate-800/90 flex items-center justify-between gap-4 shrink-0">
            <div className="min-w-0">
              <h2 className="font-display text-base font-semibold text-slate-50 truncate">
                Conversation
              </h2>
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <span className="tabular-nums">
                  {messages.length} {messages.length === 1 ? 'turn' : 'turns'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="truncate">{activeFocus.label}</span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() =>
                  exportTranscriptMarkdown(messages, activeFocus.label)
                }
                disabled={messages.length === 0}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-700/80 bg-[#0b1120] text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
              >
                <Download className="w-3.5 h-3.5" />
                Export
              </button>
            </div>
          </div>

          <TranscriptFeed
            messages={messages}
            isTextGenerating={chatMutation.isStreaming}
            onSelectStarter={handleSelectStarter}
          />

          <ComposerDock
            inputRef={textInputRef}
            draft={draft}
            liveStatus={liveMentor.status}
            isStreaming={chatMutation.isStreaming}
            chatError={chatError}
            canRetry={Boolean(lastFailedPrompt)}
            onDraftChange={setDraft}
            onSubmit={() => {
              void sendMessage(draft);
            }}
            onCancelStream={chatMutation.cancelStream}
            onRetry={handleRetryFailedPrompt}
          />
        </section>
      </main>

      <ConfirmActionModal
        isOpen={isResetModalOpen}
        title="Start a fresh mentorship session?"
        description="This will close any active voice connection and clear the current conversation transcript from this workspace."
        confirmLabel="Clear & Start Fresh"
        onConfirm={() => void executeResetSession()}
        onCancel={() => setResetModalOpen(false)}
      />
    </div>
  );
}
