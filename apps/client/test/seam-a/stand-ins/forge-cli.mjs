import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

const [scriptPath, ...args] = process.argv.slice(2);
const script = JSON.parse(readFileSync(scriptPath, 'utf8'));
appendFileSync(`${scriptPath}.log`, JSON.stringify(args) + '\n');
appendFileSync(`${scriptPath}.cwd`, process.cwd() + '\n');

const hostname = args[args.indexOf('--hostname') + 1];
if (args[0] === '--version') {
  process.stdout.write(script.version ?? `${basename(scriptPath, '.json')} 1.134.0 ()\n`);
} else if (args[0] === 'auth' && args[1] === 'status' && args.includes('--hostname') && script.authStatus?.[hostname]) {
  const { stdout = '', stderr = '', exitCode } = script.authStatus[hostname];
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exit(exitCode);
} else if (args[0] === 'repo' && args[1] === 'view') {
  const { stdout = '', stderr = '', exitCode = 0 } = script.repoView ?? { exitCode: 1, stderr: 'fatal: not a git repository' };
  process.stdout.write(typeof stdout === 'string' ? stdout : JSON.stringify(stdout));
  process.stderr.write(stderr);
  process.exit(exitCode);
} else if (args[0] === 'auth' && args[1] === 'status' && args.includes('--hostname')) {
  if (script.signedInHosts.includes(hostname)) {
    process.stdout.write(`${hostname}\n  ✓ Logged in to ${hostname} account octocat\n`);
  } else {
    process.stderr.write(`You are not logged into any accounts on ${hostname}\n`);
    process.exit(1);
  }
} else if (args[0] === 'auth' && args[1] === 'status') {
  const gitlab = basename(scriptPath, '.json') === 'glab';
  const user = script.viewer ?? 'octocat';
  const lines = [
    ...(script.expiredHosts ?? []).map((host) =>
      gitlab
        ? `${host}\n  x ${host}: api call failed: GET https://${host}/api/v4/user: 401 {message: 401 Unauthorized}\n`
        : `${host}\n  X Failed to log in to ${host} account ${user} (keyring)\n  - The token in keyring is invalid.\n  - To re-authenticate, run: gh auth login -h ${host}\n`,
    ),
    ...script.signedInHosts.map((host) =>
      gitlab ? `${host}\n  ✓ Logged in to ${host} as ${user} (/home/me/.config/glab-cli/config.yml)\n  ✓ Token found: ****\n` : `${host}\n  ✓ Logged in to ${host} account ${user} (keyring)\n  - Active account: true\n`,
    ),
  ];
  if (lines.length === 0) {
    process.stderr.write(gitlab ? 'No GitLab instances have been authenticated with glab.\n' : 'You are not logged into any GitHub hosts. To log in, run: gh auth login\n');
    process.exit(1);
  }
  (gitlab ? process.stderr : process.stdout).write(lines.join(''));
} else if (args[0] === 'api' && args[1] === 'graphql' && args.some((a) => /^query=.*(review-requested:@me|reviewRequestedMergeRequests|is:issue is:open|assigneeUsernames)/.test(a))) {
  if (script.mineFails) {
    process.stderr.write(`${script.mineFails}\n`);
    process.exit(1);
  }
  const gitlab = basename(scriptPath, '.json') === 'glab';
  const issues = args.some((a) => /^query=.*(is:issue is:open|assigneeUsernames)/.test(a));
  const ofHost = (items) => (items ?? []).filter((m) => (m.host ?? script.signedInHosts[0]) === hostname);
  const variable = (name) => args.find((a, at) => (args[at - 1] === '-f' || args[at - 1] === '-F') && a.startsWith(`${name}=`))?.slice(name.length + 1);
  const size = script.minePageSize ?? 100;
  const page = (alias, all, as) => {
    if (variable(alias) !== 'true') return {};
    const from = Number(variable(`${alias}After`) ?? 0);
    const next = from + size;
    return { [alias]: { pageInfo: { hasNextPage: next < all.length, endCursor: next < all.length ? String(next) : null }, nodes: all.slice(from, next).map(as) } };
  };
  const mine = ofHost(script.mine);
  const listed = issues
    ? page('assigned', ofHost(script.mineIssues), gitlab ? asGitLabIssue : asGitHubIssue)
    : Object.fromEntries(
        [
          ['authored', 'authored'],
          ['assigned', 'assigned'],
          ['reviewRequested', 'review-requested'],
        ].flatMap(([alias, role]) => Object.entries(page(alias, mine.filter((m) => m.roles.includes(role)), gitlab ? asGitLabMine : asGitHubMine))),
      );
  const profile = `https://${script.profileHost ?? hostname}/${script.viewer ?? 'octocat'}`;
  const data = !gitlab ? { viewer: { url: profile }, ...listed } : issues ? { currentUser: { webUrl: profile }, ...listed } : { currentUser: { webUrl: profile, ...listed } };
  process.stdout.write(JSON.stringify({ data }));
} else if (args[0] === 'issue' && args[1] === 'list') {
  const search = args.includes('--search') ? args[args.indexOf('--search') + 1].toLowerCase() : '';
  const limit = Number(args[args.findIndex((a) => a === '--limit' || a === '--per-page') + 1]);
  const issues = (script.issues ?? []).filter((i) => (i.state ?? 'open') === 'open' && (!search || `${i.title}\n${i.body}`.toLowerCase().includes(search))).slice(0, limit);
  const json =
    basename(scriptPath, '.json') === 'glab'
      ? issues.map((i) => ({ id: 9000 + i.number, iid: i.number, title: i.title, description: i.body, state: 'opened', web_url: i.url }))
      : issues.map((i) => ({ number: i.number, title: i.title, body: i.body, url: i.url }));
  process.stdout.write(JSON.stringify(json));
} else if (args[0] === 'api' && args[1] === 'graphql' && !script.offline && args.some((a) => /^query=.*read: (timelineItems|reviewThreads)/.test(a))) {
  const item = args.some((a) => /^query=.*pullRequest\(number/.test(a)) ? 'pullRequest' : 'issue';
  const found = (item === 'issue' ? script.issues : script.mergeRequests)?.find((i) => String(i.number) === fieldValue('number'));
  const comments = (found?.comments ?? [])
    .filter((c) => !c.system)
    .map((c) => ({ __typename: 'IssueComment', body: c.body, url: c.url ?? `${found.url}#issuecomment-${c.id}`, createdAt: c.createdAt ?? '2026-11-01T00:00:00Z', author: c.author ? { login: c.author } : null }));
  const allReviews = (found?.reviews ?? []).map((review) => ({ __typename: 'PullRequestReview', ...asReview(review) }));
  const reviews = allReviews.filter((review) => !review.comments.nodes.length || review.comments.nodes.some((c) => !c.replyTo));
  const timeOf = (node) => node.createdAt ?? node.submittedAt ?? node.commit?.committedDate ?? '';
  const nodes = [...comments, ...reviews, ...(found?.timeline ?? [])].sort((a, b) => timeOf(a).localeCompare(timeOf(b)));
  if (found?.timelineFails === 'partly') nodes.push(null);
  const written = allReviews.flatMap((review) => review.comments.nodes);
  const roots = written.filter((c) => !c.replyTo || !written.some((other) => other.url === c.replyTo.url));
  const threads = roots.map((root) => {
    const comments = [root, ...written.filter((c) => c.replyTo?.url === root.url)];
    return { comments: { pageInfo: { hasNextPage: comments.length > 100 }, nodes: comments.slice(0, 100) } };
  });
  if (found?.timelineFails === 'refused') {
    process.stdout.write(JSON.stringify({ data: { repository: null } }));
    process.stderr.write('gh: Resource protected by organization SAML enforcement.\n');
    process.exit(1);
  }
  const onThreads = args.some((a) => /^query=.*read: reviewThreads/.test(a));
  if (found?.timelineFails === 'all' || (found?.timelineFails === 'threads' && onThreads) || (found?.timelineFails === 'older' && args.some((a) => a.startsWith('before=')))) {
    process.stderr.write('gh: Something went wrong\n');
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ data: { repository: { [item]: found ? { updatedAt: found.updatedAt, read: latestOf(onThreads ? threads : nodes) } : null } } }));
  if (found?.timelineFails === 'partly') {
    process.stderr.write('gh: Resource protected by organization SAML enforcement.\n');
    process.exitCode = 1;
  }
} else if (args[0] === 'api' && !script.offline && /\/(issues|merge_requests)\/\d+\/resource_(label|milestone|state)_events$/.test(args[1])) {
  const [, item, number, kind] = /\/(issues|merge_requests)\/(\d+)\/resource_(\w+)_events$/.exec(args[1]);
  const found = (item === 'issues' ? script.issues : script.mergeRequests)?.find((i) => String(i.number) === number);
  if (found?.resourceEventsFail) {
    process.stderr.write('500 Internal Server Error\n');
    process.exit(1);
  }
  printGitLabPage(found?.resourceEvents?.[kind] ?? []);
} else if (args[0] === 'api' && !script.offline && /\/issues\/\d+\/discussions$/.test(args[1])) {
  const number = /\/issues\/(\d+)\//.exec(args[1])[1];
  const found = (script.issues ?? []).find((i) => String(i.number) === number);
  if (!found) {
    process.stderr.write('404 Not found\n');
    process.exit(1);
  }
  const discussions = (found.comments ?? []).map((c) => ({
    id: `d${c.id}`,
    individual_note: !c.replies,
    notes: [c, ...(c.replies ?? [])].map((note) => asNote({ createdAt: '2026-11-01T00:00:00Z', ...note })),
  }));
  printGitLabPage(discussions, (_, at) => !found.comments[at].hidden);
} else if (args[0] === 'api' && /^(repos\/[^/]+\/[^/]+|projects\/[^/]+)\/issues\/\d+$/.test(args[1])) {
  const number = Number(/\/issues\/(\d+)$/.exec(args[1])[1]);
  const found = (script.issues ?? []).find((i) => i.number === number || i.transferredFrom === number);
  const glab = basename(scriptPath, '.json') === 'glab';
  if (!found) {
    process.stderr.write(glab ? '404 Not found\n' : 'gh: Not Found (HTTP 404)\n');
    process.exit(1);
  }
  const { title, body, url, state = 'open', labels = [], author = 'octocat', createdAt = '2026-11-01T00:00:00Z', comments = [], pullRequest = false } = found;
  const counted = comments.filter((c) => !c.system).length;
  process.stdout.write(
    JSON.stringify(
      glab
        ? { id: 9000 + number, iid: number, title, description: body, state: state === 'open' ? 'opened' : 'closed', labels, author: { username: author }, created_at: createdAt, user_notes_count: counted, web_url: url }
        : { number: found.number, title, body, state, labels: labels.map((name, n) => ({ id: n + 1, name })), user: { login: author }, created_at: createdAt, comments: counted, html_url: url, ...(pullRequest ? { pull_request: { html_url: url } } : {}) },
    ),
  );
} else if (args[0] === 'api' && script.offline) {
  process.stderr.write('error connecting to the Forge\n');
  process.exit(1);
} else if (args[0] === 'api' && args[1] === 'graphql' && args.some((a) => a.includes('dequeuePullRequest'))) {
  const found = script.mergeRequests.find((m) => `PR_${m.number}` === fieldValue('id'));
  if (!found?.queued || found.cancelRefusal) {
    process.stderr.write(`${found?.cancelRefusal ?? 'GraphQL: The pull request is not in the merge queue'}\n`);
    process.exit(1);
  }
  found.queued = false;
  writeFileSync(scriptPath, JSON.stringify(script));
  process.stdout.write(JSON.stringify({ data: {} }));
} else if (args[0] === 'api' && /\/repository\/commits\/[^/]+$/.test(args[1])) {
  const sha = args[1].split('/').at(-1);
  const pipeline = (script.mergeRequests ?? []).map((m) => m.pipeline).find((p) => p?.sha === sha);
  process.stdout.write(JSON.stringify({ id: sha, parent_ids: pipeline?.parents ?? [] }));
} else if (args[0] === 'api' && /\/merge_requests\/\d+\/merge$/.test(args[1])) {
  const found = mergeRequestIn(args[1]);
  const auto = args.includes('auto_merge=true');
  appendFileSync(`${scriptPath}.bodies`, JSON.stringify(fieldValue('squash_commit_message')) + '\n');
  if (fieldValue('sha') !== (found.oid ?? 'commit-1')) {
    process.stderr.write('409 SHA does not match HEAD of source branch\n');
    process.exit(1);
  }
  if (found.mergeRefusal || (auto && !['waiting_for_resource', 'preparing', 'pending', 'running', 'success'].includes(found.pipeline?.status))) {
    process.stderr.write(`${found.mergeRefusal ?? '405 Method Not Allowed'}\n`);
    process.exit(1);
  }
  if (auto && found.pipeline.status !== 'success') found.autoMerge = true;
  else found.state = 'merged';
  writeFileSync(scriptPath, JSON.stringify(script));
  process.stdout.write('{}');
} else if (args[0] === 'api' && args[1] === 'graphql' && args.some((a) => a.startsWith('query=mutation'))) {
  const query = args.find((a) => a.startsWith('query='));
  const id = args.find((a) => a.startsWith('thread=')).slice('thread='.length);
  const thread = (script.mergeRequests ?? []).flatMap((m) => m.threads ?? []).find((t) => t.id === id);
  if (!thread) {
    process.stderr.write(`GraphQL: Could not resolve to a node with the global id of '${id}'\n`);
    process.exit(1);
  }
  if (query.includes('resolveReviewThread')) thread.resolved = true;
  else thread.comments.push({ author: script.viewer ?? 'octocat', body: fieldValue('body') });
  writeFileSync(scriptPath, JSON.stringify(script));
  process.stdout.write(JSON.stringify({ data: {} }));
} else if (args[0] === 'api' && /\/merge_requests\/\d+\/discussions\/[^/?]+(\/notes)?$/.test(args[1])) {
  const [, id, notes] = /\/discussions\/([^/?]+)(\/notes)?$/.exec(args[1]);
  const thread = (mergeRequestIn(args[1])?.threads ?? []).find((t) => t.id === id);
  if (!thread) {
    process.stderr.write('404 Not found\n');
    process.exit(1);
  }
  if (notes) thread.comments.push({ author: script.viewer ?? 'octocat', body: fieldValue('body') });
  else thread.resolved = true;
  writeFileSync(scriptPath, JSON.stringify(script));
  process.stdout.write('{}');
} else if (args[0] === 'api' && args[1] === 'graphql' && args.some((a) => a.includes('mergeabilityChecks'))) {
  if (script.mergeChecksUnsupported) {
    process.stderr.write("Field 'mergeabilityChecks' doesn't exist on type 'MergeRequest'\n");
    process.exit(1);
  }
  const { conflicts, behind, conflictCheck, requestedChanges } = (script.mergeRequests ?? []).find((m) => String(m.number) === fieldValue('iid'));
  const check = (identifier, failed) => ({ identifier, status: failed ? 'FAILED' : 'SUCCESS' });
  const mergeStatusEnum = conflicts === undefined ? 'UNCHECKED' : conflicts ? 'CANNOT_BE_MERGED' : 'CAN_BE_MERGED';
  const conflict = { identifier: 'CONFLICT', status: conflictCheck ?? (conflicts === undefined ? 'CHECKING' : conflicts ? 'FAILED' : 'SUCCESS') };
  process.stdout.write(JSON.stringify({ data: { project: { mergeRequest: { mergeStatusEnum, mergeabilityChecks: [conflict, check('NEED_REBASE', behind), check('REQUESTED_CHANGES', requestedChanges?.length)] } } } }));
} else if (args[0] === 'api' && args[1] === 'graphql') {
  const number = args.find((a) => a.startsWith('number=')).slice('number='.length);
  const found = (script.mergeRequests ?? []).find((m) => String(m.number) === number);
  process.stdout.write(JSON.stringify({ data: { viewer: { login: script.viewer ?? 'octocat' }, repository: { autoMergeAllowed: !!found?.autoMergeAllowed, pullRequest: found ? asPullRequest(found) : null } } }));
} else if (args[0] === 'api' && args.some((a) => /\/pulls\/\d+\/files(\?|$)/.test(a))) {
  const number = /\/pulls\/(\d+)\/files/.exec(args.find((a) => /\/pulls\/\d+\/files/.test(a)))[1];
  const found = (script.mergeRequests ?? []).find((m) => String(m.number) === number);
  if (!found) {
    process.stderr.write('gh: Not Found (HTTP 404)\n');
    process.exit(1);
  }
  process.stdout.write(JSON.stringify((found.files ?? []).slice(0, perPage())));
} else if (args[0] === 'api' && /\/merge_requests\/\d+$/.test(args[1])) {
  process.stdout.write(JSON.stringify(asCli(mergeRequestIn(args[1]))));
} else if (args[0] === 'api' && args[1] === 'user') {
  process.stdout.write(JSON.stringify({ username: script.viewer ?? 'octocat' }));
} else if (args[0] === 'api' && !script.offline && /\/issues\/\d+\/notes\?/.test(args[1])) {
  const number = /\/issues\/(\d+)\//.exec(args[1])[1];
  const comments = script.issues.find((i) => String(i.number) === number).comments ?? [];
  const notes = comments.flatMap((c) => [c, ...(c.replies ?? [])]).map((note) => asNote({ createdAt: '2026-11-01T00:00:00Z', ...note }));
  process.stdout.write(JSON.stringify(notes.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id).slice(0, perPage())));
} else if (args[0] === 'api' && /\/merge_requests\/\d+\/notes(\?|$)/.test(args[1])) {
  const found = mergeRequestIn(args[1]);
  process.stdout.write(JSON.stringify((found.comments ?? []).map(asNote)));
} else if (args[0] === 'api' && /\/merge_requests\/\d+\/discussions(\?|$)/.test(args[1])) {
  const found = mergeRequestIn(args[1]);
  const single = (found.comments ?? []).map((c) => ({ id: `d${c.id}`, individual_note: !c.path && !c.replies, notes: [c, ...(c.replies ?? [])].map(asNote) }));
  printGitLabPage([...single, ...(found.threads ?? []).map(asDiscussion)]);
} else if (args[0] === 'api' && /\/merge_requests\/\d+\/approvals$/.test(args[1])) {
  const found = mergeRequestIn(args[1]);
  process.stdout.write(JSON.stringify({ ...(found.approvalsLeft === undefined ? {} : { approvals_left: found.approvalsLeft }), approved_by: (found.approvedBy ?? []).map((username) => ({ user: { username } })) }));
} else if (args[0] === 'api' && /\/merge_requests\/\d+\/cancel_merge_when_pipeline_succeeds$/.test(args[1])) {
  cancelAutoMerge(mergeRequestIn(args[1]));
} else if (args[0] === 'pr' && args[1] === 'merge' && args.includes('--disable-auto')) {
  cancelAutoMerge((script.mergeRequests ?? []).find((m) => String(m.number) === args[2]));
} else if (args[0] === 'api' && /\/merge_requests\/\d+\/reviewers$/.test(args[1])) {
  const found = mergeRequestIn(args[1]);
  if (found.reviewersUnreadable) {
    process.stderr.write('500 Internal Server Error\n');
    process.exit(1);
  }
  process.stdout.write(JSON.stringify((found.reviewers ?? []).map((username) => ({ user: { username }, state: (found.requestedChanges ?? []).includes(username) ? 'requested_changes' : 'unreviewed' }))));
} else if (args[0] === 'api' && /\/merge_requests\/\d+\/commits(\?|$)/.test(args[1])) {
  const found = mergeRequestIn(args[1]);
  process.stdout.write(JSON.stringify(Array.from({ length: found.commits ?? 1 }, (_, i) => ({ id: `commit-${i + 1}` }))));
} else if (args[0] === 'api' && /\/merge_requests\/\d+\/diffs(\?|$)/.test(args[1])) {
  const found = mergeRequestIn(args[1]);
  process.stdout.write(JSON.stringify((found.diffs ?? []).slice(0, perPage())));
} else if (args[0] === 'api' && /\/pipelines\/\d+\/jobs(\?|$)/.test(args[1])) {
  const id = /\/pipelines\/(\d+)\/jobs/.exec(args[1])[1];
  const found = (script.mergeRequests ?? []).find((m) => String(m.pipeline?.id) === id);
  const { projectId, jobsUnreadable } = found?.pipeline ?? {};
  if (jobsUnreadable || (projectId !== undefined && !args[1].startsWith(`projects/${projectId}/`))) {
    process.stderr.write('404 Not found\n');
    process.exit(1);
  }
  const failed = (found?.pipeline.failedJobs ?? []).map((job) => ({ id: job.id, name: job.name, status: 'failed', web_url: job.url }));
  const jobs = found?.pipeline.jobs?.map((job) => ({ id: job.id, name: job.name, status: job.status, web_url: job.url }));
  process.stdout.write(JSON.stringify(jobs ?? [{ id: 1, name: 'lint', status: 'success', web_url: 'https://ci/lint' }, ...failed]));
} else if ((args[0] === 'pr' || args[0] === 'mr') && args[1] === 'list' && script.listFails) {
  process.stderr.write(`${script.listFails}\n`);
  process.exit(1);
} else if ((args[0] === 'pr' || args[0] === 'mr') && args[1] === 'list') {
  const flag = args[0] === 'pr' ? '--head' : '--source-branch';
  const branch = args[args.indexOf(flag) + 1];
  const listed = (script.mergeRequests ?? []).filter((m) => m.branch === branch && (m.state ?? 'open') === 'open');
  process.stdout.write(JSON.stringify(listed.map(asCli)));
} else if ((args[0] === 'pr' || args[0] === 'mr') && args[1] === 'merge') {
  const found = (script.mergeRequests ?? []).find((m) => String(m.number) === args[2]);
  const head = args[args.indexOf(args[0] === 'pr' ? '--match-head-commit' : '--sha') + 1];
  if (!found) {
    process.stderr.write(args[0] === 'pr' ? `GraphQL: Could not resolve to a PullRequest with the number of ${args[2]}.\n` : '404 Not Found\n');
    process.exit(1);
  }
  if (found.mergeRefusal) {
    if (found.offlineAfterRefusal) writeFileSync(scriptPath, JSON.stringify({ ...script, offline: true }));
    process.stderr.write(`${found.mergeRefusal}\n`);
    process.exit(1);
  }
  if (head !== (found.oid ?? 'commit-1')) {
    process.stderr.write(args[0] === 'pr' ? 'GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)\n' : 'ERROR: 409 Conflict: SHA does not match HEAD of source branch\n');
    process.exit(1);
  }
  const bodyFile = args.indexOf('--body-file');
  if (bodyFile > 0) appendFileSync(`${scriptPath}.bodies`, JSON.stringify(readFileSync(args[bodyFile + 1], 'utf8')) + '\n');
  if (args.includes('--auto') && found.behind === 'hidden') found.autoMerge = true;
  else if (found.mergeLater) found.queued = true;
  else found.state = 'merged';
  writeFileSync(scriptPath, JSON.stringify(script));
  process.stdout.write(args[0] === 'pr' ? `✓ Squashed and merged pull request #${found.number}\n` : `✓ Merged!\n`);
} else if ((args[0] === 'pr' || args[0] === 'mr') && args[1] === 'view') {
  const found = (script.mergeRequests ?? []).find((m) => String(m.number) === args[2]);
  if (!found) {
    process.stderr.write(args[0] === 'pr' ? `GraphQL: Could not resolve to a PullRequest with the number of ${args[2]}.\n` : '404 Not Found\n');
    process.exit(1);
  }
  process.stdout.write(JSON.stringify(asCli(found)));
} else {
  process.stderr.write(`forge CLI stand-in: unscripted command ${JSON.stringify(args)}\n`);
  process.exit(1);
}

