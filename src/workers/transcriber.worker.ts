import { env, pipeline } from "@huggingface/transformers";
import type {
  WorkerIncomingMessage,
  WorkerOutgoingMessage
} from "../types/transcription";

env.allowLocalModels = false;

let currentModel: string | null = null;
let transcriberPromise: Promise<any> | null = null;

async function loadModel(model: string) {
  if (!transcriberPromise || currentModel !== model) {
    currentModel = model;
    postMessage({
      type: "worker-status",
      state: "loading",
      model,
      phase: "Abrindo loader da transcrição",
      progress: 0.12
    } satisfies WorkerOutgoingMessage);

    transcriberPromise = pipeline("automatic-speech-recognition", model, {
      dtype: "q8",
      device: "wasm"
    });

    try {
      await transcriberPromise;
    } catch (error) {
      transcriberPromise = null;
      currentModel = null;
      throw error;
    }

    postMessage({
      type: "worker-status",
      state: "ready",
      model,
      phase: "Transcrição local pronta",
      progress: 1
    } satisfies WorkerOutgoingMessage);
  }

  return transcriberPromise;
}

self.onmessage = async (event: MessageEvent<WorkerIncomingMessage>) => {
  const message = event.data;

  if (message.type === "load-model") {
    try {
      await loadModel(message.model);
    } catch (error) {
      postMessage({
        type: "worker-error",
        message: `Falha ao carregar o modelo: ${String(error)}`
      } satisfies WorkerOutgoingMessage);
    }
    return;
  }

  if (message.type === "transcribe") {
    try {
      const transcriber = await loadModel(message.model);

      postMessage({
        type: "transcription-started",
        id: message.id,
        index: message.index
      } satisfies WorkerOutgoingMessage);

      const options: Record<string, unknown> = {
        chunk_length_s: 8,
        stride_length_s: 1
      };

      if (message.language !== "auto" && !message.model.endsWith(".en")) {
        options.language = message.language;
      }

      const output = (await transcriber(
        new Float32Array(message.audio),
        options
      )) as { text?: string } | Array<{ text?: string }>;

      const textSource = Array.isArray(output) ? output[0]?.text : output.text;
      const text = typeof textSource === "string" ? textSource.trim() : "";

      postMessage({
        type: "transcription-result",
        id: message.id,
        index: message.index,
        text,
        startMs: message.startMs,
        endMs: message.endMs,
        warning: text ? undefined : "Bloco sem texto reconhecido."
      } satisfies WorkerOutgoingMessage);
    } catch (error) {
      postMessage({
        type: "worker-error",
        id: message.id,
        message: `Falha na transcrição: ${String(error)}`
      } satisfies WorkerOutgoingMessage);
    }
  }
};
