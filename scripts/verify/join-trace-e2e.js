#!/usr/bin/env node
/**
 * End-to-end traceable verification for the hardened Node-RED join node.
 *
 * Run:  node scripts/verify/join-trace-e2e.js
 *
 * It exercises the REAL modified join node (no node_modules / network):
 *   A. Two-topic cross-splice with an injected duplicate (conflicting value)
 *      and a missing shard, then repair; index-ordered output; confirmed-group
 *      replay produces no second copy.
 *   B. Manual-mode part identity: a duplicate index cannot complete a group
 *      that is still missing a distinct part; sending the missing part repairs.
 *   C. Confirmed replay suppressed until msg.reset forgets the record.
 *   D. Reduce waiting on a LOCAL ASYNC function (controllable gate); reset while
 *      waiting -> the stale computed result is discarded, every callback is
 *      settled; replay after reset yields exactly one fresh result; replaying
 *      the confirmed group is suppressed.
 *   E. Close (undeploy) while an async reduce is waiting -> same termination.
 *   F. Expression error terminates only its group (error callback recorded) and
 *      the queue keeps processing later groups.
 *   G. Regression: left/right-to-right reduce ordering and interleaved
 *      overlapping timeout windows still work.
 *   H. Redeploy: fresh node instance replays the same datasets; downstream
 *      counts are checked per deployment.
 *
 * Outputs:
 *   artifacts/join-e2e-trace.jsonl  - every processing event (JSONL)
 *   artifacts/join-e2e-report.md    - concrete results and counts
 */
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const { createLab, loadJoinFactory, REPO_ROOT } = require('./join-lab');

const ARTIFACTS_DIR = path.join(REPO_ROOT, 'artifacts');
const TRACE_FILE = path.join(ARTIFACTS_DIR, 'join-e2e-trace.jsonl');
const REPORT_FILE = path.join(ARTIFACTS_DIR, 'join-e2e-report.md');

const allTraceEvents = [];
const scenarioReports = [];
let passCount = 0;
let failCount = 0;

function recordTrace(scenario, ev) {
    allTraceEvents.push(Object.assign({ scenario: scenario }, ev));
}

function makeLab(scenario, options) {
    const lab = createLab(Object.assign({ tracePath: null, verbose: false }, options || {}));
    const origTrace = lab.trace.bind(lab);
    lab.trace = function (kind, data) {
        const ev = origTrace(kind, data);
        recordTrace(scenario, ev);
        return ev;
    };
    lab.loadFactory(loadJoinFactory());
    return lab;
}

function setupJoin(lab, joinConfig, collectorId) {
    collectorId = collectorId || 'down';
    const flow = [
        Object.assign({ id: 'join1', type: 'join', wires: [[collectorId]] }, joinConfig),
        { id: collectorId, type: 'helper' }
    ];
    lab.loadFlow(flow);
    const n1 = lab.getNode('join1');
    const down = lab.getNode(collectorId);
    const received = [];
    down.on('input', function (msg) { received.push(msg); });
    return { n1: n1, down: down, received: received };
}

function check(checks, name, fn) {
    try {
        const detail = fn();
        checks.push({ name: name, ok: true, detail: detail === undefined ? '' : String(detail) });
        passCount++;
        console.log('  PASS  ' + name + (detail !== undefined ? '  -> ' + detail : ''));
        return true;
    } catch (e) {
        checks.push({ name: name, ok: false, error: e.message });
        failCount++;
        console.log('  FAIL  ' + name + '  -> ' + e.message);
        return false;
    }
}

function warnMessages(lab) {
    return lab.warnings.map(function (w) { return w.message; });
}

function completionsFor(lab, gid) {
    return lab.completions.filter(function (c) { return c.partsId === gid; });
}

function hasWarn(lab, needle) {
    return warnMessages(lab).some(function (m) { return m.indexOf(needle) !== -1; });
}

/**
 * A local asynchronous JSONata function used by the reduce expressions.
 * `gate.mode === 'gate'` parks every call on a controllable deferred;
 * `gate.mode === 'fast'` resolves after `fastDelay` ms with value * multiplier.
 */
function createAsyncStepHook(gate, name, multiplier) {
    name = name || 'asyncStep';
    multiplier = multiplier === undefined ? 10 : multiplier;
    return function register(expr) {
        expr.registerFunction(name, function (index, value) {
            const rec = { index: index, value: value, settled: false };
            return new Promise(function (resolve) {
                rec.resolve = function (v) { rec.settled = true; resolve(v); };
                gate.calls.push(rec);
                if (gate.mode === 'fast') {
                    setTimeout(function () {
                        if (!rec.settled) { rec.resolve(Number(value) * multiplier); }
                    }, gate.fastDelay || 5);
                }
            });
        });
    };
}

