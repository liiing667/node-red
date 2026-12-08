/**
 * Traceable verification lab for the Node-RED join (sequence) node.
 *
 * This harness loads the REAL modified node factory
 * (`packages/node_modules/@node-red/nodes/core/sequence/17-split.js`) and the
 * REAL self-contained JSONata build shipped with `@node-red/util`, but supplies
 * a small, faithful `RED` runtime double (node base, message helpers, i18n
 * from the real en-US messages, memory context and callback-style expression
 * evaluation). It needs no `node_modules` and no network.
 *
 * It is used by:
 *   - scripts/verify/join-trace-e2e.js  (the end-to-end trace demonstration)
 *   - the offline Mocha shim in /tmp    (runs the added *_spec.js tests)
 *
 * Every relevant processing step can be recorded as a JSONL trace event via
 * `lab.trace(...)`.
 */
'use strict';

const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const JOIN_NODE_FILE = path.join(REPO_ROOT,
    'packages/node_modules/@node-red/nodes/core/sequence/17-split.js');
const JSONATA_FILE = path.join(REPO_ROOT,
    'packages/node_modules/@node-red/util/lib/jsonata.js');
const MESSAGES_FILE = path.join(REPO_ROOT,
    'packages/node_modules/@node-red/nodes/locales/en-US/messages.json');

const MESSAGES = JSON.parse(fs.readFileSync(MESSAGES_FILE, 'utf8'));

// Shared across lab instances in one process so a test that sets
// RED.settings.nodeMessageBufferMaxLength on the top-level RED is observed by
// every node loaded through a helper shim (mirrors the single runtime RED).
const SHARED_SETTINGS = {};

/** Resolve a dotted i18n key (e.g. "join.duplicate-part") and substitute __x__ tokens. */
function translate(key, args) {
    const parts = String(key).split('.');
    let cur = MESSAGES;
    for (const p of parts) {
        if (cur && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, p)) {
            cur = cur[p];
        } else {
            cur = undefined;
            break;
        }
    }
    let text = typeof cur === 'string' ? cur : key;
    if (args && typeof args === 'object') {
        Object.keys(args).forEach(function (k) {
            text = text.replace(new RegExp('__' + k + '__', 'g'), String(args[k]));
        });
    }
    return text;
}

/** Minimal Node-RED compatible getMessageProperty (dotted / bracket paths). */
function getMessageProperty(msg, prop) {
    if (prop === undefined || prop === null) { return msg; }
    if (typeof prop !== 'string') { return undefined; }
    const parts = prop.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
    let cur = msg;
    for (const p of parts) {
        if (cur === null || cur === undefined) { return undefined; }
        cur = cur[p];
    }
    return cur;
}

/** Minimal Node-RED compatible setMessageProperty (creates intermediate objects). */
function setMessageProperty(msg, prop, value) {
    if (prop === undefined || prop === null || typeof prop !== 'string') {
        msg.payload = value;
        return;
    }
    const parts = prop.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
    let cur = msg;
    for (let i = 0; i < parts.length - 1; i++) {
        const p = parts[i];
        if (cur[p] === null || typeof cur[p] !== 'object') { cur[p] = {}; }
        cur = cur[p];
    }
    cur[parts[parts.length - 1]] = value;
}

function cloneMessage(msg) {
    if (typeof structuredClone === 'function') {
        // structuredClone downgrades Buffer to a plain Uint8Array, whereas the
        // real Node-RED cloneMessage preserves Buffer instances. Clone by hand
        // for the message shapes used by the sequence nodes.
        return clonePreservingBuffers(msg);
    }
    return JSON.parse(JSON.stringify(msg));
}

function clonePreservingBuffers(value, seen) {
    if (value === null || typeof value !== 'object') { return value; }
    if (Buffer.isBuffer(value)) { return Buffer.from(value); }
    if (value instanceof Date) { return new Date(value.getTime()); }
    if (value instanceof RegExp) { return new RegExp(value.source, value.flags); }
    if (seen && seen.has(value)) { return seen.get(value); }
    const nextSeen = seen || new WeakMap();
    if (Array.isArray(value)) {
        const out = [];
        nextSeen.set(value, out);
        for (let i = 0; i < value.length; i++) { out[i] = clonePreservingBuffers(value[i], nextSeen); }
        return out;
    }
    const out = {};
    nextSeen.set(value, out);
    Object.keys(value).forEach(function (k) {
        // Use defineProperty so an own "__proto__" key is copied as an own
        // data property instead of invoking the Object.prototype setter.
        Object.defineProperty(out, k, {
            value: clonePreservingBuffers(value[k], nextSeen),
            writable: true,
            enumerable: true,
            configurable: true
        });
    });
    return out;
}

