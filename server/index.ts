import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import cors from 'cors';
import dotenv from 'dotenv';
import express from 'express';
import { z } from 'zod';

import { BrowserSession } from './agent/browserSession.ts';
import { DeepSeekPlanner } from './agent/deepSeekPlanner.ts';
import { RunStore } from './agent/runStore.ts';
import {
    automationWorkflowSchema,
    releaseApprovalModeSchema,
    type AgentAction,
    type AutomationTarget,
    type CreateRunRequest,
} from './agent/types.ts';

dotenv.config();

const app = express();
const store = new RunStore();
const port = Number(process.env.AGENT_SERVER_PORT ?? 4189);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const staticDir = path.resolve(__dirname, '../dist');
const createRunSchema = z.object({
    targetUrl: z.string().url(),
    instruction: z.string().min(3),
    maxSteps: z.number().int().min(1).max(40).optional(),
    workflow: automationWorkflowSchema.optional(),
    approvalMode: releaseApprovalModeSchema.optional(),
});
const targets: readonly AutomationTarget[] = [
    {
        id: 'local-testing',
        label: 'Local gdn-for-hotel',
        url: 'http://localhost:10011/app/',
    },
    {
        id: 'uat',
        label: 'G4H UAT',
        url: 'https://g4h-uat.derbysoft-test.com/app/',
    },
    {
        id: 'helicarrier-uat-build-plan',
        label: 'Helicarrier UAT Build Plan',
        url: 'https://helicarrier.dbaws.net/#/app/69a6501a8b14ec7b4a825c7b/UAT/build/plan',
    },
];
const finalReleaseActionPattern =
    /(release|deploy|publish|build|submit|confirm|approve|execute|hotfix|发布|部署|上线|构建|提交|确认|批准|执行|热修复)/i;

app.use(cors());
app.use(express.json({ limit: '1mb' }));

app.get('/api/config', (_request, response) => {
    response.json({ targets });
});

app.get('/api/runs', (_request, response) => {
    response.json({ runs: store.listRuns() });
});

app.get('/api/runs/:id', (request, response) => {
    const run = store.getRun(request.params.id);

    if (!run) {
        response.status(404).json({ error: 'Run not found.' });
        return;
    }

    response.json({ run });
});

app.post('/api/runs', (request, response) => {
    const parsed = createRunSchema.safeParse(request.body);

    if (!parsed.success) {
        response.status(400).json({ error: parsed.error.message });
        return;
    }

    const run = store.createRun(parsed.data);
    void runAutomation(run.id, parsed.data);
    response.status(202).json({ run });
});

app.post('/api/runs/:id/stop', (request, response) => {
    try {
        store.requestStop(request.params.id);
        response.json({ run: store.getRunOrThrow(request.params.id) });
    } catch (error) {
        response.status(404).json({ error: error instanceof Error ? error.message : 'Run not found.' });
    }
});

app.post('/api/runs/:id/resume', (request, response) => {
    try {
        const run = store.getRunOrThrow(request.params.id);

        if (run.status !== 'waiting') {
            response.status(409).json({ error: 'Run is not waiting for manual input.' });
            return;
        }

        store.requestResume(request.params.id);
        response.json({ run: store.getRunOrThrow(request.params.id) });
    } catch (error) {
        response.status(404).json({ error: error instanceof Error ? error.message : 'Run not found.' });
    }
});

if (fs.existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.get(/.*/, (_request, response) => {
        response.sendFile(path.join(staticDir, 'index.html'));
    });
}

app.listen(port, () => {
    console.log(`GDN frontend agent server listening on http://localhost:${port}`);
});

const describeAction = (action: AgentAction): string => {
    switch (action.type) {
        case 'navigate':
            return `navigate -> ${action.url}`;
        case 'click':
            return `click -> ${action.targetId}`;
        case 'fill':
            return `fill -> ${action.targetId}`;
        case 'select':
            return `select -> ${action.targetId}`;
        case 'press':
            return `press -> ${action.key}`;
        case 'assertText':
            return `assert text -> ${action.text}`;
        case 'wait':
            return `wait -> ${action.ms}ms`;
        case 'askUser':
            return `ask user -> ${action.question}`;
        case 'done':
            return `done -> ${action.summary}`;
    }
};

