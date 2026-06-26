import {
  IonApp,
  IonButton,
  IonContent,
  IonIcon,
  IonInput,
  IonPage,
  IonProgressBar,
  IonSelect,
  IonSelectOption
} from "@ionic/react";
import {
  albumsOutline,
  archiveOutline,
  checkmarkOutline,
  closeOutline,
  cloudUploadOutline,
  downloadOutline,
  languageOutline,
  micOutline,
  pauseOutline,
  playOutline,
  pulseOutline,
  settingsOutline,
  syncOutline
} from "ionicons/icons";
import * as SpeechSDK from "microsoft-cognitiveservices-speech-sdk";
import {
  RealtimeUtteranceBuffer,
  SonioxClient,
  type SttSessionConfig
} from "@soniox/client";
import { DeepgramClient } from "@deepgram/sdk";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  engineOptions,
  getActiveCredentialFields,
  languageOptions,
  modelOptions,
  targetLanguageOptions
} from "./config/transcriptionOptions";
import {
  appendCollapsedTranscriptLine,
  collapseAdjacentWordRepeats,
  collapseTranscriptState,
  mergeTranscriptFragments,
  splitCommittedSentences,
  sanitizeText
} from "./lib/liveTranscript";
import type { CollapsedTranscriptState } from "./lib/liveTranscript";
import { buildSessionText, deleteSession, loadSessions, upsertSession } from "./lib/sessionStore";
import { TranscriptCard } from "./components/TranscriptCard";
import "./styles.css";
import type {
  DebugLogEntry,
  EngineId,
  LivePreview,
  ProviderSecrets,
  ReconstructionRequest,
  ReconstructionResponse,
  ReconstructionWorkerIncomingMessage,
  ReconstructionWorkerOutgoingMessage,
  SessionRecord,
  TranscriptEntry,
  WorkerIncomingMessage,
  WorkerOutgoingMessage
} from "./types/transcription";

type WorkerStatusMessage = Extract<WorkerOutgoingMessage, { type: "worker-status" }>;
type ReconstructionStatusMessage = Extract<
  ReconstructionWorkerOutgoingMessage,
  { type: "reconstruction-status" }
>;

type AppStatus =
  | "ocioso"
  | "fonte_pronta"
  | "modelo"
  | "conectando"
  | "capturando"
  | "traduzindo"
  | "erro";

type AudioChunk = {
  id: string;
  index: number;
  startMs: number;
  endMs: number;
  audio: ArrayBuffer;
  rms: number;
};

type SpeechmaticsServerMessage = {
  message: string;
  reason?: string;
  details?: string;
  code?: number | string;
  seq_no?: number;
  metadata?: {
    transcript?: string;
    start_time?: number;
    end_time?: number;
  };
  results?: Array<{
    content?: string;
    start_time?: number;
    end_time?: number;
    alternatives?: Array<{
      content?: string;
      language?: string;
    }>;
  }>;
};

type SpeechmaticsStartMessage = {
  message: "StartRecognition";
  audio_format: {
    type: "raw";
    encoding: "pcm_s16le";
    sample_rate: number;
  };
  transcription_config: {
    language: string;
    model: string;
    max_delay: number;
    enable_partials: boolean;
  };
  translation_config?: {
    target_languages: string[];
    enable_partials: boolean;
  };
};

type GladiaTranscriptMessage = {
  type: "transcript";
  data?: {
    id?: string;
    is_final?: boolean;
    utterance?: {
      start?: number;
      end?: number;
      text?: string;
      language?: string;
    };
  };
};

type GladiaTranslationMessage = {
  type: "translation";
  data?: {
    utterance_id?: string;
    utterance?: {
      start?: number;
      end?: number;
      text?: string;
      language?: string;
    };
    translated_utterance?: {
      start?: number;
      end?: number;
      text?: string;
      language?: string;
    };
  };
};

const storageKeySecrets = "aratalk.providerSecrets";
const sampleRate = 16000;
const whisperStrideMs = 900;
const whisperContextMs = 5200;
const whisperMinContextMs = 1700;
const whisperCommitSilenceMs = 1400;
const whisperLoadTimeoutMs = 180000;
const reconstructorModel = "LocalAgreement-v1";
const silenceRmsThreshold = 0.009;
const loaderWarmupMs = 30000;
const loaderAlertMs = 90000;
const reconstructorLoadTimeoutMs = 180000;

function concatFloat32(left: Float32Array, right: Float32Array) {
  const merged = new Float32Array(left.length + right.length);
  merged.set(left, 0);
  merged.set(right, left.length);
  return merged;
}

function getRms(samples: Float32Array) {
  if (!samples.length) {
    return 0;
  }

  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    sum += samples[index] * samples[index];
  }
  return Math.sqrt(sum / samples.length);
}

function float32ToPcm16Buffer(samples: Float32Array) {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index]));
    view.setInt16(index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return buffer;
}

function makeId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "";
  }

  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
}

function formatElapsedMs(value: number) {
  const safe = Math.max(0, Math.round(value));
  const totalSeconds = Math.floor(safe / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function formatRangeLabel(startMs?: number, endMs?: number, isLive = false) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return "";
  }

  const start = formatElapsedMs(startMs ?? 0);
  const end = formatElapsedMs(endMs ?? 0);
  return isLive ? `${start} -> ${end}` : `${start} - ${end}`;
}

function shortProgressFile(file?: string) {
  if (!file) {
    return "";
  }

  const normalized = file.replace(/\\/g, "/");
  return normalized.split("/").pop() ?? normalized;
}

function sameNormalizedText(left: string, right: string) {
  return sanitizeText(left).toLowerCase() === sanitizeText(right).toLowerCase();
}

function normalizeProviderText(provider: EngineId, text: string) {
  const sanitized = sanitizeText(text);
  if (!sanitized) {
    return "";
  }

  if (provider === "whisper") {
    return sanitized;
  }

  return collapseAdjacentWordRepeats(sanitized);
}

function shouldUseDelayedRevision(provider: EngineId, sourceLanguage: string, targetLanguage: string) {
  if (provider === "whisper" || provider === "deepgram") {
    return false;
  }

  return Boolean(targetLanguage) && sourceLanguage !== targetLanguage;
}

function getSpeechmaticsMessageText(data: SpeechmaticsServerMessage) {
  const metadataTranscript = sanitizeText(data.metadata?.transcript ?? "");
  if (metadataTranscript) {
    return metadataTranscript;
  }

  if (!data.results?.length) {
    return "";
  }

  return sanitizeText(
    data.results
      .map((result) => result.alternatives?.[0]?.content ?? result.content ?? "")
      .join(" ")
  );
}

function getSpeechmaticsMessageTimes(data: SpeechmaticsServerMessage) {
  const starts = [
    data.metadata?.start_time,
    ...(data.results ?? []).map((result) => result.start_time)
  ].filter((value): value is number => typeof value === "number");
  const ends = [
    data.metadata?.end_time,
    ...(data.results ?? []).map((result) => result.end_time)
  ].filter((value): value is number => typeof value === "number");

  return {
    startMs: starts.length > 0 ? Math.round(Math.min(...starts) * 1000) : 0,
    endMs: ends.length > 0 ? Math.round(Math.max(...ends) * 1000) : 0
  };
}

