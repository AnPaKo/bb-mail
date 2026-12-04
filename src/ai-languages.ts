export interface AiLanguageOption {
  code: string;
  name: string;
  label: string;
}

export const DEFAULT_AI_LANGUAGE = "en";

export const AI_LANGUAGE_OPTIONS: readonly AiLanguageOption[] = [
  { code: "en", name: "English", label: "English" },
  { code: "ru", name: "Russian", label: "Russian (Русский)" },
  { code: "es", name: "Spanish", label: "Spanish (Español)" },
  { code: "zh", name: "Simplified Chinese", label: "Chinese — Simplified (简体中文)" },
  { code: "zh-TW", name: "Traditional Chinese", label: "Chinese — Traditional (繁體中文)" },
  { code: "hi", name: "Hindi", label: "Hindi (हिन्दी)" },
  { code: "ar", name: "Arabic", label: "Arabic (العربية)" },
  { code: "pt", name: "Portuguese", label: "Portuguese (Português)" },
  { code: "fr", name: "French", label: "French (Français)" },
  { code: "de", name: "German", label: "German (Deutsch)" },
  { code: "ja", name: "Japanese", label: "Japanese (日本語)" },
  { code: "ko", name: "Korean", label: "Korean (한국어)" },
  { code: "it", name: "Italian", label: "Italian (Italiano)" },
  { code: "tr", name: "Turkish", label: "Turkish (Türkçe)" },
  { code: "pl", name: "Polish", label: "Polish (Polski)" },
  { code: "uk", name: "Ukrainian", label: "Ukrainian (Українська)" },
  { code: "nl", name: "Dutch", label: "Dutch (Nederlands)" },
  { code: "vi", name: "Vietnamese", label: "Vietnamese (Tiếng Việt)" },
  { code: "id", name: "Indonesian", label: "Indonesian (Bahasa Indonesia)" },
  { code: "th", name: "Thai", label: "Thai (ไทย)" },
  { code: "sv", name: "Swedish", label: "Swedish (Svenska)" },
  { code: "cs", name: "Czech", label: "Czech (Čeština)" },
  { code: "he", name: "Hebrew", label: "Hebrew (עברית)" },
  { code: "auto", name: "Auto", label: "Auto (match email language)" },
] as const;

const BY_CODE = new Map<string, AiLanguageOption>(
  AI_LANGUAGE_OPTIONS.map((opt) => [opt.code.toLowerCase(), opt]),
);

export const normalizeAiLanguage = (raw: string | null | undefined): string => {
  const key = (raw ?? "").trim().toLowerCase();
  return BY_CODE.get(key)?.code ?? DEFAULT_AI_LANGUAGE;
};

export const getAiLanguageOption = (
  raw: string | null | undefined,
): AiLanguageOption => {
  const code = normalizeAiLanguage(raw);
  return BY_CODE.get(code.toLowerCase()) ?? AI_LANGUAGE_OPTIONS[0]!;
};