function asGitHubMine({ number, url, repository, title, draft = false, author = 'octocat', createdAt = '2026-11-01T00:00:00Z', updatedAt = createdAt, checks, approved = false, changesRequested = false, conflicts = false, branch = `branch-${number}`, fromFork = false }) {
  return {
    number,
    url,
    title,
    isDraft: draft,
    createdAt,
    updatedAt,
    author: { login: author },
    repository: { nameWithOwner: repository },
    reviewDecision: changesRequested ? 'CHANGES_REQUESTED' : approved ? 'APPROVED' : 'REVIEW_REQUIRED',
    mergeable: conflicts ? 'CONFLICTING' : 'MERGEABLE',
    headRefName: branch,
    isCrossRepository: fromFork,
    commits: { nodes: [{ commit: { statusCheckRollup: checks ? { state: checks } : null } }] },
  };
}

function asGitLabMine({ number, url, repository, title, draft = false, author = 'octocat', createdAt = '2026-11-01T00:00:00Z', updatedAt = createdAt, checks, approved = false, changesRequested = false, conflicts = false, branch = `branch-${number}`, fromFork = false }) {
  return { iid: String(number), webUrl: url, title, draft, createdAt, updatedAt, author: { username: author }, project: { fullPath: repository }, approved, conflicts, sourceBranch: branch, sourceProjectId: fromFork ? 2 : 1, targetProjectId: 1, headPipeline: checks ? { status: checks } : null, reviewers: { nodes: [{ mergeRequestInteraction: { reviewState: 'UNREVIEWED' } }, { mergeRequestInteraction: null }, ...(changesRequested ? [{ mergeRequestInteraction: { reviewState: 'REQUESTED_CHANGES' } }] : [])] } };
}

