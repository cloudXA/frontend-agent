import path from 'node:path';

import { chromium, type BrowserContext, type Page } from '@playwright/test';

import type { AgentAction, PageSnapshot, SnapshotElement } from './types.ts';

const agentIdAttribute = 'data-gfa-agent-id';
const interactiveSelector = [
    'input:not([type="hidden"])',
    'textarea',
    'select',
    'button',
    'a[href]',
    '[role="button"]',
    '[role="link"]',
    '[role="menuitem"]',
    '[role="checkbox"]',
    '[contenteditable="true"]',
    '[aria-label]',
    '[data-testid]',
    '[data-test-id]',
].join(',');

const maskWhitespace = (value: string): string => value.replace(/\s+/g, ' ').trim();
// Keep browser-side Playwright evaluation as strings so esbuild keepNames helpers cannot leak into the page.
const visibleTextScript = "(document.body?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 5000)";

const createSnapshotElementsScript = (attrName: string, selector: string): string => `
(() => {
    const attrName = ${JSON.stringify(attrName)};
    const selector = ${JSON.stringify(selector)};
    const isVisible = (element) => {
        const rect = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);

        return (
            rect.width > 0 &&
            rect.height > 0 &&
            style.visibility !== 'hidden' &&
            style.display !== 'none' &&
            Number(style.opacity) !== 0
        );
    };

    const textOf = (element) => (element.textContent || '').replace(/\\s+/g, ' ').trim();

    const labelledByText = (element) => {
        const labelledBy = element.getAttribute('aria-labelledby');

        if (!labelledBy) {
            return '';
        }

        return labelledBy
            .split(/\\s+/)
            .map((id) => document.getElementById(id)?.textContent || '')
            .join(' ')
            .replace(/\\s+/g, ' ')
            .trim();
    };

    const labelsText = (element) => {
        if (!('labels' in element)) {
            return '';
        }

        return Array.from(element.labels || [])
            .map((label) => label.textContent || '')
            .join(' ')
            .replace(/\\s+/g, ' ')
            .trim();
    };

    const readableLabel = (element) =>
        [
            element.getAttribute('aria-label') || '',
            labelledByText(element),
            labelsText(element),
            element.getAttribute('placeholder') || '',
            element.getAttribute('name') || '',
            element.getAttribute('title') || '',
            textOf(element),
        ].find((value) => value.trim().length > 0) || '';

    document.querySelectorAll('[' + attrName + ']').forEach((element) => element.removeAttribute(attrName));

    return Array.from(document.querySelectorAll(selector))
        .filter(isVisible)
        .slice(0, 90)
        .map((element, index) => {
            const input = element;
            const id = 'gfa-' + index;

            element.setAttribute(attrName, id);

            return {
                id,
                tag: element.tagName.toLowerCase(),
                role: element.getAttribute('role') || '',
                label: readableLabel(element).slice(0, 180),
                text: textOf(element).slice(0, 180),
                placeholder: element.getAttribute('placeholder') || '',
                type: input.type || '',
                disabled: Boolean(input.disabled),
                checked: typeof input.checked === 'boolean' ? input.checked : null,
            };
        });
})()
`;

const createTargetDescriptionScript = (attrName: string, targetId: string): string => `
(() => {
    const attrName = ${JSON.stringify(attrName)};
    const targetId = ${JSON.stringify(maskWhitespace(targetId))};
    const element = Array.from(document.querySelectorAll('[' + attrName + ']')).find(
        (candidate) => candidate.getAttribute(attrName) === targetId
    );

    if (!element) {
        return '';
    }

    const labelledBy = element.getAttribute('aria-labelledby');
    const labelledByText = labelledBy
        ? labelledBy
              .split(/\\s+/)
              .map((id) => document.getElementById(id)?.textContent || '')
              .join(' ')
        : '';

    return [
        element.tagName.toLowerCase(),
        element.getAttribute('role') || '',
        element.getAttribute('aria-label') || '',
        labelledByText,
        element.getAttribute('title') || '',
        element.textContent || '',
    ]
        .join(' ')
        .replace(/\\s+/g, ' ')
        .trim();
})()
`;

export class BrowserSession {
    private context: BrowserContext | null = null;
    private page: Page | null = null;

    async open(url: string): Promise<void> {
        const chromeUserDataDir = process.env.CHROME_USER_DATA_DIR;
        const headless = process.env.PLAYWRIGHT_HEADLESS === 'true';

        if (chromeUserDataDir) {
            this.context = await chromium.launchPersistentContext(chromeUserDataDir, {
                channel: 'chrome',
                headless,
                viewport: { width: 1440, height: 960 },
                ignoreHTTPSErrors: true,
                args: ['--disable-existing-browser-detection'],
            });
        } else {
            const profileDir = path.resolve(process.cwd(), process.env.AGENT_BROWSER_PROFILE ?? '.agent-browser-profile');
            this.context = await chromium.launchPersistentContext(profileDir, {
                headless,
                viewport: { width: 1440, height: 960 },
                ignoreHTTPSErrors: true,
            });
        }

        this.page = this.context.pages()[0] ?? (await this.context.newPage());
        await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    }

    async close(): Promise<void> {
        await this.context?.close();
        this.context = null;
        this.page = null;
    }

    async snapshot(): Promise<PageSnapshot> {
        const page = this.getPage();
        const elements = await page.evaluate<SnapshotElement[]>(
            createSnapshotElementsScript(agentIdAttribute, interactiveSelector),
        );
        const visibleText = await page.evaluate<string>(visibleTextScript);

        return {
            url: page.url(),
            title: await page.title(),
            visibleText,
            elements,
        };
    }

    async execute(action: AgentAction): Promise<string> {
        const page = this.getPage();

        switch (action.type) {
            case 'navigate':
                await page.goto(action.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
                return `Navigated to ${action.url}`;
            case 'click':
                await this.target(action.targetId).click({ timeout: 10000 });
                return `Clicked ${action.targetId}`;
            case 'fill':
                await this.target(action.targetId).fill(action.value, { timeout: 10000 });
                return `Filled ${action.targetId}`;
            case 'select':
                await this.select(action.targetId, action.value);
                return `Selected ${action.value} on ${action.targetId}`;
            case 'press':
                await page.keyboard.press(action.key);
                return `Pressed ${action.key}`;
            case 'assertText':
                await page.getByText(action.text, { exact: false }).first().waitFor({ state: 'visible', timeout: 10000 });
                return `Asserted visible text: ${action.text}`;
            case 'wait':
                await page.waitForTimeout(action.ms);
                return `Waited ${action.ms}ms`;
            case 'askUser':
                return `Manual action requested: ${action.question}`;
            case 'done':
                return action.summary;
        }
    }

    async waitForManualStep(ms: number): Promise<void> {
        await this.getPage().waitForTimeout(ms);
    }

    async describeTarget(targetId: string): Promise<string> {
        return this.getPage().evaluate<string>(createTargetDescriptionScript(agentIdAttribute, targetId));
    }

    private getPage(): Page {
        if (!this.page) {
            throw new Error('Browser page is not open.');
        }

        return this.page;
    }

    private target(targetId: string) {
        return this.getPage().locator(`[${agentIdAttribute}="${maskWhitespace(targetId)}"]`).first();
    }

    private async select(targetId: string, value: string): Promise<void> {
        const locator = this.target(targetId);

        try {
            await locator.selectOption({ label: value }, { timeout: 10000 });
        } catch {
            await locator.selectOption(value, { timeout: 10000 });
        }
    }
}
