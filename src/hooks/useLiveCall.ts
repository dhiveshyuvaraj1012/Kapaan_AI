import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AddressLockState,
  DeliveryOrder,
  PolicyRule,
  PreferredLanguage,
  ResidentProfile,
  UsageMetricEntry,
} from "../data/mockOrders";
import { getFirebaseIdToken } from "../services/firebaseClient";

export type CallStatus = "idle" | "connecting" | "active" | "error";

export interface TranscriptEntry {
  id: string;
  speaker: "caller" | "guardian";
  text: string;
}

export interface LiveToolCall {
  id?: string;
  name: string;
  args: Record<string, unknown>;
}

export interface BargeInEvent {
  id: string;
  timestamp: string;
  interruptedGuardianText: string;
  callerText: string;
  detectedLanguage: PreferredLanguage;
  stopLatencyMs: number;
}

export interface CallUsageSummary {
  orderId: string;
  durationSeconds: number;
  voiceInputSeconds: number;
  voiceOutputSeconds: number;
  bargeInCount: number;
  estimatedCostUsd: number;
}

export interface PrewarmedAudio {
  stream: MediaStream;
  inputCtx: AudioContext;
  outputCtx: AudioContext;
}

export interface StartCallOptions {
  focusedOrder?: DeliveryOrder | null;
  reportUnwantedMode?: boolean;
  orders?: DeliveryOrder[];
  policies?: PolicyRule[];
  addressLock?: AddressLockState;
  residentProfile?: ResidentProfile;
  prewarmed?: PrewarmedAudio | null;
}

interface UseLiveCallOptions {
  onToolCall?: (call: LiveToolCall) => void;
  onCallEnded?: (summary: CallUsageSummary) => void;
  onUsageMetric?: (metric: UsageMetricEntry) => void;
}

const TARGET_INPUT_SAMPLE_RATE = 16000;
const OUTPUT_SAMPLE_RATE = 24000;
const SPEECH_ACTIVITY_THRESHOLD = 0.065;
const SPEECH_SILENCE_MS = 320;
const LIVE_AUDIO_INPUT_PRICE = 0.000075;
const LIVE_AUDIO_OUTPUT_PRICE = 0.0003;
const DECISIVE_VOICE_TOOLS = new Set([
  "approve_order",
  "reject_order",
  "block_sender",
  "set_policy",
  "lock_address",
  "alert_contact",
]);
const FAREWELL_REGEX =
  /\b(goodbye|bye|good night|see you|take care|have a good|that's all|nothing else|hang up|end the call|end call|cut the call|seri bye|poittu varen|podhum|thank you,? bye)\b/i;

const TANGLISH_HINTS =
  /\b(anna|akka|enga|enna|vendam|venam|illai|illa|aamam|aama|pannunga|pannu|pannungo|seri|sari|romba|naan|naanga|neenga|irukku|vandhirukku|varala|cancel pannu|reject pannu|accept pannu|order pannala|eppo|yaaru|thambi)\b/i;

export function detectSpokenLanguage(
  text: string,
  fallback: PreferredLanguage = "English"
): PreferredLanguage {
  const trimmed = text.trim();
  if (!trimmed) return fallback;
  if (/[\u0B80-\u0BFF]/.test(trimmed)) {
    return "Tamil";
  }
  if (TANGLISH_HINTS.test(trimmed)) {
    return "Tanglish";
  }
  if (/^[a-zA-Z0-9\s.,?!'₹\-":;()]+$/.test(trimmed)) {
    return "English";
  }
  return fallback;
}

function downsampleBuffer(
  input: Float32Array,
  inputRate: number,
  outputRate: number
): Float32Array {
  if (inputRate === outputRate) {
    return input;
  }
  const ratio = inputRate / outputRate;
  const outputLength = Math.max(1, Math.round(input.length / ratio));
  const result = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i++) {
    const srcIndex = i * ratio;
    const low = Math.floor(srcIndex);
    const high = Math.min(low + 1, input.length - 1);
    const frac = srcIndex - low;
    result[i] = input[low] * (1 - frac) + input[high] * frac;
  }
  return result;
}

function float32ToBase64Pcm16(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    view.setInt16(i * 2, int16, true);
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64Pcm16ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const byteLength = binary.length;
  const bytes = new Uint8Array(byteLength);
  for (let i = 0; i < byteLength; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const sampleCount = Math.floor(byteLength / 2);
  const view = new DataView(bytes.buffer);
  const float32 = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }
  return float32;
}

function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i] * samples[i];
  }
  return Math.min(1, Math.sqrt(sum / samples.length) * 3.5);
}

