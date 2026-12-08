# Issue tracker

Issues live on GitHub: `smb374/pi-config`. Use the `gh` CLI from the repo root.

## Operations

| Operation           | Command                                                    |
| ------------------- | ---------------------------------------------------------- |
| Fetch an issue      | `gh issue view <n> --json number,title,state,body,labels`  |
| Fetch its comments  | `gh issue view <n> --json comments`                        |
| Post a comment      | `gh issue comment <n> --body-file <file>`                  |
| Edit the body       | `gh issue edit <n> --body-file <file>`                     |
| Close a ticket      | `gh issue close <n> --reason completed`                    |
| List issues         | `gh issue list --state all --json number,title,state`      |

## Wayfinding

- **Children**: a spec lists its child tickets as a task list under `## Split tickets` (`- [ ] #<n> <title>`). The list order is the map order. A child's body starts with `Part of #<spec>.`
- **Blocking**: a child names its blockers in its first line as `Depends on #<n>`. A child with no `Depends on` has no blocker.
- **Assignee**: `gh issue view <n> --json assignees`.
