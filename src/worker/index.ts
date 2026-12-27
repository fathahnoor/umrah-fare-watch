// Cloudflare Worker entry. Build with `npm run build:worker`; see
// deploy/cloudflare/PANDUAN.md for the five setup steps.
import { handleRequest, type WorkerEnv } from "./app.js";

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleRequest(request, env);
  },
};
