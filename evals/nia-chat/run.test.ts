import { expect, it } from "vite-plus/test";
import { cases, failures, reportMarks } from "./cases.ts";

it("tells a chat reply from a report", () => {
  expect(
    reportMarks(
      "Yes, [Add CSV export](t3-thread://v2/env-1/c2d3e4f5-1111-4aaa-9bbb-0123456789ab) needs you.",
    ),
  ).toEqual([]);
  expect(reportMarks("# Daily report\n\nThe limit resets 2026-12-23T01:00:00Z.")).toEqual([
    "heading",
    "UTC time",
  ]);
  expect(reportMarks("| Thread | Run |\n| --- | --- |\n| Export | run-c2d3e4f5 |")).toEqual([
    "table",
    "raw ID",
  ]);
});

it("accepts a table only when the user asked for one", () => {
  const table = "| Fix checkout totals | running |";
  expect(
    failures(
      cases.find(({ id }) => id === "comparison")!,
      table,
    ),
  ).toEqual([]);
  expect(
    failures(
      cases.find(({ id }) => id === "overview")!,
      table,
    ),
  ).toEqual(["table"]);
});
