import { createFileRoute } from "@tanstack/react-router";
import { generateResumePdf } from "@/lib/server/pdf-export";

export const Route = createFileRoute("/api/generate-pdf")({
  server: {
    handlers: {
      POST: ({ request }) => generateResumePdf(request)
    }
  }
});
