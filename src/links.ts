/**
 * [[name]] 链接展开(纯函数,供工具层调用与 L0 评测测试)。
 * 一层展开、不递归;上限 LINK_LIMIT 条;自链排除;坏链接安全跳过。
 */

import type { MemoryRecord } from './types.ts'
import { recallState, type RecallState } from './recall.ts'

type LinkTarget = Pick<MemoryRecord, 'name' | 'description' | 'status' | 'disabled' | 'validUntil' | 'supersededBy'>

/** 单次 read 最多展开的链接数。 */
export const LINK_LIMIT = 3

/** 链接摘要(附在读取结果尾部)。 */
export interface LinkedSummary extends RecallState {
  name: string
  description: string
}

/** Extract ordered wikilinks from prose, not inline code or top-level fences. */
export function proseLinkNames(body: string): string[] {
  const names: string[] = []
  const collect = (text: string) => {
    for (const match of text.matchAll(/\[\[([a-z0-9]+(?:-[a-z0-9]+)*)\]\]/g)) names.push(match[1]!)
  }
  const paragraph: string[] = []
  function flushProse() {
    if (!paragraph.length) return
    const text = paragraph.join('\n')
    paragraph.length = 0
    const runs = [...text.matchAll(/`+/g)]
    // Index the nearest closer by delimiter length in one pass.
    const nextByLength = new Map<number, number>()
    const closers: Array<number | undefined> = []
    for (let i = runs.length - 1; i >= 0; i--) {
      const run = runs[i]!
      let slashes = 0
      for (let j = run.index - 1; text[j] === '\\'; j--) slashes++
      closers[i] = nextByLength.get(run[0].length - slashes % 2)
      // Backslashes inside a code span do not escape its closing delimiter.
      nextByLength.set(run[0].length, i)
    }
    let start = 0
    for (let i = 0; i < runs.length; i++) {
      const next = closers[i]
      if (next === undefined) continue
      collect(text.slice(start, runs[i]!.index))
      const close = runs[next]!
      start = close.index + close[0].length
      i = next
    }
    collect(text.slice(start))
  }

  let fence: string | undefined
  for (const line of body.split(/\r\n?|\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence !== undefined) {
      if (marker && marker[1]![0] === fence[0] && marker[1]!.length >= fence.length && /^[ \t]*$/.test(marker[2]!)) {
        fence = undefined
      }
    } else if (marker && (marker[1]![0] === '~' || !marker[2]!.includes('`'))) {
      flushProse()
      fence = marker[1]!
    } else if (/^[ \t]*$/.test(line)) {
      flushProse()
    } else {
      paragraph.push(line)
    }
  }
  flushProse()
  return names
}

/**
 * 从 body 中解析 [[kebab-name]] 链接并经 lookup 解析目标。
 * @param body - 被读记忆的正文
 * @param selfName - 自身 name(自链排除)
 * @param lookup - 按名查目标记忆(异步);不存在/畸形返回 null
 * @returns 命中的链接摘要(≤LINK_LIMIT)与是否发生了截断
 */
export async function expandLinks(
  body: string,
  selfName: string,
  lookup: (name: string) => Promise<LinkTarget | null> | LinkTarget | null,
  now = Date.now(),
): Promise<{ linked: LinkedSummary[]; truncated: boolean }> {
  const unique = [...new Set(proseLinkNames(body))].filter(name => name !== selfName)
  const linked: LinkedSummary[] = []
  for (const name of unique) {
    if (linked.length >= LINK_LIMIT) break
    const target = await lookup(name)
    if (target !== null) linked.push({ name: target.name, description: target.description, ...recallState(target, now) })
  }
  return { linked, truncated: unique.length > linked.length }
}
