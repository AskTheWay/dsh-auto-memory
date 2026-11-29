// Maintenance questions reconstructed from repository history. Source markers
// are excerpts from the indicated files, replayed as fresh DSH session events.
export const current = '2026-11-24T00:00:00+08:00'

export const series = [
  {
    topic: 'index-budget',
    earlier: {
      description: '插件默认注入索引预算，default memory index injection budget',
      body: '该版插件默认注入索引预算是 4 KiB（4096 字节）。',
      revision: '1e206b2^:src/index.ts',
      marker: 'maxBytes: z.number().default(4096)',
      from: '2026-11-18T04:18:25+08:00',
    },
    later: {
      description: '无配置时记忆段的字节上限，memory context size limit',
      body: '该版插件默认注入索引预算是 16 KiB（16384 字节）。',
      revision: '1e206b2:src/index.ts',
      marker: 'maxBytes: z.number().default(16_384)',
      from: '2026-11-20T03:34:55+08:00',
    },
  },
  {
    topic: 'web-install',
    earlier: {
      description: 'README 默认 Web 安装命令，default Web profile install command',
      body: '旧版 README 的 Web 插件安装命令使用 --profile demo。',
      revision: '2eadef0:README.md',
      marker: 'dsh plugin --profile demo add dsh-auto-memory',
      from: '2026-10-28T01:26:56+08:00',
    },
    later: {
      description: '给新用户的图形端安装说明，setup for a fresh DSH profile',
      body: '更新后的 README 给新用户的安装命令使用 --profile web。',
      revision: 'f0492ed:README.md',
      marker: 'dsh plugin --profile web add dsh-auto-memory',
      from: '2026-11-04T03:05:17+08:00',
    },
  },
  {
    topic: 'session-injection',
    earlier: {
      description: '当前会话写入记忆后如何读取索引，session injection after a write',
      body: '快照机制落地前，组装注入段时直接读取索引。',
      revision: '383b9ba^:src/prompt.ts',
      marker: "store.readIndexSync('project', cwd)",
      from: '2026-11-15T04:04:55+08:00',
    },
    later: {
      description: '首条消息后冻结的快照与下次会话，frozen memory snapshot',
      body: '首条用户消息后的注入快照冻结。写入即时可从工具读取，注入在下会话生效。',
      revision: '383b9ba:docs/injection-design.md',
      marker: '记忆立即经工具(`memory_read`/`memory_search`)可读,注入到下会话生效。',
      from: '2026-11-17T22:09:36+08:00',
    },
  },
]

export const notes = [
  {
    name: 'legacy-budget-replay',
    description: '回滚测试预算，legacy 4 KiB evaluation preset',
    body: '旧脚本使用 legacy-4k 评测档复现早期 4 KiB 压力。',
    revision: 'evals/archive/README.md',
    marker: '`--budget legacy-4k`',
  },
  {
    name: 'import-rollback',
    description: '回滚 Claude Code 导入，修改过的条目用内容指纹保护',
    body: '已编辑的 Claude Code 导入记忆指纹不匹配时，撤销导入会保留该条目。',
    revision: 'c8a5f69:README.md',
    marker: 'memory was edited after import, the content fingerprint no longer matches;',
  },
  {
    name: 'version-restore',
    description: '回滚记忆版本的风险，撤销后保留谱系冲突提示',
    body: '撤销后可能留下单向链接，版本历史会报告断链或冲突。',
    revision: 'docs/CONTRACT.md',
    marker: '报告缺失、撤销后残留的单向链接、冲突与循环',
  },
  {
    name: 'runtime-overrides',
    description: '配置覆盖与 settings.json 原子写入，runtime settings persistence',
    body: '面板设置覆盖保存在记忆库的 settings.json。',
    revision: 'fcc77d5:CHANGELOG.md',
    marker: "Overrides persist in the memory root's `settings.json`",
  },
]

export const tasks = [
  { id: 'budget-current', query: '当前插件默认注入索引预算', expected: 'index-budget-current', at: current },
  { id: 'budget-old', query: 'What was the default memory index injection budget on Nov 19?', expected: 'index-budget-previous', at: '2026-11-19T12:00:00+08:00' },
  { id: 'budget-cutover', query: '默认注入索引预算在 1.11.0 切换时采用哪个值', expected: 'index-budget-current', at: series[0].later.from },
  { id: 'profile-current', query: '现在 README 默认 Web 安装命令用哪个 profile', expected: 'web-install-current', at: current },
  { id: 'profile-old', query: 'What was the README default Web profile install command on Nov 2?', expected: 'web-install-previous', at: '2026-11-02T12:00:00+08:00' },
  { id: 'snapshot-current', query: '当前会话写入记忆后，注入索引现在会更新吗', expected: 'session-injection-current', at: current },
  { id: 'snapshot-old', query: 'How did session injection after a write work before the snapshot change on Nov 17?', expected: 'session-injection-previous', at: '2026-11-16T12:00:00+08:00' },
  { id: 'rollback-eval', query: '回滚跑一遍早期 4 KiB 压力评测，用哪个档位', expected: 'legacy-budget-replay' },
  { id: 'rollback-import', query: '回滚 Claude Code 导入时，手工修改的记忆会被删吗', expected: 'import-rollback' },
  { id: 'rollback-version', query: '撤销记忆版本后，历史谱系的单向链接怎样提示', expected: 'version-restore' },
  { id: 'unconfirmed-time', query: '10 月 20 日 settings.json 是否已用于配置覆盖', at: '2026-10-20T12:00:00+08:00', refusal: 'A required effective time has not been confirmed' },
  { id: 'no-evidence', query: 'spectrometer cryogenic wavelength xenon' },
]
