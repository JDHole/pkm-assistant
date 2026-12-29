import test from 'ava';
import { isVisionModel } from './capabilities.js';

test('isVisionModel detects known multimodal model families', t => {
  t.true(isVisionModel({ modelKey: 'gpt-4o' }));
  t.true(isVisionModel({ modelKey: 'claude-sonnet-4-20250514' }));
  t.true(isVisionModel({ modelKey: 'claude-sonnet-5-5' }));
  t.true(isVisionModel({ modelKey: 'gemini-1.5-pro' }));
});

test('isVisionModel: dzisiejsze modele rozmowy OpenAI widzą obrazy', t => {
  const seen = ['gpt-6.2-sol', 'gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.3-astra', 'gpt-5.6-luna'].filter(modelKey => isVisionModel({ modelKey }));
  t.deepEqual(seen, ['gpt-6.2-sol', 'gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.3-astra', 'gpt-5.6-luna']);
});

test('isVisionModel: alias chat-latest widzi obrazy, a nazwa z tym początkiem nie musi', t => {
  t.true(isVisionModel({ modelKey: 'chat-latest' }));
  t.false(isVisionModel({ modelKey: 'chat-latest-text' }));
});

test('isVisionModel uses adapter metadata when model key is not obvious', t => {
  t.true(isVisionModel({
    modelKey: 'custom-vision',
    models: [{ id: 'custom-vision', multimodal: true }],
  }));
});

test('isVisionModel returns false for text-only or missing models', t => {
  t.false(isVisionModel(null));
  t.false(isVisionModel({ modelKey: 'llama3.2' }));
});

/**
 * Gdy nazwy modelu NIE MA, ale metadane z `listModels()` są — rozstrzyga metadana
 * `ModelInfo.multimodal`, nie zgadywanie po pustym stringu.
 */
test('pusty/undefined modelKey przy obecnych metadanych modelu', t => {
  t.false(
    isVisionModel({ modelKey: '', models: [{ id: '', multimodal: false }] }),
    'pusta nazwa + metadana false = brak vision',
  );
  t.true(
    isVisionModel({ modelKey: '', models: [{ id: '', multimodal: true }] }),
    'pusta nazwa + metadana true = vision (metadana rozstrzyga)',
  );
  t.false(
    isVisionModel({ models: [{ id: 'whatever' }] }),
    'brak nazwy i brak metadanej `multimodal` = brak vision, nie wyjątek',
  );
});

/**
 * Decyzja jest 3-warstwowa — dokładne dopasowanie, potem rozmyte, potem regex. Nazwa
 * z doklejonym sufiksem daty/wersji nadal jest vision.
 */
test('warstwa rozmyta i regexowa (nazwa z sufiksem daty/wersji)', t => {
  t.true(isVisionModel({ modelKey: 'claude-sonnet-4-20250514-v2' }));
  t.true(isVisionModel({ modelKey: 'llama3.2-vision' }));
  t.false(isVisionModel({ modelKey: 'llama3.2' }));
});

/**
 * `inFamily` musi rozstrzygać na TAK, gdy nazwa jest DOKŁADNIE równa nazwie
 * rodziny (bez żadnego separatora po niej) — nie tylko gdy ma po sobie sufiks.
 * `gemini` nie ma dokładnego wpisu w `VISION_MODEL_IDS` ani nie pasuje do wzorca
 * `vision|vl|multimodal`, więc jedyną drogą do TAK jest równość w warstwie rodzin.
 */
test('nazwa rowna dokladnie nazwie rodziny (bez sufiksu) nadal jest vision', t => {
  t.true(
    isVisionModel({ modelKey: 'gemini' }),
    'goła nazwa rodziny bez separatora/sufiksu wciąż rozstrzyga na TAK',
  );
});

/**
 * `metadataFor` musi szukać wpisu, którego `id` ODPOWIADA szukanej nazwie —
 * wpis katalogu opisujący INNY model nie może rozstrzygać za niego. Katalog z
 * metadaną `unrelated-model` nie ma prawa zablokować dopasowania `gpt-4o` po
 * nazwie w warstwie 2.
 */
test('metadana katalogu o INNYM id nie podszywa się pod szukaną nazwę', t => {
  t.true(
    isVisionModel({
      modelKey: 'gpt-4o',
      models: [{ id: 'unrelated-model', multimodal: false }],
    }),
    'wpis katalogu dla innego modelu nie może przesłonić dopasowania po dokładnej nazwie',
  );
});

for (const [id, expected] of [
  ['gemini-1.5-pro', true], // Dokładna nazwa.
  ['gemini-2.5-pro', true], // Rodzina.
  ['custom-vl', true], // Kształt nazwy.
  ['revisionist-7b', false],
  ['geminiform-text', false],
] as const) {
  test(`models/ zachowuje decyzję po nazwie: ${id}`, t => {
    for (const modelId of [id, `models/${id}`]) {
      t.is(isVisionModel({ providerId: 'gemini', modelId }), expected);
      t.is(isVisionModel({ providerId: 'gemini', modelKey: modelId, modelId: 'inny-model' }), expected);
    }
  });
}

for (const multimodal of [true, false]) {
  for (const id of ['gemini-2.5-pro', 'custom-model']) {
    test(`models/ dopasowuje metadane dla ${id}, multimodal=${multimodal}`, t => {
      for (const modelId of [id, `models/${id}`]) {
        for (const catalogId of [id, `models/${id}`]) {
          const models = [{ id: 'inny-model', multimodal: !multimodal }, { id: catalogId, multimodal }];
          t.is(isVisionModel({ providerId: 'gemini', modelId, models }), multimodal);
          t.is(isVisionModel({ providerId: 'gemini', modelKey: modelId, models }), multimodal);
        }
      }
    });
  }
}

// Bez informacji o dostawcy prefiks jest częścią nazwy, jak w 99f75cb.
test('brak providerId nie scala modeli x i models/x', t => {
  t.true(isVisionModel({ modelId: 'models/x', models: [{ id: 'x', multimodal: false }, { id: 'models/x', multimodal: true }] }));
  t.true(isVisionModel({ modelId: 'models/', models: [{ id: '', multimodal: false }, { id: 'models/', multimodal: true }] }));
  t.true(isVisionModel({ modelId: 'gpt-4o', models: [{ id: 'models/gpt-4o', multimodal: false }] }));
});
