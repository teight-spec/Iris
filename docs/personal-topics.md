# 在两件事之间回来

## 使用场景和取舍

一个人同时准备两场活动。第一天给第一场留了带附件的草稿，接着要处理第二场。第二天回来，希望按活动名字找到上一份草稿，让 Iris 只看到这件事的资料。需求来自对产品入口的复核和这个可重复的任务，没有做访谈或推算使用频率。

在基线 `3f23ae9` 的全新 Mac 测试资料中，实际从主会话输入「秋集 · 布置：整理供货方名单」。本机存稿成功。唯一另一个可输入入口是价格记录。角色对话是交办结果的旁观视图。切换价格会话确实保留了主草稿，但另一项普通工作的备用位置语义错误。在这里增加搜索、改标题或把已完成任务移到更显眼处，都不能同时持有两份普通工作草稿。

另一个合理方向是为另存到 Finder 的文件提供跨重启回执。现有保存动作核对文件写入后返回结果，回执停留在当次界面。这会影响已经完成交付的用户。本轮优先解决两件工作开始就被迫混用同一段历史的问题。保留原有 SQLite、消息、草稿、审批、文件来源和预算机制，只增加一种明确的会话身份。

## 交互和可证伪的约定

- 侧栏「我的对话」直接新建具名对话。标题用于查找，提示词内保持 Iris 身份；改名按稳定 ID 更新。创建、改名、切换、恢复都只写本机。精确重名给出反馈，相近的名字可以并存。
- 两个对话各自保存编辑中的正文、文本附件、已发送的消息和文件。重新启动回到最近输入位置。角色仍是旁观视图。价格记录、主聊记忆、MCP 和交办权限保持各自的范围。新对话的模型工具只允许读取本对话文件、提议保存本对话文件。
- 用户可以在文稿预览中明确选择把核对过的本对话文件放入主会话草稿。需要空的目标草稿、现行来源、同一文件版本和明确的下一次发送。文件正文是唯一带回的资料，用户可以检查和移除它。切换、浏览和准备草稿的请求数均应为零。
- 把两份名称相近、含不同标识的资料分配给两个对话，再给主聊和价格记录写不同标识。检查实际合成请求封包中只出现所选资料，后端和界面均按会话 ID 绑定审批。停止或重启使旧批准失效，重复点击只能建立一份记录。模型给出的额外工具建议不能改变权限。
- 用两次真实 Runtime 交办复现了另一个障碍。星期二的文件正在待核对时，旧主线还把星期一的已完成文件称为当前任务。底部任务区现在只属于最新的根请求，历史文件留在原对话位置和成果列表。若已带入主聊的文件发生修订，待核对操作会重新检查文件来源。
- 验收包括真实桌面渲染器日一、日二和再次重启，窄窗键盘操作，断开连接，已占用的目的草稿，旧的文件预览，迁移故障与旧备份。已购买价格、记忆来源和历史交件都以原始 ID 复核。源代码检查、合成模型和实际付费服务分别计证。

## 比较证据

Grok Bot 官方文档把文件预览和编辑过的待发送草稿留在会话里，并说明附件变化会重新要求审阅。这里采用先看文件、再选择去向的操作顺序。观察范围是公开说明。[对话](https://docs.grok.com/grok-bot/chat-and-collaboration) · [文件](https://docs.grok.com/grok-bot/files-and-results)

Codex 的协议用已记录的 thread id 恢复会话，打开会话本身不会更新最后一轮工作时间。源码测试还检查冷恢复时的原始元数据和并发写者。Claude Code 支持按会话 ID 或名字继续，重名需要进一步选择。这支持在 Iris 中将导航、名字、接收方和一次具体发送分开。[Codex 协议](https://developers.openai.com/codex/app-server/) · [Codex 恢复测试](https://github.com/openai/codex/blob/55c37f6b8034b27e48bf689a38292b80aa504e5c/codex-rs/app-server/tests/suite/v2/thread_resume.rs) · [Claude Code 会话](https://code.claude.com/docs/en/sessions)

Pi 的 SessionManager 用条目及父条目 ID 选择当前路径，路径上的记录才有机会进入模型上下文。OpenCode 改名 API 提交 session ID 和新标题，输入焦点状态机会放弃用户已经移走的焦点。Hermes 的 SQLite 列表查询按 session ID 读轻量标题和状态。Iris 据此在侧栏只投影名字和状态，切换后只加载选中会话的正文，改名不重开工作。[Pi](https://github.com/earendil-works/pi/blob/71474f5dd97855eb6a53e397514f72259a97754c/packages/coding-agent/src/core/session-manager.ts) · [OpenCode 改名](https://github.com/anomalyco/opencode/blob/1de8c049e5962ba553f12fdf60bae5b5f1b0be28/packages/app/src/session/commands/rename-session.ts) · [焦点](https://github.com/anomalyco/opencode/blob/1de8c049e5962ba553f12fdf60bae5b5f1b0be28/packages/app/src/session/composer/focus-machine.ts) · [Hermes](https://github.com/NousResearch/hermes-agent/blob/1823b3d2bb6c6322fa804cd3df6f58a0fe141cd4/persistence/sqlite/conversation/_store/sessions.py)

李博杰《深入理解 AI Agent》第三章的实验用两个会话检查当前历史恰好出现一次，旧会话内容缺席。第七章的评测进一步检查一项偏好能否用于另一种情形。Iris 的独立合成测试同时断言应有和应无的封包内容，并查询事务状态。上述项目只阅读文档和固定版本源码，未运行第三方 Agent 或其模型。[第三章会话实验](https://github.com/bojieli/ai-agent-book/blob/f64f1dbcd4653fdb7022ec04a82da75b4f34fac7/chapter3/user-memory/test_session_scoped_history.py) · [第七章适用范围实验](https://github.com/bojieli/ai-agent-book/blob/f64f1dbcd4653fdb7022ec04a82da75b4f34fac7/chapter7/user-memory-policy-eval/test_runner.py)

## 本机数据兼容

新会话使用独立的 `topic` 类型。版本 3 的会话表在一个 SQLite 事务内升级到版本 4，保留原有行 ID、外键和写入的草稿。恢复器分别比对两版受信结构。旧程序会拒绝直接打开版本 4 的数据库；需要回到旧程序时，可使用升级前导出的版本 3 加密备份。已核验升级中断、旧程序拒绝新库，以及同一份版本 3 备份在新旧程序中的恢复。打开对话可离线查看已有内容，Flash 协议的临时推理历史过期时，继续发送仍需走现有的上下文核对流程。
