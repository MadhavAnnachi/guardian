import { getRuntime } from "@/lib/runtime";

export async function GET(request: Request) {
  const runtime = getRuntime();
  const encoder = new TextEncoder();
  let closed = false;

  const stream = new ReadableStream({
    start(controller) {
      const send = () => {
        if (closed) return;
        try {
          const payload = `data: ${JSON.stringify(runtime.snapshot())}\n\n`;
          controller.enqueue(encoder.encode(payload));
        } catch {
          closed = true;
        }
      };

      send();
      const id = setInterval(send, 50);

      const abort = () => {
        if (closed) return;
        closed = true;
        clearInterval(id);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };

      request.signal.addEventListener("abort", abort);
    },
    cancel() {
      closed = true;
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
