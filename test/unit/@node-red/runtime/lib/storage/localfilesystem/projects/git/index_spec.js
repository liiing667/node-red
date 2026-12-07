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
var fs = require("fs");
var os = require("os");
var path = require("path");
var child_process = require("child_process");

var NR_TEST_UTILS = require("nr-test-utils");
var gitTools = NR_TEST_UTILS.require("@node-red/runtime/lib/storage/localfilesystem/projects/git");
var util = NR_TEST_UTILS.require("@node-red/util");

describe("storage/localfilesystem/projects/git/index", function() {
    afterEach(function() {
        sinon.restore();
    });

    describe("getRemotes", function() {
        it("does not modify Object.prototype with unsafe remote names", async function() {
            sinon.stub(util.exec, "run").resolves({ stdout: [
                "__proto__\thttps://example.com/a.git (fetch)",
                "__proto__\thttps://example.com/a.git (push)",
                "constructor\thttps://example.com/b.git (fetch)",
                "origin\thttps://example.com/c.git (fetch)"
            ].join("\n") });
            try {
                var remotes = await gitTools.getRemotes("/tmp/project");
                should.not.exist({}.fetch);
                should.not.exist({}.push);
                should.not.exist(Object.fetch);
                Object.keys(remotes).should.eql(["__proto__","constructor","origin"]);
                remotes["__proto__"].fetch.should.equal("https://example.com/a.git");
                remotes["constructor"].fetch.should.equal("https://example.com/b.git");
                remotes["origin"].fetch.should.equal("https://example.com/c.git");
            } finally {
                delete Object.prototype.fetch;
                delete Object.prototype.push;
                delete Object.fetch;
            }
        });
    });

    describe("addRemote", function() {
        it("rejects unsafe remote names", function() {
            var runStub = sinon.stub(util.exec, "run").resolves({ stdout: "" });
            ["__proto__","constructor","prototype"].forEach(function(name) {
                (function() {
                    gitTools.addRemote("/tmp/project", name, { url: "https://example.com/a.git" });
                }).should.throw(/is not a valid remote name/);
            });
            runStub.called.should.be.false();
        });
    });

    describe("isUnmerged", function() {
        it("lists the unmerged index entries for the file", async function() {
            var runStub = sinon.stub(util.exec, "run").resolves({ stdout: "" });

            await gitTools.isUnmerged("/tmp/project", "flows.json");

            runStub.calledOnce.should.be.true();
            runStub.firstCall.args[0].should.equal("git");
            runStub.firstCall.args[1].should.containEql("ls-files");
            runStub.firstCall.args[1].should.containEql("-u");
            runStub.firstCall.args[2].should.have.property("cwd","/tmp/project");
        });

        it("passes the file as a literal pathspec", async function() {
            // Without :(literal), a file name containing glob characters would
            // match *other* conflicted files and wrongly report a conflict
            var runStub = sinon.stub(util.exec, "run").resolves({ stdout: "" });

            await gitTools.isUnmerged("/tmp/project", "*");

            runStub.firstCall.args[1].should.containEql("--");
            runStub.firstCall.args[1].should.containEql(":(literal)*");
            runStub.firstCall.args[1].should.not.containEql("*");
        });

        it("reports a conflict when the file has unmerged entries", async function() {
            sinon.stub(util.exec, "run").resolves({ stdout:
                "100644 df967b96a579e45a18b8251732d16804b2e56a55 1\tflows.json\n"+
                "100644 b19a1e93bec1317dc6097229e12afaffbfa74dc2 2\tflows.json\n"+
                "100644 950b81b7eee953d050aa05a641f8e056c85dd1bd 3\tflows.json\n"
            });

            (await gitTools.isUnmerged("/tmp/project", "flows.json")).should.be.true();
        });

        it("reports no conflict when there are no unmerged entries", async function() {
            sinon.stub(util.exec, "run").resolves({ stdout: "\n" });

            (await gitTools.isUnmerged("/tmp/project", "flows.json")).should.be.false();
        });

        it("rejects a file name that would be parsed as an option", function() {
            (function() {
                gitTools.isUnmerged("/tmp/project", "--upload-pack=evil");
            }).should.throw(/file path must not start with/);
        });
    });

    describe("getStatus with non-ASCII file names", function() {
        var repo;

        beforeEach(function() {
            repo = fs.mkdtempSync(path.join(os.tmpdir(), "nr-git-unicode-"));
            function git(args) {
                return child_process.execFileSync("git", args, {
                    cwd: repo,
                    encoding: "utf8",
                    env: Object.assign({}, process.env, {
                        HOME: repo,
                        GIT_CONFIG_NOSYSTEM: "1",
                        GIT_TERMINAL_PROMPT: "0"
                    })
                });
            }
            fs.writeFileSync(path.join(repo, "中文变更.md"), "# 中文\n\n初始内容\n", "utf8");
            fs.writeFileSync(path.join(repo, "café-résumé.txt"), "Café initial\n", "utf8");
            git(["init", "-q", "-b", "main"]);
            git(["config", "user.name", "Test User"]);
            git(["config", "user.email", "test@example.com"]);
            git(["add", "."]);
            git(["commit", "-qm", "initial unicode files"]);

            fs.writeFileSync(path.join(repo, "中文变更.md"), "# 中文\n\n修改后的中文内容\n", "utf8");
            fs.writeFileSync(path.join(repo, "café-résumé.txt"), "Café modifié — résumé\n", "utf8");
            fs.writeFileSync(path.join(repo, "保持未提交.txt"), "guard\n", "utf8");
        });

        afterEach(function() {
            fs.rmSync(repo, { recursive: true, force: true });
        });

        it("returns the actual Chinese and accented paths instead of Git escape strings", async function() {
            var status = await gitTools.getStatus(repo);

            status.files.should.have.property("中文变更.md");
            status.files.should.have.property("café-résumé.txt");
            status.files.should.have.property("保持未提交.txt");
            status.files["中文变更.md"].status.should.equal(" M");
            status.files["café-résumé.txt"].status.should.equal(" M");
            status.files["保持未提交.txt"].status.should.equal("??");

            Object.keys(status.files).forEach(function(fileName) {
                fileName.should.not.match(/^\\[0-7]{3}/);
                fileName.should.not.match(/\\[0-7]{3}/);
            });

            var diff = await gitTools.getFileDiff(repo, "中文变更.md", "tree");
            diff.should.match(/diff --git a\/中文变更\.md b\/中文变更\.md/);
            diff.should.containEql("修改后的中文内容");
        });
    });
});
