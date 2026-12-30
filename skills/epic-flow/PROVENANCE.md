# epic-flow provenance

## Upstream

- status: own

## Sources

| Source | Type | Trust tier | Retrieved | Contribution |
| --- | --- | --- | --- | --- |
| smb374/osnes#90, #105, #106, #107 (process comments) | issue | primary | 2026-12-30 | the six steps, the commit split, and the fix cap |
| smb374/osnes#91, #94, #113, #138 (closing reports) | issue | primary | 2026-12-30 | the closing report, the decision unit, and the gaps in the old text |
| smb374/osnes PR #143 | pull request | primary | 2026-12-30 | the finish step |
| `implement-flow`, `agent-handoff`, `pr-review` | skill | primary | 2026-12-30 | the snapshot script, the reviewer briefs, and caller mode |

## Decisions

| Decision | Evidence | Status |
| --- | --- | --- |
| Class: workflow-process. Shape: inline guidance, because each run needs every step | the process comments | adopted |
| User-only, because the flow pushes, posts, and closes issues | the sibling flow skills | adopted |
| The settings of an Epic live in one comment | user decision: the skill holds the process, and the issues, designs, and repo docs hold the settings | rejected |
| The brief sets the number of commits, with no fixed limit | #94 took three commits against a limit of two | adopted |
| Each fix gets a re-review of the failed axes | #138 closed with no second review | adopted |
| The review of the whole PR is offered, and the user decides | user decision | adopted |
| One PR is the default, and more than one is allowed | user decision | adopted |
| Baseline and trigger tests | user decision: this is a new workflow | rejected |

## Coverage and gaps

| Dimension | Status | Next retrieval action |
| --- | --- | --- |
| Behavior in a real run | partial | read the transcript of the first Epic that uses the skill |
| An Epic with more than one PR | partial | review the PR rules after the first such Epic |
