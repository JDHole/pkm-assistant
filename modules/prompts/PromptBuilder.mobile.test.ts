import test from 'ava';
import { setInstructionLanguage, setLocale, tm } from '../../core/i18n/index.js';
import { PromptBuilder } from './PromptBuilder.js';

const agent = { name: 'Ada' };
const base = {};

test.serial('mobile environment follows runtime capabilities and can be overridden or disabled', t => {
    setLocale('pl');
    setInstructionLanguage('interface');
    t.teardown(() => { setLocale('en'); setInstructionLanguage('en'); });
    const mobileEnvironment = { device: 'phone' as const, semanticUnavailable: true, screenshotUnavailable: true };
    const builder = new PromptBuilder().build(agent, { ...base, mobileEnvironment });
    const section = builder.getSections().find(item => item.key === 'mobile_environment');
    t.true(section?.content.includes(tm('prompt.mobile.semantic')));
    t.true(section?.content.includes(tm('prompt.mobile.screenshot')));
    builder.applyDisabledSections(['mobile_environment']);
    t.is(builder.getSections().find(item => item.key === 'mobile_environment')?.enabled, false);
    const overridden = new PromptBuilder().build({ ...agent, promptOverrides: { mobile_environment: 'Własny opis.' } }, { ...base, mobileEnvironment });
    t.true(overridden.getPrompt().includes('Własny opis.'));
    t.true(overridden.getSections().find(item => item.key === 'user_rules')?.content.includes('Własny opis.'));
});

test.serial('desktop prompt is unchanged and tablet reports only unavailable capabilities', t => {
    setLocale('en');
    const original = new PromptBuilder().build(agent, base).getPrompt();
    const desktop = new PromptBuilder().build(agent, { ...base, mobileEnvironment: undefined }).getPrompt();
    t.is(desktop, original);
    const tablet = new PromptBuilder().build(agent, { ...base, mobileEnvironment: { device: 'tablet', semanticUnavailable: false, screenshotUnavailable: false } });
    const content = tablet.getSections().find(item => item.key === 'mobile_environment')?.content ?? '';
    t.true(content.includes(tm('prompt.mobile.tablet')));
    t.false(content.includes(tm('prompt.mobile.semantic')));
    t.false(content.includes(tm('prompt.mobile.screenshot')));
});
