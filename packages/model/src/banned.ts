/**
 * Exports of `ai` that call a model. Only `@poe2/model` may use them, so every
 * call is recorded and bound to the one set of settings. A name that is not
 * here may still be imported (types, `tool`, `wrapLanguageModel`).
 */
export const BANNED_AI_EXPORTS: readonly string[] = [
  'Experimental_Agent',
  'ToolLoopAgent',
  'createAgentUIStream',
  'createAgentUIStreamResponse',
  'embed',
  'embedMany',
  'experimental_decide',
  'experimental_evaluate',
  'experimental_extract',
  'experimental_generateSpeech',
  'experimental_generateVideo',
  'experimental_startBatch',
  'experimental_startVideo',
  'experimental_streamLanguageModelCall',
  'experimental_streamSpeech',
  'experimental_streamTextLowMemory',
  'experimental_streamTranscribe',
  'experimental_streamTranslate',
  'experimental_transcribe',
  'generateImage',
  'generateObject',
  'generateSpeech',
  'generateText',
  'pipeAgentUIStreamToResponse',
  'rerank',
  'streamObject',
  'streamSpeechTranslation',
  'streamText',
  'streamTranscription',
  'transcribe',
]

/** Modules that talk to a model provider; nothing but `@poe2/model` imports them. */
export const BANNED_MODEL_MODULES: readonly string[] = [
  '@openrouter/ai-sdk-provider',
]
