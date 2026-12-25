# Google sign-in: what the brand verification submission needs

Regency signs people in with Google, so the OAuth consent screen has to pass Google's brand
review before anyone outside a test list can use it. This is the checklist for that submission,
with what this repository already supplies and what only the owner can supply.

Verify each field against the Google Cloud console when the submission is made. Google changes
that form, and a checklist in a repository is a record of what was true when it was written, not
the authority.

## Already in the repository

| What the form asks for | Where it comes from here |
| --- | --- |
| Home page that explains the product | `/` (`apps/web/app/page.tsx`): what Regency is, the three guarantees, a sign-in link |
| Privacy policy URL | `/privacy` (`apps/web/app/privacy/page.tsx`) |
| Terms of service URL | `/terms` (`apps/web/app/terms/page.tsx`) |
| App name | Regency |
| What the app does with the account | sign-in only: name, address, and a stable subject id |
| Scopes requested | `openid`, `email`, `profile` and nothing wider |

Both policy pages are linked from the home page footer, which is one of the things the review
looks for: a policy that cannot be reached from the home page is treated as missing.

## Only the owner can supply

- **A real support mailbox.** Both pages tell people to ask the address that invited them. Before
  submitting, that has to become a mailbox the operator actually reads, and the pages should name
  it.
- **The authorized domain.** The domain in the console has to be the one served in production, with
  the home page and both policies reachable on it over HTTPS.
- **A verified domain ownership record** for that domain, in the console.
- **The logo.** The mark used on the consent screen has to be the same one the site shows.
- **A demonstration of the flow**, if the review asks for one: sign in, reach the dashboard, unlink
  a device. Recorded against the production domain, not localhost.

## What the review is actually checking

- The app name on the consent screen matches the product on the site.
- The home page says what the product does without requiring a sign-in to find out.
- The privacy policy says what is collected, why, how long it is kept, and how to have it deleted.
  `/privacy` does: it is written from the schema, so it names the fields that exist.
- The scopes match the stated purpose. Regency asks for sign-in only, which is the narrowest case
  the form has.

## Before submitting

1. Point the production domain at the deployment and confirm `/`, `/privacy` and `/terms` all
   answer over HTTPS.
2. Put the support mailbox on both pages.
3. Confirm the redirect URI registered in the console is exactly the one the server uses
   (`GOOGLE_REDIRECT_URI`), including the scheme and the trailing path.
4. Submit, then keep the test list in place until the review passes: a submission does not open the
   flow to everyone by itself.
