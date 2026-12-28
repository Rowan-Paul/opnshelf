# ADR 0059: Typecheck with native TypeScript 7

- Status: Accepted

## Context

`pnpm typecheck` runs in the pre-commit hook, in CI and many times per change.
TypeScript 7 is the native port of the compiler and checks the same files in a
fraction of the time. It does not ship the JavaScript compiler API that Nest's
build, ts-node, `@hey-api/openapi-ts` and `scripts/check-api-comments.mjs` load
from `typescript`.

## Decision

The root installs TypeScript 7 as `typescript-7`, an npm alias. The Web, Mobile
and Backend `typecheck` scripts run its `tsc` by path, and CI runs those
scripts. Every workspace keeps `typescript` 5.9 for the tools above, for editors
and for the `packages/api` check.

## Consequences

- Two compilers check Backend: 7 in `typecheck` and 5.9 in `nest build`. A
  disagreement is fixed in the code; both must pass.
- TypeScript 7 removed `baseUrl`. Path aliases are relative to the tsconfig.
- Backend passes `--rootDir ..` to `typecheck` only, because one spec imports
  from `packages/api`. Setting it in `tsconfig.json` would move the build output.
- Remove the alias once Nest, ts-node and the API generator support
  TypeScript 7, and make that the only version.
