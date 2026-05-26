import OpenAI from 'openai';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import { z } from 'zod';

import { agentActionSchema, type AgentAction, type PlannerInput } from './types.ts';

const plannerResponseSchema = z.object({
    action: agentActionSchema,
});

const systemPrompt = [
    'You are a browser automation planner for a hotel management web app.',
    'Return only JSON with a single property named "action".',
    'The "action" value must be a JSON object, never a string.',
    'Never return {"action":"askUser"} or any other string action.',
    'Pick exactly one next action from the schema.',
    'Use targetId values only from the current snapshot when clicking, filling, or selecting.',
    'Prefer labels, accessible text, placeholders, and visible controls over brittle guesses.',
    'Do not invent credentials, payment data, or hidden business data.',
    'If a login, captcha, two-factor step, or missing business input blocks progress, use askUser.',
    'Only submit or save when the user instruction clearly asks for it.',
    'For hotfixRelease workflow, treat release/build/deploy/publish/submit/confirm actions as high impact.',
    'For hotfixRelease workflow, ask for missing release branch, version, build number, target environment, or checklist evidence.',
    'For hotfixRelease workflow, do not switch to Production unless the user explicitly names Production.',
    'For hotfixRelease workflow with manualFinalAction approval, askUser before the final release/build/deploy/submit click.',
    'After each meaningful step, verify the result with assertText or continue toward the requested outcome.',
    'Valid example: {"action":{"type":"askUser","question":"What business data should I use?","reason":"Required data is missing."}}',
].join('\n');

const actionSchemaDescription = {
    wrapper: 'Return an object with exactly one property: action.',
    action: 'The action property must be one of these objects, not a string.',
    variants: [
        'navigate{type:"navigate",url,reason}',
        'click{type:"click",targetId,reason}',
        'fill{type:"fill",targetId,value,reason}',
        'select{type:"select",targetId,value,reason}',
        'press{type:"press",key,reason}',
        'assertText{type:"assertText",text,reason}',
        'wait{type:"wait",ms,reason}',
        'askUser{type:"askUser",question,reason}',
        'done{type:"done",success,summary,reason}',
    ],
};
const rawResponsePreviewLength = 1200;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const preview = (value: string): string =>
    value.length > rawResponsePreviewLength ? `${value.slice(0, rawResponsePreviewLength)}...` : value;

const parseJsonValue = (content: string, label: string): unknown => {
    try {
        return JSON.parse(content);
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown JSON parse error.';
        throw new Error(`${label} is not valid JSON: ${message}\nRaw response:\n${preview(content)}`);
    }
};

const parseJsonObject = (content: string, label: string): Record<string, unknown> => {
    const parsed = parseJsonValue(content, label);
    const unwrapped = typeof parsed === 'string' ? parseJsonValue(parsed, `${label} string payload`) : parsed;

    if (!isRecord(unwrapped)) {
        throw new Error(`${label} must be a JSON object.\nRaw response:\n${preview(content)}`);
    }

    return unwrapped;
};

const normalizeStringAction = (payload: Record<string, unknown>): Record<string, unknown> => {
    const action = payload.action;

    if (typeof action !== 'string') {
        return payload;
    }

    const trimmed = action.trim();

    if (!trimmed.startsWith('{')) {
        return payload;
    }

    const parsedAction = parseJsonValue(trimmed, 'DeepSeek action string');

    if (!isRecord(parsedAction)) {
        return payload;
    }

    if ('type' in parsedAction) {
        return {
            ...payload,
            action: parsedAction,
        };
    }

    if ('action' in parsedAction) {
        return normalizeStringAction(parsedAction);
    }

    return payload;
};

const formatPlannerValidationError = (content: string, error: z.ZodError): string =>
    [
        'DeepSeek returned an invalid planner action.',
        'Validation errors:',
        JSON.stringify(error.issues, null, 2),
        'Raw response:',
        preview(content),
    ].join('\n');

export const parsePlannerResponseContent = (content: string): AgentAction => {
    const payload = normalizeStringAction(parseJsonObject(content, 'DeepSeek response'));
    const parsed = plannerResponseSchema.safeParse(payload);

    if (!parsed.success) {
        throw new Error(formatPlannerValidationError(content, parsed.error));
    }

    return parsed.data.action;
};

export class DeepSeekPlanner {
    private readonly client: OpenAI;
    private readonly model: string;

    constructor() {
        const apiKey = process.env.DEEPSEEK_API_KEY;

        if (!apiKey) {
            throw new Error('Missing DEEPSEEK_API_KEY. Create .env from .env.example and set the key.');
        }

        this.client = new OpenAI({
            apiKey,
            baseURL: process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com',
        });
        this.model = process.env.DEEPSEEK_MODEL ?? 'deepseek-v4-flash';
    }

    async nextAction(input: PlannerInput): Promise<AgentAction> {
        const messages = this.createMessages(input);
        const content = await this.complete(messages);

        try {
            return parsePlannerResponseContent(content);
        } catch (firstError) {
            const repairContent = await this.complete([
                ...messages,
                { role: 'assistant', content },
                {
                    role: 'user',
                    content: [
                        'Your previous response did not match the required JSON shape.',
                        'Return corrected JSON only.',
                        'The top-level value must be {"action":{...}}.',
                        'The action value must be an object with a "type" property and all required fields.',
                        'Do not return action as a string.',
                    ].join(' '),
                },
            ]);

            try {
                return parsePlannerResponseContent(repairContent);
            } catch (secondError) {
                const firstMessage = firstError instanceof Error ? firstError.message : 'Unknown planner parse error.';
                const secondMessage = secondError instanceof Error ? secondError.message : 'Unknown planner repair error.';

                throw new Error(
                    [
                        'DeepSeek returned invalid planner output twice.',
                        'First response error:',
                        firstMessage,
                        'Repair response error:',
                        secondMessage,
                    ].join('\n\n'),
                );
            }
        }
    }

    private async complete(messages: ChatCompletionMessageParam[]): Promise<string> {
        const response = await this.client.chat.completions.create({
            model: this.model,
            temperature: 0.1,
            response_format: { type: 'json_object' },
            messages,
        });
        const content = response.choices[0]?.message.content;

        if (!content) {
            throw new Error('DeepSeek returned an empty response.');
        }

        return content;
    }

    private createMessages(input: PlannerInput): ChatCompletionMessageParam[] {
        return [
            { role: 'system', content: systemPrompt },
            {
                role: 'user',
                content: JSON.stringify({
                    schema: actionSchemaDescription,
                    task: input.instruction,
                    workflow: input.workflow,
                    approvalMode: input.approvalMode,
                    step: input.step,
                    maxSteps: input.maxSteps,
                    page: input.snapshot,
                    recentHistory: input.history.slice(-8),
                }),
            },
        ];
    }
}
