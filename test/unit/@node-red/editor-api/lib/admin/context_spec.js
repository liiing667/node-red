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
var request = require('supertest');
var express = require('express');
var bodyParser = require('body-parser');
var sinon = require('sinon');

var NR_TEST_UTILS = require("nr-test-utils");

var context = NR_TEST_UTILS.require("@node-red/editor-api/lib/admin/context");

describe("api/admin/context", function () {
    var app = undefined;

    before(function () {
        app = express();
        app.use(bodyParser.json());
        app.get("/context/:scope(global)", context.get);
        app.get("/context/:scope(global)/*", context.get);
        app.get("/context/:scope(node|flow)/:id", context.get);
        app.get("/context/:scope(node|flow)/:id/*", context.get);

        app.delete("/context/:scope(global)/*", context.delete);
        app.delete("/context/:scope(node|flow)/:id/*", context.delete);

        app.get("/context/checkpoints", context.listCheckpoints);
        app.post("/context/checkpoints", context.createCheckpoint);
        app.get("/context/checkpoints/:checkpoint", context.getCheckpoint);
        app.put("/context/checkpoints/:checkpoint", context.updateCheckpoint);
        app.get("/context/checkpoints/:checkpoint/diff", context.diffCheckpoint);
        app.post("/context/checkpoints/:checkpoint/restore", context.restoreCheckpoint);
    });

    describe("get", function () {
        var gContext = {
            default: { abc: { msg: '111', format: 'number' } },
            file: { abc: { msg: '222', format: 'number' } }
        };
        var fContext = {
            default: { bool: { msg: 'true', format: 'boolean' } },
            file: { string: { msg: 'aaaa', format: 'string[7]' } }
        };
        var nContext = { msg: "1", format: "number" };
        var stub = sinon.stub();

        before(function () {
            context.init({
                context: {
                    getValue: stub
                }
            });
        });

        afterEach(function () {
            stub.reset();
        });

        it('should call context.getValue to get global contexts', function (done) {
            stub.returns(Promise.resolve(gContext));
            request(app)
                .get('/context/global')
                .set('Accept', 'application/json')
                .expect(200)
                .end(function (err, res) {
                    if (err) {
                        return done(err);
                    }
                    stub.args[0][0].should.have.property('user', undefined);
                    stub.args[0][0].should.have.property('scope', 'global');
                    stub.args[0][0].should.have.property('id', undefined);
                    stub.args[0][0].should.have.property('key', undefined);
                    stub.args[0][0].should.have.property('store', undefined);
                    var body = res.body;
                    body.should.eql(gContext);
                    done();
                });
        });

        it('should call context.getValue to get flow contexts', function (done) {
            stub.returns(Promise.resolve(fContext));
            request(app)
                .get('/context/flow/1234/')
                .set('Accept', 'application/json')
                .expect(200)
                .end(function (err, res) {
                    if (err) {
                        return done(err);
                    }
                    stub.args[0][0].should.have.property('user', undefined);
                    stub.args[0][0].should.have.property('scope', 'flow');
                    stub.args[0][0].should.have.property('id', '1234');
                    stub.args[0][0].should.have.property('key', undefined);
                    stub.args[0][0].should.have.property('store', undefined);
                    var body = res.body;
                    body.should.eql(fContext);
                    done();
                });
        });

        it('should call context.getValue to get a node context', function (done) {
            stub.returns(Promise.resolve(nContext));
            request(app)
                .get('/context/node/5678/foo?store=file')
                .set('Accept', 'application/json')
                .expect(200)
                .end(function (err, res) {
                    if (err) {
                        return done(err);
                    }
                    stub.args[0][0].should.have.property('user', undefined);
                    stub.args[0][0].should.have.property('scope', 'node');
                    stub.args[0][0].should.have.property('id', '5678');
                    stub.args[0][0].should.have.property('key', 'foo');
                    stub.args[0][0].should.have.property('store', 'file');
                    var body = res.body;
                    body.should.eql(nContext);
                    done();
                });
        });

        it('should call context.getValue to get a node context value - url unsafe keyname', function (done) {
            stub.returns(Promise.resolve(nContext));
            request(app)
                .get('/context/node/5678/foo%23123?store=file')
                .set('Accept', 'application/json')
                .expect(200)
                .end(function (err, res) {
                    if (err) {
                        return done(err);
                    }
                    stub.args[0][0].should.have.property('user', undefined);
                    stub.args[0][0].should.have.property('scope', 'node');
                    stub.args[0][0].should.have.property('id', '5678');
                    stub.args[0][0].should.have.property('key', 'foo#123');
                    stub.args[0][0].should.have.property('store', 'file');
                    var body = res.body;
                    body.should.eql(nContext);
                    done();
                });
        });
        it('should handle error which context.getValue causes', function (done) {
            var stubbedResult = Promise.reject('error');
            stubbedResult.catch(function() {});
            stub.returns(stubbedResult);
            request(app)
                .get('/context/global')
                .set('Accept', 'application/json')
                .expect(400)
                .end(function (err, res) {
                    if (err) {
                        return done(err);
                    }
                    res.body.should.has.a.property('code', 'unexpected_error');
                    res.body.should.has.a.property('message', 'error');
                    done();
                });
        });
    });

    describe("delete", function () {
        var stub = sinon.stub();

        before(function () {
            context.init({
                context: {
                    delete: stub
                }
            });
        });

        afterEach(function () {
            stub.reset();
        });

        it('should call context.delete to delete a global context', function (done) {
            stub.returns(Promise.resolve());
            request(app)
                .delete('/context/global/abc?store=default')
                .expect(204)
                .end(function (err, res) {
                    if (err) {
                        return done(err);
                    }
                    stub.args[0][0].should.have.property('user', undefined);
                    stub.args[0][0].should.have.property('scope', 'global');
                    stub.args[0][0].should.have.property('id', undefined);
                    stub.args[0][0].should.have.property('key', 'abc');
                    stub.args[0][0].should.have.property('store', 'default');
                    done();
                });
        });

        it('should call context.delete to delete a flow context', function (done) {
            stub.returns(Promise.resolve());
            request(app)
                .delete('/context/flow/1234/abc?store=file')
                .expect(204)
                .end(function (err, res) {
                    if (err) {
                        return done(err);
                    }
                    stub.args[0][0].should.have.property('user', undefined);
                    stub.args[0][0].should.have.property('scope', 'flow');
                    stub.args[0][0].should.have.property('id', '1234');
                    stub.args[0][0].should.have.property('key', 'abc');
                    stub.args[0][0].should.have.property('store', 'file');
                    done();
                });
        });

        it('should call context.delete to delete a node context', function (done) {
            stub.returns(Promise.resolve());
            request(app)
                .delete('/context/node/5678/foo?store=file')
                .expect(204)
                .end(function (err, res) {
                    if (err) {
                        return done(err);
                    }
                    stub.args[0][0].should.have.property('user', undefined);
                    stub.args[0][0].should.have.property('scope', 'node');
                    stub.args[0][0].should.have.property('id', '5678');
                    stub.args[0][0].should.have.property('key', 'foo');
                    stub.args[0][0].should.have.property('store', 'file');
                    done();
                });
        });

        it('should call context.delete to delete a node context - url unsafe keyname', function (done) {
            stub.returns(Promise.resolve());
            request(app)
                .delete('/context/node/5678/foo%23123?store=file')
                .expect(204)
                .end(function (err, res) {
                    if (err) {
                        return done(err);
                    }
                    stub.args[0][0].should.have.property('user', undefined);
                    stub.args[0][0].should.have.property('scope', 'node');
                    stub.args[0][0].should.have.property('id', '5678');
                    stub.args[0][0].should.have.property('key', 'foo#123');
                    stub.args[0][0].should.have.property('store', 'file');
                    done();
                });
        });

        it('should handle error which context.delete causes', function (done) {
            var stubbedResult = Promise.reject('error');
            stubbedResult.catch(function() {});
            stub.returns(stubbedResult);
            request(app)
                .delete('/context/global/abc?store=default')
                .expect(400)
                .end(function (err, res) {
                    if (err) {
                        return done(err);
                    }
                    res.body.should.has.a.property('code', 'unexpected_error');
                    res.body.should.has.a.property('message', 'error');
                    done();
                });
        });
    });

    describe("checkpoints", function () {
        var listStub, getStub, createStub, updateStub, diffStub, restoreStub;

        before(function () {
            listStub = sinon.stub();
            getStub = sinon.stub();
            createStub = sinon.stub();
            updateStub = sinon.stub();
            diffStub = sinon.stub();
            restoreStub = sinon.stub();
            context.init({
                context: {
                    listCheckpoints: listStub,
                    getCheckpoint: getStub,
                    createCheckpoint: createStub,
                    updateCheckpoint: updateStub,
                    diffCheckpoint: diffStub,
                    restoreCheckpoint: restoreStub
                }
            });
        });

        afterEach(function () {
            listStub.reset();
            getStub.reset();
            createStub.reset();
            updateStub.reset();
            diffStub.reset();
            restoreStub.reset();
        });

        it('lists checkpoints', function (done) {
            listStub.returns(Promise.resolve([{id:'cp-1',status:'ready'}]));
            request(app)
                .get('/context/checkpoints')
                .expect(200)
                .end(function (err, res) {
                    if (err) { return done(err); }
                    res.body.should.have.length(1);
                    res.body[0].should.have.property('id','cp-1');
                    done();
                });
        });

        it('creates a checkpoint with an explicit scope list', function (done) {
            createStub.returns(Promise.resolve({id:'cp-1',status:'ready'}));
            request(app)
                .post('/context/checkpoints')
                .send({scopes:['global']})
                .expect(200)
                .end(function (err, res) {
                    if (err) { return done(err); }
                    createStub.args[0][0].should.have.property('scopes',['global']);
                    res.body.should.have.property('id','cp-1');
                    done();
                });
        });

        it('gets a checkpoint record including its history', function (done) {
            getStub.returns(Promise.resolve({id:'cp-1',status:'failed',history:[{action:'restore',result:'failed'}]}));
            request(app)
                .get('/context/checkpoints/cp-1')
                .expect(200)
                .end(function (err, res) {
                    if (err) { return done(err); }
                    getStub.args[0][0].should.have.property('checkpoint','cp-1');
                    res.body.should.have.property('status','failed');
                    res.body.history.should.have.length(1);
                    done();
                });
        });

        it('revises a checkpoint', function (done) {
            updateStub.returns(Promise.resolve({id:'cp-1',status:'ready'}));
            request(app)
                .put('/context/checkpoints/cp-1')
                .send({scopes:{global:{memory:{a:1}}}})
                .expect(200)
                .end(function (err, res) {
                    if (err) { return done(err); }
                    updateStub.args[0][0].should.have.property('checkpoint','cp-1');
                    updateStub.args[0][0].should.have.property('data',{global:{memory:{a:1}}});
                    done();
                });
        });

        it('diffs a checkpoint against the live context', function (done) {
            diffStub.returns(Promise.resolve({id:'cp-1',scopes:{}}));
            request(app)
                .get('/context/checkpoints/cp-1/diff')
                .expect(200)
                .end(function (err, res) {
                    if (err) { return done(err); }
                    diffStub.args[0][0].should.have.property('checkpoint','cp-1');
                    res.body.should.have.property('id','cp-1');
                    done();
                });
        });

        it('restores a checkpoint only with explicit confirmation', function (done) {
            restoreStub.returns(Promise.resolve({id:'cp-1',status:'restored'}));
            request(app)
                .post('/context/checkpoints/cp-1/restore')
                .send({confirm:true})
                .expect(200)
                .end(function (err, res) {
                    if (err) { return done(err); }
                    restoreStub.args[0][0].should.have.property('checkpoint','cp-1');
                    restoreStub.args[0][0].should.have.property('confirm',true);
                    res.body.should.have.property('status','restored');
                    done();
                });
        });

        it('passes confirmation through as false when not given', function (done) {
            var err = new Error('confirmation required');
            err.code = 'confirmation_required';
            err.status = 400;
            restoreStub.returns(Promise.reject(err));
            request(app)
                .post('/context/checkpoints/cp-1/restore')
                .send({})
                .expect(400)
                .end(function (err, res) {
                    if (err) { return done(err); }
                    restoreStub.args[0][0].should.have.property('confirm',false);
                    res.body.should.have.property('code','confirmation_required');
                    done();
                });
        });

        it('reports restore failures with invalid keys', function (done) {
            var err = new Error('invalid keys');
            err.code = 'invalid_keys';
            err.status = 400;
            restoreStub.returns(Promise.reject(err));
            request(app)
                .post('/context/checkpoints/cp-1/restore')
                .send({confirm:true})
                .expect(400)
                .end(function (err, res) {
                    if (err) { return done(err); }
                    res.body.should.have.property('code','invalid_keys');
                    done();
                });
        });
    });
});
