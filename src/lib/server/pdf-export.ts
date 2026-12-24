type PdfExportPayload = {
  content?: unknown;
  styles?: unknown;
  margin?: unknown;
};

type WorkerEnv = {
  BROWSER?: unknown;
};

const MAX_REQUEST_BYTES = 20 * 1024 * 1024;
const MAX_MARGIN_PX = 96;
const A4_WIDTH_PX = 794;
const A4_HEIGHT_PX = 1123;

const jsonError = (stage: string, error: string, status: number) =>
  new Response(JSON.stringify({ error, stage }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });

const buildHtml = (content: string, styles: string) => `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>${styles}</style>
    <style>html, body { margin: 0; padding: 0; }</style>
  </head>
  <body>${content}</body>
</html>`;

export async function generateResumePdf(request: Request): Promise<Response> {
  const requestHost = new URL(request.url).host;
  const origin = request.headers.get("origin");
  let originHost = requestHost;
  if (origin) {
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = "";
    }
  }
  // Only accept calls coming from the deployment itself to avoid
  // third parties burning through the account's browser rendering quota.
  if (originHost !== requestHost) {
    return jsonError("origin", "Cross-origin PDF export is not allowed", 403);
  }

  let payload: PdfExportPayload;
  try {
    const raw = await request.text();
    if (raw.length > MAX_REQUEST_BYTES) {
      return jsonError("validate", "PDF export payload is too large", 413);
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return jsonError("validate", "Invalid JSON body", 400);
    }
    payload = parsed as PdfExportPayload;
  } catch {
    return jsonError("parse", "Invalid JSON body", 400);
  }

  const content = typeof payload.content === "string" ? payload.content : "";
  if (!content.trim()) {
    return jsonError("validate", "Field 'content' must be a non-empty string", 400);
  }
  const styles = typeof payload.styles === "string" ? payload.styles : "";
  const rawMargin = Number(payload.margin);
  const margin = Number.isFinite(rawMargin)
    ? Math.min(Math.max(rawMargin, 0), MAX_MARGIN_PX)
    : 0;
  const marginCss = `${margin}px`;

  try {
    const [{ default: puppeteer }, workersRuntime] = await Promise.all([
      import("@cloudflare/puppeteer"),
      (async () => {
        // "cloudflare:workers" only exists inside the Workers runtime. Use a
        // variable specifier so Vite/Node builds never try to resolve it.
        const moduleName = "cloudflare:workers";
        return (await import(/* @vite-ignore */ moduleName)) as { env: WorkerEnv };
      })()
    ]);

    const browserBinding = workersRuntime.env.BROWSER;
    if (!browserBinding) {
      return jsonError("config", "BROWSER binding is not configured", 500);
    }

    const browser = await puppeteer.launch(
      browserBinding as Parameters<typeof puppeteer.launch>[0]
    );
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: A4_WIDTH_PX, height: A4_HEIGHT_PX, deviceScaleFactor: 1 });
      await page.setContent(buildHtml(content, styles), {
        waitUntil: "load",
        timeout: 30000
      });
      await page.evaluate(async () => {
        await document.fonts?.ready;
      });
      const pdf = await page.pdf({
        format: "A4",
        printBackground: true,
        preferCSSPageSize: false,
        margin: {
          top: marginCss,
          right: marginCss,
          bottom: marginCss,
          left: marginCss
        }
      });

      return new Response(pdf, {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": 'inline; filename="resume.pdf"',
          "Cache-Control": "no-store"
        }
      });
    } finally {
      await browser.close().catch((closeError) => {
        console.error("[PDF Export] failed to close browser:", closeError);
      });
    }
  } catch (error) {
    console.error("[PDF Export] generation failed:", error);
    const message = error instanceof Error ? error.message : String(error);
    return jsonError("render", message, 500);
  }
}
