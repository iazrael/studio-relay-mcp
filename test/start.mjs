import { serve } from '../src/server.mjs';
import { config, launchFixture } from './fixture.mjs';
import { launchDouble } from './double.mjs';
if (process.env.FIXTURE_NEON==='1') {
  Object.assign(config.discuss,{
    modelId:'gemini-4-neon',thinking:'#thinking',thinkingLevel:'High',temporaryChat:true,
    results:'.result:not(.thought)',resultError:'.model-error',blocker:'#wall, mat-dialog-container'
  });
}
serve(process.env.STUDIO_HOME,config,process.env.TEST_BROWSER==='1'?launchFixture:launchDouble);
