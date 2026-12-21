export default function SignInPage() {
  return (
    <main>
      <h1>Sign in</h1>
      <p className="muted">Regency uses your Google account to identify you. No password to keep.</p>

      <a className="button" href="/api/auth/google">
        Continue with Google
      </a>
      <p>
        <a href="/">Back</a>
      </p>
    </main>
  );
}
