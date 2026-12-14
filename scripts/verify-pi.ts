import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentSession, DefaultResourceLoader, getAgentDir, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { PACKAGE_VERSION } from "../src/version.ts";

// Actual Pi package discovery and runtime; all mutable configuration stays isolated.
const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = process.argv[2] ? resolve(process.argv[2]) : sourceRoot;
const hostDir = getAgentDir();
const validationDir = resolve(root, ".cache/pi-validation"); mkdirSync(validationDir, { recursive: true });
const temp = mkdtempSync(resolve(validationDir, "agent-"));
const addons: Array<{ name: string; version: string; path: string }> = [];
for (const name of ["pi-subagents", "pi-acp-delegate"]) {
  const path = resolve(hostDir, "npm/node_modules", name);
  if (existsSync(resolve(path, "package.json"))) {
    const metadata = JSON.parse(readFileSync(resolve(path, "package.json"), "utf8")) as { version: string };
    addons.push({ name, version: metadata.version, path });
  }
}
const settings = SettingsManager.inMemory({ packages: [root, ...addons.map(addon => addon.path)], compaction: { enabled: false } });
process.env.PI_CODING_AGENT_DIR = temp;
writeFileSync(resolve(temp, "agy-acp.json"), JSON.stringify({ inheritPiAcpEnv: true, usage: { onStartup: false, autoRefresh: false, afterTask: false } }));
process.env.PI_ACP_COMMAND = process.execPath;
process.env.PI_ACP_ARGS = JSON.stringify([resolve(sourceRoot, "__tests__/fixtures/fake-agent.mjs")]);
process.env.PI_ACP_ENV = JSON.stringify({ FAKE_ACP_MODE: "happy" });
const loader = new DefaultResourceLoader({ cwd: temp, agentDir: temp, settingsManager: settings, noContextFiles: true, noPromptTemplates: true, noThemes: true });
await loader.reload();
const loaded = loader.getExtensions();
assert.deepEqual(loaded.errors, [], "Pi extension loader errors");
assert.equal(loaded.extensions.filter(extension => extension.resolvedPath === resolve(root, "index.ts")).length, 1, "Main extension loads exactly once");
const tools = loaded.extensions.flatMap(extension => [...extension.tools.keys()]);
const commands = loaded.extensions.flatMap(extension => [...extension.commands.keys()]);
for (const name of ["agy_delegate", "agy_usage"]) assert.equal(tools.filter(tool => tool === name).length, 1, `${name} registered exactly once`);
assert.equal(commands.filter(command => command === "agy").length, 1, "/agy registered exactly once");
if (addons.some(addon => addon.name === "pi-subagents")) assert(tools.includes("subagent"), "Installed subagents coexistence");
if (addons.some(addon => addon.name === "pi-acp-delegate")) assert(tools.includes("acp_delegate"));
assert.equal(new Set(tools).size, tools.length, "Tool collisions");
const skills = loader.getSkills().skills.filter(skill => skill.name === "agy-acp");
assert.equal(skills.length, 1, "AGY skill loads exactly once");
const skill = skills[0];
assert(skill, "Main Skill discovery");
assert(skill.filePath.startsWith(root), "Skill loads directly from main");
const modelRuntime = await ModelRuntime.create({ authPath: resolve(temp, "auth.json"), modelsPath: resolve(temp, "models.json") });
const { session } = await createAgentSession({ cwd: root, agentDir: temp, modelRuntime, settingsManager: settings, sessionManager: SessionManager.inMemory(root), resourceLoader: loader, noTools: "builtin" });
const errors: string[] = [];
try {
  session.extensionRunner.onError(error => errors.push(error.error));
  await session.bindExtensions({ mode: "print" });
  await session.prompt("/agy help");
  assert(session.messages.some(message => message.role === "custom" && message.customType === "agy-acp/info"), "Command dispatch");
  const controller = new AbortController();
  const tool = session.extensionRunner.getToolDefinition("agy_delegate")!;
  const result = await tool.execute("host-check", { task: "Return the fixture output", model: "neon", effort: "high" }, controller.signal, undefined, session.extensionRunner.createToolContext("host-check", controller.signal));
  assert(!result.isError, JSON.stringify(result));
  const visibleText = (result.content[0] as { text: string }).text;
  for (const expected of ["Status: Completed", "Fixture Neon [fixture-neon]", "high [high]", "Session: new"]) assert(visibleText.includes(expected));
  assert(visibleText.endsWith("hello world"));
  assert(session.sessionManager.getBranch().some(entry => entry.type === "custom" && entry.customType === "agy-acp/session"), "Binding persistence");
  assert(session.sessionManager.getBranch().some(entry => entry.type === "custom" && entry.customType === "agy-acp/cli"), "Call-source audit");
  await session.extensionRunner.emit({ type: "session_shutdown", reason: "reload" });
  assert.deepEqual(errors, []);
  const manifest = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { version: string };
  assert.equal(manifest.version, PACKAGE_VERSION);
  console.log(JSON.stringify({ status: "passed", version: PACKAGE_VERSION, host: "Pi SDK package loader/runtime", addons, tools, commands, skill: skill.filePath, checks: ["direct package discovery", "coexistence", "command dispatch", "ACP fixture task", "configuration", "binding", "call-source audit", "reload shutdown"], modelInference: false }, null, 2));
} finally { session.dispose(); }
