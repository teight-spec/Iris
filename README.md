# Iris

Iris is a chat-first desktop assistant. A conversation can lead to a task, a scoped handoff to a named role, or an attachment for the user to review. Each model reply has a local record of the connection and source facts used at the time.

A first client meeting can go from a text attachment to a locally saved document in one successful model request. Settings offers an explicit DeepSeek connection preset with editable dated CNY estimates. If a first request fails before any reply or tool work, Iris can show the exact input, selected attachment, outstanding cost estimate and recipient for a single text-only retry. A completed plain reply can be saved under a reviewed filename without another provider call. The saved file links back to its source on this Mac. [Design and acceptance journeys](docs/first-use-document.md)

When a first request fails, Iris distinguishes a rejected key from a missing model or endpoint. Connection review leads to the relevant field and keeps resending a separate decision. The results panel also searches saved filenames across the current conversation, including older pages, while offline. [First connection and next-day acceptance](docs/next-day-document.md)

Use **我的对话 → 新建** to keep two projects apart. Each conversation has its own messages, text attachment, unfinished draft and files. Reopen a named conversation or find it with ⌘K. An explicitly selected document can enter an empty main-chat draft for review before sending. [Conversation boundaries and acceptance](docs/personal-topics.md)

When another conversation needs a decision, **待核对** takes you to the original proposal and back to your draft. Visiting never approves it or contacts a model. [Review routing and checks](docs/review-locations.md).

R8 keeps an unsent request and its selected text file together on this Mac. A draft can move between Iris and the price conversation when the destination is empty. Reopening returns to the last writing conversation. If an input exceeds the connection’s context or budget, the draft stays editable. Saving a connection returns to the draft for explicit sending.

In the price conversation, record a purchase with one-time approval, then ask about a product or shop. Open the lookup reply’s evidence to see the prices supplied to that request. Earlier replies show subsequent corrections and hide withdrawn receipt details. [Price-recall design and acceptance criteria](docs/price-recall.md)

Save a task’s Markdown ledger from its execution record. It shows the service’s reported token counts, the amount estimated from the rates saved for each request, outstanding budget reservations, and the current task’s artifact names. A dropped connection keeps the known subtotal visible alongside requests that still lack a receipt. A parent task can include costs from authorized, directly delegated work and files explicitly returned to it. Memory entries contain local version references. The monthly ledger is available from Usage. Both exports use a native save dialog and leave existing files intact.

While reading earlier messages, you can review current approvals without losing your place. On revision, Iris shows which actions returned, which were stopped before dispatch, and which still have an unknown result. New approval cannot silently repeat an unresolved remote action. [Recovery behavior and verification](docs/harness-recovery.md)

R7 introduced corrections at the original memory receipt. When an outstanding approval depends on a corrected fact, Iris withdraws it. The earlier file remains readable, and the user can continue from that file with the updated facts. After an interrupted remote operation, the conversation shows whether Iris received a result.

When an older constraint has fallen outside the input window, choose the original user message for a fresh context. Preparing the handoff keeps the draft local. After reopening, the draft can reconnect to the original recipient with explicit consent. You can review the selected words before sending. Iris checks the recipient and source again when you send. [Context handoff](docs/context-handoff.md) · [Reopening a reviewed draft](docs/reopen-and-deliver.md)

In the main conversation, open an approved file returned by a role to finish the commission with that exact file. Review its full contents and recipient, then send a single drafting request. A new approval saves the final document. Its reader and task ledger identify the original file. [Role return design and release checks](docs/finish-from-role-return.md)

## Run locally

With the dependencies declared in `package.json` available, run `npm run build` and then `npm start`. Connect a supported provider in Settings to use model-backed chat. Iris opens without a configured provider.

Iris connects to OpenAI-compatible Chat Completions endpoints. Settings can check an address with a cancellable, credential-free HTTP OPTIONS request. This checks reachability. Model compatibility and billing require separate verification.

In Settings, bind each named room participant to an exact model ID listed by a service on this Mac. Sarah, Eliza, Vesper and Pip remain unavailable until bound individually. A named speaker sends to that binding, checks the model ID on its completion stream and pauses if the binding changes. A local-only room can run without an Iris cloud connection. Iris restricts its connections for these seats to loopback. The local service controls its own upstream routing. Restoring a backup requires binding the seats again.

Run `npm test` for the synthetic core suite and `npm run eval` for the required plain reply, price record, interrupted stream, reopened draft, returned role file and first document journeys. For R8, run `node scripts/qa-compose.mjs dev /tmp/iris-r8-evidence` after building. To test a specific built app, replace `dev` with `package` and append the full path to the bundle. These native checks launch only an isolated fixture and a loopback provider. After building the renderer, `node scripts/qa-thread.mjs` exercises the correction, model-switch and interruption flows in an isolated Mac window using loopback services. `node scripts/qa-product-visual.mjs` exercises delegation and the return to an unsent main-chat draft.

## Package and release checks on macOS

Maintainers can build a local Apple Silicon application from a clean Git checkout with installed locked dependencies, the matching local Electron runtime and Apple Command Line Tools. Run `npm run package:mac -- --output /absolute/path/to/a-new-directory`. The command builds the renderer and renders the tracked icon in temporary storage. It creates `Iris.app` and `receipt.json` in the new directory. An existing output is preserved. The receipt identifies source and packaged file hashes, runtime, icon, notices, build number and local signature.

The standard runtime must pass its signature, version and architecture checks. To reuse a previously verified local Iris runtime, supply `--runtime-kind sdk --runtime-app /absolute/path/to/Iris.app --runtime-receipt /absolute/path/to/its-receipt.json`. This mode checks the host and its embedded payload against the supplied receipt. Packaging never installs Electron. An extracted source tree without Git needs an independently reviewed product-file manifest passed with `--source-manifest`.

A local ad hoc package verifies the installed code path on a test Mac. Consumer distribution still requires a properly signed and notarized deliverable, a clean installation test and a real provider acceptance run. [Mac release gates](docs/mac-release-gate.md)

## Build provenance

The R8 baseline is Apple Silicon build `20261129.2`, version `1.0.0-compose.8`. Its predecessor was R7, build `20261129.1`. The archived record below describes that predecessor. [R7 build record](BUILD_PROVENANCE.md)

## Licensing

No project-wide open-source license has been selected or granted by this snapshot. Third-party dependencies retain their own licenses; none of their implementation code is vendored here. Publication and project licensing are separate owner decisions.