function asGitHubIssue({ number, url, repository, title, author = 'octocat', createdAt = '2026-11-01T00:00:00Z', updatedAt = createdAt, labels = [], milestone }) {
  return { number, url, title, createdAt, updatedAt, author: { login: author }, repository: { nameWithOwner: repository }, labels: { nodes: labels.map((name) => ({ name })) }, milestone: milestone ? { title: milestone } : null };
}

function asGitLabIssue({ number, url, repository, title, author = 'octocat', createdAt = '2026-11-01T00:00:00Z', updatedAt = createdAt, labels = [], milestone }) {
  return { iid: String(number), webUrl: url, title, createdAt, updatedAt, author: { username: author }, reference: `${repository}#${number}`, labels: { nodes: labels.map((title) => ({ title })) }, milestone: milestone ? { title: milestone } : null };
}

function cancelAutoMerge(found) {
  if (found.cancelRefusal) {
    process.stderr.write(`${found.cancelRefusal}\n`);
    process.exit(1);
  }
  if (found.mergeDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, found.mergeDelayMs);
  found.autoMerge = false;
  writeFileSync(scriptPath, JSON.stringify(script));
}

function printGitLabPage(all, visible = () => true) {
  const [page, size] = args.includes('--method') ? [Number(fieldValue('page')), Number(fieldValue('per_page'))] : [1, 100];
  const pages = Math.max(1, Math.ceil(all.length / size));
  if (script.issues?.some((i) => i.timelineFails === 'older') && page > 1 && page < pages) {
    process.stderr.write('500 Internal Server Error\n');
    process.exit(1);
  }
  if (args.includes('--include')) process.stdout.write(`HTTP/2.0 200 OK\nX-Page: ${page}\r\nX-Total-Pages: ${pages}\r\n\r\n`);
  process.stdout.write(JSON.stringify(all.filter((item, at) => at >= (page - 1) * size && at < page * size && visible(item, at))));
}

