# Iris desktop source snapshot

Source-only snapshot of the locally tested R5 candidate. The app provides chat, reviewed tools, scoped delegation, sourced memory and immutable task revisions. It is an engineering candidate, not a verified consumer release.

Existing declared dependencies are required. Build with `npm run build`, run with `npm start`, and verify synthetic core behavior with `npm test`. `node scripts/qa-active-revision.mjs` exercises the actual desktop entry point using only a local synthetic service. It creates separate temporary data and never requires a real API key.

No binaries, built output, screenshots, databases, credentials, personal records, dependency directories or internal design/review history are included. The SVG icon is original source; `scripts/build-icon.mjs` can generate platform icon outputs locally. No packaging/signing identities are included.

Real-provider quality/billing, operating-system credentials and permissions, formal signing/notarization, native screen-reader speech and Windows remain unverified. No claim that all model providers or plugins are compatible.

No project-wide open-source license has been selected or granted by this snapshot. Third-party dependencies retain their own licenses; none of their implementation code is vendored here. Publication and project licensing are separate owner decisions.
