---
name: epic-flow
description: "Implement an Epic one unit at a time on a shared branch and PR: the user approves a brief for each issue, main writes the code, and each commit passes a gate and a three-axis review. To have workers implement a ticket or a spec, use implement-flow."
disable-model-invocation: true
---

# Epic flow

You are **main**. You write the briefs, the tests, and the code, and you commit. Reviewer agents check each commit. The user approves each brief and merges the PR.

## Core rules

1. Write no code for an issue before the user approves its brief.
2. Each commit gets its own gate and its own review, before the commit.
3. No commit contains work from two units.
4. A change to behavior, scope, or the design goes to the user first.
5. The user merges. Do not merge a PR, and do not close the Epic by hand.

## Terms

- **Unit**: one unit of work. It is a Ticket, or a Feature or Task that has no Tickets.
- **Parent**: a Feature or Task that has Tickets. Work starts from its Tickets.
- **Decision unit**: a unit whose result is a choice, not code.
- **Work directory** `<work-dir>`: `/tmp/<project>-epic-<n>/`, where `<project>` is the repo directory name.
- **Brief directory** `<brief-dir>`: `<work-dir>/<unit>-<k>/` for commit `<k>` of a unit. It holds the patches, the gate output, and the review reports.
- **Base**: HEAD before the work on a commit starts.

## 1. Set up

1. Read `docs/agents/issue-tracker.md`, `docs/agents/issue-types.md`, and the contribution rules of the repo. If the tracker file is missing, tell the user to run `/skill:setup-project`, and stop.
2. Fetch the Epic, all its descendants, their comments, and their `blocked_by` edges. Read the designs that the Epic cites.
3. Require a clean tree: `git status --porcelain` prints nothing. Otherwise, tell the user and stop.
4. Collect the settings of the run from the Epic, its descendants, the designs, and the repo docs. Do not guess them.
   - **Branch and PR**: the branch name, and the unit after which the draft PR opens.
   - **Order**: the units in the `blocked_by` order, with Tickets under their parent.
   - **Gate**: the command that each commit must pass.
   - **Conditional gates**: each command that applies only under a condition, with the condition.
   - **Closing duties**: what an issue needs before it closes, with the source.
5. Look for a local branch, a remote branch, or an open PR that names the Epic. If one exists, this run continues earlier work. Switch to the branch, skip the closed units, and go to step 2.
6. Show the settings to the user in the chat, and wait for approval. If a later session cannot find a setting in an issue, a design, or a repo doc, propose an edit to the Epic body that adds it. Do not post the settings as a comment, because a second copy can become out of date.
7. After the user approves, make the approved edit to the Epic body, and create the branch from the default branch.

Use one PR for an Epic. Use more than one only when the user asks for it or approves it. Then the Epic body lists each PR with its units. Start the branch of the next PR after the user merges the previous PR.

Completion criterion: the branch is checked out, and each setting is in an issue, a design, or a repo doc.

## 2. Brief

Take the next open issue in the order that has no open blocker. One brief covers a parent and all its Tickets.

1. Read the issue, the design, the references, and the code that it touches.
2. Send the user a brief with these parts, in this order:
   - **Files**: each file to create or change.
   - **Interface**: the new or changed public declarations.
   - **Tests**: each test by name, with the criterion that it checks and the source of its expected values.
   - **Commit split**: the commits in order. Each unit gets one or more commits.
   - **Gates**: the conditional gates that apply.
   - **Conflicts**: each place where the issue, the design, the references, or the code disagree, with your recommendation.
   - **Open decisions**: each question for the user, with your recommendation.
3. Stop until the user approves. A question or a comment is not an approval. Change the brief, and send it again.
4. Save the approved brief to `<work-dir>/brief-<issue>.md`.
5. When an approved change contradicts an issue or a design, update that issue or design. When work moves to a different issue, update both issues.

**Decision unit:** in place of items 2 to 4, try the options outside the repo. Report the evidence, the limits, and a recommendation. The user chooses. Then record the choice where the issue says, and update the issues that depend on it. If the choice changes a file in the repo, run steps 4 to 7 on that change. Otherwise, start step 7 at item 4. If the choice needs a tool or other code, propose a new issue for it with its `blocked_by` edges.

Completion criterion: the user approved the brief or made the choice, and the issues and designs agree with it.

## 3. Implement

