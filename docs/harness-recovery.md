# 中断后继续一项委托

中断后，在聊天里的任务上选「按修正继续」，可以接着原委托做。预览显示已保存的成果、失效的批准、远程工具的状态和未结算占额。进入预览、重开窗口或重新连接模型都不会提交工具操作。

## 执行边界

| 最后一次可验证的进展 | 修订时的行为 |
| --- | --- |
| 工具仍在握手或核对工具清单 | 本机可以证明还未派发 `tools/call`。重新提出同一操作需要新的批准。 |
| 已记下派发意图，尚无经核对的回执 | 保留“结果未知”。同一委托不能重新派发到这个端点和工具，包括模型改写参数的情况。 |
| 已核验返回结果 | 相同端点、工具与规范化参数触发本机拦截。用户可在预览里选择将回执原文带给当前连接。 |
| 接收方、来源、记忆版本或回执证据发生变化 | 原文不可带入。已选择的材料会在实际请求发出前再次核验。 |
| 回来时发现旧模型请求缺少用量 | 已报告的用量和未知占额分开显示。同一委托的修订、子任务沿用累计预算。 |

为便于区分多个任务，每个修订有新的运行与批准范围。预算通过双向校验的版本链累计，沿用每项委托最多 24 次模型请求、64,000 token、20 元估算额和四次 MCP 尝试。已确认未发送的模型请求保留尝试记录，释放 token 与金额占额。服务方回执表示工具返回了数据，用户仍需按业务含义判断结果。

默认传给模型的恢复记录是数量和状态。最多三份由用户选择、总材料不超过 6 KB 的已核验回执，以不可信外部资料的身份进入当前修订。子任务与以后另开的任务不会继承这些原文。未完成的模型私有推理不会从磁盘重放。

## 参考实现如何影响决定

| 证据 | 在 Iris 中的取舍与检验 |
| --- | --- |
| 李博杰的第四章讨论提交后丢失回执，第六章的离线多来源示例在查询不到记录时重发。[固定版本的示例](https://github.com/bojieli/ai-agent-book/blob/b8cdc9c0470836bb1e78514baeb52d831597a6ef/chapter6/agent-with-event-trigger/multisource/runtime.py) | 若查询延迟，重发能造成两次效果。Iris 将派发意图写在实际发送之前，遇到证据空档保留未知。测试分别在握手、派发和远端返回后杀掉进程。 |
| Codex 的客户端协议给人工检查点单独的批准 ID。[协议说明](https://github.com/openai/codex/blob/092fc09d9a5cfa67a512b4af673cc0ba7dc4402a/codex-rs/app-server/README.md) | 用户能回看旧提议。恢复后真正发送要求仍有效的、与参数绑定的批准，旧批准不跨版本。 |
| Claude Code 的会话文档说明中断时仍在运行的工具在恢复时不会被重新执行。[官方会话文档](https://code.claude.com/docs/en/sessions) | 重开数据库、重连、修订和手动发送分别验收。计数取自合成工具接收端，不能只观察对话文字。 |
| Pi 用追加的会话条目及父链接组织上下文。[会话管理源码](https://github.com/earendil-works/pi/blob/fb0fe823539f6d04850f6e34748c01f01f212e1f/packages/coding-agent/src/core/session-manager.ts) | Iris 用同一所有者的双向版本链追踪委托。破损或跨会话链接不能带来新的预算。历史推理不会沿链接原样拼回请求。 |
| OpenCode 的撤回实现按本地文件快照恢复，其权限模块单独裁决请求。[快照源码](https://github.com/anomalyco/opencode/blob/484289a4e84d69af90658066b3b920017a752486/packages/core/src/session/revert.ts) · [权限源码](https://github.com/anomalyco/opencode/blob/484289a4e84d69af90658066b3b920017a752486/packages/core/src/permission.ts) | Iris 对本机已提交的文件和远程结果分别记账。撤销本机批准、停止等待或恢复旧文件都不能证明外部业务操作已撤销。 |
| Hermes 的持久化代码区分未答复回合的接续和用户新发的同文消息。[会话持久化源码](https://github.com/NousResearch/hermes-agent/blob/68a579f098e57b22e4b7d768735af81cd8246059/agent/session_persistence.py) | 分开核对客户端命令、模型请求和业务操作。同一委托内挡住重复操作，保留在独立委托中重新提出相同需求的能力。 |

以上竞品依据公开源码或官方文档。本轮执行的是 Iris 和本机合成服务。批准一次、写入一次以及用户选择的回执出现在一次模型请求中，三件事都可分别验证。

## 复现

在项目根目录执行：

```sh
npm run build
npm test
node --test tests/mcp-dispatch-phase.test.mjs tests/revision-crash.test.mjs tests/work-effect-recovery.test.mjs
```

故障测试用独立子进程、临时 SQLite 数据库和合成端点。它们覆盖已收请求但没有回执、已有回执但后续模型流中断、修订时模型再次提出同一操作，以及在发送前改变接收方或来源。结果无法裁决时，界面保留记录供人核对。真实供应商账单、服务端幂等、断电时的存储持久性均需在相应环境验证。

### Same-job handoff checkpoint

`npm run eval -- handoff-recovery` repeats a fictional change handoff in three isolated
profiles: uninterrupted; restart after seeing the document review and before choosing
Save as document; and process exit after the external file write but before its receipt
can be confirmed. Both revisions deliberately have the same attachment name. The
review must bind R17 (10:30), never mistake the previous 10:00 for the latest input, and
retain the choice that belongs to the human. Across each path there are two scripted
provider requests (one old-revision acknowledgment and one current handoff), one Iris
document, and one export attempt. Restart does not make a request or replay a write.
A current match against a deliberately selected copy is not retroactive confirmation of
an interrupted historical receipt.

This is three deterministic scenario checks inside one eval case. The response is scripted;
the rubric verifies what the reopened app's read APIs expose, not what a live model inferred
or what a human reviewer noticed. This result is not a pass^k reliability estimate.
