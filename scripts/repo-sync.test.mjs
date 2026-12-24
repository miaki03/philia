import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const SCRIPT = join(HERE, 'repo-sync.mjs');
const HOOK_DIR = join(REPO_ROOT, '.githooks');

const BASE_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'Stella Sync Test',
  GIT_AUTHOR_EMAIL: 'stella-sync-test@example.invalid',
  GIT_COMMITTER_NAME: 'Stella Sync Test',
  GIT_COMMITTER_EMAIL: 'stella-sync-test@example.invalid',
};
delete BASE_ENV.STELLA_SYNC_CHECK;
delete BASE_ENV.STELLA_SYNC_INTERNAL_PUSH;
delete BASE_ENV.STELLA_CHECK_MARKER;

function quote(value) {
  return '"' + value.replaceAll('"', '\\"') + '"';
}

function git(cwd, args, options = {}) {
  const { allowFail = false, env = {} } = options;
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...BASE_ENV, ...env },
  });
  if (!allowFail && result.status !== 0) {
    throw new Error('git ' + args.join(' ') + ' failed: ' + (result.stderr || result.stdout || ''));
  }
  return result;
}

function run(cwd, args, env = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...BASE_ENV, ...env },
  });
}

function head(cwd) {
  return git(cwd, ['rev-parse', 'HEAD']).stdout.trim();
}

function commit(repo, file, text, message) {
  writeFileSync(join(repo, file), text, 'utf8');
  git(repo, ['add', '--', file]);
  git(repo, ['commit', '-m', message]);
  return head(repo);
}

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'stella-repo-sync-'));
  const remote = join(base, 'remote.git');
  const work = join(base, 'work');
  const peer = join(base, 'peer');
  git(base, ['init', '--bare', '--initial-branch=main', remote]);
  git(base, ['init', '--initial-branch=main', work]);
  git(work, ['config', 'user.name', BASE_ENV.GIT_AUTHOR_NAME]);
  git(work, ['config', 'user.email', BASE_ENV.GIT_AUTHOR_EMAIL]);
  commit(work, 'README.md', 'v1\n', 'initial');
  git(work, ['remote', 'add', 'origin', remote]);
  git(work, ['push', '-u', 'origin', 'main']);
  git(base, ['clone', '--branch', 'main', remote, peer]);
  git(peer, ['config', 'user.name', BASE_ENV.GIT_AUTHOR_NAME]);
  git(peer, ['config', 'user.email', BASE_ENV.GIT_AUTHOR_EMAIL]);

  const okScript = join(base, 'check-ok.mjs');
  const failScript = join(base, 'check-fail.mjs');
  writeFileSync(
    okScript,
    "import { writeFileSync } from 'node:fs';\nif (process.env.STELLA_CHECK_MARKER) writeFileSync(process.env.STELLA_CHECK_MARKER, 'ran');\n",
    'utf8',
  );
  writeFileSync(
    failScript,
    "import { writeFileSync } from 'node:fs';\nif (process.env.STELLA_CHECK_MARKER) writeFileSync(process.env.STELLA_CHECK_MARKER, 'ran');\nprocess.exit(7);\n",
    'utf8',
  );
  const okCmd = quote(process.execPath) + ' ' + quote(okScript);
  const failCmd = quote(process.execPath) + ' ' + quote(failScript);
  return {
    base,
    remote,
    work,
    peer,
    okCmd,
    failCmd,
    marker: (name) => join(base, name),
    cleanup: () => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  };
}

function withRepo(fn) {
  const repo = setup();
  try {
    return fn(repo);
  } finally {
    repo.cleanup();
  }
}

test('status reports a clean, fully synced worktree as JSON', () => {
  withRepo(({ work }) => {
    const result = run(work, ['status', '--json']);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.state.relation, 'synced');
    assert.equal(report.state.worktree, 'clean');
    assert.equal(report.state.ahead, 0);
    assert.equal(report.state.behind, 0);
    assert.equal(report.state.localHead, report.state.remoteHead);
  });
});

test('verify passes when synced and fails when local is ahead', () => {
  withRepo(({ work }) => {
    const synced = run(work, ['verify', '--json']);
    assert.equal(synced.status, 0, synced.stderr);
    assert.equal(JSON.parse(synced.stdout).verified, true);

    commit(work, 'local.txt', 'local\n', 'local ahead');
    const ahead = run(work, ['verify', '--json']);
    assert.equal(ahead.status, 5);
    const report = JSON.parse(ahead.stdout);
    assert.equal(report.ok, false);
    assert.match(report.error, /未同步/);
  });
});