/** Memory context store mirroring the callback/optional-callback contract. */
function createMemoryStore(lab, scope) {
    const map = new Map();
    return {
        scope: scope,
        get: function (key, storeOrCb, maybeCb) {
            const cb = typeof storeOrCb === 'function' ? storeOrCb : maybeCb;
            const value = map.has(key) ? map.get(key) : undefined;
            lab.trace('context-get', { scope: scope, key: key, hasValue: map.has(key) });
            if (cb) {
                setImmediate(function () { cb(null, value); });
                return;
            }
            return value;
        },
        set: function (key, value, storeOrCb, maybeCb) {
            const cb = typeof storeOrCb === 'function' ? storeOrCb : maybeCb;
            // The real Context API accepts an array of keys with an array of
            // values for a bulk set: set(["one","two"],[1,2],"memory",cb).
            if (Array.isArray(key)) {
                key.forEach(function (k, i) { map.set(k, Array.isArray(value) ? value[i] : value); });
                lab.trace('context-set-bulk', { scope: scope, keys: key });
            } else {
                map.set(key, value);
                lab.trace('context-set', { scope: scope, key: key, value: summarize(value) });
            }
            if (cb) { setImmediate(function () { cb(); }); }
        },
        keys: function () { return Array.from(map.keys()); },
        clean: function () { map.clear(); },
        _map: map
    };
}

function summarize(value, depth) {
    depth = depth || 0;
    if (depth > 4) { return '[depth]'; }
    if (value === null) { return null; }
    const t = typeof value;
    if (t === 'string' || t === 'number' || t === 'boolean') { return value; }
    if (Buffer.isBuffer(value)) { return '<Buffer ' + value.length + ' bytes>'; }
    if (Array.isArray(value)) { return value.slice(0, 12).map(function (v) { return summarize(v, depth + 1); }); }
    if (t === 'object') {
        const out = {};
        Object.keys(value).slice(0, 12).forEach(function (k) {
            if (k === '_msgid') { return; }
            out[k] = summarize(value[k], depth + 1);
        });
        return out;
    }
    return String(value);
}

/**
 * LabNode: the runtime side of a loaded node. The join factory calls
 * RED.nodes.createNode(this, config) inside its constructor; we then switch
 * the instance prototype to this EventEmitter-derived base so `this.on(...)`,
 * `this.emit(...)`, warn/error/context/receive/close all behave like the
 * real runtime Node.
 */
class LabNode extends EventEmitter {
    constructor(config, lab) {
        super();
        this.config = config || {};
        this.lab = lab;
        this.id = (config && config.id) || ('node-' + lab.nextNodeId());
        this.type = (config && config.type) || 'helper';
        this.name = config && config.name;
        this.z = config && config.z;
        this._closed = false;
    }

    context() {
        if (!this._context) {
            this._context = {
                flow: this.lab.flowStoreFor(this.z || this.id),
                global: this.lab.globalStore,
                node: this.lab.nodeStoreFor(this.id)
            };
        }
        return this._context;
    }

    warn(message) {
        const text = typeof message === 'string' ? message : summarize(message);
        this.lab.warnings.push({ nodeId: this.id, type: this.type, message: text, at_ms: this.lab.elapsed() });
        this.lab.logEvents.push({ level: 'warn', id: this.id, type: this.type, msg: text, at_ms: this.lab.elapsed() });
        this.lab.trace('node-warn', { nodeId: this.id, type: this.type, message: text });
    }

    error(message, msg) {
        const text = message instanceof Error ? message.message : String(message);
        this.lab.errors.push({ nodeId: this.id, type: this.type, message: text, at_ms: this.lab.elapsed() });
        this.lab.logEvents.push({ level: 'error', id: this.id, type: this.type, msg: text, at_ms: this.lab.elapsed() });
        this.lab.trace('node-error', { nodeId: this.id, type: this.type, message: text });
    }

    log() { /* tests inspect trace/warnings; stdout stays quiet */ }
    debug() { }
    trace_log() { }

