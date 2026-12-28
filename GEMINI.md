---
description: Workspace rules for automatically pushing to Git and deploying zahya-cf without asking for confirmation.
---

# Zahya Workspace Preferences

## Always Git Push & Deploy Without Asking

After completing changes in `c:\sdsaas` or `c:\sdsaas\zahya-cf`:

1. **Verify first:** Inside `c:\sdsaas\zahya-cf`, run `npm run typecheck`, `npm test`, `npm run build`, and `node --experimental-strip-types scripts/verify-zernio-dm.mjs` (or all checks covering the edited files) and confirm zero failures.
2. **Always `git push` without asking:** Check `git -C c:\sdsaas status -s` to verify only intended files are included (never secrets or unrelated artifacts), stage, commit with a concise descriptive message, and run `git -C c:\sdsaas push`.
3. **Always `npx wrangler deploy` without asking:** Deploy updates in `c:\sdsaas\zahya-cf` via `npx wrangler deploy` once checks pass, and include the commit hash, Worker Version ID, and exact check results in the final reply.
