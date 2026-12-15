# Iris

[![License: MIT](https://img.shields.io/badge/License-MIT-2f6f4f?style=flat-square)](LICENSE)
[![CI](https://github.com/teight-spec/Iris/actions/workflows/ci.yml/badge.svg)](https://github.com/teight-spec/Iris/actions/workflows/ci.yml)

**本地优先的桌面 AI 助手**（Electron + React + Node 内置 SQLite）：对话可以是普通聊天，也可以变成对命名角色的受范围委派、在本地校验产物，或记录结构化个人数据；每次模型请求、审批、记忆引用和费用边界都保存在本机。

![Iris 架构示意](docs/assets/architecture.svg)

*示意图：展示 UI、Electron 沙箱、core 运行时与本地存储的分层，不是界面截图；界面实拍与录屏待补。*

## 30 秒入口

- **跑起来**：`npm run build && npm start`（Node.js ≥ 22.22.0；不配置任何模型服务也能离线启动与评审）
- **一次验证全套**：`npm run check`（typecheck + 单元/回归测试 + 7 个任务级 eval + 生产构建）
- **先读什么**：[docs/AGENT_ENGINEERING.md](docs/AGENT_ENGINEERING.md) · [docs/review-used-memory.md](docs/review-used-memory.md) · [docs/mac-release-gate.md](docs/mac-release-gate.md)
- **许可证**：[MIT](LICENSE) 仅覆盖原创代码与文档；第三方依赖保留各自许可（见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)），本项目没有内置或 fork 它们

---

Iris is a local-first desktop assistant built on Electron, React, and Node's built-in SQLite (`node:sqlite`). Conversations can stay as plain chat, turn into scoped delegations to named roles, produce locally verified files, or record structured personal data — with every model request, approval, memory reference, and cost boundary stored locally on disk.

## Core Guarantees

- **Explicit approvals**: Tool side effects (creating roles, delegating tasks, saving files, writing/editing/withdrawing memories or prices, and remote MCP calls) require per-action review and signature verification before execution.
- **Honest request accounting**: Every model request transitions through `reserved → claimed → settled | unknown | not_sent`. Dropped streams or interrupted runs are never silently retried; unresolved requests remain accounted for in task and monthly Markdown ledgers.
- **Verifiable provenance**: Assistant replies record the connection profile, source inputs, memory revisions, and price lookups supplied at request time. Correcting or withdrawing a fact invalidates stale pending approvals and flags earlier deliverables without erasing history.
- **Local-first durability**: Drafts, selected text attachments, conversations, artifacts, and encrypted backups (`AES-256-GCM` + `scrypt`) remain on the user's machine. Iris launches and supports full offline review without a configured provider.

## Features & Design Docs

| Area | Summary | Document |
| --- | --- | --- |
| First-use & documents | Text attachment to saved local document in one request; single text-only retry on first-request failure; offline source lookup | [first-use-document.md](docs/first-use-document.md) · [next-day-document.md](docs/next-day-document.md) |
| Personal conversations | Isolated topic threads with separate drafts, attachments, files, and explicit handoff into the main draft | [personal-topics.md](docs/personal-topics.md) |
| Review routing & recovery | Cross-conversation pending approval navigation, in-place history review, and non-repeating remote action recovery | [review-locations.md](docs/review-locations.md) · [harness-recovery.md](docs/harness-recovery.md) |
| Memory & price provenance | Source-linked memory edits/withdrawals, scoped price lookup evidence, and historical revision markers | [review-used-memory.md](docs/review-used-memory.md) · [price-recall.md](docs/price-recall.md) |
| Context handoff & continuity | Explicit quote selection across fresh context segments, reopen/reconnect consent, and Flash turn continuity | [context-handoff.md](docs/context-handoff.md) · [reopen-and-deliver.md](docs/reopen-and-deliver.md) · [flash-continuity.md](docs/flash-continuity.md) |
| Role return & file exports | Finishing a commission from a role-returned artifact and verifying exported local copies with SHA-256 | [finish-from-role-return.md](docs/finish-from-role-return.md) · [export-receipts.md](docs/export-receipts.md) |
| Engineering & roadmap | Agent harness trade-offs, product positioning, and macOS release gates | [AGENT_ENGINEERING.md](docs/AGENT_ENGINEERING.md) · [ROADMAP.md](docs/ROADMAP.md) · [mac-release-gate.md](docs/mac-release-gate.md) |

## Architecture

- **`core/`** — Pure Node.js ESM runtime (`runtime.mjs`, `store.mjs`, `recovery.mjs`, `context.mjs`, `provider.mjs`, `ledger.mjs`, `meter.mjs`, `rooms.mjs`, `mcp.mjs`, `vault.mjs`, and SQLite schema in `schema.sql`). Uses `node:sqlite` in WAL mode (`PRAGMA synchronous=FULL`, `PRAGMA foreign_keys=ON`) with zero external runtime dependencies.
- **`electron/`** — Sandboxed Electron shell (`main.cjs`, `preload.cjs`, shared allowlist in `ipc-methods.cjs`, storage isolation, permission gates, and native dialog wrappers). Renderer runs with `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`.
- **`ui/`** — React 19 + TypeScript renderer bundled by Vite (`main.tsx`, `message-view.tsx`, `approval-card.tsx`, `room-dialogs.tsx`, `settings.tsx`, `records.tsx`, `work.tsx`, and lazy-loaded dialogs).
- **`native/`** — Small C helper (`verify-copy.c`) compiled to `iris-copy-check` to hash and verify exported artifact copies safely outside the Electron process.
- **`evals/` & `tests/`** — Task-level end-to-end eval harness (`evals/run.mjs`) and synthetic unit/regression test suite (`tests/*.test.mjs`) using deterministic loopback providers with zero network calls.

## Quickstart & Provider Setup

Requires **Node.js `>= 22.22.0`** (for `node:sqlite`) and installed dependencies from `package-lock.json`.

```bash
npm run build
npm start
```

- **Cloud & OpenAI-compatible endpoints**: Configure any OpenAI-compatible Chat Completions endpoint in **Settings** (including the editable DeepSeek preset with dated CNY rate estimates). Use the address check to run a cancellable, credential-free `OPTIONS` reachability probe; model compatibility and billing still require a live request.
- **Local models & discussion rooms**: Local endpoints are opt-in and restricted to loopback (`127.0.0.1`, `localhost`, `[::1]`). Room seats (`Sarah`, `Eliza`, `Vesper`, `Pip`) remain unavailable until individually bound to an exact local model ID; local-only rooms run without a cloud connection. Restoring a backup clears local endpoint bindings so they must be re-approved on the target machine.

## Verification & QA

| Command | Scope |
| --- | --- |
| `npm run check` | Full gate: TypeScript typecheck, unit/regression tests, task evals, and production build |
| `npm run typecheck` | `tsc --noEmit` across `ui/` and `vite.config.ts` |
| `npm test` | Synthetic core, storage, recovery, safety, and frontend conformance suite (`tests/*.test.mjs`) |
| `npm run test:context` | Focused context handoff, interruption, and Flash continuity tests |
| `npm run eval` | 7 task-level end-to-end evals (plain reply, price record, broken stream, first document, reopened draft, returned role file, handoff recovery) |
| `npm run build` | Typecheck, Vite renderer bundle (`dist/`), and native copy verifier (`dist/native/iris-copy-check`) |

### Interactive Electron QA (macOS, loopback fixtures)

Run these after `npm run build`. Each launches an isolated data directory with deterministic loopback providers:

```bash
# Draft composition, file attachment, move, interruption, and narrow/zoom layout checks
node scripts/qa-compose.mjs dev /tmp/iris-qa-evidence

# Memory correction, reply evidence, model switching, and interruption flows
node scripts/qa-thread.mjs

# Delegation, role return, unsent draft preservation, and responsive visual checks
node scripts/qa-product-visual.mjs

# Accessibility tree and keyboard navigation checks
node scripts/qa-accessibility.mjs
```

To test a packaged `.app` bundle instead of the dev entrypoint:
- `node scripts/qa-compose.mjs package /tmp/iris-qa-evidence /absolute/path/to/Iris.app`
- `node scripts/qa-thread.mjs --package /absolute/path/to/Iris.app`
- `node scripts/qa-product-visual.mjs --package /absolute/path/to/Iris.app`

## Local macOS Packaging

Apple Silicon maintainers with a clean Git checkout, installed locked dependencies, a matching local Electron runtime, and Apple Command Line Tools can produce a locally verified ad hoc bundle:

```bash
npm run package:mac -- --output /absolute/path/to/new-output-dir
```

The packager projects only allowlisted product files into a temporary directory, builds the renderer and `iris-copy-check`, renders `Iris.icns` from `assets/icon.svg`, signs ad hoc, and atomically publishes `Iris.app` alongside `receipt.json` (recording source/payload SHA-256 digests, runtime signature, icon hashes, notices, and build metadata). Existing output directories are never overwritten.

- **Reusing a verified local runtime**: pass `--runtime-kind sdk --runtime-app /absolute/path/to/Iris.app --runtime-receipt /absolute/path/to/receipt.json`.
- **Packaging without Git metadata**: pass `--source-manifest /absolute/path/to/manifest.json`.
- **Distribution note**: Local ad hoc packages verify the installed code path on a test Mac only. Consumer distribution still requires Developer ID signing, notarization, clean-install testing, and live provider acceptance (see [docs/mac-release-gate.md](docs/mac-release-gate.md)).

## Licensing

Original Iris source code and documentation are released under the [MIT License](LICENSE) (© 2026 teight-spec). Third-party dependencies retain their own licenses; none of their implementation code is vendored here (see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).
