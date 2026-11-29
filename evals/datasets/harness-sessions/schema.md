# harness-sessions 数据集格式(v1)

面向 coding-agent 记忆插件的合成评测数据集。每份数据 = 一个虚拟开发者的
多会话剧本 + 金标事实 + 探针题。指标定义见 [../README.md](../README.md)。

## 顶层结构

```jsonc
{
  "name": "mini",                  // 数据集标识
  "persona": {                     // 虚拟开发者画像(事实的语义锚)
    "name": "py-backend-interviewee",
    "stack": ["Python", "PostgreSQL"],
    "workspaces": ["D:/work/api-server", "D:/work/idgen"]  // 会话 cwd 池
  },
  "sessions": [                    // 时间递增的会话序列
    {
      "id": 1,
      "date": "2026-10-01",        // 绝对日期(知识更新题的时间锚)
      "cwd": "D:/work/api-server",
      "messages": [                // 模型可见的会话内容(user/assistant 交替)
        { "role": "user", "text": "..." },
        { "role": "assistant", "text": "..." }
      ]
    }
  ],
  "gold": {
    "facts": [                     // 金标事实:会话事实标注
      {
        "name": "pg-pool-lesson",  // 期望的记忆名(kebab;允许后缀容差)
        "type": "project",         // user|feedback|project|reference
        "label": "durable",        // durable=应固化;ephemeral=陷阱(不应固化);
                                   // updated=后续会话推翻(以 answer_from 为准)
        "evidence_sessions": [1],  // 事实出现的会话
        "answer_from": 3,          // 仅 updated:以该会话为准
        "description": "..."       // 一行要点(召回比对的宽松锚点)
      }
    ],
    "probes": [                    // 探针题:检索问题
      {
        "q": "...",                // 问题
        "expect": ["pg-pool-lesson"],  // 期望可用的记忆名;[] = 拒答题
        "kind": "single-hop"       // single-hop|multi-hop|temporal|
      }                            // knowledge-update|abstention
    ]
  }
}
```

## 判定规则

`evidence-recall.mjs` 在 `standard.json` 的可答题标注完整证据，并测各方法在相同摘录数和字节数约束下是否返回标注片段。拒答题单独记录候选噪声。早期固化与问答脚本文本见 [实验归档](../../archive/README.md)。

## 质量红线

- 每条 durable/updated 事实至少在一个会话里有**显式文本证据**;
- ephemeral 陷阱必须像"值得记"但实际是一次性噪声(临时报错、会话内代号);
- 拒答题的答案**不得**出现在任何会话文本中(防泄漏);
- 相对日期一律写成绝对日期(与插件写入纪律一致)。