async function runAutomation(runId: string, request: CreateRunRequest): Promise<void> {
    const session = new BrowserSession();
    const history: string[] = [];

    try {
        store.setStatus(runId, 'running');
        store.appendLog(runId, 'info', `Opening browser: ${request.targetUrl}`);
        await session.open(request.targetUrl);

        const planner = new DeepSeekPlanner();
        const maxSteps = request.maxSteps ?? store.getRunOrThrow(runId).maxSteps;

        for (let step = 1; step <= maxSteps; step += 1) {
            const run = store.getRunOrThrow(runId);

            if (run.stopRequested) {
                store.setStatus(runId, 'stopped', 'Stopped by user.');
                store.appendLog(runId, 'warn', 'Run stopped.');
                return;
            }

            const snapshot = await session.snapshot();
            store.appendLog(runId, 'info', `Planning step ${step}/${maxSteps}: ${snapshot.title || snapshot.url}`);
            const action = await planner.nextAction({
                instruction: request.instruction,
                workflow: request.workflow ?? 'general',
                approvalMode: request.approvalMode ?? 'manualFinalAction',
                snapshot,
                history,
                step,
                maxSteps,
            });
            const actionLabel = describeAction(action);
            history.push(actionLabel);
            store.appendLog(runId, 'info', `${actionLabel}. ${action.reason}`);

            if (action.type === 'done') {
                store.setStatus(runId, action.success ? 'passed' : 'failed', action.summary);
                store.appendLog(runId, action.success ? 'success' : 'error', action.summary);
                return;
            }

            if (await shouldPauseBeforeFinalReleaseAction(session, request, action)) {
                store.setStatus(runId, 'waiting');
                store.appendLog(
                    runId,
                    'warn',
                    'Final release/build/deploy action detected. Finish or cancel it manually in the opened browser, then click Continue.',
                );
                if (!(await waitForManualResume(runId))) {
                    return;
                }
                store.setStatus(runId, 'running');
                continue;
            }

            const result = await session.execute(action);
            store.appendLog(runId, action.type === 'askUser' ? 'warn' : 'success', result);

            if (action.type === 'askUser') {
                store.setStatus(runId, 'waiting');
                store.appendLog(runId, 'warn', 'Complete the manual browser step, then click Continue in this console.');
                if (!(await waitForManualResume(runId))) {
                    return;
                }
                store.setStatus(runId, 'running');
            } else {
                await session.waitForManualStep(600);
            }
        }

        store.setStatus(runId, 'failed', 'Max steps reached before the task was completed.');
        store.appendLog(runId, 'error', 'Max steps reached before completion.');
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown automation error.';
        store.setStatus(runId, 'failed', message);
        store.appendLog(runId, 'error', message);
    } finally {
        await session.close().catch(() => undefined);
    }
}

async function waitForManualResume(runId: string): Promise<boolean> {
    store.clearResume(runId);

    while (true) {
        const run = store.getRunOrThrow(runId);

        if (run.stopRequested) {
            store.setStatus(runId, 'stopped', 'Stopped by user.');
            store.appendLog(runId, 'warn', 'Run stopped while waiting for manual input.');
            return false;
        }

        if (run.resumeRequested) {
            store.clearResume(runId);
            return true;
        }

        await new Promise((resolve) => {
            setTimeout(resolve, 1000);
        });
    }
}

async function shouldPauseBeforeFinalReleaseAction(
    session: BrowserSession,
    request: CreateRunRequest,
    action: AgentAction,
): Promise<boolean> {
    if (request.workflow !== 'hotfixRelease' || request.approvalMode === 'allowFinalAction' || action.type !== 'click') {
        return false;
    }

    const targetDescription = await session.describeTarget(action.targetId).catch(() => '');
    return finalReleaseActionPattern.test(`${targetDescription} ${action.reason}`);
}