    /** Mirrors Node-RED Node.prototype.receive: assign _msgid then emit input. */
    receive(msg) {
        if (!msg || typeof msg !== 'object') { msg = {}; }
        if (!Object.prototype.hasOwnProperty.call(msg, '_msgid')) {
            msg._msgid = 'msg-' + (this.lab.nextMsgId());
        }
        const lab = this.lab;
        const sendFn = function (outMsg) { return lab.route(thisNode, outMsg); };
        const thisNode = this;
        const doneFn = function (err) { lab.complete(thisNode, msg, err); };
        lab.trace('receive', {
            nodeId: this.id,
            msgid: msg._msgid,
            topic: msg.topic,
            payload: summarize(msg.payload),
            parts: msg.parts ? { id: msg.parts.id, index: msg.parts.index, count: msg.parts.count } : undefined,
            reset: !!msg.reset
        });
        // EventEmitter.emit forwards (msg, send, done) to the registered input handler.
        this.emit('input', msg, sendFn, doneFn);
    }

    /** Simulate runtime close/undeploy: run registered close handlers. */
    close() {
        if (this._closed) { return; }
        this._closed = true;
        this.lab.trace('node-close', { nodeId: this.id, type: this.type });
        this.emit('close');
        this.removeAllListeners('close');
        this.removeAllListeners('input');
    }
}

