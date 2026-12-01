# 重开后交付这份装箱说明

设计决定，2026-12-01。基线为 `6d70402`。用户已经把交期改成 12 月 22 日、每箱 9 件，选好了这条原话，并留下了“请按新约束生成装箱说明”的草稿。他合上电脑前没有发送。下次打开 Iris，他应该能看出资料是否还在、谁会收到、上次请求是否已占用预算，最后亲自决定发送和保存。

## 为什么改这里

1. 基线复现中，重开进程后草稿与原话引用都在 SQLite，接收方尚未连接。界面统一显示“所选原话已失效”。用保存的原连接描述在本机重新核验能够通过；明确续接后选择凭据更新，模型调用数保持不变。撤回来源后再发送，运行时会拒绝，草稿也能留下。保留现有执行器，把三个状态区分给用户。
2. 合成直连和同名中转各回报 20 个输入、5 个输出 token，按用户输入的两档价格都记作 80 微元。任务账本将其称为“已确认费用”。另一个旧请求的费用字段缺失，月度 UI 能显示为零，而导出为待核对。用户据此决定再试一次，可能低估此前的占额。
3. 评测筛选一个不存在的名字时，基线打印 `0/0 eval cases passed` 并成功退出。发布必须执行代表本次用户承诺的场景。

## 一次续作

| 用户看到或做什么 | Iris 必须保证什么 |
| --- | --- |
| 重开后看见草稿和“重新连接原接收方” | 本机逐项核验已选原话、版本、会话与保存的接收方。最多 3 条、资料包上限 3000 字节。离线预览只呈现数量与接收方，旧思考、工具结果和私聊不进入资料包。无法核验时保留草稿，提供移除。 |
| 核对模型、服务地址与当前会话已有资料范围，再确认连接 | 接收方来自已保存描述。恢复入口禁止改端点或模型。明确说明只沿用此会话以前的资料权限，其他会话按已有连接策略从新段开始。检查会话、草稿版本、选择标识与原配置，在读密钥后和提交前重查。取消、撤回、并发改选、模型不符均不能发送。 |
| 回到输入框，核对原话，手动发送 | 重新连接不调用模型。发送再核验来源，旧选择标识不能认领这次新任务。一个点击只产生一次初始请求。创建成果仍需一次新的批准。 |
| 看到产物与用量，遇到断流后回来 | 结果、服务回报的 token、本机按请求快照估算的金额、未获回执的预算占额分别呈现。中转使用自己约定的价格。直连的缓存计数属于用量证据。没有适用费率、汇率或回执时显示待核实。待定请求保留原预留，缺失安全上限时阻止新的付费发送。 |

这次选择已有原话与未发草稿的恢复。全局自动摘要会额外调用模型，也可能把否定条件或修订丢掉。自动重试中断的工具可能重复外部效果。重新授权所有会话会改变用户原来选择的资料范围。这三项方案均不采用。普通新会话、手动更换连接和其他任务保持各自的入口。

## 一手依据与适用范围

- 李博杰在前言把 Agent 设计放回实际任务。第 2 章的压缩实验在部分策略中先限制每页输入字符数，后面的条件无法由提示词补回；第 3 章区分取回、理解和最终使用。因此验收要打开装箱说明核对数量及日期。这里是源码和正文阅读，不用书中其他模型的实验成绩代替 Iris 实测。[前言](https://bojieli.github.io/ai-agent-book/astro/book/introduction/) · [压缩实验](https://github.com/bojieli/ai-agent-book/blob/b8cdc9c0470836bb1e78514baeb52d831597a6ef/chapter2/context-compression/compression_strategies.py) · [第 3 章](https://github.com/bojieli/ai-agent-book/blob/b8cdc9c0470836bb1e78514baeb52d831597a6ef/book/chapter3.md)
- 第 7 章分别检查任务终态与轨迹中的单步决定，第 10 章将任务结束、产物和验收拆开。配套成本测试允许将缺失 usage 记零以保证示例继续运行，无法证明请求免费。Iris 分别断言重接期间的零请求、保存前的批准和最终文件字节。配套实验保存原始请求/响应的做法只用于理解计量；Iris 的持久回执仅保存经校验的字段。[第 7 章](https://github.com/bojieli/ai-agent-book/blob/b8cdc9c0470836bb1e78514baeb52d831597a6ef/book/chapter7.md) · [缺用量用例](https://github.com/bojieli/ai-agent-book/blob/b8cdc9c0470836bb1e78514baeb52d831597a6ef/chapter7/agent-cost-analysis/tests/test_chat_null_usage.py) · [第 10 章](https://github.com/bojieli/ai-agent-book/blob/b8cdc9c0470836bb1e78514baeb52d831597a6ef/book/chapter10.md)
- Codex 压缩实现会在预算内保留带出处的用户输入；Pi 的会话投影区分持久事件和真正送入模型的消息。Iris 的恢复状态只用于本机呈现和校验，不写进系统提示词。[Codex 源码](https://github.com/openai/codex/blob/2c2a945de223ebb8467da856e97b0f42f5f2a88d/codex-rs/core/src/compact.rs) · [Pi 源码](https://github.com/earendil-works/pi/blob/7a534dd19c631df1e8788f807d61423406e9aa50/packages/coding-agent/src/core/session-manager.ts)
- Claude Code 的恢复菜单区分代码和对话；OpenCode 文档说明压缩可能丢失细节，后台摘要会产生 token 消耗；Hermes 的继续操作按会话查找历史。Iris 将入口放在对应草稿上，只在需要决定接收方时打断。Grok Bot 的公开产品介绍支持这种以交办、批准、交付为主线的交互判断，无法据此推断其内部存储或恢复算法。这些产品此轮未登录或运行。[Claude Code](https://code.claude.com/docs/en/checkpointing) · [OpenCode](https://opencode.ai/docs/compaction/) · [Hermes](https://hermes-agent.nousresearch.com/docs/user-guide/sessions/) · [Grok Bot](https://grok.com/news/introducing-grok-bot)
- 应用协议以 DeepSeek V4.1 Flash 的 `deepseek-flash` 为目标。直连官方价格区分缓存与计费时段，不能从模型别名推断中转价格。沿用本机明确填写的人民币费率，并在费用旁交代来源；供应商最终账单另行核对。[DeepSeek 计价说明](https://api-docs.deepseek.com/quick_start/pricing/)

## 发布门槛

两次真实 Mac 应用进程使用同一份隔离草稿，配本机合成 Flash 流。重新打开、取消、连接这三步的新增模型请求为零。编辑时撤回资料、双击确认、恢复未知请求都不能复用旧授权。发送后打开产物核对日期和数量，检查没有私有思考进入 SQLite、导出或后续首请求。主界面、任务账和月账使用一致的计量语义；不下调原有预算边界。空筛选与缺失必跑场景退出非零。既有上下文专项、全套回归、生产构建和 GitHub CI 均需通过。恢复校验只读取有限个引用；记录大量历史与 120 轮任务回归结果。真实供应商、实际扣费、Windows 桌面与公证另验。
