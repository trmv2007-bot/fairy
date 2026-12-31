# Swarm CI

Parallel gates for Fairy. Run locally with:

    npm run typecheck && npm run test:unit && npm run test:security && npm run build

Matrix (OS × Node) is defined in `.github/workflows/swarm.yml` (requires `workflow` scope to commit; see issue #1).

## Jobs
- swarm: ubuntu/macos/windows × Node 24 — typecheck, unit, security, build
- security-scan: Trivy fs scan + SARIF upload
- native: .NET 8 broker tests on windows-latest