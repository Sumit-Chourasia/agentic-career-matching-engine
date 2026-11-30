import { describe, expect, it } from "vitest";

import { CancelledError } from "@tanstack/react-query";

import { ApiError, httpError, isCancellation } from "./errors";

// Bodies below are the backend's documented error shapes (ErrorResponse, HTTPValidationError,
// InternalErrorResponse from the OpenAPI schema).
describe("httpError", () => {
  it("reads a plain string detail", () => {
    const err = httpError(404, { detail: "resume not found" }, "req-1");
    expect(err).toMatchObject({ kind: "http", status: 404, message: "resume not found", code: null, requestId: "req-1" });
  });

  it("reads a structured {code, message} detail", () => {
    const err = httpError(503, { detail: { code: "llm_unavailable", message: "AI unavailable" } }, null);
    expect(err).toMatchObject({ status: 503, code: "llm_unavailable", message: "AI unavailable" });
  });

  it("turns FastAPI validation errors into field errors", () => {
    const err = httpError(
      422,
      { detail: [{ loc: ["body", "filters", "min_salary"], msg: "Input should be >= 0", type: "greater_than_equal" }] },
      null,
    );
    expect(err.message).toBe("The request was invalid.");
    expect(err.fieldErrors).toEqual([{ location: "body.filters.min_salary", message: "Input should be >= 0" }]);
  });

  it("uses request_id from a 500 body and a friendly message", () => {
    const err = httpError(500, { detail: "internal server error", request_id: "abc123" }, null);
    expect(err).toMatchObject({ requestId: "abc123", message: "The server hit an unexpected error." });
    expect(err.isTransient).toBe(true);
  });

  it("falls back to a generic message for unknown or empty bodies", () => {
    expect(httpError(418, null, null).message).toBe("Request failed with status 418");
    expect(httpError(400, { something: "else" }, null).message).toBe("Request failed with status 400");
  });

  it("classifies transience", () => {
    expect(new ApiError({ kind: "network", message: "x" }).isTransient).toBe(true);
    expect(new ApiError({ kind: "timeout", message: "x" }).isTransient).toBe(true);
    expect(new ApiError({ kind: "aborted", message: "x" }).isTransient).toBe(false);
    expect(httpError(409, { detail: "busy" }, null).isTransient).toBe(false);
    expect(httpError(502, null, null).isTransient).toBe(true);
  });
});

describe("isCancellation", () => {
  it("recognises deliberate cancellations, not failures", () => {
    expect(isCancellation(new ApiError({ kind: "aborted", message: "cancelled" }))).toBe(true);
    expect(isCancellation(new CancelledError())).toBe(true);
    expect(isCancellation(new ApiError({ kind: "network", message: "x" }))).toBe(false);
    expect(isCancellation(new ApiError({ kind: "timeout", message: "x" }))).toBe(false);
    expect(isCancellation(httpError(500, null, null))).toBe(false);
    expect(isCancellation(new Error("other"))).toBe(false);
  });
});