async function scenarioA_twoTopicSplice() {
    const name = 'A. 跨主题拼接：重复+缺失注入后修复，确认后重放不产生第二份';
    const checks = [];
    const lab = makeLab('A-two-topic-splice');
    lab.setPhase('A');
    const { n1, received } = setupJoin(lab, { mode: 'auto' });
    const GID = 'topic-splice-group-001';
    const P = function (index, topic, payload) {
        return { topic: topic, payload: payload, parts: { id: GID, type: 'array', index: index, count: 4 } };
    };

    // Out-of-order arrival: index 2 (topic alpha), index 0 (topic alpha).
    n1.receive(P(2, 'factory/line-A/temp', 'alpha-2'));
    n1.receive(P(0, 'factory/line-A/temp', 'alpha-0'));
    // Injected DUPLICATE of part 0 with a conflicting (corrected) value.
    n1.receive(P(0, 'factory/line-A/temp', 'alpha-0-corrected'));
    // Index 3 from the second topic (beta); index 1 (beta) is still MISSING.
    n1.receive(P(3, 'factory/line-B/humidity', 'beta-3'));

    check(checks, '注入重复与缺片期间没有结果输出', function () {
        assert.strictEqual(received.length, 0, 'received ' + received.length + ' outputs');
    });
    check(checks, '重复分片被识别并告警（last-wins，不重复计数）', function () {
        assert.ok(hasWarn(lab, 'duplicate message part'), 'missing duplicate warning; warns=' + warnMessages(lab).join(' | '));
        assert.ok(hasWarn(lab, GID), 'warning carries group id');
    });
    check(checks, '组仍未确认（完整性未满足）', function () {
        assert.ok(!Object.prototype.hasOwnProperty.call(n1.confirmedGroups, GID), 'group should not be confirmed yet');
    });

    // Repair: send the missing index 1 from topic beta.
    n1.receive(P(1, 'factory/line-B/humidity', 'beta-1'));
    await lab.waitFor(function () { return received.length === 1; }, 2000);
    await lab.settle(30);

    check(checks, '缺片修复后恰好输出一个拼接结果', function () {
        assert.strictEqual(received.length, 1, 'received ' + received.length);
        assert.deepStrictEqual(received[0].payload,
            ['alpha-0-corrected', 'beta-1', 'alpha-2', 'beta-3'],
            'index-ordered, duplicate conflict resolved by latest value');
    });
    check(checks, '结果按 parts.index 排序（与到达顺序无关）且跨两个主题', function () {
        const topics = [0, 1, 2, 3].map(function (i) { return received[0].payload[i]; });
        assert.deepStrictEqual(topics, ['alpha-0-corrected', 'beta-1', 'alpha-2', 'beta-3']);
    });
    check(checks, '组结果已记录为 confirmed（可追溯确认记录）', function () {
        assert.strictEqual(n1.confirmedGroups[GID], true);
        assert.deepStrictEqual(n1.confirmedGroupOrder, [GID]);
    });
    const doneAfterRepair = completionsFor(lab, GID).length;
    check(checks, '组内 5 条输入（含重复）的完成回调均已结算', function () {
        assert.strictEqual(doneAfterRepair, 5, 'completions=' + doneAfterRepair);
        assert.ok(completionsFor(lab, GID).every(function (c) { return c.error === null; }));
    });

    // Replay the same repaired dataset -> confirmed guard drops every part.
    const replay = [
        P(2, 'factory/line-A/temp', 'alpha-2'),
        P(0, 'factory/line-A/temp', 'alpha-0-corrected'),
        P(3, 'factory/line-B/humidity', 'beta-3'),
        P(1, 'factory/line-B/humidity', 'beta-1')
    ];
    replay.forEach(function (m) { n1.receive(m); });
    await lab.settle(80);

    check(checks, '确认后的组重放不产生第二份下游结果', function () {
        assert.strictEqual(received.length, 1, 'received ' + received.length);
    });
    check(checks, '重放分片全部触发 replay-drop 记录', function () {
        const drops = lab.warnings.filter(function (w) { return w.message.indexOf('already completed group ignored') !== -1 && w.message.indexOf(GID) !== -1; });
        assert.strictEqual(drops.length, 4, 'replay-drop warnings=' + drops.length);
    });
    check(checks, '重放消息的回调也已结算（无悬挂 done）', function () {
        assert.strictEqual(completionsFor(lab, GID).length, 9);
    });

    const summary = {
        lab: lab, checks: checks,
        downstreamCount: received.length,
        outputPayloads: received.map(function (m) { return m.payload; }),
        warningCount: lab.warnings.length,
        completionCount: lab.completions.length,
        replayDropWarnings: lab.warnings.filter(function (w) { return w.message.indexOf('replay') !== -1 || w.message.indexOf('ignored') !== -1; }).length
    };
    scenarioReports.push({ name: name, checks: checks, summary: summarizeSummary(summary) });
    lab.closeAll();
    return summary;
}

