// TODO(regency): start the Google OAuth flow here (GET /api/auth/google) and return to
// /dashboard. Only invited accounts get a session; see apps/web/README.md.
export default function SignInPage() {
  return (
    <main>
      <h1>Sign in</h1>
      <p className="muted">Regency uses your Google account to identify you. No password to keep.</p>

      <button className="button" type="button" disabled>
        Continue with Google
      </button>

      <p className="muted">
        Sign-in is not wired yet: this button is a placeholder until the OAuth route exists.
      </p>
      <p>
        <a href="/">Back</a>
      </p>
    </main>
  );
}
