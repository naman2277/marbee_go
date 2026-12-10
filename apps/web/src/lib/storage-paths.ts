// Storage object paths the browser writes (TD-40, sql/120).
// The policies on the assets, form-uploads, cdn-public and landing-pages buckets only let a signed-in
// user touch objects whose FIRST folder is one of their workspaces. Build every new path here so the
// rule is kept in one place. (lib/assets.ts and the form banner helpers already start with the tenant id.)

/** One path segment: no folder separators, so a file name cannot climb into another folder. */
export function safeSegment(name: string): string {
  const s = name.replace(/[\\/]+/g, '_').replace(/^\.+/, '').trim();
  return s || 'file';
}

/** form-uploads: sample file for a workflow's File Arrival trigger tester. */
export function workflowSamplePath(tenantId: string, jobId: string, fileName: string): string {
  return `${tenantId}/workflow-samples/${safeSegment(jobId)}/${safeSegment(fileName)}`;
}

/** cdn-public: a member's profile picture, stored in the workspace it was uploaded from. */
export function avatarPath(tenantId: string, userId: string, ext: string, now = Date.now()): string {
  return `${tenantId}/avatars/${safeSegment(userId)}/${now}.${safeSegment(ext)}`;
}

/** Mirror of the sql/120 rule, for tests: is `path` inside one of `tenantIds`' folders? */
export function pathInTenants(path: string, tenantIds: string[]): boolean {
  const parts = path.split('/');
  return parts.length >= 2 && tenantIds.includes(parts[0]);
}
