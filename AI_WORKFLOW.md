# AI Workflow Note



- **Tools:** Claude Code (Claude Opus) for planning, implementation, and review, using a written spec and plan per feature in `docs/superpowers/`.
- **Where AI sped me up:** scaffolding the FastAPI and Next.js projects, the Yjs sync-protocol test harness, the `.docx` and `.md` import pipeline, diagnosing Vercel deployments, and screenshots.
- **What I changed or rejected:**
  - I rejected a separate presence WebSocket and folded presence into the collab socket, so there is one connection and one place to check auth.
  - I rejected keeping REST content saves alongside Yjs, because two writers for the body would race.
  - I moved the WebSocket token from the URL query string into the `Sec-WebSocket-Protocol` header so it doesn't end up in logs.
  - The AI first assumed Vercel couldn't host the WebSocket backend. I checked the current Vercel docs, which say it can. Then I found that keeping rooms only in memory breaks on multiple instances, and added a database merge every 2 seconds, with a two-instance test that failed before the fix.
  - Leftover `ponytail:` comments mark shortcuts I kept on purpose, each with its known limit.
- **How I verified:** I wrote the tests first for backend behavior (81 tests, including convergence, revocation, and cross-instance sync). I checked UX by hand in the browser at desktop and mobile widths, with two accounts side by side. I reviewed every diff before merging it through a PR.
