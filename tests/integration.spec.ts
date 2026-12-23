/**
 * 集成测试:在真实 Cordis 栈(真 SystemPrompt + 真 ToolRuntime 服务)上挂载插件,
 * 断言工具注册与系统提示词段注入。配置走完整对象(loader 的 schemastery 校验
 * 不在此路径,由 Config schema 的默认值与 profile 层保证)。
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import { Session, SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as autoMemory from '../src/index.ts'
import { MemoryStore } from '../src/store.ts'

describe('dsh-auto-memory 插件挂载', () => {
  let root: string
  let ctx: Context

  beforeEach(async () => {
    root = await fsp.mkdtemp(join(tmpdir(), 'dsh-auto-memory-it-'))
    ctx = new Context()
  })

  afterEach(async () => {
    // teardown 铁律:即使断言失败也要 dispose
    await ctx.fiber.dispose()
    await fsp.rm(root, { recursive: true, force: true })
  })

  it('挂载成功:注册全部六个 memory_* 工具,不抛错', async () => {
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime, {})
    await ctx.plugin(autoMemory, { maxBytes: 4096, memoryDir: root, enableUserScope: true, autoSummarize: false, autoSummarizeMaxMemories: 5, autoSummarizeMaxTokens: 2048, minImportance: 4, staleAfterDays: 0 })

    const names = ctx.tools.schemas().map(schema => schema.name)
    for (const tool of ['memory_write', 'memory_read', 'memory_list', 'memory_delete', 'memory_prune', 'memory_delete_all']) {
      expect(names, `registered tools: ${names.join(', ')}`).toContain(tool)
    }
  })

  it('系统提示词:唯一 memory 段注册、无记忆时段为空、渲染不抛错', async () => {
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime, {})
    // 0.2.2 宿主行为:assemble 时 systemPrompt.tools 描述段经 selectExecutor 解析,
    // 组合内必须先有 executor(真实宿主由 agent 运行时提供;测试给最小实现:
    // describe 返回空工具描述,无记忆插件场景够用)
    ctx.tools.setExecutor({
      describe: () => ({ schemas: [], knownNames: [] }),
    } as never)
    await ctx.plugin(autoMemory, { maxBytes: 4096, memoryDir: root, enableUserScope: true, autoSummarize: false, autoSummarizeMaxMemories: 5, autoSummarizeMaxTokens: 2048, minImportance: 4, staleAfterDays: 0 })

    const assembly = await ctx.systemPrompt.assemble()
    // 裸组装无 agent:动态段求值为空串(渲染时被丢弃)——无记忆不占系统提示词
    const sections = assembly.sections.filter(section => section.name.startsWith('memory:'))
    expect(sections).toHaveLength(1)
    expect(sections[0]?.name).toBe('memory:index')
    expect(sections[0]?.text).toBe('')
    // 插值渲染安全
    expect(() => renderPrompt(assembly)).not.toThrow()
  })

  it.each([2000, 4500])('memory_write 拒绝超过配置上限 %s 的覆盖并保留先前正文', async limit => {
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime, {})
    await ctx.plugin(autoMemory, autoMemory.Config({ memoryDir: root, maxBodyChars: limit } as autoMemory.Config))
    const tool = ctx.tools.get('memory_write')!
    const cwd = join(root, 'workspace')
    const id = 'length-limit' as SessionId
    const session = Session.create(id, [], { id, cwd, version: SESSION_FORMAT_VERSION, createdAt: 1, isSeeded: false })
    const exec = { agent: { session } } as Parameters<typeof tool.execute>[1]
    const payload = { name: 'length-limit', type: 'project', description: 'Preserves the tail', body: 'x'.repeat(limit - 4) + 'TAIL' }
    await expect(tool.execute(payload, exec)).resolves.toMatchObject({ operation: 'created' })
    await expect(tool.execute({ ...payload, body: payload.body + '🙂' }, exec)).rejects.toThrow(new RegExp(`${limit + 2}.*${limit}`))
    expect(await new MemoryStore(root).read(payload.name, 'project', cwd)).toMatchObject({ body: payload.body })
  })

  it('卸载(HMR 安全):dispose 后工具从注册表消失', async () => {
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime, {})
    const fiber = await ctx.plugin(autoMemory, { maxBytes: 4096, memoryDir: root, enableUserScope: true, autoSummarize: false, autoSummarizeMaxMemories: 5, autoSummarizeMaxTokens: 2048, minImportance: 4, staleAfterDays: 0 })
    expect(ctx.tools.schemas().map(s => s.name)).toContain('memory_write')
    await fiber.dispose()
    expect(ctx.tools.schemas().map(s => s.name)).not.toContain('memory_write')
  })

  it('插件模块无 default export(Loader 折叠会丢 inject)', () => {
    expect('default' in autoMemory).toBe(false)
    expect(autoMemory.inject).toEqual(['tools', 'systemPrompt'])
    expect(typeof autoMemory.apply).toBe('function')
  })
})