async function scenarioB_manualDuplicateRepair() {
    const name = 'B. 手工模式分片身份：重复不能顶替缺片，补齐后修复';
    const checks = [];
    const lab = makeLab('B-manual-duplicate-repair');
    lab.setPhase('B');
    const { received } = setupJoin(lab, { mode: 'custom', build: 'array', count: 2 });
    // Exact scenario from the added mocha spec test.
    lab.getNode('join1').receive({ topic: 'A', payload: 'a1', parts: { id: 'g1', index: 0, count: 2 } });
    lab.getNode('join1').receive({ topic: 'A', payload: 'a1', parts: { id: 'g1', index: 0, count: 2 } });
    await lab.settle(20);
    check(checks, '两次 index0（含重复）后仍无输出（缺 index1）', function () {
        assert.strictEqual(received.length, 0);
    });
    lab.getNode('join1').receive({ topic: 'B', payload: 'b1', parts: { id: 'g1', index: 1, count: 2 } });
    await lab.waitFor(function () { return received.length === 1; }, 2000);
    await lab.settle(20);
    check(checks, '补齐缺失分片后仅输出一个有序数组', function () {
        assert.strictEqual(received.length, 1);
        assert.deepStrictEqual(received[0].payload, ['a1', 'b1']);
    });
    check(checks, '重复产生 duplicate-part 告警', function () {
        assert.ok(hasWarn(lab, 'duplicate message part'));
    });
    scenarioReports.push({ name: name, checks: checks, summary: { downstreamCount: received.length, payloads: received.map(function (m) { return m.payload; }) } });
    lab.closeAll();
}

async function scenarioC_confirmedReplayReset() {
    const name = 'C. 确认组重放被抑制；msg.reset 遗忘记录后可重新处理';
    const checks = [];
    const lab = makeLab('C-confirmed-replay-reset');
    lab.setPhase('C');
    const { n1, received } = setupJoin(lab, { mode: 'custom', build: 'array', count: 2 });
    const sendPair = function () {
        n1.receive({ topic: 'A', payload: 'a1', parts: { id: 'g2', index: 0, count: 2 } });
        n1.receive({ topic: 'B', payload: 'b1', parts: { id: 'g2', index: 1, count: 2 } });
    };
    sendPair();
    await lab.waitFor(function () { return received.length === 1; }, 2000);
    sendPair(); // replay confirmed
    await lab.settle(80);
    check(checks, '首次拼接输出 1 份，立即重放不产生第二份', function () {
        assert.strictEqual(received.length, 1);
        assert.deepStrictEqual(received[0].payload, ['a1', 'b1']);
    });
    n1.receive({ reset: true });
    check(checks, 'reset 清除确认记录', function () {
        assert.strictEqual(Object.keys(n1.confirmedGroups).length, 0);
        assert.deepStrictEqual(n1.confirmedGroupOrder, []);
    });
    sendPair();
    await lab.waitFor(function () { return received.length === 2; }, 2000);
    await lab.settle(20);
    check(checks, 'reset 后重放同一组数据再次输出（下游总数=2）', function () {
        assert.strictEqual(received.length, 2);
        assert.deepStrictEqual(received[1].payload, ['a1', 'b1']);
    });
    scenarioReports.push({ name: name, checks: checks, summary: { downstreamCount: received.length, payloads: received.map(function (m) { return m.payload; }) } });
    lab.closeAll();
}