function latestOf(all) {
  const given = (name) => args.some((a) => a.startsWith(`${name}=`));
  const end = given('before') ? Number(fieldValue('before')) : all.length;
  const from = Math.max(0, end - (given('size') ? Number(fieldValue('size')) : 100));
  return { pageInfo: { hasPreviousPage: from > 0, startCursor: String(from) }, nodes: all.slice(from, end) };
}

function perPage() {
  return Number(/[?]per_page=(\d+)/.exec(args.join(' '))?.[1] ?? 20);
}

function fieldValue(name) {
  const at = args.findIndex((a, i) => (args[i - 1] === '-f' || args[i - 1] === '-F') && a.startsWith(`${name}=`));
  const value = args[at].slice(name.length + 1);
  return args[at - 1] === '-F' && value.startsWith('@') ? readFileSync(value.slice(1), 'utf8') : value;
}

function asCli({ number, url, branch, state = 'open', conflicts, behind, pipeline, title = `Merge request ${number}`, draft = false, author = 'octocat', target = 'main', description = '', reviewers = [], oid = 'commit-1', autoMerge = false, updatedAt }) {
  return basename(scriptPath, '.json') === 'glab'
    ? { id: 5000 + number, iid: number, updated_at: updatedAt, web_url: url, sha: oid, title, description, draft, author: { username: author }, reviewers: reviewers.map((username) => ({ username })), source_branch: branch, target_branch: target, state: state === 'open' ? 'opened' : state, has_conflicts: conflicts ?? false, merge_when_pipeline_succeeds: autoMerge, detailed_merge_status: mergeStatusOf(conflicts, behind, { conflicts: 'conflict', behind: 'need_rebase', hidden: 'not_approved', unknown: 'unchecked', clean: 'mergeable' }), head_pipeline: pipeline ? { id: pipeline.id, status: pipeline.status, sha: pipeline.sha ?? oid, ...(pipeline.ref ? { ref: pipeline.ref } : {}), ...(pipeline.projectId === undefined ? {} : { project_id: pipeline.projectId }) } : null }
    : { number, url, headRefName: branch, state: state.toUpperCase() };
}

