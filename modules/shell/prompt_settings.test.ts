/**
 * Settings → Prompt: user rules, older user versions, background prompts and factory
 * instructions. These tests render the real `renderPromptSection` on a fake DOM and click
 * the real buttons.
 */
import test from 'ava';
import { register } from 'node:module';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';

register('data:text/javascript,' + encodeURIComponent(`
export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));

const { renderPromptSection } = await import('./prompt_settings.js');
const { t: i18n, setLocale, setInstructionLanguage } = await import('../../core/i18n/index.js');
const { factoryPromptFingerprint } = await import('../prompts/index.js');
const { factoryWorkPromptText, workPromptFingerprint } = await import('../agents/index.js');

setLocale('en');
setInstructionLanguage('en');

const readSource = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const source = readSource('./prompt_settings.ts');

function extractWorkPromptKeys(src: string): string[] {
    const arrayMatch = /const WORK_PROMPTS(?:\s*:[^=]+)?\s*=\s*\[([\s\S]*?)\];/.exec(src);
    if (!arrayMatch) throw new Error('WORK_PROMPTS array not found in prompt_settings.ts');
    const keyRe = /key:\s*'([^']+)'/g;
    const keys: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = keyRe.exec(arrayMatch[1]))) keys.push(m[1]);
    return keys;
}

test('WORK_PROMPTS has the five live work prompts and no brief_prompt', t => {
    t.deepEqual(extractWorkPromptKeys(source), [
        'compression_prompt',
        'save_session_prompt',
        'archive_prompt',
        'summary_prompt',
        'subagent_frame_prompt',
    ]);
    t.false(extractWorkPromptKeys(source).includes('brief_prompt'));
    t.false(/DEFAULT_BRIEF_PROMPT/.test(source));
});

// ── Fake DOM ────────────────────────────────────────────────────────────────────────────
type Listener = (event?: unknown) => void;

interface FakeEl {
    tagName: string;
    className: string;
    textContent: string;
    value: string;
    checked: boolean;
    disabled: boolean;
    title: string;
    type: string;
    placeholder: string;
    dataset: Record<string, string>;
    style: { display: string; setProperty: (k: string, v: string) => void };
    children: FakeEl[];
    listeners: Record<string, Listener[]>;
    classList: {
        add: (...names: string[]) => void;
        remove: (...names: string[]) => void;
        toggle: (name: string, force?: boolean) => boolean;
        contains: (name: string) => boolean;
    };
    addClass: (...names: string[]) => FakeEl;
    createDiv: (opts?: { cls?: string; text?: string } | string) => FakeEl;
    createEl: (tag: string, opts?: { cls?: string; text?: string; type?: string; placeholder?: string; value?: string }) => FakeEl;
    createSpan: (opts?: { cls?: string; text?: string }) => FakeEl;
    appendText: (text: string) => void;
    setAttribute: () => void;
    empty: () => void;
    remove: () => void;
    addEventListener: (event: string, cb: Listener) => void;
    dispatchEvent: (event: { type: string; stopPropagation?: () => void }) => void;
    focus: () => void;
    select: () => void;
    blur: () => void;
}

function makeFakeEl(tagName = 'DIV'): FakeEl {
    const classes = new Set<string>();
    const sync = (el: FakeEl) => { el.className = [...classes].join(' '); };
    const el: FakeEl = {
        tagName: tagName.toUpperCase(),
        className: '',
        textContent: '',
        value: '',
        checked: false,
        disabled: false,
        title: '',
        type: '',
        placeholder: '',
        dataset: {},
        style: { display: '', setProperty() { /* noop */ } },
        children: [],
        listeners: {},
        classList: {
            add(...names) { for (const n of names) if (n) for (const p of n.split(/\s+/)) if (p) classes.add(p); sync(el); },
            remove(...names) { for (const n of names) if (n) for (const p of n.split(/\s+/)) if (p) classes.delete(p); sync(el); },
            toggle(name, force) {
                const next = force !== undefined ? force : !classes.has(name);
                if (next) classes.add(name); else classes.delete(name);
                sync(el);
                return next;
            },
            contains(name) { return classes.has(name); },
        },
        addClass(...names) { el.classList.add(...names); return el; },
        createDiv(opts) {
            const child = makeFakeEl('DIV');
            if (typeof opts === 'string') child.addClass(opts);
            else if (opts) {
                if (opts.cls) child.addClass(opts.cls);
                if (opts.text !== undefined) child.textContent = opts.text;
            }
            el.children.push(child);
            return child;
        },
        createEl(tag, opts) {
            const child = makeFakeEl(tag);
            if (opts?.cls) child.addClass(opts.cls);
            if (opts?.text !== undefined) child.textContent = opts.text;
            if (opts?.type !== undefined) child.type = opts.type;
            if (opts?.value !== undefined) child.value = opts.value;
            if (opts?.placeholder !== undefined) child.placeholder = opts.placeholder;
            el.children.push(child);
            return child;
        },
        createSpan(opts) { return el.createEl('span', opts); },
        appendText(text) { el.textContent += text; },
        setAttribute() { /* noop */ },
        empty() { el.children = []; },
        remove() { /* noop */ },
        addEventListener(event, cb) { (el.listeners[event] ||= []).push(cb); },
        dispatchEvent(event) {
            const evt = { target: el, stopPropagation() { /* noop */ }, ...event };
            for (const cb of el.listeners[event.type] || []) cb(evt);
        },
        focus() { /* noop */ },
        select() { /* noop */ },
        blur() { /* noop */ },
    };
    return el;
}

function findAll(root: FakeEl, pred: (el: FakeEl) => boolean): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (node: FakeEl) => {
        if (pred(node)) out.push(node);
        for (const c of node.children) walk(c);
    };
    walk(root);
    return out;
}

function textOf(el: FakeEl): string {
    let out = el.textContent;
    for (const c of el.children) out += textOf(c);
    return out.replace(/<svg[\s\S]*?<\/svg>/g, '');
}

function buttons(root: FakeEl, label: string): FakeEl[] {
    return findAll(root, el => el.tagName === 'BUTTON' && textOf(el).trim() === label);
}

/** Delete, read the text that will disappear, confirm. */
async function deleteWithConfirm(card: FakeEl, expectedText: string): Promise<void> {
    click(buttons(card, i18n('settings.prompt_legacy_delete'))[0]);
    const confirm = findAll(card, el => el.classList.contains('cs-prompt-legacy-confirm'))[0];
    if (!confirm || !textOf(confirm).includes(expectedText)) throw new Error('No confirmation with the text to delete');
    click(buttons(confirm, i18n('settings.prompt_legacy_delete'))[0]);
    await flushAsync();
}

/** The card a user would point at: the text is a label or the value of its edit field. */
function cardContaining(root: FakeEl, cls: string, needle: string): FakeEl | undefined {
    return findAll(root, el => el.classList.contains(cls) && (textOf(el).includes(needle)
        || findAll(el, node => node.tagName === 'TEXTAREA' && String(node.value).includes(needle)).length > 0))[0];
}

async function flushAsync() {
    for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0));
}

function click(el: FakeEl) {
    el.dispatchEvent({ type: 'click' });
}

function changeValue(el: FakeEl, value: string) {
    el.value = value;
    el.dispatchEvent({ type: 'change' });
}

function renderWith(promptDefaults?: Record<string, unknown>, pkmExtra: Record<string, unknown> = {}) {
    const container = makeFakeEl();
    const saves: number[] = [];
    const pkm: { promptDefaults?: Record<string, unknown>; disabledPromptSections?: string[] } = { ...pkmExtra };
    if (promptDefaults) pkm.promptDefaults = promptDefaults;
    renderPromptSection(container as unknown as HTMLElement, {
        pkm,
        save: async () => { saves.push(1); },
    });
    return { container, pkm, saves };
}

test.serial('user rules textarea saves promptDefaults.user_rules', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));
    const { container, pkm, saves } = renderWith({});
    const area = findAll(container, el => el.tagName === 'TEXTAREA' && el.placeholder === i18n('settings.prompt_user_rules_placeholder'))[0];
    t.truthy(area, 'user rules field must be rendered');
    changeValue(area, '  MY_GLOBAL_RULE  ');
    await flushAsync();
    t.is(pkm.promptDefaults?.user_rules, 'MY_GLOBAL_RULE');
    t.is(saves.length, 1);
});

test.serial('legacy entry is visible; "Keep mine" hides the question until the factory text changes', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));
    const bag: Record<string, unknown> = { environment: 'OLD_ENVIRONMENT_TEXT' };
    const { container, pkm } = renderWith(bag);

    const card = cardContaining(container, 'cs-prompt-legacy-card', 'OLD_ENVIRONMENT_TEXT');
    t.truthy(card, 'legacy card with old text must be visible');
    t.true(textOf(container).includes(i18n('settings.prompt_legacy_title')));
    t.is(buttons(card!, i18n('settings.prompt_legacy_keep')).length, 1);
    t.is(buttons(card!, i18n('settings.prompt_legacy_switch')).length, 1);

    click(buttons(card!, i18n('settings.prompt_legacy_keep'))[0]);
    await flushAsync();
    t.is(pkm.promptDefaults?.factoryPromptFingerprints && (pkm.promptDefaults.factoryPromptFingerprints as Record<string, string>).environment,
        factoryPromptFingerprint('environment'));
    const legacyCardsAfter = findAll(container, el => el.classList.contains('cs-prompt-legacy-card'));
    t.is(legacyCardsAfter.reduce((sum, c) => sum + buttons(c, i18n('settings.prompt_legacy_keep')).length, 0), 0,
        'question buttons hide after Keep mine');

    // Simulate the factory text changing later: the stored fingerprint no longer matches.
    (pkm.promptDefaults!.factoryPromptFingerprints as Record<string, string>).environment = 'older-fingerprint';
    const again = makeFakeEl();
    renderPromptSection(again as unknown as HTMLElement, { pkm: pkm as { promptDefaults?: Record<string, unknown> }, save: async () => {} });
    t.is(findAll(again, el => el.classList.contains('cs-prompt-legacy-card'))
        .reduce((sum, c) => sum + buttons(c, i18n('settings.prompt_legacy_keep')).length, 0), 1,
        'question returns when the factory changes');
});

test.serial('"Switch to factory" confirms, allows copying and deletes only that one legacy key', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));
    const copied: string[] = [];
    const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { clipboard: { writeText: async (text: string) => { copied.push(text); } } },
    });
    t.teardown(() => {
        if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
        else delete (globalThis as unknown as Record<string, unknown>).navigator;
    });

    const bag: Record<string, unknown> = {
        environment: 'OLD_ENV',
        rules: 'OLD_RULES',
        decisionTreeOverrides: {
            mem_save: 'OLD_SAVED_RULE',
            retired_rule_abc: 'DEAD_TEXT',
            mem_proactive: false,
            deleg_core: false,
        },
    };
    const { container, pkm } = renderWith(bag, { extendedPromptRules: true });
    const envCard = cardContaining(container, 'cs-prompt-legacy-card', 'OLD_ENV')!;

    click(buttons(envCard, i18n('settings.prompt_legacy_switch'))[0]);
    const confirmEl = findAll(envCard, el => el.classList.contains('cs-prompt-legacy-confirm'))[0];
    t.true(textOf(confirmEl).includes(i18n('settings.prompt_legacy_confirm_title')));
    t.true(textOf(confirmEl).includes('OLD_ENV'));

    click(buttons(confirmEl, i18n('settings.prompt_legacy_copy'))[0]);
    await flushAsync();
    t.deepEqual(copied, ['OLD_ENV']);

    click(buttons(confirmEl, i18n('settings.prompt_legacy_confirm_switch'))[0]);
    await flushAsync();

    t.false('environment' in pkm.promptDefaults!);
    t.is(pkm.promptDefaults?.rules, 'OLD_RULES', 'other legacy section must stay');
    t.deepEqual(pkm.promptDefaults?.decisionTreeOverrides, {
        mem_save: 'OLD_SAVED_RULE',
        retired_rule_abc: 'DEAD_TEXT',
        mem_proactive: false,
        deleg_core: false,
    });

    // Retired rule is shown as inactive with only Delete; obsolete false gets one sentence.
    const deadCard = cardContaining(container, 'cs-prompt-legacy-card', 'DEAD_TEXT')!;
    t.truthy(deadCard);
    t.true(textOf(deadCard).includes(i18n('settings.prompt_legacy_inactive')));
    t.is(buttons(deadCard, i18n('settings.prompt_legacy_delete')).length, 1);
    t.is(buttons(deadCard, i18n('settings.prompt_legacy_keep')).length, 0);
    t.true(textOf(container).includes(i18n('settings.prompt_legacy_obsolete_disabled')));
    const activeLegacyCards = findAll(container, el => el.classList.contains('cs-prompt-legacy-card')
        && !el.classList.contains('cs-prompt-legacy-card--retired'));
    t.is(activeLegacyCards.reduce((sum, c) => sum + buttons(c, i18n('settings.prompt_legacy_keep')).length, 0), 2,
        'only active legacy entries ask for a decision');

    await deleteWithConfirm(deadCard, 'DEAD_TEXT');
    const dt = pkm.promptDefaults?.decisionTreeOverrides as Record<string, unknown>;
    t.false('retired_rule_abc' in dt);
    t.is(dt.mem_save, 'OLD_SAVED_RULE');
    t.false('retired_rule_abc' in pkm.promptDefaults!);
});

test.serial('without legacy versions the legacy part of the screen does not exist', t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));
    const { container } = renderWith({ user_rules: 'ONLY_NEW_RULE' });
    t.false(textOf(container).includes(i18n('settings.prompt_legacy_title')));
    t.is(findAll(container, el => el.classList.contains('cs-prompt-legacy-card')).length, 0);
});

test.serial('inactive legacy texts (extendedPromptRules off or no team) show why without Keep mine', t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));
    const bag: Record<string, unknown> = {
        delegate_guide: 'OLD_DELEGATE_TEXT',
        decisionTreeOverrides: { mem_save: 'OLD_EXTENDED_RULE' },
    };
    const off = renderWith(bag, { extendedPromptRules: false });
    const extCard = cardContaining(off.container, 'cs-prompt-legacy-card', 'OLD_EXTENDED_RULE')!;
    t.truthy(extCard);
    t.true(textOf(extCard).includes(i18n('settings.prompt_legacy_inactive')));
    t.true(textOf(extCard).includes(i18n('settings.prompt_legacy_inactive_extended_desc')));
    t.is(buttons(extCard, i18n('settings.prompt_legacy_keep')).length, 0);
    t.is(findAll(extCard, el => el.tagName === 'TEXTAREA').length, 0);

    const teamCard = cardContaining(off.container, 'cs-prompt-legacy-card', 'OLD_DELEGATE_TEXT')!;
    t.truthy(teamCard);
    t.true(textOf(teamCard).includes(i18n('settings.prompt_legacy_inactive')));
    t.true(textOf(teamCard).includes(i18n('settings.prompt_legacy_inactive_no_team_global_desc')));
    t.is(buttons(teamCard, i18n('settings.prompt_legacy_keep')).length, 0);
    t.is(findAll(teamCard, el => el.tagName === 'TEXTAREA').length, 0);

    // When extendedPromptRules is on and an agent has a team, both are active.
    const containerOn = makeFakeEl();
    renderPromptSection(containerOn as unknown as HTMLElement, {
        pkm: { promptDefaults: bag, extendedPromptRules: true },
        plugin: { agentManager: { getAllAgents: () => [{ getActiveDelegates: () => [{ name: 'Helper', role: 'researcher' }] }] } },
        save: async () => {},
    } as never);
    const extOn = cardContaining(containerOn, 'cs-prompt-legacy-card', 'OLD_EXTENDED_RULE')!;
    t.is(buttons(extOn, i18n('settings.prompt_legacy_keep')).length, 1);
    const teamOn = cardContaining(containerOn, 'cs-prompt-legacy-card', 'OLD_DELEGATE_TEXT')!;
    t.is(buttons(teamOn, i18n('settings.prompt_legacy_keep')).length, 1);
});

test.serial('legacy text disabled by the user is shown as disabled; Enable removes only its old key', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));
    const bag: Record<string, unknown> = {
        rules: 'OLD_RULES',
        environment: 'OLD_ENV',
        decisionTreeOverrides: { deleg_core: 'OLD_TREE' },
    };
    const { container, pkm, saves } = renderWith(bag, {
        disabledPromptSections: ['rules', 'decision_tree', 'personality'],
    });

    const rulesCard = cardContaining(container, 'cs-prompt-legacy-card', 'OLD_RULES')!;
    t.true(textOf(rulesCard).includes(i18n('settings.prompt_legacy_disabled_by_you')));
    t.is(buttons(rulesCard, i18n('settings.prompt_legacy_enable')).length, 1);
    t.is(buttons(rulesCard, i18n('settings.prompt_legacy_delete')).length, 1);
    t.is(buttons(rulesCard, i18n('settings.prompt_legacy_switch')).length, 0);
    t.is(buttons(rulesCard, i18n('settings.prompt_legacy_keep')).length, 0);
    t.is(findAll(rulesCard, el => el.tagName === 'TEXTAREA').length, 0);

    const treeCard = cardContaining(container, 'cs-prompt-legacy-card', 'OLD_TREE')!;
    t.true(textOf(treeCard).includes(i18n('settings.prompt_legacy_disabled_by_you')));
    const envCard = cardContaining(container, 'cs-prompt-legacy-card', 'OLD_ENV')!;
    t.false(textOf(envCard).includes(i18n('settings.prompt_legacy_disabled_by_you')));
    t.is(buttons(envCard, i18n('settings.prompt_legacy_switch')).length, 1);

    click(buttons(rulesCard, i18n('settings.prompt_legacy_enable'))[0]);
    await flushAsync();
    t.deepEqual(pkm.disabledPromptSections, ['decision_tree', 'personality']);
    t.is(saves.length, 1);
    const rulesAgain = cardContaining(container, 'cs-prompt-legacy-card', 'OLD_RULES')!;
    t.false(textOf(rulesAgain).includes(i18n('settings.prompt_legacy_disabled_by_you')));
    t.is(buttons(rulesAgain, i18n('settings.prompt_legacy_switch')).length, 1);

    const treeAgain = cardContaining(container, 'cs-prompt-legacy-card', 'OLD_TREE')!;
    click(buttons(treeAgain, i18n('settings.prompt_legacy_enable'))[0]);
    await flushAsync();
    t.deepEqual(pkm.disabledPromptSections, ['personality']);
    const treeActive = cardContaining(container, 'cs-prompt-legacy-card', 'OLD_TREE')!;
    t.false(textOf(treeActive).includes(i18n('settings.prompt_legacy_disabled_by_you')));
});

test.serial('deleting a legacy text disabled by the user removes only that text', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));
    const bag: Record<string, unknown> = {
        rules: 'OLD_RULES',
        environment: 'OLD_ENV',
    };
    const { container, pkm } = renderWith(bag, {
        disabledPromptSections: ['rules', 'personality'],
    });
    const rulesCard = cardContaining(container, 'cs-prompt-legacy-card', 'OLD_RULES')!;
    click(buttons(rulesCard, i18n('settings.prompt_legacy_delete'))[0]);
    await flushAsync();
    t.is(pkm.promptDefaults?.rules, 'OLD_RULES', 'one click deletes nothing');
    await deleteWithConfirm(rulesCard, 'OLD_RULES');
    t.false('rules' in pkm.promptDefaults!);
    t.is(pkm.promptDefaults?.environment, 'OLD_ENV');
    t.deepEqual(pkm.disabledPromptSections, ['rules', 'personality']);
});

test.serial('background prompt shows a factory change notice with Keep mine / Insert factory', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));
    const bag: Record<string, unknown> = { compression_prompt: 'MY_OWN_TEXT' };
    const { container, pkm } = renderWith(bag);

    const card = findAll(container, el => el.classList.contains('cs-prompt-work'))
        .find(el => textOf(el).includes(i18n('settings.prompt_item.compression_prompt.label')))!;
    t.truthy(card);
    const change = findAll(card, el => el.classList.contains('cs-prompt-work-change'))[0];
    t.false(change.classList.contains('cs-prompt-hidden'));
    t.true(textOf(change).includes(i18n('settings.prompt_factory_changed')));
    t.true(textOf(change).includes(factoryWorkPromptText('compression_prompt')));

    click(buttons(change, i18n('settings.prompt_legacy_keep'))[0]);
    await flushAsync();
    const fps = pkm.promptDefaults?.factoryPromptFingerprints as Record<string, string>;
    t.is(fps.compression_prompt, workPromptFingerprint('compression_prompt'));
    t.true(change.classList.contains('cs-prompt-hidden'));

    // A new own text takes the current factory fingerprint too.
    const other = renderWith({ archive_prompt: 'NEW_OWN_ARCHIVE' });
    const archiveCard = findAll(other.container, el => el.classList.contains('cs-prompt-work'))
        .find(el => textOf(el).includes(i18n('settings.prompt_item.archive_prompt.label')))!;
    t.false(findAll(archiveCard, el => el.classList.contains('cs-prompt-work-change'))[0].classList.contains('cs-prompt-hidden'),
        'old override without fingerprint is flagged as changed');
});

test.serial('"Insert factory" writes the raw instruction-language text and stamps the fingerprint', async t => {
    setLocale('en');
    setInstructionLanguage('en');
    t.teardown(() => { setLocale('en'); setInstructionLanguage('en'); });
    const { container, pkm } = renderWith({});

    const saveCard = findAll(container, el => el.classList.contains('cs-prompt-work'))
        .find(el => textOf(el).includes(i18n('settings.prompt_item.save_session_prompt.label')))!;
    t.truthy(saveCard);
    click(findAll(saveCard, el => el.classList.contains('cs-prompt-work-insert'))[0]);
    await flushAsync();

    const stored = pkm.promptDefaults?.save_session_prompt;
    t.is(typeof stored, 'string');
    t.true((stored as string).includes('{{sec_current}}'));
    t.false((stored as string).includes('## Current'));
    const fps = pkm.promptDefaults?.factoryPromptFingerprints as Record<string, string>;
    t.is(fps.save_session_prompt, workPromptFingerprint('save_session_prompt'));
});

test.serial('factory instructions are read-only and collapsed until their button is clicked', t => {
    setLocale('en');
    setInstructionLanguage('en');
    t.teardown(() => { setLocale('en'); setInstructionLanguage('en'); });
    const { container } = renderWith({});
    const factoryCards = findAll(container, el => el.classList.contains('cs-prompt-factory-card'));
    t.true(factoryCards.length >= 6);
    for (const card of factoryCards) {
        t.is(findAll(card, el => el.tagName === 'TEXTAREA').length, 0, 'factory instructions are read-only');
        const body = findAll(card, el => el.classList.contains('cs-prompt-factory-body'))[0];
        t.true(body.classList.contains('cs-prompt-hidden'), 'factory instruction starts collapsed');
    }
    const coreCard = factoryCards.find(card => textOf(card).includes(i18n('prompt.label.core')))!;
    const body = findAll(coreCard, el => el.classList.contains('cs-prompt-factory-body'))[0];
    click(findAll(coreCard, el => el.classList.contains('cs-prompt-factory-toggle'))[0]);
    t.false(body.classList.contains('cs-prompt-hidden'));
    t.true(textOf(body).includes('How you work'));
});
