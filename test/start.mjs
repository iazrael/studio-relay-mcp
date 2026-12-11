import { serve } from '../src/server.mjs';
import { config, launchFixture } from './fixture.mjs';
import { launchDouble } from './double.mjs';
if (process.env.FIXTURE_NEON==='1') {
  Object.assign(config.discuss,{
    modelId:'gemini-4-neon',thinking:'#thinking',thinkingLevel:'High',temporaryChat:true,
    results:'.result:not(.thought)',resultError:'.model-error',blocker:'#wall, mat-dialog-container'
  });
}
if (process.env.FIXTURE_FAST_DOWNLOAD==='1') config.downloadTimeoutMs=150;
if (process.env.FIXTURE_THINKING==='1') config.discuss.thinking='#thinking';
if (process.env.FIXTURE_CLIP_PROFILE==='1') config.lyria.modelId='lyria-3-clip-preview';
serve(process.env.STUDIO_HOME,config,process.env.TEST_BROWSER==='1'?launchFixture:launchDouble);
