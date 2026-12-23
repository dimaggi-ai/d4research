import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  RuntimeRequestId,
} from "@d4research/contracts/baseSchemas";

export function scopedProjectKey(environmentId: EnvironmentId, projectId: ProjectId): string {
  return `${environmentId}:${projectId}`;
}

export function scopedThreadKey(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `${environmentId}:${threadId}`;
}

export function scopedRequestKey(
  environmentId: EnvironmentId,
  requestId: RuntimeRequestId,
): string {
  return `${environmentId}:${requestId}`;
}
