import { joinDocument } from "@d4research/client-runtime/state/almanac";
import { AlmanacError } from "@d4research/contracts/almanac";
import { EnvironmentId } from "@d4research/contracts/baseSchemas";
import { RegistryProvider } from "@effect/atom-react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import type { ReactNode } from "react";
import { expect, it } from "vite-plus/test";
import { renderToStaticMarkup } from "../../../test/renderToStaticMarkup";
import { almanac } from "../../state/almanac";
import { MemoryPanel } from "./MemorySettingsPanel";
import { ResultsPage } from "./memory/MemoryPages";
import { NotePage } from "./memory/MemoryReader";

const environmentId = EnvironmentId.make("env");
const SETUP = "Set the Almanac command";
const loading = AsyncResult.initial(true);
const failure = (
  error: string | Error,
  previous?: unknown,
): AsyncResult.AsyncResult<never, Error> =>
  AsyncResult.failure<never, Error>(
    Cause.fail(typeof error === "string" ? new Error(error) : error),
    {
      previousSuccess:
        previous === undefined
          ? Option.none()
          : Option.some(AsyncResult.success(previous as never)),
    },
  );

/** The page once these queries have answered, for a reader who may change and delete notes. */
const show = (page: ReactNode, ...answers: ReadonlyArray<readonly [Atom.Atom<unknown>, unknown]>) =>
  renderToStaticMarkup(
    <RegistryProvider
      initialValues={[
        [almanac.almanacUpdateCommand.permissionAtom(environmentId), true],
        [almanac.almanacForgetCommand.permissionAtom(environmentId), true],
        [almanac.almanacBrowseQuery({ environmentId, path: "", offset: 0 }), loading],
        ...answers,
      ]}
    >
      {page}
    </RegistryProvider>,
  );

const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
const panel = (status: unknown) =>
  show(
    <RouterContextProvider router={router}>
      <MemoryPanel environmentId={environmentId} />
    </RouterContextProvider>,
    [almanac.almanacStatusQuery(environmentId), status],
  );

it("does not ask for a command while the status is loading", () => {
  expect(panel(loading)).not.toContain(SETUP);
});

it("names the failure instead of asking for a command", () => {
  const markup = panel(failure("offline"));
  expect(markup).not.toContain(SETUP);
  expect(markup).not.toContain("Checking Almanac");
});

it("still asks for a command when none is set", () => {
  expect(panel(AsyncResult.success({ configured: false, connected: false }))).toContain(SETUP);
});

const button = (markup: string, label: string) =>
  new RegExp(`<button[^>]*>(?:(?!</button>).)*${label}`).exec(markup)?.[0];

const notePage = (document: unknown) =>
  show(
    <NotePage
      environmentId={environmentId}
      memory={{ id: "n", date: null, text: "Old text.", category: null, replacedBy: null }}
      onOpen={() => {}}
    />,
    [almanac.almanacDocumentQuery(environmentId, "n"), document],
  );

it.each([
  ["was read before", { uri: "memory:n#v1", start: 0, end: 9, total: 9, content: "Old text." }],
  ["was never read", undefined],
])("a note that %s and is gone says so and cannot be edited", (_case, previous) => {
  const markup = notePage(
    joinDocument(() => failure("Almanac refused kumbuka_read: HTTP 404", previous)),
  );
  expect(markup).toContain("Old text");
  expect(markup).toContain("HTTP 404");
  expect(button(markup, "Edit")).toContain(' disabled=""');
});

it("a note of a provider without a read tool can be edited", () => {
  const markup = notePage(failure(new AlmanacError({ code: "unsupported", operation: "read" })));
  expect(markup).not.toContain('role="alert"');
  expect(button(markup, "Edit")).not.toContain(' disabled=""');
});

const results = (search: unknown, memories: ReadonlyArray<unknown> = []) =>
  show(
    <ResultsPage environmentId={environmentId} query="q" onOpen={() => {}} />,
    [almanac.almanacSearchQuery({ environmentId, query: "q", limit: 20 }), search],
    [
      almanac.almanacRecallQuery({ environmentId, query: "q", limit: 20 }),
      AsyncResult.success({ memories }),
    ],
  );

it("a failed search can be tried again", () => {
  const markup = results(failure("Almanac refused kumbuka_search: No answer in 28 s"));
  expect(markup).toContain("No answer in 28 s");
  expect(button(markup, "Try again")).not.toContain(' disabled=""');
});

it("says when more matched than is shown", () => {
  const found = { passages: [], indexingIncomplete: false };
  expect(results(AsyncResult.success(found))).not.toContain("Only the closest matches");
  expect(results(AsyncResult.success({ ...found, truncated: true }))).toContain(
    "Only the closest matches are shown.",
  );
});