function mergeStatusOf(conflicts, behind, names) {
  if (conflicts) return names.conflicts;
  if (behind === 'hidden') return names.hidden;
  if (behind) return names.behind;
  return conflicts === undefined && behind === undefined ? names.unknown : names.clean;
}

function mergeRequestIn(path) {
  const number = /\/merge_requests\/(\d+)(\/|$)/.exec(path)[1];
  return (script.mergeRequests ?? []).find((m) => String(m.number) === number);
}

function asNote({ id, author, body, path, line, system = false, createdAt }) {
  return { id, body, system, author: { username: author }, ...(createdAt ? { created_at: createdAt } : {}), ...(path ? { type: 'DiffNote', position: { new_path: path, new_line: line } } : { type: null }) };
}

/** A scripted review thread as GitLab's discussions API returns it: its notes numbered from 1000 unless they say. */
function asDiscussion({ id, path, line, side = 'new', resolved = false, canResolve = true, general = false, comments }, at) {
  const position = general ? undefined : side === 'old' ? { old_path: path, new_path: path, old_line: line ?? null, new_line: null } : { old_path: path, new_path: path, old_line: null, new_line: line ?? null };
  return {
    id,
    individual_note: false,
    notes: comments.map((c, n) => ({ id: c.id ?? 1000 + at * 100 + n, body: c.body, system: false, author: { username: c.author }, ...(c.createdAt ? { created_at: c.createdAt } : {}), type: 'DiffNote', position, resolvable: canResolve, resolved })),
  };
}

