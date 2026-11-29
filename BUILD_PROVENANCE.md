# R7 build provenance

The source corresponds to the Apple Silicon Mac application reviewed on 2026-11-29.

| Identifier | Recorded value |
| --- | --- |
| Application version | `1.0.0-thread.7` |
| Bundle identifier and build | `local.iris.thread` · `20261129.1` |
| Ad hoc code directory hash (CDHash) | `6191f4806f5838476ced50f70e8314128d260ac3` |
| Product source SHA-256 | `9b4f40c6fb965c096e76ab88b36cb63282760300be6ed557b3a788b9af6176ad` |
| Packaged payload manifest SHA-256 | `92128dd05cd66c2b6cdf5dfdf00c0cf8af890df8c31f10b638c0cfa6f1e3a955` |

## Source verification

The original local application passed strict recursive signature verification. The 23 published files under `core/` and `electron/` matched the bytes in its signed bundle. The runtime package metadata matched the projection of `name`, `productName`, `version`, `type` and `main` from the published package manifest.

The product source fingerprint covers 41 files in total, including every file under `core/`, `electron/` and `ui/` and the files `assets/icon.svg`, `index.html`, `package.json`, `tsconfig.json` and `vite.config.ts`. To reproduce the fingerprint, sort their relative paths in byte order. For each file, concatenate its lowercase SHA-256, two spaces, its relative path and a newline. Hash the resulting UTF-8 text with SHA-256. The packaged payload fingerprint covers the 27 entries recorded by `scripts/package-r7.mjs`.

A clean renderer build of the publication source used existing dependencies in an isolated directory. TypeScript completed its type check, and all three output files matched the original signed bundle byte for byte.

| Renderer output | SHA-256 |
| --- | --- |
| `dist/assets/index-BS52r4IU.js` | `b28ec61642415c53605bfebb3186a15ecc0db71690a18f110066bb000cea5fff` |
| `dist/assets/index-DYYw5vOW.css` | `8b7410cdadbb928a3bca51b319d96a81828352e7eb2c1336630ecd9b176fe8ce` |
| `dist/index.html` | `6a9605e076ee4b81f7d980fcf24266647b9e41d90a512c0c7a245c56b3851a6c` |

## Verification scope

The publication check used Node.js 26.8.1, Electron 45.2.2, Vite 8.3.5 and TypeScript 7.0.2. All 103 core tests passed from the source snapshot. Earlier checks against the packaged application passed seven conversation and recovery journeys and five role and navigation checks, using synthetic loopback services.

The project pins its direct dependency versions. The reviewed candidate had no project-specific dependency lockfile. Live-provider behavior and billing, OS credential and microphone permissions, native screen-reader speech, Windows, Developer ID signing and notarization remain unverified.
