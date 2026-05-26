import { z } from 'zod';

export const runStatusSchema = z.enum(['queued', 'running', 'waiting', 'passed', 'failed', 'stopped']);

export const automationWorkflowSchema = z.enum(['general', 'hotfixRelease']);

export const releaseApprovalModeSchema = z.enum(['manualFinalAction', 'allowFinalAction']);

export const agentActionSchema = z.discriminatedUnion('type', [
    z.object({
        type: z.literal('navigate'),
        url: z.string().url(),
        reason: z.string().min(1),
    }),
    z.object({
        type: z.literal('click'),
        targetId: z.string().min(1),
        reason: z.string().min(1),
    }),
    z.object({
        type: z.literal('fill'),
        targetId: z.string().min(1),
        value: z.string(),
        reason: z.string().min(1),
    }),
    z.object({
        type: z.literal('select'),
        targetId: z.string().min(1),
        value: z.string().min(1),
        reason: z.string().min(1),
    }),
    z.object({
        type: z.literal('press'),
        key: z.string().min(1),
        reason: z.string().min(1),
    }),
    z.object({
        type: z.literal('assertText'),
        text: z.string().min(1),
        reason: z.string().min(1),
    }),
    z.object({
        type: z.literal('wait'),
        ms: z.number().int().min(100).max(10000),
        reason: z.string().min(1),
    }),
    z.object({
        type: z.literal('askUser'),
        question: z.string().min(1),
        reason: z.string().min(1),
    }),
    z.object({
        type: z.literal('done'),
        success: z.boolean(),
        summary: z.string().min(1),
        reason: z.string().min(1),
    }),
]);

export type RunStatus = z.infer<typeof runStatusSchema>;

export type AutomationWorkflow = z.infer<typeof automationWorkflowSchema>;

export type ReleaseApprovalMode = z.infer<typeof releaseApprovalModeSchema>;

export type AgentAction = z.infer<typeof agentActionSchema>;

export interface AutomationTarget {
    readonly id: string;
    readonly label: string;
    readonly url: string;
}

export interface CreateRunRequest {
    readonly targetUrl: string;
    readonly instruction: string;
    readonly maxSteps?: number;
    readonly workflow?: AutomationWorkflow;
    readonly approvalMode?: ReleaseApprovalMode;
}

export interface RunLog {
    readonly id: string;
    readonly at: string;
    readonly level: 'info' | 'warn' | 'error' | 'success';
    readonly message: string;
}

export interface AutomationRun {
    readonly id: string;
    readonly targetUrl: string;
    readonly instruction: string;
    readonly createdAt: string;
    readonly logs: readonly RunLog[];
    readonly maxSteps: number;
    readonly status: RunStatus;
    readonly workflow: AutomationWorkflow;
    readonly approvalMode: ReleaseApprovalMode;
    readonly summary?: string;
    readonly resumeRequested: boolean;
    readonly stopRequested: boolean;
}

export interface SnapshotElement {
    readonly id: string;
    readonly tag: string;
    readonly role: string;
    readonly label: string;
    readonly text: string;
    readonly placeholder: string;
    readonly type: string;
    readonly disabled: boolean;
    readonly checked: boolean | null;
}

export interface PageSnapshot {
    readonly url: string;
    readonly title: string;
    readonly visibleText: string;
    readonly elements: readonly SnapshotElement[];
}

export interface PlannerInput {
    readonly instruction: string;
    readonly workflow: AutomationWorkflow;
    readonly approvalMode: ReleaseApprovalMode;
    readonly snapshot: PageSnapshot;
    readonly history: readonly string[];
    readonly step: number;
    readonly maxSteps: number;
}
