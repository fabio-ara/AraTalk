export type EngineId =
  | "soniox"
  | "speechmatics"
  | "azure"
  | "deepgram"
  | "gladia"
  | "whisper";

export type TranscriptEntry = {
  id: string;
  sourceText: string;
  translatedText: string;
  startMs: number;
  endMs: number;
  final: boolean;
  provider: EngineId;
  sourceLanguage?: string;
  targetLanguage?: string;
  revisions?: number;
  latencyMs?: number;
};

export type LivePreview = {
  id: string;
  sourceText: string;
  translatedText: string;
  provider: EngineId;
  updatedAt: number;
  startMs: number;
  endMs: number;
  revision: number;
  stability: number;
  sourceLanguage?: string;
  targetLanguage?: string;
  mode: "rascunho" | "revisando" | "estavel";
};

export type DebugLogEntry = {
  id: string;
  at: string;
  elapsedMs?: number;
  level: "debug" | "info" | "warn" | "error";
  area:
    | "app"
    | "source"
    | "audio"
    | "engine"
    | "provider"
    | "whisper"
    | "reconstruction"
    | "ui"
    | "export";
  event: string;
  message: string;
  data?: Record<string, unknown>;
};

export type SessionRecord = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  provider: EngineId;
  model: string;
  sourceLabel: string;
  sourceLanguage: string;
  targetLanguage: string;
  entries: TranscriptEntry[];
  debugLogs: DebugLogEntry[];
};

export type ProviderSecrets = {
  sonioxApiKey: string;
  speechmaticsApiKey: string;
  azureApiKey: string;
  azureRegion: string;
  deepgramApiKey: string;
  gladiaApiKey: string;
};

export type ReconstructionRequest = {
  sessionId: string;
  provider: EngineId;
  sourceLanguage: string;
  targetLanguage: string;
  sourceText: string;
  translatedText: string;
  startMs: number;
  endMs: number;
  isFinal: boolean;
  requestedAt: number;
};

export type ReconstructionLine = {
  sourceText: string;
  translatedText: string;
  startMs: number;
  endMs: number;
};

export type ReconstructionResponse = {
  activeLine: ReconstructionLine | null;
  committedLines: ReconstructionLine[];
  detectedSourceLanguage?: string;
  detectedTargetLanguage?: string;
  requestedAt: number;
};

export type ReconstructionWorkerIncomingMessage =
  | {
      type: "load-reconstructor";
      model: string;
    }
  | {
      type: "reset-reconstruction";
      sessionId: string;
    }
  | {
      type: "finalize-reconstruction";
      sessionId: string;
      provider: EngineId;
      sourceLanguage: string;
      targetLanguage: string;
    }
  | {
      type: "reconstruct-transcript";
      payload: ReconstructionRequest;
    };

export type ReconstructionWorkerOutgoingMessage =
  | {
      type: "reconstruction-status";
      state: "loading" | "ready";
      model: string;
      phase?: string;
      progress?: number;
      status?: "initiate" | "download" | "progress" | "done" | "ready";
      file?: string;
      loadedBytes?: number;
      totalBytes?: number;
    }
  | {
      type: "reconstruction-result";
      sessionId: string;
      provider: EngineId;
      response: ReconstructionResponse;
    }
  | {
      type: "reconstruction-error";
      sessionId?: string;
      message: string;
    };

export type WorkerIncomingMessage =
  | {
      type: "load-model";
      model: string;
    }
  | {
      type: "transcribe";
      id: string;
      index: number;
      startMs: number;
      endMs: number;
      model: string;
      language: string;
      audio: ArrayBuffer;
    };

export type WorkerOutgoingMessage =
  | {
      type: "worker-status";
      state: "loading" | "ready";
      model: string;
      phase?: string;
      progress?: number;
      status?: "initiate" | "download" | "progress" | "done" | "ready";
      file?: string;
      loadedBytes?: number;
      totalBytes?: number;
    }
  | {
      type: "transcription-started";
      id: string;
      index: number;
    }
  | {
      type: "transcription-result";
      id: string;
      index: number;
      text: string;
      startMs: number;
      endMs: number;
      warning?: string;
    }
  | {
      type: "worker-error";
      id?: string;
      message: string;
    };
