/**
 * POP-CORE-03: _buildWorkspace dopasowuje opisy z vault_map.md po zdjęciu końcowych
 * ukośników (np. dla folderów z kropką zapisanych przez UI jako `Projekt.Alfa/`).
 */
import test from 'ava';
import { PromptBuilder } from './PromptBuilder.js';
import { setLocale } from '../../core/i18n/index.js';

test('POP-CORE-03: obszar roboczy dopasowuje vaultMapDescriptions mimo końcowego "/" w focusFolders', t => {
    setLocale('en');
    const builder = new PromptBuilder();
    const out = builder.build(
        {
            name: 'Tester',
            promptOverrides: { environment: 'OWN_ENVIRONMENT' },
            permissions: { guidance_mode: false },
            focusFolders: [
                { path: 'Projekt.Alfa/', access: 'readwrite' },
                { path: '1. Projekty', access: 'read' },
            ],
        },
        {
            vaultMapDescriptions: {
                'Projekt.Alfa': 'Opis projektu Alfa',
                '1. Projekty': 'Lista projektow',
            },
        },
    ).getPrompt();

    t.true(out.includes('OWN_ENVIRONMENT'));

    t.true(out.includes('- 📝 **Projekt.Alfa/** [read + write] - Opis projektu Alfa'), out);
    t.true(out.includes('- 👁️ **1. Projekty** [read only] - Lista projektow'), out);
});

test('empty strict whitelist tells the model it has no access to the vault', t => {
    const builder = new PromptBuilder();
    const strict = builder.build({ name: 'Tester', permissions: { guidance_mode: false } }).getPrompt();
    t.true(strict.includes('You have no access to vault folders.'));
    const guidance = builder.build({ name: 'Tester', permissions: { guidance_mode: true } }).getPrompt();
    t.true(guidance.includes('You have access to the entire vault'));
});
