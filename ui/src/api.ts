// The only way this app talks to the server: same origin, JSON, and the header the server requires on every API call.

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json", "X-ArbetsWatch": "1" };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    throw new ApiError("The server can't be reached.", 0);
  }

  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof data === "object" && data !== null && "error" in data ? String(data.error) : `HTTP ${response.status}`;
    throw new ApiError(message, response.status);
  }
  return data as T;
}

/** An error's message for the screen. */
export function describe(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}
