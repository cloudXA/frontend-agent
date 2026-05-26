import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Bot, CheckCircle2, ExternalLink, Play, RefreshCw, Rocket, Square } from 'lucide-react';

type RunStatus = 'queued' | 'running' | 'waiting' | 'passed' | 'failed' | 'stopped';
type AutomationWorkflow = 'general' | 'hotfixRelease';
type ReleaseApprovalMode = 'manualFinalAction' | 'allowFinalAction';

interface AutomationTarget {
    readonly id: string;
    readonly label: string;
    readonly url: string;
}

interface RunLog {
    readonly id: string;
    readonly at: string;
    readonly level: 'info' | 'warn' | 'error' | 'success';
    readonly message: string;
}

interface AutomationRun {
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
}

interface ConfigResponse {
    readonly targets: readonly AutomationTarget[];
}

interface RunResponse {
    readonly run: AutomationRun;
}

const defaultInstruction =
    'Open the target page, inspect the current screen, and help me complete the requested business workflow. Ask me if login or missing business data is required.';
const helicarrierTargetUrl = 'https://helicarrier.dbaws.net/#/app/69a6501a8b14ec7b4a825c7b/UAT/build/plan';
const hotfixInstruction = [
    'Hotfix release workflow for Helicarrier UAT.',
    'Reference process: https://derbysoft.atlassian.net/wiki/spaces/MSQA/pages/4621238401/Hotfix',
    '',
    'Release information:',
    '- Application/project:',
    '- Branch or tag:',
    '- Version/build number:',
    '- Hotfix reason:',
    '- Required validation/checklist:',
    '',
    'Operate only in UAT unless I explicitly name another environment.',
    'Fill required fields, validate visible errors, and stop before the final release/build/deploy/submit confirmation unless final action approval is enabled.',
].join('\n');

const statusLabels: Readonly<Record<RunStatus, string>> = {
    queued: 'Queued',
    running: 'Running',
    waiting: 'Waiting',
    passed: 'Passed',
    failed: 'Failed',
    stopped: 'Stopped',
};

const completedStatuses = new Set<RunStatus>(['passed', 'failed', 'stopped']);
const workflowOptions = [
    {
        id: 'general',
        label: 'General Browser Workflow',
    },
    {
        id: 'hotfixRelease',
        label: 'Hotfix Release',
    },
] as const;

// Fetches JSON from the local agent API and normalizes non-2xx responses.
async function readJson<T>(input: RequestInfo | URL, init?: RequestInit): Promise<T> {
    const response = await fetch(input, init);

    if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `Request failed: ${response.status}`);
    }

    return (await response.json()) as T;
}

