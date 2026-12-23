# Nia chat

Checks that Nia answers like a person in a chat. A reply fails when it opens with a report heading, uses a table nobody asked for, shows a UTC time or a raw ID, or leaves out the answer.

The model gets Nia's production instructions and made-up threads. Two fake tools answer from `cases.ts`, so nothing runs on your machine.

## Run

From `evals/`:

```sh
pnpm nia-chat --out runs/before
pnpm nia-chat --out runs/after --baseline runs/before/results.json
```

The default model is the local Muse Glimmer at `http://127.0.0.1:19262/v1`, which costs nothing. Pass `--model` and `--url` for another OpenAI-compatible server that needs no key. Use `--case overview,limit` for some cases and `--samples 1` for a quick check. A full run makes about 45 requests and takes about a minute.

A case fails when half or more of its samples fail. Read the replies in `results.json` before you trust a pass: the checks catch report formatting, not tone.

## Add a case

Add it to `cases.ts` with its `source`, a `prompt`, and `mentions`, a pattern that only a correct answer matches. Set `allow` when the prompt asks for something the checks normally reject. Run it before and after the change to the instructions.
