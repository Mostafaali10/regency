/**
 * What each scope lets a connection do, in the two names a token carries (D30).
 *
 * `devices.control` covers everything the old write and execute split covered, because YourHand
 * has no write-only grant: a client that may change a file may also run a program, and it reaches
 * the privileged broker only when the machine itself carries the `fs.admin` grant.
 */
export const permissions: Record<string, string> = {
  'devices.read': 'Read files in allowed folders, view screenshots and window controls, and read clipboard text, process output, device details and account checkpoints.',
  'devices.control': 'Includes read access to files, screenshots, the clipboard, process output and account checkpoints. Control the mouse and keyboard, change the clipboard, save checkpoints and reserve devices. Create, overwrite, append, move and delete files inside the folders the agent is allowed to reach, and run programs. Programs have the Windows account’s rights, including outside the allowed folders. Privileged actions need the machine to carry the fs.admin grant as well.',
  openid: 'Identify your account',
  profile: 'View your profile',
  email: 'View your email address',
  offline_access: 'Renew access without another sign-in',
};

export function registeredName(id: string, name?: string | null) {
  return name?.trim() || id;
}

type Grant = { client_id: string; device_id: string | null; scopes: string[] };

export function grantedPermissions(rows: Grant[], clientId: string, deviceId: string) {
  const matches = rows.filter(row => row.client_id === clientId && row.device_id === deviceId);
  if (matches.length !== 1) return null;
  return matches[0]!.scopes.map(scope => Object.hasOwn(permissions, scope) ? permissions[scope]! : scope);
}
