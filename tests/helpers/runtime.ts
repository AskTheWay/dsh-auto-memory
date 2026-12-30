import type { Context } from '@deepseek-ai/cordis'
import SessionData from '@deepseek-ai/dsh-session-data-persisted'
import Projections from '@deepseek-ai/dsh-session-projection'
import Sessions from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as nativeRegistry from '@deepseek-ai/dsh-tool-registry-native'
import Tools from '@deepseek-ai/dsh-tools'

/** Mount the DSH 0.4 service chain the memory tools and prompt section depend on. */
export async function mountRuntime(ctx: Context): Promise<void> {
  for (const plugin of [SessionData, Sessions, Projections, SystemPrompt, Tools, nativeRegistry]) {
    await ctx.plugin(plugin, {})
  }
}
