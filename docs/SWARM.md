# Swarm CI

Parallel gates for Fairy. Run locally with:

    npm run typecheck && npm run test:unit && npm run test:security && npm run build

## Jobs
- swarm: ubuntu/macos/windows × Node 24 — typecheck, unit, security, build
- security-scan: Trivy fs scan + SARIF upload
- native: .NET 8 broker tests on windows-latest

## Workflow (drop into `.github/workflows/swarm.yml`)

```yaml
name: Swarm CI

on:
  push:
    branches: [main, master]
  pull_request:
  workflow_dispatch:

concurrency:
  group: swarm-${{ github.ref }}
  cancel-in-progress: true

jobs:
  swarm:
    name: Swarm (${{ matrix.os }} · node ${{ matrix.node }})
    runs-on: ${{ matrix.os }}
    strategy:
      fail-fast: false
      matrix:
        os: [ubuntu-latest, macos-latest, windows-latest]
        node: ["24.x"]
    steps:
      - uses: actions/checkout@v4

      - name: Use Node.js ${{ matrix.node }}
        uses: actions/setup-node@v4
        with:
          node-version: ${{ matrix.node }}
          cache: npm

      - name: Install dependencies
        run: npm ci

      - name: Typecheck
        run: npm run typecheck

      - name: Unit tests
        run: npm run test:unit

      - name: Security tests
        run: npm run test:security

      - name: Build
        run: npm run build

  security-scan:
    name: Security scan
    runs-on: ubuntu-latest
    permissions:
      contents: read
      security-events: write
    steps:
      - uses: actions/checkout@v4

      - name: Run Trivy filesystem scan
        uses: aquasecurity/trivy-action@0.28.0
        with:
          scan-type: fs
          scan-ref: .
          format: sarif
          output: trivy-results.sarif
          exit-code: "0"

      - name: Upload Trivy results
        uses: github/codeql-action/upload-sarif@v3
        with:
          sarif_file: trivy-results.sarif

  native:
    name: Native broker (Windows)
    runs-on: windows-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-dotnet@v4
        with:
          dotnet-version: 8.0.x
      - run: dotnet run --project native/Fairy.Tests/Fairy.Tests.csproj
```

Note: committing files under `.github/workflows/` requires the `workflow` scope on the GitHub token; until then, add it manually or via the web UI.