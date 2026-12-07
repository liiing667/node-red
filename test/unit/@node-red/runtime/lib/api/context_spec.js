/**
 * Copyright JS Foundation and other contributors, http://js.foundation
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 **/


var should = require("should");
var sinon = require("sinon");

var NR_TEST_UTILS = require("nr-test-utils");
var context = NR_TEST_UTILS.require("@node-red/runtime/lib/api/context");

var mockLog = () => ({
    log: sinon.stub(),
    debug: sinon.stub(),
    trace: sinon.stub(),
    warn: sinon.stub(),
    info: sinon.stub(),
    metric: sinon.stub(),
    audit: sinon.stub(),
    _: function() { return "abc";}
});

var mockContext = function(contents) {
    return {
        get: function(key,store,callback) {
            if (contents.hasOwnProperty(store) && contents[store].hasOwnProperty(key)) {
                callback(null,contents[store][key]);
            } else {
                callback(null,undefined);
            }
        },
        set: function (key, value, store, callback) {
            if (contents.hasOwnProperty(store)) {
                if (!value) {
                    delete contents[store][key];
                    callback(null);
                }
            } else {
                callback("err store");
            }
        },
        keys: function (store, callback) {
            if (contents.hasOwnProperty(store)) {
                callback(null, Object.keys(contents[store]));
            } else {
                callback("err store");
            }
        }
    };
};

