import { describe, expect, it } from "vitest";
import { ALERT_ID, alertMessage, nonceRelation, ServerAlertRequest } from "../src/lib/server-alerts";

// Exactly OfficialMessages.CorruptDbAlert from the game (TWAZ-18).
const alert = {
  server_id: "abc123", instance_nonce: "n".repeat(16), severity: "critical", code: "world_db_corrupt",
  store_path: "/srv/twaz/world.db", backend: "sqlite", reason: "database disk image is malformed", timestamp_utc: "2026-12-24T13:00:00Z",
};
const ok = (b: unknown) => ServerAlertRequest.safeParse(b).success;

describe("ServerAlertRequest", () => {
  it("accepts the game's payload, both backends, empty strings and 200-char strings", () => {
    expect(ServerAlertRequest.parse(alert)).toEqual(alert);
    expect(ok({ ...alert, backend: "json" })).toBe(true);
    expect(ok({ ...alert, store_path: "", reason: "" })).toBe(true);
    expect(ok({ ...alert, reason: "é".repeat(200), store_path: "C:\\twaz\\world.json" })).toBe(true);
    expect(ok({ ...alert, timestamp_utc: "2026-12-24T13:00:00.123Z" })).toBe(true);
  });

  it("rejects unknown and missing fields", () => {
    expect(ok({ ...alert, extra: "x" })).toBe(false);
    for (const k of Object.keys(alert)) {
      expect(ok(Object.fromEntries(Object.entries(alert).filter(([key]) => key !== k))), k).toBe(false);
    }
  });

  it("rejects unknown codes, severities and backends", () => {
    expect(ok({ ...alert, code: "something_else" })).toBe(false);
    for (const severity of ["warning", "info", "CRITICAL", ""]) expect(ok({ ...alert, severity })).toBe(false);
    expect(ok({ ...alert, backend: "postgres" })).toBe(false);
  });

  it("rejects non-strings, oversize and multi-line strings", () => {
    expect(ok({ ...alert, reason: 5 })).toBe(false);
    expect(ok({ ...alert, reason: "x".repeat(201) })).toBe(false);
    expect(ok({ ...alert, store_path: "x".repeat(201) })).toBe(false);
    expect(ok({ ...alert, reason: "two\nlines" })).toBe(false);
    expect(ok({ ...alert, store_path: "nul\u0000byte" })).toBe(false);
    expect(ok({ ...alert, instance_nonce: "short" })).toBe(false);
    expect(ok({ ...alert, instance_nonce: "n".repeat(129) })).toBe(false);
    expect(ok({ ...alert, server_id: "Not-A-Cuid" })).toBe(false);
  });

  it("rejects timestamps that are not ISO-8601 UTC", () => {
    for (const t of ["2026-12-24", "2026-12-24T13:00:00+02:00", "2026-12-24 13:00:00Z", "yesterday", "", `2026-12-24T13:00:00.${"1".repeat(60)}Z`]) {
      expect(ok({ ...alert, timestamp_utc: t }), t).toBe(false);
    }
  });

  it("derives a short message and validates alert ids", () => {
    expect(alertMessage(ServerAlertRequest.parse(alert))).toBe("World store corrupt (sqlite): database disk image is malformed");
    expect(alertMessage(ServerAlertRequest.parse({ ...alert, backend: "json", reason: "" }))).toBe("World store corrupt (json)");
    expect(ALERT_ID.test("clx0abc123")).toBe(true);
    expect(ALERT_ID.test("../x")).toBe(false);
  });
});

describe("nonceRelation", () => {
  it("classifies the stored nonce against the reported one", () => {
    expect(nonceRelation(null, "n".repeat(16))).toBe("no_heartbeat");
    expect(nonceRelation("n".repeat(16), "n".repeat(16))).toBe("match");
    expect(nonceRelation("o".repeat(16), "n".repeat(16))).toBe("different");
  });

  it("appends a note to the message unless the nonce matches", () => {
    const b = ServerAlertRequest.parse(alert);
    expect(alertMessage(b, "match")).toBe("World store corrupt (sqlite): database disk image is malformed");
    expect(alertMessage(b, "different")).toBe(
      "World store corrupt (sqlite): database disk image is malformed (instance nonce differs from the last heartbeat; expected when the server halted at boot before heartbeating)",
    );
    expect(alertMessage(b, "no_heartbeat")).toBe("World store corrupt (sqlite): database disk image is malformed (server had not sent a heartbeat yet)");
    expect(alertMessage({ ...b, reason: "" }, "no_heartbeat")).toBe("World store corrupt (sqlite) (server had not sent a heartbeat yet)");
  });
});
