import { randomUUID } from 'node:crypto';

import type { AutomationRun, CreateRunRequest, RunLog, RunStatus } from './types.ts';

const DEFAULT_MAX_STEPS = 18;

export class RunStore {
    private readonly runs = new Map<string, AutomationRun>();

    createRun(request: CreateRunRequest): AutomationRun {
        const id = randomUUID();
        const now = new Date().toISOString();
        const run: AutomationRun = {
            id,
            targetUrl: request.targetUrl,
            instruction: request.instruction,
            createdAt: now,
            logs: [],
            maxSteps: request.maxSteps ?? DEFAULT_MAX_STEPS,
            status: 'queued',
            workflow: request.workflow ?? 'general',
            approvalMode: request.approvalMode ?? 'manualFinalAction',
            resumeRequested: false,
            stopRequested: false,
        };

        this.runs.set(id, run);
        this.appendLog(id, 'info', 'Run queued.');

        return this.getRunOrThrow(id);
    }

    listRuns(): readonly AutomationRun[] {
        return [...this.runs.values()].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    }

    getRun(id: string): AutomationRun | undefined {
        return this.runs.get(id);
    }

    getRunOrThrow(id: string): AutomationRun {
        const run = this.getRun(id);

        if (!run) {
            throw new Error(`Unknown run: ${id}`);
        }

        return run;
    }

    setStatus(id: string, status: RunStatus, summary?: string): void {
        const run = this.getRunOrThrow(id);
        this.runs.set(id, {
            ...run,
            status,
            summary: summary ?? run.summary,
        });
    }

    requestStop(id: string): void {
        const run = this.getRunOrThrow(id);
        this.runs.set(id, {
            ...run,
            stopRequested: true,
        });
        this.appendLog(id, 'warn', 'Stop requested.');
    }

    requestResume(id: string): void {
        const run = this.getRunOrThrow(id);
        this.runs.set(id, {
            ...run,
            resumeRequested: true,
        });
        this.appendLog(id, 'success', 'Manual step completed. Resume requested.');
    }

    clearResume(id: string): void {
        const run = this.getRunOrThrow(id);
        this.runs.set(id, {
            ...run,
            resumeRequested: false,
        });
    }

    appendLog(id: string, level: RunLog['level'], message: string): void {
        const run = this.getRunOrThrow(id);
        const log: RunLog = {
            id: randomUUID(),
            at: new Date().toISOString(),
            level,
            message,
        };

        this.runs.set(id, {
            ...run,
            logs: [...run.logs, log],
        });
    }
}