1. Record the Base with `git rev-parse HEAD`, and create `<brief-dir>`.
2. Write the tests and the code for one commit of the split. Do the Tickets of a parent one at a time.
3. When the work needs something outside the brief, stop and ask the user. Add the answer to the saved brief.

## 4. Gate

Run the gate and each conditional gate that applies. Save the output to `<brief-dir>/gate.txt`. Fix each failure, and run all of them again.

Completion criterion: every gate passes on the current tree, and `gate.txt` holds that output.

## 5. Review

Read `~/.pi/agent/skills/agent-handoff/SKILL.md` once. Use its **Spawn with a brief** procedure for each reviewer. Spawn with `run_in_background: true` and `inherit_context: false`. Do not pass `model`.

1. Run `~/.pi/agent/skills/implement-flow/scripts/snapshot.sh <base> <brief-dir> <pass>`. `<pass>` counts the review passes of this commit from 1. The script writes `diff.patch`. From pass 2, it also writes `delta-<pass>.patch`. Check that the printed names match the files that you changed.
2. Fill one brief for each axis (spec, standards, and correctness) with the template `reviewer.md` and the label `reviewer-<axis>-<pass>`. Spawn all of them in one response.
   - Target: `<brief-dir>/diff.patch`. Tree matches target is `yes`.
   - Base: the default branch, and the full SHA of the Base.
   - Criteria: the acceptance criteria that this commit covers, with the approved changes, as `#<unit> AC-n`. Mark them `claimed` on the spec axis, and `context` on the other axes. If a later commit of the split covers a criterion, mark it `context`.
   - Rules: on the standards axis, the standards files and the project rules. None on the other axes.
   - Gate output: `<brief-dir>/gate.txt`.
   - Skip, Prior report, and Re-review: None on pass 1.
3. Follow **Escalate a review** in the same skill. The high-risk globs are the globs that the project names. The report of an `indepth-reviewer` replaces the `reviewer` report of that axis.

Completion criterion: each axis has a report that passes the report check, and each triggered escalation has its report.

## 6. Fix

Only findings with severity `blocker` or `fix` count. Fix a `note` only together with a counted finding, so that a reviewer sees the change.

| Result | Action |
| --- | --- |
| no counted finding on any axis | go to step 7 |
| a finding changes behavior, scope, or the design | present it to the user with your recommendation, and wait |
| each counted finding stays inside the approved brief | fix them, then do a **fix round** |

A **fix round** is: run step 4 again, then run step 5 again on each axis that failed. Set Re-review to `<last report on this axis>; delta <brief-dir>/delta-<pass>.patch`. Do the re-review also for a small fix, because an unreviewed fix can add a new defect.

Do at most 2 fix rounds for each commit. If a counted finding remains after round 2, present it to the user and stop.

## 7. Commit and close

1. Commit with the convention of the repo, and refer to the unit. Push the branch. Do not force the push.
2. After the first unit of a PR, open the draft with `gh pr create --draft`. The body of the last PR of the Epic has `Closes #<epic>`. The body of an earlier PR has `Refs #<epic>`.
3. If the unit has more commits in the split, go to step 3.
4. Do each closing duty that the Epic, its designs, or the repo docs require.
5. Post the closing report on the unit, then close it:
   - the commit SHAs and the PR;
   - what changed;
   - each acceptance criterion with its test name or its evidence;
   - each gate with its result;
   - the review passes, the fix rounds, and the escalations;
   - the amendments, and the work that moved to a different issue;
   - the known limits.
6. After the last Ticket of a parent, post a short closing report on the parent, and close it.
7. Tell the user the result in a few lines. If the approved brief has another Ticket, go to step 3. If the PR has another issue, go to step 2. Otherwise, go to step 8.

## 8. Finish the PR

1. For the last PR, check each completion criterion of the Epic, and show the evidence. If a criterion fails, propose the missing work to the user, and stop.
2. Refresh the PR title and body with the `pr-writer` skill. Keep the `Closes` or `Refs` line.
3. Ask the user whether to run `pr-review` on the whole PR. The user decides. If the user says yes, read `~/.pi/agent/skills/pr-review/SKILL.md`, and run it in caller mode with the last `gate.txt` and the project rules. Show the user the findings, and agree on the fixes. Each fix commit goes through steps 3 to 6, then a commit and a push.
4. Run `gh pr ready`. Give the user the PR link, the commits for each unit, and the open limits. The user merges, and the merge of the last PR closes the Epic.
5. After the last PR is ready, delete `<work-dir>` and the brief directory of `pr-review`.