function asThread({ id, path, line, side = 'new', outdated = false, resolved = false, canResolve = true, changesRequested = false, code, comments }) {
  return {
    id,
    isResolved: resolved,
    isOutdated: outdated,
    path,
    line: outdated ? null : (line ?? null),
    originalLine: line ?? null,
    diffSide: side === 'old' ? 'LEFT' : 'RIGHT',
    viewerCanResolve: canResolve,
    comments: { nodes: comments.map((c, n) => ({ body: c.body, url: c.url ?? `https://github.com/thread/${id}#${n}`, createdAt: c.createdAt ?? null, diffHunk: code === undefined ? '@@ -1,1 +1,1 @@' : `@@ -1,1 +1,1 @@\n${side === 'old' ? '-' : '+'}${code}`, author: c.author ? { login: c.author } : null, pullRequestReview: changesRequested && n === 0 ? { state: 'CHANGES_REQUESTED' } : { state: 'COMMENTED' } })) },
  };
}

function rollupOf(checks) {
  if (checks.some((c) => (c.context ? c.state === 'PENDING' : (c.status ?? 'COMPLETED') !== 'COMPLETED'))) return 'PENDING';
  return checks.some((c) => (c.context ? c.state !== 'SUCCESS' : c.conclusion === 'FAILURE')) ? 'FAILURE' : 'SUCCESS';
}

