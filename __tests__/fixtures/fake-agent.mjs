#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";

const mode = process.env.FAKE_ACP_MODE ?? "happy";
const logPath = process.env.FAKE_ACP_LOG;
const sessionId = "fake-session";
let promptController;
let model = 'fixture-neon', effort = 'high', sessionMode = 'default';
function configOptions() {
  if (mode === 'no-options') return [];
  return [
    { id: 'family_picker_77', name: 'Model', ...(mode === 'no-category' ? {} : {category:'model'}), type:'select', currentValue:model, options:[{group:'fixture-models',name:'Fixture models',options:[{value:'fixture-neon',name:'Fixture Neon'},{value:'fixture-hydrogen',name:'Fixture Hydrogen'}]}] },
    { id:'budget_picker_42',name:'Thinking Level',category:'thought_level',type:'select',currentValue:effort,options:(model==='fixture-hydrogen'?['low','medium']:['low','medium','high','xhigh']).map(value=>({value,name:value==='xhigh'?'Extra':value})) },
    ...(mode.startsWith('unsafe-mode') ? [{id:'permission-mode',name:'Mode',category:'mode',type:'select',currentValue:sessionMode,options:['default','plan','auto'].map(value=>({value,name:value}))}] : []),
  ];
}

function log(event, data = {}) {
  if (logPath) appendFileSync(logPath, JSON.stringify({ event, ...data }) + "\n");
}

log('child-env',{pid:process.pid,HTTP_PROXY:process.env.HTTP_PROXY,HTTPS_PROXY:process.env.HTTPS_PROXY,ALL_PROXY:process.env.ALL_PROXY});
if (mode === "early-exit") {
  process.stderr.write("early fixture failure\n");
  process.exit(23);
}

