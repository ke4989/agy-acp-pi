import * as acp from "@agentclientprotocol/sdk";
import { describe, expect, it } from "vitest";
import { AcpAdapterError, failureKind, errorMessage, formatErrorData } from "../src/errors.ts";

describe("ACP error diagnostics", () => {
  it("requires concrete transport evidence before calling an error a network timeout",()=>{
    expect(failureKind(new Error("network request timed out"))).toBe("unknown");expect(failureKind(new Error("timeout while waiting for approval"))).toBe("unknown");expect(failureKind(new Error("fetch failed",{cause:Object.assign(new Error("socket deadline"),{code:"UND_ERR_CONNECT_TIMEOUT"})}))).toBe("network_timeout");expect(failureKind(Object.assign(new Error("refused"),{code:"ECONNREFUSED"}))).toBe("network_error");expect(failureKind(new AcpAdapterError("setup expired",undefined,{kind:"acp_timeout"}))).toBe("acp_timeout");
  });
  it("includes structured RequestError data without changing ordinary errors", () => {
    const error = acp.RequestError.internalError({
      provider: "fixture-provider",
      model: "fixture-model",
    });

    expect(errorMessage(error)).toContain("Internal error");
    expect(errorMessage(error)).toContain(
      'ACP error data: {"provider":"fixture-provider","model":"fixture-model"}',
    );
    expect(errorMessage(new Error("ordinary failure"))).toBe("ordinary failure");
  });

  it("handles cyclic data and redacts sensitive fields", () => {
    const data: Record<string, unknown> = {
      provider: "fixture-provider",
      accessToken: "must-not-leak",
    };
    data.self = data;

    const diagnostic = formatErrorData(data);
    expect(diagnostic).toContain('"provider":"fixture-provider"');
    expect(diagnostic).toContain('"accessToken":"[redacted]"');
    expect(diagnostic).toContain('"self":"[circular]"');
    expect(diagnostic).not.toContain("must-not-leak");
  });

  it("bounds large error data", () => {
    const diagnostic = formatErrorData("x".repeat(10_000));

    expect(diagnostic.length).toBeLessThanOrEqual(2_024);
    expect(diagnostic).toContain("[diagnostic truncated]");
  });
});
