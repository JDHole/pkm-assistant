import test from 'ava';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

test('K5-01: chat and agents use the shared renderer for untrusted Markdown', t => {
    const offenders: string[] = [];
    // Archive and summary previews still use this modal. This package excludes
    // its production file from edits, so allow exactly the existing call.
    const exceptions = ['modules/agents/profile/HiddenFileEditorModal.ts'];
    function scan(directory: string) {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
            const path = `${directory}/${entry.name}`;
            if (entry.isDirectory()) { scan(path); continue; }
            if (!/\.[cm]?[jt]sx?$/.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path)) continue;
            const source = ts.createSourceFile(path, readFileSync(join(process.cwd(), path), 'utf8'), ts.ScriptTarget.Latest, true);
            function visit(node: ts.Node) {
                if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
                    && node.expression.expression.getText(source).endsWith('MarkdownRenderer')
                    && ['render', 'renderMarkdown'].includes(node.expression.name.text)) offenders.push(path);
                ts.forEachChild(node, visit);
            }
            visit(source);
        }
    }
    scan('modules/chat');
    scan('modules/agents');
    t.deepEqual(offenders.sort(), exceptions);
});