function formatClientError(err: unknown): string {
  if (err instanceof Error) {
    return err.message || err.name;
  }
  if (typeof err === "string") {
    return err;
  }
  if (err && typeof err === "object") {
    const obj = err as Record<string, unknown>;
    const msg =
      typeof obj.message === "string" && obj.message
        ? obj.message
        : typeof obj.reason === "string" && obj.reason
          ? obj.reason
          : null;
    const snapshot: Record<string, unknown> = {};
    for (const key of ["type", "name", "message", "code", "reason", "wasClean"]) {
      if (key in obj && obj[key] !== undefined && obj[key] !== "") {
        snapshot[key] = obj[key];
      }
    }
    const ignoredKeys = new Set([
      "target",
      "currentTarget",
      "srcElement",
      "path",
      "view",
    ]);
    for (const key of Object.keys(obj)) {
      if (!(key in snapshot) && !ignoredKeys.has(key) && typeof obj[key] !== "function") {
        snapshot[key] = obj[key];
      }
    }
    let json = "";
    try {
      json = JSON.stringify(snapshot);
    } catch {
      json = "";
    }
    if (msg && json && json !== "{}") {
      return `${msg} (${json})`;
    }
    if (msg) {
      return msg;
    }
    if (json && json !== "{}") {
      return json;
    }
    try {
      return JSON.stringify(err, Object.getOwnPropertyNames(err));
    } catch {
      return "Unknown error object";
    }
  }
  return String(err);
}

function createAudioContext(sampleRate: number): AudioContext {
  let ctx: AudioContext;
  try {
    ctx = new AudioContext({ sampleRate });
  } catch {
    ctx = new AudioContext();
  }
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {});
  }
  return ctx;
}

export function playIncomingCallChime(ctx?: AudioContext): void {
  try {
    const audioCtx = ctx ?? createAudioContext(OUTPUT_SAMPLE_RATE);
    const shouldClose = !ctx;
    if (audioCtx.state === "suspended") {
      void audioCtx.resume().catch(() => {});
    }
    const now = audioCtx.currentTime;
    const pulseOffsets = [0, 0.24];
    for (const offset of pulseOffsets) {
      const startAt = now + offset;
      const stopAt = startAt + 0.16;
      const gain = audioCtx.createGain();
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(0.05, startAt + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, stopAt);
      gain.connect(audioCtx.destination);

      for (const freq of [440, 480]) {
        const osc = audioCtx.createOscillator();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, startAt);
        osc.connect(gain);
        osc.start(startAt);
        osc.stop(stopAt + 0.01);
      }
    }
    if (shouldClose) {
      window.setTimeout(() => {
        audioCtx.close().catch(() => {});
      }, 650);
    }
  } catch {
    // Ignore WebAudio restrictions in restricted environments.
  }
}

export function releasePrewarmedAudio(audio: PrewarmedAudio | null | undefined): void {
  if (!audio) return;
  for (const track of audio.stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already stopped tracks.
    }
  }
  audio.inputCtx.close().catch(() => {});
  audio.outputCtx.close().catch(() => {});
}

export async function prewarmCallAudio(): Promise<PrewarmedAudio> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error(
      "Your browser does not support microphone capture over this connection."
    );
  }
  const streamPromise = navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
  });
  const inputCtx = createAudioContext(TARGET_INPUT_SAMPLE_RATE);
  const outputCtx = createAudioContext(OUTPUT_SAMPLE_RATE);

  try {
    const stream = await streamPromise;
    return { stream, inputCtx, outputCtx };
  } catch (err) {
    inputCtx.close().catch(() => {});
    outputCtx.close().catch(() => {});
    throw err;
  }
}

