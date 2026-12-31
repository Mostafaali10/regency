/** A redirect or an error page from the proxy is not a sign-out receipt. */
export async function signOutCurrentSession(): Promise<boolean> {
  try {
    const response = await fetch('/api/auth/sign-out', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    return response.status === 200 && (await response.json())?.success === true;
  } catch {
    return false;
  }
}
