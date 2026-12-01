# Iris

Iris is a chat-first desktop assistant. A conversation can lead to a task, a scoped handoff to a named role, or an attachment for the user to review. Each model reply has a local record of the connection and source facts used at the time.

R8 keeps an unsent request and its selected text file together on this Mac. A draft can move between Iris and the price conversation when the destination is empty. Reopening returns to the last writing conversation. If an input exceeds the connection’s context or budget, the draft stays editable. Saving a connection returns to the draft for explicit sending.

In the price conversation, record a purchase with one-time approval, then ask about a product or shop. Open the lookup reply’s evidence to see the prices supplied to that request. Earlier replies show subsequent corrections and hide withdrawn receipt details. [Price-recall design and acceptance criteria](docs/price-recall.md)

Any task can be exported as a Markdown ledger from its execution record: it covers the whole run tree, every request state, the confirmed cost and the upper bound of what could not be confirmed, the memories it read and wrote, and the SHA-256 of each artifact. It is generated offline from the local database.

While reading earlier messages, you can review current approvals without losing your place. On revision, Iris shows which actions returned, which were stopped before dispatch, and which still have an unknown result. New approval cannot silently repeat an unresolved remote action. [Recovery behavior and verification](docs/harness-recovery.md)

R7 introduced corrections at the original memory receipt. When an outstanding approval depends on a corrected fact, Iris withdraws it. The earlier file remains readable, and the user can continue from that file with the updated facts. After an interrupted remote operation, the conversation shows whether Iris received a result.

## Run locally

With the dependencies declared in `package.json` available, run `npm run build` and then `npm start`. Connect a supported provider in Settings to use model-backed chat. Iris opens without a configured provider.

Connections are OpenAI-compatible Chat Completions endpoints. Settings offers address templates and a reachability check that sends no key and no prompt, and says plainly that it cannot prove the model id or tool support. A runtime on this Mac — Ollama, LM Studio, llama.cpp — can be used after ticking the local-model switch in Settings: Iris then accepts only literal loopback addresses (`127.0.0.1`, `localhost`, `[::1]`), marks the profile as local, and lets a room that claims to stay on this Mac start. Private ranges, `.local` names and raw public IPs remain rejected.

Run `npm test` for the synthetic core suite. For R8, run `node scripts/qa-compose.mjs dev /tmp/iris-r8-evidence` after building. To test a specific built app, replace `dev` with `package` and append the full path to the bundle. These native checks launch only an isolated fixture and a loopback provider. After building the renderer, `node scripts/qa-thread.mjs` exercises the correction, model-switch and interruption flows in an isolated Mac window using loopback services. `node scripts/qa-product-visual.mjs` exercises delegation and the return to an unsent main-chat draft.

## Build provenance

The R8 baseline is Apple Silicon build `20261129.2`, version `1.0.0-compose.8`. Its predecessor was R7, build `20261129.1`. The archived record below describes that predecessor. [R7 build record](BUILD_PROVENANCE.md)

## Licensing

No project-wide open-source license has been selected or granted by this snapshot. Third-party dependencies retain their own licenses; none of their implementation code is vendored here. Publication and project licensing are separate owner decisions.
