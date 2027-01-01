export const permissions: Record<string, string> = {
  read: 'Read files',
  write: 'Read, create, overwrite, append, move and delete files, inside the folders the agent is allowed to reach.',
  execute: 'Read files and run programs. Programs have the Windows account’s rights, including outside the allowed folders.',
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
