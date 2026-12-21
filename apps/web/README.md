# apps/web - website and dashboard

Next.js app. Public marketing pages, Google sign-in, and the dashboard the user lives in.

## Routes
| Route | Purpose | Acceptance |
|---|---|---|
| `/` | Landing: what it does, the three guarantees, sign-in call to action | Loads under 2s on a cold cache, no claim that is not in the plan |
| `/signin` | Google OAuth start | Only invited accounts get a session |
| `/dashboard` | Device list, get-the-app, add device, three-step get-started | Shows only devices owned by or shared with the signed-in account |
| `/dashboard/devices/[id]` | Status, last seen, version, usage, connect/test, diagnose, revoke | Revoke stops execution immediately, verified by a test |
| `/dashboard/connect` | Per-client connect panel: server URL, OAuth, numbered steps, copy prompt | Every value on this page is generated from the live endpoint config |
| `/docs/*` | How to connect Claude; how to connect ChatGPT where supported | Steps match the live product, no stale screenshots |

## Rules
- No business logic here that belongs in the API. Route handlers proxy and render.
- Never render a device's data from a client-side cache alone; the server decides visibility.
- The connect page must state the truth about which AI clients work today and why others do not.