async function scenarioD_asyncResetStale() {
    const name = 'D. 异步归约等待本地异步函数时 reset：旧结果丢弃、回调结算、重放仅一份';
    const checks = [];
    const gate = { mode: 'gate', calls: [], fastDelay: 5 };
    const lab = makeLab('D-async-reset-stale', { registerJsonataFunction: createAsyncStepHook(gate, 'asyncStep', 10) });
    lab.setPhase('D');
    const { n1, received } = setupJoin(lab, {
        mode: 'reduce', reduceRight: false,
        reduceExp: '$A + $asyncStep($I, payload)',
        reduceInit: '0', reduceInitType: 'num', reduceFixup: undefined
    });
    const GID = 'async-reset-1';
    const sendPair = function () {
        n1.receive({ payload: 1, parts: { index: 0, count: 2, id: GID } });
        n1.receive({ payload: 2, parts: { index: 1, count: 2, id: GID } });
    };

    sendPair();
    await lab.waitFor(function () { return gate.calls.length >= 1; }, 2000);
    await lab.settle(10);

    check(checks, '本地异步函数已被归约调用且仍在等待（gate 未释放）', function () {
        assert.strictEqual(gate.calls.length, 1);
        assert.strictEqual(gate.calls[0].settled, false);
        assert.strictEqual(gate.calls[0].index, 0);
        assert.strictEqual(gate.calls[0].value, 1);
    });
    check(checks, 'reset 前下游无结果，归约纪元为 0', function () {
        assert.strictEqual(received.length, 0);
        assert.strictEqual(n1.reduceEpoch, 0);
    });

    // Reset while the asynchronous evaluation is in flight.
    n1.receive({ reset: true });
    check(checks, 'reset  bump 归约纪元（所属处理被终结）', function () {
        assert.strictEqual(n1.reduceEpoch, 1);
    });
    check(checks, 'reset 当下下游仍无旧结果', function () {
        assert.strictEqual(received.length, 0);
    });

    // The waiting local async function now completes with its (would-be) value.
    gate.calls[0].resolve(10);
    await lab.waitFor(function () { return completionsFor(lab, GID).length >= 2; }, 2000);
    await lab.settle(60);

    const staleEval = lab.traceEvents.filter(function (e) { return e.kind === 'jsonata-eval-result'; });
    check(checks, '旧异步求值的结果被记录到轨迹（可核对“旧结果”）', function () {
        assert.ok(staleEval.length >= 1, 'no eval result traced');
        assert.strictEqual(staleEval[0].result, 10);
    });
    check(checks, '旧结果在 reset 后被丢弃：序列输出为 0', function () {
        assert.strictEqual(received.length, 0, 'outputs=' + received.length);
    });
    check(checks, 'stale-drop 告警记录了被终结的组 id', function () {
        assert.ok(hasWarn(lab, 'stale result was discarded'), 'warns=' + warnMessages(lab).join(' | '));
        assert.ok(hasWarn(lab, GID));
    });
    const oldDone = completionsFor(lab, GID);
    check(checks, '旧组两条输入的完成回调全部结算且无错误', function () {
        assert.strictEqual(oldDone.length, 2, 'completions=' + oldDone.length);
        assert.ok(oldDone.every(function (c) { return c.error === null; }), JSON.stringify(oldDone));
    });

    // Replay the same data after reset, this time the local async function is fast.
    gate.mode = 'fast';
    sendPair();
    await lab.waitFor(function () { return received.length === 1; }, 3000);
    await lab.settle(40);
    check(checks, 'reset 后重放走通异步归约并输出唯一新结果 30', function () {
        assert.strictEqual(received.length, 1);
        assert.strictEqual(received[0].payload, 30, 'payload=' + JSON.stringify(received[0] && received[0].payload));
        // 0 + async(0,1)=10 ; 10 + async(1,2)=20 -> 30
    });
    check(checks, '重放组的两条回调也已结算（该组共 4 条完成记录）', function () {
        assert.strictEqual(completionsFor(lab, GID).length, 4);
    });

    // Replay the confirmed group once more -> reduce confirmation guard drops.
    sendPair();
    await lab.settle(100);
    check(checks, '新结果确认后再次重放同一组：下游次数仍为 1', function () {
        assert.strictEqual(received.length, 1);
        const drops = lab.warnings.filter(function (w) { return w.message.indexOf('already completed group ignored') !== -1; });
        assert.ok(drops.length >= 2, 'replay drops=' + drops.length);
    });

    const summary = {
        downstreamCount: received.length,
        outputs: received.map(function (m) { return m.payload; }),
        gateCalls: gate.calls.length,
        completions: completionsFor(lab, GID).map(function (c) { return { error: c.error }; }),
        staleEvalResults: staleEval.map(function (e) { return e.result; }),
        warnings: warnMessages(lab)
    };
    scenarioReports.push({ name: name, checks: checks, summary: summarizeSummary(summary) });
    lab.closeAll();
    return summary;
}

async function scenarioE_closeTerminatesAsync() {
    const name = 'E. 关闭（重新部署/删除节点）终结等待中的异步归约，旧结果不输出';
    const checks = [];
    const gate = { mode: 'gate', calls: [] };
    const lab = makeLab('E-close-async', { registerJsonataFunction: createAsyncStepHook(gate, 'asyncStep', 10) });
    lab.setPhase('E');
    const { n1, received } = setupJoin(lab, {
        mode: 'reduce', reduceRight: false,
        reduceExp: '$A + $asyncStep($I, payload)', reduceInit: '0', reduceInitType: 'num'
    });
    const GID = 'async-close-1';
    n1.receive({ payload: 7, parts: { index: 0, count: 2, id: GID } });
    n1.receive({ payload: 8, parts: { index: 1, count: 2, id: GID } });
    await lab.waitFor(function () { return gate.calls.length >= 1; }, 2000);

    n1.close(); // simulate undeploy -> close handler
    check(checks, 'close 递增归约纪元', function () {
        assert.strictEqual(n1.reduceEpoch, 1);
    });
    gate.calls[0].resolve(70);
    await lab.waitFor(function () { return completionsFor(lab, GID).length >= 2; }, 2000);
    await lab.settle(60);
    check(checks, '关闭后异步求值完成也不发送旧结果', function () {
        assert.strictEqual(received.length, 0);
    });
    check(checks, '关闭路径的 stale-drop 记录与回调结算', function () {
        assert.ok(hasWarn(lab, 'stale result was discarded'), warnMessages(lab).join(' | '));
        assert.strictEqual(completionsFor(lab, GID).length, 2);
    });
    scenarioReports.push({ name: name, checks: checks, summary: { downstreamCount: received.length, completions: completionsFor(lab, GID).length } });
    lab.closeTrace();
}

