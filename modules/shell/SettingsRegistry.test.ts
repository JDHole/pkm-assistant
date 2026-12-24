import test from 'ava';
import { registerSettings as registerCoreSettings } from '../../core/index.js';
import { SettingsRegistryClass } from './SettingsRegistry.js';

test('SettingsRegistry sorts sections by order', t => {
    const registry = new SettingsRegistryClass();
    registry.register({ id: 'memory', label: 'Memory', order: 30, render() {} });
    registry.register({ id: 'models', label: 'Models', order: 20, render() {} });

    t.deepEqual(registry.getSections().map(s => s.id), ['models', 'memory']);
});

test('SettingsRegistry stores sub-fields per owner section', t => {
    const registry = new SettingsRegistryClass();
    registry.register({ id: 'agents', render() {} });
    registry.registerSubFields('agents', [
        { id: 'skills', order: 20, render() {} },
        { id: 'sub-agents', order: 10, render() {} },
    ]);

    t.deepEqual(registry.getSubFields('agents').map(f => f.id), ['sub-agents', 'skills']);
});

test('Połączenie z AI jest pierwszą sekcją, a karta konta staje nad kluczami', t => {
    const registry = new SettingsRegistryClass();
    registry.register({ id: 'models', order: 20, render() {} });
    registerCoreSettings(registry as unknown as Parameters<typeof registerCoreSettings>[0]);
    registry.registerSubFields('api-keys', { id: 'chatgpt-account', order: 10, render() {} });
    t.is(registry.getSections()[0].id, 'api-keys');
    t.deepEqual(registry.getSubFields('api-keys').map(field => field.id), ['chatgpt-account', 'api-keys-list']);
});
