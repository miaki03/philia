#!/usr/bin/env node
/**
 * Stella repository sync and verification.
 *
 * Deterministic gates live here instead of in prose:
 * - never force-push, never merge diverged histories;
 * - fetch before deciding direction, fast-forward only when behind;
 * - run the validation command before pushing;
 * - re-check the real remote after validation and after push;
 * - pre-push hook rejects dirty worktrees, deletions and non-fast-forward pushes.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';

const EXIT = Object.freeze({
  OK: 0,
  USAGE: 1,
  STATE: 2,
  DIVERGED: 3,
  GATE: 4,
  SYNC: 5,
});

class SyncError extends Error {
  constructor(exitCode, message, hint = null) {
    super(message);
    this.name = 'SyncError';
    this.exitCode = exitCode;
    this.hint = hint;
  }
}

const ZERO_OID = /^0+$/;

function git(args, options = {}) {
  const { cwd = process.cwd(), allowFail = false, env = {}, input } = options;
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    input,
    env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0' },
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) {
    if (allowFail) return result;
    throw new SyncError(EXIT.SYNC, '无法启动 git: ' + result.error.message);
  }
  if (result.status !== 0 && !allowFail) {
    const detail = (result.stderr || result.stdout || '').trim();
    throw new SyncError(
      EXIT.SYNC,
      'git ' + args.join(' ') + ' 失败（exit ' + String(result.status) + '）' + (detail ? ': ' + detail : ''),
    );
  }
  return result;
}

function out(result) {
  return (result.stdout || '').trim();
}

function short(oid) {
  return typeof oid === 'string' ? oid.slice(0, 10) : '(none)';
}

function repoRoot(cwd = process.cwd()) {
  const result = git(['rev-parse', '--show-toplevel'], { cwd, allowFail: true });
  if (result.status !== 0) {
    throw new SyncError(EXIT.STATE, '当前目录不是 git 工作树: ' + cwd);
  }
  return out(result);
}

function currentBranch(root) {
  const result = git(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: root, allowFail: true });
  if (result.status !== 0 || out(result) === '') {
    throw new SyncError(EXIT.STATE, 'HEAD 处于 detached 状态；同步脚本只操作有 upstream 的命名分支');
  }
  return out(result);
}

function upstreamInfo(root, branch) {
  const remoteResult = git(['config', '--get', 'branch.' + branch + '.remote'], { cwd: root, allowFail: true });
  const mergeResult = git(['config', '--get', 'branch.' + branch + '.merge'], { cwd: root, allowFail: true });
  const remote = out(remoteResult);
  const merge = out(mergeResult);
  if (remoteResult.status !== 0 || mergeResult.status !== 0 || remote === '' || merge === '') {
    throw new SyncError(
      EXIT.STATE,
      '当前分支 ' + branch + ' 没有配置 upstream',
      '先建立跟踪关系，例如: git branch --set-upstream-to=origin/main ' + branch,
    );
  }
  if (remote === '.') {
    throw new SyncError(EXIT.STATE, '当前分支跟踪本地仓库，不是可同步的远端分支');
  }
  if (!merge.startsWith('refs/heads/')) {
    throw new SyncError(EXIT.STATE, '不支持的 upstream merge ref: ' + merge);
  }
  return { remote, remoteBranch: merge.slice('refs/heads/'.length) };
}

function dirtyFiles(root) {
  const result = git(['status', '--porcelain=v1', '--untracked-files=normal'], { cwd: root });
  return out(result).split(/\r?\n/).filter(Boolean);
}

function requireClean(root) {
  const dirty = dirtyFiles(root);
  if (dirty.length > 0) {
    throw new SyncError(
      EXIT.STATE,
      '工作树不干净（' + String(dirty.length) + ' 项），拒绝同步',
      '先提交、暂存或清理变更；脚本不会替你 stash、覆盖或自动提交。当前项: ' + dirty.slice(0, 5).join(' | '),
    );
  }
}

function fetchRemote(root, remote) {
  const result = git(['fetch', '--prune', remote], { cwd: root, allowFail: true });
  if (result.status !== 0) {
    throw new SyncError(
      EXIT.SYNC,
      '抓取远端失败: ' + (result.stderr || result.stdout || '').trim(),
      '确认网络/SSH/凭据可用后重试；未修改本地分支。',
    );
  }
}

function remoteHead(root, remote, branch) {
  const ref = 'refs/heads/' + branch;
  const result = git(['ls-remote', '--heads', remote, ref], { cwd: root, allowFail: true });
  if (result.status !== 0) {
    throw new SyncError(EXIT.SYNC, '读取远端引用失败: ' + (result.stderr || result.stdout || '').trim());
  }
  const matches = out(result).split(/\r?\n/).filter(Boolean).map((line) => line.split(/\s+/));
  const hit = matches.find((parts) => parts[1] === ref);
  if (!hit) {
    throw new SyncError(EXIT.STATE, '远端不存在分支 ' + remote + '/' + branch);
  }
  return hit[0];
}

function resolveCommit(root, ref) {
  const result = git(['rev-parse', '--verify', ref + '^{commit}'], { cwd: root, allowFail: true });
  if (result.status !== 0) {
    throw new SyncError(EXIT.STATE, '无法解析提交: ' + ref);
  }
  return out(result);
}

function aheadBehind(root, upstreamRef) {
  const result = git(['rev-list', '--left-right', '--count', 'HEAD...' + upstreamRef], { cwd: root });
  const parts = out(result).split(/\s+/).map(Number);
  if (parts.length !== 2 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
    throw new SyncError(EXIT.SYNC, '无法计算 ahead/behind: ' + out(result));
  }
  return { ahead: parts[0], behind: parts[1] };
}

function hookStatus(root) {
  const hookFile = resolve(root, '.githooks', 'pre-push');
  if (!existsSync(hookFile)) return 'not-applicable';
  const configuredResult = git(['config', '--get', 'core.hooksPath'], { cwd: root, allowFail: true });
  const configured = out(configuredResult);
  if (configured === '') return 'missing';
  const actual = resolve(root, configured);
  const expected = resolve(root, '.githooks');
  const rel = relative(expected, actual);
  return rel === '' ? 'installed' : 'missing';
}

function ensureLocalHook(root) {
  const hookFile = resolve(root, '.githooks', 'pre-push');
  if (!existsSync(hookFile)) return;
  if (hookStatus(root) === 'installed') return;
  git(['config', '--local', 'core.hooksPath', '.githooks'], { cwd: root });
  console.error('[repo-sync] 已启用本地 .githooks/pre-push 阀门');
}

function collectState(root) {
  const branch = currentBranch(root);
  const { remote, remoteBranch } = upstreamInfo(root, branch);
  fetchRemote(root, remote);
  const localHead = resolveCommit(root, 'HEAD');
  const trackingRef = remote + '/' + remoteBranch;
  const trackingHead = resolveCommit(root, trackingRef);
  const actualHead = remoteHead(root, remote, remoteBranch);
  const dirty = dirtyFiles(root);
  const counts = aheadBehind(root, trackingRef);
  let relation;
  if (actualHead !== trackingHead) relation = 'remote-changed';
  else if (counts.ahead > 0 && counts.behind > 0) relation = 'diverged';
  else if (counts.ahead > 0) relation = 'ahead';
  else if (counts.behind > 0) relation = 'behind';
  else relation = 'synced';
  return {
    root,
    branch,
    remote,
    remoteBranch,
    trackingRef,
    localHead,
    trackingHead,
    remoteHead: actualHead,
    ahead: counts.ahead,
    behind: counts.behind,
    relation,
    dirty,
    hooks: hookStatus(root),
  };
}

function publicState(state) {
  return {
    root: state.root,
    branch: state.branch,
    remote: state.remote,
    remoteBranch: state.remoteBranch,
    localHead: state.localHead,
    remoteHead: state.remoteHead,
    ahead: state.ahead,
    behind: state.behind,
    relation: state.relation,
    worktree: state.dirty.length === 0 ? 'clean' : 'dirty',
    dirtyCount: state.dirty.length,
    hooks: state.hooks,
  };
}

function printState(state, json) {
  const payload = publicState(state);
  if (json) {
    console.log(JSON.stringify({ ok: state.relation !== 'remote-changed' && state.dirty.length === 0, command: 'status', state: payload }, null, 2));
    return;
  }
  console.log('repo:      ' + state.root);
  console.log('branch:    ' + state.branch + ' -> ' + state.remote + '/' + state.remoteBranch);
  console.log('local:     ' + short(state.localHead));
  console.log('remote:    ' + short(state.remoteHead));
  console.log('relation:  ' + state.relation + ' (ahead ' + String(state.ahead) + ', behind ' + String(state.behind) + ')');
  console.log('worktree:  ' + (state.dirty.length === 0 ? 'clean' : 'dirty (' + String(state.dirty.length) + ')'));
  console.log('hooks:     ' + state.hooks);
}

function validationCommand(options) {
  const fromCli = typeof options.check === 'string' && options.check.trim() !== '' ? options.check.trim() : null;
  const fromEnv = typeof process.env.STELLA_SYNC_CHECK === 'string' && process.env.STELLA_SYNC_CHECK.trim() !== '' ? process.env.STELLA_SYNC_CHECK.trim() : null;
  return fromCli || fromEnv || 'pnpm check';
}

function runValidation(root, options) {
  if (options.noCheck) {
    console.error('[repo-sync] 警告: 显式 --no-check，跳过验证阀门');
    return;
  }
  const command = validationCommand(options);
  console.error('[repo-sync] 验证阀门: ' + command);
  const startedAt = Date.now();
  const result = spawnSync(command, {
    cwd: root,
    shell: true,
    encoding: 'utf8',
    stdio: 'pipe',
    env: { ...process.env, STELLA_SYNC_GATE: '1' },
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) {
    throw new SyncError(EXIT.GATE, '验证命令无法启动: ' + result.error.message);
  }
  if (result.status !== 0) {
    const combined = ((result.stdout || '') + '\n' + (result.stderr || '')).trim();
    const tail = combined === '' ? '(无输出)' : combined.split(/\r?\n/).slice(-30).join('\n');
    console.error(tail);
    throw new SyncError(
      EXIT.GATE,
      '验证阀门未通过（exit ' + String(result.status) + '）',
      '修复后重试；未推送任何提交。显式 --no-check 才会绕过，但脚本会记录警告。',
    );
  }
  console.error('[repo-sync] 验证通过（' + ((Date.now() - startedAt) / 1000).toFixed(1) + 's，输出已收敛）');
}

function pushAhead(root, state, options) {
  ensureLocalHook(root);
  runValidation(root, options);
  requireClean(root);
  const actualNow = remoteHead(root, state.remote, state.remoteBranch);
  if (actualNow !== state.remoteHead) {
    throw new SyncError(
      EXIT.SYNC,
      '验证期间远端已变化（' + short(state.remoteHead) + ' -> ' + short(actualNow) + '），拒绝推送',
      '重新运行 pnpm sync/status 获取最新状态。',
    );
  }
  const localNow = resolveCommit(root, 'HEAD');
  if (localNow !== state.localHead) {
    throw new SyncError(EXIT.SYNC, '验证期间本地 HEAD 已变化，拒绝推送', '重新运行同步命令。');
  }
  const push = git(['push', state.remote, 'HEAD:refs/heads/' + state.remoteBranch], {
    cwd: root,
    allowFail: true,
    env: { STELLA_SYNC_INTERNAL_PUSH: '1' },
  });
  if (push.status !== 0) {
    throw new SyncError(EXIT.SYNC, 'git push 失败: ' + (push.stderr || push.stdout || '').trim(), '未重试、未强推；先运行 pnpm sync:status 查明远端状态。');
  }
  const actualAfter = remoteHead(root, state.remote, state.remoteBranch);
  if (actualAfter !== localNow) {
    throw new SyncError(EXIT.SYNC, '推送后远端校验失败: local=' + short(localNow) + ' remote=' + short(actualAfter));
  }
  let trackingAfter = '';
  const tracking = git(['rev-parse', '--verify', state.trackingRef + '^{commit}'], { cwd: root, allowFail: true });
  if (tracking.status === 0) trackingAfter = out(tracking);
  if (trackingAfter !== localNow) {
    throw new SyncError(EXIT.SYNC, '推送后本地 upstream 记录不一致: local=' + short(localNow) + ' tracking=' + short(trackingAfter));
  }
  return localNow;
}

function commandStatus(options) {
  try {
    const root = repoRoot();
    const state = collectState(root);
    printState(state, options.json);
    return EXIT.OK;
  } catch (error) {
    reportFailure(error, options.json, 'status');
    return error.exitCode || EXIT.SYNC;
  }
}

function commandVerify(options) {
  try {
    const root = repoRoot();
    requireClean(root);
    const hooks = hookStatus(root);
    if (hooks === 'missing') {
      throw new SyncError(EXIT.STATE, '仓库有 .githooks/pre-push 但本端未启用', '运行 pnpm sync:hooks（pnpm sync/push 也会自动启用）。');
    }
    const branch = currentBranch(root);
    const { remote, remoteBranch } = upstreamInfo(root, branch);
    const trackingRef = remote + '/' + remoteBranch;
    const localHead = resolveCommit(root, 'HEAD');
    const trackingHead = resolveCommit(root, trackingRef);
    const actualHead = remoteHead(root, remote, remoteBranch);
    if (actualHead !== trackingHead) {
      throw new SyncError(EXIT.SYNC, '远端跟踪引用过期: tracking=' + short(trackingHead) + ' remote=' + short(actualHead), '运行 pnpm sync:status 刷新。');
    }
    if (localHead !== actualHead) {
      throw new SyncError(EXIT.SYNC, '未同步: local=' + short(localHead) + ' remote=' + short(actualHead), '运行 pnpm sync 进行安全快进/推送。');
    }
    const payload = {
      ok: true,
      command: 'verify',
      branch,
      remote: remote + '/' + remoteBranch,
      localHead,
      remoteHead: actualHead,
      worktree: 'clean',
      hooks,
      verified: true,
    };
    if (options.json) console.log(JSON.stringify(payload, null, 2));
    else console.log('verified: local HEAD == ' + remote + '/' + remoteBranch + ' == ' + short(localHead) + ' (clean, hooks=' + hooks + ')');
    return EXIT.OK;
  } catch (error) {
    reportFailure(error, options.json, 'verify');
    return error.exitCode || EXIT.SYNC;
  }
}

function commandPull(options) {
  try {
    const root = repoRoot();
    requireClean(root);
    const state = collectState(root);
    if (state.relation === 'remote-changed') {
      throw new SyncError(EXIT.SYNC, '抓取期间远端再次变化，重试 status/sync');
    }
    if (state.relation === 'diverged') {
      throw new SyncError(EXIT.DIVERGED, '本地与远端分叉: ahead ' + String(state.ahead) + ', behind ' + String(state.behind), '脚本不自动 merge/rebase；人工整合后再运行。');
    }
    if (state.relation === 'behind') {
      const merge = git(['merge', '--ff-only', '--no-edit', state.trackingRef], { cwd: root, allowFail: true });
      if (merge.status !== 0) {
        throw new SyncError(EXIT.SYNC, '快进失败: ' + (merge.stderr || merge.stdout || '').trim());
      }
      const local = resolveCommit(root, 'HEAD');
      const actual = remoteHead(root, state.remote, state.remoteBranch);
      if (local !== actual) {
        throw new SyncError(EXIT.SYNC, '快进后远端再次变化；请重试同步');
      }
      if (options.json) console.log(JSON.stringify({ ok: true, command: 'pull', action: 'fast-forwarded', localHead: local, behindPulled: state.behind }, null, 2));
      else console.log('pulled: fast-forward ' + state.trackingRef + ' -> ' + short(local) + ' (' + String(state.behind) + ' commits)');
      return EXIT.OK;
    }
    const msg = state.relation === 'ahead' ? '本地领先 ' + String(state.ahead) + '，pull 无操作；使用 push/sync' : 'already synced: ' + short(state.localHead);
    if (options.json) console.log(JSON.stringify({ ok: true, command: 'pull', action: 'noop', relation: state.relation, ahead: state.ahead, localHead: state.localHead }, null, 2));
    else console.log(msg);
    return EXIT.OK;
  } catch (error) {
    reportFailure(error, options.json, 'pull');
    return error.exitCode || EXIT.SYNC;
  }
}

function commandPush(options) {
  try {
    const root = repoRoot();
    requireClean(root);
    const state = collectState(root);
    if (state.relation === 'remote-changed') throw new SyncError(EXIT.SYNC, '抓取期间远端再次变化，重试 status/sync');
    if (state.relation === 'diverged') {
      throw new SyncError(EXIT.DIVERGED, '本地与远端分叉: ahead ' + String(state.ahead) + ', behind ' + String(state.behind), '脚本不自动 merge/rebase；人工整合后再运行。');
    }
    if (state.relation === 'behind') {
      throw new SyncError(EXIT.DIVERGED, '本地落后远端 ' + String(state.behind) + ' 个提交，不能快进推送', '先运行 pnpm sync:pull 或 pnpm sync。');
    }
    if (state.relation === 'synced') {
      if (options.json) console.log(JSON.stringify({ ok: true, command: 'push', action: 'noop', alreadySynced: true, localHead: state.localHead, remoteHead: state.remoteHead }, null, 2));
      else console.log('already synced: ' + short(state.localHead) + ' (nothing pushed)');
      return EXIT.OK;
    }
    const head = pushAhead(root, state, options);
    if (options.json) console.log(JSON.stringify({ ok: true, command: 'push', action: 'pushed', localHead: head, remoteHead: head, verified: true, gate: options.noCheck ? 'bypassed' : 'passed' }, null, 2));
    else console.log('pushed and verified: ' + state.remote + '/' + state.remoteBranch + ' -> ' + short(head));
    return EXIT.OK;
  } catch (error) {
    reportFailure(error, options.json, 'push');
    return error.exitCode || EXIT.SYNC;
  }
}

function commandSync(options) {
  try {
    const root = repoRoot();
    requireClean(root);
    ensureLocalHook(root);
    const state = collectState(root);
    if (state.relation === 'remote-changed') throw new SyncError(EXIT.SYNC, '抓取期间远端再次变化，重试 sync/status');
    if (state.relation === 'diverged') {
      throw new SyncError(EXIT.DIVERGED, '本地与远端分叉: ahead ' + String(state.ahead) + ', behind ' + String(state.behind), '脚本不自动 merge/rebase；人工整合后再运行。');
    }
    if (state.relation === 'behind') {
      const merge = git(['merge', '--ff-only', '--no-edit', state.trackingRef], { cwd: root, allowFail: true });
      if (merge.status !== 0) throw new SyncError(EXIT.SYNC, '快进失败: ' + (merge.stderr || merge.stdout || '').trim());
      const local = resolveCommit(root, 'HEAD');
      const actual = remoteHead(root, state.remote, state.remoteBranch);
      if (local !== actual) throw new SyncError(EXIT.SYNC, '快进后远端再次变化；请重试同步');
      if (options.json) console.log(JSON.stringify({ ok: true, command: 'sync', action: 'pulled', localHead: local, commits: state.behind, verified: true }, null, 2));
      else console.log('synced by pull: fast-forward -> ' + short(local) + ' (' + String(state.behind) + ' commits, verified)');
      return EXIT.OK;
    }
    if (state.relation === 'ahead') {
      const head = pushAhead(root, state, options);
      if (options.json) console.log(JSON.stringify({ ok: true, command: 'sync', action: 'pushed', localHead: head, remoteHead: head, gate: options.noCheck ? 'bypassed' : 'passed', verified: true }, null, 2));
      else console.log('synced by push: ' + state.remote + '/' + state.remoteBranch + ' -> ' + short(head) + ' (verified)');
      return EXIT.OK;
    }
    if (options.json) console.log(JSON.stringify({ ok: true, command: 'sync', action: 'noop', alreadySynced: true, localHead: state.localHead, remoteHead: state.remoteHead, verified: true }, null, 2));
    else console.log('already synced: local == ' + state.remote + '/' + state.remoteBranch + ' == ' + short(state.localHead));
    return EXIT.OK;
  } catch (error) {
    reportFailure(error, options.json, 'sync');
    return error.exitCode || EXIT.SYNC;
  }
}

function commandInstallHooks(options) {
  try {
    const root = repoRoot();
    const hookFile = resolve(root, '.githooks', 'pre-push');
    if (!existsSync(hookFile)) throw new SyncError(EXIT.STATE, '缺少 .githooks/pre-push');
    git(['config', '--local', 'core.hooksPath', '.githooks'], { cwd: root });
    if (options.json) console.log(JSON.stringify({ ok: true, command: 'install-hooks', hooks: 'installed', path: '.githooks' }, null, 2));
    else console.log('hooks installed: core.hooksPath=.githooks (pre-push gate active)');
    return EXIT.OK;
  } catch (error) {
    reportFailure(error, options.json, 'install-hooks');
    return error.exitCode || EXIT.STATE;
  }
}

function commandHookPrePush(options) {
  try {
    if (process.env.STELLA_SYNC_INTERNAL_PUSH === '1') return EXIT.OK;
    const root = repoRoot();
    requireClean(root);
    const input = readFileSync(0, 'utf8');
    const updates = input.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => line.split(/\s+/));
    for (const parts of updates) {
      if (parts.length < 4) continue;
      const localOid = parts[1];
      const remoteRef = parts[2];
      const remoteOid = parts[3];
      if (ZERO_OID.test(localOid)) {
        throw new SyncError(EXIT.GATE, 'pre-push 阀门拦截删除远端引用: ' + remoteRef);
      }
      if (!ZERO_OID.test(remoteOid)) {
        const ancestor = git(['merge-base', '--is-ancestor', remoteOid, localOid], { cwd: root, allowFail: true });
        if (ancestor.status !== 0) {
          throw new SyncError(EXIT.GATE, 'pre-push 阀门拦截非快进/强推: ' + remoteRef + ' remote=' + short(remoteOid) + ' local=' + short(localOid));
        }
      }
    }
    runValidation(root, options);
    return EXIT.OK;
  } catch (error) {
    reportFailure(error, options.json, 'hook-pre-push');
    return error.exitCode || EXIT.GATE;
  }
}

function parseCli(argv) {
  const options = { command: null, json: false, noCheck: false, check: null, help: false };
  let rest = argv.slice();
  if (rest[0] === 'hook' && rest[1] === 'pre-push') {
    options.command = 'hook-pre-push';
    rest = rest.slice(2);
  }
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === '--json') options.json = true;
    else if (token === '--no-check') options.noCheck = true;
    else if (token === '--help' || token === '-h') options.help = true;
    else if (token === '--check') {
      i += 1;
      if (i >= rest.length) throw new SyncError(EXIT.USAGE, '--check 需要一个命令字符串');
      options.check = rest[i];
    } else if (token.startsWith('-')) {
      throw new SyncError(EXIT.USAGE, '未知选项: ' + token);
    } else if (options.command === null) {
      options.command = token;
    } else {
      throw new SyncError(EXIT.USAGE, '多余参数: ' + token);
    }
  }
  if (options.command === null) options.command = 'status';
  return options;
}

function usage() {
  console.log([
    '用法: node scripts/repo-sync.mjs <命令> [选项]',
    '',
    '命令:',
    '  status        抓取远端并报告 clean/dirty、ahead/behind、真实远端 HEAD 与 hooks 状态（只读，不改本地分支）',
    '  pull          仅当本地落后且无分叉时 fast-forward；其他情况不合并',
    '  push          仅在本地领先、工作树干净且验证通过时普通 push；推送后核对远端与 tracking',
    '  sync          抓取后自动选择：落后则 fast-forward，领先则先过验证再 push，一致则 no-op，分叉则停止',
    '  verify        严格验证：工作树干净、hooks 已启用、local HEAD == tracking == 真实远端 HEAD',
    '  install-hooks 启用仓库内 .githooks/pre-push 阀门',
    '  hook pre-push Git 调用的内部钩子；拒绝删除、非快进/强推、脏工作树，并运行验证命令',
    '',
    '选项:',
    '  --json             输出结构化 JSON（status/verify/sync 等；验证命令输出仍继承终端）',
    '  --check <command>  覆盖默认验证命令 pnpm check',
    '  --no-check         显式跳过验证阀门（不推荐，会打印警告）',
    '  --help             显示本帮助',
    '',
    '退出码: 0 成功/已同步；1 用法；2 状态不满足；3 分叉/方向冲突；4 验证阀门拒绝；5 同步/远端/推送后校验失败',
    '默认验证命令: 环境变量 STELLA_SYNC_CHECK，否则 pnpm check。脚本从不 force、不自动 merge/rebase、不自动 stash/提交。',
  ].join('\n'));
}

function reportFailure(error, json, command) {
  const exitCode = error instanceof SyncError ? error.exitCode : EXIT.USAGE;
  const message = error instanceof Error ? error.message : String(error);
  const hint = error instanceof SyncError ? error.hint : null;
  if (json) {
    console.log(JSON.stringify({ ok: false, command, exitCode, error: message, hint }, null, 2));
  } else {
    console.error('[repo-sync:' + String(exitCode) + '] ' + message);
    if (hint) console.error('提示: ' + hint);
  }
}

function main() {
  let options;
  try {
    options = parseCli(process.argv.slice(2));
  } catch (error) {
    reportFailure(error, false, 'parse');
    return EXIT.USAGE;
  }
  if (options.help) {
    usage();
    return EXIT.OK;
  }
  switch (options.command) {
    case 'status': return commandStatus(options);
    case 'verify': return commandVerify(options);
    case 'pull': return commandPull(options);
    case 'push': return commandPush(options);
    case 'sync': return commandSync(options);
    case 'install-hooks': return commandInstallHooks(options);
    case 'hook-pre-push': return commandHookPrePush(options);
    default:
      reportFailure(new SyncError(EXIT.USAGE, '未知命令: ' + options.command, '运行 --help 查看用法'), options.json, 'parse');
      return EXIT.USAGE;
  }
}

process.exitCode = main();