test('push runs the validation gate, pushes, and verifies local, tracking and remote', () => {
  withRepo(({ work, remote, marker, okCmd }) => {
    const localHead = commit(work, 'feature.txt', 'feature\n', 'feature');
    const markerPath = marker('push-ok.marker');
    const result = run(work, ['push', '--json'], {
      STELLA_SYNC_CHECK: okCmd,
      STELLA_CHECK_MARKER: markerPath,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(markerPath), true, 'validation command must run before push');
    const report = JSON.parse(result.stdout);
    assert.equal(report.action, 'pushed');
    assert.equal(report.gate, 'passed');
    assert.equal(report.verified, true);
    assert.equal(head(remote), localHead);
    assert.equal(git(work, ['rev-parse', 'origin/main']).stdout.trim(), localHead);
    assert.equal(run(work, ['verify']).status, 0);
  });
});

test('failed validation exits 4 and leaves the remote untouched', () => {
  withRepo(({ work, remote, marker, failCmd }) => {
    const remoteBefore = head(remote);
    const localHead = commit(work, 'blocked.txt', 'blocked\n', 'blocked change');
    const markerPath = marker('push-fail.marker');
    const result = run(work, ['sync'], {
      STELLA_SYNC_CHECK: failCmd,
      STELLA_CHECK_MARKER: markerPath,
    });
    assert.equal(result.status, 4);
    assert.match(result.stderr, /验证阀门未通过/);
    assert.equal(existsSync(markerPath), true);
    assert.equal(head(remote), remoteBefore);
    assert.equal(head(work), localHead);
  });
});

test('dirty worktree is rejected before any sync action', () => {
  withRepo(({ work, remote }) => {
    const remoteBefore = head(remote);
    writeFileSync(join(work, 'README.md'), 'dirty\n', 'utf8');
    const result = run(work, ['sync', '--no-check']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /工作树不干净/);
    assert.equal(head(remote), remoteBefore);
  });
});

test('sync fast-forwards when only the remote moved; pull does not run push validation', () => {
  withRepo(({ work, peer, remote, marker, failCmd }) => {
    const peerHead = commit(peer, 'remote.txt', 'remote\n', 'peer commit');
    git(peer, ['push', 'origin', 'main']);
    assert.equal(head(remote), peerHead);
    const markerPath = marker('pull-marker');
    const result = run(work, ['sync', '--json'], {
      STELLA_SYNC_CHECK: failCmd,
      STELLA_CHECK_MARKER: markerPath,
    });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.action, 'pulled');
    assert.equal(report.verified, true);
    assert.equal(head(work), peerHead);
    assert.equal(existsSync(markerPath), false, 'pull must not run the push gate');
  });
});

test('diverged histories stop with exit 3 without merge, rebase, force, or validation', () => {
  withRepo(({ work, peer, remote, marker, okCmd }) => {
    const localHead = commit(work, 'local.txt', 'local\n', 'local commit');
    const peerHead = commit(peer, 'peer.txt', 'peer\n', 'peer commit');
    git(peer, ['push', 'origin', 'main']);
    const markerPath = marker('diverged.marker');
    const result = run(work, ['sync'], {
      STELLA_SYNC_CHECK: okCmd,
      STELLA_CHECK_MARKER: markerPath,
    });
    assert.equal(result.status, 3);
    assert.match(result.stderr, /分叉/);
    assert.equal(head(work), localHead);
    assert.equal(head(remote), peerHead);
    assert.equal(existsSync(markerPath), false);
  });
});

test('pre-push hook allows a normal raw push only after validation', () => {
  withRepo(({ work, remote, marker, okCmd }) => {
    git(work, ['config', 'core.hooksPath', HOOK_DIR]);
    const localHead = commit(work, 'raw.txt', 'raw\n', 'raw push');
    const markerPath = marker('raw-push.marker');
    const result = git(work, ['push', 'origin', 'main'], {
      allowFail: true,
      env: { STELLA_SYNC_CHECK: okCmd, STELLA_CHECK_MARKER: markerPath },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(markerPath), true);
    assert.equal(head(remote), localHead);
  });
});

test('pre-push hook rejects force/non-fast-forward push before validation', () => {
  withRepo(({ work, peer, remote, marker, okCmd }) => {
    git(work, ['config', 'core.hooksPath', HOOK_DIR]);
    commit(work, 'local.txt', 'local\n', 'local commit');
    const peerHead = commit(peer, 'peer.txt', 'peer\n', 'peer commit');
    git(peer, ['push', 'origin', 'main']);
    const markerPath = marker('force.marker');
    const result = git(work, ['push', '--force', 'origin', 'main'], {
      allowFail: true,
      env: { STELLA_SYNC_CHECK: okCmd, STELLA_CHECK_MARKER: markerPath },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /pre-push 阀门拦截非快进\/强推/);
    assert.equal(head(remote), peerHead);
    assert.equal(existsSync(markerPath), false);
  });
});

test('pre-push hook rejects dirty worktree even for a fast-forward raw push', () => {
  withRepo(({ work, remote, marker, okCmd }) => {
    git(work, ['config', 'core.hooksPath', HOOK_DIR]);
    const localHead = commit(work, 'next.txt', 'next\n', 'next');
    writeFileSync(join(work, 'untracked.tmp'), 'x\n', 'utf8');
    const markerPath = marker('dirty-hook.marker');
    const result = git(work, ['push', 'origin', 'main'], {
      allowFail: true,
      env: { STELLA_SYNC_CHECK: okCmd, STELLA_CHECK_MARKER: markerPath },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /工作树不干净/);
    assert.notEqual(head(remote), localHead);
    assert.equal(existsSync(markerPath), false);
  });
});

test('help documents commands and exit codes without touching git', () => {
  const result = run(process.cwd(), ['--help']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /退出码: 0/);
  assert.match(result.stdout, /status/);
  assert.match(result.stdout, /verify/);
});
