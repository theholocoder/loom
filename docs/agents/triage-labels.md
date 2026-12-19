# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

Edit the right-hand column to match whatever vocabulary you actually use.

## Priority labels

Every accepted issue carries exactly one priority. Priority says when, separate from the type label (`bug`, `enhancement`), which says what.

| Label | Meaning |
| ----- | ------- |
| `P1`  | Next up: a broken core flow, a regression, a data-loss risk, or a blocker for an integration branch. Keep five or fewer open. |
| `P2`  | Planned: wanted soon, not urgent. |
| `P3`  | Someday: a good idea with no plan yet. Stays open, out of the queue. |

The agent queue is `ready-for-agent` and `P1`, then `P2`.

## Triage workflow

Every new issue starts with `needs-triage`. Triage removes that label and leaves the issue in one clear state:

1. **Duplicate or invalid**: close it with a link to the original.
2. **Will never be done**: add `wontfix`, write a one-line reason, close it.
3. **Unclear**: add `needs-info` and ask one specific question. Close it after about two weeks without an answer.
4. **Accepted**: add
   - a priority: `P1`, `P2` or `P3`;
   - a type: `bug` or `enhancement`, plus a platform label (`linux`, `windows`, `macos`) for a bug;
   - who does it:
     - `ready-for-agent` when the issue states what to change and how to check it is done, so an agent needs no questions answered;
     - `ready-for-human` when an agent can't do the work itself: a major design call, real-device testing, or access the agent lacks;
     - `needs-grilling` when it has too many open questions to brief, or needs a decision from the maintainer before any work starts. A grilling session then takes it to a ready state or `wontfix`;
     - nothing yet for an unspecified `P3` idea: it is ready for no one until it is promoted.

When a feature idea is accepted, decide whether it needs a `/spec` and `/tasks` pass before it can be `ready-for-agent`.

Triage in batches, about once a week: `gh issue list --label needs-triage`.
