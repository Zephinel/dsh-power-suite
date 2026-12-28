/**
 * DSH message-source contract for the implicit continuation prompt.
 *
 * The interrupted-sessions Host feature admits its Continue request as a
 * user-role message with `kind: 'power-suite-continue'`. DSH's
 * `@deepseek-ai/dsh-llm/types` `MessageSourceMap` is merge-extensible, so the
 * producer declares its own kind here. The declaration is type-only; the built
 * bundle imports no DSH LLM runtime.
 */
import type { ContextFormed } from '@deepseek-ai/dsh-llm/types'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'power-suite-continue': {
      kind: 'power-suite-continue'
    } & ContextFormed
  }
}
