# Contributing

Use Windows x64 with Node.js 24, npm and Edge or Chrome. Python 3.11+ is only needed for portable builds. Work on disposable local pages with a fresh browser profile. Never commit captured tabs, user data, logs, pairing codes or generated client paths.

## Run the tests

```powershell
npm ci --ignore-scripts
npm run check
npm test
```

`npm run check` checks the local prerequisites without opening the guide. The tests use isolated temporary directories, a local MCP client and headless browser fixtures. If Edge is absent, point `STARPORT_TEST_BROWSER` at an installed Edge or Chrome executable before testing. Check that browser cases ran. A skipped case is not a pass.

```powershell
$env:STARPORT_TEST_BROWSER = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm test
```

[Manual validation](docs/validation.md) covers extension pairing, a hidden tab, actual input overlap, recovery and minimized-window behavior. Unit tests cannot establish that an OS window never activated.

## Make a release candidate

Work from a reviewed checkout. Pick a fresh output path outside the source tree.

```powershell
npm run export -- ..\standalone-source
npm run build -- ..\release-candidate
```

Export recreates the standalone project from an explicit list and the dependency lock. Build exports it again, makes a source zip, checks the pinned Node.js Windows archive and executable, runs npm with lifecycle scripts disabled, generates a dependency inventory and notices, runs the tests with the embedded runtime, then verifies every archived file. `SHA256SUMS` covers both zips. To reuse the exact archive, append `--node-zip C:\cache\node-v24.24.0-win-x64.zip` to the build command. npm still needs its cache or registry access.

Recheck the [Node release hashes](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt) before updating pins in `scripts/build.py`. Check the executable signature. For a sharp upgrade update both the binary metadata checks and library notices. When adding a file, include it in `apps/background-agent/assemble.mjs` and test a second export from the first export. Packaging requires an installed Edge or Chrome for the browser tests. Set `STARPORT_TEST_BROWSER` to use a nonstandard executable path. Current distributions are unsigned. Review the source, notices, artifacts and recordings before publication.

## Architecture

- `apps/background-agent/main.mjs` starts the stdio service. `operator.mjs` owns the local panel channel, approvals and shutdown. `start.mjs` serves only the setup guide and the fixed exercise.
- `src/computer-use/agent-gateway.mjs` enforces the current observation, target, grant, allowed action and result checks. `web-tab.mjs` owns the short-lived browser connection.
- `src/computer-use/browser/` contains the Manifest V3 extension. The worker delivers bounded user actions. Page observations are collected in an isolated context.
- `src/computer-use/maa-runtime.mjs` and the C# helpers handle optional Windows support.

Keep all new permissions optional. Include tests for stale views, denied operations, a change of target, duplicate delivery, user takeover and stop. Avoid recovery that sends an uncertain side effect twice. Use a private channel for sensitive reports. See [the reporting policy](SECURITY.md).
