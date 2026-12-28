import { useCallback, useEffect, useRef } from 'react';
import { ApiClientError } from '../lib/apiClient.ts';
import {
  base64ToAudioBuffer24kHz,
  computeNormalizedRms,
  downsampleTo16kHz,
  float32ToInt16Base64,
  MIC_WORKLET_CODE,
} from '../lib/audioUtils.ts';
import { liveSocketService } from '../services/liveSocketService.ts';
import { sessionService } from '../services/sessionService.ts';
import { useMentorStore } from '../stores/useMentorStore.ts';

export function useLiveMentor() {
  const liveStatus = useMentorStore((s) => s.liveStatus);
  const isMuted = useMentorStore((s) => s.isMuted);
  const elapsedSeconds = useMentorStore((s) => s.liveElapsedSeconds);
  const errorMessage = useMentorStore((s) => s.liveError);

  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const scriptNodeRef = useRef<ScriptProcessorNode | null>(null);
  const inputAnalyserRef = useRef<AnalyserNode | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextStartTimeRef = useRef<number>(0);
  const isMutedRef = useRef<boolean>(false);
  const isClosingRef = useRef<boolean>(false);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    if (liveStatus !== 'listening' && liveStatus !== 'speaking') {
      return;
    }
    const timer = window.setInterval(() => {
      useMentorStore.getState().incrementElapsedSeconds();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [liveStatus]);

  const stopPlaybackQueue = useCallback(() => {
    for (const source of activeSourcesRef.current) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // Ignore already stopped sources
      }
    }
    activeSourcesRef.current.clear();
    nextStartTimeRef.current = 0;
  }, []);

  const cleanupResources = useCallback(() => {
    isClosingRef.current = true;
    stopPlaybackQueue();

    if (workletNodeRef.current) {
      try {
        workletNodeRef.current.port.onmessage = null;
        workletNodeRef.current.disconnect();
      } catch {
        // Ignore
      }
      workletNodeRef.current = null;
    }

    if (scriptNodeRef.current) {
      try {
        scriptNodeRef.current.onaudioprocess = null;
        scriptNodeRef.current.disconnect();
      } catch {
        // Ignore
      }
      scriptNodeRef.current = null;
    }

    if (micStreamRef.current) {
      for (const track of micStreamRef.current.getTracks()) {
        track.stop();
      }
      micStreamRef.current = null;
    }

    if (inputCtxRef.current) {
      inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
    }

    if (outputCtxRef.current) {
      outputCtxRef.current.close().catch(() => {});
      outputCtxRef.current = null;
    }

    inputAnalyserRef.current = null;
    outputAnalyserRef.current = null;

    if (wsRef.current) {
      try {
        if (
          wsRef.current.readyState === WebSocket.OPEN ||
          wsRef.current.readyState === WebSocket.CONNECTING
        ) {
          wsRef.current.close();
        }
      } catch {
        // Ignore
      }
      wsRef.current = null;
    }
  }, [stopPlaybackQueue]);

  const stopSession = useCallback(() => {
    const store = useMentorStore.getState();
    const wasActive =
      store.liveStatus === 'listening' ||
      store.liveStatus === 'speaking' ||
      store.liveStatus === 'connecting';

    cleanupResources();
    store.finalizeVoiceTurn('both', false);
    store.setLiveStatus('idle');
    store.setIsMuted(false);
    store.resetElapsedSeconds();

    if (wasActive) {
      store.recordSystemEvent({
        source: 'live-ws',
        summary: 'Voice session stopped',
        severity: 'info',
      });
    }
  }, [cleanupResources]);

  const scheduleAudioChunk = useCallback((base64Data: string) => {
    const outputCtx = outputCtxRef.current;
    const outputAnalyser = outputAnalyserRef.current;
    if (!outputCtx || !outputAnalyser) return;

    if (outputCtx.state === 'suspended') {
      outputCtx.resume().catch(() => {});
    }

    const audioBuffer = base64ToAudioBuffer24kHz(base64Data, outputCtx);
    const source = outputCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(outputAnalyser);

    const now = outputCtx.currentTime;
    if (nextStartTimeRef.current < now) {
      nextStartTimeRef.current = now + 0.02;
    }

    const startTime = nextStartTimeRef.current;
    nextStartTimeRef.current = startTime + audioBuffer.duration;

    activeSourcesRef.current.add(source);
    useMentorStore.getState().setLiveStatus('speaking');

    source.onended = () => {
      activeSourcesRef.current.delete(source);
      if (activeSourcesRef.current.size === 0 && !isClosingRef.current) {
        const current = useMentorStore.getState().liveStatus;
        if (current === 'speaking') {
          useMentorStore.getState().setLiveStatus('listening');
        }
      }
    };

    source.start(startTime);
  }, []);

  const startSession = useCallback(
    async (options?: { autoGreet?: boolean }) => {
      const store = useMentorStore.getState();
      if (
        store.liveStatus === 'connecting' ||
        store.liveStatus === 'listening' ||
        store.liveStatus === 'speaking'
      ) {
        return;
      }

      store.setLiveError(null);
      store.resetElapsedSeconds();
      store.setIsMuted(false);
      isMutedRef.current = false;
      isClosingRef.current = false;
      store.setLiveStatus('connecting');

      store.recordSystemEvent({
        source: 'audio',
        summary: 'Requesting microphone access',
        detail: '16kHz PCM capture',
        severity: 'info',
      });

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch (err) {
        const msg =
          err instanceof Error && err.name === 'NotAllowedError'
            ? 'Microphone access was denied. Enable mic permission or use Text Fallback mode.'
            : 'Could not access microphone. Check your audio input device or switch to Text Fallback.';
        store.setLiveError(msg);
        store.setLiveStatus('error');
        store.recordSystemEvent({
          source: 'audio',
          summary: 'Microphone unavailable',
          detail: msg,
          severity: 'error',
        });
        return;
      }

      micStreamRef.current = stream;

      try {
        const inputCtx = new AudioContext({ sampleRate: 16000 });
        const outputCtx = new AudioContext({ sampleRate: 24000 });
        await Promise.all([inputCtx.resume(), outputCtx.resume()]);

        inputCtxRef.current = inputCtx;
        outputCtxRef.current = outputCtx;

        const inputAnalyser = inputCtx.createAnalyser();
        inputAnalyser.fftSize = 256;
        inputAnalyserRef.current = inputAnalyser;

        const outputAnalyser = outputCtx.createAnalyser();
        outputAnalyser.fftSize = 256;
        outputAnalyser.connect(outputCtx.destination);
        outputAnalyserRef.current = outputAnalyser;

        const sendPcmFrame = (rawFloat32: Float32Array) => {
          const ws = wsRef.current;
          if (
            isMutedRef.current ||
            isClosingRef.current ||
            ws?.readyState !== WebSocket.OPEN
          ) {
            return;
          }
          const downsampled = downsampleTo16kHz(rawFloat32, inputCtx.sampleRate);
          const base64 = float32ToInt16Base64(downsampled);
          ws.send(liveSocketService.serializeFrame({ type: 'audio', data: base64 }));
        };

        const source = inputCtx.createMediaStreamSource(stream);
        source.connect(inputAnalyser);

        if (inputCtx.audioWorklet) {
          try {
            const blob = new Blob([MIC_WORKLET_CODE], {
              type: 'application/javascript',
            });
            const moduleUrl = URL.createObjectURL(blob);
            await inputCtx.audioWorklet.addModule(moduleUrl);
            URL.revokeObjectURL(moduleUrl);

            const workletNode = new AudioWorkletNode(
              inputCtx,
              'pcm-capture-processor'
            );
            workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
              sendPcmFrame(event.data);
            };
            source.connect(workletNode);
            workletNodeRef.current = workletNode;
          } catch {
            const scriptNode = inputCtx.createScriptProcessor(4096, 1, 1);
            const silentGain = inputCtx.createGain();
            silentGain.gain.value = 0;
            scriptNode.onaudioprocess = (e) => {
              sendPcmFrame(e.inputBuffer.getChannelData(0));
            };
            source.connect(scriptNode);
            scriptNode.connect(silentGain);
            silentGain.connect(inputCtx.destination);
            scriptNodeRef.current = scriptNode;
          }
        } else {
          const scriptNode = inputCtx.createScriptProcessor(4096, 1, 1);
          const silentGain = inputCtx.createGain();
          silentGain.gain.value = 0;
          scriptNode.onaudioprocess = (e) => {
            sendPcmFrame(e.inputBuffer.getChannelData(0));
          };
          source.connect(scriptNode);
          scriptNode.connect(silentGain);
          silentGain.connect(inputCtx.destination);
          scriptNodeRef.current = scriptNode;
        }

        await sessionService.ready();

        // The user pressed Stop while the microphone was loading.
        if (inputCtxRef.current !== inputCtx) return;

        // Opened last, with no waiting before the handlers below are attached.
        // Otherwise a fast reply from the server would be missed.
        const wsUrl = liveSocketService.buildWebSocketUrl({
          voice: store.voice,
          focusArea: store.focusArea,
          autoGreet: options?.autoGreet !== false,
        });
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onmessage = (event) => {
          const parsed = liveSocketService.parseServerEvent(event.data as string);
          if (!parsed) return;
          const currentStore = useMentorStore.getState();

          switch (parsed.type) {
            case 'ready':
              currentStore.setLiveStatus('listening');
              currentStore.recordSystemEvent({
                source: 'live-ws',
                summary: 'Live voice session connected',
                detail: `Voice: ${currentStore.voice} · Focus: ${currentStore.focusArea}`,
                severity: 'success',
              });
              break;
            case 'audio':
              if (parsed.data) {
                scheduleAudioChunk(parsed.data);
              }
              break;
            case 'input_transcript':
              if (parsed.text) {
                currentStore.appendUserVoiceChunk(parsed.text);
              }
              break;
            case 'output_transcript':
              if (parsed.text) {
                currentStore.appendModelVoiceChunk(parsed.text);
              }
              break;
            case 'turn_complete':
              currentStore.finalizeVoiceTurn('both', false);
              break;
            case 'interrupted':
              stopPlaybackQueue();
              currentStore.finalizeVoiceTurn('model', true);
              currentStore.setLiveStatus('listening');
              currentStore.recordSystemEvent({
                source: 'live-ws',
                summary: 'Barge-in interruption handled',
                severity: 'info',
              });
              break;
            case 'rejected':
              currentStore.setChatError(parsed.message);
              currentStore.recordSystemEvent({
                source: 'live-ws',
                summary: 'Typed message not sent',
                detail: parsed.message,
                severity: 'warning',
              });
              break;
            case 'error':
              // Close open transcript lines so the next session starts new ones.
              currentStore.finalizeVoiceTurn('both', false);
              currentStore.setLiveError(
                parsed.message || 'Live voice session encountered an error.'
              );
              currentStore.recordSystemEvent({
                source: 'live-ws',
                summary: 'Live session error',
                detail: parsed.message,
                severity: 'error',
              });
              cleanupResources();
              currentStore.setLiveStatus('error');
              break;
            case 'closed':
              if (!isClosingRef.current) {
                cleanupResources();
                currentStore.finalizeVoiceTurn('both', false);
                currentStore.setLiveStatus('idle');
                currentStore.recordSystemEvent({
                  source: 'live-ws',
                  summary: 'Live voice session closed by server',
                  severity: 'info',
                });
              }
              break;
          }
        };

        ws.onerror = () => {
          if (!isClosingRef.current) {
            const currentStore = useMentorStore.getState();
            const errText = 'WebSocket connection to the voice mentor failed.';
            currentStore.setLiveError(errText);
            currentStore.recordSystemEvent({
              source: 'live-ws',
              summary: 'WebSocket connection error',
              detail: errText,
              severity: 'error',
            });
            cleanupResources();
            currentStore.setLiveStatus('error');
          }
        };

        ws.onclose = () => {
          if (!isClosingRef.current) {
            cleanupResources();
            const currentStore = useMentorStore.getState();
            currentStore.finalizeVoiceTurn('both', false);
            if (currentStore.liveStatus !== 'error') {
              currentStore.setLiveStatus('idle');
            }
          }
        };
      } catch (err) {
        const msg =
          err instanceof ApiClientError
            ? err.message
            : 'Voice could not start. Check your audio device and try again.';
        const currentStore = useMentorStore.getState();
        currentStore.setLiveError(msg);
        currentStore.recordSystemEvent({
          source: 'audio',
          summary: 'Audio pipeline setup failed',
          detail: msg,
          severity: 'error',
        });
        cleanupResources();
        currentStore.setLiveStatus('error');
      }
    },
    [scheduleAudioChunk, stopPlaybackQueue, cleanupResources]
  );

  const toggleMute = useCallback(() => {
    const currentStore = useMentorStore.getState();
    const nextMuted = !currentStore.isMuted;
    currentStore.setIsMuted(nextMuted);
    currentStore.recordSystemEvent({
      source: 'audio',
      summary: nextMuted ? 'Microphone muted' : 'Microphone unmuted',
      severity: 'info',
    });
  }, []);

  const sendTextInVoiceSession = useCallback((text: string): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    useMentorStore.getState().setChatError(null, null);
    ws.send(liveSocketService.serializeFrame({ type: 'text', text }));
    useMentorStore.getState().recordSystemEvent({
      source: 'live-ws',
      summary: 'Sent text context into live session',
      severity: 'info',
    });
    return true;
  }, []);

  const getAudioLevels = useCallback(() => {
    return {
      mic: isMutedRef.current ? 0 : computeNormalizedRms(inputAnalyserRef.current),
      speaker: computeNormalizedRms(outputAnalyserRef.current),
    };
  }, []);

  useEffect(() => {
    return () => {
      cleanupResources();
    };
  }, [cleanupResources]);

  return {
    status: liveStatus,
    isMuted,
    elapsedSeconds,
    errorMessage,
    startSession,
    stopSession,
    toggleMute,
    sendTextInVoiceSession,
    getAudioLevels,
    clearError: () => useMentorStore.getState().setLiveError(null),
  };
}