// Main control surface for choosing a target, starting a run, and reading execution logs.
const App = memo(function App() {
    const [targets, setTargets] = useState<readonly AutomationTarget[]>([]);
    const [targetUrl, setTargetUrl] = useState('');
    const [instruction, setInstruction] = useState(defaultInstruction);
    const [workflow, setWorkflow] = useState<AutomationWorkflow>('general');
    const [approvalMode, setApprovalMode] = useState<ReleaseApprovalMode>('manualFinalAction');
    const [run, setRun] = useState<AutomationRun | null>(null);
    const [error, setError] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);

    const selectedTarget = useMemo(
        () => targets.find((target) => target.url === targetUrl),
        [targetUrl, targets],
    );
    const targetOptions = useMemo(
        () =>
            targets.map((target) => (
                <option key={target.id} value={target.url}>
                    {target.label}
                </option>
            )),
        [targets],
    );
    const workflowOptionItems = useMemo(
        () =>
            workflowOptions.map((option) => (
                <option key={option.id} value={option.id}>
                    {option.label}
                </option>
            )),
        [],
    );
    const allowFinalAction = useMemo(() => approvalMode === 'allowFinalAction', [approvalMode]);
    const statusClassName = useMemo(() => `status status-${run?.status ?? 'queued'}`, [run?.status]);
    const isRunning = useMemo(() => Boolean(run && !completedStatuses.has(run.status)), [run]);
    const isWaiting = useMemo(() => run?.status === 'waiting', [run?.status]);
    const logItems = useMemo(
        () =>
            (run?.logs ?? []).map((log) => (
                <li className={`log-row log-${log.level}`} key={log.id}>
                    <time>{new Date(log.at).toLocaleTimeString()}</time>
                    <span>{log.message}</span>
                </li>
            )),
        [run?.logs],
    );

    const loadConfig = useCallback(async () => {
        const config = await readJson<ConfigResponse>('/api/config');
        setTargets(config.targets);
        setTargetUrl((current) => current || config.targets[0]?.url || '');
    }, []);

    const refreshRun = useCallback(async () => {
        if (!run?.id) {
            return;
        }

        const payload = await readJson<RunResponse>(`/api/runs/${run.id}`);
        setRun(payload.run);
    }, [run?.id]);

    const handleTargetChange = useCallback((event: React.ChangeEvent<HTMLSelectElement>) => {
        setTargetUrl(event.target.value);
    }, []);

    const handleInstructionChange = useCallback((event: React.ChangeEvent<HTMLTextAreaElement>) => {
        setInstruction(event.target.value);
    }, []);

    const handleTargetUrlChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
        setTargetUrl(event.target.value);
    }, []);

    const handleWorkflowChange = useCallback((event: React.ChangeEvent<HTMLSelectElement>) => {
        const nextWorkflow = event.target.value as AutomationWorkflow;
        setWorkflow(nextWorkflow);

        if (nextWorkflow === 'hotfixRelease') {
            setTargetUrl(helicarrierTargetUrl);
            setInstruction(hotfixInstruction);
            setApprovalMode('manualFinalAction');
        } else {
            setInstruction(defaultInstruction);
        }
    }, []);

    const handleAllowFinalActionChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
        setApprovalMode(event.target.checked ? 'allowFinalAction' : 'manualFinalAction');
    }, []);

    const handleStart = useCallback(async () => {
        setError('');
        setIsSubmitting(true);

        try {
            const payload = await readJson<RunResponse>('/api/runs', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    targetUrl,
                    instruction,
                    maxSteps: 18,
                    workflow,
                    approvalMode,
                }),
            });
            setRun(payload.run);
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : 'Failed to start run.');
        } finally {
            setIsSubmitting(false);
        }
    }, [approvalMode, instruction, targetUrl, workflow]);

    const handleStop = useCallback(async () => {
        if (!run?.id) {
            return;
        }

        const payload = await readJson<RunResponse>(`/api/runs/${run.id}/stop`, {
            method: 'POST',
        });
        setRun(payload.run);
    }, [run?.id]);

    const handleContinue = useCallback(async () => {
        if (!run?.id) {
            return;
        }

        const payload = await readJson<RunResponse>(`/api/runs/${run.id}/resume`, {
            method: 'POST',
        });
        setRun(payload.run);
    }, [run?.id]);

    const openTarget = useCallback(() => {
        window.open(targetUrl, '_blank', 'noopener,noreferrer');
    }, [targetUrl]);

    useEffect(() => {
        void loadConfig().catch((caught) => {
            setError(caught instanceof Error ? caught.message : 'Failed to load config.');
        });
    }, [loadConfig]);

    useEffect(() => {
        if (!run?.id || completedStatuses.has(run.status)) {
            return undefined;
        }

        const interval = window.setInterval(() => {
            void refreshRun().catch((caught) => {
                setError(caught instanceof Error ? caught.message : 'Failed to refresh run.');
            });
        }, 1200);

        return () => window.clearInterval(interval);
    }, [refreshRun, run?.id, run?.status]);

    return (
        <main className="app-shell">
            <section className="control-panel">
                <header className="app-header">
                    <div className="brand-mark">
                        {workflow === 'hotfixRelease' ? <Rocket size={22} aria-hidden="true" /> : <Bot size={22} aria-hidden="true" />}
                    </div>
                    <div>
                        <h1>GDN Frontend Agent</h1>
                        <p>{selectedTarget?.label ?? 'Custom target'}</p>
                    </div>
                </header>

                <div className="field-grid">
                    <label className="field">
                        <span>Workflow</span>
                        <select value={workflow} onChange={handleWorkflowChange}>
                            {workflowOptionItems}
                        </select>
                    </label>

                    <label className="field">
                        <span>Target</span>
                        <select value={targetUrl} onChange={handleTargetChange}>
                            {targetOptions}
                        </select>
                    </label>

                    <label className="field field-wide">
                        <span>URL</span>
                        <input value={targetUrl} onChange={handleTargetUrlChange} />
                    </label>

                    <label className="field field-wide">
                        <span>Task</span>
                        <textarea value={instruction} onChange={handleInstructionChange} rows={8} />
                    </label>

                    {workflow === 'hotfixRelease' ? (
                        <label className="release-toggle">
                            <input checked={allowFinalAction} onChange={handleAllowFinalActionChange} type="checkbox" />
                            <span>Allow the agent to click the final release/build/deploy action</span>
                        </label>
                    ) : null}
                </div>

                {error ? <div className="error-strip">{error}</div> : null}

                <div className="action-row">
                    <button className="primary-button" disabled={isSubmitting || isRunning} onClick={handleStart} type="button">
                        <Play size={16} aria-hidden="true" />
                        <span>{isSubmitting ? 'Starting' : 'Start'}</span>
                    </button>
                    <button className="secondary-button" disabled={!isRunning} onClick={handleStop} type="button">
                        <Square size={16} aria-hidden="true" />
                        <span>Stop</span>
                    </button>
                    <button className="continue-button" disabled={!isWaiting} onClick={handleContinue} type="button">
                        <CheckCircle2 size={16} aria-hidden="true" />
                        <span>Continue</span>
                    </button>
                    <button className="icon-button" onClick={refreshRun} title="Refresh run" type="button">
                        <RefreshCw size={16} aria-hidden="true" />
                    </button>
                    <button className="icon-button" onClick={openTarget} title="Open target" type="button">
                        <ExternalLink size={16} aria-hidden="true" />
                    </button>
                </div>
            </section>

            <section className="run-panel">
                <div className="run-header">
                    <div>
                        <span className={statusClassName}>{run ? statusLabels[run.status] : 'Idle'}</span>
                        <h2>{run?.summary ?? 'Execution Log'}</h2>
                    </div>
                    <span className="run-id">{run?.id ? run.id.slice(0, 8) : 'No run'}</span>
                </div>
                <ol className="log-list">{logItems}</ol>
            </section>
        </main>
    );
});

export default App;