async function scenarioF_errorTerminatesGroup() {
    const name = 'F. 归约表达式错误终结所属组（错误回调可记录），队列继续处理后续组';
    const checks = [];
    const lab = makeLab('F-reduce-error');
    lab.setPhase('F');
    lab.registerJsonataFunction = function (expr) {
        expr.registerFunction('boom', function (value) {
            if (value === 999) { throw new Error('local-async-boom'); }
            return value;
        });
    };
    const { n1, received } = setupJoin(lab, {
        mode: 'reduce', reduceRight: false,
        reduceExp: '$A + $boom(payload)', reduceInit: '0', reduceInitType: 'num'
    });
    n1.receive({ payload: 1, parts: { index: 0, count: 2, id: 'err-g1' } });
    n1.receive({ payload: 999, parts: { index: 1, count: 2, id: 'err-g1' } });
    await lab.waitFor(function () {
        return completionsFor(lab, 'err-g1').some(function (c) { return c.error; });
    }, 2000);
    await lab.settle(60);
    check(checks, '错误组没有下游结果', function () {
        assert.strictEqual(received.length, 0);
    });
    const errDone = completionsFor(lab, 'err-g1');
    check(checks, '最后一条消息以错误回调结束，另一条正常结算', function () {
        assert.strictEqual(errDone.length, 2, JSON.stringify(errDone));
        const errored = errDone.filter(function (c) { return c.error && c.error.indexOf('local-async-boom') !== -1; });
        assert.strictEqual(errored.length, 1, JSON.stringify(errDone));
        assert.ok(errDone.some(function (c) { return c.error === null; }));
    });
    check(checks, '表达式错误进入轨迹的 jsonata-eval-error 并经 done(err) 上抛', function () {
        const evalErr = lab.traceEvents.some(function (e) {
            return e.kind === 'jsonata-eval-error' && String(e.error || '').indexOf('local-async-boom') !== -1;
        });
        assert.ok(evalErr, 'trace errors=' + lab.traceEvents.filter(function (e) { return e.kind === 'jsonata-eval-error'; }).map(function (e) { return e.error; }).join(' | '));
        assert.ok(errDone.some(function (c) { return c.error && c.error.indexOf('local-async-boom') !== -1; }));
    });
    // A later healthy group must still be processed (queue not deadlocked).
    n1.receive({ payload: 2, parts: { index: 0, count: 2, id: 'ok-g2' } });
    n1.receive({ payload: 3, parts: { index: 1, count: 2, id: 'ok-g2' } });
    await lab.waitFor(function () { return received.length === 1; }, 2000);
    await lab.settle(30);
    check(checks, '错误之后的新组正常归约输出 5', function () {
        assert.strictEqual(received.length, 1);
        assert.strictEqual(received[0].payload, 5);
    });
    scenarioReports.push({ name: name, checks: checks, summary: { errorCompletions: errDone.length, laterOutput: received[0] && received[0].payload } });
    lab.closeAll();
}