export function useLiveCall(hookOptions?: UseLiveCallOptions) {
  const [status, setStatus] = useState<CallStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [agentSpeaking, setAgentSpeaking] = useState(false);
  const [userLevel, setUserLevel] = useState(0);
  const [agentLevel, setAgentLevel] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [responseLatencyMs, setResponseLatencyMs] = useState<number | null>(
    null
  );
  const [activeOrder, setActiveOrder] = useState<DeliveryOrder | null>(null);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [audioOutputBlocked, setAudioOutputBlocked] = useState(false);

  // Phase 3 live voice telemetry (strictly additive)
  const [bargeInCount, setBargeInCount] = useState(0);
  const [bargeInEvents, setBargeInEvents] = useState<BargeInEvent[]>([]);
  const [detectedLanguage, setDetectedLanguage] =
    useState<PreferredLanguage>("English");
  const [voiceInputSeconds, setVoiceInputSeconds] = useState(0);
  const [voiceOutputSeconds, setVoiceOutputSeconds] = useState(0);

  const onToolCallRef = useRef(hookOptions?.onToolCall);
  useEffect(() => {
    onToolCallRef.current = hookOptions?.onToolCall;
  }, [hookOptions?.onToolCall]);

  const onCallEndedRef = useRef(hookOptions?.onCallEnded);
  useEffect(() => {
    onCallEndedRef.current = hookOptions?.onCallEnded;
  }, [hookOptions?.onCallEnded]);

  const onUsageMetricRef = useRef(hookOptions?.onUsageMetric);
  useEffect(() => {
    onUsageMetricRef.current = hookOptions?.onUsageMetric;
  }, [hookOptions?.onUsageMetric]);

  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const zeroGainRef = useRef<GainNode | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextStartTimeRef = useRef<number>(0);
  const isMutedRef = useRef<boolean>(false);
  const isReadyRef = useRef<boolean>(false);
  const userLevelTargetRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);

  const isSpeechActiveRef = useRef<boolean>(false);
  const lastSpeechAtRef = useRef<number>(0);
  const speechEndDetectedAtRef = useRef<number | null>(null);
  const awaitingAgentReplyRef = useRef<boolean>(false);

  const lastGuardianTextRef = useRef<string>("");
  const preferredLangRef = useRef<PreferredLanguage>("English");
  const pendingBargeInIdRef = useRef<string | null>(null);
  const isEndingRef = useRef<boolean>(false);
  const decisiveToolCalledRef = useRef<boolean>(false);
  const farewellDetectedRef = useRef<boolean>(false);
  const postTurnAutoEndTimerRef = useRef<number | null>(null);
  const playbackEndPollRef = useRef<number | null>(null);
  const endCallRef = useRef<(() => void) | null>(null);
  const sessionStatsRef = useRef<{
    orderId: string;
    durationSeconds: number;
    voiceInputSeconds: number;
    voiceOutputSeconds: number;
    bargeInCount: number;
    endedDispatched: boolean;
  }>({
    orderId: "general_call",
    durationSeconds: 0,
    voiceInputSeconds: 0,
    voiceOutputSeconds: 0,
    bargeInCount: 0,
    endedDispatched: true,
  });

  const activeSpeakerTurnRef = useRef<{
    callerId: string | null;
    guardianId: string | null;
  }>({ callerId: null, guardianId: null });

  const clearAutoEndTimers = useCallback(() => {
    if (postTurnAutoEndTimerRef.current !== null) {
      window.clearTimeout(postTurnAutoEndTimerRef.current);
      postTurnAutoEndTimerRef.current = null;
    }
    if (playbackEndPollRef.current !== null) {
      window.clearInterval(playbackEndPollRef.current);
      playbackEndPollRef.current = null;
    }
  }, []);

  const dispatchCallSummaryIfNeeded = useCallback(() => {
    const s = sessionStatsRef.current;
    if (s.endedDispatched) return;
    s.endedDispatched = true;
    const totalSeconds = Math.max(
      s.durationSeconds,
      Math.round(s.voiceInputSeconds + s.voiceOutputSeconds)
    );
    if (totalSeconds <= 0 && s.bargeInCount === 0) return;
    const audioUsd =
      s.voiceInputSeconds * LIVE_AUDIO_INPUT_PRICE +
      s.voiceOutputSeconds * LIVE_AUDIO_OUTPUT_PRICE;
    const estimatedUsd =
      audioUsd > 0 ? audioUsd : s.durationSeconds * LIVE_AUDIO_INPUT_PRICE;
    onCallEndedRef.current?.({
      orderId: s.orderId,
      durationSeconds: totalSeconds,
      voiceInputSeconds: Number(s.voiceInputSeconds.toFixed(1)),
      voiceOutputSeconds: Number(s.voiceOutputSeconds.toFixed(1)),
      bargeInCount: s.bargeInCount,
      estimatedCostUsd: Number(estimatedUsd.toFixed(6)),
    });
  }, []);

  const stopAllPlayback = useCallback(() => {
    for (const source of activeSourcesRef.current) {
      try {
        source.stop();
        source.disconnect();
      } catch {
        // Ignore nodes that have already stopped.
      }
    }
    activeSourcesRef.current.clear();
    nextStartTimeRef.current = 0;
    setAgentSpeaking(false);
  }, []);

  const cleanupResources = useCallback(() => {
    clearAutoEndTimers();
    isReadyRef.current = false;
    isEndingRef.current = false;
    decisiveToolCalledRef.current = false;
    farewellDetectedRef.current = false;
    isSpeechActiveRef.current = false;
    lastSpeechAtRef.current = 0;
    speechEndDetectedAtRef.current = null;
    awaitingAgentReplyRef.current = false;
    pendingBargeInIdRef.current = null;
    setAudioOutputBlocked(false);

    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    stopAllPlayback();

    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
        processorRef.current.onaudioprocess = null;
      } catch {
        // Ignore cleanup errors.
      }
      processorRef.current = null;
    }

    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // Ignore cleanup errors.
      }
      sourceNodeRef.current = null;
    }

    if (zeroGainRef.current) {
      try {
        zeroGainRef.current.disconnect();
      } catch {
        // Ignore cleanup errors.
      }
      zeroGainRef.current = null;
    }

    if (outputAnalyserRef.current) {
      try {
        outputAnalyserRef.current.disconnect();
      } catch {
        // Ignore cleanup errors.
      }
      outputAnalyserRef.current = null;
    }

    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }

    if (inputAudioCtxRef.current) {
      inputAudioCtxRef.current.close().catch(() => {});
      inputAudioCtxRef.current = null;
    }

    if (outputAudioCtxRef.current) {
      outputAudioCtxRef.current.onstatechange = null;
      outputAudioCtxRef.current.close().catch(() => {});
      outputAudioCtxRef.current = null;
    }

    if (wsRef.current) {
      const ws = wsRef.current;
      wsRef.current = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        ws.close();
      }
    }

    userLevelTargetRef.current = 0;
    setUserLevel(0);
    setAgentLevel(0);
  }, [stopAllPlayback]);

  const appendTranscript = useCallback(
    (speaker: "caller" | "guardian", chunk: string) => {
      const trimmed = chunk;
      if (!trimmed) return;

      if (speaker === "guardian") {
        lastGuardianTextRef.current = (
          lastGuardianTextRef.current + trimmed
        ).slice(-180);
      }

      if (speaker === "caller") {
        const lang = detectSpokenLanguage(trimmed, preferredLangRef.current);
        setDetectedLanguage(lang);
        if (pendingBargeInIdRef.current) {
          const targetId = pendingBargeInIdRef.current;
          setBargeInEvents((prev) =>
            prev.map((ev) =>
              ev.id === targetId
                ? {
                    ...ev,
                    callerText: (ev.callerText + trimmed).trim(),
                    detectedLanguage: detectSpokenLanguage(
                      ev.callerText + trimmed,
                      lang
                    ),
                  }
                : ev
            )
          );
        }
      }

      setTranscript((prev) => {
        const turnKey = speaker === "caller" ? "callerId" : "guardianId";
        const otherKey = speaker === "caller" ? "guardianId" : "callerId";
        activeSpeakerTurnRef.current[otherKey] = null;

        const existingId = activeSpeakerTurnRef.current[turnKey];
        if (existingId) {
          return prev.map((entry) =>
            entry.id === existingId
              ? { ...entry, text: entry.text + trimmed }
              : entry
          );
        }

        const newId = `${speaker}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        activeSpeakerTurnRef.current[turnKey] = newId;
        return [...prev, { id: newId, speaker, text: trimmed.trimStart() }];
      });
    },
    []
  );

  const playAudioChunk = useCallback((base64Audio: string) => {
    const ctx = outputAudioCtxRef.current;
    const analyser = outputAnalyserRef.current;
    if (!ctx || !analyser) return;

    if (ctx.state !== "running") {
      setAudioOutputBlocked(true);
      ctx
        .resume()
        .then(() => {
          if (ctx.state === "running") {
            setAudioOutputBlocked(false);
          }
        })
        .catch(() => {});
    } else {
      setAudioOutputBlocked(false);
    }

    const samples = base64Pcm16ToFloat32(base64Audio);
    if (samples.length === 0) return;

    const buffer = ctx.createBuffer(1, samples.length, OUTPUT_SAMPLE_RATE);
    buffer.copyToChannel(new Float32Array(samples), 0);

    sessionStatsRef.current.voiceOutputSeconds += buffer.duration;
    setVoiceOutputSeconds(
      Number(sessionStatsRef.current.voiceOutputSeconds.toFixed(1))
    );

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(analyser);

    const now = ctx.currentTime;
    if (nextStartTimeRef.current <= now) {
      nextStartTimeRef.current = now + 0.04;
    }

    const startTime = nextStartTimeRef.current;
    nextStartTimeRef.current = startTime + buffer.duration;

    activeSourcesRef.current.add(source);
    setAgentSpeaking(true);

    source.onended = () => {
      activeSourcesRef.current.delete(source);
      if (activeSourcesRef.current.size === 0) {
        setAgentSpeaking(false);
      }
    };

    source.start(startTime);
  }, []);

  const startCall = useCallback(
    async (options?: StartCallOptions) => {
      if (status === "connecting") {
        releasePrewarmedAudio(options?.prewarmed);
        return;
      }
      if (status === "active" && !options?.focusedOrder) {
        releasePrewarmedAudio(options?.prewarmed);
        return;
      }

      dispatchCallSummaryIfNeeded();
      cleanupResources();
      isEndingRef.current = false;
      decisiveToolCalledRef.current = false;
      farewellDetectedRef.current = false;
      setError(null);
      setAudioOutputBlocked(false);
      setIsMuted(false);
      isMutedRef.current = false;
      setElapsedSeconds(0);
      setResponseLatencyMs(null);
      setActiveOrder(options?.focusedOrder ?? null);
      setTranscript([]);
      setBargeInCount(0);
      setBargeInEvents([]);
      setVoiceInputSeconds(0);
      setVoiceOutputSeconds(0);
      lastGuardianTextRef.current = "";
      const prefLang =
        options?.residentProfile?.preferredLanguage ?? "English";
      preferredLangRef.current = prefLang;
      setDetectedLanguage(prefLang);

      sessionStatsRef.current = {
        orderId: options?.focusedOrder?.id ?? "general_call",
        durationSeconds: 0,
        voiceInputSeconds: 0,
        voiceOutputSeconds: 0,
        bargeInCount: 0,
        endedDispatched: false,
      };

      activeSpeakerTurnRef.current = { callerId: null, guardianId: null };
      setStatus("connecting");

      let prewarmedUsed = false;
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error(
            "Your browser does not support microphone capture over this connection."
          );
        }

        let inputCtx: AudioContext;
        let outputCtx: AudioContext;
        let stream: MediaStream;

        if (options?.prewarmed) {
          inputCtx = options.prewarmed.inputCtx;
          outputCtx = options.prewarmed.outputCtx;
          stream = options.prewarmed.stream;
          prewarmedUsed = true;
        } else {
          // Request microphone and instantiate+resume AudioContexts synchronously before any await
          // so browser transient user activation is preserved for permission prompts and playback.
          const streamPromise = navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
              channelCount: 1,
            },
          });
          inputCtx = createAudioContext(TARGET_INPUT_SAMPLE_RATE);
          outputCtx = createAudioContext(OUTPUT_SAMPLE_RATE);
          stream = await streamPromise;
        }

        inputAudioCtxRef.current = inputCtx;
        outputAudioCtxRef.current = outputCtx;
        streamRef.current = stream;

        outputCtx.onstatechange = () => {
          if (outputAudioCtxRef.current === outputCtx) {
            setAudioOutputBlocked(outputCtx.state !== "running");
          }
        };

        if (inputCtx.state === "suspended") {
          void inputCtx.resume().catch(() => {});
        }
        if (outputCtx.state === "suspended") {
          setAudioOutputBlocked(true);
          void outputCtx
            .resume()
            .then(() => {
              if (
                outputAudioCtxRef.current === outputCtx &&
                outputCtx.state === "running"
              ) {
                setAudioOutputBlocked(false);
              }
            })
            .catch(() => {});
        }

        const analyser = outputCtx.createAnalyser();
        analyser.fftSize = 256;
        analyser.connect(outputCtx.destination);
        outputAnalyserRef.current = analyser;

        if (options?.focusedOrder) {
          playIncomingCallChime(outputCtx);
          if (
            typeof Notification !== "undefined" &&
            Notification.permission === "granted" &&
            typeof document !== "undefined" &&
            document.hidden
          ) {
            try {
              new Notification(`Kaapaan AI: ${options.focusedOrder.platform} COD Review`, {
                body: `₹${options.focusedOrder.amount.toLocaleString("en-IN")} from ${options.focusedOrder.store} awaiting doorstep consent.`,
              });
            } catch {
              // Ignore Notification errors if unsupported in embedded frame.
            }
          }
        }

        const source = inputCtx.createMediaStreamSource(stream);
        const processor = inputCtx.createScriptProcessor(2048, 1, 1);
        const zeroGain = inputCtx.createGain();
        zeroGain.gain.value = 0;

        sourceNodeRef.current = source;
        processorRef.current = processor;
        zeroGainRef.current = zeroGain;

        source.connect(processor);
        processor.connect(zeroGain);
        zeroGain.connect(inputCtx.destination);

        const idToken = await getFirebaseIdToken();
        const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
        const wsUrl = `${protocol}//${window.location.host}/api/live`;
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onopen = () => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: "init",
                token: idToken,
                focusedOrder: options?.focusedOrder ?? null,
                reportUnwantedMode: Boolean(options?.reportUnwantedMode),
                orders: options?.orders ?? [],
                policies: options?.policies ?? [],
                addressLock: options?.addressLock ?? { locked: false },
                residentProfile: options?.residentProfile,
              })
            );
          }
        };

        processor.onaudioprocess = (event) => {
          if (!isReadyRef.current || isMutedRef.current || isEndingRef.current) {
            userLevelTargetRef.current = 0;
            return;
          }
          const rawSamples = event.inputBuffer.getChannelData(0);
          const rmsLevel = computeRms(rawSamples);
          userLevelTargetRef.current = rmsLevel;

          const nowPerf = performance.now();
          if (rmsLevel > SPEECH_ACTIVITY_THRESHOLD) {
            if (postTurnAutoEndTimerRef.current !== null) {
              window.clearTimeout(postTurnAutoEndTimerRef.current);
              postTurnAutoEndTimerRef.current = null;
            }
            isSpeechActiveRef.current = true;
            lastSpeechAtRef.current = nowPerf;
            speechEndDetectedAtRef.current = null;
            awaitingAgentReplyRef.current = true;
            const chunkDur = rawSamples.length / inputCtx.sampleRate;
            sessionStatsRef.current.voiceInputSeconds += chunkDur;
            setVoiceInputSeconds(
              Number(sessionStatsRef.current.voiceInputSeconds.toFixed(1))
            );
          } else if (
            isSpeechActiveRef.current &&
            nowPerf - lastSpeechAtRef.current >= SPEECH_SILENCE_MS
          ) {
            isSpeechActiveRef.current = false;
            speechEndDetectedAtRef.current = lastSpeechAtRef.current;
          }

          if (ws.readyState === WebSocket.OPEN) {
            const downsampled = downsampleBuffer(
              rawSamples,
              inputCtx.sampleRate,
              TARGET_INPUT_SAMPLE_RATE
            );
            const base64 = float32ToBase64Pcm16(downsampled);
            ws.send(JSON.stringify({ audio: base64 }));
          }
        };

        const timeData = new Uint8Array(analyser.frequencyBinCount);
        const tickMeters = () => {
          setUserLevel(
            (prev) => prev * 0.65 + userLevelTargetRef.current * 0.35
          );

          if (outputAnalyserRef.current && activeSourcesRef.current.size > 0) {
            outputAnalyserRef.current.getByteTimeDomainData(timeData);
            let sumSq = 0;
            for (let i = 0; i < timeData.length; i++) {
              const normalized = (timeData[i] - 128) / 128;
              sumSq += normalized * normalized;
            }
            const rms = Math.min(1, Math.sqrt(sumSq / timeData.length) * 3.5);
            setAgentLevel((prev) => prev * 0.55 + rms * 0.45);
          } else {
            setAgentLevel((prev) => (prev < 0.01 ? 0 : prev * 0.7));
          }

          rafRef.current = requestAnimationFrame(tickMeters);
        };
        rafRef.current = requestAnimationFrame(tickMeters);

        const finishWhenPlaybackCompletes = (forceMaxMs = 5500) => {
          isEndingRef.current = true;
          if (postTurnAutoEndTimerRef.current !== null) {
            window.clearTimeout(postTurnAutoEndTimerRef.current);
            postTurnAutoEndTimerRef.current = null;
          }
          if (playbackEndPollRef.current !== null) {
            return;
          }
          const deadline = Date.now() + forceMaxMs;
          const finishNow = () => {
            if (playbackEndPollRef.current !== null) {
              window.clearInterval(playbackEndPollRef.current);
              playbackEndPollRef.current = null;
            }
            if (wsRef.current === ws) {
              endCallRef.current?.();
            }
          };

          const hasPendingAudio = () =>
            activeSourcesRef.current.size > 0 ||
            (outputAudioCtxRef.current !== null &&
              nextStartTimeRef.current >
                outputAudioCtxRef.current.currentTime + 0.08);

          if (!hasPendingAudio()) {
            playbackEndPollRef.current = window.setInterval(finishNow, 250);
            return;
          }

          playbackEndPollRef.current = window.setInterval(() => {
            if (!hasPendingAudio() || Date.now() >= deadline) {
              finishNow();
            }
          }, 120);
        };

        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data as string) as {
              type?: string;
              audio?: string;
              text?: string;
              message?: string;
              id?: string;
              name?: string;
              args?: Record<string, unknown>;
              metric?: UsageMetricEntry;
              usageMetric?: UsageMetricEntry;
            };

            switch (msg.type) {
              case "ready":
                isReadyRef.current = true;
                setStatus("active");
                if (
                  outputAudioCtxRef.current &&
                  outputAudioCtxRef.current.state !== "running"
                ) {
                  setAudioOutputBlocked(true);
                  void outputAudioCtxRef.current
                    .resume()
                    .then(() => {
                      if (outputAudioCtxRef.current?.state === "running") {
                        setAudioOutputBlocked(false);
                      }
                    })
                    .catch(() => {});
                }
                break;
              case "audio":
                if (msg.audio) {
                  if (postTurnAutoEndTimerRef.current !== null) {
                    window.clearTimeout(postTurnAutoEndTimerRef.current);
                    postTurnAutoEndTimerRef.current = null;
                  }
                  if (
                    awaitingAgentReplyRef.current ||
                    speechEndDetectedAtRef.current !== null
                  ) {
                    const stopAt =
                      speechEndDetectedAtRef.current ?? lastSpeechAtRef.current;
                    if (stopAt > 0) {
                      const latency = Math.max(
                        80,
                        Math.round(performance.now() - stopAt)
                      );
                      setResponseLatencyMs(latency);
                    }
                    awaitingAgentReplyRef.current = false;
                    speechEndDetectedAtRef.current = null;
                    isSpeechActiveRef.current = false;
                    lastSpeechAtRef.current = 0;
                  }
                  playAudioChunk(msg.audio);
                }
                break;
              case "toolCall":
                if (msg.name) {
                  if (msg.name === "end_call") {
                    isEndingRef.current = true;
                    if (postTurnAutoEndTimerRef.current !== null) {
                      window.clearTimeout(postTurnAutoEndTimerRef.current);
                      postTurnAutoEndTimerRef.current = null;
                    }
                  } else if (DECISIVE_VOICE_TOOLS.has(msg.name)) {
                    decisiveToolCalledRef.current = true;
                  }
                  onToolCallRef.current?.({
                    id: msg.id,
                    name: msg.name,
                    args: msg.args ?? {},
                  });
                }
                break;
              case "ending":
                isEndingRef.current = true;
                if (postTurnAutoEndTimerRef.current !== null) {
                  window.clearTimeout(postTurnAutoEndTimerRef.current);
                  postTurnAutoEndTimerRef.current = null;
                }
                break;
              case "interrupted": {
                const tStart = performance.now();
                stopAllPlayback();
                const stopLatency = Math.max(
                  1,
                  Math.round(performance.now() - tStart)
                );
                activeSpeakerTurnRef.current.guardianId = null;
                pendingBargeInIdRef.current = null;

                const bargeId = `barge-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
                pendingBargeInIdRef.current = bargeId;
                sessionStatsRef.current.bargeInCount += 1;
                setBargeInCount((prev) => prev + 1);
                setBargeInEvents((prev) => [
                  {
                    id: bargeId,
                    timestamp: new Date().toLocaleTimeString("en-IN", {
                      hour: "2-digit",
                      minute: "2-digit",
                      second: "2-digit",
                    }),
                    interruptedGuardianText:
                      lastGuardianTextRef.current.trim() || "Guardian speaking",
                    callerText: "",
                    detectedLanguage: preferredLangRef.current,
                    stopLatencyMs: stopLatency,
                  },
                  ...prev.slice(0, 7),
                ]);
                lastGuardianTextRef.current = "";
                break;
              }
              case "inputTranscript":
                if (msg.text) {
                  if (postTurnAutoEndTimerRef.current !== null) {
                    window.clearTimeout(postTurnAutoEndTimerRef.current);
                    postTurnAutoEndTimerRef.current = null;
                  }
                  if (FAREWELL_REGEX.test(msg.text)) {
                    farewellDetectedRef.current = true;
                  }
                  appendTranscript("caller", msg.text);
                }
                break;
              case "outputTranscript":
                if (msg.text) {
                  if (postTurnAutoEndTimerRef.current !== null) {
                    window.clearTimeout(postTurnAutoEndTimerRef.current);
                    postTurnAutoEndTimerRef.current = null;
                  }
                  if (FAREWELL_REGEX.test(msg.text)) {
                    farewellDetectedRef.current = true;
                  }
                  pendingBargeInIdRef.current = null;
                  appendTranscript("guardian", msg.text);
                }
                break;
              case "turnComplete":
                activeSpeakerTurnRef.current.guardianId = null;
                pendingBargeInIdRef.current = null;
                if (isEndingRef.current || farewellDetectedRef.current) {
                  finishWhenPlaybackCompletes(5500);
                } else if (decisiveToolCalledRef.current) {
                  if (postTurnAutoEndTimerRef.current !== null) {
                    window.clearTimeout(postTurnAutoEndTimerRef.current);
                  }
                  postTurnAutoEndTimerRef.current = window.setTimeout(() => {
                    postTurnAutoEndTimerRef.current = null;
                    if (
                      wsRef.current === ws &&
                      !isSpeechActiveRef.current &&
                      activeSourcesRef.current.size === 0
                    ) {
                      finishWhenPlaybackCompletes(2000);
                    }
                  }, 4000);
                }
                break;
              case "error": {
                const formatted = formatClientError(msg.message ?? msg);
                console.error("Kaapaan AI Live API error:", formatted, msg);
                setError(formatted);
                dispatchCallSummaryIfNeeded();
                cleanupResources();
                setStatus("error");
                break;
              }
              case "usageMetric":
                if (msg.metric) {
                  onUsageMetricRef.current?.(msg.metric);
                }
                break;
              case "closed":
                if (msg.usageMetric) {
                  onUsageMetricRef.current?.(msg.usageMetric);
                }
                if (activeSourcesRef.current.size > 0) {
                  finishWhenPlaybackCompletes(4500);
                } else {
                  dispatchCallSummaryIfNeeded();
                  cleanupResources();
                  setActiveOrder(null);
                  setStatus("idle");
                }
                break;
            }
          } catch (parseErr) {
            console.error("Failed to parse WebSocket message:", parseErr);
          }
        };

        ws.onerror = (event) => {
          const eventDetails = formatClientError(event);
          console.error("WebSocket error event:", eventDetails);
          setError(`WebSocket error: ${eventDetails}`);
          dispatchCallSummaryIfNeeded();
          cleanupResources();
          setStatus("error");
        };

        ws.onclose = (ev) => {
          console.warn("WebSocket closed:", {
            code: ev.code,
            reason: ev.reason,
            wasClean: ev.wasClean,
          });
          if (wsRef.current === ws) {
            if (
              (ev.code === 1000 || ev.code === 1005) &&
              activeSourcesRef.current.size > 0
            ) {
              finishWhenPlaybackCompletes(4500);
              return;
            }
            dispatchCallSummaryIfNeeded();
            cleanupResources();
            if (ev.code !== 1000 && ev.code !== 1005) {
              const closeMsg = `Connection closed (code ${ev.code})${ev.reason ? `: ${ev.reason}` : ""}`;
              setError((prev) => prev || closeMsg);
              setStatus("error");
            } else {
              setActiveOrder(null);
              setStatus("idle");
            }
          }
        };
      } catch (err) {
        if (options?.prewarmed && !prewarmedUsed) {
          releasePrewarmedAudio(options.prewarmed);
        }
        const rawMessage = formatClientError(err);
        const isPermissionIssue =
          (err instanceof DOMException &&
            (err.name === "NotAllowedError" ||
              err.name === "PermissionDeniedError")) ||
          /permission\s*(denied|dismissed)/i.test(rawMessage);

        let friendly = rawMessage;
        if (isPermissionIssue) {
          console.warn("Microphone access unavailable:", rawMessage);
          friendly = /dismissed/i.test(rawMessage)
            ? "Microphone permission prompt was dismissed. Please allow microphone access in your browser site settings and try again."
            : "Microphone permission was denied. Please allow microphone access to start a call.";
        } else if (err instanceof DOMException && err.name === "NotFoundError") {
          console.warn("Microphone device not found:", rawMessage);
          friendly =
            "No microphone was found on this device. Connect a microphone and try again.";
        } else {
          console.error("startCall error:", err);
        }
        setError(friendly);
        dispatchCallSummaryIfNeeded();
        cleanupResources();
        setStatus("error");
      }
    },
    [
      appendTranscript,
      cleanupResources,
      dispatchCallSummaryIfNeeded,
      playAudioChunk,
      status,
      stopAllPlayback,
    ]
  );

  const endCall = useCallback(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      // Detach socket from wsRef so cleanupResources resets UI/audio immediately
      // while allowing the server ~2s to flush and return the final usageMetric event.
      wsRef.current = null;
      ws.onerror = null;
      ws.onclose = null;
      let detachTimer: number | null = null;
      const closeDetached = () => {
        if (detachTimer !== null) {
          window.clearTimeout(detachTimer);
          detachTimer = null;
        }
        ws.onmessage = null;
        if (
          ws.readyState === WebSocket.OPEN ||
          ws.readyState === WebSocket.CONNECTING
        ) {
          try {
            ws.close(1000, "Call finished");
          } catch {
            // Ignore close errors.
          }
        }
      };
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as {
            type?: string;
            metric?: UsageMetricEntry;
            usageMetric?: UsageMetricEntry;
          };
          if (msg.type === "usageMetric" && msg.metric) {
            onUsageMetricRef.current?.(msg.metric);
          } else if (msg.type === "closed") {
            if (msg.usageMetric) {
              onUsageMetricRef.current?.(msg.usageMetric);
            }
            closeDetached();
          }
        } catch {
          // Ignore malformed tail messages.
        }
      };
      detachTimer = window.setTimeout(closeDetached, 2000);
      try {
        ws.send(JSON.stringify({ type: "end_call" }));
      } catch {
        closeDetached();
      }
    }
    dispatchCallSummaryIfNeeded();
    cleanupResources();
    setActiveOrder(null);
    setStatus("idle");
  }, [cleanupResources, dispatchCallSummaryIfNeeded]);

  useEffect(() => {
    endCallRef.current = endCall;
  }, [endCall]);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      isMutedRef.current = next;
      if (streamRef.current) {
        for (const track of streamRef.current.getAudioTracks()) {
          track.enabled = !next;
        }
      }
      if (next) {
        userLevelTargetRef.current = 0;
        isSpeechActiveRef.current = false;
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (status !== "active") return;
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => {
        const next = prev + 1;
        sessionStatsRef.current.durationSeconds = next;
        return next;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [status]);

  useEffect(() => {
    return () => {
      dispatchCallSummaryIfNeeded();
      cleanupResources();
    };
  }, [cleanupResources, dispatchCallSummaryIfNeeded]);

  const enableSpeakerAudio = useCallback(async () => {
    const outCtx = outputAudioCtxRef.current;
    const inCtx = inputAudioCtxRef.current;
    if (inCtx && inCtx.state === "suspended") {
      await inCtx.resume().catch(() => {});
    }
    if (outCtx) {
      await outCtx.resume().catch(() => {});
      setAudioOutputBlocked(outCtx.state !== "running");
    }
  }, []);

  return {
    status,
    error,
    isMuted,
    agentSpeaking,
    audioOutputBlocked,
    userLevel,
    agentLevel,
    elapsedSeconds,
    responseLatencyMs,
    activeOrder,
    transcript,
    bargeInCount,
    bargeInEvents,
    detectedLanguage,
    voiceInputSeconds,
    voiceOutputSeconds,
    startCall,
    endCall,
    toggleMute,
    enableSpeakerAudio,
  };
}
