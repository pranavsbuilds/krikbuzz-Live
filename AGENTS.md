---
description: Strict milestone-gated test, commit, and pre-push system test workflow
---

# Milestone-Gated Execution Workflow

When implementing a multi-milestone plan in this repository:

1. **One milestone at a time:** Complete milestones strictly in order. Do **not** begin the next milestone until all tests (and relevant typecheck/lint checks) for the current milestone pass with zero failures.
2. **Never bypass a failing gate:** Do not skip, weaken, or defer failing milestone tests to later milestones. Fix the failure and re-run until green.
3. **Commit after each passing milestone:** As soon as a milestone's exit gate passes, create a focused git commit referencing that milestone before starting the next one.
4. **Final complete system test before push:** Do **not** push completed milestones to the remote repository until a full system test pass succeeds (`npm test`, `npm run typecheck`, `npm run lint`, `npm run build`, and any E2E/contract tests for the feature), followed by a final commit if needed and then `git push`.
5. **Log problems faced, solutions, and trade-offs:** Whenever a notable engineering, build, free-tier/infra, or rate-limit problem is discovered or solved, add a numbered entry under `docs/problem_faced/<NNN>-<slug>.md` (following `docs/problem_faced/README.md`) documenting the problem, root cause, solution, and trade-offs, and update the index table.

# Planning Workflow

When creating an implementation plan:

1. **Never include `User Review Required` or `Open Questions` sections (or `WARNING` callouts for unresolved items) in the plan artifact.**
2. **Ask first in chat:** Before drafting the plan, disclose any ambiguities, trade-offs, breaking test impacts, or open decisions directly in the chat and wait for the user's answers.
3. **Draft only after alignment:** Only create or update the implementation plan artifact once all open questions and review items have been resolved.