function asReview(r) {
  return {
    databaseId: r.id,
    state: r.state,
    body: r.body ?? '',
    url: r.url,
    submittedAt: r.submittedAt ?? null,
    author: r.author ? { login: r.author } : null,
    comments: { nodes: (r.comments ?? []).map((c) => ({ state: r.state === 'PENDING' ? 'PENDING' : 'SUBMITTED', path: c.path, line: c.line ?? null, originalLine: c.originalLine ?? null, body: c.body, url: c.url, createdAt: c.createdAt ?? null, author: r.author ? { login: r.author } : null, replyTo: c.replyTo ? { url: c.replyTo } : null })) },
  };
}

function asPullRequest({ number, url, branch, state = 'open', reviews = [], comments = [], threads = [], checks = [], conflicts, behind, oid = 'commit-1', rollupState, title = `Merge request ${number}`, draft = false, author = 'octocat', target = 'main', commits = 1, additions = 0, deletions = 0, changedFiles = 0, description = '', reviewers = [], autoMerge = false, queued = false, reviewDecision = null, updatedAt = null }) {
  return {
    reviewDecision,
    updatedAt,
    isInMergeQueue: queued,
    id: `PR_${number}`,
    number,
    url,
    title,
    body: description,
    autoMergeRequest: autoMerge ? { enabledAt: '2026-11-01T00:00:00Z' } : null,
    reviewRequests: { nodes: reviewers.map((name) => ({ requestedReviewer: name.includes('/') ? { __typename: 'Team', combinedSlug: name } : { __typename: 'User', login: name } })) },
    isDraft: draft,
    headRefName: branch,
    baseRefName: target,
    author: author ? { login: author } : null,
    additions,
    deletions,
    changedFiles,
    totalCommits: { totalCount: commits },
    state: state.toUpperCase(),
    mergeable: conflicts === undefined ? 'UNKNOWN' : conflicts ? 'CONFLICTING' : 'MERGEABLE',
    mergeStateStatus: mergeStatusOf(conflicts, behind, { conflicts: 'DIRTY', behind: 'BEHIND', hidden: 'BLOCKED', unknown: 'UNKNOWN', clean: 'CLEAN' }),
    reviews: latestOf(reviews.map(asReview)),
    comments: { nodes: comments.map((c) => ({ databaseId: c.id, body: c.body, url: c.url, createdAt: c.createdAt ?? null, author: c.author ? { login: c.author } : null })) },
    reviewThreads: { nodes: threads.map(asThread) },
    commits: {
      nodes: [
        {
          commit: {
            oid,
            statusCheckRollup: checks.length
              ? { state: rollupState ?? rollupOf(checks), contexts: { nodes: checks.map((c) => (c.context ? { __typename: 'StatusContext', context: c.context, state: c.state, targetUrl: c.url ?? null, createdAt: c.createdAt ?? '2026-11-01T00:00:00Z' } : { __typename: 'CheckRun', databaseId: c.id, name: c.name, status: c.status ?? 'COMPLETED', conclusion: c.conclusion ?? null, detailsUrl: c.url ?? null })) } }
              : null,
          },
        },
      ],
    },
  };
}
