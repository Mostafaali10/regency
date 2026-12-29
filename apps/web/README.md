# apps/web - website and dashboard

Next.js app. Public marketing pages, Google sign-in, and the dashboard the user lives in.

## Routes
| Route | Purpose | Acceptance |
|---|---|---|
| `/` | Animated connection diagram, waitlist, invitations and sign in | Loads under 2s on a cold cache, no claim that is not in the plan |
| `/signin` | Google OAuth start | Only invited accounts get a session |
| `/dashboard` | Passkey, download, device approval and client setup shortcuts, stop switch and activity | Shows only devices owned by or shared with the signed-in account |
| `/dashboard/devices/[id]` | Status, last seen, version, usage, connect/test, diagnose, revoke | Revoke stops execution immediately, verified by a test |
| `/dashboard/connect` | Per-client connect panel: server URL, OAuth, numbered steps, copy prompt | Every value on this page is generated from the live endpoint config |
| `/docs/*` | How to connect Claude; how to connect ChatGPT where supported | Steps match the live product, no stale screenshots |

## Rules
- No business logic here that belongs in the API. Route handlers proxy and render.
- Never render a device's data from a client-side cache alone; the server decides visibility.
- The connect page must state the truth about which AI clients work today and why others do not.

The connection diagram is illustrative and respects reduced motion. The download page lets users copy the release checksum and PowerShell verification command without running it. The waitlist dialog uses the existing public signup endpoint.

The interface uses self-hosted Geist Latin from the bundled Next.js distribution. Its SIL Open Font License is in `public/fonts/Geist-OFL.txt`.

The homepage walkthrough uses local examples. The session cycles through four tasks and pauses off screen. Visitors can pause it, pick a task, follow the setup steps, and copy a prompt or MCP configuration. Reduced motion shows completed examples. The device, activity, and storage illustrations do not query the visitor's machine.

The phone preview has its own pause control. The five setup previews follow the highlighted step as you scroll or select it. Timings, approval states and device names are illustrative.

The six locally served brand icons come from `@lobehub/icons-static-svg` 1.107.0 (MIT, see `public/brands/LICENSE.txt`).

The sign-in and invitation pages open the waitlist dialog directly. Gemini CLI and Grok Build have separate remote MCP setup guides with a copyable command or configuration. Browser authorization is required. Client cards describe setup, not connection status.