async function scenarioG_orderAndOverlap() {
    const name = 'G. 回归：左向/右向归约顺序与交错重叠窗口继续可用';
    const checks = [];

    // Left-to-right reduce with a non-commutative concatenation.
    const labL = makeLab('G-left-reduce');
    labL.setPhase('G-left');
    const left = setupJoin(labL, { mode: 'reduce', reduceRight: false, reduceExp: '$A & payload', reduceInit: '', reduceInitType: 'str' });
    // Shuffled arrival: index 2, then 0, then 1.
    left.n1.receive({ payload: 'c', parts: { index: 2, count: 3, id: 'ord-l' } });
    left.n1.receive({ payload: 'a', parts: { index: 0, count: 3, id: 'ord-l' } });
    left.n1.receive({ payload: 'b', parts: { index: 1, count: 3, id: 'ord-l' } });
    await labL.waitFor(function () { return left.received.length === 1; }, 2000);
    check(checks, '左向归约按 index 升序拼接 -> abc（乱序到达不影响）', function () {
        assert.strictEqual(left.received[0].payload, 'abc');
    });
    labL.closeAll();

    // Right-to-left reduce (reduceRight=true) folds descending index order.
    const labR = makeLab('G-right-reduce');
    labR.setPhase('G-right');
    const right = setupJoin(labR, { mode: 'reduce', reduceRight: true, reduceExp: '$A & payload', reduceInit: '', reduceInitType: 'str' });
    right.n1.receive({ payload: 'a', parts: { index: 0, count: 3, id: 'ord-r' } });
    right.n1.receive({ payload: 'b', parts: { index: 1, count: 3, id: 'ord-r' } });
    right.n1.receive({ payload: 'c', parts: { index: 2, count: 3, id: 'ord-r' } });
    await labR.waitFor(function () { return right.received.length === 1; }, 2000);
    check(checks, '右向归约（reduceRight）按 index 降序拼接 -> cba', function () {
        assert.strictEqual(right.received[0].payload, 'cba');
    });
    labR.closeAll();

    // Interleaved overlapping manual windows with a short timeout.
    const labW = makeLab('G-overlap-windows');
    labW.setPhase('G-overlap');
    const win = setupJoin(labW, { mode: 'custom', build: 'array', count: '', timeout: 0.05 });
    win.n1.receive({ payload: 'A0', parts: { id: 'winA', index: 0, count: 2 } });
    win.n1.receive({ payload: 'B0', parts: { id: 'winB', index: 0, count: 2 } });
    win.n1.receive({ payload: 'B1', parts: { id: 'winB', index: 1, count: 2 } });
    win.n1.receive({ payload: 'A1', parts: { id: 'winA', index: 1, count: 2 } });
    await labW.waitFor(function () { return win.received.length === 2; }, 2000);
    await labW.settle(300); // well beyond the 50ms timeout: timers were cleared on completion
    check(checks, '两个交错重叠窗口各自完整输出一次', function () {
        assert.strictEqual(win.received.length, 2);
        assert.deepStrictEqual(win.received.map(function (m) { return m.payload; }), [['B0', 'B1'], ['A0', 'A1']]);
    });
    check(checks, '超时定时器未在完成后重复发送', function () {
        assert.strictEqual(win.received.length, 2);
    });
    labW.closeAll();

    scenarioReports.push({
        name: name, checks: checks,
        summary: { left: 'abc', right: 'cba', overlapOutputs: 2 }
    });
}

