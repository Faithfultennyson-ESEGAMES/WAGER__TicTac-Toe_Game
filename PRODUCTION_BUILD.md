# Production build alignment — 2026-11-02

This repository tracks the verified game source used on the WagerBet production server. The production Docker image uses Node.js 22.23.4 and installs runtime dependencies from the committed lockfile.

Build from the repository root using:

```sh
docker build -f Dockerfile.production -t wagerbet-tictac:release .
```

Non-secret production configuration: MAX_TURNS=30.

Runtime credentials, signed webhook settings, session tokens and private environment files must remain in the deployment secret store, **not** Git. Configuration is supplied when launching the container.

For native replay games, the parent launcher must independently accept votes for the same 60-second decision window; the server buffer is for finalization, never extra votes. The ESEGAMES demo launcher change is tracked separately from this game repository.