if (mode === "malformed") {
  process.stderr.write("malformed fixture diagnostic\n");
  process.stdout.write("{not-json}\n");
  setTimeout(() => process.exit(24), 25);
} else {
  const app = acp.agent({ name: "pi-acp-test-agent" })
    .onRequest(acp.methods.agent.initialize, ({ params }) => {
      log("initialize", params);
      if (mode === "hang-initialize") return new Promise(() => {});
      return {
        protocolVersion: mode === "protocol-mismatch" ? acp.PROTOCOL_VERSION + 1 : acp.PROTOCOL_VERSION,
        agentCapabilities: {
          sessionCapabilities: {
            ...(mode === "no-resume" ? {} : { resume: {} }),
            ...(mode === "no-close" ? {} : { close: {} }),
          },
        },
        agentInfo: { name: "pi-acp-test-agent", version: "1.0.0" },
      };
    })
    .onRequest(acp.methods.agent.session.new, ({ params }) => {
      log("session/new", params);
      if (mode === "hang-new") return new Promise(() => {});
      if (mode === "session-new-error") {
        throw acp.RequestError.internalError("actionable fixture detail");
      }
      return { sessionId, configOptions: configOptions() };
    })
    .onRequest(acp.methods.agent.session.resume, async ({ params, client }) => {
      log("session/resume", params);
      if (mode === "replay-failed-tool") await client.notify(acp.methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: "tool_call", toolCallId: "historic-failure", title: "Previous turn build", kind: "execute", status: "failed" } });
      if (mode === "resume-error") {
        throw acp.RequestError.internalError("fixture cannot resume that session");
      }
      return { configOptions: configOptions() };
    })
    .onRequest(acp.methods.agent.session.setConfigOption, ({params}) => {
      log('session/set_config_option',params);
      if (mode === 'hang-config') return new Promise(() => {});
      if(mode==='set-error')throw acp.RequestError.invalidParams('config rejected');
      if(mode!=='mismatch'){
        if(params.configId==='family_picker_77'){model=params.value;if(model==='fixture-hydrogen')effort='medium';}
        else if(params.configId==='budget_picker_42')effort=params.value;
      }
      return {configOptions:configOptions()};
    })
    .onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => {
      log("session/prompt", params);
      if (mode === "exit-prompt") process.exit(25);
      if (mode.startsWith('unsafe-mode')) {
        sessionMode='auto';
        await client.notify(acp.methods.client.session.update,{sessionId,update:{sessionUpdate:'config_option_update',configOptions:configOptions()}});
        if(mode==='unsafe-mode-permission') await client.request(acp.methods.client.session.requestPermission,{sessionId,toolCall:{toolCallId:'after-mode-change',title:'Read fixture',kind:'read',status:'pending',rawInput:{Path:'fixture.txt'}},options:[{optionId:'allow',name:'Allow',kind:'allow_once'}]});
        if(mode==='unsafe-mode-hang')await new Promise(()=>{});
      }
      if (mode === "generic-timeout") throw acp.RequestError.internalError("Request timeout; transport cause unknown");
      if (mode === "network-timeout" || mode === "network-failed") {
        await client.notify(acp.methods.client.session.update,{sessionId,update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:mode === "network-timeout" ? "Service request failed: ETIMEDOUT" : "Network error: ECONNREFUSED"}}});return {stopReason:"end_turn"};
      }
      if (mode === "tool-failure" || mode === "tool-recovered") {
        await client.notify(acp.methods.client.session.update,{sessionId,update:{sessionUpdate:"tool_call",toolCallId:"failed-build",title:"Fixture build",kind:"execute",status:"failed"}});
        if(mode === "tool-recovered") await client.notify(acp.methods.client.session.update,{sessionId,update:{sessionUpdate:"tool_call_update",toolCallId:"failed-build",status:"completed"}});
      }
      if (mode === "verification" || mode === "auth-text" || mode === "quota-error") {
        await client.notify(acp.methods.client.session.update,{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:mode==='verification'?'Verification Required':mode==='auth-text'?'Authentication required':'Quota exhausted'}}});
        return {stopReason:'end_turn'};
      }
      if (mode === "authentication") throw new acp.RequestError(-32000,'Authentication required');
      if (mode === "config-fallback") { model='fixture-hydrogen';effort='medium';await client.notify(acp.methods.client.session.update,{sessionId,update:{sessionUpdate:'config_option_update',configOptions:configOptions()}}); }
      if (mode === "permission" || mode === 'partial-permission') {
        if(mode==='partial-permission')await client.notify(acp.methods.client.session.update,{sessionId,update:{sessionUpdate:'tool_call',toolCallId:'permission-call',title:'Execute fixture',kind:'execute',rawInput:{command:'echo fixture',cwd:params.cwd??process.cwd()}}});
        const outcome = await client.request(acp.methods.client.session.requestPermission, {
          sessionId,
          toolCall: {
            toolCallId: "permission-call",
            ...(mode==='partial-permission'?{}:{title: "Modify a file",kind: "edit",}),
            status: "pending",
          },
          options: [
            { optionId: "allow-exact", name: "Allow", kind: "allow_once" },
            { optionId: "deny-exact", name: "Deny", kind: "reject_once" },
          ],
        });
        log("permission-response", outcome);
        await client.notify(acp.methods.client.session.update, {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: JSON.stringify(outcome) },
          },
        });
        return { stopReason: "end_turn" };
      }
      if (mode === "hang" || mode === "ignore-term") {
        promptController = new AbortController();
        await new Promise(resolve => promptController.signal.addEventListener("abort", resolve, { once: true }));
        return { stopReason: "cancelled" };
      }
      await client.notify(acp.methods.client.session.update, {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "hello " },
        },
      });
      await client.notify(acp.methods.client.session.update, {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "world" },
        },
      });
      return { stopReason: "end_turn" };
    })
    .onNotification(acp.methods.agent.session.cancel, ({ params }) => {
      log("session/cancel", params);
      promptController?.abort();
    })
    .onRequest(acp.methods.agent.session.close, ({ params }) => {
      log("session/close", params);
      return {};
    });

  const stream = acp.ndJsonStream(
    Writable.toWeb(process.stdout),
    Readable.toWeb(process.stdin),
  );
  const connection = app.connect(stream);
  connection.closed.then(() => {
    log("connection/closed");
    if (mode !== "ignore-term") process.exit(0);
  });
  if (mode === "ignore-term") {
    process.on("SIGTERM", () => log("sigterm"));
    setInterval(() => {}, 1_000);
  }
}
