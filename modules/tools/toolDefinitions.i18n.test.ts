import test from 'ava';
import { getLocale, setInstructionLanguage, setLocale } from '../../core/i18n/index.js';
import {
    createReadTool,
    createWriteTool,
    createSearchTool,
    createGenerateImageTool,
    createAddTextToImageTool,
    createWebReadTool,
    createSubagentChangesTool,
    createKomunikatorTools,
    createDelegateTool,
    createSubAgentTool,
    createArtifactUpdateTool,
    createObsidianAppTool,
} from './index.js';

const savedLocale = getLocale();
test.afterEach.always(() => {
    setLocale(savedLocale);
    setInstructionLanguage('en');
});

test.serial('definicje narzędzi używają tm(): angielskie przy polskim UI, polskie przy trybie interface bez przeładowania', t => {
    setLocale('pl');
    setInstructionLanguage('en');

    const read = createReadTool();
    const write = createWriteTool();
    const search = createSearchTool();
    const gen = createGenerateImageTool();
    const appTool = createObsidianAppTool({} as never);

    t.true(read.description.startsWith('Read one file.'));
    t.true(write.description.startsWith('Create or edit a note of the user:'));
    t.true(search.description.startsWith('Search file contents.'));
    t.is(read.inputSchema.properties.path.description, 'Vault-relative path, or memory filename.');
    t.false(gen.description.includes('{{platforms}}'));
    t.true(gen.description.startsWith('Generate an image with the provider set in plugin settings.'));
    t.is(appTool.description, 'Inspect workspace tabs or open a vault file.');

    setInstructionLanguage('interface');
    t.true(read.description.startsWith('Przeczytaj jeden plik.'));
    t.true(write.description.startsWith('Utwórz lub zmień notatkę użytkownika:'));
    t.true(search.description.startsWith('Przeszukaj treść plików.'));
    t.is(read.inputSchema.properties.path.description, 'Ścieżka w vaultcie albo nazwa pliku pamięci.');
    t.true(gen.description.startsWith('Wygeneruj obraz dostawcą ustawionym w pluginie.'));
    t.is(appTool.description, 'Sprawdź karty lub otwórz plik vaulta.');
});

test.serial('parametry z usun_opis_parametru nie mają pola description w definicji', t => {
    setLocale('en');
    setInstructionLanguage('en');

    const addText = createAddTextToImageTool().inputSchema.properties as Record<string, Record<string, unknown>>;
    for (const key of ['text', 'position', 'fontSize', 'fontFamily', 'shadow', 'shadowColor', 'bold', 'italic', 'outline', 'outlineColor', 'outlineWidth']) {
        t.false('description' in addText[key], `add_text_to_image.${key} nie powinien mieć description`);
    }
    t.is(addText.path.description, 'Source image path in the vault.');

    const artUpdate = createArtifactUpdateTool().inputSchema.properties as Record<string, Record<string, unknown>>;
    t.false('description' in artUpdate.id);
    t.false('description' in artUpdate.ops);

    const gen = createGenerateImageTool().inputSchema.properties as Record<string, Record<string, unknown>>;
    t.false('description' in gen.prompt);

    const komSend = createKomunikatorTools().find(tool => tool.name === 'kom_send')!.inputSchema.properties as Record<string, Record<string, unknown>>;
    t.false('description' in komSend.content);

    const subAgent = createSubAgentTool({}).inputSchema.properties as Record<string, Record<string, unknown>>;
    t.false('description' in subAgent.action);

    const subChanges = createSubagentChangesTool({} as never).inputSchema.properties as Record<string, Record<string, unknown>>;
    t.false('description' in subChanges.action);
    t.false('description' in subChanges.draft_id);

    const webRead = createWebReadTool().inputSchema.properties as Record<string, Record<string, unknown>>;
    t.false('description' in webRead.url);

    const delegateTasks = createDelegateTool({}).inputSchema.properties.tasks.items.properties as Record<string, Record<string, unknown>>;
    for (const key of ['task', 'aspect', 'reason', 'context', 'context_mode']) {
        t.false('description' in delegateTasks[key], `delegate.tasks[].${key} nie powinien powtarzać opisu`);
    }
    t.is(delegateTasks.id.description, 'Required for every task once any depends_on is used.');
});