describe("runtime-api/context", function() {
    var globalContext, flowContext, nodeContext, contexts;
    var checkpointStubs;

    beforeEach(function() {
        globalContext = { default: { abc: 111 }, file: { abc: 222 } };
        flowContext = { default: { abc: 333 }, file: { abc: 444 } };
        nodeContext = { default: { abc: 555 }, file: { abc: 666 } };
        contexts = {
            global: mockContext(globalContext),
            flow1: mockContext(flowContext)
        };
        checkpointStubs = {
            listContextCheckpoints: sinon.stub().returns([]),
            getContextCheckpoint: sinon.stub(),
            createContextCheckpoint: sinon.stub(),
            updateContextCheckpoint: sinon.stub(),
            diffContextCheckpoint: sinon.stub(),
            restoreContextCheckpoint: sinon.stub()
        };
        context.init({
            nodes: {
                listContextStores: function() {
                    return { default: 'default', stores: [ 'default', 'file' ] };
                },
                getContext: function(id) {
                    return contexts[id];
                },
                getNode: function(id) {
                    if (id === 'known') {
                        return {
                            context: function() { return mockContext(nodeContext); }
                        };
                    } else {
                        return null;
                    }
                },
                listContextCheckpoints: checkpointStubs.listContextCheckpoints,
                getContextCheckpoint: checkpointStubs.getContextCheckpoint,
                createContextCheckpoint: checkpointStubs.createContextCheckpoint,
                updateContextCheckpoint: checkpointStubs.updateContextCheckpoint,
                diffContextCheckpoint: checkpointStubs.diffContextCheckpoint,
                restoreContextCheckpoint: checkpointStubs.restoreContextCheckpoint
            },
            settings: {
                functionGlobalContext: {
                    fgc:1234
                }
            },
            log: mockLog()
        });
    });

    describe("getValue", function() {
        it('gets global value of default store', function() {
            return context.getValue({
                scope: 'global',
                id: undefined,
                store: undefined, // use default
                key: 'abc'
            }).then(function(result) {
                result.should.have.property('msg','111');
                result.should.have.property('format','number');
            });
        });

        it('gets global value of specified store', function() {
            return context.getValue({
                scope: 'global',
                id: undefined,
                store: 'file',
                key: 'abc'
            }).then(function(result) {
                result.should.have.property('msg','222');
                result.should.have.property('format','number');
            });
        });

        it('gets flow value of default store', function() {
            return context.getValue({
                scope: 'flow',
                id: 'flow1',
                store: undefined, // use default
                key: 'abc'
            }).then(function(result) {
                result.should.have.property('msg','333');
                result.should.have.property('format','number');
            });
        });

        it('gets flow value of specified store', function() {
            return context.getValue({
                scope: 'flow',
                id: 'flow1',
                store: 'file',
                key: 'abc'
            }).then(function(result) {
                result.should.have.property('msg','444');
                result.should.have.property('format','number');
            });
        });

        it('gets node value of default store', function() {
            return context.getValue({
                scope: 'node',
                id: 'known',
                store: undefined, // use default
                key: 'abc'
            }).then(function(result) {
                result.should.have.property('msg','555');
                result.should.have.property('format','number');
            });
        });

        it('gets node value of specified store', function() {
            return context.getValue({
                scope: 'node',
                id: 'known',
                store: 'file',
                key: 'abc'
            }).then(function(result) {
                result.should.have.property('msg','666');
                result.should.have.property('format','number');
            });
        });

        it('404s for unknown store', function(done) {
            context.getValue({
                scope: 'global',
                id: undefined,
                store: 'unknown',
                key: 'abc'
            }).then(function(result) {
                done("getValue for unknown store should not resolve");
            }).catch(function(err) {
                err.should.have.property('code','not_found');
                err.should.have.property('status',404);
                done();
            });
        });

        it('gets all global value properties', function() {
            return context.getValue({
                scope: 'global',
                id: undefined,
                store: undefined, // use default
                key: undefined, //
            }).then(function(result) {
                result.should.eql({
                    default: { abc: { msg: '111', format: 'number' } },
                    file: { abc: { msg: '222', format: 'number' } }
                });
            });
        });

        it('gets all flow value properties', function() {
            return context.getValue({
                scope: 'flow',
                id: 'flow1',
                store: undefined, // use default
                key: undefined, //
            }).then(function(result) {
                result.should.eql({
                    default: { abc: { msg: '333', format: 'number' } },
                    file: { abc: { msg: '444', format: 'number' } }
                });
            });
        });

        it('gets all node value properties', function() {
            return context.getValue({
                scope: 'node',
                id: 'known',
                store: undefined, // use default
                key: undefined, //
            }).then(function(result) {
                result.should.eql({
                    default: { abc: { msg: '555', format: 'number' } },
                    file: { abc: { msg: '666', format: 'number' } }
                });
            });
        });

        it('gets empty object when specified context doesn\'t exist', function() {
            return context.getValue({
                scope: 'node',
                id: 'non-existent',
                store: 'file',
                key: 'abc'
            }).then(function(result) {
                result.should.be.an.Object();
                result.should.be.empty();
            });
        });
    });

    describe("delete", function () {
        it('deletes global value of default store', function () {
            return context.delete({
                scope: 'global',
                id: undefined,
                store: undefined, // use default
                key: 'abc'
            }).then(function () {
                globalContext.should.eql({
                    default: {}, file: { abc: 222 }
                });
            });
        });

        it('deletes global value of specified store', function () {
            return context.delete({
                scope: 'global',
                id: undefined,
                store: 'file',
                key: 'abc'
            }).then(function () {
                globalContext.should.eql({
                    default: { abc: 111 }, file: {}
                });
            });
        });

        it('deletes flow value of default store', function () {
            return context.delete({
                scope: 'flow',
                id: 'flow1',
                store: undefined, // use default
                key: 'abc'
            }).then(function () {
                flowContext.should.eql({
                    default: {}, file: { abc: 444 }
                });
            });
        });

        it('deletes flow value of specified store', function () {
            return context.delete({
                scope: 'flow',
                id: 'flow1',
                store: 'file',
                key: 'abc'
            }).then(function () {
                flowContext.should.eql({
                    default: { abc: 333 }, file: {}
                });
            });
        });

        it('deletes node value of default store', function () {
            return context.delete({
                scope: 'node',
                id: 'known',
                store: undefined, // use default
                key: 'abc'
            }).then(function () {
                nodeContext.should.eql({
                    default: {}, file: { abc: 666 }
                });
            });
        });

        it('deletes node value of specified store', function () {
            return context.delete({
                scope: 'node',
                id: 'known',
                store: 'file',
                key: 'abc'
            }).then(function () {
                nodeContext.should.eql({
                    default: { abc: 555 }, file: {}
                });
            });
        });

        it('rejects and does not report success when the store fails to delete', function () {
            contexts['failing'] = {
                get: function(key,store,callback) { callback(null,undefined); },
                set: function(key,value,store,callback) { callback(new Error("store write failed")); },
                keys: function(store,callback) { callback(null,[]); }
            };
            return context.delete({
                scope: 'flow',
                id: 'failing',
                store: 'file',
                key: 'abc'
            }).then(function() {
                should.fail("delete should not report success");
            }).catch(function(err) {
                err.code.should.equal("unexpected_error");
                err.status.should.equal(400);
            });
        });

        it('does nothing when specified context doesn\'t exist', function() {
            return context.delete({
                scope: 'node',
                id: 'non-existent',
                store: 'file',
                key: 'abc'
            }).then(function(result) {
                should.not.exist(result);
                nodeContext.should.eql({
                    default: { abc: 555 }, file: { abc: 666 }
                });
            });
        });

        it('404s for unknown store', function (done) {
            context.delete({
                scope: 'global',
                id: undefined,
                store: 'unknown',
                key: 'abc'
            }).then(function () {
                done("delete for unknown store should not resolve");
            }).catch(function (err) {
                err.should.have.property('code', 'not_found');
                err.should.have.property('status', 404);
                done();
            });
        });
    });

    describe("checkpoints", function () {
        it('lists checkpoints', function () {
            checkpointStubs.listContextCheckpoints.returns([{id:'cp-1',status:'ready'}]);
            return context.listCheckpoints({}).then(function(result) {
                result.should.have.length(1);
                result[0].should.have.property('id','cp-1');
            });
        });

        it('creates a checkpoint with the given scopes', function () {
            checkpointStubs.createContextCheckpoint.resolves({id:'cp-1',status:'ready'});
            return context.createCheckpoint({scopes:['global']}).then(function(result) {
                checkpointStubs.createContextCheckpoint.calledWith(['global']).should.be.true();
                result.should.have.property('id','cp-1');
            });
        });

        it('maps an unknown checkpoint to a 404', function () {
            var err = new Error('unknown');
            err.code = 'not_found';
            checkpointStubs.getContextCheckpoint.rejects(err);
            return context.getCheckpoint({checkpoint:'cp-unknown'}).then(function() {
                should.fail("should not resolve");
            }).catch(function(err) {
                err.should.have.property('code','not_found');
                err.should.have.property('status',404);
            });
        });

        it('revises a checkpoint', function () {
            checkpointStubs.updateContextCheckpoint.resolves({id:'cp-1',status:'ready'});
            var data = {global:{memory:{a:1}}};
            return context.updateCheckpoint({checkpoint:'cp-1',data:data}).then(function(result) {
                checkpointStubs.updateContextCheckpoint.calledWith('cp-1',data).should.be.true();
                result.should.have.property('status','ready');
            });
        });

        it('diffs a checkpoint', function () {
            checkpointStubs.diffContextCheckpoint.resolves({id:'cp-1',scopes:{}});
            return context.diffCheckpoint({checkpoint:'cp-1'}).then(function(result) {
                checkpointStubs.diffContextCheckpoint.calledWith('cp-1').should.be.true();
                result.should.have.property('id','cp-1');
            });
        });

        it('restores a checkpoint only when confirmed', function () {
            checkpointStubs.restoreContextCheckpoint.resolves({id:'cp-1',status:'restored'});
            return context.restoreCheckpoint({checkpoint:'cp-1',confirm:true}).then(function(result) {
                checkpointStubs.restoreContextCheckpoint.calledWith('cp-1',{confirm:true}).should.be.true();
                result.should.have.property('status','restored');
            });
        });

        it('passes a missing confirmation through as false', function () {
            var err = new Error('confirmation required');
            err.code = 'confirmation_required';
            checkpointStubs.restoreContextCheckpoint.rejects(err);
            return context.restoreCheckpoint({checkpoint:'cp-1'}).then(function() {
                should.fail("should not resolve");
            }).catch(function(err) {
                checkpointStubs.restoreContextCheckpoint.calledWith('cp-1',{confirm:false}).should.be.true();
                err.should.have.property('code','confirmation_required');
                err.should.have.property('status',400);
            });
        });

        it('surfaces invalid key details on restore failure', function () {
            var err = new Error('invalid keys');
            err.code = 'invalid_keys';
            err.details = { invalidKeys: [{scope:'global',store:'memory',key:'.bad'}] };
            checkpointStubs.restoreContextCheckpoint.rejects(err);
            return context.restoreCheckpoint({checkpoint:'cp-1',confirm:true}).then(function() {
                should.fail("should not resolve");
            }).catch(function(err) {
                err.should.have.property('code','invalid_keys');
                err.should.have.property('status',400);
                err.invalidKeys.should.have.length(1);
                err.invalidKeys[0].should.have.property('key','.bad');
            });
        });
    });
});