async function scenarioH_redeployReplay() {
    const name = 'H. 重新部署后重放同一组数据：逐部署核对下游次数';
    const checks = [];
    const dataset = [
        { topic: 'factory/line-A/temp', payload: 'alpha-0-corrected', parts: { id: 'redeploy-splice-1', type: 'array', index: 0, count: 4 } },
        { topic: 'factory/line-B/humidity', payload: 'beta-1', parts: { id: 'redeploy-splice-1', type: 'array', index: 1, count: 4 } },
        { topic: 'factory/line-A/temp', payload: 'alpha-2', parts: { id: 'redeploy-splice-1', type: 'array', index: 2, count: 4 } },
        { topic: 'factory/line-B/humidity', payload: 'beta-3', parts: { id: 'redeploy-splice-1', type: 'array', index: 3, count: 4 } }
    ];

    async function deploySplice(label) {
        const lab = makeLab('H-redeploy-splice-' + label);
        lab.setPhase('H-splice-' + label);
        const { n1, received } = setupJoin(lab, { mode: 'auto' });
        dataset.forEach(function (m) { n1.receive(m); });
        await lab.waitFor(function () { return received.length === 1; }, 2000);
        await lab.settle(30);
        const firstCount = received.length;
        // Replay the same dataset on the SAME deployment.
        dataset.forEach(function (m) { n1.receive(m); });
        await lab.settle(80);
        const afterReplayCount = received.length;
        const payload = received[0] && received[0].payload;
        lab.closeAll();
        return { label: label, firstCount: firstCount, afterReplayCount: afterReplayCount, payload: payload };
    }

    const d1 = await deploySplice('D1');
    check(checks, '部署 D1：首次重放同一数据输出 1 份有序结果', function () {
        assert.strictEqual(d1.firstCount, 1);
        assert.deepStrictEqual(d1.payload, ['alpha-0-corrected', 'beta-1', 'alpha-2', 'beta-3']);
    });
    check(checks, '部署 D1：同部署内再次重放被确认记录抑制（仍为 1）', function () {
        assert.strictEqual(d1.afterReplayCount, 1);
    });

    // Redeploy = new node instance (fresh confirmation/epoch state), same code & config.
    const d2 = await deploySplice('D2-redeploy');
    check(checks, '重新部署 D2 后重放同一组数据：新下游恰好收到 1 份', function () {
        assert.strictEqual(d2.firstCount, 1);
        assert.deepStrictEqual(d2.payload, ['alpha-0-corrected', 'beta-1', 'alpha-2', 'beta-3']);
    });
    check(checks, 'D2 内再次重放仍不产生第二份（跨重放幂等）', function () {
        assert.strictEqual(d2.afterReplayCount, 1);
    });

    // Same redeploy check for the async-reduce dataset with the fast local async fn.
    const gate = { mode: 'fast', calls: [], fastDelay: 5 };
    const labA = makeLab('H-redeploy-async-D1', { registerJsonataFunction: createAsyncStepHook(gate, 'asyncStep', 10) });
    labA.setPhase('H-async-D1');
    const a1 = setupJoin(labA, { mode: 'reduce', reduceRight: false, reduceExp: '$A + $asyncStep($I, payload)', reduceInit: '0', reduceInitType: 'num' });
    const sendAsync = function (n) {
        n.receive({ payload: 1, parts: { index: 0, count: 2, id: 'redeploy-async-1' } });
        n.receive({ payload: 2, parts: { index: 1, count: 2, id: 'redeploy-async-1' } });
    };
    sendAsync(a1.n1);
    await labA.waitFor(function () { return a1.received.length === 1; }, 3000);
    sendAsync(a1.n1);
    await labA.settle(100);
    const asyncD1 = a1.received.length;
    const asyncPayload = a1.received[0] && a1.received[0].payload;
    labA.closeAll();

    const gate2 = { mode: 'fast', calls: [], fastDelay: 5 };
    const labB = makeLab('H-redeploy-async-D2', { registerJsonataFunction: createAsyncStepHook(gate2, 'asyncStep', 10) });
    labB.setPhase('H-async-D2');
    const a2 = setupJoin(labB, { mode: 'reduce', reduceRight: false, reduceExp: '$A + $asyncStep($I, payload)', reduceInit: '0', reduceInitType: 'num' });
    sendAsync(a2.n1);
    await labB.waitFor(function () { return a2.received.length === 1; }, 3000);
    sendAsync(a2.n1);
    await labB.settle(100);
    const asyncD2 = a2.received.length;
    const asyncPayloadD2 = a2.received[0] && a2.received[0].payload;
    labB.closeAll();

    check(checks, '异步归约数据集：D1 输出 30 且重放不重复（下游次数=1）', function () {
        assert.strictEqual(asyncPayload, 30);
        assert.strictEqual(asyncD1, 1);
    });
    check(checks, '重新部署 D2 后重放异步数据：新下游同样恰好 1 份 30', function () {
        assert.strictEqual(asyncPayloadD2, 30);
        assert.strictEqual(asyncD2, 1);
    });

    scenarioReports.push({
        name: name, checks: checks,
        summary: {
            spliceDeployments: [d1, d2],
            asyncDeployments: [
                { label: 'async-D1', downstreamCount: asyncD1, payload: asyncPayload },
                { label: 'async-D2-redeploy', downstreamCount: asyncD2, payload: asyncPayloadD2 }
            ]
        }
    });
}

async function scenarioI_reentrantReplay() {
    const name = 'I. 下游回调内同步重放（重入）：确认先于发送，旧结果不会产生第二份';
    const checks = [];
    const lab = makeLab('I-reentrant-replay');
    lab.setPhase('I');
    const flow = [
        { id: 'join1', type: 'join', wires: [['down']], mode: 'custom', build: 'array', count: 2 },
        { id: 'down', type: 'helper' }
    ];
    lab.loadFlow(flow);
    const n1 = lab.getNode('join1');
    const down = lab.getNode('down');
    const received = [];
    let replayed = false;
    down.on('input', function (msg) {
        received.push(msg);
        if (received.length === 1 && !replayed) {
            replayed = true;
            // Re-entrantly redeliver the confirmed group from inside the
            // downstream input handler, while the first send is still on stack.
            n1.receive({ topic: 'A', payload: 'a1', parts: { id: 'g-reentrant', index: 0, count: 2 } });
            n1.receive({ topic: 'B', payload: 'b1', parts: { id: 'g-reentrant', index: 1, count: 2 } });
        }
    });
    n1.receive({ topic: 'A', payload: 'a1', parts: { id: 'g-reentrant', index: 0, count: 2 } });
    n1.receive({ topic: 'B', payload: 'b1', parts: { id: 'g-reentrant', index: 1, count: 2 } });
    await lab.settle(100);
    check(checks, '重入重放后下游仍只有第一份结果', function () {
        assert.strictEqual(received.length, 1, 'outputs=' + received.length);
        assert.deepStrictEqual(received[0].payload, ['a1', 'b1']);
    });
    check(checks, '重入重放的分片被 replay-drop 抑制', function () {
        assert.ok(hasWarn(lab, 'already completed group ignored'));
    });
    // Reset then replay -> exactly one more output.
    n1.receive({ reset: true });
    n1.receive({ topic: 'A', payload: 'a1', parts: { id: 'g-reentrant', index: 0, count: 2 } });
    n1.receive({ topic: 'B', payload: 'b1', parts: { id: 'g-reentrant', index: 1, count: 2 } });
    await lab.waitFor(function () { return received.length === 2; }, 2000);
    await lab.settle(30);
    check(checks, 'reset 后重放恢复处理，下游总数为 2', function () {
        assert.strictEqual(received.length, 2);
    });
    scenarioReports.push({ name: name, checks: checks, summary: { downstreamCount: received.length } });
    lab.closeAll();
}

