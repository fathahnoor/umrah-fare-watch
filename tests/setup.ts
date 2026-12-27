// Every fetch made by a test is tracked so its body can be read or cancelled
// before the test server closes. An unread body keeps the socket open, which
// made one stage-1 test hang on Windows.
import { afterEach } from "vitest";

const pending = new Set<Response>();
const realFetch = globalThis.fetch.bind(globalThis);

globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const res = await realFetch(input, init);
  pending.add(res);
  return res;
}) as typeof fetch;

/** Cancel every response body a test did not read. Safe to call often. */
export async function drainResponses(): Promise<void> {
  const list = [...pending];
  pending.clear();
  await Promise.all(
    list.map(async (res) => {
      if (!res.bodyUsed && res.body) {
        try {
          await res.body.cancel();
        } catch {
          // already closed
        }
      }
    }),
  );
}

(globalThis as { __ufwDrainResponses?: () => Promise<void> }).__ufwDrainResponses = drainResponses;

afterEach(async () => {
  await drainResponses();
});
