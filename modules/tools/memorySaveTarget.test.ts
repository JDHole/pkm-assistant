import test from 'ava';
import { memorySaveTarget } from './memorySaveTarget.js';

test('memory_save target normalizes a legacy fact into its actual note name', t => {
    t.deepEqual(memorySaveTarget({ fact: 'Jeden dwa trzy cztery pięć sześć siedem osiem dziewięć' }, {
        paths: { brain: 'agent/brain.md', brainNotes: 'agent/brain' },
    }), { kind: 'persistent', filename: 'user_jeden_dwa_trzy_cztery_piec_szesc_siedem_osiem.md', path: 'agent/brain/user_jeden_dwa_trzy_cztery_piec_szesc_siedem_osiem.md' });
});