function summarizeSummary(s) {
    // Keep report JSON-ish and free of live lab references.
    return JSON.parse(JSON.stringify(s, function (k, v) {
        if (k === 'lab') { return undefined; }
        if (typeof v === 'function') { return undefined; }
        return v;
    }));
}

function writeTrace() {
    fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
    const stream = fs.createWriteStream(TRACE_FILE, { flags: 'w' });
    allTraceEvents.forEach(function (ev) { stream.write(JSON.stringify(ev) + '\n'); });
    stream.end();
    return new Promise(function (resolve) { stream.on('finish', resolve); });
}

function renderReport() {
    const lines = [];
    lines.push('# Join 拼接/异步归约 可追溯验证报告');
    lines.push('');
    lines.push('- 运行时间: ' + new Date().toISOString() + ' (Asia/Shanghai)');
    lines.push('- Node: ' + process.version);
    lines.push('- 被测代码: `packages/node_modules/@node-red/nodes/core/sequence/17-split.js`（工作区修改版）');
    lines.push('- 表达式引擎: 仓库内置 `packages/node_modules/@node-red/util/lib/jsonata.js`（真实 JSONata UMD）');
    lines.push('- 运行方式: `node scripts/verify/join-trace-e2e.js`（零外部依赖，无需 node_modules/网络）');
    lines.push('- 结构化轨迹: `artifacts/join-e2e-trace.jsonl`（' + allTraceEvents.length + ' 个事件）');
    lines.push('');
    lines.push('## 总体结果');
    lines.push('');
    lines.push('**断言通过 ' + passCount + ' / 失败 ' + failCount + '**，场景 ' + scenarioReports.length + ' 个。');
    lines.push('');
    scenarioReports.forEach(function (rep, idx) {
        const ok = rep.checks.every(function (c) { return c.ok; });
        lines.push('## ' + (idx + 1) + '. ' + rep.name);
        lines.push('');
        lines.push('结果: **' + (ok ? 'PASS' : 'FAIL') + '**（' + rep.checks.filter(function (c) { return c.ok; }).length + '/' + rep.checks.length + ' 断言）');
        lines.push('');
        rep.checks.forEach(function (c) {
            lines.push('- ' + (c.ok ? '✅' : '❌') + ' ' + c.name + (c.ok && c.detail ? ' — ' + c.detail : '') + (c.ok ? '' : ' — ' + c.error));
        });
        if (rep.summary) {
            lines.push('');
            lines.push('<details><summary>关键记录（计数/载荷/回调）</summary>');
            lines.push('');
            lines.push('```json');
            lines.push(JSON.stringify(rep.summary, null, 2));
            lines.push('```');
            lines.push('');
            lines.push('</details>');
        }
        lines.push('');
    });
    fs.writeFileSync(REPORT_FILE, lines.join('\n'), 'utf8');
}

async function main() {
    console.log('=== Join node traceable end-to-end verification ===');
    const scenarios = [
        scenarioA_twoTopicSplice,
        scenarioB_manualDuplicateRepair,
        scenarioC_confirmedReplayReset,
        scenarioD_asyncResetStale,
        scenarioE_closeTerminatesAsync,
        scenarioF_errorTerminatesGroup,
        scenarioG_orderAndOverlap,
        scenarioH_redeployReplay,
        scenarioI_reentrantReplay
    ];
    for (const sc of scenarios) {
        console.log('\n--- ' + sc.name + ' ---');
        try {
            await sc();
        } catch (e) {
            failCount++;
            console.log('  SCENARIO ERROR: ' + (e.stack || e.message));
            scenarioReports.push({ name: sc.name, checks: [{ name: 'scenario execution', ok: false, error: e.message }], summary: null });
        }
    }
    await writeTrace();
    renderReport();
    console.log('\n=== SUMMARY: ' + passCount + ' assertions passed, ' + failCount + ' failed ===');
    console.log('trace:  ' + TRACE_FILE + ' (' + allTraceEvents.length + ' events)');
    console.log('report: ' + REPORT_FILE);
    process.exitCode = failCount === 0 ? 0 : 1;
}

if (require.main === module) {
    main().catch(function (e) { console.error(e); process.exit(2); });
}

module.exports = { createAsyncStepHook };