function createLab(options) {
    options = options || {};
    const tracePath = Object.prototype.hasOwnProperty.call(options, 'tracePath')
        ? options.tracePath
        : path.join(REPO_ROOT, 'artifacts', 'join-e2e-trace.jsonl');

    const lab = {
        options: options,
        seq: 0,
        t0: Date.now(),
        phase: 'init',
        traceEvents: [],
        nodesById: Object.create(null),
        nodeOrder: [],
        types: Object.create(null),
        outputs: [],          // every message delivered to a downstream helper node
        completions: [],      // done() ledger for every receive()
        warnings: [],
        errors: [],
        logEvents: [],        // Node-RED log_helper shaped events for helper.log() shims
        _nodeIdSeq: 0,
        _msgIdSeq: 0,
        _flowStores: Object.create(null),
        globalStore: null,
        traceStream: null,
        registerJsonataFunction: options.registerJsonataFunction || null
    };
    lab.globalStore = createMemoryStore(lab, 'global');

    if (tracePath) {
        fs.mkdirSync(path.dirname(tracePath), { recursive: true });
        lab.traceStream = fs.createWriteStream(tracePath, { flags: 'w' });
    }

    lab.elapsed = function () { return Date.now() - lab.t0; };
    lab.nextNodeId = function () { return ++lab._nodeIdSeq; };
    lab.nextMsgId = function () { return ++lab._msgIdSeq; };

    lab.setPhase = function (phase) { lab.phase = phase; lab.trace('phase', { phase: phase }); };

    lab.trace = function (kind, data) {
        const ev = {
            seq: lab.seq++,
            at_ms: lab.elapsed(),
            iso: new Date().toISOString(),
            phase: lab.phase,
            kind: kind
        };
        if (data) { Object.keys(data).forEach(function (k) { ev[k] = data[k]; }); }
        lab.traceEvents.push(ev);
        if (lab.traceStream) { lab.traceStream.write(JSON.stringify(ev) + '\n'); }
        if (options.verbose) {
            console.log('[' + ev.at_ms + 'ms] ' + kind + ' ' + JSON.stringify(data || {}));
        }
        return ev;
    };

    lab.flowStoreFor = function (scope) {
        const key = scope || '_default_flow';
        if (!lab._flowStores[key]) { lab._flowStores[key] = createMemoryStore(lab, 'flow:' + key); }
        return lab._flowStores[key];
    };
    lab.nodeStoreFor = function (id) {
        if (!lab._nodeStores) { lab._nodeStores = Object.create(null); }
        if (!lab._nodeStores[id]) { lab._nodeStores[id] = createMemoryStore(lab, 'node:' + id); }
        return lab._nodeStores[id];
    };

    // ---- RED runtime double -------------------------------------------------
    const jsonataFactory = require(JSONATA_FILE);

    function prepareJSONataExpression(value, node) {
        const expr = jsonataFactory(value);
        expr._expressionText = value;
        expr.assign('flowContext', function (val, store) {
            return node.context().flow.get(val, store);
        });
        expr.assign('globalContext', function (val, store) {
            return node.context().global.get(val, store);
        });
        expr.assign('env', function (name) { return process.env[name]; });
        expr._legacyMode = /(^|[^a-zA-Z0-9_'".])msg([^a-zA-Z0-9_'"]|$)/.test(String(value));
        expr._node = node;
        if (typeof lab.registerJsonataFunction === 'function') {
            lab.registerJsonataFunction(expr, node, lab);
        }
        lab.trace('jsonata-prepared', { expression: value });
        return expr;
    }

    function evaluateJSONataExpression(expr, msg, callback) {
        const context = expr._legacyMode ? { msg: msg } : msg;
        const bindings = {};
        if (callback) {
            // Mirror @node-red/util: callback evaluation swaps in promise-based
            // context functions so context access (and any async registered
            // function) makes evaluation genuinely asynchronous.
            bindings.flowContext = function (val, store) {
                return new Promise(function (resolve, reject) {
                    expr._node.context().flow.get(val, store, function (err, v) {
                        if (err) { reject(err); } else { resolve(v); }
                    });
                });
            };
            bindings.globalContext = function (val, store) {
                return new Promise(function (resolve, reject) {
                    expr._node.context().global.get(val, store, function (err, v) {
                        if (err) { reject(err); } else { resolve(v); }
                    });
                });
            };
        }
        let promise;
        try {
            promise = Promise.resolve(expr.evaluate(context, bindings));
        } catch (e) {
            callback(e);
            return;
        }
        promise.then(function (result) {
            lab.trace('jsonata-eval-result', {
                expression: expr._expressionText,
                result: summarize(result)
            });
            callback(null, result);
        }, function (err) {
            lab.trace('jsonata-eval-error', {
                expression: expr._expressionText,
                error: err && (err.message || String(err))
            });
            callback(err);
        });
    }

    function evaluateNodeProperty(value, type, node, msg, callback) {
        let result = value;
        if (type === 'str') { result = '' + value; }
        else if (type === 'num') { result = Number(value); }
        else if (type === 'bool') { result === true || /^true$/i.test(String(value)); }
        else if (type === 'json') { result = JSON.parse(value); }
        else if (type === 're') { result = new RegExp(value); }
        else if (type === 'bin') { result = Buffer.from(JSON.parse(value)); }
        else if (type === 'env') { result = process.env[value]; }
        else if (type === 'jsonata') {
            const expr = prepareJSONataExpression(value, node);
            evaluateJSONataExpression(expr, msg || {}, callback);
            return;
        }
        else if (type === 'msg' && msg) { result = getMessageProperty(msg, value); }
        else if ((type === 'flow' || type === 'global') && node) {
            result = node.context()[type].get(value);
            if (callback) { callback(null, result); return; }
        }
        if (callback) { callback(null, result); } else { return result; }
    }

    lab.RED = {
        _: options.i18n === 'keys'
            ? function (key) { return key; }
            : translate,
        settings: SHARED_SETTINGS,
        util: {
            getMessageProperty: getMessageProperty,
            setMessageProperty: setMessageProperty,
            cloneMessage: cloneMessage,
            generateId: function () { return 'lab-id-' + (++lab._nodeIdSeq) + '-' + Date.now().toString(36); },
            prepareJSONataExpression: prepareJSONataExpression,
            evaluateJSONataExpression: evaluateJSONataExpression,
            evaluateNodeProperty: evaluateNodeProperty
        },
        nodes: {
            createNode: function (node, config) {
                EventEmitter.call(node);
                Object.setPrototypeOf(node, LabNode.prototype);
                node.lab = lab;
                node.config = config || {};
                node.id = (config && config.id) || node.id;
                node.type = (config && config.type) || node.type;
                node.name = config && config.name;
                node.z = config && config.z;
                node._closed = false;
            },
            registerType: function (type, ctor) {
                lab.types[type] = ctor;
                lab.trace('register-type', { type: type });
            }
        }
    };

    // ---- Flow loading / routing --------------------------------------------
    lab.loadFactory = function (factory) {
        if (typeof factory !== 'function') {
            throw new Error('join-lab: node factory must be a function');
        }
        factory(lab.RED);
        return lab.types.join;
    };

    lab.loadFlow = function (flow) {
        (flow || []).forEach(function (cfg) {
            let node;
            const ctor = lab.types[cfg.type];
            if (typeof ctor === 'function') {
                try {
                    node = new ctor(cfg);
                    // The constructor called RED.nodes.createNode which swaps
                    // the prototype to LabNode.prototype; make sure the lab
                    // reference and EventEmitter state are present.
                    if (!(node instanceof LabNode)) {
                        Object.setPrototypeOf(node, LabNode.prototype);
                        EventEmitter.call(node);
                        node.lab = lab;
                    }
                } catch (e) {
                    lab.trace('node-ctor-error', { id: cfg.id, type: cfg.type, error: e.message });
                    node = new LabNode(cfg, lab);
                }
            } else {
                node = new LabNode(cfg, lab);
            }
            lab.nodesById[cfg.id] = node;
            lab.nodeOrder.push(cfg.id);
            lab.trace('node-loaded', { id: cfg.id, type: cfg.type, mode: cfg.mode });
        });
        return lab;
    };

    lab.getNode = function (id) { return lab.nodesById[id]; };

    lab.route = function (source, outMsg) {
        const wires = (source.config && source.config.wires) || [];
        const targets = [];
        wires.forEach(function (wire) {
            (wire || []).forEach(function (targetId) {
                const target = lab.nodesById[targetId];
                if (target) { targets.push(target); }
                else { lab.trace('route-missing-target', { from: source.id, target: targetId }); }
            });
        });
        lab.outputs.push({
            at_ms: lab.elapsed(),
            from: source.id,
            targets: targets.map(function (t) { return t.id; }),
            msg: outMsg
        });
        lab.trace('downstream-output', {
            from: source.id,
            targets: targets.map(function (t) { return t.id; }),
            payload: summarize(outMsg && outMsg.payload),
            partsId: outMsg && outMsg.parts && outMsg.parts.id
        });
        targets.forEach(function (target) {
            try {
                target.receive(outMsg);
            } catch (e) {
                lab.trace('route-delivery-error', { target: target.id, error: e.message });
                throw e;
            }
        });
    };

    lab.complete = function (node, msg, err) {
        const errText = err ? (err.message || String(err)) : null;
        const rec = {
            at_ms: lab.elapsed(),
            nodeId: node && node.id,
            msgid: msg && msg._msgid,
            partsId: msg && msg.parts && msg.parts.id,
            index: msg && msg.parts && msg.parts.index,
            error: errText
        };
        lab.completions.push(rec);
        if (err && node) {
            // Mirror the runtime's Node._complete(error) -> node.error log path
            // so helper.log() spies (used by existing specs) can observe it.
            lab.logEvents.push({ level: 'error', id: node.id, type: node.type, msg: errText, at_ms: lab.elapsed() });
        }
        lab.trace('message-done', rec);
    };

    lab.closeAll = function () {
        lab.nodeOrder.forEach(function (id) {
            const n = lab.nodesById[id];
            if (n && typeof n.close === 'function') {
                try { n.close(); } catch (e) { lab.trace('close-error', { id: id, error: e.message }); }
            }
        });
        if (lab.traceStream) { lab.traceStream.end(); lab.traceStream = null; }
    };

    lab.wait = function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };

    /** Poll until predicate() truthy or timeout; returns the predicate value. */
    lab.waitFor = async function (predicate, timeoutMs, intervalMs) {
        timeoutMs = timeoutMs === undefined ? 3000 : timeoutMs;
        intervalMs = intervalMs || 5;
        const start = Date.now();
        let last;
        while (Date.now() - start < timeoutMs) {
            last = predicate();
            if (last) { return last; }
            await lab.wait(intervalMs);
        }
        return predicate();
    };

    /** Let pending microtasks/timers drain. */
    lab.settle = async function (ms) { await lab.wait(ms === undefined ? 30 : ms); };

    lab.outputsTo = function (targetId) {
        return lab.outputs.filter(function (o) { return o.targets.indexOf(targetId) !== -1; });
    };

    lab.closeTrace = function () {
        if (lab.traceStream) { lab.traceStream.end(); lab.traceStream = null; }
    };

    return lab;
}

/** Load the real join node factory (cached by require). */
function loadJoinFactory() {
    delete require.cache[require.resolve(JOIN_NODE_FILE)];
    return require(JOIN_NODE_FILE);
}

module.exports = {
    createLab: createLab,
    loadJoinFactory: loadJoinFactory,
    translate: translate,
    summarize: summarize,
    REPO_ROOT: REPO_ROOT,
    JOIN_NODE_FILE: JOIN_NODE_FILE
};
