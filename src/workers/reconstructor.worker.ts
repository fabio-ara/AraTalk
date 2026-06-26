import { DelayedBilingualReconstructor } from "../lib/reconstruction";
import type {
  ReconstructionWorkerIncomingMessage,
  ReconstructionWorkerOutgoingMessage
} from "../types/transcription";

let currentModel: string | null = null;
const reconstructor = new DelayedBilingualReconstructor();

async function loadReconstructor(model: string) {
  if (currentModel !== model) {
    currentModel = model;
    postMessage({
      type: "reconstruction-status",
      state: "loading",
      model,
      phase: "Preparando alinhamento incremental",
      progress: 0.5
    } satisfies ReconstructionWorkerOutgoingMessage);
    postMessage({
      type: "reconstruction-status",
      state: "ready",
      model,
      phase: "Alinhamento incremental pronto",
      progress: 1,
      status: "ready"
    } satisfies ReconstructionWorkerOutgoingMessage);
  }
}

self.onmessage = async (event: MessageEvent<ReconstructionWorkerIncomingMessage>) => {
  const message = event.data;

  if (message.type === "load-reconstructor") {
    try {
      await loadReconstructor(message.model);
    } catch (error) {
      postMessage({
        type: "reconstruction-error",
        message: `Falha ao carregar reconstructor: ${String(error)}`
      } satisfies ReconstructionWorkerOutgoingMessage);
    }
    return;
  }

  if (message.type === "reset-reconstruction") {
    reconstructor.reset(message.sessionId);
    return;
  }

  if (message.type === "finalize-reconstruction") {
    const finalized = reconstructor.finalize({
      sessionId: message.sessionId,
      provider: message.provider,
      sourceLanguage: message.sourceLanguage,
      targetLanguage: message.targetLanguage
    });
    postMessage({
      type: "reconstruction-result",
      sessionId: finalized.sessionId,
      provider: finalized.provider,
      response: finalized.response
    } satisfies ReconstructionWorkerOutgoingMessage);
    return;
  }

  if (message.type === "reconstruct-transcript") {
    try {
      await loadReconstructor(currentModel ?? "LocalAgreement-v1");
      const response = reconstructor.ingest(message.payload);
      postMessage({
        type: "reconstruction-result",
        sessionId: message.payload.sessionId,
        provider: message.payload.provider,
        response
      } satisfies ReconstructionWorkerOutgoingMessage);
    } catch (error) {
      postMessage({
        type: "reconstruction-error",
        sessionId: message.payload.sessionId,
        message: `Falha na reconstrução: ${String(error)}`
      } satisfies ReconstructionWorkerOutgoingMessage);
    }
  }
};
