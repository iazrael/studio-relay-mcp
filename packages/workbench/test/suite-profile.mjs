// Mixed test files share their fixture, but register only the tests requested by the
// runner. A direct node --test invocation still registers every test in the file.
import {test} from 'node:test';
export function testFor(profile) {
  if (!['unit', 'workbench', 'media', 'flow'].includes(profile)) throw Error('Unknown test profile '+profile);
  return (...args) => {
    const selected=process.env.STUDIO_TEST_PROFILE;
    if (!selected || selected===profile) return test(...args);
  };
}
