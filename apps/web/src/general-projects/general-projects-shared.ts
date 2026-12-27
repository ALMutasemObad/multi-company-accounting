import { api as requestApi, idempotencyKey } from "../api";

export type Notice = (message: string, tone?: "success" | "error") => void;
export type Status = "DRAFT" | "ACTIVE" | "ON_HOLD" | "COMPLETED" | "CANCELLED";
export type Role = "MANAGER" | "CONTRIBUTOR";
export type Priority = "LOW" | "NORMAL" | "HIGH" | "URGENT";
export type Customer = { id: string; code: string; nameAr: string; nameEn: string | null };
export type Employee = { id: string; employeeNumber: string; nameAr: string; nameEn: string | null; status: string };
export type Project = { id: string; code: string; nameAr: string; nameEn: string | null; description: string | null; status: Status; priority: string;
  customer: Customer | null; plannedStartDate: string | null; targetEndDate: string | null; memberCount: number; version: number; planVersion: number };
export type Member = { id: string; employee: Employee; role: Role; isActive: boolean; version: number };
export type PhaseStatus = "PLANNED" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
export type Phase = { id: string; sequence: number; title: string; description: string | null; status: PhaseStatus; version: number;
  plannedStartDate: string | null; targetEndDate: string | null };
export type PhaseList = { data: Phase[]; planVersion: number; meta: List["meta"] };
export type TaskStatus = "TODO" | "IN_PROGRESS" | "BLOCKED" | "COMPLETED" | "CANCELLED";
export type Task = { id: string; sequence: number; title: string; description: string | null; priority: Priority;
  plannedStartDate: string | null; dueDate: string | null; status: TaskStatus; version: number;
  canProgress?: boolean; dependencyBlocked?: boolean };
export type TaskList = { data: Task[]; planVersion: number; meta: List["meta"] };
export type TaskOption = { id: string; title: string; status: TaskStatus; sequence: number; phaseTitle: string; phaseSequence: number };
export type TaskDependency = { id: string; predecessorTaskId: string; successorTaskId: string; predecessorTitle: string;
  successorTitle: string; isActive: boolean; version: number; removalReason: string | null };
export type DependencyList = { data: TaskDependency[]; planVersion: number; meta: List["meta"] };
export type Comment = { id: string; taskId: string | null; taskTitle: string | null;
  authorName: string; body: string; createdAt: string };
export type CommentList = { data: Comment[]; meta: List["meta"] };
export type TaskAssignment = { id: string; memberId: string; role: "RESPONSIBLE" | "CONTRIBUTOR"; isActive: boolean; version: number };
export type TaskAssignmentList = { data: TaskAssignment[]; planVersion: number; meta: List["meta"] };
export type Detail = { project: Project; members: Member[]; isFollowing: boolean };
export type List = { data: Project[]; meta: { page: number; pageSize: number; total: number; totalPages: number } };

// The API caps Idempotency-Key at 100 characters; project ids and nonces are UUIDs.
export const projectIdempotencyKey = (operation: string, id: string) => idempotencyKey(`gp-${operation}`, id);

// A retry of an uncertain write must replay the original command, including its key.
export function createProjectRequestSender(request: typeof requestApi = requestApi): typeof requestApi {
  const attempts = new Map<string, string>();
  return async <T,>(path: string, options: Parameters<typeof requestApi>[1] = {}): Promise<T> => {
    if (!options.idempotencyKey) return request<T>(path, options);
    const fingerprint = JSON.stringify([path, options.method, options.body ?? null]);
    const key = attempts.get(fingerprint) ?? options.idempotencyKey;
    attempts.set(fingerprint, key);
    const result = await request<T>(path, { ...options, idempotencyKey: key });
    attempts.delete(fingerprint);
    return result;
  };
}
