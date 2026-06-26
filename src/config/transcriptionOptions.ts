import type { EngineId, ProviderSecrets } from "../types/transcription";

export type EngineOption = {
  id: EngineId;
  label: string;
};

export type ModelOption = {
  value: string;
  label: string;
};

export type LanguageOption = {
  value: string;
  label: string;
  locale: string;
};

export type ActiveCredentialField = {
  label: string;
  value: string;
  placeholder?: string;
  secretKey: keyof ProviderSecrets;
  type?: "text" | "password";
};

export const engineOptions: EngineOption[] = [
  { id: "azure", label: "Azure" },
  { id: "deepgram", label: "Deepgram" },
  { id: "gladia", label: "Gladia" },
  { id: "soniox", label: "Soniox" },
  { id: "speechmatics", label: "Speechmatics" },
  { id: "whisper", label: "Whisper" }
];

export const modelOptions: Record<EngineId, ModelOption[]> = {
  soniox: [
    { value: "stt-rt-v5", label: "v5" },
    { value: "stt-rt-preview", label: "Preview" }
  ],
  speechmatics: [
    { value: "enhanced", label: "Enhanced" },
    { value: "standard", label: "Standard" }
  ],
  azure: [{ value: "azure-speech", label: "Speech" }],
  deepgram: [
    { value: "nova-3", label: "Nova-3" },
    { value: "flux-general-multi", label: "Flux Multi" }
  ],
  gladia: [{ value: "solaria-1", label: "Solaria-1" }],
  whisper: [
    { value: "Xenova/whisper-tiny", label: "Tiny" },
    { value: "Xenova/whisper-base", label: "Base" },
    { value: "Xenova/whisper-small", label: "Small" }
  ]
};

export const languageOptions: LanguageOption[] = [
  { value: "auto", label: "Detecção automática", locale: "auto" },
  { value: "multi", label: "Multilíngue", locale: "multi" },
  { value: "en", label: "English", locale: "en-US" },
  { value: "pt", label: "Português", locale: "pt-BR" },
  { value: "es", label: "Español", locale: "es-ES" },
  { value: "fr", label: "Français", locale: "fr-FR" },
  { value: "de", label: "Deutsch", locale: "de-DE" },
  { value: "it", label: "Italiano", locale: "it-IT" },
  { value: "ja", label: "日本語", locale: "ja-JP" },
  { value: "zh", label: "中文", locale: "zh-CN" },
  { value: "ko", label: "한국어", locale: "ko-KR" },
  { value: "ru", label: "Русский", locale: "ru-RU" },
  { value: "ar", label: "العربية", locale: "ar-SA" },
  { value: "hi", label: "हिन्दी", locale: "hi-IN" },
  { value: "nl", label: "Nederlands", locale: "nl-NL" }
];

export const targetLanguageOptions = languageOptions.filter(
  (option) => option.value !== "auto" && option.value !== "multi"
);

export function getActiveCredentialFields(
  engine: EngineId,
  secrets: ProviderSecrets
): ActiveCredentialField[] {
  if (engine === "soniox") {
    return [
      {
        label: "Chave API",
        value: secrets.sonioxApiKey,
        secretKey: "sonioxApiKey",
        type: "password"
      }
    ];
  }

  if (engine === "speechmatics") {
    return [
      {
        label: "Chave API",
        value: secrets.speechmaticsApiKey,
        secretKey: "speechmaticsApiKey",
        type: "password"
      }
    ];
  }

  if (engine === "azure") {
    return [
      {
        label: "Chave API",
        value: secrets.azureApiKey,
        secretKey: "azureApiKey",
        type: "password"
      },
      {
        label: "Região",
        value: secrets.azureRegion,
        secretKey: "azureRegion",
        placeholder: "ex.: brazilsouth",
        type: "text"
      }
    ];
  }

  if (engine === "deepgram") {
    return [
      {
        label: "Chave API",
        value: secrets.deepgramApiKey,
        secretKey: "deepgramApiKey",
        type: "password"
      }
    ];
  }

  if (engine === "gladia") {
    return [
      {
        label: "Chave API",
        value: secrets.gladiaApiKey,
        secretKey: "gladiaApiKey",
        type: "password"
      }
    ];
  }

  return [];
}
