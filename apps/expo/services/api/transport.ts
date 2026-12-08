export class WeaveNetworkError extends Error {
  readonly kind: "offline" | "timeout";

  constructor(kind: "offline" | "timeout") {
    super(kind === "timeout" ? "Weave took too long to reply. Try again." : "Couldn't reach Weave. Check your connection and try again.");
    this.name = "WeaveNetworkError";
    this.kind = kind;
  }
}

function cancelled() {
  const error = new Error("The request was cancelled.");
  error.name = "AbortError";
  return error;
}

export async function requestWithDeadline<T>(send: (signal: AbortSignal) => Promise<T>,
  caller?: AbortSignal | null, timeoutMs = 30_000): Promise<T> {
  if (caller?.aborted) throw cancelled();
  const controller = new AbortController();
  const abort = () => controller.abort();
  caller?.addEventListener("abort", abort, { once: true });
  let expired = false;
  const timer = setTimeout(() => { expired = true; controller.abort(); }, timeoutMs);
  try {
    const result = await send(controller.signal);
    if (!controller.signal.aborted) return result;
  } catch {
    if (!controller.signal.aborted) throw new WeaveNetworkError("offline");
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener("abort", abort);
  }
  if (caller?.aborted) throw cancelled();
  throw new WeaveNetworkError(expired ? "timeout" : "offline");
}