function downloadText(filename: string, content: string, type = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function getLanguageMeta(value: string) {
  return languageOptions.find((option) => option.value === value) ?? languageOptions[0];
}

function getFriendlySourceLabel(stream: MediaStream) {
  const raw =
    stream.getVideoTracks()[0]?.label ||
    stream.getAudioTracks()[0]?.label ||
    "Aba compartilhada";

  if (raw.startsWith("web-contents-media-stream://")) {
    return "Aba compartilhada";
  }

  return raw;
}

function App() {
  const [status, setStatus] = useState<AppStatus>("ocioso");
  const [engine, setEngine] = useState<EngineId>("whisper");
  const [modelByEngine, setModelByEngine] = useState<Record<EngineId, string>>({
    soniox: "stt-rt-v5",
    speechmatics: "enhanced",
    azure: "azure-speech",
    deepgram: "nova-3",
    gladia: "solaria-1",
    whisper: "Xenova/whisper-tiny"
  });
  const [sourceLanguage, setSourceLanguage] = useState("en");
  const [targetLanguage, setTargetLanguage] = useState("pt");
  const [sourceLabel, setSourceLabel] = useState("Sem aba");
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);
  const [collapsedTranscript, setCollapsedTranscript] = useState<CollapsedTranscriptState>({
    draft: "",
    lines: []
  });
  const [livePreview, setLivePreview] = useState<LivePreview | null>(null);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [logs, setLogs] = useState<string[]>(["AraTalk pronto."]);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [secrets, setSecrets] = useState<ProviderSecrets>({
    sonioxApiKey: "",
    speechmaticsApiKey: "",
    azureApiKey: "",
    azureRegion: "",
    deepgramApiKey: "",
    gladiaApiKey: ""
  });
  const [draftSecrets, setDraftSecrets] = useState<ProviderSecrets>({
    sonioxApiKey: "",
    speechmaticsApiKey: "",
    azureApiKey: "",
    azureRegion: "",
    deepgramApiKey: "",
    gladiaApiKey: ""
  });
  const [isModelLoading, setIsModelLoading] = useState(false);
  const [isSourceReady, setIsSourceReady] = useState(false);
  const [isEngineReady, setIsEngineReady] = useState(false);
  const [modelLoadPhase, setModelLoadPhase] = useState("Aguardando transcrição local");
  const [modelLoadProgress, setModelLoadProgress] = useState(0);
  const [modelLoadFile, setModelLoadFile] = useState("");
  const [modelLoadedBytes, setModelLoadedBytes] = useState(0);
  const [modelTotalBytes, setModelTotalBytes] = useState(0);
  const [modelLastActivityAt, setModelLastActivityAt] = useState(0);

  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorNodeRef = useRef<ScriptProcessorNode | null>(null);
  const sinkGainRef = useRef<GainNode | null>(null);
  const sampleBufferRef = useRef<Float32Array>(new Float32Array(0));
  const chunkIndexRef = useRef(0);
  const workerRef = useRef<Worker | null>(null);
  const reconstructorWorkerRef = useRef<Worker | null>(null);
  const loadedWhisperModelRef = useRef<string | null>(null);
  const reconstructorBlockedRef = useRef(false);
  const whisperQueueRef = useRef<AudioChunk[]>([]);
  const whisperAccumulatorRef = useRef<Float32Array>(new Float32Array(0));
  const whisperRollingRef = useRef<Float32Array>(new Float32Array(0));
  const whisperBusyRef = useRef(false);
  const whisperElapsedMsRef = useRef(0);
  const whisperSilenceMsRef = useRef(0);
  const whisperLoadTimerRef = useRef<number | null>(null);
  const reconstructorLoadTimerRef = useRef<number | null>(null);
  const isCapturingRef = useRef(false);
  const captureStartedAtRef = useRef(0);
  const sessionRef = useRef<SessionRecord | null>(null);
  const entriesRef = useRef<TranscriptEntry[]>([]);
  const livePreviewRef = useRef<LivePreview | null>(null);
  const reconstructionQueueRef = useRef<ReconstructionRequest[]>([]);
  const reconstructionBusyRef = useRef(false);
  const [isReconstructorLoading, setIsReconstructorLoading] = useState(false);
  const [isReconstructorReady, setIsReconstructorReady] = useState(false);
  const [reconstructorLoadPhase, setReconstructorLoadPhase] = useState(
    "Aguardando revisão linguística"
  );
  const [reconstructorLoadProgress, setReconstructorLoadProgress] = useState(0);
  const [reconstructorLoadFile, setReconstructorLoadFile] = useState("");
  const [reconstructorLoadedBytes, setReconstructorLoadedBytes] = useState(0);
  const [reconstructorTotalBytes, setReconstructorTotalBytes] = useState(0);
  const [reconstructorLastActivityAt, setReconstructorLastActivityAt] = useState(0);
  const [loaderTick, setLoaderTick] = useState(Date.now());
  const [clockTick, setClockTick] = useState(() => performance.now());
  const stopRemoteRef = useRef<null | (() => Promise<void>)>(null);
  const sonioxSessionRef = useRef<any>(null);
  const speechmaticsSocketRef = useRef<WebSocket | null>(null);
  const gladiaSocketRef = useRef<WebSocket | null>(null);
  const azureRecognizerRef = useRef<any>(null);
  const azurePushStreamRef = useRef<any>(null);
  const sonioxOriginalBufferRef = useRef<any>(null);
  const sonioxTranslationBufferRef = useRef<any>(null);
  const sourceReadyRef = useRef(isSourceReady);
  const modelLoadingRef = useRef(isModelLoading);
  const engineReadyRef = useRef(isEngineReady);
  const reconstructorLoadingRef = useRef(isReconstructorLoading);
  const reconstructorReadyRef = useRef(isReconstructorReady);
  const streamPanelRef = useRef<HTMLElement | null>(null);

  const currentModel = modelByEngine[engine];
  const activeCredentialFields = useMemo(
    () => getActiveCredentialFields(engine, draftSecrets),
    [draftSecrets, engine]
  );
  const requiresDelayedRevision = shouldUseDelayedRevision(
    engine,
    sourceLanguage,
    targetLanguage
  );
  const sourceLanguageOptions =
    engine === "speechmatics" ? targetLanguageOptions : languageOptions;
  const showPreparationUi =
    isSourceReady &&
    !isCapturingRef.current &&
    (isModelLoading || (requiresDelayedRevision && isReconstructorLoading));
  const statusLabel = useMemo(() => {
    if (showPreparationUi && !isCapturingRef.current) {
      return "preparando";
    }

    switch (status) {
      case "ocioso":
        return "pronto";
      case "fonte_pronta":
        return "aba pronta";
      case "modelo":
        return "preparando";
      case "conectando":
        return "conectando";
      case "capturando":
        return "ouvindo";
      case "traduzindo":
        return "revisando";
      case "erro":
        return "erro";
      default:
        return "pronto";
    }
  }, [showPreparationUi, status]);
  const activeEngineLabel = engineOptions.find((option) => option.id === engine)?.label ?? "Motor";
  const activeModelLabel =
    modelOptions[engine].find((option) => option.value === currentModel)?.label ?? currentModel;
  const latestLog = logs[logs.length - 1] ?? "";
  const speechmaticsSourceMissing =
    engine === "speechmatics" && (sourceLanguage === "auto" || sourceLanguage === "multi");
  const isTranslationRequested =
    Boolean(targetLanguage) && targetLanguage !== sourceLanguage;
  const shouldRenderBilingualHistory =
    isTranslationRequested &&
    (entries.some((entry) => Boolean(entry.translatedText)) ||
      Boolean(livePreview?.translatedText));
  const isRealtimeSession =
    status === "conectando" || status === "capturando" || status === "traduzindo";
  const mutableTailCount =
    shouldRenderBilingualHistory && requiresDelayedRevision && isRealtimeSession && entries.length > 0
      ? 1
      : 0;
  const reviewEntryIds = new Set(
    mutableTailCount > 0 ? entries.slice(-mutableTailCount).map((entry) => entry.id) : []
  );
  const preparationProgress = useMemo(() => {
    if (!isModelLoading && !isReconstructorLoading) {
      return 0;
    }
    if (engine === "whisper" && isModelLoading) {
      return modelLoadProgress;
    }
    if (requiresDelayedRevision && isReconstructorLoading) {
      return reconstructorLoadProgress;
    }
    return modelLoadProgress;
  }, [
    engine,
    isModelLoading,
    isReconstructorLoading,
    modelLoadProgress,
    reconstructorLoadProgress,
    requiresDelayedRevision
  ]);
  const preparationDetail = useMemo(() => {
    if (status === "erro") {
      return latestLog || `${activeEngineLabel} · ${activeModelLabel}`;
    }
    if (speechmaticsSourceMissing) {
      return "Entrada: escolha EN, PT, ES...";
    }
    if (!showPreparationUi) {
      const sourceMeta = getLanguageMeta(sourceLanguage);
      const targetMeta = getLanguageMeta(targetLanguage);
      const languageLabel = isTranslationRequested
        ? `${sourceMeta.label} → ${targetMeta.label}`
        : sourceMeta.label;
      return `${activeEngineLabel} · ${activeModelLabel} · ${languageLabel}`;
    }
    if (engine !== "whisper") {
      return reconstructorLoadPhase;
    }
    if (isModelLoading) {
      return modelLoadPhase;
    }
    return reconstructorLoadPhase;
  }, [
    activeEngineLabel,
    activeModelLabel,
    engine,
    isModelLoading,
    latestLog,
    modelLoadPhase,
    reconstructorLoadPhase,
    showPreparationUi,
    sourceLanguage,
    targetLanguage,
    isTranslationRequested,
    speechmaticsSourceMissing,
    status
  ]);
  const modelIdleMs = isModelLoading && modelLastActivityAt ? loaderTick - modelLastActivityAt : 0;
  const reconstructorIdleMs =
    isReconstructorLoading && reconstructorLastActivityAt
      ? loaderTick - reconstructorLastActivityAt
      : 0;
  const modelWarmingUp = isModelLoading && modelIdleMs >= loaderWarmupMs;
  const reconstructorWarmingUp =
    isReconstructorLoading && reconstructorIdleMs >= loaderWarmupMs;
  const modelStalled = isModelLoading && modelIdleMs >= loaderAlertMs;
  const reconstructorStalled = isReconstructorLoading && reconstructorIdleMs >= loaderAlertMs;
  const progressCaption = useMemo(() => {
    if (!showPreparationUi) {
      return activeModelLabel;
    }

    const parts: string[] = [];
    const totalBytes =
      (engine === "whisper" ? modelTotalBytes : 0) + reconstructorTotalBytes;
    const loadedBytes =
      (engine === "whisper" ? modelLoadedBytes : 0) + reconstructorLoadedBytes;

    if (totalBytes > 0) {
      parts.push(`${formatBytes(loadedBytes)} / ${formatBytes(totalBytes)}`);
    }

    const files = [
      engine === "whisper" ? shortProgressFile(modelLoadFile) : "",
      shortProgressFile(reconstructorLoadFile)
    ]
      .filter(Boolean)
      .filter((file, index, array) => array.indexOf(file) === index);

    if (files.length > 0) {
      parts.push(files.join(" · "));
    }

    if (modelStalled || reconstructorStalled) {
      const stalledSeconds = Math.max(
        Math.round(Math.max(modelIdleMs, reconstructorIdleMs) / 1000),
        1
      );
      parts.push(`sem novo progresso há ${stalledSeconds}s`);
    } else if (modelWarmingUp || reconstructorWarmingUp) {
      parts.push("inicializando localmente");
    }

    return parts.join(" · ") || activeModelLabel;
  }, [
    activeModelLabel,
    engine,
    modelIdleMs,
    modelLoadFile,
    modelLoadedBytes,
    modelWarmingUp,
    modelStalled,
    modelTotalBytes,
    reconstructorIdleMs,
    reconstructorLoadFile,
    reconstructorLoadedBytes,
    reconstructorWarmingUp,
    reconstructorStalled,
    reconstructorTotalBytes,
    showPreparationUi
  ]);

  const canStart =
    isSourceReady &&
    isEngineReady &&
    !isModelLoading &&
    (!requiresDelayedRevision || isReconstructorReady) &&
    !speechmaticsSourceMissing &&
    !isCapturingRef.current;
  const showStatusText = showPreparationUi || status === "erro" || speechmaticsSourceMissing;
  const statusTone =
    status === "capturando" || status === "traduzindo"
      ? "running"
      : showPreparationUi || isModelLoading || isReconstructorLoading
        ? "ready"
      : status === "erro" || !isSourceReady || !isEngineReady || speechmaticsSourceMissing
        ? "blocked"
        : "ready";
  const statusAriaLabel = showStatusText
    ? `${statusLabel}. ${preparationDetail}`
    : `${statusLabel}. ${activeEngineLabel}, ${activeModelLabel}`;
  const providerSelectInterfaceOptions = {
    alignment: "start",
    cssClass: "ara-select-popover ara-provider-popover",
    side: "bottom"
  };
  const modelSelectInterfaceOptions = {
    alignment: "start",
    cssClass: "ara-select-popover ara-model-popover",
    side: "bottom"
  };
  const languageSelectInterfaceOptions = {
    alignment: "start",
    cssClass: "ara-select-popover ara-language-popover",
    side: "bottom"
  };
  function appendLog(message: string) {
    setLogs((current) => [...current.slice(-39), message]);
  }

  function summarizeText(text: string, limit = 180) {
    const normalized = sanitizeText(text);
    if (normalized.length <= limit) {
      return normalized;
    }
    return `${normalized.slice(0, limit)}...`;
  }

  function appendDebugLog(entry: {
    level: DebugLogEntry["level"];
    area: DebugLogEntry["area"];
    event: string;
    message: string;
    data?: Record<string, unknown>;
  }) {
    const active = sessionRef.current;
    if (!active) {
      return;
    }

    const elapsedMs = captureStartedAtRef.current
      ? Math.max(0, Math.round(performance.now() - captureStartedAtRef.current))
      : undefined;

    const nextLog: DebugLogEntry = {
      id: makeId("dbg"),
      at: new Date().toISOString(),
      elapsedMs,
      level: entry.level,
      area: entry.area,
      event: entry.event,
      message: entry.message,
      data: entry.data
    };

    const updated: SessionRecord = {
      ...active,
      updatedAt: new Date().toISOString(),
      debugLogs: [...active.debugLogs, nextLog].slice(-800)
    };

    sessionRef.current = updated;
    setSessions(upsertSession(updated));
  }

  function persistSession(nextEntries: TranscriptEntry[]) {
    const active = sessionRef.current;
    if (!active) {
      return;
    }

    const updated: SessionRecord = {
      ...active,
      updatedAt: new Date().toISOString(),
      entries: nextEntries
    };

    sessionRef.current = updated;
    setSessions(upsertSession(updated));
  }

  function appendCommittedHistoryEntries(nextEntries: TranscriptEntry[]) {
    if (nextEntries.length === 0) {
      return;
    }

    setEntries((current) => {
      const appended: TranscriptEntry[] = [];
      for (const entry of nextEntries) {
        const last = appended[appended.length - 1] ?? current[current.length - 1];
        if (
          last &&
          sameNormalizedText(last.sourceText, entry.sourceText) &&
          sameNormalizedText(last.translatedText, entry.translatedText)
        ) {
          continue;
        }
        appended.push(entry);
      }

      if (appended.length === 0) {
        return current;
      }

      const merged = [...current, ...appended];
      entriesRef.current = merged;
      persistSession(merged);
      return merged;
    });
  }

  function setPreview(next: LivePreview | null) {
    livePreviewRef.current = next;
    setLivePreview(next);
  }

  function clearPreview() {
    setPreview(null);
  }

  function buildReadablePreviewText(
    provider: EngineId,
    incomingText: string,
    previousText: string
  ) {
    const next = sanitizeText(incomingText);
    const previous = sanitizeText(previousText);

    if (!previous) {
      return next;
    }

    if (!next) {
      return previous;
    }

    if (sameNormalizedText(previous, next)) {
      return previous.length >= next.length ? previous : next;
    }

    return mergeTranscriptFragments(previous, next);
  }

  function appendRawHistoryEntry(update: {
    provider: EngineId;
    sourceText: string;
    translatedText: string;
    startMs: number;
    endMs: number;
    sourceLanguage?: string;
  }) {
    const sourceText = normalizeProviderText(update.provider, update.sourceText);
    const translatedText = normalizeProviderText(update.provider, update.translatedText);
    if (!sourceText && !translatedText) {
      return;
    }

    const nextEntry: TranscriptEntry = {
      id: makeId("raw"),
      sourceText,
      translatedText,
      startMs: update.startMs,
      endMs: update.endMs,
      final: true,
      provider: update.provider,
      sourceLanguage: update.sourceLanguage ?? sourceLanguage,
      targetLanguage
    };

    setEntries((current) => {
      const lastEntry = current[current.length - 1];
      if (
        lastEntry &&
        lastEntry.provider === nextEntry.provider &&
        sameNormalizedText(lastEntry.sourceText, nextEntry.sourceText) &&
        sameNormalizedText(lastEntry.translatedText, nextEntry.translatedText)
      ) {
        return current;
      }

      const nextEntries = [...current, nextEntry];
      entriesRef.current = nextEntries;
      setCollapsedTranscript((current) =>
        appendCollapsedTranscriptLine(current, nextEntry.sourceText)
      );
      persistSession(nextEntries);
      appendDebugLog({
        level: "info",
        area: "engine",
        event: "history.raw.appended",
        message: "Entrada final adicionada ao histórico bruto.",
        data: {
          provider: nextEntry.provider,
          sourceLanguage: nextEntry.sourceLanguage,
          targetLanguage: nextEntry.targetLanguage,
          startMs: nextEntry.startMs,
          endMs: nextEntry.endMs,
          sourceText: summarizeText(nextEntry.sourceText),
          translatedText: summarizeText(nextEntry.translatedText)
        }
      });
      return nextEntries;
    });
  }

  function clearWhisperLoadTimer() {
    if (whisperLoadTimerRef.current !== null) {
      window.clearTimeout(whisperLoadTimerRef.current);
      whisperLoadTimerRef.current = null;
    }
  }

  function clearReconstructorLoadTimer() {
    if (reconstructorLoadTimerRef.current !== null) {
      window.clearTimeout(reconstructorLoadTimerRef.current);
      reconstructorLoadTimerRef.current = null;
    }
  }

  function armWhisperLoadTimer(model: string) {
    clearWhisperLoadTimer();
    whisperLoadTimerRef.current = window.setTimeout(() => {
      setIsModelLoading(false);
      setIsEngineReady(false);
      setStatus("erro");
      appendLog(`Whisper demorou demais para carregar (${model}). Tente Tiny ou Base.`);
    }, whisperLoadTimeoutMs);
  }

  function armReconstructorLoadTimer(model: string) {
    clearReconstructorLoadTimer();
    reconstructorLoadTimerRef.current = window.setTimeout(() => {
      setReconstructorLoadPhase("Inicializando revisão local");
      appendLog(`A revisão linguística está demorando mais que o esperado (${model}).`);
      armReconstructorLoadTimer(model);
    }, reconstructorLoadTimeoutMs);
  }

  function updateModelSnapshot(message: WorkerStatusMessage) {
    const now = Date.now();
    setModelLastActivityAt(now);
    if (message.phase) {
      setModelLoadPhase(message.phase);
    }
    if (typeof message.progress === "number") {
      setModelLoadProgress(message.progress);
    }
    if (message.file) {
      setModelLoadFile(message.file);
    }
    if (typeof message.loadedBytes === "number") {
      setModelLoadedBytes(message.loadedBytes);
    }
    if (typeof message.totalBytes === "number") {
      setModelTotalBytes(message.totalBytes);
    }
  }

  function updateReconstructorSnapshot(message: ReconstructionStatusMessage) {
    const now = Date.now();
    setReconstructorLastActivityAt(now);
    if (message.phase) {
      setReconstructorLoadPhase(message.phase);
    }
    if (typeof message.progress === "number") {
      setReconstructorLoadProgress(message.progress);
    }
    if (message.file) {
      setReconstructorLoadFile(message.file);
    }
    if (typeof message.loadedBytes === "number") {
      setReconstructorLoadedBytes(message.loadedBytes);
    }
    if (typeof message.totalBytes === "number") {
      setReconstructorTotalBytes(message.totalBytes);
    }
  }

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  useEffect(() => {
    sourceReadyRef.current = isSourceReady;
  }, [isSourceReady]);

  useEffect(() => {
    modelLoadingRef.current = isModelLoading;
  }, [isModelLoading]);

  useEffect(() => {
    engineReadyRef.current = isEngineReady;
  }, [isEngineReady]);

  useEffect(() => {
    reconstructorLoadingRef.current = isReconstructorLoading;
  }, [isReconstructorLoading]);

  useEffect(() => {
    reconstructorReadyRef.current = isReconstructorReady;
  }, [isReconstructorReady]);

  useEffect(() => {
    const panel = streamPanelRef.current;
    if (!panel) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      panel.scrollTo({
        top: panel.scrollHeight,
        behavior: "auto"
      });
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [collapsedTranscript.lines, entries, livePreview, shouldRenderBilingualHistory]);

  function applyReconstructionState(
    provider: EngineId,
    response: ReconstructionResponse,
    nextSourceLanguage?: string
  ) {
    const previousEntries = entriesRef.current;
    const committedEntries = response.committedLines
      .map((line, index) => {
        const sourceText = sanitizeText(line.sourceText);
        const translatedText = sanitizeText(line.translatedText);
        const previousEntry = previousEntries[index];
        const reuseId =
          previousEntry &&
          sameNormalizedText(previousEntry.sourceText, sourceText) &&
          sameNormalizedText(previousEntry.translatedText, translatedText);

        return {
          id: reuseId ? previousEntry.id : makeId("hist"),
          sourceText,
          translatedText,
          startMs: line.startMs,
          endMs: line.endMs,
          final: true,
          provider,
          sourceLanguage: response.detectedSourceLanguage ?? nextSourceLanguage ?? sourceLanguage,
          targetLanguage: response.detectedTargetLanguage ?? targetLanguage
        };
      })
      .filter((entry) => entry.sourceText || entry.translatedText) satisfies TranscriptEntry[];

    setEntries(committedEntries);
    entriesRef.current = committedEntries;
    setCollapsedTranscript(collapseTranscriptState(committedEntries));
    persistSession(committedEntries);
    appendDebugLog({
      level: "info",
      area: "reconstruction",
      event: "reconstruction.applied",
      message: "Estado revisado aplicado ao histórico consolidado.",
      data: {
        provider,
        committedCount: committedEntries.length,
        activeSourceText: response.activeLine?.sourceText
          ? summarizeText(response.activeLine.sourceText)
          : "",
        activeTranslatedText: response.activeLine?.translatedText
          ? summarizeText(response.activeLine.translatedText)
          : ""
      }
    });

    if (!response.activeLine) {
      if (
        livePreviewRef.current?.mode === "rascunho" &&
        livePreviewRef.current.updatedAt > response.requestedAt
      ) {
        return;
      }
      clearPreview();
      return;
    }

    const activeSourceText = sanitizeText(response.activeLine.sourceText);
    const activeTranslatedText = sanitizeText(response.activeLine.translatedText);
    const lastCommitted =
      committedEntries[committedEntries.length - 1];

    if (
      lastCommitted &&
      sameNormalizedText(lastCommitted.sourceText, activeSourceText) &&
      sameNormalizedText(lastCommitted.translatedText, activeTranslatedText)
    ) {
      if (
        livePreviewRef.current?.mode === "rascunho" &&
        livePreviewRef.current.updatedAt > response.requestedAt
      ) {
        return;
      }
      clearPreview();
      return;
    }

    if (
      livePreviewRef.current?.mode === "rascunho" &&
      livePreviewRef.current.updatedAt > response.requestedAt
    ) {
      return;
    }

    const previousRevision =
      livePreviewRef.current?.provider === provider ? livePreviewRef.current.revision : 0;

    setPreview({
      id: `${sessionRef.current?.id ?? "sess"}-live`,
      sourceText: activeSourceText,
      translatedText: activeTranslatedText,
      provider,
      updatedAt: Date.now(),
      startMs: response.activeLine.startMs,
      endMs: response.activeLine.endMs,
      revision: previousRevision + 1,
      stability: 0,
      sourceLanguage: response.detectedSourceLanguage ?? nextSourceLanguage ?? sourceLanguage,
      targetLanguage: response.detectedTargetLanguage ?? targetLanguage,
      mode: "revisando"
    });
  }

  async function flushReconstructionQueue() {
    if (reconstructorBlockedRef.current) {
      appendDebugLog({
        level: "warn",
        area: "reconstruction",
        event: "reconstruction.blocked",
        message: "Fila de revisão ignorada porque o reconstructor está bloqueado.",
        data: {
          queueSize: reconstructionQueueRef.current.length
        }
      });
      return;
    }

    if (reconstructionBusyRef.current) {
      return;
    }

    if (!isReconstructorReady) {
      if (!isReconstructorLoading && reconstructionQueueRef.current.length > 0) {
        preloadReconstructor();
      }
      return;
    }

    const nextRequest = reconstructionQueueRef.current.shift();
    if (!nextRequest) {
      return;
    }

    reconstructionBusyRef.current = true;
    appendDebugLog({
      level: "debug",
      area: "reconstruction",
      event: "reconstruction.dequeued",
      message: "Bloco retirado da fila de revisão.",
      data: {
        provider: nextRequest.provider,
        queueSize: reconstructionQueueRef.current.length,
        sourceText: summarizeText(nextRequest.sourceText),
        translatedText: summarizeText(nextRequest.translatedText)
      }
    });

    try {
      ensureReconstructorWorker().postMessage({
        type: "reconstruct-transcript",
        payload: nextRequest
      } satisfies ReconstructionWorkerIncomingMessage);
    } catch (error) {
      setStatus("erro");
      appendLog(`Reconstrução no navegador indisponível. ${String(error)}`);
      reconstructionBusyRef.current = false;
    } finally {
    }
  }

  function finalizeReconstruction() {
    const activeSession = sessionRef.current;
    if (!activeSession) {
      return;
    }

    const previewSnapshot = livePreviewRef.current;

    if (previewSnapshot) {
      if (previewSnapshot.provider === "whisper") {
        appendRawHistoryEntry({
          provider: previewSnapshot.provider,
          sourceText: previewSnapshot.sourceText,
          translatedText: previewSnapshot.translatedText,
          startMs: previewSnapshot.startMs,
          endMs: previewSnapshot.endMs,
          sourceLanguage: previewSnapshot.sourceLanguage
        });
      }
    }

    if (
      shouldUseDelayedRevision(
        activeSession.provider,
        activeSession.sourceLanguage,
        activeSession.targetLanguage
      )
    ) {
      appendDebugLog({
        level: "info",
        area: "reconstruction",
        event: "reconstruction.finalize",
        message: "Solicitação de flush final do reconstructor.",
        data: {
          provider: activeSession.provider,
          entries: activeSession.entries.length
        }
      });
      ensureReconstructorWorker().postMessage({
        type: "finalize-reconstruction",
        sessionId: activeSession.id,
        provider: activeSession.provider,
        sourceLanguage: activeSession.sourceLanguage,
        targetLanguage: activeSession.targetLanguage
      } satisfies ReconstructionWorkerIncomingMessage);
    }

    if (previewSnapshot) {
      clearPreview();
    }
  }

  function enqueueReconstruction(update: {
    provider: EngineId;
    sourceText: string;
    translatedText: string;
    startMs: number;
    endMs: number;
    sourceLanguage?: string;
    isFinal: boolean;
  }) {
    const activeSession = sessionRef.current;
    if (!activeSession) {
      return;
    }

    reconstructionQueueRef.current.push({
      sessionId: activeSession.id,
      provider: update.provider,
      sourceLanguage: update.sourceLanguage ?? sourceLanguage,
      targetLanguage,
      sourceText: update.sourceText,
      translatedText: update.translatedText,
      startMs: update.startMs,
      endMs: update.endMs,
      isFinal: update.isFinal,
      requestedAt: Date.now()
    });
    appendDebugLog({
      level: "debug",
      area: "reconstruction",
      event: "reconstruction.queued",
      message: "Bloco enviado para revisão atrasada.",
      data: {
        provider: update.provider,
        isFinal: update.isFinal,
        queueSize: reconstructionQueueRef.current.length,
        sourceLanguage: update.sourceLanguage ?? sourceLanguage,
        targetLanguage,
        sourceText: summarizeText(update.sourceText),
        translatedText: summarizeText(update.translatedText)
      }
    });
    void flushReconstructionQueue();
  }

  function ingestUpdate(update: {
    provider: EngineId;
    sourceText: string;
    translatedText?: string;
    startMs: number;
    endMs: number;
    isFinal?: boolean;
    sourceLanguage?: string;
  }) {
    const activeSession = sessionRef.current;
    if (!activeSession) {
      return;
    }

    const previewText = normalizeProviderText(update.provider, update.sourceText);
    const previewTranslation = normalizeProviderText(
      update.provider,
      update.translatedText ?? ""
    );
    const delayedRevision =
      shouldUseDelayedRevision(
        update.provider,
        update.sourceLanguage ?? sourceLanguage,
        targetLanguage
      );
    const previousLive =
      livePreviewRef.current?.provider === update.provider ? livePreviewRef.current : null;
    const nextPreviewText =
      delayedRevision && !update.isFinal
        ? buildReadablePreviewText(update.provider, previewText, previousLive?.sourceText ?? "")
        : previewText;
    const nextPreviewTranslation =
      delayedRevision && !update.isFinal
        ? buildReadablePreviewText(
            update.provider,
            previewTranslation,
            previousLive?.translatedText ?? ""
          )
        : previewTranslation;

    const previousRevision =
      livePreviewRef.current?.provider === update.provider ? livePreviewRef.current.revision : 0;

    if ((nextPreviewText || nextPreviewTranslation) && !(delayedRevision && update.isFinal)) {
      appendDebugLog({
        level: update.isFinal ? "info" : "debug",
        area: "provider",
        event: update.isFinal ? "provider.final" : "provider.partial",
        message: update.isFinal
          ? "Resultado final recebido do motor."
          : "Hipótese parcial recebida do motor.",
        data: {
          provider: update.provider,
          sourceLanguage: update.sourceLanguage ?? sourceLanguage,
          targetLanguage,
          startMs: update.startMs,
          endMs: update.endMs,
          sourceText: summarizeText(nextPreviewText),
          translatedText: summarizeText(nextPreviewTranslation)
        }
      });
      setPreview({
        id: `${activeSession.id}-live`,
        sourceText: nextPreviewText,
        translatedText: nextPreviewTranslation,
        provider: update.provider,
        updatedAt: Date.now(),
        startMs: update.startMs,
        endMs: update.endMs,
        revision: previousRevision + 1,
        stability: 0,
        sourceLanguage: update.sourceLanguage ?? sourceLanguage,
        targetLanguage,
        mode: "rascunho"
      });
    }

    if (
      delayedRevision
    ) {
      if (!update.isFinal) {
        return;
      }

      enqueueReconstruction({
        provider: update.provider,
        sourceText: previewText,
        translatedText: previewTranslation,
        startMs: update.startMs,
        endMs: update.endMs,
        sourceLanguage: update.sourceLanguage,
        isFinal: Boolean(update.isFinal)
      });
      return;
    }

    if (update.isFinal) {
      appendRawHistoryEntry({
        provider: update.provider,
        sourceText: previewText,
        translatedText: previewTranslation,
        startMs: update.startMs,
        endMs: update.endMs,
        sourceLanguage: update.sourceLanguage
      });
      clearPreview();
    }
  }

  function ensureReconstructorWorker() {
    if (reconstructorWorkerRef.current) {
      return reconstructorWorkerRef.current;
    }

    const worker = new Worker(new URL("./workers/reconstructor.worker.ts", import.meta.url), {
      type: "module"
    });

    worker.onerror = (event) => {
      clearReconstructorLoadTimer();
      reconstructorBlockedRef.current = true;
      reconstructorLoadingRef.current = false;
      reconstructorReadyRef.current = false;
      setIsReconstructorLoading(false);
      setIsReconstructorReady(false);
      setReconstructorLoadPhase("Revisão indisponível");
      appendLog(`Falha no worker de revisão: ${event.message || "erro desconhecido"}`);
    };

    worker.onmessageerror = () => {
      clearReconstructorLoadTimer();
      reconstructorBlockedRef.current = true;
      reconstructorLoadingRef.current = false;
      reconstructorReadyRef.current = false;
      setIsReconstructorLoading(false);
      setIsReconstructorReady(false);
      setReconstructorLoadPhase("Revisão indisponível");
      appendLog("Falha ao receber mensagens do worker de revisão.");
    };

    worker.onmessage = (event: MessageEvent<ReconstructionWorkerOutgoingMessage>) => {
      const message = event.data;

      if (message.type === "reconstruction-status") {
        const isLateLoadingForReadyModel =
          message.state === "loading" && reconstructorReadyRef.current;

        if (message.state === "ready") {
          reconstructorLoadingRef.current = false;
          reconstructorReadyRef.current = true;
          setIsReconstructorLoading(false);
          setIsReconstructorReady(true);
        } else if (!isLateLoadingForReadyModel) {
          reconstructorLoadingRef.current = true;
          reconstructorReadyRef.current = false;
          setIsReconstructorLoading(true);
          setIsReconstructorReady(false);
        }
        updateReconstructorSnapshot(message);
        if (message.state === "ready") {
          clearReconstructorLoadTimer();
          appendLog("Revisão incremental pronta.");
          appendDebugLog({
            level: "info",
            area: "reconstruction",
            event: "reconstruction.ready",
            message: "Reconstructor pronto.",
            data: {
              model: message.model,
              phase: message.phase,
              progress: message.progress
            }
          });
        } else if ((message.progress ?? 0) <= 0.14) {
          armReconstructorLoadTimer(message.model);
          appendLog("Preparando revisão incremental no navegador.");
          appendDebugLog({
            level: "info",
            area: "reconstruction",
            event: "reconstruction.loading",
            message: "Preparando reconstructor.",
            data: {
              model: message.model,
              phase: message.phase,
              progress: message.progress,
              file: message.file,
              loadedBytes: message.loadedBytes,
              totalBytes: message.totalBytes
            }
          });
        } else {
          armReconstructorLoadTimer(message.model);
        }
        if (message.state === "ready" && !isCapturingRef.current && !modelLoadingRef.current) {
          setStatus(sourceReadyRef.current ? "fonte_pronta" : "ocioso");
        }
        if (message.state === "ready" && reconstructionQueueRef.current.length > 0) {
          void flushReconstructionQueue();
        }
        return;
      }

      if (message.type === "reconstruction-result") {
        reconstructionBusyRef.current = false;
        appendDebugLog({
          level: "debug",
          area: "reconstruction",
          event: "reconstruction.result",
          message: "Resultado de revisão recebido.",
          data: {
            provider: message.provider,
            committedCount: message.response.committedLines.length,
            hasActiveLine: Boolean(message.response.activeLine)
          }
        });
        applyReconstructionState(message.provider, message.response);
        if (reconstructionQueueRef.current.length > 0) {
          void flushReconstructionQueue();
        }
        return;
      }

      if (message.type === "reconstruction-error") {
        reconstructionBusyRef.current = false;
        clearReconstructorLoadTimer();
        reconstructorBlockedRef.current = true;
        reconstructorLoadingRef.current = false;
        reconstructorReadyRef.current = false;
        setIsReconstructorLoading(false);
        setIsReconstructorReady(false);
        setReconstructorLoadPhase("Revisão indisponível");
        appendLog(message.message);
        appendDebugLog({
          level: "error",
          area: "reconstruction",
          event: "reconstruction.error",
          message: "Erro no reconstructor.",
          data: {
            error: message.message,
            sessionId: message.sessionId
          }
        });
      }
    };

    reconstructorWorkerRef.current = worker;
    return worker;
  }

  function preloadReconstructor() {
    if (isReconstructorReady || isReconstructorLoading) {
      return;
    }
    reconstructorBlockedRef.current = false;
    reconstructorLoadingRef.current = true;
    reconstructorReadyRef.current = false;
    setIsReconstructorLoading(true);
    setReconstructorLoadPhase("Preparando revisão linguística");
    setReconstructorLoadProgress(0.08);
    setReconstructorLastActivityAt(Date.now());
    setReconstructorLoadFile("");
    setReconstructorLoadedBytes(0);
    setReconstructorTotalBytes(0);
    armReconstructorLoadTimer(reconstructorModel);
    ensureReconstructorWorker().postMessage({
      type: "load-reconstructor",
      model: reconstructorModel
    } satisfies ReconstructionWorkerIncomingMessage);
  }

  async function stopAudioGraph() {
    processorNodeRef.current?.disconnect();
    sourceNodeRef.current?.disconnect();
    sinkGainRef.current?.disconnect();
    processorNodeRef.current = null;
    sourceNodeRef.current = null;
    sinkGainRef.current = null;
    sampleBufferRef.current = new Float32Array(0);

    if (audioContextRef.current && audioContextRef.current.state !== "closed") {
      await audioContextRef.current.close();
    }

    audioContextRef.current = null;
  }

  async function releaseSource() {
    await stopAudioGraph();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setSourceLabel("Sem aba");
    sourceReadyRef.current = false;
    setIsSourceReady(false);
    if (!isCapturingRef.current) {
      setStatus("ocioso");
    }
  }

  function resetEntries() {
    entriesRef.current = [];
    setEntries([]);
    setCollapsedTranscript({ draft: "", lines: [] });
    clearPreview();
    whisperSilenceMsRef.current = 0;
    reconstructionQueueRef.current = [];
    reconstructionBusyRef.current = false;
  }

  function ensureWorker() {
    if (workerRef.current) {
      return workerRef.current;
    }

    const worker = new Worker(new URL("./workers/transcriber.worker.ts", import.meta.url), {
      type: "module"
    });

    worker.onerror = (event) => {
      clearWhisperLoadTimer();
      loadedWhisperModelRef.current = null;
      modelLoadingRef.current = false;
      engineReadyRef.current = false;
      setIsModelLoading(false);
      setIsEngineReady(false);
      setStatus("erro");
      appendLog(`Falha no worker de transcrição: ${event.message || "erro desconhecido"}`);
    };

    worker.onmessageerror = () => {
      clearWhisperLoadTimer();
      loadedWhisperModelRef.current = null;
      modelLoadingRef.current = false;
      engineReadyRef.current = false;
      setIsModelLoading(false);
      setIsEngineReady(false);
      setStatus("erro");
      appendLog("Falha ao receber mensagens do worker de transcrição.");
    };

    worker.onmessage = (event: MessageEvent<WorkerOutgoingMessage>) => {
      const message = event.data;

      if (message.type === "worker-status") {
        const isLateLoadingForReadyModel =
          message.state === "loading" &&
          loadedWhisperModelRef.current === message.model &&
          engineReadyRef.current;

        if (message.state === "ready") {
          modelLoadingRef.current = false;
          engineReadyRef.current = true;
          setIsModelLoading(false);
          setIsEngineReady(true);
        } else if (!isLateLoadingForReadyModel) {
          modelLoadingRef.current = true;
          engineReadyRef.current = false;
          setIsModelLoading(true);
          setIsEngineReady(false);
        }
        updateModelSnapshot(message);
        setStatus(
          message.state === "loading"
            ? sourceReadyRef.current
              ? "modelo"
              : "ocioso"
            : sourceReadyRef.current
              ? "fonte_pronta"
              : "ocioso"
        );
        if (message.state === "ready") {
          clearWhisperLoadTimer();
          loadedWhisperModelRef.current = message.model;
          appendLog(`${message.model} pronto.`);
          appendDebugLog({
            level: "info",
            area: "whisper",
            event: "whisper.ready",
            message: "Modelo Whisper pronto.",
            data: {
              model: message.model,
              phase: message.phase,
              progress: message.progress
            }
          });
        } else if ((message.progress ?? 0) <= 0.16) {
          armWhisperLoadTimer(message.model);
          appendLog(`Carregando ${message.model}.`);
          appendDebugLog({
            level: "info",
            area: "whisper",
            event: "whisper.loading",
            message: "Carregando modelo Whisper.",
            data: {
              model: message.model,
              phase: message.phase,
              progress: message.progress,
              file: message.file,
              loadedBytes: message.loadedBytes,
              totalBytes: message.totalBytes
            }
          });
        } else {
          armWhisperLoadTimer(message.model);
        }
        return;
      }

      if (message.type === "transcription-started") {
        whisperBusyRef.current = true;
        setStatus("traduzindo");
        return;
      }

      if (message.type === "transcription-result") {
        whisperBusyRef.current = false;
        setStatus(isCapturingRef.current ? "capturando" : "fonte_pronta");
        const text = sanitizeText(message.text);
        if (text) {
          ingestUpdate({
            provider: "whisper",
            sourceText: text,
            translatedText: "",
            startMs: message.startMs,
            endMs: message.endMs,
            sourceLanguage,
            isFinal: false
          });
        }

        void flushWhisperQueue();
        return;
      }

      if (message.type === "worker-error") {
        whisperBusyRef.current = false;
        clearWhisperLoadTimer();
        loadedWhisperModelRef.current = null;
        modelLoadingRef.current = false;
        engineReadyRef.current = false;
        setIsModelLoading(false);
        setIsEngineReady(false);
        setStatus("erro");
        appendLog(message.message);
        appendDebugLog({
          level: "error",
          area: "whisper",
          event: "whisper.error",
          message: "Erro no worker Whisper.",
          data: {
            error: message.message,
            chunkId: message.id
          }
        });
        void flushWhisperQueue();
      }
    };

    workerRef.current = worker;
    return worker;
  }

  async function preloadWhisper(model: string) {
    if (loadedWhisperModelRef.current === model && isEngineReady && !isModelLoading) {
      return;
    }
    armWhisperLoadTimer(model);
    modelLoadingRef.current = true;
    engineReadyRef.current = false;
    setModelLoadPhase("Preparando transcrição local");
    setModelLoadProgress(0.08);
    setModelLastActivityAt(Date.now());
    setModelLoadFile("");
    setModelLoadedBytes(0);
    setModelTotalBytes(0);
    ensureWorker().postMessage({
      type: "load-model",
      model
    } satisfies WorkerIncomingMessage);
  }

  async function flushWhisperQueue() {
    if (engine !== "whisper" || whisperBusyRef.current) {
      return;
    }

    const nextChunk = whisperQueueRef.current.shift();
    if (!nextChunk) {
      return;
    }

    if (nextChunk.rms < silenceRmsThreshold) {
      whisperSilenceMsRef.current += nextChunk.endMs - nextChunk.startMs;
      if (whisperSilenceMsRef.current >= whisperCommitSilenceMs) {
        finalizeReconstruction();
      }
      void flushWhisperQueue();
      return;
    }

    whisperSilenceMsRef.current = 0;
    whisperBusyRef.current = true;
    ensureWorker().postMessage(
      {
        type: "transcribe",
        id: nextChunk.id,
        index: nextChunk.index,
        startMs: nextChunk.startMs,
        endMs: nextChunk.endMs,
        audio: nextChunk.audio,
        model: currentModel,
        language: sourceLanguage
      } satisfies WorkerIncomingMessage,
      [nextChunk.audio]
    );
  }

  function getRequiredSecrets(nextEngine: EngineId, providerSecrets = secrets) {
    if (nextEngine === "soniox") {
      return Boolean(providerSecrets.sonioxApiKey.trim());
    }

    if (nextEngine === "speechmatics") {
      return Boolean(providerSecrets.speechmaticsApiKey.trim());
    }

    if (nextEngine === "azure") {
      return Boolean(providerSecrets.azureApiKey.trim() && providerSecrets.azureRegion.trim());
    }

    if (nextEngine === "deepgram") {
      return Boolean(providerSecrets.deepgramApiKey.trim());
    }

    if (nextEngine === "gladia") {
      return Boolean(providerSecrets.gladiaApiKey.trim());
    }

    return true;
  }

  async function prepareEngine(nextEngine = engine) {
    if (nextEngine === "whisper") {
      if (isEngineReady && !isModelLoading) {
        setStatus(isSourceReady ? "fonte_pronta" : "ocioso");
        return;
      }
      setIsEngineReady(false);
      setIsModelLoading(true);
      setStatus(isSourceReady ? "modelo" : "ocioso");
      await preloadWhisper(modelByEngine.whisper);
      return;
    }

    setIsModelLoading(false);
    setIsEngineReady(getRequiredSecrets(nextEngine));
    if (
      isSourceReady &&
      shouldUseDelayedRevision(nextEngine, sourceLanguage, targetLanguage) &&
      getRequiredSecrets(nextEngine)
    ) {
      preloadReconstructor();
    }
    setStatus(isSourceReady ? "fonte_pronta" : "ocioso");
  }

  async function chooseSource() {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setStatus("erro");
      appendLog("Este navegador não suporta captura de aba.");
      return;
    }

    try {
      await releaseSource();
      appendLog("Escolha uma aba e marque o áudio.");
      const stream = await navigator.mediaDevices.getDisplayMedia({
        audio: true,
        video: true
      });

      if (stream.getAudioTracks().length === 0) {
        stream.getTracks().forEach((track) => track.stop());
        throw new Error("Nenhum áudio veio da aba escolhida.");
      }

      stream.getVideoTracks()[0]?.addEventListener("ended", () => {
        if (isCapturingRef.current) {
          void handleStop();
        }
        void releaseSource();
      });

      streamRef.current = stream;
      setSourceLabel(getFriendlySourceLabel(stream));
      sourceReadyRef.current = true;
      setIsSourceReady(true);
      setStatus("fonte_pronta");
      appendLog("Aba pronta.");
      appendDebugLog({
        level: "info",
        area: "source",
        event: "source.selected",
        message: "Aba compartilhada pronta para captura.",
        data: {
          sourceLabel: getFriendlySourceLabel(stream),
          audioTracks: stream.getAudioTracks().length,
          videoTracks: stream.getVideoTracks().length
        }
      });
      reconstructorBlockedRef.current = false;
      if (
        engine !== "whisper" &&
        shouldUseDelayedRevision(engine, sourceLanguage, targetLanguage) &&
        getRequiredSecrets(engine)
      ) {
        preloadReconstructor();
      }
    } catch (error) {
      setStatus("erro");
      appendLog(`Falha ao escolher aba: ${String(error)}`);
    }
  }

  function createSession() {
    const session: SessionRecord = {
      id: makeId("sess"),
      title: new Date().toLocaleString("pt-BR", {
        dateStyle: "short",
        timeStyle: "short"
      }),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      provider: engine,
      model: currentModel,
      sourceLabel,
      sourceLanguage,
      targetLanguage,
      entries: [],
      debugLogs: []
    };

    sessionRef.current = session;
    setSessions(upsertSession(session));
    appendDebugLog({
      level: "info",
      area: "app",
      event: "session.created",
      message: "Sessão criada.",
      data: {
        provider: session.provider,
        model: session.model,
        sourceLanguage: session.sourceLanguage,
        targetLanguage: session.targetLanguage,
        sourceLabel: session.sourceLabel
      }
    });
    return session;
  }

  function buildAudioPipeline(onSamples: (samples: Float32Array, startMs: number, endMs: number) => void) {
    if (!streamRef.current) {
      throw new Error("Escolha uma aba antes.");
    }

    const audioStream = new MediaStream(streamRef.current.getAudioTracks());
    const audioContext = new AudioContext({ sampleRate });
    const sourceNode = audioContext.createMediaStreamSource(audioStream);
    const processorNode = audioContext.createScriptProcessor(4096, 1, 1);
    const sinkGain = audioContext.createGain();

    sinkGain.gain.value = 0;
    captureStartedAtRef.current = performance.now();

    processorNode.onaudioprocess = (event) => {
      const input = new Float32Array(event.inputBuffer.getChannelData(0));
      sampleBufferRef.current = concatFloat32(sampleBufferRef.current, input);

      while (sampleBufferRef.current.length >= 2048) {
        const chunk = sampleBufferRef.current.slice(0, 2048);
        sampleBufferRef.current = sampleBufferRef.current.slice(2048);
        const endMs = performance.now() - captureStartedAtRef.current;
        const durationMs = (chunk.length / sampleRate) * 1000;
        const startMs = Math.max(0, endMs - durationMs);
        onSamples(chunk, startMs, endMs);
      }
    };

    sourceNode.connect(processorNode);
    processorNode.connect(sinkGain);
    sinkGain.connect(audioContext.destination);

    audioContextRef.current = audioContext;
    sourceNodeRef.current = sourceNode;
    processorNodeRef.current = processorNode;
    sinkGainRef.current = sinkGain;
  }

  async function startWhisper() {
    if (!isEngineReady) {
      await prepareEngine("whisper");
      appendLog("Aguarde o Whisper terminar de carregar.");
      return;
    }

    whisperQueueRef.current = [];
    chunkIndexRef.current = 0;
    sampleBufferRef.current = new Float32Array(0);
    whisperAccumulatorRef.current = new Float32Array(0);
    whisperRollingRef.current = new Float32Array(0);
    whisperElapsedMsRef.current = 0;
    whisperSilenceMsRef.current = 0;

    buildAudioPipeline((samples) => {
      const strideCount = Math.round((sampleRate * whisperStrideMs) / 1000);
      const contextCount = Math.round((sampleRate * whisperContextMs) / 1000);
      const minContextCount = Math.round((sampleRate * whisperMinContextMs) / 1000);

      whisperAccumulatorRef.current = concatFloat32(whisperAccumulatorRef.current, samples);
      whisperRollingRef.current = concatFloat32(whisperRollingRef.current, samples);

      if (whisperRollingRef.current.length > contextCount) {
        whisperRollingRef.current = whisperRollingRef.current.slice(-contextCount);
      }

      while (whisperAccumulatorRef.current.length >= strideCount) {
        const stride = whisperAccumulatorRef.current.slice(0, strideCount);
        whisperAccumulatorRef.current = whisperAccumulatorRef.current.slice(strideCount);
        const index = chunkIndexRef.current;
        const strideDurationMs = (stride.length / sampleRate) * 1000;
        whisperElapsedMsRef.current += strideDurationMs;

        if (getRms(stride) < silenceRmsThreshold) {
          whisperSilenceMsRef.current += strideDurationMs;
          if (whisperSilenceMsRef.current >= whisperCommitSilenceMs) {
            finalizeReconstruction();
          }
          chunkIndexRef.current += 1;
          continue;
        }

        whisperSilenceMsRef.current = 0;
        const context = whisperRollingRef.current.length >= minContextCount
          ? whisperRollingRef.current.slice()
          : concatFloat32(whisperRollingRef.current, new Float32Array(0));
        const contextDurationMs = (context.length / sampleRate) * 1000;
        const endMs = whisperElapsedMsRef.current;
        const startMs = Math.max(0, endMs - contextDurationMs);

        whisperQueueRef.current.push({
          id: makeId("whisper"),
          index,
          startMs,
          endMs,
          audio: context.buffer.slice(0),
          rms: getRms(stride)
        });
        chunkIndexRef.current += 1;
        void flushWhisperQueue();
      }
    });
  }

  async function startSoniox() {
    const apiKey = secrets.sonioxApiKey.trim();
    if (!apiKey) {
      throw new Error("Informe a chave Soniox.");
    }

    const client = new SonioxClient({ api_key: apiKey });
    const config: SttSessionConfig = {
      model: currentModel,
      audio_format: "pcm_s16le",
      sample_rate: sampleRate,
      num_channels: 1,
      enable_endpoint_detection: true
    };

    if (sourceLanguage === "auto" || sourceLanguage === "multi") {
      config.enable_language_identification = true;
      if (sourceLanguage === "multi") {
        config.language_hints = ["en", "pt", "es", "fr", "de", "it", "ja"];
      }
    } else {
      config.language_hints = [sourceLanguage];
    }

    if (targetLanguage) {
      config.translation = {
        type: "one_way",
        target_language: targetLanguage
      };
    }

    const session = client.realtime.stt(config, { api_key: apiKey });
    const originalBuffer = new RealtimeUtteranceBuffer({ group_by: ["language"] });
    const translationBuffer = new RealtimeUtteranceBuffer({ group_by: ["language"] });

    sonioxSessionRef.current = session;
    sonioxOriginalBufferRef.current = originalBuffer;
    sonioxTranslationBufferRef.current = translationBuffer;
    appendDebugLog({
      level: "info",
      area: "provider",
      event: "soniox.ready",
      message: "Sessão Soniox realtime aberta.",
      data: {
        model: currentModel,
        sourceLanguage,
        targetLanguage
      }
    });

    session.on("result", (result: any) => {
      const originalTokens = result.tokens.filter(
        (token: any) => token.translation_status !== "translation"
      );
      const translatedTokens = result.tokens.filter(
        (token: any) => token.translation_status === "translation"
      );

      const originalText = sanitizeText(originalTokens.map((token: any) => token.text).join(""));
      const translatedText = sanitizeText(
        translatedTokens.map((token: any) => token.text).join("")
      );

      ingestUpdate({
        provider: "soniox",
        sourceText: originalText,
        translatedText,
        startMs: result.final_audio_proc_ms ?? 0,
        endMs: result.total_audio_proc_ms ?? 0,
        sourceLanguage
      });

      const finalOriginalSegments = originalBuffer.addResult({
        ...result,
        tokens: originalTokens
      });
      const finalTranslationSegments = translationBuffer.addResult({
        ...result,
        tokens: translatedTokens
      });

      const sourceFinal = sanitizeText(
        finalOriginalSegments.map((segment: any) => segment.text ?? "").join(" ")
      );
      const translationFinal = sanitizeText(
        finalTranslationSegments.map((segment: any) => segment.text ?? "").join(" ")
      );

      if (sourceFinal || translationFinal) {
        ingestUpdate({
          provider: "soniox",
          sourceText: sourceFinal || originalText,
          translatedText: translationFinal || translatedText,
          startMs: result.final_audio_proc_ms ?? 0,
          endMs: result.total_audio_proc_ms ?? 0,
          sourceLanguage,
          isFinal: true
        });
      }
    });

    session.on("endpoint", () => {
      const original = sonioxOriginalBufferRef.current?.markEndpoint();
      const translation = sonioxTranslationBufferRef.current?.markEndpoint();
      const sourceText = sanitizeText(original?.text ?? "");
      const translatedText = sanitizeText(translation?.text ?? "");

      if (sourceText || translatedText) {
        ingestUpdate({
          provider: "soniox",
          sourceText,
          translatedText,
          startMs: original?.start_ms ?? 0,
          endMs: original?.end_ms ?? 0,
          sourceLanguage,
          isFinal: true
        });
      }

      clearPreview();
    });

    session.on("error", (error: unknown) => {
      setStatus("erro");
      appendLog(`Soniox: ${String(error)}`);
    });

    await session.connect();
    buildAudioPipeline((samples) => {
      session.sendAudio(float32ToPcm16Buffer(samples));
    });

    stopRemoteRef.current = async () => {
      try {
        await session.finish();
      } finally {
        sonioxSessionRef.current = null;
        sonioxOriginalBufferRef.current = null;
        sonioxTranslationBufferRef.current = null;
      }
    };
  }

  async function createSpeechmaticsTemporaryKey() {
    const response = await fetch("https://mp.speechmatics.com/v1/api_keys?type=rt", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${secrets.speechmaticsApiKey.trim()}`
      },
      body: JSON.stringify({ ttl: 60 })
    });

    if (!response.ok) {
      throw new Error(`Speechmatics ${response.status}`);
    }

    const payload = (await response.json()) as { key_value?: string };
    if (!payload.key_value) {
      throw new Error("Speechmatics sem token temporário.");
    }

    return payload.key_value;
  }

  async function startSpeechmatics() {
    speechmaticsSocketRef.current?.close();
    speechmaticsSocketRef.current = null;

    const temporaryKey = await createSpeechmaticsTemporaryKey();
    const socket = new WebSocket(
      `wss://eu.rt.speechmatics.com/v2/?jwt=${encodeURIComponent(temporaryKey)}`
    );
    speechmaticsSocketRef.current = socket;

    if (sourceLanguage === "auto" || sourceLanguage === "multi") {
      throw new Error("Speechmatics exige língua de entrada explícita. Escolha EN, PT, ES...");
    }

    const speechmaticsLanguage = sourceLanguage;
    const messageModel =
      currentModel === "standard" || currentModel === "enhanced" ? currentModel : "enhanced";
    const shouldTranslate = targetLanguage !== speechmaticsLanguage;
    const startMessage: SpeechmaticsStartMessage = {
      message: "StartRecognition",
      audio_format: {
        type: "raw",
        encoding: "pcm_s16le",
        sample_rate: sampleRate
      },
      transcription_config: {
        language: speechmaticsLanguage,
        model: messageModel,
        max_delay: 0.7,
        enable_partials: true
      }
    };

    if (shouldTranslate) {
      startMessage.translation_config = {
        target_languages: [targetLanguage],
        enable_partials: true
      };
    }

    let partialSource = "";
    let partialTranslation = "";
    let lastSeqNo = 0;
    let sessionAccepted = false;
    let sourceSentenceBuffer = "";
    let sourceBufferStartMs = 0;
    let sourceBufferEndMs = 0;
    let translationSentenceBuffer = "";
    let translationBufferStartMs = 0;
    let translationBufferEndMs = 0;

    const appendSourceBuffer = (text: string, startMs: number, endMs: number) => {
      const normalized = normalizeProviderText("speechmatics", text);
      if (!normalized) {
        return;
      }

      sourceSentenceBuffer = sourceSentenceBuffer
        ? mergeTranscriptFragments(sourceSentenceBuffer, normalized)
        : normalized;
      sourceBufferStartMs = sourceBufferStartMs || startMs;
      sourceBufferEndMs = Math.max(sourceBufferEndMs, endMs);
    };

    const appendTranslationBuffer = (text: string, startMs: number, endMs: number) => {
      const normalized = normalizeProviderText("speechmatics", text);
      if (!normalized) {
        return;
      }

      translationSentenceBuffer = translationSentenceBuffer
        ? mergeTranscriptFragments(translationSentenceBuffer, normalized)
        : normalized;
      translationBufferStartMs = translationBufferStartMs || startMs;
      translationBufferEndMs = Math.max(translationBufferEndMs, endMs);
    };

    const flushSpeechmaticsRemainders = () => {
      const sourceText = normalizeProviderText("speechmatics", sourceSentenceBuffer || partialSource);
      const translatedText = normalizeProviderText(
        "speechmatics",
        translationSentenceBuffer || partialTranslation
      );

      if (!sourceText && !translatedText) {
        return;
      }

      ingestUpdate({
        provider: "speechmatics",
        sourceText,
        translatedText,
        startMs: sourceBufferStartMs || translationBufferStartMs,
        endMs: Math.max(sourceBufferEndMs, translationBufferEndMs),
        sourceLanguage: speechmaticsLanguage,
        isFinal: true
      });

      sourceSentenceBuffer = "";
      sourceBufferStartMs = 0;
      sourceBufferEndMs = 0;
      translationSentenceBuffer = "";
      translationBufferStartMs = 0;
      translationBufferEndMs = 0;
      partialSource = "";
      partialTranslation = "";
    };

    const currentSourcePreview = () => {
      const base = sourceSentenceBuffer;
      if (partialSource) {
        return base
          ? mergeTranscriptFragments(base, partialSource)
          : partialSource;
      }
      return base;
    };

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (message: string) => {
        if (
          socket.readyState === WebSocket.CONNECTING ||
          socket.readyState === WebSocket.OPEN
        ) {
          socket.close();
        }
        if (speechmaticsSocketRef.current === socket) {
          speechmaticsSocketRef.current = null;
        }

        if (!settled) {
          settled = true;
          reject(new Error(message));
        } else {
          setStatus("erro");
          appendLog(message);
        }
      };

      socket.onerror = () => fail("Falha ao abrir Speechmatics.");
      socket.onclose = (event) => {
        if (!sessionAccepted) {
          fail(
            `Speechmatics fechou antes de iniciar (${event.code}${
              event.reason ? `: ${event.reason}` : ""
            }).`
          );
        }
      };
      socket.onopen = () => {
        socket.send(JSON.stringify(startMessage));
      };

      socket.onmessage = (event) => {
        if (typeof event.data !== "string") {
          return;
        }

        const data = JSON.parse(event.data) as SpeechmaticsServerMessage;

        if (data.message === "RecognitionStarted") {
          sessionAccepted = true;
          if (!settled) {
            settled = true;
            resolve();
          }
          appendLog("Speechmatics pronto.");
          appendDebugLog({
            level: "info",
            area: "provider",
            event: "speechmatics.ready",
            message: "Speechmatics confirmou início da sessão.",
            data: {
              language: speechmaticsLanguage,
              model: messageModel,
              translating: shouldTranslate,
              targetLanguage: shouldTranslate ? targetLanguage : ""
            }
          });
          return;
        }

        if (data.message === "Error") {
          const details = [data.reason, data.details, data.code ? `código ${data.code}` : ""]
            .filter(Boolean)
            .join(" · ");
          fail(`Speechmatics: ${details || "erro retornado pelo serviço."}`);
          return;
        }

        if (typeof data.seq_no === "number") {
          lastSeqNo = Math.max(lastSeqNo, data.seq_no);
        }

        const transcript = getSpeechmaticsMessageText(data);
        const { startMs, endMs } = getSpeechmaticsMessageTimes(data);

        if (data.message === "AddPartialTranscript") {
          partialSource = transcript;
          ingestUpdate({
            provider: "speechmatics",
            sourceText: currentSourcePreview(),
            translatedText: partialTranslation,
            startMs,
            endMs,
            sourceLanguage: speechmaticsLanguage
          });
          return;
        }

        if (data.message === "AddPartialTranslation") {
          partialTranslation = transcript;
          ingestUpdate({
            provider: "speechmatics",
            sourceText: currentSourcePreview(),
            translatedText: partialTranslation,
            startMs,
            endMs,
            sourceLanguage: speechmaticsLanguage
          });
          return;
        }

        if (data.message === "AddTranscript") {
          if (transcript) {
            appendSourceBuffer(transcript, startMs, endMs);
          }

          if (!shouldTranslate) {
            const sourceSplit = splitCommittedSentences(sourceSentenceBuffer);
            for (const sentence of sourceSplit.committed) {
              ingestUpdate({
                provider: "speechmatics",
                sourceText: sentence,
                translatedText: "",
                startMs: sourceBufferStartMs || startMs,
                endMs: sourceBufferEndMs || endMs,
                sourceLanguage: speechmaticsLanguage,
                isFinal: true
              });
            }
            sourceSentenceBuffer = sourceSplit.remainder;
            if (!sourceSentenceBuffer) {
              sourceBufferStartMs = 0;
              sourceBufferEndMs = 0;
            }
          } else {
            ingestUpdate({
              provider: "speechmatics",
              sourceText: currentSourcePreview(),
              translatedText: partialTranslation,
              startMs: sourceBufferStartMs || startMs,
              endMs: sourceBufferEndMs || endMs,
              sourceLanguage: speechmaticsLanguage,
              isFinal: false
            });
          }

          partialSource = "";
          return;
        }

        if (data.message === "AddTranslation") {
          partialTranslation = "";
          if (transcript) {
            appendTranslationBuffer(transcript, startMs, endMs);
          }

          const sourceText = normalizeProviderText("speechmatics", sourceSentenceBuffer || partialSource);
          const translatedText = normalizeProviderText(
            "speechmatics",
            translationSentenceBuffer
          );

          if (sourceText || translatedText) {
            ingestUpdate({
              provider: "speechmatics",
              sourceText,
              translatedText,
              startMs: sourceBufferStartMs || translationBufferStartMs || startMs,
              endMs: Math.max(sourceBufferEndMs, translationBufferEndMs, endMs),
              sourceLanguage: speechmaticsLanguage,
              isFinal: true
            });
          }

          sourceSentenceBuffer = "";
          sourceBufferStartMs = 0;
          sourceBufferEndMs = 0;
          translationSentenceBuffer = "";
          translationBufferStartMs = 0;
          translationBufferEndMs = 0;
          partialSource = "";
        }
      };
    });

    buildAudioPipeline((samples) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(float32ToPcm16Buffer(samples));
      }
    });

    stopRemoteRef.current = async () => {
      flushSpeechmaticsRemainders();
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ message: "EndOfStream", last_seq_no: lastSeqNo }));
      }
      socket.close();
      if (speechmaticsSocketRef.current === socket) {
        speechmaticsSocketRef.current = null;
      }
    };
  }

  async function startAzure() {
    const key = secrets.azureApiKey.trim();
    const region = secrets.azureRegion.trim();

    if (!key || !region) {
      throw new Error("Informe chave e região Azure.");
    }

    const translationConfig = SpeechSDK.SpeechTranslationConfig.fromSubscription(key, region);
    translationConfig.addTargetLanguage(targetLanguage);

    const sourceMeta = getLanguageMeta(sourceLanguage);
    if (sourceLanguage !== "auto" && sourceLanguage !== "multi") {
      translationConfig.speechRecognitionLanguage = sourceMeta.locale;
    }

    const format = SpeechSDK.AudioStreamFormat.getWaveFormatPCM(sampleRate, 16, 1);
    const pushStream = SpeechSDK.AudioInputStream.createPushStream(format);
    const audioConfig = SpeechSDK.AudioConfig.fromStreamInput(pushStream);
    const autoDetect =
      sourceLanguage === "auto" || sourceLanguage === "multi"
        ? (SpeechSDK.AutoDetectSourceLanguageConfig.fromOpenRange?.() ??
          SpeechSDK.AutoDetectSourceLanguageConfig.fromLanguages(
            targetLanguageOptions.map((option) => option.locale)
          ))
        : SpeechSDK.AutoDetectSourceLanguageConfig.fromLanguages([sourceMeta.locale]);

    const recognizer = SpeechSDK.TranslationRecognizer.FromConfig(
      translationConfig,
      autoDetect,
      audioConfig
    );

    azureRecognizerRef.current = recognizer;
    azurePushStreamRef.current = pushStream;

    recognizer.recognizing = (_sender: unknown, event: any) => {
      const text = sanitizeText(event.result?.text ?? "");
      const translated = sanitizeText(event.result?.translations?.get?.(targetLanguage) ?? "");
      ingestUpdate({
        provider: "azure",
        sourceText: text,
        translatedText: translated,
        startMs: 0,
        endMs: 0,
        sourceLanguage,
        isFinal: false
      });
    };

    recognizer.recognized = (_sender: unknown, event: any) => {
      const text = sanitizeText(event.result?.text ?? "");
      const translated = sanitizeText(event.result?.translations?.get?.(targetLanguage) ?? "");

      if (text || translated) {
        ingestUpdate({
          provider: "azure",
          sourceText: text,
          translatedText: translated,
          startMs: 0,
          endMs: 0,
          sourceLanguage,
          isFinal: true
        });
      }
    };

    recognizer.canceled = (_sender: unknown, event: any) => {
      setStatus("erro");
      appendLog(`Azure: ${event.errorDetails ?? event.reason ?? "cancelado"}`);
      appendDebugLog({
        level: "error",
        area: "provider",
        event: "azure.canceled",
        message: "Azure cancelou o reconhecimento.",
        data: {
          error: event.errorDetails ?? event.reason ?? "cancelado"
        }
      });
    };

    await new Promise<void>((resolve, reject) => {
      recognizer.startContinuousRecognitionAsync(resolve, reject);
    });
    appendDebugLog({
      level: "info",
      area: "provider",
      event: "azure.ready",
      message: "Azure TranslationRecognizer iniciado.",
      data: {
        sourceLanguage,
        targetLanguage
      }
    });

    buildAudioPipeline((samples) => {
      pushStream.write(float32ToPcm16Buffer(samples));
    });

    stopRemoteRef.current = async () => {
      await new Promise<void>((resolve) => {
        recognizer.stopContinuousRecognitionAsync(() => resolve(), () => resolve());
      });
      pushStream.close();
      recognizer.close();
      azureRecognizerRef.current = null;
      azurePushStreamRef.current = null;
    };
  }

  async function startDeepgram() {
    const apiKey = secrets.deepgramApiKey.trim();
    if (!apiKey) {
      throw new Error("Informe a chave Deepgram.");
    }

    const client = new DeepgramClient({ apiKey });
    const connection = await client.listen.v1.connect({
      Authorization: `Token ${apiKey}`,
      model: currentModel,
      encoding: "linear16",
      sample_rate: sampleRate.toString(),
      punctuate: "true",
      interim_results: "true",
      smart_format: "true",
      endpointing: "300",
      language:
        sourceLanguage === "auto"
          ? undefined
          : sourceLanguage === "multi"
            ? "multi"
            : sourceLanguage
    });

    await connection.connect();
    await connection.waitForOpen();
    appendDebugLog({
      level: "info",
      area: "provider",
      event: "deepgram.ready",
      message: "Deepgram conectado.",
      data: {
        model: currentModel,
        sourceLanguage,
        targetLanguage,
        translationEnabled: false
      }
    });

    connection.on("message", (data: any) => {
      if (data.type !== "Results") {
        return;
      }

      const alternative = data.channel?.alternatives?.[0];
      const words = Array.isArray(alternative?.words) ? alternative.words : [];
      const text = sanitizeText(alternative?.transcript ?? "");
      const startMs = Math.round((words[0]?.start ?? 0) * 1000);
      const endMs = Math.round((words[words.length - 1]?.end ?? 0) * 1000);
      const isFinal = Boolean(data.is_final);

      if (!text) {
        return;
      }

      if (isFinal) {
        ingestUpdate({
          provider: "deepgram",
          sourceText: text,
          translatedText: "",
          startMs,
          endMs,
          sourceLanguage,
          isFinal: true
        });
      } else {
        ingestUpdate({
          provider: "deepgram",
          sourceText: text,
          translatedText: "",
          startMs,
          endMs,
          sourceLanguage
        });
      }
    });

    connection.on("error", (error: unknown) => {
      setStatus("erro");
      appendLog(`Deepgram: ${String(error)}`);
      appendDebugLog({
        level: "error",
        area: "provider",
        event: "deepgram.error",
        message: "Erro de conexão ou processamento no Deepgram.",
        data: {
          error: String(error)
        }
      });
    });

    buildAudioPipeline((samples) => {
      connection.socket.send(float32ToPcm16Buffer(samples));
    });

    appendLog("Deepgram: tradução nativa não está ativa nesta integração.");

    stopRemoteRef.current = async () => {
      connection.sendCloseStream({ type: "CloseStream" });
    };
  }

  async function startGladia() {
    const apiKey = secrets.gladiaApiKey.trim();
    if (!apiKey) {
      throw new Error("Informe a chave Gladia.");
    }

    const sourceLanguages =
      sourceLanguage === "auto"
        ? []
        : sourceLanguage === "multi"
          ? ["en", "pt", "es", "fr", "de", "it", "ja"]
          : [sourceLanguage];

    const initResponse = await fetch("https://api.gladia.io/v2/live", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-gladia-key": apiKey
      },
      body: JSON.stringify({
        encoding: "wav/pcm",
        bit_depth: 16,
        sample_rate: sampleRate,
        channels: 1,
        model: currentModel,
        endpointing: 0.05,
        maximum_duration_without_endpointing: 5,
        language_config: {
          languages: sourceLanguages,
          code_switching: sourceLanguage === "multi" || sourceLanguage === "auto"
        },
        translation: true,
        translation_config: {
          target_languages: [targetLanguage],
          model: "enhanced",
          match_original_utterances: true,
          context_adaptation: true
        },
        realtime_processing: {
          translation: true,
          custom_vocabulary: false,
          custom_spelling: false,
          named_entity_recognition: false,
          sentiment_analysis: false
        },
        messages_config: {
          receive_partial_transcripts: true,
          receive_final_transcripts: true,
          receive_speech_events: false,
          receive_pre_processing_events: false,
          receive_realtime_processing_events: true,
          receive_post_processing_events: false,
          receive_acknowledgments: false,
          receive_errors: true,
          receive_lifecycle_events: true
        }
      })
    });

    if (!initResponse.ok) {
      throw new Error(`Gladia ${initResponse.status}`);
    }

    const initPayload = (await initResponse.json()) as { url?: string };
    if (!initPayload.url) {
      throw new Error("Gladia não retornou URL de sessão.");
    }

    const socket = new WebSocket(initPayload.url);
    gladiaSocketRef.current = socket;
    const translationByUtterance = new Map<string, string>();
    const transcriptByUtterance = new Map<
      string,
      {
        sourceText: string;
        startMs: number;
        endMs: number;
        sourceLanguage: string;
        isFinal: boolean;
      }
    >();
    const committedUtterances = new Set<string>();

    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error("Falha ao abrir sessão Gladia."));
    });
    appendDebugLog({
      level: "info",
      area: "provider",
      event: "gladia.ready",
      message: "Gladia websocket conectado.",
      data: {
        model: currentModel,
        sourceLanguage,
        targetLanguage
      }
    });

    socket.onmessage = (event) => {
      if (typeof event.data !== "string") {
        return;
      }

      const payload = JSON.parse(event.data) as
        | GladiaTranscriptMessage
        | GladiaTranslationMessage
        | { type?: string; error?: { message?: string } };

      if (payload.type === "transcript") {
        const transcriptPayload = payload as GladiaTranscriptMessage;
        const text = sanitizeText(transcriptPayload.data?.utterance?.text ?? "");
        const startMs = Math.round((transcriptPayload.data?.utterance?.start ?? 0) * 1000);
        const endMs = Math.round((transcriptPayload.data?.utterance?.end ?? 0) * 1000);
        const utteranceId =
          transcriptPayload.data?.id ??
          (transcriptPayload.data?.utterance?.start !== undefined
            ? `${startMs}-${endMs}`
            : makeId("gladia-u"));
        const translatedText = translationByUtterance.get(utteranceId) ?? "";
        const transcriptLanguage =
          transcriptPayload.data?.utterance?.language ?? sourceLanguage;
        const shouldWaitForTranslation =
          Boolean(targetLanguage) && targetLanguage !== transcriptLanguage && !translatedText;

        if (!text) {
          return;
        }

        transcriptByUtterance.set(utteranceId, {
          sourceText: text,
          startMs,
          endMs,
          sourceLanguage: transcriptLanguage,
          isFinal: Boolean(transcriptPayload.data?.is_final)
        });

        if (transcriptPayload.data?.is_final) {
          if (!committedUtterances.has(utteranceId) && !shouldWaitForTranslation) {
            ingestUpdate({
              provider: "gladia",
              sourceText: text,
              translatedText,
              startMs,
              endMs,
              sourceLanguage: transcriptLanguage,
              isFinal: true
            });
            committedUtterances.add(utteranceId);
          } else if (shouldWaitForTranslation) {
            ingestUpdate({
              provider: "gladia",
              sourceText: text,
              translatedText,
              startMs,
              endMs,
              sourceLanguage: transcriptLanguage,
              isFinal: false
            });
          }
        } else {
          ingestUpdate({
            provider: "gladia",
            sourceText: text,
            translatedText,
            startMs,
            endMs,
            sourceLanguage: transcriptLanguage,
            isFinal: false
          });
        }

        return;
      }

      if (payload.type === "translation") {
        const translationPayload = payload as GladiaTranslationMessage;
        const sourceText = sanitizeText(translationPayload.data?.utterance?.text ?? "");
        const translatedText = sanitizeText(
          translationPayload.data?.translated_utterance?.text ?? ""
        );
        const startMs = Math.round((translationPayload.data?.utterance?.start ?? 0) * 1000);
        const endMs = Math.round((translationPayload.data?.utterance?.end ?? 0) * 1000);
        const utteranceId =
          translationPayload.data?.utterance_id ?? `${startMs}-${endMs}`;

        if (translatedText) {
          translationByUtterance.set(utteranceId, translatedText);
        }

        const matchingTranscript = transcriptByUtterance.get(utteranceId);

        if (matchingTranscript?.isFinal && !committedUtterances.has(utteranceId)) {
          ingestUpdate({
            provider: "gladia",
            sourceText: matchingTranscript.sourceText || sourceText,
            translatedText,
            startMs: matchingTranscript.startMs || startMs,
            endMs: matchingTranscript.endMs || endMs,
            sourceLanguage: matchingTranscript.sourceLanguage,
            isFinal: true
          });
          committedUtterances.add(utteranceId);
          return;
        }

        if (sourceText || translatedText) {
          ingestUpdate({
            provider: "gladia",
            sourceText,
            translatedText,
            startMs,
            endMs,
            sourceLanguage,
            isFinal: false
          });
        }
        return;
      }

      if (payload.type === "error") {
        setStatus("erro");
        appendLog(`Gladia: ${payload.error?.message ?? "erro"}`);
        appendDebugLog({
          level: "error",
          area: "provider",
          event: "gladia.error",
          message: "Erro retornado pelo websocket da Gladia.",
          data: {
            error: payload.error?.message ?? "erro"
          }
        });
      }
    };

    buildAudioPipeline((samples) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(float32ToPcm16Buffer(samples));
      }
    });

    stopRemoteRef.current = async () => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "stop_recording" }));
      }
      socket.close();
      gladiaSocketRef.current = null;
    };
  }

  async function handleStart() {
    if (!streamRef.current || !isSourceReady) {
      setStatus("erro");
      appendLog("Escolha a aba primeiro.");
      return;
    }

    if (!isEngineReady) {
      setStatus("erro");
      appendLog("Ajuste a configuração do motor.");
      return;
    }

    if (engine === "speechmatics" && (sourceLanguage === "auto" || sourceLanguage === "multi")) {
      setStatus("erro");
      appendLog("No Speechmatics, escolha a língua de entrada na barra principal.");
      return;
    }

    try {
      resetEntries();
      const createdSession = createSession();
      ensureReconstructorWorker().postMessage({
        type: "reset-reconstruction",
        sessionId: createdSession.id
      } satisfies ReconstructionWorkerIncomingMessage);
      appendDebugLog({
        level: "info",
        area: "app",
        event: "capture.start.requested",
        message: "Início de captura solicitado.",
        data: {
          provider: engine,
          model: currentModel,
          sourceLanguage,
          targetLanguage,
          requiresDelayedRevision
        }
      });
      isCapturingRef.current = true;
      setStatus("conectando");

      if (engine === "soniox") {
        await startSoniox();
      } else if (engine === "speechmatics") {
        await startSpeechmatics();
      } else if (engine === "azure") {
        await startAzure();
      } else if (engine === "deepgram") {
        await startDeepgram();
      } else if (engine === "gladia") {
        await startGladia();
      } else {
        await startWhisper();
      }

      setStatus("capturando");
      appendLog("Captura iniciada.");
      appendDebugLog({
        level: "info",
        area: "app",
        event: "capture.started",
        message: "Captura iniciada com sucesso.",
        data: {
          provider: engine,
          model: currentModel
        }
      });
    } catch (error) {
      isCapturingRef.current = false;
      setStatus("erro");
      appendLog(`Falha ao iniciar: ${String(error)}`);
      appendDebugLog({
        level: "error",
        area: "app",
        event: "capture.start.failed",
        message: "Falha ao iniciar a captura.",
        data: {
          provider: engine,
          model: currentModel,
          error: String(error)
        }
      });
      speechmaticsSocketRef.current?.close();
      speechmaticsSocketRef.current = null;
      gladiaSocketRef.current?.close();
      gladiaSocketRef.current = null;
      await stopAudioGraph();
    }
  }

  async function handleStop() {
    isCapturingRef.current = false;
    appendDebugLog({
      level: "info",
      area: "app",
      event: "capture.stop.requested",
      message: "Parada de captura solicitada."
    });

    try {
      if (stopRemoteRef.current) {
        await stopRemoteRef.current();
      }
    } finally {
      finalizeReconstruction();
      stopRemoteRef.current = null;
      await stopAudioGraph();
      setStatus(isSourceReady ? "fonte_pronta" : "ocioso");
      appendLog("Captura parada.");
      appendDebugLog({
        level: "info",
        area: "app",
        event: "capture.stopped",
        message: "Captura encerrada.",
        data: {
          entries: entriesRef.current.length,
          hadLivePreview: Boolean(livePreviewRef.current)
        }
      });
    }
  }

  function openSettings() {
    setDraftSecrets(secrets);
    setIsSettingsOpen(true);
  }

  function saveSettings() {
    const nextSecrets = draftSecrets;
    setSecrets(nextSecrets);
    localStorage.setItem(storageKeySecrets, JSON.stringify(nextSecrets));
    setIsSettingsOpen(false);
    if (engine !== "whisper") {
      const hasRequiredSecrets = getRequiredSecrets(engine, nextSecrets);
      setIsEngineReady(hasRequiredSecrets);

      if (
        isSourceReady &&
        shouldUseDelayedRevision(engine, sourceLanguage, targetLanguage) &&
        hasRequiredSecrets
      ) {
        preloadReconstructor();
      }
    }
  }

  function exportCurrentJson() {
    if (!sessionRef.current) {
      return;
    }

    appendDebugLog({
      level: "info",
      area: "export",
      event: "export.json",
      message: "Exportação JSON da sessão atual.",
      data: {
        entries: sessionRef.current.entries.length,
        debugLogs: sessionRef.current.debugLogs.length
      }
    });
    downloadText(
      `aratalk-${sessionRef.current.id}.json`,
      JSON.stringify(sessionRef.current, null, 2),
      "application/json;charset=utf-8"
    );
  }

  function exportCurrentText() {
    if (!sessionRef.current) {
      return;
    }

    appendDebugLog({
      level: "info",
      area: "export",
      event: "export.text",
      message: "Exportação TXT da sessão atual.",
      data: {
        entries: sessionRef.current.entries.length
      }
    });
    downloadText(
      `aratalk-${sessionRef.current.id}.txt`,
      buildSessionText(sessionRef.current)
    );
  }

  function loadSession(session: SessionRecord) {
    sessionRef.current = session;
    setEntries(session.entries);
    setCollapsedTranscript(collapseTranscriptState(session.entries));
    setSourceLabel(session.sourceLabel);
    setSourceLanguage(session.sourceLanguage);
    setTargetLanguage(session.targetLanguage);
    setEngine(session.provider);
    setModelByEngine((current) => ({
      ...current,
      [session.provider]: session.model
    }));
    setIsHistoryOpen(false);
    clearPreview();
  }

  function removeSession(sessionId: string) {
    setSessions(deleteSession(sessionId));
    if (sessionRef.current?.id === sessionId) {
      sessionRef.current = null;
      resetEntries();
    }
  }

  useEffect(() => {
    const savedSecrets = localStorage.getItem(storageKeySecrets);
    if (savedSecrets) {
      try {
        const parsed = JSON.parse(savedSecrets) as ProviderSecrets;
        setSecrets(parsed);
        setDraftSecrets(parsed);
      } catch {
        // ignore malformed storage
      }
    }

    setSessions(loadSessions());
  }, []);

  useEffect(() => {
    if (engine === "whisper") {
      if (!isSourceReady) {
        setIsModelLoading(false);
        setIsEngineReady(false);
        setStatus("ocioso");
        return;
      }
      setIsEngineReady(false);
      setStatus("fonte_pronta");
      return;
    }

    setIsEngineReady(getRequiredSecrets(engine));
    setIsModelLoading(false);
  }, [engine, isSourceReady, secrets]);

  useEffect(() => {
    if (engine === "speechmatics" && (sourceLanguage === "auto" || sourceLanguage === "multi")) {
      setSourceLanguage(targetLanguage);
    }
  }, [engine, sourceLanguage, targetLanguage]);

  useEffect(() => {
    if (engine === "whisper" && isSourceReady) {
      void preloadWhisper(modelByEngine.whisper);
    }
  }, [isSourceReady, modelByEngine.whisper, engine]);

  useEffect(() => {
    if (
      engine !== "whisper" &&
      isSourceReady &&
      requiresDelayedRevision &&
      getRequiredSecrets(engine)
    ) {
      preloadReconstructor();
    }
  }, [engine, isSourceReady, requiresDelayedRevision, secrets]);

  useEffect(() => {
    if (!isModelLoading && !isReconstructorLoading) {
      return;
    }

    const timer = window.setInterval(() => {
      setLoaderTick(Date.now());
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [isModelLoading, isReconstructorLoading]);

  useEffect(() => {
    if (!livePreview && !isCapturingRef.current) {
      return;
    }

    const timer = window.setInterval(() => {
      setClockTick(performance.now());
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [livePreview, status]);

  useEffect(() => {
    return () => {
      clearWhisperLoadTimer();
      clearReconstructorLoadTimer();
      void handleStop();
      workerRef.current?.terminate();
      reconstructorWorkerRef.current?.terminate();
      void releaseSource();
    };
  }, []);

  return (
    <IonApp>
      <IonPage>
        <IonContent fullscreen className="app-shell">
          <main className="app-root">
            <header className="app-topbar">
              <div className="hero-title">
                <img
                  className="brand-mark"
                  src="assets/brand/aralearn-mark.png"
                  alt=""
                  aria-hidden="true"
                />
                <strong>AraTalk</strong>
              </div>

              <div className="top-actions">
                <IonButton
                  fill="clear"
                  className="round-button"
                  title="Chaves"
                  aria-label="Chaves"
                  onClick={openSettings}
                >
                  <IonIcon icon={settingsOutline} />
                </IonButton>
                <IonButton
                  fill="clear"
                  className="round-button"
                  title="Conversas"
                  aria-label="Conversas"
                  onClick={() => setIsHistoryOpen(true)}
                >
                  <IonIcon icon={albumsOutline} />
                </IonButton>
                <IonButton
                  fill="clear"
                  className="round-button"
                  title="Exportar TXT"
                  aria-label="Exportar TXT"
                  onClick={exportCurrentText}
                >
                  <IonIcon icon={downloadOutline} />
                </IonButton>
                <IonButton
                  fill="clear"
                  className="round-button"
                  title="Exportar JSON"
                  aria-label="Exportar JSON"
                  onClick={exportCurrentJson}
                >
                  <IonIcon icon={archiveOutline} />
                </IonButton>
              </div>
            </header>

            <section className="hero-panel">
              <div className="compact-row">
                <div className="compact-select engine-select" title="Motor">
                  <IonIcon icon={pulseOutline} />
                  <IonSelect
                    interface="popover"
                    interfaceOptions={providerSelectInterfaceOptions}
                    value={engine}
                    onIonChange={(event) => setEngine(event.detail.value as EngineId)}
                  >
                    {engineOptions.map((option) => (
                      <IonSelectOption key={option.id} value={option.id}>
                        {option.label}
                      </IonSelectOption>
                    ))}
                  </IonSelect>
                </div>

                <div className="compact-select model-select" title="Modelo">
                  <IonIcon icon={syncOutline} />
                  <IonSelect
                    interface="popover"
                    interfaceOptions={modelSelectInterfaceOptions}
                    value={currentModel}
                    onIonChange={(event) =>
                      setModelByEngine((current) => ({
                        ...current,
                        [engine]: event.detail.value as string
                      }))
                    }
                  >
                    {modelOptions[engine].map((option) => (
                      <IonSelectOption key={option.value} value={option.value}>
                        {option.label}
                      </IonSelectOption>
                    ))}
                  </IonSelect>
                </div>

                <div className="compact-select source-select" title="Idioma do áudio">
                  <IonIcon icon={micOutline} />
                  <IonSelect
                    interface="popover"
                    interfaceOptions={languageSelectInterfaceOptions}
                    value={sourceLanguage}
                    onIonChange={(event) => setSourceLanguage(event.detail.value as string)}
                    aria-label="Idioma de entrada"
                  >
                    {sourceLanguageOptions.map((option) => (
                      <IonSelectOption key={option.value} value={option.value}>
                        {option.label}
                      </IonSelectOption>
                    ))}
                  </IonSelect>
                </div>

                <div className="compact-select target-select" title="Idioma da tradução">
                  <IonIcon icon={languageOutline} />
                  <IonSelect
                    interface="popover"
                    interfaceOptions={languageSelectInterfaceOptions}
                    value={targetLanguage}
                    onIonChange={(event) => setTargetLanguage(event.detail.value as string)}
                    aria-label="Idioma de tradução"
                  >
                    {targetLanguageOptions.map((option) => (
                      <IonSelectOption key={option.value} value={option.value}>
                        {option.label}
                      </IonSelectOption>
                    ))}
                  </IonSelect>
                </div>
              </div>

              <div
                className={`status-bar ${showStatusText ? "with-copy" : "icon-only"} tone-${statusTone} state-${status}`}
                aria-label={statusAriaLabel}
                title={statusAriaLabel}
              >
                <span className="status-pulse" aria-hidden="true" />
                {showStatusText && (
                  <div className="status-copy">
                    <strong>{statusLabel}</strong>
                    <span>{preparationDetail}</span>
                    {showPreparationUi && (
                      <small>{progressCaption}</small>
                    )}
                  </div>
                )}
              </div>
              {showPreparationUi && (
                <div className="progress-shell" aria-live="polite">
                  <div className="progress-meta">
                    <span>{Math.max(8, Math.round(preparationProgress * 100))}%</span>
                    <span>{progressCaption}</span>
                  </div>
                  <IonProgressBar value={Math.min(1, Math.max(0.08, preparationProgress))} />
                </div>
              )}

              <div className="command-row">
                <IonButton
                  fill="clear"
                  className="command-button"
                  title="Escolher aba"
                  aria-label="Escolher aba"
                  onClick={() => void chooseSource()}
                >
                  <IonIcon icon={cloudUploadOutline} />
                </IonButton>
                <IonButton
                  fill="clear"
                  className={`command-button primary ${canStart ? "is-enabled" : "is-disabled"}`}
                  disabled={!canStart}
                  title="Iniciar"
                  aria-label="Iniciar"
                  onClick={() => void handleStart()}
                >
                  <IonIcon icon={playOutline} />
                </IonButton>
                <IonButton
                  fill="clear"
                  className="command-button"
                  disabled={!isCapturingRef.current}
                  title="Parar"
                  aria-label="Parar"
                  onClick={() => void handleStop()}
                >
                  <IonIcon icon={pauseOutline} />
                </IonButton>
              </div>
            </section>

            <section className="stream-panel" ref={streamPanelRef}>
              {shouldRenderBilingualHistory &&
                entries.map((entry) => {
                  const isReviewing = reviewEntryIds.has(entry.id);
                  return (
                    <TranscriptCard
                      key={entry.id}
                      state={isReviewing ? "reviewing" : "stable"}
                      sourceText={entry.sourceText}
                      translatedText={entry.translatedText}
                      metaLabel={formatRangeLabel(entry.startMs, entry.endMs)}
                    />
                  );
                })}

              {!shouldRenderBilingualHistory && collapsedTranscript.lines.length > 0 && (
                <div className="clean-stream" aria-label="Texto limpo">
                  {collapsedTranscript.lines.map((line, index) => (
                    <TranscriptCard
                      key={`${line}-${index}`}
                      state="stable"
                      sourceText={line}
                      metaLabel={formatRangeLabel(entries[index]?.startMs, entries[index]?.endMs)}
                    />
                  ))}
                </div>
              )}

              {!shouldRenderBilingualHistory &&
                collapsedTranscript.lines.length === 0 &&
                entries.map((entry) => (
                  <TranscriptCard
                    key={entry.id}
                    state="plain"
                    sourceText={entry.sourceText}
                    translatedText={entry.translatedText}
                    metaLabel={formatRangeLabel(entry.startMs, entry.endMs)}
                  />
                ))}
            </section>

            {livePreview && (
              <section className="live-footer" aria-label="Leitura ao vivo">
                <TranscriptCard
                  state="live"
                  liveMode={livePreview.mode}
                  sourceText={livePreview.sourceText}
                  translatedText={livePreview.translatedText}
                  metaLabel={formatRangeLabel(
                    livePreview.startMs,
                    Math.max(
                      livePreview.endMs,
                      captureStartedAtRef.current
                        ? clockTick - captureStartedAtRef.current
                        : livePreview.endMs
                    ),
                    true
                  )}
                />
              </section>
            )}
          </main>

          {isSettingsOpen && (
            <div className="overlay-shell" role="dialog" aria-modal="true">
              <div className="overlay-panel">
                <div className="overlay-head">
                  <span className="overlay-label">Chaves</span>
                  <IonButton
                    fill="clear"
                    className="round-button"
                    title="Fechar"
                    aria-label="Fechar"
                    onClick={() => setIsSettingsOpen(false)}
                  >
                    <IonIcon icon={closeOutline} />
                  </IonButton>
                </div>

                <div className="settings-grid">
                  {activeCredentialFields.map((field) => (
                    <label key={field.secretKey} className="field-block">
                      <span>{field.label}</span>
                      <IonInput
                        type={field.type ?? "text"}
                        value={field.value}
                        placeholder={field.placeholder}
                        onIonInput={(event) =>
                          setDraftSecrets((current) => ({
                            ...current,
                            [field.secretKey]: String(event.detail.value ?? "")
                          }))
                        }
                      />
                    </label>
                  ))}
                </div>

                <div className="overlay-actions">
                  <IonButton
                    fill="clear"
                    className="round-button save-button"
                    title="Salvar chaves"
                    aria-label="Salvar chaves"
                    onClick={saveSettings}
                  >
                    <IonIcon icon={checkmarkOutline} />
                  </IonButton>
                </div>
              </div>
            </div>
          )}

          {isHistoryOpen && (
            <div className="overlay-shell" role="dialog" aria-modal="true">
              <div className="overlay-panel history-panel">
                <div className="overlay-head">
                  <span className="overlay-label">Conversas</span>
                  <IonButton
                    fill="clear"
                    className="round-button"
                    title="Fechar"
                    aria-label="Fechar"
                    onClick={() => setIsHistoryOpen(false)}
                  >
                    <IonIcon icon={closeOutline} />
                  </IonButton>
                </div>

                <div className="history-list">
                  {sessions.length === 0 && <div className="empty-history">Sem conversas.</div>}
                  {sessions.map((session) => (
                    <article key={session.id} className="history-card">
                      <button
                        type="button"
                        className="history-main"
                        onClick={() => loadSession(session)}
                      >
                        <strong>{session.title}</strong>
                        <span>{engineOptions.find((option) => option.id === session.provider)?.label}</span>
                      </button>
                      <div className="history-actions">
                        <IonButton
                          fill="clear"
                          className="round-button"
                          onClick={() =>
                            downloadText(
                              `aratalk-${session.id}.txt`,
                              buildSessionText(session)
                            )
                          }
                        >
                          <IonIcon icon={downloadOutline} />
                        </IonButton>
                        <IonButton
                          fill="clear"
                          className="round-button"
                          onClick={() => removeSession(session.id)}
                        >
                          <IonIcon icon={closeOutline} />
                        </IonButton>
                      </div>
                    </article>
                  ))}
                </div>
              </div>
            </div>
          )}
        </IonContent>
      </IonPage>
    </IonApp>
  );
}

export default App;
