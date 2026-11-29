# Iris

Iris is a chat-first desktop assistant. A conversation can lead to a task, a scoped handoff to a named role, or an attachment for the user to review. Each model reply has a local record of the connection and source facts used at the time.

R7 adds corrections at the original memory receipt. When an outstanding approval depends on a corrected fact, Iris withdraws it. The earlier file remains readable, and the user can continue from that file with the updated facts. After an interrupted remote operation, the conversation shows whether Iris received a result.

## Run locally

With the dependencies declared in `package.json` available, run `npm run build` and then `npm start`. Connect a supported provider in Settings to use model-backed chat. Iris opens without a configured provider.

Run `npm test` for the synthetic core suite. After building the renderer, `node scripts/qa-thread.mjs` exercises the correction, model-switch and interruption flows in an isolated Mac window using loopback services. `node scripts/qa-product-visual.mjs` exercises delegation and the return to an unsent main-chat draft.

## Build provenance

This source corresponds to the reviewed Apple Silicon build `20261129.1`, version `1.0.0-thread.7`. The build record contains the verified source fingerprint, packaged renderer hashes and test scope. [R7 build record](BUILD_PROVENANCE.md)

## Licensing

No project-wide open-source license has been selected or granted by this snapshot. Third-party dependencies retain their own licenses; none of their implementation code is vendored here. Publication and project licensing are separate owner decisions.
