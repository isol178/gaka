// The child process that paints a run started from the pages (docs/plans/web-ui.md, P3, D2). It
// takes its options from gaka serve, asks the person through it, and stops at the next break when
// asked, when the server goes away, or on Ctrl+C in the terminal that runs the server.
import type { PlanVerdict } from "../plan-review.ts";
import { PaintSetupError, preparePaint, runPaint } from "../run.ts";
import type { FromChild, PaintAnswer, PaintQuestion, ToChild } from "./paint-protocol.ts";

/** Sends a message; resolves once it is on its way, or at once with no server to send to. */
const send = (message: FromChild) =>
  new Promise<void>((resolve) => {
    if (!process.connected || process.send === undefined) return resolve();
    process.send(message, undefined, {}, () => resolve());
  });

const stop = new AbortController();
const open = new Map<number, (answer: PaintAnswer) => void>();
/** What a question gets when the run stops while it waits: the session then stops anyway. */
const fallback = new Map<number, PaintAnswer>();
let asked = 0;

function ask(question: PaintQuestion, onStop: PaintAnswer): Promise<PaintAnswer> {
  const id = ++asked;
  return new Promise((resolve) => {
    if (stop.signal.aborted) return resolve(onStop);
    open.set(id, resolve);
    fallback.set(id, onStop);
    void send({ type: "question", id, question });
  });
}

function stopAtBreak() {
  if (stop.signal.aborted) return;
  stop.abort();
  for (const [id, resolve] of open) resolve(fallback.get(id));
  open.clear();
}

// The server went away: nobody is there to answer or to follow the run.
process.on("disconnect", stopAtBreak);
// Ctrl+C in the terminal that runs gaka serve reaches this process too: the first stops at the
// next break, as the server asks; a second ends at once.
process.on("SIGINT", () => {
  if (stop.signal.aborted) process.exit(130);
  stopAtBreak();
});

process.on("message", (message: ToChild) => {
  if (message.type === "stop") return stopAtBreak();
  if (message.type === "answer") {
    const resolve = open.get(message.id);
    open.delete(message.id);
    resolve?.(message.answer);
    return;
  }
  if (message.type === "start") void paint(message);
});

async function paint({ options }: Extract<ToChild, { type: "start" }>) {
  let setup: ReturnType<typeof preparePaint>;
  try {
    // Tests answer a workflow's requests at once; a person's workflow needs no faster look.
    const poll = Number(process.env.GAKA_MAILBOX_POLL_MS);
    setup = preparePaint(options, Number.isFinite(poll) && poll > 0 ? { mailboxPollMs: poll } : {});
  } catch (err) {
    await send({ type: "refused", message: err instanceof Error ? err.message : String(err) });
    return process.exit(2);
  }
  try {
    const result = await runPaint(setup, {
      approve: async (change) => (await ask({ kind: "change", change }, true)) === true,
      chooseVersion: async (question) => {
        const answer = await ask({ kind: "version", question }, undefined);
        return typeof answer === "number" ? answer : undefined;
      },
      ...(options.approvePlan === true
        ? {
            reviewPlan: async (plan, round) =>
              (await ask({ kind: "plan", plan, round }, { verdict: "approve" })) as PlanVerdict,
          }
        : {}),
      signal: stop.signal,
      log: (line) => void send({ type: "log", line }),
    });
    await send({
      type: "ended",
      status: result.record.status,
      ...(result.error !== undefined ? { error: result.error } : {}),
      ...(result.costUsd !== undefined ? { costUsd: result.costUsd } : {}),
    });
    process.exit(result.error === undefined ? 0 : 1);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await send(
      err instanceof PaintSetupError
        ? { type: "refused", message }
        : { type: "ended", status: "error", error: message },
    );
    process.exit(1);
  }
}
