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
var clone = require("clone");
var NR_TEST_UTILS = require("nr-test-utils");

var flows = NR_TEST_UTILS.require("@node-red/runtime/lib/flows");
var RedNode = NR_TEST_UTILS.require("@node-red/runtime/lib/nodes/Node");
var RED = NR_TEST_UTILS.require("@node-red/runtime/lib/nodes");
var events = NR_TEST_UTILS.require("@node-red/util/lib/events");
var credentials = NR_TEST_UTILS.require("@node-red/runtime/lib/nodes/credentials");
var typeRegistry = NR_TEST_UTILS.require("@node-red/registry")
var Flow = NR_TEST_UTILS.require("@node-red/runtime/lib/flows/Flow");

describe('flows/index', function() {

    var storage;
    var eventsOn;
    var credentialsClean;
    var credentialsLoad;
    var credentialsAdd;

    var flowCreate;
    var getType;
    var checkFlowDependencies;

    var mockLog = {
        log: sinon.stub(),
        debug: sinon.stub(),
        trace: sinon.stub(),
        warn: sinon.stub(),
        info: sinon.stub(),
        metric: sinon.stub(),
        _: function() { return "abc"}
    }


    before(function() {
        getType = sinon.stub(typeRegistry,"get").callsFake(function(type) {
            return type.indexOf('missing') === -1;
        });
        checkFlowDependencies = sinon.stub(typeRegistry, "checkFlowDependencies").callsFake(async function(flow) {
            if (flow[0].id === "node-with-missing-modules") {
                throw new Error("Missing module");
            }
        });
    });

    after(function() {
        getType.restore();
        checkFlowDependencies.restore();
    });


    beforeEach(function() {
        eventsOn = sinon.spy(events,"on");
        credentialsClean = sinon.stub(credentials,"clean").callsFake(function(conf) {
            conf.forEach(function(n) {
                delete n.credentials;
            });
            return Promise.resolve();
        });
        credentialsLoad = sinon.stub(credentials,"load").callsFake(function(creds) {
            if (creds && creds.hasOwnProperty("$") && creds['$'] === "fail") {
                return Promise.reject("creds error");
            }
            return Promise.resolve();
        });
        credentialsAdd = sinon.stub(credentials,"add").callsFake(async function(id, conf){})
        flowCreate = sinon.stub(Flow,"create").callsFake(function(parent, global, flow) {
            var id;
            if (typeof flow === 'undefined') {
                flow = global;
                id = '_GLOBAL_';
            } else {
                id = flow.id;
            }
            flowCreate.flows[id] = {
                flow: flow,
                global: global,
                start: sinon.spy(async() => {}),
                update: sinon.spy(),
                stop: sinon.spy(),
                getActiveNodes: function() {
                    return flow.nodes||{};
                },
                handleError: sinon.spy(),
                handleStatus: sinon.spy()

            }
            return flowCreate.flows[id];
        });
        flowCreate.flows = {};

        storage = {
            saveFlows: function(conf) {
                storage.conf = conf;
                return Promise.resolve();
            }
        }
    });

    afterEach(function(done) {
        eventsOn.restore();
        credentialsClean.restore();
        credentialsLoad.restore();
        credentialsAdd.restore();
        flowCreate.restore();

        flows.stopFlows().then(done);

    });
    // describe('#init',function() {
    //     it('registers the type-registered handler', function() {
    //         flows.init({},{});
    //         eventsOn.calledOnce.should.be.true();
    //     });
    // });

    describe('#setFlows', function() {
        it('sets the full flow', function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            flows.init({log:mockLog, settings:{},storage:storage});
            flows.setFlows(originalConfig).then(function() {
                credentialsClean.called.should.be.true();
                storage.hasOwnProperty('conf').should.be.true();
                flows.getFlows().flows.should.eql(originalConfig);
                done();
            });

        });
        it('loads the full flow for type load', function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            var loadStorage = {
                saveFlows: function(conf) {
                    loadStorage.conf = conf;
                    return Promise.resolve(456);
                },
                getFlows: function() {
                    return Promise.resolve({flows:originalConfig,rev:123})
                }
            }
            flows.init({log:mockLog, settings:{},storage:loadStorage});
            flows.setFlows(originalConfig,"load").then(function() {
                credentialsClean.called.should.be.false();
                // 'load' type does not trigger a save
                loadStorage.hasOwnProperty('conf').should.be.false();
                flows.getFlows().flows.should.eql(originalConfig);
                done();
            });

        });

        it('extracts credentials from the full flow', function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[],credentials:{"a":1}},
                {id:"t1",type:"tab"}
            ];
            flows.init({log:mockLog, settings:{},storage:storage});
            flows.setFlows(originalConfig).then(function() {
                credentialsClean.called.should.be.true();
                storage.hasOwnProperty('conf').should.be.true();
                var cleanedFlows = flows.getFlows();
                storage.conf.flows.should.eql(cleanedFlows.flows);
                cleanedFlows.flows.should.not.eql(originalConfig);
                cleanedFlows.flows[0].credentials = {"a":1};
                cleanedFlows.flows.should.eql(originalConfig);
                done();
            });
        });

        it('rejects a flow containing an unsafe node id', async function() {
            var originalConfig = [
                {id:"__proto__",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            flows.init({log:mockLog, settings:{},storage:storage});
            await flows.setFlows(originalConfig).should.be.rejectedWith({code:"invalid_flow_id"});
            credentialsClean.called.should.be.false();
            storage.hasOwnProperty('conf').should.be.false();
        });

        it('sets the full flow including credentials', function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            var credentials = {"t1-1":{"a":1}};

            flows.init({log:mockLog, settings:{},storage:storage});
            flows.setFlows(originalConfig,credentials).then(function() {
                credentialsClean.called.should.be.true();
                credentialsAdd.called.should.be.true();
                credentialsAdd.lastCall.args[0].should.eql("t1-1");
                credentialsAdd.lastCall.args[1].should.eql({"a":1});
                flows.getFlows().flows.should.eql(originalConfig);
                done();
            });
        });

        it('updates existing flows with partial deployment - nodes', function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            var newConfig = clone(originalConfig);
            newConfig.push({id:"t1-2",x:10,y:10,z:"t1",type:"test",wires:[]});
            newConfig.push({id:"t2",type:"tab"});
            newConfig.push({id:"t2-1",x:10,y:10,z:"t2",type:"test",wires:[]});
            storage.getFlows = function() {
                return Promise.resolve({flows:originalConfig});
            }
            events.once('flows:started',function() {
                events.once('flows:started', function() {
                    try {
                        flows.getFlows().flows.should.eql(newConfig);
                        flowCreate.flows['t1'].update.called.should.be.true();
                        flowCreate.flows['t2'].start.called.should.be.true();
                        flowCreate.flows['_GLOBAL_'].update.called.should.be.true();
                        done();
                    } catch(err) {
                        done(err)
                    }
                })
                flows.setFlows(newConfig,"nodes")
            });

            flows.init({log:mockLog, settings:{},storage:storage});
            flows.load().then(function() {
                flows.startFlows();
            });
        });

        it('updates existing flows with partial deployment - flows', function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            var newConfig = clone(originalConfig);
            newConfig.push({id:"t1-2",x:10,y:10,z:"t1",type:"test",wires:[]});
            newConfig.push({id:"t2",type:"tab"});
            newConfig.push({id:"t2-1",x:10,y:10,z:"t2",type:"test",wires:[]});
            storage.getFlows = function() {
                return Promise.resolve({flows:originalConfig});
            }

            events.once('flows:started',function() {
                events.once('flows:started',function() {
                    flows.getFlows().flows.should.eql(newConfig);
                    flowCreate.flows['t1'].update.called.should.be.true();
                    flowCreate.flows['t2'].start.called.should.be.true();
                    flowCreate.flows['_GLOBAL_'].update.called.should.be.true();
                    flows.stopFlows().then(done);
                })
                flows.setFlows(newConfig,"nodes")
            });

            flows.init({log:mockLog, settings:{},storage:storage});
            flows.load().then(function() {
                flows.startFlows();
            });
        });

        it('returns error if it cannot decrypt credentials', function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            var credentials = {"$":"fail"};

            flows.init({log:mockLog, settings:{},storage:storage});
            flows.setFlows(originalConfig,credentials).then(function() {
                done("Unexpected success when credentials couldn't be decrypted")
            }).catch(function(err) {
                done();
            });
        });
    });

    describe('deployment run-state', function() {
        // These tests use the real credential store (rather than the stubs
        // used by the rest of this suite) so that the credential rollback
        // behaviour of a failed deploy can be verified.
        beforeEach(function() {
            credentialsClean.restore();
            credentialsLoad.restore();
            credentialsAdd.restore();
            credentials.init({
                log: mockLog,
                settings: {
                    get: function(name) {
                        if (name === 'credentialSecret') { return false; }
                        throw new Error("not set");
                    }
                }
            });
        });
        afterEach(function() {
            // Reinstate the stubs the outer afterEach expects to restore
            credentialsClean = sinon.stub(credentials,"clean").callsFake(function(conf) {
                conf.forEach(function(n) {
                    delete n.credentials;
                });
                return Promise.resolve();
            });
            credentialsLoad = sinon.stub(credentials,"load").callsFake(async function(creds) {});
            credentialsAdd = sinon.stub(credentials,"add").callsFake(async function(id, conf) {});
            // Reset the shared checkFlowDependencies stub to its default behaviour
            checkFlowDependencies.callsFake(async function(flow) {
                if (flow[0].id === "node-with-missing-modules") {
                    throw new Error("Missing module");
                }
            });
        });

        it('distinguishes saved from running whilst dependencies are still loading', async function() {
            var configV1 = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            var configV2 = [
                {id:"t2-1",x:10,y:10,z:"t2",type:"test",wires:[]},
                {id:"t2",type:"tab"}
            ];
            storage.getFlows = function() {
                return Promise.resolve({flows:configV1, credentials:{}, rev:"rev1"});
            }
            storage.saveFlows = function(conf) {
                storage.conf = conf;
                return Promise.resolve("rev2");
            }
            flows.init({log:mockLog, settings:{},storage:storage});
            await flows.load();
            await flows.startFlows();
            flows.state().should.eql('start');

            // Make dependency preparation block until the test releases it
            var releaseDependencies;
            checkFlowDependencies.callsFake(function() {
                return new Promise(function(resolve) { releaseDependencies = resolve; });
            });

            var runtimeEvents = [];
            var handleEvent = function(event) { runtimeEvents.push(event); };
            events.on("runtime-event",handleEvent);
            try {
                var deployComplete = false;
                var deployPromise = flows.setFlows(configV2).then(function(rev) {
                    deployComplete = true;
                    return rev;
                });

                // Give the deploy time to save the new configuration and
                // begin preparing the runtime
                await new Promise(function(resolve) { setTimeout(resolve,50); });

                // The deploy call has not returned the new revision yet...
                deployComplete.should.be.false();
                // ...but the new revision has been saved...
                flows.getFlows().rev.should.eql("rev2");
                storage.conf.flows.should.eql(configV2);
                // ...whilst the runtime state shows it is not running
                flows.state().should.eql('stop');
                runtimeEvents.filter(e => e.id === 'runtime-deploy').should.have.length(0);
                runtimeEvents.filter(e => e.id === 'runtime-state' && e.payload && e.payload.state === 'start').should.have.length(0);

                // Dependencies finish loading - the deploy can now complete
                releaseDependencies();
                var rev = await deployPromise;
                rev.should.eql("rev2");
                flows.state().should.eql('start');
                flowCreate.flows.should.have.property('t2');
                runtimeEvents.filter(e => e.id === 'runtime-deploy' && e.payload.revision === 'rev2').should.have.length(1);
                runtimeEvents.filter(e => e.id === 'runtime-state' && e.payload && e.payload.state === 'start').should.have.length(1);
            } finally {
                events.removeListener("runtime-event",handleEvent);
            }
        });

        it('does not report a deployment as running when its dependencies are missing', async function() {
            var configV1 = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            var configMissingModules = [
                {id:"node-with-missing-modules",x:10,y:10,z:"t2",type:"test",wires:[]},
                {id:"t2",type:"tab"}
            ];
            storage.getFlows = function() {
                return Promise.resolve({flows:configV1, credentials:{}, rev:"rev1"});
            }
            storage.saveFlows = function(conf) {
                storage.conf = conf;
                return Promise.resolve("rev2");
            }
            flows.init({log:mockLog, settings:{},storage:storage});
            await flows.load();
            await flows.startFlows();
            flows.state().should.eql('start');

            var runtimeEvents = [];
            var handleEvent = function(event) { runtimeEvents.push(event); };
            events.on("runtime-event",handleEvent);
            try {
                var rev = await flows.setFlows(configMissingModules);
                // The deployment was saved...
                rev.should.eql("rev2");
                flows.getFlows().rev.should.eql("rev2");
                // ...but it must not report itself as running
                flows.state().should.eql('stop');
                flowCreate.flows.should.not.have.property('t2');
                runtimeEvents.filter(e => e.id === 'runtime-state' && e.payload && e.payload.state === 'start').should.have.length(0);
                var missingEvents = runtimeEvents.filter(e => e.id === 'runtime-state' && e.payload && e.payload.error === 'missing-modules');
                missingEvents.should.have.length(1);
            } finally {
                events.removeListener("runtime-event",handleEvent);
            }
        });

        it('does not reactivate a superseded deployment once its dependencies finish loading', async function() {
            var configV1 = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            var configV2 = [
                {id:"t2-1",x:10,y:10,z:"t2",type:"test",wires:[]},
                {id:"t2",type:"tab"}
            ];
            var configV3 = [
                {id:"t3-1",x:10,y:10,z:"t3",type:"test",wires:[]},
                {id:"t3",type:"tab"}
            ];
            storage.getFlows = function() {
                return Promise.resolve({flows:configV1, credentials:{}, rev:"rev1"});
            }
            var revs = ["rev2","rev3"];
            storage.saveFlows = function(conf) {
                storage.conf = conf;
                return Promise.resolve(revs.shift());
            }
            flows.init({log:mockLog, settings:{},storage:storage});
            await flows.load();
            await flows.startFlows();

            // The next deployment to prepare its dependencies will block;
            // subsequent deployments complete immediately
            var releaseV2Dependencies;
            var firstCall = true;
            checkFlowDependencies.callsFake(function() {
                if (firstCall) {
                    firstCall = false;
                    return new Promise(function(resolve) { releaseV2Dependencies = resolve; });
                }
                return Promise.resolve();
            });

            var deployV2 = flows.setFlows(configV2);
            // Give the v2 deploy time to save and begin preparing
            await new Promise(function(resolve) { setTimeout(resolve,50); });
            flows.getFlows().rev.should.eql("rev2");

            // A newer deployment supersedes v2 before its dependencies are ready
            var rev3 = await flows.setFlows(configV3);
            rev3.should.eql("rev3");
            flows.state().should.eql('start');
            flowCreate.flows.should.have.property('t3');
            flowCreate.flows.should.not.have.property('t2');

            // v2's dependencies finally finish loading - its stale start
            // callback must not reactivate it
            releaseV2Dependencies();
            var rev2 = await deployV2;
            rev2.should.eql("rev2");

            // Only the selected (v3) deployment is running
            flows.getFlows().rev.should.eql("rev3");
            flows.state().should.eql('start');
            flowCreate.flows.should.not.have.property('t2');
            flowCreate.flows.should.have.property('t3');
        });

        it('does not reactivate a revoked deployment once its dependencies finish loading', async function() {
            var configV1 = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            var configV2 = [
                {id:"t2-1",x:10,y:10,z:"t2",type:"test",wires:[]},
                {id:"t2",type:"tab"}
            ];
            storage.getFlows = function() {
                return Promise.resolve({flows:configV1, credentials:{}, rev:"rev1"});
            }
            storage.saveFlows = function(conf) {
                storage.conf = conf;
                return Promise.resolve("rev2");
            }
            flows.init({log:mockLog, settings:{},storage:storage});
            await flows.load();
            await flows.startFlows();

            var releaseDependencies;
            checkFlowDependencies.callsFake(function() {
                return new Promise(function(resolve) { releaseDependencies = resolve; });
            });

            var runtimeEvents = [];
            var handleEvent = function(event) { runtimeEvents.push(event); };
            events.on("runtime-event",handleEvent);
            try {
                var deployV2 = flows.setFlows(configV2);
                // Give the deploy time to save and begin preparing
                await new Promise(function(resolve) { setTimeout(resolve,50); });
                flows.getFlows().rev.should.eql("rev2");

                // Revoke the deployment before its dependencies are ready
                await flows.stopFlows();
                flows.state().should.eql('stop');

                // Its dependencies finally finish loading - the stale start
                // callback must not reactivate the revoked deployment
                releaseDependencies();
                var rev2 = await deployV2;
                rev2.should.eql("rev2");
                flows.state().should.eql('stop');
                flows.started.should.be.false();
                flowCreate.flows.should.not.have.property('t2');
                runtimeEvents.filter(e => e.id === 'runtime-state' && e.payload && e.payload.state === 'start').should.have.length(0);
            } finally {
                events.removeListener("runtime-event",handleEvent);
            }
        });

        it('restores the previous credentials when a save fails and allows the deploy to be retried', async function() {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            var savedCreds = {"t1-1":{user:"admin",pass:"secret"}};
            storage.getFlows = function() {
                return Promise.resolve({flows:originalConfig, credentials:savedCreds, rev:"rev1"});
            }
            storage.saveFlows = function(conf) {
                storage.conf = conf;
                return Promise.resolve("rev1");
            }
            flows.init({log:mockLog, settings:{},storage:storage});
            await flows.load();
            await flows.startFlows();
            credentials.get("t1-1").should.eql({user:"admin",pass:"secret"});

            // Deploy a change that includes credential updates - but
            // interrupt the save
            var newConfig = clone(originalConfig);
            newConfig.push({id:"t1-2",x:10,y:10,z:"t1",type:"test",wires:[]});
            var newCreds = {"t1-1":{user:"admin",pass:"changed"},"t1-2":{token:"abc"}};
            storage.saveFlows = function() {
                return Promise.reject(new Error("save interrupted"));
            }
            await flows.setFlows(newConfig,newCreds).then(function() {
                throw new Error("deploy should have failed");
            }, function(err) {
                err.message.should.eql("save interrupted");
            });

            // The previous deployment is untouched and still running
            flows.getFlows().rev.should.eql("rev1");
            flows.getFlows().flows.should.eql(originalConfig);
            flows.state().should.eql('start');
            flowCreate.flows['t1'].stop.called.should.be.false();

            // The in-memory credentials have been rolled back
            credentials.get("t1-1").should.eql({user:"admin",pass:"secret"});
            should.not.exist(credentials.get("t1-2"));
            credentials.dirty().should.be.false();

            // Reloading the node configuration confirms the original
            // deployment and credentials are intact
            await flows.load();
            flows.getFlows().rev.should.eql("rev1");
            flows.getFlows().flows.should.eql(originalConfig);
            credentials.get("t1-1").should.eql({user:"admin",pass:"secret"});
            should.not.exist(credentials.get("t1-2"));

            // Fix the cause of the failed save and retry the deployment
            storage.saveFlows = function(conf) {
                storage.conf = conf;
                return Promise.resolve("rev2");
            }
            var rev = await flows.setFlows(newConfig,newCreds);
            rev.should.eql("rev2");
            flows.getFlows().rev.should.eql("rev2");
            credentials.get("t1-1").should.eql({user:"admin",pass:"changed"});
            credentials.get("t1-2").should.eql({token:"abc"});
        });
    });

    describe('#load', function() {
        it('loads the flow config', function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            storage.getFlows = function() {
                return Promise.resolve({flows:originalConfig});
            }
            flows.init({log:mockLog, settings:{},storage:storage});
            flows.load().then(function() {
                credentialsLoad.called.should.be.true();
                // 'load' type does not trigger a save
                storage.hasOwnProperty('conf').should.be.false();
                flows.getFlows().flows.should.eql(originalConfig);
                done();
            });
        });
        it('does not load a flow config containing an unsafe node id', async function() {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"constructor",type:"tab"}
            ];
            storage.getFlows = function() {
                return Promise.resolve({flows:originalConfig});
            }
            flows.init({log:mockLog, settings:{},storage:storage});
            await flows.load().should.be.rejectedWith({code:"invalid_flow_id"});
            credentialsLoad.called.should.be.false();
            should.not.exist(flows.getFlows());
        });
    });

    describe('#startFlows', function() {
        it('starts the loaded config', function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            storage.getFlows = function() {
                return Promise.resolve({flows:originalConfig});
            }

            events.once('flows:started',function() {
                Object.keys(flowCreate.flows).should.eql(['_GLOBAL_','t1']);
                done();
            });

            flows.init({log:mockLog, settings:{},storage:storage});
            flows.load().then(function() {
                return flows.startFlows();
            });
        });
        it('does not start if nodes missing', function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1-2",x:10,y:10,z:"t1",type:"missing",wires:[]},
                {id:"t1",type:"tab"}
            ];
            storage.getFlows = function() {
                return Promise.resolve({flows:originalConfig});
            }

            flows.init({log:mockLog, settings:{},storage:storage});
            flows.load().then(function() {
                return flows.startFlows();
            }).then(() => {
                try {
                    flowCreate.called.should.be.false();
                    done();
                } catch(err) {
                    done(err);
                }
            });
        });

        it('starts when missing nodes registered', function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1-2",x:10,y:10,z:"t1",type:"missing",wires:[]},
                {id:"t1-3",x:10,y:10,z:"t1",type:"missing2",wires:[]},
                {id:"t1",type:"tab"}
            ];
            storage.getFlows = function() {
                return Promise.resolve({flows:originalConfig});
            }
            flows.init({log:mockLog, settings:{},storage:storage});
            flows.load().then(function() {
                return flows.startFlows();
            }).then(() => {
                flowCreate.called.should.be.false();
                events.emit("type-registered","missing");
                setTimeout(function() {
                    flowCreate.called.should.be.false();
                    events.emit("type-registered","missing2");
                    setTimeout(function() {
                        flowCreate.called.should.be.true();
                        done();
                    },10);
                },10);
            });
        });

        it('does not start if external modules missing', function(done) {
            var originalConfig = [
                {id:"node-with-missing-modules",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];

            storage.getFlows = function() {
                return Promise.resolve({flows:originalConfig});
            }
            var receivedEvent = null;
            var handleEvent = function(payload) {
                receivedEvent = payload;
            }

            events.on("runtime-event",handleEvent);

            //{id:"runtime-state",payload:{error:"missing-modules", type:"warning",text:"notification.warnings.missing-modules",modules:missingModules},retain:true});"


            flows.init({log:mockLog, settings:{},storage:storage});
            flows.load().then(flows.startFlows).then(() => {
                events.removeListener("runtime-event",handleEvent);
                try {
                    flowCreate.called.should.be.false();
                    receivedEvent.should.have.property('id','runtime-state');
                    receivedEvent.should.have.property('payload', {
                        state: 'stop',
                        error: 'missing-modules',
                        type: 'warning',
                        text: 'notification.warnings.missing-modules',
                        modules: []
                     });

                    done();
                }catch(err) {
                    done(err)
                }
            });
        });

    });

    describe.skip('#get',function() {

    });

    describe('#eachNode', function() {
        it('iterates the flow nodes', function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            storage.getFlows = function() {
                return Promise.resolve({flows:originalConfig});
            }
            flows.init({log:mockLog, settings:{},storage:storage});
            flows.load().then(function() {
                var c = 0;
                flows.eachNode(function(node) {
                    c++
                })
                c.should.equal(2);
                done();
            });
        });
    });

    describe('#stopFlows', function() {

    });
    // describe('#handleError', function() {
    //     it('passes error to correct flow', function(done) {
    //         var originalConfig = [
    //             {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
    //             {id:"t1",type:"tab"}
    //         ];
    //         storage.getFlows = function() {
    //             return Promise.resolve({flows:originalConfig});
    //         }
    //
    //         events.once('flows:started',function() {
    //             flows.handleError(originalConfig[0],"message",{});
    //             flowCreate.flows['t1'].handleError.called.should.be.true();
    //             done();
    //         });
    //
    //         flows.init({log:mockLog, settings:{},storage:storage});
    //         flows.load().then(function() {
    //             flows.startFlows();
    //         });
    //     });
    //     it('passes error to flows that use the originating global config', function(done) {
    //         var originalConfig = [
    //             {id:"configNode",type:"test"},
    //             {id:"t1",type:"tab"},
    //             {id:"t1-1",x:10,y:10,z:"t1",type:"test",config:"configNode",wires:[]},
    //             {id:"t2",type:"tab"},
    //             {id:"t2-1",x:10,y:10,z:"t2",type:"test",wires:[]},
    //             {id:"t3",type:"tab"},
    //             {id:"t3-1",x:10,y:10,z:"t3",type:"test",config:"configNode",wires:[]}
    //         ];
    //         storage.getFlows = function() {
    //             return Promise.resolve({flows:originalConfig});
    //         }
    //
    //         events.once('flows:started',function() {
    //             flows.handleError(originalConfig[0],"message",{});
    //             try {
    //                 flowCreate.flows['t1'].handleError.called.should.be.true();
    //                 flowCreate.flows['t2'].handleError.called.should.be.false();
    //                 flowCreate.flows['t3'].handleError.called.should.be.true();
    //                 done();
    //             } catch(err) {
    //                 done(err);
    //             }
    //         });
    //
    //         flows.init({log:mockLog, settings:{},storage:storage});
    //         flows.load().then(function() {
    //             flows.startFlows();
    //         });
    //     });
    // });
    // describe('#handleStatus', function() {
    //     it('passes status to correct flow', function(done) {
    //         var originalConfig = [
    //             {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
    //             {id:"t1",type:"tab"}
    //         ];
    //         storage.getFlows = function() {
    //             return Promise.resolve({flows:originalConfig});
    //         }
    //
    //         events.once('flows:started',function() {
    //             flows.handleStatus(originalConfig[0],"message");
    //             flowCreate.flows['t1'].handleStatus.called.should.be.true();
    //             done();
    //         });
    //
    //         flows.init({log:mockLog, settings:{},storage:storage});
    //         flows.load().then(function() {
    //             flows.startFlows();
    //         });
    //     });
    //
    //     it('passes status to flows that use the originating global config', function(done) {
    //         var originalConfig = [
    //             {id:"configNode",type:"test"},
    //             {id:"t1",type:"tab"},
    //             {id:"t1-1",x:10,y:10,z:"t1",type:"test",config:"configNode",wires:[]},
    //             {id:"t2",type:"tab"},
    //             {id:"t2-1",x:10,y:10,z:"t2",type:"test",wires:[]},
    //             {id:"t3",type:"tab"},
    //             {id:"t3-1",x:10,y:10,z:"t3",type:"test",config:"configNode",wires:[]}
    //         ];
    //         storage.getFlows = function() {
    //             return Promise.resolve({flows:originalConfig});
    //         }
    //
    //         events.once('flows:started',function() {
    //             flows.handleStatus(originalConfig[0],"message");
    //             try {
    //                 flowCreate.flows['t1'].handleStatus.called.should.be.true();
    //                 flowCreate.flows['t2'].handleStatus.called.should.be.false();
    //                 flowCreate.flows['t3'].handleStatus.called.should.be.true();
    //                 done();
    //             } catch(err) {
    //                 done(err);
    //             }
    //         });
    //
    //         flows.init({log:mockLog, settings:{},storage:storage});
    //         flows.load().then(function() {
    //             flows.startFlows();
    //         });
    //     });
    // });

    describe('#checkTypeInUse', function() {

        before(function() {
            sinon.stub(typeRegistry,"getNodeInfo").callsFake(function(id) {
                if (id === 'unused-module') {
                    return {types:['one','two','three']}
                } else {
                    return {types:['one','test','three']}
                }
            });
        });

        after(function() {
            typeRegistry.getNodeInfo.restore();
        });

        it('returns cleanly if type not is use', function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            flows.init({log:mockLog, settings:{},storage:storage});
            flows.setFlows(originalConfig).then(function() {
                flows.checkTypeInUse("unused-module");
                done();
            });
        });
        it('throws error if type is in use', function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            flows.init({log:mockLog, settings:{},storage:storage});
            flows.setFlows(originalConfig).then(function() {
                /*jshint immed: false */
                try {
                    flows.checkTypeInUse("used-module");
                    done("type_in_use error not thrown");
                } catch(err) {
                    err.code.should.eql("type_in_use");
                    done();
                }
            });
        });
    });

    describe('#addFlow', function() {
        it("rejects duplicate node id",function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            storage.getFlows = function() {
                return Promise.resolve({flows:originalConfig});
            }
            flows.init({log:mockLog, settings:{},storage:storage});
            flows.load().then(function() {
                flows.addFlow({
                    label:'new flow',
                    nodes:[
                        {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]}
                    ]
                }).then(function() {
                    done(new Error('failed to reject duplicate node id'));
                }).catch(function(err) {
                    done();
                })
            });

        });

        it("addFlow",function(done) {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            storage.getFlows = function() {
                return Promise.resolve({flows:originalConfig});
            }
            storage.setFlows = function() {
                return Promise.resolve();
            }
            flows.init({log:mockLog, settings:{},storage:storage});
            flows.load().then(function() {
                return flows.startFlows();
            }).then(function() {
                flows.addFlow({
                    label:'new flow',
                    nodes:[
                        {id:"t2-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                        {id:"t2-2",x:10,y:10,z:"t1",type:"test",wires:[]},
                        {id:"t2-3",z:"t1",type:"test"}
                    ]
                }).then(function(id) {
                    flows.getFlows().flows.should.have.lengthOf(6);
                    var createdFlows = Object.keys(flowCreate.flows);
                    createdFlows.should.have.lengthOf(3);
                    createdFlows[2].should.eql(id);
                    done();
                }).catch(function(err) {
                    done(err);
                })
            });

        });
    })
    describe('#getFlow', function() {
        it('does not return credential env values or node credentials', async function() {
            var originalConfig = [
                {id:"t1",type:"tab",env:[{name:"TAB_KEY",type:"cred",value:"tab-secret"},{name:"TAB_STR",type:"str",value:"tab-str"}]},
                {id:"t1-1",x:10,y:10,z:"t1",type:"subflow:sf1",wires:[],env:[{name:"KEY",type:"cred",value:"instance-secret"}]},
                {id:"t1-2",x:10,y:10,z:"t1",type:"test",wires:[],credentials:{password:"node-secret"}},
                {id:"sf1",type:"subflow",name:"Subflow",env:[{name:"KEY",type:"cred",value:"template-secret"},{name:"STR",type:"str",value:"sf-str"}]},
                {id:"sf1-1",x:10,y:10,z:"sf1",type:"test",wires:[],env:[{name:"KEY",type:"cred",value:"sf-node-secret"}]}
            ];
            flows.init({log:mockLog, settings:{},storage:storage});
            await flows.setFlows(originalConfig);

            var tab = flows.getFlow("t1");
            tab.env.should.eql([{name:"TAB_KEY",type:"cred"},{name:"TAB_STR",type:"str",value:"tab-str"}]);
            var instance = tab.nodes.find(n => n.id === "t1-1");
            instance.env.should.eql([{name:"KEY",type:"cred"}]);
            var node = tab.nodes.find(n => n.id === "t1-2");
            node.should.not.have.property("credentials");

            var global = flows.getFlow("global");
            var subflow = global.subflows.find(sf => sf.id === "sf1");
            subflow.env.should.eql([{name:"KEY",type:"cred"},{name:"STR",type:"str",value:"sf-str"}]);
            subflow.nodes[0].env.should.eql([{name:"KEY",type:"cred"}]);
        });
    })
    describe('#updateFlow', function() {
        it.skip("updateFlow");
    })
    describe('#removeFlow', function() {
        it.skip("removeFlow");
        it('does not remove a flow using an inherited property name', async function() {
            var originalConfig = [
                {id:"t1-1",x:10,y:10,z:"t1",type:"test",wires:[]},
                {id:"t1",type:"tab"}
            ];
            flows.init({log:mockLog, settings:{},storage:storage});
            await flows.setFlows(originalConfig);
            should.not.exist(flows.getFlow("constructor"));
            should.not.exist(flows.getFlow("toString"));
            await flows.removeFlow("constructor").should.be.rejectedWith({code:404});
            await flows.updateFlow("constructor",{nodes:[]}).should.be.rejectedWith({code:404});
        });
    })
    describe('#disableFlow', function() {
        it.skip("disableFlow");
    })
    describe('#enableFlow', function() {
        it.skip("enableFlow");
    })
});
