/**
 * POP-CORE-03: _buildEnvironment dopasowuje opisy z vault_map.md po zdjęciu końcowych
 * ukośników (np. dla folderów z kropką zapisanych przez UI jako `Projekt.Alfa/`).
 */
import test from 'ava';
import { PromptBuilder } from './PromptBuilder.js';
import { setLocale } from '../../core/i18n/index.js';

test('POP-CORE-03: _buildEnvironment dopasowuje vaultMapDescriptions mimo końcowego "/" w focusFolders', t => {
    setLocale('en');
    const builder = new PromptBuilder();
    const out = builder._buildEnvironment(
        {
            name: 'Tester',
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
    );

    t.true(out.includes('- 📝 **Projekt.Alfa/** [read + write] - Opis projektu Alfa'), out);
    t.true(out.includes('- 👁️ **1. Projekty** [read only] - Lista projektow'), out);
});
