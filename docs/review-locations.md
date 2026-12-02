# 写到一半，别处的工作正在等你

在主对话写文稿时，价格会话已经提议记录一笔购买。用户不应该靠巡查每个会话发现它，也不应该因为点进提示就同意记账。主线 `9d6b2dd` 的 Mac 桌面复现：价格会话已有待批准提议，返回主对话后，价格入口仍只写着“价格记录”。这是使用任务的复现，不是用户访谈或市场验证。

顶部仅在有待核对操作时出现一个入口。一处待核对就直接打开；多处则先选对话。列表不显示原文、金额、文件名或工具参数。进入后仍是原会话、原卡片、原来的一次性允许/拒绝；协作角色所提的操作回到可决定它的 Iris 主会话。核对完可以回到刚才的草稿。临时核对不改写最后写作位置：在核对窗口退出，也不会让原草稿在下次打开时消失在别处。

入口按待处理动作的 ID 定位，不按会话名或任务 ID 猜。打开选择器后原提议已结束，即使同一会话随即出现新的同名提议，也只能看见原项已失效；要核对新项，须重新打开入口。查询只取活动审批所在的会话和动作标识，不把提议正文复制到其他会话或交给模型。

## 对照和检验

- [Codex App Server 的审批协议](https://developers.openai.com/codex/app-server/#approvals)把请求定位到线程、轮次和具体项。[OpenCode 的许可说明](https://opencode.ai/docs/permissions/#approvals)区分一次允许和后续允许。Iris 只借鉴这两点；这里没有批量同意、常驻授权或另一个任务工作台。参考的是文档，不是对这些产品当次代码或桌面客户端的实测。
- [《深入理解 AI Agent》第七章](https://github.com/bojieli/ai-agent-book/blob/main/book/chapter7.md)区分终态判断与过程检查。这里不只看最终有没有一条价格记录：要先断言查找、浏览和返回都没有付款请求或写入，再检查明确批准后恰有一条。
- `node --test tests/review-routes.test.mjs` 验证了并行会话、只读角色、逐项批准、同一任务的下一次提议、失效、离开和重开。桌面草稿验收 `scripts/qa-compose.mjs` 中包含从有附件的草稿核对价格、退出返回、不隐式调用模型的用例。
- 单独用 macOS 的实际生产入口、preload、渲染器和 SQLite，在全新本机测试资料中对比旧版和改动版。380/1120 像素窗口均完成单处、两处、替换提议、批准/拒绝和返回草稿；另一次在核对窗口退出，重开找回原草稿，不发新请求。模型服务是确定性的本地合成服务，未用实付 API、个人数据，也未验证 Windows 画面或发布渠道。

A cross-conversation review also preserves the current older page and the visible
message on that page. The position is for this detour only, not restart state.
If the message or page is no longer available, Iris returns to recent messages
without guessing a replacement.
