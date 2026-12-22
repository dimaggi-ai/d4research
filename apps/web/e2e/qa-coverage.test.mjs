import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { planTraversal, summarizeTraversal } from "./qa-coverage.mjs";

const routes = ["/settings/about", "/settings/chat"];
const surfaces = ["composer"];
const observed = {
  visitedRoutes: new Set([...routes, "/usage"]),
  mainSurfaces: new Map([["composer", true]]),
  traversalCompleted: true,
  stopping: false,
  coverageGaps: [],
  failures: 0,
};

NodeTest.test("rejects empty, unknown and partially invalid route lists before startup", () => {
  for (const selection of ["", " ", "/wrong", "/usage,", "/usage,/settings/typo"]) {
    NodeAssert.throws(() => planTraversal(routes, selection), /QA_ROUTES/);
  }
  NodeAssert.throws(() => planTraversal([], undefined), /settings/);
});

NodeTest.test(
  "a focused replay must visit every selected route and cannot claim full coverage",
  () => {
    const plan = planTraversal(routes, " /usage, /settings/chat,/usage ");
    NodeAssert.deepEqual(plan.routes, ["/usage", "/settings/chat"]);
    const result = summarizeTraversal(plan, surfaces, { ...observed, mainSurfaces: new Map() });
    NodeAssert.equal(result.complete, false);
    NodeAssert.equal(result.scopeComplete, true);
    NodeAssert.equal(result.exitCode, 0);
    const partial = summarizeTraversal(plan, surfaces, {
      ...observed,
      visitedRoutes: new Set(["/usage"]),
    });
    NodeAssert.deepEqual(partial.missingRoutes, ["/settings/chat"]);
    NodeAssert.equal(partial.exitCode, 2);
  },
);

NodeTest.test("distinguishes missing coverage from failed assertions and stopped runs", () => {
  const plan = planTraversal(routes);
  const check = (changes) => summarizeTraversal(plan, surfaces, { ...observed, ...changes });
  NodeAssert.equal(check({}).complete, true);
  NodeAssert.equal(check({}).exitCode, 0);
  for (const change of [
    { stopping: true },
    { traversalCompleted: false },
    { mainSurfaces: new Map() },
    { coverageGaps: [{}] },
  ]) {
    NodeAssert.equal(check(change).exitCode, 2);
    NodeAssert.equal(check({ ...change, failures: 1 }).exitCode, 1);
  }
  NodeAssert.equal(check({ failures: 1 }).exitCode, 1);
});
