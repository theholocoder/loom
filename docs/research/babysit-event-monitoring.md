# Research: can Babysit be told of changes instead of polling?

Babysit polls the Forge today. This note asks whether `gh`, `glab` or an MCP server can push Merge request and pipeline changes to Loom instead, and whether that would be better.

Researched 2026-12-19, against `gh` 2.108.0 (2.106.0 installed here), `glab` 1.140.0 and GitLab 19.8.0-pre. Paths with no host are files in this repo.

**Changed since:** the interval while CI is pending went from 1 minute to 30 seconds. The figures below are for 1 minute. At 30 seconds, the CI-pending costs double: 240 GitHub points, or at least 720 GitLab requests, an hour per Merge request. The quota then covers about 20 on GitHub and 6 on GitLab.com Free with CI pending at once.

---

## TL;DR

- **GitHub: yes, since `gh` 2.105.0** (2026-11-18). `gh event listen` holds a stream open and prints an event when a pull request changes. It is real push, needs no public endpoint and uses the user's own `gh` login, so it fits [ADR 0002](../adr/0002-forge-access-through-user-cli-login.md). It is a waitlisted preview, for github.com only, with no replay and gaps in what it reports.
- **GitLab: no.** Every `glab` "live" or "wait" command polls, every 3 to 5 seconds. GitLab has a WebSocket API behind its own UI, but `glab` doesn't expose it and it has no subscription for Merge request comments.
- **MCP: no.** Neither GitHub's nor GitLab's MCP server offers subscriptions.
- **Would it beat polling?** On GitHub, yes for delay, and modestly for cost. Loom polls every 1 or 3 minutes at 2 points of a 5,000-point hourly quota, so quota isn't a problem today. The 2-minute quiet window, not the poll, is most of the wait for feedback.
- **Recommendation:** keep polling as the source of truth. On github.com, optionally add `gh event listen` as a wake-up that calls the existing `pollNow`, and poll less often while it is attached. Wait for the preview to open up before building it, unless the delay bothers you now. Leave GitLab as it is.

---

## 1. What Babysit does today

| Question | Answer | Source |
|---|---|---|
| Interval | 1 minute while CI is pending, otherwise 3 minutes. Counted from the end of the last poll, per Session. | `apps/client/src/main/sessions/babysit.ts` L9–10, `armNextPoll` |
| Backoff | None. A failed poll marks the badge stale and is retried at the same interval. | `babysit.ts`, `poll` |
| Extra polls | When a Merge request is linked, when the watch is turned back on, when the Environment connects, when the window gets the focus, and after a merge or a thread reply or resolve in Loom. | `babysit.ts`, `sessionsChanged`, `followSwitch`; `apps/client/src/main/loom.ts` L175, L643–645, L703–712; `apps/client/src/renderer/App.tsx` L115–119 |
| Quiet window | 2 minutes after the latest new feedback before the Session is told. Approvals, CI passing, and a merge or close skip it. | `babysit.ts` L11, `takeIn`, `flush` |
| GitHub read | 1 `gh api graphql` process, 1 request. | `apps/client/src/main/projects/merge-request-activity.ts`, `GITHUB_QUERY`, `readGitHub` |
| GitLab read | 5 `glab` processes at once (`mr view`, `user`, `notes`, `discussions`, `approvals`), then 1 for the pipeline's jobs if there is a pipeline. | same file, `readGitLab`, `readGitLabCi` |
| Several Sessions | One independent timer and read per watched Session. Nothing is batched or shared. | `babysit.ts`, `nextPolls` |
| Unfocused | Polling goes on: the timers are in the main process and nothing checks the focus. | `babysit.ts`; `apps/client/src/main/clock.ts` |
| Closed | Nothing is watched. Closing the window quits Loom. State is saved, and the next connection polls every Merge request and reports what is new since. | `apps/client/src/main/index.ts` L222; `babysit.ts`, `load`; `loom.ts` L175 |

It reports reviews and comments from others, failed checks, conflicts, a branch that must be brought up to date, approvals, CI passing, and merged or closed. Each poll also refreshes the list of checks and the unresolved review threads.

So the belief in the question is right: Loom polls, every 1 or 3 minutes.

### Cost, measured

I ran Loom's own query on three of this repo's pull requests, adding `rateLimit { cost }`. Each cost **2 points** and took 0.5 to 0.6 s. The GraphQL quota is [5,000 points an hour per user](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api).

| Per watched Merge request | CI pending (60 polls/h) | Otherwise (20 polls/h) |
|---|---|---|
| GitHub points an hour | 120 (2.4% of the quota) | 40 (0.8%) |
| GitHub processes an hour | 60 | 20 |
| GitLab requests and processes an hour, at least | 360 | 120 |
| Most Merge requests before the quota runs out, GitHub | about 41 | about 125 |
| Same, GitLab.com Free ([5,000 an hour](https://docs.gitlab.com/user/gitlab_com/rate_limits/)) | about 13 | about 41 |

These ignore the agents' own `gh` and `glab` calls, which use the same quota. The GitLab figures are computed from the code, with one request per process, and weren't measured.

GitLab.com Free also allows only [100 API requests a minute](https://docs.gitlab.com/user/gitlab_com/rate_limits/). Focusing the window polls every Merge request at once, so about 17 watched ones would exceed it (17 × 6 = 102).

### Delay, computed

| News | Average now | Worst now | With push |
|---|---|---|---|
| Merged, closed or approved, no CI pending | 1.5 min | 3 min | seconds |
| A comment or review, no CI pending | 3.5 min | 5 min | about 2 min |
| A failed check, the last to finish | 2.5 min | 3 min | about 2 min |

The last two include the 2-minute quiet window, which push doesn't remove.

## 2. `gh`

| Command | Push? | Notes |
|---|---|---|
| `gh pr checks --watch` | No. Polls every 10 s by default. | `gh pr checks --help`; [checks.go](https://github.com/cli/cli/blob/trunk/pkg/cmd/pr/checks/checks.go) |
| `gh run watch` | No. Polls every 3 s by default. | Its own help says "This command polls the run" and points to `gh event listen`. |
| `gh webhook forward` | Yes, over a WebSocket. | [For testing only](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/using-the-github-cli-to-forward-webhooks-for-testing), "not supported for use in production environments". It creates a webhook on the repository, and only one person per repository can use it at a time. Ruled out. |
| **`gh event listen`** | **Yes**, over server-sent events. | See below. |

### `gh event listen`

Added in [2.105.0](https://github.com/cli/cli/releases/tag/v2.105.0) on top of [GitHub Event Streams](https://docs.github.com/en/integrations/how-tos/using-github-event-streams). `gh event listen --resource <pull request URL> --event <types> --follow` prints one JSON line per event until it is stopped.

**What it covers**, against what Babysit reports:

| Babysit needs | Event | Covered |
|---|---|---|
| Reviews, approvals, review comments | `review.submitted` | Yes |
| Conversation comments | `comment.created` | Since [2.108.0](https://github.com/cli/cli/releases/tag/v2.108.0) (2026-12-16). The docs page still says these produce no events. |
| Merged or closed | `state.changed` | Yes |
| A push | `head.changed` | Yes |
| Checks | `check_suite.status.changed` | Only a suite completing. Commit statuses aren't covered, and there is no "all checks done" event. |
| Conflicts | `merge_conflict` | Late: GitHub looks for conflicts only once someone views or requests the pull request. |
| Branch behind its target | none | No |
| A thread resolved, a check started | none | No |

**Limits**, from the [docs](https://docs.github.com/en/integrations/how-tos/using-github-event-streams) and the [CLI's preview notes](https://github.com/cli/cli/blob/trunk/docs/event-listen-preview.md):

- Public preview, with a waitlist approved per account. Others get a 403. GitHub may make breaking changes at short notice. No general availability date is given.
- github.com only: not GitHub Enterprise Server or GHE.com.
- One pull request per subscription, 100 active subscriptions per token, each expiring after 24 hours. With `--resource`, `gh` creates it again by itself.
- No replay. Anything that happens before the stream attaches or while it reconnects is lost. `gh` prints `Listening for events.` on stderr each time it attaches, which is the moment to read the pull request.
- Events can repeat or arrive out of order, and say only that something changed. Loom would still run its read after each one.
- Read access to the pull request is enough.

**This machine's account looks enabled.** `GET /event-subscriptions` answered 200 with an empty list, where the docs say an account that isn't enabled gets a 403. I didn't open a stream, because that creates a subscription on GitHub.

## 3. `glab`

No command pushes, up to 1.140.0 (2026-12-15).

| Command | What it does | Source |
|---|---|---|
| `glab ci status --live`, `--wait` | Polls every 3 s, reading the pipeline and its jobs each time. | [status.go](https://gitlab.com/gitlab-org/cli/-/blob/main/internal/commands/ci/status/status.go) |
| `glab ci view` | Polls every 5 s, in a full-screen UI. | [view.go](https://gitlab.com/gitlab-org/cli/-/blob/main/internal/commands/ci/view/view.go) |
| `glab mr subscribe` | Turns on GitLab's own notifications for the user. Sends nothing to the terminal. | [mr_subscribe.go](https://gitlab.com/gitlab-org/cli/-/blob/main/internal/commands/mr/subscribe/mr_subscribe.go) |

There is no `glab mr` command that watches. The only recent addition is watching a pipeline by its URL ([1.136.0](https://gitlab.com/gitlab-org/cli/-/releases/v1.136.0)), which polls too.

## 4. The Forges' APIs

**GitHub**

- **Webhooks** need a public URL and rights to add a hook to the repository. Loom has neither.
- **[Events API](https://docs.github.com/en/rest/activity/events):** polling, and "not built to serve real-time use cases": from 30 seconds to 6 hours late.
- **[Notifications API](https://docs.github.com/en/rest/activity/notifications):** polling, and works only with a classic personal access token.
- **Conditional requests:** a 304 [costs no quota](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api). Checked here on a pull request, its reviews and its check runs: 304, with the used count unchanged by a repeat. It applies to REST. Replacing Loom's one GraphQL query would take several REST calls, so several processes, to save a quota that isn't short.
- **Batching GraphQL:** reading 1, 5 and 10 pull requests in one query cost 2, 10 and 21 points and took 0.7, 0.7 and 0.9 s. It saves processes, not quota.

**GitLab**

- **Webhooks** need the [Maintainer or Owner role](https://docs.gitlab.com/user/project/integrations/webhooks/) and a URL GitLab can reach.
- **GraphQL subscriptions** run over a WebSocket at `/-/cable`. The server [accepts a bearer token](https://gitlab.com/gitlab-org/gitlab/-/blob/master/app/channels/application_cable/connection.rb), in the code since November 2023. [The list](https://gitlab.com/gitlab-org/gitlab/-/blob/master/app/graphql/types/subscription_type.rb) has the merge status, approvals and pipeline status (`ciPipelineStatusUpdated`, marked an experiment). Note events fire [only for issues](https://gitlab.com/gitlab-org/gitlab/-/blob/master/app/models/note.rb) (`trigger_note_subscription?`), so **comments on a Merge request have none**. GitLab calls the whole area ["a work-in-progress"](https://docs.gitlab.com/development/real_time/). Loom would need its own WebSocket client and the user's token, which ADR 0002 rules out.
- **ETag caching** [serves GitLab's own UI endpoints](https://docs.gitlab.com/development/polling/). I found no promise about the public API.

## 5. MCP

- **The protocol can push.** The [2026-07-28 revision](https://modelcontextprotocol.io/specification/latest/changelog) replaced `resources/subscribe` with `subscriptions/listen`, and there is an [Events extension](https://modelcontextprotocol.io/extensions/events/overview) in beta.
- **GitHub's server doesn't.** It declares its capabilities without subscriptions, on purpose ([server.go](https://github.com/github/github-mcp-server/blob/main/pkg/github/server.go) L109–116), and the 2.x release notes I read mention no events.
- **GitLab's server doesn't.** Its [tools](https://docs.gitlab.com/user/model_context_protocol/mcp_server_tools/) are request and response, and its [base class](https://gitlab.com/gitlab-org/gitlab/-/blob/master/lib/api/mcp/base.rb) handles no subscription method.
- **Claude Code** can wake on [MCP events](https://code.claude.com/docs/en/mcp) (beta, 2.1.345 or later) and [channels](https://code.claude.com/docs/en/channels) (research preview). MCP events need an interactive terminal session, and channels have no GitHub or GitLab source built in. Both wake one agent, where Babysit has to work for every agent and update Loom's own state.

## 6. Relays

A relay gives webhooks a public URL. [smee.io](https://smee.io/) says it is "not designed for production use", and its channels have no authentication: whoever has the URL sees the payloads, which would include private code review. Hosting one means a Loom server, which [ADR 0006](../adr/0006-no-loom-server.md) rejected, and every repository would still need a webhook.

## 7. Comparison

| | Polling today | `gh event listen` plus a slow poll | GitLab WebSocket | Webhooks and a relay |
|---|---|---|---|---|
| Delay before Loom knows | up to 1 or 3 min | seconds, or the slow poll for gaps | seconds, no comments | seconds |
| Quota an hour, idle | 40 points | 8 points, plus 2 per event | not measured | about nothing |
| Processes | 20 to 60 short ones an hour | 1 held per pull request, plus 4 to 20 short ones | 1 connection | 1 connection |
| Setup for the user | none | waitlist, `gh` 2.105.0 or newer | none | a webhook per repository |
| Rights | read | read | read | admin or Maintainer |
| Works on | every host | github.com | GitLab | depends on the host |
| Covers all Babysit reports | yes | yes, through the slow poll | no | not checked |

The second column assumes a poll every 15 minutes, or every 3 while CI is pending. These intervals are a proposal, not something measured.

## 8. Recommendation

**Keep polling, and treat `gh event listen` as an optional wake-up on github.com.** It can't replace the poll: it has no replay, misses commit statuses and a branch that has fallen behind, and works only for approved accounts.

If it is built:

1. Run one `gh event listen --follow` per watched pull request, in the Project's Environment, through the bridge's existing channels.
2. On each `Listening for events.` and on each event, call `pollNow`. It already merges calls that arrive during a read, and feedback already seen isn't reported twice, so repeated events are harmless.
3. While the listener is attached, poll every 15 minutes, or every 3 while CI is pending. Return to today's intervals as soon as it exits or is refused.
4. Don't offer it for GitLab, GitHub Enterprise Server or an older `gh`.

**What it gains**, per pull request, before event reads:

- Idle: 20 polls an hour become 4, so 40 points become 8 (−80%).
- CI pending: 60 become 20, so 120 points become 40 (−67%).
- A merge or an approval is seen in seconds instead of 1.5 minutes on average.
- A comment reaches the agent in about 2 minutes instead of 3.5.

**What it costs:** a long-lived process per pull request, a second code path to test, and a dependency on a preview API that can change without much notice. Since the quota isn't short, the delay is the only strong reason. I'd wait for general availability, or at least the end of the waitlist.

**Cheaper improvements, whatever is decided:**

- Shorten the quiet window if feedback feels slow. It costs no requests, but comments from one review may arrive in two batches.
- On GitLab, read `user` once instead of at every poll: 6 processes become 5 (−17%).
- On GitLab, spread out the polls made when the window gets the focus, to stay under 100 requests a minute on GitLab.com Free.

## 9. Not verified

- `gh event listen` itself: I didn't run it. Its real delay is known only from [one user's report](https://github.com/orgs/community/discussions/211595) of about 2 seconds for a review.
- Whether holding a stream costs quota, and how many can be open at once. Neither is documented.
- Whether `gh` 2.106 can already receive `comment.created`. The CLI doesn't check event names, so probably.
- Anything on a real GitLab: `glab` isn't installed here, so §1's GitLab costs come from the code and §3 and §4 from GitLab's source.
- The GitLab WebSocket with a token from `glab`. The server code accepts bearer tokens, but I didn't connect.
